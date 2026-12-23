//! OAuth 2.1 for the MCP server and the API (docs/api.md): AI assistants connect without a copied key. The person signs in
//! and agrees in the app (`/zugriff-erlauben`).
//!
//! - Only public clients (no secret), registered by themselves (RFC 7591); PKCE with S256 is mandatory; the return
//!   address has to match the registration exactly.
//! - Codes work once and for 10 minutes. A second use withdraws the connection that came out of it.
//! - Access tokens are rows in `api_tokens` (1 hour) and act like keys; refresh tokens change with every use. All of a
//!   connection share a part (family), so an older one that comes again is recognised and ends the connection.
//! - Exchanging and refreshing run in one immediate transaction: of two requests with the same code or token one wins.

use std::collections::HashMap;
use std::net::SocketAddr;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use fundament_auth::token;
use reqwest::Url;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{SqliteConnection, SqliteExecutor, SqlitePool};

use super::tokens::{generate, parse_scopes};
use super::{Body, permission_list, require_session, scope_list};
use crate::auth::{hash_token, peer_ip};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, audit, iso_ms, iso_now, now_ms};

const ACCESS_TTL_S: i64 = 3600;
const DAY_MS: i64 = 24 * 3_600_000;
const REFRESH_TTL_MS: i64 = 90 * DAY_MS;
const CODE_TTL_MS: i64 = 10 * 60_000;
const MAX_CLIENTS: i64 = 500;
const REGISTRATIONS_PER_HOUR: usize = 20;
/// An old refresh token within this time is only refused: apps repeat a request when the answer got lost
const REUSE_GRACE_MS: i64 = 60_000;
const SCOPES: [&str; 2] = ["kita.read", "kita.write"];

// --- Metadata ----------------------------------------------------------------------------

fn protected_resource(app_url: &str, path: &str) -> Value {
    json!({
        "resource": format!("{app_url}{path}"),
        "authorization_servers": [app_url],
        "scopes_supported": SCOPES,
        "bearer_methods_supported": ["header"],
        "resource_name": "Kita-App",
        "resource_documentation": format!("{app_url}/api/v1/openapi.json"),
    })
}

fn authorization_server(base: &str) -> Value {
    json!({
        "issuer": base,
        "authorization_endpoint": format!("{base}/zugriff-erlauben"),
        "token_endpoint": format!("{base}/api/oauth/token"),
        "registration_endpoint": format!("{base}/api/oauth/register"),
        "revocation_endpoint": format!("{base}/api/oauth/revoke"),
        "scopes_supported": SCOPES,
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
    })
}

/// GET /.well-known/{path} – at the root of the kita, not under /api
pub async fn well_known(State(state): State<AppState>, Path(path): Path<String>) -> Result<Json<Value>, ApiError> {
    let url = state.app_url.as_str();
    Ok(Json(match path.as_str() {
        "oauth-protected-resource" | "oauth-protected-resource/api/mcp" => protected_resource(url, "/api/mcp"),
        "oauth-protected-resource/api/v1" => protected_resource(url, "/api/v1"),
        "oauth-authorization-server" | "openid-configuration" => authorization_server(url),
        _ => return Err(ApiError::not_found("Nicht gefunden")),
    }))
}

// --- Request of the app ------------------------------------------------------------------

/// The host of a URL, with the port if it is not the default one
pub fn host_of(url: &str) -> Option<String> {
    let u = Url::parse(url).ok()?;
    let host = u.host_str()?;
    Some(u.port().map_or_else(|| host.to_string(), |p| format!("{host}:{p}")))
}

/// https everywhere; http only for the own computer (desktop apps, RFC 8252)
fn valid_redirect_uri(raw: &str) -> bool {
    let Ok(u) = Url::parse(raw) else { return false };
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    u.fragment().is_none_or(str::is_empty) && (u.scheme() == "https" || (u.scheme() == "http" && local))
}

struct Client {
    id: String,
    name: String,
}

