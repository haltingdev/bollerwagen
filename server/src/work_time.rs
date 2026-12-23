//! Working time and overtime account.
//!
//! Setting `timeTrackingMode`: `off` (no account), `overtime_only` (only overtime is entered), `work_times` (log with
//! start and end; overtime = worked − target time). Like the leave account, it is always calculated. Time off for
//! overtime is a request (`vacation.rs`), corrections are bookings that somebody else enters.

use std::collections::{BTreeMap, HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{self, SessionUser};
use crate::dates::{add_days, add_months, each_day, fmt_signed_hours, german, to_minutes, today};
use crate::leave_days::{Schedule, overtime_off_minutes, schedule_on, target_minutes};
use crate::notifications::{NotifyInput, notify};
use crate::vacation::{
    Filter, IMMEDIATE, Queries, absences_for, active_staff, db_date, is_active_staff, leaves, non_request_days, schedules_of,
};
use crate::validate::{self, Obj, Params, invalid};
use crate::{ApiError, AppState, audit, settings};

const MAX_RANGE_DAYS: usize = 62;
/// Absences on which no log is expected
const NO_LOG_EXPECTED: &[&str] = &["feiertag", "schliesszeit", "krank", "urlaub", "beantragt", "frei"];

type Body = Result<Json<Value>, JsonRejection>;

/// Settings for time tracking
pub struct Tracking {
    /// off, overtime_only, work_times
    pub mode: String,
    /// the log is compulsory (only with `work_times`)
    required: bool,
}

impl Tracking {
    pub async fn load(db: &SqlitePool) -> Result<Self, sqlx::Error> {
        let s = settings::get(db).await?;
        let mode = s["timeTrackingMode"].as_str().unwrap_or("off").to_string();
        Ok(Self { required: mode == "work_times" && s["timeTrackingRequired"] == true, mode })
    }

    fn require(&self, modes: &[&str]) -> Result<(), ApiError> {
        if modes.contains(&self.mode.as_str()) {
            return Ok(());
        }
        Err(ApiError::new(
            409,
            match self.mode.as_str() {
                "off" => "Das Überstundenkonto ist ausgeschaltet (Kita-Einstellungen).",
                "overtime_only" => "Die Kita erfasst nur Überstunden, kein Arbeitszeitprotokoll.",
                _ => "Überstunden ergeben sich aus dem Arbeitszeitprotokoll.",
            },
        ))
    }
}

// --- Calculation ---------------------------------------------------------------------

/// Minutes worked per day, from the log
async fn worked_by_day(c: &mut SqliteConnection, user_id: i64, from: Option<Date>, to: Date) -> Result<BTreeMap<Date, i64>, sqlx::Error> {
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT date, start, \"end\" FROM time_entries WHERE user_id = ? AND date >= ? AND date <= ?")
            .bind(user_id)
            .bind(from.map(|d| d.to_string()).unwrap_or_default())
            .bind(to.to_string())
            .fetch_all(c)
            .await?;
    let mut out = BTreeMap::new();
    for (date, start, end) in rows {
        *out.entry(db_date(&date)?).or_insert(0) += to_minutes(&end) - to_minutes(&start);
    }
    Ok(out)
}

/// Share of the target time that remains on days with approved absence: 0 (whole day) or 0.5 (half day). Time off for
/// overtime already takes its target time off through the request; whoever works anyway gets the full time.
async fn leave_factors(c: &mut SqliteConnection, user_id: i64, from: Option<Date>, to: Date) -> Result<HashMap<Date, f64>, sqlx::Error> {
    let f = Filter {
        user_id: Some(user_id),
        status: Some("genehmigt"),
        from: from.map(|d| d.to_string()),
        to: Some(to.to_string()),
        ..Default::default()
    };
    let mut out: HashMap<Date, f64> = HashMap::new();
    for l in leaves(c, f).await? {
        let span = l.span()?;
        for d in each_day(span.start, span.end) {
            let factor = if span.half(d) { 0.5 } else { 0.0 };
            out.entry(d).and_modify(|v| *v = v.min(factor)).or_insert(factor);
        }
    }
    Ok(out)
}

/// Target time after approved absence, rounded
fn adjusted(target: Option<i64>, factor: Option<&f64>) -> Option<i64> {
    target.map(|t| (t as f64 * factor.copied().unwrap_or(1.0) + 0.5).floor() as i64)
}

