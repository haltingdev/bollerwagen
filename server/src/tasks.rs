//! `/api/tasks` and `/api/projects`: board with fixed columns, assignees, help wanted, purchases, credit for help.
//! Creating: everyone with `tasks.create`; editing: creator, assignees, `tasks.manage`; approving purchases:
//! `purchases.approve`; crediting help: `duties.manage`.
//!
//! Who sees a task: creator and assignees always, else its audience, without one the audience of its project, else
//! everyone signed in. `tasks.manage` does not get around audiences ("board only"). Every change loads, checks and
//! writes within one write transaction; messages go out after the commit.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::audiences::{self, Principals, Rule, principals_of};
use crate::auth::{SessionUser, require_user, users_who_can};
use crate::calendar::{Item, Ref};
use crate::dates::{add_days, german, today};
use crate::duties::{self, Correction, NewCorrection, hours, member_ids};
use crate::families::{family, family_ids_of_user, set_columns};
use crate::leave_days::number;
use crate::notifications::{NotifyInput, notify, remind_once};
use crate::numbers::euro;
use crate::search::{Doc, Hit};
use crate::subjects::Resolved;
use crate::vacation::{IMMEDIATE, db_date, id_list};
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::webhooks::{Summary, emit_event};
use crate::{ApiError, AppState, audit, iso_now, organisation, subjects};

type Body = Result<Json<Value>, JsonRejection>;
type Answer = Result<Json<Value>, ApiError>;
type Values = Vec<(&'static str, Value)>;

const STATUS: [&str; 3] = ["offen", "in_arbeit", "erledigt"];
const PRIORITY: [&str; 3] = ["niedrig", "normal", "hoch"];
const CATEGORIES: [&str; 6] = ["reparatur", "anschaffung", "organisation", "garten", "putzen", "sonstiges"];
const PROJECT_STATUS: [&str; 3] = ["aktiv", "abgeschlossen", "archiviert"];
const DONE: &str = "erledigt";

fn category_label(key: &str) -> &'static str {
    match key {
        "reparatur" => "Reparatur",
        "anschaffung" => "Anschaffung",
        "organisation" => "Organisation",
        "garten" => "Garten",
        "putzen" => "Putzen",
        _ => "Sonstiges",
    }
}

fn error(status: u16, text: &str) -> ApiError {
    ApiError::new(status, text)
}

/// Who asks, with what decides which audiences fit
struct Viewer {
    me: SessionUser,
    principals: Principals,
}

impl Viewer {
    async fn load(db: &SqlitePool, me: &SessionUser) -> Result<Self, sqlx::Error> {
        Ok(Self { principals: principals_of(db, me.id, &me.roles).await?, me: me.clone() })
    }

    fn takes_part(&self) -> bool {
        self.me.can("tasks.create") || self.me.can("tasks.manage")
    }

    fn manages(&self) -> bool {
        self.me.can("tasks.manage")
    }

    fn actor(&self) -> Option<(i64, &str)> {
        Some((self.me.id, &self.me.name))
    }
}

/// `permission`: needed on top of taking part in tasks at all
async fn start(state: &AppState, headers: &HeaderMap, permission: Option<&str>) -> Result<(SqlitePool, Viewer), ApiError> {
    let db = state.db().await;
    let me = require_user(state, &db, headers).await?;
    let v = Viewer::load(&db, &me).await?;
    if !v.takes_part() || permission.is_some_and(|p| !me.can(p)) {
        return Err(error(403, "Keine Berechtigung"));
    }
    Ok((db, v))
}

// --- Loading ------------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Task {
    id: i64,
    subject_id: Option<i64>,
    project_id: Option<i64>,
    title: String,
    description: Option<String>,
    category: String,
    priority: String,
    status: String,
    /// within the column
    sort_order: f64,
    due_date: Option<String>,
    group_id: Option<i64>,
    room: Option<String>,
    help_wanted: bool,
    /// `None`: like the project, without one everyone signed in
    audience_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
    completed_at: Option<String>,
    completed_by: Option<i64>,
    project_title: Option<String>,
    project_audience_id: Option<i64>,
    group_name: Option<String>,
    group_color: Option<String>,
    creator_name: Option<String>,
    #[sqlx(skip)]
    assignees: Vec<Assignee>,
    #[sqlx(skip)]
    purchase: Option<Purchase>,
    /// its own or the one of the project
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

#[derive(sqlx::FromRow)]
struct Assignee {
    task_id: i64,
    id: i64,
    name: String,
    assigned_by: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct Purchase {
    task_id: i64,
    estimated_cost: Option<f64>,
    actual_cost: Option<f64>,
    approval: String,
    approval_note: Option<String>,
    approved_by: Option<i64>,
    approved_at: Option<String>,
    purchase_status: String,
    link: Option<String>,
}

fn rules_json(rules: Option<&Vec<Rule>>) -> Value {
    json!(rules.map(|r| r.iter().map(Rule::to_json).collect::<Vec<_>>()))
}

impl Task {
    fn assigned(&self, user_id: i64) -> bool {
        self.assignees.iter().any(|a| a.id == user_id)
    }

    fn involves(&self, user_id: i64) -> bool {
        self.created_by == Some(user_id) || self.assigned(user_id)
    }

    fn visible_to(&self, v: &Viewer) -> bool {
        self.involves(v.me.id) || (v.takes_part() && audiences::matches(self.audience.as_deref(), &v.principals))
    }

    fn editable_by(&self, v: &Viewer) -> bool {
        v.manages() || self.involves(v.me.id)
    }

    fn link(&self) -> String {
        format!("/aufgaben?aufgabe={}", self.id)
    }

