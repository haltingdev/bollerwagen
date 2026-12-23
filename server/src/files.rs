//! Files (ADR 7): uploads go through the server (size, type and content checked, virus scan), the content is in the store
//! of `fundament-files` (a folder, S3 with SSE-C, in memory in the test server), downloads are streamed by the server after
//! checking the permission, never by a signed link to the store. Confidential files (`?sensitive=1`) are encrypted with
//! the file key of the kita before they are stored (KKF1, ADR 13).
//!
//! Who may see a file is decided where it is used: attachments of subjects and the logo here, versions of documents, wiki
//! pages and job applications in their areas. A new use has to be added to `USES`, otherwise the clean-up deletes the
//! files.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicI64, Ordering};

use axum::Json;
use axum::body::Body;
use axum::extract::multipart::MultipartRejection;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use fundament_files::crypto::FileKeys;
use fundament_files::store::{KeyHint, Reencrypted, S3Config, Store, dated_key};
use fundament_files::upload::{StageError, Staged, content_matches, stage};
use fundament_files::{clamd::Clamd, clamd::Scan, content_disposition};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqliteExecutor, SqlitePool};

use crate::auth::{SessionUser, current_user, require_user};
use crate::vacation::id_list;
use crate::validate::{invalid, object};
use crate::{ApiError, AppState, audit, pdf, subjects};

pub const MAX_FILE_BYTES: u64 = 25 * 1024 * 1024;

/// Allowed types: images, PDF, Office/LibreOffice, text
const ALLOWED: &[(&str, &[&str])] = &[
    ("image/jpeg", &["jpg", "jpeg"]),
    ("image/png", &["png"]),
    ("image/webp", &["webp"]),
    ("image/gif", &["gif"]),
    ("image/heic", &["heic"]),
    ("application/pdf", &["pdf"]),
    ("text/plain", &["txt"]),
    ("text/csv", &["csv"]),
    ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", &["docx"]),
    ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", &["xlsx"]),
    ("application/vnd.openxmlformats-officedocument.presentationml.presentation", &["pptx"]),
    ("application/msword", &["doc"]),
    ("application/vnd.ms-excel", &["xls"]),
    ("application/vnd.oasis.opendocument.text", &["odt"]),
    ("application/vnd.oasis.opendocument.spreadsheet", &["ods"]),
];

/// The reported type if it fits the extension, otherwise that of the extension
fn allowed_type(reported: &str, ext: &str) -> Option<&'static str> {
    if let Some((t, _)) = ALLOWED.iter().find(|(t, exts)| *t == reported && exts.contains(&ext)) {
        return Some(t);
    }
    ALLOWED.iter().find(|(_, exts)| exts.contains(&ext)).map(|(t, _)| *t)
}

/// File name with path and control characters replaced, at most 200 characters; empty → „datei“
fn clean_name(name: &str) -> String {
    let n: String = name.chars().map(|c| if c == '/' || c == '\\' || (c as u32) < 0x20 { '_' } else { c }).take(200).collect();
    if n.is_empty() { "datei".into() } else { n }
}

/// Storage, keys and scanner of the kita
pub struct Files {
    pub store: Store,
    keys: Option<FileKeys>,
    scanner: Option<Clamd>,
    /// uploads wait here until they are checked
    tmp: PathBuf,
    /// how far the current round of SSE-C has come
    sse_cursor: AtomicI64,
}

impl Files {
    /// Test server: files in memory, a random file key, a virus scanner only with `CLAMAV_HOST`
    pub fn for_tests() -> Self {
        Self::for_tests_with(Store::memory())
    }

    pub fn for_tests_with(store: Store) -> Self {
        let spec = std::env::var("FILE_ENCRYPTION_KEYS").unwrap_or_else(|_| FileKeys::new_spec("test"));
        Self {
            store,
            keys: FileKeys::parse(&spec, "FILE_ENCRYPTION_KEYS").ok(),
            scanner: Clamd::from_env(),
            tmp: std::env::temp_dir().join("kita-uploads"),
            sse_cursor: AtomicI64::new(0),
        }
    }

    #[cfg(test)]
    pub fn seal_for_tests(&self, plain: &[u8]) -> Vec<u8> {
        self.keys.as_ref().unwrap().encrypt(plain)
    }

    /// S3 if S3_ENDPOINT is set (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, optionally S3_REGION, S3_PREFIX,
    /// S3_SSE_CUSTOMER_KEYS), otherwise the folder FILES_DIR (data/files). Not on a hosting platform
    /// (its instance id is set, `environment::platform_var`): there the server doesn't start without S3. FILE_ENCRYPTION_KEYS for confidential
    /// files, CLAMAV_HOST/CLAMAV_PORT for the virus scan (without its answer nothing is stored).
    /// `dev_keys`: folder of the key file used without `FILE_ENCRYPTION_KEYS`; never set in production.
    pub fn from_env(dev_keys: Option<&std::path::Path>) -> Result<Self, String> {
        Self::from_vars(|k| std::env::var(k).ok(), dev_keys)
    }

