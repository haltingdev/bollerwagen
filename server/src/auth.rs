//! Sign-in and sessions (ADR 18). The cookie `kita_session` (`__Host-kita_session` in production) carries a random token
//! for 30 days, the database only its SHA-256.

use std::net::SocketAddr;
use std::sync::LazyLock;

use axum::Extension;
use axum::Json;
use axum::extract::{ConnectInfo, State};
use axum::http::header::{RETRY_AFTER, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::{IntoResponse, Response};
use fundament_auth::cookie::{Expiry, SessionCookie};
use fundament_auth::password::{Busy, Format, Hasher};
use fundament_auth::{origin, token};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::permissions::{Settings, permissions_for};
use crate::{ApiError, AppState, now_ms};

pub const SESSION_COOKIE: &str = "kita_session";
const SESSION_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// Hashes and checks all passwords, only so many at a time.
///
/// Stays at `V1` as long as we may have to go back to a version that can't read `V2`. After that, change it here:
/// new passwords then get the stronger format, existing ones at the next sign-in.
pub static PASSWORDS: LazyLock<Hasher> = LazyLock::new(|| Hasher::new(Format::V1));

/// Too many passwords at once; nothing was checked or changed
pub fn busy(_: Busy) -> ApiError {
    ApiError::too_many_requests("Zu viele Anfragen – bitte kurz warten")
}

/// In production `__Host-kita_session` and no other name, otherwise without prefix
pub fn session_cookie(production: bool) -> SessionCookie {
    SessionCookie::new(SESSION_COOKIE).host_prefixed(production)
}

/// `Set-Cookie` values that end the session. `clear` also lists the name without prefix, which production never sets.
fn cleared(cookie: &SessionCookie) -> impl Iterator<Item = String> {
    let name = format!("{}=", cookie.wire_name());
    cookie.clear().into_iter().filter(move |c| c.starts_with(&name))
}

pub fn hash_token(t: &str) -> String {
    token::hash(t)
}

/// A person with roles and permissions
#[derive(Clone)]
pub struct SessionUser {
    pub id: i64,
    pub email: String,
    pub name: String,
    pub roles: Vec<String>,
    pub permissions: Vec<&'static str>,
    pub is_service: bool,
}

impl SessionUser {
    pub fn can(&self, permission: &str) -> bool {
        self.permissions.contains(&permission)
    }

    pub fn to_json(&self) -> Value {
        let mut v = json!({ "id": self.id, "email": self.email, "name": self.name, "roles": self.roles, "permissions": self.permissions });
        if self.is_service {
            v["isService"] = json!(true);
        }
        v
    }
}

pub async fn load_settings(db: &SqlitePool) -> Result<Settings, sqlx::Error> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM app_settings").fetch_all(db).await?;
    Ok(Settings::from_rows(rows))
}

/// Only active people; roles in the order SQLite returns them
pub async fn load_user(db: &SqlitePool, user_id: i64) -> Result<Option<SessionUser>, sqlx::Error> {
    let row: Option<(i64, String, String, bool, bool)> =
        sqlx::query_as("SELECT id, email, name, active, is_service FROM users WHERE id = ?").bind(user_id).fetch_optional(db).await?;
    let Some((id, email, name, active, is_service)) = row else {
        return Ok(None);
    };
    if !active {
        return Ok(None);
    }
    let roles: Vec<String> = sqlx::query_scalar("SELECT role_key FROM user_roles WHERE user_id = ?").bind(id).fetch_all(db).await?;
    let settings = load_settings(db).await?;
    let permissions = permissions_for(&roles, &settings);
    Ok(Some(SessionUser { id, email, name, roles, permissions, is_service }))
}

/// Token from the cookie
pub fn session_token(state: &AppState, headers: &HeaderMap) -> Option<String> {
    state.cookie.read(headers).map(|f| f.token)
}

