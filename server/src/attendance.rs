//! Attendance: the team's list of the day, absence reports by guardians and the live view (server-sent events).
//!
//! Who sees a report: the team (`attendance.view`) all of them; guardians those of their own children, but nothing from
//! another guardian unless both share (`families::hidden_guardians`). The same goes for the contact person in a report:
//! `Report::to_json` leaves it out when a hidden guardian entered it. Editing and cancelling follow one rule
//! (`require_changeable`).

use std::collections::{HashMap, HashSet};
use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::Stream;
use jiff::civil::Date;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};
use tokio::sync::broadcast::error::RecvError;

use crate::auth::{SessionUser, require_permission, require_user};
use crate::dates::{self, add_days, add_months, now_time, today};
use crate::families::{self, CareChild};
use crate::notifications::Bus;
use crate::vacation::{IMMEDIATE, Queries, closed_on, db_date, id_list};
use crate::validate::{self, Obj, Params, empty_to_null, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;

fn forbidden() -> ApiError {
    ApiError::new(403, "Keine Berechtigung")
}

fn report_not_found() -> ApiError {
    ApiError::new(404, "Meldung nicht gefunden")
}

/// Tells open live views which days changed
fn changed(state: &AppState, from: Date, to: Date) {
    // nobody listening is fine
    let _ = state.bus.send(Bus::Attendance(from, to));
}

// --- Reports -------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Report {
    id: i64,
    child_id: i64,
    /// `krank` stands for any absence, whatever the reason
    kind: String,
    start_date: String,
    end_date: String,
    /// arrival (`spaeter`) or pickup (`abholung`)
    time: Option<String>,
    pickup_person_id: Option<i64>,
    pickup_name: Option<String>,
    note: Option<String>,
    reported_by: Option<i64>,
    created_at: String,
    updated_at: Option<String>,
    acknowledged_by: Option<i64>,
    acknowledged_at: Option<String>,
    cancelled_at: Option<String>,
    child_name: String,
    reporter_name: Option<String>,
    contact_name: Option<String>,
    /// who entered the contact person
    contact_by: Option<i64>,
}

const REPORTS: &str = "SELECT r.*, k.first_name || ' ' || k.last_name AS child_name, u.name AS reporter_name, p.name AS contact_name,
       p.created_by AS contact_by
     FROM absence_reports r JOIN children k ON k.id = r.child_id LEFT JOIN users u ON u.id = r.reported_by
     LEFT JOIN pickup_persons p ON p.id = r.pickup_person_id";

impl Report {
    /// `hidden`: guardians whose entries the viewer must not see (empty for the team)
    fn to_json(&self, hidden: &HashSet<i64>) -> Value {
        let known = self.contact_by.is_none_or(|u| !hidden.contains(&u));
        json!({
            "id": self.id, "childId": self.child_id, "kind": self.kind, "startDate": self.start_date, "endDate": self.end_date,
            "time": self.time, "pickupPersonId": self.pickup_person_id.filter(|_| known), "pickupName": self.pickup_name, "note": self.note,
            "reportedBy": self.reported_by, "createdAt": self.created_at, "updatedAt": self.updated_at,
            "acknowledgedBy": self.acknowledged_by, "acknowledgedAt": self.acknowledged_at, "cancelledAt": self.cancelled_at,
            "childName": self.child_name, "reporterName": self.reporter_name,
            "pickupBy": self.contact_name.as_ref().filter(|_| known).or(self.pickup_name.as_ref()),
        })
    }

    fn visible(&self, hidden: &HashSet<i64>) -> bool {
        self.reported_by.is_none_or(|u| !hidden.contains(&u))
    }

    /// Reported for `day` on that very day, but only after the list had started: the time, otherwise `None`
    fn late_at(&self, day: Date, start: Option<i64>) -> Option<String> {
        let at = dates::instant(self.updated_at.as_ref().unwrap_or(&self.created_at))?;
        let local = dates::berlin(at);
        // `created_at` has no fractions: a report in the same second as the first tick counts as late
        let late = at.as_millisecond() >= start?.div_euclid(1000) * 1000;
        (late && local.date() == day).then(|| local.strftime("%H:%M").to_string())
    }
}

