//! `backup …`: keys, looking at backups and restoring them (docs/backup.md). Made by `crate::backup`.
//!
//! What lies in the backup storage is not trusted: whoever can write there could have changed it. So every name in the
//! index and in the manifest has to be the one that follows from the ID or the storage key, and every checksum is compared.

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use age::secrecy::ExposeSecret;
use jiff::Timestamp;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection};

use super::keys::{self, Identities, Keys, Prompts};
use super::swap::{self, Stopped, Workspace};
use super::{Options, Outcome, database_path, env};
use crate::backup::{self, Index, Manifest, ManifestFile, Zone};
use crate::files::Files;

pub async fn run(args: &[&str]) -> Option<Outcome> {
    Some(match args {
        ["keygen"] => Ok(keygen()),
        ["encrypt", rest @ ..] => {
            let o = Options::parse(rest, &["--to"], &[]).filter(|o| o.words.is_empty())?;
            encrypt(&o.all("--to").join(" "), std::io::stdin().lock(), std::io::stdout().lock()).map(|()| String::new())
        }
        ["list", rest @ ..] => {
            let o = Options::parse(rest, &["--prefix"], &[]).filter(|o| o.words.is_empty())?;
            match zone(&o) {
                Ok(zone) => list(&zone).await,
                Err(e) => Err(e),
            }
        }
        ["restore", rest @ ..] => {
            let o = Options::parse(rest, &["--key", "--target", "--prefix"], &["--files", "--replace"])?;
            let [id] = o.words[..] else { return None };
            // either beside the server's database or in its place
            if o.one("--target").is_some() == o.has("--replace") {
                return None;
            }
            restore_command(id, o.one("--key")?, &o).await
        }
        ["discard", name] => swap::discard(Path::new(&database_path()), name),
        _ => return None,
    })
}

#[expect(deprecated, reason = "X25519 is the format of the backups")]
fn keygen() -> String {
    let secret = age::x25519::Identity::generate();
    let public = secret.to_public();
    eprintln!(
        "Keep the three lines below as a file in the password manager, and on paper.\nOnly the public key goes into BACKUP_AGE_RECIPIENTS: {public}\n"
    );
    format!(
        "# created: {}\n# public key: {public}\n{}",
        crate::iso_ms(Timestamp::now().as_millisecond()),
        secret.to_string().expose_secret()
    )
}

/// Encrypts as the server encrypts its backups, to try a key before relying on it: decrypt with `age -d -i <key file>`
fn encrypt(to: &str, mut from: impl Read, mut out: impl Write) -> Result<(), String> {
    let recipients = backup::parse_recipients(to)?;
    if recipients.is_empty() {
        return Err("--to <age1…> is missing: the public key to encrypt to".into());
    }
    let sealed = backup::seal(&recipients, &mut from, false).map_err(|e| e.to_string())?;
    out.write_all(&sealed).and_then(|()| out.flush()).map_err(|e| e.to_string())
}

fn zone(o: &Options) -> Result<Zone, String> {
    if env("BACKUP_S3_ENDPOINT").is_none()
        && let Some(dir) = env("BACKUP_DIR").filter(|d| !Path::new(d).is_dir())
    {
        return Err(format!("BACKUP_DIR: there is no folder {dir}"));
    }
    let zone = Zone::from_env(env).map_err(|e| format!("Backup storage not usable: {e}"))?.ok_or(
        "No backup storage: set BACKUP_S3_ENDPOINT (with BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY) or BACKUP_DIR",
    )?;
    let Some(prefix) = o.one("--prefix").map(str::to_string).or_else(|| env("BACKUP_S3_PREFIX")) else { return Ok(zone) };
    let prefix = prefix.trim_end_matches('/');
    let ok = prefix.starts_with(|c: char| c.is_ascii_alphanumeric())
        && prefix.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if ok { Ok(zone.below(prefix)) } else { Err(format!("Not a valid prefix: {prefix}")) }
}

