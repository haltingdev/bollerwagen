//! Leave of the team: requests, account, entitlements, working days, assignment to groups, closures, holidays and the
//! calendar source. Working time: `work_time.rs`, sick notes: `sick_leave.rs`, notifications: `vacation_notify.rs`.
//!
//! Checking and writing run in one write transaction (`BEGIN IMMEDIATE`), otherwise two requests at the same time
//! could both pass the check for overlaps. The transaction has always ended before `notify` or the log need the
//! database again.

use std::collections::{BTreeSet, HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{QueryBuilder, Sqlite, SqliteConnection, SqlitePool};

use crate::auth::{self, SessionUser};
use crate::calendar::Item;
use crate::dates::{self, each_day, german, iso_weekday, today};
use crate::leave_days::{
    Schedule, Span, leave_days, leave_days_by_year, number, overtime_off_minutes, parse_weekdays, schedule_on, target_minutes, weekdays_on,
};
use crate::numbers::js_round;
use crate::validate::{self, Obj, Params, invalid};
use crate::{ApiError, AppState, audit, settings, vacation_notify as notify};

pub const IMMEDIATE: &str = "BEGIN IMMEDIATE";
type Body = Result<Json<Value>, JsonRejection>;
pub type Queries = Query<HashMap<String, String>>;

// --- Data ----------------------------------------------------------------------------

/// Date from the database; only checked ones are written
pub fn db_date(s: &str) -> Result<Date, sqlx::Error> {
    dates::parse(s).ok_or_else(|| sqlx::Error::Decode(format!("invalid date: {s}").into()))
}

/// List as JSON for `IN (SELECT value FROM json_each(?))`
pub fn id_list(ids: &[i64]) -> String {
    json!(ids).to_string()
}

pub async fn holiday_set(c: &mut SqliteConnection) -> Result<HashSet<Date>, sqlx::Error> {
    let rows: Vec<String> = sqlx::query_scalar("SELECT date FROM holidays").fetch_all(c).await?;
    rows.iter().map(|d| db_date(d)).collect()
}

/// Holiday or closure on a day, with its name
pub async fn closed_on(c: &mut SqliteConnection, day: &str) -> Result<Option<Value>, sqlx::Error> {
    let holiday: Option<String> = sqlx::query_scalar("SELECT name FROM holidays WHERE date = ?").bind(day).fetch_optional(&mut *c).await?;
    if let Some(name) = holiday {
        return Ok(Some(json!({ "kind": "feiertag", "name": name })));
    }
    let closure: Option<String> =
        sqlx::query_scalar("SELECT name FROM closures WHERE start_date <= ?1 AND end_date >= ?1 ORDER BY id LIMIT 1")
            .bind(day)
            .fetch_optional(c)
            .await?;
    Ok(closure.map(|name| json!({ "kind": "schliesszeit", "name": name })))
}

/// Holidays and all days in closures: they don't count in requests (closures are taken off the account separately)
pub async fn non_request_days(c: &mut SqliteConnection) -> Result<HashSet<Date>, sqlx::Error> {
    let mut out = holiday_set(c).await?;
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT start_date, end_date FROM closures").fetch_all(c).await?;
    for (start, end) in rows {
        out.extend(each_day(db_date(&start)?, db_date(&end)?));
    }
    Ok(out)
}

pub async fn schedules_by_user(c: &mut SqliteConnection, ids: &[i64]) -> Result<HashMap<i64, Vec<Schedule>>, sqlx::Error> {
    let rows: Vec<(i64, String, String, Option<i64>)> =
        sqlx::query_as("SELECT user_id, valid_from, weekdays, weekly_minutes FROM work_schedules WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY valid_from").bind(id_list(ids)).fetch_all(c).await?;
    let mut out: HashMap<i64, Vec<Schedule>> = HashMap::new();
    for (user, from, weekdays, weekly_minutes) in rows {
        out.entry(user).or_default().push(Schedule { valid_from: db_date(&from)?, weekdays: parse_weekdays(&weekdays), weekly_minutes });
    }
    Ok(out)
}

pub async fn schedules_of(c: &mut SqliteConnection, user_id: i64) -> Result<Vec<Schedule>, sqlx::Error> {
    Ok(schedules_by_user(c, &[user_id]).await?.remove(&user_id).unwrap_or_default())
}

fn schedules_json(s: &[Schedule]) -> Value {
    s.iter().map(|s| json!({ "validFrom": s.valid_from.to_string(), "weekdays": s.weekdays, "weeklyMinutes": s.weekly_minutes })).collect()
}

pub async fn is_active_staff(c: &mut SqliteConnection, user_id: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role_key = 'mitarbeiter' WHERE u.id = ? AND u.active = 1)").bind(user_id).fetch_one(c).await
}

/// active staff (id, name) by name
pub async fn active_staff(c: &mut SqliteConnection) -> Result<Vec<(i64, String)>, sqlx::Error> {
    sqlx::query_as("SELECT u.id, u.name FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role_key = 'mitarbeiter' WHERE u.active = 1 ORDER BY u.name").fetch_all(c).await
}

/// Row of `leave_requests` with the name of the person
#[derive(sqlx::FromRow, Clone, Debug)]
pub struct Leave {
    pub id: i64,
    pub user_id: i64,
    pub start_date: String,
    pub end_date: String,
    pub start_half: bool,
    pub end_half: bool,
    pub status: String,
    pub kind: String,
    pub sick_note: bool,
    pub comment: Option<String>,
    pub created_by: Option<i64>,
    pub decided_by: Option<i64>,
    pub decided_at: Option<String>,
    pub decision_note: Option<String>,
    pub created_at: String,
    pub user_name: String,
}

impl Leave {
    pub fn span(&self) -> Result<Span, sqlx::Error> {
        Ok(Span { start: db_date(&self.start_date)?, end: db_date(&self.end_date)?, start_half: self.start_half, end_half: self.end_half })
    }

    pub fn is_sick(&self) -> bool {
        is_sick(&self.kind)
    }

    pub fn is_active(&self) -> bool {
        self.status == "beantragt" || self.status == "genehmigt"
    }
}

#[derive(Default)]
pub struct Filter<'a> {
    pub id: Option<i64>,
    pub user_id: Option<i64>,
    pub status: Option<&'a str>,
    /// requested or approved
    pub active: bool,
    pub kinds: &'a [&'static str],
    /// touches the period
    pub from: Option<String>,
    pub to: Option<String>,
}

impl Filter<'_> {
    pub fn in_year(mut self, y: i64) -> Self {
        self.from = Some(format!("{y}-01-01"));
        self.to = Some(format!("{y}-12-31"));
        self
    }
}

