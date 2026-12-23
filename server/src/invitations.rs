//! Invitations (ADR 18):
//! - for an account: a link for exactly one existing account, 7 days, once; a new one makes the old one invalid.
//! - by link: a token with a fixed role; whoever opens it enters name, email and password. Once, with an expiry, can be
//!   revoked. Never for the board.
//!
//! Only the hash of the token is stored.

use axum::Json;
use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use fundament_auth::token;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::auth::{self, SessionUser, hash_token};
use crate::permissions::{self, Settings};
use crate::{ApiError, AppState, audit, iso_ms, now_ms, settings};

/// Roles that are never given by link, whatever the kita has made of them
const NOT_BY_LINK: &[&str] = &["vorstand", "admin"];

/// Never by link: the board and the admin, and every role that manages accounts or the permissions themselves. Whoever
/// holds a link, forwarded or found, would otherwise make themselves that.
fn not_by_link(role: &str, settings: &Settings) -> bool {
    let has = permissions::permissions_for(&[role.to_string()], settings);
    NOT_BY_LINK.contains(&role) || has.contains(&"users.manage") || has.contains(&"settings.manage")
}

async fn matrix(db: &SqlitePool) -> Result<Settings, ApiError> {
    Ok(Settings::from_doc(&settings::get(db).await?))
}
const DAY_MS: i64 = 86_400_000;
const ACCOUNT_INVITE_DAYS: i64 = 7;
const INVALID: &str = "Dieser Einladungslink ist ungültig, abgelaufen oder wurde schon verwendet. Bitte frag nach einem neuen.";

pub fn register_url(state: &AppState, token: &str) -> String {
    format!("{}/registrieren?token={token}", state.app_url)
}

fn check_token(t: &str) -> Result<(), ApiError> {
    if (10..=200).contains(&t.chars().count()) { Ok(()) } else { Err(ApiError::new(400, "token: ungültig")) }
}

/// (id, kind, user_id, role_key) of an open invitation
type Open = (i64, String, Option<i64>, Option<String>);

async fn open_invitation(db: &SqlitePool, token: &str) -> Result<Open, ApiError> {
    let row: Option<Open> = sqlx::query_as(
        "SELECT id, kind, user_id, role_key FROM invitations WHERE token_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
    )
    .bind(hash_token(token))
    .bind(now_ms())
    .fetch_optional(db)
    .await?;
    row.ok_or_else(|| ApiError::new(400, INVALID))
}

#[derive(Deserialize)]
pub struct TokenQuery {
    token: String,
}

/// GET /api/auth/invitation – what the form for signing up shows (public, only with a valid token)
pub async fn describe(State(state): State<AppState>, q: Result<Query<TokenQuery>, QueryRejection>) -> Result<Json<Value>, ApiError> {
    let Query(q) = q.map_err(|_| ApiError::new(400, "token: fehlt"))?;
    check_token(&q.token)?;
    let db = state.db().await;
    let (_, kind, user_id, role_key) = open_invitation(&db, &q.token).await?;
    if kind == "account" {
        let user: Option<(String, String, bool)> =
            sqlx::query_as("SELECT email, name, active FROM users WHERE id = ?").bind(user_id).fetch_optional(&db).await?;
        let Some((email, name, true)) = user else {
            return Err(ApiError::new(400, INVALID));
        };
        return Ok(Json(json!({ "kind": "account", "email": email, "name": name, "roleLabel": null })));
    }
    let label: Option<String> = sqlx::query_scalar("SELECT label FROM roles WHERE key = ?").bind(role_key).fetch_optional(&db).await?;
    Ok(Json(json!({ "kind": "link", "email": null, "name": null, "roleLabel": label })))
}

#[derive(Deserialize)]
pub struct RegisterBody {
    token: Option<String>,
    name: Option<String>,
    email: Option<String>,
    password: Option<String>,
}

/// Roughly: no spaces, exactly one @, a dot in the domain
pub fn valid_email(s: &str) -> bool {
    crate::product::plain_address(s)
}