tokio::task_local! {
    /// Person in whose name the public API calls the internal one (`integrations::run`). Only code in this process can
    /// set it, never a request.
    static PRINCIPAL: SessionUser;
}

/// Runs a call of the internal API as this person, without a session
pub async fn as_person<F: Future>(user: SessionUser, call: F) -> F::Output {
    PRINCIPAL.scope(user, call).await
}

/// Is this a call of the public API, with an access key instead of a session?
pub fn with_access_key() -> bool {
    PRINCIPAL.try_with(|_| ()).is_ok()
}

/// The person who is signed in, or `None`
pub async fn current_user(state: &AppState, db: &SqlitePool, headers: &HeaderMap) -> Result<Option<SessionUser>, ApiError> {
    if let Ok(user) = PRINCIPAL.try_with(Clone::clone) {
        return Ok(Some(user));
    }
    let Some(token) = session_token(state, headers) else {
        return Ok(None);
    };
    let user_id: Option<i64> = sqlx::query_scalar("SELECT user_id FROM sessions WHERE id = ? AND expires_at > ?")
        .bind(hash_token(&token))
        .bind(now_ms())
        .fetch_optional(db)
        .await?;
    match user_id {
        Some(id) => Ok(load_user(db, id).await?),
        None => Ok(None),
    }
}

pub async fn require_user(state: &AppState, db: &SqlitePool, headers: &HeaderMap) -> Result<SessionUser, ApiError> {
    current_user(state, db, headers).await?.ok_or_else(|| ApiError::new(401, "Nicht angemeldet"))
}

/// Sessions that began with a link or code from a mail (by the hash of their token), and when
#[derive(Default)]
pub struct LinkSessions(std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>);

impl LinkSessions {
    /// How long such a session may set a password without the old one: as long as the link itself was valid
    const FRESH: std::time::Duration = std::time::Duration::from_millis(LINK_TTL_MS as u64);

    fn note(&self, session: String) {
        let mut all = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        all.retain(|_, at| at.elapsed() < Self::FRESH);
        all.insert(session, std::time::Instant::now());
    }

    fn is_fresh(&self, session: &str) -> bool {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(session).is_some_and(|at| at.elapsed() < Self::FRESH)
    }

    fn forget(&self, session: &str) {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(session);
    }
}

/// Did the session of this request begin with a link or code a moment ago?
fn fresh_from_link(state: &AppState, headers: &HeaderMap) -> Option<String> {
    let session = hash_token(&session_token(state, headers)?);
    state.link_sessions.is_fresh(&session).then_some(session)
}

async fn create_session(state: &AppState, db: &SqlitePool, user_id: i64) -> Result<String, ApiError> {
    Ok(create_session_noting(state, db, user_id, false).await?)
}

