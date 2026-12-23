//! Announcements: audiences, read receipts, polls, reminders.
//!
//! Who sees an announcement: its creator always, including drafts; everyone else with `announcements.view` once it is
//! published and the audience matches. The same people receive it and are counted in the statistics (`recipients`).
//! Whoever may see the results of a poll also sees the names of the voters unless the poll is anonymous.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::attention::{Action, Item};
use crate::audiences::{self, Principals, Rule, principals_of};
use crate::auth::{SessionUser, load_user, require_user};
use crate::dates::{add_days, german, today};
use crate::mail_html::cut;
use crate::notifications::{NotifyInput, notify, remind_once};
use crate::search::{Doc, Hit, compare_de};
use crate::subjects::{self, Resolved};
use crate::vacation::{IMMEDIATE, db_date};
use crate::validate::{self, Obj, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, audit, iso_now, organisation};

type Body = Result<Json<Value>, JsonRejection>;

fn forbidden() -> ApiError {
    ApiError::new(403, "Keine Berechtigung")
}

/// An announcement as one person sees it
#[derive(sqlx::FromRow)]
struct Announcement {
    id: i64,
    subject_id: Option<i64>,
    title: String,
    body: String,
    audience_id: Option<i64>,
    requires_ack: bool,
    pinned: bool,
    allow_comments: bool,
    /// `None`: draft
    published_at: Option<String>,
    created_by: Option<i64>,
    created_at: String,
    updated_at: Option<String>,
    author_name: Option<String>,
    /// by this person
    read_at: Option<String>,
    acknowledged_at: Option<String>,
    poll_id: Option<i64>,
    closes_at: Option<String>,
    closed_at: Option<String>,
    /// `None`: everyone signed in
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

const SELECT: &str = "SELECT a.*, u.name AS author_name, r.read_at, r.acknowledged_at, p.id AS poll_id, p.closes_at, p.closed_at
     FROM announcements a LEFT JOIN users u ON u.id = a.created_by
     LEFT JOIN announcement_reads r ON r.announcement_id = a.id AND r.user_id = ?1
     LEFT JOIN polls p ON p.announcement_id = a.id";

/// Pinned ones first, then the newest
const ORDER: &str = "ORDER BY a.pinned DESC, coalesce(a.published_at, a.created_at) DESC, a.id";

async fn load(c: &mut SqliteConnection, me: i64, cond: &str, id: Option<i64>) -> Result<Vec<Announcement>, sqlx::Error> {
    let sql = format!("{SELECT} WHERE (?2 IS NULL OR a.id = ?2) AND ({cond}) {ORDER}");
    let mut rows: Vec<Announcement> = sqlx::query_as(AssertSqlSafe(sql)).bind(me).bind(id).fetch_all(&mut *c).await?;
    let mut rules = audiences::rules_of_all(c, rows.iter().filter_map(|a| a.audience_id).collect()).await?;
    for a in &mut rows {
        a.audience = a.audience_id.map(|id| rules.remove(&id).unwrap_or_default());
    }
    Ok(rows)
}

/// What this person may see: all of it, or only one announcement
async fn visible(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, id: Option<i64>) -> Result<Vec<Announcement>, sqlx::Error> {
    let published = if me.can("announcements.view") {
        format!("a.published_at IS NOT NULL AND {}", audiences::filter_sql("a.audience_id", p))
    } else {
        "0".into()
    };
    load(c, me.id, &format!("a.created_by = ?1 OR ({published})"), id).await
}

async fn require_visible(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, id: i64) -> Result<Announcement, ApiError> {
    visible(c, me, p, Some(id)).await?.pop().ok_or_else(|| ApiError::new(404, "Mitteilung nicht gefunden"))
}

async fn require_editable(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, id: i64) -> Result<Announcement, ApiError> {
    let a = require_visible(c, me, p, id).await?;
    if a.editable_by(me) { Ok(a) } else { Err(forbidden()) }
}

impl Announcement {
    fn mine(&self, me: &SessionUser) -> bool {
        self.created_by == Some(me.id)
    }

