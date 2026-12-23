//! Accounts and roles (ADR 2): everybody signed in may read the roles, everything else needs users.manage. Service accounts
//! (keys of the kita) belong to the integrations and don't appear here.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{self, SessionUser};
use crate::permissions::{self, Settings};
use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, audit, invitations, settings};

/// Roles the code checks for: they can be renamed, not deleted
pub const BUILTIN_ROLES: &[&str] =
    &["erziehungsberechtigt", "vereinsmitglied", "mitarbeiter", "leitung", "vorstand", "dienstkoordination", "akquise"];

fn actor(u: &SessionUser) -> Option<(i64, &str)> {
    Some((u.id, u.name.as_str()))
}

// ---------- Roles ----------

/// GET /api/roles
pub async fn list_roles(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_user(&state, &db, &headers).await?;
    let counts: HashMap<String, i64> = sqlx::query_as::<_, (String, i64)>("SELECT role_key, count(*) FROM user_roles GROUP BY role_key")
        .fetch_all(&db)
        .await?
        .into_iter()
        .collect();
    let roles: Vec<(String, String)> = sqlx::query_as("SELECT key, label FROM roles").fetch_all(&db).await?;
    Ok(Json(Value::Array(
        roles
            .into_iter()
            .map(|(k, l)| json!({ "key": k, "label": l, "builtin": BUILTIN_ROLES.contains(&k.as_str()), "people": counts.get(&k).copied().unwrap_or(0) }))
            .collect(),
    )))
}

fn role_label(o: &Obj) -> Result<String, ApiError> {
    o.text("label", 1, 60, "Name fehlt")
}

/// POST /api/roles
pub async fn create_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "users.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let key = match o.get("key") {
        Some(Value::String(k)) => k.clone(),
        _ => return Err(invalid("key", "Text erwartet")),
    };
    let ok = key.len() <= 40
        && key.starts_with(|c: char| c.is_ascii_lowercase())
        && key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
    if !ok {
        return Err(invalid("key", "Nur Kleinbuchstaben, Ziffern, _"));
    }
    let label = role_label(&o)?;
    let res =
        sqlx::query("INSERT INTO roles (key, label) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(&key).bind(&label).execute(&db).await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(409, "Rolle existiert bereits"));
    }
    audit::write(&db, actor(&me), "role.created", "role", None, &format!("Rolle angelegt: {label} ({key})")).await?;
    Ok((StatusCode::CREATED, Json(json!({ "key": key, "label": label }))).into_response())
}

/// PATCH /api/roles/:key
pub async fn rename_role(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "users.manage").await?;
    let m = validate::object(body)?;
    let before: Option<String> = sqlx::query_scalar("SELECT label FROM roles WHERE key = ?").bind(&key).fetch_optional(&db).await?;
    let Some(before) = before else { return Err(ApiError::new(404, "Rolle nicht gefunden")) };
    let label = role_label(&Obj(&m))?;
    sqlx::query("UPDATE roles SET label = ? WHERE key = ?").bind(&label).bind(&key).execute(&db).await?;
    if before != label {
        audit::write(&db, actor(&me), "role.renamed", "role", None, &format!("Rolle umbenannt: {before} → {label} ({key})")).await?;
    }
    Ok(Json(json!({ "key": key, "label": label })))
}

