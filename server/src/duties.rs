//! Family duties: kita year, slots from series, hour accounts, distribution in turn, calendar, hints, search, reminders
//! and the weekly overview. The routes are in `duty_routes.rs`.
//!
//! Hours are counted per family. Everyone with `duties.view` sees all slots and which family signed up; accounts of
//! other families only with `duties.manage`.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};

use jiff::civil::Date;
use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::attention::{self, Action};
use crate::auth::{SessionUser, load_user, users_who_can};
use crate::calendar::{Item, Ref};
use crate::dates::{add_days, german, iso_weekday, monday_of, today};
use crate::families::{Family, family_ids_of_user, family_list};
use crate::notifications::{NotifyInput, notify, remind_once};
use crate::numbers::{self, js_round};
use crate::search::{Doc, Hit};
use crate::subjects::{self, Resolved};
use crate::vacation::{IMMEDIATE, db_date, id_list, non_request_days};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, settings};

// --- Kita year ------------------------------------------------------------------------------------

/// Year in which the kita year of `date` starts, e.g. 2026 for 2026/27
pub fn kita_year_of(date: Date, start_month: i8) -> i64 {
    i64::from(date.year()) - i64::from(date.month() < start_month)
}

pub struct KitaYear {
    pub year: i64,
    pub from: Date,
    /// inclusive
    pub to: Date,
    pub label: String,
}

impl KitaYear {
    pub fn new(year: i64, start_month: i8) -> Result<Self, sqlx::Error> {
        let first = |y: i64| {
            let y = i16::try_from(y).map_err(|e| sqlx::Error::Decode(e.into()))?;
            Date::new(y, start_month, 1).map_err(|e| sqlx::Error::Decode(e.into()))
        };
        let label = if start_month == 1 { year.to_string() } else { format!("{year}/{:02}", (year + 1) % 100) };
        Ok(Self { year, from: first(year)?, to: add_days(first(year + 1)?, -1), label })
    }

    pub fn to_json(&self) -> Value {
        json!({ "year": self.year, "from": self.from.to_string(), "to": self.to.to_string(), "label": self.label })
    }
}

/// What the settings say about duties
pub struct Rules {
    pub hours_per_year: f64,
    pub start_month: i8,
}

impl Rules {
    pub async fn load(c: &mut SqliteConnection) -> Result<Self, sqlx::Error> {
        let s = settings::get_in(c).await?;
        let start_month = s["kitaYearStartMonth"].as_i64().and_then(|m| i8::try_from(m).ok()).unwrap_or(8);
        Ok(Self { hours_per_year: s["dutyHoursPerYear"].as_f64().unwrap_or_default(), start_month })
    }

    pub fn current_year(&self) -> i64 {
        kita_year_of(today(), self.start_month)
    }
}

// --- Slots ----------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct Slot {
    pub id: i64,
    pub subject_id: Option<i64>,
    pub date: String,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    /// credited per family
    pub minutes: i64,
    pub capacity: i64,
    pub note: Option<String>,
    pub series_id: Option<i64>,
    pub needed_at: Option<String>,
    pub needed_by: Option<i64>,
    pub type_id: i64,
    pub type_name: String,
    shows_in_roster: bool,
    pub counts_hours: bool,
    pub group_id: Option<i64>,
    group_name: Option<String>,
    group_color: Option<String>,
    #[sqlx(skip)]
    pub assignments: Vec<Assignment>,
}

#[derive(sqlx::FromRow, Clone)]
pub struct Assignment {
    pub id: i64,
    slot_id: i64,
    pub family_id: i64,
    pub family_name: String,
    pub user_id: Option<i64>,
    pub user_name: Option<String>,
    /// `geplant` (counts as done once the day has passed) or `ausgefallen`
    pub status: String,
    /// instead of the minutes of the slot
    pub minutes: Option<i64>,
    assigned_by: Option<i64>,
    pub offered_at: Option<String>,
    pub confirmed_at: Option<String>,
}

impl Assignment {
    pub fn planned(&self) -> bool {
        self.status == "geplant"
    }
}

impl Slot {
    /// explicitly asked for by the kita (help in the duty roster)
    pub fn needed(&self) -> bool {
        self.needed_at.is_some()
    }

    pub fn active(&self) -> i64 {
        self.assignments.iter().filter(|a| a.planned()).count() as i64
    }

    pub fn free(&self) -> i64 {
        (self.capacity - self.active()).max(0)
    }

    pub fn has_family(&self, family_id: i64) -> bool {
        self.assignments.iter().any(|a| a.family_id == family_id)
    }

    pub fn label(&self) -> Result<String, sqlx::Error> {
        let time = self.start_time.as_ref().map(|t| format!(", {t} Uhr")).unwrap_or_default();
        Ok(format!("{} am {}{time}", self.type_name, german(db_date(&self.date)?)))
    }

    pub fn link(&self) -> String {
        format!("/dienste?dienst={}", self.id)
    }

    /// For someone who belongs to the families `mine`
    pub fn to_json(&self, mine: &[i64], day: &str) -> Value {
        let own: Vec<i64> = self.assignments.iter().filter(|a| mine.contains(&a.family_id)).map(|a| a.id).collect();
        let assignments: Vec<Value> = self
            .assignments
            .iter()
            .map(|a| {
                json!({
                    "id": a.id, "familyId": a.family_id, "familyName": a.family_name, "userId": a.user_id, "userName": a.user_name,
                    "status": a.status, "minutes": a.minutes, "offered": a.offered_at.is_some(), "assignedBy": a.assigned_by,
                    "confirmed": a.confirmed_at.is_some(),
                })
            })
            .collect();
        json!({
            "id": self.id, "subjectId": self.subject_id, "date": self.date, "startTime": self.start_time, "endTime": self.end_time,
            "minutes": self.minutes, "capacity": self.capacity, "note": self.note, "seriesId": self.series_id,
            "type": { "id": self.type_id, "name": self.type_name, "showsInRoster": self.shows_in_roster, "countsHours": self.counts_hours },
            "needed": self.needed(),
            "group": self.group_id.map(|id| json!({ "id": id, "name": self.group_name, "color": self.group_color })),
            "assignments": assignments, "mine": own,
            "canSignUp": self.date.as_str() >= day && self.free() > 0 && mine.iter().any(|f| !self.has_family(*f)),
        })
    }
}