/// Logged time minus target time until `to`, and the days for which no target time can be calculated
async fn logged_balance(c: &mut SqliteConnection, user_id: i64, to: Date) -> Result<(i64, i64), sqlx::Error> {
    let schedules = schedules_of(c, user_id).await?;
    let excluded = non_request_days(c).await?;
    let factors = leave_factors(c, user_id, None, to).await?;
    let (mut minutes, mut without_target) = (0, 0);
    for (date, worked) in worked_by_day(c, user_id, None, to).await? {
        match adjusted(target_minutes(&schedules, date, &excluded), factors.get(&date)) {
            Some(target) => minutes += worked - target,
            None => without_target += 1,
        }
    }
    Ok((minutes, without_target))
}

/// Overtime account (minutes). Logged days count until today; days without an entry don't count.
async fn overtime(c: &mut SqliteConnection, t: &Tracking, user_id: i64) -> Result<Map<String, Value>, sqlx::Error> {
    let schedules = schedules_of(c, user_id).await?;
    let excluded = non_request_days(c).await?;
    let now = today();
    let booked: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(minutes), 0) FROM overtime_entries WHERE user_id = ?")
        .bind(user_id)
        .fetch_one(&mut *c)
        .await?;
    let (logged, without_target) = if t.mode == "work_times" { logged_balance(c, user_id, now).await? } else { (0, 0) };
    let (mut taken, mut pending) = (0, 0);
    for l in leaves(c, Filter { user_id: Some(user_id), active: true, kinds: &["overtime_off"], ..Default::default() }).await? {
        let m = overtime_off_minutes(&l.span()?, &excluded, &schedules).unwrap_or(0);
        *(if l.status == "genehmigt" { &mut taken } else { &mut pending }) += m;
    }
    let balance = booked + logged - taken;
    let v = json!({
        "userId": user_id, "mode": t.mode, "required": t.required,
        // without weekly hours there is no target time and no time off for overtime
        "weeklyHoursSet": schedule_on(&schedules, now).is_some_and(|s| s.weekly_minutes.is_some()),
        "bookedMinutes": booked, "loggedMinutes": logged, "daysWithoutTarget": without_target,
        "takenOffMinutes": taken, "pendingOffMinutes": pending, "balance": balance, "available": balance - pending,
    });
    Ok(v.as_object().expect("object").clone())
}

struct Day {
    json: Value,
    /// log is missing (only if compulsory)
    missing: bool,
}

/// Days in the period with target time, time worked and absence
async fn time_days(c: &mut SqliteConnection, t: &Tracking, user_id: i64, from: Date, to: Date) -> Result<Vec<Day>, sqlx::Error> {
    let schedules: Vec<Schedule> = schedules_of(c, user_id).await?;
    let excluded: HashSet<Date> = non_request_days(c).await?;
    let worked = worked_by_day(c, user_id, Some(from), to).await?;
    let days: Vec<Date> = each_day(from, to).collect();
    let absences = absences_for(c, &[user_id], &days).await?;
    let factors = leave_factors(c, user_id, Some(from), to).await?;
    let now = today();
    Ok(days
        .into_iter()
        .map(|date| {
            let absence = absences.iter().find(|a| a.user_id == user_id && a.date == date);
            let target = adjusted(target_minutes(&schedules, date, &excluded), factors.get(&date));
            let logged = worked.get(&date).copied();
            let missing = t.required && date < now && logged.is_none() && !absence.is_some_and(|a| NO_LOG_EXPECTED.contains(&a.kind));
            let json = json!({
                "date": date.to_string(), "target": target, "worked": logged.unwrap_or(0), "diff": logged.zip(target).map(|(w, t)| w - t),
                "absence": absence.map(|a| json!({ "kind": a.kind, "label": a.label })), "missing": missing,
            });
            Day { json, missing }
        })
        .collect())
}

// --- Background jobs -----------------------------------------------------------------

