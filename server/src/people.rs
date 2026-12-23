//! People: search, details (personal data, membership, children) and editing the personal data. A person is an
//! account with optional personal data; without a password there is no sign-in with one.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{self, SessionUser};
use crate::permissions::permissions_for;
use crate::search::{Doc, Hit};
use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, audit};

pub const ROLE_MEMBER: &str = "vereinsmitglied";
pub const ROLE_GUARDIAN: &str = "erziehungsberechtigt";

/// Personal data: (column, field, maximum length)
pub const PROFILE_FIELDS: &[(&str, &str, usize)] = &[
    ("phone", "phone", 50),
    ("street", "street", 200),
    ("postal_code", "postalCode", 20),
    ("city", "city", 100),
    ("notes", "notes", 2000),
];

fn can(me: &SessionUser, perms: &[&str]) -> bool {
    perms.iter().any(|p| me.permissions.contains(p))
}

pub async fn has_role(db: &SqlitePool, user_id: i64, role: &str) -> Result<bool, sqlx::Error> {
    let r: Option<i64> = sqlx::query_scalar("SELECT user_id FROM user_roles WHERE user_id = ? AND role_key = ?")
        .bind(user_id)
        .bind(role)
        .fetch_optional(db)
        .await?;
    Ok(r.is_some())
}

/// Every active person who has the permission, by id
pub async fn ids_with_permission(db: &SqlitePool, permission: &str) -> Result<Vec<i64>, sqlx::Error> {
    let settings = auth::load_settings(db).await?;
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT u.id, r.role_key FROM users u JOIN user_roles r ON r.user_id = u.id WHERE u.active = 1 ORDER BY u.id")
            .fetch_all(db)
            .await?;
    let mut out = Vec::new();
    for of_person in rows.chunk_by(|a, b| a.0 == b.0) {
        let roles: Vec<String> = of_person.iter().map(|r| r.1.clone()).collect();
        if permissions_for(&roles, &settings).contains(&permission) {
            out.push(of_person[0].0);
        }
    }
    Ok(out)
}

/// Person by id or 404
pub async fn require_by_id(c: &mut SqliteConnection, id: i64) -> Result<String, ApiError> {
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM users WHERE id = ?").bind(id).fetch_optional(c).await?;
    name.ok_or_else(|| ApiError::new(404, "Person nicht gefunden"))
}

pub async fn ids_with_role(db: &SqlitePool, role: &str) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM user_roles WHERE role_key = ?").bind(role).fetch_all(db).await
}

pub async fn add_role(c: &mut SqliteConnection, user_id: i64, role: &str) -> Result<(), sqlx::Error> {
    let sql = "INSERT INTO user_roles (user_id, role_key) VALUES (?, ?) ON CONFLICT DO NOTHING";
    sqlx::query(sql).bind(user_id).bind(role).execute(c).await?;
    Ok(())
}

pub async fn remove_role(c: &mut SqliteConnection, user_id: i64, role: &str) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM user_roles WHERE user_id = ? AND role_key = ?").bind(user_id).bind(role).execute(c).await?;
    Ok(())
}

/// A person who does not exist yet
pub struct NewPerson {
    name: String,
    email: String,
    profile: Vec<(&'static str, Option<String>)>,
}

impl NewPerson {
    pub fn new(name: &str, email: &str, phone: Option<&str>) -> Self {
        let profile = phone.map(|p| ("phone", Some(p.to_string()))).into_iter().collect();
        Self { name: name.into(), email: email.into(), profile }
    }

