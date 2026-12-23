//! Hiring for the team: postings, applications, appointments, taking over an applicant as a person. The rules are in
//! `hiring.rs`.

use std::collections::HashMap;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::applicants::{SOURCES, label, nullable_num, one_of};
use crate::auth::{SessionUser, require_permission, require_user};
use crate::dates::{german, today};
use crate::hiring::{
    self, APPLICATIONS, APPOINTMENT_KINDS, Application, ApplicationInput, Appointment, Event, Notice, Origin, POSTING_KINDS, Posting,
    STATUS, Texts, kita_name, require_unused, set_status,
};
use crate::people::{self, NewPerson};
use crate::vacation::{IMMEDIATE, id_list, set_schedule, weekdays};
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, audit, files, invitations, iso_now, staff_onboarding};

type Body = Result<Json<Value>, JsonRejection>;
type Created = Result<(StatusCode, Json<Value>), ApiError>;

/// Database and person for a route that needs `hiring.manage`
async fn manager(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "hiring.manage").await?;
    Ok((db, me))
}

fn actor(me: &SessionUser) -> Option<(i64, &str)> {
    Some((me.id, &me.name))
}

// --- Postings --------------------------------------------------------------------------------------

/// GET /api/hiring/postings – with the number of applications
pub async fn list_postings(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let rows: Vec<Posting> = sqlx::query_as("SELECT * FROM job_postings ORDER BY created_at DESC").fetch_all(&db).await?;
    let applications: Vec<(i64, String)> =
        sqlx::query_as("SELECT posting_id, status FROM job_applications WHERE posting_id IS NOT NULL").fetch_all(&db).await?;
    let list = rows.iter().map(|p| {
        let own = || applications.iter().filter(|a| a.0 == p.id);
        let mut v = json!(p);
        v["kindLabel"] = json!(label(POSTING_KINDS, &p.kind));
        v["hoursText"] = json!(p.hours_text());
        v["applications"] = json!({ "total": own().count(), "open": own().filter(|a| !hiring::is_closed(&a.1)).count() });
        v
    });
    Ok(Json(list.collect()))
}

/// Fields of a posting. None: not sent, so a change leaves them as they are
struct PostingInput {
    title: String,
    kind: String,
    hours_min: Option<Option<f64>>,
    hours_max: Option<Option<f64>>,
    start_date: Option<Option<String>>,
    fixed_term_until: Option<Option<String>>,
    description: Option<String>,
}

impl PostingInput {
    fn parse(body: Body) -> Result<Self, ApiError> {
        let m = validate::object(body)?;
        let o = Obj(&m);
        let date = |k: &str| Ok::<_, ApiError>(o.opt_nullable_date(k)?.map(|d| d.map(|d| d.to_string())));
        Ok(Self {
            title: o.text("title", 1, 150, "Titel fehlt")?,
            kind: one_of(&o, "kind", POSTING_KINDS, "")?,
            hours_min: nullable_num(&o, "hoursMin", 1.0, 60.0)?,
            hours_max: nullable_num(&o, "hoursMax", 1.0, 60.0)?,
            start_date: date("startDate")?,
            fixed_term_until: date("fixedTermUntil")?,
            description: o.opt_text_required("description", 0, 10_000, "")?,
        })
    }
}

fn check_hours(min: Option<f64>, max: Option<f64>) -> Result<(), ApiError> {
    match (min, max) {
        (Some(min), Some(max)) if min > max => Err(ApiError::new(400, "Die Mindeststunden sind größer als die Höchststunden")),
        _ => Ok(()),
    }
}

/// POST /api/hiring/postings – a draft
pub async fn create_posting(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let b = PostingInput::parse(body)?;
    check_hours(b.hours_min.flatten(), b.hours_max.flatten())?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let p: Posting = sqlx::query_as(
        "INSERT INTO job_postings (title, kind, hours_min, hours_max, start_date, fixed_term_until, description, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(b.title)
    .bind(b.kind)
    .bind(b.hours_min.flatten())
    .bind(b.hours_max.flatten())
    .bind(b.start_date.flatten())
    .bind(b.fixed_term_until.flatten())
    .bind(b.description.unwrap_or_default())
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    let summary = format!("Stelle angelegt: {}", p.title);
    audit::write(&mut *tx, actor(&me), "hiring.posting_created", "job_posting", Some(p.id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!(p))))
}

