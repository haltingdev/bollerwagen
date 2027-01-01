//! Subscription of a hosted kita, optional like the interface to a hosting platform (ADR 33).
//!
//! With `SUBSCRIPTION_URL` and `SUBSCRIPTION_TOKEN` the kita asks its provider every ten minutes until when it may be
//! written to. After that date it can only be read: [`gate`] refuses writing requests. Prices, payment and the dates
//! themselves are the provider's; here nobody types in payment data.

use std::sync::{Arc, RwLock};
use std::time::Duration;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use jiff::Timestamp;
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::{ApiError, AppState, auth};

/// How often the provider is asked
pub const INTERVAL: Duration = Duration::from_secs(10 * 60);
/// The last answer in `app_settings`, so that a restart during an outage changes nothing
const KEY: &str = "subscription";

const READ_ONLY: &str = "Eure Kita-App ist zurzeit im Lesemodus, weil kein gültiges Abo besteht. Alle Daten sind noch da und können exportiert werden, Änderungen sind aber erst mit einem Abo wieder möglich.";
/// For people outside: the kita's subscription is none of their business
const READ_ONLY_PUBLIC: &str = "Das geht hier zurzeit leider nicht. Bitte wenden Sie sich direkt an die Kita.";
const UNREACHABLE: &str = "Die Abo-Verwaltung ist gerade nicht erreichbar. Bitte versucht es in ein paar Minuten noch einmal.";

/// What the provider answers. Unknown fields are ignored, so that it can add some.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Answer {
    phase: Phase,
    read_only_from: Option<Timestamp>,
    trial_ends_at: Option<Timestamp>,
    period_end: Option<Timestamp>,
    #[serde(default)]
    cancelled: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Trial,
    TrialExpired,
    Active,
    PastDue,
    Unpaid,
    Canceled,
    Free,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Known {
    #[serde(flatten)]
    answer: Answer,
    checked_at: Timestamp,
}

impl Known {
    /// Counts only when the provider was asked after the date: whoever has paid in the meantime is not locked out
    /// because the provider cannot be reached.
    fn read_only(&self) -> bool {
        self.answer.read_only_from.is_some_and(|from| from <= self.checked_at)
    }
}

pub struct Subscription {
    url: Url,
    token: String,
    client: Client,
    known: RwLock<Option<Known>>,
}

/// None without the variables; only one of them, or an address without https in production, stops the start
pub fn from_env(get: impl Fn(&str) -> Option<String>, production: bool, client: &Client) -> Result<Option<Arc<Subscription>>, String> {
    let var = |k: &str| get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let (url, token) = match (var("SUBSCRIPTION_URL"), var("SUBSCRIPTION_TOKEN")) {
        (None, None) => return Ok(None),
        (Some(u), Some(t)) => (u, t),
        _ => return Err("SUBSCRIPTION_URL and SUBSCRIPTION_TOKEN belong together, one of them is missing".into()),
    };
    let url = Url::parse(&url).map_err(|_| "SUBSCRIPTION_URL is not an address".to_string())?;
    if url.scheme() != "https" && (production || url.scheme() != "http") {
        return Err("SUBSCRIPTION_URL has to start with https://".into());
    }
    Ok(Some(Arc::new(Subscription { url, token, client: client.clone(), known: RwLock::default() })))
}

impl Subscription {
    fn known(&self) -> Option<Known> {
        self.known.read().expect("subscription").clone()
    }

    /// The last answer from the database, at the start
    pub async fn load(&self, db: &SqlitePool) -> Result<(), sqlx::Error> {
        let row: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?").bind(KEY).fetch_optional(db).await?;
        *self.known.write().expect("subscription") = row.and_then(|v| serde_json::from_str(&v).ok());
        Ok(())
    }

