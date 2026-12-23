//! `/api/my`: „Meine Kinder“ for guardians – overview per child, consents, health data, change requests – and the
//! contact details of everyone signed in. Every answer leaves out what another guardian does not share
//! (`families::hidden_guardians`). Contact persons: `/api/families/children/:id/pickup`.

use std::collections::HashSet;

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use sqlx::{Sqlite, SqliteConnection, SqlitePool, Transaction};

use crate::auth::{SessionUser, load_settings, require_permission, require_user};
use crate::dates::{add_days, today};
use crate::families::{self as service, Child, HEALTH_CONSENT_KEY, redact};
use crate::notifications::{NotifyInput, notify};
use crate::people::{self, ROLE_GUARDIAN};
use crate::permissions::permissions_for;
use crate::search::compare_de;
use crate::vacation::{IMMEDIATE, id_list};
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, audiences, audit, calendar, events, iso_now};

type Body = Result<Json<Value>, JsonRejection>;

/// Everyone who keeps the children's data (`families.manage`), without the person who changed something
async fn managers_except(db: &SqlitePool, me: i64) -> Result<Vec<i64>, sqlx::Error> {
    let mut ids = people::ids_with_permission(db, "families.manage").await?;
    ids.retain(|id| *id != me);
    Ok(ids)
}

async fn tell_managers(
    state: &AppState,
    db: &SqlitePool,
    me: &SessionUser,
    child: &Child,
    kind: &str,
    title: &str,
    body: String,
) -> Result<(), ApiError> {
    let n = NotifyInput {
        user_ids: managers_except(db, me.id).await?,
        category: "betreuung".into(),
        kind: kind.into(),
        title: format!("{title} {}", child.name()),
        body: Some(body),
        link: Some(format!("/kinder/{}", child.id)),
        ..Default::default()
    };
    notify(state, db, &n).await
}

/// A change to one of the person's own children: transaction, person, child
struct Change {
    db: SqlitePool,
    tx: Transaction<'static, Sqlite>,
    me: SessionUser,
    child: Child,
}

impl Change {
    async fn start(db: SqlitePool, me: SessionUser, child_id: i64) -> Result<Self, ApiError> {
        let mut tx = db.begin_with(IMMEDIATE).await?;
        if !service::is_guardian_of(&mut tx, me.id, child_id).await? {
            return Err(service::child_not_found());
        }
        let child = service::child(&mut tx, child_id).await?;
        Ok(Self { db, tx, me, child })
    }

    async fn log(&mut self, action: &str, summary: &str, changes: Map<String, Value>) -> Result<(), sqlx::Error> {
        let (actor, id) = (Some((self.me.id, self.me.name.as_str())), Some(self.child.id.to_string()));
        audit::write_changes(&mut *self.tx, actor, action, "child", id, summary, Some(&changes)).await
    }

    /// Consents of the child as this person may see them
    async fn consents(&mut self) -> Result<Value, sqlx::Error> {
        let hidden = service::hidden_guardians(&mut self.tx, &self.me).await?;
        Ok(Value::Array(service::consents_of(&mut self.tx, &[self.child.id], &hidden).await?))
    }

    async fn request(&mut self, message: &str, consent_kind: Option<&str>) -> Result<Value, sqlx::Error> {
        sqlx::query("INSERT INTO child_change_requests (child_id, requested_by, consent_kind, message) VALUES (?, ?, ?, ?)")
            .bind(self.child.id)
            .bind(self.me.id)
            .bind(consent_kind)
            .bind(message)
            .execute(&mut *self.tx)
            .await?;
        let hidden = service::hidden_guardians(&mut self.tx, &self.me).await?;
        Ok(service::change_requests(&mut self.tx, &[self.child.id], &hidden).await?.iter().map(|r| r.to_json()).collect())
    }
}

fn one_change(key: &str, from: Value, to: Value) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert(key.into(), json!([from, to]));
    m
}

async fn guardian(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "children.own").await?;
    Ok((db, me))
}

// --- Own details ---------------------------------------------------------------------------------

/// GET /api/my/profile
pub async fn get_profile(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    Ok(Json(people::with_profiles(&db, &[me.id]).await?.remove(0)))
}

/// PATCH /api/my/profile – phone and address; the note about a person is not theirs to change
pub async fn patch_profile(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut m = validate::object(body)?;
    m.shift_remove("notes");
    people::upsert_profile(&db, me.id, &people::profile_values(&Obj(&m))?).await?;
    Ok(Json(people::with_profiles(&db, &[me.id]).await?.remove(0)))
}