/// Deletes sick notes of the team after `sickRetentionMonths`: health data (Art. 9 GDPR). Leave and time off for
/// overtime stay.
///
/// Days of sickness lower the target time of logged days. So that the overtime account does not shrink afterwards
/// through the deletion, the difference is kept as a neutral booking. Log entries about the deleted sick notes lose
/// name and period.
pub async fn apply_sick_retention(db: &SqlitePool, now: Date) -> Result<usize, sqlx::Error> {
    let months = settings::get(db).await?["sickRetentionMonths"].as_i64().unwrap_or(12);
    let cutoff = add_months(now, -i32::try_from(months).unwrap_or(12));
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let rows: Vec<(i64, i64)> =
        sqlx::query_as("SELECT id, user_id FROM leave_requests WHERE kind IN ('sick', 'child_sick') AND end_date < ?")
            .bind(cutoff.to_string())
            .fetch_all(&mut *tx)
            .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let mut by_user: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
    for (id, user) in &rows {
        by_user.entry(*user).or_default().push(*id);
    }
    for (user_id, ids) in by_user {
        let before = logged_balance(&mut tx, user_id, now).await?.0;
        sqlx::query("DELETE FROM leave_requests WHERE id IN (SELECT value FROM json_each(?))")
            .bind(crate::vacation::id_list(&ids))
            .execute(&mut *tx)
            .await?;
        let delta = before - logged_balance(&mut tx, user_id, now).await?.0;
        if delta != 0 {
            sqlx::query("INSERT INTO overtime_entries (user_id, date, minutes, note) VALUES (?, ?, ?, 'Ausgleich für gelöschte Abwesenheiten (Löschfrist)')").bind(user_id).bind(now.to_string()).bind(delta).execute(&mut *tx).await?;
        }
    }
    let ids = json!(rows.iter().map(|r| r.0.to_string()).collect::<Vec<_>>()).to_string();
    sqlx::query("UPDATE audit_log SET summary = 'Krankmeldung (nach Löschfrist entfernt)', changes = NULL WHERE entity_type = 'leave_request' AND entity_id IN (SELECT value FROM json_each(?)) AND action LIKE 'sick.%'").bind(ids).execute(&mut *tx).await?;
    let summary = format!("{} Krankmeldung(en) nach Löschfrist ({months} Monate) gelöscht", rows.len());
    audit::write(&mut *tx, None, "sick.expired", "leave_request", None, &summary).await?;
    tx.commit().await?;
    Ok(rows.len())
}

/// Compulsory log: reminder if nothing was entered for the day before (once per person and day)
pub async fn send_time_log_reminders(state: &AppState, db: &SqlitePool) -> Result<(), ApiError> {
    let t = Tracking::load(db).await?;
    if !t.required {
        return Ok(());
    }
    let yesterday = add_days(today(), -1);
    let title = format!("Arbeitszeit für {} fehlt", german(yesterday));
    let staff: Vec<i64> = sqlx::query_scalar("SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role_key = 'mitarbeiter' WHERE u.active = 1 AND u.is_service = 0").fetch_all(db).await?;
    for id in staff {
        // give the connection back before `notify`
        let due = {
            let mut c = db.acquire().await?;
            let sent: bool =
                sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'time.missing' AND title = ?)")
                    .bind(id)
                    .bind(&title)
                    .fetch_one(&mut *c)
                    .await?;
            !sent && time_days(&mut c, &t, id, yesterday, yesterday).await?.iter().any(|d| d.missing)
        };
        if due {
            let n = NotifyInput {
                user_ids: vec![id],
                category: "urlaub".into(),
                kind: "time.missing".into(),
                title: title.clone(),
                body: Some("Bitte trage deine Arbeitszeit ein.".into()),
                link: Some("/urlaub/arbeitszeit".into()),
                subject_id: None,
                mail: None,
            };
            notify(state, db, &n).await?;
        }
    }
    Ok(())
}

// --- Permissions ---------------------------------------------------------------------

/// For whom is this written? One's own entries need `vacation.request`, those of others `vacation.manage`; the person
/// has to be active staff. → one's own?
async fn check_write(c: &mut SqliteConnection, me: &SessionUser, user_id: i64) -> Result<bool, ApiError> {
    let own = user_id == me.id;
    if own && !me.can("vacation.request") {
        return Err(ApiError::new(403, "Nur Mitarbeitende erfassen Arbeitszeit"));
    }
    if !own && !me.can("vacation.manage") {
        return Err(ApiError::new(403, "Keine Berechtigung für die Arbeitszeit anderer"));
    }
    if !is_active_staff(c, user_id).await? {
        return Err(if own {
            ApiError::new(403, "Nur Mitarbeitende erfassen Arbeitszeit")
        } else {
            ApiError::new(404, "Mitarbeiter nicht gefunden")
        });
    }
    Ok(own)
}

