//! Access keys for the public API (`/api/v1`) and the MCP server (`/api/mcp`).
//!
//! - A key acts as the person who owns it: their permissions, limited to the scopes of the key. Changes to roles
//!   count at once; the keys of a deactivated person are useless.
//! - Keys only work for `/api/v1` and `/api/mcp`, not for the internal API of the interface.
//! - Only the SHA-256 is stored; the key itself is shown once, when it is created.

use std::collections::HashMap;
use std::sync::Mutex;

use axum::http::header::{AUTHORIZATION, RETRY_AFTER, WWW_AUTHENTICATE};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use fundament_auth::token;
use sqlx::SqlitePool;

use crate::auth::{SessionUser, current_user, hash_token, load_user};
use crate::{ApiError, AppState, iso_ms, now_ms, permissions, settings};

pub const PREFIX: &str = "kk_";

/// A new key: the text (shown once), its hash (stored) and its beginning (to recognise it)
pub struct NewToken {
    pub token: String,
    pub hash: String,
    pub prefix: String,
}

pub fn generate() -> NewToken {
    let token = format!("{PREFIX}{}", token::random(token::Encoding::Base64Url));
    NewToken { hash: hash_token(&token), prefix: token[..PREFIX.len() + 6].into(), token }
}

/// Stored list of scopes; `None` = all permissions of the person. Unknown names are left out.
pub fn parse_scopes(raw: Option<&str>) -> Option<Vec<&'static str>> {
    let names: Vec<String> = serde_json::from_str(raw?).unwrap_or_default();
    Some(names.iter().filter_map(|n| permissions::all().find(|p| p == n)).collect())
}

/// Never for a key of the kita (service account): managing people, permissions and keys, the data export, health data
/// (Art. 9 GDPR)
pub const SERVICE_EXCLUDED: &[&str] = &["users.manage", "settings.manage", "data.export", "health.view", "health.manage"];

/// The person with the permissions left by the key. Service accounts have no roles: their permissions are the scopes of
/// the key, without switched-off modules and `SERVICE_EXCLUDED`.
fn scoped(mut user: SessionUser, scopes: Option<Vec<&'static str>>, modules_off: &[String]) -> SessionUser {
    if user.is_service {
        let on = |p: &&str| !permissions::module(p).is_some_and(|m| modules_off.iter().any(|o| o == m));
        user.permissions = scopes.unwrap_or_default().into_iter().filter(|p| !SERVICE_EXCLUDED.contains(p) && on(p)).collect();
    } else if let Some(scopes) = scopes {
        user.permissions.retain(|p| scopes.contains(p));
    }
    user
}

/// Checks a key: the limited person, the ID of the key, whether it may only read, and whether it carries a selection of
/// permissions instead of all of the person
async fn verify(db: &SqlitePool, raw: &str) -> Result<Option<(SessionUser, i64, bool, bool)>, sqlx::Error> {
    if !raw.starts_with(PREFIX) || raw.len() > 200 {
        return Ok(None);
    }
    type Row = (i64, i64, Option<String>, bool, Option<String>, Option<String>, Option<i64>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT id, user_id, scopes, read_only, expires_at, last_used_at, grant_id FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL",
    )
    .bind(hash_token(raw))
    .fetch_optional(db)
    .await?;
    let now = now_ms();
    let Some((id, user_id, scopes, read_only, expires, last_used, grant)) = row else { return Ok(None) };
    if expires.is_some_and(|e| e <= iso_ms(now)) {
        return Ok(None);
    }
    let Some(user) = load_user(db, user_id).await? else { return Ok(None) };
    // "last used" is written at most once a minute
    if last_used.is_none_or(|l| l < iso_ms(now - 60_000)) {
        sqlx::query("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").bind(iso_ms(now)).bind(id).execute(db).await?;
        if let Some(g) = grant {
            sqlx::query("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").bind(iso_ms(now)).bind(g).execute(db).await?;
        }
    }
    let off = settings::modules_off(db).await?;
    let limited = scopes.is_some() || user.is_service;
    Ok(Some((scoped(user, parse_scopes(scopes.as_deref()), &off), id, read_only, limited)))
}

/// Limit per key: a fixed window of one minute, in the memory of this process
#[derive(Default)]
pub struct RateLimit(Mutex<HashMap<i64, (i64, u32)>>);

const PER_MINUTE: u32 = 300;

impl RateLimit {
    /// Counts `n` calls; `false` when the key has used up its minute
    fn hit(&self, key: i64, n: u32, now: i64) -> bool {
        let mut windows = self.0.lock().expect("rate limit");
        if windows.len() > 10_000 {
            windows.clear();
        }
        let w = windows.entry(key).or_insert((now, 0));
        if now - w.0 >= 60_000 {
            *w = (now, 0);
        }
        w.1 = w.1.saturating_add(n);
        w.1 <= PER_MINUTE
    }

    /// Test server: IDs of keys start again after a reset
    pub fn clear(&self) {
        self.0.lock().expect("rate limit").clear();
    }
}

/// Who calls `/api/v1` or `/api/mcp`
pub struct Caller {
    pub user: SessionUser,
    pub read_only: bool,
    /// a key with a selection of permissions: it reaches nothing outside of it
    pub limited: bool,
    key: Option<i64>,
}