/// GET /api/my/sharing
pub async fn get_sharing(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    Ok(Json(service::sharing_of(&mut *db.acquire().await?, me.id).await?.own_json()))
}

/// PUT /api/my/sharing { shares } – mutual, off by default
pub async fn put_sharing(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let shares = Obj(&validate::object(body)?).opt_bool("shares")?.ok_or_else(|| invalid("shares", "Wahr oder falsch erwartet"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = service::sharing_of(&mut tx, me.id).await?;
    if shares && before.blocked() {
        return Err(ApiError::new(409, "Die Kita hat das Teilen für dich gesperrt. Bitte wende dich an die Leitung."));
    }
    if before.shares() != shares {
        sqlx::query(
            "INSERT INTO guardian_sharing (user_id, shares, changed_at) VALUES (?, ?, ?)
             ON CONFLICT (user_id) DO UPDATE SET shares = excluded.shares, changed_at = excluded.changed_at",
        )
        .bind(me.id)
        .bind(shares)
        .bind(iso_now())
        .execute(&mut *tx)
        .await?;
        let summary = format!("Teilen mit anderen Erziehungsberechtigten {}", if shares { "eingeschaltet" } else { "ausgeschaltet" });
        let changes = one_change("shares", json!(before.shares()), json!(shares));
        let (actor, id) = (Some((me.id, me.name.as_str())), Some(me.id.to_string()));
        audit::write_changes(&mut *tx, actor, "guardian.sharing_changed", "user", id, &summary, Some(&changes)).await?;
    }
    let now = service::sharing_of(&mut tx, me.id).await?.own_json();
    tx.commit().await?;
    Ok(Json(now))
}

// --- Overview ------------------------------------------------------------------------------------

/// What the family sees in the calendar over the next weeks: with the eyes of a guardian, not of further roles (the
/// board would see team events), and events only when the audience includes the family, not because they created them.
async fn upcoming(db: &SqlitePool, me: &SessionUser) -> Result<Vec<calendar::Item>, sqlx::Error> {
    let roles = vec![ROLE_GUARDIAN.to_string()];
    let as_guardian = SessionUser {
        id: me.id,
        email: me.email.clone(),
        name: me.name.clone(),
        permissions: permissions_for(&roles, &load_settings(db).await?),
        roles,
        is_service: me.is_service,
    };
    let from = today();
    let mut items = calendar::items(db, &as_guardian, &from.to_string(), &add_days(from, 45).to_string()).await?;
    items.retain(|i| i.private != Some(true) && ["termin", "schliesszeit", "feiertag", "elterndienst"].contains(&i.kind));
    let event_id = |i: &calendar::Item| i.source.as_ref().filter(|r| r.kind == "event").map(|r| r.id);
    let p = audiences::principals_of(db, as_guardian.id, &as_guardian.roles).await?;
    let meant = events::meant_for(db, items.iter().filter_map(event_id).collect(), &p).await?;
    items.retain(|i| event_id(i).is_none_or(|id| meant.contains(&id)));
    Ok(items)
}

/// GET /api/my/children
pub async fn list_children(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let upcoming = upcoming(&db, &me).await?;
    let mut c = db.acquire().await?;
    Ok(Json(overview(&mut c, &me, &upcoming).await?))
}

async fn overview(c: &mut SqliteConnection, me: &SessionUser, upcoming: &[calendar::Item]) -> Result<Value, sqlx::Error> {
    let ids = service::child_ids_of_guardian(c, me.id).await?;
    let day = today().to_string();
    let mut children = service::children_by_ids(c, &ids).await?;
    children.sort_by(|a, b| compare_de(&a.first_name, &b.first_name));
    let history = service::group_history(c, &ids).await?;
    let hidden = service::hidden_guardians(c, me).await?;
    type Link = (i64, i64, String, Option<String>, String, Option<String>);
    let links: Vec<Link> = sqlx::query_as(
        "SELECT g.child_id, u.id, u.name, g.relation, u.email, p.phone FROM child_guardians g JOIN users u ON u.id = g.user_id
         LEFT JOIN person_profiles p ON p.user_id = u.id WHERE g.child_id IN (SELECT value FROM json_each(?)) ORDER BY g.rowid",
    )
    .bind(id_list(&ids))
    .fetch_all(&mut *c)
    .await?;
    // the regular team of each group
    let team: Vec<(i64, i64, String)> = sqlx::query_as(
        "SELECT DISTINCT s.group_id, u.id, u.name FROM staff_groups s JOIN users u ON u.id = s.user_id
         WHERE s.kind = 'stamm' AND u.active = 1 ORDER BY u.id",
    )
    .fetch_all(&mut *c)
    .await?;
    let contacts = service::pickup_persons(c, &ids, &day).await?;
    let consents = service::consents_of(c, &ids, &hidden).await?;
    let requests = service::change_requests(c, &ids, &hidden).await?;
    Ok(children
        .iter()
        .map(|k| {
            let group = service::group_on(&history, k.id, &day);
            let in_group = |id: i64| group.is_some_and(|g| g.group_id == id);
            let guardians: Vec<Value> = links
                .iter()
                .filter(|l| l.0 == k.id)
                .map(|(_, id, name, relation, email, phone)| {
                    let show = !hidden.contains(id);
                    json!({
                        "id": id, "name": name, "relation": relation, "me": *id == me.id,
                        "email": show.then_some(email), "phone": phone.as_ref().filter(|_| show),
                    })
                })
                .collect();
            let team: Vec<Value> = team.iter().filter(|t| in_group(t.0)).map(|t| json!({ "id": t.1, "name": t.2 })).collect();
            let contacts: Vec<Value> = contacts.iter().filter(|p| p.child_id == k.id && p.visible(&hidden)).map(|p| p.to_json()).collect();
            let upcoming: Vec<&calendar::Item> =
                upcoming.iter().filter(|i| i.group_ids.is_empty() || i.group_ids.iter().any(|g| in_group(*g))).take(8).collect();
            json!({
                "id": k.id, "firstName": k.first_name, "lastName": k.last_name, "birthDate": k.birth_date, "startDate": k.start_date,
                "endDate": k.end_date, "careHours": k.care_hours, "allergies": k.allergies, "careNotes": k.care_notes,
                "group": group.map(|g| g.group_json()), "team": team, "guardians": guardians, "contacts": contacts,
                "consents": consents.iter().filter(|x| x["childId"] == k.id).collect::<Vec<_>>(),
                "changeRequests": requests.iter().filter(|r| r.child_id == k.id).map(|r| r.to_json()).collect::<Vec<_>>(),
                "upcoming": upcoming,
            })
        })
        .collect())
}

// --- Consents ------------------------------------------------------------------------------------

/// Only active kinds can be answered or asked for; the one for health data has its own way
async fn require_active_kinds(c: &mut SqliteConnection, keys: &[&str]) -> Result<(), ApiError> {
    if keys.contains(&HEALTH_CONSENT_KEY) {
        return Err(ApiError::new(400, "Die Einwilligung in Gesundheitsangaben wird gesondert erteilt (unter „Allergien & Hinweise“)"));
    }
    let kinds = service::all_consent_kinds(c).await?;
    let active: HashSet<&str> = kinds.iter().filter(|k| !k.archived).map(|k| k.key.as_str()).collect();
    let unknown: Vec<&str> = keys.iter().copied().filter(|k| !active.contains(k)).collect();
    if unknown.is_empty() { Ok(()) } else { Err(ApiError::new(400, format!("Unbekanntes Einverständnis: {}", unknown.join(", ")))) }
}

fn consent_kind(key: &str) -> Result<&str, ApiError> {
    if (1..=60).contains(&key.chars().count()) { Ok(key) } else { Err(invalid("kind", "Text (1–60 Zeichen) erwartet")) }
}

/// POST /api/my/children/:id/consents { answers } – first answers, several at once. Afterwards only `revoke` (at once)
/// and `request` (the kita confirms).
pub async fn answer_consents(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let Some(Value::Object(given)) = m.get("answers") else { return Err(invalid("answers", "Objekt erwartet")) };
    let mut answers: Vec<(&str, bool)> = Vec::new();
    for (k, v) in given {
        answers.push((consent_kind(k)?, v.as_bool().ok_or_else(|| invalid("answers", "Wahr oder falsch erwartet"))?));
    }
    if answers.is_empty() {
        return Err(invalid("answers", "Bitte mindestens eine Antwort wählen"));
    }
    let mut ch = Change::start(db, me, id).await?;
    require_active_kinds(&mut ch.tx, &answers.iter().map(|a| a.0).collect::<Vec<_>>()).await?;
    let mut locked = Vec::new();
    for (kind, _) in &answers {
        if service::consent(&mut ch.tx, id, kind).await?.is_some() {
            locked.push(service::consent_label(&mut ch.tx, kind).await?);
        }
    }
    if !locked.is_empty() {
        let msg = format!("Schon erklärt: {}. Änderungen bitte über Widerruf bzw. Anfrage.", locked.join(", "));
        return Err(ApiError::new(409, msg));
    }
    let mut changes = Map::new();
    for (kind, granted) in answers {
        service::set_consent(&mut ch.tx, id, kind, granted, Some(ch.me.id)).await?;
        changes.insert(kind.into(), json!([null, granted]));
    }
    let summary = format!("Einverständniserklärungen für {} abgegeben", ch.child.first_name);
    ch.log("child.consent", &summary, changes).await?;
    let out = ch.consents().await?;
    ch.tx.commit().await?;
    Ok(Json(out))
}

/// POST /api/my/children/:id/consents/:kind/revoke – effective at once (Art. 7 (3) GDPR); the kita is told
pub async fn revoke_consent(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, kind)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let kind = consent_kind(&kind)?;
    let mut ch = Change::start(db, me, id).await?;
    // only /health-consent also deletes the data
    if kind == HEALTH_CONSENT_KEY {
        return Err(ApiError::new(400, "Die Einwilligung in Gesundheitsangaben bitte unter „Allergien & Hinweise“ widerrufen"));
    }
    if service::consent(&mut ch.tx, id, kind).await? != Some(true) {
        return Err(ApiError::new(409, "Dieses Einverständnis ist nicht erteilt"));
    }
    service::set_consent(&mut ch.tx, id, kind, false, Some(ch.me.id)).await?;
    let label = service::consent_label(&mut ch.tx, kind).await?;
    let summary = format!("Einverständnis „{label}“ für {} widerrufen", ch.child.first_name);
    ch.log("child.consentRevoked", &summary, one_change(kind, json!(true), json!(false))).await?;
    let out = ch.consents().await?;
    ch.tx.commit().await?;
    let body = format!("{} hat „{label}“ widerrufen.", ch.me.name);
    tell_managers(&state, &ch.db, &ch.me, &ch.child, "child.consentRevoked", "Einverständnis widerrufen:", body).await?;
    Ok(Json(out))
}

/// POST /api/my/children/:id/consents/:kind/request – gives a refused consent later: the kita confirms
pub async fn request_consent(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, kind)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let kind = consent_kind(&kind)?;
    let mut ch = Change::start(db, me, id).await?;
    match service::consent(&mut ch.tx, id, kind).await? {
        None => return Err(ApiError::new(409, "Noch nicht erklärt – bitte direkt auswählen und speichern")),
        Some(true) => return Err(ApiError::new(409, "Dieses Einverständnis ist schon erteilt")),
        Some(false) => {}
    }
    let pending: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM child_change_requests WHERE child_id = ? AND consent_kind = ? AND status = 'offen')",
    )
    .bind(id)
    .bind(kind)
    .fetch_one(&mut *ch.tx)
    .await?;
    if pending {
        return Err(ApiError::new(409, "Dafür gibt es schon eine offene Anfrage"));
    }
    require_active_kinds(&mut ch.tx, &[kind]).await?;
    let label = service::consent_label(&mut ch.tx, kind).await?;
    let out = ch.request(&format!("Einverständnis „{label}“ nachträglich erteilen"), Some(kind)).await?;
    ch.tx.commit().await?;
    let body = format!("{} möchte „{label}“ erteilen.", ch.me.name);
    tell_managers(&state, &ch.db, &ch.me, &ch.child, "child.changeRequest", "Einverständnis-Anfrage zu", body).await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

