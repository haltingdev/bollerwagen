//! Profile of the kita, logo and groups.

use axum::Json;
use axum::extract::rejection::{JsonRejection, QueryRejection};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqlitePool};

use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, auth, settings};

pub const GROUP_COLORS: &[&str] = &["brand", "sky", "amber", "rose", "violet", "emerald", "orange", "slate"];
pub const AGE_RANGES: &[&str] = &["krippe", "elementar", "gemischt"];

/// Columns of the profile: (column, field in JSON)
const PROFILE: &[(&str, &str)] = &[
    ("name", "name"),
    ("association_name", "associationName"),
    ("register_number", "registerNumber"),
    ("street", "street"),
    ("postal_code", "postalCode"),
    ("city", "city"),
    ("phone", "phone"),
    ("email", "email"),
    ("website", "website"),
    ("opening_hours", "openingHours"),
    ("iban", "iban"),
];

/// Without a row: the default with the name „Kita“
pub async fn profile(db: &SqlitePool) -> Result<Map<String, Value>, sqlx::Error> {
    type Row = (
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<i64>,
    );
    let r: Option<Row> = sqlx::query_as(
        "SELECT name, association_name, register_number, street, postal_code, city, phone, email, website, opening_hours, iban, logo_file_id FROM kita_profile WHERE id = 1",
    )
    .fetch_optional(db)
    .await?;
    let r = r.unwrap_or_else(|| ("Kita".into(), None, None, None, None, None, None, None, None, None, None, None));
    let v = json!({
        "id": 1, "name": r.0, "associationName": r.1, "registerNumber": r.2, "street": r.3, "postalCode": r.4, "city": r.5,
        "phone": r.6, "email": r.7, "website": r.8, "openingHours": r.9, "logoFileId": r.11, "iban": r.10,
    });
    Ok(v.as_object().expect("an object").clone())
}

/// PUT /api/kita/logo {fileId} – uploaded before with /api/files (images only); null removes the logo
pub async fn put_logo(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let b = validate::object(body)?;
    let file_id =
        Obj(&b).opt_nullable_int("fileId", i64::MIN, i64::MAX)?.ok_or_else(|| invalid("fileId", "Ganze Zahl oder null erwartet"))?;
    if let Some(id) = file_id {
        let f = crate::files::load(&db, id).await?;
        let f = match f {
            Some(f) if f.created_by == Some(me.id) && !crate::files::is_used(&db, f.id).await? => f,
            _ => return Err(ApiError::new(400, "Bitte zuerst das Logo hochladen")),
        };
        if !["image/png", "image/jpeg", "image/webp"].contains(&f.content_type.as_str()) {
            return Err(ApiError::new(415, "Logo bitte als PNG, JPG oder WebP"));
        }
    }
    sqlx::query("UPDATE kita_profile SET logo_file_id = ? WHERE id = 1").bind(file_id).execute(&db).await?;
    let summary = if file_id.is_some() { "Kita-Logo geändert" } else { "Kita-Logo entfernt" };
    crate::audit::write(&db, Some((me.id, &me.name)), "kita.logo", "settings", None, summary).await?;
    Ok(Json(json!({ "logoUrl": logo_url(&json!(file_id)) })))
}

fn logo_url(id: &Value) -> Value {
    id.as_i64().filter(|i| *i != 0).map_or(Value::Null, |i| json!(format!("/api/files/{i}?inline=1")))
}

/// GET /api/kita – bank details only with `settings.manage`
pub async fn get_profile(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let mut p = profile(&db).await?;
    if !me.permissions.contains(&"settings.manage") {
        p.insert("iban".into(), Value::Null);
    }
    Ok(Json(Value::Object(p)))
}