    /// Creator and assignees without this person
    fn others(&self, user_id: i64) -> Vec<i64> {
        self.created_by.into_iter().chain(self.assignees.iter().map(|a| a.id)).filter(|u| *u != user_id).collect()
    }

    fn message(&self, user_ids: Vec<i64>, kind: &str, title: String, body: Option<String>) -> NotifyInput {
        NotifyInput {
            user_ids,
            category: "aufgaben".into(),
            kind: kind.into(),
            title,
            body,
            link: Some(self.link()),
            subject_id: self.subject_id,
            ..Default::default()
        }
    }

    fn summary(&self) -> Summary {
        Summary { title: Some(self.title.clone()), date: self.due_date.clone(), path: Some("/aufgaben".into()), ..Default::default() }
    }

    /// What the log compares
    fn logged(&self) -> Map<String, Value> {
        let v = json!({
            "title": self.title, "status": self.status, "priority": self.priority, "category": self.category,
            "dueDate": self.due_date, "projectId": self.project_id, "helpWanted": self.help_wanted,
        });
        v.as_object().cloned().unwrap_or_default()
    }

    fn to_json(&self, v: &Viewer) -> Value {
        let assignees: Vec<Value> =
            self.assignees.iter().map(|a| json!({ "id": a.id, "name": a.name, "self": a.assigned_by == Some(a.id) })).collect();
        let purchase = self.purchase.as_ref().map(|p| {
            json!({
                "taskId": p.task_id, "estimatedCost": p.estimated_cost.map(number), "actualCost": p.actual_cost.map(number),
                "approval": p.approval, "approvalNote": p.approval_note, "approvedBy": p.approved_by, "approvedAt": p.approved_at,
                "purchaseStatus": p.purchase_status, "link": p.link,
            })
        });
        json!({
            "id": self.id, "subjectId": self.subject_id, "projectId": self.project_id, "title": self.title,
            "description": self.description, "category": self.category, "priority": self.priority, "status": self.status,
            "sortOrder": number(self.sort_order), "dueDate": self.due_date, "groupId": self.group_id, "room": self.room,
            "helpWanted": self.help_wanted, "audienceId": self.audience_id, "createdBy": self.created_by,
            "createdAt": self.created_at, "completedAt": self.completed_at, "completedBy": self.completed_by,
            "assignees": assignees,
            "project": self.project_id.map(|id| json!({ "id": id, "title": self.project_title })),
            "group": self.group_id.map(|id| json!({ "id": id, "name": self.group_name, "color": self.group_color })),
            "purchase": purchase, "audience": rules_json(self.audience.as_ref()),
            "audienceFromProject": self.audience_id.is_none() && self.project_audience_id.is_some(),
            "createdByName": self.creator_name, "canEdit": self.editable_by(v),
            "overdue": self.status != DONE && self.due_date.as_ref().is_some_and(|d| *d < today().to_string()),
        })
    }
}

/// Tasks by column and place in it, whoever may see them; `None` = all
async fn load(c: &mut SqliteConnection, ids: Option<&[i64]>) -> Result<Vec<Task>, sqlx::Error> {
    let mut rows: Vec<Task> = sqlx::query_as(
        "SELECT t.*, p.title AS project_title, p.audience_id AS project_audience_id, g.name AS group_name, g.color AS group_color,
           u.name AS creator_name
         FROM tasks t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN groups g ON g.id = t.group_id
           LEFT JOIN users u ON u.id = t.created_by
         WHERE ?1 IS NULL OR t.id IN (SELECT value FROM json_each(?1)) ORDER BY t.status, t.sort_order, t.id",
    )
    .bind(ids.map(id_list))
    .fetch_all(&mut *c)
    .await?;
    let list = id_list(&rows.iter().map(|t| t.id).collect::<Vec<_>>());
    let assignees: Vec<Assignee> = sqlx::query_as(
        "SELECT a.task_id, u.id, u.name, a.assigned_by FROM task_assignees a JOIN users u ON u.id = a.user_id
         WHERE a.task_id IN (SELECT value FROM json_each(?)) ORDER BY u.name",
    )
    .bind(&list)
    .fetch_all(&mut *c)
    .await?;
    let purchases: Vec<Purchase> = sqlx::query_as("SELECT * FROM task_purchases WHERE task_id IN (SELECT value FROM json_each(?))")
        .bind(&list)
        .fetch_all(&mut *c)
        .await?;
    let audience = |t: &Task| t.audience_id.or(t.project_audience_id);
    let rules = audiences::rules_of_all(c, rows.iter().filter_map(audience).collect()).await?;
    let at: HashMap<i64, usize> = rows.iter().enumerate().map(|(i, t)| (t.id, i)).collect();
    for a in assignees {
        rows[at[&a.task_id]].assignees.push(a);
    }
    for p in purchases {
        let i = at[&p.task_id];
        rows[i].purchase = Some(p);
    }
    for t in &mut rows {
        t.audience = audience(t).map(|a| rules.get(&a).cloned().unwrap_or_default());
    }
    Ok(rows)
}

async fn visible(c: &mut SqliteConnection, v: &Viewer) -> Result<Vec<Task>, sqlx::Error> {
    let mut rows = load(c, None).await?;
    rows.retain(|t| t.visible_to(v));
    Ok(rows)
}

/// A task after it was saved: also when the change made it invisible to this person
async fn saved(c: &mut SqliteConnection, id: i64) -> Result<Task, ApiError> {
    load(c, Some(&[id])).await?.pop().ok_or_else(|| error(404, "Aufgabe nicht gefunden"))
}

async fn require_task(c: &mut SqliteConnection, v: &Viewer, id: i64) -> Result<Task, ApiError> {
    let t = saved(c, id).await?;
    if t.visible_to(v) { Ok(t) } else { Err(error(404, "Aufgabe nicht gefunden")) }
}

async fn require_editable(c: &mut SqliteConnection, v: &Viewer, id: i64) -> Result<Task, ApiError> {
    let t = require_task(c, v, id).await?;
    if t.editable_by(v) {
        Ok(t)
    } else {
        Err(error(403, "Nur Ersteller, Zuständige sowie Leitung/Vorstand können die Aufgabe bearbeiten"))
    }
}

#[derive(sqlx::FromRow)]
struct Project {
    id: i64,
    subject_id: Option<i64>,
    title: String,
    description: Option<String>,
    status: String,
    audience_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

impl Project {
    fn visible_to(&self, v: &Viewer) -> bool {
        self.created_by == Some(v.me.id) || (v.takes_part() && audiences::matches(self.audience.as_deref(), &v.principals))
    }

