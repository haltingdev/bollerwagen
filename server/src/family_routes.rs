//! `/api/families`: children, guardians, contact persons, households and change requests. See: `families.view`; change:
//! `families.manage`. Contact persons are also for the guardians of the child. Every change loads, checks and writes
//! within one write transaction.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction};

use crate::auth::{SessionUser, require_permission, require_user};
use crate::families::{self as service, Child, HEALTH_CONSENT_KEY, redact};
use crate::notifications::{NotifyInput, notify};
use crate::people::{self, ROLE_GUARDIAN, ROLE_MEMBER, Who};
use crate::vacation::{IMMEDIATE, id_list};
use crate::validate::{self, Obj, empty_to_null, invalid, iso_date, path_int};
use crate::{ApiError, AppState, audit, iso_now};

type Body = Result<Json<Value>, JsonRejection>;
type Tx = Transaction<'static, Sqlite>;
type Values = Vec<(&'static str, Value)>;

async fn start(state: &AppState, headers: &HeaderMap, permission: &str) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, permission).await?;
    Ok((db, me))
}

fn forbidden() -> ApiError {
    ApiError::new(403, "Keine Berechtigung")
}

/// `''`, a date or `null`; empty is stored as `null`
fn opt_date(o: &Obj, k: &str) -> Result<Option<Option<String>>, ApiError> {
    match o.get(k) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(v) => match v.as_str().unwrap_or("-") {
            "" => Ok(Some(None)),
            s => iso_date(k, s).map(|d| Some(Some(d.to_string()))),
        },
    }
}

// --- Children ------------------------------------------------------------------------------------

struct ChildInput {
    values: Values,
    allergies: Option<Option<String>>,
    care_notes: Option<Option<String>>,
    group_id: Option<Option<i64>>,
    group_from: Option<String>,
    start_date: Option<String>,
}

impl ChildInput {
    fn parse(o: &Obj, partial: bool) -> Result<Self, ApiError> {
        let mut values: Values = Vec::new();
        for (col, k, missing) in [("first_name", "firstName", "Vorname fehlt"), ("last_name", "lastName", "Nachname fehlt")] {
            match o.opt_text_required(k, 1, 100, missing)? {
                Some(v) => values.push((col, json!(v))),
                None if partial => {}
                None => return Err(invalid(k, missing)),
            }
        }
        let start_date = opt_date(o, "startDate")?;
        for (col, v) in
            [("birth_date", opt_date(o, "birthDate")?), ("start_date", start_date.clone()), ("end_date", opt_date(o, "endDate")?)]
        {
            values.extend(v.map(|v| (col, json!(v))));
        }
        if o.get("careHours").is_some_and(Value::is_null) {
            values.push(("care_hours", Value::Null));
        } else if let Some(h) = o.opt_num("careHours", 0.0, 60.0)? {
            values.push(("care_hours", json!(h)));
        }
        let text = |k: &str, max: usize| o.opt_text(k, max).map(|v| v.map(empty_to_null));
        let (allergies, care_notes) = (text("allergies", 1000)?, text("careNotes", 2000)?);
        for (col, v) in [
            ("notes", text("notes", 2000)?),
            ("allergies", allergies.clone()),
            ("care_notes", care_notes.clone()),
            ("voucher", text("voucher", 100)?),
        ] {
            values.extend(v.map(|v| (col, json!(v))));
        }
        values.extend(o.opt_bool("integrationStatus")?.map(|b| ("integration_status", json!(b))));
        let group_id = if o.get("groupId").is_some_and(Value::is_null) { Some(None) } else { o.opt_id("groupId")?.map(Some) };
        Ok(Self {
            values,
            allergies,
            care_notes,
            group_id,
            group_from: opt_date(o, "groupFrom")?.flatten(),
            start_date: start_date.flatten(),
        })
    }

    /// contains health data (not only: deletes some)
    fn enters_health_data(&self) -> bool {
        self.allergies.iter().flatten().next().is_some() || self.care_notes.iter().flatten().next().is_some()
    }
}

