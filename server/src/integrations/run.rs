//! Runs an operation of the public API: check the input, then call the internal API as the person behind the key. That
//! way permissions, audiences, switched-off modules and all rules exist only once. Some operations have own code here
//! (`handle`), some reshape the answer (`output`); `operations.json` says which.

use std::sync::LazyLock;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::Request;
use axum::http::header::CONTENT_TYPE;
use base64::Engine;
use base64::alphabet;
use base64::engine::DecodePaddingMode;
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig, STANDARD};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::{Map, Value, json};
use sqlx::SqlitePool;
use tower::ServiceExt;

use super::catalog::{Operation, Target};
use super::input::{self, Issue, describe};
use crate::auth::{SessionUser, as_person};
use crate::dates::{self, add_days, each_day, iso_weekday};
use crate::{ApiError, AppState, attendance, files, organisation, permissions, settings};

/// What stays unescaped in one part of a path
pub const COMPONENT: &AsciiSet =
    &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');

/// Largest file the API hands out inside JSON (Base64 adds a good third)
const MAX_DOWNLOAD_BYTES: i64 = 10 * 1024 * 1024;
/// Answers of the internal API; only lists, never files
const MAX_ANSWER_BYTES: usize = 256 * 1024 * 1024;

pub struct Context<'a> {
    pub state: &'a AppState,
    pub db: &'a SqlitePool,
    pub user: &'a SessionUser,
    pub read_only: bool,
    /// see `Caller::limited`
    pub limited: bool,
}

pub struct Done {
    pub status: u16,
    pub body: Value,
    /// the checked input
    pub input: Map<String, Value>,
}

pub enum Refused {
    Input(Vec<Issue>),
    Error(ApiError),
}

impl From<ApiError> for Refused {
    fn from(e: ApiError) -> Self {
        Self::Error(e)
    }
}

impl From<sqlx::Error> for Refused {
    fn from(e: sqlx::Error) -> Self {
        Self::Error(e.into())
    }
}

impl Refused {
    pub fn status(&self) -> u16 {
        match self {
            Self::Input(_) => 400,
            Self::Error(e) => e.status().as_u16(),
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::Input(issues) => describe(issues),
            Self::Error(e) => e.message().to_string(),
        }
    }
}

/// Can this person use the operation at all (with this key)? For `tools/list` and the catalogue in the settings.
pub fn available(op: &Operation, user: &SessionUser, modules_off: &[String], read_only: bool, limited: bool) -> bool {
    (op.reads() || !read_only) && op.module.as_ref().is_none_or(|m| !modules_off.contains(m)) && permitted(op, user, limited)
}

/// Operations without a permission that every key reaches: who it is, the kita, and files, which are checked with
/// what they belong to
const FOR_EVERY_KEY: &[&str] =
    &["get_me", "get_kita_profile", "list_groups", "list_holidays", "list_closures", "upload_file", "download_file"];

/// Operations that ask a person for no permission, because they are about the person or about something the person
/// was shown. A key with a selection of permissions needs one of these for them; operations that are in neither list
/// (comments, notifications, the own profile, search) are for keys with all permissions of the person.
const FOR_LIMITED_KEYS: &[(&[&str], &[&str])] = &[
    (&["get_event"], &["calendar.view", "events.create", "events.manage"]),
    (&["get_announcement"], &["announcements.view", "announcements.create", "announcements.send"]),
    (&["update_task"], &["tasks.create", "tasks.manage"]),
    (&["update_absence_report", "cancel_absence_report"], &["attendance.report", "attendance.record"]),
    (&["list_my_families"], &["children.own"]),
    (&["list_pickup_persons"], &["children.own", "families.view", "families.manage"]),
    (&["add_pickup_person", "update_pickup_person", "remove_pickup_person"], &["children.own", "families.manage"]),
    (
        &[
            "get_staff_overtime_balance",
            "book_staff_overtime",
            "delete_overtime_booking",
            "enter_staff_overtime_off",
            "list_work_times",
            "log_work_time",
            "get_work_time_month",
            "update_work_time",
            "delete_work_time",
            "report_sick",
            "update_sick_report",
            "list_sick_days",
            "cancel_vacation_request",
            "get_staff_workdays",
        ],
        &["vacation.request", "vacation.decide", "vacation.manage"],
    ),
];