    /// Asks the provider. If that fails, the last answer stays.
    pub async fn refresh(&self, db: &SqlitePool) -> Result<(), String> {
        let asked = Timestamp::now();
        let req = self.client.get(self.url.clone());
        let known = Known { answer: self.send(req).await?, checked_at: asked };
        let value = serde_json::to_string(&known).map_err(|e| e.to_string())?;
        sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
            .bind(KEY)
            .bind(value)
            .execute(db)
            .await
            .map_err(|e| format!("database: {e}"))?;
        *self.known.write().expect("subscription") = Some(known);
        Ok(())
    }

    async fn send<T: serde::de::DeserializeOwned>(&self, req: reqwest::RequestBuilder) -> Result<T, String> {
        let res = req
            .bearer_auth(&self.token)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("subscription service not reachable: {}", e.without_url()))?;
        if !res.status().is_success() {
            return Err(format!("subscription service answers {}", res.status().as_u16()));
        }
        res.json().await.map_err(|_| "answer of the subscription service is unreadable".into())
    }

    /// Address of the page for booking and paying, valid for a short time
    async fn open(&self, children: i64) -> Result<String, String> {
        #[derive(Deserialize)]
        struct Opened {
            url: String,
        }
        let mut url = self.url.clone();
        url.path_segments_mut().map_err(|()| "SUBSCRIPTION_URL has no path")?.pop_if_empty().push("session");
        let opened: Opened = self.send(self.client.post(url).json(&json!({ "children": children }))).await?;
        // people are sent there: only to the provider itself
        if !Url::parse(&opened.url).is_ok_and(|u| u.origin() == self.url.origin()) {
            return Err("subscription service names an address that is not its own".into());
        }
        Ok(opened.url)
    }
}

/// For `GET /api/settings`: everybody hears whether the kita can only be read, the rest only those who take care of it.
/// None without a provider, and as long as it has never answered.
pub fn for_settings(state: &AppState, details: bool) -> Option<Value> {
    let known = state.subscription.as_ref()?.known()?;
    let read_only = known.read_only();
    let mut v = if details { json!(known) } else { json!({}) };
    v["readOnly"] = json!(read_only);
    Some(v)
}

/// Writing that stays possible while the kita can only be read: signing in, setting up, booking, and everything that
/// takes access or data away, because that must not depend on a payment
fn stays_possible(method: &Method, path: &str) -> bool {
    let path = path.strip_prefix("/api").unwrap_or(path);
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    match parts.as_slice() {
        // creates an account
        ["auth", "register"] => false,
        ["auth" | "setup" | "subscription" | "__test", ..] => true,
        // reading through an assistant is a POST, too; its tools come through here again with their own path
        ["mcp"] | ["oauth", "token" | "revoke"] | ["settings", "backup"] => true,
        ["notifications", "read-all"] | ["notifications", _, "read"] | ["notifications", "push", "devices", "remove"] => true,
        // people outside withdraw their application
        ["admissions" | "hiring", "public", "status", _, "withdraw"] => true,
        // switching off an account is a PATCH
        ["users", _] => *method == Method::DELETE || *method == Method::PATCH,
        ["integrations", "tokens", _] | ["invite-links", _] => *method == Method::DELETE,
        _ => false,
    }
}

/// Error while the kita can only be read
pub fn writable(state: &AppState) -> Result<(), ApiError> {
    match state.subscription.as_ref().and_then(|s| s.known()) {
        Some(k) if k.read_only() => Err(ApiError::forbidden(READ_ONLY)),
        _ => Ok(()),
    }
}

/// Refuses writing while the kita can only be read. Background jobs go on: retention periods still apply.
pub async fn gate(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let reads = req.method().is_safe() || req.method().as_str() == "QUERY";
    if !reads
        && !stays_possible(req.method(), req.uri().path())
        && let Err(e) = writable(&state)
    {
        let public = req.uri().path().contains("/public/");
        return if public { ApiError::forbidden(READ_ONLY_PUBLIC) } else { e }.into_response();
    }
    next.run(req).await
}

