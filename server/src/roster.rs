//! Duty roster: a template per person and weekday, weeks created from it as a draft, changed day by day and
//! published.
//!
//! Who sees what: with `roster.edit` everything including drafts and hours; with `roster.view` only published weeks.
//! Reasons for absences only with `vacation.calendar`, sickness of others only as `vacation::sees_sickness` says;
//! everyone else reads `abwesend`.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use jiff::civil::Date;
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission};
use crate::calendar::{self, Item};
use crate::dates::{self, add_days, fmt_time, german, has_overlap, iso_week_number, iso_weekday, monday_of, week_days};
use crate::notifications::{NotifyInput, notify};
use crate::organisation::require_active_group;
use crate::vacation::{
    IMMEDIATE, absences_for, active_staff, db_date, id_list, is_active_staff, sees_sickness, staff_groups_of, week_hours,
};
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, duties};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;

const WEEKDAYS: [&str; 7] = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

/// Absences on which the template creates no shift; half days and requested leave keep it
const NO_SHIFT: &[&str] = &["feiertag", "schliesszeit", "krank", "urlaub", "frei"];

/// Database and person for a route that changes the roster
async fn editor(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "roster.edit").await?;
    Ok((db, me))
}

fn week_start(s: &str) -> Result<Date, ApiError> {
    let monday = dates::parse(s).filter(|d| iso_weekday(*d) == 1);
    monday.ok_or_else(|| invalid("weekStart", "Wochenbeginn muss ein Montag (JJJJ-MM-TT) sein"))
}

fn no_staff() -> ApiError {
    ApiError::new(404, "Mitarbeiter nicht gefunden")
}

// --- Shifts ----------------------------------------------------------------------------------------

/// Shift of a person on a day; without `id` it is only a preview from the template
#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shift {
    pub id: Option<i64>,
    pub user_id: i64,
    pub date: String,
    pub start: String,
    pub end: String,
    pub note: Option<String>,
    /// differs from the home group
    pub group_id: Option<i64>,
}

const SHIFTS: &str = "SELECT id, user_id, date, start, \"end\", note, group_id FROM roster_shifts";

/// All shifts of a day, published or not
pub async fn shifts_on(c: &mut SqliteConnection, day: Date) -> Result<Vec<Shift>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!("{SHIFTS} WHERE date = ? ORDER BY id"))).bind(day.to_string()).fetch_all(c).await
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct TemplateShift {
    id: i64,
    user_id: i64,
    /// 1 = Monday … 5 = Friday
    weekday: i64,
    start: String,
    end: String,
    group_id: Option<i64>,
}

const TEMPLATE: &str = "SELECT id, user_id, weekday, start, \"end\", group_id FROM roster_template";

struct NewShift {
    start: String,
    end: String,
    note: Option<String>,
    group_id: Option<i64>,
}

/// `{ shifts: [...] }`: at most four, none overlapping
fn new_shifts(body: Body) -> Result<Vec<NewShift>, ApiError> {
    let body = validate::object(body)?;
    let items = body.get("shifts").and_then(Value::as_array).ok_or_else(|| invalid("shifts", "Liste erwartet"))?;
    if items.len() > 4 {
        return Err(invalid("shifts", "Höchstens 4 Einträge"));
    }
    let mut out = Vec::new();
    for v in items {
        let o = Obj(v.as_object().ok_or_else(|| invalid("shifts", "Objekt erwartet"))?);
        let (start, end) = (o.time("start")?, o.time("end")?);
        let note = empty_to_null(o.opt_text_required("note", 0, 200, "")?);
        let group_id = o.opt_nullable_int("groupId", i64::MIN, i64::MAX)?.flatten();
        if end <= start {
            return Err(invalid("shifts.end", "Dienstende liegt vor Dienstbeginn"));
        }
        out.push(NewShift { start, end, note, group_id });
    }
    if has_overlap(&out.iter().map(|s| (s.start.as_str(), s.end.as_str())).collect::<Vec<_>>()) {
        return Err(invalid("shifts", "Dienste dürfen sich nicht überschneiden"));
    }
    Ok(out)
}

