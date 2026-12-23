//! `/api/duties`: see and sign up the own family with `duties.view`, organise with `duties.manage`. Every change loads,
//! checks and writes within one write transaction, so two families never get the same last place; messages go out after
//! the commit.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission};
use crate::dates::{add_days, monday_of, today};
use crate::duties::{self, Account, Assignment, Correction, Filter, KitaYear, NewCorrection, Rules, Series, Slot, member_ids, message};
use crate::families::{Family, family, family_ids_of_user, family_list, set_columns};
use crate::leave_days::number;
use crate::notifications::{NotifyInput, notify};
use crate::vacation::{IMMEDIATE, Queries, db_date};
use crate::validate::{self, Obj, Params, empty_to_null, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, audit, iso_now, organisation, subjects};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;

const DAY_MINUTES: i64 = 24 * 60;

fn error(status: u16, text: &str) -> ApiError {
    ApiError::new(status, text)
}

async fn start(state: &AppState, headers: &HeaderMap, permission: &str) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "duties.view").await?;
    if !me.can(permission) {
        return Err(error(403, "Keine Berechtigung"));
    }
    Ok((db, me))
}

/// Slots as this person sees them
async fn views(c: &mut SqliteConnection, me: &SessionUser, slots: &[Slot]) -> Result<Vec<Value>, sqlx::Error> {
    let mine = family_ids_of_user(c, me.id).await?;
    let day = today().to_string();
    Ok(slots.iter().map(|s| s.to_json(&mine, &day)).collect())
}

/// One slot after a change
async fn answer(db: &SqlitePool, me: &SessionUser, id: i64) -> Result<Value, ApiError> {
    let mut c = db.acquire().await?;
    let slot = duties::slot(&mut c, id).await?;
    Ok(views(&mut c, me, &[slot]).await?.remove(0))
}

async fn assignment(c: &mut SqliteConnection, id: i64) -> Result<(Assignment, Slot), ApiError> {
    let missing = || error(404, "Eintrag nicht gefunden");
    let slot_id: Option<i64> =
        sqlx::query_scalar("SELECT slot_id FROM duty_assignments WHERE id = ?").bind(id).fetch_optional(&mut *c).await?;
    let slot = duties::slot(c, slot_id.ok_or_else(missing)?).await?;
    let a = slot.assignments.iter().find(|a| a.id == id).cloned().ok_or_else(missing)?;
    Ok((a, slot))
}

/// Family of the signed-in person (with several: the given one)
async fn my_family(c: &mut SqliteConnection, me: &SessionUser, wanted: Option<i64>) -> Result<i64, ApiError> {
    let mine = family_ids_of_user(c, me.id).await?;
    match (mine.as_slice(), wanted.filter(|f| *f != 0)) {
        ([], _) => Err(error(400, "Du bist keiner Familie zugeordnet. Bitte wende dich an die Kita.")),
        (all, Some(f)) if all.contains(&f) => Ok(f),
        (_, Some(_)) => Err(error(403, "Nicht deine Familie")),
        ([one], None) => Ok(*one),
        _ => Err(error(400, "Bitte wähle, für welche Familie du dich einträgst")),
    }
}

/// Signs a family up; `assigned_by`: none when it did so itself
async fn add_assignment(
    c: &mut SqliteConnection,
    slot: &Slot,
    family_id: i64,
    user_id: Option<i64>,
    assigned_by: Option<i64>,
) -> Result<(), ApiError> {
    if slot.has_family(family_id) {
        return Err(error(409, "Diese Familie ist hier schon eingetragen"));
    }
    if slot.free() == 0 {
        return Err(error(409, "Dieser Dienst ist schon voll"));
    }
    // whoever signs up for a needed duty has already confirmed it
    let confirmed = (slot.needed() && assigned_by.is_none()).then(iso_now);
    sqlx::query("INSERT INTO duty_assignments (slot_id, family_id, user_id, assigned_by, confirmed_at) VALUES (?, ?, ?, ?, ?)")
        .bind(slot.id)
        .bind(family_id)
        .bind(user_id)
        .bind(assigned_by)
        .bind(confirmed)
        .execute(c)
        .await?;
    Ok(())
}

async fn watch(db: &SqlitePool, slot: &Slot, people: &[i64]) -> Result<(), sqlx::Error> {
    match slot.subject_id {
        Some(subject) => subjects::watch(db, subject, people, "beteiligt").await,
        None => Ok(()),
    }
}

async fn log(c: &mut SqliteConnection, me: &SessionUser, action: &str, slot: &Slot, summary: &str) -> Result<(), sqlx::Error> {
    audit::write(c, Some((me.id, &me.name)), action, "duty_slot", Some(slot.id.to_string()), summary).await
}

async fn log_family(c: &mut SqliteConnection, me: &SessionUser, action: &str, id: i64, summary: &str) -> Result<(), sqlx::Error> {
    audit::write(c, Some((me.id, &me.name)), action, "family", Some(id.to_string()), summary).await
}

/// Members of a family, except whoever caused it
async fn to_family(
    c: &mut SqliteConnection,
    family_id: i64,
    me: &SessionUser,
    kind: &str,
    title: String,
    body: Option<String>,
    slot: &Slot,
) -> Result<NotifyInput, ApiError> {
    Ok(message(member_ids(&family(c, family_id).await?), me.id, kind, title, body, slot))
}

