//! `/api/admissions` for the people with `admissions.manage`: applications, appointments, free places, taking a child
//! over. The rules are in `admissions.rs`.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use jiff::civil::Date;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::admissions::{
    self, APPOINTMENT_KINDS, Application, ApplicationInput, Appointment, Event, Origin, STATUS, Texts, detail, kita_name, note,
    notify_team, set_status,
};
use crate::applicants::{SOURCES, label, nullable_num, one_of};
use crate::auth::{SessionUser, require_permission};
use crate::dates::{german, today};
use crate::families::set_columns;
use crate::organisation::require_active_group;
use crate::vacation::{IMMEDIATE, Queries};
use crate::validate::{self, Obj, Params, invalid, path_int};
use crate::{ApiError, AppState, audit, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;
type Created = Result<(StatusCode, Json<Value>), ApiError>;

async fn manager(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "admissions.manage").await?;
    Ok((db, me))
}

async fn log(c: &mut SqliteConnection, me: &SessionUser, action: &str, a: &Application, summary: &str) -> Result<(), sqlx::Error> {
    audit::write(c, Some((me.id, &me.name)), action, "application", Some(a.id.to_string()), summary).await
}

/// GET /api/admissions – the latest first, each with its next appointment
pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = manager(&state, &headers).await?;
    let mut c = db.acquire().await?;
    let sql = format!(
        "{} WHERE p.status IN ('vorgeschlagen', 'bestaetigt') AND p.date >= ? ORDER BY p.date, p.start_time, p.id",
        admissions::APPOINTMENTS
    );
    let next: Vec<Appointment> = sqlx::query_as(AssertSqlSafe(sql)).bind(today().to_string()).fetch_all(&mut *c).await?;
    let list = admissions::all(&mut *c).await?.into_iter().map(|a| {
        let ap = next.iter().find(|ap| ap.application_id == a.id);
        let mut v = json!(a);
        v["statusLabel"] = json!(label(STATUS, &a.status));
        v["nextAppointment"] =
            json!(ap.map(|ap| json!({ "date": ap.date, "startTime": ap.start_time, "kind": ap.kind, "status": ap.status })));
        v
    });
    Ok(Json(list.collect()))
}

/// POST /api/admissions – an application that came by mail, phone or in person
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let input = ApplicationInput::parse(&o)?;
    let source = one_of(&o, "source", SOURCES, "formular")?;
    let received = o.opt_date("receivedOn")?;
    if o.get("informed") != Some(&json!(true)) {
        return Err(invalid("informed", "Bitte bestätigen, dass die Familie über die Speicherung informiert ist"));
    }
    let send_mail = o.opt_bool("sendMail")?.unwrap_or(false);
    if received.is_some_and(|d| d > today()) {
        return Err(ApiError::new(400, "Der Eingang liegt in der Zukunft"));
    }
    let received_on = received.filter(|d| *d < today());
    let way = label(SOURCES, &source);
    let on = received_on.map(|d| format!(", eingegangen am {}", german(d))).unwrap_or_default();
    let note = format!("Von {} eingetragen ({way}{on})", me.name);
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, token) = admissions::insert(&mut tx, &input, Origin { source: &source, received_on, note: &note, by: Some(me.id) }).await?;
    let letter = if send_mail { Some(texts.confirmation(&mut tx, &a, &token, Some(me.id)).await?) } else { None };
    let view = detail(&mut tx, a.id).await?;
    tx.commit().await?;
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    let told = format!("{way} · eingetragen von {}", me.name);
    notify_team(&state, &db, &a, "admission.new", ("Neue Bewerbung", Some(told)), Some(me.id)).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

/// GET /api/admissions/places?date= – free places, without a date at the start of the next kita year
pub async fn places(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, _) = manager(&state, &headers).await?;
    let day = q.contains_key("date").then(|| Params(&q).date("date")).transpose()?;
    let mut c = db.acquire().await?;
    let day = match day {
        Some(d) => d,
        None => {
            let month = settings::get_in(&mut c).await?["kitaYearStartMonth"].as_i64().and_then(|m| i8::try_from(m).ok()).unwrap_or(8);
            let t = today();
            let year = if t.month() >= month { t.year() + 1 } else { t.year() };
            Date::new(year, month, 1).map_err(ApiError::internal)?
        }
    };
    Ok(Json(admissions::places(&mut c, day).await?))
}

/// GET /api/admissions/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    Ok(Json(detail(&mut *db.acquire().await?, id).await?))
}

/// PATCH /api/admissions/{id} {desiredStart?, careHours?, groupWishId?, childBirthDate?}
pub async fn update(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let start = o.opt_date("desiredStart")?;
    let hours = nullable_num(&o, "careHours", 5.0, 60.0)?;
    let group = o.opt_nullable_int("groupWishId", i64::MIN, i64::MAX)?;
    let born = o.opt_nullable_date("childBirthDate")?;
    let mut values = vec![("updated_at", json!(iso_now()))];
    values.extend(start.map(|d| ("desired_start", json!(d.to_string()))));
    values.extend(hours.map(|h| ("care_hours", json!(h))));
    values.extend(group.map(|g| ("group_wish_id", json!(g))));
    values.extend(born.map(|d| ("child_birth_date", json!(d.map(|d| d.to_string())))));
    let mut tx = db.begin_with(IMMEDIATE).await?;
    Application::load(&mut *tx, id).await?;
    if let Some(g) = group.flatten() {
        require_active_group(&mut tx, g).await?;
    }
    set_columns(&mut tx, "applications", id, values).await?;
    let view = detail(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(view))
}

