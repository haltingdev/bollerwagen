//! Hints: things a person should deal with now (banner at the top of the overview). Not stored, but derived from the
//! current state each time.
//!
//! Every source belongs to a module, has one line in `items` and checks the rights itself.

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use serde::Serialize;
use sqlx::SqlitePool;

use crate::auth::{SessionUser, require_user};
use crate::search::compare_de;
use crate::{ApiError, AppState};

#[derive(Serialize)]
pub struct Action {
    pub label: String,
    /// POST to this API path (without /api)
    pub path: String,
}

#[derive(Serialize)]
pub struct Item {
    /// unique across all sources, e.g. "duty.needed:8"
    pub id: String,
    /// area the interface reloads after an action (e.g. "duties")
    pub source: &'static str,
    /// warning or info
    pub tone: &'static str,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<Action>,
    /// ISO date; `null` when there is none
    pub due: Option<String>,
}

async fn items(db: &SqlitePool, me: &SessionUser) -> Result<Vec<Item>, ApiError> {
    let off = crate::settings::modules_off(db).await?;
    let on = |module: &str| !off.iter().any(|m| m == module);
    let mut out: Vec<Item> = Vec::new();
    if on("elterndienste") {
        out.extend(crate::duties::attention(db, me).await?);
    }
    if on("mitteilungen") {
        out.extend(crate::announcements::attention(db, me).await?);
    }
    if on("planung") {
        out.extend(crate::planning::attention(db, me).await?);
    }
    sort(&mut out);
    Ok(out)
}

/// By due date (those without come last), then title
fn sort(items: &mut [Item]) {
    let due = |i: &Item| i.due.clone().unwrap_or_else(|| "9999".into());
    items.sort_by(|a, b| due(a).cmp(&due(b)).then_with(|| compare_de(&a.title, &b.title)));
}

/// GET /api/attention
pub async fn get(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Vec<Item>>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    Ok(Json(items(&db, &me).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn earliest_due_first() {
        let item = |title: &str, due: Option<&str>| Item {
            id: title.into(),
            source: "x",
            tone: "info",
            title: title.into(),
            text: None,
            link: None,
            action: Some(Action { label: "Ok".into(), path: "/x".into() }),
            due: due.map(Into::into),
        };
        let mut v = [item("b", None), item("Ä", None), item("spät", Some("2027-02-01")), item("früh", Some("2027-01-01"))];
        sort(&mut v);
        assert_eq!(v.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), ["früh", "spät", "Ä", "b"]);
        assert_eq!(serde_json::to_value(&v[2]).unwrap()["due"], serde_json::Value::Null);
    }
}