fn not_from_family(f: &Family, user_id: Option<i64>) -> Result<(), ApiError> {
    match user_id {
        Some(u) if !f.members.iter().any(|m| m.id == u) => Err(error(400, "Person gehört nicht zur Familie")),
        _ => Ok(()),
    }
}

// --- Overview and slots ---------------------------------------------------------------------------

/// GET /api/duties/overview
pub async fn overview(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let mut c = db.acquire().await?;
    let rules = Rules::load(&mut c).await?;
    let year = KitaYear::new(rules.current_year(), rules.start_month)?;
    let mine = family_ids_of_user(&mut c, me.id).await?;
    let families: Vec<Value> = duties::accounts(&mut c, year.year, Some(&mine), today())
        .await?
        .iter()
        .map(|a| json!({ "id": a.family_id, "name": a.family_name, "account": a.to_json() }))
        .collect();
    let now = today();
    let slots = duties::slots_between(&mut c, now, add_days(now, 365)).await?;
    let day = now.to_string();
    let pick = |wanted: &dyn Fn(&Assignment) -> bool| -> Vec<Value> {
        slots.iter().filter(|s| s.assignments.iter().any(wanted)).map(|s| s.to_json(&mine, &day)).collect()
    };
    Ok(Json(json!({
        "year": year.to_json(), "families": families, "upcoming": pick(&|a| mine.contains(&a.family_id)),
        "offered": pick(&|a| a.offered_at.is_some() && a.planned() && !mine.contains(&a.family_id)),
    })))
}

/// GET /api/duties/slots
pub async fn list_slots(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let q = Params(&q);
    let (from, to, type_id) = (q.date("from")?, q.date("to")?, q.opt_id("typeId")?.filter(|t| *t != 0));
    if from > to {
        return Err(error(400, "Zeitraum ungültig"));
    }
    if add_days(from, 400) < to {
        return Err(error(400, "Zeitraum zu lang (max. 400 Tage)"));
    }
    let mut c = db.acquire().await?;
    let slots = duties::slots(&mut c, Filter { from: Some(from), to: Some(to), type_id, ..Default::default() }).await?;
    Ok(Json(json!(views(&mut c, &me, &slots).await?)))
}

/// GET /api/duties/slots/{id}
pub async fn get_slot(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    Ok(Json(answer(&db, &me, path_int("id", &id)?).await?))
}

/// What slots and series have in common; missing values come from the slot being changed or from the kind of duty
struct SlotInput {
    type_id: Option<i64>,
    start_time: Option<Option<String>>,
    end_time: Option<Option<String>>,
    minutes: Option<i64>,
    capacity: Option<i64>,
    group_id: Option<Option<i64>>,
    note: Option<Option<String>>,
}

struct SlotValues {
    type_id: i64,
    start_time: Option<String>,
    end_time: Option<String>,
    minutes: i64,
    capacity: i64,
    group_id: Option<i64>,
    note: Option<String>,
}

impl SlotInput {
    fn parse(o: &Obj, partial: bool) -> Result<Self, ApiError> {
        let type_id = o.opt_id("typeId")?;
        if type_id.is_none() && !partial {
            return Err(invalid("typeId", "Ganze Zahl erwartet"));
        }
        Ok(Self {
            type_id,
            start_time: o.opt_time("startTime")?,
            end_time: o.opt_time("endTime")?,
            minutes: o.opt_int("minutes", 0, DAY_MINUTES)?,
            capacity: o.opt_int("capacity", 1, 50)?,
            group_id: if o.get("groupId").is_some_and(Value::is_null) { Some(None) } else { o.opt_id("groupId")?.map(Some) },
            note: o.opt_text("note", 500)?,
        })
    }

    async fn resolve(self, c: &mut SqliteConnection, old: Option<&Slot>) -> Result<SlotValues, ApiError> {
        let kind = duty_type(c, self.type_id.or(old.map(|s| s.type_id)).unwrap_or_default()).await?;
        if kind.archived_at.is_some() {
            return Err(error(400, "Diese Dienstart ist archiviert"));
        }
        let start_time = self.start_time.unwrap_or_else(|| old.and_then(|s| s.start_time.clone()));
        let end_time = self.end_time.unwrap_or_else(|| old.and_then(|s| s.end_time.clone()));
        if let (Some(start), Some(end)) = (&start_time, &end_time)
            && end <= start
        {
            return Err(error(400, "Ende liegt vor Beginn"));
        }
        let group_id = self.group_id.unwrap_or_else(|| old.and_then(|s| s.group_id));
        if let Some(g) = group_id {
            organisation::require_active_group(c, g).await?;
        }
        Ok(SlotValues {
            type_id: kind.id,
            start_time,
            end_time,
            minutes: self.minutes.or(old.map(|s| s.minutes)).unwrap_or(kind.default_minutes),
            capacity: self.capacity.or(old.map(|s| s.capacity)).unwrap_or(kind.capacity),
            group_id,
            note: empty_to_null(self.note.unwrap_or_else(|| old.and_then(|s| s.note.clone()))),
        })
    }
}