/// Reports that touch these days and were not cancelled; `children`: only for these
async fn reports_between(c: &mut SqliteConnection, from: Date, to: Date, children: Option<&[i64]>) -> Result<Vec<Report>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!(
        "{REPORTS} WHERE r.start_date <= ? AND r.end_date >= ? AND r.cancelled_at IS NULL
           AND (?3 IS NULL OR r.child_id IN (SELECT value FROM json_each(?3))) ORDER BY r.start_date, r.created_at, r.id"
    )))
    .bind(to.to_string())
    .bind(from.to_string())
    .bind(children.map(id_list))
    .fetch_all(c)
    .await
}

async fn report(c: &mut SqliteConnection, id: i64) -> Result<Report, ApiError> {
    let found: Option<Report> = sqlx::query_as(AssertSqlSafe(format!("{REPORTS} WHERE r.id = ?"))).bind(id).fetch_optional(c).await?;
    found.ok_or_else(report_not_found)
}

/// Report after saving, with a note whether today's list was already running
async fn report_response(c: &mut SqliteConnection, me: &SessionUser, id: i64) -> Result<Value, ApiError> {
    let r = report(c, id).await?;
    let hidden = families::hidden_guardians(c, me).await?;
    let mut out = r.to_json(&hidden);
    let day = today();
    let current = db_date(&r.start_date)? <= day && day <= db_date(&r.end_date)?;
    out["listStartedAt"] = if current { json!(ListsToday::load(c).await?.started(r.child_id)) } else { Value::Null };
    Ok(out)
}

// --- List of the day -----------------------------------------------------------------------------

/// Group of a child on the day; 0 = children without a group
fn group_key(k: &CareChild) -> i64 {
    k.group.as_ref().map_or(0, |g| g.0)
}

/// When the list of each group started: the first tick of the day, in milliseconds
async fn list_starts(c: &mut SqliteConnection, day: Date, kids: &[CareChild]) -> Result<HashMap<i64, i64>, sqlx::Error> {
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT child_id, recorded_at FROM attendance WHERE date = ?").bind(day.to_string()).fetch_all(c).await?;
    let mut out: HashMap<i64, i64> = HashMap::new();
    for (child, at) in rows {
        let Some(k) = kids.iter().find(|k| k.id == child) else { continue };
        let Some(ms) = dates::instant(&at).map(|t| t.as_millisecond()) else { continue };
        out.entry(group_key(k)).and_modify(|first| *first = ms.min(*first)).or_insert(ms);
    }
    Ok(out)
}

/// Which lists are already running today (empty on days without care)
struct ListsToday {
    kids: Vec<CareChild>,
    starts: HashMap<i64, i64>,
}

impl ListsToday {
    async fn load(c: &mut SqliteConnection) -> Result<Self, sqlx::Error> {
        let day = today();
        let closed = closed_on(c, &day.to_string()).await?.is_some();
        let kids = if closed { vec![] } else { families::children_in_care_on(c, &day.to_string()).await? };
        let starts = list_starts(c, day, &kids).await?;
        Ok(Self { kids, starts })
    }

    /// Time since when the list of the child's group has been running
    fn started(&self, child: i64) -> Option<String> {
        let kid = self.kids.iter().find(|k| k.id == child)?;
        let at = jiff::Timestamp::from_millisecond(*self.starts.get(&group_key(kid))?).ok()?;
        Some(dates::berlin(at).strftime("%H:%M").to_string())
    }
}

#[derive(sqlx::FromRow)]
struct Tick {
    child_id: i64,
    status: String,
    arrived_at: Option<String>,
    left_at: Option<String>,
    recorded_by: Option<String>,
}

