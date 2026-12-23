//! What applicants reach without an account: open postings, the application form with attachments, and the personal
//! link to their status. The rules are in `hiring.rs`.
//!
//! The form takes files from anyone. Before the body is read, `web::limit_body` checks its size and `applicants::Limiter` the number
//! of applications per IP. Files wait in temporary files until the whole form is valid; only then something is stored.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::time::Duration;

use axum::extract::multipart::{Field, MultipartRejection};
use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, FromRequest, Multipart, Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use fundament_files::upload::Staged;
use serde_json::{Map, Value, json};
use sqlx::SqliteConnection;

use crate::applicants::label;
use crate::dates::today;
use crate::files::{check_staged, stage_upload, store_staged};
use crate::hiring::{
    Application, ApplicationInput, Appointment, Event, Notice, Origin, POSTING_KINDS, Posting, Texts, applicant_view, insert, kita_name,
    posting_title,
};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, coerce_json, empty_to_null, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, auth, now_ms, settings, web};

type Body = Result<Json<Value>, JsonRejection>;

// --- Postings --------------------------------------------------------------------------------------

fn public_posting(p: &Posting) -> Value {
    json!({
        "id": p.id, "title": p.title, "kind": p.kind, "kindLabel": label(POSTING_KINDS, &p.kind), "hoursText": p.hours_text(),
        "startDate": p.start_date, "fixedTermUntil": p.fixed_term_until, "description": p.description, "publishedAt": p.published_at,
    })
}

/// GET /api/hiring/public/postings
pub async fn postings(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let open: Vec<Posting> =
        sqlx::query_as("SELECT * FROM job_postings WHERE status = 'offen' ORDER BY published_at DESC").fetch_all(&db).await?;
    Ok(Json(json!({
        "kitaName": kita_name(&db).await?,
        "unsolicited": settings::get(&db).await?["hiringUnsolicited"] == true,
        "postings": open.iter().map(public_posting).collect::<Vec<_>>(),
    })))
}

/// GET /api/hiring/public/postings/{id}
pub async fn posting(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let id = path_int("id", &id)?;
    Ok(Json(public_posting(&Posting::load_open(&state.db().await, id).await?)))
}

// --- Application form ------------------------------------------------------------------------------

const MAX_FILES: usize = 5;
const MAX_TOTAL_BYTES: u64 = 20 * 1024 * 1024;
/// Longer than any field may be
const MAX_TEXT_BYTES: usize = 64 * 1024;

struct Attachment {
    staged: Staged,
    filename: String,
    kind: String,
}

struct Form {
    input: ApplicationInput,
    pool_consent: bool,
    files: Vec<Attachment>,
}

fn incomplete() -> ApiError {
    ApiError::new(400, "Das Formular kam nicht vollständig an")
}

