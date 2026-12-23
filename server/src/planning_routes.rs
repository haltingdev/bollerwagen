//! `/api/planning`, with `planning.view`: forecast, scenarios, ratio of a day, how the team counts. The rule changes
//! only with `settings.manage`, details of a child with `families.manage`.

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::auth::{SessionUser, require_permission};
use crate::dates::today;
use crate::planning::{self, CATEGORIES, Options, first_of_month, rule_of};
use crate::staffing::{StaffingRule, preset_for, rule_problems};
use crate::vacation::{IMMEDIATE, Queries, sees_sickness};
use crate::validate::{self, Obj, Params, invalid, path_int};
use crate::{ApiError, AppState, audit, families, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;

/// Database and person: `planning.view`, and `also` where a route needs more
async fn start(state: &AppState, headers: &HeaderMap, also: &str) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "planning.view").await?;
    if !me.can(also) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    Ok((db, me))
}

async fn log(
    c: &mut SqliteConnection,
    me: &SessionUser,
    action: &str,
    entity: (&str, Option<i64>),
    summary: &str,
) -> Result<(), sqlx::Error> {
    audit::write(c, Some((me.id, &me.name)), action, entity.0, entity.1.map(|id| id.to_string()), summary).await
}

// --- Checking input ------------------------------------------------------------------------------------

/// Reads fields of an object and copies them, checked, into a new one; unknown fields are left out
struct Fields<'a> {
    o: Obj<'a>,
    out: Map<String, Value>,
}

/// A list with its limits
struct Limits {
    min: usize,
    max: usize,
}

const fn up_to(max: usize) -> Limits {
    Limits { min: 0, max }
}

fn is_key(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn key(k: &str, v: &Value) -> Result<Value, ApiError> {
    let s = v.as_str().map(str::trim).filter(|s| is_key(s));
    s.map(|s| json!(s)).ok_or_else(|| invalid(k, "nur Kleinbuchstaben, Ziffern und _"))
}

impl<'a> Fields<'a> {
    fn new(m: &'a Map<String, Value>) -> Self {
        Self { o: Obj(m), out: Map::new() }
    }

    /// `read` checks one value
    fn required(&mut self, k: &str, read: impl Fn(&str, &Value) -> Result<Value, ApiError>) -> Result<&mut Self, ApiError> {
        let v = self.o.get(k).ok_or_else(|| invalid(k, "Angabe fehlt"))?;
        self.out.insert(k.into(), read(k, v)?);
        Ok(self)
    }

    fn optional(&mut self, k: &str, read: impl Fn(&str, &Value) -> Result<Value, ApiError>) -> Result<&mut Self, ApiError> {
        if self.o.has(k) { self.required(k, read) } else { Ok(self) }
    }
}

/// `null`, or what `read` accepts
fn or_null(read: impl Fn(&str, &Value) -> Result<Value, ApiError>) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| if v.is_null() { Ok(Value::Null) } else { read(k, v) }
}

fn date(k: &str, v: &Value) -> Result<Value, ApiError> {
    Ok(json!(validate::iso_date(k, v.as_str().unwrap_or_default())?.to_string()))
}

fn label(k: &str, v: &Value) -> Result<Value, ApiError> {
    trimmed(k, v, 120)
}

fn trimmed(k: &str, v: &Value, max: usize) -> Result<Value, ApiError> {
    let s = v.as_str().map(str::trim).filter(|s| (1..=max).contains(&s.chars().count()));
    s.map(|s| json!(s)).ok_or_else(|| invalid(k, &format!("Text mit 1 bis {max} Zeichen erwartet")))
}

/// Text as it is, not trimmed
fn plain(min: usize, max: usize) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| match v.as_str() {
        Some(s) if (min..=max).contains(&s.chars().count()) => Ok(v.clone()),
        _ => Err(invalid(k, &format!("Text mit {min} bis {max} Zeichen erwartet"))),
    }
}