    fn from_vars(get: impl Fn(&str) -> Option<String>, dev_keys: Option<&std::path::Path>) -> Result<Self, String> {
        let env = |k: &str| get(k).filter(|v| !v.trim().is_empty());
        let store = match env("S3_ENDPOINT") {
            Some(endpoint) => Store::s3(&S3Config {
                endpoint,
                region: env("S3_REGION").unwrap_or_else(|| "auto".into()),
                bucket: env("S3_BUCKET").unwrap_or_else(|| "kita".into()),
                access_key_id: env("S3_ACCESS_KEY_ID").unwrap_or_default(),
                secret_access_key: env("S3_SECRET_ACCESS_KEY").unwrap_or_default(),
                prefix: env("S3_PREFIX").unwrap_or_default(),
                sse: env("S3_SSE_CUSTOMER_KEYS")
                    .map(|s| FileKeys::parse(&s, "S3_SSE_CUSTOMER_KEYS"))
                    .transpose()
                    .map_err(|e| e.to_string())?,
            }),
            // On a hosting platform only what is in the database or the bucket survives: moving or restoring an instance
            // would leave a local folder behind. For a kita that hosts itself the folder is the default.
            None if crate::environment::platform_var(&get, "INSTANCE_ID").is_some() => {
                return Err("File storage: S3_ENDPOINT must be set on the hosting platform (local files don't survive a move)".into());
            }
            None => Store::local(env("FILES_DIR").unwrap_or_else(|| "data/files".into())),
        }
        .map_err(|e| format!("File storage not usable: {e}"))?;
        let spec = match (env("FILE_ENCRYPTION_KEYS"), dev_keys) {
            (Some(spec), _) => Some(spec),
            (None, Some(dir)) => Some(dev_key(dir).map_err(|e| format!("File key for development: {e}"))?),
            (None, None) => None,
        };
        let keys = spec.map(|s| FileKeys::parse(&s, "FILE_ENCRYPTION_KEYS")).transpose().map_err(|e| e.to_string())?;
        if keys.is_none() {
            tracing::warn!("No file key (FILE_ENCRYPTION_KEYS): confidential documents cannot be stored");
        }
        let scanner = Clamd::from_env();
        tracing::info!(storage = store.kind(), scan = scanner.is_some(), "Files");
        Ok(Self { store, keys, scanner, tmp: std::env::temp_dir().join("kita-uploads"), sse_cursor: AtomicI64::new(0) })
    }

    /// Is there a key for confidential files?
    pub fn can_encrypt(&self) -> bool {
        self.keys.is_some()
    }

    /// Content of a stored file; `Ok(None)`: it is confidential, and there is no key. For commands, so with plain errors.
    pub fn open(&self, encrypted: bool, body: &[u8]) -> Result<Option<Vec<u8>>, String> {
        match &self.keys {
            _ if !encrypted => Ok(Some(body.to_vec())),
            Some(keys) => keys.decrypt(body).map(Some).map_err(|_| "cannot be decrypted, is FILE_ENCRYPTION_KEYS the right key?".into()),
            None => Ok(None),
        }
    }

    fn require_keys(&self) -> Result<&FileKeys, ApiError> {
        self.keys.as_ref().ok_or_else(|| ApiError::new(503, "Vertrauliche Dateien sind noch nicht eingerichtet (Dateischlüssel fehlt)"))
    }
}

/// Key for confidential files in development: `file-encryption.key` next to the database, created at the first start.
fn dev_key(dir: &std::path::Path) -> std::io::Result<String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let file = dir.join("file-encryption.key");
    if !file.exists() {
        std::fs::create_dir_all(dir)?;
        let mut out = std::fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(&file)?;
        out.write_all(FileKeys::new_spec("dev").as_bytes())?;
        tracing::info!(file = %file.display(), "File key for development created");
    }
    Ok(std::fs::read_to_string(&file)?.trim().to_string())
}

fn store_err(e: fundament_files::Error) -> ApiError {
    ApiError::internal(e)
}

/// A row of `files`
#[derive(Debug, Clone)]
pub struct FileRow {
    pub id: i64,
    pub storage_key: String,
    pub name: String,
    pub content_type: String,
    pub size: i64,
    pub created_by: Option<i64>,
    pub created_at: String,
    pub encrypted: bool,
    pub sse_key_id: Option<String>,
}

type Row = (i64, String, String, String, i64, Option<i64>, String, bool, Option<String>);
const COLUMNS: &str = "id, storage_key, name, content_type, size, created_by, created_at, encrypted, sse_key_id";

fn to_file((id, storage_key, name, content_type, size, created_by, created_at, encrypted, sse_key_id): Row) -> FileRow {
    FileRow { id, storage_key, name, content_type, size, created_by, created_at, encrypted, sse_key_id }
}

pub async fn load(db: impl SqliteExecutor<'_>, id: i64) -> Result<Option<FileRow>, sqlx::Error> {
    let row: Option<Row> =
        sqlx::query_as(AssertSqlSafe(format!("SELECT {COLUMNS} FROM files WHERE id = ?"))).bind(id).fetch_optional(db).await?;
    Ok(row.map(to_file))
}