    fn editable_by(&self, me: &SessionUser) -> bool {
        // the author only as long as they may still write announcements
        (self.mine(me) && me.can("announcements.create")) || me.can("announcements.send")
    }

    fn poll_closed(&self) -> bool {
        self.closed_at.is_some() || self.closes_at.as_ref().is_some_and(|d| *d < today().to_string())
    }

    fn unconfirmed(&self) -> bool {
        self.requires_ack && self.acknowledged_at.is_none()
    }

    fn link(&self) -> String {
        format!("/mitteilungen/{}", self.id)
    }

    fn to_json(&self, me: &SessionUser) -> Value {
        json!({
            "id": self.id, "subjectId": self.subject_id, "title": self.title, "body": self.body, "audienceId": self.audience_id,
            "requiresAck": self.requires_ack, "pinned": self.pinned, "allowComments": self.allow_comments,
            "publishedAt": self.published_at, "createdBy": self.created_by, "createdAt": self.created_at, "updatedAt": self.updated_at,
            "audience": self.audience.as_ref().map(|rules| rules.iter().map(Rule::to_json).collect::<Vec<_>>()),
            "authorName": self.author_name, "mine": self.mine(me), "canEdit": self.editable_by(me), "readAt": self.read_at,
            "acknowledgedAt": self.acknowledged_at, "hasPoll": self.poll_id.is_some(),
            "pollOpen": self.poll_id.is_some() && !self.poll_closed(),
        })
    }
}

/// Everyone who gets this announcement, except its creator: the audience, as far as they may read announcements
async fn recipients(db: &SqlitePool, a: &Announcement) -> Result<Vec<(i64, String)>, sqlx::Error> {
    let mut out = Vec::new();
    for id in audiences::users_matching(db, a.audience.as_deref()).await? {
        if a.created_by == Some(id) {
            continue;
        }
        if let Some(u) = load_user(db, id).await?.filter(|u| u.can("announcements.view")) {
            out.push((u.id, u.name));
        }
    }
    Ok(out)
}

// --- Polls and detail ----------------------------------------------------------------------------

/// Poll with results, as far as its settings show them to this person
async fn poll_json(c: &mut SqliteConnection, a: &Announcement, me: &SessionUser) -> Result<Value, sqlx::Error> {
    let Some(poll) = a.poll_id else { return Ok(Value::Null) };
    let (kind, anonymous, show): (String, bool, String) =
        sqlx::query_as("SELECT kind, anonymous, show_results FROM polls WHERE id = ?").bind(poll).fetch_one(&mut *c).await?;
    let options: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, label FROM poll_options WHERE poll_id = ? ORDER BY position").bind(poll).fetch_all(&mut *c).await?;
    let votes: Vec<(i64, i64, String)> = sqlx::query_as(
        "SELECT v.option_id, v.user_id, u.name FROM poll_votes v JOIN poll_options o ON o.id = v.option_id JOIN users u ON u.id = v.user_id
         WHERE o.poll_id = ? ORDER BY v.option_id, v.user_id",
    )
    .bind(poll)
    .fetch_all(c)
    .await?;
    let mine: Vec<i64> = votes.iter().filter(|v| v.1 == me.id).map(|v| v.0).collect();
    let closed = a.poll_closed();
    let results = a.editable_by(me)
        || match show.as_str() {
            "immer" => true,
            "nach_abstimmung" => !mine.is_empty() || closed,
            _ => closed,
        };
    let options: Vec<Value> = options
        .iter()
        .map(|(id, label)| {
            let names: Vec<&str> = votes.iter().filter(|v| v.0 == *id).map(|v| v.2.as_str()).collect();
            json!({ "id": id, "label": label, "count": results.then_some(names.len()), "names": (results && !anonymous).then_some(names) })
        })
        .collect();
    let voters = votes.iter().map(|v| v.1).collect::<HashSet<_>>().len();
    Ok(json!({
        "id": poll, "kind": kind, "anonymous": anonymous, "closesAt": a.closes_at, "closed": closed, "showResults": show, "myVotes": mine,
        "voters": voters, "resultsVisible": results, "options": options,
    }))
}

struct Reader {
    id: i64,
    name: String,
    read_at: Option<String>,
    acknowledged_at: Option<String>,
}

/// Who has read and confirmed, by name
async fn readers(db: &SqlitePool, a: &Announcement) -> Result<Vec<Reader>, sqlx::Error> {
    let reads: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT user_id, read_at, acknowledged_at FROM announcement_reads WHERE announcement_id = ?")
            .bind(a.id)
            .fetch_all(db)
            .await?;
    let mut out: Vec<Reader> = recipients(db, a)
        .await?
        .into_iter()
        .map(|(id, name)| {
            let read = reads.iter().find(|r| r.0 == id);
            Reader { id, name, read_at: read.map(|r| r.1.clone()), acknowledged_at: read.and_then(|r| r.2.clone()) }
        })
        .collect();
    out.sort_by(|a, b| compare_de(&a.name, &b.name));
    Ok(out)
}

/// Detail with poll and, for the sender, the statistics
async fn detail(db: &SqlitePool, me: &SessionUser, a: &Announcement) -> Result<Value, sqlx::Error> {
    let mut out = a.to_json(me);
    out["poll"] = poll_json(&mut *db.acquire().await?, a, me).await?;
    out["stats"] = Value::Null;
    if a.editable_by(me) && a.published_at.is_some() {
        let people = readers(db, a).await?;
        out["stats"] = json!({
            "recipients": people.len(),
            "read": people.iter().filter(|p| p.read_at.is_some()).count(),
            "acknowledged": people.iter().filter(|p| p.acknowledged_at.is_some()).count(),
            "people": people
                .iter()
                .map(|p| json!({ "id": p.id, "name": p.name, "readAt": p.read_at, "acknowledgedAt": p.acknowledged_at }))
                .collect::<Vec<_>>(),
        });
    }
    Ok(out)
}

/// The announcement after an action. Not checked for visibility again: whoever takes away their own access by saving
/// still gets the result.
async fn after(db: &SqlitePool, me: &SessionUser, id: i64) -> Result<Value, ApiError> {
    let a = load(&mut *db.acquire().await?, me.id, "1", Some(id)).await?.pop();
    // deleted by someone else in the meantime
    let a = a.ok_or_else(|| ApiError::new(404, "Mitteilung nicht gefunden"))?;
    Ok(detail(db, me, &a).await?)
}

// --- Notifications -------------------------------------------------------------------------------

/// Long texts are cut in the notification
fn shorten(text: &str, max: usize) -> String {
    let start = cut(text, max);
    if start.len() < text.len() { format!("{start} …") } else { text.into() }
}

/// Tells all recipients about a newly published announcement
async fn announce(state: &AppState, db: &SqlitePool, a: &Announcement, author: &str) -> Result<(), ApiError> {
    let poll = a.poll_id.is_some();
    let title = if poll { format!("Umfrage: {}", a.title) } else { a.title.clone() };
    let ask = if a.requires_ack { "\n\nBitte bestätige, dass du die Mitteilung gelesen hast." } else { "" };
    let button = match (poll, a.requires_ack) {
        (true, _) => "Zur Umfrage",
        (_, true) => "Bitte kurz bestätigen",
        _ => "In der App ansehen",
    };
    for (id, name) in recipients(db, a).await? {
        let text = format!("Hallo {name},\n\n{author} schreibt:\n\n{}\n\n{button}: {}{}", a.body, state.app_url, a.link());
        let n = NotifyInput {
            user_ids: vec![id],
            category: "mitteilungen".into(),
            kind: if poll { "announcement.poll" } else { "announcement.published" }.into(),
            subject_id: a.subject_id,
            title: title.clone(),
            body: Some(format!("{}{ask}", shorten(&a.body, 280))),
            link: Some(a.link()),
            mail: Some((title.clone(), text)),
        };
        notify(state, db, &n).await?;
    }
    Ok(())
}

/// Everything that follows a publication: notifications, webhook, log
async fn published(state: &AppState, db: &SqlitePool, me: &SessionUser, id: i64) -> Result<(), ApiError> {
    let Some(a) = load(&mut *db.acquire().await?, me.id, "1", Some(id)).await?.pop() else { return Ok(()) };
    announce(state, db, &a, &me.name).await?;
    let summary = Summary { title: Some(a.title.clone()), path: Some(a.link()), ..Default::default() };
    let data = json!({ "announcementId": id, "requiresAck": a.requires_ack });
    emit_event(state, db, "announcement.published", data, summary, None).await?;
    log(db, me, "announcement.published", id, a.subject_id, &format!("Mitteilung veröffentlicht: {}", a.title)).await?;
    Ok(())
}

async fn log(db: &SqlitePool, me: &SessionUser, action: &str, id: i64, subject_id: Option<i64>, summary: &str) -> Result<(), sqlx::Error> {
    let actor = Some((me.id, me.name.as_str()));
    audit::Entry { actor, action, entity_type: "announcement", entity_id: Some(id.to_string()), subject_id, summary, changes: None }
        .write(db)
        .await
}

/// On the day before a poll ends: reminds everyone who has not voted yet. Returns how many were sent.
pub async fn send_poll_reminders(state: &AppState, db: &SqlitePool, now: Date) -> Result<i64, ApiError> {
    let tomorrow = add_days(now, 1);
    let cond = format!("p.closes_at = '{tomorrow}' AND p.closed_at IS NULL AND a.published_at IS NOT NULL AND a.subject_id IS NOT NULL");
    let due = load(&mut *db.acquire().await?, 0, &cond, None).await?;
    let mut sent = 0;
    for a in due {
        let Some(subject) = a.subject_id else { continue };
        let voted: Vec<i64> =
            sqlx::query_scalar("SELECT DISTINCT v.user_id FROM poll_votes v JOIN poll_options o ON o.id = v.option_id WHERE o.poll_id = ?")
                .bind(a.poll_id)
                .fetch_all(db)
                .await?;
        for (user, _) in recipients(db, &a).await? {
            if voted.contains(&user) {
                continue;
            }
            let n = NotifyInput {
                category: "mitteilungen".into(),
                kind: "poll.reminder".into(),
                title: format!("Umfrage endet morgen: {}", a.title),
                body: Some(format!("Abstimmung bis {}", german(tomorrow))),
                link: Some(a.link()),
                ..Default::default()
            };
            sent += i64::from(remind_once(state, db, (subject, user, "poll.closing", &tomorrow.to_string()), n).await?);
        }
    }
    Ok(sent)
}

// --- Subject, hints, search ----------------------------------------------------------------------

/// Subject type `announcement`; comments only where the author allows them and once it is published
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let p = principals_of(db, user.id, &user.roles).await?;
    let mut c = db.acquire().await?;
    let id: Option<i64> =
        sqlx::query_scalar("SELECT id FROM announcements WHERE subject_id = ?").bind(subject_id).fetch_optional(&mut *c).await?;
    if id.is_none() {
        return Ok(None);
    }
    let a = visible(&mut c, user, &p, id).await?.pop();
    Ok(a.map(|a| Resolved { link: a.link(), can_comment: a.allow_comments && a.published_at.is_some(), title: a.title }))
}

