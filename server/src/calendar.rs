//! Calendar: modules supply uniform items and check the rights themselves; the calendar only knows the list of sources.
//! Plus the download as .ics and the personal feed.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use fundament_files::content_disposition;
use jiff::civil::Date;
use rand_core::{OsRng, RngCore};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::auth::{SessionUser, hash_token, load_user, require_permission};
use crate::dates::{add_days, today};
use crate::search::compare_de;
use crate::validate::Params;
use crate::{ApiError, AppState, ical, iso_now, organisation};

#[derive(Serialize, Clone, Debug)]
pub struct Ref {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub id: i64,
}

/// An item; dates as YYYY-MM-DD as in the database
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    /// unique across all sources, e.g. "event:12:2027-03-01"
    pub id: String,
    /// feiertag, schliesszeit, termin, urlaub, dienst, elterndienst, aufgabe, hospitation
    pub kind: &'static str,
    pub title: String,
    pub start_date: String,
    /// inclusive
    pub end_date: String,
    pub all_day: bool,
    /// Time and place: outer `None` leaves the field out, `Some(None)` sends `null`; which one depends on the source
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_time: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_time: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<Option<String>>,
    /// groups concerned (empty = the whole kita)
    pub group_ids: Vec<i64>,
    /// tags (of events)
    pub tags: Vec<String>,
    /// only visible to those involved
    #[serde(skip_serializing_if = "Option::is_none")]
    pub private: Option<bool>,
    /// e.g. "beantragt" for leave
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// where it comes from, for opening and editing
    #[serde(rename = "ref", skip_serializing_if = "Option::is_none")]
    pub source: Option<Ref>,
}

/// All items of the areas switched on in this range that `user` may see
pub async fn items(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let off = crate::settings::modules_off(db).await?;
    let on = |module: &str| !off.iter().any(|m| m == module);
    let mut out: Vec<Item> = Vec::new();
    if on("urlaub") {
        out.extend(crate::vacation::calendar(db, user, from, to).await?);
    }
    if on("dienstplan") {
        out.extend(crate::roster::calendar(db, user, from, to).await?);
    }
    if on("termine") {
        out.extend(crate::events::calendar(db, user, from, to).await?);
    }
    if on("elterndienste") {
        out.extend(crate::duties::calendar(db, user, from, to).await?);
    }
    if on("aufgaben") {
        out.extend(crate::tasks::calendar(db, user, from, to).await?);
    }
    if on("akquise") {
        out.extend(crate::admissions::calendar(db, user, from, to).await?);
    }
    if on("personal") {
        out.extend(crate::hiring::calendar(db, user, from, to).await?);
    }
    if on("gespraeche") {
        out.extend(crate::reviews::calendar(db, user, from, to).await?);
    }
    sort(&mut out);
    Ok(out)
}

/// By day, time (all day first), title
fn sort(items: &mut [Item]) {
    items.sort_by(|a, b| {
        (&a.start_date, a.start_time.iter().flatten().next())
            .cmp(&(&b.start_date, b.start_time.iter().flatten().next()))
            .then_with(|| compare_de(&a.title, &b.title))
    });
}

// --- iCalendar ---------------------------------------------------------------------------

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "termin" => "Termin",
        "schliesszeit" => "Schließzeit",
        "feiertag" => "Feiertag",
        "urlaub" => "Urlaub",
        "dienst" => "Dienst",
        "elterndienst" => "Familiendienst",
        "aufgabe" => "Aufgabe",
        _ => "Hospitation/Kennenlernen",
    }
}