/// Several files by ID
pub async fn load_all(c: &mut SqliteConnection, ids: &[i64]) -> Result<HashMap<i64, FileRow>, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!("SELECT {COLUMNS} FROM files WHERE id IN (SELECT value FROM json_each(?))")))
        .bind(id_list(ids))
        .fetch_all(c)
        .await?;
    Ok(rows.into_iter().map(to_file).map(|f| (f.id, f)).collect())
}

pub fn meta(f: &FileRow) -> Value {
    json!({ "id": f.id, "name": f.name, "contentType": f.content_type, "size": f.size, "createdAt": f.created_at, "encrypted": f.encrypted, "url": format!("/api/files/{}", f.id) })
}

/// Every place that uses files
const USES: &str = "SELECT file_id FROM attachments UNION SELECT file_id FROM document_versions UNION SELECT file_id FROM wiki_page_files
     UNION SELECT file_id FROM job_application_files UNION SELECT logo_file_id FROM kita_profile WHERE logo_file_id IS NOT NULL";

/// `USES` for one of several attached databases
pub fn uses(schema: &str) -> String {
    USES.replace("FROM ", &format!("FROM {schema}."))
}

/// Is the file used anywhere (attachment, version of a document, wiki page, job application, logo)?
pub async fn is_used(db: impl SqliteExecutor<'_>, file_id: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(AssertSqlSafe(format!("SELECT EXISTS (SELECT 1 FROM ({USES}) WHERE file_id = ?)"))).bind(file_id).fetch_one(db).await
}

/// As soon as a file is used, only the rules of the place that uses it count, also for the person who uploaded it. That
/// person sees only their own unused uploads without another rule.
pub async fn can_read(state: &AppState, db: &SqlitePool, f: &FileRow, user: Option<&SessionUser>) -> Result<bool, sqlx::Error> {
    // logo: public (sign-in page, mails)
    let logo: Option<i64> = sqlx::query_scalar("SELECT logo_file_id FROM kita_profile WHERE id = 1").fetch_optional(db).await?.flatten();
    if logo == Some(f.id) {
        return Ok(true);
    }
    let Some(user) = user else { return Ok(false) };
    // attachments: whoever sees the subject
    let subjects: Vec<i64> = sqlx::query_scalar("SELECT subject_id FROM attachments WHERE file_id = ?").bind(f.id).fetch_all(db).await?;
    for s in subjects {
        if subjects::resolve(state, db, s, user).await?.is_some() {
            return Ok(true);
        }
    }
    if crate::wiki::can_read_image(db, f.id, user).await? {
        return Ok(true);
    }
    if crate::hiring::can_read_file(db, f.id, user).await? {
        return Ok(true);
    }
    if crate::documents::can_read_file(db, f.id, user).await? {
        return Ok(true);
    }
    Ok(f.created_by == Some(user.id) && !is_used(db, f.id).await?)
}

/// If a scanner is set up, nothing is stored without its answer
async fn scan_or_reject(files: &Files, db: &SqlitePool, bytes: &[u8], name: &str, user: Option<&SessionUser>) -> Result<(), ApiError> {
    let Some(scanner) = &files.scanner else { return Ok(()) };
    match scanner.scan(bytes).await {
        Err(e) => {
            tracing::error!(error = %e, "Virus scan failed");
            Err(ApiError::new(503, "Die Datei konnte gerade nicht auf Viren geprüft werden – bitte später noch einmal versuchen"))
        }
        Ok(Scan::Clean) => Ok(()),
        Ok(Scan::Infected(sig)) => {
            audit::write(
                db,
                user.map(|u| (u.id, u.name.as_str())),
                "file.infected",
                "file",
                None,
                &format!("Hochladen abgelehnt: {name} enthält Schadsoftware ({sig})"),
            )
            .await?;
            Err(ApiError::new(422, format!("Die Datei enthält Schadsoftware ({sig}) und wurde nicht gespeichert")))
        }
    }
}

/// Checks and stores a file; if nothing uses it, it is cleaned up after a day. `encrypt`: store it as confidential.
/// `user` None = public form without an account (job application).
pub async fn store_upload<S, E>(
    state: &AppState,
    db: &SqlitePool,
    body: S,
    filename: &str,
    reported_type: &str,
    user: Option<&SessionUser>,
    encrypt: bool,
) -> Result<FileRow, ApiError>
where
    S: futures_util::Stream<Item = Result<bytes::Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    let too_large = format!("Datei zu groß (höchstens {} MB)", MAX_FILE_BYTES / 1024 / 1024);
    let staged = stage_upload(&state.files, body, MAX_FILE_BYTES, &too_large).await?;
    store_staged(state, db, &staged, filename, reported_type, user, encrypt).await
}