/// PATCH /api/kita – empty texts become null, missing ones stay
pub async fn patch_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let max = |f: &str| match f {
        "associationName" | "street" | "website" | "openingHours" => 200,
        "registerNumber" | "phone" => 50,
        "postalCode" => 20,
        "city" => 100,
        "iban" => 40,
        _ => 200,
    };
    let mut values: Vec<(&str, Option<String>)> = Vec::new();
    for &(col, field) in PROFILE {
        let v = match field {
            "name" => o.opt_text_required("name", 1, 120, "Name fehlt")?.map(Some),
            "email" => match o.get("email") {
                None => None,
                Some(Value::Null) => Some(None),
                Some(Value::String(s)) if s.is_empty() => Some(None),
                Some(Value::String(s)) if validate::is_email(s) => Some(Some(s.clone())),
                Some(_) => return Err(invalid("email", "Ungültige E-Mail")),
            },
            f => o.opt_text(f, max(f))?,
        };
        if let Some(v) = v {
            values.push((col, validate::empty_to_null(v)));
        }
    }
    let mut tx = db.begin().await?;
    sqlx::query("INSERT INTO kita_profile (id, name) VALUES (1, 'Kita') ON CONFLICT (id) DO NOTHING").execute(&mut *tx).await?;
    for (col, v) in values {
        // column names from the fixed list above
        sqlx::query(AssertSqlSafe(format!("UPDATE kita_profile SET {col} = ? WHERE id = 1"))).bind(v).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(Json(Value::Object(profile(&db).await?)))
}

/// Where the source of the running commit is; `{commit}` stands for the commit. The AGPL asks for this link, and whoever
/// runs a changed version sets `SOURCE_URL` to their own source.
const SOURCE_URL: &str = "https://github.com/haltingdev/bollerwagen/tree/{commit}";

fn source_url(own: Option<&str>, commit: Option<&str>) -> String {
    // the address becomes a link in the app, so only web addresses count
    let base = own.map(str::trim).filter(|u| u.starts_with("https://") || u.starts_with("http://")).unwrap_or(SOURCE_URL);
    let commit = commit.filter(|c| c.len() >= 7 && c.bytes().all(|b| b.is_ascii_hexdigit())).unwrap_or("HEAD");
    base.replace("{commit}", commit)
}

/// GET /api/kita/public – for the sign-in page: only name, logo, whether there is a „Hallo“ page, and the source
pub async fn public(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let p = profile(&db).await?;
    let s = settings::get(&db).await?;
    let env = |k: &str| std::env::var(k).ok();
    let source = source_url(env("SOURCE_URL").as_deref(), env("GIT_SHA").as_deref());
    Ok(Json(json!({ "name": p["name"], "logoUrl": logo_url(&p["logoFileId"]), "hello": s["helloPage"]["enabled"], "sourceUrl": source })))
}

/// GET /api/kita/hello – public page: only what the kita releases; never the IBAN, no data about people or children
pub async fn hello(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let s = settings::get(&db).await?;
    let h = &s["helloPage"];
    if h["enabled"] != true {
        return Err(ApiError::new(404, "Diese Seite gibt es nicht."));
    }
    let p = profile(&db).await?;
    let f = &h["fields"];
    let show = |flag: &str, v: &Value| if f[flag] == true { v.clone() } else { Value::Null };
    let address = json!({ "street": p["street"], "postalCode": p["postalCode"], "city": p["city"] });
    let apply_open = settings::module_on(&db, "akquise").await? && s["admissionsOpen"] == true;
    let provider = if p["associationName"].is_null() { p["name"].clone() } else { p["associationName"].clone() };
    Ok(Json(json!({
        "name": p["name"],
        "logoUrl": logo_url(&p["logoFileId"]),
        "greeting": h["greeting"],
        "indexed": h["indexed"],
        "address": show("address", &address),
        "openingHours": show("openingHours", &p["openingHours"]),
        "phone": show("phone", &p["phone"]),
        "email": show("email", &p["email"]),
        "website": show("website", &p["website"]),
        "applyOpen": apply_open,
        "imprint": {
            "provider": provider,
            "address": address,
            "phone": p["phone"],
            "email": p["email"],
            "registerNumber": show("registerNumber", &p["registerNumber"]),
            "legalNotice": h["legalNotice"],
        },
        "privacyUrl": h["privacyUrl"],
    })))
}