/// Items as iCalendar. No text from descriptions: feeds and downloads often end up at Google or Apple – only the
/// kind and a link into the app.
fn to_ics(app_url: &str, kita: &str, items: Vec<Item>) -> String {
    let events: Vec<ical::Event> = items
        .into_iter()
        .map(|i| {
            let label = kind_label(i.kind);
            let link = i.source.as_ref().and_then(|r| match r.kind {
                "event" => Some(format!("{app_url}/kalender?termin={}", r.id)),
                "duty_slot" => Some(format!("{app_url}/dienste?dienst={}", r.id)),
                _ => None,
            });
            let private = (i.private == Some(true)).then(|| "nur für Beteiligte".to_string());
            ical::Event {
                // never change the suffix: calendars recognise an entry by its UID and would show it twice
                uid: format!("{}@bollerwagen", i.id),
                title: if i.status.as_deref() == Some("beantragt") { format!("{} (beantragt)", i.title) } else { i.title },
                start_date: i.start_date,
                end_date: i.end_date,
                all_day: i.all_day,
                start_time: i.start_time.flatten(),
                end_time: i.end_time.flatten(),
                location: i.location.flatten(),
                description: Some([Some(label.to_string()), private, link].into_iter().flatten().collect::<Vec<_>>().join("\n")),
                categories: std::iter::once(label.to_string()).chain(i.tags).collect(),
            }
        })
        .collect();
    ical::render(kita, &events, jiff::Timestamp::now())
}

async fn kita_name(db: &SqlitePool) -> Result<String, sqlx::Error> {
    Ok(organisation::profile(db).await?["name"].as_str().unwrap_or_default().to_string())
}

/// Calendar of a person as iCalendar for the public API, optionally one group (plus items for everyone). The caller has
/// checked the permission.
pub async fn ics(
    state: &AppState,
    db: &SqlitePool,
    user: &SessionUser,
    from: Date,
    to: Date,
    group: Option<i64>,
) -> Result<String, sqlx::Error> {
    let mut items = items(db, user, &from.to_string(), &to.to_string()).await?;
    if let Some(id) = group {
        items.retain(|i| i.group_ids.is_empty() || i.group_ids.contains(&id));
    }
    Ok(to_ics(&state.app_url, &kita_name(db).await?, items))
}

fn ics_response(body: String, disposition: &str, cache: &'static str) -> Result<Response, ApiError> {
    let mut res = body.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/calendar; charset=utf-8"));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(disposition).map_err(ApiError::internal)?);
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    Ok(res)
}

// --- Routes ------------------------------------------------------------------------------

type Queries = Query<HashMap<String, String>>;

/// Range of the feed: 60 days back, one year ahead
const FEED_PAST_DAYS: i32 = 60;
const FEED_FUTURE_DAYS: i32 = 365;

/// `from` and `to`, at most a whole year (year view)
fn range(p: &Params) -> Result<(Date, Date), ApiError> {
    let (from, to) = (p.date("from")?, p.date("to")?);
    if to < from || to > add_days(from, 366) {
        return Err(ApiError::new(400, "Zeitraum höchstens ein Jahr"));
    }
    Ok((from, to))
}

/// GET /api/calendar?from=&to=
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Vec<Item>>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    let (from, to) = range(&Params(&q))?;
    Ok(Json(items(&db, &me, &from.to_string(), &to.to_string()).await?))
}

/// GET /api/calendar/export.ics?from=&to=&groupId= – download, optionally one group (plus items for everyone)
pub async fn export(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    let p = Params(&q);
    let group_id = p.opt_id("groupId")?.filter(|g| *g != 0);
    let (from, to) = range(&p)?;
    let mut items = items(&db, &me, &from.to_string(), &to.to_string()).await?;
    let mut group = String::new();
    if let Some(id) = group_id {
        let name: Option<String> = sqlx::query_scalar("SELECT name FROM groups WHERE id = ?").bind(id).fetch_optional(&db).await?;
        group = format!(" {}", name.ok_or_else(|| ApiError::new(404, "Gruppe nicht gefunden"))?);
        items.retain(|i| i.group_ids.is_empty() || i.group_ids.contains(&id));
    }
    let file = content_disposition(&format!("Kalender{group} {from} bis {to}.ics"), false);
    ics_response(to_ics(&state.app_url, &kita_name(&db).await?, items), &file, "private, no-store")
}