/// POST /api/duties/slots
pub async fn create_slot(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let m = validate::object(body)?;
    let input = SlotInput::parse(&Obj(&m), false)?;
    let date = Obj(&m).date("date")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let v = input.resolve(&mut tx, None).await?;
    let subject = subjects::create(&mut *tx, "duty_slot").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO duty_slots (subject_id, type_id, date, start_time, end_time, minutes, capacity, group_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(subject)
    .bind(v.type_id)
    .bind(date.to_string())
    .bind(v.start_time)
    .bind(v.end_time)
    .bind(v.minutes)
    .bind(v.capacity)
    .bind(v.group_id)
    .bind(v.note)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(answer(&db, &me, id).await?)).into_response())
}

/// PATCH /api/duties/slots/{id}
pub async fn update_slot(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let input = SlotInput::parse(&Obj(&m), true)?;
    let date = Obj(&m).opt_date("date")?.map(|d| d.to_string());
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = duties::slot(&mut tx, id).await?;
    let v = input.resolve(&mut tx, Some(&old)).await?;
    if v.capacity < old.active() {
        return Err(error(400, "Es sind schon mehr Familien eingetragen"));
    }
    let date = date.unwrap_or_else(|| old.date.clone());
    let moved = date != old.date;
    if moved {
        let taken: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM duty_slots WHERE series_id = ? AND date = ?)")
            .bind(old.series_id)
            .bind(&date)
            .fetch_one(&mut *tx)
            .await?;
        if taken {
            return Err(error(409, "An diesem Tag gibt es in der Serie schon einen Termin"));
        }
    }
    sqlx::query(
        "UPDATE duty_slots SET type_id = ?, date = ?, start_time = ?, end_time = ?, minutes = ?, capacity = ?, group_id = ?, note = ? WHERE id = ?",
    )
    .bind(v.type_id)
    .bind(&date)
    .bind(v.start_time)
    .bind(v.end_time)
    .bind(v.minutes)
    .bind(v.capacity)
    .bind(v.group_id)
    .bind(v.note)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let slot = duties::slot(&mut tx, id).await?;
    let mut messages = Vec::new();
    if moved {
        let (title, text) = (format!("Dienst verschoben: {}", slot.type_name), format!("jetzt {}", slot.label()?));
        for a in &slot.assignments {
            messages.push(to_family(&mut tx, a.family_id, &me, "duty.moved", title.clone(), Some(text.clone()), &slot).await?);
        }
    }
    tx.commit().await?;
    for n in &messages {
        notify(&state, &db, n).await?;
    }
    Ok(Json(answer(&db, &me, id).await?))
}

/// DELETE /api/duties/slots/{id}
pub async fn delete_slot(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut slot = duties::slot(&mut tx, path_int("id", &id)?).await?;
    // the subject goes with the slot
    slot.subject_id = None;
    let mut messages = Vec::new();
    if slot.date >= today().to_string() {
        for a in slot.assignments.iter().filter(|a| a.planned()) {
            let title = format!("Dienst entfällt: {}", slot.label()?);
            messages.push(to_family(&mut tx, a.family_id, &me, "duty.cancelled", title, None, &slot).await?);
        }
    }
    sqlx::query("DELETE FROM duty_slots WHERE id = ?").bind(slot.id).execute(&mut *tx).await?;
    if !slot.assignments.is_empty() {
        let names = slot.assignments.iter().map(|a| a.family_name.as_str()).collect::<Vec<_>>().join(", ");
        log(&mut tx, &me, "duty.slotDeleted", &slot, &format!("Dienst gelöscht: {} ({names})", slot.label()?)).await?;
    }
    tx.commit().await?;
    for n in &messages {
        notify(&state, &db, n).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

// --- Sign up, hand over, take over (families) --------------------------------------------------------

/// POST /api/duties/slots/{id}/signup
pub async fn sign_up(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let id = path_int("id", &id)?;
    let wanted = Obj(&validate::object(body)?).opt_id("familyId")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let slot = duties::slot(&mut tx, id).await?;
    if slot.date < today().to_string() {
        return Err(error(400, "Dieser Dienst liegt in der Vergangenheit"));
    }
    let family_id = my_family(&mut tx, &me, wanted).await?;
    add_assignment(&mut tx, &slot, family_id, Some(me.id), None).await?;
    let members = member_ids(&family(&mut tx, family_id).await?);
    tx.commit().await?;
    watch(&db, &slot, &members).await?;
    // the name of the duty, but not of the family
    let summary =
        Summary { title: Some(slot.type_name.clone()), date: Some(slot.date.clone()), path: Some("/dienste".into()), ..Default::default() };
    let data = json!({ "slotId": id, "familyId": family_id, "date": slot.date });
    emit_event(&state, &db, "duty.signed_up", data, summary, None).await?;
    Ok((StatusCode::CREATED, Json(answer(&db, &me, id).await?)).into_response())
}

/// DELETE /api/duties/assignments/{id}: the own family before the day; `duties.manage` at any time
pub async fn remove_assignment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, slot) = assignment(&mut tx, path_int("id", &id)?).await?;
    let manage = me.can("duties.manage");
    let own = family_ids_of_user(&mut tx, me.id).await?.contains(&a.family_id);
    if !manage && !own {
        return Err(error(403, "Keine Berechtigung"));
    }
    if !manage && slot.date <= today().to_string() {
        return Err(error(409, "Am Tag des Dienstes bitte an die Dienstkoordination wenden – oder den Dienst zum Tausch anbieten"));
    }
    sqlx::query("DELETE FROM duty_assignments WHERE id = ?").bind(a.id).execute(&mut *tx).await?;
    let mut told = None;
    if !own {
        let (title, text) = (format!("Ausgetragen: {}", slot.label()?), format!("von {}", me.name));
        told = Some(to_family(&mut tx, a.family_id, &me, "duty.removed", title, Some(text), &slot).await?);
        log(&mut tx, &me, "duty.unassigned", &slot, &format!("{} ausgetragen: {}", a.family_name, slot.label()?)).await?;
    }
    tx.commit().await?;
    if let Some(n) = told {
        notify(&state, &db, &n).await?;
    }
    Ok(Json(answer(&db, &me, slot.id).await?))
}