/// Hint: a published announcement still has to be confirmed
pub async fn attention(db: &SqlitePool, me: &SessionUser) -> Result<Vec<Item>, sqlx::Error> {
    if !me.can("announcements.view") {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let rows = visible(&mut *db.acquire().await?, me, &p, None).await?;
    Ok(rows
        .into_iter()
        .filter(|a| a.published_at.is_some() && a.unconfirmed() && !a.mine(me))
        .map(|a| Item {
            id: format!("announcement.ack:{}", a.id),
            source: "announcements",
            tone: "info",
            title: "Bitte lesen und bestätigen".into(),
            link: Some(a.link()),
            text: Some(a.title),
            action: Some(Action { label: "Gelesen und verstanden".into(), path: format!("/announcements/{}/ack", a.id) }),
            due: None,
        })
        .collect())
}

/// Search index: title and text
pub async fn search_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, String)> = sqlx::query_as("SELECT id, title, body FROM announcements").fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, title, body)| Doc { id, title, text: vec![Some(body)] }).collect())
}

/// Search: what the person may see, including their own drafts
pub async fn search_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("announcements.view") && !me.can("announcements.create") {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let rows = visible(&mut *db.acquire().await?, me, &p, None).await?;
    rows.into_iter()
        .filter(|a| ids.contains(&a.id))
        .map(|a| {
            let subtitle = match &a.published_at {
                Some(at) => {
                    let author = a.author_name.as_ref().map(|n| format!(" · {n}")).unwrap_or_default();
                    format!("{}{author}", german(db_date(at.get(..10).unwrap_or(at))?))
                }
                None => "Entwurf".into(),
            };
            Ok(Hit { id: a.id, link: a.link(), subtitle: Some(subtitle), title: a.title })
        })
        .collect()
}