/// The internal API checks what the person may do. Here the selection of a key is checked as well: many routes ask for
/// no permission at all, and a key limited to one area must not reach them just because its person could.
fn permitted(op: &Operation, user: &SessionUser, limited: bool) -> bool {
    let any = |p: &[&str]| p.iter().any(|p| user.can(p));
    match &op.permissions {
        Some(p) => p.iter().any(|p| user.can(p)),
        None if !limited => true,
        None => {
            let name = op.name.as_str();
            FOR_EVERY_KEY.contains(&name) || FOR_LIMITED_KEYS.iter().any(|(ops, p)| ops.contains(&name) && any(p))
        }
    }
}

pub async fn run(op: &Operation, raw: &Value, ctx: &Context<'_>) -> Result<Done, Refused> {
    if ctx.read_only && !op.reads() {
        return Err(ApiError::forbidden("Dieser Zugangsschlüssel darf nur lesen").into());
    }
    let input = input::parse(op, raw).map_err(Refused::Input)?;
    // before the permissions: those of an area that is switched off are gone, and the answer says why
    if let Some(m) = &op.module
        && !settings::module_on(ctx.db, m).await?
    {
        return Err(ApiError::not_found("Dieser Bereich ist in der Kita ausgeschaltet").into());
    }
    if !permitted(op, ctx.user, ctx.limited) {
        return Err(ApiError::forbidden(if ctx.limited && op.permissions.is_none() {
            "Dieser Zugangsschlüssel ist auf ausgewählte Rechte beschränkt und reicht hierfür nicht"
        } else {
            "Keine Berechtigung"
        })
        .into());
    }
    if op.handler {
        let body = handle(op, ctx, &input).await?;
        return Ok(Done { status: if op.created { 201 } else { 200 }, body, input });
    }
    let (status, body) = call(ctx, &target(op, &input)?).await?;
    let body = if op.output { output(&op.name, body, &input) } else { body };
    Ok(Done { status, body, input })
}

// --- Internal API ------------------------------------------------------------------------

/// Calls the internal API as the person; the answer is `null` for 204
async fn call(ctx: &Context<'_>, t: &Target) -> Result<(u16, Value), ApiError> {
    let query: Vec<String> =
        t.query.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| format!("{k}={}", utf8_percent_encode(&text(v), COMPONENT))).collect();
    let url = if query.is_empty() { t.path.clone() } else { format!("{}?{}", t.path, query.join("&")) };
    let mut req = Request::builder().method(t.method.as_str()).uri(url);
    let body = match &t.body {
        Some(b) => {
            req = req.header(CONTENT_TYPE, "application/json");
            Body::from(b.to_string())
        }
        None => Body::empty(),
    };
    let req = req.body(body).map_err(ApiError::internal)?;
    let api: Router = ctx.state.internal.get().cloned().ok_or_else(|| ApiError::internal("internal API not set up"))?;
    let res = as_person(ctx.user.clone(), api.oneshot(req)).await.map_err(ApiError::internal)?;
    let status = res.status();
    let bytes = to_bytes(res.into_body(), MAX_ANSWER_BYTES).await.map_err(ApiError::internal)?;
    let body: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    if status.is_success() {
        return Ok((status.as_u16(), whole_numbers(body)));
    }
    Err(ApiError::new(status.as_u16(), body["error"].as_str().map_or_else(|| format!("Fehler {}", status.as_u16()), String::from)))
}

async fn get(ctx: &Context<'_>, path: String, query: Value) -> Result<Value, ApiError> {
    let query = if let Value::Object(q) = query { q } else { Map::new() };
    Ok(call(ctx, &Target { method: "GET".into(), path, query, body: None }).await?.1)
}

async fn put(ctx: &Context<'_>, path: String, body: Value) -> Result<Value, ApiError> {
    Ok(call(ctx, &Target { method: "PUT".into(), path, query: Map::new(), body: Some(body) }).await?.1)
}