/// Receives an upload into a temporary file (removed on drop) without checking or storing it
pub async fn stage_upload<S, E>(files: &Files, body: S, max_bytes: u64, too_large: &str) -> Result<Staged, ApiError>
where
    S: futures_util::Stream<Item = Result<bytes::Bytes, E>> + Unpin,
    E: std::fmt::Display,
{
    stage(body, max_bytes, &files.tmp).await.map_err(|e| match e {
        StageError::TooLarge => ApiError::new(413, too_large),
        StageError::Read(_) => ApiError::new(400, "Die Datei kam nicht vollständig an"),
        StageError::Io(e) => ApiError::internal(e),
    })
}

/// Name and type under which the file would be stored; an error if it is empty or not allowed
pub fn check_staged(staged: &Staged, filename: &str, reported_type: &str) -> Result<(String, &'static str), ApiError> {
    if staged.size == 0 {
        return Err(ApiError::new(400, "Die Datei ist leer"));
    }
    let name = clean_name(filename);
    let ext = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    let Some(kind) = allowed_type(reported_type, &ext) else {
        return Err(ApiError::new(415, "Dateityp nicht erlaubt (Bilder, PDF, Office-Dokumente, Text)"));
    };
    if !content_matches(&staged.head, kind) {
        return Err(ApiError::new(415, "Der Inhalt passt nicht zum Dateityp"));
    }
    Ok((name, kind))
}

/// Checks and stores a received upload
pub async fn store_staged(
    state: &AppState,
    db: &SqlitePool,
    staged: &Staged,
    filename: &str,
    reported_type: &str,
    user: Option<&SessionUser>,
    encrypt: bool,
) -> Result<FileRow, ApiError> {
    let files = &state.files;
    let (name, kind) = check_staged(staged, filename, reported_type)?;
    let bytes = tokio::fs::read(&staged.path).await.map_err(ApiError::internal)?;
    scan_or_reject(files, db, &bytes, &name, user).await?;
    let key = dated_key(std::time::SystemTime::now());
    let body = if encrypt { files.require_keys()?.encrypt(&bytes) } else { bytes };
    files.store.put(&key, body).await.map_err(store_err)?;
    let row: Row = sqlx::query_as(AssertSqlSafe(format!(
        "INSERT INTO files (storage_key, name, content_type, size, sha256, created_by, encrypted, sse_key_id, extracted_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING {COLUMNS}"
    )))
    .bind(&key)
    .bind(&name)
    .bind(kind)
    .bind(staged.size as i64)
    .bind(&staged.sha256)
    .bind(user.map(|u| u.id))
    .bind(encrypt)
    .bind(files.store.sse_key_id())
    // confidential: no full text
    .bind(encrypt.then_some(""))
    .fetch_one(db)
    .await?;
    Ok(to_file(row))
}

/// Content of a file (decrypted)
pub async fn read_bytes(files: &Files, f: &FileRow) -> Result<Vec<u8>, ApiError> {
    let body = files.store.get(&f.storage_key, KeyHint::from_column(f.sse_key_id.as_deref())).await.map_err(store_err)?;
    if f.encrypted { files.require_keys()?.decrypt(&body).map_err(store_err) } else { Ok(body.to_vec()) }
}

/// Stores a file as confidential after the fact (e.g. uploaded without `sensitive`, then attached to a child):
/// encrypted under a new name, the readable object and the full text are deleted. Never call it inside a transaction.
pub async fn ensure_encrypted(files: &Files, db: &SqlitePool, f: &FileRow) -> Result<(), ApiError> {
    if f.encrypted {
        return Ok(());
    }
    let keys = files.require_keys()?;
    let plain = files.store.get(&f.storage_key, KeyHint::from_column(f.sse_key_id.as_deref())).await;
    let plain = match plain {
        Ok(b) => b,
        // another request was faster and has already deleted the readable object
        Err(_) if load(db, f.id).await?.is_some_and(|f| f.encrypted) => return Ok(()),
        Err(e) => return Err(store_err(e)),
    };
    let key = dated_key(std::time::SystemTime::now());
    files.store.put(&key, keys.encrypt(&plain)).await.map_err(store_err)?;
    let changed =
        sqlx::query("UPDATE files SET storage_key = ?, encrypted = 1, extracted_text = '', sse_key_id = ? WHERE id = ? AND encrypted = 0")
            .bind(&key)
            .bind(files.store.sse_key_id())
            .bind(f.id)
            .execute(db)
            .await?
            .rows_affected();
    // whoever lost the race removes its own copy
    let unused = if changed == 1 { &f.storage_key } else { &key };
    if let Err(e) = files.store.delete(unused).await {
        tracing::error!(file = f.id, error = %e, "The readable copy of the file could not be deleted");
    }
    Ok(())
}

fn query_flag(q: &HashMap<String, String>, key: &str) -> bool {
    q.get(key).is_some_and(|v| !v.is_empty())
}

