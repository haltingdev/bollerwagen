//! Sick notes of the team.
//!
//! - Staff report themselves sick (also „Kind krank“), extend or shorten.
//! - Head and board (`sees_sickness`) report for others, see „krank“ instead of „abwesend“ and tick off the doctor's
//!   certificate.
//! - Stored as `leave_requests` with `kind = sick | child_sick`, valid at once. So calendar, roster, target time and
//!   overtime need no special cases.
//! - Certificate needed: for `sick` from the 4th calendar day (§ 5 EFZG), for `child_sick` from the 1st day
//!   (Kinderkrankengeld).

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Value, json};
use sqlx::SqliteConnection;

use crate::auth;
use crate::dates::{add_days, each_day, german, today};
use crate::leave_days::{Span, leave_days, number};
use crate::vacation::{
    Filter, IMMEDIATE, Listed, Queries, active_staff, db_date, german_range, is_active_staff, leaves, non_request_days, schedules_by_user,
    sees_sickness,
};
use crate::validate::{self, Obj, Params};
use crate::{ApiError, AppState, audit, vacation_notify as notify};

/// How far back and ahead one may report
const MAX_PAST_DAYS: i32 = 31;
const MAX_FUTURE_DAYS: i32 = 31;
const KINDS: &[&str] = &["sick", "child_sick"];

type Body = Result<Json<Value>, JsonRejection>;

/// Does this sick note need a doctor's certificate?
fn needs_sick_note(kind: &str, start: Date, end: Date) -> bool {
    kind == "child_sick" || each_day(start, end).take(4).count() > 3
}

struct Sick {
    /// `days`: working days by the work schedule, without holidays and closures
    listed: Listed,
    needs_note: bool,
}

impl Sick {
    fn to_json(&self) -> Value {
        let l = &self.listed.leave;
        json!({
            "id": l.id, "userId": l.user_id, "userName": l.user_name, "kind": l.kind, "startDate": l.start_date, "endDate": l.end_date,
            "comment": l.comment, "sickNote": l.sick_note, "needsSickNote": self.needs_note, "workdays": number(self.listed.days),
            "createdBy": l.created_by, "createdAt": l.created_at,
        })
    }
}

/// Valid sick notes with name, working days and state of the certificate
async fn list_sick(c: &mut SqliteConnection, f: Filter<'_>) -> Result<Vec<Sick>, sqlx::Error> {
    let rows = leaves(c, Filter { kinds: &["sick", "child_sick"], status: Some("genehmigt"), ..f }).await?;
    let excluded = non_request_days(c).await?;
    let schedules = schedules_by_user(c, &rows.iter().map(|r| r.user_id).collect::<Vec<_>>()).await?;
    rows.into_iter()
        .map(|mut leave| {
            (leave.start_half, leave.end_half) = (false, false);
            let span: Span = leave.span()?;
            let days = leave_days(&span, &excluded, schedules.get(&leave.user_id).map_or(&[][..], |v| v));
            Ok(Sick { needs_note: needs_sick_note(&leave.kind, span.start, span.end), listed: Listed { leave, days, minutes: None } })
        })
        .collect()
}

async fn get_sick(c: &mut SqliteConnection, id: i64) -> Result<Sick, ApiError> {
    list_sick(c, Filter { id: Some(id), ..Default::default() })
        .await?
        .pop()
        .ok_or_else(|| ApiError::new(404, "Krankmeldung nicht gefunden"))
}

fn check_range(start: Date, end: Date) -> Result<(), ApiError> {
    let now = today();
    if end < start {
        return Err(ApiError::new(400, "Ende liegt vor Beginn"));
    }
    if start < add_days(now, -MAX_PAST_DAYS) {
        return Err(ApiError::new(400, format!("Krankmeldungen höchstens {MAX_PAST_DAYS} Tage rückwirkend")));
    }
    if end > add_days(now, MAX_FUTURE_DAYS) {
        return Err(ApiError::new(400, format!("Höchstens {MAX_FUTURE_DAYS} Tage im Voraus")));
    }
    Ok(())
}

/// No two sick notes for the same days (leave may overlap: sick during leave)
async fn assert_no_overlap(c: &mut SqliteConnection, user_id: i64, start: Date, end: Date, except: Option<i64>) -> Result<(), ApiError> {
    let clash: Option<(String, String)> = sqlx::query_as("SELECT start_date, end_date FROM leave_requests WHERE user_id = ? AND kind IN ('sick', 'child_sick') AND status = 'genehmigt' AND start_date <= ? AND end_date >= ? AND id IS NOT ? LIMIT 1")
        .bind(user_id)
        .bind(end.to_string())
        .bind(start.to_string())
        .bind(except)
        .fetch_optional(c)
        .await?;
    match clash {
        Some((s, e)) => {
            Err(ApiError::new(409, format!("Für {} gibt es schon eine Krankmeldung – bitte diese verlängern.", german_range(&s, &e)?)))
        }
        None => Ok(()),
    }
}

fn sum<'a>(rows: impl Iterator<Item = &'a Sick>, kind: &str) -> Value {
    number(rows.filter(|s| s.listed.leave.kind == kind).map(|s| s.listed.days).sum::<f64>() + 0.0)
}

fn json_list<'a>(rows: impl Iterator<Item = &'a Sick>) -> Value {
    rows.map(Sick::to_json).collect()
}