/// The provider's access for the routes; 404 without one
fn provider(state: &AppState) -> Result<&Subscription, ApiError> {
    state.subscription.as_deref().ok_or_else(|| ApiError::not_found("Diese Kita hat kein Abo, das sich hier verwalten lässt."))
}

fn unreachable(e: String) -> ApiError {
    tracing::warn!(error = %e, "Subscription");
    ApiError::new(502, UNREACHABLE)
}

/// POST /api/subscription/refresh (`settings.manage`) – asks the provider now, for example after a booking
pub async fn refresh(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    provider(&state)?.refresh(&db).await.map_err(unreachable)?;
    Ok(Json(for_settings(&state, true).unwrap_or_default()))
}

/// POST /api/subscription/session (`settings.manage`) – address of the provider's page for booking and paying. It gets
/// the number of children, which decides about the price.
pub async fn session(
    State(state): State<AppState>,
    headers: HeaderMap,
    _: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let children = crate::product::children_in_care(&db).await?;
    let url = provider(&state)?.open(children).await.map_err(unreachable)?;
    Ok(Json(json!({ "url": url })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(from: Option<&str>, checked: &str) -> Known {
        let answer: Answer = serde_json::from_value(
            json!({ "phase": "trial", "readOnlyFrom": from, "trialEndsAt": from, "periodEnd": null, "somethingNew": 1 }),
        )
        .unwrap();
        Known { answer, checked_at: checked.parse().unwrap() }
    }

    #[test]
    fn an_old_answer_locks_nobody_out() {
        let end = Some("2027-02-01T00:00:00Z");
        assert!(!known(end, "2027-01-31T23:59:00Z").read_only());
        assert!(known(end, "2027-02-01T00:00:00Z").read_only());
        assert!(!known(None, "2027-02-01T00:00:00Z").read_only());
    }

    #[test]
    fn what_stays_possible() {
        let can = |m: Method, p: &str| stays_possible(&m, p);
        for p in ["/auth/login", "/api/auth/logout", "/auth/link/verify", "/setup", "/subscription/session", "/mcp", "/oauth/token"] {
            assert!(can(Method::POST, p), "{p}");
        }
        assert!(can(Method::POST, "/notifications/7/read"));
        assert!(can(Method::PATCH, "/users/3") && can(Method::DELETE, "/users/3") && can(Method::DELETE, "/integrations/tokens/3"));
        assert!(can(Method::POST, "/hiring/public/status/abc/withdraw"));
        for p in [
            "/auth/register",
            "/users",
            "/users/3/roles",
            "/integrations/tokens",
            "/v1/tasks",
            "/hiring/public/apply",
            "/tasks",
            "/files",
            "/import",
        ] {
            assert!(!can(Method::POST, p), "{p}");
        }
        assert!(!can(Method::PATCH, "/settings") && !can(Method::DELETE, "/tasks/3"));
    }

    #[test]
    fn both_variables_or_none() {
        let env = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|p| p.0 == k).map(|p| p.1.to_string());
        let client = Client::new();
        let start = |pairs, production| from_env(env(pairs), production, &client).map(|s| s.is_some());
        assert_eq!(start(&[], true), Ok(false));
        assert_eq!(start(&[("SUBSCRIPTION_URL", "https://example.org/s"), ("SUBSCRIPTION_TOKEN", "t")], true), Ok(true));
        assert_eq!(start(&[("SUBSCRIPTION_URL", "http://localhost:1/s"), ("SUBSCRIPTION_TOKEN", "t")], false), Ok(true));
        assert!(start(&[("SUBSCRIPTION_URL", "http://example.org/s"), ("SUBSCRIPTION_TOKEN", "t")], true).is_err());
        assert!(start(&[("SUBSCRIPTION_URL", "https://example.org/s")], true).is_err());
        assert!(start(&[("SUBSCRIPTION_TOKEN", "t")], true).is_err());
    }
}
