//! Staff reviews with 360 degree feedback.
//!
//! - `reviews.manage` (board): creates reviews, sends questionnaires, sees the answers by name, writes the feedback
//! - the person reviewed: only their own reviews with the meeting and the shared feedback – never the answers
//! - respondents: only their own questionnaire while it is open

use std::collections::{BTreeMap, HashMap};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::audiences::{self, Rule, users_matching};
use crate::auth::{SessionUser, require_permission, require_user};
use crate::calendar::{Item, Ref};
use crate::dates::add_months;
use crate::notifications::{NotifyInput, notify};
use crate::search::compare_de;
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, audit, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;

/// A JSON column. The `json` feature of sqlx would pull the MySQL and Postgres drivers into the lock file.
struct JsonText<T>(T);

impl<T: serde::de::DeserializeOwned> TryFrom<String> for JsonText<T> {
    type Error = serde_json::Error;
    fn try_from(s: String) -> Result<Self, Self::Error> {
        serde_json::from_str(&s).map(Self)
    }
}

/// A question as it was when the review was created
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Question {
    id: i64,
    text: String,
    /// wording for the self-assessment; empty: like `text`
    #[serde(default)]
    self_text: Option<String>,
    /// `text` or `skala` (1–5)
    kind: String,
}

#[derive(sqlx::FromRow)]
struct Review {
    id: i64,
    employee_id: i64,
    employee_name: String,
    title: String,
    with_360: bool,
    with_self: bool,
    #[sqlx(try_from = "String")]
    questions: JsonText<Vec<Question>>,
    due_date: Option<String>,
    questionnaire_closed_at: Option<String>,
    meeting_date: Option<String>,
    meeting_time: Option<String>,
    location: Option<String>,
    feedback: Option<String>,
    feedback_shared_at: Option<String>,
    closed_at: Option<String>,
    answers_deleted_at: Option<String>,
    created_at: String,
}

const REVIEWS: &str = "SELECT r.id, r.employee_id, u.name AS employee_name, r.title, r.with_360, r.with_self, r.questions, r.due_date,
    r.questionnaire_closed_at, r.meeting_date, r.meeting_time, r.location, r.feedback, r.feedback_shared_at, r.closed_at,
    r.answers_deleted_at, r.created_at FROM reviews r JOIN users u ON u.id = r.employee_id";

impl Review {
    async fn load(c: &mut SqliteConnection, id: i64) -> Result<Self, ApiError> {
        sqlx::query_as(AssertSqlSafe(format!("{REVIEWS} WHERE r.id = ?")))
            .bind(id)
            .fetch_optional(c)
            .await?
            .ok_or_else(|| ApiError::new(404, "Gespräch nicht gefunden"))
    }

    fn has_questionnaires(&self) -> bool {
        self.with_360 || self.with_self
    }

    /// (status, label)
    fn status(&self) -> (&'static str, &'static str) {
        if self.closed_at.is_some() {
            ("abgeschlossen", "Abgeschlossen")
        } else if self.feedback_shared_at.is_some() {
            ("freigegeben", "Feedback freigegeben")
        } else if self.has_questionnaires() && self.questionnaire_closed_at.is_none() {
            ("fragebogen", "Fragebögen laufen")
        } else {
            ("auswertung", "Auswertung")
        }
    }

    /// May respondents still answer?
    fn open(&self) -> bool {
        self.has_questionnaires() && self.questionnaire_closed_at.is_none() && self.closed_at.is_none() && self.answers_deleted_at.is_none()
    }

    fn summary(&self, requests: &[Request]) -> Value {
        let (status, label) = self.status();
        let others = || requests.iter().filter(|q| !q.is_self);
        json!({
            "id": self.id, "title": self.title, "employeeId": self.employee_id, "employeeName": self.employee_name,
            "with360": self.with_360, "withSelf": self.with_self, "status": status, "statusLabel": label, "dueDate": self.due_date,
            "meetingDate": self.meeting_date, "meetingTime": self.meeting_time, "location": self.location,
            "requests": others().count(), "submitted": others().filter(|q| q.submitted_at.is_some()).count(),
            "selfSubmitted": requests.iter().any(|q| q.is_self && q.submitted_at.is_some()), "createdAt": self.created_at,
        })
    }
}

