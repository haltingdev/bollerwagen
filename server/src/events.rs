//! Events: visibility, rights, recurrence, calendar source, reminders.
//!
//! Who sees an event:
//! - its creator and the participants, always
//! - nobody else if it is private ("only for participants") – not even management or the board
//! - management and the board (`events.manage`) every other event
//! - otherwise the audience decides (`audiences.rs`)

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::audiences::{self, Principals, Rule, principals_of};
use crate::auth::{SessionUser, load_user, require_permission, require_user};
use crate::calendar::{Item, Ref};
use crate::dates::{add_days, add_months, german};
use crate::notifications::{NotifyInput, notify, remind_once};
use crate::search::{Doc, Hit, compare_de};
use crate::subjects::{self, Resolved};
use crate::vacation::{IMMEDIATE, db_date};
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, audit, organisation};

type Body = Result<Json<Value>, JsonRejection>;

#[derive(sqlx::FromRow, Clone, Debug)]
pub struct Event {
    id: i64,
    title: String,
    start_date: String,
    /// inclusive
    end_date: String,
    all_day: bool,
    start_time: Option<String>,
    end_time: Option<String>,
    is_private: bool,
    location: Option<String>,
    description: Option<String>,
    audience_id: Option<i64>,
    subject_id: Option<i64>,
    repeat: String,
    repeat_until: Option<String>,
    created_by: Option<i64>,
    created_at: String,
    #[sqlx(skip)]
    group_ids: Vec<i64>,
    #[sqlx(skip)]
    participant_ids: Vec<i64>,
    #[sqlx(skip)]
    tags: Vec<String>,
    /// `None`: everyone signed in
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

const COLUMNS: &str = "id, title, start_date, end_date, all_day, start_time, end_time, is_private, location, description, audience_id,
    subject_id, repeat, repeat_until, created_by, created_at";

impl Event {
    fn visible_to(&self, user: &SessionUser, p: &Principals) -> bool {
        if self.created_by == Some(user.id) || self.participant_ids.contains(&user.id) {
            return true;
        }
        !self.is_private && (user.can("events.manage") || audiences::matches(self.audience.as_deref(), p))
    }

    fn editable_by(&self, user: &SessionUser) -> bool {
        user.can("events.manage") || (self.created_by == Some(user.id) && user.can("events.create"))
    }

    fn audience_json(&self) -> Value {
        json!(self.audience.as_ref().map(|rules| rules.iter().map(Rule::to_json).collect::<Vec<_>>()))
    }

    fn to_json(&self, me: &SessionUser) -> Value {
        json!({
            "id": self.id, "title": self.title, "startDate": self.start_date, "endDate": self.end_date, "allDay": self.all_day,
            "startTime": self.start_time, "endTime": self.end_time, "isPrivate": self.is_private, "location": self.location,
            "description": self.description, "audienceId": self.audience_id, "subjectId": self.subject_id, "repeat": self.repeat,
            "repeatUntil": self.repeat_until, "createdBy": self.created_by, "createdAt": self.created_at, "groupIds": self.group_ids,
            "participantIds": self.participant_ids, "tags": self.tags, "audience": self.audience_json(), "canEdit": self.editable_by(me),
        })
    }

    /// The fields whose changes are logged
    fn audit_fields(&self) -> Map<String, Value> {
        let v = json!({
            "title": self.title, "startDate": self.start_date, "endDate": self.end_date, "startTime": self.start_time,
            "endTime": self.end_time, "location": self.location, "isPrivate": self.is_private, "repeat": self.repeat,
            "repeatUntil": self.repeat_until, "groupIds": self.group_ids, "participantIds": self.participant_ids, "tags": self.tags,
            "audience": self.audience_json(),
        });
        v.as_object().expect("object").clone()
    }

    fn link(&self) -> String {
        format!("/kalender?termin={}", self.id)
    }

