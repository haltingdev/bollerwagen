//! Endpoints under /api/__test for the HTTP tests (ADR 17). Only with `KITA_TEST_API=1`.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Map, Number, Value, json};
use sqlx::sqlite::{SqliteArguments, SqliteRow};
use sqlx::{Arguments, AssertSqlSafe, Row, SqlitePool, TypeInfo, ValueRef};

use crate::{ApiError, AppState, db};

const TEST_PASSWORD: &str = "test-passwort-123";

#[derive(Deserialize)]
pub struct NewUser {
    email: String,
    name: Option<String>,
    password: Option<String>,
    roles: Vec<String>,
}

async fn create_user(db: &SqlitePool, u: NewUser) -> Result<Value, ApiError> {
    for r in &u.roles {
        let found: Option<String> = sqlx::query_scalar("SELECT key FROM roles WHERE key = ?").bind(r).fetch_optional(db).await?;
        if found.is_none() {
            return Err(ApiError::new(400, format!("Unbekannte Rolle(n): {r}")));
        }
    }
    let taken: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(&u.email).fetch_optional(db).await?;
    if taken.is_some() {
        return Err(ApiError::new(409, "E-Mail ist bereits vergeben"));
    }
    let hash = match u.password.filter(|p| !p.is_empty()) {
        Some(p) => crate::auth::PASSWORDS.hash(p).await.map_err(crate::auth::busy)?,
        None => String::new(),
    };
    let name = u.name.unwrap_or_else(|| u.email.split('@').next().unwrap_or_default().to_string());
    let (id,): (i64,) = sqlx::query_as("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id")
        .bind(&u.email)
        .bind(&name)
        .bind(&hash)
        .fetch_one(db)
        .await?;
    let mut seen = Vec::new();
    for r in u.roles {
        if !seen.contains(&r) {
            sqlx::query("INSERT INTO user_roles (user_id, role_key) VALUES (?, ?)").bind(id).bind(&r).execute(db).await?;
            seen.push(r);
        }
    }
    user_with_roles(db, id).await
}

async fn user_with_roles(db: &SqlitePool, id: i64) -> Result<Value, ApiError> {
    let (email, name, active, created_at, hash): (String, String, bool, String, String) =
        sqlx::query_as("SELECT email, name, active, created_at, password_hash FROM users WHERE id = ?").bind(id).fetch_one(db).await?;
    let roles: Vec<String> = sqlx::query_scalar("SELECT role_key FROM user_roles WHERE user_id = ?").bind(id).fetch_all(db).await?;
    Ok(
        json!({ "id": id, "email": email, "name": name, "active": active, "createdAt": created_at, "hasLogin": !hash.is_empty(), "roles": roles }),
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResetBody {
    /// how the push services answer until the next reset (201)
    push_status: Option<u16>,
    /// how the receivers of webhooks answer until the next reset (200)
    webhook_status: Option<u16>,
}

/// POST /api/__test/reset {pushStatus?, webhookStatus?} – new database in memory with a few accounts
pub async fn reset(State(state): State<AppState>, body: Bytes) -> Result<Json<Value>, ApiError> {
    let opts: ResetBody = if body.is_empty() { ResetBody::default() } else { serde_json::from_slice(&body).unwrap_or_default() };
    state.push.idle().await;
    if let Some(r) = state.push.recorder() {
        r.calls.lock().expect("recorder").clear();
        r.status.store(opts.push_status.unwrap_or(201), std::sync::atomic::Ordering::SeqCst);
    }
    state.webhooks.flush(&state.db().await).await;
    if let Some(r) = state.webhooks.recorder() {
        r.calls.lock().expect("recorder").clear();
        r.status.store(opts.webhook_status.unwrap_or(200), std::sync::atomic::Ordering::SeqCst);
    }
    // SQLite copies a database in memory only into memory. With backups it is a new file in the working directory, which
    // the test removes; an existing database is never opened.
    let path = if state.backup.is_some() { format!("test-{}.db", crate::now_ms()) } else { ":memory:".into() };
    let pool = db::open(&path, &state.migrations).await.map_err(ApiError::internal)?;
    state.throttle.clear();
    state.code_throttle.clear();
    state.key_limit.clear();
    if let Some(m) = &state.test_mails {
        m.clear();
    }
    sqlx::query("INSERT INTO roles (key, label) VALUES ('admin', 'Admin') ON CONFLICT DO NOTHING").execute(&pool).await?;
    let mut users = Map::new();
    for (key, roles) in [
        ("admin", vec!["admin"]),
        ("vorstand", vec!["vorstand", "erziehungsberechtigt", "vereinsmitglied"]),
        ("anna", vec!["mitarbeiter"]),
        ("ben", vec!["mitarbeiter"]),
        ("eb", vec!["erziehungsberechtigt"]),
    ] {
        let u = NewUser {
            email: format!("{key}@test.local"),
            name: None,
            password: Some(TEST_PASSWORD.into()),
            roles: roles.into_iter().map(String::from).collect(),
        };
        users.insert(key.into(), create_user(&pool, u).await?);
    }
    if let Some(t) = &state.test_subjects {
        t.0.lock().expect("test subjects").clear();
    }
    let old = std::mem::replace(&mut *state.pool.write().await, pool);
    old.close().await;
    state.search.reset().await;
    state.wiki_editors.clear();
    state.wiki_unsettled.clear();
    state.admissions.clear();
    state.job_applications.clear();
    state.oauth_registrations.clear();
    Ok(Json(json!({ "users": users })))
}

pub async fn users(State(state): State<AppState>, Json(u): Json<NewUser>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    Ok(Json(create_user(&db, u).await?))
}

#[derive(Deserialize)]
pub struct SqlBody {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
    method: String,
}

fn bind(args: &mut SqliteArguments, v: Value) -> Result<(), ApiError> {
    let r = match v {
        Value::Null => args.add(None::<i64>),
        Value::Bool(b) => args.add(b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => args.add(i),
            None => args.add(n.as_f64().unwrap_or_default()),
        },
        Value::String(s) => args.add(s),
        other => args.add(other.to_string()),
    };
    r.map_err(|e| ApiError::new(400, e.to_string()))
}

/// Row as an array, values by their SQLite type
fn raw_row(row: &SqliteRow) -> Value {
    let mut out = Vec::with_capacity(row.columns().len());
    for i in 0..row.columns().len() {
        let raw = row.try_get_raw(i).expect("column exists");
        let v = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" | "BOOLEAN" | "INT8" => {
                    json!(row.try_get::<i64, _>(i).unwrap_or_default())
                }
                "REAL" => Number::from_f64(row.try_get::<f64, _>(i).unwrap_or_default()).map(Value::Number).unwrap_or(Value::Null),
                "BLOB" => json!(row.try_get::<Vec<u8>, _>(i).unwrap_or_default()),
                _ => json!(row.try_get::<String, _>(i).unwrap_or_default()),
            }
        };
        out.push(v);
    }
    Value::Array(out)
}

