//! Planning: how many children and how much staff each month (children, promised places, scenarios against the
//! contracts of the team), and the ratio of a day from attendance and roster. The figures come from the rule of the
//! federal state (`staffing.rs`), which the kita can change; there is no figure from the law in here. The routes are
//! in `planning_routes.rs`.
//!
//! Days are ISO texts wherever they are only compared, as in the database.

use std::collections::{BTreeMap, HashMap, HashSet};

use jiff::civil::Date;
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::auth::SessionUser;
use crate::dates::{add_days, add_months, each_day, iso_weekday, to_minutes, today, within};
use crate::families::{self, GroupPeriod};
use crate::leave_days::{Schedule, number, schedule_on};
use crate::notifications::{NotifyInput, notify};
use crate::numbers::{german, js_round};
use crate::people::ids_with_permission;
use crate::search::compare_de;
use crate::staffing::{ChildNeed, Problem, StaffingChild, StaffingRule, child_needs, preset_for, scope_for_hours};
use crate::vacation::{IMMEDIATE, StaffGroup, absences_for, closed_on, db_date, schedules_by_user, staff_groups_of};
use crate::{ApiError, AppState, admissions, attention, roster, settings};

/// Rounded number; whole ones go out without a decimal place
#[derive(Clone, Copy, PartialEq, PartialOrd, Debug)]
pub struct Rounded(f64);

impl Rounded {
    /// Halves are rounded up, as in the web app
    fn new(n: f64, digits: i32) -> Self {
        let p = 10f64.powi(digits);
        // + 0.0 turns -0 into 0
        Self(js_round(n * p) / p + 0.0)
    }
}

impl Serialize for Rounded {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        number(self.0).serialize(s)
    }
}

fn r3(n: f64) -> Rounded {
    Rounded::new(n, 3)
}

/// From the left: the order matters for the last digit
fn sum(values: impl Iterator<Item = f64>) -> f64 {
    values.fold(0.0, |a, b| a + b)
}

/// A day as a date and as text
struct Day {
    date: Date,
    iso: String,
}

impl Day {
    fn new(date: Date) -> Self {
        Self { date, iso: date.to_string() }
    }
}

pub fn first_of_month(d: Date) -> Date {
    add_days(d, 1 - i32::from(d.day()))
}

// --- Rule --------------------------------------------------------------------------------------------

/// The rule that applies: the kita's own version (`true`), otherwise the preset of the federal state
pub async fn rule_of(c: &mut SqliteConnection) -> Result<(StaffingRule, bool), ApiError> {
    let s = settings::get_in(c).await?;
    if s["staffingRule"].is_null() {
        return Ok((preset_for(s["federalState"].as_str()), false));
    }
    Ok((serde_json::from_value(s["staffingRule"].clone()).map_err(ApiError::internal)?, true))
}

// --- Scenarios -----------------------------------------------------------------------------------------

/// What to calculate with besides the real data
#[derive(Default)]
pub struct Options {
    /// changes of a scenario as `planning_routes::change` lets them through
    pub changes: Vec<Value>,
    /// count open offers like promised places
    pub include_offers: bool,
}

impl Options {
    fn of_kind(&self, kind: &str) -> impl Iterator<Item = &Value> {
        self.changes.iter().filter(move |c| c["kind"] == kind)
    }

    /// Changes of one kind for one child, person or group
    fn of(&self, kind: &str, key: &str, id: i64) -> Vec<Value> {
        self.of_kind(kind).filter(|c| c[key] == id).cloned().collect()
    }
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(String::from)
}

fn texts(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(text).collect()
}

fn starts(c: &Value) -> &str {
    c["from"].as_str().unwrap_or_default()
}

/// The change that applies on a day: the last one that has begun
fn latest<'a>(changes: impl IntoIterator<Item = &'a Value>, day: &str) -> Option<&'a Value> {
    changes.into_iter().filter(|c| starts(c) <= day).max_by_key(|c| starts(c))
}

/// End of a stay when a scenario ends it: the day before, unless it ends earlier anyway
fn ended(end: Option<String>, ends: &[Value]) -> Result<Option<String>, sqlx::Error> {
    let Some(first) = ends.iter().map(starts).min() else { return Ok(end) };
    let last = add_days(db_date(first)?, -1).to_string();
    Ok(Some(end.map_or(last.clone(), |e| e.min(last))))
}

// --- Children and team -----------------------------------------------------------------------------------

struct PlanChild {
    key: String,
    /// child, application, scenario
    source: &'static str,
    id: Option<i64>,
    name: String,
    birth_date: Option<Date>,
    start: Option<String>,
    end: Option<String>,
    scope: Option<String>,
    /// set explicitly, otherwise it follows from the weekly hours
    scope_set: bool,
    flags: Vec<String>,
    periods: Vec<GroupPeriod>,
    /// group of an application or a child in a scenario
    group_id: Option<i64>,
    /// `change_child`
    changes: Vec<Value>,
}

impl PlanChild {
    fn scope_on(&self, day: &str) -> Option<String> {
        // `null` in a change means none, a missing field no change
        let change = latest(self.changes.iter().filter(|c| c.get("scope").is_some()), day);
        change.map_or_else(|| self.scope.clone(), |c| text(&c["scope"]))
    }