async fn list(zone: &Zone) -> Outcome {
    let backups = backup::list_backups(zone, false).await.map_err(storage)?;
    if backups.is_empty() {
        return Ok("No complete backup found.".into());
    }
    let line = |b: &Index| {
        let missing = if b.missing_files > 0 { format!("  ({} were missing)", b.missing_files) } else { String::new() };
        format!("{}  {:>7} KB  {:>5} files{missing}", b.id, b.db.size.div_ceil(1024), b.files.len())
    };
    Ok(backups.iter().map(line).collect::<Vec<_>>().join("\n"))
}

async fn restore_command(id: &str, key: &str, o: &Options<'_>) -> Outcome {
    let zone = zone(o)?;
    let files = if o.has("--files") { Some(Files::from_env(None)?) } else { None };
    let source = Source { zone: &zone, id, prompts: &keys::Terminal, find_plugin: &keys::in_path };
    match o.one("--target") {
        Some(target) => source.restore_to(Path::new(target), || Keys::read(key), files.as_ref()).await,
        None => source.replace(Path::new(&database_path()), || Keys::read(key), files.as_ref(), Timestamp::now()).await,
    }
}

/// Which backup, and how to ask for what its key needs
struct Source<'a> {
    zone: &'a Zone,
    id: &'a str,
    prompts: &'a dyn Prompts,
    find_plugin: &'a dyn Fn(&str) -> Option<PathBuf>,
}

/// An opened backup: the database is written, the files are still to come
struct Opened {
    identities: Identities,
    manifest: Manifest,
}