/// A questionnaire sent to one person
#[derive(sqlx::FromRow)]
struct Request {
    id: i64,
    review_id: i64,
    respondent_id: i64,
    respondent_name: String,
    is_self: bool,
    /// question id → text or "1".."5"
    #[sqlx(try_from = "String")]
    answers: JsonText<BTreeMap<String, String>>,
    submitted_at: Option<String>,
}

const REQUESTS: &str = "SELECT q.id, q.review_id, q.respondent_id, u.name AS respondent_name, q.is_self, q.answers, q.submitted_at
    FROM review_requests q JOIN users u ON u.id = q.respondent_id";

impl Request {
    async fn of_review(c: &mut SqliteConnection, review_id: i64) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as(AssertSqlSafe(format!("{REQUESTS} WHERE q.review_id = ? ORDER BY q.id"))).bind(review_id).fetch_all(c).await
    }

    /// The person's own questionnaire
    async fn own(c: &mut SqliteConnection, id: i64, me: i64) -> Result<Self, ApiError> {
        sqlx::query_as(AssertSqlSafe(format!("{REQUESTS} WHERE q.id = ? AND q.respondent_id = ?")))
            .bind(id)
            .bind(me)
            .fetch_optional(c)
            .await?
            .ok_or_else(|| ApiError::new(404, "Fragebogen nicht gefunden"))
    }

    /// Answers count once they are submitted
    fn submitted_answers(&self) -> Value {
        if self.submitted_at.is_some() { json!(self.answers.0) } else { json!({}) }
    }
}

fn first_name(name: &str) -> &str {
    name.split(' ').next().unwrap_or(name)
}

fn with_name(text: &str, name: &str) -> String {
    text.replace("{name}", first_name(name))
}

/// `2027-03-01` → `01.03.2027`
fn german(date: &str) -> String {
    date.split('-').rev().collect::<Vec<_>>().join(".")
}

/// Everything for the board, with the answers by name
async fn detail(db: &SqlitePool, id: i64) -> Result<Value, ApiError> {
    let mut c = db.acquire().await?;
    let r = Review::load(&mut c, id).await?;
    let requests = Request::of_review(&mut c, id).await?;
    let mut others: Vec<&Request> = requests.iter().filter(|q| !q.is_self).collect();
    others.sort_by(|a, b| compare_de(&a.respondent_name, &b.respondent_name));
    let mut v = r.summary(&requests);
    let more = json!({
        "feedback": r.feedback, "feedbackSharedAt": r.feedback_shared_at, "questionnaireClosedAt": r.questionnaire_closed_at,
        "closedAt": r.closed_at, "answersDeletedAt": r.answers_deleted_at,
        "questions": r.questions.0.iter().map(|q| json!({
            "id": q.id, "kind": q.kind, "text": with_name(&q.text, &r.employee_name), "selfText": q.self_text,
        })).collect::<Vec<_>>(),
        "respondents": others.iter().map(|q| json!({
            "requestId": q.id, "id": q.respondent_id, "name": q.respondent_name, "submittedAt": q.submitted_at,
            "answers": q.submitted_answers(),
        })).collect::<Vec<_>>(),
        // the self-assessment, apart from the other answers
        "self": requests.iter().find(|q| q.is_self).map(|q| json!({
            "requestId": q.id, "submittedAt": q.submitted_at, "answers": q.submitted_answers(),
        })),
    });
    if let (Value::Object(v), Value::Object(more)) = (&mut v, more) {
        v.extend(more);
    }
    Ok(v)
}

// --- Calendar and retention ------------------------------------------------------------------

/// Calendar source: meetings, visible to the person reviewed and to `reviews.manage`
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let rows: Vec<Review> = sqlx::query_as(AssertSqlSafe(format!(
        "{REVIEWS} WHERE r.meeting_date >= ? AND r.meeting_date <= ? AND (? OR r.employee_id = ?) ORDER BY r.id"
    )))
    .bind(from)
    .bind(to)
    .bind(user.can("reviews.manage"))
    .bind(user.id)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let date = r.meeting_date.unwrap_or_default();
            Item {
                id: format!("review:{}", r.id),
                kind: "termin",
                title: if r.employee_id == user.id { r.title } else { format!("Mitarbeitergespräch: {}", r.employee_name) },
                start_date: date.clone(),
                end_date: date,
                all_day: r.meeting_time.is_none(),
                start_time: Some(r.meeting_time),
                location: Some(r.location),
                tags: vec!["Mitarbeitergespräch".into()],
                private: Some(true),
                source: Some(Ref { kind: "review", id: r.id }),
                ..Default::default()
            }
        })
        .collect())
}