/// `by_link`: the person has just shown that the mailbox is theirs
async fn create_session_noting(state: &AppState, db: &SqlitePool, user_id: i64, by_link: bool) -> Result<String, sqlx::Error> {
    let raw = token::random(token::Encoding::Base64Url);
    let expires = now_ms() + SESSION_TTL_MS;
    if by_link {
        state.link_sessions.note(hash_token(&raw));
    }
    sqlx::query("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(hash_token(&raw))
        .bind(user_id)
        .bind(expires)
        .execute(db)
        .await?;
    Ok(state.cookie.set(&raw, Expiry::At(expires)))
}

/// With `TRUST_PROXY` > 0 from X-Forwarded-For, otherwise the peer. An IPv6 address counts as its /64.
fn client_ip(state: &AppState, headers: &HeaderMap, peer: Option<SocketAddr>) -> String {
    origin::client_ip(headers, peer.map(|p| p.ip()), state.trust_proxy)
        .map_or_else(|| "unbekannt".into(), |ip| crate::applicants::sender(&ip))
}

/// After the address of an account has changed: whatever was sent to the old one no longer opens the account
pub async fn address_changed(c: &mut sqlx::SqliteConnection, user_id: i64, keep_sessions: bool) -> Result<(), sqlx::Error> {
    let now = now_ms();
    sqlx::query("UPDATE invitations SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL")
        .bind(now)
        .bind(user_id)
        .execute(&mut *c)
        .await?;
    sqlx::query("UPDATE login_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL")
        .bind(now)
        .bind(user_id)
        .execute(&mut *c)
        .await?;
    if !keep_sessions {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(user_id).execute(&mut *c).await?;
    }
    Ok(())
}

fn too_many(wait: std::time::Duration) -> Response {
    let mut res = ApiError::too_many_requests(format!(
        "Zu viele Fehlversuche. Bitte in {} Minute(n) erneut versuchen.",
        wait.as_millis().div_ceil(60_000)
    ))
    .into_response();
    res.headers_mut().insert(RETRY_AFTER, HeaderValue::from(wait.as_millis().div_ceil(1000) as u64));
    res
}

#[derive(Deserialize)]
pub struct LoginBody {
    email: String,
    password: String,
}

/// POST /api/auth/login – blocked after failures: 5 per address, 30 per IP in 15 minutes
pub async fn login(
    State(state): State<AppState>,
    // optional, because unit tests call the router without a connection
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    // names every missing field, separated by „; “
    let m = crate::validate::object(body)?;
    let missing: Vec<String> = ["email", "password"]
        .iter()
        .filter(|k| !m.get(**k).is_some_and(Value::is_string))
        .map(|k| format!("{k}: Ungültige Eingabe: Text erwartet"))
        .collect();
    if !missing.is_empty() {
        return Err(ApiError::new(400, missing.join("; ")));
    }
    let body =
        LoginBody { email: m["email"].as_str().unwrap_or_default().into(), password: m["password"].as_str().unwrap_or_default().into() };
    let email = body.email.trim().to_lowercase();
    let ip = client_ip(&state, &headers, peer.map(|Extension(ConnectInfo(addr))| addr));
    // Counts as a failure unless it is marked as succeeded
    let attempt = match state.throttle.attempt(&email, &ip) {
        Ok(attempt) => attempt,
        Err(wait) => return Ok(too_many(wait)),
    };
    let db = state.db().await;
    let user: Option<(i64, String, bool)> =
        sqlx::query_as("SELECT id, password_hash, active FROM users WHERE email = ?").bind(&email).fetch_optional(&db).await?;
    // Takes as long without an account as with one
    let ok = match PASSWORDS.verify(body.password.clone(), user.as_ref().map(|u| u.1.clone())).await {
        Ok(ok) => ok,
        Err(busy) => {
            attempt.cancel();
            return Err(self::busy(busy));
        }
    };
    let Some((id, stored, true)) = user.filter(|_| ok) else {
        return Err(ApiError::new(401, "E-Mail oder Passwort falsch"));
    };
    attempt.succeeded();
    renew_hash(&PASSWORDS, &db, id, &stored, body.password).await?;
    let cookie = create_session(&state, &db, id).await?;
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut().insert(SET_COOKIE, HeaderValue::from_str(&cookie).expect("cookie is ASCII"));
    Ok(res)
}

/// After a good sign-in: replaces a hash weaker than `hasher` writes today. Not if the password was changed meanwhile;
/// under load it waits for the next sign-in.
async fn renew_hash(hasher: &Hasher, db: &SqlitePool, id: i64, stored: &str, password: String) -> Result<(), sqlx::Error> {
    if hasher.needs_rehash(stored)
        && let Ok(hash) = hasher.hash(password).await
    {
        sqlx::query("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?")
            .bind(hash)
            .bind(id)
            .bind(stored)
            .execute(db)
            .await?;
    }
    Ok(())
}

/// POST /api/auth/logout – `{ ok: true }` without a session, too
pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let db = state.db().await;
    if let Some(token) = session_token(&state, &headers) {
        sqlx::query("DELETE FROM sessions WHERE id = ?").bind(hash_token(&token)).execute(&db).await?;
    }
    let mut res = Json(json!({ "ok": true })).into_response();
    for c in cleared(&state.cookie) {
        res.headers_mut().append(SET_COOKIE, HeaderValue::from_str(&c).expect("cookie is ASCII"));
    }
    Ok(res)
}