impl Source<'_> {
    /// Into a folder without a database
    async fn restore_to(&self, target: &Path, key: impl FnOnce() -> Result<Keys, String>, files: Option<&Files>) -> Outcome {
        let db = target.join("kita.db");
        // a `-wal` of another database would be played into this one
        if let Some(there) = ["", "-wal", "-shm", "-journal"].iter().map(|s| swap::part(&db, s)).find(|p| swap::exists(p)) {
            return Err(format!("{} exists already, choose an empty folder", there.display()));
        }
        let index = self.index().await?;
        let keys = key()?;
        swap::private_dir(target).map_err(|e| format!("{}: {e}", target.display()))?;
        // complete or not there at all: it gets its name when it is checked
        let work = Workspace::beside(&db, ".restore").map_err(|e| format!("{}: {e}", target.display()))?;
        let new = work.0.join("kita.db");
        let opened = self.open(&index, keys, &new, files.is_some()).await?;
        std::fs::rename(&new, &db).and_then(|()| swap::sync_dir(target)).map_err(|e| format!("{}: {e}", db.display()))?;
        let mut out = format!("Database: {} (checksum and integrity_check ok, {} migrations)\n", db.display(), opened.manifest.migrations);
        match files {
            None => out += &format!("Files: {} in the backup, bring them back with --files", opened.manifest.files.len()),
            Some(files) => {
                let r = self.restore_files(&opened, files).await;
                out += &r.text(files);
                if !r.failed.is_empty() {
                    return Err(out);
                }
            }
        }
        Ok(out + "\nThe folder now holds readable data of a kita: delete it when it is no longer needed.")
    }

    /// In place of the server's database, while the server is stopped
    async fn replace(&self, db: &Path, key: impl FnOnce() -> Result<Keys, String>, files: Option<&Files>, now: Timestamp) -> Outcome {
        let folder = swap::folder_of(db);
        std::fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        let stopped = Stopped::check(db).await?;
        let index = self.index().await?;
        let work = Workspace::beside(db, ".restore").map_err(|e| format!("{}: {e}", folder.display()))?;
        let new = work.0.join("kita.db");
        let opened = self.open(&index, key()?, &new, files.is_some()).await?;
        let mut out = String::new();
        // First the files: they have names of their own and replace nothing, so an interruption changes nothing yet
        if let Some(files) = files {
            let r = self.restore_files(&opened, files).await;
            if !r.failed.is_empty() {
                return Err(format!(
                    "{}\nThe database was not replaced. Solve this and run the command again, or run it without --files to go on without these files.",
                    r.text(files)
                ));
            }
            out = r.text(files) + "\n";
        }
        let kept = stopped.keep(now)?;
        stopped.replace_with(&new, kept.is_some()).await?;
        out += &format!("Database: {} (checksum and integrity_check ok, {} migrations)", db.display(), opened.manifest.migrations);
        if let Some(kept) = kept {
            let kept = kept.display();
            out += &format!(
                "\nThe old database is in {kept}\n\nNext, before the server starts:  repeat-deletions --previous {kept}\nWhen everything is fine:         backup discard {kept}"
            );
        }
        Ok(out)
    }

    async fn index(&self) -> Result<Index, String> {
        let id = self.id;
        // before it becomes part of a path
        backup::parse_id(id).ok_or_else(|| format!("{id} is not the ID of a backup (see: backup list)"))?;
        let body =
            self.zone.get(&backup::index_key(id)).await.map_err(|e| format!("Backup {id} not found (see: backup list): {}", storage(e)))?;
        let index: Index = serde_json::from_slice(&body).map_err(|e| format!("The index of backup {id} is damaged: {e}"))?;
        if index.id != id || index.db.key != backup::db_key(id) || index.manifest != backup::manifest_key(id) {
            return Err(format!("The index of backup {id} names objects that don't belong to it"));
        }
        let files = |o: &String| o.strip_prefix("files/").and_then(|o| o.strip_suffix(".age")).is_some_and(|h| h.len() == 64 && is_hex(h));
        match index.files.iter().find(|o| !files(o)) {
            Some(bad) => Err(format!("The index of backup {id} names an object that is not a file of a backup: {bad}")),
            None => Ok(index),
        }
    }

    /// Checks and decrypts the database into the new file `to`, and the manifest
    async fn open(&self, index: &Index, keys: Keys, to: &Path, files: bool) -> Result<Opened, String> {
        let mut headers = Vec::new();
        if keys.need_plugin() {
            let mut objects = vec![&index.db.key, &index.manifest];
            objects.extend(index.files.iter().filter(|_| files));
            self.prompts.message(&format!("Reading the headers of {} objects. Have the key ready.", objects.len()));
            for key in objects {
                match self.zone.start_of(key).await {
                    Ok(start) => headers.push(keys::header(&start).unwrap_or_default()),
                    // a file that is gone is reported when its turn comes
                    Err(_) if key.starts_with("files/") => {}
                    Err(e) => return Err(storage(e)),
                }
            }
        }
        let identities = keys.open(&headers, self.prompts, self.find_plugin)?;

        let sealed = self.zone.get(&index.manifest).await.map_err(storage)?;
        let mut body = Vec::new();
        decrypt(&identities, &sealed).and_then(|mut r| r.read_to_end(&mut body).map_err(damaged)).map_err(|e| format!("Manifest: {e}"))?;
        let manifest: Manifest = serde_json::from_slice(&body).map_err(|e| format!("The manifest is damaged: {e}"))?;
        if manifest.id != index.id || manifest.db.sha256 != index.db.sha256 {
            return Err("The manifest belongs to another backup than the index".into());
        }

        let sealed = self.zone.get(&index.db.key).await.map_err(storage)?;
        if backup::sha256_hex(&sealed) != manifest.db.sha256 {
            return Err("The checksum of the database is wrong: this backup is damaged".into());
        }
        let mut out = OpenOptions::new().write(true).create_new(true).mode(0o600).open(to).map_err(|e| format!("{}: {e}", to.display()))?;
        let plain = decrypt(&identities, &sealed).map_err(|e| format!("Database: {e}"))?;
        zstd::Decoder::new(plain)
            .and_then(|mut plain| std::io::copy(&mut plain, &mut out))
            .and_then(|_| out.sync_all())
            .map_err(|e| format!("The database could not be unpacked: {e}"))?;
        check(to).await?;
        Ok(Opened { identities, manifest })
    }

    async fn restore_files(&self, opened: &Opened, files: &Files) -> RestoredFiles {
        let mut r = RestoredFiles { missing: opened.manifest.missing_files, ..Default::default() };
        for f in &opened.manifest.files {
            match self.restore_file(f, &opened.identities, files).await {
                Ok(checked) => {
                    r.restored += 1;
                    r.unchecked += usize::from(!checked);
                }
                Err(e) => r.failed.push(format!("{}: {e}", f.storage_key)),
            }
        }
        r
    }

    /// Confidential files stay encrypted with the key of the kita; without it their checksum can't be compared: `false`
    async fn restore_file(&self, f: &ManifestFile, identities: &Identities, files: &Files) -> Result<bool, String> {
        if f.object != backup::file_object(&f.storage_key) {
            return Err("the name of the object doesn't belong to it".into());
        }
        let sealed = self.zone.get(&f.object).await.map_err(storage)?;
        let mut body = Vec::new();
        decrypt(identities, &sealed)?.read_to_end(&mut body).map_err(damaged)?;
        let plain = files.open(f.encrypted, &body)?;
        if plain.as_ref().is_some_and(|p| backup::sha256_hex(p) != f.sha256) {
            return Err("wrong checksum".into());
        }
        files.store.put(&f.storage_key, body).await.map_err(|e| e.to_string())?;
        Ok(plain.is_some())
    }
}