/// GET /api/kita/manifest.webmanifest – name of the kita on the home screen
pub async fn manifest(State(state): State<AppState>) -> Result<Response, ApiError> {
    let db = state.db().await;
    let p = profile(&db).await?;
    let name = p["name"].as_str().filter(|n| !n.is_empty()).unwrap_or("Kita");
    let body = json!({
        "id": "/",
        "name": name,
        "short_name": name,
        "description": "Verwaltung, Termine, Dienste und Mitteilungen der Kita",
        "lang": "de",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "background_color": "#ffffff",
        "theme_color": "#077464",
        "icons": [
            { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
            { "src": "/logo-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
            { "src": "/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" },
        ],
        "shortcuts": [{ "name": "Benachrichtigungen", "url": "/benachrichtigungen" }],
    });
    Ok(([(header::CONTENT_TYPE, "application/manifest+json; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")], body.to_string())
        .into_response())
}

// --- Groups --------------------------------------------------------------------------------------

type GroupRow = (i64, String, String, Option<String>, Option<i64>, Option<String>, i64, Option<String>, String);
const GROUP_COLS: &str = "id, name, color, age_range, capacity, description, sort_order, archived_at, created_at";

fn group_json(r: GroupRow) -> Value {
    json!({ "id": r.0, "name": r.1, "color": r.2, "ageRange": r.3, "capacity": r.4, "description": r.5, "sortOrder": r.6, "archivedAt": r.7, "createdAt": r.8 })
}

async fn group(db: &SqlitePool, id: i64) -> Result<Option<Value>, sqlx::Error> {
    let r: Option<GroupRow> =
        sqlx::query_as(AssertSqlSafe(format!("SELECT {GROUP_COLS} FROM groups WHERE id = ?"))).bind(id).fetch_optional(db).await?;
    Ok(r.map(group_json))
}

#[derive(Deserialize)]
pub struct GroupQuery {
    archived: Option<String>,
}

/// GET /api/groups – without archived ones, unless `archived=1`
pub async fn list_groups(
    State(state): State<AppState>,
    headers: HeaderMap,
    q: Result<Query<GroupQuery>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_user(&state, &db, &headers).await?;
    let Query(q) = q.map_err(|_| ApiError::new(400, "Ungültige Eingabe"))?;
    let all = match q.archived.as_deref() {
        None | Some("0") => false,
        Some("1") => true,
        Some(_) => return Err(invalid("archived", "Erwartet: 0, 1")),
    };
    let rows: Vec<GroupRow> =
        sqlx::query_as(AssertSqlSafe(format!("SELECT {GROUP_COLS} FROM groups WHERE ? OR archived_at IS NULL ORDER BY sort_order, name")))
            .bind(all)
            .fetch_all(&db)
            .await?;
    Ok(Json(Value::Array(rows.into_iter().map(group_json).collect())))
}

/// Fields of a group; `partial`: all may be missing. → (column, value) for writing
fn group_values(o: &Obj, partial: bool) -> Result<Vec<(&'static str, Value)>, ApiError> {
    let mut out: Vec<(&'static str, Value)> = Vec::new();
    match o.opt_text_required("name", 1, 50, "Name fehlt")? {
        Some(n) => out.push(("name", json!(n))),
        None if !partial => return Err(invalid("name", "Name fehlt")),
        None => {}
    }
    if let Some(c) = o.opt_enum("color", GROUP_COLORS, false)? {
        out.push(("color", json!(c)));
    }
    if let Some(a) = o.opt_enum("ageRange", AGE_RANGES, true)? {
        out.push(("age_range", json!(a)));
    }
    if let Some(c) = o.opt_nullable_int("capacity", 0, 500)? {
        out.push(("capacity", json!(c)));
    }
    if let Some(d) = o.opt_text("description", 500)? {
        out.push(("description", json!(validate::empty_to_null(d))));
    }
    if let Some(s) = o.opt_int("sortOrder", i64::MIN / 2, i64::MAX / 2)? {
        out.push(("sort_order", json!(s)));
    }
    Ok(out)
}

/// The group exists and is not archived
pub async fn require_active_group(c: &mut sqlx::SqliteConnection, id: i64) -> Result<(), ApiError> {
    let g: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT name, archived_at FROM groups WHERE id = ?").bind(id).fetch_optional(c).await?;
    match g {
        None => Err(ApiError::new(400, "Gruppe nicht gefunden")),
        Some((name, Some(_))) => Err(ApiError::new(400, format!("Gruppe „{name}“ ist archiviert"))),
        Some(_) => Ok(()),
    }
}

async fn name_taken(db: &SqlitePool, name: &str, except: Option<i64>) -> Result<bool, sqlx::Error> {
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM groups WHERE name = ?").bind(name).fetch_optional(db).await?;
    Ok(id.is_some_and(|i| Some(i) != except))
}

fn bind_value<'q>(
    q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    v: &Value,
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments> {
    match v {
        Value::Null => q.bind(None::<String>),
        Value::Number(n) => q.bind(n.as_i64()),
        Value::String(s) => q.bind(s.clone()),
        other => q.bind(other.to_string()),
    }
}

/// POST /api/groups
pub async fn create_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "groups.manage").await?;
    let m = validate::object(body)?;
    let values = group_values(&Obj(&m), false)?;
    let name = values[0].1.as_str().expect("name is required").to_string();
    if name_taken(&db, &name, None).await? {
        return Err(ApiError::new(409, format!("Gruppe „{name}“ gibt es schon")));
    }
    let cols: Vec<&str> = values.iter().map(|v| v.0).collect();
    let sql = format!("INSERT INTO groups ({}) VALUES ({}) RETURNING id", cols.join(", "), vec!["?"; cols.len()].join(", "));
    let mut q = sqlx::query(AssertSqlSafe(sql));
    for (_, v) in &values {
        q = bind_value(q, v);
    }
    let id: i64 = sqlx::Row::get(&q.fetch_one(&db).await?, 0);
    Ok((StatusCode::CREATED, Json(group(&db, id).await?.unwrap_or(Value::Null))).into_response())
}

fn group_id(id: &str) -> Result<i64, ApiError> {
    id.parse().map_err(|_| invalid("id", "Ganze Zahl erwartet"))
}

/// PATCH /api/groups/:id
pub async fn update_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "groups.manage").await?;
    let id = group_id(&id)?;
    let m = validate::object(body)?;
    let values = group_values(&Obj(&m), true)?;
    if group(&db, id).await?.is_none() {
        return Err(ApiError::new(404, "Gruppe nicht gefunden"));
    }
    if let Some((_, Value::String(name))) = values.iter().find(|v| v.0 == "name")
        && name_taken(&db, name, Some(id)).await?
    {
        return Err(ApiError::new(409, format!("Gruppe „{name}“ gibt es schon")));
    }
    for (col, v) in &values {
        bind_value(sqlx::query(AssertSqlSafe(format!("UPDATE groups SET {col} = ? WHERE id = ?"))), v).bind(id).execute(&db).await?;
    }
    Ok(Json(group(&db, id).await?.unwrap_or(Value::Null)))
}