/// Retention: the answers go N months after the review was closed; feedback and meeting stay. Returns how many
/// reviews were affected.
pub async fn apply_retention(db: &SqlitePool, now: Date) -> Result<usize, sqlx::Error> {
    let months = settings::get(db).await?["reviewRetentionMonths"].as_i64().and_then(|m| i32::try_from(m).ok()).unwrap_or(36);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let due: Vec<i64> =
        sqlx::query_scalar("UPDATE reviews SET answers_deleted_at = ? WHERE closed_at < ? AND answers_deleted_at IS NULL RETURNING id")
            .bind(iso_now())
            .bind(add_months(now, -months).to_string())
            .fetch_all(&mut *tx)
            .await?;
    sqlx::query("DELETE FROM review_requests WHERE review_id IN (SELECT value FROM json_each(?))")
        .bind(json!(due).to_string())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(due.len())
}

// --- Template --------------------------------------------------------------------------------

async fn template_json(c: &mut SqliteConnection) -> Result<Value, sqlx::Error> {
    type Row = (i64, String, Option<String>, String, i64, String);
    let rows: Vec<Row> =
        sqlx::query_as("SELECT id, text, self_text, kind, sort_order, created_at FROM review_questions ORDER BY sort_order, id")
            .fetch_all(c)
            .await?;
    Ok(rows
        .into_iter()
        .map(|(id, text, self_text, kind, order, at)| {
            json!({ "id": id, "text": text, "selfText": self_text, "kind": kind, "sortOrder": order, "createdAt": at })
        })
        .collect())
}

/// GET /api/reviews/questions – the template of the kita
pub async fn questions(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "reviews.manage").await?;
    Ok(Json(template_json(&mut *db.acquire().await?).await?))
}

/// PUT /api/reviews/questions – replaces the template (1–30 questions)
pub async fn put_questions(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let m = validate::object(body)?;
    let Some(Value::Array(list)) = m.get("questions") else { return Err(invalid("questions", "Liste erwartet")) };
    if list.is_empty() {
        return Err(invalid("questions", "Mindestens eine Frage"));
    }
    if list.len() > 30 {
        return Err(invalid("questions", "Höchstens 30 Einträge"));
    }
    let mut parsed = Vec::new();
    for q in list {
        let Value::Object(q) = q else { return Err(invalid("questions", "Frage erwartet")) };
        let q = Obj(q);
        let kind = q.opt_enum("kind", &["text", "skala"], false)?.flatten().ok_or_else(|| invalid("kind", "Erwartet: text, skala"))?;
        parsed.push((q.text("text", 3, 500, "Frage zu kurz")?, empty_to_null(q.opt_text("selfText", 500)?.flatten()), kind));
    }
    let mut tx = db.begin_with(IMMEDIATE).await?;
    sqlx::query("DELETE FROM review_questions").execute(&mut *tx).await?;
    for (i, (text, self_text, kind)) in parsed.iter().enumerate() {
        sqlx::query("INSERT INTO review_questions (text, self_text, kind, sort_order) VALUES (?, ?, ?, ?)")
            .bind(text)
            .bind(self_text)
            .bind(kind)
            .bind(i as i64)
            .execute(&mut *tx)
            .await?;
    }
    let summary = format!("Fragen für Mitarbeitergespräche geändert ({})", parsed.len());
    audit::write(&mut *tx, Some((me.id, &me.name)), "reviews.questions", "settings", None, &summary).await?;
    let out = template_json(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(out))
}

// --- Own reviews and questionnaires ------------------------------------------------------------