// --- Saving --------------------------------------------------------------------------------------

struct PollInput {
    kind: String,
    options: Vec<String>,
    anonymous: bool,
    closes_at: Option<Date>,
    show_results: String,
}

struct Input {
    title: String,
    body: String,
    audience: Vec<Rule>,
    requires_ack: bool,
    pinned: bool,
    allow_comments: bool,
    /// missing: keep the poll; `Some(None)`: no poll
    poll: Option<Option<PollInput>>,
    publish: bool,
}

impl PollInput {
    fn parse(v: &Value) -> Result<Self, ApiError> {
        let Value::Object(m) = v else { return Err(invalid("poll", "Objekt erwartet")) };
        let o = Obj(m);
        let choice = |k: &str, allowed: &[&str], default: &str| {
            Ok::<_, ApiError>(o.opt_enum(k, allowed, false)?.flatten().unwrap_or_else(|| default.into()))
        };
        let options = o.opt_str_array("options")?.ok_or_else(|| invalid("options", "Liste erwartet"))?;
        let options: Vec<String> = options.iter().map(|s| s.trim().to_string()).collect();
        if options.iter().any(|s| !(1..=200).contains(&s.chars().count())) {
            return Err(invalid("options", "Antworten mit 1 bis 200 Zeichen erwartet"));
        }
        if options.len() < 2 {
            return Err(invalid("options", "Mindestens zwei Antworten"));
        }
        if options.len() > 30 {
            return Err(invalid("options", "Höchstens 30 Einträge"));
        }
        Ok(Self {
            kind: choice("kind", &["single", "multiple"], "single")?,
            options,
            anonymous: o.opt_bool("anonymous")?.unwrap_or(false),
            closes_at: o.opt_nullable_date("closesAt")?.flatten(),
            show_results: choice("showResults", &["immer", "nach_abstimmung", "nach_ende"], "nach_abstimmung")?,
        })
    }
}