/// DELETE /api/roles/:key – only roles of the kita's own that nobody has and no audience uses
pub async fn delete_role(State(state): State<AppState>, headers: HeaderMap, Path(key): Path<String>) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "users.manage").await?;
    let label: Option<String> = sqlx::query_scalar("SELECT label FROM roles WHERE key = ?").bind(&key).fetch_optional(&db).await?;
    let Some(label) = label else { return Err(ApiError::new(404, "Rolle nicht gefunden")) };
    if BUILTIN_ROLES.contains(&key.as_str()) {
        return Err(ApiError::new(409, "Eingebaute Rollen lassen sich nicht löschen, nur umbenennen."));
    }
    let people: i64 = sqlx::query_scalar("SELECT count(*) FROM user_roles WHERE role_key = ?").bind(&key).fetch_one(&db).await?;
    if people > 0 {
        let who = if people == 1 { "einer Person".to_string() } else { format!("{people} Personen") };
        return Err(ApiError::new(409, format!("Die Rolle ist noch {who} zugeordnet. Bitte zuerst dort entfernen.")));
    }
    let used: i64 =
        sqlx::query_scalar("SELECT count(*) FROM audience_rules WHERE kind = 'rolle' AND role_key = ?").bind(&key).fetch_one(&db).await?;
    if used > 0 {
        return Err(ApiError::new(
            409,
            format!(
                "Die Rolle wird noch bei „Sichtbar für“ verwendet ({used}×, z. B. bei Mitteilungen, Wiki-Seiten oder Ordnern). Bitte dort zuerst ändern."
            ),
        ));
    }
    sqlx::query("DELETE FROM roles WHERE key = ?").bind(&key).execute(&db).await?;
    // take it out of the permissions of the roles
    let s = settings::get(&db).await?;
    if let Some(rp) = s["rolePermissions"].as_object().filter(|rp| rp.contains_key(&key)) {
        let mut rest = rp.clone();
        rest.shift_remove(&key);
        let mut patch = Map::new();
        patch.insert("rolePermissions".into(), Value::Object(rest));
        settings::update(&db, &patch).await?;
    }
    audit::write(&db, actor(&me), "role.deleted", "role", None, &format!("Rolle gelöscht: {label} ({key})")).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

// ---------- Accounts ----------

/// An account as `/api/users` shows it
pub async fn user_with_roles(db: &SqlitePool, id: i64) -> Result<Option<Value>, sqlx::Error> {
    let u: Option<(i64, String, String, bool, String, String)> =
        sqlx::query_as("SELECT id, email, name, active, created_at, password_hash FROM users WHERE id = ?")
            .bind(id)
            .fetch_optional(db)
            .await?;
    let Some((id, email, name, active, created_at, hash)) = u else { return Ok(None) };
    let roles: Vec<String> = sqlx::query_scalar("SELECT role_key FROM user_roles WHERE user_id = ?").bind(id).fetch_all(db).await?;
    Ok(Some(
        json!({ "id": id, "email": email, "name": name, "active": active, "createdAt": created_at, "hasLogin": !hash.is_empty(), "roles": roles }),
    ))
}

pub async fn assert_roles_exist(db: &SqlitePool, keys: &[String]) -> Result<(), ApiError> {
    let mut missing = Vec::new();
    for k in keys {
        let found: Option<String> = sqlx::query_scalar("SELECT key FROM roles WHERE key = ?").bind(k).fetch_optional(db).await?;
        if found.is_none() {
            missing.push(k.as_str());
        }
    }
    if !missing.is_empty() {
        return Err(ApiError::new(400, format!("Unbekannte Rolle(n): {}", missing.join(", "))));
    }
    Ok(())
}

pub async fn set_roles(db: &SqlitePool, user_id: i64, keys: &[String]) -> Result<(), sqlx::Error> {
    let mut tx = db.begin().await?;
    sqlx::query("DELETE FROM user_roles WHERE user_id = ?").bind(user_id).execute(&mut *tx).await?;
    let mut seen = HashSet::new();
    for k in keys.iter().filter(|k| seen.insert(k.as_str())) {
        sqlx::query("INSERT INTO user_roles (user_id, role_key) VALUES (?, ?)").bind(user_id).bind(k).execute(&mut *tx).await?;
    }
    tx.commit().await
}

/// Without a password the person can't sign in with one
pub async fn create_user(db: &SqlitePool, email: &str, name: &str, password: Option<String>, roles: &[String]) -> Result<Value, ApiError> {
    assert_roles_exist(db, roles).await?;
    let taken: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(email).fetch_optional(db).await?;
    if taken.is_some() {
        return Err(ApiError::new(409, "E-Mail ist bereits vergeben"));
    }
    let hash = match password {
        Some(p) => auth::PASSWORDS.hash(p).await.map_err(auth::busy)?,
        None => String::new(),
    };
    let (id,): (i64,) = sqlx::query_as("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id")
        .bind(email)
        .bind(name)
        .bind(hash)
        .fetch_one(db)
        .await?;
    set_roles(db, id, roles).await?;
    Ok(user_with_roles(db, id).await?.expect("just created"))
}