/// Expected children (in care, with their group on the day) with status, reports and contact persons
pub(crate) async fn day_list(c: &mut SqliteConnection, day: Date, group: Option<i64>) -> Result<Value, sqlx::Error> {
    let date = day.to_string();
    let closed = closed_on(c, &date).await?;
    let mut kids = if closed.is_some() { vec![] } else { families::children_in_care_on(c, &date).await? };
    let starts = list_starts(c, day, &kids).await?;
    if let Some(g) = group.filter(|g| *g != 0) {
        kids.retain(|k| group_key(k) == g);
    }
    let ids: Vec<i64> = kids.iter().map(|k| k.id).collect();
    let ticks: Vec<Tick> = sqlx::query_as(
        "SELECT a.child_id, a.status, a.arrived_at, a.left_at, u.name AS recorded_by FROM attendance a
         LEFT JOIN users u ON u.id = a.recorded_by WHERE a.date = ?",
    )
    .bind(&date)
    .fetch_all(&mut *c)
    .await?;
    let reports = reports_between(c, day, day, Some(&ids)).await?;
    let contacts = families::pickup_persons(c, &ids, &date).await?;
    let nobody = HashSet::new();
    let (mut expected, mut present, mut picked_up, mut sick, mut open) = (0, 0, 0, 0, 0);
    let children: Vec<Value> = kids
        .iter()
        .map(|k| {
            let tick = ticks.iter().find(|t| t.child_id == k.id);
            let own: Vec<&Report> = reports.iter().filter(|r| r.child_id == k.id).collect();
            let is_sick = own.iter().any(|r| r.kind == "krank");
            let status = tick.map(|t| t.status.as_str());
            // reported as absent but came after all
            let came = matches!(status, Some("da" | "abgeholt"));
            expected += i64::from(!is_sick || came);
            present += i64::from(status == Some("da"));
            picked_up += i64::from(status == Some("abgeholt"));
            sick += i64::from(is_sick);
            open += i64::from(status.is_none() && !is_sick);
            let start = starts.get(&group_key(k)).copied();
            let reports: Vec<Value> = own
                .iter()
                .map(|r| {
                    let mut v = r.to_json(&nobody);
                    v["lateAt"] = json!(r.late_at(day, start));
                    v
                })
                .collect();
            json!({
                "id": k.id, "firstName": k.first_name, "lastName": k.last_name, "birthDate": k.birth_date,
                "group": k.group.as_ref().map(|g| &g.1),
                "status": tick.map(|t| json!({
                    "status": t.status, "arrivedAt": t.arrived_at, "leftAt": t.left_at, "recordedBy": t.recorded_by,
                })),
                "reports": reports,
                "pickupPersons": contacts.iter().filter(|p| p.child_id == k.id).map(|p| p.day_json()).collect::<Vec<_>>(),
            })
        })
        .collect();
    Ok(json!({
        "date": date, "closed": closed,
        "children": children,
        "summary": {
            "total": kids.len(), "expected": expected, "present": present, "pickedUp": picked_up, "sick": sick, "open": open,
            "unacknowledged": reports.iter().filter(|r| r.acknowledged_at.is_none()).count(),
        },
    }))
}

// --- Retention -----------------------------------------------------------------------------------

/// Daily: attendance and reports older than `attendanceRetentionMonths` are deleted; the free text of reports already
/// goes after `reportDetailsRetentionMonths`.
pub async fn apply_retention(db: &SqlitePool, now: Date) -> Result<Value, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let s = settings::get_in(&mut tx).await?;
    let before = |k: &str| {
        let months = s[k].as_i64().and_then(|m| i32::try_from(m).ok()).ok_or_else(|| sqlx::Error::Decode(format!("setting {k}").into()))?;
        Ok::<_, sqlx::Error>(add_months(now, -months).to_string())
    };
    let (cutoff, details) = (before("attendanceRetentionMonths")?, before("reportDetailsRetentionMonths")?);
    let attendance = sqlx::query("DELETE FROM attendance WHERE date < ?").bind(&cutoff).execute(&mut *tx).await?.rows_affected();
    let reports = sqlx::query("DELETE FROM absence_reports WHERE end_date < ?").bind(&cutoff).execute(&mut *tx).await?.rows_affected();
    let anonymised = sqlx::query("UPDATE absence_reports SET note = NULL, pickup_name = NULL WHERE end_date < ?")
        .bind(&details)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    Ok(json!({ "attendanceDeleted": attendance, "reportsDeleted": reports, "reportsAnonymised": anonymised }))
}

