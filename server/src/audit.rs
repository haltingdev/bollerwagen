//! Audit log: writing, `diff`, the list (`GET /api/audit`) and the search in it.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteExecutor, SqlitePool};

use crate::search::{Doc, Hit};
use crate::{ApiError, AppState, auth, dates};

/// One log entry. `write`, `write_subject` and `write_changes` cover the common cases.
#[derive(Default)]
pub struct Entry<'a> {
    pub actor: Option<(i64, &'a str)>,
    pub action: &'a str,
    pub entity_type: &'a str,
    pub entity_id: Option<String>,
    /// also shows the entry in the history of this subject
    pub subject_id: Option<i64>,
    pub summary: &'a str,
    /// `{ field: [before, after] }`; empty is stored as `NULL`
    pub changes: Option<&'a Map<String, Value>>,
}

impl Entry<'_> {
    pub async fn write(self, db: impl SqliteExecutor<'_>) -> Result<(), sqlx::Error> {
        let changes = self.changes.filter(|c| !c.is_empty()).map(|c| Value::Object(c.clone()).to_string());
        sqlx::query("INSERT INTO audit_log (at, actor_id, actor_name, action, entity_type, entity_id, subject_id, summary, changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(crate::iso_now())
            .bind(self.actor.map(|a| a.0))
            .bind(self.actor.map(|a| a.1))
            .bind(self.action)
            .bind(self.entity_type)
            .bind(self.entity_id)
            .bind(self.subject_id)
            .bind(self.summary)
            .bind(changes)
            .execute(db)
            .await?;
        Ok(())
    }
}

/// Entry without `changes` and `subject_id`; also takes a transaction
pub async fn write(
    db: impl SqliteExecutor<'_>,
    actor: Option<(i64, &str)>,
    action: &str,
    entity_type: &str,
    entity_id: Option<String>,
    summary: &str,
) -> Result<(), sqlx::Error> {
    Entry { actor, action, entity_type, entity_id, summary, ..Default::default() }.write(db).await
}

/// Entry about a subject (comment, attachment): also appears in its history
pub async fn write_subject(
    db: &SqlitePool,
    actor: Option<(i64, &str)>,
    action: &str,
    entity_type: &str,
    entity_id: Option<String>,
    subject_id: i64,
    summary: &str,
) -> Result<(), sqlx::Error> {
    Entry { actor, action, entity_type, entity_id, subject_id: Some(subject_id), summary, changes: None }.write(db).await
}

/// Entry with changes `{ field: [before, after] }`; empty changes are stored as `NULL`
pub async fn write_changes(
    db: impl SqliteExecutor<'_>,
    actor: Option<(i64, &str)>,
    action: &str,
    entity_type: &str,
    entity_id: Option<String>,
    summary: &str,
    changes: Option<&Map<String, Value>>,
) -> Result<(), sqlx::Error> {
    Entry { actor, action, entity_type, entity_id, summary, changes, ..Default::default() }.write(db).await
}

/// What stands in the log in place of a name that was deleted
const FORGOTTEN: &str = "[gelöscht]";