/// Requests and sick notes by start
pub async fn leaves(c: &mut SqliteConnection, f: Filter<'_>) -> Result<Vec<Leave>, sqlx::Error> {
    let mut q: QueryBuilder<Sqlite> = QueryBuilder::new(
        "SELECT r.id, r.user_id, r.start_date, r.end_date, r.start_half, r.end_half, r.status, r.kind, r.sick_note, r.comment, r.created_by, r.decided_by, r.decided_at, r.decision_note, r.created_at, u.name AS user_name \
         FROM leave_requests r JOIN users u ON u.id = r.user_id WHERE 1 = 1",
    );
    if let Some(id) = f.id {
        q.push(" AND r.id = ").push_bind(id);
    }
    if let Some(id) = f.user_id {
        q.push(" AND r.user_id = ").push_bind(id);
    }
    if let Some(s) = f.status {
        q.push(" AND r.status = ").push_bind(s.to_string());
    }
    if f.active {
        q.push(" AND r.status IN ('beantragt', 'genehmigt')");
    }
    if !f.kinds.is_empty() {
        q.push(" AND r.kind IN (SELECT value FROM json_each(").push_bind(json!(f.kinds).to_string()).push("))");
    }
    if let Some(to) = f.to {
        q.push(" AND r.start_date <= ").push_bind(to);
    }
    if let Some(from) = f.from {
        q.push(" AND r.end_date >= ").push_bind(from);
    }
    q.push(" ORDER BY r.start_date").build_query_as().fetch_all(c).await
}

/// Request with the leave days calculated
pub struct Listed {
    pub leave: Leave,
    pub days: f64,
    /// only time off for overtime: minutes taken off the overtime account (None = weekly hours missing)
    pub minutes: Option<i64>,
}

impl Listed {
    fn to_json(&self) -> Value {
        let l = &self.leave;
        json!({
            "id": l.id, "userId": l.user_id, "startDate": l.start_date, "endDate": l.end_date, "startHalf": l.start_half, "endHalf": l.end_half,
            "status": l.status, "kind": l.kind, "sickNote": l.sick_note, "comment": l.comment, "createdBy": l.created_by, "decidedBy": l.decided_by,
            "decidedAt": l.decided_at, "decisionNote": l.decision_note, "createdAt": l.created_at, "userName": l.user_name,
            "days": number(self.days), "minutes": self.minutes,
        })
    }
}

async fn list_requests(c: &mut SqliteConnection, f: Filter<'_>) -> Result<Vec<Listed>, sqlx::Error> {
    let excluded = non_request_days(c).await?;
    let rows = leaves(c, f).await?;
    let ids: Vec<i64> = rows.iter().map(|r| r.user_id).collect::<BTreeSet<_>>().into_iter().collect();
    let schedules = schedules_by_user(c, &ids).await?;
    rows.into_iter()
        .map(|leave| {
            let own = schedules.get(&leave.user_id).map_or(&[][..], |v| v);
            let span = leave.span()?;
            let minutes = if leave.kind == "overtime_off" { overtime_off_minutes(&span, &excluded, own) } else { None };
            Ok(Listed { days: leave_days(&span, &excluded, own), minutes, leave })
        })
        .collect()
}

async fn get_listed(c: &mut SqliteConnection, id: i64) -> Result<Listed, ApiError> {
    list_requests(c, Filter { id: Some(id), ..Default::default() }).await?.pop().ok_or_else(|| ApiError::new(404, "Antrag nicht gefunden"))
}

/// Request for the id in the path; what is not a number does not exist
async fn get_request(c: &mut SqliteConnection, id: &str) -> Result<Leave, ApiError> {
    let found = match id.parse() {
        Ok(id) => leaves(c, Filter { id: Some(id), ..Default::default() }).await?.pop(),
        Err(_) => None,
    };
    found.ok_or_else(|| ApiError::new(404, "Antrag nicht gefunden"))
}

// --- For other areas -----------------------------------------------------------------

/// Sick notes are health data: only head and board see „krank“ (all accounts, or editing the roster)
pub fn sees_sickness(u: &SessionUser) -> bool {
    u.can("vacation.viewAll") || u.can("roster.edit")
}

pub fn is_sick(kind: &str) -> bool {
    kind == "sick" || kind == "child_sick"
}

#[derive(Clone, Debug)]
pub struct Absence {
    pub user_id: i64,
    pub date: Date,
    /// feiertag, schliesszeit, krank, urlaub, urlaub_halb, beantragt, frei
    pub kind: &'static str,
    pub label: Option<String>,
}

/// Absences per person and day, by priority:
/// holiday > closure > sick > leave > half day of leave > requested > day off of part-time staff
pub async fn absences_for(c: &mut SqliteConnection, staff: &[i64], days: &[Date]) -> Result<Vec<Absence>, sqlx::Error> {
    let (Some(first), Some(last)) = (days.first(), days.last()) else { return Ok(vec![]) };
    let (from, to) = (first.to_string(), last.to_string());
    let holidays: HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT date, name FROM holidays WHERE date >= ? AND date <= ?")
            .bind(&from)
            .bind(&to)
            .fetch_all(&mut *c)
            .await?
            .into_iter()
            .collect();
    let closures: Vec<(String, String, String)> =
        sqlx::query_as("SELECT start_date, end_date, name FROM closures WHERE start_date <= ? AND end_date >= ?")
            .bind(&to)
            .bind(&from)
            .fetch_all(&mut *c)
            .await?;
    let mut leave: HashMap<i64, Vec<Leave>> = HashMap::new();
    for l in leaves(c, Filter { active: true, from: Some(from), to: Some(to), ..Default::default() }).await? {
        leave.entry(l.user_id).or_default().push(l);
    }
    let schedules = schedules_by_user(c, staff).await?;
    let mut out = Vec::new();
    for &user_id in staff {
        for &date in days {
            let day = date.to_string();
            let mut add = |kind, label| out.push(Absence { user_id, date, kind, label });
            if let Some(name) = holidays.get(&day) {
                add("feiertag", Some(name.clone()));
                continue;
            }
            if let Some(cl) = closures.iter().find(|cl| cl.0 <= day && cl.1 >= day) {
                add("schliesszeit", Some(cl.2.clone()));
                continue;
            }
            let mut covering = leave.get(&user_id).into_iter().flatten().filter(|l| l.start_date <= day && l.end_date >= day);
            let first = covering.clone().next();
            if let Some(s) = covering.find(|l| l.is_sick()) {
                add("krank", Some(if s.kind == "child_sick" { "Kind krank" } else { "Krank" }.into()));
            } else if let Some(l) = first {
                let kind = if l.status == "beantragt" {
                    "beantragt"
                } else if l.span()?.half(date) {
                    "urlaub_halb"
                } else {
                    "urlaub"
                };
                add(kind, (l.kind == "overtime_off").then(|| "Überstundenabbau".into()));
            } else if !weekdays_on(schedules.get(&user_id).map_or(&[][..], |v| v), date).contains(&iso_weekday(date)) {
                add("frei", None);
            }
        }
    }
    Ok(out)
}