// --- Routes: team --------------------------------------------------------------------------------

fn opt_day(q: &Params, k: &str) -> Result<Option<Date>, ApiError> {
    if q.0.contains_key(k) { q.date(k).map(Some) } else { Ok(None) }
}

/// GET /api/attendance/day?date=&groupId=
pub async fn day(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "attendance.view").await?;
    let q = Params(&q);
    let (date, group) = (opt_day(&q, "date")?.unwrap_or_else(today), q.opt_id("groupId")?);
    Ok(Json(day_list(&mut *db.acquire().await?, date, group).await?))
}

/// PUT /api/attendance/day/{date}/children/{child_id} { status, arrivedAt?, leftAt? } – `status: null` resets
pub async fn put_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((date, child)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "attendance.record").await?;
    let date = validate::iso_date("date", &date)?;
    let child = path_int("childId", &child)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let kinds = &["da", "fehlt", "abgeholt"];
    let status = o.opt_enum("status", kinds, true)?.ok_or_else(|| invalid("status", &format!("Erwartet: {}", kinds.join(", "))))?;
    let (arrived, left) = (o.opt_time("arrivedAt")?, o.opt_time("leftAt")?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    families::child(&mut tx, child).await?;
    match status {
        None => {
            sqlx::query("DELETE FROM attendance WHERE child_id = ? AND date = ?")
                .bind(child)
                .bind(date.to_string())
                .execute(&mut *tx)
                .await?;
        }
        Some(status) => {
            let before: Option<(Option<String>, Option<String>)> =
                sqlx::query_as("SELECT arrived_at, left_at FROM attendance WHERE child_id = ? AND date = ?")
                    .bind(child)
                    .bind(date.to_string())
                    .fetch_optional(&mut *tx)
                    .await?;
            let (known_arrival, known_leave) = before.unwrap_or_default();
            // times are filled in when ticked off today
            let now = (date == today()).then(now_time);
            let arrived = match status.as_str() {
                "fehlt" => None,
                _ => arrived.unwrap_or_else(|| known_arrival.or_else(|| now.clone())),
            };
            let left = left.unwrap_or_else(|| if status == "abgeholt" { known_leave.or(now) } else { None });
            sqlx::query(
                "INSERT INTO attendance (child_id, date, status, arrived_at, left_at, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT (child_id, date) DO UPDATE SET status = excluded.status, arrived_at = excluded.arrived_at,
                   left_at = excluded.left_at, recorded_by = excluded.recorded_by, recorded_at = excluded.recorded_at",
            )
            .bind(child)
            .bind(date.to_string())
            .bind(status)
            .bind(arrived)
            .bind(left)
            .bind(me.id)
            .bind(iso_now())
            .execute(&mut *tx)
            .await?;
        }
    }
    let list = day_list(&mut tx, date, None).await?;
    tx.commit().await?;
    changed(&state, date, date);
    let kid = list["children"].as_array().and_then(|all| all.iter().find(|k| k["id"] == child));
    Ok(Json(kid.cloned().unwrap_or_default()))
}

/// POST /api/attendance/reports/{id}/ack
pub async fn acknowledge(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "attendance.record").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = report(&mut tx, id).await?;
    sqlx::query("UPDATE absence_reports SET acknowledged_by = ?, acknowledged_at = ? WHERE id = ?")
        .bind(me.id)
        .bind(iso_now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    changed(&state, db_date(&r.start_date)?, db_date(&r.end_date)?);
    Ok(Json(json!({ "ok": true })))
}

