//! What families reach without an account: the application form and the personal link to their status. The rules are in
//! `admissions.rs`.
//!
//! `Limiter` checks the number of applications per IP before the body is read; the size of a body is limited for all
//! routes in `main.rs`.

use std::net::SocketAddr;

use axum::extract::rejection::JsonRejection;
use axum::extract::{ConnectInfo, FromRequest, Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::{Extension, Json};
use serde_json::{Value, json};
use sqlx::SqliteConnection;

use crate::admissions::{
    Application, ApplicationInput, Appointment, Event, Origin, Texts, family_view, insert, kita_name, note, notify_team,
};
use crate::applicants::german;
use crate::dates::today;
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, auth, iso_now, now_ms, settings, web};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;

/// GET /api/admissions/public/form
pub async fn form(State(state): State<AppState>) -> Answer {
    let db = state.db().await;
    let groups: Vec<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, name, age_range FROM groups WHERE archived_at IS NULL ORDER BY sort_order, id").fetch_all(&db).await?;
    Ok(Json(json!({
        "open": settings::get(&db).await?["admissionsOpen"],
        "kitaName": kita_name(&db).await?,
        "groups": groups.iter().map(|g| json!({ "id": g.0, "name": g.1, "ageRange": g.2 })).collect::<Vec<_>>(),
    })))
}

/// The application form, only with consent
fn parse_form(body: Body) -> Result<ApplicationInput, ApiError> {
    let m = validate::object(body)?;
    let o = Obj(&m);
    let input = ApplicationInput::parse(&o)?;
    if o.get("consent") != Some(&json!(true)) {
        return Err(invalid("consent", "Bitte der Verarbeitung der Angaben zustimmen"));
    }
    // trap for bots: people do not see this field
    if o.get("website").is_some_and(|w| w != "") {
        return Err(invalid("website", "Angaben ungültig"));
    }
    Ok(input)
}

async fn require_open(c: &mut SqliteConnection) -> Result<(), ApiError> {
    let open = settings::get_in(c).await?["admissionsOpen"] == true;
    open.then_some(()).ok_or_else(|| ApiError::new(403, "Zurzeit nehmen wir keine Bewerbungen an."))
}

/// POST /api/admissions/public/apply
pub async fn apply(
    State(state): State<AppState>,
    peer: Option<Extension<ConnectInfo<SocketAddr>>>,
    headers: HeaderMap,
    req: Request,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    // before the body is read; an application that is not accepted gives the place back
    let place = match state.admissions.reserve(auth::peer_ip(&state, &headers, peer), now_ms()) {
        Ok(place) => place,
        Err(e) => {
            web::discard_later(req);
            return Err(e);
        }
    };
    let input = parse_form(Json::from_request(req, &state).await)?;

    let db = state.db().await;
    let texts = Texts { state: &state, kita: kita_name(&db).await? };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    require_open(&mut tx).await?;
    if input.desired_start < today() {
        return Err(ApiError::new(400, "Der gewünschte Beginn liegt in der Vergangenheit"));
    }
    let origin = Origin { source: "formular", received_on: None, note: "Bewerbung über das Formular", by: None };
    let (a, token) = insert(&mut tx, &input, origin).await?;
    let letter = texts.confirmation(&mut tx, &a, &token, None).await?;
    tx.commit().await?;
    place.keep();

    letter.send(&state, &db).await?;
    let body = format!("Beginn {} · {}", german(&a.desired_start), a.contact_name);
    notify_team(&state, &db, &a, "admission.new", ("Neue Bewerbung", Some(body)), None).await?;
    // without names: only that there is an application
    let summary = Summary { path: Some("/akquise".into()), ..Default::default() };
    let data = json!({ "applicationId": a.id, "desiredStart": a.desired_start });
    emit_event(&state, &db, "admission.received", data, summary, None).await?;
    Ok((StatusCode::CREATED, Json(json!({ "ok": true, "statusUrl": format!("/bewerbung/status?token={token}") }))))
}

// --- Personal link ---------------------------------------------------------------------------------

