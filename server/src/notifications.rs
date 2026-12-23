//! Notifications: inbox, email through the outbox and push (`push.rs`) depending on the person's settings, live counter
//! over server-sent events.
//!
//! Areas only call `notify`, never the mailer. So an action never fails because of the delivery.

use std::collections::HashMap;
use std::convert::Infallible;
use std::time::Duration;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::sse::{Event, Sse};
use futures_util::Stream;
use jiff::civil::Date;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqlitePool};
use tokio::sync::broadcast::error::RecvError;

use crate::auth::require_user;
use crate::push;
use crate::validate::{Obj, invalid, object};
use crate::{ApiError, AppState, iso_now};

/// Categories in the order the interface shows: (key, label, email by default, push by default). Unlike email, push is
/// on for absence reports (somebody ill in the morning): that is what it is for.
pub const CATEGORIES: &[(&str, &str, bool, bool)] = &[
    ("mitteilungen", "Mitteilungen & Umfragen", true, true),
    ("aufgaben", "Aufgaben & Projekte", true, true),
    ("aufnahme", "Bewerbungen & Akquise", true, true),
    ("personal", "Stellen & Bewerbungen von Fachkräften", true, true),
    ("urlaub", "Urlaub", true, true),
    ("dienstplan", "Dienstplan", true, true),
    ("betreuung", "Betreuung & Meldungen", false, true),
    ("termine", "Termine & Erinnerungen", true, true),
    ("dienste", "Familiendienste", true, true),
    ("kommentare", "Kommentare", true, true),
    ("feedback", "Mitarbeitergespräche & Fragebögen", true, true),
    ("wiki", "Wiki-Änderungen", false, false),
    ("system", "Betrieb & Datensicherung", true, true),
];

fn category(key: &str) -> Option<&'static (&'static str, &'static str, bool, bool)> {
    CATEGORIES.iter().find(|c| c.0 == key)
}

/// Message to open live streams
#[derive(Clone, Copy, Debug)]
pub enum Bus {
    /// the inbox of this person changed
    Changed(i64),
    /// attendance or absence reports changed on these days (`attendance::stream`)
    Attendance(Date, Date),
    /// the process is stopping: close the streams, the browser connects again, then to the new process
    Shutdown,
}

async fn preference(db: &SqlitePool, user_id: i64, category: &str) -> Result<Option<(bool, Option<bool>)>, sqlx::Error> {
    sqlx::query_as("SELECT email, push FROM notification_preferences WHERE user_id = ? AND category = ?")
        .bind(user_id)
        .bind(category)
        .fetch_optional(db)
        .await
}

pub async fn email_wanted(db: &SqlitePool, user_id: i64, key: &str) -> Result<bool, sqlx::Error> {
    let default = category(key).is_none_or(|c| c.2);
    Ok(preference(db, user_id, key).await?.map_or(default, |p| p.0))
}

pub async fn push_wanted(db: &SqlitePool, user_id: i64, key: &str) -> Result<bool, sqlx::Error> {
    let default = category(key).is_none_or(|c| c.3);
    Ok(preference(db, user_id, key).await?.and_then(|p| p.1).unwrap_or(default))
}

#[derive(Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct NotifyInput {
    pub user_ids: Vec<i64>,
    pub category: String,
    /// kind in the area, e.g. `vacation.decided`
    pub kind: String,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    /// path in the app
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub subject_id: Option<i64>,
    /// Email version (subject, text); if missing, one is made from title, text and link
    #[serde(skip)]
    pub mail: Option<(String, String)>,
}