/// POST /api/__test/sql
pub async fn sql(State(state): State<AppState>, Json(b): Json<SqlBody>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let mut args = SqliteArguments::default();
    for p in b.params {
        bind(&mut args, p)?;
    }
    let q = sqlx::query_with(AssertSqlSafe(b.sql), args);
    let bad = |e: sqlx::Error| ApiError::new(500, e.to_string());
    if b.method == "run" {
        let r = q.execute(&db).await.map_err(bad)?;
        return Ok(Json(json!({ "rows": [], "changes": r.rows_affected(), "lastInsertRowid": r.last_insert_rowid() })));
    }
    let rows = q.fetch_all(&db).await.map_err(bad)?;
    let rows: Vec<Value> = rows.iter().map(raw_row).collect();
    Ok(Json(json!({ "rows": if b.method == "get" { rows.into_iter().next().unwrap_or(Value::Null) } else { Value::Array(rows) } })))
}

/// POST /api/__test/webhooks/flush – delivers webhooks that are due
pub async fn webhooks_flush(State(state): State<AppState>) -> StatusCode {
    state.webhooks.flush(&state.db().await).await;
    StatusCode::NO_CONTENT
}

/// GET /api/__test/outbound – webhook calls {url, headers, body} since the reset
pub async fn outbound(State(state): State<AppState>) -> Json<Value> {
    Json(Value::Array(state.webhooks.recorder().map(|r| r.calls.lock().expect("recorder").clone()).unwrap_or_default()))
}

#[derive(Deserialize, Default)]
struct JobArgs {
    date: Option<String>,
    /// time of day of `date`; without it noon
    time: Option<String>,
}