fn url(k: &str, v: &Value) -> Result<Value, ApiError> {
    let v = plain(1, 500)(k, v)?;
    let ok = v.as_str().is_some_and(|s| reqwest::Url::parse(s.trim()).is_ok());
    if ok { Ok(v) } else { Err(invalid(k, "Keine gültige Adresse")) }
}

/// Number from `min` to `max`
fn num(min: f64, max: f64) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| match v.as_f64() {
        Some(n) if v.is_number() && (min..=max).contains(&n) => Ok(v.clone()),
        _ => Err(invalid(k, &format!("Zahl von {min} bis {max} erwartet"))),
    }
}

/// Number above 0 up to `max`
fn positive(max: f64) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let v = num(0.0, max)(k, v)?;
        if v.as_f64() == Some(0.0) { Err(invalid(k, "Zahl über 0 erwartet")) } else { Ok(v) }
    }
}

fn int(min: i64, max: i64) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let one = Map::from_iter([(k.to_string(), v.clone())]);
        Ok(json!(Obj(&one).opt_int(k, min, max)?))
    }
}

fn id() -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    int(-9_007_199_254_740_991, 9_007_199_254_740_991)
}

fn list(limits: Limits, read: impl Fn(&str, &Value) -> Result<Value, ApiError>) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let items = v.as_array().ok_or_else(|| invalid(k, "Liste erwartet"))?;
        if !(limits.min..=limits.max).contains(&items.len()) {
            return Err(invalid(k, &format!("Liste mit {} bis {} Einträgen erwartet", limits.min, limits.max)));
        }
        items.iter().enumerate().map(|(i, v)| read(&format!("{k}.{i}"), v)).collect()
    }
}

/// An object whose fields `read` checks
fn object(read: impl Fn(&mut Fields) -> Result<(), ApiError>) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let mut f = Fields::new(v.as_object().ok_or_else(|| invalid(k, "Objekt erwartet"))?);
        read(&mut f)?;
        Ok(Value::Object(f.out))
    }
}

/// Object with any keys
fn record(read: impl Fn(&str, &Value) -> Result<Value, ApiError>) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let m = v.as_object().ok_or_else(|| invalid(k, "Objekt erwartet"))?;
        m.iter().map(|(name, v)| Ok((name.clone(), read(&format!("{k}.{name}"), v)?))).collect()
    }
}

/// A rule as the kita enters it
fn rule(body: &Map<String, Value>) -> Result<StaffingRule, ApiError> {
    let keys = || list(up_to(10), key);
    let mut f = Fields::new(body);
    f.required("state", or_null(plain(0, 4)))?
        .required("label", label)?
        .required("asOf", or_null(date))?
        .required("fullTimeHours", positive(60.0))?
        .required(
            "scopes",
            list(
                Limits { min: 1, max: 8 },
                object(|f| {
                    f.required("key", key)?.required("label", label)?.required("above", num(0.0, 24.0))?;
                    f.required("upTo", or_null(num(0.0, 24.0)))?.optional("baseScope", key)?;
                    Ok(())
                }),
            ),
        )?
        .required(
            "ageBands",
            list(
                Limits { min: 1, max: 8 },
                object(|f| {
                    f.required("key", key)?.required("label", label)?.required("fromMonths", int(0, 240))?;
                    f.required("toMonths", or_null(int(1, 240)))?;
                    Ok(())
                }),
            ),
        )?
        .required("childrenPerFte", record(record(or_null(positive(100.0)))))?
        .required(
            "surcharges",
            list(
                up_to(30),
                object(|f| {
                    f.required("key", key)?.required("label", label)?.required("fte", num(0.0, 5.0))?;
                    f.optional("flags", keys())?.optional("scopes", keys())?.optional("group", key)?;
                    f.optional("source", plain(0, 200))?.optional(
                        "minShare",
                        object(|f| {
                            f.required("share", num(0.0, 1.0))?.required("of", list(Limits { min: 1, max: 10 }, key))?;
                            Ok(())
                        }),
                    )?;
                    Ok(())
                }),
            ),
        )?
        .required(
            "flags",
            list(
                up_to(20),
                object(|f| {
                    f.required("key", key)?.required("label", label)?.optional("hint", plain(0, 200))?;
                    Ok(())
                }),
            ),
        )?
        .required("leadershipChildrenPerFte", or_null(positive(1000.0)))?
        .required("notes", list(up_to(20), plain(0, 500)))?
        .required(
            "sources",
            list(
                up_to(20),
                object(|f| {
                    f.required("label", plain(0, 200))?.required("url", url)?;
                    Ok(())
                }),
            ),
        )?;
    serde_json::from_value(Value::Object(f.out)).map_err(ApiError::internal)
}