/// PATCH /api/hiring/postings/{id}
pub async fn update_posting(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let b = PostingInput::parse(body)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let p = Posting::load(&mut *tx, id).await?;
    let (min, max) = (b.hours_min.unwrap_or(p.hours_min), b.hours_max.unwrap_or(p.hours_max));
    check_hours(min, max)?;
    let p: Posting = sqlx::query_as(
        "UPDATE job_postings SET title = ?, kind = ?, hours_min = ?, hours_max = ?, start_date = ?, fixed_term_until = ?, description = ?
         WHERE id = ? RETURNING *",
    )
    .bind(b.title)
    .bind(b.kind)
    .bind(min)
    .bind(max)
    .bind(b.start_date.unwrap_or(p.start_date))
    .bind(b.fixed_term_until.unwrap_or(p.fixed_term_until))
    .bind(b.description.unwrap_or(p.description))
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!(p)))
}

/// POST /api/hiring/postings/{id}/status – publish, close, back to a draft
pub async fn set_posting_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let status = one_of(&Obj(&m), "status", &[("entwurf", ""), ("offen", ""), ("geschlossen", "")], "")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let p = Posting::load(&mut *tx, id).await?;
    let now = Some(iso_now());
    let (published_at, closed_at) = match status.as_str() {
        "offen" => (p.published_at.or(now), None),
        "geschlossen" => (p.published_at, now),
        _ => (p.published_at, p.closed_at),
    };
    let p: Posting = sqlx::query_as("UPDATE job_postings SET status = ?, published_at = ?, closed_at = ? WHERE id = ? RETURNING *")
        .bind(&status)
        .bind(published_at)
        .bind(closed_at)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    let summary = format!("Stelle {}: {status}", p.title);
    audit::write(&mut *tx, actor(&me), "hiring.posting_status", "job_posting", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(Json(json!(p)))
}