    fn flags_on(&self, day: &str) -> Vec<String> {
        let change = latest(self.changes.iter().filter(|c| !c["flags"].is_null()), day);
        change.map_or_else(|| self.flags.clone(), |c| texts(&c["flags"]))
    }

    fn group_on(&self, day: &str) -> Option<i64> {
        match latest(self.changes.iter().filter(|c| c.get("groupId").is_some()), day) {
            Some(c) => c["groupId"].as_i64(),
            None => self.id.and_then(|id| families::group_on(&self.periods, id, day)).map(|g| g.group_id).or(self.group_id),
        }
    }
}

async fn load_children(c: &mut SqliteConnection, rule: &StaffingRule, opts: &Options) -> Result<Vec<PlanChild>, sqlx::Error> {
    let mut out = real_children(c, rule, opts).await?;
    let skipped: HashSet<i64> = opts.of_kind("skip_application").filter_map(|x| x["applicationId"].as_i64()).collect();
    for a in admissions::pending(c, opts.include_offers).await?.into_iter().filter(|a| !skipped.contains(&a.id)) {
        out.push(PlanChild {
            key: format!("application:{}", a.id),
            source: "application",
            id: Some(a.id),
            name: a.child_name(),
            birth_date: a.child_birth_date.as_deref().map(db_date).transpose()?,
            scope: scope_for_hours(rule, a.care_hours).map(String::from),
            start: Some(a.desired_start),
            end: None,
            scope_set: false,
            flags: vec![],
            periods: vec![],
            group_id: a.group_wish_id,
            changes: vec![],
        });
    }
    for x in opts.of_kind("add_child") {
        out.push(PlanChild {
            key: format!("scenario:{}", x["id"].as_str().unwrap_or_default()),
            source: "scenario",
            id: None,
            name: text(&x["label"]).unwrap_or_default(),
            birth_date: x["birthDate"].as_str().map(db_date).transpose()?,
            start: text(&x["from"]),
            end: text(&x["to"]),
            scope: text(&x["scope"]),
            scope_set: true,
            flags: texts(&x["flags"]),
            periods: vec![],
            group_id: x["groupId"].as_i64(),
            changes: vec![],
        });
    }
    Ok(out)
}

async fn real_children(c: &mut SqliteConnection, rule: &StaffingRule, opts: &Options) -> Result<Vec<PlanChild>, sqlx::Error> {
    let rows: Vec<families::Child> = sqlx::query_as("SELECT * FROM children ORDER BY id").fetch_all(&mut *c).await?;
    let mut periods: HashMap<i64, Vec<GroupPeriod>> = HashMap::new();
    for p in families::group_history(c, &rows.iter().map(|k| k.id).collect::<Vec<_>>()).await? {
        periods.entry(p.child_id).or_default().push(p);
    }
    let mut out = Vec::new();
    for k in rows {
        let mut flags: Vec<String> = Vec::new();
        let stored: Vec<String> = serde_json::from_str(&k.staffing_flags).unwrap_or_default();
        for f in stored.into_iter().chain(k.integration_status.then(|| "integration".into())) {
            if !flags.contains(&f) {
                flags.push(f);
            }
        }
        out.push(PlanChild {
            key: format!("child:{}", k.id),
            source: "child",
            id: Some(k.id),
            name: k.name(),
            birth_date: k.birth_date.as_deref().map(db_date).transpose()?,
            scope_set: k.care_scope.is_some(),
            scope: k.care_scope.or_else(|| scope_for_hours(rule, k.care_hours).map(String::from)),
            start: k.start_date,
            end: ended(k.end_date, &opts.of("end_child", "childId", k.id))?,
            flags,
            periods: periods.remove(&k.id).unwrap_or_default(),
            group_id: None,
            changes: opts.of("change_child", "childId", k.id),
        });
    }
    Ok(out)
}

/// Categories of `staff_planning`: how the hours of a person count
pub const CATEGORIES: &[&str] = &["paedagogisch", "leitung", "keine"];

/// Someone with the role `mitarbeiter` or `leitung`; without an entry in `staff_planning` the role decides
pub struct StaffRow {
    pub id: i64,
    pub name: String,
    pub active: bool,
    deactivated_at: Option<String>,
    roles: Vec<String>,
    category: String,
    share_pct: i64,
    note: Option<String>,
    configured: bool,
}

impl StaffRow {
    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "active": self.active, "roles": self.roles, "category": self.category,
            "sharePct": self.share_pct, "note": self.note, "configured": self.configured,
        })
    }
}

