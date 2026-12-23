//! Checklists for new staff: one per person, made from a template in the settings, with due dates counted from the
//! first day. `hiring.manage` sees everything; the new person only the items they are responsible for, without the
//! internal notes.
//!
//! Not to be confused with `onboarding.rs`, which helps people find their way around the app.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission, require_user};
use crate::dates::{add_days, today};
use crate::people::require_by_id;
use crate::search::compare_de;
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid, path_int};
use crate::{ApiError, AppState, audit, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;
type Created = Result<(StatusCode, Json<Value>), ApiError>;

/// Who takes care of an item; `person`: the new person
const RESPONSIBLE: [&str; 4] = ["leitung", "vorstand", "team", "person"];

/// An item of the template
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TemplateItem {
    title: String,
    hint: String,
    responsible: String,
    /// days from the first working day
    offset_days: i32,
}

/// (title, hint, responsible, days from the first day): typical steps in a kita, each kita can change them
const DEFAULT: &[(&str, &str, &str, i32)] = &[
    ("Arbeitsvertrag unterschrieben zurück", "", "vorstand", -14),
    (
        "Erweitertes Führungszeugnis eingesehen",
        "§ 72a SGB VIII, nicht älter als drei Monate. Nur Einsicht und Datum vermerken, keine Kopie ablegen.",
        "leitung",
        -14,
    ),
    ("Nachweis Masernschutz", "§ 20 IfSG", "leitung", -7),
    ("Belehrung nach § 43 IfSG", "Erstbelehrung durch das Gesundheitsamt, bei Beginn nicht älter als drei Monate", "person", -7),
    (
        "Unterlagen für die Lohnabrechnung",
        "Personalbogen, Steuer-ID, Sozialversicherungsnummer, Krankenkasse, Bankverbindung",
        "vorstand",
        -7,
    ),
    ("Personalmeldung an die Kita-Aufsicht", "je nach Bundesland und Träger, mit Qualifikationsnachweis", "vorstand", -7),
    ("Schlüssel und Zugang zur App ausgegeben", "", "leitung", 0),
    ("Verpflichtung auf Datenschutz und Verschwiegenheit unterschrieben", "", "person", 0),
    ("Kinderschutzkonzept, Hygieneplan und Notfallplan gelesen", "", "person", 0),
    ("Gruppe, Bezugskinder und Erziehungsberechtigte kennengelernt", "Vorstellung z. B. per Mitteilung an die Gruppe", "team", 0),
    ("Erste-Hilfe-Nachweis (Kinder) vorhanden oder Kurs geplant", "", "leitung", 7),
    ("Erstes Feedbackgespräch", "", "leitung", 30),
    ("Gespräch vor Ende der Probezeit", "Probezeit meist sechs Monate", "vorstand", 150),
];

/// The template of the kita, or the default while it has none
async fn template(c: &mut SqliteConnection) -> Result<Vec<TemplateItem>, ApiError> {
    let stored = settings::get_in(c).await?.remove("onboardingTemplate").unwrap_or_default();
    if !stored.is_null() {
        return serde_json::from_value(stored).map_err(ApiError::internal);
    }
    let item = |&(title, hint, responsible, offset_days): &(&str, &str, &str, i32)| TemplateItem {
        title: title.into(),
        hint: hint.into(),
        responsible: responsible.into(),
        offset_days,
    };
    Ok(DEFAULT.iter().map(item).collect())
}

/// Makes the checklist from the template → number of items; 0 if the person has one already
pub async fn start(c: &mut SqliteConnection, user_id: i64, first_day: Date) -> Result<usize, ApiError> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM staff_onboarding_items WHERE user_id = ?)")
        .bind(user_id)
        .fetch_one(&mut *c)
        .await?;
    if exists {
        return Ok(0);
    }
    let items = template(c).await?;
    for (i, t) in items.iter().enumerate() {
        sqlx::query("INSERT INTO staff_onboarding_items (user_id, title, hint, responsible, due_date, position) VALUES (?, ?, ?, ?, ?, ?)")
            .bind(user_id)
            .bind(&t.title)
            .bind(Some(&t.hint).filter(|h| !h.is_empty()))
            .bind(&t.responsible)
            .bind(add_days(first_day, t.offset_days).to_string())
            .bind(i as i64)
            .execute(&mut *c)
            .await?;
    }
    Ok(items.len())
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: i64,
    user_id: i64,
    title: String,
    hint: Option<String>,
    responsible: String,
    due_date: Option<String>,
    position: i64,
    note: Option<String>,
    done_at: Option<String>,
    done_by: Option<i64>,
    created_at: String,
    done_by_name: Option<String>,
}