    /// Start and end of each occurrence that touches the range
    fn occurrences(&self, from: Date, to: Date) -> Result<Vec<(Date, Date)>, sqlx::Error> {
        let first = db_date(&self.start_date)?;
        let days = first.until(db_date(&self.end_date)?).map_or(0, |s| s.get_days());
        let limit = self.repeat_until.as_deref().map(db_date).transpose()?.map_or(to, |u| u.min(to));
        let mut out = Vec::new();
        for i in 0..1000 {
            let start = match self.repeat.as_str() {
                "weekly" => add_days(first, 7 * i),
                "monthly" => add_months(first, i),
                _ if i == 0 => first,
                _ => break,
            };
            if start > limit {
                break;
            }
            let end = add_days(start, days);
            if end >= from {
                out.push((start, end));
            }
        }
        Ok(out)
    }
}

enum Which<'a> {
    /// touching this range, including repeating events
    Range(&'a str, &'a str),
    Ids(&'a [i64]),
}

/// Events with their groups, participants, tags and audience
async fn load(c: &mut SqliteConnection, which: Which<'_>) -> Result<Vec<Event>, sqlx::Error> {
    let mut rows: Vec<Event> = match which {
        Which::Range(from, to) => {
            sqlx::query_as(AssertSqlSafe(format!(
                "SELECT {COLUMNS} FROM events WHERE start_date <= ?2
                 AND (end_date >= ?1 OR (repeat != 'none' AND (repeat_until IS NULL OR repeat_until >= ?1))) ORDER BY id"
            )))
            .bind(from)
            .bind(to)
            .fetch_all(&mut *c)
            .await?
        }
        Which::Ids(ids) => {
            sqlx::query_as(AssertSqlSafe(format!("SELECT {COLUMNS} FROM events WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")))
                .bind(json!(ids).to_string())
                .fetch_all(&mut *c)
                .await?
        }
    };
    if rows.is_empty() {
        return Ok(rows);
    }
    let ids = json!(rows.iter().map(|r| r.id).collect::<Vec<_>>()).to_string();
    let mut groups = pairs::<i64>(c, "SELECT event_id, group_id FROM event_groups", "group_id", &ids).await?;
    let mut people = pairs::<i64>(c, "SELECT event_id, user_id FROM event_participants", "user_id", &ids).await?;
    let mut tags = pairs::<String>(c, "SELECT event_id, tag FROM event_tags", "tag", &ids).await?;
    let mut rules = audiences::rules_of_all(c, rows.iter().filter_map(|r| r.audience_id).collect()).await?;
    for r in &mut rows {
        r.group_ids = groups.remove(&r.id).unwrap_or_default();
        r.participant_ids = people.remove(&r.id).unwrap_or_default();
        r.tags = tags.remove(&r.id).unwrap_or_default();
        r.tags.sort_by(|a, b| compare_de(a, b));
        r.audience = r.audience_id.map(|a| rules.remove(&a).unwrap_or_default());
    }
    Ok(rows)
}

/// Values per event
async fn pairs<T>(c: &mut SqliteConnection, select: &str, order: &str, ids: &str) -> Result<HashMap<i64, Vec<T>>, sqlx::Error>
where
    (i64, T): for<'r> sqlx::FromRow<'r, sqlx::sqlite::SqliteRow>,
    T: Send + Unpin,
{
    let rows: Vec<(i64, T)> =
        sqlx::query_as(AssertSqlSafe(format!("{select} WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY event_id, {order}")))
            .bind(ids)
            .fetch_all(c)
            .await?;
    let mut out: HashMap<i64, Vec<T>> = HashMap::new();
    for (id, v) in rows {
        out.entry(id).or_default().push(v);
    }
    Ok(out)
}

/// Which of these events are meant for someone: only by audience, not because they created or joined them
pub async fn meant_for(db: &SqlitePool, ids: Vec<i64>, p: &Principals) -> Result<Vec<i64>, sqlx::Error> {
    let events = load(&mut *db.acquire().await?, Which::Ids(&ids)).await?;
    Ok(events.iter().filter(|e| audiences::matches(e.audience.as_deref(), p)).map(|e| e.id).collect())
}

async fn load_one(c: &mut SqliteConnection, id: i64) -> Result<Option<Event>, sqlx::Error> {
    Ok(load(c, Which::Ids(&[id])).await?.pop())
}

async fn require_visible(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, id: i64) -> Result<Event, ApiError> {
    load_one(c, id).await?.filter(|e| e.visible_to(me, p)).ok_or_else(|| ApiError::new(404, "Termin nicht gefunden"))
}

// --- Calendar, comments, search, reminders --------------------------------------------------

/// Calendar source
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let p = principals_of(db, user.id, &user.roles).await?;
    let rows = load(&mut *db.acquire().await?, Which::Range(from, to)).await?;
    let (from, to) = (db_date(from)?, db_date(to)?);
    let mut out = Vec::new();
    for e in rows.iter().filter(|e| e.visible_to(user, &p)) {
        for (start, end) in e.occurrences(from, to)? {
            out.push(Item {
                id: format!("event:{}:{start}", e.id),
                kind: "termin",
                title: e.title.clone(),
                start_date: start.to_string(),
                end_date: end.to_string(),
                all_day: e.all_day,
                start_time: Some(e.start_time.clone()),
                end_time: Some(e.end_time.clone()),
                location: Some(e.location.clone()),
                group_ids: e.group_ids.clone(),
                tags: e.tags.clone(),
                private: Some(e.is_private),
                status: None,
                source: Some(Ref { kind: "event", id: e.id }),
            });
        }
    }
    Ok(out)
}