/// The team by name, with how each person counts
pub async fn staff_rows(c: &mut SqliteConnection) -> Result<Vec<StaffRow>, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Row {
        id: i64,
        name: String,
        active: bool,
        deactivated_at: Option<String>,
        role_key: String,
        category: Option<String>,
        share_pct: Option<i64>,
        note: Option<String>,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT u.id, u.name, u.active, u.deactivated_at, r.role_key, p.category, p.share_pct, p.note FROM users u
         JOIN user_roles r ON r.user_id = u.id AND r.role_key IN ('mitarbeiter', 'leitung')
         LEFT JOIN staff_planning p ON p.user_id = u.id ORDER BY u.id, r.role_key",
    )
    .fetch_all(c)
    .await?;
    let mut out: Vec<StaffRow> = Vec::new();
    for r in rows {
        if let Some(p) = out.last_mut().filter(|p| p.id == r.id) {
            p.roles.push(r.role_key);
            continue;
        }
        // `leitung` sorts before `mitarbeiter`, so the first role decides
        let by_role = if r.role_key == "leitung" { "leitung" } else { "paedagogisch" };
        out.push(StaffRow {
            id: r.id,
            name: r.name,
            active: r.active,
            deactivated_at: r.deactivated_at,
            roles: vec![r.role_key],
            configured: r.category.is_some(),
            category: r.category.unwrap_or_else(|| by_role.into()),
            share_pct: r.share_pct.unwrap_or(100),
            note: r.note,
        });
    }
    out.sort_by(|a, b| compare_de(&a.name, &b.name));
    Ok(out)
}

struct PlanStaff {
    key: String,
    /// staff, scenario
    source: &'static str,
    id: Option<i64>,
    name: String,
    category: String,
    share_pct: i64,
    start: Option<String>,
    end: Option<String>,
    schedules: Vec<Schedule>,
    /// home groups with their periods
    groups: Vec<StaffGroup>,
    /// `change_staff`, or the `add_staff` itself
    changes: Vec<Value>,
    group_id: Option<i64>,
}

impl PlanStaff {
    /// `None`: no weekly hours entered
    fn weekly_minutes(&self, day: &Day) -> Option<f64> {
        match latest(&self.changes, &day.iso) {
            Some(c) => Some(js_round(c["weeklyHours"].as_f64().unwrap_or_default() * 60.0)),
            None => schedule_on(&self.schedules, day.date)?.weekly_minutes.map(|m| m as f64),
        }
    }

    fn group_on(&self, day: &str) -> Option<i64> {
        let home = self.groups.iter().find(|g| within(day, g.valid_from.as_deref(), g.valid_to.as_deref()));
        home.map(|g| g.group_id).or(self.group_id)
    }
}

async fn load_staff(c: &mut SqliteConnection, opts: &Options) -> Result<Vec<PlanStaff>, sqlx::Error> {
    let mut rows = staff_rows(c).await?;
    rows.retain(|p| p.category != "keine");
    let ids: Vec<i64> = rows.iter().map(|p| p.id).collect();
    let mut schedules = schedules_by_user(c, &ids).await?;
    let mut groups: HashMap<i64, Vec<StaffGroup>> = HashMap::new();
    for g in staff_groups_of(c, &ids).await?.into_iter().filter(|g| g.kind == "stamm") {
        groups.entry(g.user_id).or_default().push(g);
    }
    let mut out = Vec::new();
    for p in rows {
        // someone who left without a known day never counts
        let left = || p.deactivated_at.as_ref().and_then(|d| d.get(..10)).unwrap_or("0000-00-00").to_string();
        let end = (!p.active).then(left);
        out.push(PlanStaff {
            key: format!("staff:{}", p.id),
            source: "staff",
            id: Some(p.id),
            end: ended(end, &opts.of("end_staff", "userId", p.id))?,
            start: None,
            schedules: schedules.remove(&p.id).unwrap_or_default(),
            groups: groups.remove(&p.id).unwrap_or_default(),
            changes: opts.of("change_staff", "userId", p.id),
            group_id: None,
            name: p.name,
            category: p.category,
            share_pct: p.share_pct,
        });
    }
    for x in opts.of_kind("add_staff") {
        out.push(PlanStaff {
            key: format!("scenario:{}", x["id"].as_str().unwrap_or_default()),
            source: "scenario",
            id: None,
            name: text(&x["label"]).unwrap_or_default(),
            category: text(&x["category"]).unwrap_or_default(),
            share_pct: x["sharePct"].as_i64().unwrap_or(100),
            start: text(&x["from"]),
            end: text(&x["to"]),
            schedules: vec![],
            groups: vec![],
            changes: vec![x.clone()],
            group_id: x["groupId"].as_i64(),
        });
    }
    Ok(out)
}

#[derive(sqlx::FromRow)]
struct Group {
    id: i64,
    name: String,
    color: Option<String>,
    capacity: Option<i64>,
    archived_at: Option<String>,
}

async fn all_groups(c: &mut SqliteConnection) -> Result<Vec<Group>, sqlx::Error> {
    sqlx::query_as("SELECT id, name, color, capacity, archived_at FROM groups ORDER BY id").fetch_all(c).await
}

// --- One day ---------------------------------------------------------------------------------------------

struct Kid<'a> {
    child: &'a PlanChild,
    scope: Option<String>,
    flags: Vec<String>,
    group_id: Option<i64>,
    need: ChildNeed,
}

struct Worker<'a> {
    staff: &'a PlanStaff,
    /// share of a full-time position; `None`: no weekly hours entered
    fte: Option<f64>,
    group_id: Option<i64>,
}

struct Snapshot<'a> {
    day: Day,
    kids: Vec<Kid<'a>>,
    staff: Vec<Worker<'a>>,
}