/// POST /api/duties/assignments/{id}/confirm: the family confirms help the kita asked for
pub async fn confirm(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, slot) = assignment(&mut tx, path_int("id", &id)?).await?;
    if !family_ids_of_user(&mut tx, me.id).await?.contains(&a.family_id) {
        return Err(error(403, "Nicht der Dienst deiner Familie"));
    }
    if !slot.needed() {
        return Err(error(409, "Dieser Dienst muss nicht bestätigt werden"));
    }
    if a.confirmed_at.is_none() {
        sqlx::query("UPDATE duty_assignments SET confirmed_at = ?, user_id = coalesce(user_id, ?) WHERE id = ?")
            .bind(iso_now())
            .bind(me.id)
            .bind(a.id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    if a.confirmed_at.is_none()
        && let Some(by) = slot.needed_by
    {
        let title = format!("Bestätigt: {}", slot.label()?);
        let mut n = message(vec![by], me.id, "duty.confirmed", title, Some(format!("{} kommt.", me.name)), &slot);
        n.link = Some(format!("/dienstplan?woche={}", monday_of(db_date(&slot.date)?)));
        notify(&state, &db, &n).await?;
    }
    Ok(Json(answer(&db, &me, slot.id).await?))
}

/// POST /api/duties/assignments/{id}/offer: offer for a swap or withdraw the offer
pub async fn offer(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let id = path_int("id", &id)?;
    let offered = Obj(&validate::object(body)?).opt_bool("offered")?.ok_or_else(|| invalid("offered", "Wahr oder falsch erwartet"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, slot) = assignment(&mut tx, id).await?;
    if !family_ids_of_user(&mut tx, me.id).await?.contains(&a.family_id) {
        return Err(error(403, "Nicht der Dienst deiner Familie"));
    }
    let day = today().to_string();
    if slot.date < day || !a.planned() {
        return Err(error(409, "Dieser Dienst kann nicht mehr getauscht werden"));
    }
    sqlx::query("UPDATE duty_assignments SET offered_at = ? WHERE id = ?").bind(offered.then(iso_now)).bind(a.id).execute(&mut *tx).await?;
    // everyone else with children in care
    let others: Vec<i64> = if offered && a.offered_at.is_none() {
        let all = family_list(&mut tx, None).await?;
        all.iter().filter(|f| f.active_on(&day) && !slot.has_family(f.id)).flat_map(member_ids).collect()
    } else {
        vec![]
    };
    tx.commit().await?;
    let text = format!("{} sucht jemanden, der übernimmt.", a.family_name);
    let title = format!("Dienst abzugeben: {}", slot.label()?);
    notify(&state, &db, &message(others, me.id, "duty.offered", title, Some(text), &slot)).await?;
    Ok(Json(answer(&db, &me, slot.id).await?))
}

/// POST /api/duties/assignments/{id}/take: take over an offered duty
pub async fn take(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let id = path_int("id", &id)?;
    let wanted = Obj(&validate::object(body)?).opt_id("familyId")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, slot) = assignment(&mut tx, id).await?;
    if a.offered_at.is_none() || !a.planned() {
        return Err(error(409, "Dieser Dienst wird nicht (mehr) zum Tausch angeboten"));
    }
    if slot.date < today().to_string() {
        return Err(error(409, "Dieser Dienst liegt in der Vergangenheit"));
    }
    let family_id = my_family(&mut tx, &me, wanted).await?;
    if slot.has_family(family_id) {
        return Err(error(409, "Deine Familie ist hier schon eingetragen"));
    }
    sqlx::query(
        "UPDATE duty_assignments SET family_id = ?, user_id = ?, offered_at = NULL, assigned_by = NULL, confirmed_at = ? WHERE id = ?",
    )
    .bind(family_id)
    .bind(me.id)
    .bind(slot.needed().then(iso_now))
    .bind(a.id)
    .execute(&mut *tx)
    .await?;
    let taker = family(&mut tx, family_id).await?;
    let title = format!("{} übernimmt euren Dienst", me.name);
    let told = to_family(&mut tx, a.family_id, &me, "duty.taken", title, Some(slot.label()?), &slot).await?;
    let summary = format!("Dienst getauscht: {} – {} → {}", slot.label()?, a.family_name, taker.name);
    log(&mut tx, &me, "duty.swapped", &slot, &summary).await?;
    tx.commit().await?;
    watch(&db, &slot, &member_ids(&taker)).await?;
    notify(&state, &db, &told).await?;
    Ok(Json(answer(&db, &me, slot.id).await?))
}

// --- Organise (duties.manage) -------------------------------------------------------------------------

/// POST /api/duties/slots/{id}/assign
pub async fn assign(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let family_id = Obj(&m).opt_id("familyId")?.ok_or_else(|| invalid("familyId", "Ganze Zahl erwartet"))?;
    let user_id = opt_user(&Obj(&m))?.flatten();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let slot = duties::slot(&mut tx, id).await?;
    let f = family(&mut tx, family_id).await?;
    not_from_family(&f, user_id)?;
    // the primary contact comes first
    let who = user_id.or_else(|| f.members.first().map(|m| m.id));
    add_assignment(&mut tx, &slot, family_id, who, Some(me.id)).await?;
    tx.commit().await?;
    let members = member_ids(&f);
    watch(&db, &slot, &members).await?;
    let text = format!("{} · eingeteilt von {}", slot.label()?, me.name);
    let title = format!("Neuer Dienst für euch: {}", slot.type_name);
    notify(&state, &db, &message(members, me.id, "duty.assigned", title, Some(text), &slot)).await?;
    Ok((StatusCode::CREATED, Json(answer(&db, &me, id).await?)).into_response())
}

fn opt_user(o: &Obj) -> Result<Option<Option<i64>>, ApiError> {
    if o.get("userId").is_some_and(Value::is_null) { Ok(Some(None)) } else { Ok(o.opt_id("userId")?.map(Some)) }
}

/// PATCH /api/duties/assignments/{id}: mark as cancelled, change the credited time or the person
pub async fn update_assignment(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let status = o.opt_enum("status", &["geplant", "ausgefallen"], false)?.flatten();
    let minutes = o.opt_nullable_int("minutes", 0, DAY_MINUTES)?;
    let user_id = opt_user(&o)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let (a, slot) = assignment(&mut tx, id).await?;
    not_from_family(&family(&mut tx, a.family_id).await?, user_id.flatten())?;
    let status = status.filter(|s| *s != a.status);
    if status.as_deref() == Some("geplant") && slot.free() == 0 {
        return Err(error(409, "Dieser Dienst ist schon voll"));
    }
    let mut set: Vec<(&'static str, Value)> = Vec::new();
    set.extend(status.as_ref().map(|s| ("status", json!(s))));
    set.extend(minutes.map(|n| ("minutes", json!(n))));
    set.extend(user_id.map(|u| ("user_id", json!(u))));
    set_columns(&mut tx, "duty_assignments", a.id, set).await?;
    if let Some(s) = status {
        let what = if s == "ausgefallen" { "als ausgefallen markiert" } else { "wieder als geleistet/geplant" };
        log(&mut tx, &me, &format!("duty.{s}"), &slot, &format!("{}: {} {what}", slot.label()?, a.family_name)).await?;
    }
    if let Some(n) = minutes.filter(|n| *n != a.minutes) {
        let summary = format!("{}: angerechnete Zeit für {} geändert", slot.label()?, a.family_name);
        let mut changes = Map::new();
        changes.insert("minutes".into(), json!([a.minutes.unwrap_or(slot.minutes), n.unwrap_or(slot.minutes)]));
        let slot_id = Some(slot.id.to_string());
        audit::write_changes(&mut *tx, Some((me.id, &me.name)), "duty.minutes", "duty_slot", slot_id, &summary, Some(&changes)).await?;
    }
    tx.commit().await?;
    Ok(Json(answer(&db, &me, slot.id).await?))
}

/// POST /api/duties/distribute: distribute free places in turn; with `dryRun` only a proposal
pub async fn distribute(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let (from, to, type_id) = (o.date("from")?, o.date("to")?, o.opt_id("typeId")?.filter(|t| *t != 0));
    let dry_run = o.opt_bool("dryRun")?.unwrap_or(true);
    if add_days(from, 400) < to || from > to {
        return Err(error(400, "Zeitraum ungültig (max. 400 Tage)"));
    }
    if dry_run {
        let list = duties::propose(&mut *db.acquire().await?, from, to, type_id, today()).await?;
        return Ok(Json(json!({ "proposals": list.iter().map(duties::Proposal::to_json).collect::<Vec<_>>(), "applied": false })));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let list = duties::propose(&mut tx, from, to, type_id, today()).await?;
    let mut told: Vec<(Family, Vec<&duties::Proposal>)> = Vec::new();
    for p in &list {
        let at = match told.iter().position(|t| t.0.id == p.family_id) {
            Some(i) => i,
            None => {
                told.push((family(&mut tx, p.family_id).await?, vec![]));
                told.len() - 1
            }
        };
        told[at].1.push(p);
        sqlx::query("INSERT INTO duty_assignments (slot_id, family_id, user_id, assigned_by) VALUES (?, ?, ?, ?)")
            .bind(p.slot_id)
            .bind(p.family_id)
            .bind(told[at].0.members.first().map(|m| m.id))
            .bind(me.id)
            .execute(&mut *tx)
            .await?;
    }
    let ids: Vec<i64> = list.iter().map(|p| p.slot_id).collect();
    let slots = duties::slots(&mut tx, Filter { ids: Some(&ids), ..Default::default() }).await?;
    if !list.is_empty() {
        let summary = format!("{} Dienste reihum verteilt ({from} – {to})", list.len());
        audit::write(&mut *tx, Some((me.id, &me.name)), "duty.distributed", "duty_slot", None, &summary).await?;
    }
    tx.commit().await?;
    for (f, own) in &told {
        let members = member_ids(f);
        for s in slots.iter().filter(|s| own.iter().any(|p| p.slot_id == s.id)) {
            watch(&db, s, &members).await?;
        }
        let title = match own.as_slice() {
            [one] => format!("Neuer Dienst für euch: {}", one.label),
            _ => format!("{} neue Dienste für euch", own.len()),
        };
        let n = NotifyInput {
            user_ids: members,
            category: "dienste".into(),
            kind: "duty.assigned".into(),
            title,
            body: Some(own.iter().map(|p| p.label.as_str()).collect::<Vec<_>>().join("\n")),
            link: Some("/dienste".into()),
            ..Default::default()
        };
        notify(&state, &db, &n).await?;
    }
    Ok(Json(json!({ "proposals": list.iter().map(duties::Proposal::to_json).collect::<Vec<_>>(), "applied": true })))
}

// --- Kinds of duties ----------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct DutyType {
    id: i64,
    name: String,
    description: Option<String>,
    default_minutes: i64,
    capacity: i64,
    shows_in_roster: bool,
    counts_hours: bool,
    archived_at: Option<String>,
    created_at: String,
}

impl DutyType {
    fn to_json(&self) -> Value {
        json!({
            "id": self.id, "name": self.name, "description": self.description, "defaultMinutes": self.default_minutes,
            "capacity": self.capacity, "showsInRoster": self.shows_in_roster, "countsHours": self.counts_hours,
            "archivedAt": self.archived_at, "createdAt": self.created_at,
        })
    }
}

async fn duty_type(c: &mut SqliteConnection, id: i64) -> Result<DutyType, ApiError> {
    let found = sqlx::query_as("SELECT * FROM duty_types WHERE id = ?").bind(id).fetch_optional(c).await?;
    found.ok_or_else(|| error(404, "Dienstart nicht gefunden"))
}

/// Columns to set. `partial`: only what is given, else name, minutes and capacity are required.
fn type_values(o: &Obj, partial: bool) -> Result<Vec<(&'static str, Value)>, ApiError> {
    let mut out = Vec::new();
    match o.opt_text_required("name", 1, 100, "Name fehlt")? {
        Some(name) => out.push(("name", json!(name))),
        None if partial => {}
        None => return Err(invalid("name", "Name fehlt")),
    }
    out.extend(o.opt_text("description", 1000)?.map(|d| ("description", json!(if partial { d } else { empty_to_null(d) }))));
    for (column, key, min, max) in [("default_minutes", "defaultMinutes", 0, DAY_MINUTES), ("capacity", "capacity", 1, 50)] {
        match o.opt_int(key, min, max)? {
            Some(n) => out.push((column, json!(n))),
            None if partial => {}
            None => return Err(invalid(key, "Ganze Zahl erwartet")),
        }
    }
    out.extend(o.opt_bool("showsInRoster")?.map(|b| ("shows_in_roster", json!(b))));
    out.extend(o.opt_bool("countsHours")?.map(|b| ("counts_hours", json!(b))));
    Ok(out)
}

/// GET /api/duties/types
pub async fn list_types(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, "duties.view").await?;
    let rows: Vec<DutyType> = sqlx::query_as("SELECT * FROM duty_types ORDER BY name").fetch_all(&db).await?;
    Ok(Json(json!(rows.iter().map(DutyType::to_json).collect::<Vec<_>>())))
}

/// POST /api/duties/types
pub async fn create_type(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let values = type_values(&Obj(&validate::object(body)?), false)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let id = sqlx::query_scalar("INSERT INTO duty_types (name) VALUES ('') RETURNING id").fetch_one(&mut *tx).await?;
    set_columns(&mut tx, "duty_types", id, values).await?;
    let row = duty_type(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row.to_json())).into_response())
}