/// Which slots to load; missing values do not restrict
#[derive(Default)]
pub struct Filter<'a> {
    pub from: Option<Date>,
    /// inclusive
    pub to: Option<Date>,
    pub ids: Option<&'a [i64]>,
    pub type_id: Option<i64>,
}

/// Slots by day, time and kind, with their group and who signed up
pub async fn slots(c: &mut SqliteConnection, f: Filter<'_>) -> Result<Vec<Slot>, sqlx::Error> {
    let mut rows: Vec<Slot> = sqlx::query_as(
        "SELECT s.id, s.subject_id, s.date, s.start_time, s.end_time, s.minutes, s.capacity, s.note, s.series_id, s.needed_at, s.needed_by,
           t.id AS type_id, t.name AS type_name, t.shows_in_roster, t.counts_hours, g.id AS group_id, g.name AS group_name, g.color AS group_color
         FROM duty_slots s JOIN duty_types t ON t.id = s.type_id LEFT JOIN groups g ON g.id = s.group_id
         WHERE (?1 IS NULL OR s.date >= ?1) AND (?2 IS NULL OR s.date <= ?2) AND (?3 IS NULL OR s.id IN (SELECT value FROM json_each(?3)))
           AND (?4 IS NULL OR s.type_id = ?4) ORDER BY s.date, s.start_time, t.name, s.id",
    )
    .bind(f.from.map(|d| d.to_string()))
    .bind(f.to.map(|d| d.to_string()))
    .bind(f.ids.map(id_list))
    .bind(f.type_id)
    .fetch_all(&mut *c)
    .await?;
    let assignments: Vec<Assignment> = sqlx::query_as(
        "SELECT a.id, a.slot_id, a.family_id, f.name AS family_name, a.user_id, u.name AS user_name, a.status, a.minutes, a.assigned_by,
           a.offered_at, a.confirmed_at
         FROM duty_assignments a JOIN families f ON f.id = a.family_id LEFT JOIN users u ON u.id = a.user_id
         WHERE a.slot_id IN (SELECT value FROM json_each(?)) ORDER BY a.id",
    )
    .bind(id_list(&rows.iter().map(|s| s.id).collect::<Vec<_>>()))
    .fetch_all(c)
    .await?;
    let at: HashMap<i64, usize> = rows.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
    for a in assignments {
        rows[at[&a.slot_id]].assignments.push(a);
    }
    Ok(rows)
}

pub async fn slots_between(c: &mut SqliteConnection, from: Date, to: Date) -> Result<Vec<Slot>, sqlx::Error> {
    slots(c, Filter { from: Some(from), to: Some(to), ..Default::default() }).await
}

pub async fn slot(c: &mut SqliteConnection, id: i64) -> Result<Slot, ApiError> {
    let found = slots(c, Filter { ids: Some(&[id]), ..Default::default() }).await?.pop();
    found.ok_or_else(|| ApiError::new(404, "Dienst nicht gefunden"))
}

// --- Series ---------------------------------------------------------------------------------------

/// How far ahead series create slots
const SERIES_HORIZON_DAYS: i32 = 180;

#[derive(sqlx::FromRow)]
pub struct Series {
    pub id: i64,
    type_id: i64,
    /// 1 = Monday … 7 = Sunday
    weekday: i64,
    /// every n weeks
    interval_weeks: i64,
    start_time: Option<String>,
    end_time: Option<String>,
    minutes: i64,
    capacity: i64,
    group_id: Option<i64>,
    valid_from: String,
    /// inclusive
    valid_to: Option<String>,
    /// no slots on public holidays and closing days
    skip_closed: bool,
    note: Option<String>,
    created_at: String,
}

impl Series {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "typeId": self.type_id, "weekday": self.weekday, "intervalWeeks": self.interval_weeks,
            "startTime": self.start_time, "endTime": self.end_time, "minutes": self.minutes, "capacity": self.capacity,
            "groupId": self.group_id, "validFrom": self.valid_from, "validTo": self.valid_to, "skipClosed": self.skip_closed,
            "note": self.note, "createdAt": self.created_at,
        })
    }

    /// All days of the rhythm up to `until`. It always counts from the start of the series, so "every two weeks" stays
    /// on the same weeks whatever is left out.
    fn days(&self, until: Date) -> Result<Vec<Date>, sqlx::Error> {
        let start = db_date(&self.valid_from)?;
        let end = self.valid_to.as_deref().map(db_date).transpose()?.map_or(until, |to| to.min(until));
        let first = add_days(start, (self.weekday as i32 - i32::from(iso_weekday(start)) + 7) % 7);
        let step = 7 * (self.interval_weeks.max(1) as i32);
        Ok((0..).map(|i| add_days(first, step * i)).take_while(|d| *d <= end).collect())
    }
}