    fn editable_by(&self, v: &Viewer) -> bool {
        v.manages() || self.created_by == Some(v.me.id)
    }

    /// Progress counts only the tasks this person sees: (all, done, open with help wanted)
    fn progress(&self, tasks: &[Task]) -> (usize, usize, usize) {
        let mine: Vec<&Task> = tasks.iter().filter(|t| t.project_id == Some(self.id)).collect();
        let done = mine.iter().filter(|t| t.status == DONE).count();
        (mine.len(), done, mine.iter().filter(|t| t.help_wanted && t.status != DONE).count())
    }

    fn to_json(&self, v: &Viewer, tasks: &[Task]) -> Value {
        let (total, done, help_wanted) = self.progress(tasks);
        json!({
            "id": self.id, "subjectId": self.subject_id, "title": self.title, "description": self.description, "status": self.status,
            "audienceId": self.audience_id, "createdBy": self.created_by, "createdAt": self.created_at,
            "audience": rules_json(self.audience.as_ref()), "total": total, "done": done, "helpWanted": help_wanted,
            "canEdit": self.editable_by(v),
        })
    }
}

async fn load_projects(c: &mut SqliteConnection, id: Option<i64>) -> Result<Vec<Project>, sqlx::Error> {
    let mut rows: Vec<Project> =
        sqlx::query_as("SELECT * FROM projects WHERE ?1 IS NULL OR id = ?1 ORDER BY status, title").bind(id).fetch_all(&mut *c).await?;
    let rules = audiences::rules_of_all(c, rows.iter().filter_map(|p| p.audience_id).collect()).await?;
    for p in &mut rows {
        p.audience = p.audience_id.map(|a| rules.get(&a).cloned().unwrap_or_default());
    }
    Ok(rows)
}

async fn require_project(c: &mut SqliteConnection, v: &Viewer, id: i64) -> Result<Project, ApiError> {
    let found = load_projects(c, Some(id)).await?.pop().filter(|p| p.visible_to(v));
    found.ok_or_else(|| error(404, "Projekt nicht gefunden"))
}

async fn require_editable_project(c: &mut SqliteConnection, v: &Viewer, id: i64) -> Result<Project, ApiError> {
    let p = require_project(c, v, id).await?;
    if p.editable_by(v) { Ok(p) } else { Err(error(403, "Keine Berechtigung")) }
}

/// A project after it was saved, like `saved`
async fn project_json(c: &mut SqliteConnection, v: &Viewer, id: i64) -> Result<Value, ApiError> {
    let p = load_projects(c, Some(id)).await?.pop().ok_or_else(|| error(404, "Projekt nicht gefunden"))?;
    Ok(p.to_json(v, &visible(c, v).await?))
}

// --- Calendar, comments, search, reminders ----------------------------------------------------------------

/// Calendar: one's own open tasks with a due date
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    let rows = load(&mut *db.acquire().await?, None).await?;
    let mut out = Vec::new();
    for t in rows.into_iter().filter(|t| t.status != DONE && t.assigned(user.id)) {
        let Some(due) = t.due_date.filter(|d| d.as_str() >= from && d.as_str() <= to) else { continue };
        out.push(Item {
            id: format!("task:{}", t.id),
            kind: "aufgabe",
            title: t.title,
            start_date: due.clone(),
            end_date: due,
            all_day: true,
            location: Some(t.room),
            group_ids: t.group_id.into_iter().collect(),
            tags: vec![category_label(&t.category).into()],
            status: (t.status == "in_arbeit").then(|| "in Arbeit".into()),
            source: Some(Ref { kind: "task", id: t.id }),
            ..Default::default()
        });
    }
    Ok(out)
}

/// Subject type `task`: comments, watching and attachments
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let v = Viewer::load(db, user).await?;
    let mut c = db.acquire().await?;
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM tasks WHERE subject_id = ?").bind(subject_id).fetch_optional(&mut *c).await?;
    let Some(id) = id else { return Ok(None) };
    let t = load(&mut c, Some(&[id])).await?.pop().filter(|t| t.visible_to(&v));
    Ok(t.map(|t| Resolved { link: t.link(), title: t.title, can_comment: true }))
}

/// Reminder on the day before a task is due, to the assignees or, without any, the creator. Returns how many were sent.
pub async fn send_reminders(state: &AppState, db: &SqlitePool, now: Date) -> Result<i64, ApiError> {
    let tomorrow = add_days(now, 1).to_string();
    let mut rows = load(&mut *db.acquire().await?, None).await?;
    rows.sort_by_key(|t| t.id);
    let mut sent = 0;
    for t in rows.iter().filter(|t| t.status != DONE && t.due_date.as_ref() == Some(&tomorrow)) {
        let Some(subject) = t.subject_id else { continue };
        let mut people: Vec<i64> = t.assignees.iter().map(|a| a.id).collect();
        if people.is_empty() {
            people.extend(t.created_by);
        }
        people.sort_unstable();
        for user_id in people {
            let n = t.message(vec![], "task.reminder", format!("Morgen fällig: {}", t.title), None);
            sent += i64::from(remind_once(state, db, (subject, user_id, "task.due", &tomorrow), n).await?);
        }
    }
    Ok(sent)
}