/// `8.0` → `8`; it shows in CSV and in the text for assistants
fn whole_numbers(v: Value) -> Value {
    match v {
        Value::Number(n) => Value::Number(input::number(&n)),
        Value::Array(a) => a.into_iter().map(whole_numbers).collect(),
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (k, whole_numbers(v))).collect()),
        v => v,
    }
}

fn text(v: &Value) -> String {
    v.as_str().map_or_else(|| v.to_string(), String::from)
}

// --- Where a call goes --------------------------------------------------------------------

/// The call for an input: a template from the catalogue, or by hand where it depends on what is given
fn target(op: &Operation, input: &Map<String, Value>) -> Result<Target, ApiError> {
    if let Some(t) = &op.target {
        let query = fill(&Value::Object(t.query.clone()), input).and_then(|q| q.as_object().cloned()).unwrap_or_default();
        let body = t.body.as_ref().and_then(|b| fill(b, input));
        return Ok(Target { method: t.method.clone(), path: interpolate(&t.path, input, true), query, body });
    }
    let get = |k: &str| input.get(k).cloned();
    match op.name.as_str() {
        "add_member" => {
            let mut membership = input.clone();
            for k in ["userId", "name", "email", "invite"] {
                membership.shift_remove(k);
            }
            let mut body = Map::new();
            match get("userId").filter(|id| *id != json!(0)) {
                Some(id) => body.insert("userId".into(), id),
                None => {
                    let person = ["name", "email"].iter().filter_map(|k| Some((k.to_string(), get(k)?))).collect();
                    body.insert("person".into(), Value::Object(person))
                }
            };
            body.insert("invite".into(), get("invite").unwrap_or_default());
            body.insert("membership".into(), Value::Object(membership));
            Ok(Target { method: "POST".into(), path: "/members".into(), query: Map::new(), body: Some(Value::Object(body)) })
        }
        "get_staffing_forecast" => {
            let mut query = input.clone();
            if query.shift_remove("includeOffers") == Some(json!(true)) {
                query.insert("includeOffers".into(), json!("1"));
            }
            Ok(Target { method: "GET".into(), path: "/planning/forecast".into(), query, body: None })
        }
        name => Err(ApiError::internal(format!("operation {name} has no target"))),
    }
}

/// Fills `{name}`. A text that is only one placeholder takes the value itself; a missing value drops its key.
fn fill(template: &Value, input: &Map<String, Value>) -> Option<Value> {
    Some(match template {
        Value::String(s) => match s.strip_prefix('{').and_then(|s| s.strip_suffix('}')).filter(|k| !k.contains('{')) {
            Some(key) => input.get(key)?.clone(),
            None => Value::String(interpolate(s, input, false)),
        },
        Value::Object(m) => Value::Object(m.iter().filter_map(|(k, v)| Some((k.clone(), fill(v, input)?))).collect()),
        v => v.clone(),
    })
}

fn interpolate(template: &str, input: &Map<String, Value>, encode: bool) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some((before, (key, after))) = rest.split_once('{').and_then(|(b, r)| Some((b, r.split_once('}')?))) {
        out.push_str(before);
        let v = input.get(key).map(text).unwrap_or_default();
        if encode {
            out.extend(utf8_percent_encode(&v, COMPONENT));
        } else {
            out.push_str(&v);
        }
        rest = after;
    }
    out + rest
}

// --- Reshaped answers ----------------------------------------------------------------------

/// Health data and notes about a child never leave the app through the public API
const CHILD_SENSITIVE: [&str; 3] = ["allergies", "careNotes", "notes"];

fn without_sensitive(mut child: Value) -> Value {
    if let Some(m) = child.as_object_mut() {
        for k in CHILD_SENSITIVE {
            m.shift_remove(k);
        }
    }
    child
}

/// Keeps the entries of a list for which `keep` is true
fn only(body: Value, keep: impl Fn(&Value) -> bool) -> Value {
    match body {
        Value::Array(a) => a.into_iter().filter(keep).collect(),
        v => v,
    }
}

fn each(body: Value, f: impl FnMut(Value) -> Value) -> Value {
    match body {
        Value::Array(a) => a.into_iter().map(f).collect(),
        v => v,
    }
}

