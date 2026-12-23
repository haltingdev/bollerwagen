//! Integrations (docs/api.md, ADR 10):
//! - `/api/v1` – public API from the list of operations (`v1`, `catalog`, `run`)
//! - `/api/mcp` – MCP server for AI assistants (`mcp`)
//! - `/api/oauth`, `/.well-known` – signing in for them (`oauth`)
//! - `/api/integrations` – managing keys, connected apps and webhooks (this file; only with a session)

pub mod catalog;
mod csv;
mod input;
pub mod mcp;
pub mod oauth;
mod openapi;
mod run;
pub mod tokens;
pub mod v1;

use std::collections::HashMap;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, Request, State};
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS,
    ACCESS_CONTROL_MAX_AGE, VARY,
};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use fundament_auth::token;
use rand_core::{OsRng, RngCore};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqliteExecutor, SqlitePool};

use crate::auth::{SessionUser, require_permission, require_user};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid, path_int};
use crate::webhooks::{EVENT_TYPES, Summary, emit_event};
use crate::{ApiError, AppState, audit, iso_ms, iso_now, now_ms, permissions, settings};
use catalog::CATALOG;
use tokens::{NewToken, SERVICE_EXCLUDED, generate, parse_scopes};

pub type Body = Result<Json<Value>, JsonRejection>;

const MAX_KEYS: i64 = 20;
const MAX_WEBHOOKS: i64 = 20;
const DAY_MS: i64 = 86_400_000;

/// Only with a session: keys do not count outside `/api/v1` and `/api/mcp`
async fn require_session(state: &AppState, db: &SqlitePool, headers: &HeaderMap) -> Result<SessionUser, ApiError> {
    require_user(state, db, headers).await
}

/// Parameters of an address; of several with the same name the first counts
fn first_values(pairs: Vec<(String, String)>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for (k, v) in pairs {
        out.entry(k).or_insert(v);
    }
    out
}