/// Children by name, all or one. Without `health.view` allergies and care notes are left out; the child stays visible.
async fn child_list(c: &mut SqliteConnection, id: Option<i64>, me: &SessionUser) -> Result<Vec<Value>, sqlx::Error> {
    let health = me.can("health.view");
    let rows: Vec<Child> = sqlx::query_as("SELECT * FROM children WHERE ?1 IS NULL OR id = ?1 ORDER BY first_name, last_name")
        .bind(id)
        .fetch_all(&mut *c)
        .await?;
    let ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    let links: Vec<(i64, i64, String, String, Option<String>)> = sqlx::query_as(
        "SELECT g.child_id, u.id, u.name, u.email, g.relation FROM child_guardians g JOIN users u ON u.id = g.user_id
         WHERE g.child_id IN (SELECT value FROM json_each(?)) ORDER BY u.name",
    )
    .bind(id_list(&ids))
    .fetch_all(&mut *c)
    .await?;
    let history = service::group_history(c, &ids).await?;
    let day = crate::dates::today().to_string();
    Ok(rows
        .into_iter()
        .map(|k| {
            let guardians: Vec<Value> = links
                .iter()
                .filter(|l| l.0 == k.id)
                .map(|l| json!({ "userId": l.1, "name": l.2, "email": l.3, "relation": l.4 }))
                .collect();
            let periods: Vec<Value> = history.iter().filter(|h| h.child_id == k.id).map(|h| h.period_json()).collect();
            json!({
                "id": k.id, "firstName": k.first_name, "lastName": k.last_name, "birthDate": k.birth_date, "startDate": k.start_date,
                "endDate": k.end_date, "careHours": k.care_hours, "notes": k.notes,
                "allergies": k.allergies.filter(|_| health), "careNotes": k.care_notes.filter(|_| health),
                "voucher": k.voucher, "integrationStatus": k.integration_status, "careScope": k.care_scope,
                "staffingFlags": serde_json::from_str::<Value>(&k.staffing_flags).unwrap_or_else(|_| json!([])),
                "createdAt": k.created_at, "group": service::group_on(&history, k.id, &day).map(|g| g.group_json()),
                "groupHistory": periods, "guardians": guardians,
            })
        })
        .collect())
}

async fn child_json(c: &mut SqliteConnection, id: i64, me: &SessionUser) -> Result<Value, ApiError> {
    child_list(c, Some(id), me).await?.pop().ok_or_else(service::child_not_found)
}

/// GET /api/families/children
pub async fn list_children(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.view").await?;
    Ok(Json(Value::Array(child_list(&mut *db.acquire().await?, None, &me).await?)))
}

/// GET /api/families/children/:id – with contact details of the guardians, consents and change requests
pub async fn get_child(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.view").await?;
    let id = path_int("id", &id)?;
    let mut c = db.acquire().await?;
    let mut child = child_json(&mut c, id, &me).await?;
    let phones: Vec<(i64, Option<String>)> = sqlx::query_as(
        "SELECT g.user_id, p.phone FROM child_guardians g LEFT JOIN person_profiles p ON p.user_id = g.user_id WHERE g.child_id = ?",
    )
    .bind(id)
    .fetch_all(&mut *c)
    .await?;
    let sharing = service::sharing_of_all(&mut c, &phones.iter().map(|p| p.0).collect::<Vec<_>>()).await?;
    for g in child["guardians"].as_array_mut().into_iter().flatten() {
        let user = g["userId"].as_i64().unwrap_or_default();
        g["phone"] = json!(phones.iter().find(|p| p.0 == user).and_then(|p| p.1.as_ref()));
        g["sharing"] = json!(sharing.get(&user).map(service::Sharing::to_json));
    }
    // the team sees everything guardians entered; the consent for health data only with health.view
    let everyone = HashSet::new();
    let mut consents = service::consents_of(&mut c, &[id], &everyone).await?;
    if !me.can("health.view") {
        consents.retain(|x| x["kind"] != HEALTH_CONSENT_KEY);
    }
    child["consents"] = Value::Array(consents);
    child["changeRequests"] = service::change_requests(&mut c, &[id], &everyone).await?.iter().map(|r| r.to_json()).collect();
    Ok(Json(child))
}

