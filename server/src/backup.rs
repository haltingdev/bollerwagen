//! Backups for a kita that hosts itself (docs/backup.md):
//!
//! - Database: `VACUUM INTO` → `integrity_check` → zstd → age (the server only has public keys) → backup storage
//! - Files: incremental, each encrypted on its own; the object is named by the SHA-256 of its storage key
//! - Rotation: 14 daily / 8 weekly / 6 monthly; of every other kind the 3 newest (≤ 30 days); nothing older than 6 months
//!
//! Restoring needs the private key, which never lies on the server: `commands/backup.rs`. On a hosting platform the
//! platform makes the backups; there this module stays off without `BACKUP_*`.

use std::collections::{BTreeSet, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use age_core::format::{FileKey, Stanza};
use age_core::secrecy::ExposeSecret;
use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use bytes::Bytes;
use chacha20poly1305::ChaCha20Poly1305;
use chacha20poly1305::aead::{Aead, KeyInit};
use fundament_files::store::{KeyHint, Store};
use futures_util::future::{BoxFuture, Shared};
use futures_util::{FutureExt, TryStreamExt};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan, ZonedDateTime};
use object_store::{ObjectStore, ObjectStoreExt, PutPayload};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::dates::berlin;
use crate::notifications::{NotifyInput, notify};
use crate::{ApiError, AppState, audit, auth};

type Error = Box<dyn std::error::Error + Send + Sync>;
type Result<T, E = Error> = std::result::Result<T, E>;

fn iso(t: Timestamp) -> String {
    crate::iso_ms(t.as_millisecond())
}

// --- Format -----------------------------------------------------------------------------

pub const KINDS: &[&str] = &["daily", "manual", "migration", "pre-update", "pre-restore"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexDb {
    pub key: String,
    pub sha256: String,
    pub size: u64,
}

/// Readable index of a complete backup (`F` = object names), or its encrypted manifest (`F` = files)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document<F> {
    pub id: String,
    pub kind: String,
    pub created_at: String,
    pub migrations: i64,
    pub db: IndexDb,
    pub manifest: String,
    pub files: Vec<F>,
    #[serde(default)]
    pub missing_files: u64,
}
pub type Index = Document<String>;
pub type Manifest = Document<ManifestFile>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFile {
    pub storage_key: String,
    pub object: String,
    /// Checksum of the content; for confidential files (`encrypted`) of the decrypted content
    pub sha256: String,
    pub content_type: String,
    pub encrypted: bool,
}

pub fn sha256_hex(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}
pub fn file_object(storage_key: &str) -> String {
    format!("files/{}.age", sha256_hex(storage_key.as_bytes()))
}
pub fn db_key(id: &str) -> String {
    format!("db/{id}.sqlite.zst.age")
}
pub fn manifest_key(id: &str) -> String {
    format!("manifest/{id}.json.age")
}
pub fn index_key(id: &str) -> String {
    format!("index/{id}.json")
}

/// 2026-11-14T02:30:00Z + daily → `20261114T023000Z-daily` (sorts by time)
fn backup_id(at: Timestamp, kind: &str) -> String {
    format!("{}-{kind}", at.strftime("%Y%m%dT%H%M%SZ"))
}

pub fn parse_id(id: &str) -> Option<(Timestamp, &str)> {
    let (stamp, kind) = id.split_once('-')?;
    let shape = stamp.len() == 16
        && stamp.bytes().enumerate().all(|(i, b)| match i {
            8 => b == b'T',
            15 => b == b'Z',
            _ => b.is_ascii_digit(),
        });
    if !shape || !KINDS.contains(&kind) {
        return None;
    }
    let at = jiff::civil::DateTime::strptime("%Y%m%dT%H%M%SZ", stamp).ok()?.to_zoned_datetime(TimeZone::UTC).ok()?;
    Some((at.timestamp(), kind))
}

// --- Encryption -------------------------------------------------------------------------

/// Recipient `age1yubikey1…` (stanza `piv-p256` as in age-plugin-yubikey): encrypting only needs the public key,
/// decrypting only works with the YubiKey
struct PivP256 {
    point: p256::PublicKey,
    compressed: Vec<u8>,
}

const YUBIKEY_HRP: &str = "age1yubikey";

impl PivP256 {
    fn parse(s: &str) -> Result<Self, String> {
        let bad = || format!("Not a valid YubiKey recipient: {}…", s.chars().take(20).collect::<String>());
        let lower = s.to_lowercase();
        let parsed = bech32::primitives::decode::CheckedHrpstring::new::<bech32::Bech32>(&lower).map_err(|_| bad())?;
        let compressed: Vec<u8> = parsed.byte_iter().collect();
        if parsed.hrp().as_str() != YUBIKEY_HRP || compressed.len() != 33 {
            return Err(bad());
        }
        let point = p256::PublicKey::from_sec1_bytes(&compressed).map_err(|_| bad())?;
        Ok(Self { point, compressed })
    }
}

fn piv_wrap_key(shared: &[u8], epk: &[u8], pk: &[u8]) -> [u8; 32] {
    let mut key = [0; 32];
    hkdf::Hkdf::<Sha256>::new(Some(&[epk, pk].concat()), shared).expand(b"piv-p256", &mut key).expect("32 bytes");
    key
}