/// Reminder at most once per subject, person, kind and due date. `n.user_ids` and `n.subject_id` are set here.
/// Returns whether it was sent now.
pub async fn remind_once(
    state: &AppState,
    db: &SqlitePool,
    (subject_id, user_id, kind, due_at): (i64, i64, &str, &str),
    n: NotifyInput,
) -> Result<bool, ApiError> {
    let res =
        sqlx::query("INSERT INTO reminders (subject_id, user_id, kind, due_at, sent_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
            .bind(subject_id)
            .bind(user_id)
            .bind(kind)
            .bind(due_at)
            .bind(crate::iso_now())
            .execute(db)
            .await?;
    if res.rows_affected() == 0 {
        return Ok(false);
    }
    notify(state, db, &NotifyInput { user_ids: vec![user_id], subject_id: Some(subject_id), ..n }).await?;
    Ok(true)
}

/// Creates inbox entries and, depending on the settings, queues emails and sends push messages
pub async fn notify(state: &AppState, db: &SqlitePool, n: &NotifyInput) -> Result<(), ApiError> {
    let mut ids = n.user_ids.clone();
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() {
        return Ok(());
    }
    let label = category(&n.category).map(|c| c.1).ok_or_else(|| ApiError::internal(format!("unknown category {}", n.category)))?;
    // service accounts (access keys of the kita) get no notifications
    let list = ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let q = format!("SELECT id, name, email FROM users WHERE id IN ({list}) AND active = 1 AND is_service = 0");
    let mut query = sqlx::query_as::<_, (i64, String, String)>(AssertSqlSafe(q));
    for id in &ids {
        query = query.bind(id);
    }
    let app = state.app_url.as_str();
    for (id, _name, email) in query.fetch_all(db).await? {
        sqlx::query("INSERT INTO notifications (user_id, category, kind, title, body, link, subject_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .bind(id)
            .bind(&n.category)
            .bind(&n.kind)
            .bind(&n.title)
            .bind(&n.body)
            .bind(&n.link)
            .bind(n.subject_id)
            .execute(db)
            .await?;
        if email_wanted(db, id, &n.category).await? {
            let (subject, text) = n.mail.clone().unwrap_or_else(|| {
                let link = n.link.as_ref().map(|l| format!("{app}{l}"));
                let text = [n.body.clone().filter(|b| !b.is_empty()), link].into_iter().flatten().collect::<Vec<_>>().join("\n\n");
                (n.title.clone(), text)
            });
            // unlike sign-in links, notifications can be switched off: say where
            let text = format!("{text}\n\nWelche Benachrichtigungen per E-Mail kommen, stellst du hier ein: {app}/benachrichtigungen");
            state.mail(db, &email, &subject, &text).await?;
        }
        if push_wanted(db, id, &n.category).await? {
            let msg = push::Message {
                title: n.title.clone(),
                body: n.body.clone(),
                url: n.link.clone(),
                tag: n.subject_id.map(|s| format!("{}:{s}", n.kind)),
                topic: Some(label.to_string()),
            };
            state.push.queue(db.clone(), id, msg);
        }
        state.changed(id);
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Row {
    id: i64,
    user_id: i64,
    category: String,
    kind: String,
    subject_id: Option<i64>,
    title: String,
    body: Option<String>,
    link: Option<String>,
    created_at: String,
    read_at: Option<String>,
}

impl Row {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id, "userId": self.user_id, "category": self.category, "kind": self.kind, "subjectId": self.subject_id,
            "title": self.title, "body": self.body, "link": self.link, "createdAt": self.created_at, "readAt": self.read_at,
        })
    }
}

async fn unread(db: &SqlitePool, user_id: i64) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT count(*) FROM notifications WHERE user_id = ? AND read_at IS NULL").bind(user_id).fetch_one(db).await
}

/// Whole number, or 400
fn int_param(v: &str) -> Result<i64, ApiError> {
    v.trim().parse::<i64>().map_err(|_| ApiError::new(400, "Ungültige Eingabe"))
}

/// GET /api/notifications?before=
pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let before = q.get("before").map(|v| int_param(v)).transpose()?.filter(|b| *b != 0);
    let items: Vec<Row> = match before {
        Some(b) => {
            sqlx::query_as("SELECT * FROM notifications WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT 50")
                .bind(me.id)
                .bind(b)
                .fetch_all(&db)
                .await?
        }
        None => {
            sqlx::query_as("SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50").bind(me.id).fetch_all(&db).await?
        }
    };
    Ok(Json(json!({ "items": items.iter().map(Row::to_json).collect::<Vec<_>>(), "unread": unread(&db, me.id).await? })))
}

/// GET /api/notifications/unread
pub async fn unread_count(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    Ok(Json(json!({ "unread": unread(&db, me.id).await? })))
}

