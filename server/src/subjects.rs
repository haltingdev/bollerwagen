//! Subjects: the common anchor for comments, watchers and attachments (ADR 4).
//!
//! Everything that can be commented creates a subject along with itself (`create`) and stores its id; a trigger in
//! SQLite deletes it together with the thing. `resolve` says per type what is behind it and who may see it. A type
//! without an arm does not resolve: comments and attachments answer with 404, as for a subject one may not see.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use sqlx::{SqliteExecutor, SqlitePool};

use crate::auth::{SessionUser, require_user};
use crate::notifications::{NotifyInput, notify};
use crate::validate::{Obj, invalid, object};
use crate::{ApiError, AppState, audit, iso_now};

/// What a subject is for a person who may see it
pub struct Resolved {
    pub title: String,
    /// path in the app
    pub link: String,
    pub can_comment: bool,
}

/// Test server: subjects for tests
#[derive(Default)]
pub struct TestSubjects(pub std::sync::Mutex<std::collections::HashMap<i64, TestSubject>>);

/// (title, audience, commenting allowed)
pub type TestSubject = (String, Option<i64>, bool);

/// Resolves a subject for a person; None if they may not see it (or it does not exist)
pub async fn resolve(state: &AppState, db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let kind: Option<String> = sqlx::query_scalar("SELECT type FROM subjects WHERE id = ?").bind(subject_id).fetch_optional(db).await?;
    // only while its module is switched on
    Ok(match kind.as_deref() {
        Some("test") => {
            let Some(found) = state.test_subjects.as_ref().and_then(|t| t.0.lock().expect("test subjects").get(&subject_id).cloned())
            else {
                return Ok(None);
            };
            let (title, audience, can_comment) = found;
            let p = crate::audiences::principals_of(db, user.id, &user.roles).await?;
            crate::audiences::can_see(db, audience, &p).await?.then(|| Resolved { title, link: format!("/test/{subject_id}"), can_comment })
        }
        Some("announcement") if crate::settings::module_on(db, "mitteilungen").await? => {
            crate::announcements::subject(db, subject_id, user).await?
        }
        Some("document") if crate::settings::module_on(db, "dokumente").await? => crate::documents::subject(db, subject_id, user).await?,
        Some("duty_slot") if crate::settings::module_on(db, "elterndienste").await? => crate::duties::subject(db, subject_id, user).await?,
        Some("task") if crate::settings::module_on(db, "aufgaben").await? => crate::tasks::subject(db, subject_id, user).await?,
        Some("event") if crate::settings::module_on(db, "termine").await? => crate::events::subject(db, subject_id, user).await?,
        Some("wiki_page") if crate::settings::module_on(db, "wiki").await? => crate::wiki::subject(db, subject_id, user).await?,
        Some("application") if crate::settings::module_on(db, "akquise").await? => crate::admissions::subject(db, subject_id, user).await?,
        Some("job_application") if crate::settings::module_on(db, "personal").await? => {
            crate::hiring::subject(db, subject_id, user).await?
        }
        _ => None,
    })
}

pub async fn create(db: impl SqliteExecutor<'_>, kind: &str) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("INSERT INTO subjects (type) VALUES (?) RETURNING id").bind(kind).fetch_one(db).await
}

/// Watching; existing entries keep their reason and stay muted. Reasons: autor, beteiligt, kommentiert, manuell
pub async fn watch(db: &SqlitePool, subject_id: i64, user_ids: &[i64], reason: &str) -> Result<(), sqlx::Error> {
    for u in user_ids {
        sqlx::query("INSERT INTO subject_watchers (subject_id, user_id, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
            .bind(subject_id)
            .bind(u)
            .bind(reason)
            .execute(db)
            .await?;
    }
    Ok(())
}

async fn set_muted(db: &SqlitePool, subject_id: i64, user_id: i64, muted: bool) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO subject_watchers (subject_id, user_id, reason, muted) VALUES (?, ?, 'manuell', ?) ON CONFLICT (subject_id, user_id) DO UPDATE SET muted = excluded.muted")
        .bind(subject_id)
        .bind(user_id)
        .bind(muted)
        .execute(db)
        .await?;
    Ok(())
}