/// Search index of tasks: title, description, project
pub async fn task_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT t.id, t.title, t.description, p.title FROM tasks t LEFT JOIN projects p ON p.id = t.project_id")
            .fetch_all(db)
            .await?;
    Ok(rows.into_iter().map(|(id, title, description, project)| Doc { id, title, text: vec![description, project] }).collect())
}

/// Search index of projects: title and description
pub async fn project_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, Option<String>)> = sqlx::query_as("SELECT id, title, description FROM projects").fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, title, description)| Doc { id, title, text: vec![description] }).collect())
}

/// Search: tasks this person sees
pub async fn task_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    let v = Viewer::load(db, me).await?;
    if !v.takes_part() || ids.is_empty() {
        return Ok(vec![]);
    }
    let ids: Vec<i64> = ids.iter().copied().collect();
    let mut out = Vec::new();
    for t in load(&mut *db.acquire().await?, Some(&ids)).await?.into_iter().filter(|t| t.visible_to(&v)) {
        let status = if t.status == "in_arbeit" { "in Arbeit" } else { t.status.as_str() };
        let due = t.due_date.as_deref().map(|d| db_date(d).map(|d| format!("fällig {}", german(d)))).transpose()?;
        let parts = [Some(status.to_string()), t.project_title.clone(), due];
        let subtitle = Some(parts.into_iter().flatten().collect::<Vec<_>>().join(" · "));
        out.push(Hit { id: t.id, subtitle, link: t.link(), title: t.title });
    }
    Ok(out)
}

/// Search: projects this person sees
pub async fn project_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    let v = Viewer::load(db, me).await?;
    if !v.takes_part() || ids.is_empty() {
        return Ok(vec![]);
    }
    let mut c = db.acquire().await?;
    let tasks = visible(&mut c, &v).await?;
    let found = load_projects(&mut c, None).await?.into_iter().filter(|p| ids.contains(&p.id) && p.visible_to(&v));
    Ok(found
        .map(|p| {
            let (total, done, _) = p.progress(&tasks);
            let subtitle = Some(format!("{done}/{total} Aufgaben erledigt"));
            Hit { id: p.id, subtitle, link: format!("/aufgaben?projekt={}", p.id), title: p.title }
        })
        .collect())
}

// --- Tasks --------------------------------------------------------------------------------------------------

/// GET /api/tasks
pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let rows = visible(&mut *db.acquire().await?, &v).await?;
    Ok(Json(json!(rows.iter().map(|t| t.to_json(&v)).collect::<Vec<_>>())))
}

/// GET /api/tasks/people: whom tasks can be given to
pub async fn people(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, _) = start(&state, &headers, Some("tasks.manage")).await?;
    let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM users WHERE active = 1 ORDER BY name").fetch_all(&db).await?;
    Ok(Json(rows.into_iter().map(|(id, name)| json!({ "id": id, "name": name })).collect()))
}

/// GET /api/tasks/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let t = require_task(&mut *db.acquire().await?, &v, path_int("id", &id)?).await?;
    Ok(Json(t.to_json(&v)))
}

/// Columns of a task from the input, only what is given
fn task_values(o: &Obj) -> Result<Values, ApiError> {
    let mut out: Values = Vec::new();
    out.extend(o.opt_text_required("title", 1, 200, "Titel fehlt")?.map(|t| ("title", json!(t))));
    out.extend(o.opt_text("description", 5000)?.map(|d| ("description", json!(empty_to_null(d)))));
    out.extend(o.opt_enum("category", &CATEGORIES, false)?.map(|c| ("category", json!(c))));
    out.extend(o.opt_enum("priority", &PRIORITY, false)?.map(|p| ("priority", json!(p))));
    out.extend(o.opt_nullable_date("dueDate")?.map(|d| ("due_date", json!(d.map(|d| d.to_string())))));
    out.extend(opt_ref(o, "groupId")?.map(|g| ("group_id", json!(g))));
    out.extend(o.opt_text("room", 100)?.map(|r| ("room", json!(empty_to_null(r)))));
    out.extend(o.opt_bool("helpWanted")?.map(|h| ("help_wanted", json!(h))));
    out.extend(opt_ref(o, "projectId")?.map(|p| ("project_id", json!(p))));
    Ok(out)
}

/// `null` allowed: Some(None)
fn opt_ref(o: &Obj, k: &str) -> Result<Option<Option<i64>>, ApiError> {
    if o.get(k).is_some_and(Value::is_null) { Ok(Some(None)) } else { Ok(o.opt_id(k)?.map(Some)) }
}

/// Group and project have to exist, the project also has to be visible
async fn check_refs(c: &mut SqliteConnection, v: &Viewer, o: &Obj<'_>) -> Result<(), ApiError> {
    if let Some(g) = opt_ref(o, "groupId")?.flatten() {
        organisation::require_active_group(c, g).await?;
    }
    if let Some(p) = opt_ref(o, "projectId")?.flatten() {
        require_project(c, v, p).await?;
    }
    Ok(())
}

struct PurchaseInput {
    estimated_cost: Option<Option<f64>>,
    actual_cost: Option<Option<f64>>,
    status: Option<String>,
    link: Option<Option<String>>,
}