fn snapshot<'a>(rule: &StaffingRule, kids: &'a [PlanChild], staff: &'a [PlanStaff], day: Day) -> Snapshot<'a> {
    let iso = &day.iso;
    let present: Vec<&PlanChild> = kids.iter().filter(|k| within(iso.as_str(), k.start.as_deref(), k.end.as_deref())).collect();
    let inputs: Vec<StaffingChild> =
        present.iter().map(|k| StaffingChild { birth_date: k.birth_date, scope: k.scope_on(iso), flags: k.flags_on(iso) }).collect();
    let needs = child_needs(rule, day.date, &inputs);
    let kids = present
        .into_iter()
        .zip(inputs)
        .zip(needs)
        .map(|((child, i), need)| Kid { child, scope: i.scope, flags: i.flags, group_id: child.group_on(iso), need })
        .collect();
    let staff = staff
        .iter()
        .filter(|s| within(iso.as_str(), s.start.as_deref(), s.end.as_deref()))
        .map(|s| Worker {
            staff: s,
            fte: s.weekly_minutes(&day).map(|m| (m / 60.0 / rule.full_time_hours) * (s.share_pct as f64 / 100.0)),
            group_id: s.group_on(iso),
        })
        .collect();
    Snapshot { kids, staff, day }
}

fn need_of<'a>(kids: impl Iterator<Item = &'a Kid<'a>>) -> f64 {
    sum(kids.map(|k| k.need.total))
}

fn fte_of<'a>(staff: impl Iterator<Item = &'a Worker<'a>>) -> f64 {
    sum(staff.map(|s| s.fte.unwrap_or(0.0)))
}

fn counted<'a>(keys: impl Iterator<Item = Option<&'a String>>) -> Value {
    let mut out: BTreeMap<&str, i64> = BTreeMap::new();
    for k in keys {
        *out.entry(k.map_or("unknown", |k| k)).or_default() += 1;
    }
    json!(out)
}

/// Sums of a day: children, need and staff, for the whole kita and per group
fn summarize(rule: &StaffingRule, snap: &Snapshot, groups: &[Group], opts: &Options, absent_fte: f64) -> Value {
    let (day, kids) = (snap.day.iso.as_str(), &snap.kids);
    // archived groups count until the day they were archived
    let groups: Vec<&Group> = groups.iter().filter(|g| g.archived_at.as_deref().is_none_or(|a| a.get(..10).unwrap_or(a) > day)).collect();
    let known = |id: Option<i64>| groups.iter().any(|g| Some(g.id) == id);
    let in_category = |c: &'static str| snap.staff.iter().filter(move |s| s.staff.category == c);
    let pedagogic = || in_category("paedagogisch");
    let planned = |k: &&Kid| k.child.source != "child";
    let (need, base) = (need_of(kids.iter()), sum(kids.iter().map(|k| k.need.base.unwrap_or(0.0))));
    let mut surcharges: BTreeMap<&str, Rounded> = BTreeMap::new();
    for s in kids.iter().flat_map(|k| &k.need.surcharges) {
        let before = surcharges.get(s.key.as_str()).map_or(0.0, |r| r.0);
        surcharges.insert(&s.key, r3(before + s.fte));
    }
    let rows: Vec<Value> = groups
        .iter()
        .filter_map(|g| {
            let of_group = || kids.iter().filter(|k| k.group_id == Some(g.id));
            let children = of_group().count() as i64;
            if children == 0 && g.archived_at.is_some() {
                return None;
            }
            let change = latest(opts.of_kind("capacity").filter(|c| c["groupId"] == g.id), day);
            let capacity = change.map_or(g.capacity, |c| c["capacity"].as_i64());
            Some(json!({
                "groupId": g.id, "name": g.name, "color": g.color, "capacity": capacity, "children": children,
                "planned": of_group().filter(planned).count(), "free": capacity.map(|c| c - children),
                "needFte": r3(need_of(of_group())),
                "staffFte": r3(fte_of(pedagogic().filter(|s| s.group_id == Some(g.id)))),
            }))
        })
        .collect();
    let ungrouped = || kids.iter().filter(|k| !known(k.group_id));
    let problem = |p: Problem| kids.iter().filter(|k| k.need.problem == Some(p)).count();
    let staff = fte_of(pedagogic());
    let leadership = rule.leadership_children_per_fte.filter(|n| *n != 0.0).map(|n| r3(kids.len() as f64 / n));
    json!({
        "date": day,
        "children": {
            "total": kids.len(), "planned": kids.iter().filter(planned).count(),
            "byAgeBand": counted(kids.iter().map(|k| k.need.age_band.as_ref())), "byScope": counted(kids.iter().map(|k| k.scope.as_ref())),
        },
        "need": {
            "baseFte": r3(base), "surcharges": surcharges, "totalFte": r3(need), "hours": Rounded::new(need * rule.full_time_hours, 1),
        },
        "staff": { "fte": r3(staff), "hours": Rounded::new(staff * rule.full_time_hours, 1), "people": pedagogic().count() },
        "diffFte": r3(staff - need),
        "absence": { "fte": r3(absent_fte), "diffFte": r3(staff - absent_fte - need) },
        "leadership": { "needFte": leadership, "staffFte": r3(fte_of(in_category("leitung"))), "people": in_category("leitung").count() },
        "groups": rows,
        "withoutGroup": { "children": ungrouped().count(), "needFte": r3(need_of(ungrouped())) },
        "poolFte": r3(fte_of(pedagogic().filter(|s| !known(s.group_id)))),
        "problems": {
            "noBirthDate": problem(Problem::NoBirthDate), "noScope": problem(Problem::NoScope), "noRatio": problem(Problem::NoRatio),
            "tooYoung": problem(Problem::TooYoung), "staffWithoutHours": snap.staff.iter().filter(|s| s.fte.is_none()).count(),
        },
    })
}