/// Creates the missing slots of a series from a day on; returns how many
pub async fn generate_slots(c: &mut SqliteConnection, s: &Series, from: Date) -> Result<i64, sqlx::Error> {
    let closed = if s.skip_closed { non_request_days(c).await? } else { HashSet::new() };
    let mut created = 0;
    for day in s.days(add_days(today(), SERIES_HORIZON_DAYS))? {
        if day < from || closed.contains(&day) {
            continue;
        }
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM duty_slots WHERE series_id = ? AND date = ?)")
            .bind(s.id)
            .bind(day.to_string())
            .fetch_one(&mut *c)
            .await?;
        if exists {
            continue;
        }
        let subject = subjects::create(&mut *c, "duty_slot").await?;
        sqlx::query(
            "INSERT INTO duty_slots (subject_id, type_id, series_id, date, start_time, end_time, minutes, capacity, group_id, note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(subject)
        .bind(s.type_id)
        .bind(s.id)
        .bind(day.to_string())
        .bind(&s.start_time)
        .bind(&s.end_time)
        .bind(s.minutes)
        .bind(s.capacity)
        .bind(s.group_id)
        .bind(&s.note)
        .execute(&mut *c)
        .await?;
        created += 1;
    }
    Ok(created)
}

/// Removes coming slots of a series nobody signed up for (when it changes or ends)
pub async fn drop_free_slots(c: &mut SqliteConnection, series_id: i64) -> Result<u64, sqlx::Error> {
    let done = sqlx::query(
        "DELETE FROM duty_slots WHERE series_id = ? AND date >= ? AND NOT EXISTS (SELECT 1 FROM duty_assignments a WHERE a.slot_id = duty_slots.id)",
    )
    .bind(series_id)
    .bind(today().to_string())
    .execute(c)
    .await?;
    Ok(done.rows_affected())
}

pub async fn series(c: &mut SqliteConnection, id: i64) -> Result<Option<Series>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM duty_series WHERE id = ?").bind(id).fetch_optional(c).await
}

/// Daily: extends all series up to the horizon, each after its last slot. What is missing before that was deleted or
/// moved by someone and does not come back.
pub async fn extend_all_series(db: &SqlitePool) -> Result<i64, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let now = today();
    let rows: Vec<Series> = sqlx::query_as("SELECT * FROM duty_series WHERE valid_to IS NULL OR valid_to >= ? ORDER BY id")
        .bind(now.to_string())
        .fetch_all(&mut *tx)
        .await?;
    let mut created = 0;
    for s in rows {
        let taken: Vec<String> = sqlx::query_scalar("SELECT date FROM duty_slots WHERE series_id = ? AND date >= ?")
            .bind(s.id)
            .bind(now.to_string())
            .fetch_all(&mut *tx)
            .await?;
        let last = s.days(add_days(now, SERIES_HORIZON_DAYS))?.into_iter().rfind(|d| taken.contains(&d.to_string()));
        created += generate_slots(&mut tx, &s, last.map_or(now, |d| add_days(d, 1))).await?;
    }
    tx.commit().await?;
    Ok(created)
}

// --- Hour accounts --------------------------------------------------------------------------------

/// Hour account of a family for one kita year, in minutes
#[derive(Clone)]
pub struct Account {
    pub family_id: i64,
    pub family_name: String,
    pub active: bool,
    /// 0: exempt
    pub target: i64,
    target_overridden: bool,
    /// past duties that were not cancelled
    pub done: i64,
    /// duties still to come
    pub planned: i64,
    pub corrections: i64,
    /// has someone who could do a duty
    has_members: bool,
}

impl Account {
    pub fn credited(&self) -> i64 {
        self.done + self.corrections
    }

    /// what is left after done and planned duties
    pub fn open(&self) -> i64 {
        (self.target - self.credited() - self.planned).max(0)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "familyId": self.family_id, "familyName": self.family_name, "active": self.active, "target": self.target,
            "targetOverridden": self.target_overridden, "done": self.done, "planned": self.planned, "corrections": self.corrections,
            "credited": self.credited(), "open": self.open(),
        })
    }
}

/// Accounts of all families, or of some, by name. A duty counts as done from the day after.
pub async fn accounts(c: &mut SqliteConnection, year: i64, families: Option<&[i64]>, now: Date) -> Result<Vec<Account>, sqlx::Error> {
    let rules = Rules::load(c).await?;
    let range = KitaYear::new(year, rules.start_month)?;
    let (from, to, day) = (range.from.to_string(), range.to.to_string(), now.to_string());
    let list = family_list(c, families).await?;
    let targets: HashMap<i64, f64> = sqlx::query_as::<_, (i64, f64)>("SELECT family_id, hours FROM duty_obligations WHERE kita_year = ?")
        .bind(year)
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .collect();
    let duties: Vec<(i64, bool, i64)> = sqlx::query_as(
        "SELECT a.family_id, s.date < ?3, sum(coalesce(a.minutes, s.minutes)) FROM duty_assignments a
         JOIN duty_slots s ON s.id = a.slot_id JOIN duty_types t ON t.id = s.type_id
         WHERE a.status = 'geplant' AND t.counts_hours = 1 AND s.date >= ?1 AND s.date <= ?2 GROUP BY 1, 2",
    )
    .bind(&from)
    .bind(&to)
    .bind(&day)
    .fetch_all(&mut *c)
    .await?;
    let corrections: HashMap<i64, i64> =
        sqlx::query_as::<_, (i64, i64)>("SELECT family_id, sum(minutes) FROM duty_hours WHERE date >= ? AND date <= ? GROUP BY family_id")
            .bind(&from)
            .bind(&to)
            .fetch_all(c)
            .await?
            .into_iter()
            .collect();
    let minutes = |family: i64, past: bool| duties.iter().find(|d| d.0 == family && d.1 == past).map_or(0, |d| d.2);
    Ok(list
        .into_iter()
        .map(|f| {
            let own = targets.get(&f.id);
            Account {
                target: js_round(own.unwrap_or(&rules.hours_per_year) * 60.0) as i64,
                target_overridden: own.is_some(),
                done: minutes(f.id, true),
                planned: minutes(f.id, false),
                corrections: corrections.get(&f.id).copied().unwrap_or(0),
                active: f.active_on(&day),
                has_members: !f.members.is_empty(),
                family_id: f.id,
                family_name: f.name,
            }
        })
        .collect())
}