/// PATCH /api/duties/types/{id}
pub async fn update_type(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let mut values = type_values(&Obj(&m), true)?;
    values.extend(Obj(&m).opt_bool("archived")?.map(|a| ("archived_at", json!(a.then(iso_now)))));
    let mut tx = db.begin_with(IMMEDIATE).await?;
    duty_type(&mut tx, id).await?;
    set_columns(&mut tx, "duty_types", id, values).await?;
    let row = duty_type(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(row.to_json()))
}

// --- Series -------------------------------------------------------------------------------------------

/// GET /api/duties/series
pub async fn list_series(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, "duties.view").await?;
    let rows: Vec<Series> = sqlx::query_as("SELECT * FROM duty_series ORDER BY weekday, start_time, id").fetch_all(&db).await?;
    let names: std::collections::HashMap<i64, String> =
        sqlx::query_as("SELECT s.id, t.name FROM duty_series s JOIN duty_types t ON t.id = s.type_id")
            .fetch_all(&db)
            .await?
            .into_iter()
            .collect();
    let views = rows.iter().map(|s| with(s.to_json(), [("typeName", json!(names.get(&s.id)))])).collect::<Vec<_>>();
    Ok(Json(json!(views)))
}

fn with<const N: usize>(mut v: Value, more: [(&str, Value); N]) -> Value {
    for (k, x) in more {
        v[k] = x;
    }
    v
}