/// Subject type `event`: comments, watching and attachments
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let p = principals_of(db, user.id, &user.roles).await?;
    let mut c = db.acquire().await?;
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM events WHERE subject_id = ?").bind(subject_id).fetch_optional(&mut *c).await?;
    let Some(id) = id else { return Ok(None) };
    let e = load_one(&mut c, id).await?.filter(|e| e.visible_to(user, &p));
    Ok(e.map(|e| Resolved { link: e.link(), title: e.title, can_comment: true }))
}

/// Reminder on the day before, to everyone who watches an event (creator, participants, commenters) and may still
/// see it. Returns how many were sent.
pub async fn send_reminders(state: &AppState, db: &SqlitePool, now: Date) -> Result<i64, ApiError> {
    let tomorrow = add_days(now, 1);
    let day = tomorrow.to_string();
    let events = load(&mut *db.acquire().await?, Which::Range(&day, &day)).await?;
    let mut sent = 0;
    for e in events {
        let Some(subject) = e.subject_id else { continue };
        if !e.occurrences(tomorrow, tomorrow)?.iter().any(|o| o.0 == tomorrow) {
            continue;
        }
        let time = e.start_time.as_ref().map(|t| format!(", {t} Uhr")).unwrap_or_default();
        let when = format!("morgen, {}{time}", german(tomorrow));
        for user_id in subjects::active_watchers(db, subject).await? {
            let Some(u) = load_user(db, user_id).await? else { continue };
            if !e.visible_to(&u, &principals_of(db, u.id, &u.roles).await?) {
                continue;
            }
            let n = NotifyInput {
                category: "termine".into(),
                kind: "event.reminder".into(),
                title: format!("Erinnerung: {}", e.title),
                body: Some(join([Some(when.as_str()), e.location.as_deref()])),
                link: Some(e.link()),
                ..Default::default()
            };
            sent += i64::from(remind_once(state, db, (subject, user_id, "event.tomorrow", &day), n).await?);
        }
    }
    Ok(sent)
}

fn join<const N: usize>(parts: [Option<&str>; N]) -> String {
    parts.into_iter().flatten().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" · ")
}

/// Search index: title, place, description, tags
pub async fn search_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    type Row = (i64, String, Option<String>, Option<String>, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, title, location, description,
           (SELECT group_concat(tag, ' ') FROM (SELECT tag FROM event_tags WHERE event_id = e.id ORDER BY tag)) FROM events e",
    )
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(|(id, title, location, text, tags)| Doc { id, title, text: vec![location, text, tags] }).collect())
}

/// Search: events the person may see in the calendar
pub async fn search_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("calendar.view") || ids.is_empty() {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let mut rows = load(&mut *db.acquire().await?, Which::Ids(&ids.iter().copied().collect::<Vec<_>>())).await?;
    rows.sort_by(|a, b| b.start_date.cmp(&a.start_date));
    rows.into_iter()
        .filter(|e| e.visible_to(me, &p))
        .map(|e| {
            let repeats = if e.repeat == "none" { "" } else { " (wiederkehrend)" };
            let date = format!("{}{repeats}", german(db_date(&e.start_date)?));
            let subtitle = Some(join([Some(date.as_str()), e.location.as_deref()]));
            Ok(Hit { id: e.id, link: e.link(), title: e.title, subtitle })
        })
        .collect()
}

// --- Saving -------------------------------------------------------------------------------