fn output(name: &str, mut body: Value, input: &Map<String, Value>) -> Value {
    let given = |k: &str| input.get(k).filter(|v| !v.is_null());
    let same_status = |v: &Value| given("status").is_none_or(|s| v["status"] == *s);
    match name {
        "list_children" => children(body, input),
        "get_child" | "create_child" | "update_child" | "link_guardian" | "unlink_guardian" => without_sensitive(body),
        "list_my_children" => each(body, without_sensitive),
        "list_calendar" => match given("groupId") {
            Some(g) => only(body, |i| i["groupIds"].as_array().is_none_or(|ids| ids.is_empty() || ids.contains(g))),
            None => body,
        },
        "list_duty_slots" if given("onlyOpen") == Some(&json!("true")) => only(body, |s| {
            let taken = s["assignments"].as_array().map_or(0, |a| a.iter().filter(|a| a["status"] == "geplant").count());
            (taken as i64) < s["capacity"].as_i64().unwrap_or(0)
        }),
        "list_duty_accounts" => {
            let year = body["year"]["year"].take();
            each(body["accounts"].take(), |a| {
                let mut row = Map::from_iter([("kitaYear".to_string(), year.clone())]);
                row.extend(a.as_object().cloned().unwrap_or_default());
                Value::Object(row)
            })
        }
        "list_tasks" => {
            let help = given("helpWanted") == Some(&json!("true"));
            only(body, |t| same_status(t) && (!help || t["helpWanted"] == true))
        }
        "list_wiki_pages" => body["pages"].take(),
        "list_applications" | "list_members" => only(body, same_status),
        "get_staffing_forecast" => each(body["months"].take(), |m| forecast_row(&m)),
        _ => body,
    }
}

/// Flat list of children without health data; by default only those in care now or later
fn children(body: Value, input: &Map<String, Value>) -> Value {
    let today = dates::today().to_string();
    let former = input.get("includeFormer") == Some(&json!("true"));
    let kept = only(body, |c| {
        (former || c["endDate"].as_str().is_none_or(|e| e.is_empty() || e >= today.as_str()))
            && input.get("groupId").is_none_or(|g| c["group"]["id"] == *g)
    });
    each(kept, |c| {
        let guardians = c["guardians"].as_array().cloned().unwrap_or_default();
        let line = |g: &Value| {
            let relation = g["relation"].as_str().filter(|r| !r.is_empty()).map(|r| format!(" ({r})")).unwrap_or_default();
            format!("{}{relation} <{}>", text(&g["name"]), text(&g["email"]))
        };
        json!({
            "id": c["id"], "firstName": c["firstName"], "lastName": c["lastName"], "birthDate": c["birthDate"],
            "group": c["group"]["name"], "groupId": c["group"]["id"], "startDate": c["startDate"], "endDate": c["endDate"],
            "careHours": c["careHours"], "voucher": c["voucher"], "integrationStatus": c["integrationStatus"],
            "guardians": guardians.iter().map(line).collect::<Vec<_>>(),
            "guardianIds": guardians.iter().map(|g| &g["userId"]).collect::<Vec<_>>(),
        })
    })
}

/// One line per month, the groups as own columns
fn forecast_row(m: &Value) -> Value {
    let mut row = json!({
        "month": m["date"].as_str().and_then(|d| d.get(..7)),
        "children": m["children"]["total"], "planned": m["children"]["planned"],
        "needFte": m["need"]["totalFte"], "needHours": m["need"]["hours"],
        "staffFte": m["staff"]["fte"], "staffHours": m["staff"]["hours"], "diffFte": m["diffFte"],
        "absentFte": m["absence"]["fte"], "diffAfterAbsenceFte": m["absence"]["diffFte"],
        "leadershipNeedFte": m["leadership"]["needFte"], "leadershipStaffFte": m["leadership"]["staffFte"],
    });
    for g in m["groups"].as_array().into_iter().flatten() {
        for k in ["children", "capacity", "needFte", "staffFte"] {
            row[format!("{}: {k}", text(&g["name"]))] = g[k].clone();
        }
    }
    row
}