/// DELETE /api/admissions/{id} – for good, e.g. when the family asks for it
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = Application::load(&mut *tx, id).await?;
    sqlx::query("DELETE FROM applications WHERE id = ?").bind(id).execute(&mut *tx).await?;
    // without the name: deleting is meant to leave nothing about the family behind
    a.forget(&mut tx).await?;
    log(&mut tx, &me, "admission.deleted", &a, "Bewerbung gelöscht").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/admissions/{id}/status {status, note?, mail?}
pub async fn change_status(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let to = one_of(&o, "status", STATUS, "")?;
    let note = o.opt_text("note", 2000)?.flatten();
    let mail = o.opt_bool("mail")?.unwrap_or(false);
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::load(&mut *tx, id).await?;
    if a.child_id.is_some() {
        return Err(ApiError::new(409, "Bereits als Kind übernommen"));
    }
    let changed = set_status(&mut tx, &me, &mut a, &to, note.as_deref()).await?;
    let letter = if changed && mail { texts.status(&mut tx, &a, note.as_deref(), me.id).await? } else { None };
    let view = detail(&mut tx, id).await?;
    tx.commit().await?;
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Ok(Json(view))
}

/// POST /api/admissions/{id}/appointments – proposes an appointment; the family gets a mail with a link to answer
pub async fn propose(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let kind = one_of(&o, "kind", APPOINTMENT_KINDS, "")?;
    let date = o.date("date")?;
    let start = o.time("startTime")?;
    let end = o.opt_time("endTime")?.flatten();
    let group = o.opt_nullable_int("groupId", i64::MIN, i64::MAX)?.flatten();
    let (location, note) = (note(&o, "location", 200)?, note(&o, "note", 1000)?);
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::load(&mut *tx, id).await?;
    if a.is_closed() {
        return Err(ApiError::new(409, "Die Bewerbung ist abgeschlossen"));
    }
    if date < today() {
        return Err(ApiError::new(400, "Der Termin liegt in der Vergangenheit"));
    }
    if let Some(g) = group {
        require_active_group(&mut tx, g).await?;
    }
    let ap: i64 = sqlx::query_scalar(
        "INSERT INTO application_appointments (application_id, kind, date, start_time, end_time, group_id, location, note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(id)
    .bind(&kind)
    .bind(date.to_string())
    .bind(start)
    .bind(end)
    .bind(group)
    .bind(location)
    .bind(note)
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    let ap = Appointment::load(&mut *tx, ap).await?;
    let entry = format!("Vorgeschlagen: {}", ap.text_with_group());
    Event { kind: "termin", note: Some(&entry), by: Some(me.id), ..Default::default() }.log(&mut tx, id).await?;
    // the status moves along while the application is still at the beginning
    let next = match (a.status.as_str(), kind.as_str()) {
        ("eingegangen" | "gesichtet", "hospitation") => Some("hospitation"),
        ("eingegangen" | "gesichtet" | "hospitation", k) if k != "hospitation" => Some("gespraech"),
        _ => None,
    };
    if let Some(next) = next {
        set_status(&mut tx, &me, &mut a, next, None).await?;
    }
    let letter = texts.proposal(&mut tx, &a, &ap, me.id).await?;
    let view = detail(&mut tx, id).await?;
    tx.commit().await?;
    letter.send(&state, &db).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

/// PATCH /api/admissions/appointments/{id} {status: abgesagt|stattgefunden, note?} – the family hears of a cancellation
pub async fn update_appointment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let expected = || invalid("status", "Erwartet: abgesagt, stattgefunden");
    let status = o.opt_enum("status", &["abgesagt", "stattgefunden"], false)?.flatten().ok_or_else(expected)?;
    let note = note(&o, "note", 500)?.unwrap_or_default();
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let ap = Appointment::load(&mut *tx, id).await?;
    let a = Application::load(&mut *tx, ap.application_id).await?;
    let mut letter = None;
    // a second click must not send a second mail
    if ap.status != status {
        sqlx::query("UPDATE application_appointments SET status = ? WHERE id = ?").bind(&status).bind(id).execute(&mut *tx).await?;
        let extra = if note.is_empty() { String::new() } else { format!(" – {note}") };
        let entry = format!("{}: {status}{extra}", ap.text());
        Event { kind: "termin", note: Some(&entry), by: Some(me.id), ..Default::default() }.log(&mut tx, a.id).await?;
        if status == "abgesagt" && !ap.is_past() {
            letter = Some(texts.cancellation(&mut tx, &a, &ap, &note, me.id).await?);
        }
    }
    let view = detail(&mut tx, a.id).await?;
    tx.commit().await?;
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Ok(Json(view))
}

/// POST /api/admissions/{id}/convert {groupId} – makes a promised application a child with guardians and family
pub async fn convert(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let group = Obj(&m).opt_nullable_int("groupId", i64::MIN, i64::MAX)?.ok_or_else(|| invalid("groupId", "Angabe fehlt"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = Application::load(&mut *tx, id).await?;
    if a.status != "zugesagt" {
        return Err(ApiError::new(409, "Nur zugesagte Bewerbungen können übernommen werden"));
    }
    if a.child_id.is_some() {
        return Err(ApiError::new(409, "Bereits übernommen"));
    }
    let (child, guardians) = admissions::convert(&mut tx, &a, group, me.id).await?;
    log(&mut tx, &me, "admission.converted", &a, &format!("Bewerbung übernommen: {} (Kind {child})", a.child_name())).await?;
    let view = detail(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(json!({ "childId": child, "guardians": guardians, "application": view })))
}