/// DELETE /api/hiring/postings/{id} – only without applications, otherwise close it
pub async fn delete_posting(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let used: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM job_applications WHERE posting_id = ?)").bind(id).fetch_one(&mut *tx).await?;
    if used {
        return Err(ApiError::new(409, "Zu dieser Stelle gibt es Bewerbungen – bitte schließen statt löschen"));
    }
    sqlx::query("DELETE FROM job_postings WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Applications -----------------------------------------------------------------------------------

/// GET /api/hiring/applications – all with `hiring.manage`, otherwise those whose appointment one is invited to
pub async fn list_applications(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let manage = me.can("hiring.manage");
    let mut c = db.acquire().await?;
    let mut rows: Vec<Application> =
        sqlx::query_as(AssertSqlSafe(format!("{APPLICATIONS} ORDER BY created_at DESC"))).fetch_all(&mut *c).await?;
    if !manage {
        let invited = hiring::invited_applications(&mut *c, me.id).await?;
        rows.retain(|a| invited.contains(&a.id));
    }
    let titles: HashMap<i64, String> = sqlx::query_as("SELECT id, title FROM job_postings").fetch_all(&mut *c).await?.into_iter().collect();
    let files: HashMap<i64, i64> = sqlx::query_as("SELECT application_id, count(*) FROM job_application_files GROUP BY application_id")
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .collect();
    let next: Vec<Appointment> = sqlx::query_as(
        "SELECT * FROM job_appointments WHERE date >= ? AND status IN ('vorgeschlagen', 'bestaetigt') ORDER BY date, start_time, id",
    )
    .bind(today().to_string())
    .fetch_all(&mut *c)
    .await?;
    let list = rows.iter().map(|a| {
        let mut v = json!(a);
        v["statusLabel"] = json!(label(STATUS, &a.status));
        v["postingTitle"] = match a.posting_id {
            Some(id) => json!(titles.get(&id).map_or("Stelle", |t| t)),
            None => json!("Initiativbewerbung"),
        };
        v["files"] = json!(files.get(&a.id).unwrap_or(&0));
        v["nextAppointment"] = json!(
            next.iter()
                .find(|x| x.application_id == a.id)
                .map(|x| json!({ "date": x.date, "startTime": x.start_time, "kind": x.kind, "status": x.status }))
        );
        v
    });
    Ok(Json(json!({ "canManage": manage, "applications": list.collect::<Vec<_>>() })))
}

/// One application with everything the person may see; 404 if they may not see it
async fn detail(c: &mut SqliteConnection, id: i64, me: &SessionUser) -> Result<Value, ApiError> {
    let a = Application::load(&mut *c, id).await?;
    if !hiring::can_see(&mut *c, me, id).await? {
        return Err(ApiError::new(404, "Bewerbung nicht gefunden"));
    }
    #[derive(sqlx::FromRow, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    struct EventRow {
        id: i64,
        application_id: i64,
        kind: String,
        from_status: Option<String>,
        to_status: Option<String>,
        note: Option<String>,
        by_user_id: Option<i64>,
        at: String,
        by_name: Option<String>,
    }
    let events: Vec<EventRow> = sqlx::query_as(
        "SELECT e.*, u.name AS by_name FROM job_application_events e LEFT JOIN users u ON u.id = e.by_user_id
         WHERE e.application_id = ? ORDER BY e.id DESC",
    )
    .bind(id)
    .fetch_all(&mut *c)
    .await?;
    let appointments = Appointment::of_application(&mut *c, id).await?;
    let invited: Vec<i64> = appointments.iter().flat_map(Appointment::participants).collect();
    let names: HashMap<i64, String> = sqlx::query_as("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))")
        .bind(id_list(&invited))
        .fetch_all(&mut *c)
        .await?
        .into_iter()
        .collect();
    let file_ids: Vec<i64> = sqlx::query_scalar("SELECT file_id FROM job_application_files WHERE application_id = ? ORDER BY id")
        .bind(id)
        .fetch_all(&mut *c)
        .await?;
    let mut attachments = Vec::new();
    for f in file_ids {
        attachments.extend(files::load(&mut *c, f).await?.as_ref().map(files::meta));
    }
    let posting = match a.posting_id {
        Some(id) => Posting::find(&mut *c, id).await?.map(|p| json!({ "id": p.id, "title": p.title, "status": p.status })),
        None => None,
    };
    let mut v = json!(a);
    v["statusLabel"] = json!(label(STATUS, &a.status));
    v["sourceLabel"] = json!(label(SOURCES, &a.source));
    v["posting"] = json!(posting);
    v["canManage"] = json!(me.can("hiring.manage"));
    v["files"] = json!(attachments);
    v["events"] = json!(events);
    v["appointments"] = appointments
        .iter()
        .map(|ap| {
            let mut v = json!(ap);
            v["text"] = json!(ap.text());
            let people = ap.participants().into_iter().map(|p| json!({ "id": p, "name": names.get(&p).map_or("–", |n| n) }));
            v["participants"] = people.collect();
            v
        })
        .collect();
    Ok(v)
}

/// GET /api/hiring/applications/{id}
pub async fn get_application(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    Ok(Json(detail(&mut *db.acquire().await?, id, &me).await?))
}

/// Who can be invited: active people from team, management and board
async fn candidates(c: &mut SqliteConnection) -> Result<Vec<(i64, String)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT id, name FROM users WHERE active = 1 AND is_service = 0
           AND id IN (SELECT user_id FROM user_roles WHERE role_key IN ('mitarbeiter', 'leitung', 'vorstand')) ORDER BY name",
    )
    .fetch_all(c)
    .await
}

/// GET /api/hiring/team
pub async fn team(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = manager(&state, &headers).await?;
    let people = candidates(&mut *db.acquire().await?).await?;
    Ok(Json(people.into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect()))
}