fn permission_list(keys: &[&'static str]) -> Value {
    keys.iter().map(|p| json!({ "key": p, "label": permissions::label(p) })).collect()
}

/// `scopes`: missing → `None`, null (all own permissions) → `Some(None)`; every name once
fn scope_list(o: &Obj<'_>) -> Result<Option<Option<Vec<&'static str>>>, ApiError> {
    if o.get("scopes").is_some_and(Value::is_null) {
        return Ok(Some(None));
    }
    let Some(names) = o.opt_str_array("scopes")? else { return Ok(None) };
    let mut out: Vec<&'static str> = Vec::new();
    for n in names {
        let p = permissions::all().find(|p| *p == n).ok_or_else(|| invalid("scopes", &format!("Unbekanntes Recht: {n}")))?;
        if !out.contains(&p) {
            out.push(p);
        }
    }
    Ok(Some(Some(out)))
}

// --- Other origins -----------------------------------------------------------------------

/// Paths for foreign apps (AI assistants, automation)
fn is_open(path: &str) -> bool {
    path.starts_with("/.well-known/") || path == "/api/mcp" || path.starts_with("/api/v1/") || is_cookieless(path)
}

fn is_cookieless(path: &str) -> bool {
    matches!(path, "/api/oauth/token" | "/api/oauth/register" | "/api/oauth/revoke")
}

/// No cookie counts for this request, so it may come from anywhere (exception from the check of the origin). `path` as
/// the nested router passes it, without `/api`.
pub fn without_cookie(path: &str, headers: &HeaderMap) -> bool {
    let path = format!("/api{}", path.strip_prefix("/api").unwrap_or(path));
    is_cookieless(&path) || ((path == "/api/mcp" || path.starts_with("/api/v1/")) && tokens::has_bearer(headers))
}

/// CORS without cookies for the open paths
pub async fn cors(req: Request, next: Next) -> Response {
    if !is_open(req.uri().path()) {
        return next.run(req).await;
    }
    let preflight = req.method() == Method::OPTIONS;
    let mut res = if preflight { StatusCode::NO_CONTENT.into_response() } else { next.run(req).await };
    let h = res.headers_mut();
    let mut set = |k: HeaderName, v: &'static str| h.insert(k, HeaderValue::from_static(v));
    set(ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    set(ACCESS_CONTROL_EXPOSE_HEADERS, "www-authenticate");
    if preflight {
        set(ACCESS_CONTROL_MAX_AGE, "600");
        set(ACCESS_CONTROL_ALLOW_METHODS, "GET,HEAD,PUT,POST,DELETE,PATCH,QUERY");
        set(ACCESS_CONTROL_ALLOW_HEADERS, "authorization,content-type,mcp-protocol-version");
        set(VARY, "Access-Control-Request-Headers");
    }
    res
}

// --- Overview and downloads --------------------------------------------------------------

/// GET /api/integrations/catalog – operations (can the person use them?), permissions to choose from, event types
pub async fn overview(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let off = settings::modules_off(&db).await?;
    let operation = |op: &catalog::Operation| {
        json!({
            "name": op.name, "method": op.method, "path": op.path, "tag": op.tag, "summary": op.summary,
            "available": run::available(op, &me, &off, false, false),
        })
    };
    let for_kita: Vec<&'static str> = me.permissions.iter().copied().filter(|p| !SERVICE_EXCLUDED.contains(p)).collect();
    Ok(Json(json!({
        "apiUrl": format!("{}/api/v1", state.app_url),
        "mcpUrl": format!("{}/api/mcp", state.app_url),
        "operations": CATALOG.operations.iter().map(operation).collect::<Vec<_>>(),
        "permissions": permission_list(&me.permissions),
        "kitaKeyPermissions": permission_list(&for_kita),
        "events": EVENT_TYPES.iter().filter(|e| e.0 != "webhook.test").map(|e| json!({ "key": e.0, "label": e.1 })).collect::<Vec<_>>(),
    })))
}

/// GET /api/integrations/export/{file} – download buttons of the interface: a reading operation of the v1 as CSV or
/// iCalendar with the permissions of the person (session instead of key)
pub async fn export(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(file): Path<String>,
    Query(query): Query<Vec<(String, String)>>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let format = |ext: &str| match ext {
        "csv" => Some(v1::Format::Csv),
        "ics" => Some(v1::Format::Ics),
        _ => None,
    };
    let found = file.split_once('.').and_then(|(name, ext)| Some((catalog::by_name(name).filter(|o| o.reads())?, format(ext)?)));
    let (op, format) = found.ok_or_else(|| ApiError::not_found("Unbekannte Liste"))?;
    let mut query = first_values(query);
    let filename = query.remove("filename").filter(|f| !f.is_empty()).unwrap_or_else(|| op.name.clone());
    let filename: String = filename.chars().map(|c| if c == '\\' || c == '/' || c < ' ' { '_' } else { c }).take(100).collect();
    let ctx = run::Context { state: &state, db: &db, user: &me, read_only: true, limited: false };
    match run::run(op, &json!(query), &ctx).await {
        Ok(done) => v1::formatted(&state, &db, &me, op, &done, format, &filename).await,
        Err(e) => Ok(v1::refused(e, false)),
    }
}

// --- Access keys -------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Key {
    id: i64,
    user_id: i64,
    name: String,
    prefix: String,
    scopes: Option<String>,
    read_only: bool,
    created_at: String,
    expires_at: Option<String>,
    last_used_at: Option<String>,
    /// name of the account
    owner: String,
}

impl Key {
    fn view(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "prefix": self.prefix, "scopes": parse_scopes(self.scopes.as_deref()),
            "readOnly": self.read_only, "createdAt": self.created_at, "expiresAt": self.expires_at, "lastUsedAt": self.last_used_at,
        })
    }
}