async fn text_of(mut field: Field<'_>) -> Result<String, ApiError> {
    let mut out = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|_| incomplete())? {
        if out.len() + chunk.len() > MAX_TEXT_BYTES {
            return Err(ApiError::new(400, "Eine Angabe ist zu lang"));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// Reads the multipart body: texts by name, files into temporary files
async fn receive(state: &AppState, mp: &mut Multipart) -> Result<(HashMap<String, String>, Vec<Attachment>), ApiError> {
    const FIELDS: [&str; 11] = [
        "postingId",
        "name",
        "email",
        "phone",
        "earliestStart",
        "hoursWish",
        "qualification",
        "message",
        "consent",
        "poolConsent",
        "website",
    ];
    let (mut texts, mut files, mut total) = (HashMap::new(), Vec::new(), 0);
    while let Some(field) = mp.next_field().await.map_err(|_| incomplete())? {
        let name = field.name().unwrap_or_default().to_string();
        let filename = field.file_name().map(String::from);
        match filename {
            Some(filename) if name == "files" => {
                let kind = field.content_type().unwrap_or_default().to_string();
                let too_large = "Die Anlagen sind zusammen zu groß (höchstens 20 MB)";
                let staged = stage_upload(&state.files, Box::pin(field), MAX_TOTAL_BYTES - total, too_large).await?;
                // browsers send an empty file when none was chosen
                if staged.size == 0 {
                    continue;
                }
                if files.len() == MAX_FILES {
                    return Err(ApiError::new(400, format!("Höchstens {MAX_FILES} Anlagen")));
                }
                total += staged.size;
                files.push(Attachment { staged, filename, kind });
            }
            _ if !FIELDS.contains(&name.as_str()) => {}
            Some(_) => return Err(invalid(&name, "Text erwartet")),
            None => {
                let text = text_of(field).await?;
                if texts.insert(name.clone(), text).is_some() {
                    return Err(invalid(&name, "Nur einmal angeben"));
                }
            }
        }
    }
    Ok((texts, files))
}

/// The fields come as text: numbers and yes/no are read from it, empty numbers and dates mean none
fn check_fields(texts: &HashMap<String, String>) -> Result<(ApplicationInput, bool), ApiError> {
    let mut m = Map::new();
    for (k, v) in texts {
        let v = match k.as_str() {
            "postingId" | "hoursWish" | "earliestStart" if v.is_empty() => Value::Null,
            "postingId" | "hoursWish" => json!(coerce_json(&json!(v)).ok_or_else(|| ApiError::new(400, "Zahl erwartet"))?),
            _ => json!(v),
        };
        m.insert(k.clone(), v);
    }
    let yes = |k: &str| texts.get(k).is_some_and(|v| matches!(v.as_str(), "true" | "1" | "on"));
    if !texts.contains_key("name") || !texts.contains_key("email") {
        return Err(ApiError::new(400, "Angaben unvollständig"));
    }
    if !yes("consent") {
        return Err(ApiError::new(400, "Bitte der Verarbeitung der Angaben zustimmen"));
    }
    // trap for bots: people do not see this field
    if texts.get("website").is_some_and(|w| !w.is_empty()) {
        return Err(ApiError::new(400, "Angaben ungültig"));
    }
    let input = ApplicationInput::parse(&Obj(&m)).map_err(|e| {
        // the form shows the message alone, without the name of the field
        let msg = e.message().split_once(": ").map_or(e.message(), |x| x.1).to_string();
        ApiError::new(400, msg)
    })?;
    Ok((input, yes("poolConsent")))
}

/// The posting, or unsolicited applications, must be open
async fn require_open(c: &mut SqliteConnection, posting_id: Option<i64>) -> Result<(), ApiError> {
    match posting_id {
        Some(id) => Posting::load_open(c, id).await.map(|_| ()),
        None if settings::get_in(c).await?["hiringUnsolicited"] == true => Ok(()),
        None => Err(ApiError::new(403, "Zurzeit nehmen wir keine Initiativbewerbungen an.")),
    }
}

/// Reads and checks the form; nothing is stored yet
async fn read_form(state: &AppState, mp: Result<Multipart, MultipartRejection>) -> Result<Form, ApiError> {
    let mut mp = mp.map_err(|_| incomplete())?;
    let received = receive(state, &mut mp).await;
    if received.is_err() {
        // take the rest (at most what `web::limit_body` lets through), otherwise the browser shows a network error
        // instead of the message
        let rest = async { while let Ok(Some(_)) = mp.next_field().await {} };
        let _ = tokio::time::timeout(Duration::from_secs(30), rest).await;
    }
    let (texts, files) = received?;
    let (input, pool_consent) = check_fields(&texts)?;
    let db = state.db().await;
    require_open(&mut *db.acquire().await?, input.posting_id).await?;
    if input.earliest_start.is_some_and(|d| d < today()) {
        return Err(ApiError::new(400, "Der früheste Beginn liegt in der Vergangenheit"));
    }
    Ok(Form { input, pool_consent, files })
}

/// POST /api/hiring/public/apply (multipart: fields as in the form, files in the field „files“)
pub async fn apply(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    req: Request,
) -> Result<Response, ApiError> {
    // before the body is read; a form that is not filled in correctly gives the place back
    let place = match state.job_applications.reserve(auth::peer_ip(&state, &headers, peer), now_ms()) {
        Ok(place) => place,
        Err(e) => {
            web::discard_later(req);
            return Err(e);
        }
    };
    let form = read_form(&state, Multipart::from_request(req, &state).await).await?;
    place.keep();

    let db = state.db().await;
    for f in &form.files {
        check_staged(&f.staged, &f.filename, &f.kind)?;
    }
    // never stored readable; without files the application still arrives
    if !form.files.is_empty() && !state.files.can_encrypt() {
        return Err(ApiError::new(503, "Anlagen können hier gerade nicht angenommen werden. Bitte schicke die Bewerbung ohne Anlagen ab."));
    }
    let mut file_ids = Vec::new();
    for f in &form.files {
        file_ids.push(store_staged(&state, &db, &f.staged, &f.filename, &f.kind, None, true).await?.id);
    }
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    // the posting may have been closed while the files were stored
    require_open(&mut tx, form.input.posting_id).await?;
    let origin =
        Origin { source: "formular", pool_consent: form.pool_consent, received_on: None, note: "Bewerbung über das Formular", by: None };
    let (a, token) = insert(&mut tx, &form.input, origin, &file_ids).await?;
    let letter = texts.confirmation(&mut tx, &a, &token, None).await?;
    let title = posting_title(&mut *tx, a.posting_id).await?;
    tx.commit().await?;

    letter.send(&state, &db).await?;
    notice("hiring.new", format!("Neue Bewerbung: {}", a.name), Some(title), &a).send(&state, &db).await?;
    // without the name: only that there is an application
    let summary = Summary { path: Some("/personal/bewerbungen".into()), ..Default::default() };
    let data = json!({ "applicationId": a.id, "postingId": a.posting_id });
    emit_event(&state, &db, "hiring.application_received", data, summary, None).await?;
    Ok((StatusCode::CREATED, Json(json!({ "ok": true, "statusUrl": format!("/stellen/status?token={token}") }))).into_response())
}

fn notice<'a>(kind: &'a str, title: String, body: Option<String>, a: &Application) -> Notice<'a> {
    Notice { kind, title, body, application_id: a.id, extra: vec![], except: None }
}