impl Caller {
    /// Counts further calls in the same request (JSON-RPC batch)
    pub fn count(&self, state: &AppState, n: usize) -> Result<(), Response> {
        let n = u32::try_from(n).unwrap_or(u32::MAX);
        if self.key.is_none_or(|k| state.key_limit.hit(k, n, now_ms())) { Ok(()) } else { Err(slow_down()) }
    }
}

/// Tells clients where they can sign in (RFC 9728); AI assistants start OAuth from here
fn www_authenticate(state: &AppState, error: Option<&str>) -> String {
    let error = error.map(|e| format!(", error=\"{e}\"")).unwrap_or_default();
    format!("Bearer realm=\"kita\", resource_metadata=\"{}/.well-known/oauth-protected-resource/api/mcp\"{error}", state.app_url)
}

fn unauthorized(state: &AppState, message: &str, error: Option<&str>) -> Response {
    let mut res = ApiError::unauthorized(message).into_response();
    if let Ok(v) = HeaderValue::from_str(&www_authenticate(state, error)) {
        res.headers_mut().insert(WWW_AUTHENTICATE, v);
    }
    res
}

fn slow_down() -> Response {
    let mut res = ApiError::too_many_requests("Zu viele Anfragen – bitte kurz warten").into_response();
    res.headers_mut().insert(RETRY_AFTER, HeaderValue::from_static("60"));
    res
}

fn header(headers: &HeaderMap) -> Option<&str> {
    let h = std::str::from_utf8(headers.get(AUTHORIZATION)?.as_bytes()).unwrap_or_default();
    h.get(..7).filter(|b| b.eq_ignore_ascii_case("bearer ")).map(|_| h[7..].trim())
}

/// With a Bearer header nobody acts through a cookie, so requests from other origins are harmless
pub fn has_bearer(headers: &HeaderMap) -> bool {
    header(headers).is_some()
}

/// `Authorization: Bearer kk_…` acts as the limited person. Without it the normal session counts (trying things out in
/// the browser). An invalid key is always 401, even if a session cookie comes along. `None`: nobody is signed in.
pub async fn caller(state: &AppState, db: &SqlitePool, headers: &HeaderMap) -> Result<Option<Caller>, Response> {
    let Some(raw) = header(headers) else {
        let user = current_user(state, db, headers).await.map_err(IntoResponse::into_response)?;
        return Ok(user.map(|user| Caller { user, read_only: false, limited: false, key: None }));
    };
    let found = verify(db, raw).await.map_err(|e| ApiError::from(e).into_response())?;
    let Some((user, id, read_only, limited)) = found else {
        return Err(unauthorized(state, "Zugangsschlüssel ungültig, abgelaufen oder widerrufen", Some("invalid_token")));
    };
    let caller = Caller { user, read_only, limited, key: Some(id) };
    caller.count(state, 1)?;
    Ok(Some(caller))
}

pub fn missing(state: &AppState) -> Response {
    unauthorized(state, "Zugangsschlüssel fehlt (Authorization: Bearer kk_…)", None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(is_service: bool, permissions: Vec<&'static str>) -> SessionUser {
        SessionUser { id: 1, email: String::new(), name: String::new(), roles: vec![], permissions, is_service }
    }

    #[test]
    fn a_key_never_adds_permissions() {
        let scopes = || parse_scopes(Some(r#"["wiki.view","users.manage","health.view","does.not.exist"]"#));
        assert_eq!(scoped(user(false, vec!["wiki.view", "calendar.view"]), scopes(), &[]).permissions, ["wiki.view"]);
        assert_eq!(scoped(user(false, vec!["wiki.view"]), None, &[]).permissions, ["wiki.view"]);
        // broken list: nothing instead of everything
        assert!(scoped(user(false, vec!["wiki.view"]), parse_scopes(Some("x")), &[]).permissions.is_empty());
        assert_eq!(scoped(user(true, vec![]), scopes(), &[]).permissions, ["wiki.view"]);
        assert!(scoped(user(true, vec![]), scopes(), &["wiki".into()]).permissions.is_empty());
        assert!(scoped(user(true, vec!["wiki.view"]), None, &[]).permissions.is_empty());
    }

    #[test]
    fn limit_per_key_and_minute() {
        let l = RateLimit::default();
        assert!((0..300).all(|_| l.hit(1, 1, 0)));
        assert!(!l.hit(1, 1, 59_999));
        assert!(l.hit(2, 300, 0) && !l.hit(2, 1, 0));
        assert!(l.hit(1, 1, 60_000));
        assert!(!l.hit(3, 301, 0));
    }

    #[test]
    fn bearer_header() {
        let h = |v: &str| HeaderMap::from_iter([(AUTHORIZATION, HeaderValue::from_str(v).unwrap())]);
        assert_eq!(header(&h("bEARER  kk_1 ")), Some("kk_1"));
        assert_eq!(header(&h("Basic abc")), None);
        assert_eq!(header(&h("Bearer")), None);
        assert_eq!(header(&HeaderMap::new()), None);
    }
}