struct Input {
    title: String,
    is_private: bool,
    start_date: Date,
    end_date: Date,
    all_day: bool,
    start_time: Option<String>,
    end_time: Option<String>,
    location: Option<String>,
    description: Option<String>,
    audience: Vec<Rule>,
    group_ids: Vec<i64>,
    participant_ids: Vec<i64>,
    tags: Vec<String>,
    repeat: String,
    repeat_until: Option<Date>,
}

impl Input {
    fn parse(body: Body) -> Result<Self, ApiError> {
        let m = validate::object(body)?;
        let o = Obj(&m);
        let start_date = o.date("startDate")?;
        let mut v = Input {
            title: o.text("title", 1, 200, "Titel fehlt")?,
            is_private: o.opt_bool("isPrivate")?.unwrap_or(false),
            start_date,
            end_date: o.opt_date("endDate")?.unwrap_or(start_date),
            all_day: o.opt_bool("allDay")?.unwrap_or(true),
            start_time: o.opt_time("startTime")?.flatten(),
            end_time: o.opt_time("endTime")?.flatten(),
            location: empty_to_null(o.opt_text("location", 200)?.flatten()),
            description: empty_to_null(o.opt_text("description", 4000)?.flatten()),
            audience: audiences::parse("audience", o.get("audience"))?,
            group_ids: unique(o.int_array("groupIds", usize::MAX)?),
            participant_ids: unique(o.int_array("participantIds", usize::MAX)?),
            tags: parse_tags(&o)?,
            repeat: o.opt_enum("repeat", &["none", "weekly", "monthly"], false)?.flatten().unwrap_or_else(|| "none".into()),
            repeat_until: o.opt_nullable_date("repeatUntil")?.flatten(),
        };
        if v.end_date < v.start_date {
            return Err(invalid("endDate", "Ende liegt vor Beginn"));
        }
        if !v.all_day && v.start_time.is_none() {
            return Err(invalid("startTime", "Bitte eine Uhrzeit angeben"));
        }
        if matches!((&v.start_time, &v.end_time), (Some(s), Some(e)) if e <= s) {
            return Err(invalid("endTime", "Ende liegt vor Beginn"));
        }
        if v.is_private && v.participant_ids.is_empty() {
            return Err(invalid("participantIds", "Bitte Beteiligte auswählen"));
        }
        if v.all_day {
            (v.start_time, v.end_time) = (None, None);
        }
        if v.repeat == "none" {
            v.repeat_until = None;
        }
        Ok(v)
    }
}