/// One change to accounts and roles at a time, so that two requests cannot each take the role of the board from the
/// other's last holder: each would still see one left
static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Keeps the kita from locking itself out: at least one active person keeps the role of the board
pub async fn assert_vorstand_remains(
    db: &SqlitePool,
    user_id: i64,
    roles: Option<&[String]>,
    active: Option<bool>,
) -> Result<(), ApiError> {
    let holders: Vec<(i64, bool)> =
        sqlx::query_as("SELECT u.id, u.active FROM users u JOIN user_roles r ON r.user_id = u.id WHERE r.role_key = 'vorstand'")
            .fetch_all(db)
            .await?;
    let before = holders.iter().filter(|h| h.1).count() as i64;
    let target: Option<bool> = sqlx::query_scalar("SELECT active FROM users WHERE id = ?").bind(user_id).fetch_optional(db).await?;
    let Some(target_active) = target else { return Ok(()) };
    let had = holders.iter().any(|h| h.0 == user_id);
    let has = roles.map_or(had, |r| r.iter().any(|x| x == "vorstand"));
    let is_active = active.unwrap_or(target_active);
    let after = before - i64::from(had && target_active) + i64::from(has && is_active);
    if before > 0 && after == 0 {
        return Err(ApiError::new(
            409,
            "Mindestens eine aktive Person muss die Rolle Vorstand behalten – sonst kann niemand mehr Konten und Rechte verwalten. Bitte zuerst eine andere Person zum Vorstand machen.",
        ));
    }
    Ok(())
}

/// Deletes an account for good: personal data goes with it by ON DELETE CASCADE, shared content stays without an author.
/// Older columns without ON DELETE are set to NULL first.
pub async fn delete_user(db: &SqlitePool, id: i64) -> Result<(), sqlx::Error> {
    let mut tx = db.begin().await?;
    delete_users(&mut tx, &[id]).await?;
    tx.commit().await
}

/// `delete_user` for several people within a transaction
pub async fn delete_users(c: &mut SqliteConnection, ids: &[i64]) -> Result<(), sqlx::Error> {
    let columns = crate::db::references(c, "users").await?;
    for id in ids {
        for r in columns.iter().filter(|r| r.on_delete == "NO ACTION") {
            sqlx::query(AssertSqlSafe(format!("UPDATE {} SET {col} = NULL WHERE {col} = ?", r.table, col = r.column)))
                .bind(id)
                .execute(&mut *c)
                .await?;
        }
        sqlx::query("DELETE FROM users WHERE id = ?").bind(id).execute(&mut *c).await?;
    }
    Ok(())
}

/// The account of a path: missing or a service account → 404
async fn person(db: &SqlitePool, id: &str) -> Result<i64, ApiError> {
    let not_found = || ApiError::new(404, "Nutzer nicht gefunden");
    let id: i64 = id.parse().map_err(|_| not_found())?;
    let row: Option<bool> = sqlx::query_scalar("SELECT is_service FROM users WHERE id = ?").bind(id).fetch_optional(db).await?;
    match row {
        Some(false) => Ok(id),
        _ => Err(not_found()),
    }
}

async fn manager(state: &AppState, db: &SqlitePool, headers: &HeaderMap) -> Result<SessionUser, ApiError> {
    auth::require_permission(state, db, headers, "users.manage").await
}

/// GET /api/users
pub async fn list_users(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    manager(&state, &db, &headers).await?;
    let all: Vec<(i64, String, String, bool, String, String)> =
        sqlx::query_as("SELECT id, email, name, active, created_at, password_hash FROM users WHERE is_service = 0 ORDER BY name")
            .fetch_all(&db)
            .await?;
    let links: Vec<(i64, String)> = sqlx::query_as("SELECT user_id, role_key FROM user_roles").fetch_all(&db).await?;
    let invites = invitations::pending_account_invites(&db).await?;
    Ok(Json(Value::Array(
        all.into_iter()
            .map(|(id, email, name, active, created_at, hash)| {
                let invitation = if hash.is_empty() { invites.get(&id).cloned().unwrap_or(Value::Null) } else { Value::Null };
                let roles: Vec<&String> = links.iter().filter(|l| l.0 == id).map(|l| &l.1).collect();
                json!({ "id": id, "email": email, "name": name, "active": active, "createdAt": created_at, "hasLogin": !hash.is_empty(), "invitation": invitation, "roles": roles })
            })
            .collect(),
    )))
}

