//! Members of the association: a member has the role `vereinsmitglied` and a row in `memberships`. Only with
//! `members.manage`.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission};
use crate::dates::today;
use crate::family_routes::add_person;
use crate::people::{self, ROLE_GUARDIAN, ROLE_MEMBER, Who};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, empty_to_null, invalid, iso_date, path_int};
use crate::{ApiError, AppState};

type Body = Result<Json<Value>, JsonRejection>;
type Values = Vec<(&'static str, Option<String>)>;

async fn start(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "members.manage").await?;
    Ok((db, me))
}

/// Given fields as columns; empty is stored as `null`
fn membership_values(m: &Map<String, Value>) -> Result<Values, ApiError> {
    let o = Obj(m);
    let mut out: Values = Vec::new();
    out.extend(o.opt_text("memberNumber", 30)?.map(|v| ("member_number", empty_to_null(v))));
    out.extend(o.opt_enum("type", &["ordentlich", "foerdernd"], false)?.map(|v| ("type", v)));
    for (col, k) in [("joined_at", "joinedAt"), ("left_at", "leftAt")] {
        match o.opt_text(k, usize::MAX)? {
            None => {}
            Some(v) => out.push((col, empty_to_null(v).map(|s| iso_date(k, &s).map(|d| d.to_string())).transpose()?)),
        }
    }
    out.extend(o.opt_text("notes", 2000)?.map(|v| ("notes", empty_to_null(v))));
    Ok(out)
}

async fn save(c: &mut SqliteConnection, user_id: i64, values: Values) -> Result<(), ApiError> {
    if let Some(number) = values.iter().find(|v| v.0 == "member_number").and_then(|v| v.1.as_ref()) {
        let taken: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM memberships WHERE member_number = ? AND user_id != ?)")
            .bind(number)
            .bind(user_id)
            .fetch_one(&mut *c)
            .await?;
        if taken {
            return Err(ApiError::new(409, format!("Mitgliedsnummer {number} ist bereits vergeben")));
        }
    }
    sqlx::query("INSERT INTO memberships (user_id) VALUES (?) ON CONFLICT DO NOTHING").bind(user_id).execute(&mut *c).await?;
    for (col, v) in values {
        // column names from `membership_values`
        sqlx::query(AssertSqlSafe(format!("UPDATE memberships SET {col} = ? WHERE user_id = ?")))
            .bind(v)
            .bind(user_id)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// Row of a new member from an import, unless there is one; a number that is taken is left out
pub async fn ensure_membership(c: &mut SqliteConnection, user_id: i64, joined: Date, number: Option<&str>) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO memberships (user_id, joined_at, member_number)
         SELECT ?1, ?2, iif(EXISTS (SELECT 1 FROM memberships WHERE member_number = ?3), NULL, ?3)
         WHERE NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = ?1)",
    )
    .bind(user_id)
    .bind(joined.to_string())
    .bind(number)
    .execute(c)
    .await?;
    Ok(done.rows_affected() > 0)
}

/// Members by name; „ausgetreten“ from the day they left
async fn list(db: &SqlitePool) -> Result<Vec<Value>, sqlx::Error> {
    let ids = people::ids_with_role(db, ROLE_MEMBER).await?;
    let mut people = people::with_profiles(db, &ids).await?;
    type Row = (i64, Option<String>, String, Option<String>, Option<String>, Option<String>);
    let rows: Vec<Row> =
        sqlx::query_as("SELECT user_id, member_number, type, joined_at, left_at, notes FROM memberships").fetch_all(db).await?;
    let day = today().to_string();
    for p in &mut people {
        let m = rows.iter().find(|m| p["id"] == m.0);
        let left = m.and_then(|m| m.4.as_ref()).is_some_and(|d| *d <= day);
        p["isGuardian"] = json!(p["roles"].as_array().is_some_and(|r| r.iter().any(|x| x == ROLE_GUARDIAN)));
        p["membership"] =
            json!(m.map(|m| json!({ "userId": m.0, "memberNumber": m.1, "type": m.2, "joinedAt": m.3, "leftAt": m.4, "notes": m.5 })));
        p["status"] = json!(if left { "ausgetreten" } else { "aktiv" });
    }
    Ok(people)
}

async fn one(db: &SqlitePool, id: i64) -> Result<Json<Option<Value>>, sqlx::Error> {
    Ok(Json(list(db).await?.into_iter().find(|p| p["id"] == id)))
}

async fn is_member(c: &mut SqliteConnection, id: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ? AND role_key = ?)")
        .bind(id)
        .bind(ROLE_MEMBER)
        .fetch_one(c)
        .await
}

async fn require_member(c: &mut SqliteConnection, id: i64) -> Result<(), ApiError> {
    if is_member(c, id).await? { Ok(()) } else { Err(ApiError::new(404, "Mitglied nicht gefunden")) }
}

/// GET /api/members
pub async fn get(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    Ok(Json(Value::Array(list(&db).await?)))
}

/// POST /api/members – an existing or a new person; joined today unless given
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let mut values = match o.get("membership") {
        None => vec![],
        Some(Value::Object(m)) => membership_values(m)?,
        Some(_) => return Err(invalid("membership", "Objekt erwartet")),
    };
    if !values.iter().any(|v| v.0 == "joined_at") {
        values.push(("joined_at", Some(today().to_string())));
    }
    let invite = o.opt_bool("invite")?.unwrap_or(true);
    let who = Who::parse(&o)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if let Who::Existing(id) = who
        && is_member(&mut tx, id).await?
    {
        return Err(ApiError::new(409, "Die Person ist bereits Mitglied"));
    }
    let (id, new) = add_person(&mut tx, who, ROLE_MEMBER).await?;
    save(&mut tx, id, values).await?;
    tx.commit().await?;
    if new && invite {
        crate::invitations::invite_account(&state, &db, id, Some((me.id, &me.name))).await?;
    }
    Ok((StatusCode::CREATED, one(&db, id).await?).into_response())
}

/// PATCH /api/members/:userId
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Option<Value>>, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let values = membership_values(&validate::object(body)?)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    require_member(&mut tx, id).await?;
    save(&mut tx, id, values).await?;
    tx.commit().await?;
    Ok(one(&db, id).await?)
}

/// DELETE /api/members/:userId – the person stays; for someone leaving, `leftAt` is better
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    require_member(&mut tx, id).await?;
    people::remove_role(&mut tx, id, ROLE_MEMBER).await?;
    sqlx::query("DELETE FROM memberships WHERE user_id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