/// GET /api/admissions/public/status/{token}
pub async fn status(State(state): State<AppState>, Path(token): Path<String>) -> Answer {
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut c = db.acquire().await?;
    let a = Application::by_token(&mut *c, &token).await?;
    Ok(Json(family_view(&mut c, &kita, &a).await?))
}

/// The family decides: status and history
async fn decide(c: &mut SqliteConnection, a: &mut Application, to: &str, note: &str) -> Result<(), sqlx::Error> {
    let from = a.status.clone();
    a.store_status(c, to).await?;
    Event { kind: "familie", from: Some(&from), to: Some(to), note: Some(note), by: None }.log(c, a.id).await
}

/// POST /api/admissions/public/status/{token}/withdraw
pub async fn withdraw(State(state): State<AppState>, Path(token): Path<String>) -> Answer {
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::by_token(&mut *tx, &token).await?;
    if a.is_closed() {
        return Err(ApiError::new(409, "Die Bewerbung ist bereits abgeschlossen"));
    }
    decide(&mut tx, &mut a, "zurueckgezogen", "Von der Familie zurückgezogen").await?;
    let view = family_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    notify_team(&state, &db, &a, "admission.withdrawn", ("Bewerbung zurückgezogen", None), None).await?;
    Ok(Json(view))
}

/// POST /api/admissions/public/status/{token}/offer {accept}
pub async fn answer_offer(State(state): State<AppState>, Path(token): Path<String>, body: Body) -> Answer {
    let m = validate::object(body)?;
    let accept = Obj(&m).opt_bool("accept")?.ok_or_else(|| invalid("accept", "Wahr oder falsch erwartet"))?;
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut a = Application::by_token(&mut *tx, &token).await?;
    if a.status != "angebot" {
        return Err(ApiError::new(409, "Es liegt kein offenes Platzangebot vor"));
    }
    let (to, note, kind, title) = if accept {
        ("zugesagt", "Platzangebot angenommen", "admission.accepted", "Platz angenommen")
    } else {
        ("zurueckgezogen", "Platzangebot abgelehnt", "admission.declined", "Platz abgelehnt")
    };
    decide(&mut tx, &mut a, to, note).await?;
    let view = family_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    notify_team(&state, &db, &a, kind, (title, None), None).await?;
    Ok(Json(view))
}

/// POST /api/admissions/public/status/{token}/appointments/{id} {response: bestaetigt|abgelehnt, note?}
pub async fn answer_appointment(State(state): State<AppState>, Path((token, id)): Path<(String, String)>, body: Body) -> Answer {
    let m = validate::object(body)?;
    let o = Obj(&m);
    let expected = || invalid("response", "Erwartet: bestaetigt, abgelehnt");
    let response = o.opt_enum("response", &["bestaetigt", "abgelehnt"], false)?.flatten().ok_or_else(expected)?;
    let note = note(&o, "note", 500)?;
    let db = state.db().await;
    let kita = kita_name(&db).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let a = Application::by_token(&mut *tx, &token).await?;
    let id = path_int("id", &id).ok();
    let ap = Appointment::of_application(&mut *tx, a.id).await?.into_iter().find(|ap| Some(ap.id) == id && ap.can_respond(&a));
    let ap = ap.ok_or_else(|| ApiError::new(409, "Dieser Termin kann nicht mehr beantwortet werden"))?;
    sqlx::query("UPDATE application_appointments SET status = ?, family_note = ?, responded_at = ? WHERE id = ?")
        .bind(&response)
        .bind(&note)
        .bind(iso_now())
        .bind(ap.id)
        .execute(&mut *tx)
        .await?;
    let (text, word) = (ap.text(), if response == "bestaetigt" { "bestätigt" } else { "abgelehnt" });
    let quoted = |before: &str| note.as_ref().map(|n| format!("{before}„{n}“")).unwrap_or_default();
    let entry = format!("{text}: {word}{}", quoted(" – "));
    Event { kind: "familie", note: Some(&entry), ..Default::default() }.log(&mut tx, a.id).await?;
    let view = family_view(&mut tx, &kita, &a).await?;
    tx.commit().await?;
    let told = (&*format!("Termin {word}"), Some(format!("{text}{}", quoted(" · "))));
    notify_team(&state, &db, &a, "admission.appointment", told, None).await?;
    Ok(Json(view))
}