// --- Own code --------------------------------------------------------------------------------

async fn handle(op: &Operation, ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    let id = || input.get("id").map(text).unwrap_or_default();
    match op.name.as_str() {
        "get_me" => me(ctx).await,
        "get_attendance_stats" => attendance_stats(ctx, input).await,
        "get_attendance_month" => attendance_month(ctx, input).await,
        "get_work_time_month" => work_time_month(ctx, input).await,
        "update_event" => update_event(ctx, input).await,
        "update_announcement" => {
            save_announcement(ctx, get(ctx, format!("/announcements/{}", id()), Value::Null).await?, input, false).await
        }
        "publish_announcement" => {
            let a = get(ctx, format!("/announcements/{}", id()), Value::Null).await?;
            if !a["publishedAt"].is_null() {
                return Err(ApiError::conflict("Die Mitteilung ist bereits veröffentlicht"));
            }
            save_announcement(ctx, a, input, true).await
        }
        "update_wiki_page" => {
            if !input.contains_key("title") && !input.contains_key("body") {
                return Err(ApiError::bad_request("Bitte title oder body angeben"));
            }
            let p = get(ctx, format!("/wiki/{}", id()), Value::Null).await?;
            let pick = |k: &str| input.get(k).unwrap_or(&p[k]);
            let body = json!({ "title": pick("title"), "body": pick("body"), "baseVersion": input["baseVersion"], "summary": input.get("summary") });
            put(ctx, format!("/wiki/{}", id()), body).await
        }
        "upload_file" => upload(ctx, input).await,
        "download_file" => download(ctx, input.get("id").and_then(Value::as_i64).unwrap_or_default()).await.map(Value::Object),
        "download_document" => {
            let d = get(ctx, format!("/documents/{}", id()), Value::Null).await?;
            let versions = d["versions"].as_array().map(Vec::as_slice).unwrap_or_default();
            let found = match input.get("version") {
                Some(v) => versions.iter().find(|x| x["version"] == *v),
                None => versions.iter().max_by_key(|v| v["version"].as_i64()),
            };
            let v = found.ok_or_else(|| ApiError::not_found("Version nicht gefunden"))?;
            let mut out = Map::from_iter([("version".to_string(), v["version"].clone())]);
            out.extend(download(ctx, v["file"]["id"].as_i64().unwrap_or_default()).await?);
            Ok(Value::Object(out))
        }
        name => Err(ApiError::internal(format!("operation {name} has no code"))),
    }
}

async fn me(ctx: &Context<'_>) -> Result<Value, ApiError> {
    let off = settings::modules_off(ctx.db).await?;
    let u = ctx.user;
    Ok(json!({
        "kita": organisation::profile(ctx.db).await?["name"],
        "person": { "id": u.id, "name": u.name, "email": u.email, "roles": u.roles },
        "permissions": u.permissions,
        "modules": permissions::MODULES.iter().map(|m| m.0).filter(|m| !off.iter().any(|o| o == m)).collect::<Vec<_>>(),
    }))
}

fn date(input: &Map<String, Value>, k: &str) -> Result<jiff::civil::Date, ApiError> {
    input.get(k).and_then(Value::as_str).and_then(dates::parse).ok_or_else(|| ApiError::bad_request(format!("{k}: Datum fehlt")))
}

/// First and last day of `month` (`YYYY-MM`)
fn month(input: &Map<String, Value>) -> Result<(jiff::civil::Date, jiff::civil::Date), ApiError> {
    let m = input.get("month").and_then(Value::as_str).unwrap_or_default();
    let from = dates::parse(&format!("{m}-01")).ok_or_else(|| ApiError::bad_request("month: Monat im Format JJJJ-MM erwartet"))?;
    Ok((from, from.last_of_month()))
}