/// Valid keys, newest first. `filter`: fixed SQL over `t` (key) and `u` (account) with one parameter.
async fn keys(db: impl SqliteExecutor<'_>, filter: &'static str, value: i64) -> Result<Vec<Key>, sqlx::Error> {
    let sql = format!(
        "SELECT t.id, t.user_id, t.name, t.prefix, t.scopes, t.read_only, t.created_at, t.expires_at, t.last_used_at, u.name AS owner
         FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.revoked_at IS NULL AND {filter} ORDER BY t.id DESC"
    );
    sqlx::query_as(AssertSqlSafe(sql)).bind(value).fetch_all(db).await
}

const OWN: &str = "t.grant_id IS NULL AND t.user_id = ?";
const BY_ID: &str = "t.grant_id IS NULL AND t.id = ?";
const PERSONAL: &str = "t.grant_id IS NULL AND u.is_service = ?";
const OF_KITA: &str = "u.is_service = ?";
const OF_KITA_BY_ID: &str = "u.is_service = 1 AND t.id = ?";

/// What the form for a new key holds
struct KeyForm {
    name: String,
    /// `None`: all own permissions
    scopes: Option<Vec<&'static str>>,
    read_only: bool,
    days: Option<i64>,
}

fn key_form(body: Body) -> Result<KeyForm, ApiError> {
    let m = validate::object(body)?;
    let o = Obj(&m);
    Ok(KeyForm {
        name: o.text("name", 1, 80, "Name fehlt")?,
        scopes: scope_list(&o)?.ok_or_else(|| invalid("scopes", "Liste erwartet"))?,
        read_only: o.opt_bool("readOnly")?.unwrap_or(false),
        days: o.opt_nullable_int("expiresInDays", 1, 730)?.unwrap_or(Some(365)),
    })
}

/// Stores a key; the answer is the only one that shows it
async fn insert_key(c: &mut SqliteConnection, account: i64, f: &KeyForm) -> Result<Value, sqlx::Error> {
    let NewToken { token, hash, prefix } = generate();
    let now = now_ms();
    let scopes = f.scopes.as_ref().map(|s| json!(s).to_string());
    let (created_at, expires_at) = (iso_ms(now), f.days.map(|d| iso_ms(now + d * DAY_MS)));
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes, read_only, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(account)
    .bind(&f.name)
    .bind(hash)
    .bind(&prefix)
    .bind(&scopes)
    .bind(f.read_only)
    .bind(&created_at)
    .bind(&expires_at)
    .fetch_one(c)
    .await?;
    let key = Key {
        id,
        user_id: account,
        name: f.name.clone(),
        prefix,
        scopes,
        read_only: f.read_only,
        created_at,
        expires_at,
        last_used_at: None,
        owner: String::new(),
    };
    let mut v = key.view();
    v["token"] = json!(token);
    Ok(v)
}

async fn revoke_key(c: &mut SqliteConnection, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE api_tokens SET revoked_at = ? WHERE id = ?").bind(iso_now()).bind(id).execute(c).await?;
    Ok(())
}

/// GET /api/integrations/tokens – own keys
pub async fn list_tokens(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    Ok(Json(keys(&db, OWN, me.id).await?.iter().map(Key::view).collect()))
}

/// POST /api/integrations/tokens
pub async fn create_token(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let f = key_form(body)?;
    // only permissions the person has
    let foreign: Vec<&str> = f.scopes.iter().flatten().copied().filter(|p| !me.can(p)).collect();
    if !foreign.is_empty() {
        return Err(ApiError::bad_request(format!("Diese Rechte hast du nicht: {}", foreign.join(", "))));
    }
    if f.scopes.as_ref().is_some_and(Vec::is_empty) {
        return Err(ApiError::bad_request("Bitte mindestens ein Recht wählen"));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if keys(&mut *tx, OWN, me.id).await?.len() as i64 >= MAX_KEYS {
        return Err(ApiError::bad_request("Höchstens 20 Schlüssel je Person – bitte alte widerrufen"));
    }
    let v = insert_key(&mut tx, me.id, &f).await?;
    let rights = f.scopes.as_ref().map_or("alle eigenen Rechte".into(), |s| format!("{} Rechte", s.len()));
    let summary = format!("Zugangsschlüssel angelegt: {} ({rights}{})", f.name, if f.read_only { ", nur lesen" } else { "" });
    audit::write(&mut *tx, Some((me.id, &me.name)), "api_token.created", "api_token", Some(v["id"].to_string()), &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(v)).into_response())
}

