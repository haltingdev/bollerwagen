//! Settings of the kita: defaults, stored as JSON per key in `app_settings`; also areas on/off and the matrix of
//! permissions.

use std::collections::HashSet;

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Map, Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::families::{self, ConsentKind, ConsentKindInput};
use crate::permissions::{self, Settings};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, audit, auth};

pub const FEDERAL_STATE_CODES: &[&str] = &["BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH"];
pub const TIME_TRACKING_MODES: &[&str] = &["off", "overtime_only", "work_times"];

pub fn defaults() -> Map<String, Value> {
    let v = json!({
        "rosterVisibleToGuardians": false,
        "leitungDecidesVacation": false,
        "attendanceRetentionMonths": 12,
        "reportDetailsRetentionMonths": 3,
        "dutyHoursPerYear": 20,
        "federalState": null,
        "timeTrackingMode": "off",
        "timeTrackingRequired": false,
        "kitaYearStartMonth": 8,
        "admissionsOpen": true,
        "admissionsRetentionMonths": 6,
        "hiringUnsolicited": true,
        "hiringRetentionMonths": 6,
        "hiringPoolMonths": 24,
        "healthRetentionMonths": 3,
        "sickRetentionMonths": 12,
        "reviews360": true,
        "reviewRetentionMonths": 36,
        "consentKinds": null,
        "documentTypes": null,
        "onboardingTemplate": null,
        "modulesOff": [],
        "rolePermissions": null,
        "setupChecklist": { "hidden": false, "modulesReviewed": false, "completedAt": null, "wizardStep": null, "wizardDoneAt": null },
        "staffingRule": null,
        "helloPage": {
            "enabled": false,
            "indexed": false,
            "greeting": null,
            "fields": { "address": true, "openingHours": true, "phone": true, "email": true, "website": true, "registerNumber": false },
            "legalNotice": null,
            "privacyUrl": null,
        },
        "importMappings": {},
    });
    match v {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

/// Defaults, overwritten by stored values (only known keys)
pub async fn get(db: &SqlitePool) -> Result<Map<String, Value>, sqlx::Error> {
    get_in(&mut *db.acquire().await?).await
}

/// `get` within a transaction
pub async fn get_in(c: &mut SqliteConnection) -> Result<Map<String, Value>, sqlx::Error> {
    let mut out = defaults();
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT key, value FROM app_settings").fetch_all(c).await?;
    for (k, v) in rows {
        if out.contains_key(&k)
            && let Ok(v) = serde_json::from_str(&v)
        {
            out.insert(k, v);
        }
    }
    Ok(out)
}

pub async fn update(db: &SqlitePool, patch: &Map<String, Value>) -> Result<Map<String, Value>, sqlx::Error> {
    let mut tx = db.begin().await?;
    update_in(&mut tx, patch).await?;
    tx.commit().await?;
    get(db).await
}

/// `update` within a transaction
pub async fn update_in(c: &mut SqliteConnection, patch: &Map<String, Value>) -> Result<(), sqlx::Error> {
    for (k, v) in patch {
        sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
            .bind(k)
            .bind(v.to_string())
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// areas that are switched off
pub async fn modules_off(db: &SqlitePool) -> Result<Vec<String>, sqlx::Error> {
    Ok(get(db).await?["modulesOff"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(Into::into)).collect()).unwrap_or_default())
}

pub async fn module_on(db: &SqlitePool, key: &str) -> Result<bool, sqlx::Error> {
    Ok(!modules_off(db).await?.iter().any(|m| m == key))
}

/// What only the settings pages need: who may do what, the state of the set-up, how imports were mapped, the templates
/// for new staff and for the staffing rule. Everybody else gets the document without them.
pub const ONLY_FOR_SETTINGS: &[&str] = &["rolePermissions", "setupChecklist", "importMappings", "onboardingTemplate", "staffingRule"];

/// GET /api/settings – the settings every page may need; the rest only with `settings.manage`
pub async fn read(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_user(&state, &db, &headers).await?;
    let mut s = get(&db).await?;
    if !me.can("settings.manage") {
        for key in ONLY_FOR_SETTINGS {
            s.remove(*key);
        }
    }
    if let Some(v) = crate::subscription::for_settings(&state, me.can("settings.manage")) {
        s.insert("subscription".into(), v);
    }
    Ok(Json(Value::Object(s)))
}

/// Has to be there: text, trimmed, or null; empty → null
fn opt_long(o: &Obj, k: &str, max: usize) -> Result<Value, ApiError> {
    if !o.has(k) {
        return Err(invalid(k, "Fehlt"));
    }
    Ok(o.opt_text(k, max)?.flatten().filter(|s| !s.is_empty()).map_or(Value::Null, Value::String))
}

fn hello_page(v: &Value) -> Result<Value, ApiError> {
    let Value::Object(m) = v else { return Err(invalid("helloPage", "Objekt erwartet")) };
    let o = Obj(m);
    let flag = |k: &str| o.opt_bool(k)?.ok_or_else(|| invalid(&format!("helloPage.{k}"), "Wahr oder falsch erwartet"));
    let enabled = flag("enabled")?;
    let indexed = flag("indexed")?;
    let greeting = opt_long(&o, "greeting", 600)?;
    let legal = opt_long(&o, "legalNotice", 1000)?;
    let Some(Value::Object(f)) = o.get("fields") else { return Err(invalid("helloPage.fields", "Objekt erwartet")) };
    let fo = Obj(f);
    let mut fields = Map::new();
    for k in ["address", "openingHours", "phone", "email", "website", "registerNumber"] {
        fields.insert(
            k.into(),
            json!(fo.opt_bool(k)?.ok_or_else(|| invalid(&format!("helloPage.fields.{k}"), "Wahr oder falsch erwartet"))?),
        );
    }
    let privacy = match o.get("privacyUrl") {
        None => return Err(invalid("helloPage.privacyUrl", "Fehlt")),
        Some(Value::Null) => Value::Null,
        Some(Value::String(s)) if s.is_empty() => Value::Null,
        Some(Value::String(s)) if url_http(s) => json!(s),
        Some(_) => return Err(invalid("helloPage.privacyUrl", "Bitte eine Adresse mit https://")),
    };
    Ok(
        json!({ "enabled": enabled, "indexed": indexed, "greeting": greeting, "fields": fields, "legalNotice": legal, "privacyUrl": privacy }),
    )
}

/// http(s), a host, no spaces
fn url_http(s: &str) -> bool {
    let rest = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://"));
    rest.is_some_and(|r| {
        let host = r.split(['/', '?', '#']).next().unwrap_or("");
        !host.is_empty() && !s.chars().any(char::is_whitespace)
    })
}

/// PATCH /api/settings (`settings.manage`)
pub async fn patch(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let mut p = Map::new();
    for k in
        ["rosterVisibleToGuardians", "leitungDecidesVacation", "timeTrackingRequired", "admissionsOpen", "reviews360", "hiringUnsolicited"]
    {
        if let Some(b) = o.opt_bool(k)? {
            p.insert(k.into(), json!(b));
        }
    }
    let ints: &[(&str, i64, i64)] = &[
        ("attendanceRetentionMonths", 1, 120),
        ("reportDetailsRetentionMonths", 1, 120),
        ("kitaYearStartMonth", 1, 12),
        ("admissionsRetentionMonths", 1, 60),
        ("healthRetentionMonths", 1, 120),
        // at least 12 months: continued pay looks at earlier illness in the last 12 months (§ 3 (1) EFZG)
        ("sickRetentionMonths", 12, 120),
        ("hiringRetentionMonths", 3, 24),
        ("hiringPoolMonths", 6, 36),
        ("reviewRetentionMonths", 1, 120),
    ];
    for &(k, min, max) in ints {
        if let Some(n) = o.opt_int(k, min, max)? {
            p.insert(k.into(), json!(n));
        }
    }
    if o.has("dutyHoursPerYear") {
        o.opt_num("dutyHoursPerYear", 0.0, 500.0)?;
        p.insert("dutyHoursPerYear".into(), m["dutyHoursPerYear"].clone());
    }
    if let Some(v) = o.opt_enum("federalState", FEDERAL_STATE_CODES, true)? {
        p.insert("federalState".into(), v.map_or(Value::Null, Value::String));
    }
    if let Some(Some(v)) = o.opt_enum("timeTrackingMode", TIME_TRACKING_MODES, false)? {
        p.insert("timeTrackingMode".into(), json!(v));
    }
    if let Some(h) = o.get("helloPage") {
        p.insert("helloPage".into(), hello_page(h)?);
    }

    let before = get(&db).await?;
    if p.get("helloPage").is_some_and(|h| h["enabled"] == true) {
        // the legal notice (§ 5 DDG) needs a postal address
        let addr: Option<(Option<String>, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT street, postal_code, city FROM kita_profile WHERE id = 1").fetch_optional(&db).await?;
        let complete = addr.is_some_and(|(s, z, c)| [s, z, c].iter().all(|x| x.as_deref().is_some_and(|v| !v.is_empty())));
        if !complete {
            return Err(ApiError::new(400, "Für die öffentliche Seite fehlt die Anschrift im Kita-Profil (Impressum)."));
        }
    }
    let mut after = update(&db, &p).await?;
    if before["federalState"] != after["federalState"] {
        crate::vacation::federal_state_changed(&db).await?;
    }
    let changes = audit::diff(&before, &after);
    if !changes.is_empty() {
        audit::write_changes(
            &db,
            Some((me.id, &me.name)),
            "settings.updated",
            "settings",
            None,
            "Kita-Einstellungen geändert",
            Some(&changes),
        )
        .await?;
    }
    if let Some(v) = crate::subscription::for_settings(&state, true) {
        after.insert("subscription".into(), v);
    }
    Ok(Json(Value::Object(after)))
}

async fn role_rows(db: &SqlitePool) -> Result<Vec<(String, String)>, sqlx::Error> {
    sqlx::query_as("SELECT key, label FROM roles").fetch_all(db).await
}

/// stored permissions of a role, or the default rules
fn role_perms(s: &Map<String, Value>, settings: &Settings, role: &str) -> Vec<String> {
    match s["rolePermissions"].get(role).and_then(Value::as_array) {
        Some(a) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
        None => permissions::default_permissions(&[role.to_string()], settings).into_iter().map(String::from).collect(),
    }
}

/// GET /api/settings/permissions – areas, permissions and matrix for the settings page
pub async fn read_permissions(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let s = get(&db).await?;
    let settings = Settings::from_doc(&s);
    let off: Vec<&str> = s["modulesOff"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let roles = role_rows(&db).await?;
    let mut matrix = Map::new();
    let mut defaults = Map::new();
    for (key, _) in &roles {
        let configured: Vec<String> = role_perms(&s, &settings, key).into_iter().filter(|p| permissions::is_known(p)).collect();
        matrix.insert(key.clone(), json!(configured));
        defaults.insert(key.clone(), json!(permissions::default_permissions(std::slice::from_ref(key), &settings)));
    }
    Ok(Json(json!({
        "modules": permissions::MODULES.iter().map(|(k, l, d)| json!({ "key": k, "label": l, "description": d, "on": !off.contains(k) })).collect::<Vec<_>>(),
        "permissions": permissions::all().map(|k| json!({ "key": k, "label": permissions::label(k), "module": permissions::module(k) })).collect::<Vec<_>>(),
        "roles": roles.iter().map(|(k, l)| json!({ "key": k, "label": l })).collect::<Vec<_>>(),
        "customized": !s["rolePermissions"].is_null(),
        "matrix": matrix,
        "defaults": defaults,
        "locked": { "vorstand": permissions::locked("vorstand") },
    })))
}

fn dedupe(v: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

/// PUT /api/settings/permissions – nobody takes the permission to change settings from themselves
pub async fn write_permissions(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let Some(Value::Object(matrix)) = m.get("matrix") else { return Err(invalid("matrix", "Objekt erwartet")) };
    let mut input: Map<String, Value> = Map::new();
    for (role, perms) in matrix {
        let Value::Array(list) = perms else { return Err(invalid(&format!("matrix.{role}"), "Liste erwartet")) };
        for (i, p) in list.iter().enumerate() {
            if !p.as_str().is_some_and(permissions::is_known) {
                return Err(invalid(&format!("matrix.{role}.{i}"), "Unbekannte Berechtigung"));
            }
        }
        input.insert(role.clone(), perms.clone());
    }
    // the order in which the log lists the roles
    let known: Vec<String> = sqlx::query_scalar("SELECT key FROM roles").fetch_all(&db).await?;
    if let Some(r) = input.keys().find(|r| !known.contains(r)) {
        return Err(ApiError::new(400, format!("Unbekannte Rolle: {r}")));
    }
    let before = get(&db).await?;
    let before_settings = Settings::from_doc(&before);
    let mut next = Map::new();
    for r in &known {
        let list = match input.get(r).and_then(Value::as_array) {
            Some(a) => a.iter().filter_map(|v| v.as_str().map(String::from)).collect(),
            None => role_perms(&before, &before_settings, r),
        };
        next.insert(r.clone(), json!(dedupe(list)));
    }
    let mut next_doc = before.clone();
    next_doc.insert("rolePermissions".into(), Value::Object(next.clone()));
    if !permissions::permissions_for(&me.roles, &Settings::from_doc(&next_doc)).contains(&"settings.manage") {
        return Err(ApiError::new(400, "Damit würdest du dir selbst das Recht nehmen, Einstellungen zu ändern."));
    }
    let mut patch = Map::new();
    patch.insert("rolePermissions".into(), Value::Object(next.clone()));
    update(&db, &patch).await?;
    let mut changes = Vec::new();
    for r in &known {
        let a = role_perms(&before, &before_settings, r);
        let b: Vec<String> =
            next[r].as_array().map(|x| x.iter().filter_map(|v| v.as_str().map(String::from)).collect()).unwrap_or_default();
        let lbl = |x: &String| permissions::label(x).map_or_else(|| x.clone(), String::from);
        let mut parts: Vec<String> = b.iter().filter(|x| !a.contains(x)).map(|x| format!("+{}", lbl(x))).collect();
        parts.extend(dedupe(a.clone()).iter().filter(|x| !b.contains(x)).map(|x| format!("−{}", lbl(x))));
        if !parts.is_empty() {
            changes.push(format!("{r}: {}", parts.join(", ")));
        }
    }
    if !changes.is_empty() {
        audit::write(
            &db,
            Some((me.id, &me.name)),
            "permissions.updated",
            "settings",
            None,
            &format!("Rechte geändert – {}", changes.join("; ")),
        )
        .await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// DELETE /api/settings/permissions – back to the default rules
pub async fn reset_permissions(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let mut patch = Map::new();
    patch.insert("rolePermissions".into(), Value::Null);
    update(&db, &patch).await?;
    audit::write(&db, Some((me.id, &me.name)), "permissions.reset", "settings", None, "Rechte auf Standard zurückgesetzt").await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// PUT /api/settings/modules – switches areas on and off (data stay)
pub async fn write_modules(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let list = Obj(&m).opt_str_array("off")?.ok_or_else(|| invalid("off", "Liste erwartet"))?;
    for (i, k) in list.iter().enumerate() {
        if !permissions::MODULES.iter().any(|x| x.0 == k) {
            return Err(invalid(&format!("off.{i}"), "Unbekannter Bereich"));
        }
    }
    let off = dedupe(list);
    let before: Vec<String> = get(&db).await?["modulesOff"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let mut patch = Map::new();
    patch.insert("modulesOff".into(), json!(off));
    update(&db, &patch).await?;
    let names = |v: Vec<&String>| v.into_iter().map(|k| permissions::module_label(k)).collect::<Vec<_>>().join(", ");
    let turned_off = names(off.iter().filter(|k| !before.contains(k)).collect());
    let turned_on = names(before.iter().filter(|k| !off.contains(k)).collect());
    if !turned_off.is_empty() || !turned_on.is_empty() {
        let parts: Vec<String> = [(turned_off, "ausgeschaltet"), (turned_on, "eingeschaltet")]
            .into_iter()
            .filter(|(s, _)| !s.is_empty())
            .map(|(s, w)| format!("{w}: {s}"))
            .collect();
        audit::write(&db, Some((me.id, &me.name)), "modules.updated", "settings", None, &parts.join("; ")).await?;
    }
    Ok(Json(json!({ "off": off })))
}

// --- Kinds of consent ------------------------------------------------------------------------

/// With the number of answers per kind
async fn consent_kinds_json(c: &mut SqliteConnection, kinds: &[ConsentKind]) -> Result<Value, sqlx::Error> {
    let usage = families::consent_usage(c).await?;
    let answers = |key: &str| usage.iter().find(|(k, _)| k == key).map_or(0, |(_, n)| *n);
    Ok(kinds
        .iter()
        .map(|k| json!({ "key": k.key, "label": k.label, "hint": k.hint, "archived": k.archived, "answers": answers(&k.key) }))
        .collect())
}

/// GET /api/settings/consent-kinds
pub async fn read_consent_kinds(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let mut c = db.acquire().await?;
    let kinds = families::all_consent_kinds(&mut c).await?;
    Ok(Json(consent_kinds_json(&mut c, &kinds).await?))
}

fn consent_kind_input(v: &Value) -> Result<ConsentKindInput, ApiError> {
    let Value::Object(m) = v else { return Err(invalid("kinds", "Objekt erwartet")) };
    let o = Obj(m);
    let text = |k: &str, max: usize| match o.get(k) {
        None => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= max => Ok(Some(s.clone())),
        Some(_) => Err(invalid(&format!("kinds.{k}"), &format!("Text bis {max} Zeichen erwartet"))),
    };
    Ok(ConsentKindInput {
        key: text("key", 60)?,
        label: o.text("label", 1, 80, "Bezeichnung fehlt")?,
        hint: text("hint", 300)?.unwrap_or_default().trim().to_string(),
        archived: o.opt_bool("archived")?.unwrap_or(false),
    })
}

/// PUT /api/settings/consent-kinds { kinds } – order as given
pub async fn write_consent_kinds(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = auth::require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let Some(Value::Array(kinds)) = m.get("kinds") else { return Err(invalid("kinds", "Liste erwartet")) };
    if kinds.len() > 30 {
        return Err(invalid("kinds", "Höchstens 30 Einträge"));
    }
    let input = kinds.iter().map(consent_kind_input).collect::<Result<Vec<_>, _>>()?;
    let labels = |kinds: &[ConsentKind]| {
        kinds.iter().map(|k| format!("{}{}", k.label, if k.archived { " (archiviert)" } else { "" })).collect::<Vec<_>>().join(", ")
    };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = labels(&families::all_consent_kinds(&mut tx).await?);
    let next = families::save_consent_kinds(&mut tx, input).await?;
    let mut changes = Map::new();
    changes.insert("consentKinds".into(), json!([before, labels(&next)]));
    let actor = Some((me.id, me.name.as_str()));
    audit::write_changes(&mut *tx, actor, "settings.consentKinds", "settings", None, "Einverständnis-Arten geändert", Some(&changes))
        .await?;
    let out = consent_kinds_json(&mut tx, &next).await?;
    tx.commit().await?;
    Ok(Json(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privacy_url() {
        assert!(url_http("https://example.org/datenschutz"));
        assert!(url_http("http://kita.example"));
        assert!(!url_http("ftp://example.org"));
        assert!(!url_http("https://"));
        assert!(!url_http("https://exa mple.org"));
    }

    #[tokio::test]
    async fn stored_values_override_defaults_unknown_keys_ignored() {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        assert_eq!(get(&db).await.unwrap(), defaults());
        sqlx::query("INSERT INTO app_settings (key, value) VALUES ('kitaYearStartMonth', '9'), ('unknown', 'true')")
            .execute(&db)
            .await
            .unwrap();
        let s = get(&db).await.unwrap();
        assert_eq!(s["kitaYearStartMonth"], json!(9));
        assert!(!s.contains_key("unknown"));
        let mut p = Map::new();
        p.insert("modulesOff".into(), json!(["wiki"]));
        assert_eq!(update(&db, &p).await.unwrap()["modulesOff"], json!(["wiki"]));
        assert!(!module_on(&db, "wiki").await.unwrap());
        assert!(module_on(&db, "termine").await.unwrap());
    }
}