// --- Routes: reports -----------------------------------------------------------------------------

struct Input {
    kind: String,
    start_date: Date,
    end_date: Date,
    time: Option<String>,
    pickup_person: Option<i64>,
    pickup_name: Option<String>,
    note: Option<String>,
}

impl Input {
    fn parse(o: &Obj) -> Result<Self, ApiError> {
        let kinds = &["krank", "spaeter", "abholung", "sonstiges"];
        let kind = o.opt_enum("kind", kinds, false)?.flatten();
        let kind = kind.ok_or_else(|| invalid("kind", &format!("Erwartet: {}", kinds.join(", "))))?;
        let start_date = o.date("startDate")?;
        let end_date = o.opt_date("endDate")?.unwrap_or(start_date);
        let time = if o.has("time") { Some(o.time("time")?) } else { None };
        // an empty choice in the form may arrive as 0
        let pickup_person = o.opt_id("pickupPersonId")?.filter(|id| *id != 0);
        let pickup_name = empty_to_null(o.opt_text_required("pickupName", 0, 100, "")?);
        let note = empty_to_null(o.opt_text_required("note", 0, 1000, "")?);
        if end_date < start_date {
            return Err(invalid("endDate", "Ende liegt vor Beginn"));
        }
        let timed = kind == "spaeter" || kind == "abholung";
        if timed && time.is_none() {
            return Err(invalid("time", "Bitte eine Uhrzeit angeben"));
        }
        // only what belongs to the kind is stored
        let pickup_person = pickup_person.filter(|_| kind == "abholung");
        Ok(Self {
            time: time.filter(|_| timed),
            pickup_name: pickup_name.filter(|_| kind == "abholung" && pickup_person.is_none()),
            pickup_person,
            kind,
            start_date,
            end_date,
            note,
        })
    }

    async fn check(&self, c: &mut SqliteConnection, me: &SessionUser, child: i64) -> Result<(), ApiError> {
        if self.end_date > add_days(self.start_date, 90) {
            return Err(ApiError::new(400, "Höchstens 90 Tage am Stück"));
        }
        if let Some(id) = self.pickup_person {
            let hidden = families::hidden_guardians(c, me).await?;
            // someone a hidden guardian entered looks the same as someone who does not exist
            if !families::pickup_person(c, id, child).await?.is_some_and(|p| p.visible(&hidden)) {
                return Err(ApiError::new(400, "Abholberechtigte Person gehört nicht zu diesem Kind"));
            }
        }
        Ok(())
    }
}

/// Webhook: only days and the group, never the name of the child or the kind of report
async fn emit(state: &AppState, db: &SqlitePool, kind: &str, id: i64, child: i64, (start, end): (Date, Date)) -> Result<(), ApiError> {
    let history = families::group_history(&mut *db.acquire().await?, &[child]).await?;
    let (start, end) = (start.to_string(), end.to_string());
    let summary = Summary {
        title: families::group_on(&history, child, &start).map(|g| format!("Gruppe {}", g.name)),
        date: Some(start.clone()),
        end_date: Some(end.clone()),
        path: Some("/anwesenheit".into()),
    };
    let data = json!({ "reportId": id, "childId": child, "startDate": start, "endDate": end });
    emit_event(state, db, kind, data, summary, None).await?;
    Ok(())
}

/// GET /api/attendance/reports?from=&to= – the team all, guardians those of their children
pub async fn reports(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let q = Params(&q);
    let from = opt_day(&q, "from")?.unwrap_or_else(today);
    let to = opt_day(&q, "to")?.unwrap_or_else(|| add_days(from, 60));
    let mut c = db.acquire().await?;
    if me.can("attendance.view") {
        let nobody = HashSet::new();
        return Ok(Json(reports_between(&mut c, from, to, None).await?.iter().map(|r| r.to_json(&nobody)).collect()));
    }
    if !me.can("attendance.report") {
        return Err(forbidden());
    }
    let own = families::child_ids_of_guardian(&mut c, me.id).await?;
    let hidden = families::hidden_guardians(&mut c, &me).await?;
    let rows = reports_between(&mut c, from, to, Some(&own)).await?;
    Ok(Json(rows.iter().filter(|r| r.visible(&hidden)).map(|r| r.to_json(&hidden)).collect()))
}