/// POST /api/__test/jobs/{key} {date?, time?} – runs a background job
pub async fn job(State(state): State<AppState>, Path(key): Path<String>, body: Bytes) -> Result<Response, ApiError> {
    let args: JobArgs = serde_json::from_slice(&body).unwrap_or_default();
    let date = args.date.as_deref().and_then(crate::dates::parse).unwrap_or_else(crate::dates::today);
    let time = || {
        let default = if args.date.is_some() { "12:00".into() } else { crate::dates::now_time() };
        args.time.clone().unwrap_or(default)
    };
    let db = state.db().await;
    let result = match key.as_str() {
        "admissions.retention" => json!(crate::admissions::apply_retention(&db, date).await?),
        "auth.prune" => json!(crate::auth::prune(&db, crate::now_ms()).await?),
        "announcements.poll_reminders" => json!(crate::announcements::send_poll_reminders(&state, &db, date).await?),
        "attendance.retention" => crate::attendance::apply_retention(&db, date).await?,
        "backup.tick" => {
            if let Some(b) = &state.backup {
                let time: jiff::civil::Time = time().parse().map_err(ApiError::internal)?;
                let at = date.to_datetime(time).to_zoned_datetime(crate::dates::BERLIN.clone()).map_err(ApiError::internal)?;
                b.tick(&state, at.timestamp()).await?;
            }
            Value::Null
        }
        "documents.retention" => json!(crate::documents::apply_retention(&db, date).await?),
        "duties.extend_series" => json!(crate::duties::extend_all_series(&db).await?),
        "duties.open_report" => {
            let sent = crate::duties::report_open(&state, &db, date, &time()).await?;
            json!(sent.map(|(slots, seats)| json!({ "slots": slots, "seats": seats })))
        }
        "duties.reminders" => json!(crate::duties::send_reminders(&state, &db, date).await?),
        "events.reminders" => json!(crate::events::send_reminders(&state, &db, date).await?),
        "families.backfill" => crate::families::backfill(&db).await.map(|()| Value::Null)?,
        "families.health_retention" => json!(crate::families::apply_health_retention(&db, date).await?),
        "families.migrate_health" => crate::families::migrate_health_data(&db).await.map(|()| Value::Null)?,
        "files.cleanup_orphans" => json!(crate::files::cleanup_orphans(&state.files, &db).await?),
        "files.extract_texts" => json!(crate::files::extract_pending_texts(&state.files, &db).await?),
        "hiring.retention" => json!(crate::hiring::apply_retention(&db, date).await?),
        "mail.prune" => {
            let (sent, failed) = state.outbox.prune(&db).await?;
            json!({ "sent": sent, "failed": failed })
        }
        "planning.ratio_report" => {
            let sent = crate::planning::report_shortfall(&state, &db, date, &time()).await?;
            json!(sent.map(|n| json!({ "groups": n })))
        }
        "reviews.retention" => json!(crate::reviews::apply_retention(&db, date).await?),
        "search.rebuild" => crate::search::rebuild(&state.search, &db).await.map(|()| Value::Null)?,
        "subscription.refresh" => match &state.subscription {
            Some(s) => json!(s.refresh(&db).await.err()),
            None => Value::Null,
        },
        "tasks.reminders" => json!(crate::tasks::send_reminders(&state, &db, date).await?),
        "vacation.sick_retention" => json!(crate::work_time::apply_sick_retention(&db, date).await?),
        "vacation.state_holidays" => crate::vacation::sync_upcoming_state_holidays(&db).await.map(|()| Value::Null)?,
        "vacation.time_log_reminders" => crate::work_time::send_time_log_reminders(&state, &db).await.map(|()| Value::Null)?,
        "wiki.empty_trash" => json!(crate::wiki::empty_trash(&db, date).await?),
        // as if five minutes had passed
        "wiki.settled" => {
            crate::wiki::notify_settled(&state, &db, std::time::Duration::ZERO).await?;
            Value::Null
        }
        _ => return Err(ApiError::new(404, format!("Unknown test job: {key}"))),
    };
    Ok(Json(json!({ "result": result })).into_response())
}

/// POST /api/__test/flush – sends the mails in the outbox
pub async fn flush(State(state): State<AppState>) -> StatusCode {
    let db = state.db().await;
    state.outbox.flush(&db).await;
    StatusCode::NO_CONTENT
}

/// GET /api/__test/mails – mails sent since the reset. Sending goes on in the background after an answer; this waits for
/// it, otherwise the mail of the last request is sometimes missing.
pub async fn mails(State(state): State<AppState>) -> Json<Value> {
    state.outbox.flush(&state.db().await).await;
    Json(Value::Array(state.test_mails.as_ref().map(|m| m.sent().iter().map(crate::mail::mail_json).collect()).unwrap_or_default()))
}

/// POST /api/__test/notify – a notification as the server sends it
pub async fn notify(State(state): State<AppState>, Json(n): Json<crate::notifications::NotifyInput>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    crate::notifications::notify(&state, &db, &n).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/__test/push/idle – waits until running push deliveries are done
pub async fn push_idle(State(state): State<AppState>) -> StatusCode {
    state.push.idle().await;
    StatusCode::NO_CONTENT
}

/// GET /api/__test/push – push calls {url, headers, body: base64}
pub async fn push_calls(State(state): State<AppState>) -> Json<Value> {
    let calls = state.push.recorder().map(|r| r.calls.lock().expect("recorder").clone()).unwrap_or_default();
    Json(Value::Array(calls))
}

/// POST /api/__test/subject {title, audience?, canComment?, authorId?} → {subjectId}: a made-up subject
pub async fn subject(State(state): State<AppState>, Json(b): Json<Value>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let rules = crate::audiences::parse("audience", b.get("audience"))?;
    let id = crate::subjects::create(&db, "test").await?;
    let audience = crate::audiences::save_audience(&mut *db.acquire().await?, None, &rules).await?;
    let title = b.get("title").and_then(Value::as_str).unwrap_or_default().to_string();
    let can_comment = b.get("canComment").and_then(Value::as_bool).unwrap_or(true);
    if let Some(t) = &state.test_subjects {
        t.0.lock().expect("test subjects").insert(id, (title, audience, can_comment));
    }
    if let Some(author) = b.get("authorId").and_then(Value::as_i64) {
        crate::subjects::watch(&db, id, &[author], "autor").await?;
    }
    Ok(Json(json!({ "subjectId": id })))
}