/// GET /api/calendar/feed – state of the feed (the link itself is only shown when it is created)
pub async fn feed(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT created_at, last_used_at FROM calendar_feeds WHERE user_id = ?").bind(me.id).fetch_optional(&db).await?;
    Ok(Json(match row {
        Some((created, used)) => json!({ "active": true, "createdAt": created, "lastUsedAt": used }),
        None => json!({ "active": false }),
    }))
}

/// POST /api/calendar/feed – create or renew the link; the old one stops working
pub async fn create_feed(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    let mut raw = [0u8; 24];
    OsRng.fill_bytes(&mut raw);
    let token = URL_SAFE_NO_PAD.encode(raw);
    let now = iso_now();
    sqlx::query(
        "INSERT INTO calendar_feeds (user_id, token_hash, created_at) VALUES (?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL",
    )
    .bind(me.id)
    .bind(hash_token(&token))
    .bind(&now)
    .execute(&db)
    .await?;
    let url = format!("{}/api/ical/{token}.ics", state.app_url);
    let bare = url.strip_prefix("https:").or_else(|| url.strip_prefix("http:")).unwrap_or(&url);
    let webcal = if bare.len() == url.len() { url.clone() } else { format!("webcal:{bare}") };
    Ok(Json(json!({ "url": url, "webcal": webcal, "createdAt": now })))
}

/// DELETE /api/calendar/feed
pub async fn delete_feed(State(state): State<AppState>, headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "calendar.view").await?;
    sqlx::query("DELETE FROM calendar_feeds WHERE user_id = ?").bind(me.id).execute(&db).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/ical/{token}.ics – calendar apps fetch the feed without a session. The secret token stands for the
/// person; content and rights are those of the calendar in the app.
pub async fn public_feed(State(state): State<AppState>, Path(file): Path<String>) -> Result<Response, ApiError> {
    let db = state.db().await;
    let missing = || ApiError::new(404, "Kalender nicht gefunden");
    let token = file.strip_suffix(".ics").unwrap_or(&file);
    if token.len() < 20 {
        return Err(missing());
    }
    let user_id: Option<i64> =
        sqlx::query_scalar("SELECT user_id FROM calendar_feeds WHERE token_hash = ?").bind(hash_token(token)).fetch_optional(&db).await?;
    let user = load_user(&db, user_id.ok_or_else(missing)?).await?.filter(|u| u.can("calendar.view")).ok_or_else(missing)?;
    sqlx::query("UPDATE calendar_feeds SET last_used_at = ? WHERE user_id = ?").bind(iso_now()).bind(user.id).execute(&db).await?;
    let t = today();
    let items = items(&db, &user, &add_days(t, -FEED_PAST_DAYS).to_string(), &add_days(t, FEED_FUTURE_DAYS).to_string()).await?;
    ics_response(to_ics(&state.app_url, &kita_name(&db).await?, items), "inline; filename=\"kita.ics\"", "private, max-age=300")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorted_by_day_time_title() {
        let item = |title: &str, day: &str, time: Option<&str>| Item {
            id: title.into(),
            kind: "termin",
            title: title.into(),
            start_date: day.into(),
            end_date: day.into(),
            all_day: time.is_none(),
            start_time: time.map(|t| Some(t.into())),
            end_time: None,
            location: None,
            group_ids: vec![],
            tags: vec![],
            private: None,
            status: None,
            source: Some(Ref { kind: "event", id: 1 }),
        };
        let mut v = [
            item("Zoo", "2027-01-02", None),
            item("spät", "2027-01-01", Some("10:00")),
            item("b", "2027-01-01", None),
            item("Ä", "2027-01-01", None),
        ];
        sort(&mut v);
        assert_eq!(v.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), ["Ä", "b", "spät", "Zoo"]);
        let json = serde_json::to_value(&v[0]).unwrap();
        assert_eq!(json["ref"], serde_json::json!({ "type": "event", "id": 1 }));
        assert!(json.get("startTime").is_none() && json["allDay"] == true);
    }
}