// --- Personal link ---------------------------------------------------------------------------------

/// GET /api/hiring/public/status/{token}
pub async fn status(State(state): State<AppState>, Path(token): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut c = db.acquire().await?;
    let a = Application::by_token(&mut *c, &token).await?;
    Ok(Json(applicant_view(&mut c, &kita, &a).await?))
}

/// POST /api/hiring/public/status/{token}/withdraw
pub async fn withdraw(State(state): State<AppState>, Path(token): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::by_token(&mut *tx, &token).await?;
    if a.is_closed() {
        return Err(ApiError::new(409, "Die Bewerbung ist bereits abgeschlossen"));
    }
    take_back(&mut tx, &mut a, "Selbst zurückgezogen").await?;
    let view = applicant_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    notice("hiring.withdrawn", format!("Bewerbung zurückgezogen: {}", a.name), None, &a).send(&state, &db).await?;
    Ok(Json(view))
}

async fn take_back(c: &mut SqliteConnection, a: &mut Application, note: &str) -> Result<(), sqlx::Error> {
    let from = a.status.clone();
    a.store_status(c, "zurueckgezogen").await?;
    Event { kind: "bewerber", from: Some(&from), to: Some(&a.status), note: Some(note), by: None }.log(c, a.id).await
}

/// POST /api/hiring/public/status/{token}/offer {accept}. Accepted: stays „Angebot“ until the kita takes the person on.
pub async fn answer_offer(State(state): State<AppState>, Path(token): Path<String>, body: Body) -> Result<Json<Value>, ApiError> {
    let m = validate::object(body)?;
    let accept = Obj(&m).opt_bool("accept")?.ok_or_else(|| invalid("accept", "Wahr oder falsch erwartet"))?;
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::by_token(&mut *tx, &token).await?;
    if a.status != "angebot" {
        return Err(ApiError::new(409, "Es liegt kein offenes Angebot vor"));
    }
    // accepting leaves the status as it is, so a repeated answer must not tell the team again and again
    let last: Option<String> =
        sqlx::query_scalar("SELECT note FROM job_application_events WHERE application_id = ? ORDER BY id DESC LIMIT 1")
            .bind(a.id)
            .fetch_optional(&mut *tx)
            .await?
            .flatten();
    let again = accept && last.as_deref() == Some(ACCEPTED);
    if accept {
        if !again {
            Event { kind: "bewerber", note: Some(ACCEPTED), ..Default::default() }.log(&mut tx, a.id).await?;
        }
    } else {
        take_back(&mut tx, &mut a, "Angebot abgelehnt").await?;
    }
    let mut view = applicant_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    let told = if accept {
        view["offerPending"] = json!(false);
        view["accepted"] = json!(true);
        notice("hiring.accepted", format!("Angebot angenommen: {}", a.name), Some("Jetzt ins Team übernehmen".into()), &a)
    } else {
        notice("hiring.declined", format!("Angebot abgelehnt: {}", a.name), None, &a)
    };
    if !again {
        told.send(&state, &db).await?;
    }
    Ok(Json(view))
}