/// A change of a scenario. What passes here is what `planning::Options` reads.
fn change(k: &str, v: &Value) -> Result<Value, ApiError> {
    let kind = v["kind"].as_str().unwrap_or_default();
    let flags = || list(up_to(10), key);
    let read = |f: &mut Fields| -> Result<(), ApiError> {
        f.required("kind", plain(1, 40))?.required("id", plain(1, 40))?;
        match kind {
            "add_child" => {
                f.required("label", label)?.required("birthDate", date)?.required("from", date)?.optional("to", or_null(date))?;
                f.required("scope", key)?.optional("flags", flags())?.optional("groupId", or_null(id()))?;
            }
            "end_child" => {
                f.required("childId", id())?.required("from", date)?;
            }
            "change_child" => {
                f.required("childId", id())?.required("from", date)?.optional("scope", or_null(key))?;
                f.optional("groupId", or_null(id()))?.optional("flags", or_null(flags()))?;
            }
            "skip_application" => {
                f.required("applicationId", id())?;
            }
            "add_staff" => {
                f.required("label", label)?.required("weeklyHours", positive(60.0))?.required("category", category(&CATEGORIES[..2]))?;
                f.optional("sharePct", int(1, 100))?.required("from", date)?.optional("to", or_null(date))?;
                f.optional("groupId", or_null(id()))?;
            }
            "end_staff" => {
                f.required("userId", id())?.required("from", date)?;
            }
            "change_staff" => {
                f.required("userId", id())?.required("from", date)?.required("weeklyHours", num(0.0, 60.0))?;
            }
            "capacity" => {
                f.required("groupId", id())?.required("from", date)?.required("capacity", or_null(int(0, 500)))?;
            }
            _ => return Err(invalid(&format!("{k}.kind"), "Unbekannte Änderung")),
        }
        Ok(())
    };
    object(read)(k, v)
}

fn category(allowed: &'static [&'static str]) -> impl Fn(&str, &Value) -> Result<Value, ApiError> {
    move |k, v| {
        let known = v.as_str().is_some_and(|s| allowed.contains(&s));
        if known { Ok(v.clone()) } else { Err(invalid(k, &format!("Erwartet: {}", allowed.join(", ")))) }
    }
}

// --- Rule ------------------------------------------------------------------------------------------------

/// GET /api/planning/rule – the rule that applies, the preset of the federal state and what is missing
pub async fn get_rule(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let mut c = db.acquire().await?;
    let (rule, custom) = rule_of(&mut c).await?;
    let federal = settings::get_in(&mut c).await?["federalState"].clone();
    Ok(Json(json!({
        "rule": rule, "custom": custom, "preset": preset_for(federal.as_str()), "federalState": federal, "problems": rule_problems(&rule),
    })))
}

/// PUT /api/planning/rule
pub async fn put_rule(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "settings.manage").await?;
    let rule = rule(&validate::object(body)?)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    settings::update_in(&mut tx, &Map::from_iter([("staffingRule".into(), json!(rule))])).await?;
    let summary = format!("Regel für den Personalbedarf geändert ({})", rule.label);
    log(&mut tx, &me, "planning.rule_changed", ("settings", None), &summary).await?;
    tx.commit().await?;
    Ok(Json(json!({ "rule": rule, "custom": true, "problems": rule_problems(&rule) })))
}