    pub fn at_address(mut self, street: &Option<String>, postal_code: &Option<String>, city: &Option<String>) -> Self {
        // what is not known is left out: a person without any details has no profile row
        let known = [("street", street), ("postal_code", postal_code), ("city", city)];
        self.profile.extend(known.into_iter().filter(|(_, v)| v.is_some()).map(|(col, v)| (col, v.clone())));
        self
    }
}

/// Members and guardians are added either from the existing people or as a new person
pub enum Who {
    Existing(i64),
    New(NewPerson),
}

impl Who {
    pub fn parse(o: &Obj) -> Result<Self, ApiError> {
        let id = o.opt_id("userId")?.filter(|id| *id != 0);
        let person = match o.get("person") {
            None => None,
            Some(Value::Object(m)) => {
                let p = Obj(m);
                Some(NewPerson { name: p.text("name", 1, 200, "Name fehlt")?, email: p.email("email")?, profile: profile_values(&p)? })
            }
            Some(_) => return Err(invalid("person", "Objekt erwartet")),
        };
        match (id, person) {
            (Some(id), None) => Ok(Who::Existing(id)),
            (None, Some(p)) => Ok(Who::New(p)),
            _ => Err(ApiError::new(400, "Entweder eine bestehende Person oder eine neue Person angeben")),
        }
    }
}

/// Creates the person with one role, without a password. The invitation goes out after the transaction.
pub async fn create(c: &mut SqliteConnection, p: NewPerson, role: &str) -> Result<i64, ApiError> {
    let taken: Option<String> = sqlx::query_scalar("SELECT name FROM users WHERE email = ?").bind(&p.email).fetch_optional(&mut *c).await?;
    if let Some(name) = taken {
        let msg = format!("Unter dieser E-Mail gibt es schon eine Person ({name}). Bitte über „Bestehende Person“ hinzufügen.");
        return Err(ApiError::new(409, msg));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO users (email, name, password_hash) VALUES (?, ?, '') RETURNING id")
        .bind(p.email)
        .bind(p.name)
        .fetch_one(&mut *c)
        .await?;
    add_role(c, id, role).await?;
    upsert_profile_in(c, id, &p.profile).await?;
    Ok(id)
}

/// Name, contact, personal data and roles, by name
pub async fn with_profiles(db: &SqlitePool, ids: &[i64]) -> Result<Vec<Value>, sqlx::Error> {
    if ids.is_empty() {
        return Ok(vec![]);
    }
    let list = vec!["?"; ids.len()].join(", ");
    type Row = (i64, String, String, bool, String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
    let sql = format!(
        "SELECT u.id, u.name, u.email, u.active, u.password_hash, p.phone, p.street, p.postal_code, p.city, p.notes FROM users u \
         LEFT JOIN person_profiles p ON p.user_id = u.id WHERE u.id IN ({list}) ORDER BY u.name"
    );
    let mut q = sqlx::query_as::<_, Row>(AssertSqlSafe(sql));
    for id in ids {
        q = q.bind(id);
    }
    let rows = q.fetch_all(db).await?;
    let sql = format!("SELECT user_id, role_key FROM user_roles WHERE user_id IN ({list})");
    let mut q = sqlx::query_as::<_, (i64, String)>(AssertSqlSafe(sql));
    for id in ids {
        q = q.bind(id);
    }
    let roles = q.fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let rs: Vec<&String> = roles.iter().filter(|x| x.0 == r.0).map(|x| &x.1).collect();
            json!({
                "id": r.0, "name": r.1, "email": r.2, "active": r.3, "phone": r.5, "street": r.6, "postalCode": r.7, "city": r.8, "notes": r.9,
                "hasLogin": !r.4.is_empty(), "roles": rs,
            })
        })
        .collect())
}

/// Search index of people: name and email (without service accounts)
pub async fn search_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, String)> = sqlx::query_as("SELECT id, name, email FROM users WHERE is_service = 0").fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, name, email)| Doc { id, title: name, text: vec![Some(email)] }).collect())
}

/// Search: exactly the people whose page one may open (`access`): `users.manage` all, `members.manage` members,
/// `families.view` guardians, otherwise nobody
pub async fn search_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    let all = can(me, &["users.manage"]);
    let members = can(me, &["members.manage"]);
    let guardians = can(me, &["families.view", "families.manage"]);
    if !all && !members && !guardians {
        return Ok(vec![]);
    }
    let rows: Vec<(i64, String, String, bool)> = sqlx::query_as(
        "SELECT id, name, email, active FROM users WHERE is_service = 0 AND (?1 OR (active = 1 AND id IN (
           SELECT user_id FROM user_roles WHERE (?2 AND role_key = ?3) OR (?4 AND role_key = ?5)))) ORDER BY id",
    )
    .bind(all)
    .bind(members)
    .bind(ROLE_MEMBER)
    .bind(guardians)
    .bind(ROLE_GUARDIAN)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|r| ids.contains(&r.0))
        .map(|(id, name, email, active)| Hit {
            id,
            title: name,
            subtitle: Some(if active { email } else { format!("{email} · deaktiviert") }),
            link: format!("/personen/{id}"),
        })
        .collect())
}