// --- Health data ---------------------------------------------------------------------------------

/// POST /api/my/children/:id/health-consent { granted } – explicit consent (Art. 9 (2) a GDPR). Withdrawing it deletes
/// allergies and care notes at once.
pub async fn health_consent(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let granted = Obj(&validate::object(body)?).opt_bool("granted")?.ok_or_else(|| invalid("granted", "Wahr oder falsch erwartet"))?;
    let mut ch = Change::start(db, me, id).await?;
    let before = service::consent(&mut ch.tx, id, HEALTH_CONSENT_KEY).await?;
    if before == Some(granted) {
        return Err(ApiError::new(409, if granted { "Einwilligung besteht bereits" } else { "Einwilligung wurde bereits widerrufen" }));
    }
    service::set_consent(&mut ch.tx, id, HEALTH_CONSENT_KEY, granted, Some(ch.me.id)).await?;
    let first_name = ch.child.first_name.clone();
    if !granted && ch.child.has_care_info() {
        sqlx::query("UPDATE children SET allergies = NULL, care_notes = NULL WHERE id = ?").bind(id).execute(&mut *ch.tx).await?;
        let mut changes = one_change("allergies", redact(ch.child.allergies.as_deref()), Value::Null);
        changes.extend(one_change("careNotes", redact(ch.child.care_notes.as_deref()), Value::Null));
        let summary = format!("Allergien/Hinweise für {first_name} nach Widerruf der Einwilligung gelöscht");
        ch.log("child.careInfoDeleted", &summary, changes).await?;
    }
    let (action, summary) = if granted {
        ("child.healthConsent", format!("Einwilligung in Gesundheitsangaben (Art. 9 Abs. 2 lit. a DSGVO) für {first_name} erteilt"))
    } else {
        ("child.healthConsentRevoked", format!("Einwilligung in Gesundheitsangaben für {first_name} widerrufen (Art. 7 Abs. 3 DSGVO)"))
    };
    ch.log(action, &summary, one_change(HEALTH_CONSENT_KEY, json!(before), json!(granted))).await?;
    let out = ch.consents().await?;
    ch.tx.commit().await?;
    if !granted {
        let body = format!("{} hat die Einwilligung widerrufen – Allergien/Hinweise wurden gelöscht.", ch.me.name);
        let title = "Einwilligung Gesundheitsangaben widerrufen:";
        tell_managers(&state, &ch.db, &ch.me, &ch.child, "child.healthConsentRevoked", title, body).await?;
    }
    Ok(Json(out))
}