/// POST /api/groups/:id/archive – archived instead of deleted, so the history stays
pub async fn archive_group(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "groups.manage").await?;
    let id = group_id(&id)?;
    let m = validate::object(body)?;
    let archived = Obj(&m).opt_bool("archived")?.ok_or_else(|| invalid("archived", "Wahr oder falsch erwartet"))?;
    let res =
        sqlx::query("UPDATE groups SET archived_at = ? WHERE id = ?").bind(archived.then(crate::iso_now)).bind(id).execute(&db).await?;
    if res.rows_affected() == 0 {
        return Err(ApiError::new(404, "Gruppe nicht gefunden"));
    }
    Ok(Json(group(&db, id).await?.unwrap_or(Value::Null)))
}

#[cfg(test)]
mod tests {
    use super::source_url;

    #[test]
    fn source_link_names_the_running_commit_and_can_point_elsewhere() {
        let sha = "1660cb1f0a";
        assert_eq!(source_url(None, Some(sha)), "https://github.com/haltingdev/bollerwagen/tree/1660cb1f0a");
        assert_eq!(source_url(None, Some("unknown")), "https://github.com/haltingdev/bollerwagen/tree/HEAD");
        assert_eq!(source_url(Some("https://git.example/kita/commit/{commit}"), Some(sha)), "https://git.example/kita/commit/1660cb1f0a");
        assert_eq!(source_url(Some("https://git.example/kita"), None), "https://git.example/kita");
        // never a link that runs a script
        assert_eq!(source_url(Some("javascript:alert(1)"), None), source_url(None, None));
        assert_eq!(source_url(Some(""), None), source_url(None, None));
    }
}