struct Access {
    is_member: bool,
    is_guardian: bool,
    view: bool,
    edit: bool,
}

/// Who may see or edit this person?
async fn access(db: &SqlitePool, me: &SessionUser, id: i64) -> Result<Access, sqlx::Error> {
    let is_member = has_role(db, id, ROLE_MEMBER).await?;
    let is_guardian = has_role(db, id, ROLE_GUARDIAN).await?;
    let edit = can(me, &["users.manage"]) || (is_member && can(me, &["members.manage"])) || (is_guardian && can(me, &["families.manage"]));
    let view = edit || me.id == id || (is_guardian && can(me, &["families.view"]));
    Ok(Access { is_member, is_guardian, view, edit })
}

async fn require_person(db: &SqlitePool, id: &str) -> Result<i64, ApiError> {
    let id: i64 = id.parse().map_err(|_| invalid("id", "Ganze Zahl erwartet"))?;
    let found: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE id = ?").bind(id).fetch_optional(db).await?;
    found.ok_or_else(|| ApiError::new(404, "Person nicht gefunden"))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    q: Option<String>,
}

/// GET /api/people?q= – search for existing people (at most 20)
pub async fn search(
    State(state): State<AppState>,
    headers: HeaderMap,
    q: Result<Query<SearchQuery>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    if !can(&me, &["members.manage", "families.manage", "users.manage"]) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let Query(q) = q.map_err(|_| ApiError::new(400, "Ungültige Eingabe"))?;
    let term = q.q.unwrap_or_default().trim().to_string();
    if term.is_empty() {
        return Err(invalid("q", "Zu kurz"));
    }
    if term.chars().count() > 100 {
        return Err(invalid("q", "Höchstens 100 Zeichen"));
    }
    let like = format!("%{term}%");
    let ids: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE name LIKE ?1 OR email LIKE ?1 LIMIT 20").bind(like).fetch_all(&db).await?;
    let people = with_profiles(&db, &ids).await?;
    Ok(Json(Value::Array(
        people.into_iter().map(|p| json!({ "id": p["id"], "name": p["name"], "email": p["email"], "roles": p["roles"] })).collect(),
    )))
}

/// GET /api/people/:id
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = require_person(&db, &id).await?;
    let a = access(&db, &me, id).await?;
    if !a.view {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut person = with_profiles(&db, &[id]).await?.remove(0);
    let membership = if a.is_member && (can(&me, &["members.manage"]) || me.id == id) {
        type M = (i64, Option<String>, String, Option<String>, Option<String>, Option<String>);
        let m: Option<M> =
            sqlx::query_as("SELECT user_id, member_number, type, joined_at, left_at, notes FROM memberships WHERE user_id = ?")
                .bind(id)
                .fetch_optional(&db)
                .await?;
        m.map_or(Value::Null, |m| json!({ "userId": m.0, "memberNumber": m.1, "type": m.2, "joinedAt": m.3, "leftAt": m.4, "notes": m.5 }))
    } else {
        Value::Null
    };
    let children = if a.is_guardian {
        type C = (i64, String, String, Option<String>, Option<String>);
        let rows: Vec<C> = sqlx::query_as(
            "SELECT c.id, c.first_name, c.last_name, c.birth_date, g.relation FROM child_guardians g JOIN children c ON c.id = g.child_id WHERE g.user_id = ? ORDER BY c.first_name",
        )
        .bind(id)
        .fetch_all(&db)
        .await?;
        rows.into_iter().map(|c| json!({ "id": c.0, "firstName": c.1, "lastName": c.2, "birthDate": c.3, "relation": c.4 })).collect()
    } else {
        vec![]
    };
    let o = person.as_object_mut().expect("object");
    o.insert("isMember".into(), json!(a.is_member));
    o.insert("isGuardian".into(), json!(a.is_guardian));
    o.insert("canEdit".into(), json!(a.edit));
    o.insert("membership".into(), membership);
    o.insert("children".into(), Value::Array(children));
    Ok(Json(person))
}

/// Saves personal data: empty texts as null, missing ones unchanged
pub async fn upsert_profile(db: &SqlitePool, user_id: i64, values: &[(&str, Option<String>)]) -> Result<(), sqlx::Error> {
    let mut tx = db.begin().await?;
    upsert_profile_in(&mut tx, user_id, values).await?;
    tx.commit().await
}