impl PurchaseInput {
    fn parse(o: &Obj) -> Result<Self, ApiError> {
        let cost = |k: &str| {
            if o.get(k).is_some_and(Value::is_null) { Ok(Some(None)) } else { o.opt_num(k, 0.0, 1_000_000.0).map(|n| n.map(Some)) }
        };
        Ok(Self {
            estimated_cost: cost("estimatedCost")?,
            actual_cost: cost("actualCost")?,
            status: o.opt_enum("purchaseStatus", &["offen", "bestellt", "gekauft"], false)?.flatten(),
            link: o.opt_text("link", 500)?.map(empty_to_null),
        })
    }

    /// What is not given stays as it was. Returns whether an approval was taken back: it was given for an estimate, so
    /// a higher or missing one needs a new decision.
    async fn save(self, c: &mut SqliteConnection, task_id: i64, old: Option<&Purchase>) -> Result<bool, sqlx::Error> {
        let estimated = self.estimated_cost.unwrap_or_else(|| old.and_then(|p| p.estimated_cost));
        let approved = old.filter(|p| p.approval == "freigegeben");
        let reopened = approved.is_some_and(|p| match (p.estimated_cost, estimated) {
            (Some(before), Some(now)) => now > before,
            (Some(_), None) => true,
            (None, now) => now.is_some(),
        });
        sqlx::query(
            "INSERT INTO task_purchases (task_id, estimated_cost, actual_cost, purchase_status, link) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (task_id) DO UPDATE SET estimated_cost = excluded.estimated_cost, actual_cost = excluded.actual_cost,
               purchase_status = excluded.purchase_status, link = excluded.link",
        )
        .bind(task_id)
        .bind(estimated)
        .bind(self.actual_cost.unwrap_or_else(|| old.and_then(|p| p.actual_cost)))
        .bind(self.status.or_else(|| old.map(|p| p.purchase_status.clone())).unwrap_or_else(|| "offen".into()))
        .bind(self.link.unwrap_or_else(|| old.and_then(|p| p.link.clone())))
        .execute(&mut *c)
        .await?;
        if reopened {
            sqlx::query("UPDATE task_purchases SET approval = 'offen', approved_by = NULL, approved_at = NULL WHERE task_id = ?")
                .bind(task_id)
                .execute(c)
                .await?;
        }
        Ok(reopened)
    }
}

async fn notify_purchase(state: &AppState, db: &SqlitePool, v: &Viewer, t: &Task) -> Result<(), ApiError> {
    // only those who can open the task: the message names it, and deciding needs to see it
    let mut approvers = Vec::new();
    for id in users_who_can(db, "purchases.approve").await? {
        if id == v.me.id {
            continue;
        }
        let Some(user) = crate::auth::load_user(db, id).await? else { continue };
        if t.visible_to(&Viewer::load(db, &user).await?) {
            approvers.push(id);
        }
    }
    let cost = t.purchase.as_ref().and_then(|p| p.estimated_cost);
    let body = cost.map(|n| format!("geschätzt {} · ", euro(n))).unwrap_or_default() + &format!("von {}", v.me.name);
    let title = format!("Anschaffung zur Freigabe: {}", t.title);
    notify(state, db, &t.message(approvers, "purchase.requested", title, Some(body))).await
}

/// New cards go to the end of the column
async fn next_sort_order(c: &mut SqliteConnection, status: &str) -> Result<f64, sqlx::Error> {
    sqlx::query_scalar("SELECT coalesce(max(sort_order), 0.0) + 1 FROM tasks WHERE status = ?").bind(status).fetch_one(c).await
}

/// Without duplicates; 400 when someone does not exist or is deactivated
async fn active_people(c: &mut SqliteConnection, ids: Vec<i64>) -> Result<Vec<i64>, ApiError> {
    let mut wanted: Vec<i64> = Vec::new();
    for id in ids {
        if !wanted.contains(&id) {
            wanted.push(id);
        }
    }
    let found: i64 = sqlx::query_scalar("SELECT count(*) FROM users WHERE active = 1 AND id IN (SELECT value FROM json_each(?))")
        .bind(id_list(&wanted))
        .fetch_one(c)
        .await?;
    if found == wanted.len() as i64 { Ok(wanted) } else { Err(error(400, "Unbekannte Person")) }
}