/// POST /api/families/children
pub async fn create_child(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let input = ChildInput::parse(&Obj(&validate::object(body)?), false)?;
    if input.enters_health_data() {
        return Err(ApiError::new(
            400,
            "Allergien und Hinweise tragen die Erziehungsberechtigten selbst ein (nach Einwilligung nach Art. 9 Abs. 2 lit. a DSGVO).",
        ));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let id: i64 =
        sqlx::query_scalar("INSERT INTO children (first_name, last_name) VALUES ('', '') RETURNING id").fetch_one(&mut *tx).await?;
    service::set_columns(&mut tx, "children", id, input.values).await?;
    if let Some(group) = input.group_id.flatten().filter(|g| *g != 0) {
        service::set_child_group(&mut tx, id, Some(group), service::group_start([input.group_from, input.start_date])?).await?;
    }
    let child = child_json(&mut tx, id, &me).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(child)).into_response())
}

/// PATCH /api/families/children/:id
pub async fn update_child(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let input = ChildInput::parse(&Obj(&validate::object(body)?), true)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = service::child(&mut tx, id).await?;
    if input.allergies.is_some() || input.care_notes.is_some() {
        if !me.can("health.manage") {
            return Err(ApiError::new(
                403,
                "Gesundheitsangaben ändern darf nur, wer das Recht „Gesundheitsangaben ändern und löschen“ hat.",
            ));
        }
        // entering needs the consent, deleting is always possible
        if input.enters_health_data() && !service::has_health_consent(&mut tx, id).await? {
            return Err(ApiError::new(
                409,
                "Die Erziehungsberechtigten haben nicht in Gesundheitsangaben eingewilligt (Art. 9 Abs. 2 lit. a DSGVO). Eintragen geht erst nach ihrer Einwilligung, Löschen jederzeit.",
            ));
        }
    }
    service::set_columns(&mut tx, "children", id, input.values).await?;
    if let Some(group) = input.group_id {
        service::set_child_group(&mut tx, id, group, service::group_start([input.group_from, None])?).await?;
    }
    let after = service::child(&mut tx, id).await?;
    let changes = care_info_changes(&before, &after);
    if !changes.is_empty() {
        let done = if after.has_care_info() { "geändert" } else { "gelöscht" };
        let summary = format!("Allergien/Hinweise durch die Kita {done}");
        audit::write_changes(&mut *tx, Some((me.id, &me.name)), "child.careInfo", "child", Some(id.to_string()), &summary, Some(&changes))
            .await?;
    }
    let child = child_json(&mut tx, id, &me).await?;
    tx.commit().await?;
    Ok(Json(child))
}

/// Which health data changed, for the log: never the content
pub fn care_info_changes(before: &Child, after: &Child) -> Map<String, Value> {
    [("allergies", &before.allergies, &after.allergies), ("careNotes", &before.care_notes, &after.care_notes)]
        .into_iter()
        .filter(|(_, a, b)| a != b)
        .map(|(k, a, b)| (k.to_string(), json!([redact(a.as_deref()), redact(b.as_deref())])))
        .collect()
}