impl age::Recipient for PivP256 {
    fn wrap_file_key(
        &self,
        file_key: &FileKey,
    ) -> std::result::Result<(Vec<Stanza>, std::collections::HashSet<String>), age::EncryptError> {
        let secret = p256::ecdh::EphemeralSecret::generate();
        let epk = secret.public_key().to_sec1_point(true);
        let shared = secret.diffie_hellman(&self.point);
        let key = piv_wrap_key(shared.raw_secret_bytes(), epk.as_bytes(), &self.compressed);
        // the key is used only once (a new epk per file), hence nonce 0 as in the plugin
        let body = ChaCha20Poly1305::new(&key.into())
            .encrypt(&[0u8; 12].into(), file_key.expose_secret().as_slice())
            .map_err(|_| age::EncryptError::Io(std::io::Error::other("piv-p256")))?;
        let args = vec![STANDARD_NO_PAD.encode(&Sha256::digest(&self.compressed)[..4]), STANDARD_NO_PAD.encode(epk.as_bytes())];
        Ok((vec![Stanza { tag: "piv-p256".into(), args, body }], HashSet::new()))
    }
}

pub type Recipients = Vec<Box<dyn age::Recipient + Send + Sync>>;

/// Separated by commas, spaces or line breaks; `#` starts a comment. Only `age1…` (X25519) and `age1yubikey1…`: other text
/// is ignored, a broken recipient stops the start.
#[expect(deprecated, reason = "X25519 is the format of the backups and of the keys the kitas have (docs/backup.md)")]
pub fn parse_recipients(text: &str) -> Result<Recipients, String> {
    text.lines()
        .map(|l| l.split('#').next().unwrap_or_default())
        .flat_map(|l| l.split(|c: char| c.is_whitespace() || c == ','))
        .filter(|r| r.starts_with("age1"))
        .map(|r| -> Result<Box<dyn age::Recipient + Send + Sync>, String> {
            if r.starts_with("age1yubikey1") {
                return Ok(Box::new(PivP256::parse(r)?));
            }
            let x: age::x25519::Recipient =
                r.parse().map_err(|e| format!("Not a valid age recipient {}…: {e}", r.chars().take(12).collect::<String>()))?;
            Ok(Box::new(x))
        })
        .collect()
}

/// Reads `source` piece by piece through age (and zstd before it): only the encrypted result is in memory
pub fn seal(recipients: &Recipients, mut source: impl std::io::Read, compress: bool) -> Result<Vec<u8>> {
    let enc = age::Encryptor::with_recipients(recipients.iter().map(|r| &**r as &dyn age::Recipient))?;
    let mut w = enc.wrap_output(Vec::new())?;
    if compress {
        let mut z = zstd::Encoder::new(&mut w, zstd::DEFAULT_COMPRESSION_LEVEL)?;
        std::io::copy(&mut source, &mut z)?;
        z.finish()?;
    } else {
        std::io::copy(&mut source, &mut w)?;
    }
    w.flush()?;
    Ok(w.finish()?)
}

async fn seal_bytes(recipients: &Arc<Recipients>, body: impl AsRef<[u8]> + Send + 'static) -> Result<Vec<u8>> {
    let r = recipients.clone();
    tokio::task::spawn_blocking(move || seal(&r, body.as_ref(), false)).await?
}

// --- Backup storage ---------------------------------------------------------------------

/// Storage of its own, separate from the files of the app. Everything in it is encrypted already.
pub struct Zone {
    kind: &'static str,
    inner: Arc<dyn ObjectStore>,
}

impl Zone {
    #[cfg(test)]
    fn memory() -> Self {
        Self { kind: "memory", inner: Arc::new(object_store::memory::InMemory::new()) }
    }

    pub fn local(dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        Ok(Self { kind: "local", inner: Arc::new(object_store::local::LocalFileSystem::new_with_prefix(dir.canonicalize()?)?) })
    }

    /// BACKUP_S3_ENDPOINT (+ BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY, optionally
    /// BACKUP_S3_REGION) or BACKUP_DIR; None without either
    pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Result<Option<Self>> {
        if let Some(endpoint) = env("BACKUP_S3_ENDPOINT") {
            let s3 = object_store::aws::AmazonS3Builder::new()
                .with_bucket_name(env("BACKUP_S3_BUCKET").unwrap_or_else(|| "kita-backup".into()))
                .with_region(env("BACKUP_S3_REGION").unwrap_or_else(|| "auto".into()))
                .with_endpoint(&endpoint)
                .with_allow_http(endpoint.starts_with("http://"))
                .with_virtual_hosted_style_request(false)
                .with_access_key_id(env("BACKUP_S3_ACCESS_KEY_ID").unwrap_or_default())
                .with_secret_access_key(env("BACKUP_S3_SECRET_ACCESS_KEY").unwrap_or_default())
                // a checksum per object: required by buckets with object lock, and the storage checks the transfer with it
                .with_checksum_algorithm(object_store::aws::Checksum::SHA256)
                .build()?;
            return Ok(Some(Self { kind: "s3", inner: Arc::new(s3) }));
        }
        env("BACKUP_DIR").map(|d| Self::local(Path::new(&d))).transpose()
    }