pub async fn account(c: &mut SqliteConnection, year: i64, family_id: i64) -> Result<Account, ApiError> {
    accounts(c, year, Some(&[family_id]), today()).await?.pop().ok_or_else(|| ApiError::new(404, "Familie nicht gefunden"))
}

// --- Distribution in turn ---------------------------------------------------------------------------

pub struct Proposal {
    pub slot_id: i64,
    date: String,
    pub label: String,
    pub family_id: i64,
    family_name: String,
}

impl Proposal {
    pub fn to_json(&self) -> Value {
        json!({ "slotId": self.slot_id, "date": self.date, "label": self.label, "familyId": self.family_id, "familyName": self.family_name })
    }
}

/// Distributes free places: each goes to the active family with the smallest share of its target (done and planned),
/// never twice on one day. Exempt families (target 0) get nothing.
pub async fn propose(
    c: &mut SqliteConnection,
    from: Date,
    to: Date,
    type_id: Option<i64>,
    now: Date,
) -> Result<Vec<Proposal>, sqlx::Error> {
    // busy on a day also counts slots that are full or of another kind
    let all = slots_between(c, from.max(now), to).await?;
    let start_month = Rules::load(c).await?.start_month;
    let mut busy: HashSet<(i64, String)> = HashSet::new();
    for s in &all {
        busy.extend(s.assignments.iter().filter(|a| a.planned()).map(|a| (a.family_id, s.date.clone())));
    }
    let mut years: HashMap<i64, Vec<Account>> = HashMap::new();
    let mut out = Vec::new();
    for s in all.iter().filter(|s| type_id.is_none_or(|t| s.type_id == t) && s.free() > 0) {
        let year = kita_year_of(db_date(&s.date)?, start_month);
        if let Entry::Vacant(e) = years.entry(year) {
            let mut list = accounts(c, year, None, now).await?;
            list.retain(|a| a.active && a.target > 0 && a.has_members);
            e.insert(list);
        }
        let Some(candidates) = years.get_mut(&year) else { continue };
        for _ in 0..s.free() {
            let share = |a: &Account| (a.credited() + a.planned) as f64 / a.target as f64;
            let next = candidates
                .iter_mut()
                .filter(|a| !busy.contains(&(a.family_id, s.date.clone())))
                .min_by(|a, b| share(a).total_cmp(&share(b)).then(a.family_id.cmp(&b.family_id)));
            let Some(a) = next else { break };
            a.planned += s.minutes;
            busy.insert((a.family_id, s.date.clone()));
            out.push(Proposal {
                slot_id: s.id,
                date: s.date.clone(),
                label: s.label()?,
                family_id: a.family_id,
                family_name: a.family_name.clone(),
            });
        }
    }
    Ok(out)
}

// --- Notifications ----------------------------------------------------------------------------------

pub fn member_ids(f: &Family) -> Vec<i64> {
    f.members.iter().map(|m| m.id).collect()
}

/// To all these people except whoever caused it
pub fn message(user_ids: Vec<i64>, except: i64, kind: &str, title: String, body: Option<String>, slot: &Slot) -> NotifyInput {
    NotifyInput {
        user_ids: user_ids.into_iter().filter(|u| *u != except).collect(),
        category: "dienste".into(),
        kind: kind.into(),
        title,
        body,
        link: Some(slot.link()),
        subject_id: slot.subject_id,
        ..Default::default()
    }
}

// --- Help in the duty roster ------------------------------------------------------------------------------

/// A slot as the duty roster shows it. `state`: `eingetragen` (not asked for), `angefragt` (needed, but places are free
/// or not everyone confirmed), `bestaetigt`
fn helper_json(s: &Slot) -> Value {
    let people: Vec<&Assignment> = s.assignments.iter().filter(|a| a.planned()).collect();
    let confirmed = !people.is_empty() && s.free() == 0 && people.iter().all(|a| a.confirmed_at.is_some());
    let state = match (s.needed(), confirmed) {
        (false, _) => "eingetragen",
        (true, true) => "bestaetigt",
        (true, false) => "angefragt",
    };
    json!({
        "slotId": s.id, "date": s.date, "startTime": s.start_time, "endTime": s.end_time, "typeName": s.type_name, "groupId": s.group_id,
        "capacity": s.capacity, "needed": s.needed(), "state": state,
        "people": people.iter().map(|a| json!({
            "name": a.user_name.as_ref().unwrap_or(&a.family_name), "confirmed": a.confirmed_at.is_some(),
        })).collect::<Vec<_>>(),
    })
}

/// Help by families in these days, of the kinds that show in the roster
pub async fn roster_helpers(c: &mut SqliteConnection, from: Date, to: Date) -> Result<Vec<Value>, sqlx::Error> {
    Ok(slots_between(c, from, to).await?.iter().filter(|s| s.shows_in_roster).map(helper_json).collect())
}

