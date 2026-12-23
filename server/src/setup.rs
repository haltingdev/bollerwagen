//! First set-up with a one-time token: `SETUP_TOKEN_HASH` (SHA-256 of the token, hex), optionally
//! `SETUP_TOKEN_EXPIRES_AT`. Only valid while there is no account. `SETUP_KITA_NAME`, `SETUP_CONTACT_NAME` and
//! `SETUP_CONTACT_EMAIL` prefill the form, only for whoever brings the token.

use std::net::SocketAddr;

use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::auth;
use crate::{ApiError, AppState, audit};

/// Name while the kita has none of its own
const DEFAULT_KITA_NAME: &str = "Kita";

fn env(k: &str) -> Option<String> {
    std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

fn expected_hash() -> Option<[u8; 32]> {
    let h = env("SETUP_TOKEN_HASH")?;
    let bytes = hex::decode(h).ok()?;
    bytes.try_into().ok()
}

/// Is the set-up with a token possible right now?
pub async fn open(db: &SqlitePool) -> Result<bool, sqlx::Error> {
    if expected_hash().is_none() {
        return Ok(false);
    }
    if let Some(exp) = env("SETUP_TOKEN_EXPIRES_AT") {
        // unreadable counts as expired
        let ok = exp.parse::<jiff::Timestamp>().is_ok_and(|t| t > jiff::Timestamp::now());
        if !ok {
            return Ok(false);
        }
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM users").fetch_one(db).await?;
    Ok(n == 0)
}

fn token_matches(token: &str) -> bool {
    let Some(expected) = expected_hash() else {
        return false;
    };
    let actual: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    fundament_core::security::ct_eq(&actual, &expected)
}

/// Values for the form (only with a valid token); fields without a value are missing
fn prefill() -> Option<Value> {
    let mut m = Map::new();
    for (key, var) in [("kitaName", "SETUP_KITA_NAME"), ("name", "SETUP_CONTACT_NAME"), ("email", "SETUP_CONTACT_EMAIL")] {
        if let Some(v) = env(var) {
            m.insert(key.into(), json!(v.chars().take(200).collect::<String>()));
        }
    }
    (!m.is_empty()).then_some(Value::Object(m))
}

#[derive(Deserialize)]
pub struct SetupQuery {
    token: Option<String>,
}

/// GET /api/setup → `{ open }` or `{ open, prefill }`
pub async fn status(State(state): State<AppState>, q: Result<Query<SetupQuery>, QueryRejection>) -> Result<Json<Value>, ApiError> {
    let Query(q) = q.map_err(|_| ApiError::new(400, "Ungültige Eingabe"))?;
    if q.token.as_ref().is_some_and(|t| t.chars().count() > 200) {
        return Err(ApiError::new(400, "token: Zu lang"));
    }
    let db = state.db().await;
    let open = open(&db).await?;
    let p = if open && q.token.as_deref().is_some_and(token_matches) { prefill() } else { None };
    Ok(Json(match p {
        Some(p) => json!({ "open": open, "prefill": p }),
        None => json!({ "open": open }),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupBody {
    token: Option<String>,
    name: Option<String>,
    email: Option<String>,
    password: Option<String>,
    kita_name: Option<String>,
}

/// POST /api/setup – first account, with the role of the board, signed in afterwards
pub async fn complete(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    body: Result<Json<SetupBody>, JsonRejection>,
) -> Result<Response, ApiError> {
    let b = crate::body(body)?;
    let token = b.token.unwrap_or_default();
    if !(20..=200).contains(&token.chars().count()) {
        return Err(ApiError::new(400, "token: ungültig"));
    }
    let name = b.name.unwrap_or_default().trim().to_string();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(ApiError::new(400, "name: Bitte Namen angeben"));
    }
    let email = b.email.unwrap_or_default().trim().to_lowercase();
    if !crate::invitations::valid_email(&email) {
        return Err(ApiError::new(400, "email: Bitte gültige E-Mail-Adresse angeben"));
    }
    let pw = b.password.unwrap_or_default();
    auth::check_password(&pw, "password")?;
    let kita_name = b.kita_name.map(|k| k.trim().to_string());
    if kita_name.as_ref().is_some_and(|k| k.is_empty() || k.chars().count() > 200) {
        return Err(ApiError::new(400, "kitaName: ungültig"));
    }

    let ip = auth::peer_ip(&state, &headers, peer);
    let attempt = match state.throttle.attempt(&format!("einrichtung:{ip}"), &ip) {
        Ok(attempt) => attempt,
        Err(wait) => {
            let mut res = ApiError::too_many_requests(format!(
                "Zu viele Versuche. Bitte in {} Minute(n) erneut versuchen.",
                wait.as_millis().div_ceil(60_000)
            ))
            .into_response();
            res.headers_mut()
                .insert(axum::http::header::RETRY_AFTER, axum::http::HeaderValue::from(wait.as_millis().div_ceil(1000) as u64));
            return Ok(res);
        }
    };
    let db = state.db().await;
    if !open(&db).await? {
        attempt.cancel(); // the token was not looked at
        return Err(ApiError::new(409, "Diese Kita ist bereits eingerichtet. Bitte melde dich an."));
    }
    if !token_matches(&token) {
        return Err(ApiError::new(400, "Der Einrichtungslink ist ungültig. Bitte nutze den Link aus der E-Mail."));
    }
    attempt.succeeded();
    let hash = auth::PASSWORDS.hash(pw).await.map_err(auth::busy)?;
    let mut tx = db.begin().await?;
    // write first, then count: of two set-ups at the same time only the first counts
    let inserted: Result<(i64,), sqlx::Error> =
        sqlx::query_as("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id")
            .bind(&email)
            .bind(&name)
            .bind(&hash)
            .fetch_one(&mut *tx)
            .await;
    let (uid,) = match inserted {
        Ok(r) => r,
        Err(sqlx::Error::Database(e)) if e.is_unique_violation() => {
            return Err(ApiError::new(409, "E-Mail ist bereits vergeben"));
        }
        Err(e) => return Err(e.into()),
    };
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM users").fetch_one(&mut *tx).await?;
    if n != 1 {
        return Err(ApiError::new(409, "Diese Kita ist bereits eingerichtet."));
    }
    sqlx::query("INSERT INTO user_roles (user_id, role_key) VALUES (?, 'vorstand')").bind(uid).execute(&mut *tx).await?;
    // set the name of the kita only while it is still the default
    if let Some(profile_name) = kita_name.or_else(|| prefill().and_then(|p| p["kitaName"].as_str().map(String::from))) {
        sqlx::query("UPDATE kita_profile SET name = ? WHERE name = ?").bind(profile_name).bind(DEFAULT_KITA_NAME).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit::write(
        &db,
        Some((uid, &name)),
        "setup.completed",
        "user",
        Some(uid.to_string()),
        "Kita eingerichtet, erstes Konto (Vorstand) angelegt",
    )
    .await?;
    auth::start_session(&state, &db, uid).await
}