/// POST /api/auth/register – accepts an invitation: sets the password, or creates an account with the role of the link;
/// signed in afterwards
pub async fn register(State(state): State<AppState>, body: Result<Json<RegisterBody>, JsonRejection>) -> Result<Response, ApiError> {
    let b = crate::body(body)?;
    let token = b.token.unwrap_or_default();
    check_token(&token)?;
    let name = b.name.unwrap_or_default().trim().to_string();
    if name.is_empty() || name.chars().count() > 200 {
        return Err(ApiError::new(400, "name: Name fehlt"));
    }
    let email = b.email.map(|e| e.trim().to_lowercase());
    if email.as_deref().is_some_and(|e| !valid_email(e)) {
        return Err(ApiError::new(400, "email: Bitte eine gültige E-Mail-Adresse angeben"));
    }
    let pw = b.password.unwrap_or_default();
    auth::check_password(&pw, "password")?;

    let db = state.db().await;
    let (id, kind, user_id, role_key) = open_invitation(&db, &token).await?;
    let hash = auth::PASSWORDS.hash(pw).await.map_err(auth::busy)?;
    let now = now_ms();
    if kind == "account" {
        let user: Option<(i64, bool)> =
            sqlx::query_as("SELECT id, active FROM users WHERE id = ?").bind(user_id).fetch_optional(&db).await?;
        let Some((uid, true)) = user else {
            return Err(ApiError::new(400, INVALID));
        };
        let mut tx = db.begin().await?;
        // write first: of two requests at the same time the second one waits and finds the invitation used
        let claimed = sqlx::query("UPDATE invitations SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL")
            .bind(now)
            .bind(uid)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        if claimed.rows_affected() == 0 {
            return Err(ApiError::new(400, INVALID));
        }
        sqlx::query("UPDATE users SET password_hash = ?, name = ? WHERE id = ?")
            .bind(&hash)
            .bind(&name)
            .bind(uid)
            .execute(&mut *tx)
            .await?;
        // whoever was signed in before the password was set here does not stay signed in
        sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(uid).execute(&mut *tx).await?;
        tx.commit().await?;
        audit::write(
            &db,
            Some((uid, &name)),
            "invitation.accepted",
            "user",
            Some(uid.to_string()),
            &format!("Einladung angenommen: {name}"),
        )
        .await?;
        return auth::start_session(&state, &db, uid).await;
    }
    let Some(email) = email.filter(|e| !e.is_empty()) else {
        return Err(ApiError::new(400, "E-Mail fehlt"));
    };
    let taken: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(&email).fetch_optional(&db).await?;
    if taken.is_some() {
        return Err(ApiError::new(
            409,
            "Unter dieser E-Mail gibt es schon ein Konto. Bitte melde dich an (oder fordere einen Anmeldelink an).",
        ));
    }
    let role: Option<(String, String)> =
        sqlx::query_as("SELECT key, label FROM roles WHERE key = ?").bind(&role_key).fetch_optional(&db).await?;
    let matrix = matrix(&db).await?;
    let Some((role_key, role_label)) = role.filter(|(k, _)| !not_by_link(k, &matrix)) else {
        return Err(ApiError::new(400, INVALID));
    };
    let mut tx = db.begin().await?;
    let claimed =
        sqlx::query("UPDATE invitations SET used_at = ? WHERE id = ? AND used_at IS NULL").bind(now).bind(id).execute(&mut *tx).await?;
    if claimed.rows_affected() == 0 {
        return Err(ApiError::new(400, INVALID));
    }
    let (uid,): (i64,) = sqlx::query_as("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id")
        .bind(&email)
        .bind(&name)
        .bind(&hash)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("UPDATE invitations SET used_by = ? WHERE id = ?").bind(uid).bind(id).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO user_roles (user_id, role_key) VALUES (?, ?)").bind(uid).bind(&role_key).execute(&mut *tx).await?;
    tx.commit().await?;
    audit::write(
        &db,
        Some((uid, &name)),
        "invite_link.used",
        "user",
        Some(uid.to_string()),
        &format!("Über Einladungslink registriert: {name} ({role_label})"),
    )
    .await?;
    auth::start_session(&state, &db, uid).await
}

// ---------- Managing links (`/api/invite-links`, needs users.manage) ----------