/// DELETE /api/planning/rule – back to the preset
pub async fn delete_rule(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, me) = start(&state, &headers, "settings.manage").await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    settings::update_in(&mut tx, &Map::from_iter([("staffingRule".into(), Value::Null)])).await?;
    let summary = "Regel für den Personalbedarf auf die Vorlage zurückgesetzt";
    log(&mut tx, &me, "planning.rule_reset", ("settings", None), summary).await?;
    let (rule, _) = rule_of(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(json!({ "rule": rule, "custom": false, "problems": rule_problems(&rule) })))
}

// --- Forecast ----------------------------------------------------------------------------------------------

struct View {
    from: Option<Date>,
    months: Option<i32>,
    scenario: Option<i64>,
    include_offers: bool,
}

impl View {
    fn parse(p: &Params) -> Result<Self, ApiError> {
        Ok(Self {
            from: p.0.contains_key("from").then(|| p.date("from")).transpose()?,
            months: p.opt_int("months", 1, 36)?.map(|m| m as i32),
            scenario: p.opt_id("scenario")?,
            include_offers: p.opt_enum("includeOffers", &["0", "1"])? == Some("1"),
        })
    }

    async fn options(&self, c: &mut SqliteConnection) -> Result<Options, ApiError> {
        let changes = match self.scenario {
            None => vec![],
            Some(id) => {
                let text: Option<String> =
                    sqlx::query_scalar("SELECT changes FROM planning_scenarios WHERE id = ?").bind(id).fetch_optional(c).await?;
                serde_json::from_str(&text.ok_or_else(scenario_not_found)?).map_err(ApiError::internal)?
            }
        };
        Ok(Options { changes, include_offers: self.include_offers })
    }
}

/// GET /api/planning/forecast?from=&months=&scenario=&includeOffers= – without a range from this month to the end of
/// the next kita year
pub async fn forecast(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let v = View::parse(&Params(&q))?;
    let mut c = db.acquire().await?;
    let opts = v.options(&mut c).await?;
    let (from, months) = planning::default_range(&mut c, today()).await?;
    Ok(Json(planning::forecast(&mut c, v.from.unwrap_or(from), v.months.unwrap_or(months), &opts).await?))
}

/// GET /api/planning/detail?from=&scenario=&includeOffers= – the calculation of one month
pub async fn detail(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let v = View::parse(&Params(&q))?;
    let mut c = db.acquire().await?;
    let opts = v.options(&mut c).await?;
    Ok(Json(planning::detail(&mut c, first_of_month(v.from.unwrap_or_else(today)), &opts).await?))
}

/// GET /api/planning/day?date=
pub async fn day(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Answer {
    let (db, me) = start(&state, &headers, "planning.view").await?;
    let date = if q.contains_key("date") { Params(&q).date("date")? } else { today() };
    let ratio = planning::day_ratio(&mut *db.acquire().await?, date, sees_sickness(&me)).await?;
    Ok(Json(json!(ratio)))
}

// --- Scenarios -----------------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Scenario {
    id: i64,
    name: String,
    note: Option<String>,
    /// JSON list, see `change`
    changes: String,
    created_by: Option<i64>,
    created_at: String,
    updated_at: Option<String>,
}

impl Scenario {
    fn to_json(&self) -> Result<Value, ApiError> {
        let changes: Value = serde_json::from_str(&self.changes).map_err(ApiError::internal)?;
        Ok(json!({
            "id": self.id, "name": self.name, "note": self.note, "changes": changes, "createdBy": self.created_by,
            "createdAt": self.created_at, "updatedAt": self.updated_at,
        }))
    }
}