struct Checked {
    client: Client,
    redirect_uri: String,
    state: Option<String>,
    challenge: String,
    /// the app asked only for reading
    read_only: bool,
}

enum Refused {
    /// before the return address is checked: only show it, never send anybody there
    Here(&'static str),
    /// back to the app with an error
    Back {
        url: String,
        message: String,
    },
    Db(sqlx::Error),
}

impl From<sqlx::Error> for Refused {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

/// Return address with parameters; existing ones of the same name are replaced
fn redirect(app_url: &str, to: &str, state: Option<&str>, add: &[(&str, &str)]) -> String {
    let Ok(mut u) = Url::parse(to) else { return to.to_string() };
    let new: Vec<(&str, &str)> =
        add.iter().copied().chain(state.filter(|s| !s.is_empty()).map(|s| ("state", s))).chain([("iss", app_url)]).collect();
    let kept: Vec<(String, String)> = u.query_pairs().into_owned().filter(|(k, _)| !new.iter().any(|n| n.0 == k)).collect();
    u.query_pairs_mut().clear().extend_pairs(kept).extend_pairs(new);
    u.into()
}

async fn check_request(db: &SqlitePool, app_url: &str, p: &HashMap<String, String>) -> Result<Checked, Refused> {
    let get = |k: &str| p.get(k).map(String::as_str);
    let within = |k: &str, min: usize, max: usize| get(k).is_none_or(|v| (min..=max).contains(&v.encode_utf16().count()));
    let challenge_ok = |c: &str| (43..=128).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let complete = ["response_type", "client_id", "redirect_uri"].iter().all(|k| p.contains_key(*k))
        && within("client_id", 1, 100)
        && within("redirect_uri", 1, 2000)
        && within("state", 0, 2000)
        && within("scope", 0, 500)
        && within("resource", 0, 2000)
        && get("code_challenge").is_none_or(challenge_ok);
    if !complete {
        return Err(Refused::Here("Die Anfrage der App ist unvollständig oder fehlerhaft."));
    }
    let (id, redirect_uri) = (get("client_id").unwrap_or_default(), get("redirect_uri").unwrap_or_default());
    let client: Option<(String, String)> =
        sqlx::query_as("SELECT name, redirect_uris FROM oauth_clients WHERE client_id = ?").bind(id).fetch_optional(db).await?;
    let (name, uris) = client.ok_or(Refused::Here("Diese App ist nicht registriert."))?;
    if !serde_json::from_str::<Vec<String>>(&uris).unwrap_or_default().iter().any(|u| u == redirect_uri) {
        return Err(Refused::Here("Die Rücksprungadresse der App passt nicht zur Registrierung."));
    }
    let back = |error: &str, message: &str| Refused::Back {
        url: redirect(app_url, redirect_uri, get("state"), &[("error", error), ("error_description", message)]),
        message: message.into(),
    };
    if get("response_type") != Some("code") {
        return Err(back("unsupported_response_type", "Nur response_type=code"));
    }
    let challenge = get("code_challenge").filter(|_| get("code_challenge_method") == Some("S256"));
    let challenge = challenge.ok_or_else(|| back("invalid_request", "PKCE mit S256 ist Pflicht"))?;
    let resource = get("resource").unwrap_or_default();
    let ours = |r: &str| ["/api/mcp", "/api/v1"].iter().any(|p| r.trim_end_matches('/') == format!("{app_url}{p}"));
    if !resource.is_empty() && !ours(resource) {
        return Err(back("invalid_target", "Unbekannte Ressource"));
    }
    let requested: Vec<&str> = get("scope").unwrap_or_default().split_whitespace().collect();
    if requested.iter().any(|s| !SCOPES.contains(s)) {
        return Err(back("invalid_scope", &format!("Erlaubt sind: {}", SCOPES.join(" "))));
    }
    Ok(Checked {
        client: Client { id: id.into(), name },
        redirect_uri: redirect_uri.into(),
        state: get("state").map(String::from),
        challenge: challenge.into(),
        read_only: !requested.is_empty() && !requested.contains(&"kita.write"),
    })
}

/// GET /api/oauth/request – for the consent page: who asks, where it goes back to, which permissions there are
pub async fn request(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(pairs): Query<Vec<(String, String)>>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let r = match check_request(&db, &state.app_url, &super::first_values(pairs)).await {
        Ok(r) => r,
        Err(Refused::Db(e)) => return Err(e.into()),
        Err(Refused::Here(message)) => return Err(ApiError::bad_request(message)),
        Err(Refused::Back { url, message }) => {
            return Ok((StatusCode::BAD_REQUEST, Json(json!({ "error": message, "redirectTo": url }))).into_response());
        }
    };
    Ok(Json(json!({
        "client": { "name": r.client.name, "redirectHost": host_of(&r.redirect_uri).unwrap_or_default() },
        "forceReadOnly": r.read_only,
        "permissions": permission_list(&me.permissions),
    }))
    .into_response())
}

/// POST /api/oauth/decision – allow (with permissions) or refuse; the answer is the address to return to
pub async fn decision(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_session(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let params: HashMap<String, String> = match o.get("params") {
        Some(Value::Object(p)) => p
            .iter()
            .map(|(k, v)| Ok((k.clone(), v.as_str().ok_or_else(|| invalid(&format!("params.{k}"), "Text erwartet"))?.to_string())))
            .collect::<Result<_, ApiError>>()?,
        _ => return Err(invalid("params", "Objekt erwartet")),
    };
    let allow = o.opt_bool("allow")?.ok_or_else(|| invalid("allow", "Wahr oder falsch erwartet"))?;
    let read_only = o.opt_bool("readOnly")?.unwrap_or(true);
    let scopes = scope_list(&o)?.flatten();
    let r = match check_request(&db, &state.app_url, &params).await {
        Ok(r) => r,
        Err(Refused::Db(e)) => return Err(e.into()),
        Err(Refused::Here(message)) => return Err(ApiError::bad_request(message)),
        Err(Refused::Back { url, .. }) => return Ok(Json(json!({ "redirectTo": url }))),
    };
    let back = |add: &[(&str, &str)]| Json(json!({ "redirectTo": redirect(&state.app_url, &r.redirect_uri, r.state.as_deref(), add) }));
    if !allow {
        return Ok(back(&[("error", "access_denied"), ("error_description", "Zugriff abgelehnt")]));
    }
    if scopes.as_ref().is_some_and(|s| s.is_empty() || s.iter().any(|p| !me.can(p))) {
        return Err(ApiError::bad_request("Ungültige Auswahl der Rechte"));
    }
    let code = token::random(token::Encoding::Base64Url);
    sqlx::query(
        "INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scopes, read_only, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(hash_token(&code))
    .bind(&r.client.id)
    .bind(me.id)
    .bind(&r.redirect_uri)
    .bind(&r.challenge)
    .bind(scopes.map(|s| json!(s).to_string()))
    .bind(r.read_only || read_only)
    .bind(iso_ms(now_ms() + CODE_TTL_MS))
    .execute(&db)
    .await?;
    Ok(back(&[("code", &code)]))
}

// --- Registration ------------------------------------------------------------------------

fn oauth_error(status: StatusCode, error: &str, description: &str) -> Response {
    (status, Json(json!({ "error": error, "error_description": description }))).into_response()
}

/// Fields of the registration: return addresses and name
fn registration(body: &[u8]) -> Result<(Vec<String>, Option<String>), Response> {
    let bad = |e: &str, d: &str| oauth_error(StatusCode::BAD_REQUEST, e, d);
    let read = || -> Option<(Vec<String>, Option<String>, Option<String>)> {
        let m: Map<String, Value> = serde_json::from_slice(body).ok()?;
        let texts = |k: &str| match m.get(k) {
            None => Some(None),
            Some(Value::Array(a)) => a.iter().map(|v| v.as_str().map(String::from)).collect::<Option<Vec<_>>>().map(Some),
            Some(_) => None,
        };
        let text = |k: &str| match m.get(k) {
            None => Some(None),
            Some(v) => v.as_str().map(|s| Some(s.to_string())),
        };
        let uris = texts("redirect_uris")??;
        let short = |s: &String, max: usize| s.encode_utf16().count() <= max;
        if !(1..=10).contains(&uris.len()) || !uris.iter().all(|u| short(u, 2000)) {
            return None;
        }
        let name = text("client_name")?.map(|n| n.trim().to_string());
        if !name.as_ref().is_none_or(|n| short(n, 100)) {
            return None;
        }
        texts("grant_types")?;
        texts("response_types")?;
        text("scope")?;
        Some((uris, name, text("token_endpoint_auth_method")?))
    };
    let (uris, name, method) = read().ok_or_else(|| bad("invalid_client_metadata", "redirect_uris fehlt oder ist ungültig"))?;
    if method.is_some_and(|m| !m.is_empty() && m != "none") {
        return Err(bad("invalid_client_metadata", "Nur öffentliche Clients (token_endpoint_auth_method=none)"));
    }
    if !uris.iter().all(|u| valid_redirect_uri(u)) {
        return Err(bad("invalid_redirect_uri", "Rücksprungadressen: https, oder http nur für localhost"));
    }
    Ok((uris, name.filter(|n| !n.is_empty())))
}

/// POST /api/oauth/register – without signing in, as the MCP standard provides
pub async fn register(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let (uris, name) = match registration(&body) {
        Ok(r) => r,
        Err(res) => return Ok(res),
    };
    // the metadata was fine: only real registrations count
    let Some(place) = state.oauth_registrations.take(peer_ip(&state, &headers, peer), now_ms(), REGISTRATIONS_PER_HOUR) else {
        let text = "Zu viele Registrierungen von hier – bitte später erneut versuchen";
        return Ok(oauth_error(StatusCode::TOO_MANY_REQUESTS, "temporarily_unavailable", text));
    };
    let db = state.db().await;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let count = "SELECT count(*) FROM oauth_clients";
    if sqlx::query_scalar::<_, i64>(count).fetch_one(&mut *tx).await? >= MAX_CLIENTS {
        prune_in(&mut tx, now_ms()).await?;
        // still full: whoever has not connected within an hour makes room, so nobody can block the list for a week
        drop_unused_clients(&mut tx, &iso_ms(now_ms() - 3_600_000)).await?;
        if sqlx::query_scalar::<_, i64>(count).fetch_one(&mut *tx).await? >= MAX_CLIENTS {
            tx.commit().await?;
            return Ok(oauth_error(StatusCode::SERVICE_UNAVAILABLE, "temporarily_unavailable", "Zu viele Registrierungen"));
        }
    }
    let id = format!("kc_{}", token::random_with_len(token::Encoding::Base64Url, 16));
    let name = name.unwrap_or_else(|| "Unbenannte App".into());
    let now = now_ms();
    sqlx::query("INSERT INTO oauth_clients (client_id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
        .bind(&id)
        .bind(&name)
        .bind(json!(uris).to_string())
        .bind(iso_ms(now))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    place.keep();
    let body = json!({
        "client_id": id,
        "client_id_issued_at": now / 1000,
        "client_name": name,
        "redirect_uris": uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": "none",
    });
    Ok((StatusCode::CREATED, Json(body)).into_response())
}

// --- Tokens ------------------------------------------------------------------------------

/// Form (as the standard says) or JSON
fn form_or_json(headers: &HeaderMap, body: &[u8]) -> HashMap<String, String> {
    let kind = headers.get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or_default();
    if kind.contains("application/json") {
        let m: Map<String, Value> = serde_json::from_slice(body).unwrap_or_default();
        return m.into_iter().filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string()))).collect();
    }
    if !kind.starts_with("application/x-www-form-urlencoded") {
        return HashMap::new();
    }
    // the parser of a URL reads the same format
    let mut u = Url::parse("http://form/").expect("fixed address");
    u.set_query(std::str::from_utf8(body).ok());
    u.query_pairs().into_owned().collect()
}

#[derive(sqlx::FromRow)]
struct Grant {
    id: i64,
    client_id: String,
    user_id: i64,
    scopes: Option<String>,
    read_only: bool,
    refresh_expires_at: Option<String>,
}

/// Refresh tokens look like `kkr_<family>.<secret>`; the family stays the same for the whole connection
fn family_of(refresh_token: &str) -> Option<&str> {
    let part = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let (family, secret) = refresh_token.strip_prefix("kkr_")?.split_once('.')?;
    (part(family) && part(secret)).then_some(family)
}

/// Access and refresh token for a connection; older access tokens end
async fn issue(c: &mut SqliteConnection, grant: &Grant, client_name: &str, family: Option<&str>) -> Result<Value, sqlx::Error> {
    let now = now_ms();
    sqlx::query("UPDATE api_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL")
        .bind(iso_ms(now))
        .bind(grant.id)
        .execute(&mut *c)
        .await?;
    let access = generate();
    sqlx::query(
        "INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes, read_only, created_at, expires_at, grant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(grant.user_id)
    .bind(client_name)
    .bind(&access.hash)
    .bind(&access.prefix)
    .bind(&grant.scopes)
    .bind(grant.read_only)
    .bind(iso_ms(now))
    .bind(iso_ms(now + ACCESS_TTL_S * 1000))
    .bind(grant.id)
    .execute(&mut *c)
    .await?;
    let family = family.map_or_else(|| token::random_with_len(token::Encoding::Base64Url, 16), String::from);
    let refresh = format!("kkr_{family}.{}", token::random(token::Encoding::Base64Url));
    sqlx::query("UPDATE oauth_grants SET refresh_hash = ?, refresh_family_hash = ?, refresh_expires_at = ?, last_used_at = ? WHERE id = ?")
        .bind(hash_token(&refresh))
        .bind(hash_token(&family))
        .bind(iso_ms(now + REFRESH_TTL_MS))
        .bind(iso_ms(now))
        .bind(grant.id)
        .execute(c)
        .await?;
    Ok(json!({
        "access_token": access.token,
        "token_type": "Bearer",
        "expires_in": ACCESS_TTL_S,
        "refresh_token": refresh,
        "scope": if grant.read_only { "kita.read" } else { "kita.read kita.write" },
    }))
}

/// Withdraws a connection: refresh token gone, access tokens useless at once
pub async fn revoke_grant(c: &mut SqliteConnection, id: i64) -> Result<(), sqlx::Error> {
    let now = iso_now();
    sqlx::query("UPDATE oauth_grants SET revoked_at = ?, refresh_hash = NULL WHERE id = ?").bind(&now).bind(id).execute(&mut *c).await?;
    sqlx::query("UPDATE api_tokens SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL").bind(&now).bind(id).execute(c).await?;
    Ok(())
}

/// Name of the person if the account is still active
async fn active_name(db: impl SqliteExecutor<'_>, id: i64) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM users WHERE id = ? AND active = 1").bind(id).fetch_optional(db).await
}

async fn client_name(db: impl SqliteExecutor<'_>, id: &str) -> Result<Option<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM oauth_clients WHERE client_id = ?").bind(id).fetch_optional(db).await
}

type Answer = Result<Value, (&'static str, &'static str)>;

const fn grant_error(description: &'static str) -> Answer {
    Err(("invalid_grant", description))
}

#[derive(sqlx::FromRow)]
struct Code {
    client_id: String,
    user_id: i64,
    redirect_uri: String,
    code_challenge: String,
    scopes: Option<String>,
    read_only: bool,
    expires_at: String,
    used_at: Option<String>,
    grant_id: Option<i64>,
}

async fn exchange(
    c: &mut SqliteConnection,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
    client_id: &str,
) -> Result<Answer, sqlx::Error> {
    let hash = hash_token(code);
    let row: Option<Code> = sqlx::query_as("SELECT * FROM oauth_codes WHERE code_hash = ?").bind(&hash).fetch_optional(&mut *c).await?;
    let Some(row) = row else { return Ok(grant_error("Code unbekannt")) };
    if row.used_at.is_some() {
        // came a second time, maybe stolen: withdraw what came out of it
        if let Some(g) = row.grant_id {
            revoke_grant(c, g).await?;
        }
        return Ok(grant_error("Code wurde bereits verwendet"));
    }
    let now = iso_now();
    if row.expires_at < now {
        return Ok(grant_error("Code abgelaufen"));
    }
    if row.client_id != client_id || row.redirect_uri != redirect_uri {
        return Ok(grant_error("Code gehört zu einer anderen App oder Adresse"));
    }
    if URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())) != row.code_challenge {
        return Ok(grant_error("PKCE-Prüfung fehlgeschlagen"));
    }
    let (Some(app), Some(person)) = (client_name(&mut *c, client_id).await?, active_name(&mut *c, row.user_id).await?) else {
        return Ok(grant_error("App oder Person nicht mehr vorhanden"));
    };
    let grant: Grant = sqlx::query_as(
        "INSERT INTO oauth_grants (client_id, user_id, scopes, read_only, created_at) VALUES (?, ?, ?, ?, ?)
         RETURNING id, client_id, user_id, scopes, read_only, refresh_expires_at",
    )
    .bind(client_id)
    .bind(row.user_id)
    .bind(&row.scopes)
    .bind(row.read_only)
    .bind(&now)
    .fetch_one(&mut *c)
    .await?;
    sqlx::query("UPDATE oauth_codes SET used_at = ?, grant_id = ? WHERE code_hash = ?")
        .bind(&now)
        .bind(grant.id)
        .bind(&hash)
        .execute(&mut *c)
        .await?;
    sqlx::query("UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?").bind(&now).bind(client_id).execute(&mut *c).await?;
    let rights = parse_scopes(grant.scopes.as_deref()).map_or("alle eigenen Rechte".into(), |s| format!("{} Rechte", s.len()));
    let summary = format!("App verbunden: {app} ({rights}{})", if grant.read_only { ", nur lesen" } else { "" });
    audit::write(&mut *c, Some((row.user_id, &person)), "oauth.granted", "oauth_grant", Some(grant.id.to_string()), &summary).await?;
    issue(c, &grant, &app, None).await.map(Ok)
}

/// An older refresh token of a connection came again: somebody else may have a copy. Ends the connection, unless the
/// token was replaced only just now.
async fn end_reused(c: &mut SqliteConnection, token: &str) -> Result<bool, sqlx::Error> {
    let Some(family) = family_of(token) else { return Ok(false) };
    let row: Option<(i64, String)> = sqlx::query_as(
        "SELECT g.id, a.name FROM oauth_grants g JOIN oauth_clients a ON a.client_id = g.client_id
         WHERE g.refresh_family_hash = ? AND g.revoked_at IS NULL AND g.refresh_expires_at < ?",
    )
    .bind(hash_token(family))
    // issued at = expiry - lifetime
    .bind(iso_ms(now_ms() + REFRESH_TTL_MS - REUSE_GRACE_MS))
    .fetch_optional(&mut *c)
    .await?;
    let Some((id, app)) = row else { return Ok(false) };
    revoke_grant(&mut *c, id).await?;
    let summary = format!("App-Verbindung getrennt: {app} (altes Aktualisierungstoken erneut verwendet)");
    audit::write(c, None, "oauth.reuse_detected", "oauth_grant", Some(id.to_string()), &summary).await?;
    Ok(true)
}

async fn refresh(c: &mut SqliteConnection, token: &str, client_id: Option<&str>) -> Result<Answer, sqlx::Error> {
    let grant: Option<Grant> = sqlx::query_as(
        "SELECT id, client_id, user_id, scopes, read_only, refresh_expires_at FROM oauth_grants WHERE refresh_hash = ? AND revoked_at IS NULL",
    )
    .bind(hash_token(token))
    .fetch_optional(&mut *c)
    .await?;
    if grant.is_none() && end_reused(&mut *c, token).await? {
        return Ok(grant_error("Aktualisierungstoken wurde bereits verwendet; die Verbindung ist getrennt"));
    }
    let now = iso_now();
    let Some(grant) = grant.filter(|g| g.refresh_expires_at.as_ref().is_some_and(|e| *e >= now)) else {
        return Ok(grant_error("Aktualisierungstoken ungültig oder abgelaufen"));
    };
    if client_id.is_some_and(|id| !id.is_empty() && id != grant.client_id) {
        return Ok(grant_error("Token gehört zu einer anderen App"));
    }
    if active_name(&mut *c, grant.user_id).await?.is_none() {
        revoke_grant(c, grant.id).await?;
        return Ok(grant_error("Konto ist nicht mehr aktiv"));
    }
    let app = client_name(&mut *c, &grant.client_id).await?.unwrap_or_default();
    issue(c, &grant, &app, family_of(token)).await.map(Ok)
}

/// POST /api/oauth/token – `authorization_code` and `refresh_token`
pub async fn token(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Result<Response, ApiError> {
    let f = form_or_json(&headers, &body);
    let get = |k: &str| f.get(k).map(String::as_str).filter(|v| !v.is_empty());
    let db = state.db().await;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let answer = match get("grant_type") {
        Some("authorization_code") => match (get("code"), get("code_verifier"), get("redirect_uri"), get("client_id")) {
            (Some(code), Some(verifier), Some(uri), Some(client)) => exchange(&mut tx, code, verifier, uri, client).await?,
            _ => Err(("invalid_request", "code, code_verifier, redirect_uri und client_id sind nötig")),
        },
        Some("refresh_token") => match get("refresh_token") {
            Some(t) => refresh(&mut tx, t, get("client_id")).await?,
            None => Err(("invalid_request", "refresh_token fehlt")),
        },
        _ => Err(("unsupported_grant_type", "Nur authorization_code und refresh_token")),
    };
    // also after an error: withdrawing a connection has to stay
    tx.commit().await?;
    let mut res = match answer {
        Ok(v) => Json(v).into_response(),
        Err((error, description)) => oauth_error(StatusCode::BAD_REQUEST, error, description),
    };
    res.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

/// POST /api/oauth/revoke (RFC 7009) – refresh or access token; always 200
pub async fn revoke(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Result<StatusCode, ApiError> {
    let f = form_or_json(&headers, &body);
    if let Some(t) = f.get("token").filter(|t| !t.is_empty()) {
        let db = state.db().await;
        let mut tx = db.begin_with(IMMEDIATE).await?;
        let grant: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM oauth_grants WHERE refresh_hash = ?1
             UNION ALL SELECT grant_id FROM api_tokens WHERE token_hash = ?1 AND grant_id IS NOT NULL LIMIT 1",
        )
        .bind(hash_token(t))
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(id) = grant {
            revoke_grant(&mut tx, id).await?;
        }
        tx.commit().await?;
    }
    Ok(StatusCode::OK)
}

/// Job: remove expired access tokens, codes, old connections and registrations nobody used
pub async fn prune(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    prune_in(&mut tx, now_ms()).await?;
    tx.commit().await
}

async fn prune_in(c: &mut SqliteConnection, now: i64) -> Result<(), sqlx::Error> {
    let (day, week) = (iso_ms(now - DAY_MS), iso_ms(now - 7 * DAY_MS));
    sqlx::query("DELETE FROM api_tokens WHERE grant_id IS NOT NULL AND (expires_at < ?1 OR revoked_at < ?1)")
        .bind(&day)
        .execute(&mut *c)
        .await?;
    sqlx::query("DELETE FROM oauth_codes WHERE expires_at < ?").bind(&day).execute(&mut *c).await?;
    sqlx::query("DELETE FROM oauth_grants WHERE revoked_at < ? OR refresh_expires_at < ?")
        .bind(&week)
        .bind(iso_ms(now))
        .execute(&mut *c)
        .await?;
    drop_unused_clients(c, &week).await
}

/// Registrations nobody connected yet, older than the given time
async fn drop_unused_clients(c: &mut SqliteConnection, before: &str) -> Result<(), sqlx::Error> {
    sqlx::query(
        "DELETE FROM oauth_clients WHERE created_at < ? AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_clients.client_id)",
    )
    .bind(before)
    .execute(c)
    .await?;
    Ok(())
}

// --- Connected apps ----------------------------------------------------------------------

/// Active connections of one person or of everyone, as `(id, user_id, name, JSON)`
pub async fn grants_of(c: impl SqliteExecutor<'_>, user: Option<i64>) -> Result<Vec<(i64, i64, String, Value)>, sqlx::Error> {
    type Row = (i64, i64, String, String, Option<String>, bool, String, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT g.id, g.user_id, c.name, c.redirect_uris, g.scopes, g.read_only, g.created_at, g.last_used_at
         FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id
         WHERE g.revoked_at IS NULL AND (?1 IS NULL OR g.user_id = ?1) ORDER BY g.id",
    )
    .bind(user)
    .fetch_all(c)
    .await?;
    let view = |(id, user_id, app, uris, scopes, read_only, created, used): Row| {
        let first = serde_json::from_str::<Vec<String>>(&uris).unwrap_or_default().into_iter().next();
        let v = json!({
            "id": id, "userId": user_id, "app": app, "appHost": first.and_then(|u| host_of(&u)).unwrap_or_default(),
            "scopes": parse_scopes(scopes.as_deref()), "readOnly": read_only, "createdAt": created, "lastUsedAt": used,
        });
        (id, user_id, app, v)
    };
    Ok(rows.into_iter().map(view).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_safe_return_addresses() {
        for ok in
            ["https://claude.example/cb?x=1", "http://localhost:3000/cb", "http://127.0.0.1/", "http://[::1]:80/a", "https://a.example/#"]
        {
            assert!(valid_redirect_uri(ok), "{ok}");
        }
        for bad in [
            "http://claude.example/cb",
            "https://a.example/#x",
            "javascript:alert(1)",
            "com.example.app:/cb",
            "a.b://[",
            "x",
            "http://localhost.evil.example/",
        ] {
            assert!(!valid_redirect_uri(bad), "{bad}");
        }
    }

    #[test]
    fn family_of_a_refresh_token() {
        assert_eq!(family_of("kkr_a-b_c.x_y"), Some("a-b_c"));
        // tokens from before have no family
        for old in ["kkr_abc", "kkr_.x", "kkr_a.", "kkr_a.b.c", "kk_a.b", ""] {
            assert_eq!(family_of(old), None, "{old}");
        }
    }

    #[test]
    fn return_address_keeps_its_own_parameters() {
        let got = redirect("https://kita.example", "https://a.example/cb?x=1&code=alt", Some("s t"), &[("code", "neu")]);
        assert_eq!(got, "https://a.example/cb?x=1&code=neu&state=s+t&iss=https%3A%2F%2Fkita.example");
    }

    #[test]
    fn forms_and_json() {
        let h = |t: &'static str| HeaderMap::from_iter([(CONTENT_TYPE, HeaderValue::from_static(t))]);
        let form = form_or_json(&h("application/x-www-form-urlencoded; charset=utf-8"), b"a=1+2&b=%C3%A4&c=");
        assert_eq!((form["a"].as_str(), form["b"].as_str(), form["c"].as_str()), ("1 2", "ä", ""));
        assert_eq!(form_or_json(&h("application/json"), br#"{"a":"x","b":1}"#), HashMap::from([("a".into(), "x".into())]));
        assert!(form_or_json(&h("text/plain"), b"a=1").is_empty());
    }
}