/// GET /api/vacation/sick – one's own or (head/board) those of a person, with sums for the year
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let p = Params(&q);
    let user_id = p.opt_id("userId")?.unwrap_or(me.id);
    let y = p.opt_int("year", 2000, 2100)?.unwrap_or_else(|| today().year().into());
    if user_id != me.id && !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let mut c = db.acquire().await?;
    let entries = list_sick(&mut c, Filter { user_id: Some(user_id), ..Default::default() }.in_year(y)).await?;
    let now = today().to_string();
    Ok(Json(json!({
        "year": y,
        "entries": json_list(entries.iter()),
        // running today or beginning later, for „verlängern / wieder gesund“
        "current": entries.iter().find(|s| s.listed.leave.end_date >= now).map(Sick::to_json),
        "sickDays": sum(entries.iter(), "sick"),
        "childSickDays": sum(entries.iter(), "child_sick"),
    })))
}

/// GET /api/vacation/sick/overview – sick today, missing certificates, days per person in the year
pub async fn overview(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    if !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let now = today();
    let mut c = db.acquire().await?;
    let year = list_sick(&mut c, Filter::default().in_year(now.year().into())).await?;
    let recent = list_sick(&mut c, Filter { from: Some(add_days(now, -90).to_string()), ..Default::default() }).await?;
    let staff = active_staff(&mut c).await?;
    let now = now.to_string();
    let per_person: Value = staff
        .iter()
        .map(|(id, name)| {
            let mine = || year.iter().filter(|s| s.listed.leave.user_id == *id);
            json!({ "userId": id, "userName": name, "sickDays": sum(mine(), "sick"), "childSickDays": sum(mine(), "child_sick"), "reports": mine().count() })
        })
        .collect();
    Ok(Json(json!({
        "today": json_list(recent.iter().filter(|s| s.listed.leave.start_date <= now && s.listed.leave.end_date >= now)),
        "upcoming": json_list(recent.iter().filter(|s| s.listed.leave.start_date > now)),
        "missingSickNote": json_list(recent.iter().filter(|s| s.needs_note && !s.listed.leave.sick_note)),
        "perPerson": per_person,
    })))
}

/// POST /api/vacation/sick – without `userId` for oneself; default today until today
pub async fn report(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let user_id = o.opt_id("userId")?.unwrap_or(me.id);
    let kind = o.opt_enum("kind", KINDS, false)?.flatten().unwrap_or_else(|| "sick".into());
    let start = o.opt_date("startDate")?;
    let end = o.opt_date("endDate")?;
    let comment = validate::empty_to_null(o.opt_text_required("comment", 0, 500, "")?);
    let own = user_id == me.id;
    if own && !me.can("vacation.request") {
        return Err(ApiError::new(403, "Nur Mitarbeitende melden sich krank"));
    }
    if !own && !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung, andere krank zu melden"));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if !is_active_staff(&mut tx, user_id).await? {
        return Err(if own {
            ApiError::new(403, "Nur Mitarbeitende melden sich krank")
        } else {
            ApiError::new(404, "Mitarbeiter nicht gefunden")
        });
    }
    let start = start.unwrap_or_else(today);
    let end = end.unwrap_or(start);
    check_range(start, end)?;
    assert_no_overlap(&mut tx, user_id, start, end, None).await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO leave_requests (user_id, kind, start_date, end_date, status, comment, created_by) VALUES (?, ?, ?, ?, 'genehmigt', ?, ?) RETURNING id")
        .bind(user_id)
        .bind(kind)
        .bind(start.to_string())
        .bind(end.to_string())
        .bind(comment)
        .bind((!own).then_some(me.id))
        .fetch_one(&mut *tx)
        .await?;
    let created = get_sick(&mut tx, id).await?;
    tx.commit().await?;
    notify::sick(&state, &db, &created.listed, &me).await?;
    if !own {
        let summary = format!("Krankmeldung für {} eingetragen ({} – {})", created.listed.leave.user_name, german(start), german(end));
        audit::write(&db, Some((me.id, &me.name)), "sick.reported", "leave_request", Some(id.to_string()), &summary).await?;
    }
    Ok((StatusCode::CREATED, Json(created.to_json())).into_response())
}

/// PATCH /api/vacation/sick/{id} – extend/shorten (the person or head/board); tick off the certificate (only
/// head/board, not for themselves)
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let id = validate::path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let end = o.opt_date("endDate")?;
    let note = o.opt_bool("sickNote")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = get_sick(&mut tx, id).await?.listed.leave;
    let own = before.user_id == me.id;
    if !own && !sees_sickness(&me) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    if note.is_some() && (own || !sees_sickness(&me)) {
        return Err(ApiError::new(403, "Die AU hakt Leitung oder Vorstand ab"));
    }
    if let Some(end) = end {
        let start = db_date(&before.start_date)?;
        check_range(start, end)?;
        assert_no_overlap(&mut tx, before.user_id, start, end, Some(id)).await?;
    }
    sqlx::query("UPDATE leave_requests SET end_date = COALESCE(?, end_date), sick_note = COALESCE(?, sick_note) WHERE id = ?")
        .bind(end.map(|d| d.to_string()))
        .bind(note)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let updated = get_sick(&mut tx, id).await?;
    tx.commit().await?;
    let l = &updated.listed.leave;
    if l.end_date != before.end_date {
        notify::sick_extended(&state, &db, &updated.listed, &me).await?;
    }
    if !own {
        let changes = [end.map(|d| format!("bis {}", german(d))), note.map(|n| if n { "AU liegt vor".into() } else { "AU fehlt".into() })];
        let summary = format!("Krankmeldung {}: {}", l.user_name, changes.into_iter().flatten().collect::<Vec<_>>().join(", "));
        audit::write(&db, Some((me.id, &me.name)), "sick.updated", "leave_request", Some(id.to_string()), &summary).await?;
    }
    Ok(Json(updated.to_json()))
}