/// GET /api/reviews/mine – own reviews; the feedback once it is shared, the answers of others never
pub async fn mine(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut c = db.acquire().await?;
    let rows: Vec<Review> = sqlx::query_as(AssertSqlSafe(format!("{REVIEWS} WHERE r.employee_id = ? ORDER BY r.created_at DESC")))
        .bind(me.id)
        .fetch_all(&mut *c)
        .await?;
    let own: Vec<Request> =
        sqlx::query_as(AssertSqlSafe(format!("{REQUESTS} WHERE q.respondent_id = ? AND q.is_self"))).bind(me.id).fetch_all(&mut *c).await?;
    let out = rows.iter().map(|r| {
        let own = own.iter().find(|q| q.review_id == r.id);
        json!({
            "self": own.map(|q| json!({ "requestId": q.id, "submittedAt": q.submitted_at, "open": r.open() })),
            "id": r.id, "title": r.title, "meetingDate": r.meeting_date, "meetingTime": r.meeting_time, "location": r.location,
            "feedback": r.feedback.as_ref().filter(|_| r.feedback_shared_at.is_some()), "feedbackSharedAt": r.feedback_shared_at,
            "closedAt": r.closed_at,
        })
    });
    Ok(Json(out.collect()))
}

/// GET /api/reviews/questionnaires – own questionnaires of reviews that are not closed
pub async fn questionnaires(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut c = db.acquire().await?;
    let own: Vec<Request> = sqlx::query_as(AssertSqlSafe(format!("{REQUESTS} WHERE q.respondent_id = ? ORDER BY q.created_at DESC")))
        .bind(me.id)
        .fetch_all(&mut *c)
        .await?;
    let mut out = Vec::new();
    for q in own {
        let r = Review::load(&mut c, q.review_id).await?;
        if r.closed_at.is_none() {
            out.push(json!({
                "id": q.id, "employeeName": r.employee_name, "isSelf": q.is_self, "dueDate": r.due_date, "submittedAt": q.submitted_at,
                "open": r.open(),
            }));
        }
    }
    Ok(Json(Value::Array(out)))
}

/// GET /api/reviews/questionnaires/{id}
pub async fn questionnaire(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let mut c = db.acquire().await?;
    let q = Request::own(&mut c, path_int("id", &id)?, me.id).await?;
    let r = Review::load(&mut c, q.review_id).await?;
    // self-assessment in the first person, otherwise with the first name
    let text = |x: &Question| match x.self_text.as_ref().filter(|t| q.is_self && !t.is_empty()) {
        Some(own) => own.clone(),
        None => with_name(&x.text, &r.employee_name),
    };
    Ok(Json(json!({
        "id": q.id, "employeeName": r.employee_name, "isSelf": q.is_self, "dueDate": r.due_date, "open": r.open(),
        "submittedAt": q.submitted_at, "answers": q.answers.0,
        "questions": r.questions.0.iter().map(|x| json!({ "id": x.id, "kind": x.kind, "text": text(x) })).collect::<Vec<_>>(),
    })))
}

/// PUT /api/reviews/questionnaires/{id} – saves the answers; `submit` sends them (still editable until closed)
pub async fn answer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let submit = Obj(&m).opt_bool("submit")?.unwrap_or(false);
    let Some(Value::Object(given)) = m.get("answers") else { return Err(invalid("answers", "Antworten erwartet")) };
    let given = given
        .iter()
        .map(|(k, v)| match v.as_str() {
            Some(s) if s.chars().count() <= 5000 => Ok((k, s)),
            Some(_) => Err(invalid(&format!("answers.{k}"), "Höchstens 5000 Zeichen")),
            None => Err(invalid(&format!("answers.{k}"), "Text erwartet")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let q = Request::own(&mut tx, id, me.id).await?;
    let r = Review::load(&mut tx, q.review_id).await?;
    if !r.open() {
        return Err(ApiError::new(409, "Der Fragebogen ist bereits geschlossen."));
    }
    let kinds: HashMap<String, &str> = r.questions.0.iter().map(|x| (x.id.to_string(), x.kind.as_str())).collect();
    let mut answers = BTreeMap::new();
    for (k, v) in given {
        let Some(kind) = kinds.get(k.as_str()).filter(|_| !v.trim().is_empty()) else { continue };
        if *kind == "skala" && !matches!(v, "1" | "2" | "3" | "4" | "5") {
            return Err(ApiError::new(400, "Bewertung bitte von 1 bis 5"));
        }
        answers.insert(k.as_str(), v.trim());
    }
    sqlx::query("UPDATE review_requests SET answers = ?, submitted_at = CASE WHEN ? THEN ? ELSE submitted_at END WHERE id = ?")
        .bind(json!(answers).to_string())
        .bind(submit)
        .bind(iso_now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true, "submitted": submit || q.submitted_at.is_some() })))
}