async fn watch_state(db: &SqlitePool, subject_id: i64, user_id: i64) -> Result<(bool, bool), sqlx::Error> {
    let muted: Option<bool> = sqlx::query_scalar("SELECT muted FROM subject_watchers WHERE subject_id = ? AND user_id = ?")
        .bind(subject_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?;
    Ok((muted == Some(false), muted == Some(true)))
}

/// Who is told about news (not muted)
pub async fn active_watchers(db: &SqlitePool, subject_id: i64) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar("SELECT user_id FROM subject_watchers WHERE subject_id = ? AND muted = 0").bind(subject_id).fetch_all(db).await
}

fn id_param(id: &str) -> Result<i64, ApiError> {
    id.parse::<i64>().map_err(|_| invalid("id", "Ganze Zahl erwartet"))
}

async fn require_subject(state: &AppState, db: &SqlitePool, subject_id: i64, me: &SessionUser) -> Result<Resolved, ApiError> {
    resolve(state, db, subject_id, me).await?.ok_or_else(|| ApiError::new(404, "Nicht gefunden"))
}

type CommentRow = (i64, Option<i64>, Option<i64>, Option<String>, String, String, Option<String>, Option<String>);

async fn list_comments(db: &SqlitePool, subject_id: i64, me: &SessionUser) -> Result<Value, sqlx::Error> {
    let rows: Vec<CommentRow> = sqlx::query_as(
        "SELECT c.id, c.parent_id, c.author_id, u.name, c.body, c.created_at, c.edited_at, c.deleted_at
         FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.subject_id = ? ORDER BY c.id",
    )
    .bind(subject_id)
    .fetch_all(db)
    .await?;
    Ok(json!(
        rows.into_iter()
            .map(|(id, parent, author, name, body, created, edited, deleted)| json!({
                "id": id, "parentId": parent, "authorId": author, "authorName": name,
                "body": if deleted.is_some() { String::new() } else { body },
                "createdAt": created, "editedAt": edited, "deletedAt": deleted, "mine": author == Some(me.id),
            }))
            .collect::<Vec<_>>()
    ))
}

/// Text of a comment: trimmed, 1–4000 characters
fn comment_body(o: &Obj) -> Result<String, ApiError> {
    o.text("body", 1, 4000, "Kommentar ist leer")
}

/// GET /api/subjects/:id/comments
pub async fn comments(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let s = require_subject(&state, &db, id, &me).await?;
    let (watching, muted) = watch_state(&db, id, me.id).await?;
    Ok(Json(json!({ "canComment": s.can_comment, "watching": watching, "muted": muted, "comments": list_comments(&db, id, &me).await? })))
}