#[derive(Default)]
struct RestoredFiles {
    restored: usize,
    unchecked: usize,
    missing: u64,
    failed: Vec<String>,
}

impl RestoredFiles {
    fn text(&self, files: &Files) -> String {
        let key = files.store.sse_key_id().map(|k| format!(", SSE-C key {k}")).unwrap_or_default();
        let mut out = format!("Files: {} restored (storage: {}{key})", self.restored, files.store.kind());
        if self.unchecked > 0 {
            out += &format!(
                ", {} of them confidential and not compared with their checksum (FILE_ENCRYPTION_KEYS is not set)",
                self.unchecked
            );
        }
        if self.missing > 0 {
            out += &format!(", {} were already missing when the backup was made", self.missing);
        }
        if !self.failed.is_empty() {
            out += &format!(", {} FAILED:\n  {}", self.failed.len(), self.failed.join("\n  "));
        }
        out
    }
}

fn storage(e: Box<dyn std::error::Error + Send + Sync>) -> String {
    format!("backup storage: {}", backup::short(&e.to_string()))
}

fn is_hex(s: &str) -> bool {
    s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn damaged(e: std::io::Error) -> String {
    format!("damaged or incomplete: {e}")
}

fn decrypt<'a>(identities: &Identities, sealed: &'a [u8]) -> Result<impl Read + use<'a>, String> {
    let opened = age::Decryptor::new(sealed).and_then(|d| d.decrypt(identities.iter().map(|i| &**i as &dyn age::Identity)));
    opened.map_err(|e| match e {
        age::DecryptError::NoMatchingKeys => "this key doesn't open the backup".into(),
        e => format!("damaged or incomplete: {e}"),
    })
}

/// The restored database is sound; the lease of the server that made the backup is released, otherwise the jobs of the
/// new one (retention periods, backups) would wait for it
async fn check(db: &Path) -> Result<(), String> {
    let run = async {
        let mut c = SqliteConnectOptions::new().filename(db).connect().await?;
        let result: String = sqlx::query_scalar("PRAGMA integrity_check(1)").fetch_one(&mut c).await?;
        let leases: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'job_leases')")
            .fetch_one(&mut c)
            .await?;
        if leases {
            sqlx::query("DELETE FROM job_leases").execute(&mut c).await?;
        }
        c.close().await?;
        Ok::<_, sqlx::Error>(result)
    };
    match run.await.map_err(|e| format!("The restored database is damaged: {e}"))?.as_str() {
        "ok" => Ok(()),
        other => Err(format!("The restored database is damaged: integrity_check: {other}")),
    }
}

#[cfg(test)]
#[expect(deprecated, reason = "X25519 is the format of the backups")]
mod tests {
    use std::sync::{Arc, Mutex};

    use age::x25519::Identity;
    use fundament_files::store::KeyHint;
    use sha2::{Digest, Sha256};
    use sqlx::SqlitePool;

    use super::super::keys::tests::{Answers, Soft, fake_plugin};
    use super::super::swap::tests::Volume;
    use super::*;
    use crate::db;