/// Text or `null`, but not missing
fn nullable_text(o: &Obj, k: &str, max: usize) -> Result<Option<String>, ApiError> {
    o.opt_text(k, max)?.map(empty_to_null).ok_or_else(|| invalid(k, "Fehlt"))
}

/// PATCH /api/my/children/:id/care-info { allergies, careNotes } – only with the consent; the kita is told that
/// something changed, not what
pub async fn care_info(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let (allergies, care_notes) = (nullable_text(&o, "allergies", 1000)?, nullable_text(&o, "careNotes", 2000)?);
    let mut ch = Change::start(db, me, id).await?;
    if !service::has_health_consent(&mut ch.tx, id).await? {
        return Err(ApiError::new(
            409,
            "Ohne Einwilligung in Gesundheitsangaben (Art. 9 Abs. 2 lit. a DSGVO) können keine Allergien oder Hinweise gespeichert werden. Bitte zuerst die Einwilligung erteilen.",
        ));
    }
    let out = Json(json!({ "allergies": allergies, "careNotes": care_notes }));
    sqlx::query("UPDATE children SET allergies = ?, care_notes = ? WHERE id = ?")
        .bind(allergies)
        .bind(care_notes)
        .bind(id)
        .execute(&mut *ch.tx)
        .await?;
    let after = service::child(&mut ch.tx, id).await?;
    let changes = crate::family_routes::care_info_changes(&ch.child, &after);
    if changes.is_empty() {
        return Ok(out);
    }
    let what = match (changes.contains_key("allergies"), changes.contains_key("careNotes")) {
        (true, true) => "Allergien und Hinweise",
        (true, false) => "die Allergien",
        _ => "die Hinweise",
    };
    let summary = format!("Allergien/Hinweise für {} geändert", ch.child.first_name);
    ch.log("child.careInfo", &summary, changes).await?;
    ch.tx.commit().await?;
    let body = format!("{} hat {what} aktualisiert.", ch.me.name);
    tell_managers(&state, &ch.db, &ch.me, &ch.child, "child.careInfo", "Allergien/Hinweise geändert:", body).await?;
    Ok(out)
}

// --- Change requests -----------------------------------------------------------------------------

/// POST /api/my/children/:id/change-requests { message }
pub async fn request_change(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Response, ApiError> {
    let (db, me) = guardian(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let message = Obj(&validate::object(body)?).text("message", 3, 2000, "Bitte beschreiben, was geändert werden soll")?;
    let mut ch = Change::start(db, me, id).await?;
    let out = ch.request(&message, None).await?;
    ch.tx.commit().await?;
    let mut short: String = message.chars().take(300).collect();
    if short.len() < message.len() {
        short.push_str(" …");
    }
    let body = format!("{}: {short}", ch.me.name);
    tell_managers(&state, &ch.db, &ch.me, &ch.child, "child.changeRequest", "Änderungswunsch zu", body).await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}