fn read_target(me: &SessionUser, requested: Option<i64>) -> Result<i64, ApiError> {
    let user_id = requested.unwrap_or(me.id);
    if user_id != me.id && !me.can("vacation.viewAll") {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    Ok(user_id)
}

async fn user_name(db: &SqlitePool, id: i64) -> Result<String, sqlx::Error> {
    Ok(sqlx::query_scalar("SELECT name FROM users WHERE id = ?").bind(id).fetch_optional(db).await?.unwrap_or_default())
}

// --- Log of working time -------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Entry {
    id: i64,
    user_id: i64,
    date: String,
    start: String,
    end: String,
    note: Option<String>,
    created_by: Option<i64>,
    created_at: String,
}

const ENTRY: &str = "id, user_id, date, start, \"end\", note, created_by, created_at";

impl Entry {
    fn to_json(&self) -> Value {
        json!({ "id": self.id, "userId": self.user_id, "date": self.date, "start": self.start, "end": self.end, "note": self.note, "createdBy": self.created_by, "createdAt": self.created_at })
    }

    fn day(&self) -> Result<String, sqlx::Error> {
        Ok(german(db_date(&self.date)?))
    }
}

async fn entry(c: &mut SqliteConnection, id: i64) -> Result<Entry, ApiError> {
    sqlx::query_as(AssertSqlSafe(format!("SELECT {ENTRY} FROM time_entries WHERE id = ?")))
        .bind(id)
        .fetch_optional(c)
        .await?
        .ok_or_else(|| ApiError::new(404, "Eintrag nicht gefunden"))
}

/// Entries of a day must not overlap (end = start of the next is allowed)
async fn assert_no_overlap(
    c: &mut SqliteConnection,
    user_id: i64,
    date: &str,
    start: &str,
    end: &str,
    except: Option<i64>,
) -> Result<(), ApiError> {
    let clash: Option<(String, String)> = sqlx::query_as("SELECT start, \"end\" FROM time_entries WHERE user_id = ? AND date = ? AND id IS NOT ? AND start < ? AND \"end\" > ? ORDER BY id LIMIT 1").bind(user_id).bind(date).bind(except).bind(end).bind(start).fetch_optional(c).await?;
    match clash {
        Some((s, e)) => Err(ApiError::new(409, format!("Überschneidet sich mit {s}–{e}"))),
        None => Ok(()),
    }
}

/// Start and end, end after the start
fn times(o: &Obj) -> Result<(String, String), ApiError> {
    let (start, end) = (o.time("start")?, o.time("end")?);
    if end <= start {
        return Err(invalid("end", "Ende liegt vor Beginn"));
    }
    Ok((start, end))
}

/// GET /api/vacation/time
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let p = Params(&q);
    let requested = p.opt_id("userId")?;
    let (from, to) = (p.date("from")?, p.date("to")?);
    let user_id = read_target(&me, requested)?;
    if to < from {
        return Err(ApiError::new(400, "Ende liegt vor Beginn"));
    }
    if each_day(from, to).take(MAX_RANGE_DAYS + 1).count() > MAX_RANGE_DAYS {
        return Err(ApiError::new(400, format!("Höchstens {MAX_RANGE_DAYS} Tage auf einmal")));
    }
    let t = Tracking::load(&db).await?;
    let mut c = db.acquire().await?;
    let entries: Vec<Entry> = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT {ENTRY} FROM time_entries WHERE user_id = ? AND date >= ? AND date <= ? ORDER BY date, start"
    )))
    .bind(user_id)
    .bind(from.to_string())
    .bind(to.to_string())
    .fetch_all(&mut *c)
    .await?;
    let days: Value = time_days(&mut c, &t, user_id, from, to).await?.into_iter().map(|d| d.json).collect();
    Ok(Json(json!({ "days": days, "entries": entries.iter().map(Entry::to_json).collect::<Value>() })))
}