impl Input {
    fn parse(body: Body) -> Result<Self, ApiError> {
        let m = validate::object(body)?;
        let o = Obj(&m);
        let flag = |k: &str| Ok::<_, ApiError>(o.opt_bool(k)?.unwrap_or(false));
        Ok(Self {
            title: o.text("title", 1, 200, "Titel fehlt")?,
            body: o.text("body", 1, 10_000, "Text fehlt")?,
            audience: audiences::parse("audience", o.get("audience"))?,
            requires_ack: flag("requiresAck")?,
            pinned: flag("pinned")?,
            allow_comments: flag("allowComments")?,
            poll: o.get("poll").map(|p| if p.is_null() { Ok(None) } else { PollInput::parse(p).map(Some) }).transpose()?,
            publish: flag("publish")?,
        })
    }
}

/// Staff without `announcements.send`: only to the team and to the teams and families of their own groups
async fn check_audience(c: &mut SqliteConnection, me: &SessionUser, p: &Principals, audience: &[Rule]) -> Result<(), ApiError> {
    for r in audience {
        if let Rule::TeamGroup(g) | Rule::FamilyGroup(g) = r {
            organisation::require_active_group(c, *g).await?;
        }
    }
    let allowed = |r: &Rule| match r {
        Rule::Role(k) => k == "mitarbeiter" || k == "leitung",
        Rule::TeamGroup(g) | Rule::FamilyGroup(g) => p.team_groups.contains(g),
        _ => false,
    };
    if me.can("announcements.send") || (!audience.is_empty() && audience.iter().all(allowed)) {
        return Ok(());
    }
    Err(ApiError::new(403, "Mitteilungen nur an das Team oder die Familien der eigenen Gruppen"))
}