    async fn put(&self, key: &str, body: Vec<u8>) -> Result<()> {
        self.inner.put(&key.into(), PutPayload::from_bytes(Bytes::from(body))).await?;
        Ok(())
    }
    pub async fn get(&self, key: &str) -> Result<Bytes> {
        Ok(self.inner.get(&key.into()).await?.bytes().await?)
    }
    /// The beginning of an object, enough for the header of an age file
    pub async fn start_of(&self, key: &str) -> Result<Bytes> {
        let options = object_store::GetOptions { range: Some((0..64 * 1024).into()), ..Default::default() };
        Ok(self.inner.get_opts(&key.into(), options).await?.bytes().await?)
    }
    /// The backups below a folder, for storage that several kitas share
    pub fn below(self, folder: &str) -> Self {
        Self { kind: self.kind, inner: Arc::new(object_store::prefix::PrefixStore::new(self.inner, folder)) }
    }
    async fn delete(&self, key: &str) -> Result<()> {
        match self.inner.delete(&key.into()).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
    /// all keys in this folder (`index`, `db`, `manifest`, `files`)
    async fn list(&self, folder: &str) -> Result<Vec<String>> {
        Ok(self.inner.list(Some(&folder.into())).map_ok(|o| o.location.to_string()).try_collect().await?)
    }
}

// --- Retention --------------------------------------------------------------------------

const DAILY: usize = 14;
const WEEKLY: usize = 8;
const MONTHLY: usize = 6;
/// per kind except `daily`
const EXTRA: usize = 3;
const EXTRA_DAYS: i64 = 30;
const MAX_MONTHS: i64 = 6;
const DAY_MS: i64 = 86_400_000;
const HOUR_MS: i64 = 3_600_000;

fn retention() -> Value {
    json!({ "daily": DAILY, "weekly": WEEKLY, "monthly": MONTHLY, "extra": EXTRA, "extraDays": EXTRA_DAYS, "maxMonths": MAX_MONTHS })
}

/// Six months ago. If the target month has no such day, the excess counts on (31 August → 3 March).
fn cutoff(now: Timestamp) -> Timestamp {
    let z = now.to_zoned_datetime(TimeZone::UTC);
    let day = i64::from(z.day());
    let first = &z - (day - 1).days();
    let then = &(&first - MAX_MONTHS.months()) + (day - 1).days();
    then.timestamp()
}

/// Which backups stay? Of the daily ones the newest per day, week and month (Berlin time); all other kinds count
/// separately, so that they push out no daily one. Nothing stays longer than 6 months.
fn to_keep<'a>(ids: impl Iterator<Item = &'a str>, now: Timestamp) -> HashSet<String> {
    let oldest = cutoff(now);
    let mut parsed: Vec<(&str, Timestamp, &str)> =
        ids.filter_map(|id| parse_id(id).map(|(at, kind)| (id, at, kind))).filter(|p| p.1 >= oldest).collect();
    parsed.sort_by(|a, b| b.0.cmp(a.0));
    let mut keep = HashSet::new();
    let mut newest_per = |key: &dyn Fn(&ZonedDateTime) -> String, n: usize| {
        let mut seen = HashSet::new();
        for (id, at, _) in parsed.iter().filter(|p| p.2 == "daily") {
            let k = key(&berlin(*at));
            if seen.contains(&k) {
                continue;
            }
            if seen.len() >= n {
                break;
            }
            seen.insert(k);
            keep.insert(id.to_string());
        }
    };
    newest_per(&|z| z.date().to_string(), DAILY);
    newest_per(
        &|z| {
            let w = z.date().iso_week_date();
            format!("{}-W{}", w.year(), w.week())
        },
        WEEKLY,
    );
    newest_per(&|z| z.strftime("%Y-%m").to_string(), MONTHLY);
    for kind in KINDS.iter().filter(|k| **k != "daily") {
        keep.extend(
            parsed
                .iter()
                .filter(|p| p.2 == *kind && now.as_millisecond() - p.1.as_millisecond() <= EXTRA_DAYS * DAY_MS)
                .take(EXTRA)
                .map(|p| p.0.to_string()),
        );
    }
    keep
}

/// Complete backups, newest first. An index that can't be read is skipped; with `strict` it is an error: whoever deletes
/// afterwards has to know all of them.
pub async fn list_backups(zone: &Zone, strict: bool) -> Result<Vec<Index>> {
    let mut out = Vec::new();
    for key in zone.list("index").await? {
        let read = async { Ok::<Index, Error>(serde_json::from_slice(&zone.get(&key).await?)?) };
        match read.await {
            Ok(i) => out.push(i),
            Err(e) if strict => return Err(format!("Index {key} not readable: {e}").into()),
            Err(e) => tracing::warn!(key, error = %e, "Backup: index not readable"),
        }
    }
    out.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(out)
}

/// Deletes expired backups, remains of interrupted runs (older than a day) and files no longer needed. If a single index
/// can't be read, nothing is deleted: its backup would look like an interrupted run.
async fn rotate(zone: &Zone, now: Timestamp) -> Result<()> {
    let indexes = list_backups(zone, true).await?;
    let keep = to_keep(indexes.iter().map(|i| i.id.as_str()), now);
    let (kept, expired): (Vec<_>, Vec<_>) = indexes.into_iter().partition(|i| keep.contains(&i.id));
    for i in &expired {
        // the index first: without it the backup counts as incomplete
        zone.delete(&index_key(&i.id)).await?;
        zone.delete(&i.db.key).await?;
        zone.delete(&i.manifest).await?;
    }
    for (folder, suffix) in [("db", ".sqlite.zst.age"), ("manifest", ".json.age")] {
        for key in zone.list(folder).await? {
            let id = key.strip_prefix(folder).and_then(|k| k.strip_prefix('/')).unwrap_or(&key);
            let id = id.strip_suffix(suffix).unwrap_or(id);
            let fresh = parse_id(id).is_some_and(|(at, _)| now.as_millisecond() - at.as_millisecond() < DAY_MS);
            if !keep.contains(id) && !fresh {
                zone.delete(&key).await?;
            }
        }
    }
    let needed: HashSet<&str> = kept.iter().flat_map(|i| i.files.iter().map(String::as_str)).collect();
    for key in zone.list("files").await? {
        if !needed.contains(key.as_str()) {
            zone.delete(&key).await?;
        }
    }
    Ok(())
}