#[derive(sqlx::FromRow, Clone)]
pub struct StaffGroup {
    pub user_id: i64,
    pub group_id: i64,
    /// `stamm` (home group) or `springer`
    pub kind: String,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
}

impl StaffGroup {
    fn to_json(&self, with_user: bool) -> Value {
        let mut v = json!({ "groupId": self.group_id, "kind": self.kind, "validFrom": self.valid_from, "validTo": self.valid_to });
        if with_user {
            v["userId"] = json!(self.user_id);
        }
        v
    }
}

/// Assignments of the team to groups (home group/Springer)
pub async fn staff_groups_of(c: &mut SqliteConnection, ids: &[i64]) -> Result<Vec<StaffGroup>, sqlx::Error> {
    sqlx::query_as("SELECT user_id, group_id, kind, valid_from, valid_to FROM staff_groups WHERE user_id IN (SELECT value FROM json_each(?)) ORDER BY user_id, group_id").bind(id_list(ids)).fetch_all(c).await
}

/// Share of the target time that remains on a day with this absence. Requested leave does not lower it yet.
fn target_factor(kind: &str) -> f64 {
    match kind {
        "krank" | "urlaub" | "feiertag" | "schliesszeit" | "frei" => 0.0,
        "urlaub_halb" => 0.5,
        _ => 1.0,
    }
}

/// Hours per person in a week, for those who edit the roster: target time without holidays, closures, days off, leave
/// and sickness, plus the logged working time. `absences`: those of the same people and days
pub async fn week_hours(c: &mut SqliteConnection, ids: &[i64], days: &[Date], absences: &[Absence]) -> Result<Vec<Value>, sqlx::Error> {
    let (Some(first), Some(last)) = (days.first(), days.last()) else { return Ok(vec![]) };
    let schedules = schedules_by_user(c, ids).await?;
    let excluded = non_request_days(c).await?;
    let logging = settings::get_in(c).await?["timeTrackingMode"] == "work_times";
    let mut worked: HashMap<i64, i64> = HashMap::new();
    if logging {
        let rows: Vec<(i64, String, String)> =
            sqlx::query_as("SELECT user_id, start, \"end\" FROM time_entries WHERE user_id IN (SELECT value FROM json_each(?)) AND date >= ? AND date <= ?")
                .bind(id_list(ids))
                .bind(first.to_string())
                .bind(last.to_string())
                .fetch_all(c)
                .await?;
        for (user, start, end) in rows {
            *worked.entry(user).or_default() += dates::to_minutes(&end) - dates::to_minutes(&start);
        }
    }
    let hours = |user_id: i64| {
        let own = schedules.get(&user_id).map_or(&[][..], |v| v);
        let target = days.iter().try_fold(0, |sum, day| {
            let factor = absences.iter().find(|a| a.user_id == user_id && a.date == *day).map_or(1.0, |a| target_factor(a.kind));
            // away all day: nothing to work, even without weekly hours
            if factor == 0.0 {
                return Some(sum);
            }
            Some(sum + js_round(target_minutes(own, *day, &excluded)? as f64 * factor) as i64)
        });
        json!({
            "userId": user_id, "weeklyMinutes": schedule_on(own, *first).and_then(|s| s.weekly_minutes), "targetMinutes": target,
            "workedMinutes": logging.then(|| worked.get(&user_id).copied().unwrap_or(0)),
        })
    };
    Ok(ids.iter().map(|id| hours(*id)).collect())
}

/// Title in the calendar; sick notes of others only for head and board as „krank“, otherwise „abwesend“
fn calendar_title(kind: &str, own: bool, name: &str, sees: bool) -> String {
    if is_sick(kind) && !own && !sees {
        return format!("Abwesend: {name}");
    }
    let (mine, other) = match kind {
        "overtime_off" => ("Mein Überstundenabbau", "Überstundenabbau"),
        "sick" => ("Krank", "Krank:"),
        "child_sick" => ("Kind krank", "Kind krank:"),
        _ => ("Mein Urlaub", "Urlaub"),
    };
    if own { mine.into() } else { format!("{other} {name}") }
}

/// Calendar source: holidays and closures for everyone; leave with the permission for the team calendar (approved for
/// everyone, requested only one's own, or all for those who decide)
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let mut c = db.acquire().await?;
    let mut out = Vec::new();
    for (date, name) in sqlx::query_as::<_, (String, String)>("SELECT date, name FROM holidays WHERE date >= ? AND date <= ?")
        .bind(from)
        .bind(to)
        .fetch_all(&mut *c)
        .await?
    {
        out.push(Item {
            id: format!("feiertag:{date}"),
            kind: "feiertag",
            title: name,
            start_date: date.clone(),
            end_date: date,
            all_day: true,
            ..Default::default()
        });
    }
    for (id, start_date, end_date, title) in sqlx::query_as::<_, (i64, String, String, String)>(
        "SELECT id, start_date, end_date, name FROM closures WHERE start_date <= ? AND end_date >= ?",
    )
    .bind(to)
    .bind(from)
    .fetch_all(&mut *c)
    .await?
    {
        out.push(Item {
            id: format!("schliesszeit:{id}"),
            kind: "schliesszeit",
            title,
            start_date,
            end_date,
            all_day: true,
            ..Default::default()
        });
    }
    if !user.can("vacation.calendar") {
        return Ok(out);
    }
    let rows = leaves(&mut c, Filter { active: true, from: Some(from.into()), to: Some(to.into()), ..Default::default() }).await?;
    let groups = staff_groups_of(&mut c, &rows.iter().map(|r| r.user_id).collect::<Vec<_>>()).await?;
    let (sees, decides) = (sees_sickness(user), user.can("vacation.decide"));
    for l in rows {
        let own = l.user_id == user.id;
        if l.status == "beantragt" && !own && !decides {
            continue;
        }
        out.push(Item {
            id: format!("urlaub:{}", l.id),
            kind: "urlaub",
            title: calendar_title(&l.kind, own, &l.user_name, sees),
            group_ids: groups.iter().filter(|g| g.user_id == l.user_id && g.kind == "stamm").map(|g| g.group_id).collect(),
            start_date: l.start_date,
            end_date: l.end_date,
            all_day: true,
            status: Some(l.status),
            ..Default::default()
        });
    }
    Ok(out)
}

// --- Public holidays -----------------------------------------------------------------

fn current_year() -> i64 {
    today().year().into()
}

async fn federal_state(db: &SqlitePool) -> Result<Option<String>, sqlx::Error> {
    Ok(settings::get(db).await?["federalState"].as_str().map(String::from))
}