async fn check_groups(c: &mut SqliteConnection, shifts: &[NewShift]) -> Result<(), ApiError> {
    for group in shifts.iter().filter_map(|s| s.group_id) {
        require_active_group(c, group).await?;
    }
    Ok(())
}

/// Shifts the template gives for these days
async fn from_template(c: &mut SqliteConnection, staff: &[i64], days: &[Date]) -> Result<Vec<Shift>, sqlx::Error> {
    let template: Vec<TemplateShift> =
        sqlx::query_as(AssertSqlSafe(format!("{TEMPLATE} WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY id")))
            .bind(id_list(staff))
            .fetch_all(&mut *c)
            .await?;
    let away: HashSet<(i64, Date)> =
        absences_for(c, staff, days).await?.into_iter().filter(|a| NO_SHIFT.contains(&a.kind)).map(|a| (a.user_id, a.date)).collect();
    let mut out = Vec::new();
    for day in days {
        for t in template.iter().filter(|t| t.weekday == i64::from(iso_weekday(*day)) && !away.contains(&(t.user_id, *day))) {
            out.push(Shift {
                id: None,
                user_id: t.user_id,
                date: day.to_string(),
                start: t.start.clone(),
                end: t.end.clone(),
                note: None,
                group_id: t.group_id,
            });
        }
    }
    out.sort_by(|a, b| (&a.date, &a.start).cmp(&(&b.date, &b.start)));
    Ok(out)
}

async fn insert_shift(c: &mut SqliteConnection, s: &Shift) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO roster_shifts (user_id, date, start, \"end\", note, group_id) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(s.user_id)
        .bind(&s.date)
        .bind(&s.start)
        .bind(&s.end)
        .bind(&s.note)
        .bind(s.group_id)
        .execute(c)
        .await?;
    Ok(())
}

// --- Template ----------------------------------------------------------------------------------------

/// Active staff by name with their groups
async fn staff_list(c: &mut SqliteConnection) -> Result<(Vec<i64>, Vec<Value>), sqlx::Error> {
    let staff = active_staff(c).await?;
    let ids: Vec<i64> = staff.iter().map(|s| s.0).collect();
    let groups = staff_groups_of(c, &ids).await?;
    let list = staff
        .iter()
        .map(|(id, name)| {
            let own: Vec<Value> =
                groups.iter().filter(|g| g.user_id == *id).map(|g| json!({ "groupId": g.group_id, "kind": g.kind })).collect();
            json!({ "id": id, "name": name, "groups": own })
        })
        .collect();
    Ok((ids, list))
}

/// GET /api/roster/template
pub async fn template(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = editor(&state, &headers).await?;
    let mut c = db.acquire().await?;
    let (ids, staff) = staff_list(&mut c).await?;
    let shifts: Vec<TemplateShift> =
        sqlx::query_as(AssertSqlSafe(format!("{TEMPLATE} WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY weekday, start, id")))
            .bind(id_list(&ids))
            .fetch_all(&mut *c)
            .await?;
    Ok(Json(json!({ "staff": staff, "shifts": shifts })))
}

/// PUT /api/roster/template/{userId}/{weekday} – all shifts of a person on this weekday
pub async fn put_template(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user, weekday)): Path<(String, String)>,
    body: Body,
) -> Answer {
    let (db, _) = editor(&state, &headers).await?;
    let (user, weekday) = (path_int("userId", &user)?, path_int("weekday", &weekday)?);
    if !(1..=5).contains(&weekday) {
        return Err(invalid("weekday", "Wert von 1 bis 5 erwartet"));
    }
    let shifts = new_shifts(body)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if !is_active_staff(&mut tx, user).await? {
        return Err(no_staff());
    }
    check_groups(&mut tx, &shifts).await?;
    sqlx::query("DELETE FROM roster_template WHERE user_id = ? AND weekday = ?").bind(user).bind(weekday).execute(&mut *tx).await?;
    for s in &shifts {
        sqlx::query("INSERT INTO roster_template (user_id, weekday, start, \"end\", group_id) VALUES (?, ?, ?, ?, ?)")
            .bind(user)
            .bind(weekday)
            .bind(&s.start)
            .bind(&s.end)
            .bind(s.group_id)
            .execute(&mut *tx)
            .await?;
    }
    let saved: Vec<TemplateShift> =
        sqlx::query_as(AssertSqlSafe(format!("{TEMPLATE} WHERE user_id = ? AND weekday = ? ORDER BY start, id")))
            .bind(user)
            .bind(weekday)
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    Ok(Json(json!(saved)))
}

