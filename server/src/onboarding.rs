//! Onboarding: per person which introductions they have seen, and per kita the checklist „Erste Schritte“ for everyone
//! who sets it up (`settings.manage`). Most steps follow from the data; once all are done, that is stored for good
//! (`completedAt`).

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use serde_json::{Map, Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission, require_user};
use crate::people::ROLE_GUARDIAN;
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, invalid};
use crate::{ApiError, AppState, audit, families, iso_now, organisation, settings};

type Body = Result<Json<Value>, JsonRejection>;

const WIZARD_STEPS: &[&str] = &["profile", "modules", "groups", "rights", "people", "invites", "finish"];

/// `tour.welcome` or `area.<name>`: lower-case letters and hyphens, at most 40, starting with a letter
fn is_flag(key: &str) -> bool {
    key == "tour.welcome"
        || key.strip_prefix("area.").is_some_and(|a| {
            a.len() <= 40 && a.starts_with(|c: char| c.is_ascii_lowercase()) && a.chars().all(|c| c.is_ascii_lowercase() || c == '-')
        })
}

/// Changes the stored state of the checklist
async fn update_checklist(c: &mut SqliteConnection, patch: Map<String, Value>) -> Result<(), sqlx::Error> {
    let mut state = settings::get_in(c).await?["setupChecklist"].take();
    if let Some(o) = state.as_object_mut() {
        o.extend(patch);
    }
    let mut all = Map::new();
    all.insert("setupChecklist".into(), state);
    settings::update_in(c, &all).await
}

/// Is there an active person other than `me` with one of these roles (invited counts)?
async fn others_with_role(c: &mut SqliteConnection, me: i64, roles: &[&str]) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM users u JOIN user_roles r ON r.user_id = u.id
         WHERE r.role_key IN (SELECT value FROM json_each(?)) AND u.id != ? AND u.active = 1 AND u.is_service = 0)",
    )
    .bind(json!(roles).to_string())
    .bind(me)
    .fetch_one(c)
    .await
}

/// The checklist, `null` for people who do not set up the kita
async fn checklist(db: &SqlitePool, me: &SessionUser) -> Result<Value, sqlx::Error> {
    if !me.can("settings.manage") {
        return Ok(Value::Null);
    }
    let profile = organisation::profile(db).await?;
    let filled = |k: &str| profile.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let state = settings::get_in(&mut tx).await?["setupChecklist"].take();
    let groups: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM groups WHERE archived_at IS NULL)").fetch_one(&mut *tx).await?;
    let steps = [
        ("profile", filled("street") && filled("city") && (filled("email") || filled("phone"))),
        ("groups", groups),
        ("team", others_with_role(&mut tx, me.id, &["mitarbeiter", "leitung"]).await?),
        ("children", families::child_count(&mut tx).await? > 0),
        ("guardians", others_with_role(&mut tx, me.id, &[ROLE_GUARDIAN]).await?),
        ("modules", state["modulesReviewed"] == true),
    ];
    let mut completed = state["completedAt"].clone();
    if completed.is_null() && steps.iter().all(|s| s.1) {
        completed = json!(iso_now());
        let mut patch = Map::new();
        patch.insert("completedAt".into(), completed.clone());
        update_checklist(&mut tx, patch).await?;
    }
    tx.commit().await?;
    Ok(json!({
        "hidden": state["hidden"], "completedAt": completed, "wizardStep": state["wizardStep"], "wizardDoneAt": state["wizardDoneAt"],
        "steps": steps.iter().map(|(key, done)| json!({ "key": key, "done": done })).collect::<Vec<_>>(),
    }))
}

async fn state_of(db: &SqlitePool, me: &SessionUser) -> Result<Json<Value>, ApiError> {
    let flags: Vec<String> =
        sqlx::query_scalar("SELECT key FROM onboarding_flags WHERE user_id = ? ORDER BY key").bind(me.id).fetch_all(db).await?;
    Ok(Json(json!({ "flags": flags, "checklist": checklist(db, me).await? })))
}

/// GET /api/onboarding
pub async fn get(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    state_of(&db, &me).await
}

/// PUT /api/onboarding/flags/:key { on }
pub async fn put_flag(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(key): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    if !is_flag(&key) {
        return Err(invalid("key", "Unbekannter Schlüssel"));
    }
    let on = Obj(&validate::object(body)?).opt_bool("on")?.ok_or_else(|| invalid("on", "Wahr oder falsch erwartet"))?;
    let sql = if on {
        "INSERT INTO onboarding_flags (user_id, key) VALUES (?, ?) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM onboarding_flags WHERE user_id = ? AND key = ?"
    };
    sqlx::query(sql).bind(me.id).bind(&key).execute(&db).await?;
    state_of(&db, &me).await
}

/// DELETE /api/onboarding/flags – show all introductions again
pub async fn reset_flags(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    sqlx::query("DELETE FROM onboarding_flags WHERE user_id = ?").bind(me.id).execute(&db).await?;
    state_of(&db, &me).await
}

/// PATCH /api/onboarding/checklist { hidden, modulesReviewed, wizardStep, wizardDone }
pub async fn patch_checklist(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let hidden = o.opt_bool("hidden")?;
    let done = o.opt_bool("wizardDone")?;
    let mut patch = Map::new();
    patch.extend(hidden.map(|b| ("hidden".into(), json!(b))));
    patch.extend(o.opt_bool("modulesReviewed")?.map(|b| ("modulesReviewed".into(), json!(b))));
    patch.extend(o.opt_enum("wizardStep", WIZARD_STEPS, false)?.map(|s| ("wizardStep".into(), json!(s))));
    patch.extend(done.map(|b| ("wizardDoneAt".into(), json!(b.then(iso_now)))));
    let actor = Some((me.id, me.name.as_str()));
    let mut tx = db.begin_with(IMMEDIATE).await?;
    update_checklist(&mut tx, patch).await?;
    if done == Some(true) {
        audit::write(&mut *tx, actor, "onboarding.wizard_completed", "settings", None, "Geführte Einrichtung abgeschlossen").await?;
    }
    if let Some(hidden) = hidden {
        let summary = format!("Checkliste „Erste Schritte“ {}", if hidden { "ausgeblendet" } else { "eingeblendet" });
        audit::write(&mut *tx, actor, "onboarding.checklist_updated", "settings", None, &summary).await?;
    }
    tx.commit().await?;
    state_of(&db, &me).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_known_flags() {
        for ok in ["tour.welcome", "area.kinder", "area.meine-kinder", "area.a", &format!("area.{}", "a".repeat(40))] {
            assert!(is_flag(ok), "{ok}");
        }
        for bad in ["", "tour.x", "area.", "area.-a", "area.Kinder", "area.a1", "xarea.a", &format!("area.{}", "a".repeat(41))] {
            assert!(!is_flag(bad), "{bad}");
        }
    }
}