/// GET /api/auth/me – with the active groups the person works in, for which staff may write events and announcements
pub async fn me(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let user = require_user(&state, &db, &headers).await?;
    let mut me = user.to_json();
    let groups: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT s.group_id FROM staff_groups s JOIN groups g ON g.id = s.group_id
         WHERE s.user_id = ? AND g.archived_at IS NULL ORDER BY s.group_id",
    )
    .bind(user.id)
    .fetch_all(&db)
    .await?;
    me["teamGroupIds"] = json!(groups);
    if fresh_from_link(&state, &headers).is_some() {
        me["passwordWithoutCurrent"] = json!(true);
    }
    Ok(Json(me))
}

// ---------- Sign-in link and code ----------

const LINK_TTL_MS: i64 = 15 * 60 * 1000;
/// Failures per code, after which it is no longer valid (in addition to the limits per address and IP)
pub const CODE_MAX_ATTEMPTS: i64 = 5;

/// Wrong codes per address over a day
pub const CODE_FAILURES_PER_DAY: u32 = 20;

pub fn code_throttle() -> fundament_auth::throttle::SignInThrottle {
    use fundament_auth::throttle::{SignInThrottle, ThrottleOptions};
    SignInThrottle::new(ThrottleOptions {
        max_per_subject: CODE_FAILURES_PER_DAY,
        max_per_client: 5 * CODE_FAILURES_PER_DAY,
        window: std::time::Duration::from_secs(24 * 3600),
        ..ThrottleOptions::default()
    })
}

/// Ties the code to its link: the same code in two mails has different hashes
fn code_hash(token_id: &str, code: &str) -> String {
    hash_token(&format!("{token_id}:{code}"))
}

fn ok_with_session(cookie: String) -> Response {
    let mut res = Json(json!({ "ok": true })).into_response();
    res.headers_mut().insert(SET_COOKIE, HeaderValue::from_str(&cookie).expect("cookie is ASCII"));
    res
}

pub async fn start_session(state: &AppState, db: &SqlitePool, user_id: i64) -> Result<Response, ApiError> {
    Ok(ok_with_session(create_session(state, db, user_id).await?))
}

async fn start_link_session(state: &AppState, db: &SqlitePool, user_id: i64) -> Result<Response, ApiError> {
    Ok(ok_with_session(create_session_noting(state, db, user_id, true).await?))
}

fn too_many_requests(wait: std::time::Duration, what: &str) -> Response {
    let mut res =
        ApiError::too_many_requests(format!("Zu viele {what}. Bitte in {} Minute(n) erneut versuchen.", wait.as_millis().div_ceil(60_000)))
            .into_response();
    res.headers_mut().insert(RETRY_AFTER, HeaderValue::from(wait.as_millis().div_ceil(1000) as u64));
    res
}

pub fn peer_ip(state: &AppState, headers: &HeaderMap, peer: Option<Extension<ConnectInfo<SocketAddr>>>) -> String {
    client_ip(state, headers, peer.map(|Extension(ConnectInfo(addr))| addr))
}

#[derive(Deserialize)]
pub struct EmailBody {
    email: String,
}