    /// A kita with a readable and a confidential file, and a backup of it
    struct Kita {
        v: Volume,
        db: SqlitePool,
        files: Files,
        secret: Identity,
        target: backup::Target,
        id: String,
        prompts: Answers,
    }

    impl Kita {
        async fn new(name: &str) -> Self {
            Self::with(name, |secret| backup::parse_recipients(&secret.to_public().to_string()).unwrap()).await
        }

        async fn with(name: &str, recipients: impl Fn(&Identity) -> backup::Recipients) -> Self {
            let v = Volume::new(name);
            let migrations = db::Migrations::load(&db::default_migrations_dir()).unwrap();
            let db = db::open(v.db().to_str().unwrap(), &migrations).await.unwrap();
            let files = Files::for_tests();
            let secret = Identity::generate();
            let zone = Zone::local(&v.0.join("backups")).unwrap();
            let target = backup::Target { zone, files: files.store.clone(), recipients: Arc::new(recipients(&secret)) };
            sqlx::raw_sql(
                "INSERT INTO children (first_name, last_name) VALUES ('Probe', 'Kind'); INSERT INTO job_leases VALUES ('x', 'y', '9999')",
            )
            .execute(&db)
            .await
            .unwrap();
            let sealed = files.seal_for_tests(b"confidential");
            for (key, body, plain, encrypted) in
                [("2026/01/a", b"readable".to_vec(), &b"readable"[..], false), ("2026/01/b", sealed, b"confidential", true)]
            {
                files.store.put(key, body).await.unwrap();
                sqlx::query("INSERT INTO files (storage_key, name, content_type, size, sha256, encrypted) VALUES (?, 'x.txt', 'text/plain', 1, ?, ?)")
                    .bind(key)
                    .bind(hex::encode(Sha256::digest(plain)))
                    .bind(encrypted)
                    .execute(&db)
                    .await
                    .unwrap();
            }
            let now = "2026-11-14T10:00:00Z".parse().unwrap();
            let id = backup::run_backup(&db, v.db().to_str().unwrap(), &target, "manual", now).await.unwrap().id;
            Self { v, db, files, secret, target, id, prompts: Answers("123456", Mutex::default()) }
        }

        fn source(&self) -> Source<'_> {
            Source { zone: &self.target.zone, id: &self.id, prompts: &self.prompts, find_plugin: &keys::in_path }
        }

        fn key(&self) -> Result<Keys, String> {
            Keys::parse(self.secret.to_string().expose_secret())
        }

        async fn restore(&self, folder: &str) -> Outcome {
            self.source().restore_to(&self.v.0.join(folder), || self.key(), Some(&self.files)).await
        }

        fn object(&self, key: &str) -> PathBuf {
            self.v.0.join("backups").join(key)
        }