/// Replaces the poll; impossible once someone has voted
async fn save_poll(c: &mut SqliteConnection, announcement: i64, poll: Option<&PollInput>) -> Result<(), ApiError> {
    let voted: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM poll_votes v JOIN poll_options o ON o.id = v.option_id JOIN polls p ON p.id = o.poll_id
         WHERE p.announcement_id = ?)",
    )
    .bind(announcement)
    .fetch_one(&mut *c)
    .await?;
    if voted {
        return Err(ApiError::new(409, "Die Umfrage hat schon Stimmen und kann nicht mehr geändert werden"));
    }
    sqlx::query("DELETE FROM polls WHERE announcement_id = ?").bind(announcement).execute(&mut *c).await?;
    let Some(poll) = poll else { return Ok(()) };
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO polls (announcement_id, kind, anonymous, closes_at, show_results) VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(announcement)
    .bind(&poll.kind)
    .bind(poll.anonymous)
    .bind(poll.closes_at.map(|d| d.to_string()))
    .bind(&poll.show_results)
    .fetch_one(&mut *c)
    .await?;
    for (label, position) in poll.options.iter().zip(0_i64..) {
        sqlx::query("INSERT INTO poll_options (poll_id, label, position) VALUES (?, ?, ?)")
            .bind(id)
            .bind(label)
            .bind(position)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

// --- Routes --------------------------------------------------------------------------------------

/// Signed in, with the audiences the person belongs to
async fn reader(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser, Principals), ApiError> {
    let db = state.db().await;
    let me = require_user(state, &db, headers).await?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    Ok((db, me, p))
}

/// GET /api/announcements
pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    if !me.can("announcements.view") && !me.can("announcements.create") {
        return Err(forbidden());
    }
    let rows = visible(&mut *db.acquire().await?, &me, &p, None).await?;
    Ok(Json(rows.iter().map(|a| a.to_json(&me)).collect()))
}

/// GET /api/announcements/unread
pub async fn unread(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    if !me.can("announcements.view") {
        return Err(forbidden());
    }
    let mut rows = visible(&mut *db.acquire().await?, &me, &p, None).await?;
    rows.retain(|a| a.published_at.is_some() && !a.mine(&me));
    let unread = rows.iter().filter(|a| a.read_at.is_none()).count();
    Ok(Json(json!({ "unread": unread, "toAcknowledge": rows.iter().filter(|a| a.unconfirmed()).count() })))
}

/// GET /api/announcements/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let a = require_visible(&mut *db.acquire().await?, &me, &p, path_int("id", &id)?).await?;
    Ok(Json(detail(&db, &me, &a).await?))
}