/// POST /api/vacation/time
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let date = o.date("date")?;
    let (start, end) = times(&o)?;
    let note = validate::empty_to_null(o.opt_text_required("note", 0, 500, "")?);
    let user_id = o.opt_id("userId")?.unwrap_or(me.id);
    Tracking::load(&db).await?.require(&["work_times"])?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let own = check_write(&mut tx, &me, user_id).await?;
    if date > today() {
        return Err(ApiError::new(400, "Arbeitszeit lässt sich erst am Tag selbst eintragen"));
    }
    let date = date.to_string();
    assert_no_overlap(&mut tx, user_id, &date, &start, &end, None).await?;
    let row: Entry = sqlx::query_as(AssertSqlSafe(format!(
        "INSERT INTO time_entries (user_id, date, start, \"end\", note, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING {ENTRY}"
    )))
    .bind(user_id)
    .bind(date)
    .bind(start)
    .bind(end)
    .bind(note)
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if !own {
        let summary = format!("Arbeitszeit {} eingetragen ({} {}–{})", user_name(&db, user_id).await?, row.day()?, row.start, row.end);
        audit::write(&db, Some((me.id, &me.name)), "time.created", "time_entry", Some(row.id.to_string()), &summary).await?;
    }
    Ok((StatusCode::CREATED, Json(row.to_json())).into_response())
}

/// PATCH /api/vacation/time/{id} – `note`: missing = unchanged
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = validate::path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let (start, end) = times(&o)?;
    let note = o.opt_text("note", 500)?;
    Tracking::load(&db).await?.require(&["work_times"])?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = entry(&mut tx, id).await?;
    let own = check_write(&mut tx, &me, before.user_id).await?;
    assert_no_overlap(&mut tx, before.user_id, &before.date, &start, &end, Some(id)).await?;
    let note = note.map_or_else(|| before.note.clone(), validate::empty_to_null);
    let row: Entry =
        sqlx::query_as(AssertSqlSafe(format!("UPDATE time_entries SET start = ?, \"end\" = ?, note = ? WHERE id = ? RETURNING {ENTRY}")))
            .bind(start)
            .bind(end)
            .bind(note)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    if !own {
        let summary = format!(
            "Arbeitszeit {} geändert ({}: {}–{} → {}–{})",
            user_name(&db, row.user_id).await?,
            row.day()?,
            before.start,
            before.end,
            row.start,
            row.end
        );
        audit::write(&db, Some((me.id, &me.name)), "time.updated", "time_entry", Some(id.to_string()), &summary).await?;
    }
    Ok(Json(row.to_json()))
}

/// DELETE /api/vacation/time/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = validate::path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let row = entry(&mut tx, id).await?;
    let own = check_write(&mut tx, &me, row.user_id).await?;
    sqlx::query("DELETE FROM time_entries WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    if !own {
        let summary = format!("Arbeitszeit {} gelöscht ({} {}–{})", user_name(&db, row.user_id).await?, row.day()?, row.start, row.end);
        audit::write(&db, Some((me.id, &me.name)), "time.deleted", "time_entry", Some(id.to_string()), &summary).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

// --- Overtime account ----------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Booking {
    id: i64,
    user_id: i64,
    date: String,
    minutes: i64,
    note: Option<String>,
    created_by: Option<i64>,
    created_at: String,
}

const BOOKING: &str = "id, user_id, date, minutes, note, created_by, created_at";

impl Booking {
    fn to_json(&self) -> Value {
        json!({ "id": self.id, "userId": self.user_id, "date": self.date, "minutes": self.minutes, "note": self.note, "createdBy": self.created_by, "createdAt": self.created_at })
    }
}

/// GET /api/vacation/overtime – account with bookings
pub async fn get_overtime(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let user_id = read_target(&me, Params(&q).opt_id("userId")?)?;
    let t = Tracking::load(&db).await?;
    let mut c = db.acquire().await?;
    let rows: Vec<Booking> =
        sqlx::query_as(AssertSqlSafe(format!("SELECT {BOOKING} FROM overtime_entries WHERE user_id = ? ORDER BY date DESC, id DESC")))
            .bind(user_id)
            .fetch_all(&mut *c)
            .await?;
    let names: HashMap<i64, String> = sqlx::query_as::<_, (i64, String)>(
        "SELECT id, name FROM users WHERE id IN (SELECT created_by FROM overtime_entries WHERE user_id = ?)",
    )
    .bind(user_id)
    .fetch_all(&mut *c)
    .await?
    .into_iter()
    .collect();
    let mut out = overtime(&mut c, &t, user_id).await?;
    let entries = rows.iter().map(|b| {
        let mut v = b.to_json();
        v["createdByName"] = json!(b.created_by.and_then(|id| names.get(&id)));
        v
    });
    out.insert("entries".into(), entries.collect());
    Ok(Json(Value::Object(out)))
}