/// POST /api/notifications/:id/read – only one's own, only unread ones
pub async fn read_one(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = int_param(&id).ok().filter(|i| *i > 0).ok_or_else(|| ApiError::new(400, "Ungültige ID"))?;
    sqlx::query("UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL")
        .bind(iso_now())
        .bind(id)
        .bind(me.id)
        .execute(&db)
        .await?;
    state.changed(me.id);
    Ok(Json(json!({ "unread": unread(&db, me.id).await? })))
}

/// POST /api/notifications/read-all
pub async fn read_all(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    sqlx::query("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL")
        .bind(iso_now())
        .bind(me.id)
        .execute(&db)
        .await?;
    state.changed(me.id);
    Ok(Json(json!({ "unread": 0 })))
}

/// GET /api/notifications/stream – live counter: sends the number of unread entries on every change, and a `ping` every
/// 25 s
pub async fn stream(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let first = unread(&db, me.id).await?;
    let rx = state.bus.subscribe();
    let every = Duration::from_secs(25);
    let ping = tokio::time::interval_at(tokio::time::Instant::now() + every, every);
    let count = |n: i64| Ok(Event::default().event("unread").data(n.to_string()));
    let events =
        futures_util::stream::unfold((state, me.id, Some(first), rx, ping), move |(state, user, mut first, mut rx, mut ping)| async move {
            if let Some(n) = first.take() {
                return Some((count(n), (state, user, None, rx, ping)));
            }
            loop {
                tokio::select! {
                    _ = ping.tick() => return Some((Ok(Event::default().event("ping").data("")), (state, user, None, rx, ping))),
                    r = rx.recv() => match r {
                        Ok(Bus::Attendance(..)) => continue,
                        Ok(Bus::Changed(id)) if id != user => continue,
                        // own change, or messages missed: read the number again
                        Ok(Bus::Changed(_)) | Err(RecvError::Lagged(_)) => {
                            let n = unread(&state.db().await, user).await.unwrap_or(0);
                            return Some((count(n), (state, user, None, rx, ping)));
                        }
                        Ok(Bus::Shutdown) | Err(RecvError::Closed) => return None,
                    },
                }
            }
        });
    Ok(Sse::new(events))
}

/// GET /api/notifications/preferences – operational messages (backups) only for the board
pub async fn preferences(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut out = Vec::new();
    for (key, label, email_default, push_default) in CATEGORIES {
        if *key == "system" && !me.permissions.contains(&"settings.manage") {
            continue;
        }
        out.push(json!({
            "category": key, "label": label,
            "email": email_wanted(&db, me.id, key).await?, "push": push_wanted(&db, me.id, key).await?,
            "default": email_default, "pushDefault": push_default,
        }));
    }
    Ok(Json(json!(out)))
}

/// PUT /api/notifications/preferences {category, email?, push?}
pub async fn set_preference(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let b = object(body)?;
    let o = Obj(&b);
    let keys: Vec<&str> = CATEGORIES.iter().map(|c| c.0).collect();
    let category =
        o.opt_enum("category", &keys, false)?.flatten().ok_or_else(|| invalid("category", &format!("Erwartet: {}", keys.join(", "))))?;
    let (email, push) = (o.opt_bool("email")?, o.opt_bool("push")?);
    if email.is_none() && push.is_none() {
        return Err(ApiError::new(400, "Nichts zu ändern"));
    }
    // the table requires a value for email: the first entry takes over the one in effect so far
    let first_email = match email {
        Some(e) => e,
        None => email_wanted(&db, me.id, &category).await?,
    };
    sqlx::query(
        "INSERT INTO notification_preferences (user_id, category, email, push) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id, category) DO UPDATE SET email = coalesce(?, email), push = CASE WHEN ? THEN ? ELSE push END",
    )
    .bind(me.id)
    .bind(&category)
    .bind(first_email)
    .bind(push)
    .bind(email)
    .bind(push.is_some())
    .bind(push)
    .execute(&db)
    .await?;
    Ok(Json(
        json!({ "category": category, "email": email_wanted(&db, me.id, &category).await?, "push": push_wanted(&db, me.id, &category).await? }),
    ))
}