/// DELETE /api/families/children/:id
pub async fn delete_child(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let child = service::child(&mut tx, id).await?;
    sqlx::query("DELETE FROM children WHERE id = ?").bind(id).execute(&mut *tx).await?;
    // without the name: deleting is meant to leave nothing about the child behind
    let name = child.name();
    audit::forget(&mut tx, "child", id, &[&name, &child.first_name, &child.last_name], &[format!("/kinder/{id}")]).await?;
    audit::write(&mut *tx, Some((me.id, &me.name)), "child.deleted", "child", Some(id.to_string()), "Kind gelöscht").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/families/children/:id/guardians/:userId { relation } – links a person, or changes the relation
pub async fn put_guardian(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let (id, user_id) = (path_int("id", &id)?, path_int("userId", &user_id)?);
    let relation = Obj(&validate::object(body)?).opt_text("relation", 50)?.flatten();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    service::child(&mut tx, id).await?;
    people::require_by_id(&mut tx, user_id).await?;
    people::add_role(&mut tx, user_id, ROLE_GUARDIAN).await?;
    service::link_guardian(&mut tx, id, user_id, empty_to_null(relation)).await?;
    let child = child_json(&mut tx, id, &me).await?;
    tx.commit().await?;
    Ok(Json(child))
}

/// DELETE /api/families/children/:id/guardians/:userId
pub async fn delete_guardian_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let (id, user_id) = (path_int("id", &id)?, path_int("userId", &user_id)?);
    let mut c = db.acquire().await?;
    unlink(&mut c, "DELETE FROM child_guardians WHERE child_id = ? AND user_id = ?", id, user_id, "Zuordnung nicht gefunden").await?;
    Ok(Json(child_json(&mut c, id, &me).await?))
}

/// Deletes one link between two entries, 404 if there is none
async fn unlink(c: &mut SqliteConnection, sql: &'static str, a: i64, b: i64, missing: &str) -> Result<(), ApiError> {
    let r = sqlx::query(sql).bind(a).bind(b).execute(c).await?;
    if r.rows_affected() == 0 { Err(ApiError::new(404, missing)) } else { Ok(()) }
}

// --- Contact persons -----------------------------------------------------------------------------

/// The team with this right, or a guardian of the child
async fn may(c: &mut SqliteConnection, me: &SessionUser, permission: &str, child_id: i64) -> Result<(), ApiError> {
    if me.can(permission) || service::is_guardian_of(c, me.id, child_id).await? { Ok(()) } else { Err(forbidden()) }
}

fn pickup_values(o: &Obj, partial: bool) -> Result<Values, ApiError> {
    let mut out: Values = Vec::new();
    match o.opt_text_required("name", 1, 100, "Name fehlt")? {
        Some(name) => out.push(("name", json!(name))),
        None if partial => {}
        None => return Err(invalid("name", "Name fehlt")),
    }
    for (k, max) in [("phone", 50), ("relation", 50), ("note", 500)] {
        out.extend(o.opt_text(k, max)?.map(|v| (k, json!(empty_to_null(v)))));
    }
    out.extend(opt_date(o, "validUntil")?.map(|v| ("valid_until", json!(v))));
    out.extend(o.opt_bool("canPickUp")?.map(|b| ("can_pick_up", json!(b))));
    out.extend(o.opt_bool("isEmergency")?.map(|b| ("is_emergency", json!(b))));
    Ok(out)
}

/// Contact persons entered by a guardian who does not share can neither be seen nor changed
async fn visible_pickup(c: &mut SqliteConnection, me: &SessionUser, child_id: i64, id: i64) -> Result<(), ApiError> {
    let hidden = service::hidden_guardians(c, me).await?;
    match service::pickup_person(c, id, child_id).await? {
        Some(p) if p.visible(&hidden) => Ok(()),
        _ => Err(ApiError::new(404, "Abholberechtigte Person nicht gefunden")),
    }
}

async fn pickup_json(c: &mut SqliteConnection, id: i64, child_id: i64) -> Result<Value, ApiError> {
    let found = service::pickup_person(c, id, child_id).await?;
    found.map(|p| p.to_json()).ok_or_else(|| ApiError::new(404, "Abholberechtigte Person nicht gefunden"))
}

/// GET /api/families/children/:id/pickup – including expired ones
pub async fn list_pickup(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let mut c = db.acquire().await?;
    service::child(&mut c, id).await?;
    may(&mut c, &me, "families.view", id).await?;
    let hidden = service::hidden_guardians(&mut c, &me).await?;
    let all = service::pickup_persons(&mut c, &[id], "").await?;
    Ok(Json(all.iter().filter(|p| p.visible(&hidden)).map(|p| p.to_json()).collect()))
}