// --- Week --------------------------------------------------------------------------------------------

/// Whether the week is published; `None` = not created yet
async fn published(c: &mut SqliteConnection, week: Date) -> Result<Option<bool>, sqlx::Error> {
    sqlx::query_scalar("SELECT published FROM roster_weeks WHERE week_start = ?").bind(week.to_string()).fetch_optional(c).await
}

async fn require_week(c: &mut SqliteConnection, week: Date) -> Result<bool, ApiError> {
    published(c, week).await?.ok_or_else(|| ApiError::new(409, "Die Woche ist noch nicht angelegt"))
}

/// GET /api/roster/week/{weekStart}
pub async fn week(State(state): State<AppState>, headers: HeaderMap, Path(start): Path<String>) -> Answer {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "roster.view").await?;
    let start = week_start(&start)?;
    let days = week_days(start);
    let end = add_days(start, 4);
    let can_edit = me.can("roster.edit");
    // the calendar takes its own connection
    let events: Vec<Value> = if me.can("calendar.view") {
        let items = calendar::items(&db, &me, &start.to_string(), &end.to_string()).await?;
        items.into_iter().filter(|i| i.kind == "termin" || i.kind == "hospitation").map(event_json).collect()
    } else {
        vec![]
    };
    let mut c = db.acquire().await?;
    let created = published(&mut c, start).await?;
    let (ids, staff) = staff_list(&mut c).await?;
    let shifts: Vec<Shift> = match created {
        None if can_edit => from_template(&mut c, &ids, &days).await?,
        Some(published) if published || can_edit => {
            sqlx::query_as(AssertSqlSafe(format!(
                "{SHIFTS} WHERE date >= ? AND date <= ? AND user_id IN (SELECT value FROM json_each(?)) ORDER BY date, start, id"
            )))
            .bind(start.to_string())
            .bind(end.to_string())
            .bind(id_list(&ids))
            .fetch_all(&mut *c)
            .await?
        }
        _ => vec![],
    };
    let absences = absences_for(&mut c, &ids, &days).await?;
    let hours = if can_edit { week_hours(&mut c, &ids, &days, &absences).await? } else { vec![] };
    let (detailed, sees) = (me.can("vacation.calendar"), sees_sickness(&me));
    let absences: Vec<Value> = absences
        .iter()
        .filter(|a| detailed || a.kind != "beantragt")
        .map(|a| {
            let open = matches!(a.kind, "feiertag" | "schliesszeit") || (detailed && (a.kind != "krank" || sees || a.user_id == me.id));
            let mut v = json!({ "userId": a.user_id, "date": a.date.to_string(), "kind": if open { a.kind } else { "abwesend" } });
            if let Some(label) = a.label.as_ref().filter(|_| open) {
                v["label"] = json!(label);
            }
            v
        })
        .collect();
    Ok(Json(json!({
        "weekStart": start.to_string(), "days": days.iter().map(Date::to_string).collect::<Vec<_>>(),
        "status": match created { None => "vorlage", Some(false) => "entwurf", Some(true) => "veroeffentlicht" },
        "canEdit": can_edit, "staff": staff, "shifts": shifts, "absences": absences,
        "helpers": duties::roster_helpers(&mut c, start, end).await?, "hours": hours, "events": events,
    })))
}

/// Calendar item as the roster shows it: always with all fields
fn event_json(i: Item) -> Value {
    json!({
        "id": i.id, "kind": i.kind, "title": i.title, "startDate": i.start_date, "endDate": i.end_date, "allDay": i.all_day,
        "startTime": i.start_time.flatten(), "endTime": i.end_time.flatten(), "location": i.location.flatten(), "groupIds": i.group_ids,
        "ref": i.source,
    })
}