/// POST /api/files (multipart, field „file“; `?sensitive=1` encrypts) – then attach or use it
pub async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    mp: Result<Multipart, MultipartRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let none = || ApiError::new(400, "Keine Datei übermittelt");
    let mut mp = mp.map_err(|_| none())?;
    while let Some(field) = mp.next_field().await.map_err(|_| none())? {
        let (Some("file"), Some(filename)) = (field.name(), field.file_name()) else { continue };
        let filename = filename.to_string();
        let kind = field.content_type().unwrap_or_default().to_string();
        let f = store_upload(&state, &db, Box::pin(field), &filename, &kind, Some(&me), query_flag(&q, "sensitive")).await?;
        return Ok((StatusCode::CREATED, Json(meta(&f))).into_response());
    }
    Err(none())
}

fn id_param(id: &str) -> Result<i64, ApiError> {
    id.parse::<i64>().map_err(|_| invalid("id", "Ganze Zahl erwartet"))
}

/// GET /api/files/:id (?inline=1) – without a session only public files (logo)
pub async fn download(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let id = id_param(&id)?;
    let me = current_user(&state, &db, &headers).await?;
    let f = match load(&db, id).await? {
        Some(f) if can_read(&state, &db, &f, me.as_ref()).await? => f,
        _ => return Err(ApiError::new(404, "Datei nicht gefunden")),
    };
    // The browser keeps a copy but asks every time whether it may still use it: after signing out or losing access
    // the answer is 404, not the copy. A file never changes under its id.
    if !f.encrypted
        && headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|t| t.trim() == etag(&f)))
    {
        let mut res = StatusCode::NOT_MODIFIED.into_response();
        res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(REVALIDATE));
        res.headers_mut().insert(header::ETAG, HeaderValue::from_str(&etag(&f)).map_err(ApiError::internal)?);
        return Ok(res);
    }
    serve(&state.files, &f, query_flag(&q, "inline")).await
}

const REVALIDATE: &str = "private, no-cache";

fn etag(f: &FileRow) -> String {
    format!("\"f{}-{}\"", f.id, f.size)
}

/// Streamed, so that large files are not in memory as a whole; confidential files are decrypted in one piece (AES-GCM
/// checks only at the end)
async fn serve(files: &Files, f: &FileRow, inline: bool) -> Result<Response, ApiError> {
    let hv = |s: &str| HeaderValue::from_str(s).unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    let (body, len) = if f.encrypted {
        let bytes = read_bytes(files, f).await?;
        let n = bytes.len() as u64;
        (Body::from(bytes), n)
    } else {
        let s = files.store.get_stream(&f.storage_key, KeyHint::from_column(f.sse_key_id.as_deref())).await.map_err(store_err)?;
        (Body::from_stream(s.body), s.size)
    };
    let mut res = Response::new(body);
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, hv(&f.content_type));
    h.insert(header::CONTENT_DISPOSITION, hv(&content_disposition(&f.name, inline)));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(if f.encrypted { "private, no-store" } else { REVALIDATE }));
    if !f.encrypted {
        h.insert(header::ETAG, hv(&etag(f)));
    }
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    Ok(res)
}

// --- Attachments of subjects ----------------------------------------------------------------

type AttachmentRow =
    (i64, Option<i64>, String, Option<String>, i64, String, String, String, i64, Option<i64>, String, bool, Option<String>);

async fn list_attachments(db: &SqlitePool, subject_id: i64, me: &SessionUser) -> Result<Value, sqlx::Error> {
    let rows: Vec<AttachmentRow> = sqlx::query_as(
        "SELECT a.id, a.added_by, a.created_at, u.name,
                f.id, f.storage_key, f.name, f.content_type, f.size, f.created_by, f.created_at, f.encrypted, f.sse_key_id
         FROM attachments a JOIN files f ON f.id = a.file_id LEFT JOIN users u ON u.id = a.added_by
         WHERE a.subject_id = ? ORDER BY a.id",
    )
    .bind(subject_id)
    .fetch_all(db)
    .await?;
    Ok(json!(
        rows.into_iter()
            .map(|(id, added_by, created_at, added_by_name, fid, key, name, ct, size, cb, fca, enc, sse)| {
                let f = to_file((fid, key, name, ct, size, cb, fca, enc, sse));
                json!({ "id": id, "addedByName": added_by_name, "mine": added_by == Some(me.id), "createdAt": created_at, "file": meta(&f) })
            })
            .collect::<Vec<_>>()
    ))
}

fn subject_param(id: &str) -> Result<i64, ApiError> {
    id_param(id)
}

/// GET /api/subjects/:id/attachments
pub async fn attachments(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = subject_param(&id)?;
    let s = subjects::resolve(&state, &db, id, &me).await?.ok_or_else(|| ApiError::new(404, "Nicht gefunden"))?;
    Ok(Json(json!({ "canAdd": s.can_comment, "attachments": list_attachments(&db, id, &me).await? })))
}