struct SeriesInput {
    slot: SlotInput,
    weekday: i64,
    interval_weeks: i64,
    valid_from: Date,
    valid_to: Option<Date>,
    skip_closed: bool,
}

impl SeriesInput {
    fn parse(m: &Map<String, Value>) -> Result<Self, ApiError> {
        let o = Obj(m);
        let v = Self {
            slot: SlotInput::parse(&o, false)?,
            weekday: o.opt_int("weekday", 1, 7)?.ok_or_else(|| invalid("weekday", "Ganze Zahl erwartet"))?,
            interval_weeks: o.opt_int("intervalWeeks", 1, 8)?.unwrap_or(1),
            valid_from: o.date("validFrom")?,
            valid_to: o.opt_nullable_date("validTo")?.flatten(),
            skip_closed: o.opt_bool("skipClosed")?.unwrap_or(true),
        };
        if v.valid_to.is_some_and(|to| to < v.valid_from) {
            return Err(invalid("validTo", "Ende liegt vor Beginn"));
        }
        Ok(v)
    }

    /// `id`: the series to change, else a new one
    async fn save(self, c: &mut SqliteConnection, id: Option<i64>) -> Result<Series, ApiError> {
        const COLUMNS: &str =
            "type_id, start_time, end_time, minutes, capacity, group_id, note, weekday, interval_weeks, valid_from, valid_to, skip_closed";
        const MARKS: &str = "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?";
        let v = self.slot.resolve(c, None).await?;
        let sql = match id {
            Some(_) => format!("UPDATE duty_series SET ({COLUMNS}) = ({MARKS}) WHERE id = ? RETURNING *"),
            None => format!("INSERT INTO duty_series ({COLUMNS}) VALUES ({MARKS}) RETURNING *"),
        };
        let mut q = sqlx::query_as(AssertSqlSafe(sql))
            .bind(v.type_id)
            .bind(v.start_time)
            .bind(v.end_time)
            .bind(v.minutes)
            .bind(v.capacity)
            .bind(v.group_id)
            .bind(v.note)
            .bind(self.weekday)
            .bind(self.interval_weeks)
            .bind(self.valid_from.to_string())
            .bind(self.valid_to.map(|d| d.to_string()))
            .bind(self.skip_closed);
        if let Some(id) = id {
            q = q.bind(id);
        }
        Ok(q.fetch_one(c).await?)
    }
}