// --- Absences ---------------------------------------------------------------------------------------------

/// Share of the working days of a month (0–1) each person is on approved leave or sick, by person and first of the
/// month. Weekends, holidays, closures and days off are no working days.
type Absent = HashMap<(i64, Date), f64>;

async fn absence_shares(c: &mut SqliteConnection, staff: &[PlanStaff], months: &[Date]) -> Result<Absent, sqlx::Error> {
    let ids: Vec<i64> = staff.iter().filter_map(|s| s.id).collect();
    let days = |first: Date| each_day(first, add_days(add_months(first, 1), -1)).collect::<Vec<_>>();
    let all: Vec<Date> = months.iter().flat_map(|m| days(*m)).collect();
    let kinds: HashMap<(i64, Date), &str> = absences_for(c, &ids, &all).await?.into_iter().map(|a| ((a.user_id, a.date), a.kind)).collect();
    let mut out = HashMap::new();
    for first in months {
        for id in &ids {
            let (mut work, mut absent) = (0.0, 0.0);
            for d in days(*first).into_iter().filter(|d| iso_weekday(*d) <= 5) {
                let share = match kinds.get(&(*id, d)) {
                    Some(&("feiertag" | "schliesszeit" | "frei")) => continue,
                    Some(&("krank" | "urlaub")) => 1.0,
                    Some(&"urlaub_halb") => 0.5,
                    // requested leave does not count yet
                    _ => 0.0,
                };
                work += 1.0;
                absent += share;
            }
            if absent > 0.0 {
                out.insert((*id, *first), absent / work);
            }
        }
    }
    Ok(out)
}

/// Full-time positions missing on average in the month because of absences
fn absent_fte(snap: &Snapshot, shares: &Absent) -> f64 {
    let share = |s: &Worker| s.staff.id.and_then(|id| shares.get(&(id, snap.day.date))).copied().unwrap_or(0.0);
    sum(snap.staff.iter().filter(|s| s.staff.category == "paedagogisch").map(|s| s.fte.unwrap_or(0.0) * share(s)))
}

// --- Forecast ----------------------------------------------------------------------------------------------

/// First month and number of months: from this month to the end of the next kita year
pub async fn default_range(c: &mut SqliteConnection, now: Date) -> Result<(Date, i32), sqlx::Error> {
    let start = settings::get_in(c).await?["kitaYearStartMonth"].as_i64().unwrap_or(8) as i32;
    let month = i32::from(now.month());
    let years = if month >= start { 2 } else { 1 };
    Ok((first_of_month(now), years * 12 + start - month))
}

/// Per month, on its first day: children, need and staff
pub async fn forecast(c: &mut SqliteConnection, from: Date, months: i32, opts: &Options) -> Result<Value, ApiError> {
    let (rule, custom) = rule_of(c).await?;
    let kids = load_children(c, &rule, opts).await?;
    let staff = load_staff(c, opts).await?;
    let groups = all_groups(c).await?;
    let firsts: Vec<Date> = (0..months).map(|i| add_months(first_of_month(from), i)).collect();
    let shares = absence_shares(c, &staff, &firsts).await?;
    let out: Vec<Value> = firsts
        .iter()
        .map(|d| {
            let snap = snapshot(&rule, &kids, &staff, Day::new(*d));
            summarize(&rule, &snap, &groups, opts, absent_fte(&snap, &shares))
        })
        .collect();
    let surcharges: Vec<Value> = rule.surcharges.iter().map(|s| json!({ "key": s.key, "label": s.label })).collect();
    Ok(json!({
        "rule": {
            "label": rule.label, "state": rule.state, "custom": custom, "fullTimeHours": number(rule.full_time_hours),
            "ageBands": rule.age_bands, "scopes": rule.scopes, "surcharges": surcharges,
        },
        "months": out,
    }))
}