async fn set_assignees(c: &mut SqliteConnection, v: &Viewer, task_id: i64, wanted: &[i64]) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM task_assignees WHERE task_id = ?").bind(task_id).execute(&mut *c).await?;
    for u in wanted {
        sqlx::query("INSERT INTO task_assignees (task_id, user_id, assigned_by) VALUES (?, ?, ?)")
            .bind(task_id)
            .bind(u)
            .bind(v.me.id)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// Assignees watch the task; whoever is new gets a message
async fn after_assigning(state: &AppState, db: &SqlitePool, v: &Viewer, t: &Task, wanted: &[i64], before: &[i64]) -> Result<(), ApiError> {
    if let Some(s) = t.subject_id {
        subjects::watch(db, s, wanted, "beteiligt").await?;
    }
    let added = wanted.iter().copied().filter(|u| !before.contains(u) && *u != v.me.id).collect();
    let title = format!("{} hat dir eine Aufgabe gegeben: {}", v.me.name, t.title);
    let due = t.due_date.as_deref().map(db_date).transpose()?;
    let body = due.map(|d| format!("{} (fällig {})", t.title, german(d)));
    notify(state, db, &t.message(added, "task.assigned", title, body)).await
}

/// POST /api/tasks
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, v) = start(&state, &headers, None).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    o.text("title", 1, 200, "Titel fehlt")?;
    let mut values = task_values(&o)?;
    let audience = audiences::parse("audience", o.get("audience"))?;
    let people = o.int_array("assigneeIds", 20)?;
    let purchase = match o.get("purchase") {
        Some(Value::Object(p)) => Some(PurchaseInput::parse(&Obj(p))?),
        None | Some(Value::Null) if m.get("category") == Some(&json!("anschaffung")) => Some(PurchaseInput::parse(&Obj(&Map::new()))?),
        None | Some(Value::Null) => None,
        Some(_) => return Err(invalid("purchase", "Objekt erwartet")),
    };
    let mut tx = db.begin_with(IMMEDIATE).await?;
    check_refs(&mut tx, &v, &o).await?;
    // only the management gives tasks to others
    if !v.manages() && people.iter().any(|u| *u != v.me.id) {
        return Err(error(403, "Aufgaben verteilen Leitung und Vorstand"));
    }
    let people = active_people(&mut tx, people).await?;
    values.push(("audience_id", json!(audiences::save_audience(&mut tx, None, &audience).await?)));
    values.push(("sort_order", json!(next_sort_order(&mut tx, "offen").await?)));
    let subject = subjects::create(&mut *tx, "task").await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO tasks (subject_id, title, created_by) VALUES (?, '', ?) RETURNING id")
        .bind(subject)
        .bind(v.me.id)
        .fetch_one(&mut *tx)
        .await?;
    set_columns(&mut tx, "tasks", id, values).await?;
    set_assignees(&mut tx, &v, id, &people).await?;
    if let Some(p) = purchase {
        p.save(&mut tx, id, None).await?;
    }
    let t = saved(&mut tx, id).await?;
    let summary = format!("Aufgabe angelegt: {}", t.title);
    log(&mut tx, &v, "task.created", &t, &summary, None).await?;
    tx.commit().await?;
    subjects::watch(&db, subject, &[v.me.id], "autor").await?;
    if !people.is_empty() {
        after_assigning(&state, &db, &v, &t, &people, &[]).await?;
    }
    if t.purchase.is_some() {
        notify_purchase(&state, &db, &v, &t).await?;
    }
    let data = json!({ "taskId": id, "status": t.status, "category": t.category, "dueDate": t.due_date });
    emit_event(&state, &db, "task.created", data, t.summary(), None).await?;
    Ok((StatusCode::CREATED, Json(t.to_json(&v))).into_response())
}

/// Entry in the log and in the history of the task
async fn log(
    c: &mut SqliteConnection,
    v: &Viewer,
    action: &str,
    t: &Task,
    summary: &str,
    changes: Option<&Map<String, Value>>,
) -> Result<(), sqlx::Error> {
    let entity_id = Some(t.id.to_string());
    audit::Entry { actor: v.actor(), action, entity_type: "task", entity_id, subject_id: t.subject_id, summary, changes }.write(c).await
}

/// PATCH /api/tasks/{id}
pub async fn update(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let mut values = task_values(&o)?;
    let audience = o.get("audience").map(|a| audiences::parse("audience", Some(a))).transpose()?;
    let status = o.opt_enum("status", &STATUS, false)?.flatten();
    let sort_order = o.opt_num("sortOrder", f64::MIN, f64::MAX)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_editable(&mut tx, &v, id).await?;
    check_refs(&mut tx, &v, &o).await?;
    let done = status.as_deref() == Some(DONE) && old.status != DONE;
    if let Some(s) = &status {
        values.push(("status", json!(s)));
        if *s != old.status && sort_order.is_none() {
            values.push(("sort_order", json!(next_sort_order(&mut tx, s).await?)));
        }
        if done || s != DONE {
            values.push(("completed_at", json!(done.then(iso_now))));
            values.push(("completed_by", json!(done.then_some(v.me.id))));
        }
    }
    values.extend(sort_order.map(|n| ("sort_order", json!(n))));
    // without an audience in the request the restriction stays (ADR 4)
    let mut unused = None;
    if let Some(rules) = audience {
        let audience_id = audiences::save_audience(&mut tx, old.audience_id, &rules).await?;
        values.push(("audience_id", json!(audience_id)));
        unused = old.audience_id.filter(|_| audience_id.is_none());
    }
    set_columns(&mut tx, "tasks", id, values).await?;
    audiences::drop_audience(&mut *tx, unused).await?;
    let t = saved(&mut tx, id).await?;
    let changes = audit::diff(&old.logged(), &t.logged());
    if !changes.is_empty() {
        log(&mut tx, &v, "task.updated", &t, &format!("Aufgabe geändert: {}", t.title), Some(&changes)).await?;
    }
    tx.commit().await?;
    if done {
        let creator = old.created_by.filter(|u| *u != v.me.id).into_iter().collect();
        let n = old.message(creator, "task.done", format!("Erledigt: {}", old.title), Some(format!("von {}", v.me.name)));
        notify(&state, &db, &n).await?;
    }
    if !changes.is_empty() {
        let data = json!({ "taskId": id, "status": t.status, "previousStatus": old.status, "dueDate": t.due_date });
        emit_event(&state, &db, "task.updated", data, t.summary(), None).await?;
    }
    Ok(Json(t.to_json(&v)))
}

/// DELETE /api/tasks/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, v) = start(&state, &headers, None).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let mut t = require_task(&mut tx, &v, path_int("id", &id)?).await?;
    if !v.manages() && t.created_by != Some(v.me.id) {
        return Err(error(403, "Nur Ersteller sowie Leitung/Vorstand können löschen"));
    }
    sqlx::query("DELETE FROM tasks WHERE id = ?").bind(t.id).execute(&mut *tx).await?;
    // the subject goes with the task
    t.subject_id = None;
    log(&mut tx, &v, "task.deleted", &t, &format!("Aufgabe gelöscht: {}", t.title), None).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/tasks/{id}/assignees: the management; everyone else who may edit only adds or removes themselves