/// POST /api/auth/link – sign-in link with a code by mail. The answer is always the same, so nobody can find out whether
/// there is an account; counts as a failure for the limits.
pub async fn link(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Result<Json<EmailBody>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let email = crate::body(body)?.email.trim().to_lowercase();
    if email.chars().count() < 3 {
        return Err(ApiError::new(400, "email: Zu kurz"));
    }
    let ip = peer_ip(&state, &headers, peer);
    // A count of its own per address, otherwise strangers asking for links could block signing in with a password or
    // code (ADR 18); the limit per IP is for both together
    let link_key = format!("link:{email}");
    match state.throttle.attempt(&link_key, &ip) {
        Ok(attempt) => drop(attempt), // every request counts
        Err(wait) => return Ok(too_many_requests(wait, "Anfragen")),
    }
    let db = state.db().await;
    let user: Option<(i64, String, String)> =
        sqlx::query_as("SELECT id, name, email FROM users WHERE email = ? AND active = 1 AND is_service = 0")
            .bind(&email)
            .fetch_optional(&db)
            .await?;
    // service accounts (keys of the kita) never sign in
    if let Some((id, name, address)) = user {
        let raw = token::random(token::Encoding::Base64Url);
        let token_id = hash_token(&raw);
        let code = format!("{:06}", rand_code());
        // Only the newest code counts, so asking again does not add guesses. Older links keep working.
        sqlx::query("UPDATE login_tokens SET code_hash = NULL WHERE user_id = ? AND used_at IS NULL").bind(id).execute(&db).await?;
        sqlx::query("INSERT INTO login_tokens (id, user_id, expires_at, code_hash) VALUES (?, ?, ?, ?)")
            .bind(&token_id)
            .bind(id)
            .bind(now_ms() + LINK_TTL_MS)
            .bind(code_hash(&token_id, &code))
            .execute(&db)
            .await?;
        // the code in the subject and at the top: this is how Apple Mail recognises it as a one-time code
        let text = format!(
            "Hallo {name},\n\ndein Anmeldecode lautet: {code}\n\nGib ihn auf der Anmeldeseite ein – oder melde dich direkt mit diesem Link an:\n\n{}/login/link?token={raw}\n\nCode und Link sind 15 Minuten gültig und nur einmal verwendbar.\nWenn du dich nicht anmelden wolltest, kannst du diese E-Mail ignorieren.",
            state.app_url
        );
        state.mail(&db, &address, &format!("Dein Anmeldecode: {code}"), &text).await?;
    }
    Ok(Json(json!({ "ok": true })).into_response())
}

/// six digits, evenly distributed
fn rand_code() -> u32 {
    loop {
        let raw = token::random(token::Encoding::Hex);
        let n = u32::from_str_radix(&raw[..8], 16).expect("hex");
        // without bias: only values below the largest multiple of 1,000,000
        if n < u32::MAX - (u32::MAX % 1_000_000) {
            return n % 1_000_000;
        }
    }
}

#[derive(Deserialize)]
pub struct TokenBody {
    token: String,
}