/// `upsert_profile` within a transaction
pub async fn upsert_profile_in(c: &mut SqliteConnection, user_id: i64, values: &[(&str, Option<String>)]) -> Result<(), sqlx::Error> {
    if values.is_empty() {
        return Ok(());
    }
    sqlx::query("INSERT INTO person_profiles (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING").bind(user_id).execute(&mut *c).await?;
    for (col, v) in values {
        // column names from PROFILE_FIELDS
        sqlx::query(AssertSqlSafe(format!("UPDATE person_profiles SET {col} = ? WHERE user_id = ?")))
            .bind(v.clone().filter(|s| !s.is_empty()))
            .bind(user_id)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// Personal data from a request body
pub fn profile_values(o: &Obj) -> Result<Vec<(&'static str, Option<String>)>, ApiError> {
    let mut out = Vec::new();
    for &(col, field, max) in PROFILE_FIELDS {
        if let Some(v) = o.opt_text(field, max)? {
            out.push((col, v));
        }
    }
    Ok(out)
}

/// PATCH /api/people/:id
pub async fn patch(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = require_person(&db, &id).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.opt_text_required("name", 1, 200, "Zu kurz")?;
    let email = o.opt_email("email")?;
    let profile = profile_values(&o)?;
    update_person(&db, &me, id, name, email, &profile).await?;
    Ok(Json(with_profiles(&db, &[id]).await?.remove(0)))
}

/// Saves the checked fields (`PATCH /api/people/:id`), with a check of the permissions.
///
/// The email is the access (sign-in link): whoever changes it can take over the account. So without `users.manage`
/// only for people who are nothing but member or guardian (the board manages accounts, ADR 2). Sending an unchanged
/// email along stays allowed.
async fn update_person(
    db: &SqlitePool,
    me: &SessionUser,
    id: i64,
    name: Option<String>,
    email: Option<String>,
    profile: &[(&str, Option<String>)],
) -> Result<(), ApiError> {
    if !access(db, me, id).await?.edit {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let (before_name, before_email): (String, String) =
        sqlx::query_as("SELECT name, email FROM users WHERE id = ?").bind(id).fetch_one(db).await?;
    let new_email = email.as_deref().filter(|e| *e != before_email);
    if let Some(e) = new_email {
        let roles: Vec<String> = sqlx::query_scalar("SELECT role_key FROM user_roles WHERE user_id = ?").bind(id).fetch_all(db).await?;
        let plain = roles.iter().all(|r| r == ROLE_MEMBER || r == ROLE_GUARDIAN);
        if !can(me, &["users.manage"]) && !plain {
            return Err(ApiError::new(403, "Die E-Mail dieser Person kann nur der Vorstand ändern"));
        }
        let other: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(e).fetch_optional(db).await?;
        if other.is_some_and(|x| x != id) {
            return Err(ApiError::new(409, "E-Mail ist bereits vergeben"));
        }
    }
    let mut tx = db.begin().await?;
    if let Some(n) = &name {
        sqlx::query("UPDATE users SET name = ? WHERE id = ?").bind(n).bind(id).execute(&mut *tx).await?;
    }
    if let Some(e) = new_email {
        sqlx::query("UPDATE users SET email = ? WHERE id = ?").bind(e).bind(id).execute(&mut *tx).await?;
        // open sessions, invitations and sign-in links belong to the old address
        crate::auth::address_changed(&mut tx, id, id == me.id).await?;
    }
    tx.commit().await?;
    if let Some(e) = new_email {
        let mut changes = serde_json::Map::new();
        changes.insert("email".into(), json!([before_email, e]));
        let summary = format!("E-Mail von {before_name} geändert");
        audit::write_changes(db, Some((me.id, &me.name)), "user.updated", "user", Some(id.to_string()), &summary, Some(&changes)).await?;
    }
    upsert_profile(db, id, profile).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::users;

    async fn person(db: &SqlitePool, email: &str, roles: &[&str]) -> i64 {
        let roles: Vec<String> = roles.iter().map(|r| r.to_string()).collect();
        users::create_user(db, email, email, None, &roles).await.unwrap()["id"].as_i64().unwrap()
    }

    async fn email_of(db: &SqlitePool, id: i64) -> String {
        sqlx::query_scalar("SELECT email FROM users WHERE id = ?").bind(id).fetch_one(db).await.unwrap()
    }

    async fn sessions(db: &SqlitePool, id: i64) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM sessions WHERE user_id = ?").bind(id).fetch_one(db).await.unwrap()
    }

    async fn set_email(db: &SqlitePool, actor: i64, id: i64, email: &str) -> Result<(), ApiError> {
        let me = auth::load_user(db, actor).await.unwrap().unwrap();
        update_person(db, &me, id, None, Some(email.into()), &[]).await
    }

    fn status(r: Result<(), ApiError>) -> u16 {
        r.map_or_else(|e| axum::response::IntoResponse::into_response(e).status().as_u16(), |()| 200)
    }

    #[tokio::test]
    async fn email_change_needs_users_manage_unless_only_member_or_guardian() {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        let vorstand = person(&db, "vorstand@test.local", &["vorstand", ROLE_GUARDIAN, ROLE_MEMBER]).await;
        let leitung = person(&db, "lea@test.local", &["mitarbeiter", "leitung"]).await;
        let anna = person(&db, "anna@test.local", &["mitarbeiter", ROLE_GUARDIAN]).await;
        let eb = person(&db, "eb@test.local", &[ROLE_GUARDIAN]).await;
        for (i, id) in [vorstand, leitung, anna, eb].into_iter().enumerate() {
            sqlx::query("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
                .bind(format!("s{i}"))
                .bind(id)
                .bind(crate::now_ms() + 60_000)
                .execute(&db)
                .await
                .unwrap();
        }

        // the board member is also a guardian: the head may edit personal data, but not the email
        let err = set_email(&db, leitung, vorstand, "lea-zweit@test.local").await.unwrap_err();
        let res = axum::response::IntoResponse::into_response(err);
        assert_eq!(res.status(), 403);
        let body = axum::body::to_bytes(res.into_body(), 1024).await.unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({ "error": "Die E-Mail dieser Person kann nur der Vorstand ändern" })
        );
        assert_eq!(email_of(&db, vorstand).await, "vorstand@test.local");
        assert_eq!(sessions(&db, vorstand).await, 1);
        // one more role besides guardian is enough
        assert_eq!(status(set_email(&db, leitung, anna, "lea-zweit@test.local").await), 403);
        assert_eq!(email_of(&db, anna).await, "anna@test.local");

        // sending the unchanged email along is allowed: no log entry, sessions stay
        let me = auth::load_user(&db, leitung).await.unwrap().unwrap();
        update_person(&db, &me, vorstand, None, Some("vorstand@test.local".into()), &[("phone", Some("0221 9".into()))]).await.unwrap();
        assert_eq!(sessions(&db, vorstand).await, 1);
        let entries: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_log").fetch_one(&db).await.unwrap();
        assert_eq!(entries, 0);
        let phone: Option<String> =
            sqlx::query_scalar("SELECT phone FROM person_profiles WHERE user_id = ?").bind(vorstand).fetch_one(&db).await.unwrap();
        assert_eq!(phone.as_deref(), Some("0221 9"));

        // only a guardian: allowed, logged, existing sessions end
        assert_eq!(status(set_email(&db, leitung, eb, "vorstand@test.local").await), 409);
        set_email(&db, leitung, eb, "eb-neu@test.local").await.unwrap();
        assert_eq!(email_of(&db, eb).await, "eb-neu@test.local");
        assert_eq!(sessions(&db, eb).await, 0);
        let (actor, action, entity_type, entity_id, summary, changes): (i64, String, String, String, String, String) =
            sqlx::query_as("SELECT actor_id, action, entity_type, entity_id, summary, changes FROM audit_log")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(
            (actor, action.as_str(), entity_type.as_str(), entity_id, summary.as_str()),
            (leitung, "user.updated", "user", eb.to_string(), "E-Mail von eb@test.local geändert")
        );
        assert_eq!(serde_json::from_str::<Value>(&changes).unwrap(), json!({ "email": ["eb@test.local", "eb-neu@test.local"] }));

        // the board (users.manage) may change any email; its own without being signed out
        set_email(&db, vorstand, anna, "anna-neu@test.local").await.unwrap();
        assert_eq!(sessions(&db, anna).await, 0);
        set_email(&db, vorstand, vorstand, "vorstand-neu@test.local").await.unwrap();
        assert_eq!(email_of(&db, vorstand).await, "vorstand-neu@test.local");
        assert_eq!(sessions(&db, vorstand).await, 1);
    }
}