/// Marks help as needed or takes that back. Needed: families that signed up are asked to confirm, and if places are
/// free, all other active families are asked for help. Taken back: confirmations are cleared and those who signed up
/// are told.
pub async fn set_slot_needed(state: &AppState, db: &SqlitePool, id: i64, needed: bool, me: &SessionUser) -> Result<Value, ApiError> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let s = slot(&mut tx, id).await?;
    if !s.shows_in_roster {
        return Err(ApiError::new(400, "Nur Aushilfen im Dienstplan können angefragt werden"));
    }
    if s.needed() == needed {
        return Ok(helper_json(&s));
    }
    let day = db_date(&s.date)?;
    if needed && day < today() {
        return Err(ApiError::new(400, "Dieser Dienst liegt in der Vergangenheit"));
    }
    sqlx::query("UPDATE duty_slots SET needed_at = ?, needed_by = ? WHERE id = ?")
        .bind(needed.then(crate::iso_now))
        .bind(needed.then_some(me.id))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if !needed {
        sqlx::query("UPDATE duty_assignments SET confirmed_at = NULL WHERE slot_id = ?").bind(id).execute(&mut *tx).await?;
    }
    let families = family_list(&mut tx, None).await?;
    let members = |family: i64| families.iter().find(|f| f.id == family).map(member_ids).unwrap_or_default();
    let label = s.label()?;
    let mut messages = Vec::new();
    for a in s.assignments.iter().filter(|a| a.planned()) {
        let (kind, title, body) = if needed {
            let body = format!("Die Kita braucht eure Aushilfe wirklich ({}). Bitte kurz bestätigen.", me.name);
            ("duty.needed", format!("Bitte bestätigen: {label}"), body)
        } else {
            let body = format!("{}: Die Aushilfe wird doch nicht gebraucht.", me.name);
            ("duty.notNeeded", format!("Nicht mehr benötigt: {label}"), body)
        };
        messages.push(message(members(a.family_id), me.id, kind, title, Some(body), &s));
    }
    if needed && s.free() > 0 {
        let year = kita_year_of(day, Rules::load(&mut tx).await?.start_month);
        let others = accounts(&mut tx, year, None, today()).await?;
        let ids = others.iter().filter(|a| a.active && !s.has_family(a.family_id)).flat_map(|a| members(a.family_id)).collect();
        let group = s.group_name.as_ref().map(|g| format!("Gruppe {g}"));
        messages.push(message(ids, me.id, "duty.helpWanted", format!("Aushilfe gesucht: {label}"), group, &s));
    }
    let after = slot(&mut tx, id).await?;
    tx.commit().await?;
    for m in &messages {
        notify(state, db, m).await?;
    }
    Ok(helper_json(&after))
}

// --- Calendar, hints, comments ------------------------------------------------------------------------

/// Calendar: one's own duties, all slots with `duties.manage`
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    if !user.can("duties.view") {
        return Ok(vec![]);
    }
    let manage = user.can("duties.manage");
    let mut c = db.acquire().await?;
    let mine = family_ids_of_user(&mut c, user.id).await?;
    let rows = slots_between(&mut c, db_date(from)?, db_date(to)?).await?;
    Ok(rows
        .into_iter()
        .filter(|s| manage || s.assignments.iter().any(|a| a.planned() && mine.contains(&a.family_id)))
        .map(|s| Item {
            id: format!("duty:{}", s.id),
            kind: "elterndienst",
            title: if manage { format!("{} ({}/{})", s.type_name, s.active(), s.capacity) } else { s.type_name.clone() },
            start_date: s.date.clone(),
            end_date: s.date.clone(),
            all_day: s.start_time.is_none(),
            status: (manage && s.free() > 0).then(|| "offen".into()),
            group_ids: s.group_id.into_iter().collect(),
            source: Some(Ref { kind: "duty_slot", id: s.id }),
            start_time: Some(s.start_time),
            end_time: Some(s.end_time),
            location: Some(None),
            ..Default::default()
        })
        .collect())
}

/// Hint: the kita needs help the own family signed up for and has not confirmed yet
pub async fn attention(db: &SqlitePool, user: &SessionUser) -> Result<Vec<attention::Item>, sqlx::Error> {
    if !user.can("duties.view") {
        return Ok(vec![]);
    }
    let mut c = db.acquire().await?;
    let mine = family_ids_of_user(&mut c, user.id).await?;
    if mine.is_empty() {
        return Ok(vec![]);
    }
    let mut out = Vec::new();
    for s in slots_between(&mut c, today(), add_days(today(), 365)).await?.iter().filter(|s| s.needed()) {
        for a in s.assignments.iter().filter(|a| a.planned() && a.confirmed_at.is_none() && mine.contains(&a.family_id)) {
            let family = (mine.len() > 1).then(|| a.family_name.clone());
            out.push(attention::Item {
                id: format!("duty.needed:{}", a.id),
                source: "duties",
                tone: "warning",
                title: "Die Kita braucht eure Aushilfe".into(),
                text: Some([Some(s.label()?), s.group_name.clone(), family].into_iter().flatten().collect::<Vec<_>>().join(" · ")),
                link: Some(s.link()),
                action: Some(Action { label: "Ich komme – bestätigen".into(), path: format!("/duties/assignments/{}/confirm", a.id) }),
                due: Some(s.date.clone()),
            });
        }
    }
    Ok(out)
}

/// Subject type `duty_slot`: comments, watching and attachments
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    if !user.can("duties.view") {
        return Ok(None);
    }
    let mut c = db.acquire().await?;
    let id: Option<i64> =
        sqlx::query_scalar("SELECT id FROM duty_slots WHERE subject_id = ?").bind(subject_id).fetch_optional(&mut *c).await?;
    let Some(id) = id else { return Ok(None) };
    let found = slots(&mut c, Filter { ids: Some(&[id]), ..Default::default() }).await?.pop();
    found.map(|s| Ok(Resolved { title: s.label()?, link: s.link(), can_comment: true })).transpose()
}

// --- Background jobs ----------------------------------------------------------------------------------