async fn attendance_stats(ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    let (from, to) = (date(input, "from")?, date(input, "to")?);
    if to < from || add_days(from, 92) < to {
        return Err(ApiError::bad_request("Zeitraum: Ende nach Beginn, höchstens 93 Tage"));
    }
    let mut c = ctx.db.acquire().await?;
    let mut out = Vec::new();
    for d in each_day(from, to).filter(|d| iso_weekday(*d) <= 5) {
        let l = attendance::day_list(&mut c, d, input.get("groupId").and_then(Value::as_i64)).await?;
        let mut row = Map::from_iter([("date".to_string(), json!(d.to_string())), ("closed".to_string(), json!(!l["closed"].is_null()))]);
        row.extend(l["summary"].as_object().cloned().unwrap_or_default());
        out.push(Value::Object(row));
    }
    Ok(Value::Array(out))
}

async fn attendance_month(ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    let (from, to) = month(input)?;
    let mut c = ctx.db.acquire().await?;
    let mut out = Vec::new();
    for d in each_day(from, to).filter(|d| iso_weekday(*d) <= 5) {
        let l = attendance::day_list(&mut c, d, input.get("groupId").and_then(Value::as_i64)).await?;
        if !l["closed"].is_null() {
            continue;
        }
        for k in l["children"].as_array().into_iter().flatten() {
            let kinds: Vec<&str> = k["reports"].as_array().into_iter().flatten().filter_map(|r| r["kind"].as_str()).collect();
            let s = &k["status"];
            out.push(json!({
                "date": d.to_string(), "childId": k["id"], "firstName": k["firstName"], "lastName": k["lastName"], "group": k["group"]["name"],
                "status": s["status"], "arrivedAt": s["arrivedAt"], "leftAt": s["leftAt"],
                "report": (!kinds.is_empty()).then(|| kinds.join(", ")),
            }));
        }
    }
    Ok(Value::Array(out))
}

async fn work_time_month(ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    let (from, to) = month(input)?;
    let query = json!({ "userId": input.get("userId"), "from": from.to_string(), "to": to.to_string() });
    let t = get(ctx, "/vacation/time".into(), query).await?;
    let entry = |e: &Value| {
        let note = e["note"].as_str().filter(|n| !n.is_empty()).map(|n| format!(" ({n})")).unwrap_or_default();
        format!("{}–{}{note}", text(&e["start"]), text(&e["end"]))
    };
    let day = |d: &Value| {
        let label = if d["absence"]["label"].is_null() { &d["absence"]["kind"] } else { &d["absence"]["label"] };
        let entries = t["entries"].as_array().into_iter().flatten().filter(|e| e["date"] == d["date"]);
        json!({
            "date": d["date"], "target": d["target"], "worked": d["worked"], "diff": d["diff"], "absence": label, "missing": d["missing"],
            "entries": entries.map(entry).collect::<Vec<_>>(),
        })
    };
    Ok(t["days"].as_array().into_iter().flatten().map(day).collect())
}

/// Only given fields change: read, fill in, write back as a whole
async fn update_event(ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    const KEYS: [&str; 13] = [
        "title",
        "startDate",
        "endDate",
        "allDay",
        "startTime",
        "endTime",
        "location",
        "description",
        "groupIds",
        "tags",
        "audience",
        "repeat",
        "repeatUntil",
    ];
    let path = format!("/events/{}", input.get("id").map(text).unwrap_or_default());
    let e = get(ctx, path.clone(), Value::Null).await?;
    let mut body = json!({ "isPrivate": e["isPrivate"], "participantIds": e["participantIds"] });
    for k in KEYS {
        let old = if k == "audience" && e[k].is_null() { json!([]) } else { e[k].clone() };
        body[k] = input.get(k).cloned().unwrap_or(old);
    }
    // a new start without a new end keeps the length
    if input.contains_key("startDate") && !input.contains_key("endDate") {
        let day = |k: &str| e[k].as_str().and_then(dates::parse);
        if let (Some(start), Some(end)) = (day("startDate"), day("endDate")) {
            body["endDate"] = json!(add_days(date(input, "startDate")?, (end - start).get_days()).to_string());
        }
    }
    put(ctx, path, body).await
}