/// POST /api/duties/series
pub async fn create_series(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let input = SeriesInput::parse(&validate::object(body)?)?;
    let from = input.valid_from;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let s = input.save(&mut tx, None).await?;
    let created = duties::generate_slots(&mut tx, &s, from).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(with(s.to_json(), [("created", json!(created))]))).into_response())
}

/// PUT /api/duties/series/{id}: coming slots nobody signed up for are created anew, the others stay
pub async fn put_series(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let input = SeriesInput::parse(&validate::object(body)?)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if duties::series(&mut tx, id).await?.is_none() {
        return Err(error(404, "Serie nicht gefunden"));
    }
    let s = input.save(&mut tx, Some(id)).await?;
    let removed = duties::drop_free_slots(&mut tx, id).await?;
    let created = duties::generate_slots(&mut tx, &s, today()).await?;
    tx.commit().await?;
    Ok(Json(with(s.to_json(), [("created", json!(created)), ("removed", json!(removed))])))
}

/// DELETE /api/duties/series/{id}: slots someone signed up for stay
pub async fn delete_series(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    duties::drop_free_slots(&mut tx, id).await?;
    sqlx::query("DELETE FROM duty_series WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Hour accounts -------------------------------------------------------------------------------------

/// GET /api/duties/accounts
pub async fn list_accounts(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, _) = start(&state, &headers, "duties.manage").await?;
    let year = Params(&q).opt_int("year", 2000, 2100)?;
    let mut c = db.acquire().await?;
    let rules = Rules::load(&mut c).await?;
    let year = KitaYear::new(year.unwrap_or_else(|| rules.current_year()), rules.start_month)?;
    let accounts = duties::accounts(&mut c, year.year, None, today()).await?;
    Ok(Json(json!({
        "year": year.to_json(), "defaultHours": number(rules.hours_per_year),
        "accounts": accounts.iter().map(Account::to_json).collect::<Vec<_>>(),
    })))
}

/// GET /api/duties/accounts/{id}: duties and corrections of a family in a kita year (own family or `duties.manage`)
pub async fn get_account(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, Query(q): Queries) -> Answer {
    let (db, me) = start(&state, &headers, "duties.view").await?;
    let id = path_int("id", &id)?;
    let year = Params(&q).opt_int("year", 2000, 2100)?;
    let mut c = db.acquire().await?;
    if !me.can("duties.manage") && !family_ids_of_user(&mut c, me.id).await?.contains(&id) {
        return Err(error(403, "Keine Berechtigung"));
    }
    let rules = Rules::load(&mut c).await?;
    let year = KitaYear::new(year.unwrap_or_else(|| rules.current_year()), rules.start_month)?;
    let account = duties::account(&mut c, year.year, id).await?;
    let day = today().to_string();
    let mut list = Vec::new();
    for s in duties::slots_between(&mut c, year.from, year.to).await? {
        if let Some(a) = s.assignments.iter().find(|a| a.family_id == id) {
            list.push(json!({
                "slotId": s.id, "date": s.date, "label": s.label()?, "countsHours": s.counts_hours, "status": a.status,
                "minutes": a.minutes.unwrap_or(s.minutes), "userName": a.user_name, "past": s.date < day,
            }));
        }
    }
    let corrections: Vec<(i64, String, i64, String, Option<String>)> = sqlx::query_as(
        "SELECT h.id, h.date, h.minutes, h.note, u.name FROM duty_hours h LEFT JOIN users u ON u.id = h.created_by
         WHERE h.family_id = ? AND h.date >= ? AND h.date <= ? ORDER BY h.date DESC, h.id DESC",
    )
    .bind(id)
    .bind(year.from.to_string())
    .bind(year.to.to_string())
    .fetch_all(&mut *c)
    .await?;
    let corrections: Vec<Value> = corrections
        .into_iter()
        .map(|(id, date, minutes, note, by)| json!({ "id": id, "date": date, "minutes": minutes, "note": note, "createdBy": by }))
        .collect();
    Ok(Json(json!({ "year": year.to_json(), "account": account.to_json(), "duties": list, "corrections": corrections })))
}

/// PUT /api/duties/accounts/{id}/target: other hours for one kita year; `null` goes back to the setting
pub async fn put_target(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let year = o.opt_int("year", 2000, 2100)?.ok_or_else(|| invalid("year", "Ganze Zahl erwartet"))?;
    let hours = if o.get("hours").is_some_and(Value::is_null) {
        None
    } else {
        Some(o.opt_num("hours", 0.0, 500.0)?.ok_or_else(|| invalid("hours", "Zahl erwartet"))?)
    };
    let note = empty_to_null(o.opt_text("note", 200)?.flatten());
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = duties::account(&mut tx, year, id).await?;
    match hours {
        None => sqlx::query("DELETE FROM duty_obligations WHERE family_id = ? AND kita_year = ?").bind(id).bind(year),
        Some(h) => sqlx::query(
            "INSERT INTO duty_obligations (family_id, kita_year, hours, note) VALUES (?, ?, ?, ?)
             ON CONFLICT (family_id, kita_year) DO UPDATE SET hours = excluded.hours, note = excluded.note",
        )
        .bind(id)
        .bind(year)
        .bind(h)
        .bind(note),
    }
    .execute(&mut *tx)
    .await?;
    let after = duties::account(&mut tx, year, id).await?;
    let mut changes = Map::new();
    changes.insert("stunden".into(), json!([number(before.target as f64 / 60.0), number(after.target as f64 / 60.0)]));
    let summary = format!("Pflichtstunden {} ({year}) geändert", before.family_name);
    let actor = Some((me.id, me.name.as_str()));
    audit::write_changes(&mut *tx, actor, "duty.target", "family", Some(id.to_string()), &summary, Some(&changes)).await?;
    tx.commit().await?;
    Ok(Json(after.to_json()))
}

/// POST /api/duties/accounts/{id}/corrections
pub async fn create_correction(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let date = o.date("date")?;
    let minutes = o.opt_int("minutes", -100 * 60, 100 * 60)?.ok_or_else(|| invalid("minutes", "Ganze Zahl erwartet"))?;
    if minutes == 0 {
        return Err(invalid("minutes", "Bitte Zeit angeben"));
    }
    let note = o.text("note", 1, 300, "Bitte einen Grund angeben")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let f = family(&mut tx, id).await?;
    let v = NewCorrection { family_id: id, task_id: None, date, minutes, note: &note, created_by: me.id };
    let row = duties::add_correction(&mut tx, v).await?;
    let sign = if minutes > 0 { "+" } else { "" };
    let summary = format!("Stundenkonto {}: {sign}{} Std. ({note})", f.name, duties::hours(minutes));
    log_family(&mut tx, &me, "duty.correction", id, &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row.to_json())).into_response())
}

/// DELETE /api/duties/accounts/{id}/corrections/{cid}
pub async fn delete_correction(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, cid)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers, "duties.manage").await?;
    let (id, cid) = (path_int("id", &id)?, path_int("cid", &cid)?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let row: Option<Correction> = sqlx::query_as("DELETE FROM duty_hours WHERE id = ? AND family_id = ? RETURNING *")
        .bind(cid)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    let row = row.ok_or_else(|| error(404, "Buchung nicht gefunden"))?;
    let summary = format!("Korrektur gelöscht: {} Std. ({})", duties::hours(row.minutes), row.note);
    log_family(&mut tx, &me, "duty.correctionDeleted", id, &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