/// The calculation for the first of a month in detail: each child and each person
pub async fn detail(c: &mut SqliteConnection, first: Date, opts: &Options) -> Result<Value, ApiError> {
    let (rule, _) = rule_of(c).await?;
    let kids = load_children(c, &rule, opts).await?;
    let staff = load_staff(c, opts).await?;
    let groups = all_groups(c).await?;
    let shares = absence_shares(c, &staff, &[first]).await?;
    let mut snap = snapshot(&rule, &kids, &staff, Day::new(first));
    let summary = summarize(&rule, &snap, &groups, opts, absent_fte(&snap, &shares));
    snap.kids.sort_by(|a, b| compare_de(&a.child.name, &b.child.name));
    snap.staff.sort_by(|a, b| compare_de(&a.staff.name, &b.staff.name));
    let children: Vec<Value> = snap
        .kids
        .iter()
        .map(|k| {
            json!({
                "key": k.child.key, "source": k.child.source, "id": k.child.id, "name": k.child.name, "groupId": k.group_id,
                "ageBand": k.need.age_band, "scope": k.scope, "scopeSet": k.child.scope_set, "flags": k.flags,
                "baseFte": k.need.base.map(|b| Rounded::new(b, 4)), "surcharges": k.need.surcharges,
                "totalFte": Rounded::new(k.need.total, 4), "problem": k.need.problem,
            })
        })
        .collect();
    let staff: Vec<Value> = snap
        .staff
        .iter()
        .map(|s| {
            // only how much, not why: sickness is health data
            let absent = s.staff.id.and_then(|id| shares.get(&(id, first))).copied().unwrap_or(0.0);
            json!({
                "key": s.staff.key, "source": s.staff.source, "id": s.staff.id, "name": s.staff.name, "category": s.staff.category,
                "sharePct": s.staff.share_pct, "groupId": s.group_id,
                "weeklyHours": s.staff.weekly_minutes(&snap.day).map(|m| Rounded::new(m / 60.0, 2)), "fte": s.fte.map(r3),
                "absentShare": Rounded::new(absent, 2),
            })
        })
        .collect();
    Ok(json!({ "summary": summary, "children": children, "staff": staff }))
}

// --- Ratio of a day ---------------------------------------------------------------------------------------

/// From this many missing hours a group counts as short of staff, so that small roundings are not reported
const SHORT_HOURS: f64 = 0.5;