/// GET /api/vacation/overtime/staff – accounts of all active staff
pub async fn overtime_staff(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.viewAll").await?;
    let t = Tracking::load(&db).await?;
    let mut c = db.acquire().await?;
    let mut out = Vec::new();
    for (id, name) in active_staff(&mut c).await? {
        // the name first, as the first column of the CSV export
        let mut v = serde_json::Map::from_iter([("userName".to_string(), json!(name))]);
        v.extend(overtime(&mut c, &t, id).await?);
        out.push(Value::Object(v));
    }
    Ok(Json(Value::Array(out)))
}

/// POST /api/vacation/overtime – with `overtime_only` one's own overtime, otherwise (and for others) a correction or
/// carry-over by the management. Nobody corrects their own account.
pub async fn book(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let user_id = o.opt_id("userId")?.unwrap_or(me.id);
    let date = o.date("date")?;
    let minutes = o.opt_int("minutes", -100_000, 100_000)?.ok_or_else(|| invalid("minutes", "Zahl erwartet"))?;
    if minutes == 0 {
        return Err(invalid("minutes", "Bitte Stunden angeben"));
    }
    let note = validate::empty_to_null(o.opt_text_required("note", 0, 500, "")?);
    let t = Tracking::load(&db).await?;
    t.require(&["overtime_only", "work_times"])?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let own = check_write(&mut tx, &me, user_id).await?;
    if own {
        t.require(&["overtime_only"])?;
        if minutes < 0 {
            return Err(ApiError::new(400, "Abzüge und Korrekturen am eigenen Konto trägt jemand anderes ein (z. B. der Vorstand)"));
        }
        if date > today() {
            return Err(ApiError::new(400, "Überstunden lassen sich erst am Tag selbst eintragen"));
        }
    }
    let row: Booking = sqlx::query_as(AssertSqlSafe(format!(
        "INSERT INTO overtime_entries (user_id, date, minutes, note, created_by) VALUES (?, ?, ?, ?, ?) RETURNING {BOOKING}"
    )))
    .bind(user_id)
    .bind(date.to_string())
    .bind(minutes)
    .bind(note)
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if !own {
        let note = row.note.as_ref().map(|n| format!(" – {n}")).unwrap_or_default();
        let summary = format!("Überstunden {}: {} ({}){note}", user_name(&db, user_id).await?, fmt_signed_hours(minutes), german(date));
        audit::write(&db, Some((me.id, &me.name)), "overtime.booked", "overtime_entry", Some(row.id.to_string()), &summary).await?;
    }
    Ok((StatusCode::CREATED, Json(row.to_json())).into_response())
}

/// DELETE /api/vacation/overtime/{id} – one's own bookings only if entered by oneself
pub async fn delete_booking(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = validate::path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let row: Option<Booking> = sqlx::query_as(AssertSqlSafe(format!("SELECT {BOOKING} FROM overtime_entries WHERE id = ?")))
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    let row = row.ok_or_else(|| ApiError::new(404, "Buchung nicht gefunden"))?;
    let own = check_write(&mut tx, &me, row.user_id).await?;
    if own && row.created_by != Some(me.id) {
        return Err(ApiError::new(403, "Diese Buchung hat jemand anderes eingetragen – du kannst sie nicht löschen"));
    }
    sqlx::query("DELETE FROM overtime_entries WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    if !own {
        let summary = format!(
            "Überstunden-Buchung {} gelöscht: {} ({})",
            user_name(&db, row.user_id).await?,
            fmt_signed_hours(row.minutes),
            german(db_date(&row.date)?)
        );
        audit::write(&db, Some((me.id, &me.name)), "overtime.deleted", "overtime_entry", Some(id.to_string()), &summary).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}