/// POST /api/auth/link/verify
pub async fn link_verify(
    State(state): State<AppState>,
    body: Result<Json<TokenBody>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let t = crate::body(body)?.token;
    if !(10..=200).contains(&t.chars().count()) {
        return Err(ApiError::new(400, "token: ungültig"));
    }
    let db = state.db().await;
    let row: Option<(String, i64, Option<i64>, i64, String, bool)> = sqlx::query_as(
        "SELECT t.id, t.user_id, t.used_at, t.expires_at, u.email, u.active FROM login_tokens t JOIN users u ON u.id = t.user_id WHERE t.id = ?",
    )
    .bind(hash_token(&t))
    .fetch_optional(&db)
    .await?;
    let Some((id, user_id, None, expires, email, true)) = row.filter(|r| r.3 >= now_ms()) else {
        return Err(ApiError::new(400, "Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an."));
    };
    let _ = expires;
    // only once: of two requests at the same time one wins
    let used = sqlx::query("UPDATE login_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
        .bind(now_ms())
        .bind(&id)
        .execute(&db)
        .await?
        .rows_affected();
    if used == 0 {
        return Err(ApiError::new(400, "Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an."));
    }
    state.throttle.succeed(&email);
    start_link_session(&state, &db, user_id).await
}

#[derive(Deserialize)]
pub struct CodeBody {
    email: String,
    code: String,
}

/// POST /api/auth/link/code – with the code from the mail; all codes of the address that are still valid count
pub async fn link_code(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Result<Json<CodeBody>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let b = crate::body(body)?;
    let email = b.email.trim().to_lowercase();
    let code = b.code.trim().to_string();
    if email.chars().count() < 3 {
        return Err(ApiError::new(400, "email: Zu kurz"));
    }
    if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
        return Err(ApiError::new(400, "code: Der Code hat sechs Ziffern"));
    }
    let ip = peer_ip(&state, &headers, peer);
    // A code has six digits. The short lock alone leaves 480 guesses a day; the long one leaves 20, and whoever is
    // locked out of codes still gets in with the link in the same mail or with the password.
    let long = match state.code_throttle.attempt(&email, &ip) {
        Ok(attempt) => attempt,
        Err(wait) => return Ok(too_many(wait)),
    };
    let attempt = match state.throttle.attempt(&email, &ip) {
        Ok(attempt) => attempt,
        Err(wait) => {
            long.cancel();
            return Ok(too_many(wait));
        }
    };
    let db = state.db().await;
    let user: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ? AND active = 1 AND is_service = 0")
        .bind(&email)
        .fetch_optional(&db)
        .await?;
    let open: Vec<(String, Option<String>, i64)> = match user {
        Some(uid) => {
            sqlx::query_as(
                "SELECT id, code_hash, code_attempts FROM login_tokens WHERE user_id = ? AND used_at IS NULL AND code_hash IS NOT NULL \
                 AND expires_at > ? AND code_attempts < ? ORDER BY expires_at DESC",
            )
            .bind(uid)
            .bind(now_ms())
            .bind(CODE_MAX_ATTEMPTS)
            .fetch_all(&db)
            .await?
        }
        None => vec![],
    };
    let hit = open.iter().find(|(id, h, _)| h.as_deref() == Some(code_hash(id, &code).as_str()));
    let (Some((id, _, _)), Some(uid)) = (hit, user) else {
        for (id, _, _) in &open {
            sqlx::query("UPDATE login_tokens SET code_attempts = code_attempts + 1 WHERE id = ?").bind(id).execute(&db).await?;
        }
        return Err(ApiError::new(400, "Der Code stimmt nicht oder ist abgelaufen. Bitte prüfe ihn oder fordere einen neuen an."));
    };
    // only once: of two requests at the same time one wins
    let used = sqlx::query("UPDATE login_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
        .bind(now_ms())
        .bind(id)
        .execute(&db)
        .await?
        .rows_affected();
    if used == 0 {
        return Err(ApiError::new(400, "Der Code stimmt nicht oder ist abgelaufen. Bitte prüfe ihn oder fordere einen neuen an."));
    }
    attempt.succeeded();
    long.succeeded();
    start_link_session(&state, &db, uid).await
}

/// Rule for passwords
pub fn check_password(p: &str, field: &str) -> Result<(), ApiError> {
    let n = p.chars().count();
    if n < 10 {
        return Err(ApiError::new(400, format!("{field}: Passwort muss mindestens 10 Zeichen haben")));
    }
    if n > 200 {
        return Err(ApiError::new(400, format!("{field}: Zu lang")));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordBody {
    /// may be missing right after signing in with a link or code from a mail
    current_password: Option<String>,
    new_password: String,
    /// also end access keys, connections of other programs and the calendar link
    #[serde(default)]
    end_other_access: bool,
}

/// Ways in that work without the password and so survive its change: access keys, connections of other programs
/// (OAuth) and the calendar link. Returns how many were ended.
pub async fn end_other_access(c: &mut SqliteConnection, user_id: i64) -> Result<u64, sqlx::Error> {
    let now = crate::iso_now();
    let mut n = sqlx::query("UPDATE oauth_grants SET revoked_at = ?, refresh_hash = NULL WHERE user_id = ? AND revoked_at IS NULL")
        .bind(&now)
        .bind(user_id)
        .execute(&mut *c)
        .await?
        .rows_affected();
    // keys of connections count with their connection
    n += sqlx::query("UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND grant_id IS NULL")
        .bind(&now)
        .bind(user_id)
        .execute(&mut *c)
        .await?
        .rows_affected();
    sqlx::query("UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
        .bind(&now)
        .bind(user_id)
        .execute(&mut *c)
        .await?;
    n += sqlx::query("DELETE FROM calendar_feeds WHERE user_id = ?").bind(user_id).execute(&mut *c).await?.rows_affected();
    Ok(n)
}

/// Job: sessions and sign-in links that ran out. A link stays a day longer, so that opening it again still says why
/// it doesn't work.
pub async fn prune(db: &SqlitePool, now: i64) -> Result<u64, sqlx::Error> {
    let sessions = sqlx::query("DELETE FROM sessions WHERE expires_at < ?").bind(now).execute(db).await?.rows_affected();
    let links =
        sqlx::query("DELETE FROM login_tokens WHERE expires_at < ?").bind(now - 24 * 3600 * 1000).execute(db).await?.rows_affected();
    Ok(sessions + links)
}

/// PUT /api/auth/password – ends all other sessions of the person. Without the current password only in a session that
/// began with a link or code a moment ago: whoever reads the mailbox can sign in anyway, and somebody who never had a
/// password or forgot it has no other way to set one. A session that is merely open (a device left unlocked, a stolen
/// cookie) must not be enough.
pub async fn change_password(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Result<Json<PasswordBody>, axum::extract::rejection::JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let b = crate::body(body)?;
    check_password(&b.new_password, "newPassword")?;
    let current = session_token(&state, &headers).map(|t| hash_token(&t)).unwrap_or_default();
    let given = b.current_password.filter(|p| !p.is_empty());
    let by_link = given.is_none();
    match given {
        Some(given) => {
            // An open session must not be a way to try out passwords. Its own count, so it doesn't block signing in.
            let attempt = match state.throttle.attempt(&format!("password:{}", me.id), &peer_ip(&state, &headers, peer)) {
                Ok(attempt) => attempt,
                Err(wait) => return Ok(too_many(wait)),
            };
            let stored: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = ?").bind(me.id).fetch_one(&db).await?;
            match PASSWORDS.verify(given, Some(stored)).await {
                Ok(true) => attempt.succeeded(),
                Ok(false) => return Err(ApiError::new(400, "Aktuelles Passwort falsch")),
                Err(e) => {
                    attempt.cancel();
                    return Err(busy(e));
                }
            }
        }
        None if !with_access_key() && fresh_from_link(&state, &headers).is_some() => {}
        None => {
            return Err(ApiError::new(
                400,
                "Aktuelles Passwort fehlt. Ohne es geht es nur direkt nach der Anmeldung mit einem Link oder Code aus der E-Mail.",
            ));
        }
    }
    let hash = PASSWORDS.hash(b.new_password).await.map_err(busy)?;
    sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?").bind(hash).bind(me.id).execute(&db).await?;
    // once per sign-in
    state.link_sessions.forget(&current);
    sqlx::query("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(me.id).bind(&current).execute(&db).await?;
    let ended = if b.end_other_access {
        let mut tx = db.begin_with(crate::vacation::IMMEDIATE).await?;
        let n = end_other_access(&mut tx, me.id).await?;
        tx.commit().await?;
        n
    } else {
        0
    };
    if by_link {
        // whoever got into the mailbox unnoticed should not get a lasting way in unnoticed
        let text = format!(
            "Hallo {},\n\nfür dein Konto wurde gerade ein neues Passwort festgelegt, nach einer Anmeldung mit Link oder Code aus einer E-Mail.\n\nWenn du das nicht warst: Melde dich mit einem neuen Anmeldelink an, lege selbst ein neues Passwort fest und sag dem Vorstand Bescheid.\n\n{}",
            me.name, state.app_url
        );
        state.mail(&db, &me.email, "Dein Passwort wurde festgelegt", &text).await?;
    }
    Ok(Json(json!({ "ok": true, "endedOtherAccess": ended })).into_response())
}

/// 401 without a session, 403 without the permission
pub async fn require_permission(state: &AppState, db: &SqlitePool, headers: &HeaderMap, permission: &str) -> Result<SessionUser, ApiError> {
    let user = require_user(state, db, headers).await?;
    if !user.permissions.contains(&permission) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    Ok(user)
}

/// Active people with a permission, for messages to them
pub async fn users_who_can(db: &SqlitePool, permission: &str) -> Result<Vec<i64>, sqlx::Error> {
    let mut out = Vec::new();
    for id in sqlx::query_scalar::<_, i64>("SELECT id FROM users WHERE active = 1").fetch_all(db).await? {
        if load_user(db, id).await?.is_some_and(|u| u.can(permission)) {
            out.push(id);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use fundament_auth::password;

    use super::*;

    #[test]
    fn wrong_codes_add_up_over_a_day() {
        use std::time::{Duration, Instant};
        let (t, start) = (code_throttle(), Instant::now());
        let hour = |n: u64| start + Duration::from_secs(n * 3600);
        // spread out, so that no short lock would notice
        for n in 0..u64::from(CODE_FAILURES_PER_DAY) {
            drop(t.attempt_at("a@example.org", &format!("192.0.2.{n}"), hour(n)).expect("still allowed"));
        }
        assert!(t.attempt_at("a@example.org", "192.0.2.200", hour(21)).is_err());
        // others are not held up, and a day after the first one it starts over
        assert!(t.attempt_at("b@example.org", "192.0.2.200", hour(21)).is_ok());
        assert!(t.attempt_at("a@example.org", "192.0.2.200", hour(25)).is_ok());
    }

    #[test]
    fn production_knows_only_the_cookie_with_prefix() {
        let headers = |v: &'static str| HeaderMap::from_iter([(axum::http::header::COOKIE, HeaderValue::from_static(v))]);
        let read = |production, v| session_cookie(production).read(&headers(v)).map(|f| f.token);
        assert_eq!(read(true, "kita_session=a"), None);
        assert_eq!(read(true, "kita_session=a; __Host-kita_session=b").as_deref(), Some("b"));
        assert_eq!(read(false, "kita_session=a; __Host-kita_session=b").as_deref(), Some("a"));
        let clear = |production| cleared(&session_cookie(production)).collect::<Vec<_>>();
        assert_eq!(clear(true), ["__Host-kita_session=; Max-Age=0; Path=/; Secure"]);
        assert_eq!(clear(false), ["kita_session=; Max-Age=0; Path=/"]);
    }

    /// What a sign-in does once `PASSWORDS` is at `V2`
    #[tokio::test]
    async fn a_weaker_hash_is_renewed_but_never_over_a_new_password() {
        let db = crate::commands::tests::empty().await;
        let old = password::hash("ein-passwort");
        sqlx::query("INSERT INTO users (id, email, name, password_hash) VALUES (1, 'a@x.example', 'A', ?)")
            .bind(&old)
            .execute(&db)
            .await
            .unwrap();
        let stored = async || sqlx::query_scalar::<_, String>("SELECT password_hash FROM users WHERE id = 1").fetch_one(&db).await.unwrap();

        renew_hash(&PASSWORDS, &db, 1, &old, "ein-passwort".into()).await.unwrap();
        assert_eq!(stored().await, old, "nothing to do as long as new hashes are V1");

        let v2 = Hasher::new(Format::V2);
        renew_hash(&v2, &db, 1, "changed meanwhile", "ein-passwort".into()).await.unwrap();
        assert_eq!(stored().await, old);

        renew_hash(&v2, &db, 1, &old, "ein-passwort".into()).await.unwrap();
        let new = stored().await;
        assert!(new.starts_with("$scrypt$") && password::verify("ein-passwort", &new));
    }
}