/// GET /api/invite-links
pub async fn list_links(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "users.manage").await?;
    type Row = (i64, Option<String>, Option<String>, Option<String>, Option<String>, i64, i64, Option<i64>, Option<String>, Option<i64>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT i.id, i.role_key, r.label, i.note, c.name, i.created_at, i.expires_at, i.used_at, u.name, i.revoked_at FROM invitations i \
         LEFT JOIN roles r ON r.key = i.role_key LEFT JOIN users c ON c.id = i.created_by LEFT JOIN users u ON u.id = i.used_by \
         WHERE i.kind = 'link' ORDER BY i.created_at DESC, i.id DESC",
    )
    .fetch_all(&db)
    .await?;
    let now = now_ms();
    let links: Vec<Value> = rows
        .into_iter()
        .map(|(id, role_key, label, note, created_by, created_at, expires_at, used_at, used_by, revoked_at)| {
            let status = if used_at.is_some() {
                "used"
            } else if revoked_at.is_some() {
                "revoked"
            } else if expires_at < now {
                "expired"
            } else {
                "open"
            };
            json!({
                "id": id, "roleKey": role_key, "roleLabel": label.or(role_key.clone()), "note": note, "createdBy": created_by,
                "createdAt": iso_ms(created_at), "expiresAt": iso_ms(expires_at), "usedAt": used_at.map(iso_ms), "usedBy": used_by,
                "revokedAt": revoked_at.map(iso_ms), "status": status,
            })
        })
        .collect();
    let matrix = matrix(&db).await?;
    let roles: Vec<String> = sqlx::query_scalar("SELECT key FROM roles ORDER BY key").fetch_all(&db).await?;
    let excluded: Vec<String> = roles.into_iter().filter(|r| not_by_link(r, &matrix)).collect();
    Ok(Json(json!({ "links": links, "excludedRoles": excluded })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewLink {
    role_key: Option<String>,
    days: Option<serde_json::Number>,
    note: Option<String>,
}

/// POST /api/invite-links → 201 `{ id, url }`; the link is only shown now, stored is only its hash
pub async fn create_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<NewLink>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let by = auth::require_permission(&state, &db, &headers, "users.manage").await?;
    let b = crate::body(body)?;
    let role_key = b.role_key.unwrap_or_default();
    if role_key.is_empty() {
        return Err(ApiError::new(400, "roleKey: fehlt"));
    }
    let days = match b.days {
        None => 14,
        Some(n) => n.as_i64().filter(|d| (1..=90).contains(d)).ok_or_else(|| ApiError::new(400, "days: 1 bis 90"))?,
    };
    let note = b.note.map(|n| n.trim().to_string());
    if note.as_ref().is_some_and(|n| n.chars().count() > 120) {
        return Err(ApiError::new(400, "note: Zu lang"));
    }
    let note = note.filter(|n| !n.is_empty());
    if not_by_link(&role_key, &matrix(&db).await?) {
        return Err(ApiError::new(400, "Diese Rolle gibt es nicht per Einladungslink – bitte das Konto direkt anlegen."));
    }
    let label: Option<String> = sqlx::query_scalar("SELECT label FROM roles WHERE key = ?").bind(&role_key).fetch_optional(&db).await?;
    let Some(label) = label else {
        return Err(ApiError::new(400, "Unbekannte Rolle"));
    };
    let raw = token::random(token::Encoding::Base64Url);
    let now = now_ms();
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO invitations (token_hash, kind, role_key, note, created_by, created_at, expires_at) VALUES (?, 'link', ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(hash_token(&raw))
    .bind(&role_key)
    .bind(&note)
    .bind(by.id)
    .bind(now)
    .bind(now + days * DAY_MS)
    .fetch_one(&db)
    .await?;
    let summary = match &note {
        Some(n) => format!("Einladungslink erstellt: {label} („{n}“)"),
        None => format!("Einladungslink erstellt: {label}"),
    };
    audit::write(&db, Some((by.id, &by.name)), "invite_link.created", "invitation", Some(id.to_string()), &summary).await?;
    Ok((StatusCode::CREATED, Json(json!({ "id": id, "url": register_url(&state, &raw) }))).into_response())
}

/// DELETE /api/invite-links/:id → 204; 409 if it was used
pub async fn revoke_link(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    let db = state.db().await;
    let by: SessionUser = auth::require_permission(&state, &db, &headers, "users.manage").await?;
    let id: i64 = id.parse().map_err(|_| ApiError::new(400, "id: keine Zahl"))?;
    let row: Option<(Option<i64>, Option<i64>)> =
        sqlx::query_as("SELECT used_at, revoked_at FROM invitations WHERE id = ? AND kind = 'link'").bind(id).fetch_optional(&db).await?;
    let Some((used, revoked)) = row else {
        return Err(ApiError::new(404, "Einladungslink nicht gefunden"));
    };
    if used.is_some() {
        return Err(ApiError::new(409, "Der Link wurde schon verwendet"));
    }
    if revoked.is_none() {
        sqlx::query("UPDATE invitations SET revoked_at = ? WHERE id = ?").bind(now_ms()).bind(id).execute(&db).await?;
        audit::write(&db, Some((by.id, &by.name)), "invite_link.revoked", "invitation", Some(id.to_string()), "Einladungslink widerrufen")
            .await?;
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------- Invitation for an account ----------

/// Mails an invitation for an existing account; an open older one becomes invalid. → `{ expiresAt }`
pub async fn invite_account(state: &AppState, db: &SqlitePool, user_id: i64, by: Option<(i64, &str)>) -> Result<Value, ApiError> {
    let user: Option<(String, String, bool, bool)> =
        sqlx::query_as("SELECT email, name, active, is_service FROM users WHERE id = ?").bind(user_id).fetch_optional(db).await?;
    let Some((email, name, active, false)) = user else { return Err(ApiError::new(404, "Nutzer nicht gefunden")) };
    if !active {
        return Err(ApiError::new(409, "Das Konto ist deaktiviert"));
    }
    let now = now_ms();
    sqlx::query("UPDATE invitations SET revoked_at = ? WHERE kind = 'account' AND user_id = ? AND used_at IS NULL AND revoked_at IS NULL")
        .bind(now)
        .bind(user_id)
        .execute(db)
        .await?;
    let raw = token::random(token::Encoding::Base64Url);
    let expires = now + ACCOUNT_INVITE_DAYS * DAY_MS;
    sqlx::query(
        "INSERT INTO invitations (token_hash, kind, user_id, created_by, created_at, expires_at) VALUES (?, 'account', ?, ?, ?, ?)",
    )
    .bind(hash_token(&raw))
    .bind(user_id)
    .bind(by.map(|b| b.0))
    .bind(now)
    .bind(expires)
    .execute(db)
    .await?;
    let kita: Option<String> = sqlx::query_scalar("SELECT name FROM kita_profile WHERE id = 1").fetch_optional(db).await?;
    let who = by.map_or_else(|| "Es wurde".to_string(), |b| format!("{} hat", b.1));
    let text = [
        format!("Hallo {name},"),
        format!("{who} für dich ein Konto angelegt. Mit diesem Link legst du dein Passwort fest und meldest dich an (gültig {ACCOUNT_INVITE_DAYS} Tage, nur einmal verwendbar):"),
        register_url(state, &raw),
        format!("Danach meldest du dich mit deiner E-Mail-Adresse {email} und deinem Passwort an."),
    ]
    .join("\n\n");
    let subject = format!("Dein Zugang zu {}", kita.unwrap_or_else(|| "deiner Kita".into()));
    state.mail(db, &email, &subject, &text).await?;
    Ok(json!({ "expiresAt": iso_ms(expires) }))
}

/// The newest open invitation per account, for the list of users: `{ sentAt, expiresAt, expired }`
pub async fn pending_account_invites(db: &SqlitePool) -> Result<std::collections::HashMap<i64, Value>, sqlx::Error> {
    let rows: Vec<(Option<i64>, i64, i64)> = sqlx::query_as(
        "SELECT user_id, created_at, expires_at FROM invitations WHERE kind = 'account' AND used_at IS NULL AND revoked_at IS NULL ORDER BY created_at DESC",
    )
    .fetch_all(db)
    .await?;
    let mut out = std::collections::HashMap::new();
    let now = now_ms();
    for (uid, created, expires) in rows {
        if let Some(uid) = uid {
            out.entry(uid).or_insert_with(|| json!({ "sentAt": iso_ms(created), "expiresAt": iso_ms(expires), "expired": expires < now }));
        }
    }
    Ok(out)
}