async fn save_announcement(ctx: &Context<'_>, a: Value, input: &Map<String, Value>, publish: bool) -> Result<Value, ApiError> {
    let mut body = Map::new();
    for k in ["title", "body", "audience", "requiresAck", "pinned", "allowComments"] {
        let old = if k == "audience" && a[k].is_null() { json!([]) } else { a[k].clone() };
        body.insert(k.into(), input.get(k).cloned().unwrap_or(old));
    }
    if let Some(p) = input.get("poll") {
        body.insert("poll".into(), p.clone());
    }
    body.insert("publish".into(), json!(publish));
    put(ctx, format!("/announcements/{}", input.get("id").map(text).unwrap_or_default()), Value::Object(body)).await
}

// --- Files --------------------------------------------------------------------------------

/// Lenient Base64: also the alphabet for addresses, without padding, foreign characters skipped
fn decode_base64(s: &str) -> Vec<u8> {
    static LENIENT: LazyLock<GeneralPurpose> = LazyLock::new(|| {
        let config =
            GeneralPurposeConfig::new().with_decode_allow_trailing_bits(true).with_decode_padding_mode(DecodePaddingMode::Indifferent);
        GeneralPurpose::new(&alphabet::STANDARD, config)
    });
    let mut clean: Vec<u8> = s
        .bytes()
        .take_while(|b| *b != b'=')
        .filter_map(|b| match b {
            b'-' => Some(b'+'),
            b'_' => Some(b'/'),
            b if b.is_ascii_alphanumeric() || b == b'+' || b == b'/' => Some(b),
            _ => None,
        })
        .collect();
    if clean.len() % 4 == 1 {
        clean.pop();
    }
    LENIENT.decode(clean).unwrap_or_default()
}

async fn upload(ctx: &Context<'_>, input: &Map<String, Value>) -> Result<Value, ApiError> {
    // stores the file itself, without a call that would pass the gate
    crate::subscription::writable(ctx.state)?;
    let given = |k: &str| input.get(k).and_then(Value::as_str);
    let bytes = match given("text") {
        Some(t) => t.as_bytes().to_vec(),
        None => decode_base64(given("contentBase64").unwrap_or_default()),
    };
    let body = futures_util::stream::iter([Ok::<_, std::convert::Infallible>(bytes::Bytes::from(bytes))]);
    let kind = given("contentType").unwrap_or_default().to_lowercase();
    let encrypt = input.get("sensitive") == Some(&json!(true));
    let f = files::store_upload(ctx.state, ctx.db, body, given("name").unwrap_or_default(), &kind, Some(ctx.user), encrypt).await?;
    Ok(json!({ "id": f.id, "name": f.name, "contentType": f.content_type, "size": f.size }))
}