/// POST /api/subjects/:id/comments {body, parentId?} – only one level of replies; watchers are notified
pub async fn add_comment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let b = object(body)?;
    let o = Obj(&b);
    let text = comment_body(&o)?;
    let parent_id = o.opt_nullable_int("parentId", i64::MIN, i64::MAX)?.flatten().filter(|p| *p != 0);
    let s = require_subject(&state, &db, id, &me).await?;
    if !s.can_comment {
        return Err(ApiError::new(403, "Hier kann nicht kommentiert werden"));
    }
    let mut parent = None;
    if let Some(pid) = parent_id {
        let row: Option<(i64, Option<i64>)> = sqlx::query_as("SELECT id, parent_id FROM comments WHERE id = ? AND subject_id = ?")
            .bind(pid)
            .bind(id)
            .fetch_optional(&db)
            .await?;
        let (pid, grand) = row.ok_or_else(|| ApiError::new(400, "Antwort auf unbekannten Kommentar"))?;
        // only one level: a reply to a reply hangs on the comment above
        parent = Some(grand.unwrap_or(pid));
    }
    sqlx::query("INSERT INTO comments (subject_id, parent_id, author_id, body) VALUES (?, ?, ?, ?)")
        .bind(id)
        .bind(parent)
        .bind(me.id)
        .bind(&text)
        .execute(&db)
        .await?;
    watch(&db, id, &[me.id], "kommentiert").await?;
    // only those who may (still) see the subject
    let mut viewers = Vec::new();
    for u in active_watchers(&db, id).await?.into_iter().filter(|u| *u != me.id) {
        if let Some(other) = crate::auth::load_user(&db, u).await?
            && resolve(&state, &db, id, &other).await?.is_some()
        {
            viewers.push(u);
        }
    }
    let short = if text.chars().count() > 300 { format!("{} …", text.chars().take(300).collect::<String>()) } else { text.clone() };
    let input = NotifyInput {
        user_ids: viewers,
        category: "kommentare".into(),
        kind: "comment.created".into(),
        subject_id: Some(id),
        title: format!("{} hat „{}“ kommentiert", me.name, s.title),
        body: Some(short),
        link: Some(s.link),
        ..Default::default()
    };
    notify(&state, &db, &input).await?;
    Ok((StatusCode::CREATED, Json(list_comments(&db, id, &me).await?)).into_response())
}

async fn load_comment(db: &SqlitePool, id: i64) -> Result<(i64, Option<i64>), ApiError> {
    let row: Option<(i64, Option<i64>, Option<String>)> =
        sqlx::query_as("SELECT subject_id, author_id, deleted_at FROM comments WHERE id = ?").bind(id).fetch_optional(db).await?;
    match row {
        Some((subject, author, None)) => Ok((subject, author)),
        _ => Err(ApiError::new(404, "Kommentar nicht gefunden")),
    }
}

/// PATCH /api/subjects/comments/:id {body} – only one's own
pub async fn edit_comment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let b = object(body)?;
    let text = comment_body(&Obj(&b))?;
    let (subject, author) = load_comment(&db, id).await?;
    if author != Some(me.id) {
        return Err(ApiError::new(403, "Nur eigene Kommentare können bearbeitet werden"));
    }
    // a new text is a new comment: closed comments stay as they are, only deleting remains
    if !require_subject(&state, &db, subject, &me).await?.can_comment {
        return Err(ApiError::new(403, "Hier kann nicht kommentiert werden"));
    }
    sqlx::query("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?").bind(text).bind(iso_now()).bind(id).execute(&db).await?;
    Ok(Json(list_comments(&db, subject, &me).await?))
}

/// DELETE /api/subjects/comments/:id – one's own, or as moderation (logged); only marked as deleted, replies stay
pub async fn delete_comment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let (subject, author) = load_comment(&db, id).await?;
    require_subject(&state, &db, subject, &me).await?;
    let own = author == Some(me.id);
    if !own && !me.permissions.contains(&"comments.moderate") {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    sqlx::query("UPDATE comments SET deleted_at = ? WHERE id = ?").bind(iso_now()).bind(id).execute(&db).await?;
    if !own {
        audit::write_subject(
            &db,
            Some((me.id, &me.name)),
            "comment.deleted",
            "comment",
            Some(id.to_string()),
            subject,
            "Kommentar entfernt (Moderation)",
        )
        .await?;
    }
    Ok(Json(list_comments(&db, subject, &me).await?))
}

/// PUT /api/subjects/:id/watch {watching}
pub async fn set_watch(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id_param(&id)?;
    let b = object(body)?;
    let watching = Obj(&b).opt_bool("watching")?.ok_or_else(|| invalid("watching", "Wahr oder falsch erwartet"))?;
    require_subject(&state, &db, id, &me).await?;
    set_muted(&db, id, me.id, !watching).await?;
    let (watching, muted) = watch_state(&db, id, me.id).await?;
    Ok(Json(json!({ "watching": watching, "muted": muted })))
}