/// POST /api/hiring/applications – entered by hand (came by mail, phone or in person); files are uploaded before
pub async fn create_application(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let input = ApplicationInput::parse(&o)?;
    let source = one_of(&o, "source", SOURCES, "formular")?;
    let received_on = o.opt_date("receivedOn")?;
    if o.get("informed") != Some(&Value::Bool(true)) {
        return Err(invalid("informed", "Bitte bestätigen, dass die Person über die Speicherung informiert ist"));
    }
    let send_mail = o.opt_bool("sendMail")?.unwrap_or(false);
    let file_ids = o.int_array("fileIds", 5)?;
    if let Some(id) = input.posting_id {
        Posting::load(&db, id).await?;
    }
    if received_on.is_some_and(|d| d > today()) {
        return Err(ApiError::new(400, "Der Eingang liegt in der Zukunft"));
    }
    let received_on = received_on.filter(|d| *d < today());
    let file_ids = hiring::adopt_files(&state, &db, &me, &file_ids).await?;
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let way = label(SOURCES, &source);
    let back = received_on.map(|d| format!(", eingegangen am {}", german(d))).unwrap_or_default();
    let note = format!("Von {} eingetragen ({way}{back})", me.name);

    let mut tx = db.begin_with(IMMEDIATE).await?;
    if let Some(id) = input.posting_id {
        Posting::load(&mut *tx, id).await?;
    }
    require_unused(&mut tx, &file_ids).await?;
    let origin = Origin { source: &source, pool_consent: false, received_on, note: &note, by: Some(me.id) };
    let (a, token) = hiring::insert(&mut tx, &input, origin, &file_ids).await?;
    let letter = if send_mail { Some(texts.confirmation(&mut tx, &a, &token, Some(me.id)).await?) } else { None };
    let out = detail(&mut tx, a.id, &me).await?;
    tx.commit().await?;

    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Notice {
        kind: "hiring.new",
        title: format!("Neue Bewerbung: {}", a.name),
        body: Some(format!("{way} · eingetragen von {}", me.name)),
        application_id: a.id,
        extra: vec![],
        except: Some(me.id),
    }
    .send(&state, &db)
    .await?;
    Ok((StatusCode::CREATED, Json(out)))
}

/// POST /api/hiring/applications/{id}/status {status, note?, mail?}. „eingestellt“ only by `hire`
pub async fn set_application_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let status = one_of(&o, "status", STATUS, "eingestellt")?;
    let note = o.opt_text("note", 2000)?.flatten();
    let mail = o.opt_bool("mail")?.unwrap_or(false);
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::load(&mut *tx, id).await?;
    if a.staff_user_id.is_some() {
        return Err(ApiError::new(409, "Bereits ins Team übernommen"));
    }
    let changed = set_status(&mut tx, &me, &mut a, &status, note.as_deref()).await?;
    let letter = if changed && mail { texts.status(&mut tx, &a, note.as_deref(), me.id).await? } else { None };
    let out = detail(&mut tx, id, &me).await?;
    tx.commit().await?;
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Ok(Json(out))
}

/// POST /api/hiring/applications/{id}/files {fileId} – e.g. a certificate handed in later
pub async fn add_file(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let file_id = Obj(&m).opt_id("fileId")?.ok_or_else(|| invalid("fileId", "Ganze Zahl erwartet"))?;
    Application::load(&db, id).await?;
    let adopted = hiring::adopt_files(&state, &db, &me, &[file_id]).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    Application::load(&mut *tx, id).await?;
    require_unused(&mut tx, &adopted).await?;
    hiring::add_file(&mut tx, id, file_id).await?;
    let out = detail(&mut tx, id, &me).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)))
}