const ITEMS: &str = "SELECT i.*, u.name AS done_by_name FROM staff_onboarding_items i LEFT JOIN users u ON u.id = i.done_by";

async fn items(c: &mut SqliteConnection, user_id: i64) -> Result<Vec<Item>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!("{ITEMS} WHERE i.user_id = ? ORDER BY i.due_date, i.position, i.id")))
        .bind(user_id)
        .fetch_all(c)
        .await
}

fn item_missing() -> ApiError {
    ApiError::new(404, "Punkt nicht gefunden")
}

async fn load_item(c: &mut SqliteConnection, id: i64) -> Result<Item, ApiError> {
    sqlx::query_as(AssertSqlSafe(format!("{ITEMS} WHERE i.id = ?"))).bind(id).fetch_optional(c).await?.ok_or_else(item_missing)
}

async fn checklist(c: &mut SqliteConnection, user_id: i64, name: &str) -> Result<Value, sqlx::Error> {
    Ok(json!({ "userId": user_id, "name": name, "items": items(c, user_id).await? }))
}

async fn manager(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "hiring.manage").await?;
    Ok((db, me))
}

/// GET /api/hiring/onboarding – everyone with a checklist, open ones first
pub async fn overview(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    #[derive(sqlx::FromRow, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Row {
        user_id: i64,
        name: String,
        total: i64,
        done: i64,
        overdue: i64,
        next_due: Option<String>,
    }
    let mut rows: Vec<Row> = sqlx::query_as(
        "SELECT i.user_id, u.name, count(*) AS total, count(i.done_at) AS done,
                sum(CASE WHEN i.done_at IS NULL AND i.due_date < ? THEN 1 ELSE 0 END) AS overdue,
                min(CASE WHEN i.done_at IS NULL THEN i.due_date END) AS next_due
         FROM staff_onboarding_items i JOIN users u ON u.id = i.user_id GROUP BY i.user_id, u.name",
    )
    .bind(today().to_string())
    .fetch_all(&db)
    .await?;
    // without a date: after all dates
    let due = |r: &Row| (r.next_due.is_none(), r.next_due.clone());
    rows.sort_by(|a, b| {
        (a.done == a.total).cmp(&(b.done == b.total)).then_with(|| due(a).cmp(&due(b))).then_with(|| compare_de(&a.name, &b.name))
    });
    Ok(Json(json!(rows)))
}

/// GET /api/hiring/onboarding/template
pub async fn get_template(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    Ok(Json(json!(template(&mut *db.acquire().await?).await?)))
}

fn responsible(o: &Obj) -> Result<Option<String>, ApiError> {
    Ok(o.opt_enum("responsible", &RESPONSIBLE, false)?.flatten())
}

fn responsible_missing() -> ApiError {
    invalid("responsible", &format!("Erwartet: {}", RESPONSIBLE.join(", ")))
}

/// PUT /api/hiring/onboarding/template {items} – replaces the template (up to 60 items)
pub async fn put_template(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let m = validate::object(body)?;
    let Some(Value::Array(list)) = m.get("items") else { return Err(invalid("items", "Liste erwartet")) };
    if list.len() > 60 {
        return Err(invalid("items", "Höchstens 60 Einträge"));
    }
    let mut items = Vec::new();
    for item in list {
        let Value::Object(item) = item else { return Err(invalid("items", "Punkt erwartet")) };
        let o = Obj(item);
        let days = o.opt_int("offsetDays", -90, 365)?.ok_or_else(|| invalid("offsetDays", "Ganze Zahl erwartet"))?;
        items.push(TemplateItem {
            title: o.text("title", 1, 200, "Titel fehlt")?,
            hint: o.opt_text_required("hint", 0, 500, "")?.unwrap_or_default(),
            responsible: responsible(&o)?.ok_or_else(responsible_missing)?,
            offset_days: i32::try_from(days).map_err(ApiError::internal)?,
        });
    }
    let items_json = json!(items);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    settings::update_in(&mut tx, &Map::from_iter([("onboardingTemplate".into(), items_json.clone())])).await?;
    let summary = format!("Vorlage Einarbeitung: {} Punkte", items.len());
    audit::write(&mut *tx, Some((me.id, &me.name)), "settings.onboardingTemplate", "settings", None, &summary).await?;
    tx.commit().await?;
    Ok(Json(items_json))
}

/// GET /api/hiring/onboarding/{userId}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let mut c = db.acquire().await?;
    let name = require_by_id(&mut c, id).await?;
    Ok(Json(checklist(&mut c, id, &name).await?))
}