/// POST /api/families/children/:id/pickup
pub async fn create_pickup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let values = pickup_values(&Obj(&validate::object(body)?), false)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    service::child(&mut tx, id).await?;
    may(&mut tx, &me, "families.manage", id).await?;
    let pid: i64 = sqlx::query_scalar("INSERT INTO pickup_persons (child_id, name, created_by) VALUES (?, '', ?) RETURNING id")
        .bind(id)
        .bind(me.id)
        .fetch_one(&mut *tx)
        .await?;
    service::set_columns(&mut tx, "pickup_persons", pid, values).await?;
    let person = pickup_json(&mut tx, pid, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(person)).into_response())
}

/// PATCH /api/families/children/:id/pickup/:pid
pub async fn update_pickup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let (id, pid) = (path_int("id", &id)?, path_int("pid", &pid)?);
    let values = pickup_values(&Obj(&validate::object(body)?), true)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    may(&mut tx, &me, "families.manage", id).await?;
    visible_pickup(&mut tx, &me, id, pid).await?;
    service::set_columns(&mut tx, "pickup_persons", pid, values).await?;
    let person = pickup_json(&mut tx, pid, id).await?;
    tx.commit().await?;
    Ok(Json(person))
}

/// DELETE /api/families/children/:id/pickup/:pid
pub async fn delete_pickup(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, pid)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let (id, pid) = (path_int("id", &id)?, path_int("pid", &pid)?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    may(&mut tx, &me, "families.manage", id).await?;
    visible_pickup(&mut tx, &me, id, pid).await?;
    sqlx::query("DELETE FROM pickup_persons WHERE id = ?").bind(pid).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Guardians -----------------------------------------------------------------------------------

async fn guardian_list(db: &SqlitePool) -> Result<Vec<Value>, sqlx::Error> {
    let ids = people::ids_with_role(db, ROLE_GUARDIAN).await?;
    let mut people = people::with_profiles(db, &ids).await?;
    let mut c = db.acquire().await?;
    let sharing = service::sharing_of_all(&mut c, &ids).await?;
    let links: Vec<(i64, i64, String, String, Option<String>)> = sqlx::query_as(
        "SELECT g.user_id, k.id, k.first_name, k.last_name, g.relation FROM child_guardians g JOIN children k ON k.id = g.child_id
         ORDER BY k.first_name",
    )
    .fetch_all(&mut *c)
    .await?;
    for p in &mut people {
        let id = p["id"].as_i64().unwrap_or_default();
        p["isMember"] = json!(p["roles"].as_array().is_some_and(|r| r.iter().any(|x| x == ROLE_MEMBER)));
        p["sharing"] = json!(sharing.get(&id).map(service::Sharing::to_json));
        p["children"] =
            links.iter().filter(|l| l.0 == id).map(|l| json!({ "id": l.1, "firstName": l.2, "lastName": l.3, "relation": l.4 })).collect();
    }
    Ok(people)
}

/// GET /api/families/guardians
pub async fn list_guardians(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.view").await?;
    Ok(Json(Value::Array(guardian_list(&db).await?)))
}

/// POST /api/families/guardians – an existing or a new person, optionally linked to a child
pub async fn create_guardian(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let child_id = o.opt_id("childId")?.filter(|id| *id != 0);
    let relation = o.opt_text("relation", 50)?.flatten();
    let invite = o.opt_bool("invite")?.unwrap_or(true);
    let who = Who::parse(&o)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if let Some(child) = child_id {
        service::child(&mut tx, child).await?;
    }
    let (id, new) = add_person(&mut tx, who, ROLE_GUARDIAN).await?;
    if let Some(child) = child_id {
        service::link_guardian(&mut tx, child, id, empty_to_null(relation)).await?;
    }
    tx.commit().await?;
    if new && invite {
        crate::invitations::invite_account(&state, &db, id, Some((me.id, &me.name))).await?;
    }
    let person = guardian_list(&db).await?.into_iter().find(|p| p["id"] == id);
    Ok((StatusCode::CREATED, Json(person)).into_response())
}

/// Gives an existing person the role, or creates a new one with it. → id, and whether the person is new
pub async fn add_person(tx: &mut Tx, who: Who, role: &str) -> Result<(i64, bool), ApiError> {
    match who {
        Who::New(p) => Ok((people::create(tx, p, role).await?, true)),
        Who::Existing(id) => {
            people::require_by_id(tx, id).await?;
            people::add_role(tx, id, role).await?;
            Ok((id, false))
        }
    }
}

/// DELETE /api/families/guardians/:userId – removes the role and all links, the person stays
pub async fn delete_guardian(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let id = path_int("userId", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    people::require_by_id(&mut tx, id).await?;
    sqlx::query("DELETE FROM child_guardians WHERE user_id = ?").bind(id).execute(&mut *tx).await?;
    people::remove_role(&mut tx, id, ROLE_GUARDIAN).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/families/guardians/:userId/sharing-block { note } – protection from violence, court orders: the person
/// cannot share any more, so neither side sees the other. Setting it again changes only the note.
pub async fn block_sharing(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("userId", &id)?;
    let note = empty_to_null(Obj(&validate::object(body)?).opt_text_required("note", 0, 500, "")?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name = people::require_by_id(&mut tx, id).await?;
    let before = service::sharing_of(&mut tx, id).await?;
    let now = iso_now();
    sqlx::query(
        "INSERT INTO guardian_sharing (user_id, shares, blocked_at, blocked_by, block_note, changed_at) VALUES (?, 0, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET shares = 0, blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by, block_note = excluded.block_note",
    )
    .bind(id)
    .bind(before.blocked_at.as_ref().unwrap_or(&now))
    .bind(if before.blocked() { before.blocked_by } else { Some(me.id) })
    .bind(note)
    .bind(&now)
    .execute(&mut *tx)
    .await?;
    let (action, done) =
        if before.blocked() { ("guardian.sharing_block_updated", "geändert") } else { ("guardian.sharing_blocked", "gesetzt") };
    // the reason stays out of the log: it can contain details worth protecting
    log_block(&mut tx, &me, action, id, &format!("Sperrvermerk für {name} {done}"), before.blocked(), true).await?;
    let state = service::sharing_of(&mut tx, id).await?.to_json();
    tx.commit().await?;
    Ok(Json(state))
}

async fn log_block(tx: &mut Tx, me: &SessionUser, action: &str, id: i64, summary: &str, from: bool, to: bool) -> Result<(), sqlx::Error> {
    let mut changes = Map::new();
    changes.insert("blocked".into(), json!([from, to]));
    audit::write_changes(&mut **tx, Some((me.id, &me.name)), action, "user", Some(id.to_string()), summary, Some(&changes)).await
}

/// DELETE /api/families/guardians/:userId/sharing-block – sharing stays off, the person decides again
pub async fn unblock_sharing(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("userId", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name = people::require_by_id(&mut tx, id).await?;
    if !service::sharing_of(&mut tx, id).await?.blocked() {
        return Err(ApiError::new(404, "Kein Sperrvermerk vorhanden"));
    }
    sqlx::query("UPDATE guardian_sharing SET blocked_at = NULL, blocked_by = NULL, block_note = NULL WHERE user_id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log_block(&mut tx, &me, "guardian.sharing_unblocked", id, &format!("Sperrvermerk für {name} aufgehoben"), true, false).await?;
    let state = service::sharing_of(&mut tx, id).await?.to_json();
    tx.commit().await?;
    Ok(Json(state))
}

// --- Households ----------------------------------------------------------------------------------

fn household_values(o: &Obj, partial: bool) -> Result<Values, ApiError> {
    let mut out: Values = Vec::new();
    match o.opt_text_required("name", 1, 100, "Name fehlt")? {
        Some(name) => out.push(("name", json!(name))),
        None if partial => {}
        None => return Err(invalid("name", "Name fehlt")),
    }
    out.extend(o.opt_text("note", 1000)?.map(|v| ("note", json!(empty_to_null(v)))));
    Ok(out)
}

/// GET /api/families/households
pub async fn list_households(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.view").await?;
    Ok(Json(service::family_list(&mut *db.acquire().await?, None).await?.iter().map(|f| f.to_json()).collect()))
}

/// GET /api/families/households/mine – for everyone signed in. Email of other members only with mutual sharing (names
/// stay, e.g. for duties); the note is the team's.
pub async fn my_households(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut c = db.acquire().await?;
    let ids = service::family_ids_of_user(&mut c, me.id).await?;
    let hidden = service::hidden_guardians(&mut c, &me).await?;
    let mut families = service::family_list(&mut c, Some(&ids)).await?;
    for f in &mut families {
        if !me.can("families.view") {
            f.note = None;
        }
        for m in f.members.iter_mut().filter(|m| hidden.contains(&m.id)) {
            m.email = None;
        }
    }
    Ok(Json(families.iter().map(|f| f.to_json()).collect()))
}

/// POST /api/families/households
pub async fn create_household(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let values = household_values(&Obj(&validate::object(body)?), false)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO families (name) VALUES ('') RETURNING id").fetch_one(&mut *tx).await?;
    service::set_columns(&mut tx, "families", id, values).await?;
    let family = service::family(&mut tx, id).await?;
    let summary = format!("Familie angelegt: {}", family.name);
    audit::write(&mut *tx, Some((me.id, &me.name)), "family.created", "family", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(family.to_json())).into_response())
}

/// PATCH /api/families/households/:id
pub async fn update_household(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let values = household_values(&Obj(&validate::object(body)?), true)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    service::family(&mut tx, id).await?;
    service::set_columns(&mut tx, "families", id, values).await?;
    finish(tx, id).await
}

/// Commits and answers with the family as it is now
async fn finish(mut tx: Tx, id: i64) -> Result<Json<Value>, ApiError> {
    let family = service::family(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(family.to_json()))
}

/// DELETE /api/families/households/:id
pub async fn delete_household(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let family = service::family(&mut tx, id).await?;
    sqlx::query("DELETE FROM families WHERE id = ?").bind(id).execute(&mut *tx).await?;
    // without the name, as for a child
    audit::forget(&mut tx, "family", id, &[&family.name], &[format!("/familien?familie={id}")]).await?;
    audit::write(&mut *tx, Some((me.id, &me.name)), "family.deleted", "family", Some(id.to_string()), "Familie gelöscht").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/families/households/:id/members/:userId { primaryContact } – at most one primary contact per family
pub async fn put_household_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let (id, user_id) = (path_int("id", &id)?, path_int("userId", &user_id)?);
    let primary = Obj(&validate::object(body)?).opt_bool("primaryContact")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    service::family(&mut tx, id).await?;
    people::require_by_id(&mut tx, user_id).await?;
    if primary == Some(true) {
        sqlx::query("UPDATE family_members SET primary_contact = 0 WHERE family_id = ?").bind(id).execute(&mut *tx).await?;
    }
    sqlx::query(
        "INSERT INTO family_members (family_id, user_id, primary_contact) VALUES (?1, ?2, coalesce(?3, 0))
         ON CONFLICT (family_id, user_id) DO UPDATE SET primary_contact = coalesce(?3, primary_contact)",
    )
    .bind(id)
    .bind(user_id)
    .bind(primary)
    .execute(&mut *tx)
    .await?;
    finish(tx, id).await
}

/// DELETE /api/families/households/:id/members/:userId
pub async fn delete_household_member(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, user_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let (id, user_id) = (path_int("id", &id)?, path_int("userId", &user_id)?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let sql = "DELETE FROM family_members WHERE family_id = ? AND user_id = ?";
    unlink(&mut tx, sql, id, user_id, "Person gehört nicht zu dieser Familie").await?;
    finish(tx, id).await
}

/// PUT /api/families/households/:id/children/:childId
pub async fn put_household_child(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, child_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let (id, child_id) = (path_int("id", &id)?, path_int("childId", &child_id)?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    service::family(&mut tx, id).await?;
    service::child(&mut tx, child_id).await?;
    sqlx::query("INSERT INTO family_children (family_id, child_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .bind(id)
        .bind(child_id)
        .execute(&mut *tx)
        .await?;
    finish(tx, id).await
}

/// DELETE /api/families/households/:id/children/:childId
pub async fn delete_household_child(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, child_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.manage").await?;
    let (id, child_id) = (path_int("id", &id)?, path_int("childId", &child_id)?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let sql = "DELETE FROM family_children WHERE family_id = ? AND child_id = ?";
    unlink(&mut tx, sql, id, child_id, "Kind gehört nicht zu dieser Familie").await?;
    finish(tx, id).await
}

// --- Change requests -----------------------------------------------------------------------------

/// GET /api/families/change-requests – the open ones
pub async fn list_change_requests(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers, "families.view").await?;
    let mut c = db.acquire().await?;
    let open = service::open_change_requests(&mut c).await?;
    let children = service::children_by_ids(&mut c, &open.iter().map(|r| r.child_id).collect::<Vec<_>>()).await?;
    Ok(Json(
        open.iter()
            .map(|r| {
                let mut v = r.to_json();
                let child = children.iter().find(|k| k.id == r.child_id);
                v["child"] = json!(child.map(|k| json!({ "id": k.id, "firstName": k.first_name, "lastName": k.last_name })));
                v
            })
            .collect(),
    ))
}

/// POST /api/families/change-requests/:id { status, response } – „erledigt“ on a request for a consent gives it in the
/// name of the person who asked
pub async fn handle_change_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let status = o.opt_enum("status", &["erledigt", "abgelehnt"], false)?.flatten();
    let status = status.ok_or_else(|| invalid("status", "Erwartet: erledigt, abgelehnt"))?;
    let response = empty_to_null(o.opt_text("response", 1000)?.flatten());
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let request = service::change_request(&mut tx, id).await?.ok_or_else(|| ApiError::new(404, "Änderungswunsch nicht gefunden"))?;
    if request.status != "offen" {
        return Err(ApiError::new(409, "Schon bearbeitet"));
    }
    let child = service::child(&mut tx, request.child_id).await?;
    sqlx::query("UPDATE child_change_requests SET status = ?, response = ?, handled_by = ?, handled_at = ? WHERE id = ?")
        .bind(&status)
        .bind(&response)
        .bind(me.id)
        .bind(iso_now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if let Some(kind) = request.consent_kind.as_deref().filter(|_| status == "erledigt") {
        // only an existing answer: a request is only possible after one
        if service::consent(&mut tx, child.id, kind).await?.is_some() {
            service::set_consent(&mut tx, child.id, kind, true, request.requested_by).await?;
        }
        let label = service::consent_label(&mut tx, kind).await?;
        let summary = format!("Einverständnis „{label}“ für {} nach Anfrage erteilt", child.first_name);
        let mut changes = Map::new();
        changes.insert(kind.into(), json!([false, true]));
        let entity = Some(child.id.to_string());
        audit::write_changes(&mut *tx, Some((me.id, &me.name)), "child.consent", "child", entity, &summary, Some(&changes)).await?;
    }
    let all = service::change_requests(&mut tx, &[child.id], &HashSet::new()).await?;
    tx.commit().await?;
    if let Some(user) = request.requested_by {
        let n = NotifyInput {
            user_ids: vec![user],
            category: "betreuung".into(),
            kind: "child.changeRequestHandled".into(),
            title: format!("Änderungswunsch zu {} {status}", child.first_name),
            body: response,
            link: Some("/meine-kinder".into()),
            ..Default::default()
        };
        notify(&state, &db, &n).await?;
    }
    Ok(Json(all.iter().map(|r| r.to_json()).collect()))
}