pub async fn put_assignees(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    if !Obj(&m).has("userIds") {
        return Err(invalid("userIds", "Liste erwartet"));
    }
    let wanted = Obj(&m).int_array("userIds", 20)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_editable(&mut tx, &v, id).await?;
    let before: Vec<i64> = old.assignees.iter().map(|a| a.id).collect();
    let others = |ids: &[i64]| -> HashSet<i64> { ids.iter().copied().filter(|u| *u != v.me.id).collect() };
    if !v.manages() && others(&wanted) != others(&before) {
        return Err(error(403, "Aufgaben verteilen Leitung und Vorstand"));
    }
    let wanted = active_people(&mut tx, wanted).await?;
    set_assignees(&mut tx, &v, id, &wanted).await?;
    let t = saved(&mut tx, id).await?;
    tx.commit().await?;
    after_assigning(&state, &db, &v, &t, &wanted, &before).await?;
    Ok(Json(t.to_json(&v)))
}

/// POST /api/tasks/{id}/take: offer one's help
pub async fn take(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_task(&mut tx, &v, path_int("id", &id)?).await?;
    if !old.help_wanted || old.status == DONE {
        return Err(error(409, "Hier wird gerade keine Hilfe gesucht"));
    }
    if old.assigned(v.me.id) {
        return Err(error(409, "Du bist schon dabei"));
    }
    sqlx::query("INSERT INTO task_assignees (task_id, user_id, assigned_by) VALUES (?1, ?2, ?2)")
        .bind(old.id)
        .bind(v.me.id)
        .execute(&mut *tx)
        .await?;
    let t = saved(&mut tx, old.id).await?;
    tx.commit().await?;
    if let Some(s) = t.subject_id {
        subjects::watch(&db, s, &[v.me.id], "beteiligt").await?;
    }
    let title = format!("{} hilft mit: {}", v.me.name, t.title);
    notify(&state, &db, &t.message(t.others(v.me.id), "task.helper", title, None)).await?;
    Ok(Json(t.to_json(&v)))
}

/// DELETE /api/tasks/{id}/take: `null` when the task is invisible afterwards
pub async fn untake(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_task(&mut tx, &v, path_int("id", &id)?).await?;
    sqlx::query("DELETE FROM task_assignees WHERE task_id = ? AND user_id = ?").bind(old.id).bind(v.me.id).execute(&mut *tx).await?;
    let t = saved(&mut tx, old.id).await?;
    tx.commit().await?;
    Ok(Json(json!(t.visible_to(&v).then(|| t.to_json(&v)))))
}

// --- Purchases and credit for help ------------------------------------------------------------------------------

/// PUT /api/tasks/{id}/purchase
pub async fn put_purchase(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let id = path_int("id", &id)?;
    let input = PurchaseInput::parse(&Obj(&validate::object(body)?))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_editable(&mut tx, &v, id).await?;
    let reopened = input.save(&mut tx, id, old.purchase.as_ref()).await?;
    let t = saved(&mut tx, id).await?;
    if reopened {
        let summary = format!("Freigabe zurückgenommen, Schätzung geändert: {}", t.title);
        log(&mut tx, &v, "purchase.reopened", &t, &summary, None).await?;
    }
    tx.commit().await?;
    if old.purchase.is_none() || reopened {
        notify_purchase(&state, &db, &v, &t).await?;
    }
    Ok(Json(t.to_json(&v)))
}

/// POST /api/tasks/{id}/purchase/decide
pub async fn decide(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, Some("purchases.approve")).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let allowed = ["offen", "freigegeben", "abgelehnt"];
    let approval = Obj(&m).opt_enum("approval", &allowed, false)?.flatten();
    let approval = approval.ok_or_else(|| invalid("approval", &format!("Erwartet: {}", allowed.join(", "))))?;
    let note = empty_to_null(Obj(&m).opt_text("note", 500)?.flatten());
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_task(&mut tx, &v, id).await?;
    let purchase = old.purchase.as_ref().ok_or_else(|| error(404, "Keine Anschaffung"))?;
    sqlx::query("UPDATE task_purchases SET approval = ?, approval_note = ?, approved_by = ?, approved_at = ? WHERE task_id = ?")
        .bind(&approval)
        .bind(&note)
        .bind(v.me.id)
        .bind(iso_now())
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let title = format!("Anschaffung {approval}: {}", old.title);
    let cost = purchase.estimated_cost.map(|n| format!(" ({n} €)")).unwrap_or_default();
    log(&mut tx, &v, &format!("purchase.{approval}"), &old, &format!("{title}{cost}"), None).await?;
    let t = saved(&mut tx, id).await?;
    tx.commit().await?;
    notify(&state, &db, &t.message(t.others(v.me.id), "purchase.decided", title, note)).await?;
    Ok(Json(t.to_json(&v)))
}