// --- Snapshot and backup ------------------------------------------------------------------

/// Readable copy of the database; it disappears with the value, also after an error or an abort
struct TempDb(PathBuf);
impl Drop for TempDb {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut p = self.0.clone().into_os_string();
            p.push(suffix);
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Copies a backup left behind when it was killed: readable data that nothing would ever remove. A day is longer than
/// any backup runs.
fn sweep_copies(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name();
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|d| d.as_secs() > 86_400);
        if old && name.to_str().is_some_and(|n| n.starts_with(".backup-") && n.contains(".sqlite")) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

struct Snapshot {
    file: TempDb,
    migrations: i64,
    /// (storage key, SHA-256, type, encrypted by the app)
    files: Vec<(String, String, String, bool)>,
}

/// Consistent copy of the running database. It lies beside the database (on the volume), so that nothing readable is
/// written anywhere else.
async fn snapshot(db: &SqlitePool, db_path: &str) -> Result<Snapshot> {
    let dir = Path::new(db_path).parent().map(Path::to_path_buf).unwrap_or_default();
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    sweep_copies(&dir);
    let file = TempDb(dir.join(format!(".backup-{}-{nonce}.sqlite", std::process::id())));
    sqlx::query("VACUUM INTO ?").bind(file.0.to_str().ok_or("The path of the database is not UTF-8")?).execute(db).await?;
    let options = sqlx::sqlite::SqliteConnectOptions::new().filename(&file.0).read_only(true);
    let mut copy = <sqlx::SqliteConnection as sqlx::Connection>::connect_with(&options).await?;
    let read = async {
        let check: String = sqlx::query_scalar("PRAGMA integrity_check(1)").fetch_one(&mut copy).await?;
        if check != "ok" {
            return Err(format!("integrity_check: {check}").into());
        }
        let tables: Vec<String> = sqlx::query_scalar("SELECT name FROM sqlite_master WHERE type = 'table'").fetch_all(&mut copy).await?;
        let has = |t: &str| tables.iter().any(|x| x == t);
        let migrations = if has("__drizzle_migrations") {
            sqlx::query_scalar("SELECT count(*) FROM __drizzle_migrations").fetch_one(&mut copy).await?
        } else {
            0
        };
        // list of files from the copy itself, so it fits exactly what is backed up
        let files = if has("files") {
            sqlx::query_as("SELECT storage_key, sha256, content_type, encrypted FROM files").fetch_all(&mut copy).await?
        } else {
            Vec::new()
        };
        Ok::<_, Error>((migrations, files))
    }
    .await;
    let _ = sqlx::Connection::close(copy).await;
    let (migrations, files) = read?;
    Ok(Snapshot { file, migrations, files })
}

/// Where backups go, and for whom
pub struct Target {
    pub zone: Zone,
    /// file storage of the app (source of the files)
    pub files: Store,
    pub recipients: Arc<Recipients>,
}

/// BACKUP_*: storage and recipients belong together; None without both
pub fn target_from_env(files: &Store) -> Result<Option<Target>, String> {
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
    let zone = Zone::from_env(env).map_err(|e| format!("Backup storage not usable: {e}"))?;
    let recipients = parse_recipients(&env("BACKUP_AGE_RECIPIENTS").unwrap_or_default())?;
    match zone {
        Some(zone) if !recipients.is_empty() => {
            tracing::info!(zone = zone.kind, recipients = recipients.len(), "Backups");
            Ok(Some(Target { zone, files: files.clone(), recipients: Arc::new(recipients) }))
        }
        None if recipients.is_empty() => Ok(None),
        _ => {
            Err("Backups are set up incompletely: the storage (BACKUP_S3_ENDPOINT or BACKUP_DIR) and BACKUP_AGE_RECIPIENTS belong together"
                .into())
        }
    }
}

/// Writes a complete backup, then rotates
pub async fn run_backup(db: &SqlitePool, db_path: &str, t: &Target, kind: &str, now: Timestamp) -> Result<Index> {
    let id = backup_id(now, kind);
    let snap = snapshot(db, db_path).await?;
    let (recipients, file) = (t.recipients.clone(), snap.file);
    let cipher = tokio::task::spawn_blocking(move || seal(&recipients, std::fs::File::open(&file.0)?, true)).await??;
    let db_entry = IndexDb { key: db_key(&id), sha256: sha256_hex(&cipher), size: cipher.len() as u64 };
    t.zone.put(&db_entry.key, cipher).await?;

    // files: only new ones are uploaded (objects never change, a new version has a new key)
    let mut existing: HashSet<String> = t.zone.list("files").await?.into_iter().collect();
    let mut files = Vec::new();
    let mut missing_files = 0;
    for (storage_key, sha256, content_type, encrypted) in snap.files {
        let object = file_object(&storage_key);
        if !existing.contains(&object) {
            // KeyHint::Unknown: before a migration the column sse_key_id may be missing
            let body = match t.files.get(&storage_key, KeyHint::Unknown).await {
                Ok(b) => b,
                Err(e) => {
                    missing_files += 1;
                    tracing::warn!(object, error = %e, "Backup: a file is missing in the storage");
                    continue;
                }
            };
            t.zone.put(&object, seal_bytes(&t.recipients, body).await?).await?;
            existing.insert(object.clone());
        }
        files.push(ManifestFile { storage_key, object, sha256, content_type, encrypted });
    }

    let manifest = Manifest {
        id: id.clone(),
        kind: kind.into(),
        created_at: iso(now),
        migrations: snap.migrations,
        db: db_entry,
        manifest: manifest_key(&id),
        files,
        missing_files,
    };
    let sealed = seal_bytes(&t.recipients, serde_json::to_vec(&manifest)?).await?;
    t.zone.put(&manifest.manifest, sealed).await?;
    let index = Index {
        files: manifest.files.into_iter().map(|f| f.object).collect(),
        id: manifest.id,
        kind: manifest.kind,
        created_at: manifest.created_at,
        migrations: manifest.migrations,
        db: manifest.db,
        manifest: manifest.manifest,
        missing_files,
    };
    // last: only the index makes the backup complete
    t.zone.put(&index_key(&id), serde_json::to_vec_pretty(&index)?).await?;
    // the backup is done; it stays valid if cleaning up fails
    if let Err(e) = rotate(&t.zone, now).await {
        tracing::warn!(error = %e, "Backup: rotation skipped");
    }
    Ok(index)
}

/// Backup before migrations (`kind` = migration). Nothing happens without a database or a pending migration.
pub async fn before_migrations(path: &str, migrations: &crate::db::Migrations, t: &Target) -> Result<()> {
    if path == ":memory:" || !Path::new(path).exists() {
        return Ok(());
    }
    let pool = fundament_db::open(Path::new(path), &fundament_db::PoolOptions::default()).await?;
    let run = async {
        let has: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations')")
                .fetch_one(&pool)
                .await?;
        if !has {
            return Ok(());
        }
        let last = crate::db::applied(&pool).await?.1;
        let pending = migrations.list.iter().filter(|m| last.is_none_or(|l| m.when > l)).count();
        if pending > 0 {
            let index = run_backup(&pool, path, t, "migration", Timestamp::now()).await?;
            tracing::info!(pending, id = index.id, "Backup before migrations");
        }
        Ok(())
    }
    .await;
    pool.close().await;
    run
}

// --- Schedule, status, warnings -----------------------------------------------------------

const STATUS_KEY: &str = "backupStatus";

async fn read_status(db: &SqlitePool) -> Result<Map<String, Value>, sqlx::Error> {
    let row: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?").bind(STATUS_KEY).fetch_optional(db).await?;
    Ok(row.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
}

/// Sets fields (`Some`) or removes them (`None`), the rest stays
async fn patch_status(db: &SqlitePool, patch: &[(&str, Option<String>)]) -> Result<Map<String, Value>, sqlx::Error> {
    let mut s = read_status(db).await?;
    for (k, v) in patch {
        match v {
            Some(v) => s.insert((*k).into(), json!(v)),
            None => s.shift_remove(*k),
        };
    }
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(STATUS_KEY)
        .bind(Value::Object(s.clone()).to_string())
        .execute(db)
        .await?;
    Ok(s)
}

fn time_of(s: &Map<String, Value>, key: &str) -> Option<Timestamp> {
    s.get(key)?.as_str()?.parse().ok()
}

type Running = Shared<BoxFuture<'static, Result<Arc<Index>, String>>>;

pub struct Service {
    target: Arc<Target>,
    running: Mutex<Option<Running>>,
}

impl Service {
    pub fn new(target: Target) -> Self {
        Self { target: Arc::new(target), running: Mutex::default() }
    }

    fn current(&self) -> Option<Running> {
        // a finished run no longer counts
        self.running.lock().expect("backup").clone().filter(|r| r.peek().is_none())
    }

    /// Backup now; if one is running, waits for that one. It runs as a task of its own and goes on when the request is
    /// aborted.
    pub async fn run(&self, db: &SqlitePool, db_path: &str, kind: &'static str, now: Timestamp) -> Result<Arc<Index>, String> {
        let run = {
            let mut slot = self.running.lock().expect("backup");
            match slot.as_ref().filter(|r| r.peek().is_none()) {
                Some(r) => r.clone(),
                None => {
                    let (target, db, db_path) = (self.target.clone(), db.clone(), db_path.to_string());
                    let task = tokio::spawn(async move { recorded(&db, &db_path, &target, kind, now).await });
                    let r: Running = async move { task.await.unwrap_or_else(|e| Err(e.to_string())) }.boxed().shared();
                    *slot = Some(r.clone());
                    r
                }
            }
        };
        run.await
    }

    /// Called by the scheduler every 15 minutes; idempotent. Daily from 02:30 (Berlin), after an error at most once an hour.
    pub async fn tick(&self, state: &AppState, now: Timestamp) -> Result<(), ApiError> {
        let db = state.db().await;
        let mut status = read_status(&db).await?;
        if !status.contains_key("since") {
            status = patch_status(&db, &[("since", Some(iso(now)))]).await?;
        }
        let within = |s: &Map<String, Value>, key: &str, hours: i64| {
            time_of(s, key).is_some_and(|t| now.as_millisecond() - t.as_millisecond() < hours * HOUR_MS)
        };
        let local = berlin(now);
        let done_today = time_of(&status, "lastDailyAt").is_some_and(|t| berlin(t).date() == local.date());
        let due = (local.hour(), local.minute()) >= (2, 30) && !done_today;
        if due
            && !within(&status, "lastAttemptAt", 1)
            && self.current().is_none()
            && let Err(e) = self.run(&db, &state.db_path, "daily", now).await
        {
            tracing::error!(error = e, "Backup failed");
            if !within(&read_status(&db).await?, "failureMailAt", 24) {
                let text = format!("Die tägliche Sicherung ist fehlgeschlagen: {e}. Sie wird stündlich erneut versucht.");
                alert_admins(state, &db, "backup.failed", "Datensicherung fehlgeschlagen", text).await?;
                patch_status(&db, &[("failureMailAt", Some(iso(now)))]).await?;
            }
        }
        // no successful backup for more than 48 hours
        status = read_status(&db).await?;
        let last = time_of(&status, "lastSuccessAt");
        let stale = last.or_else(|| time_of(&status, "since")).is_some_and(|t| now.as_millisecond() - t.as_millisecond() > 48 * HOUR_MS);
        if stale && !within(&status, "staleMailAt", 24) {
            let text = match last {
                Some(t) => format!("Die letzte erfolgreiche Sicherung ist vom {}.", berlin(t).strftime("%-d.%-m.%Y, %H:%M:%S")),
                None => "Es gibt noch keine erfolgreiche Sicherung.".into(),
            };
            alert_admins(state, &db, "backup.stale", "Seit über 48 Stunden keine Datensicherung", text).await?;
            patch_status(&db, &[("staleMailAt", Some(iso(now)))]).await?;
        }
        Ok(())
    }
}

/// Error text for the board and the mail: without the XML answer of the storage, only with its error code
pub fn short(e: &str) -> String {
    let head = e.split(": <?xml").next().unwrap_or(e);
    let code = e.split_once("<Code>").and_then(|(_, rest)| rest.split_once("</Code>")).map(|(c, _)| format!(" ({c})"));
    format!("{head}{}", code.unwrap_or_default()).chars().take(500).collect()
}

/// One run, noted in `backupStatus`
async fn recorded(db: &SqlitePool, db_path: &str, t: &Target, kind: &str, now: Timestamp) -> Result<Arc<Index>, String> {
    let text = |e: Error| short(&e.to_string());
    patch_status(db, &[("lastAttemptAt", Some(iso(now)))]).await.map_err(|e| text(e.into()))?;
    match run_backup(db, db_path, t, kind, now).await {
        Ok(index) => {
            let mut patch = vec![
                ("lastSuccessAt", Some(index.created_at.clone())),
                ("lastSuccessId", Some(index.id.clone())),
                ("lastError", None),
                ("lastErrorAt", None),
            ];
            if kind == "daily" {
                patch.push(("lastDailyAt", Some(index.created_at.clone())));
            }
            patch_status(db, &patch).await.map_err(|e| text(e.into()))?;
            Ok(Arc::new(index))
        }
        Err(e) => {
            let e = text(e);
            if let Err(w) = patch_status(db, &[("lastErrorAt", Some(iso(now))), ("lastError", Some(e.clone()))]).await {
                tracing::error!(error = %w, "Status of the backup not saved");
            }
            Err(e)
        }
    }
}

/// All active people who manage the settings (board)
async fn alert_admins(state: &AppState, db: &SqlitePool, kind: &str, title: &str, body: String) -> Result<(), ApiError> {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM users WHERE active = 1").fetch_all(db).await?;
    let mut user_ids = BTreeSet::new();
    for id in ids {
        if auth::load_user(db, id).await?.is_some_and(|u| u.permissions.contains(&"settings.manage")) {
            user_ids.insert(id);
        }
    }
    notify(
        state,
        db,
        &NotifyInput {
            user_ids: user_ids.into_iter().collect(),
            category: "system".into(),
            kind: kind.into(),
            title: title.into(),
            body: Some(body),
            link: Some("/einstellungen/datensicherung".into()),
            ..NotifyInput::default()
        },
    )
    .await
}

// --- API ----------------------------------------------------------------------------------

/// GET /api/settings/backup – status and existing backups (only the index, no contents)
pub async fn read(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let status = read_status(&db).await?;
    // on a hosting platform the platform makes the backups
    let Some(b) = &state.backup else {
        return Ok(Json(json!({ "configured": false, "platform": state.on_platform, "status": status, "retention": retention() })));
    };
    let (backups, error) = match list_backups(&b.target.zone, false).await {
        Ok(l) => (l, None),
        Err(e) => (Vec::new(), Some(e.to_string())),
    };
    let backups: Vec<Value> = backups
        .iter()
        .map(|i| json!({ "id": i.id, "kind": i.kind, "createdAt": i.created_at, "size": i.db.size, "files": i.files.len(), "missingFiles": i.missing_files }))
        .collect();
    Ok(Json(json!({
        "configured": true,
        "store": b.target.zone.kind,
        "recipients": b.target.recipients.len(),
        "busy": b.current().is_some(),
        "status": status,
        "backups": backups,
        "listError": error,
        "retention": retention(),
    })))
}

/// POST /api/settings/backup – starts a backup at once (e.g. before larger changes)
pub async fn start(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let b = state.backup.as_ref().ok_or_else(|| ApiError::new(409, "Keine Backup-Zone eingerichtet"))?;
    let index = b
        .run(&db, &state.db_path, "manual", Timestamp::now())
        .await
        .map_err(|e| ApiError::new(502, format!("Sicherung fehlgeschlagen: {e}")))?;
    audit::write(&db, Some((me.id, &me.name)), "backup.manual", "settings", None, &format!("Datensicherung {} angestoßen", index.id))
        .await?;
    Ok(Json(json!({ "id": index.id, "files": index.files.len(), "missingFiles": index.missing_files })))
}

#[cfg(test)]
#[expect(deprecated, reason = "X25519 keys as on a live server")]
mod tests {
    use super::*;

    fn at(s: &str) -> Timestamp {
        s.parse().unwrap()
    }

    fn target(identity: &age::x25519::Identity) -> Target {
        let r = parse_recipients(&identity.to_public().to_string()).unwrap();
        Target { zone: Zone::memory(), files: Store::memory(), recipients: Arc::new(r) }
    }

    /// Database in a folder of its own, which disappears with the value
    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    impl Dir {
        fn db(&self) -> String {
            self.0.join("kita.db").display().to_string()
        }
    }
    async fn db(name: &str) -> (SqlitePool, Dir) {
        let dir = Dir(std::env::temp_dir().join(format!("kita-backup-{name}-{}", std::process::id())));
        let migrations = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        (crate::db::open(&dir.db(), &migrations).await.unwrap(), dir)
    }

    async fn add_file(db: &SqlitePool, t: &Target, key: &str, body: &str) {
        t.files.put(key, body.as_bytes().to_vec()).await.unwrap();
        sqlx::query("INSERT INTO files (storage_key, name, content_type, size, sha256) VALUES (?, 'x.txt', 'text/plain', ?, ?)")
            .bind(key)
            .bind(body.len() as i64)
            .bind(sha256_hex(body.as_bytes()))
            .execute(db)
            .await
            .unwrap();
    }

    async fn ids(t: &Target) -> Vec<String> {
        list_backups(&t.zone, true).await.unwrap().into_iter().map(|b| b.id).collect()
    }

    #[test]
    fn ids_and_cutoff() {
        assert_eq!(backup_id(at("2026-11-14T02:30:00.123Z"), "daily"), "20261114T023000Z-daily");
        assert_eq!(parse_id("20261114T023000Z-pre-update"), Some((at("2026-11-14T02:30:00Z"), "pre-update")));
        for bad in ["20261114T023000Z-x", "2026-daily", "20261314T023000Z-daily", "+0261114T02300Z-daily"] {
            assert_eq!(parse_id(bad), None, "{bad}");
        }
        assert_eq!(cutoff(at("2026-11-14T03:00:00Z")), at("2026-05-14T03:00:00Z"));
        // 31 February → 3 March
        assert_eq!(cutoff(at("2026-08-31T03:00:00Z")), at("2026-03-03T03:00:00Z"));
    }

    #[test]
    fn daily_weekly_monthly_and_extra_backups_stay() {
        let now = at("2026-11-14T03:00:00Z");
        let back =
            |days: i64, kind| backup_id(Timestamp::from_millisecond(now.as_millisecond() - days * DAY_MS - 1_800_000).unwrap(), kind);
        let mut all: Vec<String> = (0..400).map(|d| back(d, "daily")).collect();
        all.extend([1, 2, 3, 4, 40].map(|d| back(d, "migration")));
        let keep = to_keep(all.iter().map(String::as_str), now);
        assert!((0..14).all(|d| keep.contains(&back(d, "daily"))));
        let mut migrations: Vec<_> = keep.iter().filter(|k| k.ends_with("migration")).cloned().collect();
        migrations.sort();
        assert_eq!(migrations, [back(3, "migration"), back(2, "migration"), back(1, "migration")]);
        assert!(keep.iter().min().unwrap().as_str() >= "20260514");
        assert!(keep.len() > 17 && keep.len() <= 31);
    }

    #[test]
    fn short_errors() {
        assert_eq!(
            short("PUT … 403 Forbidden: <?xml version=\"1.0\"?><Error><Code>AccessDenied</Code><Message>x</Message>"),
            "PUT … 403 Forbidden (AccessDenied)"
        );
        assert_eq!(short("integrity_check: broken"), "integrity_check: broken");
    }

    #[test]
    fn recipients() {
        let x = age::x25519::Identity::generate().to_public().to_string();
        assert_eq!(parse_recipients(&format!("# live\n{x}, {x} # emergency\nssh-ed25519 AAA")).unwrap().len(), 2);
        assert_eq!(parse_recipients("").unwrap().len(), 0);
        assert!(parse_recipients("age1yubikey1qqqqqqqq").is_err());
        assert!(parse_recipients("age1broken").is_err());
    }

    /// The counterpart of the YubiKey, with a key in software
    #[test]
    fn yubikey_stanza() {
        let secret = p256::SecretKey::generate();
        let pk = secret.public_key().to_sec1_point(true);
        let text = bech32::encode::<bech32::Bech32>(bech32::Hrp::parse(YUBIKEY_HRP).unwrap(), pk.as_bytes()).unwrap();
        let r = PivP256::parse(&text).unwrap();
        let (stanzas, _) = age::Recipient::wrap_file_key(&r, &FileKey::new(Box::new([7; 16]))).unwrap();
        let s = &stanzas[0];
        assert_eq!((s.tag.as_str(), s.args.len(), s.args[1].len(), s.body.len()), ("piv-p256", 2, 44, 32));
        let epk = STANDARD_NO_PAD.decode(&s.args[1]).unwrap();
        let shared = p256::ecdh::diffie_hellman(secret.to_nonzero_scalar(), p256::PublicKey::from_sec1_bytes(&epk).unwrap().as_affine());
        let key = piv_wrap_key(shared.raw_secret_bytes(), &epk, pk.as_bytes());
        assert_eq!(ChaCha20Poly1305::new(&key.into()).decrypt(&[0u8; 12].into(), s.body.as_slice()).unwrap(), [7; 16]);
    }

    #[tokio::test]
    async fn encrypted_and_restorable() {
        let identity = age::x25519::Identity::generate();
        let (t, (db, dir)) = (target(&identity), db("format").await);
        sqlx::query("INSERT INTO users (email, name, password_hash) VALUES ('sample@example.org', 'Sample', 'x')")
            .execute(&db)
            .await
            .unwrap();
        add_file(&db, &t, "a/one", "content one").await;
        sqlx::query("INSERT INTO files (storage_key, name, content_type, size, sha256) VALUES ('gone', 'gone.txt', 'text/plain', 1, 'x')")
            .execute(&db)
            .await
            .unwrap();
        let index = run_backup(&db, &dir.db(), &t, "manual", at("2026-11-14T10:00:00Z")).await.unwrap();
        assert_eq!((index.files.clone(), index.missing_files), (vec![file_object("a/one")], 1));

        for folder in ["db", "manifest", "files"] {
            for key in t.zone.list(folder).await.unwrap() {
                assert!(t.zone.get(&key).await.unwrap().starts_with(b"age-encryption.org/v1\n"), "{key}");
            }
        }
        let cipher = t.zone.get(&index.db.key).await.unwrap();
        assert_eq!((sha256_hex(&cipher), cipher.len() as u64), (index.db.sha256.clone(), index.db.size));
        assert!(age::decrypt(&age::x25519::Identity::generate(), &cipher).is_err());
        let plain = zstd::decode_all(age::decrypt(&identity, &cipher).unwrap().as_slice()).unwrap();
        assert!(plain.starts_with(b"SQLite format 3\0"));
        assert!(plain.windows(18).any(|w| w == b"sample@example.org"));
        let manifest: Manifest =
            serde_json::from_slice(&age::decrypt(&identity, &t.zone.get(&index.manifest).await.unwrap()).unwrap()).unwrap();
        assert_eq!((manifest.files[0].storage_key.as_str(), manifest.files[0].encrypted), ("a/one", false));
        assert_eq!(age::decrypt(&identity, &t.zone.get(&index.files[0]).await.unwrap()).unwrap(), b"content one");
        let left: Vec<_> = std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n.contains("backup"))
            .collect();
        assert!(left.is_empty(), "a readable copy is still there: {left:?}");
    }

    #[tokio::test]
    async fn files_once_and_rotation() {
        let (t, (db, dir)) = (target(&age::x25519::Identity::generate()), db("rotation").await);
        add_file(&db, &t, "k1", "one").await;
        let path = dir.db();
        let run = |when: &'static str| run_backup(&db, &path, &t, "daily", at(when));
        run("2026-01-01T02:30:00Z").await.unwrap();
        let first = t.zone.get(&file_object("k1")).await.unwrap();
        run("2026-01-02T02:30:00Z").await.unwrap();
        assert_eq!(t.zone.get(&file_object("k1")).await.unwrap(), first, "not uploaded again");

        // one index can't be read: the backup succeeds, nothing is deleted
        let key = index_key("20260101T023000Z-daily");
        let good = t.zone.get(&key).await.unwrap();
        t.zone.put(&key, b"{".to_vec()).await.unwrap();
        sqlx::query("DELETE FROM files").execute(&db).await.unwrap();
        run("2026-09-01T02:30:00Z").await.unwrap();
        assert_eq!((t.zone.list("db").await.unwrap().len(), t.zone.list("files").await.unwrap().len()), (3, 1));

        // readable again: expired backups, remains and files no longer needed disappear
        t.zone.put(&key, good.to_vec()).await.unwrap();
        t.zone.put("db/20260830T023000Z-daily.sqlite.zst.age", vec![1]).await.unwrap();
        run("2026-09-02T02:30:00Z").await.unwrap();
        assert_eq!(ids(&t).await, ["20260902T023000Z-daily", "20260901T023000Z-daily"]);
        assert_eq!(
            (
                t.zone.list("db").await.unwrap().len(),
                t.zone.list("manifest").await.unwrap().len(),
                t.zone.list("files").await.unwrap().len()
            ),
            (2, 2, 0)
        );
    }

    #[tokio::test]
    async fn backup_only_before_pending_migrations() {
        let (t, (pool, dir)) = (target(&age::x25519::Identity::generate()), db("migration").await);
        let migrations = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        before_migrations(&dir.0.join("new.db").display().to_string(), &migrations, &t).await.unwrap();
        before_migrations(&dir.db(), &migrations, &t).await.unwrap();
        assert!(ids(&t).await.is_empty(), "nothing to migrate");
        sqlx::query("DELETE FROM __drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM __drizzle_migrations)")
            .execute(&pool)
            .await
            .unwrap();
        before_migrations(&dir.db(), &migrations, &t).await.unwrap();
        let made = ids(&t).await;
        assert_eq!((made.len(), made[0].ends_with("-migration")), (1, true), "{made:?}");
    }
}