/// Reminder on the day before to everyone in the families that signed up. Returns how many were sent.
pub async fn send_reminders(state: &AppState, db: &SqlitePool, now: Date) -> Result<i64, ApiError> {
    let tomorrow = add_days(now, 1);
    let mut c = db.acquire().await?;
    let mut wanted = Vec::new();
    for s in slots_between(&mut c, tomorrow, tomorrow).await? {
        let Some(subject) = s.subject_id else { continue };
        for a in s.assignments.iter().filter(|a| a.planned()) {
            for f in family_list(&mut c, Some(&[a.family_id])).await? {
                for m in &f.members {
                    let who = a.user_name.as_ref().filter(|_| a.user_id != Some(m.id)).map(|n| format!(" (macht {n})")).unwrap_or_default();
                    let note = s.note.as_ref().filter(|n| !n.is_empty()).map(|n| format!(" · {n}")).unwrap_or_default();
                    let n = NotifyInput {
                        category: "dienste".into(),
                        kind: "duty.reminder".into(),
                        title: format!("Erinnerung: {} morgen", s.type_name),
                        body: Some(format!("{}{who}{note}", s.label()?)),
                        link: Some(s.link()),
                        ..Default::default()
                    };
                    wanted.push((subject, m.id, n));
                }
            }
        }
    }
    drop(c);
    let day = tomorrow.to_string();
    let mut sent = 0;
    for (subject, user_id, n) in wanted {
        if load_user(db, user_id).await?.is_some_and(|u| u.can("duties.view")) {
            sent += i64::from(remind_once(state, db, (subject, user_id, "duty.tomorrow", &day), n).await?);
        }
    }
    Ok(sent)
}

/// Remembers for which week (Monday) the overview was sent
const OPEN_WEEK_KEY: &str = "duties.open_week_reported";
/// from this time on Mondays
const OPEN_WEEK_TIME: &str = "07:00";
const WEEKDAYS: [&str; 7] = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

fn weekday(d: Date) -> &'static str {
    WEEKDAYS[(iso_weekday(d) - 1) as usize]
}

/// Overview of free places from today until Sunday, once a week: on Mondays from 07:00, or with the first run after
/// that. Goes to webhooks (`duty.open_week`) and to everyone with `duties.manage`, without names of families. Nothing
/// free: nothing is sent, but the week counts as done. Returns (slots, places) unless it was not yet or no longer due.
pub async fn report_open(state: &AppState, db: &SqlitePool, date: Date, time: &str) -> Result<Option<(i64, i64)>, ApiError> {
    let week = monday_of(date);
    if date == week && time < OPEN_WEEK_TIME {
        return Ok(None);
    }
    let to = add_days(week, 6);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let done: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?").bind(OPEN_WEEK_KEY).fetch_optional(&mut *tx).await?;
    if done.is_some_and(|d| d >= week.to_string()) {
        return Ok(None);
    }
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(OPEN_WEEK_KEY)
        .bind(week.to_string())
        .execute(&mut *tx)
        .await?;
    let mut open = slots_between(&mut tx, date, to).await?;
    tx.commit().await?;
    open.retain(|s| s.free() > 0);
    if open.is_empty() {
        return Ok(Some((0, 0)));
    }
    let (count, seats) = (open.len() as i64, open.iter().map(Slot::free).sum::<i64>());
    let title = format!(
        "{count} {} mit {seats} {}",
        if count == 1 { "Dienst" } else { "Dienste" },
        if seats == 1 { "freiem Platz" } else { "freien Plätzen" }
    );
    let summary =
        Summary { title: Some(title.clone()), date: Some(date.to_string()), end_date: Some(to.to_string()), path: Some("/dienste".into()) };
    let data =
        json!({ "weekStart": week.to_string(), "from": date.to_string(), "to": to.to_string(), "openSlots": count, "openSeats": seats });
    emit_event(state, db, "duty.open_week", data, summary, None).await?;
    let mut lines = Vec::new();
    for s in &open {
        let d = db_date(&s.date)?;
        let time = s.start_time.as_ref().map(|t| format!(" {t}")).unwrap_or_default();
        lines.push(format!("{} {} · {}{time} ({} frei)", weekday(d), d.strftime("%d.%m."), s.type_name, s.free()));
    }
    let n = NotifyInput {
        user_ids: users_who_can(db, "duties.manage").await?,
        category: "dienste".into(),
        kind: "duty.open_week".into(),
        title: format!("Diese Woche noch offen: {title}"),
        body: Some(lines.join("\n")),
        link: Some("/dienste".into()),
        ..Default::default()
    };
    notify(state, db, &n).await?;
    Ok(Some((count, seats)))
}

// --- Credit for help with tasks (used by `tasks.rs`) ----------------------------------------------------

#[derive(sqlx::FromRow)]
pub struct Correction {
    pub id: i64,
    family_id: i64,
    pub date: String,
    pub minutes: i64,
    pub note: String,
    task_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
}

impl Correction {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "familyId": self.family_id, "date": self.date, "minutes": self.minutes, "note": self.note,
            "taskId": self.task_id, "createdBy": self.created_by, "createdAt": self.created_at,
        })
    }
}

pub struct NewCorrection<'a> {
    pub family_id: i64,
    pub task_id: Option<i64>,
    pub date: Date,
    pub minutes: i64,
    pub note: &'a str,
    pub created_by: i64,
}

pub async fn add_correction(c: &mut SqliteConnection, v: NewCorrection<'_>) -> Result<Correction, sqlx::Error> {
    sqlx::query_as("INSERT INTO duty_hours (family_id, task_id, date, minutes, note, created_by) VALUES (?, ?, ?, ?, ?, ?) RETURNING *")
        .bind(v.family_id)
        .bind(v.task_id)
        .bind(v.date.to_string())
        .bind(v.minutes)
        .bind(v.note)
        .bind(v.created_by)
        .fetch_one(c)
        .await
}

/// What was credited for a task, newest first
pub async fn credits_for_task(c: &mut SqliteConnection, task_id: i64) -> Result<Vec<Correction>, sqlx::Error> {
    sqlx::query_as("SELECT * FROM duty_hours WHERE task_id = ? ORDER BY id DESC").bind(task_id).fetch_all(c).await
}

/// Minutes as hours in German, e.g. 90 → "1,5"
pub fn hours(minutes: i64) -> String {
    numbers::german(minutes as f64 / 60.0)
}

// --- Search -------------------------------------------------------------------------------------------