/// After the data behind an entry was deleted for good (an application, a child, a family): the log keeps that
/// something happened and who did it, but neither the names nor the values that changed. Notifications that lead to
/// the deleted thing go as well: their titles name it. `links`: paths in the app, with or without a query behind.
pub async fn forget(
    c: &mut sqlx::SqliteConnection,
    entity_type: &str,
    entity_id: i64,
    names: &[&str],
    links: &[String],
) -> Result<(), sqlx::Error> {
    // longest first, so that a full name goes before its parts
    let mut names: Vec<&str> = names.iter().map(|n| n.trim()).filter(|n| n.chars().count() >= 2).collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    let rows: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, summary, actor_name FROM audit_log WHERE entity_type = ? AND entity_id = ?")
            .bind(entity_type)
            .bind(entity_id.to_string())
            .fetch_all(&mut *c)
            .await?;
    let mut docs = Vec::new();
    for (id, summary, actor) in rows {
        let clean = names.iter().fold(summary, |text, name| text.replace(name, FORGOTTEN));
        sqlx::query("UPDATE audit_log SET summary = ?, changes = NULL WHERE id = ?").bind(&clean).bind(id).execute(&mut *c).await?;
        docs.push(Doc { id, title: clean, text: vec![actor] });
    }
    // the index of the log is only appended to: without this the old text would stay findable
    crate::search::replace(c, "protokoll", &docs).await?;
    for link in links {
        sqlx::query("DELETE FROM notifications WHERE link = ?1 OR substr(link, 1, length(?1) + 1) = ?1 || '?'")
            .bind(link)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// Changed fields: only keys of `after`, compared as JSON, missing as null
pub fn diff(before: &Map<String, Value>, after: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (k, b) in after {
        let a = before.get(k).unwrap_or(&Value::Null);
        if a != b {
            out.insert(k.clone(), json!([a, b]));
        }
    }
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditQuery {
    entity_type: Option<String>,
    entity_id: Option<String>,
    before: Option<String>,
}

/// GET /api/audit – newest first, at most 100 (`audit.view`)
pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    q: Result<Query<AuditQuery>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "audit.view").await?;
    let Query(q) = q.map_err(|_| ApiError::new(400, "Ungültige Eingabe"))?;
    let before = match q.before.as_deref() {
        None | Some("") => None,
        Some(b) => Some(b.trim().parse::<i64>().map_err(|_| ApiError::new(400, "before: Ganze Zahl erwartet"))?),
    };
    type Row = (i64, String, Option<i64>, Option<String>, String, String, Option<String>, Option<i64>, String, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT id, at, actor_id, actor_name, action, entity_type, entity_id, subject_id, summary, changes FROM audit_log \
         WHERE (?1 IS NULL OR entity_type = ?1) AND (?2 IS NULL OR entity_id = ?2) AND (?3 IS NULL OR id < ?3) ORDER BY id DESC LIMIT 100",
    )
    .bind(q.entity_type.filter(|s| !s.is_empty()))
    .bind(q.entity_id.filter(|s| !s.is_empty()))
    .bind(before)
    .fetch_all(&db)
    .await?;
    Ok(Json(Value::Array(
        rows.into_iter()
            .map(|(id, at, actor_id, actor_name, action, entity_type, entity_id, subject_id, summary, changes)| {
                json!({
                    "id": id, "at": at, "actorId": actor_id, "actorName": actor_name, "action": action, "entityType": entity_type,
                    "entityId": entity_id, "subjectId": subject_id, "summary": summary,
                    "changes": changes.and_then(|c| serde_json::from_str::<Value>(&c).ok()),
                })
            })
            .collect(),
    )))
}

/// Search index of the log. It is only appended to, so an update loads only new entries.
pub async fn search_documents(db: &SqlitePool, after: i64) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, summary, actor_name FROM audit_log WHERE id > ?").bind(after).fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, summary, actor)| Doc { id, title: summary, text: vec![actor] }).collect())
}

/// Search in the log: newest first, only with `audit.view` like the page
pub async fn search_hits(db: &SqlitePool, me: &auth::SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.permissions.contains(&"audit.view") || ids.is_empty() {
        return Ok(vec![]);
    }
    let list = ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
    let rows: Vec<(i64, String, String, Option<String>)> =
        sqlx::query_as(AssertSqlSafe(format!("SELECT id, at, summary, actor_name FROM audit_log WHERE id IN ({list}) ORDER BY id DESC")))
            .fetch_all(db)
            .await?;
    Ok(rows
        .into_iter()
        .map(|(id, at, summary, actor)| Hit {
            id,
            title: summary,
            subtitle: Some(format!(
                "{} · {}",
                dates::instant(&at).map(|t| dates::german(dates::berlin(t).date())).unwrap_or_default(),
                actor.as_deref().unwrap_or("System")
            )),
            link: format!("/protokoll?eintrag={id}"),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diff_keeps_only_changed_fields() {
        let before = json!({ "a": 1, "b": [1, 2], "c": "x" });
        let after = json!({ "a": 1, "b": [2, 1], "d": null, "e": true });
        let d = diff(before.as_object().unwrap(), after.as_object().unwrap());
        assert_eq!(Value::Object(d), json!({ "b": [[1, 2], [2, 1]], "e": [null, true] }));
    }
}