/// POST /api/roster/week/{weekStart}/create – draft from the template
pub async fn create_week(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(start): Path<String>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (db, _) = editor(&state, &headers).await?;
    let start = week_start(&start)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if published(&mut tx, start).await?.is_some() {
        return Err(ApiError::new(409, "Die Woche ist bereits angelegt"));
    }
    let (ids, _) = staff_list(&mut tx).await?;
    let shifts = from_template(&mut tx, &ids, &week_days(start)).await?;
    sqlx::query("INSERT INTO roster_weeks (week_start) VALUES (?)").bind(start.to_string()).execute(&mut *tx).await?;
    for s in &shifts {
        insert_shift(&mut tx, s).await?;
    }
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({ "weekStart": start.to_string(), "created": shifts.len() }))))
}

/// DELETE /api/roster/week/{weekStart} – back to the preview from the template
pub async fn delete_week(State(state): State<AppState>, headers: HeaderMap, Path(start): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = editor(&state, &headers).await?;
    let start = week_start(&start)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    require_week(&mut tx, start).await?;
    sqlx::query("DELETE FROM roster_shifts WHERE date >= ? AND date <= ?")
        .bind(start.to_string())
        .bind(add_days(start, 4).to_string())
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM roster_weeks WHERE week_start = ?").bind(start.to_string()).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/roster/week/{weekStart}/publish – publish or take back; publishing tells the staff
pub async fn publish(State(state): State<AppState>, headers: HeaderMap, Path(start): Path<String>, body: Body) -> Answer {
    let (db, me) = editor(&state, &headers).await?;
    let start = week_start(&start)?;
    let body = validate::object(body)?;
    let on = Obj(&body).opt_bool("published")?.ok_or_else(|| invalid("published", "Wahr oder falsch erwartet"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = require_week(&mut tx, start).await?;
    sqlx::query("UPDATE roster_weeks SET published = ? WHERE week_start = ?").bind(on).bind(start.to_string()).execute(&mut *tx).await?;
    let staff = active_staff(&mut tx).await?;
    tx.commit().await?;
    if on && !before {
        let to = staff.into_iter().map(|s| s.0).filter(|id| *id != me.id).collect();
        notify(&state, &db, &published_message(&state.app_url, start, to)).await?;
    }
    Ok(Json(json!({ "weekStart": start.to_string(), "published": on })))
}

/// PUT /api/roster/week/{weekStart}/shifts/{userId}/{date} – all shifts of a person on this day
pub async fn put_shifts(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((start, user, date)): Path<(String, String, String)>,
    body: Body,
) -> Answer {
    let (db, me) = editor(&state, &headers).await?;
    let (start, user) = (week_start(&start)?, path_int("userId", &user)?);
    let day = dates::parse(&date).ok_or_else(|| invalid("date", "Ungültiges Datum"))?;
    let shifts = new_shifts(body)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let published = require_week(&mut tx, start).await?;
    if !week_days(start).contains(&day) {
        return Err(ApiError::new(400, "Datum liegt nicht in dieser Woche"));
    }
    if !is_active_staff(&mut tx, user).await? {
        return Err(no_staff());
    }
    check_groups(&mut tx, &shifts).await?;
    sqlx::query("DELETE FROM roster_shifts WHERE user_id = ? AND date = ?").bind(user).bind(day.to_string()).execute(&mut *tx).await?;
    let times: Vec<String> = shifts.iter().map(|s| format!("{}–{}", fmt_time(&s.start), fmt_time(&s.end))).collect();
    for NewShift { start, end, note, group_id } in shifts {
        insert_shift(&mut tx, &Shift { id: None, user_id: user, date: day.to_string(), start, end, note, group_id }).await?;
    }
    let saved: Vec<Shift> = sqlx::query_as(AssertSqlSafe(format!("{SHIFTS} WHERE user_id = ? AND date = ? ORDER BY start, id")))
        .bind(user)
        .bind(day.to_string())
        .fetch_all(&mut *tx)
        .await?;
    let name: String = sqlx::query_scalar("SELECT name FROM users WHERE id = ?").bind(user).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    // nobody needs a message about their own change
    if published && user != me.id {
        notify(&state, &db, &changed_message(&state.app_url, (user, &name), day, &times, &me.name)).await?;
    }
    Ok(Json(json!(saved)))
}

/// POST /api/roster/helpers/{slotId}/needed – ask the families for help, or take that back
pub async fn helper_needed(State(state): State<AppState>, headers: HeaderMap, Path(slot): Path<String>, body: Body) -> Answer {
    let (db, me) = editor(&state, &headers).await?;
    let slot = path_int("slotId", &slot)?;
    let body = validate::object(body)?;
    let needed = Obj(&body).opt_bool("needed")?.ok_or_else(|| invalid("needed", "Wahr oder falsch erwartet"))?;
    Ok(Json(duties::set_slot_needed(&state, &db, slot, needed, &me).await?))
}

// --- Messages ----------------------------------------------------------------------------------------

fn published_message(app_url: &str, week: Date, user_ids: Vec<i64>) -> NotifyInput {
    let title = format!("Dienstplan KW {} veröffentlicht", iso_week_number(week));
    let range = format!("{} – {}", german(week), german(add_days(week, 4)));
    let link = format!("/dienstplan?woche={week}");
    let text = format!("Der Dienstplan für KW {} ({range}) ist veröffentlicht.\n\n{app_url}{link}", iso_week_number(week));
    NotifyInput {
        user_ids,
        category: "dienstplan".into(),
        kind: "roster.published".into(),
        mail: Some((title.clone(), text)),
        title,
        body: Some(range),
        link: Some(link),
        ..Default::default()
    }
}

fn changed_message(app_url: &str, (user_id, name): (i64, &str), day: Date, times: &[String], by: &str) -> NotifyInput {
    let title = format!("Dienständerung am {}", german(day));
    let now = if times.is_empty() { "kein Dienst".to_string() } else { times.join(", ") };
    let link = format!("/dienstplan?woche={}", monday_of(day));
    let weekday = WEEKDAYS[(iso_weekday(day) - 1) as usize];
    let text = format!("Hallo {name},\n\n{by} hat deinen Dienst am {weekday}, {} geändert.\nNeu: {now}\n\n{app_url}{link}", german(day));
    NotifyInput {
        user_ids: vec![user_id],
        category: "dienstplan".into(),
        kind: "roster.shiftChanged".into(),
        mail: Some((title.clone(), text)),
        title,
        body: Some(format!("Neu: {now} · von {by}")),
        link: Some(link),
        ..Default::default()
    }
}

// --- Calendar ----------------------------------------------------------------------------------------

/// Calendar: one's own shifts in published weeks
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let mut c = db.acquire().await?;
    let shifts: Vec<Shift> = sqlx::query_as(AssertSqlSafe(format!("{SHIFTS} WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY id")))
        .bind(user.id)
        .bind(from)
        .bind(to)
        .fetch_all(&mut *c)
        .await?;
    if shifts.is_empty() {
        return Ok(vec![]);
    }
    let weeks: HashSet<String> =
        sqlx::query_scalar("SELECT week_start FROM roster_weeks WHERE published = 1").fetch_all(&mut *c).await?.into_iter().collect();
    let home = staff_groups_of(&mut c, &[user.id]).await?.into_iter().find(|g| g.kind == "stamm").map(|g| g.group_id);
    let mut out = Vec::new();
    for s in shifts {
        let Some(id) = s.id else { continue };
        if !weeks.contains(&monday_of(db_date(&s.date)?).to_string()) {
            continue;
        }
        out.push(Item {
            id: format!("dienst:{id}"),
            kind: "dienst",
            title: s.note.map_or("Dienst".into(), |n| format!("Dienst ({n})")),
            start_date: s.date.clone(),
            end_date: s.date,
            start_time: Some(Some(s.start)),
            end_time: Some(Some(s.end)),
            group_ids: s.group_id.or(home).into_iter().collect(),
            ..Default::default()
        });
    }
    Ok(out)
}