// --- Board -----------------------------------------------------------------------------------

/// GET /api/reviews
pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_permission(&state, &db, &headers, "reviews.manage").await?;
    let mut c = db.acquire().await?;
    let rows: Vec<Review> = sqlx::query_as(AssertSqlSafe(format!("{REVIEWS} ORDER BY r.created_at DESC"))).fetch_all(&mut *c).await?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r.summary(&Request::of_review(&mut c, r.id).await?));
    }
    Ok(Json(Value::Array(out)))
}

/// Nobody manages the review about themselves: what colleagues answered by name is not for the person it is about
async fn not_about(db: &SqlitePool, me: &SessionUser, id: i64) -> Result<(), ApiError> {
    let employee: Option<i64> = sqlx::query_scalar("SELECT employee_id FROM reviews WHERE id = ?").bind(id).fetch_optional(db).await?;
    if employee == Some(me.id) { Err(ApiError::new(403, ABOUT_ME)) } else { Ok(()) }
}

const ABOUT_ME: &str = "Das Gespräch über dich selbst führt eine andere Person mit diesem Recht.";

/// GET /api/reviews/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    Ok(Json(detail(&db, id).await?))
}

/// Who should be asked: rules (only if any are chosen) and single people
fn parse_respondents(o: &Obj) -> Result<(Vec<Rule>, Vec<i64>), ApiError> {
    Ok((audiences::parse("respondentRules", o.get("respondentRules"))?, o.int_array("respondentIds", 500)?))
}