/// Brings the public holidays of a year up to date (idempotent): adds missing ones (except those deleted on purpose),
/// removes `state` entries that no longer apply. The kita's own entries stay; one on a public holiday counts as such
/// from then on (its name stays). Without a federal state the `state` entries are removed.
async fn sync_state_holidays(tx: &mut SqliteConnection, year: i64, state: Option<&str>) -> Result<(), sqlx::Error> {
    let (from, to) = (format!("{year}-01-01"), format!("{year}-12-31"));
    let wanted: Vec<(String, &str)> = match (state, i16::try_from(year)) {
        (Some(s), Ok(y)) => crate::state_holidays::state_holidays(s, y).into_iter().map(|(d, n)| (d.to_string(), n)).collect(),
        _ => vec![],
    };
    let days = json!(wanted.iter().map(|w| &w.0).collect::<Vec<_>>()).to_string();
    sqlx::query("DELETE FROM holidays WHERE source = 'state' AND date >= ? AND date <= ? AND date NOT IN (SELECT value FROM json_each(?))")
        .bind(&from)
        .bind(&to)
        .bind(days)
        .execute(&mut *tx)
        .await?;
    let excluded: HashSet<String> = sqlx::query_scalar("SELECT date FROM holiday_exclusions WHERE date >= ? AND date <= ?")
        .bind(&from)
        .bind(&to)
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .collect();
    for (date, name) in wanted.iter().filter(|w| !excluded.contains(&w.0)) {
        sqlx::query("INSERT INTO holidays (date, name, source) VALUES (?, ?, 'state') ON CONFLICT (date) DO UPDATE SET source = 'state'")
            .bind(date)
            .bind(name)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

/// Brings this year and the next up to date (daily job)
pub async fn sync_upcoming_state_holidays(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let state = federal_state(db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    for y in [current_year(), current_year() + 1] {
        sync_state_holidays(&mut tx, y, state.as_deref()).await?;
    }
    tx.commit().await
}

/// Federal state changed: calculates anew from this year on. Past years stay, so that closed leave accounts don't
/// change. Deleted holidays of the old federal state (exclusions) lapse.
pub async fn federal_state_changed(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let state = federal_state(db).await?;
    let y = current_year();
    let from = format!("{y}-01-01");
    let mut tx = db.begin_with(IMMEDIATE).await?;
    sqlx::query("DELETE FROM holiday_exclusions WHERE date >= ?").bind(&from).execute(&mut *tx).await?;
    let mut years = BTreeSet::from([y, y + 1]);
    let dates: Vec<String> =
        sqlx::query_scalar("SELECT date FROM holidays WHERE source = 'state' AND date >= ?").bind(&from).fetch_all(&mut *tx).await?;
    years.extend(dates.iter().filter_map(|d| d.get(..4)?.parse::<i64>().ok()));
    for y in years {
        sync_state_holidays(&mut tx, y, state.as_deref()).await?;
    }
    tx.commit().await
}

async fn holidays_json(c: &mut SqliteConnection, year: Option<i64>) -> Result<Value, sqlx::Error> {
    let (from, to) = year.map_or((String::new(), "9999-12-31".into()), |y| (format!("{y}-01-01"), format!("{y}-12-31")));
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT date, name, source FROM holidays WHERE date >= ? AND date <= ? ORDER BY date")
            .bind(from)
            .bind(to)
            .fetch_all(c)
            .await?;
    Ok(rows.into_iter().map(|(d, n, s)| json!({ "date": d, "name": n, "source": s })).collect())
}

/// GET /api/vacation/holidays
pub async fn list_holidays(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_user(&state, &db, &headers).await?;
    let y = Params(&q).opt_int("year", 2000, 2100)?;
    // planning ahead: later years are brought up to date when first asked for (the job does this one and the next)
    if let Some(y) = y.filter(|y| *y > current_year() + 1) {
        let region = federal_state(&db).await?;
        let mut tx = db.begin_with(IMMEDIATE).await?;
        sync_state_holidays(&mut tx, y, region.as_deref()).await?;
        tx.commit().await?;
    }
    let mut c = db.acquire().await?;
    Ok(Json(holidays_json(&mut c, y).await?))
}

/// POST /api/vacation/holidays/restore – deleted public holidays of a year come back
pub async fn restore_holidays(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let m = validate::object(body)?;
    // "2027" as a text counts, too
    let y = m
        .get("year")
        .and_then(validate::coerce_json)
        .ok_or_else(|| invalid("year", "Zahl erwartet"))
        .and_then(|n| validate::whole("year", n, 2000, 2100))?;
    let Some(region) = federal_state(&db).await? else {
        return Err(ApiError::new(
            400,
            "Bitte zuerst das Bundesland der Kita wählen (Organisation → Urlaub & Schließzeiten, bei den Feiertagen).",
        ));
    };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    sqlx::query("DELETE FROM holiday_exclusions WHERE date >= ? AND date <= ?")
        .bind(format!("{y}-01-01"))
        .bind(format!("{y}-12-31"))
        .execute(&mut *tx)
        .await?;
    sync_state_holidays(&mut tx, y, Some(&region)).await?;
    let out = holidays_json(&mut tx, Some(y)).await?;
    tx.commit().await?;
    audit::write(
        &db,
        Some((me.id, &me.name)),
        "vacation.holidays_restored",
        "holiday",
        None,
        &format!("Gesetzliche Feiertage {y} wiederhergestellt"),
    )
    .await?;
    Ok(Json(out))
}

/// PUT /api/vacation/holidays/{date} – adds or renames; lifts an exclusion of the day
pub async fn put_holiday(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(date): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let date = validate::iso_date("date", &date)?.to_string();
    let m = validate::object(body)?;
    let name = Obj(&m).text("name", 1, 100, "Name fehlt")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    sqlx::query("DELETE FROM holiday_exclusions WHERE date = ?").bind(&date).execute(&mut *tx).await?;
    let source: String = sqlx::query_scalar(
        "INSERT INTO holidays (date, name) VALUES (?, ?) ON CONFLICT (date) DO UPDATE SET name = excluded.name RETURNING source",
    )
    .bind(&date)
    .bind(&name)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({ "date": date, "name": name, "source": source })))
}

/// DELETE /api/vacation/holidays/{date} – a public one is excluded, so that it does not come back
pub async fn delete_holiday(State(state): State<AppState>, headers: HeaderMap, Path(date): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let date = validate::iso_date("date", &date)?.to_string();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let source: Option<String> =
        sqlx::query_scalar("DELETE FROM holidays WHERE date = ? RETURNING source").bind(&date).fetch_optional(&mut *tx).await?;
    let Some(source) = source else { return Err(ApiError::new(404, "Feiertag nicht gefunden")) };
    if source == "state" {
        sqlx::query("INSERT INTO holiday_exclusions (date) VALUES (?) ON CONFLICT DO NOTHING").bind(&date).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Closures ------------------------------------------------------------------------

type Closure = (i64, String, String, String);

/// Days for full time (Mon–Fri); the personal account uses one's own working days
fn closure_json(c: &Closure, holidays: &HashSet<Date>) -> Result<Value, sqlx::Error> {
    let days = leave_days(&Span::full(db_date(&c.1)?, db_date(&c.2)?), holidays, &[]);
    Ok(json!({ "id": c.0, "startDate": c.1, "endDate": c.2, "name": c.3, "days": number(days) }))
}

/// GET /api/vacation/closures
pub async fn list_closures(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_user(&state, &db, &headers).await?;
    let y = Params(&q).opt_int("year", 2000, 2100)?;
    let (from, to) = y.map_or((String::new(), "9999-12-31".into()), |y| (format!("{y}-01-01"), format!("{y}-12-31")));
    let mut c = db.acquire().await?;
    let holidays = holiday_set(&mut c).await?;
    let rows: Vec<Closure> =
        sqlx::query_as("SELECT id, start_date, end_date, name FROM closures WHERE start_date <= ? AND end_date >= ? ORDER BY start_date")
            .bind(to)
            .bind(from)
            .fetch_all(&mut *c)
            .await?;
    Ok(Json(rows.iter().map(|r| closure_json(r, &holidays)).collect::<Result<_, _>>()?))
}

/// Start and end, end not before the start
fn date_range(o: &Obj) -> Result<(Date, Date), ApiError> {
    let (start, end) = (o.date("startDate")?, o.date("endDate")?);
    if end < start {
        return Err(invalid("endDate", "Ende liegt vor Beginn"));
    }
    // every balance and calendar walks the days of a range
    if (end - start).get_days() > 366 {
        return Err(invalid("endDate", "Höchstens ein Jahr am Stück"));
    }
    let today = crate::dates::today();
    if start.year() < today.year() - 5 || end.year() > today.year() + 5 {
        return Err(invalid("startDate", "Das Datum liegt zu weit entfernt"));
    }
    Ok((start, end))
}

/// POST /api/vacation/closures – compulsory leave for all staff
pub async fn create_closure(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.text("name", 1, 120, "Name fehlt")?;
    let (start, end) = date_range(&o)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let overlap: Option<i64> = sqlx::query_scalar("SELECT id FROM closures WHERE start_date <= ? AND end_date >= ? LIMIT 1")
        .bind(end.to_string())
        .bind(start.to_string())
        .fetch_optional(&mut *tx)
        .await?;
    if overlap.is_some() {
        return Err(ApiError::new(409, "Überschneidet sich mit einer bestehenden Schließzeit"));
    }
    let row: Closure =
        sqlx::query_as("INSERT INTO closures (start_date, end_date, name) VALUES (?, ?, ?) RETURNING id, start_date, end_date, name")
            .bind(start.to_string())
            .bind(end.to_string())
            .bind(name)
            .fetch_one(&mut *tx)
            .await?;
    let out = closure_json(&row, &holiday_set(&mut tx).await?)?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// DELETE /api/vacation/closures/{id}
pub async fn delete_closure(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let res = sqlx::query("DELETE FROM closures WHERE id = ?").bind(id.parse::<i64>().ok()).execute(&db).await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(404, "Schließzeit nicht gefunden"));
    }
    Ok(StatusCode::NO_CONTENT)
}

// --- Leave account -------------------------------------------------------------------

/// Leave account of a person in a year; always calculated, never stored
async fn balance(c: &mut SqliteConnection, user_id: i64, y: i64) -> Result<Map<String, Value>, sqlx::Error> {
    let ent: Option<(f64, f64)> = sqlx::query_as("SELECT days, carried_over FROM vacation_entitlements WHERE user_id = ? AND year = ?")
        .bind(user_id)
        .bind(y)
        .fetch_optional(&mut *c)
        .await?;
    let schedules = schedules_of(c, user_id).await?;
    let excluded = non_request_days(c).await?;
    let holidays = holiday_set(c).await?;
    let mine = leaves(c, Filter { user_id: Some(user_id), active: true, ..Default::default() }.in_year(y)).await?;
    // sick during leave with a certificate (§ 9 BUrlG): these days don't count as leave, not even in closures
    let mut sick: HashSet<Date> = HashSet::new();
    for l in mine.iter().filter(|l| l.kind == "sick" && l.sick_note && l.status == "genehmigt") {
        let s = l.span()?;
        sick.extend(each_day(s.start, s.end));
    }
    let excluded_sick: HashSet<Date> = excluded.union(&sick).copied().collect();
    let holidays_sick: HashSet<Date> = holidays.union(&sick).copied().collect();
    let in_year = |span: &Span, without: &HashSet<Date>| {
        leave_days_by_year(span, without, &schedules).into_iter().find(|(k, _)| i64::from(*k) == y).map_or(0.0, |(_, n)| n)
    };
    let (mut taken, mut pending, mut sick_credit, mut closure_days) = (0.0, 0.0, 0.0, 0.0);
    for l in mine.iter().filter(|l| l.kind == "vacation") {
        let span = l.span()?;
        let days = in_year(&span, &excluded_sick);
        if l.status == "genehmigt" {
            taken += days;
            sick_credit += in_year(&span, &excluded) - days;
        } else {
            pending += days;
        }
    }
    // compulsory leave: one's own working days in closures of the year (without holidays)
    let closures: Vec<(String, String)> =
        sqlx::query_as("SELECT start_date, end_date FROM closures WHERE start_date <= ? AND end_date >= ?")
            .bind(format!("{y}-12-31"))
            .bind(format!("{y}-01-01"))
            .fetch_all(&mut *c)
            .await?;
    for (start, end) in closures {
        let span = Span::full(db_date(&start)?, db_date(&end)?);
        let days = in_year(&span, &holidays_sick);
        closure_days += days;
        sick_credit += in_year(&span, &holidays) - days;
    }
    let (entitlement, carried_over) = ent.unwrap_or_default();
    let total = entitlement + carried_over;
    let remaining = total - closure_days - taken;
    let v = json!({
        "userId": user_id, "year": y, "entitlementSet": ent.is_some(), "entitlement": number(entitlement), "carriedOver": number(carried_over),
        "total": number(total), "closureDays": number(closure_days), "taken": number(taken), "pending": number(pending),
        "sickCredit": number(sick_credit), "remaining": number(remaining), "available": number(remaining - pending),
    });
    Ok(v.as_object().expect("object").clone())
}

/// GET /api/vacation/balance
pub async fn get_balance(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let p = Params(&q);
    let y = p.opt_int("year", 2000, 2100)?.unwrap_or_else(current_year);
    let user_id = p.opt_id("userId")?.unwrap_or(me.id);
    if user_id != me.id && !me.can("vacation.viewAll") {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut c = db.acquire().await?;
    Ok(Json(Value::Object(balance(&mut c, user_id, y).await?)))
}

/// GET /api/vacation/entitlements – all staff with their account, also without an entitlement
pub async fn list_entitlements(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let y = Params(&q).opt_int("year", 2000, 2100)?.ok_or_else(|| invalid("year", "Zahl erwartet"))?;
    let mut c = db.acquire().await?;
    let mut out = Vec::new();
    for (id, name) in active_staff(&mut c).await? {
        // the name first, as the first column of the CSV export
        let mut b = serde_json::Map::from_iter([("userName".to_string(), json!(name))]);
        b.extend(balance(&mut c, id, y).await?);
        out.push(Value::Object(b));
    }
    Ok(Json(Value::Array(out)))
}

/// PUT /api/vacation/entitlements/{userId}/{year}
pub async fn put_entitlement(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user_id, year)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let user_id = validate::path_int("userId", &user_id)?;
    let y = validate::whole("year", validate::path_int("year", &year)? as f64, 2000, 2100)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let days = o.opt_num("days", 0.0, 366.0)?.ok_or_else(|| invalid("days", "Zahl erwartet"))?;
    let carried_over = o.opt_num("carriedOver", 0.0, 366.0)?.unwrap_or(0.0);
    let mut c = db.acquire().await?;
    let name: Option<String> = sqlx::query_scalar("SELECT name FROM users WHERE id = ?").bind(user_id).fetch_optional(&mut *c).await?;
    let Some(name) = name else {
        return Err(ApiError::new(404, "Nutzer nicht gefunden"));
    };
    let before: Option<(f64, f64)> = sqlx::query_as("SELECT days, carried_over FROM vacation_entitlements WHERE user_id = ? AND year = ?")
        .bind(user_id)
        .bind(y)
        .fetch_optional(&mut *c)
        .await?;
    sqlx::query("INSERT INTO vacation_entitlements (user_id, year, days, carried_over) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, year) DO UPDATE SET days = excluded.days, carried_over = excluded.carried_over")
        .bind(user_id)
        .bind(y)
        .bind(days)
        .bind(carried_over)
        .execute(&mut *c)
        .await?;
    // Whoever manages leave can also set their own entitlement: the log shows it, to them and to the others who manage
    if before != Some((days, carried_over)) {
        let text = |(d, c): (f64, f64)| format!("{d} Tage, {c} Übertrag");
        let summary = format!(
            "Urlaubsanspruch {y} von {name}{}: {} (vorher: {})",
            if user_id == me.id { " (eigener Anspruch)" } else { "" },
            text((days, carried_over)),
            before.map_or("nichts eingetragen".into(), text),
        );
        audit::write(&mut *c, Some((me.id, &me.name)), "vacation.entitlement_set", "user", Some(user_id.to_string()), &summary).await?;
    }
    Ok(Json(Value::Object(balance(&mut c, user_id, y).await?)))
}

// --- Requests ------------------------------------------------------------------------

/// GET /api/vacation/requests – staff only see their own, those with `vacation.viewAll` all
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let p = Params(&q);
    let year = p.opt_int("year", 2000, 2100)?;
    let user_id = p.opt_id("userId")?;
    let status = p.opt_enum("status", &["beantragt", "genehmigt", "abgelehnt", "storniert"])?;
    let mut f = Filter { user_id: if me.can("vacation.viewAll") { user_id } else { Some(me.id) }, status, ..Default::default() };
    if let Some(y) = year {
        f = f.in_year(y);
    }
    let mut c = db.acquire().await?;
    Ok(Json(list_requests(&mut c, f).await?.iter().map(Listed::to_json).collect()))
}

/// POST /api/vacation/requests – leave or time off for overtime, for oneself or (who decides) for others
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let start_half = o.opt_bool("startHalf")?.unwrap_or(false);
    let end_half = o.opt_bool("endHalf")?.unwrap_or(false);
    let comment = validate::empty_to_null(o.opt_text_required("comment", 0, 1000, "")?);
    let requested = o.opt_id("userId")?;
    let approve = o.opt_bool("approve")?.unwrap_or(false);
    let kind = o.opt_enum("kind", &["vacation", "overtime_off"], false)?.flatten().unwrap_or_else(|| "vacation".into());
    let (start, end) = date_range(&o)?;
    let target = requested.unwrap_or(me.id);
    let on_behalf = target != me.id;

    if on_behalf && !me.can("vacation.decide") {
        return Err(ApiError::new(403, "Keine Berechtigung, Urlaub für andere einzutragen"));
    }
    if !on_behalf && !me.can("vacation.request") {
        return Err(ApiError::new(403, "Nur Mitarbeiter können Urlaub beantragen"));
    }
    let tracking = crate::work_time::Tracking::load(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if !is_active_staff(&mut tx, target).await? {
        return Err(if on_behalf {
            ApiError::new(400, "Nutzer ist kein aktiver Mitarbeiter")
        } else {
            ApiError::new(403, "Nur Mitarbeiter können Urlaub beantragen")
        });
    }
    if approve && !on_behalf {
        return Err(ApiError::new(403, "Eigene Anträge können nicht selbst genehmigt werden"));
    }
    let span = Span { start, end, start_half, end_half: start != end && end_half };
    let excluded = non_request_days(&mut tx).await?;
    let schedules = schedules_of(&mut tx, target).await?;
    if leave_days(&span, &excluded, &schedules) == 0.0 {
        return Err(ApiError::new(400, "Im Zeitraum liegen keine Arbeitstage – nur freie Tage, Feiertage oder Schließzeit"));
    }
    if kind == "overtime_off" {
        if tracking.mode == "off" {
            return Err(ApiError::new(400, "Die Kita führt kein Überstundenkonto – Überstundenabbau ist nicht möglich."));
        }
        if overtime_off_minutes(&span, &excluded, &schedules).is_none() {
            return Err(ApiError::new(
                400,
                "Für Überstundenabbau fehlt die Wochenarbeitszeit. Sie wird unter Organisation → Urlaub & Schließzeiten bei den Arbeitstagen eingetragen.",
            ));
        }
    }
    let (start, end) = (start.to_string(), end.to_string());
    let overlap: Option<i64> = sqlx::query_scalar("SELECT id FROM leave_requests WHERE user_id = ? AND status IN ('beantragt', 'genehmigt') AND start_date <= ? AND end_date >= ? LIMIT 1").bind(target).bind(&end).bind(&start).fetch_optional(&mut *tx).await?;
    if overlap.is_some() {
        return Err(ApiError::new(409, "Überschneidet sich mit einem bestehenden Antrag"));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO leave_requests (user_id, start_date, end_date, start_half, end_half, comment, kind, created_by, status, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id")
        .bind(target)
        .bind(&start)
        .bind(&end)
        .bind(span.start_half)
        .bind(span.end_half)
        .bind(comment)
        .bind(kind)
        .bind(on_behalf.then_some(me.id))
        .bind(if approve { "genehmigt" } else { "beantragt" })
        .bind(approve.then_some(me.id))
        .bind(approve.then(crate::iso_now))
        .fetch_one(&mut *tx)
        .await?;
    let created = get_listed(&mut tx, id).await?;
    tx.commit().await?;
    if on_behalf {
        notify::entered_on_behalf(&state, &db, &created, approve, &me.name).await?;
    } else {
        notify::new_request(&state, &db, &created).await?;
    }
    Ok((StatusCode::CREATED, Json(created.to_json())).into_response())
}

/// GET /api/vacation/requests/{id}/overlaps – hint before deciding: who has requested or approved leave or time off
/// for overtime in the same period (sick notes are left out)
pub async fn overlaps(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.decide").await?;
    let mut c = db.acquire().await?;
    let req = get_request(&mut c, &id).await?;
    let mut rows = leaves(
        &mut c,
        Filter {
            active: true,
            kinds: &["vacation", "overtime_off"],
            from: Some(req.start_date),
            to: Some(req.end_date),
            ..Default::default()
        },
    )
    .await?;
    rows.retain(|r| r.user_id != req.user_id);
    rows.sort_by(|a, b| (&a.start_date, &a.user_name).cmp(&(&b.start_date, &b.user_name)));
    let with = |status: &str| -> Value {
        rows.iter()
            .filter(|r| r.status == status)
            .map(|r| json!({ "id": r.id, "userName": r.user_name, "startDate": r.start_date, "endDate": r.end_date, "startHalf": r.start_half, "endHalf": r.end_half, "kind": r.kind, "status": r.status }))
            .collect()
    };
    Ok(Json(json!({ "pending": with("beantragt"), "approved": with("genehmigt") })))
}

/// „(01.03.2027 – 05.03.2027)“ for the log
pub fn german_range(start: &str, end: &str) -> Result<String, sqlx::Error> {
    Ok(format!("{} – {}", german(db_date(start)?), german(db_date(end)?)))
}

/// POST /api/vacation/requests/{id}/decide
pub async fn decide(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "vacation.decide").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let decision = o
        .opt_enum("decision", &["genehmigt", "abgelehnt"], false)?
        .flatten()
        .ok_or_else(|| invalid("decision", "Erwartet: genehmigt, abgelehnt"))?;
    let note = validate::empty_to_null(o.opt_text_required("note", 0, 1000, "")?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let req = get_request(&mut tx, &id).await?;
    if req.user_id == me.id {
        return Err(ApiError::new(403, "Eigene Anträge können nicht selbst entschieden werden"));
    }
    if req.status != "beantragt" {
        return Err(ApiError::new(409, format!("Antrag ist bereits {}", req.status)));
    }
    sqlx::query("UPDATE leave_requests SET status = ?, decision_note = ?, decided_by = ?, decided_at = ? WHERE id = ?")
        .bind(&decision)
        .bind(note)
        .bind(me.id)
        .bind(crate::iso_now())
        .bind(req.id)
        .execute(&mut *tx)
        .await?;
    let updated = get_listed(&mut tx, req.id).await?;
    tx.commit().await?;
    notify::decision(&state, &db, &updated, &decision, &me.name).await?;
    let l = &updated.leave;
    let summary = format!("Urlaub {} {decision} ({})", l.user_name, german_range(&l.start_date, &l.end_date)?);
    audit::write(&db, Some((me.id, &me.name)), &format!("vacation.{decision}"), "leave_request", Some(req.id.to_string()), &summary)
        .await?;
    Ok(Json(updated.to_json()))
}

/// POST /api/vacation/requests/{id}/cancel – cancels, or takes back a sick note
pub async fn cancel(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let req = get_request(&mut tx, &id).await?;
    let (own, sick, decides) = (req.user_id == me.id, req.is_sick(), me.can("vacation.decide"));
    if !own && !(if sick { sees_sickness(&me) } else { decides }) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    if !req.is_active() {
        return Err(ApiError::new(409, format!("Antrag ist bereits {}", req.status)));
    }
    let now = today().to_string();
    // taking back one's own sick note (e.g. reported by mistake): only while it does not begin before today
    if own && sick && !sees_sickness(&me) && req.start_date < now {
        return Err(ApiError::new(409, "Eine laufende Krankmeldung kannst du verkürzen, aber nicht löschen."));
    }
    // staff can only cancel approved leave that has not begun yet
    if own && !sick && !decides && req.status == "genehmigt" && req.start_date <= now {
        return Err(ApiError::new(409, "Begonnenen Urlaub kann nur stornieren, wer über Urlaub entscheidet"));
    }
    sqlx::query("UPDATE leave_requests SET status = 'storniert' WHERE id = ?").bind(req.id).execute(&mut *tx).await?;
    let updated = get_listed(&mut tx, req.id).await?;
    tx.commit().await?;
    notify::cancelled(&state, &db, &updated, &me).await?;
    let l = &updated.leave;
    let (action, what, done) =
        if sick { ("sick.withdrawn", "Krankmeldung", "zurückgezogen") } else { ("vacation.cancelled", "Urlaub", "storniert") };
    let summary = format!("{what} {} {done} ({})", l.user_name, german_range(&l.start_date, &l.end_date)?);
    audit::write(&db, Some((me.id, &me.name)), action, "leave_request", Some(req.id.to_string()), &summary).await?;
    Ok(Json(updated.to_json()))
}

/// GET /api/vacation/calendar – team calendar: who is away when (without comments)
pub async fn team_calendar(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "vacation.calendar").await?;
    let p = Params(&q);
    let (from, to) = (p.date("from")?.to_string(), p.date("to")?.to_string());
    let sees = sees_sickness(&me);
    let mut c = db.acquire().await?;
    let rows = list_requests(&mut c, Filter { active: true, from: Some(from), to: Some(to), ..Default::default() }).await?;
    Ok(Json(
        rows.iter()
            .map(|r| {
                let l = &r.leave;
                // sick notes of others: only „abwesend“ for colleagues
                let kind = if l.is_sick() && !sees && l.user_id != me.id { "absent" } else { &l.kind };
                json!({
                    "id": l.id, "kind": kind, "userId": l.user_id, "userName": l.user_name, "startDate": l.start_date, "endDate": l.end_date,
                    "startHalf": l.start_half, "endHalf": l.end_half, "status": l.status, "days": number(r.days),
                })
            })
            .collect(),
    ))
}

// --- Team, groups, working days ------------------------------------------------------

/// GET /api/vacation/staff
pub async fn staff(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    // the same permissions as for sick notes: seeing all accounts or editing the roster
    if !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut c = db.acquire().await?;
    let staff = active_staff(&mut c).await?;
    let ids: Vec<i64> = staff.iter().map(|s| s.0).collect();
    let schedules = schedules_by_user(&mut c, &ids).await?;
    let groups = staff_groups_of(&mut c, &ids).await?;
    Ok(Json(
        staff
            .iter()
            .map(|(id, name)| {
                let own: Value = groups.iter().filter(|g| g.user_id == *id).map(|g| g.to_json(false)).collect();
                json!({ "id": id, "name": name, "schedules": schedules_json(schedules.get(id).map_or(&[][..], |v| v)), "groups": own })
            })
            .collect(),
    ))
}

/// Home group from an import, only for people without any group
pub async fn assign_home_group(c: &mut SqliteConnection, user_id: i64, group_id: i64) -> Result<bool, sqlx::Error> {
    let done = sqlx::query(
        "INSERT INTO staff_groups (user_id, group_id, kind) SELECT ?1, ?2, 'stamm'
         WHERE NOT EXISTS (SELECT 1 FROM staff_groups WHERE user_id = ?1)",
    )
    .bind(user_id)
    .bind(group_id)
    .execute(c)
    .await?;
    Ok(done.rows_affected() > 0)
}

fn staff_groups_json(g: &[StaffGroup]) -> Json<Value> {
    Json(g.iter().map(|g| g.to_json(true)).collect())
}

/// PUT /api/vacation/staff/{userId}/groups/{groupId} – assigns or changes home group or Springer
pub async fn put_staff_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user_id, group_id)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "groups.manage").await?;
    let (user_id, group_id) = (validate::path_int("userId", &user_id)?, validate::path_int("groupId", &group_id)?);
    let m = validate::object(body)?;
    let o = Obj(&m);
    let kind = o.opt_enum("kind", &["stamm", "springer"], false)?.flatten().unwrap_or_else(|| "stamm".into());
    let day = |k| o.opt_nullable_date(k).map(|d| d.flatten().map(|d| d.to_string()));
    let (valid_from, valid_to) = (day("validFrom")?, day("validTo")?);
    let mut c = db.acquire().await?;
    if !is_active_staff(&mut c, user_id).await? {
        return Err(ApiError::new(404, "Mitarbeiter nicht gefunden"));
    }
    crate::organisation::require_active_group(&mut c, group_id).await?;
    sqlx::query("INSERT INTO staff_groups (user_id, group_id, kind, valid_from, valid_to) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id, group_id) DO UPDATE SET kind = excluded.kind, valid_from = excluded.valid_from, valid_to = excluded.valid_to")
        .bind(user_id)
        .bind(group_id)
        .bind(kind)
        .bind(valid_from)
        .bind(valid_to)
        .execute(&mut *c)
        .await?;
    Ok(staff_groups_json(&staff_groups_of(&mut c, &[user_id]).await?))
}