/// Search index of slots: kind, group, note and the families that signed up
pub async fn slot_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows = slots(&mut *db.acquire().await?, Filter::default()).await?;
    Ok(rows
        .into_iter()
        .map(|s| {
            let families = s.assignments.iter().filter(|a| a.planned()).map(|a| Some(a.family_name.clone()));
            Doc { id: s.id, text: [s.group_name.clone(), s.note.clone()].into_iter().chain(families).collect(), title: s.type_name }
        })
        .collect())
}

/// Search: coming duties, next one first
pub async fn slot_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("duties.view") || ids.is_empty() {
        return Ok(vec![]);
    }
    let ids: Vec<i64> = ids.iter().copied().collect();
    let filter = Filter { from: Some(today()), ids: Some(&ids), ..Default::default() };
    let mut out = Vec::new();
    for s in slots(&mut *db.acquire().await?, filter).await? {
        let d = db_date(&s.date)?;
        let time = s.start_time.as_ref().map(|t| format!(", {t}")).unwrap_or_default();
        let free = if s.free() > 0 { format!("{} frei", s.free()) } else { "besetzt".into() };
        let parts = [Some(format!("{} {}{time}", weekday(d), german(d))), s.group_name.clone(), Some(free)];
        let subtitle = Some(parts.into_iter().flatten().collect::<Vec<_>>().join(" · "));
        out.push(Hit { id: s.id, subtitle, link: s.link(), title: s.type_name });
    }
    Ok(out)
}