/// POST /api/announcements – as a draft or published at once
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    if !me.can("announcements.create") && !me.can("announcements.send") {
        return Err(forbidden());
    }
    let b = Input::parse(body)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    check_audience(&mut tx, &me, &p, &b.audience).await?;
    let audience_id = audiences::save_audience(&mut tx, None, &b.audience).await?;
    let subject = subjects::create(&mut *tx, "announcement").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO announcements (subject_id, title, body, audience_id, requires_ack, pinned, allow_comments, published_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(subject)
    .bind(&b.title)
    .bind(&b.body)
    .bind(audience_id)
    .bind(b.requires_ack)
    .bind(b.pinned && me.can("announcements.send"))
    .bind(b.allow_comments)
    .bind(b.publish.then(iso_now))
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    save_poll(&mut tx, id, b.poll.as_ref().and_then(Option::as_ref)).await?;
    tx.commit().await?;
    subjects::watch(&db, subject, &[me.id], "autor").await?;
    if b.publish {
        published(&state, &db, &me, id).await?;
    } else {
        let summary = format!("Mitteilung als Entwurf angelegt: {}", b.title);
        log(&db, &me, "announcement.drafted", id, Some(subject), &summary).await?;
    }
    Ok((StatusCode::CREATED, Json(after(&db, &me, id).await?)).into_response())
}

/// PUT /api/announcements/{id} – `publish` publishes a draft; the recipients are told then
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let b = Input::parse(body)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = require_editable(&mut tx, &me, &p, id).await?;
    check_audience(&mut tx, &me, &p, &b.audience).await?;
    let publish = b.publish && a.published_at.is_none();
    let audience_id = audiences::save_audience(&mut tx, a.audience_id, &b.audience).await?;
    let now = iso_now();
    sqlx::query(
        "UPDATE announcements SET title = ?, body = ?, audience_id = ?, requires_ack = ?, pinned = ?, allow_comments = ?, updated_at = ?,
           published_at = coalesce(published_at, ?) WHERE id = ?",
    )
    .bind(&b.title)
    .bind(&b.body)
    .bind(audience_id)
    .bind(b.requires_ack)
    .bind(b.pinned && me.can("announcements.send"))
    .bind(b.allow_comments)
    .bind(&now)
    .bind(publish.then_some(&now))
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if audience_id.is_none() {
        audiences::drop_audience(&mut *tx, a.audience_id).await?;
    }
    if let Some(poll) = &b.poll {
        save_poll(&mut tx, id, poll.as_ref()).await?;
    }
    tx.commit().await?;
    if publish {
        published(&state, &db, &me, id).await?;
    }
    Ok(Json(after(&db, &me, id).await?))
}