/// POST /api/attendance/reports
pub async fn create_report(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "attendance.report").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let b = Input::parse(&o)?;
    let child = o.opt_id("childId")?.ok_or_else(|| invalid("childId", "Ganze Zahl erwartet"))?;
    let staff = me.can("attendance.record");
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if !staff && !families::is_guardian_of(&mut tx, me.id, child).await? {
        return Err(ApiError::new(403, "Nur für eigene Kinder"));
    }
    families::child(&mut tx, child).await?;
    if !staff && b.start_date < today() {
        return Err(ApiError::new(400, "Meldungen sind ab heute möglich"));
    }
    b.check(&mut tx, &me, child).await?;
    // entered by the team (e.g. after a call): counts as seen
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO absence_reports (child_id, kind, start_date, end_date, time, pickup_person_id, pickup_name, note, reported_by,
           acknowledged_by, acknowledged_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(child)
    .bind(&b.kind)
    .bind(b.start_date.to_string())
    .bind(b.end_date.to_string())
    .bind(&b.time)
    .bind(b.pickup_person)
    .bind(&b.pickup_name)
    .bind(&b.note)
    .bind(me.id)
    .bind(staff.then_some(me.id))
    .bind(staff.then(iso_now))
    .fetch_one(&mut *tx)
    .await?;
    let out = report_response(&mut tx, &me, id).await?;
    tx.commit().await?;
    changed(&state, b.start_date, b.end_date);
    emit(&state, &db, "attendance.report_created", id, child, (b.start_date, b.end_date)).await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// The report if this person may edit or cancel it: the team, or a guardian of the child as long as the report is not
/// from another guardian who does not share. Having made the report is not enough: guardianship can end.
async fn require_changeable(c: &mut SqliteConnection, me: &SessionUser, id: i64) -> Result<Report, ApiError> {
    let r = report(c, id).await?;
    if r.cancelled_at.is_some() {
        return Err(report_not_found());
    }
    let guardian = me.can("attendance.report") && families::is_guardian_of(c, me.id, r.child_id).await?;
    if me.can("attendance.record") || (guardian && r.visible(&families::hidden_guardians(c, me).await?)) { Ok(r) } else { Err(forbidden()) }
}

/// PUT /api/attendance/reports/{id} – instead of cancelling and reporting again. Guardians only change what is not over
/// yet, and a running report keeps its start. Afterwards the team has to acknowledge it again.
pub async fn update_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let b = Input::parse(&Obj(&m))?;
    let staff = me.can("attendance.record");
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = require_changeable(&mut tx, &me, id).await?;
    let (start, end, day) = (db_date(&r.start_date)?, db_date(&r.end_date)?, today());
    if !staff {
        if end < day {
            return Err(ApiError::new(400, "Vergangene Meldungen lassen sich nicht mehr ändern"));
        }
        if start < day && b.start_date != start {
            return Err(ApiError::new(400, "Der Beginn liegt schon zurück und bleibt"));
        }
        if start >= day && b.start_date < day {
            return Err(ApiError::new(400, "Meldungen sind ab heute möglich"));
        }
    }
    b.check(&mut tx, &me, r.child_id).await?;
    if !staff && b.end_date < day {
        return Err(ApiError::new(400, "Das Ende liegt in der Vergangenheit"));
    }
    let now = iso_now();
    sqlx::query(
        "UPDATE absence_reports SET kind = ?, start_date = ?, end_date = ?, time = ?, pickup_person_id = ?, pickup_name = ?, note = ?,
           updated_at = ?, acknowledged_by = ?, acknowledged_at = ? WHERE id = ?",
    )
    .bind(&b.kind)
    .bind(b.start_date.to_string())
    .bind(b.end_date.to_string())
    .bind(&b.time)
    .bind(b.pickup_person)
    .bind(&b.pickup_name)
    .bind(&b.note)
    .bind(&now)
    .bind(staff.then_some(me.id))
    .bind(staff.then_some(&now))
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let out = report_response(&mut tx, &me, id).await?;
    tx.commit().await?;
    changed(&state, start.min(b.start_date), end.max(b.end_date));
    emit(&state, &db, "attendance.report_updated", id, r.child_id, (b.start_date, b.end_date)).await?;
    Ok(Json(out))
}