/// DELETE /api/hiring/applications/{id}/files/{fileId}
pub async fn remove_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, file_id)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let (id, file_id) = (path_int("id", &id)?, path_int("fileId", &file_id)?);
    let mut c = db.acquire().await?;
    sqlx::query("DELETE FROM job_application_files WHERE application_id = ? AND file_id = ?")
        .bind(id)
        .bind(file_id)
        .execute(&mut *c)
        .await?;
    Ok(Json(detail(&mut c, id, &me).await?))
}

/// DELETE /api/hiring/applications/{id} – with history, appointments and notes; unused files are cleaned up later
pub async fn delete_application(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = Application::load(&mut *tx, id).await?;
    sqlx::query("DELETE FROM job_applications WHERE id = ?").bind(id).execute(&mut *tx).await?;
    // without the name: deleting is meant to leave nothing about the person behind
    crate::hiring::forget(&mut tx, id, &a.name, &a.email).await?;
    audit::write(&mut *tx, actor(&me), "hiring.deleted", "job_application", Some(id.to_string()), "Bewerbung gelöscht").await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Appointments -----------------------------------------------------------------------------------

/// POST /api/hiring/applications/{id}/appointments – suggests an interview or trial day: the applicant gets a mail with
/// the link to confirm, invited people from the team a notification
pub async fn create_appointment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Created {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let kind = one_of(&o, "kind", APPOINTMENT_KINDS, "")?;
    let (date, start_time, end_time) = (o.date("date")?, o.time("startTime")?, o.opt_time("endTime")?.flatten());
    let location = empty_to_null(o.opt_text("location", 200)?.flatten());
    let note = empty_to_null(o.opt_text("note", 1000)?.flatten());
    let mut participants: Vec<i64> = Vec::new();
    for p in o.int_array("participantIds", 10)? {
        if !participants.contains(&p) {
            participants.push(p);
        }
    }
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::load(&mut *tx, id).await?;
    if a.is_closed() {
        return Err(ApiError::new(409, "Die Bewerbung ist abgeschlossen"));
    }
    if date < today() {
        return Err(ApiError::new(400, "Der Termin liegt in der Vergangenheit"));
    }
    let allowed = candidates(&mut tx).await?;
    if participants.iter().any(|p| !allowed.iter().any(|a| a.0 == *p)) {
        return Err(ApiError::new(400, "Einladen lassen sich nur Personen aus Team, Leitung und Vorstand"));
    }
    let ap: Appointment = sqlx::query_as(
        "INSERT INTO job_appointments (application_id, kind, date, start_time, end_time, location, note, participant_ids, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(id)
    .bind(&kind)
    .bind(date.to_string())
    .bind(start_time)
    .bind(end_time)
    .bind(location)
    .bind(note)
    .bind(participants.iter().map(i64::to_string).collect::<Vec<_>>().join(","))
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    let text = ap.text();
    let entry = format!("Vorgeschlagen: {text}");
    Event { kind: "termin", note: Some(&entry), by: Some(me.id), ..Default::default() }.log(&mut tx, id).await?;
    // the appointment moves the application on, never back
    let further = match a.status.as_str() {
        "eingegangen" | "pruefung" => true,
        "gespraech" => kind == "probetag",
        _ => false,
    };
    if further {
        set_status(&mut tx, &me, &mut a, &kind, None).await?;
    }
    let letter = texts.invitation(&mut tx, &a, &ap, me.id).await?;
    let out = detail(&mut tx, id, &me).await?;
    tx.commit().await?;

    letter.send(&state, &db).await?;
    participants.retain(|p| *p != me.id);
    if !participants.is_empty() {
        Notice {
            kind: "hiring.invited",
            title: format!("Eingeladen: {} mit {}", label(APPOINTMENT_KINDS, &kind), a.name),
            body: Some(text),
            application_id: id,
            extra: participants,
            except: Some(me.id),
        }
        .send(&state, &db)
        .await?;
    }
    Ok((StatusCode::CREATED, Json(out)))
}

/// PATCH /api/hiring/appointments/{id} {status: abgesagt|stattgefunden, note?}
pub async fn update_appointment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let status = one_of(&o, "status", &[("abgesagt", ""), ("stattgefunden", "")], "")?;
    let note = empty_to_null(o.opt_text("note", 500)?.flatten());
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let ap: Option<Appointment> = sqlx::query_as("SELECT * FROM job_appointments WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    let ap = ap.ok_or_else(|| ApiError::new(404, "Termin nicht gefunden"))?;
    let a = Application::load(&mut *tx, ap.application_id).await?;
    let mut letter = None;
    // a second click must not send the applicant a second mail
    if ap.status != status {
        sqlx::query("UPDATE job_appointments SET status = ? WHERE id = ?").bind(&status).bind(id).execute(&mut *tx).await?;
        let entry = format!("{}: {status}{}", ap.text(), note.as_ref().map(|n| format!(" – {n}")).unwrap_or_default());
        Event { kind: "termin", note: Some(&entry), by: Some(me.id), ..Default::default() }.log(&mut tx, a.id).await?;
        if status == "abgesagt" && !ap.is_past() {
            letter = Some(texts.cancellation(&mut tx, &a, &ap, note.as_deref(), me.id).await?);
        }
    }
    let out = detail(&mut tx, a.id, &me).await?;
    tx.commit().await?;
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Ok(Json(out))
}

// --- Taking over into the team ------------------------------------------------------------------------

/// POST /api/hiring/applications/{id}/hire – a person with the role `mitarbeiter`, working days and hours from the first
/// day, optionally the checklist and the invitation to an account. All or nothing, and only once.
pub async fn hire(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let start = o.date("startDate")?;
    let hours = nullable_num(&o, "weeklyHours", 0.5, 60.0)?.ok_or_else(|| invalid("weeklyHours", "Zahl erwartet"))?;
    let days = weekdays(&o)?;
    if o.get("weekdays").and_then(Value::as_array).is_some_and(|l| l.len() > 7) {
        return Err(invalid("weekdays", "Höchstens 7 Einträge"));
    }
    let invite = o.opt_bool("invite")?.unwrap_or(true);
    let mail = o.opt_bool("mail")?.unwrap_or(false);
    let onboarding = o.opt_bool("onboarding")?.unwrap_or(true);
    let texts = Texts { state: &state, kita: kita_name(&db).await? };

    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::load(&mut *tx, id).await?;
    if a.staff_user_id.is_some() {
        return Err(ApiError::new(409, "Bereits ins Team übernommen"));
    }
    if matches!(a.status.as_str(), "absage" | "zurueckgezogen") {
        return Err(ApiError::new(409, "Die Bewerbung ist abgeschlossen"));
    }
    let user_id = people::create(&mut tx, NewPerson::new(&a.name, &a.email, a.phone.as_deref()), "mitarbeiter").await?;
    set_schedule(&mut tx, user_id, start, &days, hours).await?;
    let from = a.status.clone();
    a.store_status(&mut tx, "eingestellt").await?;
    sqlx::query("UPDATE job_applications SET staff_user_id = ? WHERE id = ?").bind(user_id).bind(id).execute(&mut *tx).await?;
    let note = format!("Ins Team übernommen ab {}{}", german(start), if invite { ", zum Konto eingeladen" } else { "" });
    Event { kind: "status", from: Some(&from), to: Some("eingestellt"), note: Some(&note), by: Some(me.id) }.log(&mut tx, id).await?;
    if onboarding {
        staff_onboarding::start(&mut tx, user_id, start).await?;
    }
    let letter = if mail { texts.status(&mut tx, &a, None, me.id).await? } else { None };
    let summary = format!("Eingestellt: {} (Person {user_id}) ab {}", a.name, german(start));
    audit::write(&mut *tx, actor(&me), "hiring.hired", "job_application", Some(id.to_string()), &summary).await?;
    let out = detail(&mut tx, id, &me).await?;
    tx.commit().await?;

    if invite {
        invitations::invite_account(&state, &db, user_id, actor(&me)).await?;
    }
    if let Some(l) = letter {
        l.send(&state, &db).await?;
    }
    Ok(Json(json!({ "userId": user_id, "application": out })))
}
