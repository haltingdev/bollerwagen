//! Puts another database in the place of the server's, while the server is stopped.
//!
//! At every moment `DATABASE_PATH` is a complete database, the old one or the new one, so an interruption loses nothing
//! and the command can simply be run again:
//!
//! 1. Nobody else may have the database open ([`Stopped::check`]).
//! 2. The old database is copied, with its `-wal` and `-shm`, into a dated folder beside it.
//! 3. Its write-ahead log is folded into it: a `-wal` left over beside a new database would be played into that one.
//! 4. The new database is renamed to its place, which is one step for the file system.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use rustix::fs::{FlockOperation, fcntl_lock};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection};
use sqlx::{ConnectOptions, Connection};

/// What belongs to a database file
const PARTS: &[&str] = &["", "-wal", "-shm", "-journal"];
const KEPT: &str = "before-restore-";

pub fn part(db: &Path, suffix: &str) -> PathBuf {
    let mut p = db.as_os_str().to_owned();
    p.push(suffix);
    p.into()
}

/// Also true for a link that leads nowhere
pub fn exists(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

pub fn folder_of(db: &Path) -> &Path {
    db.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."))
}

/// A folder only this user can open: what comes in here is readable data of a kita
pub fn private_dir(dir: &Path) -> io::Result<()> {
    fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

pub fn sync_dir(dir: &Path) -> io::Result<()> {
    File::open(dir)?.sync_all()
}

/// A folder for work in progress; removed with the value, whatever happens
pub struct Workspace(pub PathBuf);

impl Workspace {
    /// Beside the database, so that a rename from there is one step. What an interrupted run left is removed.
    pub fn beside(db: &Path, name: &str) -> io::Result<Self> {
        let dir = folder_of(db).join(name);
        if exists(&dir) {
            fs::remove_dir_all(&dir)?;
        }
        private_dir(&dir)?;
        Ok(Self(dir))
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The database while no server uses it. As long as this value lives, a lock on the file keeps a server from starting.
pub struct Stopped {
    db: PathBuf,
    /// `None`: there is no database yet
    file: Option<File>,
}

impl Stopped {
    /// Two signs, because neither is enough alone: an open connection holds a lock on the file (SQLite does that for as
    /// long as it is open in WAL mode, but a server at rest may have closed its connections), and a running server renews
    /// its lease as scheduler every 15 seconds.
    pub async fn check(db: &Path) -> Result<Self, String> {
        // First the lease: closing any handle on the file gives up this process's locks on it
        if exists(db) && lease_is_held(db).await {
            return Err(in_use(db));
        }
        let file = lock(db)?;
        Ok(Self { db: db.to_path_buf(), file })
    }

    /// Copies the old database into a dated folder beside it, `None` without one
    pub fn keep(&self, now: jiff::Timestamp) -> Result<Option<PathBuf>, String> {
        if !PARTS.iter().any(|s| exists(&part(&self.db, s))) {
            return Ok(None);
        }
        let dir = folder_of(&self.db).join(format!("{KEPT}{}", now.strftime("%Y%m%dT%H%M%SZ")));
        let copy = || -> io::Result<()> {
            fs::DirBuilder::new().mode(0o700).create(&dir)?;
            for suffix in PARTS.iter().filter(|s| exists(&part(&self.db, s))) {
                self.copy_part(suffix, &dir)?;
            }
            sync_dir(&dir)?;
            sync_dir(folder_of(&self.db))
        };
        copy().map_err(|e| format!("The old database could not be kept in {}: {e}. Nothing was replaced.", dir.display()))?;
        Ok(Some(dir))
    }

    fn copy_part(&self, suffix: &str, dir: &Path) -> io::Result<()> {
        let name = part(&self.db, suffix);
        let mut to = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(dir.join(name.file_name().ok_or(io::ErrorKind::InvalidInput)?))?;
        match (suffix, &self.file) {
            // through the locked handle: opening and closing another one would give up the lock
            ("", Some(file)) => {
                io::Seek::rewind(&mut &*file)?;
                io::copy(&mut &*file, &mut to)?
            }
            _ => io::copy(&mut File::open(&name)?, &mut to)?,
        };
        to.sync_all()
    }

    /// Writes the `-wal` back, so that the database is one file. Fails for a damaged database.
    pub async fn fold(&mut self) -> Result<(), String> {
        self.try_fold().await?.map_err(|e| format!("{}: {e}", self.db.display()))
    }

    /// Outside: another process has the database now; inside: what SQLite says
    async fn try_fold(&mut self) -> Result<Result<(), sqlx::Error>, String> {
        if self.file.is_none() {
            return Ok(Ok(()));
        }
        let folded = fold(&self.db).await;
        // SQLite has closed its handle and with it given up our lock
        self.file = lock(&self.db)?;
        Ok(folded)
    }

    /// A copy of the database (after [`Self::fold`]) under the same name in `dir`
    pub fn copy_to(&self, dir: &Path) -> Result<PathBuf, String> {
        self.copy_part("", dir).map_err(|e| format!("Copy of {}: {e}", self.db.display()))?;
        Ok(dir.join(self.db.file_name().unwrap_or_default()))
    }

    /// Puts `new` in place; it has to be one file on the same file system. For a damaged old database, which cannot be
    /// folded, `kept` says that a copy of all its parts exists.
    pub async fn replace_with(mut self, new: &Path, kept: bool) -> Result<(), String> {
        if let Err(e) = self.try_fold().await?
            && !(kept && is_damaged(&e))
        {
            return Err(format!("{} was not replaced: {e}", self.db.display()));
        }
        let swap = || -> io::Result<()> {
            if let Some(old) = &self.file {
                // run as root, the server must still be able to open it
                let (old, mine) = (old.metadata()?, fs::metadata(new)?);
                if (old.uid(), old.gid()) != (mine.uid(), mine.gid()) {
                    std::os::unix::fs::chown(new, Some(old.uid()), Some(old.gid()))?;
                }
            }
            for suffix in &PARTS[1..] {
                match fs::remove_file(part(&self.db, suffix)) {
                    Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                    _ => {}
                }
            }
            File::open(new)?.sync_all()?;
            fs::rename(new, &self.db)?;
            sync_dir(folder_of(&self.db))
        };
        swap().map_err(|e| format!("{} was not replaced: {e}", self.db.display()))
    }
}

fn in_use(db: &Path) -> String {
    format!(
        "{} is in use. Stop the server first (docker compose stop app). If it was killed less than 90 seconds ago, wait and try again.",
        db.display()
    )
}

/// SQLite's own locks are ranges of this lock, so it is refused while any other process holds one of them
fn lock(db: &Path) -> Result<Option<File>, String> {
    let file = match OpenOptions::new().read(true).write(true).open(db) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{}: {e}", db.display())),
    };
    match fcntl_lock(&file, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(Some(file)),
        Err(rustix::io::Errno::AGAIN | rustix::io::Errno::ACCESS) => Err(in_use(db)),
        // a file system without locks cannot tell, and then SQLite could not work on it either
        Err(e) => Err(format!("{}: no lock possible: {e}", db.display())),
    }
}

/// A database that can't be read has no lease: replacing a damaged one is what a restore is for
async fn lease_is_held(db: &Path) -> bool {
    let read = async {
        let mut c = SqliteConnectOptions::new().filename(db).read_only(true).connect().await?;
        let held = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM job_leases WHERE name = ? AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
        )
        .bind(crate::SCHEDULER_LEASE)
        .fetch_one(&mut c)
        .await;
        c.close().await?;
        held
    };
    read.await.unwrap_or(false)
}

/// SQLITE_CORRUPT or SQLITE_NOTADB; the higher bits of the code say more, which doesn't matter here
fn is_damaged(e: &sqlx::Error) -> bool {
    let code = e.as_database_error().and_then(|e| e.code()).and_then(|c| c.parse::<u32>().ok());
    matches!(code.map(|c| c & 0xff), Some(11 | 26))
}

/// After this, `db` has no `-wal`: a rollback journal is the other mode, and the server switches back when it opens it
pub async fn fold(db: &Path) -> Result<(), sqlx::Error> {
    let mut c: SqliteConnection = SqliteConnectOptions::new().filename(db).connect().await?;
    let mode = sqlx::query_scalar::<_, String>("PRAGMA journal_mode = DELETE").fetch_one(&mut c).await;
    c.close().await?;
    match mode?.eq_ignore_ascii_case("delete") {
        true => Ok(()),
        false => Err(sqlx::Error::Protocol("the write-ahead log could not be written back".into())),
    }
}

/// Deletes a folder made by [`Stopped::keep`]. The image has no shell to do that with, and it holds data of a kita.
pub fn discard(db: &Path, name: &str) -> Result<String, String> {
    let kept = |n: &str| n.strip_prefix(KEPT).is_some_and(|d| d.len() == 16 && d.bytes().all(|b| b.is_ascii_alphanumeric()));
    let folder = folder_of(db);
    // the full path, as the restore printed it, or only the name
    let wanted = Path::new(name);
    let last = wanted.file_name().and_then(|n| n.to_str()).filter(|n| kept(n));
    let here = wanted.parent().is_none_or(|p| p.as_os_str().is_empty() || p == folder);
    let Some(dir) = last.filter(|_| here).map(|n| folder.join(n)).filter(|d| d.is_dir()) else {
        let mut there: Vec<String> =
            fs::read_dir(folder).into_iter().flatten().filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| kept(n)).collect();
        there.sort();
        let there = if there.is_empty() { "none".into() } else { there.join(", ") };
        return Err(format!("{name} is not a database kept by a restore. In {}: {there}", folder.display()));
    };
    fs::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(format!("Deleted {}", dir.display()))
}

#[cfg(test)]
pub mod tests {
    use sqlx::sqlite::SqliteJournalMode;

    use super::*;

    /// A folder like the volume of a kita; removed at the end
    pub struct Volume(pub PathBuf);
    impl Drop for Volume {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }
    impl Volume {
        pub fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kita-commands-{name}-{}", std::process::id()));
            fs::remove_dir_all(&dir).ok();
            private_dir(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
        pub fn db(&self) -> PathBuf {
            self.0.join("kita.db")
        }
        pub fn names(&self) -> Vec<String> {
            let mut n: Vec<String> = fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            n.sort();
            n
        }
    }

    async fn write(db: &Path, value: &str) -> SqliteConnection {
        let mut c =
            SqliteConnectOptions::new().filename(db).create_if_missing(true).journal_mode(SqliteJournalMode::Wal).connect().await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE TABLE t (v); INSERT INTO t VALUES ('{value}')"))).execute(&mut c).await.unwrap();
        c
    }

    pub async fn value(db: &Path) -> String {
        let mut c = SqliteConnectOptions::new().filename(db).connect().await.unwrap();
        let v = sqlx::query_scalar("SELECT v FROM t").fetch_one(&mut c).await.unwrap();
        c.close().await.unwrap();
        v
    }

    /// A database whose last changes are only in the `-wal`, as after a crash, and a new one
    async fn crashed(v: &Volume) -> PathBuf {
        let c = write(&v.0.join("live.db"), "old").await;
        for s in ["", "-wal", "-shm"] {
            fs::copy(part(&v.0.join("live.db"), s), part(&v.db(), s)).unwrap();
        }
        c.close().await.unwrap();
        fs::remove_file(v.0.join("live.db")).unwrap();
        let new = v.0.join("new.db");
        write(&new, "new").await.close().await.unwrap();
        fold(&new).await.unwrap();
        new
    }

    const NOW: jiff::Timestamp = jiff::Timestamp::UNIX_EPOCH;
    const FOLDER: &str = "before-restore-19700101T000000Z";

    #[tokio::test]
    async fn replaced_and_kept() {
        let v = Volume::new("swap");
        let new = crashed(&v).await;
        assert_eq!(v.names(), ["kita.db", "kita.db-shm", "kita.db-wal", "new.db"]);
        let stopped = Stopped::check(&v.db()).await.unwrap();
        let kept = stopped.keep(NOW).unwrap().unwrap();
        assert_eq!(kept, v.0.join(FOLDER));
        stopped.replace_with(&new, true).await.unwrap();
        assert_eq!(v.names(), [FOLDER, "kita.db"], "nothing of the old write-ahead log is left");
        assert_eq!((value(&v.db()).await, value(&kept.join("kita.db")).await), ("new".into(), "old".into()));

        for bad in ["kita.db", "..", "/", "before-restore-", "before-restore-../../x", "/tmp/before-restore-19700101T000000Z"] {
            assert!(discard(&v.db(), bad).unwrap_err().contains(FOLDER), "{bad}");
        }
        discard(&v.db(), kept.to_str().unwrap()).unwrap();
        assert_eq!(v.names(), ["kita.db"]);
    }

    /// Stopped after each step: the place always has a complete database, and a second run finishes the work
    #[tokio::test]
    async fn interrupted() {
        for steps in 0..3 {
            let v = Volume::new(&format!("interrupted-{steps}"));
            let new = crashed(&v).await;
            let mut stopped = Stopped::check(&v.db()).await.unwrap();
            if steps > 0 {
                stopped.keep(NOW).unwrap();
            }
            if steps > 1 {
                stopped.fold().await.unwrap();
                assert!(!exists(&part(&v.db(), "-wal")));
            }
            drop(stopped);
            let copy = Volume::new(&format!("interrupted-{steps}-look"));
            for s in PARTS.iter().filter(|s| exists(&part(&v.db(), s))) {
                fs::copy(part(&v.db(), s), part(&copy.db(), s)).unwrap();
            }
            assert_eq!(value(&copy.db()).await, "old", "after step {steps}");

            let stopped = Stopped::check(&v.db()).await.unwrap();
            let kept = stopped.keep(NOW + jiff::SignedDuration::from_secs(1)).unwrap().unwrap();
            stopped.replace_with(&new, true).await.unwrap();
            assert_eq!((value(&v.db()).await, value(&kept.join("kita.db")).await), ("new".into(), "old".into()));
        }
    }

    #[tokio::test]
    async fn a_failure_leaves_the_old_database() {
        let v = Volume::new("failure");
        crashed(&v).await;
        let stopped = Stopped::check(&v.db()).await.unwrap();
        assert!(stopped.replace_with(&v.0.join("missing.db"), true).await.is_err());
        assert_eq!(value(&v.db()).await, "old");
        // the folder of the same second is there already: refused before anything is changed
        fs::create_dir(v.0.join(FOLDER)).unwrap();
        assert!(Stopped::check(&v.db()).await.unwrap().keep(NOW).unwrap_err().contains("Nothing was replaced"));
    }

    #[tokio::test]
    async fn a_damaged_or_missing_database_is_replaced_too() {
        let v = Volume::new("damaged");
        let new = crashed(&v).await;
        fs::write(v.db(), "no database at all, but long enough to be looked at").unwrap();
        fs::write(part(&v.db(), "-wal"), "damaged, too").unwrap();
        let mut stopped = Stopped::check(&v.db()).await.unwrap();
        let kept = stopped.keep(NOW).unwrap().unwrap();
        assert!(stopped.fold().await.is_err());
        stopped.replace_with(&new, true).await.unwrap();
        assert_eq!(value(&v.db()).await, "new");
        assert!(
            fs::read(kept.join("kita.db")).unwrap().starts_with(b"no database")
                && fs::read(kept.join("kita.db-wal")).unwrap() == b"damaged, too"
        );

        let v = Volume::new("missing");
        write(&v.0.join("new.db"), "new").await.close().await.unwrap();
        let stopped = Stopped::check(&v.db()).await.unwrap();
        assert_eq!(stopped.keep(NOW).unwrap(), None);
        stopped.replace_with(&v.0.join("new.db"), false).await.unwrap();
        assert_eq!(value(&v.db()).await, "new");
    }

    /// Locks don't count within one process, so another one holds the database, see `other_process_is_noticed`
    #[tokio::test]
    async fn hold_open() {
        let Ok(db) = std::env::var("KITA_TEST_HOLD") else { return };
        let c = write(Path::new(&db), "held").await;
        fs::write(part(Path::new(&db), ".ready"), "").unwrap();
        io::Read::read(&mut io::stdin(), &mut [0]).unwrap();
        c.close().await.unwrap();
    }

    #[tokio::test]
    async fn other_process_is_noticed() {
        let v = Volume::new("other");
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "commands::swap::tests::hold_open"])
            .env("KITA_TEST_HOLD", v.db())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        while !exists(&part(&v.db(), ".ready")) {
            assert!(child.try_wait().unwrap().is_none());
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        // at rest, no transaction, no lease: the open connection alone is enough
        assert!(Stopped::check(&v.db()).await.err().unwrap().contains("is in use"));
        drop(child.stdin.take());
        child.wait().unwrap();
        Stopped::check(&v.db()).await.unwrap();
    }

    #[tokio::test]
    async fn the_lease_of_a_server_is_noticed() {
        let v = Volume::new("lease");
        let mut c = write(&v.db(), "x").await;
        sqlx::raw_sql(
            "CREATE TABLE job_leases (name TEXT PRIMARY KEY, holder TEXT, expires_at TEXT);
             INSERT INTO job_leases VALUES ('zeitplaner', '1-a', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+80 seconds'))",
        )
        .execute(&mut c)
        .await
        .unwrap();
        assert!(Stopped::check(&v.db()).await.is_err());
        sqlx::raw_sql("UPDATE job_leases SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 seconds')")
            .execute(&mut c)
            .await
            .unwrap();
        c.close().await.unwrap();
        Stopped::check(&v.db()).await.unwrap();
    }
}