/// DELETE /api/integrations/tokens/{id} – whoever manages people may also revoke keys of others
pub async fn delete_token(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let found = keys(&mut *tx, BY_ID, id).await?.pop().filter(|k| k.user_id == me.id || me.can("users.manage"));
    let key = found.ok_or_else(|| ApiError::not_found("Schlüssel nicht gefunden"))?;
    revoke_key(&mut tx, key.id).await?;
    let summary = format!("Zugangsschlüssel widerrufen: {}", key.name);
    audit::write(&mut *tx, Some((me.id, &me.name)), "api_token.revoked", "api_token", Some(key.id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/integrations/tokens/all – valid keys of all people (overview for the board)
pub async fn list_all_tokens(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "users.manage").await?;
    let view = |k: &Key| {
        let mut v = k.view();
        v["owner"] = json!(k.owner);
        v["userId"] = json!(k.user_id);
        v
    };
    Ok(Json(keys(&db, PERSONAL, 0).await?.iter().map(view).collect()))
}

/// GET /api/integrations/kita-keys – keys that belong to the kita (service account), not to a person
pub async fn list_kita_keys(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "settings.manage").await?;
    let view = |k: &Key| {
        let mut v = k.view();
        v["account"] = json!(k.owner);
        v
    };
    Ok(Json(keys(&db, OF_KITA, 1).await?.iter().map(view).collect()))
}

/// POST /api/integrations/kita-keys
pub async fn create_kita_key(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let f = key_form(body)?;
    let scopes = f.scopes.as_deref().ok_or_else(|| invalid("scopes", "Liste erwartet"))?;
    if scopes.is_empty() {
        return Err(invalid("scopes", "Bitte mindestens ein Recht wählen"));
    }
    let bad: Vec<&str> =
        scopes.iter().filter(|p| SERVICE_EXCLUDED.contains(p) || !me.can(p)).map(|p| permissions::label(p).unwrap_or(p)).collect();
    if !bad.is_empty() {
        return Err(ApiError::bad_request(format!("Diese Rechte kann ein Kita-Schlüssel nicht bekommen: {}", bad.join(", "))));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if keys(&mut *tx, OF_KITA, 1).await?.len() as i64 >= MAX_KEYS {
        return Err(ApiError::bad_request("Höchstens 20 Kita-Schlüssel – bitte alte widerrufen"));
    }
    let account = format!("Integration: {}", f.name);
    let email = format!("kita-schluessel-{}@dienstkonto.invalid", token::random_with_len(token::Encoding::Hex, 8));
    let user: i64 = sqlx::query_scalar("INSERT INTO users (email, name, password_hash, is_service) VALUES (?, ?, '', 1) RETURNING id")
        .bind(email)
        .bind(&account)
        .fetch_one(&mut *tx)
        .await?;
    let mut v = insert_key(&mut tx, user, &f).await?;
    v["account"] = json!(account);
    let summary = format!("Kita-Schlüssel angelegt: {} ({} Rechte{})", f.name, scopes.len(), if f.read_only { ", nur lesen" } else { "" });
    audit::write(&mut *tx, Some((me.id, &me.name)), "kita_key.created", "api_token", Some(v["id"].to_string()), &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(v)).into_response())
}

/// DELETE /api/integrations/kita-keys/{id}
pub async fn delete_kita_key(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let key = keys(&mut *tx, OF_KITA_BY_ID, id).await?.pop().ok_or_else(|| ApiError::not_found("Schlüssel nicht gefunden"))?;
    revoke_key(&mut tx, key.id).await?;
    // the account stays for the history (who created a task), but can do nothing any more
    sqlx::query("UPDATE users SET active = 0 WHERE id = ?").bind(key.user_id).execute(&mut *tx).await?;
    let summary = format!("Kita-Schlüssel widerrufen: {}", key.name);
    audit::write(&mut *tx, Some((me.id, &me.name)), "kita_key.revoked", "api_token", Some(key.id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Connected apps (OAuth) --------------------------------------------------------------

/// GET /api/integrations/grants – own connections
pub async fn list_grants(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    Ok(Json(oauth::grants_of(&db, Some(me.id)).await?.into_iter().map(|g| g.3).collect()))
}

/// GET /api/integrations/grants/all
pub async fn list_all_grants(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "users.manage").await?;
    let names: HashMap<i64, String> = sqlx::query_as("SELECT id, name FROM users").fetch_all(&db).await?.into_iter().collect();
    let view = |(_, user, _, mut v): (i64, i64, String, Value)| {
        v["owner"] = json!(names.get(&user).map_or("?", String::as_str));
        v
    };
    Ok(Json(oauth::grants_of(&db, None).await?.into_iter().map(view).collect()))
}

/// DELETE /api/integrations/grants/{id}
pub async fn delete_grant(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let found = oauth::grants_of(&mut *tx, None).await?.into_iter().find(|g| g.0 == id).filter(|g| g.1 == me.id || me.can("users.manage"));
    let (_, _, app, _) = found.ok_or_else(|| ApiError::not_found("Verbindung nicht gefunden"))?;
    oauth::revoke_grant(&mut tx, id).await?;
    let summary = format!("App-Verbindung getrennt: {app}");
    audit::write(&mut *tx, Some((me.id, &me.name)), "oauth.revoked", "oauth_grant", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Webhooks ----------------------------------------------------------------------------

const FORMATS: [&str; 2] = ["standard", "slack"];

#[derive(sqlx::FromRow)]
struct Hook {
    id: i64,
    name: String,
    url: String,
    events: String,
    format: String,
    active: bool,
    created_at: String,
}

#[derive(sqlx::FromRow)]
struct Delivery {
    id: i64,
    event_id: String,
    event_type: String,
    created_at: String,
    attempts: i64,
    delivered_at: Option<String>,
    failed_at: Option<String>,
    next_attempt_at: Option<String>,
    last_status: Option<i64>,
    last_error: Option<String>,
}

async fn deliveries(c: &mut SqliteConnection, hook: i64, limit: i64) -> Result<Vec<Delivery>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, event_id, event_type, created_at, attempts, delivered_at, failed_at, next_attempt_at, last_status, last_error
         FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?",
    )
    .bind(hook)
    .bind(limit)
    .fetch_all(c)
    .await
}

impl Hook {
    async fn load(c: &mut SqliteConnection, id: i64) -> Result<Self, ApiError> {
        let sql = "SELECT id, name, url, events, format, active, created_at FROM webhooks WHERE id = ?";
        sqlx::query_as(sql).bind(id).fetch_optional(c).await?.ok_or_else(|| ApiError::not_found("Webhook nicht gefunden"))
    }

    async fn view(&self, c: &mut SqliteConnection) -> Result<Value, sqlx::Error> {
        let last = deliveries(c, self.id, 1).await?.pop().map(|d| {
            json!({
                "eventType": d.event_type, "createdAt": d.created_at, "deliveredAt": d.delivered_at, "failedAt": d.failed_at,
                "lastStatus": d.last_status, "lastError": d.last_error, "attempts": d.attempts,
            })
        });
        Ok(json!({
            "id": self.id, "name": self.name, "url": self.url,
            "events": serde_json::from_str::<Value>(&self.events).unwrap_or_else(|_| json!([])),
            "format": self.format, "active": self.active, "createdAt": self.created_at, "lastDelivery": last,
        }))
    }
}

fn event_list(o: &Obj<'_>) -> Result<Option<Vec<String>>, ApiError> {
    let list = o.opt_str_array("events")?;
    if list.as_ref().is_some_and(Vec::is_empty) {
        return Err(invalid("events", "Bitte mindestens ein Ereignis wählen"));
    }
    if let Some(e) = list.iter().flatten().find(|e| *e != "*" && !EVENT_TYPES.iter().any(|k| k.0 == *e)) {
        return Err(invalid("events", &format!("Unbekanntes Ereignis: {e}")));
    }
    Ok(list)
}

fn valid_url(state: &AppState, raw: &str, format: &str) -> Result<String, ApiError> {
    state.webhooks.check_url(raw, format).map(String::from).map_err(|e| ApiError::bad_request(format!("Adresse: {e}")))
}

fn new_secret() -> String {
    let mut raw = [0u8; 24];
    OsRng.fill_bytes(&mut raw);
    format!("whsec_{}", URL_SAFE_NO_PAD.encode(raw))
}

/// GET /api/integrations/webhooks
pub async fn list_webhooks(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "settings.manage").await?;
    let mut c = db.acquire().await?;
    let hooks: Vec<Hook> = sqlx::query_as("SELECT id, name, url, events, format, active, created_at FROM webhooks ORDER BY id DESC")
        .fetch_all(&mut *c)
        .await?;
    let mut out = Vec::new();
    for h in hooks {
        out.push(h.view(&mut c).await?);
    }
    Ok(Json(Value::Array(out)))
}

/// POST /api/integrations/webhooks
pub async fn create_webhook(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.text("name", 1, 80, "Name fehlt")?;
    let url = o.text("url", 0, 500, "Text erwartet")?;
    let events = event_list(&o)?.ok_or_else(|| invalid("events", "Liste erwartet"))?;
    let format = o.opt_enum("format", &FORMATS, false)?.flatten().unwrap_or_else(|| "standard".into());
    let active = o.opt_bool("active")?.unwrap_or(true);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if sqlx::query_scalar::<_, i64>("SELECT count(*) FROM webhooks").fetch_one(&mut *tx).await? >= MAX_WEBHOOKS {
        return Err(ApiError::bad_request("Höchstens 20 Webhooks"));
    }
    let secret = new_secret();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO webhooks (name, url, format, secret, events, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(&name)
    .bind(valid_url(&state, &url, &format)?)
    .bind(&format)
    .bind(&secret)
    .bind(json!(events).to_string())
    .bind(active)
    .bind(me.id)
    .bind(iso_now())
    .fetch_one(&mut *tx)
    .await?;
    let h = Hook::load(&mut tx, id).await?;
    let summary = format!("Webhook angelegt: {} → {}", h.name, h.url);
    audit::write(&mut *tx, Some((me.id, &me.name)), "webhook.created", "webhook", Some(id.to_string()), &summary).await?;
    let mut v = h.view(&mut tx).await?;
    tx.commit().await?;
    // the secret is only shown when it is created or renewed
    v["secret"] = json!(secret);
    Ok((StatusCode::CREATED, Json(v)).into_response())
}

/// PATCH /api/integrations/webhooks/{id}
pub async fn update_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.opt_text_required("name", 1, 80, "Name fehlt")?;
    let url = o.opt_text_required("url", 0, 500, "")?;
    let events = event_list(&o)?;
    let format = o.opt_enum("format", &FORMATS, false)?.flatten();
    let active = o.opt_bool("active")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = Hook::load(&mut tx, id).await?;
    let format = format.unwrap_or_else(|| old.format.clone());
    // another format has other rules for the address
    let url = if url.is_some() || format != old.format { valid_url(&state, &url.unwrap_or(old.url), &format)? } else { old.url };
    let new = Hook {
        name: name.unwrap_or(old.name),
        url,
        format,
        events: events.map_or(old.events, |e| json!(e).to_string()),
        active: active.unwrap_or(old.active),
        ..old
    };
    sqlx::query("UPDATE webhooks SET name = ?, url = ?, format = ?, events = ?, active = ? WHERE id = ?")
        .bind(&new.name)
        .bind(&new.url)
        .bind(&new.format)
        .bind(&new.events)
        .bind(new.active)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let summary = format!("Webhook geändert: {}{}", new.name, if new.active { "" } else { " (aus)" });
    audit::write(&mut *tx, Some((me.id, &me.name)), "webhook.updated", "webhook", Some(id.to_string()), &summary).await?;
    let v = new.view(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(v))
}

/// DELETE /api/integrations/webhooks/{id}
pub async fn delete_webhook(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let h = Hook::load(&mut tx, id).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = ?").bind(id).execute(&mut *tx).await?;
    let summary = format!("Webhook gelöscht: {}", h.name);
    audit::write(&mut *tx, Some((me.id, &me.name)), "webhook.deleted", "webhook", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/integrations/webhooks/{id}/secret – the old secret stops working
pub async fn renew_secret(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let h = Hook::load(&mut tx, id).await?;
    let secret = new_secret();
    sqlx::query("UPDATE webhooks SET secret = ? WHERE id = ?").bind(&secret).bind(id).execute(&mut *tx).await?;
    let summary = format!("Webhook-Geheimnis erneuert: {}", h.name);
    audit::write(&mut *tx, Some((me.id, &me.name)), "webhook.secret_rotated", "webhook", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(Json(json!({ "secret": secret })))
}

/// POST /api/integrations/webhooks/{id}/test
pub async fn test_webhook(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "settings.manage").await?;
    let h = Hook::load(&mut *db.acquire().await?, path_int("id", &id)?).await?;
    let summary = Summary {
        title: Some(format!("Verbindung zu „{}“ funktioniert", h.name)),
        path: Some("/einstellungen/schnittstellen".into()),
        ..Summary::default()
    };
    let event = emit_event(&state, &db, "webhook.test", json!({ "webhookId": h.id }), summary, Some(h.id)).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "eventId": event }))).into_response())
}