/// Search: hour account of a family in the current kita year, only with `duties.manage` like the page
pub async fn account_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("duties.manage") || ids.is_empty() {
        return Ok(vec![]);
    }
    let ids: Vec<i64> = ids.iter().copied().collect();
    let mut c = db.acquire().await?;
    let rules = Rules::load(&mut c).await?;
    let year = KitaYear::new(rules.current_year(), rules.start_month)?;
    // one decimal
    let short = |minutes: i64| numbers::german(js_round(minutes as f64 / 6.0) / 10.0);
    Ok(accounts(&mut c, year.year, Some(&ids), today())
        .await?
        .into_iter()
        .map(|a| {
            let open = if a.open() > 0 { format!(" · {} offen", short(a.open())) } else { String::new() };
            let former = if a.active { "" } else { " · ehemalig" };
            Hit {
                id: a.family_id,
                subtitle: Some(format!("{}: {} von {} Std.{open}{former}", year.label, short(a.credited()), short(a.target))),
                link: format!("/dienste/konten?familie={}", a.family_id),
                title: a.family_name,
            }
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> Date {
        s.parse().unwrap()
    }

    /// Families 1 to 4; 3 without anyone to do a duty. Duty type 1 counts, type 2 does not.
    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        for sql in [
            "INSERT INTO users (id, email, name, password_hash) VALUES (1, 'a@x.example', 'A', ''), (2, 'b@x.example', 'B', ''), (4, 'd@x.example', 'D', '')",
            "INSERT INTO families (id, name) VALUES (1, 'Eins'), (2, 'Zwei'), (3, 'Drei'), (4, 'Vier')",
            "INSERT INTO family_members (family_id, user_id) VALUES (1, 1), (2, 2), (4, 4)",
            "INSERT INTO children (id, first_name, last_name) VALUES (1, 'K1', 'X'), (2, 'K2', 'X'), (3, 'K3', 'X'), (4, 'K4', 'X')",
            "INSERT INTO family_children (family_id, child_id) VALUES (1, 1), (2, 2), (3, 3), (4, 4)",
            "INSERT INTO duty_types (id, name, counts_hours) VALUES (1, 'Putzen', 1), (2, 'Kuchen', 0)",
        ] {
            sqlx::query(sql).execute(&db).await.unwrap();
        }
        db
    }

    async fn run(c: &mut SqliteConnection, sql: &'static str) {
        sqlx::query(sql).execute(c).await.unwrap();
    }

    async fn dates(c: &mut SqliteConnection) -> Vec<String> {
        sqlx::query_scalar("SELECT date FROM duty_slots ORDER BY date").fetch_all(c).await.unwrap()
    }

    #[test]
    fn kita_years() {
        assert_eq!((kita_year_of(day("2026-07-31"), 8), kita_year_of(day("2026-08-01"), 8)), (2025, 2026));
        let y = KitaYear::new(2026, 8).unwrap();
        assert_eq!((y.from, y.to, y.label.as_str()), (day("2026-08-01"), day("2027-07-31"), "2026/27"));
        let y = KitaYear::new(2026, 1).unwrap();
        assert_eq!((y.from, y.to, y.label.as_str()), (day("2026-01-01"), day("2026-12-31"), "2026"));
        assert_eq!(KitaYear::new(2099, 8).unwrap().label, "2099/00");
        // a leap day at the end
        assert_eq!(KitaYear::new(2027, 3).unwrap().to, day("2028-02-29"));
        assert!(KitaYear::new(300_000, 8).is_err());
    }

    #[tokio::test]
    async fn hour_accounts() {
        let db = db().await;
        let mut c = db.acquire().await.unwrap();
        for sql in [
            "INSERT INTO app_settings (key, value) VALUES ('dutyHoursPerYear', '12.51'), ('kitaYearStartMonth', '8')",
            // the last day of the year before, first day, yesterday, today, last day, first day of the next year
            "INSERT INTO duty_slots (id, type_id, date, minutes, capacity) VALUES (1, 1, '2026-07-31', 1000, 9), (2, 1, '2026-08-01', 60, 9),
              (3, 1, '2026-12-09', 90, 9), (4, 1, '2026-12-10', 30, 9), (5, 1, '2027-07-31', 15, 9), (6, 1, '2027-08-01', 1000, 9), (7, 2, '2026-12-09', 500, 9)",
            "INSERT INTO duty_assignments (slot_id, family_id) SELECT id, 1 FROM duty_slots",
            // cancelled, other time than the slot, nothing credited
            "INSERT INTO duty_assignments (slot_id, family_id, status, minutes) VALUES (2, 2, 'ausgefallen', NULL), (3, 2, 'geplant', 45), (4, 2, 'geplant', 0)",
            "INSERT INTO duty_hours (family_id, date, minutes, note) VALUES (1, '2026-07-31', 999, 'x'), (1, '2026-08-01', 20, 'x'), (1, '2027-07-31', -50, 'x')",
            "INSERT INTO duty_obligations (family_id, kita_year, hours) VALUES (2, 2026, 0.5), (4, 2026, 0), (1, 2025, 3)",
            "UPDATE children SET end_date = '2026-12-09' WHERE id = 1",
        ] {
            run(&mut c, sql).await;
        }
        let list = accounts(&mut c, 2026, None, day("2026-12-10")).await.unwrap();
        let of = |id: i64| list.iter().find(|a| a.family_id == id).unwrap();
        // 12.51 hours are 750.6 minutes
        let a = of(1);
        assert_eq!((a.target, a.done, a.planned, a.corrections, a.credited(), a.open()), (751, 150, 45, -30, 120, 586));
        assert!(!a.active && !a.target_overridden);
        let b = of(2);
        assert_eq!((b.target, b.done, b.planned, b.open(), b.target_overridden, b.active), (30, 45, 0, 0, true, true));
        // exempt
        assert_eq!((of(4).target, of(4).open(), of(4).target_overridden), (0, 0, true));
        assert_eq!(accounts(&mut c, 2025, Some(&[1]), day("2026-12-10")).await.unwrap()[0].target, 180);
    }

    #[tokio::test]
    async fn distribution_in_turn() {
        let db = db().await;
        let mut c = db.acquire().await.unwrap();
        for sql in [
            // family 2 has to do half as much, family 4 is exempt, family 3 has nobody
            "INSERT INTO duty_obligations (family_id, kita_year, hours) VALUES (1, 2026, 20), (2, 2026, 10), (4, 2026, 0)",
            "INSERT INTO duty_slots (id, type_id, date, minutes, capacity) VALUES (1, 1, '2026-12-11', 60, 1), (2, 1, '2026-12-12', 60, 1),
              (3, 1, '2026-12-13', 60, 1), (4, 1, '2026-12-14', 60, 3), (5, 1, '2026-12-01', 60, 1), (6, 2, '2026-12-13', 60, 1)",
        ] {
            run(&mut c, sql).await;
        }
        let list = propose(&mut c, day("2026-11-01"), day("2026-12-31"), Some(1), day("2026-12-10")).await.unwrap();
        let got: Vec<(i64, i64)> = list.iter().map(|p| (p.slot_id, p.family_id)).collect();
        // never in the past, never twice on a day: slot 4 keeps a free place
        assert_eq!(got, [(1, 1), (2, 2), (3, 1), (4, 1), (4, 2)]);
        // busy with another kind of duty on that day
        run(&mut c, "INSERT INTO duty_assignments (slot_id, family_id) VALUES (6, 1)").await;
        let list = propose(&mut c, day("2026-12-13"), day("2026-12-13"), Some(1), day("2026-12-10")).await.unwrap();
        assert_eq!(list.iter().map(|p| p.family_id).collect::<Vec<_>>(), [2]);
    }

    #[tokio::test]
    async fn series_keep_their_rhythm() {
        let db = db().await;
        let now = today();
        let mut c = db.acquire().await.unwrap();
        // every two weeks since last week; its first day is tomorrow's weekday
        let start = add_days(now, -7);
        sqlx::query(
            "INSERT INTO duty_series (id, type_id, weekday, interval_weeks, minutes, capacity, valid_from) VALUES (1, 1, ?, 2, 60, 1, ?)",
        )
        .bind(iso_weekday(add_days(now, 1)))
        .bind(start.to_string())
        .execute(&mut *c)
        .await
        .unwrap();
        let s = series(&mut c, 1).await.unwrap().unwrap();
        let days = s.days(add_days(now, 40)).unwrap();
        assert_eq!(days, [-6, 8, 22, 36].map(|n| add_days(now, n)));

        generate_slots(&mut c, &s, now).await.unwrap();
        let all = dates(&mut c).await;
        assert_eq!(all[0], add_days(now, 8).to_string());
        assert_eq!(generate_slots(&mut c, &s, now).await.unwrap(), 0);
        // the last ones are missing: created again up to the horizon. One in between was deleted: stays away.
        sqlx::query("DELETE FROM duty_slots WHERE date > ? OR date = ?")
            .bind(add_days(now, 100).to_string())
            .bind(add_days(now, 22).to_string())
            .execute(&mut *c)
            .await
            .unwrap();
        drop(c);
        assert!(extend_all_series(&db).await.unwrap() > 3);
        assert_eq!(extend_all_series(&db).await.unwrap(), 0);
        let want: Vec<String> = all.into_iter().filter(|d| *d != add_days(now, 22).to_string()).collect();
        assert_eq!(dates(&mut db.acquire().await.unwrap()).await, want);
        // not on closing days, not after the end
        let mut c = db.acquire().await.unwrap();
        run(&mut c, "DELETE FROM duty_slots").await;
        sqlx::query("INSERT INTO closures (start_date, end_date, name) VALUES (?1, ?1, 'Zu')")
            .bind(add_days(now, 8).to_string())
            .execute(&mut *c)
            .await
            .unwrap();
        run(&mut c, "DELETE FROM holidays").await;
        sqlx::query("UPDATE duty_series SET valid_to = ?").bind(add_days(now, 36).to_string()).execute(&mut *c).await.unwrap();
        let s = series(&mut c, 1).await.unwrap().unwrap();
        generate_slots(&mut c, &s, now).await.unwrap();
        assert_eq!(dates(&mut c).await, [22, 36].map(|n| add_days(now, n).to_string()));
    }
}