/// POST /api/subjects/:id/attachments {fileIds: 1–20} – only one's own uploads that are not used yet
pub async fn add_attachments(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = subject_param(&id)?;
    let b = object(body)?;
    let ids = match b.get("fileIds") {
        Some(Value::Array(a)) => {
            a.iter().map(|v| v.as_i64().ok_or_else(|| invalid("fileIds", "Ganze Zahlen erwartet"))).collect::<Result<Vec<_>, _>>()?
        }
        _ => return Err(invalid("fileIds", "Liste erwartet")),
    };
    if ids.is_empty() {
        return Err(invalid("fileIds", "Mindestens ein Eintrag"));
    }
    if ids.len() > 20 {
        return Err(invalid("fileIds", "Höchstens 20 Einträge"));
    }
    let s = subjects::resolve(&state, &db, id, &me).await?.ok_or_else(|| ApiError::new(404, "Nicht gefunden"))?;
    if !s.can_comment {
        return Err(ApiError::new(403, "Hier können keine Dateien angehängt werden"));
    }
    let mut unique = ids.clone();
    unique.sort_unstable();
    unique.dedup();
    // only one's own unused uploads, otherwise a file from a protected area could be passed on
    let mut own = Vec::new();
    for fid in &unique {
        if let Some(f) = load(&db, *fid).await?
            && f.created_by == Some(me.id)
            && !is_used(&db, f.id).await?
        {
            own.push(f.id);
        }
    }
    if own.len() != unique.len() {
        return Err(ApiError::new(400, "Nur eigene, frisch hochgeladene Dateien"));
    }
    // Attached to a confidential document, a file is stored like the document itself. First that, then the link: a
    // file that stays readable in the store is never attached.
    let confidential: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM documents WHERE subject_id = ? AND sensitive = 1)")
        .bind(id)
        .fetch_one(&db)
        .await?;
    if confidential {
        for fid in &own {
            if let Some(f) = load(&db, *fid).await? {
                ensure_encrypted(&state.files, &db, &f).await?;
            }
        }
    }
    for fid in own {
        sqlx::query("INSERT INTO attachments (subject_id, file_id, added_by) VALUES (?, ?, ?)")
            .bind(id)
            .bind(fid)
            .bind(me.id)
            .execute(&db)
            .await?;
    }
    Ok((StatusCode::CREATED, Json(list_attachments(&db, id, &me).await?)).into_response())
}

/// DELETE /api/subjects/attachments/:id – one's own, or as moderation (noted in the audit log)
pub async fn remove_attachment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let row: Option<(i64, Option<i64>)> =
        sqlx::query_as("SELECT subject_id, added_by FROM attachments WHERE id = ?").bind(id).fetch_optional(&db).await?;
    let Some((subject, added_by)) = row else { return Err(ApiError::new(404, "Anhang nicht gefunden")) };
    if subjects::resolve(&state, &db, subject, &me).await?.is_none() {
        return Err(ApiError::new(404, "Anhang nicht gefunden"));
    }
    let own = added_by == Some(me.id);
    if !own && !me.permissions.contains(&"comments.moderate") {
        return Err(ApiError::new(403, "Nur eigene Anhänge können entfernt werden"));
    }
    sqlx::query("DELETE FROM attachments WHERE id = ?").bind(id).execute(&db).await?;
    if !own {
        audit::write_subject(
            &db,
            Some((me.id, &me.name)),
            "attachment.deleted",
            "attachment",
            Some(id.to_string()),
            subject,
            "Anhang entfernt (Moderation)",
        )
        .await?;
    }
    Ok(Json(list_attachments(&db, subject, &me).await?))
}

// --- Scheduler --------------------------------------------------------------------------------

/// Removes files that nothing uses and that are older than a day, from the store and the database
pub async fn cleanup_orphans(files: &Files, db: &SqlitePool) -> Result<usize, sqlx::Error> {
    let rows: Vec<(i64, String)> = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT id, storage_key FROM files WHERE created_at < datetime('now', '-1 day') AND id NOT IN (SELECT file_id FROM ({USES}))"
    )))
    .fetch_all(db)
    .await?;
    for (id, key) in &rows {
        match files.store.delete(key).await {
            Ok(()) | Err(fundament_files::Error::NotFound) => {
                sqlx::query("DELETE FROM files WHERE id = ?").bind(id).execute(db).await?;
            }
            Err(e) => tracing::error!(file = id, error = %e, "File could not be deleted"),
        }
    }
    Ok(rows.len())
}

/// Full text of PDF, text and CSV files that have none yet (only unencrypted ones). An error gives an empty text, so that
/// it is not tried again.
pub async fn extract_pending_texts(files: &Files, db: &SqlitePool) -> Result<usize, sqlx::Error> {
    let rows: Vec<Row> = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM files WHERE extracted_text IS NULL AND encrypted = 0 AND content_type IN ('application/pdf', 'text/plain', 'text/csv') LIMIT 20"
    )))
    .fetch_all(db)
    .await?;
    for f in rows.iter().cloned().map(to_file) {
        let text = match files.store.get(&f.storage_key, KeyHint::from_column(f.sse_key_id.as_deref())).await {
            Ok(b) if f.content_type == "application/pdf" => match pdf::extract(b.to_vec()).await {
                Ok(t) => t,
                // not the fault of the file: once more in the next run
                Err(pdf::Error::Spawn(e)) => {
                    tracing::error!(error = %e, "PDF reader does not start");
                    return Ok(0);
                }
                Err(pdf::Error::Unreadable(e)) => {
                    tracing::warn!(file = f.id, error = %e, "Text of the PDF not readable");
                    String::new()
                }
            },
            Ok(b) => pdf::squeeze(&String::from_utf8_lossy(&b)),
            Err(e) => {
                tracing::error!(file = f.id, error = %e, "Text of the file not readable");
                String::new()
            }
        };
        // the file may have become confidential in the meantime: then its text must not come back
        sqlx::query("UPDATE files SET extracted_text = ? WHERE id = ? AND encrypted = 0").bind(text).bind(f.id).execute(db).await?;
    }
    Ok(rows.len())
}