/// GET /api/integrations/webhooks/{id}/deliveries – the last 50
pub async fn list_deliveries(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "settings.manage").await?;
    let mut c = db.acquire().await?;
    let h = Hook::load(&mut c, path_int("id", &id)?).await?;
    let view = |d: Delivery| {
        let open = d.delivered_at.is_none() && d.failed_at.is_none();
        json!({
            "id": d.id, "eventId": d.event_id, "eventType": d.event_type, "createdAt": d.created_at, "attempts": d.attempts,
            "deliveredAt": d.delivered_at, "failedAt": d.failed_at, "nextAttemptAt": d.next_attempt_at.filter(|_| open),
            "lastStatus": d.last_status, "lastError": d.last_error,
        })
    };
    Ok(Json(deliveries(&mut c, h.id, 50).await?.into_iter().map(view).collect()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_may_come_from_elsewhere() {
        let bearer = HeaderMap::from_iter([(axum::http::header::AUTHORIZATION, HeaderValue::from_static("Bearer kk_x"))]);
        let none = HeaderMap::new();
        for p in ["/oauth/token", "/api/oauth/register", "/oauth/revoke"] {
            assert!(without_cookie(p, &none), "{p}");
        }
        for p in ["/mcp", "/v1/tasks"] {
            assert!(without_cookie(p, &bearer) && !without_cookie(p, &none), "{p}");
        }
        for p in ["/oauth/decision", "/integrations/tokens", "/tasks", "/v1x"] {
            assert!(!without_cookie(p, &bearer), "{p}");
        }
        assert!(is_open("/.well-known/x") && is_open("/api/v1/tasks") && !is_open("/api/oauth/decision") && !is_open("/api/tasks"));
    }
}