/// Active people from the rules and the list, without the person reviewed
async fn resolve_respondents(db: &SqlitePool, (rules, ids): &(Vec<Rule>, Vec<i64>), employee_id: i64) -> Result<Vec<i64>, sqlx::Error> {
    let mut out = if rules.is_empty() { vec![] } else { users_matching(db, Some(rules)).await? };
    let named: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM users WHERE active = 1 AND id IN (SELECT value FROM json_each(?)) ORDER BY id")
            .bind(json!(ids).to_string())
            .fetch_all(db)
            .await?;
    for id in named {
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out.retain(|id| *id != employee_id);
    Ok(out)
}

/// Creates questionnaires for those who have none yet: (questionnaire, respondent)
async fn add_respondents(c: &mut SqliteConnection, review_id: i64, respondents: &[i64]) -> Result<Vec<(i64, i64)>, sqlx::Error> {
    let mut out = Vec::new();
    for id in respondents {
        let created: Option<i64> =
            sqlx::query_scalar("INSERT INTO review_requests (review_id, respondent_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING id")
                .bind(review_id)
                .bind(id)
                .fetch_optional(&mut *c)
                .await?;
        out.extend(created.map(|q| (q, *id)));
    }
    Ok(out)
}

fn message(user_id: i64, kind: &str, title: String, body: Option<String>, link: String) -> NotifyInput {
    NotifyInput {
        user_ids: vec![user_id],
        category: "feedback".into(),
        kind: kind.into(),
        title,
        body,
        link: Some(link),
        ..Default::default()
    }
}

async fn ask(state: &AppState, db: &SqlitePool, created: &[(i64, i64)], r: &Review, by: &SessionUser) -> Result<(), ApiError> {
    let due = r.due_date.as_deref().map(|d| format!(" bis {}", german(d))).unwrap_or_default();
    let title = format!("Fragebogen zu {}", first_name(&r.employee_name));
    let text = format!("{} bittet um deine Rückmeldung{due}. Deine Antworten sieht nur der Vorstand.", by.name);
    for (id, respondent) in created {
        let link = format!("/fragebogen/{id}");
        notify(state, db, &message(*respondent, "review.questionnaire", title.clone(), Some(text.clone()), link)).await?;
    }
    Ok(())
}

fn opt_date(o: &Obj, k: &str) -> Result<Option<Option<String>>, ApiError> {
    Ok(o.opt_nullable_date(k)?.map(|d| d.map(|d| d.to_string())))
}

/// POST /api/reviews – creates the review and sends the questionnaires
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let employee_id = o.opt_id("employeeId")?.ok_or_else(|| invalid("employeeId", "Ganze Zahl erwartet"))?;
    if employee_id == me.id {
        return Err(ApiError::new(403, ABOUT_ME));
    }
    let title = o.text("title", 1, 200, "Titel fehlt")?;
    let with_360 = o.opt_bool("with360")?.unwrap_or(true);
    let with_self = o.opt_bool("withSelf")?.unwrap_or(true);
    let chosen = parse_respondents(&o)?;
    let due_date = opt_date(&o, "dueDate")?.flatten();
    let meeting_date = opt_date(&o, "meetingDate")?.flatten();
    let meeting_time = o.opt_time("meetingTime")?.flatten();
    let location = empty_to_null(o.opt_text("location", 200)?.flatten());
    let known: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE id = ?)").bind(employee_id).fetch_one(&db).await?;
    if !known {
        return Err(ApiError::new(404, "Person nicht gefunden"));
    }
    let with_360 = with_360 && settings::get(&db).await?["reviews360"].as_bool().unwrap_or(false);
    let respondents = if with_360 { resolve_respondents(&db, &chosen, employee_id).await? } else { vec![] };
    if with_360 && respondents.is_empty() {
        return Err(ApiError::new(400, "Bitte auswählen, wer einen Fragebogen bekommt."));
    }
    let asks = with_360 || with_self;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let template: Vec<(i64, String, Option<String>, String)> = if asks {
        sqlx::query_as("SELECT id, text, self_text, kind FROM review_questions ORDER BY sort_order, id").fetch_all(&mut *tx).await?
    } else {
        vec![]
    };
    let questions: Vec<Question> = template.into_iter().map(|(id, text, self_text, kind)| Question { id, text, self_text, kind }).collect();
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO reviews (employee_id, title, with_360, with_self, questions, due_date, meeting_date, meeting_time, location, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(employee_id)
    .bind(&title)
    .bind(with_360)
    .bind(with_self)
    .bind(json!(questions).to_string())
    .bind(due_date.filter(|_| asks))
    .bind(meeting_date)
    .bind(meeting_time)
    .bind(location)
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    let created = add_respondents(&mut tx, id, &respondents).await?;
    let own: Option<i64> = if with_self {
        sqlx::query_scalar("INSERT INTO review_requests (review_id, respondent_id, is_self) VALUES (?, ?, 1) RETURNING id")
            .bind(id)
            .bind(employee_id)
            .fetch_optional(&mut *tx)
            .await?
    } else {
        None
    };
    let r = Review::load(&mut tx, id).await?;
    let sent = if with_360 { format!(" ({} Fragebögen)", created.len()) } else { String::new() };
    let summary = format!("Mitarbeitergespräch angelegt: {}{sent}", r.employee_name);
    log(&mut tx, &me, "review.created", id, &summary).await?;
    tx.commit().await?;
    ask(&state, &db, &created, &r, &me).await?;
    if let Some(own) = own {
        let due = r.due_date.as_deref().map(|d| format!(" (bis {})", german(d))).unwrap_or_default();
        let text = format!("Bitte schätze dich vor dem Gespräch selbst ein{due}. Deine Antworten sieht nur der Vorstand.");
        let title = format!("Selbsteinschätzung für „{title}“");
        notify(&state, &db, &message(employee_id, "review.self", title, Some(text), format!("/fragebogen/{own}"))).await?;
    }
    Ok((StatusCode::CREATED, Json(detail(&db, id).await?)).into_response())
}

async fn log(c: &mut SqliteConnection, me: &SessionUser, action: &str, id: i64, summary: &str) -> Result<(), sqlx::Error> {
    audit::write(c, Some((me.id, &me.name)), action, "review", Some(id.to_string()), summary).await
}