/// POST /api/hiring/onboarding/{userId} {startDate} – starts the checklist
pub async fn create(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let m = validate::object(body)?;
    let first_day = Obj(&m).date("startDate")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name = require_by_id(&mut tx, id).await?;
    let n = start(&mut tx, id, first_day).await?;
    if n == 0 {
        return Err(ApiError::new(409, "Für diese Person gibt es schon eine Checkliste (oder die Vorlage ist leer)"));
    }
    let summary = format!("Einarbeitung gestartet: {name} ({n} Punkte)");
    audit::write(&mut *tx, Some((me.id, &me.name)), "hiring.onboarding_started", "user", Some(id.to_string()), &summary).await?;
    let out = checklist(&mut tx, id, &name).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)))
}

/// DELETE /api/hiring/onboarding/{userId}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name = require_by_id(&mut tx, id).await?;
    sqlx::query("DELETE FROM staff_onboarding_items WHERE user_id = ?").bind(id).execute(&mut *tx).await?;
    let summary = format!("Einarbeitung entfernt: {name}");
    audit::write(&mut *tx, Some((me.id, &me.name)), "hiring.onboarding_deleted", "user", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/hiring/onboarding/{userId}/items – one more item, only for this person
pub async fn add_item(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Created {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("userId", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let title = o.text("title", 1, 200, "Titel fehlt")?;
    let responsible = responsible(&o)?.ok_or_else(responsible_missing)?;
    let due = if o.has("dueDate") { o.opt_nullable_date("dueDate")?.flatten() } else { Some(o.date("dueDate")?) };
    let hint = o.opt_text("hint", 500)?.flatten();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name = require_by_id(&mut tx, id).await?;
    sqlx::query("INSERT INTO staff_onboarding_items (user_id, title, responsible, due_date, hint, position) VALUES (?, ?, ?, ?, ?, 1000)")
        .bind(id)
        .bind(title)
        .bind(responsible)
        .bind(due.map(|d| d.to_string()))
        .bind(hint)
        .execute(&mut *tx)
        .await?;
    let out = checklist(&mut tx, id, &name).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)))
}

async fn set_done(c: &mut SqliteConnection, id: i64, done: bool, me: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE staff_onboarding_items SET done_at = ?, done_by = ? WHERE id = ?")
        .bind(done.then(iso_now))
        .bind(done.then_some(me))
        .bind(id)
        .execute(c)
        .await?;
    Ok(())
}

/// PATCH /api/hiring/onboarding/items/{id}
pub async fn update_item(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let done = o.opt_bool("done")?;
    let note = o.opt_text("note", 1000)?;
    let due = o.opt_nullable_date("dueDate")?.map(|d| d.map(|d| d.to_string()));
    let title = o.opt_text_required("title", 1, 200, "Titel fehlt")?;
    let responsible = responsible(&o)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let i = load_item(&mut tx, id).await?;
    sqlx::query("UPDATE staff_onboarding_items SET note = ?, due_date = ?, title = ?, responsible = ? WHERE id = ?")
        .bind(note.unwrap_or(i.note))
        .bind(due.unwrap_or(i.due_date))
        .bind(title.unwrap_or(i.title))
        .bind(responsible.unwrap_or(i.responsible))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if let Some(done) = done {
        set_done(&mut tx, id, done, me.id).await?;
    }
    let out = load_item(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(json!(out)))
}

/// DELETE /api/hiring/onboarding/items/{id}
pub async fn delete_item(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let gone = sqlx::query("DELETE FROM staff_onboarding_items WHERE id = ?").bind(id).execute(&db).await?;
    if gone.rows_affected() == 0 { Err(item_missing()) } else { Ok(StatusCode::NO_CONTENT) }
}

/// GET /api/hiring/onboarding/mine – the new person: their own items, without the internal notes
pub async fn mine(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let own = items(&mut *db.acquire().await?, me.id).await?;
    let own = own.iter().filter(|i| i.responsible == "person").map(|i| {
        let mut v = json!(i);
        if let Value::Object(v) = &mut v {
            v.retain(|k, _| !matches!(k.as_str(), "note" | "doneBy" | "doneByName"));
        }
        v
    });
    Ok(Json(json!({ "items": own.collect::<Vec<_>>() })))
}

/// PATCH /api/hiring/onboarding/mine/{id} {done}
pub async fn check_mine(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let done = Obj(&m).opt_bool("done")?.ok_or_else(|| invalid("done", "Wahr oder falsch erwartet"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let i = load_item(&mut tx, id).await?;
    if i.user_id != me.id || i.responsible != "person" {
        return Err(item_missing());
    }
    set_done(&mut tx, id, done, me.id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