/// A file the person may see, with the rules of the app. Confidential (encrypted) files – documents about children
/// and people – stay in the app, so that they do not end up at an AI provider (ADR 24).
async fn download(ctx: &Context<'_>, id: i64) -> Result<Map<String, Value>, ApiError> {
    let missing = || ApiError::not_found("Datei nicht gefunden");
    let f = files::load(ctx.db, id).await?.ok_or_else(missing)?;
    if !files::can_read(ctx.state, ctx.db, &f, Some(ctx.user)).await? {
        return Err(missing());
    }
    if f.encrypted {
        return Err(ApiError::forbidden("Vertrauliche Datei (z. B. Dokument zu einem Kind oder einer Person) – Inhalt nur in der App"));
    }
    if f.size > MAX_DOWNLOAD_BYTES {
        let mb = MAX_DOWNLOAD_BYTES / 1024 / 1024;
        return Err(ApiError::new(413, format!("Datei zu groß für die API (höchstens {mb} MB) – bitte in der App herunterladen")));
    }
    let bytes = files::read_bytes(&ctx.state.files, &f).await?;
    let mut out = Map::from_iter([
        ("id".to_string(), json!(f.id)),
        ("name".to_string(), json!(f.name)),
        ("contentType".to_string(), json!(f.content_type)),
        ("size".to_string(), json!(f.size)),
    ]);
    if matches!(f.content_type.as_str(), "text/plain" | "text/csv") {
        let text = String::from_utf8_lossy(&bytes);
        out.insert("text".into(), json!(text.strip_prefix('\u{feff}').unwrap_or(&text)));
    } else {
        out.insert("contentBase64".into(), json!(STANDARD.encode(&bytes)));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;

    use super::super::catalog::{CATALOG, by_name};
    use super::*;

    /// the arms of `output`
    const OUTPUTS: &[&str] = &[
        "list_children",
        "get_child",
        "create_child",
        "update_child",
        "link_guardian",
        "unlink_guardian",
        "list_my_children",
        "list_calendar",
        "list_duty_slots",
        "list_duty_accounts",
        "list_tasks",
        "list_wiki_pages",
        "list_applications",
        "list_members",
        "get_staffing_forecast",
    ];

    /// the arms of `handle`
    const HANDLERS: &[&str] = &[
        "get_me",
        "get_attendance_stats",
        "get_attendance_month",
        "get_work_time_month",
        "update_event",
        "update_announcement",
        "publish_announcement",
        "update_wiki_page",
        "upload_file",
        "download_file",
        "download_document",
    ];

    #[derive(Deserialize)]
    struct Sample {
        name: String,
        raw: Value,
        input: Option<Map<String, Value>>,
        target: Option<Target>,
    }

    /// Input and internal call of every operation, against `operations_vectors.json`
    #[test]
    fn inputs_and_calls_match_the_vectors() {
        let vectors: Value = serde_json::from_str(include_str!("operations_vectors.json")).unwrap();
        let samples: Vec<Sample> = serde_json::from_value(vectors["samples"].clone()).unwrap();
        assert!(samples.len() >= 2 * CATALOG.operations.len());
        for s in samples {
            let op = by_name(&s.name).unwrap();
            let got = input::parse(op, &s.raw).ok();
            assert_eq!(got, s.input, "{}: {}", s.name, s.raw);
            if let (Some(input), Some(want)) = (got, s.target) {
                assert_eq!(target(op, &input).unwrap(), want, "{}", s.name);
            }
        }
    }

    #[test]
    fn own_code_for_exactly_the_marked_operations() {
        let marked = |f: fn(&Operation) -> bool| {
            let mut v: Vec<&str> = CATALOG.operations.iter().filter(|o| f(o)).map(|o| o.name.as_str()).collect();
            v.sort_unstable();
            v
        };
        let sorted = |v: &[&'static str]| {
            let mut v = v.to_vec();
            v.sort_unstable();
            v
        };
        assert_eq!(marked(|o| o.handler), sorted(HANDLERS));
        assert_eq!(marked(|o| o.output), sorted(OUTPUTS));
        for op in &CATALOG.operations {
            assert!(op.permissions.iter().flatten().all(|p| permissions::is_known(p)), "{}", op.name);
            assert!(op.module.iter().all(|m| permissions::MODULES.iter().any(|k| k.0 == m)), "{}", op.name);
        }
    }

    #[test]
    fn health_data_stay_in_the_app() {
        let child = json!({ "id": 1, "firstName": "A", "allergies": "Nüsse", "careNotes": "x", "notes": "y", "group": null });
        for op in ["get_child", "create_child", "update_child", "link_guardian", "unlink_guardian"] {
            assert_eq!(output(op, child.clone(), &Map::new()), json!({ "id": 1, "firstName": "A", "group": null }));
        }
        for op in ["list_my_children", "list_children"] {
            let text = output(op, json!([child]), &Map::new()).to_string();
            assert!(!text.contains("Nüsse") && !text.contains("careNotes") && !text.contains("notes"), "{text}");
        }
    }

    #[test]
    fn base64_with_line_breaks_and_url_alphabet() {
        assert_eq!(decode_base64("aGFsbG8="), b"hallo");
        assert_eq!(decode_base64("aGFs\nbG8"), b"hallo");
        assert_eq!(decode_base64("-_-_"), [0xfb, 0xff, 0xbf]);
        assert_eq!(decode_base64("aGFsbG8=aGFs"), b"hallo");
        assert_eq!(decode_base64("a"), b"");
    }

    #[test]
    fn numbers_like_javascript() {
        assert_eq!(whole_numbers(json!({ "a": [8.0, 7.5, -1.0], "b": 3 })).to_string(), r#"{"a":[8,7.5,-1],"b":3}"#);
    }
}