/// Children and shifts of a day per group and hour
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DayRatio {
    pub date: String,
    /// holiday or closure
    pub closed: Option<Value>,
    pub daily_hours_per_fte: Rounded,
    /// there are shifts on this day, published or not
    pub roster_published: bool,
    pub groups: Vec<GroupRatio>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupRatio {
    group_id: Option<i64>,
    name: String,
    color: Option<String>,
    children: usize,
    /// without those reported as absent
    expected: usize,
    present: usize,
    need_hours: Rounded,
    roster_hours: Rounded,
    diff_hours: Rounded,
    shifts: Vec<Value>,
    /// shifts in the roster that do not take place because of leave or sickness
    absent: Vec<Value>,
    /// hours with children according to the list of the day, but nobody on duty; without times not judged
    uncovered_hours: usize,
    short: bool,
    slots: Vec<HourSlot>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HourSlot {
    hour: i64,
    staff: Rounded,
    children: usize,
    from_attendance: bool,
    children_per_staff: Option<Rounded>,
}

#[derive(sqlx::FromRow)]
struct Presence {
    child_id: i64,
    /// `da`, `abgeholt` or `fehlt`
    status: String,
    arrived_at: Option<String>,
    left_at: Option<String>,
}

impl Presence {
    fn arrived(&self) -> Option<i64> {
        self.arrived_at.as_deref().filter(|t| !t.is_empty()).map(to_minutes)
    }

    fn there_between(&self, from: i64, to: i64) -> bool {
        let left = self.left_at.as_deref().filter(|t| !t.is_empty()).map(to_minutes);
        self.arrived().is_some_and(|a| a < to) && left.is_none_or(|l| l > from)
    }
}

/// Shift of someone who counts for the ratio
struct Duty {
    shift: roster::Shift,
    name: String,
    share: f64,
    group_id: Option<i64>,
    start: i64,
    end: i64,
    /// `krank` or `urlaub`: the shift does not take place
    absent: Option<&'static str>,
}

impl Duty {
    fn to_json(&self) -> Value {
        json!({ "id": self.shift.id, "name": self.name, "start": self.shift.start, "end": self.shift.end })
    }
}

async fn duties_on(c: &mut SqliteConnection, snap: &Snapshot<'_>) -> Result<Vec<Duty>, sqlx::Error> {
    let staff: HashMap<i64, &Worker> = snap.staff.iter().filter_map(|s| Some((s.staff.id?, s))).collect();
    let mut ids: Vec<i64> = staff.keys().copied().collect();
    ids.sort_unstable();
    // shifts stay in the roster when someone falls ill or takes leave later; they do not count here
    let absent: HashMap<i64, &'static str> = absences_for(c, &ids, &[snap.day.date])
        .await?
        .into_iter()
        .filter(|a| a.kind == "krank" || a.kind == "urlaub")
        .map(|a| (a.user_id, a.kind))
        .collect();
    let shifts = roster::shifts_on(c, snap.day.date).await?;
    Ok(shifts
        .into_iter()
        .filter_map(|shift| {
            let s = staff.get(&shift.user_id).filter(|s| s.staff.category == "paedagogisch")?;
            Some(Duty {
                name: s.staff.name.clone(),
                share: s.staff.share_pct as f64 / 100.0,
                group_id: shift.group_id.or(s.group_id),
                start: to_minutes(&shift.start),
                end: to_minutes(&shift.end),
                absent: absent.get(&shift.user_id).copied(),
                shift,
            })
        })
        .collect())
}

/// Children and shifts per group: hours needed against hours planned, and children per person in each hour (from the
/// times in the list of the day, otherwise all expected children). `sees_sickness`: may read why someone is away
pub async fn day_ratio(c: &mut SqliteConnection, date: Date, sees_sickness: bool) -> Result<DayRatio, ApiError> {
    let (rule, _) = rule_of(c).await?;
    let closed = closed_on(c, &date.to_string()).await?;
    let opts = Options::default();
    let kids = real_children(c, &rule, &opts).await?;
    let staff = load_staff(c, &opts).await?;
    let snap = snapshot(&rule, &kids, &staff, Day::new(date));
    let presence: HashMap<i64, Presence> =
        sqlx::query_as::<_, Presence>("SELECT child_id, status, arrived_at, left_at FROM attendance WHERE date = ?")
            .bind(&snap.day.iso)
            .fetch_all(&mut *c)
            .await?
            .into_iter()
            .map(|p| (p.child_id, p))
            .collect();
    let planned: bool = closed.is_none()
        && sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM roster_shifts WHERE date = ?)").bind(&snap.day.iso).fetch_one(&mut *c).await?;
    let duties = if planned { duties_on(c, &snap).await? } else { vec![] };
    let mut groups = all_groups(c).await?;
    groups.retain(|g| g.archived_at.is_none());
    let day = Hours {
        first: duties.iter().map(|d| d.start.div_euclid(60)).chain(last_hours(&duties)).min().unwrap_or(7),
        last: duties.iter().map(|d| d.start.div_euclid(60)).chain(last_hours(&duties)).max().unwrap_or(16),
        per_fte: rule.full_time_hours / 5.0,
        open: closed.is_none(),
        planned,
        sees_sickness,
    };
    let known = |id: Option<i64>| groups.iter().any(|g| Some(g.id) == id);
    let mut rows: Vec<GroupRatio> = Vec::new();
    for g in groups.iter().map(Some).chain([None]) {
        // everyone whose group no longer exists belongs to „ohne Gruppe“
        let here = |id: Option<i64>| g.map_or_else(|| !known(id), |g| id == Some(g.id));
        let kids: Vec<&Kid> = snap.kids.iter().filter(|k| here(k.group_id)).collect();
        let duties: Vec<&Duty> = duties.iter().filter(|d| here(d.group_id)).collect();
        if g.is_some() || !kids.is_empty() || !duties.is_empty() {
            rows.push(group_ratio(g, &kids, &duties, &presence, &day));
        }
    }
    Ok(DayRatio { date: snap.day.iso, closed, daily_hours_per_fte: Rounded::new(day.per_fte, 2), roster_published: planned, groups: rows })
}

/// The hour in which each shift ends
fn last_hours(duties: &[Duty]) -> impl Iterator<Item = i64> {
    duties.iter().map(|d| (d.end + 59).div_euclid(60) - 1)
}

/// What is the same for all groups of a day
struct Hours {
    first: i64,
    last: i64,
    /// hours a full-time position works on a day
    per_fte: f64,
    open: bool,
    planned: bool,
    sees_sickness: bool,
}

fn group_ratio(g: Option<&Group>, kids: &[&Kid], duties: &[&Duty], presence: &HashMap<i64, Presence>, day: &Hours) -> GroupRatio {
    let of = |k: &Kid| k.child.id.and_then(|id| presence.get(&id));
    let expected: Vec<&&Kid> = kids.iter().filter(|k| day.open && of(k).is_none_or(|p| p.status != "fehlt")).collect();
    let need = sum(expected.iter().map(|k| k.need.total)) * day.per_fte;
    let (away, working): (Vec<&Duty>, Vec<&Duty>) = duties.iter().partition(|d| d.absent.is_some());
    let roster = sum(working.iter().map(|d| ((d.end - d.start) as f64 / 60.0) * d.share));
    let from_attendance = expected.iter().any(|k| of(k).is_some_and(|p| p.arrived().is_some()));
    let slots: Vec<HourSlot> = (day.first..=day.last)
        .map(|hour| {
            let (from, to) = (hour * 60, hour * 60 + 60);
            let staff = sum(working.iter().filter(|d| d.start < to && d.end > from).map(|d| d.share));
            let there = expected.iter().filter(|k| !from_attendance || of(k).is_some_and(|p| p.there_between(from, to))).count();
            HourSlot {
                hour,
                staff: Rounded::new(staff, 2),
                children: there,
                from_attendance,
                children_per_staff: (staff > 0.0).then(|| Rounded::new(there as f64 / staff, 1)),
            }
        })
        .collect();
    let uncovered = slots.iter().filter(|s| s.from_attendance && s.children > 0 && s.staff.0 == 0.0).count();
    let diff = Rounded::new(roster - need, 1);
    let reason = |d: &Duty| match d.absent {
        Some("urlaub") => "Urlaub",
        _ if day.sees_sickness => "krank",
        _ => "abwesend",
    };
    GroupRatio {
        group_id: g.map(|g| g.id),
        name: g.map_or_else(|| "ohne Gruppe".into(), |g| g.name.clone()),
        color: g.and_then(|g| g.color.clone()),
        children: kids.len(),
        expected: expected.len(),
        present: kids.iter().filter(|k| of(k).is_some_and(|p| p.status == "da")).count(),
        need_hours: Rounded::new(need, 1),
        roster_hours: Rounded::new(roster, 1),
        diff_hours: diff,
        shifts: working.iter().map(|d| d.to_json()).collect(),
        absent: away
            .iter()
            .map(|d| {
                let mut v = d.to_json();
                v["label"] = json!(reason(d));
                v
            })
            .collect(),
        uncovered_hours: uncovered,
        short: day.planned && !expected.is_empty() && (diff.0 <= -SHORT_HOURS || uncovered > 0),
        slots,
    }
}

// --- Hint when staff is short --------------------------------------------------------------------------------

/// Groups short of staff on a day: name and a text without names of people; nothing on days without shifts
async fn short_groups(c: &mut SqliteConnection, date: Date) -> Result<Vec<(String, String)>, ApiError> {
    let day = day_ratio(c, date, false).await?;
    Ok(day.groups.iter().filter(|g| g.short).map(|g| (g.name.clone(), shortage(g))).collect())
}

fn shortage(g: &GroupRatio) -> String {
    let missing = (g.diff_hours.0 <= -SHORT_HOURS).then(|| format!("{} Std. unter Schlüssel", german(-g.diff_hours.0)));
    let uncovered = (g.uncovered_hours > 0).then(|| format!("{} Std. ohne Fachkraft", g.uncovered_hours));
    let absent = match g.absent.len() {
        0 => None,
        1 => Some("1 Dienst fällt aus".to_string()),
        n => Some(format!("{n} Dienste fallen aus")),
    };
    [missing, uncovered, absent].into_iter().flatten().collect::<Vec<_>>().join(", ")
}

fn day_link(date: Date) -> String {
    format!("/planung/tag?date={date}")
}

/// Remembers for which day the hint was sent
const REPORT_KEY: &str = "planning.ratio_reported";
/// from this time on, after the first people reported sick
const REPORT_TIME: &str = "06:30";

/// Once a day from 06:30, or with the first run after that: groups below the ratio, to everyone with `planning.view`.
/// Only on days with shifts. Names and reasons are only in the app; what changes later shows in the hint on the
/// overview. Returns the number of groups unless it was not yet or no longer due.
pub async fn report_shortfall(state: &AppState, db: &SqlitePool, date: Date, time: &str) -> Result<Option<usize>, ApiError> {
    if time < REPORT_TIME {
        return Ok(None);
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let done: Option<String> =
        sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?").bind(REPORT_KEY).fetch_optional(&mut *tx).await?;
    if done.is_some_and(|d| d >= date.to_string()) {
        return Ok(None);
    }
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(REPORT_KEY)
        .bind(date.to_string())
        .execute(&mut *tx)
        .await?;
    let short = short_groups(&mut tx, date).await?;
    tx.commit().await?;
    let title = match short.as_slice() {
        [] => return Ok(Some(0)),
        [one] => format!("Heute zu wenig Personal in {}", one.0),
        many => format!("Heute zu wenig Personal in {} Gruppen", many.len()),
    };
    let n = NotifyInput {
        user_ids: ids_with_permission(db, "planning.view").await?,
        category: "dienstplan".into(),
        kind: "planning.ratio_short".into(),
        title,
        body: Some(short.iter().map(|g| format!("{}: {}", g.0, g.1)).collect::<Vec<_>>().join("\n")),
        link: Some(day_link(date)),
        ..Default::default()
    };
    notify(state, db, &n).await?;
    Ok(Some(short.len()))
}

/// Hint on the overview: groups short of staff today, calculated each time
pub async fn attention(db: &SqlitePool, user: &SessionUser) -> Result<Vec<attention::Item>, ApiError> {
    if !user.can("planning.view") {
        return Ok(vec![]);
    }
    let date = today();
    let short = short_groups(&mut *db.acquire().await?, date).await?;
    Ok(short
        .into_iter()
        .map(|(name, text)| attention::Item {
            id: format!("planning.short:{date}:{name}"),
            source: "planning",
            tone: "warning",
            title: format!("Heute zu wenig Personal in {name}"),
            text: Some(text),
            link: Some(day_link(date)),
            action: None,
            due: Some(date.to_string()),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_and_writes_numbers_like_javascript() {
        for (n, digits, want) in
            [(0.36363, 3, "0.364"), (2.5, 0, "3"), (-2.5, 0, "-2"), (-0.0001, 3, "0"), (8.0, 1, "8"), (-1.25, 1, "-1.2")]
        {
            assert_eq!(json!(Rounded::new(n, digits)).to_string(), want, "{n}");
        }
    }

    #[test]
    fn the_last_change_that_has_begun_applies() {
        let list =
            [json!({ "from": "2027-03-01", "n": 1 }), json!({ "from": "2027-01-01", "n": 2 }), json!({ "from": "2027-03-01", "n": 3 })];
        assert!(latest(&list, "2026-12-31").is_none());
        assert_eq!(latest(&list, "2027-02-28").unwrap()["n"], 2);
        assert_eq!(latest(&list, "2027-03-01").unwrap()["n"], 3);
        let end = |e: Option<&str>| ended(e.map(String::from), &list).unwrap().unwrap();
        assert_eq!((end(None), end(Some("2026-05-01"))), ("2026-12-31".into(), "2026-05-01".into()));
    }
}