fn scenario_not_found() -> ApiError {
    ApiError::new(404, "Szenario nicht gefunden")
}

/// Checked fields; what is missing stays as it is
fn scenario_input(body: Body) -> Result<Map<String, Value>, ApiError> {
    let body = validate::object(body)?;
    let mut f = Fields::new(&body);
    f.optional("name", label)?.optional("changes", list(up_to(200), change))?;
    if let Some(note) = f.o.opt_text("note", 2000)? {
        f.out.insert("note".into(), json!(note));
    }
    Ok(f.out)
}

/// GET /api/planning/scenarios
pub async fn scenarios(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let rows: Vec<Scenario> = sqlx::query_as("SELECT * FROM planning_scenarios ORDER BY name, id").fetch_all(&db).await?;
    Ok(Json(rows.iter().map(Scenario::to_json).collect::<Result<Vec<_>, _>>()?.into()))
}

/// POST /api/planning/scenarios {name, note?, changes}
pub async fn create_scenario(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (db, me) = start(&state, &headers, "planning.view").await?;
    let v = scenario_input(body)?;
    let name = v.get("name").and_then(Value::as_str).ok_or_else(|| invalid("name", "Angabe fehlt"))?;
    let changes = v.get("changes").ok_or_else(|| invalid("changes", "Angabe fehlt"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let s: Scenario = sqlx::query_as("INSERT INTO planning_scenarios (name, note, changes, created_by) VALUES (?, ?, ?, ?) RETURNING *")
        .bind(name)
        .bind(v.get("note").and_then(Value::as_str))
        .bind(changes.to_string())
        .bind(me.id)
        .fetch_one(&mut *tx)
        .await?;
    let summary = format!("Szenario „{}“ angelegt", s.name);
    log(&mut tx, &me, "planning.scenario_created", ("planning_scenario", Some(s.id)), &summary).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(s.to_json()?)))
}

/// PATCH /api/planning/scenarios/{id}
pub async fn update_scenario(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let id = path_int("id", &id)?;
    let v = scenario_input(body)?;
    // one statement: two people who change different fields do not undo each other
    let s: Option<Scenario> = sqlx::query_as(
        "UPDATE planning_scenarios SET name = coalesce(?, name), note = CASE WHEN ? THEN ? ELSE note END, changes = coalesce(?, changes),
           updated_at = ? WHERE id = ? RETURNING *",
    )
    .bind(v.get("name").and_then(Value::as_str))
    .bind(v.contains_key("note"))
    .bind(v.get("note").and_then(Value::as_str))
    .bind(v.get("changes").map(Value::to_string))
    .bind(iso_now())
    .bind(id)
    .fetch_optional(&db)
    .await?;
    Ok(Json(s.ok_or_else(scenario_not_found)?.to_json()?))
}

/// DELETE /api/planning/scenarios/{id}
pub async fn delete_scenario(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers, "planning.view").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let name: Option<String> =
        sqlx::query_scalar("DELETE FROM planning_scenarios WHERE id = ? RETURNING name").bind(id).fetch_optional(&mut *tx).await?;
    let summary = format!("Szenario „{}“ gelöscht", name.ok_or_else(scenario_not_found)?);
    log(&mut tx, &me, "planning.scenario_deleted", ("planning_scenario", Some(id)), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Team and children ------------------------------------------------------------------------------------------

/// GET /api/planning/staff
pub async fn staff(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, "planning.view").await?;
    let rows = planning::staff_rows(&mut *db.acquire().await?).await?;
    Ok(Json(rows.iter().map(planning::StaffRow::to_json).collect()))
}