        fn change_index(&self, from: &str, to: &str) {
            let path = self.object(&backup::index_key(&self.id));
            let text = std::fs::read_to_string(&path).unwrap();
            assert!(text.contains(from));
            std::fs::write(path, text.replace(from, to)).unwrap();
        }
    }

    async fn children(db: &Path) -> i64 {
        let mut c = SqliteConnectOptions::new().filename(db).read_only(true).connect().await.unwrap();
        sqlx::query_scalar("SELECT count(*) FROM children").fetch_one(&mut c).await.unwrap()
    }

    #[test]
    fn a_new_key_opens_what_encrypt_writes() {
        let text = keygen();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3);
        let public = lines[1].strip_prefix("# public key: ").unwrap();
        let mut sealed = Vec::new();
        encrypt(public, &b"probe"[..], &mut sealed).unwrap();
        let identities = Keys::parse(&text).unwrap().open(&[], &keys::Terminal, &keys::in_path).unwrap();
        let mut plain = String::new();
        decrypt(&identities, &sealed).unwrap().read_to_string(&mut plain).unwrap();
        assert_eq!(plain, "probe");
        assert!(encrypt("", &b"x"[..], &mut Vec::new()).unwrap_err().contains("--to"));
        assert!(encrypt("age1broken", &b"x"[..], &mut Vec::new()).is_err());
    }

    #[tokio::test]
    async fn restored_into_a_folder() {
        let k = Kita::new("target").await;
        assert!(list(&k.target.zone).await.unwrap().starts_with(&format!("{}  ", k.id)));
        for key in ["2026/01/a", "2026/01/b"] {
            k.files.store.delete(key).await.unwrap();
        }
        let out = k.restore("new/folder").await.unwrap();
        assert!(out.contains("Files: 2 restored") && !out.contains("not compared"), "{out}");
        let db = k.v.0.join("new/folder/kita.db");
        assert_eq!(children(&db).await, 1);
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&db), mode(db.parent().unwrap())), (0o600, 0o700));
        assert_eq!(std::fs::read_dir(db.parent().unwrap()).unwrap().count(), 1, "no work in progress left");
        let mut c = SqliteConnectOptions::new().filename(&db).connect().await.unwrap();
        let leases: i64 = sqlx::query_scalar("SELECT count(*) FROM job_leases").fetch_one(&mut c).await.unwrap();
        assert_eq!(leases, 0);
        assert_eq!(k.files.store.get("2026/01/a", KeyHint::Unknown).await.unwrap(), "readable");

        // the target has a database, or the rest of one
        assert!(k.restore("new/folder").await.unwrap_err().contains("exists already"));
        std::fs::create_dir(k.v.0.join("rest")).unwrap();
        std::fs::write(k.v.0.join("rest/kita.db-wal"), "").unwrap();
        assert!(k.restore("rest").await.unwrap_err().contains("kita.db-wal exists already"));
    }

    #[tokio::test]
    async fn wrong_key_and_damaged_objects() {
        let k = Kita::new("damaged-backup").await;
        let wrong = || Keys::parse(Identity::generate().to_string().expose_secret());
        let e = k.source().restore_to(&k.v.0.join("a"), wrong, None).await.unwrap_err();
        assert!(e.contains("this key doesn't open the backup"), "{e}");

        let damage = |key: &str| {
            let path = k.object(key);
            let good = std::fs::read(&path).unwrap();
            let mut bad = good.clone();
            *bad.last_mut().unwrap() ^= 1;
            std::fs::write(&path, bad).unwrap();
            move || std::fs::write(&path, &good).unwrap()
        };
        let repair = damage(&backup::db_key(&k.id));
        assert!(k.restore("b").await.unwrap_err().contains("checksum of the database is wrong"));
        repair();
        let repair = damage(&backup::manifest_key(&k.id));
        assert!(k.restore("c").await.unwrap_err().contains("damaged"));
        repair();
        for folder in ["a", "b", "c"] {
            assert!(!k.v.0.join(folder).join("kita.db").exists(), "nothing half restored");
        }
        // one damaged file: everything else comes back, and the command fails
        let repair = damage(&backup::file_object("2026/01/a"));
        let e = k.restore("d").await.unwrap_err();
        assert!(e.contains("Files: 1 restored") && e.contains("1 FAILED:\n  2026/01/a: damaged"), "{e}");
        repair();
        // changed by somebody who has the public key: it decrypts, but isn't what was saved
        let sealed = backup::seal(&k.target.recipients, &b"other content"[..], false).unwrap();
        std::fs::write(k.object(&backup::file_object("2026/01/a")), sealed).unwrap();
        assert!(k.restore("e").await.unwrap_err().contains("2026/01/a: wrong checksum"));
    }

    #[tokio::test]
    async fn names_that_lead_elsewhere_are_refused() {
        let k = Kita::new("paths").await;
        for id in ["../../etc/passwd", "20261114T100000Z-manual/../x", ""] {
            let source = Source { id, ..k.source() };
            assert!(source.index().await.unwrap_err().contains("is not the ID of a backup"), "{id}");
        }
        let good = std::fs::read(k.object(&backup::index_key(&k.id))).unwrap();
        for (from, to) in [
            (backup::db_key(&k.id), "../../secret".to_string()),
            (backup::manifest_key(&k.id), "/etc/passwd".into()),
            (backup::file_object("2026/01/a"), "files/../../x.age".into()),
            (format!("\"id\": \"{}\"", k.id), "\"id\": \"20261115T100000Z-manual\"".into()),
        ] {
            k.change_index(&from, &to);
            assert!(k.restore("t").await.is_err(), "{to}");
            assert!(!k.v.0.join("t").exists());
            std::fs::write(k.object(&backup::index_key(&k.id)), &good).unwrap();
        }
        // a manifest forged with the public key: a storage key outside the storage, with the object name that fits it
        let key = "../../../outside";
        let mut m = serde_json::from_slice::<serde_json::Value>(&good).unwrap();
        let object = backup::file_object(key);
        std::fs::write(k.object(&object), backup::seal(&k.target.recipients, &b"x"[..], false).unwrap()).unwrap();
        m["files"] = serde_json::json!([{ "storageKey": key, "object": object, "sha256": backup::sha256_hex(b"x"), "contentType": "", "encrypted": false }]);
        let sealed = backup::seal(&k.target.recipients, m.to_string().as_bytes(), false).unwrap();
        std::fs::write(k.object(&backup::manifest_key(&k.id)), sealed).unwrap();
        let local = fundament_files::store::Store::local(k.v.0.join("a/b/c/files")).unwrap();
        let files = Files::for_tests_with(local);
        let e = k.source().restore_to(&k.v.0.join("forged"), || k.key(), Some(&files)).await.unwrap_err();
        assert!(e.contains("invalid storage key"), "{e}");
        assert!(!k.v.0.join("outside").exists() && !k.v.0.join("a/outside").exists());
    }

    #[tokio::test]
    async fn in_place_of_the_server_database() {
        let k = Kita::new("replace").await;
        sqlx::query("DELETE FROM children").execute(&k.db).await.unwrap();
        k.db.close().await;
        let now: Timestamp = "2026-11-15T10:00:00Z".parse().unwrap();
        // a file is damaged: nothing is replaced
        let object = k.object(&backup::file_object("2026/01/a"));
        let good = std::fs::read(&object).unwrap();
        std::fs::write(&object, "x").unwrap();
        let e = k.source().replace(&k.v.db(), || k.key(), Some(&k.files), now).await.unwrap_err();
        assert!(e.contains("The database was not replaced"), "{e}");
        assert_eq!(
            (k.v.names().contains(&"kita.db".into()), k.v.names().len(), children(&k.v.db()).await),
            (true, 4, 0),
            "with -wal and -shm"
        );
        std::fs::write(&object, good).unwrap();

        let out = k.source().replace(&k.v.db(), || k.key(), Some(&k.files), now).await.unwrap();
        let kept = k.v.0.join("before-restore-20261115T100000Z");
        assert!(out.contains(&format!("repeat-deletions --previous {}", kept.display())), "{out}");
        assert_eq!((children(&k.v.db()).await, children(&kept.join("kita.db")).await), (1, 0));
        assert_eq!(k.v.names(), ["backups", "before-restore-20261115T100000Z", "kita.db"]);
    }

    /// The PIN is asked for once, for the database, the manifest and all files
    #[tokio::test]
    async fn key_on_a_device() {
        let k = Kita::with("plugin", |secret| vec![Box::new(Soft(secret.to_public()))]).await;
        let program = fake_plugin(&k.v.0, &k.secret);
        let find = move |name: &str| (name == "age-plugin-soft").then(|| program.clone());
        let source = Source { find_plugin: &find, ..k.source() };
        let key = || Keys::parse("AGE-PLUGIN-SOFT-1QQQQ");
        let out = source.restore_to(&k.v.0.join("t"), key, Some(&k.files)).await.unwrap();
        assert!(out.contains("Files: 2 restored"), "{out}");
        assert_eq!(k.prompts.1.lock().unwrap()[1..], ["PIN hidden=true"]);

        let wrong = Answers("000000", Mutex::default());
        let e = Source { prompts: &wrong, ..source }.restore_to(&k.v.0.join("u"), key, None).await.unwrap_err();
        assert!(e.contains("this key doesn't open the backup"), "{e}");
        assert_eq!(wrong.1.lock().unwrap()[1..], ["PIN hidden=true", "Plugin: wrong PIN"]);
    }
}