/// POST /api/tasks/{id}/credit: count help towards the hour account of the family, once per family and task
pub async fn credit(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, Some("duties.manage")).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let user_id = o.opt_id("userId")?.ok_or_else(|| invalid("userId", "Ganze Zahl erwartet"))?;
    let minutes = o.opt_int("minutes", 15, 24 * 60)?.ok_or_else(|| invalid("minutes", "Ganze Zahl erwartet"))?;
    let date = o.opt_date("date")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let t = require_task(&mut tx, &v, id).await?;
    let helper = t.assignees.iter().find(|a| a.id == user_id);
    let helper = helper.ok_or_else(|| error(400, "Nur Zuständige bzw. Helfende können angerechnet werden"))?;
    let family_id = family_ids_of_user(&mut tx, user_id).await?.first().copied();
    let family_id = family_id.ok_or_else(|| error(400, "Diese Person gehört zu keiner Familie"))?;
    let credited: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM duty_hours WHERE task_id = ? AND family_id = ?)")
        .bind(id)
        .bind(family_id)
        .fetch_one(&mut *tx)
        .await?;
    if credited {
        return Err(error(409, "Für diese Familie ist die Aufgabe schon angerechnet"));
    }
    let completed = t.completed_at.as_deref().and_then(|at| at.get(..10)).map(db_date).transpose()?;
    let note = format!("Aufgabe: {} ({})", t.title, helper.name);
    let date = date.or(completed).unwrap_or_else(today);
    let entry = NewCorrection { family_id, task_id: Some(id), date, minutes, note: &note, created_by: v.me.id };
    duties::add_correction(&mut tx, entry).await?;
    let f = family(&mut tx, family_id).await?;
    let summary = format!("Stundenkonto {}: +{} Std. für Aufgabe „{}“", f.name, hours(minutes), t.title);
    audit::write(&mut *tx, v.actor(), "duty.correction", "family", Some(family_id.to_string()), &summary).await?;
    tx.commit().await?;
    let n = NotifyInput {
        user_ids: member_ids(&f),
        category: "dienste".into(),
        kind: "duty.credited".into(),
        title: format!("Angerechnet: {} Std. für „{}“", hours(minutes), t.title),
        link: Some("/dienste".into()),
        ..Default::default()
    };
    notify(&state, &db, &n).await?;
    Ok(Json(json!({ "ok": true, "familyId": family_id })))
}

/// GET /api/tasks/{id}/credits
pub async fn credits(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Answer {
    let (db, v) = start(&state, &headers, Some("duties.manage")).await?;
    let mut c = db.acquire().await?;
    let t = require_task(&mut c, &v, path_int("id", &id)?).await?;
    Ok(Json(duties::credits_for_task(&mut c, t.id).await?.iter().map(Correction::to_json).collect()))
}

// --- Projects -----------------------------------------------------------------------------------------------------

/// Columns of a project from the input, only what is given
fn project_values(o: &Obj) -> Result<Values, ApiError> {
    let mut out: Values = Vec::new();
    out.extend(o.opt_text_required("title", 1, 200, "Titel fehlt")?.map(|t| ("title", json!(t))));
    out.extend(o.opt_text("description", 5000)?.map(|d| ("description", json!(empty_to_null(d)))));
    out.extend(o.opt_enum("status", &PROJECT_STATUS, false)?.map(|s| ("status", json!(s))));
    Ok(out)
}

/// GET /api/projects
pub async fn list_projects(State(state): State<AppState>, headers: HeaderMap) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let mut c = db.acquire().await?;
    let tasks = visible(&mut c, &v).await?;
    let rows = load_projects(&mut c, None).await?;
    Ok(Json(rows.iter().filter(|p| p.visible_to(&v)).map(|p| p.to_json(&v, &tasks)).collect()))
}

/// POST /api/projects: a new project is always active
pub async fn create_project(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, v) = start(&state, &headers, Some("tasks.manage")).await?;
    let m = validate::object(body)?;
    let title = Obj(&m).text("title", 1, 200, "Titel fehlt")?;
    let mut values = project_values(&Obj(&m))?;
    values.retain(|(column, _)| *column != "status");
    let audience = audiences::parse("audience", m.get("audience"))?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    values.push(("audience_id", json!(audiences::save_audience(&mut tx, None, &audience).await?)));
    let subject = subjects::create(&mut *tx, "project").await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO projects (subject_id, title, created_by) VALUES (?, '', ?) RETURNING id")
        .bind(subject)
        .bind(v.me.id)
        .fetch_one(&mut *tx)
        .await?;
    set_columns(&mut tx, "projects", id, values).await?;
    log_project(&mut tx, &v, "project.created", id, &format!("Projekt angelegt: {title}")).await?;
    let out = project_json(&mut tx, &v, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

async fn log_project(c: &mut SqliteConnection, v: &Viewer, action: &str, id: i64, summary: &str) -> Result<(), sqlx::Error> {
    audit::write(c, v.actor(), action, "project", Some(id.to_string()), summary).await
}

/// PATCH /api/projects/{id}
pub async fn update_project(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>, body: Body) -> Answer {
    let (db, v) = start(&state, &headers, None).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let mut values = project_values(&Obj(&m))?;
    let audience = m.get("audience").map(|a| audiences::parse("audience", Some(a))).transpose()?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let old = require_editable_project(&mut tx, &v, id).await?;
    let mut unused = None;
    if let Some(rules) = audience {
        let audience_id = audiences::save_audience(&mut tx, old.audience_id, &rules).await?;
        values.push(("audience_id", json!(audience_id)));
        unused = old.audience_id.filter(|_| audience_id.is_none());
    }
    set_columns(&mut tx, "projects", id, values).await?;
    audiences::drop_audience(&mut *tx, unused).await?;
    let out = project_json(&mut tx, &v, id).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// DELETE /api/projects/{id}: its tasks stay and keep the audience they had from the project
pub async fn delete_project(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, v) = start(&state, &headers, None).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let p = require_editable_project(&mut tx, &v, path_int("id", &id)?).await?;
    if let Some(audience) = p.audience_id {
        let open: Vec<i64> =
            sqlx::query_scalar("SELECT id FROM tasks WHERE project_id = ? AND audience_id IS NULL").bind(p.id).fetch_all(&mut *tx).await?;
        for task in open {
            let copy = audiences::copy_audience(&mut tx, audience).await?;
            sqlx::query("UPDATE tasks SET audience_id = ? WHERE id = ?").bind(copy).bind(task).execute(&mut *tx).await?;
        }
    }
    sqlx::query("DELETE FROM projects WHERE id = ?").bind(p.id).execute(&mut *tx).await?;
    log_project(&mut tx, &v, "project.deleted", p.id, &format!("Projekt gelöscht: {}", p.title)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