/// PUT /api/planning/staff/{id} {category, sharePct, note?}
pub async fn put_staff(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "planning.view").await?;
    let id = path_int("id", &id)?;
    let body = validate::object(body)?;
    let o = Obj(&body);
    let category = o.opt_enum("category", CATEGORIES, false)?.flatten().ok_or_else(|| invalid("category", "Angabe fehlt"))?;
    let share = o.opt_int("sharePct", 0, 100)?.ok_or_else(|| invalid("sharePct", "Ganze Zahl erwartet"))?;
    let note = o.opt_text("note", 200)?.flatten();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let person = planning::staff_rows(&mut tx).await?.into_iter().find(|p| p.id == id);
    let person = person.ok_or_else(|| ApiError::new(404, "Keine Person im Team"))?;
    sqlx::query(
        "INSERT INTO staff_planning (user_id, category, share_pct, note) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET category = excluded.category, share_pct = excluded.share_pct, note = excluded.note",
    )
    .bind(id)
    .bind(category)
    .bind(share)
    .bind(note)
    .execute(&mut *tx)
    .await?;
    let summary = format!("Anrechnung im Personalschlüssel: {}", person.name);
    log(&mut tx, &me, "planning.staff_changed", ("user", Some(id)), &summary).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

/// PUT /api/planning/children/{id} {careScope, flags} – what the ratio needs to know about a child
pub async fn put_child(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, me) = start(&state, &headers, "families.manage").await?;
    let id = path_int("id", &id)?;
    let body = validate::object(body)?;
    let mut f = Fields::new(&body);
    f.required("careScope", or_null(key))?.required("flags", list(up_to(10), key))?;
    let mut flags: Vec<&str> = Vec::new();
    for flag in f.out["flags"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if !flags.contains(&flag) {
            flags.push(flag);
        }
    }
    let integration = flags.contains(&"integration") || flags.contains(&"integration_high");
    // `integration` is the status at the child itself
    flags.retain(|f| *f != "integration");
    let values = vec![
        ("care_scope", f.out["careScope"].clone()),
        ("staffing_flags", json!(json!(flags).to_string())),
        ("integration_status", json!(integration)),
    ];
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let child = families::child(&mut tx, id).await?;
    families::set_columns(&mut tx, "children", id, values).await?;
    let summary = format!("Betreuungsumfang/Merkmale für den Personalschlüssel: {}", child.name());
    log(&mut tx, &me, "child.staffing_changed", ("child", Some(id)), &summary).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_goes_through_unchanged_and_wrong_ones_do_not() {
        let good = json!(preset_for(Some("BE")));
        let check = |v: &Value| rule(v.as_object().unwrap()).map(|r| json!(r));
        assert_eq!(check(&good).unwrap(), good);
        for (field, wrong) in [
            ("fullTimeHours", json!(0)),
            ("scopes", json!([])),
            ("sources", json!([{ "label": "x", "url": "no link" }])),
            ("childrenPerFte", json!({ "u2": { "ganztag": -1 } })),
            ("flags", json!([{ "key": "Big", "label": "x" }])),
        ] {
            let mut v = good.clone();
            v[field] = wrong;
            assert!(check(&v).is_err(), "{field}");
        }
    }

    #[test]
    fn changes_keep_only_known_fields() {
        let ok =
            change("changes.0", &json!({ "kind": "change_child", "id": "a", "childId": 3, "from": "2027-02-01", "scope": null, "x": 1 }));
        assert_eq!(ok.unwrap(), json!({ "kind": "change_child", "id": "a", "childId": 3, "from": "2027-02-01", "scope": null }));
        for wrong in [
            json!({ "kind": "sonst", "id": "a" }),
            json!({ "kind": "end_child", "id": "a", "childId": 3, "from": "2027-02-30" }),
            json!({ "kind": "add_staff", "id": "a", "label": "x", "weeklyHours": 0, "category": "leitung", "from": "2027-02-01" }),
            json!({ "kind": "add_staff", "id": "a", "label": "x", "weeklyHours": 10, "category": "keine", "from": "2027-02-01" }),
        ] {
            assert!(change("changes.0", &wrong).is_err(), "{wrong}");
        }
    }
}