/// First occurrence of each value, order kept
fn unique<T: PartialEq>(v: Vec<T>) -> Vec<T> {
    let mut out: Vec<T> = Vec::with_capacity(v.len());
    for x in v {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

fn parse_tags(o: &Obj) -> Result<Vec<String>, ApiError> {
    let tags = o.opt_str_array("tags")?.unwrap_or_default();
    if tags.len() > 10 {
        return Err(invalid("tags", "Höchstens 10 Einträge"));
    }
    let tags: Vec<String> = tags.iter().map(|t| t.trim().to_string()).collect();
    if tags.iter().any(|t| !(1..=40).contains(&t.chars().count())) {
        return Err(invalid("tags", "Schlagworte mit 1 bis 40 Zeichen erwartet"));
    }
    Ok(tags)
}

/// Staff without `events.manage`: only events for their own groups, no further participants, visible only to the
/// team and to the families and teams of their own groups. Without an audience: the team and those families.
async fn check_rights(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, v: &mut Input) -> Result<(), ApiError> {
    for g in &v.group_ids {
        organisation::require_active_group(c, *g).await?;
    }
    for r in &v.audience {
        if let Rule::TeamGroup(g) | Rule::FamilyGroup(g) = r {
            organisation::require_active_group(c, *g).await?;
        }
    }
    if me.can("events.manage") {
        let known: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE id IN (SELECT value FROM json_each(?))")
            .bind(json!(v.participant_ids).to_string())
            .fetch_one(c)
            .await?;
        return if usize::try_from(known) == Ok(v.participant_ids.len()) {
            Ok(())
        } else {
            Err(ApiError::new(400, "Person nicht gefunden"))
        };
    }
    let mine = &p.team_groups;
    if v.participant_ids.iter().any(|u| *u != me.id) {
        return Err(ApiError::new(403, "Beteiligte legen Leitung oder Vorstand fest"));
    }
    if v.group_ids.is_empty() || !v.group_ids.iter().all(|g| mine.contains(g)) {
        return Err(ApiError::new(403, "Termine nur für die eigenen Gruppen"));
    }
    if v.is_private {
        return Ok(());
    }
    if v.audience.is_empty() {
        v.audience = std::iter::once(Rule::Role("mitarbeiter".into())).chain(v.group_ids.iter().map(|g| Rule::FamilyGroup(*g))).collect();
    }
    let allowed = |r: &Rule| match r {
        Rule::Role(k) => k == "mitarbeiter" || k == "leitung",
        Rule::TeamGroup(g) | Rule::FamilyGroup(g) => mine.contains(g),
        _ => false,
    };
    if !v.audience.iter().all(allowed) {
        return Err(ApiError::new(403, "Sichtbar nur für das Team und die Familien der eigenen Gruppen"));
    }
    Ok(())
}

/// Creates the event or replaces `old`; returns it as stored
async fn save(c: &mut SqliteConnection, old: Option<&Event>, v: &Input, me: &SessionUser) -> Result<Event, ApiError> {
    let old_audience = old.and_then(|e| e.audience_id);
    let audience_id = audiences::save_audience(c, old_audience, if v.is_private { &[] } else { &v.audience }).await?;
    let id = match old {
        Some(e) => e.id,
        None => {
            let subject = subjects::create(&mut *c, "event").await?;
            sqlx::query_scalar(
                "INSERT INTO events (title, start_date, end_date, subject_id, created_by) VALUES ('', '', '', ?, ?) RETURNING id",
            )
            .bind(subject)
            .bind(me.id)
            .fetch_one(&mut *c)
            .await?
        }
    };
    sqlx::query(
        "UPDATE events SET title = ?, is_private = ?, start_date = ?, end_date = ?, all_day = ?, start_time = ?, end_time = ?, location = ?,
           description = ?, repeat = ?, repeat_until = ?, audience_id = ? WHERE id = ?",
    )
    .bind(&v.title)
    .bind(v.is_private)
    .bind(v.start_date.to_string())
    .bind(v.end_date.to_string())
    .bind(v.all_day)
    .bind(&v.start_time)
    .bind(&v.end_time)
    .bind(&v.location)
    .bind(&v.description)
    .bind(&v.repeat)
    .bind(v.repeat_until.map(|d| d.to_string()))
    .bind(audience_id)
    .bind(id)
    .execute(&mut *c)
    .await?;
    if audience_id.is_none() {
        audiences::drop_audience(&mut *c, old_audience).await?;
    }
    for table in ["event_groups", "event_participants", "event_tags"] {
        sqlx::query(AssertSqlSafe(format!("DELETE FROM {table} WHERE event_id = ?"))).bind(id).execute(&mut *c).await?;
    }
    // tags: take over the spelling already in use (ausflug → Ausflug)
    let known: Vec<String> = sqlx::query_scalar("SELECT DISTINCT tag FROM event_tags ORDER BY tag").fetch_all(&mut *c).await?;
    let spelled = |t: &String| known.iter().find(|k| k.to_lowercase() == t.to_lowercase()).unwrap_or(t).clone();
    for tag in unique(v.tags.iter().map(spelled).collect()) {
        sqlx::query("INSERT INTO event_tags (event_id, tag) VALUES (?, ?)").bind(id).bind(tag).execute(&mut *c).await?;
    }
    for g in &v.group_ids {
        sqlx::query("INSERT INTO event_groups (event_id, group_id) VALUES (?, ?)").bind(id).bind(g).execute(&mut *c).await?;
    }
    for u in &v.participant_ids {
        sqlx::query("INSERT INTO event_participants (event_id, user_id) VALUES (?, ?)").bind(id).bind(u).execute(&mut *c).await?;
    }
    load_one(c, id).await?.ok_or_else(|| ApiError::internal("event missing after saving"))
}

/// After saving: watchers, invitations, audit log, webhooks
async fn after_save(state: &AppState, db: &SqlitePool, me: &SessionUser, before: Option<&Event>, e: &Event) -> Result<(), ApiError> {
    if let Some(s) = e.subject_id {
        subjects::watch(db, s, &[me.id], if before.is_some() { "manuell" } else { "autor" }).await?;
        subjects::watch(db, s, &e.participant_ids, "beteiligt").await?;
    }
    let known = before.map(|b| b.participant_ids.as_slice()).unwrap_or_default();
    let time = e.start_time.as_ref().map(|t| format!(", {t} Uhr")).unwrap_or_default();
    let when = format!("{}{time}", german(db_date(&e.start_date)?));
    let invited = NotifyInput {
        user_ids: e.participant_ids.iter().copied().filter(|p| *p != me.id && !known.contains(p)).collect(),
        category: "termine".into(),
        kind: "event.invited".into(),
        subject_id: e.subject_id,
        title: format!("{} hat dich zu „{}“ eingetragen", me.name, e.title),
        body: Some(join([Some(when.as_str()), e.location.as_deref()])),
        link: Some(e.link()),
        ..Default::default()
    };
    notify(state, db, &invited).await?;
    let changes = before.map(|b| audit::diff(&b.audit_fields(), &e.audit_fields()));
    let (action, label) = if before.is_some() { ("event.updated", "Termin geändert") } else { ("event.created", "Termin angelegt") };
    // saved without a change: no entry
    if changes.as_ref().is_none_or(|c| !c.is_empty()) {
        audit::Entry {
            actor: Some((me.id, &me.name)),
            action,
            entity_type: "event",
            entity_id: Some(e.id.to_string()),
            subject_id: e.subject_id,
            summary: &format!("{label}: {} ({when})", e.title),
            changes: changes.as_ref(),
        }
        .write(db)
        .await?;
    }
    if before.is_some() { emit(state, db, "event.updated", e).await } else { emit(state, db, "event.created", e).await }
}

/// Webhook with a readable summary for chat messages; private events are never reported
async fn emit(state: &AppState, db: &SqlitePool, kind: &str, e: &Event) -> Result<(), ApiError> {
    if e.is_private {
        return Ok(());
    }
    let summary = Summary {
        title: Some(e.title.clone()),
        date: Some(e.start_date.clone()),
        end_date: Some(e.end_date.clone()),
        path: Some("/kalender".into()),
    };
    let data = json!({ "eventId": e.id, "startDate": e.start_date, "endDate": e.end_date });
    emit_event(state, db, kind, data, summary, None).await?;
    Ok(())
}

// --- Routes -------------------------------------------------------------------------------

/// GET /api/events/tags – tags in use, most frequent first
pub async fn tags(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    // only of events this person sees: a tag can say what an event is about
    let ids: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT event_id FROM event_tags").fetch_all(&db).await?;
    let mut counts: HashMap<String, i64> = HashMap::new();
    for e in load(&mut *db.acquire().await?, Which::Ids(&ids)).await?.iter().filter(|e| e.visible_to(&me, &p)) {
        for tag in &e.tags {
            *counts.entry(tag.clone()).or_insert(0) += 1;
        }
    }
    let mut rows: Vec<(String, i64)> = counts.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(Json(rows.into_iter().map(|(tag, count)| json!({ "tag": tag, "count": count })).collect()))
}

/// GET /api/events/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let e = require_visible(&mut *db.acquire().await?, &me, &p, path_int("id", &id)?).await?;
    Ok(Json(e.to_json(&me)))
}

/// POST /api/events
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    if !me.can("events.create") && !me.can("events.manage") {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut v = Input::parse(body)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    check_rights(&mut tx, &me, &p, &mut v).await?;
    let e = save(&mut tx, None, &v, &me).await?;
    tx.commit().await?;
    after_save(&state, &db, &me, None, &e).await?;
    Ok((StatusCode::CREATED, Json(e.to_json(&me))).into_response())
}

/// PUT /api/events/{id}
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let mut v = Input::parse(body)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = require_visible(&mut tx, &me, &p, id).await?;
    if !before.editable_by(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    check_rights(&mut tx, &me, &p, &mut v).await?;
    let e = save(&mut tx, Some(&before), &v, &me).await?;
    tx.commit().await?;
    after_save(&state, &db, &me, Some(&before), &e).await?;
    Ok(Json(e.to_json(&me)))
}

/// DELETE /api/events/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let e = require_visible(&mut tx, &me, &p, id).await?;
    if !e.editable_by(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    sqlx::query("DELETE FROM events WHERE id = ?").bind(id).execute(&mut *tx).await?;
    let summary = format!("Termin gelöscht: {} ({})", e.title, german(db_date(&e.start_date)?));
    audit::write(&mut *tx, Some((me.id, &me.name)), "event.deleted", "event", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    emit(&state, &db, "event.deleted", &e).await?;
    Ok(StatusCode::NO_CONTENT)
}