/// How many files are not stored with the current SSE-C key yet?
pub async fn sse_backlog(files: &Files, db: &SqlitePool) -> Result<i64, sqlx::Error> {
    let Some(target) = files.store.sse_key_id() else { return Ok(0) };
    sqlx::query_scalar("SELECT count(*) FROM files WHERE sse_key_id IS NULL OR sse_key_id != ?").bind(target).fetch_one(db).await
}

/// One round of [`migrate_sse`]
#[derive(Debug, Default, PartialEq)]
pub struct SseRound {
    pub checked: usize,
    pub rewritten: usize,
    pub failed: usize,
}

/// Files per round; a round with fewer was the last one
pub const SSE_ROUND: usize = 50;

/// Stores files again (same object name) that are not under the current SSE-C key yet. `all` also looks at those that
/// are according to the database, which can be wrong after a restore.
pub async fn migrate_sse(files: &Files, db: &SqlitePool, all: bool) -> Result<SseRound, sqlx::Error> {
    let mut round = SseRound::default();
    let Some(target) = files.store.sse_key_id().map(str::to_string) else { return Ok(round) };
    let cursor = files.sse_cursor.load(Ordering::SeqCst);
    let rows: Vec<(i64, String, Option<String>)> = sqlx::query_as(
        "SELECT id, storage_key, sse_key_id FROM files WHERE id > ? AND (? OR sse_key_id IS NULL OR sse_key_id != ?) ORDER BY id LIMIT ?",
    )
    .bind(cursor)
    .bind(all)
    .bind(&target)
    .bind(SSE_ROUND as i64)
    .fetch_all(db)
    .await?;
    // at the end: the next round starts from the beginning, and tries again what failed
    files.sse_cursor.store(if rows.len() < SSE_ROUND { 0 } else { rows.last().map_or(0, |r| r.0) }, Ordering::SeqCst);
    round.checked = rows.len();
    for (id, key, hint) in rows {
        match files.store.reencrypt(&key, KeyHint::from_column(hint.as_deref())).await {
            Ok(r) => {
                round.rewritten += usize::from(r == Reencrypted::Rewritten);
                sqlx::query("UPDATE files SET sse_key_id = ? WHERE id = ?").bind(&target).bind(id).execute(db).await?;
            }
            Err(e) => {
                round.failed += 1;
                tracing::error!(file = id, error = %e, "SSE-C: file could not be stored again");
            }
        }
    }
    if round.rewritten > 0 {
        tracing::info!(rewritten = round.rewritten, key = %target, "SSE-C: files stored again");
    }
    Ok(round)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stands in for clamd: reads one stream to its end mark and gives the answer
    async fn scanner(answer: &'static str) -> Clamd {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = listener.accept().await {
                let mut command = [0u8; 10];
                s.read_exact(&mut command).await.unwrap();
                assert_eq!(&command, b"zINSTREAM\0");
                loop {
                    let mut len = [0u8; 4];
                    s.read_exact(&mut len).await.unwrap();
                    let mut part = vec![0u8; u32::from_be_bytes(len) as usize];
                    if part.is_empty() {
                        break;
                    }
                    s.read_exact(&mut part).await.unwrap();
                }
                s.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        Clamd::new("127.0.0.1", port)
    }

    /// With a scanner nothing is stored without its answer: not what it finds, and not while it can't be reached
    #[tokio::test]
    async fn the_virus_scan_decides_what_is_stored() {
        let db = crate::db::open(":memory:", &crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap()).await.unwrap();
        let with = |scanner| Files { scanner: Some(scanner), ..Files::for_tests() };
        let count = |action: &'static str| {
            let db = db.clone();
            async move {
                sqlx::query_scalar::<_, i64>("SELECT count(*) FROM audit_log WHERE action = ?").bind(action).fetch_one(&db).await.unwrap()
            }
        };

        assert!(scan_or_reject(&with(scanner("stream: OK\0").await), &db, b"harmless", "a.txt", None).await.is_ok());

        let found = scan_or_reject(&with(scanner("stream: Test-Signature FOUND\0").await), &db, b"bad", "b.txt", None).await.unwrap_err();
        assert_eq!(found.status(), 422);
        assert!(found.message().contains("Test-Signature"), "{}", found.message());
        let summary: String =
            sqlx::query_scalar("SELECT summary FROM audit_log WHERE action = 'file.infected'").fetch_one(&db).await.unwrap();
        assert!(summary.contains("b.txt") && summary.contains("Test-Signature"), "{summary}");

        // an answer that is neither: no verdict
        let odd = scan_or_reject(&with(scanner("stream: something else\0").await), &db, b"x", "c.txt", None).await.unwrap_err();
        assert_eq!(odd.status(), 503);

        // nobody listens on the port
        let closed = {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            l.local_addr().unwrap().port()
        };
        let away = scan_or_reject(&with(Clamd::new("127.0.0.1", closed)), &db, b"x", "d.txt", None).await.unwrap_err();
        assert_eq!(away.status(), 503);
        assert_eq!(count("file.infected").await, 1, "only what was found is logged");
    }

    /// Without S3 the server does not start on a hosting platform; a kita that hosts itself keeps the local folder
    #[test]
    fn no_local_storage_on_the_platform() {
        let dir = std::env::temp_dir().join(format!("kita-files-test-{}", std::process::id()));
        let vars = |platform: bool| {
            let dir = dir.to_string_lossy().to_string();
            move |k: &str| match k {
                "FILES_DIR" => Some(dir.clone()),
                "PLATFORM_PREFIX" if platform => Some("ACME".into()),
                "ACME_INSTANCE_ID" if platform => Some("kita-sonne".into()),
                _ => None,
            }
        };
        let err = Files::from_vars(vars(true), None).err().expect("the start is refused");
        assert!(err.contains("S3_ENDPOINT"), "{err}");
        assert!(!dir.exists(), "no folder created");
        let without = Files::from_vars(vars(false), None).unwrap();
        assert_eq!(without.store.kind(), "local");
        assert!(!without.can_encrypt(), "no key in production unless it is set");
        // in development a key file next to the database, kept over restarts
        assert!(Files::from_vars(vars(false), Some(&dir)).unwrap().can_encrypt());
        let key = std::fs::read_to_string(dir.join("file-encryption.key")).unwrap();
        assert!(Files::from_vars(vars(false), Some(&dir)).unwrap().can_encrypt());
        assert_eq!(std::fs::read_to_string(dir.join("file-encryption.key")).unwrap(), key);
        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn with_files(names: &[&str]) -> (Files, SqlitePool) {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        let files = Files::for_tests();
        for name in names {
            let key = format!("plain/{name}");
            files.store.put(&key, format!("Text {name}").into_bytes()).await.unwrap();
            sqlx::query("INSERT INTO files (storage_key, name, content_type, size, sha256) VALUES (?, ?, 'text/plain', 6, '')")
                .bind(&key)
                .bind(name)
                .execute(&db)
                .await
                .unwrap();
        }
        (files, db)
    }

    /// Two requests at once make the same file confidential
    #[tokio::test]
    async fn confidential_after_the_fact() {
        let (files, db) = with_files(&["a"]).await;
        let plain = load(&db, 1).await.unwrap().unwrap();
        assert_eq!(extract_pending_texts(&files, &db).await.unwrap(), 1);
        // two at once: both succeed and the file stays readable
        let (one, two) = tokio::join!(ensure_encrypted(&files, &db, &plain), ensure_encrypted(&files, &db, &plain));
        assert!(one.is_ok() && two.is_ok());
        let now = load(&db, 1).await.unwrap().unwrap();
        assert!(now.encrypted && now.storage_key != plain.storage_key);
        assert!(files.store.get(&plain.storage_key, KeyHint::from_column(None)).await.is_err(), "readable object is gone");
        let stored = files.store.get(&now.storage_key, KeyHint::from_column(None)).await.unwrap();
        assert!(stored.starts_with(b"KKF1"));
        assert_eq!(read_bytes(&files, &now).await.unwrap(), b"Text a");
        // the full text is gone and does not come back
        assert_eq!(extract_pending_texts(&files, &db).await.unwrap(), 0);
        let text: String = sqlx::query_scalar("SELECT extracted_text FROM files").fetch_one(&db).await.unwrap();
        assert_eq!(text, "");
    }

    #[tokio::test]
    async fn nothing_confidential_without_a_key() {
        let (mut files, db) = with_files(&["a"]).await;
        files.keys = None;
        let plain = load(&db, 1).await.unwrap().unwrap();
        assert_eq!(ensure_encrypted(&files, &db, &plain).await.unwrap_err().status(), 503);
        assert!(!load(&db, 1).await.unwrap().unwrap().encrypted);
    }

    #[test]
    fn types_and_names() {
        assert_eq!(allowed_type("image/png", "png"), Some("image/png"));
        // the reported type doesn't fit the extension: type of the extension
        assert_eq!(allowed_type("application/octet-stream", "pdf"), Some("application/pdf"));
        assert_eq!(allowed_type("text/html", "html"), None);
        assert_eq!(allowed_type("image/png", "datei"), None);
        assert_eq!(clean_name("../a\\b\n.png"), ".._a_b_.png");
        assert_eq!(clean_name(""), "datei");
        assert_eq!(clean_name(&"x".repeat(300)).len(), 200);
    }
}