/// POST /api/attendance/reports/{id}/cancel
pub async fn cancel_report(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = require_changeable(&mut tx, &me, id).await?;
    sqlx::query("UPDATE absence_reports SET cancelled_at = ? WHERE id = ?").bind(iso_now()).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    let days = (db_date(&r.start_date)?, db_date(&r.end_date)?);
    changed(&state, days.0, days.1);
    emit(&state, &db, "attendance.report_cancelled", id, r.child_id, days).await?;
    Ok(Json(json!({ "ok": true })))
}

/// GET /api/attendance/my-children – own children with contact persons and reports, as far as the others share
pub async fn my_children(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "attendance.report").await?;
    let day = today();
    let mut c = db.acquire().await?;
    let ids = families::child_ids_of_guardian(&mut c, me.id).await?;
    let mut kids = families::children_by_ids(&mut c, &ids).await?;
    kids.sort_by(|a, b| a.first_name.cmp(&b.first_name));
    let history = families::group_history(&mut c, &ids).await?;
    let hidden = families::hidden_guardians(&mut c, &me).await?;
    let contacts = families::pickup_persons(&mut c, &ids, &day.to_string()).await?;
    let reports = reports_between(&mut c, day, add_days(day, 120), Some(&ids)).await?;
    let lists = ListsToday::load(&mut c).await?;
    Ok(Json(
        kids.iter()
            .map(|k| {
                let contacts: Vec<Value> =
                    contacts.iter().filter(|p| p.child_id == k.id && p.visible(&hidden)).map(|p| p.to_json()).collect();
                let reports: Vec<Value> =
                    reports.iter().filter(|r| r.child_id == k.id && r.visible(&hidden)).map(|r| r.to_json(&hidden)).collect();
                json!({
                    "id": k.id, "firstName": k.first_name, "lastName": k.last_name, "endDate": k.end_date,
                    "group": families::group_on(&history, k.id, &day.to_string()).map(|g| g.group_json()),
                    "pickupPersons": contacts, "reports": reports, "listStartedAt": lists.started(k.id),
                })
            })
            .collect(),
    ))
}

// --- Live view -----------------------------------------------------------------------------------

/// GET /api/attendance/stream – `change` with the affected days whenever attendance or a report changes; a `ping` at
/// once and every 25 s keeps the connection open. Which child it was is never sent.
pub async fn stream(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    if !me.can("attendance.view") && !me.can("attendance.report") {
        return Err(forbidden());
    }
    let ping = tokio::time::interval(Duration::from_secs(25));
    let events = futures_util::stream::unfold((state.bus.subscribe(), ping), |(mut rx, mut ping)| async move {
        let change = |from: Date, to: Date| {
            let days = json!({ "from": from.to_string(), "to": to.to_string() });
            Ok(Event::default().event("change").data(days.to_string()))
        };
        loop {
            let event = tokio::select! {
                _ = ping.tick() => Ok(Event::default().event("ping").data("")),
                r = rx.recv() => match r {
                    Ok(Bus::Attendance(from, to)) => change(from, to),
                    Ok(Bus::Changed(_)) => continue,
                    // too slow, some changes were lost: load again
                    Err(RecvError::Lagged(_)) => change(today(), today()),
                    Ok(Bus::Shutdown) | Err(RecvError::Closed) => return None,
                },
            };
            return Some((event, (rx, ping)));
        }
    });
    Ok(Sse::new(events))
}