fn role_list(o: &Obj) -> Result<Vec<String>, ApiError> {
    Ok(o.opt_str_array("roles")?.unwrap_or_default())
}

fn opt_password(o: &Obj) -> Result<Option<String>, ApiError> {
    match o.get("password") {
        None => Ok(None),
        Some(Value::String(p)) => auth::check_password(p, "password").map(|()| Some(p.clone())),
        Some(_) => Err(invalid("password", "Text erwartet")),
    }
}

/// POST /api/users – without a password with an invitation by mail (`invite`, on by default)
pub async fn create(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = manager(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let email = o.email("email")?;
    let name = o.text("name", 1, usize::MAX, "Zu kurz")?;
    let pw = opt_password(&o)?;
    let roles = role_list(&o)?;
    let invite = o.opt_bool("invite")?.unwrap_or(true);
    let with_password = pw.is_some();
    let user = create_user(&db, &email, &name, pw, &roles).await?;
    if invite && !with_password {
        invitations::invite_account(&state, &db, user["id"].as_i64().expect("id"), Some((me.id, &me.name))).await?;
    }
    Ok((StatusCode::CREATED, Json(user)).into_response())
}

/// POST /api/users/:id/invite – sends the invitation (again), the old one becomes invalid
pub async fn invite(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = manager(&state, &db, &headers).await?;
    let id = person(&db, &id).await?;
    Ok(Json(invitations::invite_account(&state, &db, id, Some((me.id, &me.name))).await?))
}

/// GET /api/users/:id
pub async fn get_user(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    manager(&state, &db, &headers).await?;
    let id = person(&db, &id).await?;
    user_with_roles(&db, id).await?.map(Json).ok_or_else(|| ApiError::new(404, "Nutzer nicht gefunden"))
}

/// PATCH /api/users/:id – deactivating or a new password ends all sessions of the person
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = manager(&state, &db, &headers).await?;
    let _one = ONE_AT_A_TIME.lock().await;
    let id = person(&db, &id).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let email = o.opt_email("email")?;
    let name = o.opt_text_required("name", 1, usize::MAX, "Zu kurz")?;
    let active = o.opt_bool("active")?;
    let pw = opt_password(&o)?;
    let Some(before) = user_with_roles(&db, id).await? else { return Err(ApiError::new(404, "Nutzer nicht gefunden")) };
    if id == me.id && active == Some(false) {
        return Err(ApiError::new(400, "Eigenes Konto kann nicht deaktiviert werden"));
    }
    if active == Some(false) {
        assert_vorstand_remains(&db, id, None, Some(false)).await?;
    }
    if let Some(e) = &email {
        let other: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(e).fetch_optional(&db).await?;
        if other.is_some_and(|o| o != id) {
            return Err(ApiError::new(409, "E-Mail ist bereits vergeben"));
        }
    }
    let mut rest = Map::new();
    if let Some(e) = &email {
        rest.insert("email".into(), json!(e));
    }
    if let Some(n) = &name {
        rest.insert("name".into(), json!(n));
    }
    if let Some(a) = active {
        rest.insert("active".into(), json!(a));
    }
    // Before the transaction, which would otherwise hold the database while it waits
    let hash = match &pw {
        Some(p) => Some(auth::PASSWORDS.hash(p.clone()).await.map_err(auth::busy)?),
        None => None,
    };
    let mut tx = db.begin().await?;
    if let Some(e) = &email {
        sqlx::query("UPDATE users SET email = ? WHERE id = ?").bind(e).bind(id).execute(&mut *tx).await?;
    }
    if let Some(n) = &name {
        sqlx::query("UPDATE users SET name = ? WHERE id = ?").bind(n).bind(id).execute(&mut *tx).await?;
    }
    if let Some(a) = active {
        sqlx::query("UPDATE users SET active = ? WHERE id = ?").bind(a).bind(id).execute(&mut *tx).await?;
        // the day of leaving, for the retention of documents about people: set when deactivated, cleared when reactivated
        if before["active"] != json!(a) {
            sqlx::query("UPDATE users SET deactivated_at = ? WHERE id = ?")
                .bind((!a).then(crate::iso_now))
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
    }
    if let Some(hash) = hash {
        sqlx::query("UPDATE users SET password_hash = ? WHERE id = ?").bind(hash).bind(id).execute(&mut *tx).await?;
    }
    if active == Some(false) || pw.is_some() {
        sqlx::query("DELETE FROM sessions WHERE user_id = ?").bind(id).execute(&mut *tx).await?;
    }
    if email.as_ref().is_some_and(|e| before["email"] != json!(e)) {
        auth::address_changed(&mut tx, id, id == me.id).await?;
    }
    tx.commit().await?;
    let mut changes = audit::diff(before.as_object().expect("object"), &rest);
    if pw.is_some() {
        changes.insert("password".into(), json!(["…", "neu gesetzt"]));
    }
    if !changes.is_empty() {
        let summary = format!("Nutzer {} geändert", before["name"].as_str().unwrap_or_default());
        audit::write_changes(&db, Some((me.id, &me.name)), "user.updated", "user", Some(id.to_string()), &summary, Some(&changes)).await?;
    }
    Ok(Json(user_with_roles(&db, id).await?.unwrap_or(Value::Null)))
}

/// DELETE /api/users/:id – personal data goes, shared content stays without an author
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = manager(&state, &db, &headers).await?;
    let _one = ONE_AT_A_TIME.lock().await;
    let id = person(&db, &id).await?;
    let Some(before) = user_with_roles(&db, id).await? else { return Err(ApiError::new(404, "Nutzer nicht gefunden")) };
    if id == me.id {
        return Err(ApiError::new(400, "Das eigene Konto kann hier nicht gelöscht werden"));
    }
    assert_vorstand_remains(&db, id, None, Some(false)).await?;
    delete_user(&db, id).await?;
    let roles = before["roles"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).unwrap_or_default();
    let mut changes = Map::new();
    changes.insert("email".into(), json!([before["email"], null]));
    changes.insert("roles".into(), json!([roles, null]));
    let summary = format!("Nutzer {} gelöscht", before["name"].as_str().unwrap_or_default());
    audit::write_changes(&db, Some((me.id, &me.name)), "user.deleted", "user", Some(id.to_string()), &summary, Some(&changes)).await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// PUT /api/users/:id/roles – nobody takes the management of accounts from themselves
pub async fn put_roles(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = manager(&state, &db, &headers).await?;
    let _one = ONE_AT_A_TIME.lock().await;
    let id = person(&db, &id).await?;
    let m = validate::object(body)?;
    let keys = role_list(&Obj(&m))?;
    let Some(before) = user_with_roles(&db, id).await? else { return Err(ApiError::new(404, "Nutzer nicht gefunden")) };
    assert_roles_exist(&db, &keys).await?;
    if id == me.id {
        let s = Settings::from_doc(&settings::get(&db).await?);
        if !permissions::permissions_for(&keys, &s).contains(&"users.manage") {
            return Err(ApiError::new(400, "Damit würdest du dir selbst die Nutzerverwaltung entziehen."));
        }
    }
    assert_vorstand_remains(&db, id, Some(&keys), None).await?;
    set_roles(&db, id, &keys).await?;
    let after = user_with_roles(&db, id).await?.expect("exists");
    let sorted = |v: &Value| {
        let mut r: Vec<String> =
            v["roles"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        r.sort();
        r
    };
    let (a, b) = (sorted(&before), sorted(&after));
    if a != b {
        let mut changes = Map::new();
        changes.insert("roles".into(), json!([a, b]));
        let summary = format!("Rollen von {} geändert", after["name"].as_str().unwrap_or_default());
        audit::write_changes(&db, Some((me.id, &me.name)), "user.roles", "user", Some(id.to_string()), &summary, Some(&changes)).await?;
    }
    Ok(Json(after))
}
