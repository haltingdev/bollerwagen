//! `/api/v1`: the operations as REST. One handler for all paths, because the paths come from the catalogue.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::header::{ACCEPT, CONTENT_DISPOSITION, CONTENT_LENGTH, CONTENT_TYPE};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use fundament_files::content_disposition;
use serde_json::{Map, Value, json};
use sqlx::SqlitePool;

use super::catalog::{Operation, find};
use super::csv::to_csv;
use super::run::{Context, Done, Refused, run};
use super::{first_values, openapi, tokens};
use crate::auth::SessionUser;
use crate::{ApiError, AppState, calendar, organisation, validate};

#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    Csv,
    Ics,
}

/// Lists also as CSV (spreadsheets): `?format=csv` or `Accept: text/csv`; the calendar as `?format=ics`
fn wanted(format: Option<&str>, accept: &str) -> Option<Format> {
    if format == Some("csv") || accept.starts_with("text/csv") {
        Some(Format::Csv)
    } else if format == Some("ics") || accept.starts_with("text/calendar") {
        Some(Format::Ics)
    } else {
        None
    }
}

/// ANY /api/v1/{*path}
pub async fn serve(
    State(state): State<AppState>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    Query(query): Query<Vec<(String, String)>>,
    body: Bytes,
) -> Response {
    answer(&state, &method, &uri, &headers, query, &body).await.unwrap_or_else(|r| r)
}

fn failed(e: impl Into<ApiError>) -> Response {
    e.into().into_response()
}

async fn answer(
    state: &AppState,
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
    query: Vec<(String, String)>,
    body: &Bytes,
) -> Result<Response, Response> {
    let db = state.db().await;
    let caller = tokens::caller(state, &db, headers).await?;
    let path = uri.path();
    let path = path.strip_prefix("/api").unwrap_or(path).strip_prefix("/v1").unwrap_or(path);
    let method = if method == Method::HEAD { "GET" } else { method.as_str() };
    if method == "GET" && path == "/openapi.json" {
        let kita = organisation::profile(&db).await.map_err(failed)?;
        return Ok(Json(openapi::document(&format!("{}/api/v1", state.app_url), kita["name"].as_str().unwrap_or_default())).into_response());
    }
    let (op, params) = find(method, path).ok_or_else(|| failed(ApiError::not_found("Nicht gefunden")))?;
    let caller = caller.ok_or_else(|| tokens::missing(state))?;

    let header = |name| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default();
    let mut query = first_values(query);
    let format = query.remove("format");
    let format = if op.reads() { wanted(format.as_deref(), header(ACCEPT)) } else { None };
    let mut input: Map<String, Value> = if op.reads() || op.method == "DELETE" {
        query.into_iter().map(|(k, v)| (k, json!(v))).collect()
    } else {
        match serde_json::from_slice(body) {
            Ok(Value::Object(m)) => m,
            Err(_) if header(CONTENT_LENGTH) != "0" && header(CONTENT_TYPE).contains("json") => {
                return Err(failed(ApiError::bad_request("Ungültiges JSON")));
            }
            _ => Map::new(),
        }
    };
    input.extend(params.into_iter().map(|(k, v)| (k.to_string(), json!(v))));

    let ctx = Context { state, db: &db, user: &caller.user, read_only: caller.read_only, limited: caller.limited };
    let done = run(op, &Value::Object(input), &ctx).await.map_err(|e| refused(e, true))?;
    if let Some(f) = format {
        return formatted(state, &db, &caller.user, op, &done, f, &op.name).await.map_err(IntoResponse::into_response);
    }
    let status = StatusCode::from_u16(done.status).unwrap_or(StatusCode::OK);
    Ok(if status == StatusCode::NO_CONTENT { status.into_response() } else { (status, Json(done.body)).into_response() })
}

/// `{ error, issues? }`
pub fn refused(e: Refused, with_issues: bool) -> Response {
    match e {
        Refused::Error(e) => e.into_response(),
        Refused::Input(issues) => {
            let mut body = json!({ "error": super::input::describe(&issues) });
            if with_issues {
                body["issues"] = issues.iter().map(super::input::Issue::to_json).collect();
            }
            (StatusCode::BAD_REQUEST, Json(body)).into_response()
        }
    }
}

/// Answer of a list as CSV or of the calendar as iCalendar
pub async fn formatted(
    state: &AppState,
    db: &SqlitePool,
    user: &SessionUser,
    op: &Operation,
    done: &Done,
    format: Format,
    filename: &str,
) -> Result<Response, ApiError> {
    let (text, kind, ext) = match format {
        Format::Ics if op.ics => {
            let date = |k: &str| validate::iso_date(k, done.input.get(k).and_then(Value::as_str).unwrap_or_default());
            let group = done.input.get("groupId").and_then(Value::as_i64);
            (calendar::ics(state, db, user, date("from")?, date("to")?, group).await?, "text/calendar; charset=utf-8", "ics")
        }
        Format::Ics => return Err(ApiError::new(406, "iCalendar gibt es nur für den Kalender")),
        Format::Csv => {
            let rows = done.body.as_array().ok_or_else(|| ApiError::new(406, "CSV gibt es nur für Listen"))?;
            (to_csv(rows), "text/csv; charset=utf-8", "csv")
        }
    };
    let mut res = text.into_response();
    let name = content_disposition(&format!("{filename}.{ext}"), false);
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(kind));
    res.headers_mut().insert(CONTENT_DISPOSITION, HeaderValue::from_str(&name).map_err(ApiError::internal)?);
    Ok(res)
}