/// DELETE /api/vacation/staff/{userId}/groups/{groupId}
pub async fn delete_staff_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user_id, group_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "groups.manage").await?;
    let (user_id, group_id) = (validate::path_int("userId", &user_id)?, validate::path_int("groupId", &group_id)?);
    let mut c = db.acquire().await?;
    let res =
        sqlx::query("DELETE FROM staff_groups WHERE user_id = ? AND group_id = ?").bind(user_id).bind(group_id).execute(&mut *c).await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(404, "Zuordnung nicht gefunden"));
    }
    Ok(staff_groups_json(&staff_groups_of(&mut c, &[user_id]).await?))
}

/// GET /api/vacation/schedules/{userId}
pub async fn get_schedules(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(user_id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let user_id = validate::path_int("userId", &user_id)?;
    if user_id != me.id && !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut c = db.acquire().await?;
    Ok(Json(schedules_json(&schedules_of(&mut c, user_id).await?)))
}

/// Working days 1 (Mon) to 7 (Sun), sorted and without duplicates
pub fn weekdays(o: &Obj) -> Result<Vec<i64>, ApiError> {
    let Some(Value::Array(list)) = o.get("weekdays") else { return Err(invalid("weekdays", "Liste erwartet")) };
    if list.is_empty() {
        return Err(invalid("weekdays", "Mindestens ein Arbeitstag"));
    }
    let days: BTreeSet<i64> = list
        .iter()
        .enumerate()
        .map(|(i, v)| {
            v.as_f64()
                .ok_or_else(|| invalid(&format!("weekdays.{i}"), "Zahl erwartet"))
                .and_then(|n| validate::whole(&format!("weekdays.{i}"), n, 1, 7))
        })
        .collect::<Result<_, _>>()?;
    Ok(days.into_iter().collect())
}

/// Working days and weekly hours from a day on; replaces what is stored for this day
pub async fn set_schedule(
    c: &mut SqliteConnection,
    user_id: i64,
    valid_from: Date,
    weekdays: &[i64],
    weekly_hours: Option<f64>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO work_schedules (user_id, valid_from, weekdays, weekly_minutes) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id, valid_from) DO UPDATE SET weekdays = ?3, weekly_minutes = ?4",
    )
    .bind(user_id)
    .bind(valid_from.to_string())
    .bind(weekdays.iter().map(i64::to_string).collect::<Vec<_>>().join(","))
    .bind(weekly_hours.map(|h| (h * 60.0 + 0.5).floor() as i64))
    .execute(c)
    .await?;
    Ok(())
}