/// Note in the history when an applicant accepts the offer
const ACCEPTED: &str = "Angebot angenommen";

/// POST /api/hiring/public/status/{token}/appointments/{id} {response: bestaetigt|abgelehnt, note?}
pub async fn answer_appointment(
    State(state): State<AppState>,
    Path((token, id)): Path<(String, String)>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let m = validate::object(body)?;
    let o = Obj(&m);
    let expected = || invalid("response", "Erwartet: bestaetigt, abgelehnt");
    let response = o.opt_enum("response", &["bestaetigt", "abgelehnt"], false)?.flatten().ok_or_else(expected)?;
    let note = empty_to_null(o.opt_text("note", 500)?.flatten());
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = Application::by_token(&mut *tx, &token).await?;
    let ap = Appointment::of_application(&mut *tx, a.id)
        .await?
        .into_iter()
        .find(|ap| path_int("id", &id).is_ok_and(|id| ap.id == id) && ap.can_respond(&a))
        .ok_or_else(|| ApiError::new(409, "Dieser Termin kann nicht mehr beantwortet werden"))?;
    sqlx::query("UPDATE job_appointments SET status = ?, applicant_note = ?, responded_at = ? WHERE id = ?")
        .bind(&response)
        .bind(&note)
        .bind(crate::iso_now())
        .bind(ap.id)
        .execute(&mut *tx)
        .await?;
    let (text, word) = (ap.text(), if response == "bestaetigt" { "bestätigt" } else { "abgelehnt" });
    let quoted = |before: &str| note.as_ref().map(|n| format!("{before}„{n}“")).unwrap_or_default();
    let entry = format!("{text}: {word}{}", quoted(" – "));
    Event { kind: "bewerber", note: Some(&entry), ..Default::default() }.log(&mut tx, a.id).await?;
    let view = applicant_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    Notice {
        extra: ap.participants(),
        ..notice("hiring.appointment", format!("Termin {word}: {}", a.name), Some(format!("{text}{}", quoted(" · "))), &a)
    }
    .send(&state, &db)
    .await?;
    Ok(Json(view))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_from_text() {
        let form = |extra: &[(&str, &str)]| {
            let all = [("name", " Lea Lang "), ("email", "Lea@example.org"), ("consent", "on"), ("postingId", ""), ("hoursWish", "")];
            all.iter().chain(extra).map(|(k, v)| (k.to_string(), v.to_string())).collect::<HashMap<_, _>>()
        };
        let msg = |extra: &[(&str, &str)]| check_fields(&form(extra)).err().map(|e| e.message().to_string()).unwrap_or_default();
        let (input, pool) = check_fields(&form(&[("poolConsent", "1")])).unwrap();
        assert!(pool && input.posting_id.is_none());
        assert_eq!(check_fields(&form(&[("postingId", "0")])).unwrap().0.posting_id, Some(0));
        assert_eq!(msg(&[("consent", "no")]), "Bitte der Verarbeitung der Angaben zustimmen");
        assert_eq!(msg(&[("email", "lea")]), "Bitte eine gültige E-Mail-Adresse angeben");
        assert_eq!(msg(&[("name", " ")]), "Name fehlt");
        assert_eq!(msg(&[("earliestStart", "bald")]), "Datum im Format JJJJ-MM-TT erwartet");
        for bad in [("postingId", "1.5"), ("postingId", "x"), ("hoursWish", "61"), ("website", "spam")] {
            assert_ne!(msg(&[bad]), "", "{bad:?}");
        }
    }
}