/// DELETE /api/announcements/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = require_editable(&mut tx, &me, &p, id).await?;
    sqlx::query("DELETE FROM announcements WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    log(&db, &me, "announcement.deleted", id, None, &format!("Mitteilung gelöscht: {}", a.title)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Keeps the first time someone opened it
async fn mark_read(c: &mut SqliteConnection, me: &SessionUser, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO announcement_reads (announcement_id, user_id, read_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
        .bind(id)
        .bind(me.id)
        .bind(iso_now())
        .execute(c)
        .await?;
    Ok(())
}

/// POST /api/announcements/{id}/read
pub async fn read(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if require_visible(&mut tx, &me, &p, id).await?.published_at.is_some() {
        mark_read(&mut tx, &me, id).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// POST /api/announcements/{id}/ack
pub async fn acknowledge(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = require_visible(&mut tx, &me, &p, id).await?;
    if !a.requires_ack || a.published_at.is_none() {
        return Err(ApiError::new(400, "Hier ist keine Bestätigung nötig"));
    }
    sqlx::query(
        "INSERT INTO announcement_reads (announcement_id, user_id, read_at, acknowledged_at) VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT (announcement_id, user_id) DO UPDATE SET acknowledged_at = excluded.acknowledged_at",
    )
    .bind(id)
    .bind(me.id)
    .bind(iso_now())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(after(&db, &me, id).await?))
}

/// POST /api/announcements/{id}/remind – everyone who has not read or confirmed it yet
pub async fn remind(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let a = require_editable(&mut *db.acquire().await?, &me, &p, path_int("id", &id)?).await?;
    if a.published_at.is_none() {
        return Err(ApiError::new(400, "Erst veröffentlichen"));
    }
    let missing = |r: &Reader| if a.requires_ack { r.acknowledged_at.is_none() } else { r.read_at.is_none() };
    let open: Vec<i64> = readers(&db, &a).await?.iter().filter(|r| missing(r)).map(|r| r.id).collect();
    let body = if a.requires_ack {
        "Bitte bestätige, dass du die Mitteilung gelesen hast."
    } else {
        "Du hast diese Mitteilung noch nicht gelesen."
    };
    let reminded = open.len();
    let n = NotifyInput {
        user_ids: open,
        category: "mitteilungen".into(),
        kind: "announcement.reminder".into(),
        subject_id: a.subject_id,
        title: format!("Erinnerung: {}", a.title),
        body: Some(body.into()),
        link: Some(a.link()),
        mail: None,
    };
    notify(&state, &db, &n).await?;
    Ok(Json(json!({ "reminded": reminded })))
}

/// POST /api/announcements/{id}/vote { optionIds } – replaces one's own votes
pub async fn vote(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    if !o.has("optionIds") {
        return Err(invalid("optionIds", "Liste erwartet"));
    }
    let wanted = o.int_array("optionIds", 30)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = require_visible(&mut tx, &me, &p, id).await?;
    let Some(poll) = a.poll_id.filter(|_| a.published_at.is_some()) else { return Err(ApiError::new(404, "Keine Umfrage")) };
    if a.poll_closed() {
        return Err(ApiError::new(409, "Die Umfrage ist beendet"));
    }
    let options: Vec<i64> = sqlx::query_scalar("SELECT id FROM poll_options WHERE poll_id = ?").bind(poll).fetch_all(&mut *tx).await?;
    if wanted.iter().any(|o| !options.contains(o)) {
        return Err(ApiError::new(400, "Unbekannte Antwort"));
    }
    let kind: String = sqlx::query_scalar("SELECT kind FROM polls WHERE id = ?").bind(poll).fetch_one(&mut *tx).await?;
    if kind == "single" && wanted.len() > 1 {
        return Err(ApiError::new(400, "Bitte nur eine Antwort wählen"));
    }
    sqlx::query("DELETE FROM poll_votes WHERE user_id = ? AND option_id IN (SELECT id FROM poll_options WHERE poll_id = ?)")
        .bind(me.id)
        .bind(poll)
        .execute(&mut *tx)
        .await?;
    for option in wanted.into_iter().collect::<HashSet<_>>() {
        sqlx::query("INSERT INTO poll_votes (option_id, user_id) VALUES (?, ?)").bind(option).bind(me.id).execute(&mut *tx).await?;
    }
    mark_read(&mut tx, &me, id).await?;
    tx.commit().await?;
    Ok(Json(after(&db, &me, id).await?))
}

/// POST /api/announcements/{id}/poll/close { closed } – ends the poll early or opens it again
pub async fn close_poll(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me, p) = reader(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let closed = Obj(&m).opt_bool("closed")?.ok_or_else(|| invalid("closed", "Wahr oder falsch erwartet"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = require_editable(&mut tx, &me, &p, id).await?;
    let Some(poll) = a.poll_id else { return Err(ApiError::new(404, "Keine Umfrage")) };
    // reopened polls stay open until they are closed
    let sql = if closed {
        "UPDATE polls SET closed_at = ? WHERE id = ?"
    } else {
        "UPDATE polls SET closed_at = ?, closes_at = NULL WHERE id = ?"
    };
    sqlx::query(sql).bind(closed.then(iso_now)).bind(poll).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(after(&db, &me, id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortens_without_splitting_an_emoji() {
        assert_eq!(shorten("Hallo", 5), "Hallo");
        assert_eq!(shorten("Hallo!", 5), "Hallo …");
        // an emoji counts twice and is never cut in half
        assert_eq!(shorten("abc🎈", 5), "abc🎈");
        assert_eq!(shorten("abcd🎈", 5), "abcd …");
    }
}