/// PATCH /api/reviews/{id} – only the fields given
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let title = o.opt_text_required("title", 1, 200, "Titel fehlt")?;
    let due_date = opt_date(&o, "dueDate")?;
    let meeting_date = opt_date(&o, "meetingDate")?;
    let meeting_time = o.opt_time("meetingTime")?;
    let location = o.opt_text("location", 200)?.map(empty_to_null);
    let feedback = match o.get("feedback") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) if s.chars().count() <= 20_000 => Some(Some(s.clone())),
        Some(_) => return Err(invalid("feedback", "Text mit höchstens 20000 Zeichen erwartet")),
    };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = Review::load(&mut tx, id).await?;
    if r.closed_at.is_some() {
        return Err(ApiError::new(409, "Das Gespräch ist abgeschlossen."));
    }
    let title = title.unwrap_or_else(|| r.title.clone());
    let (date, time) = (meeting_date.unwrap_or_else(|| r.meeting_date.clone()), meeting_time.unwrap_or_else(|| r.meeting_time.clone()));
    let moved = date != r.meeting_date || time != r.meeting_time;
    sqlx::query(
        "UPDATE reviews SET title = ?, due_date = ?, meeting_date = ?, meeting_time = ?, location = ?, feedback = ?, updated_at = ? WHERE id = ?",
    )
    .bind(title)
    .bind(due_date.unwrap_or(r.due_date))
    .bind(date)
    .bind(time)
    .bind(location.unwrap_or(r.location))
    .bind(feedback.unwrap_or(r.feedback))
    .bind(iso_now())
    .bind(id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    // the person already knows the old meeting
    if r.feedback_shared_at.is_some() && moved {
        let title = format!("Neuer Termin: {}", r.title);
        notify(&state, &db, &message(r.employee_id, "review.meeting", title, None, "/mein-feedback".into())).await?;
    }
    Ok(Json(detail(&db, id).await?))
}

/// POST /api/reviews/{id}/requests – asks further people
pub async fn add_requests(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    let chosen = parse_respondents(&Obj(&validate::object(body)?))?;
    let employee_id = Review::load(&mut *db.acquire().await?, id).await?.employee_id;
    let respondents = resolve_respondents(&db, &chosen, employee_id).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = Review::load(&mut tx, id).await?;
    if !r.open() {
        return Err(ApiError::new(409, "Die Fragebögen sind bereits geschlossen."));
    }
    let created = add_respondents(&mut tx, id, &respondents).await?;
    tx.commit().await?;
    ask(&state, &db, &created, &r, &me).await?;
    Ok(Json(detail(&db, id).await?))
}

/// POST /api/reviews/{id}/close-questionnaire
pub async fn close_questionnaire(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    sqlx::query("UPDATE reviews SET questionnaire_closed_at = ? WHERE id = ?").bind(iso_now()).bind(id).execute(&db).await?;
    Ok(Json(detail(&db, id).await?))
}

/// POST /api/reviews/{id}/share – the person sees the feedback from now on
pub async fn share(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = Review::load(&mut tx, id).await?;
    if r.feedback.as_deref().is_none_or(|f| f.trim().is_empty()) {
        return Err(ApiError::new(400, "Bitte zuerst das Feedback schreiben."));
    }
    sqlx::query(
        "UPDATE reviews SET feedback_shared_at = ?1, questionnaire_closed_at = coalesce(questionnaire_closed_at, ?1) WHERE id = ?2",
    )
    .bind(iso_now())
    .bind(id)
    .execute(&mut *tx)
    .await?;
    log(&mut tx, &me, "review.shared", id, &format!("Feedback freigegeben: {}", r.title)).await?;
    tx.commit().await?;
    let time = r.meeting_time.as_ref().map(|t| format!(", {t} Uhr")).unwrap_or_default();
    let text = r.meeting_date.as_deref().map(|d| format!("Gespräch am {}{time}", german(d)));
    let title = format!("Feedback zu „{}“", r.title);
    notify(&state, &db, &message(r.employee_id, "review.feedback", title, text, "/mein-feedback".into())).await?;
    Ok(Json(detail(&db, id).await?))
}

/// POST /api/reviews/{id}/close
pub async fn close(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = Review::load(&mut tx, id).await?;
    sqlx::query("UPDATE reviews SET closed_at = ?1, questionnaire_closed_at = coalesce(questionnaire_closed_at, ?1) WHERE id = ?2")
        .bind(iso_now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log(&mut tx, &me, "review.closed", id, &format!("Mitarbeitergespräch abgeschlossen: {}", r.title)).await?;
    tx.commit().await?;
    Ok(Json(detail(&db, id).await?))
}

/// DELETE /api/reviews/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "reviews.manage").await?;
    let id = path_int("id", &id)?;
    not_about(&db, &me, id).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let r = Review::load(&mut tx, id).await?;
    sqlx::query("DELETE FROM reviews WHERE id = ?").bind(id).execute(&mut *tx).await?;
    log(&mut tx, &me, "review.deleted", id, &format!("Mitarbeitergespräch gelöscht: {}", r.title)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