/// PUT /api/vacation/schedules/{userId}/{validFrom} – `weeklyHours`: missing = unchanged, null = remove
pub async fn put_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user_id, valid_from)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let user_id = validate::path_int("userId", &user_id)?;
    let valid_from = validate::iso_date("validFrom", &valid_from)?.to_string();
    let m = validate::object(body)?;
    let o = Obj(&m);
    let weekdays = weekdays(&o)?.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let minutes: Option<Option<i64>> = match o.get("weeklyHours") {
        Some(Value::Null) => Some(None),
        _ => o.opt_num("weeklyHours", 0.5, 60.0)?.map(|h| Some((h * 60.0 + 0.5).floor() as i64)),
    };
    let mut c = db.acquire().await?;
    if !is_active_staff(&mut c, user_id).await? {
        return Err(ApiError::new(404, "Mitarbeiter nicht gefunden"));
    }
    sqlx::query("INSERT INTO work_schedules (user_id, valid_from, weekdays, weekly_minutes) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (user_id, valid_from) DO UPDATE SET weekdays = ?3, weekly_minutes = CASE WHEN ?5 THEN ?4 ELSE weekly_minutes END")
        .bind(user_id)
        .bind(valid_from)
        .bind(weekdays)
        .bind(minutes.flatten())
        .bind(minutes.is_some())
        .execute(&mut *c)
        .await?;
    Ok(Json(schedules_json(&schedules_of(&mut c, user_id).await?)))
}

/// DELETE /api/vacation/schedules/{userId}/{validFrom}
pub async fn delete_schedule(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((user_id, valid_from)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "vacation.manage").await?;
    let user_id = validate::path_int("userId", &user_id)?;
    let valid_from = validate::iso_date("validFrom", &valid_from)?.to_string();
    let mut c = db.acquire().await?;
    let res = sqlx::query("DELETE FROM work_schedules WHERE user_id = ? AND valid_from = ?")
        .bind(user_id)
        .bind(valid_from)
        .execute(&mut *c)
        .await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(404, "Eintrag nicht gefunden"));
    }
    Ok(Json(schedules_json(&schedules_of(&mut c, user_id).await?)))
}
