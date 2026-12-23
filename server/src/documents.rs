//! Documents: folders with inherited visibility, documents with versions, confidential documents about a child or a
//! person, document types with retention periods.
//!
//! Who sees a document:
//! - in a folder: its creator; otherwise whoever may see all folders above it and matches its audience, or without one
//!   the audience of the nearest folder that has one
//! - about a child: the team (`families.view`, for health certificates also `health.view`); guardians of the child what is released for them and what they uploaded
//!   themselves, but nothing from another guardian unless both share
//! - about a person: that person and `documents.personnel`
//!
//! Documents about children and people are always confidential: every version is encrypted, there is no full text and
//! there are no comments.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use jiff::civil::Date;
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::audiences::{self, Principals, Rule, principals_of};
use crate::auth::{SessionUser, require_permission, require_user};
use crate::dates::add_months;
use crate::families::{self, set_columns};
use crate::files::{self, FileRow};
use crate::search::{Doc as SearchDoc, Hit};
use crate::subjects::{self, Resolved};
use crate::vacation::{IMMEDIATE, Queries, db_date, id_list};
use crate::validate::{self, Obj, Params, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, audit, iso_now, settings};

type Body = Result<Json<Value>, JsonRejection>;

fn no_upload() -> ApiError {
    ApiError::new(403, "Keine Berechtigung, hier hochzuladen")
}

fn forbidden() -> ApiError {
    ApiError::new(403, "Keine Berechtigung")
}

fn folder_not_found() -> ApiError {
    ApiError::new(404, "Ordner nicht gefunden")
}

fn rules_json(rules: Option<&[Rule]>) -> Value {
    json!(rules.map(|r| r.iter().map(Rule::to_json).collect::<Vec<_>>()))
}

// --- Rows ----------------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Folder {
    id: i64,
    /// `None`: top level
    parent_id: Option<i64>,
    name: String,
    /// `None`: like the folder above; at the top everyone signed in
    audience_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

#[derive(sqlx::FromRow)]
struct Version {
    id: i64,
    document_id: i64,
    version: i64,
    file_id: i64,
    note: Option<String>,
    created_at: String,
    created_by_name: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Document {
    id: i64,
    subject_id: Option<i64>,
    folder_id: Option<i64>,
    title: String,
    description: Option<String>,
    /// `None`: like the folder
    audience_id: Option<i64>,
    created_by: Option<i64>,
    created_at: String,
    updated_at: Option<String>,
    child_id: Option<i64>,
    person_id: Option<i64>,
    type_key: Option<String>,
    guardian_visible: bool,
    sensitive: bool,
    created_by_name: Option<String>,
    child_name: Option<String>,
    child_end: Option<String>,
    person_name: Option<String>,
    person_left: Option<String>,
    #[sqlx(skip)]
    audience: Option<Vec<Rule>>,
}

enum Which<'a> {
    Ids(&'a [i64]),
    Child(i64),
    Person(i64),
    /// everything that lies in folders
    Folders,
    /// everything about children and people
    Restricted,
}

/// Documents by title, with their audience
async fn load(c: &mut SqliteConnection, which: Which<'_>) -> Result<Vec<Document>, sqlx::Error> {
    let (cond, arg) = match which {
        Which::Ids(ids) => ("d.id IN (SELECT value FROM json_each(?))", id_list(ids)),
        Which::Child(id) => ("d.child_id = CAST(? AS INTEGER)", id.to_string()),
        Which::Person(id) => ("d.person_id = CAST(? AS INTEGER)", id.to_string()),
        Which::Folders => ("d.child_id IS NULL AND d.person_id IS NULL AND ? = ''", String::new()),
        Which::Restricted => ("(d.child_id IS NOT NULL OR d.person_id IS NOT NULL) AND ? = ''", String::new()),
    };
    let mut rows: Vec<Document> = sqlx::query_as(AssertSqlSafe(format!(
        "SELECT d.*, u.name AS created_by_name, k.first_name || ' ' || k.last_name AS child_name, k.end_date AS child_end,
           p.name AS person_name, p.deactivated_at AS person_left
         FROM documents d LEFT JOIN users u ON u.id = d.created_by LEFT JOIN children k ON k.id = d.child_id
         LEFT JOIN users p ON p.id = d.person_id WHERE {cond} ORDER BY d.title, d.id"
    )))
    .bind(arg)
    .fetch_all(&mut *c)
    .await?;
    let mut rules = audiences::rules_of_all(c, rows.iter().filter_map(|d| d.audience_id).collect()).await?;
    for d in &mut rows {
        d.audience = d.audience_id.map(|a| rules.remove(&a).unwrap_or_default());
    }
    Ok(rows)
}

impl Document {
    /// about a child or a person instead of in a folder
    fn restricted(&self) -> bool {
        self.child_id.is_some() || self.person_id.is_some()
    }

    /// Where the document opens in the app, depending on the person
    fn link(&self, user: &SessionUser) -> String {
        match (self.child_id, self.person_id) {
            (Some(child), _) if user.can("families.view") => format!("/kinder/{child}?dokument={}", self.id),
            (Some(_), _) => format!("/meine-kinder?dokument={}", self.id),
            (None, Some(person)) if person == user.id => format!("/konto?dokument={}", self.id),
            (None, Some(person)) => format!("/personen/{person}?dokument={}", self.id),
            (None, None) => format!("/dokumente?dokument={}", self.id),
        }
    }

    /// Day from which the document is deleted; `None` while no period is running
    fn delete_on(&self, types: &[DocType]) -> Result<Option<Date>, sqlx::Error> {
        if !self.restricted() {
            return Ok(None);
        }
        let Some(t) = types.iter().find(|t| Some(&t.key) == self.type_key.as_ref()) else { return Ok(None) };
        let Some(months) = t.retention_months else { return Ok(None) };
        let from = if t.from == "hochladen" {
            Some(&self.created_at)
        } else if self.child_id.is_some() {
            self.child_end.as_ref()
        } else {
            self.person_left.as_ref()
        };
        let Some(from) = from.filter(|s| !s.is_empty()) else { return Ok(None) };
        Ok(Some(add_months(db_date(from.get(..10).unwrap_or(from))?, months)))
    }
}

// --- Who sees what -------------------------------------------------------------------------------

/// A person with everything needed to decide what they see
/// The document type whose documents about a child need `health.view`
const HEALTH_CERTIFICATE: &str = "gesundheitsnachweis";

struct Viewer<'a> {
    user: &'a SessionUser,
    p: Principals,
    folders: Vec<Folder>,
    own_children: HashSet<i64>,
    /// other guardians who do not share: what they uploaded about the child stays hidden
    hidden: HashSet<i64>,
}

impl<'a> Viewer<'a> {
    async fn load(c: &mut SqliteConnection, user: &'a SessionUser, p: Principals) -> Result<Self, sqlx::Error> {
        let mut folders: Vec<Folder> = sqlx::query_as("SELECT * FROM folders ORDER BY name, id").fetch_all(&mut *c).await?;
        let mut rules = audiences::rules_of_all(c, folders.iter().filter_map(|f| f.audience_id).collect()).await?;
        for f in &mut folders {
            f.audience = f.audience_id.map(|a| rules.remove(&a).unwrap_or_default());
        }
        let own_children = families::child_ids_of_guardian(c, user.id).await?.into_iter().collect();
        let hidden = families::hidden_guardians(c, user).await?;
        Ok(Self { user, p, folders, own_children, hidden })
    }

    fn folder(&self, id: Option<i64>) -> Option<&Folder> {
        self.folders.iter().find(|f| Some(f.id) == id)
    }

    /// Audience that applies in a folder: its own or that of the nearest folder above that has one
    fn folder_audience(&self, id: Option<i64>) -> Option<&[Rule]> {
        let mut next = self.folder(id);
        while let Some(f) = next {
            if let Some(a) = &f.audience {
                return Some(a);
            }
            next = self.folder(f.parent_id);
        }
        None
    }

    /// A folder is visible if all folders above are and its audience matches
    fn folder_visible(&self, id: Option<i64>) -> bool {
        let mut next = id;
        while next.is_some() {
            let Some(f) = self.folder(next) else { return false };
            let own = f.created_by == Some(self.user.id);
            if !self.user.can("documents.view") || !(own || audiences::matches(self.folder_audience(next), &self.p)) {
                return false;
            }
            next = f.parent_id;
        }
        true
    }

    fn manages_child_docs(&self) -> bool {
        self.user.can("documents.manage") && self.user.can("families.view")
    }

    fn sees(&self, d: &Document) -> bool {
        let me = self.user;
        let created = d.created_by == Some(me.id);
        if let Some(child) = d.child_id {
            if d.created_by.is_some_and(|u| self.hidden.contains(&u)) {
                return false;
            }
            let own_child = self.own_children.contains(&child);
            // a health certificate says what the health data says: the team needs the permission for that as well
            let health = d.type_key.as_deref() == Some(HEALTH_CERTIFICATE);
            let team = me.can("families.view") && (!health || me.can("health.view") || created);
            return team || (me.can("children.own") && own_child && d.guardian_visible) || (created && own_child);
        }
        if let Some(person) = d.person_id {
            return person == me.id || me.can("documents.personnel");
        }
        if created {
            return true;
        }
        let rules = if d.audience.is_some() { d.audience.as_deref() } else { self.folder_audience(d.folder_id) };
        me.can("documents.view") && self.folder_visible(d.folder_id) && audiences::matches(rules, &self.p)
    }

    fn edits(&self, d: &Document) -> bool {
        let me = self.user;
        let created = d.created_by == Some(me.id);
        if let Some(child) = d.child_id {
            return (self.manages_child_docs() && self.sees(d)) || (created && self.own_children.contains(&child));
        }
        if let Some(person) = d.person_id {
            return me.can("documents.personnel") || (created && person == me.id && me.can("documents.upload"));
        }
        me.can("documents.manage") || (created && me.can("documents.upload"))
    }

    fn uploads_to_folder(&self, id: Option<i64>) -> bool {
        (self.user.can("documents.upload") || self.user.can("documents.manage")) && self.folder_visible(id)
    }

    fn uploads_for_child(&self, child: i64) -> bool {
        self.manages_child_docs() || (self.user.can("children.own") && self.own_children.contains(&child))
    }

    /// personnel files, or the person's own certificates
    fn uploads_for_person(&self, person: i64) -> bool {
        self.user.can("documents.personnel") || (self.user.id == person && self.user.can("documents.upload"))
    }

    fn require_folder(&self, id: Option<i64>) -> Result<(), ApiError> {
        if self.folder_visible(id) { Ok(()) } else { Err(folder_not_found()) }
    }

    /// Documents with versions as the interface gets them; does not check visibility
    async fn to_json(&self, c: &mut SqliteConnection, docs: &[Document]) -> Result<Vec<Value>, sqlx::Error> {
        if docs.is_empty() {
            return Ok(vec![]);
        }
        let versions: Vec<Version> = sqlx::query_as(
            "SELECT v.id, v.document_id, v.version, v.file_id, v.note, v.created_at, u.name AS created_by_name
             FROM document_versions v LEFT JOIN users u ON u.id = v.created_by
             WHERE v.document_id IN (SELECT value FROM json_each(?)) ORDER BY v.version DESC",
        )
        .bind(id_list(&docs.iter().map(|d| d.id).collect::<Vec<_>>()))
        .fetch_all(&mut *c)
        .await?;
        let files = files::load_all(c, &versions.iter().map(|v| v.file_id).collect::<Vec<_>>()).await?;
        let types = document_types(c).await?;
        docs.iter()
            .map(|d| {
                let versions: Vec<Value> = versions
                    .iter()
                    .filter(|v| v.document_id == d.id)
                    .map(|v| {
                        json!({
                            "id": v.id, "version": v.version, "note": v.note, "createdAt": v.created_at,
                            "createdByName": v.created_by_name, "file": files.get(&v.file_id).map(files::meta),
                        })
                    })
                    .collect();
                let current = versions.first().cloned().map(|mut v| {
                    if let Some(m) = v.as_object_mut() {
                        m.shift_remove("id");
                    }
                    v
                });
                Ok(json!({
                    "id": d.id, "subjectId": d.subject_id, "folderId": d.folder_id, "title": d.title, "description": d.description,
                    "audienceId": d.audience_id, "createdBy": d.created_by, "createdAt": d.created_at, "updatedAt": d.updated_at,
                    "childId": d.child_id, "personId": d.person_id, "typeKey": d.type_key, "guardianVisible": d.guardian_visible,
                    "sensitive": d.sensitive, "audience": rules_json(d.audience.as_deref()),
                    "folderName": self.folder(d.folder_id).map(|f| &f.name), "createdByName": d.created_by_name,
                    "childName": d.child_name, "personName": d.person_name,
                    "typeLabel": types.iter().find(|t| Some(&t.key) == d.type_key.as_ref()).map(|t| &t.label),
                    "deleteOn": d.delete_on(&types)?.map(|day| day.to_string()),
                    "canEdit": self.edits(d), "current": current, "versions": versions,
                }))
            })
            .collect()
    }

    /// One document that was just saved. Not checked for visibility again: whoever takes away their own access by
    /// saving still gets the result.
    async fn saved(&self, c: &mut SqliteConnection, id: i64) -> Result<Value, ApiError> {
        let docs = load(c, Which::Ids(&[id])).await?;
        self.to_json(c, &docs).await?.pop().ok_or_else(|| ApiError::internal("document missing after saving"))
    }

    fn folder_json(&self, f: &Folder, counts: &HashMap<i64, i64>) -> Value {
        json!({
            "id": f.id, "parentId": f.parent_id, "name": f.name, "audienceId": f.audience_id, "createdBy": f.created_by,
            "createdAt": f.created_at, "audience": rules_json(f.audience.as_deref()),
            "inherited": if f.audience.is_some() { Value::Null } else { rules_json(self.folder_audience(f.parent_id)) },
            "documentCount": counts.get(&f.id).copied().unwrap_or(0),
        })
    }

    async fn saved_folder(&self, c: &mut SqliteConnection, id: i64) -> Result<Value, ApiError> {
        let f = self.folder(Some(id)).ok_or_else(|| ApiError::internal("folder missing after saving"))?;
        Ok(self.folder_json(f, &self.folder_counts(c).await?))
    }

    /// Documents per folder, only those this person sees: a number must not tell of documents kept from them
    async fn folder_counts(&self, c: &mut SqliteConnection) -> Result<HashMap<i64, i64>, sqlx::Error> {
        let mut counts = HashMap::new();
        for d in load(c, Which::Folders).await?.iter().filter(|d| self.sees(d)) {
            if let Some(folder) = d.folder_id {
                *counts.entry(folder).or_insert(0) += 1;
            }
        }
        Ok(counts)
    }
}

/// The document if the person sees it
async fn require_doc(c: &mut SqliteConnection, v: &Viewer<'_>, id: i64) -> Result<Document, ApiError> {
    let found = load(c, Which::Ids(&[id])).await?.pop();
    found.filter(|d| v.sees(d)).ok_or_else(|| ApiError::new(404, "Dokument nicht gefunden"))
}

async fn require_editable(c: &mut SqliteConnection, v: &Viewer<'_>, id: i64) -> Result<Document, ApiError> {
    let d = require_doc(c, v, id).await?;
    if v.edits(&d) { Ok(d) } else { Err(forbidden()) }
}

/// Files in versions: visible to whoever sees the document
pub async fn can_read_file(db: &SqlitePool, file_id: i64, user: &SessionUser) -> Result<bool, sqlx::Error> {
    let ids: Vec<i64> =
        sqlx::query_scalar("SELECT document_id FROM document_versions WHERE file_id = ?").bind(file_id).fetch_all(db).await?;
    if ids.is_empty() {
        return Ok(false);
    }
    let p = principals_of(db, user.id, &user.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, user, p).await?;
    Ok(load(&mut c, Which::Ids(&ids)).await?.iter().any(|d| v.sees(d)))
}

/// Subject type `document`; documents about children and people cannot be commented on
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let p = principals_of(db, user.id, &user.roles).await?;
    let mut c = db.acquire().await?;
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM documents WHERE subject_id = ?").bind(subject_id).fetch_all(&mut *c).await?;
    let v = Viewer::load(&mut c, user, p).await?;
    let found = load(&mut c, Which::Ids(&ids)).await?.into_iter().find(|d| v.sees(d));
    Ok(found.map(|d| Resolved { link: d.link(user), can_comment: !d.restricted(), title: d.title }))
}

// --- Document types and retention ----------------------------------------------------------------

/// Kind of a document about a child or a person; decides when it is deleted
#[derive(Clone)]
struct DocType {
    key: String,
    label: String,
    /// `kind` or `person`
    scope: String,
    /// `None`: never deleted
    retention_months: Option<i32>,
    /// `austritt` or `hochladen`
    from: String,
    hint: String,
    archived: bool,
}

impl DocType {
    /// as stored in the settings; `archived` only when set
    fn stored(&self) -> Value {
        let mut v = json!({
            "key": self.key, "label": self.label, "scope": self.scope, "retentionMonths": self.retention_months, "from": self.from,
            "hint": self.hint,
        });
        if self.archived {
            v["archived"] = json!(true);
        }
        v
    }

    /// for the log
    fn summary(&self) -> String {
        let period = self.retention_months.map_or_else(|| "ohne Frist".into(), |m| format!("{m} Mon."));
        format!("{} ({period}){}", self.label, if self.archived { " archiviert" } else { "" })
    }
}

/// Standard types; the periods follow the regular limitation period (3 years) or the purpose
const DEFAULT_TYPES: &[(&str, &str, &str, i32, &str)] = &[
    ("betreuungsvertrag", "Betreuungsvertrag", "kind", 36, "Vertrag und Änderungen; Aufbewahrung bis zur Verjährung möglicher Ansprüche"),
    (
        "gesundheitsnachweis",
        "Gesundheits- und Impfnachweis",
        "kind",
        1,
        "z. B. Masernschutz, ärztliche Bescheinigung – nur so lange wie nötig",
    ),
    (
        "entwicklungsbericht",
        "Entwicklungsbericht",
        "kind",
        3,
        "Beobachtungen, Portfolio-Auszüge; beim Austritt den Erziehungsberechtigten mitgeben",
    ),
    ("kind_sonstiges", "Sonstiges zum Kind", "kind", 12, ""),
    ("arbeitsvertrag", "Arbeitsvertrag", "person", 36, "Vertrag und Änderungen; Lohnunterlagen führt das Lohnbüro"),
    (
        "qualifikation",
        "Qualifikation und Fortbildung",
        "person",
        12,
        "Abschlüsse, Fortbildungsnachweise. Führungszeugnisse nicht hochladen – nur die Einsicht vermerken (§ 72a SGB VIII)",
    ),
    ("person_sonstiges", "Sonstiges zur Person", "person", 12, ""),
];

/// All types including archived ones
async fn document_types(c: &mut SqliteConnection) -> Result<Vec<DocType>, sqlx::Error> {
    Ok(match &settings::get_in(c).await?["documentTypes"] {
        Value::Array(types) => types
            .iter()
            .map(|t| {
                let text = |k: &str| t[k].as_str().unwrap_or_default().to_string();
                DocType {
                    key: text("key"),
                    label: text("label"),
                    scope: text("scope"),
                    retention_months: t["retentionMonths"].as_i64().and_then(|m| i32::try_from(m).ok()),
                    from: text("from"),
                    hint: text("hint"),
                    archived: t["archived"].as_bool().unwrap_or(false),
                }
            })
            .collect(),
        _ => DEFAULT_TYPES
            .iter()
            .map(|(key, label, scope, months, hint)| DocType {
                key: (*key).into(),
                label: (*label).into(),
                scope: (*scope).into(),
                retention_months: Some(*months),
                from: "austritt".into(),
                hint: (*hint).into(),
                archived: false,
            })
            .collect(),
    })
}

/// Number of documents per type; used types can only be archived
async fn type_usage(c: &mut SqliteConnection) -> Result<HashMap<String, i64>, sqlx::Error> {
    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT type_key, count(*) FROM documents WHERE type_key IS NOT NULL GROUP BY type_key").fetch_all(c).await?;
    Ok(rows.into_iter().collect())
}

async fn types_json(c: &mut SqliteConnection, types: &[DocType]) -> Result<Value, sqlx::Error> {
    let usage = type_usage(c).await?;
    Ok(types
        .iter()
        .map(|t| {
            let mut v = t.stored();
            v["archived"] = json!(t.archived);
            v["documents"] = json!(usage.get(&t.key).copied().unwrap_or(0));
            v
        })
        .collect())
}

/// Key of a type that fits the scope and is not archived; nothing chosen is fine
async fn require_type(c: &mut SqliteConnection, key: Option<&str>, scope: &str) -> Result<Option<String>, ApiError> {
    let Some(key) = key.filter(|k| !k.is_empty()) else { return Ok(None) };
    let known = document_types(c).await?.into_iter().any(|t| t.key == key && t.scope == scope && !t.archived);
    if known { Ok(Some(key.into())) } else { Err(ApiError::new(400, "Unbekannte Dokumentart")) }
}

/// Saves the types in the given order. Types with documents cannot be left out or change their scope.
async fn save_types(c: &mut SqliteConnection, input: Vec<(Option<String>, DocType)>) -> Result<Vec<DocType>, ApiError> {
    let existing = document_types(c).await?;
    let usage = type_usage(c).await?;
    let labels: HashSet<String> = input.iter().map(|(_, t)| format!("{}:{}", t.scope, t.label.to_lowercase())).collect();
    if labels.len() != input.len() {
        return Err(ApiError::new(400, "Bezeichnungen müssen je Bereich eindeutig sein"));
    }
    let mut keys = HashSet::new();
    if !input.iter().filter_map(|(k, _)| k.as_ref()).all(|k| keys.insert(k.clone())) {
        return Err(ApiError::new(400, "Jede Dokumentart darf nur einmal vorkommen"));
    }
    for (key, t) in input.iter().filter_map(|(k, t)| Some((k.as_ref()?, t))) {
        let Some(prev) = existing.iter().find(|e| e.key == *key) else {
            return Err(ApiError::new(400, format!("Unbekannte Dokumentart: {key}")));
        };
        if prev.scope != t.scope && usage.contains_key(key) {
            return Err(ApiError::new(409, format!("{}: Es gibt schon Dokumente, der Bereich bleibt", prev.label)));
        }
    }
    let removed: Vec<&str> =
        existing.iter().filter(|e| !keys.contains(&e.key) && usage.contains_key(&e.key)).map(|e| e.label.as_str()).collect();
    if !removed.is_empty() {
        return Err(ApiError::new(409, format!("Schon verwendet, daher nur archivierbar: {}", removed.join(", "))));
    }
    let mut taken: HashSet<String> = existing.into_iter().map(|e| e.key).chain(usage.into_keys()).collect();
    let next: Vec<DocType> = input
        .into_iter()
        .map(|(key, t)| DocType { key: key.unwrap_or_else(|| families::key_from_label(&t.label, "dokumentart", &mut taken)), ..t })
        .collect();
    let mut patch = Map::new();
    patch.insert("documentTypes".into(), next.iter().map(DocType::stored).collect());
    settings::update_in(c, &patch).await?;
    Ok(next)
}

/// Daily: documents about children and people are deleted when the period of their type is over; the scheduler removes
/// the files afterwards (`files::cleanup_orphans`). Returns how many were deleted.
pub async fn apply_retention(db: &SqlitePool, now: Date) -> Result<usize, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let types = document_types(&mut tx).await?;
    let mut deleted = 0;
    for d in load(&mut tx, Which::Restricted).await? {
        if d.delete_on(&types)?.is_none_or(|day| day > now) {
            continue;
        }
        sqlx::query("DELETE FROM documents WHERE id = ?").bind(d.id).execute(&mut *tx).await?;
        let key = d.type_key.unwrap_or_default();
        let label = types.iter().find(|t| t.key == key).map_or(key.as_str(), |t| t.label.as_str());
        let summary = format!("Dokument nach Löschfrist gelöscht: {} ({label})", d.title);
        audit::write(&mut *tx, None, "document.expired", "document", Some(d.id.to_string()), &summary).await?;
        deleted += 1;
    }
    tx.commit().await?;
    Ok(deleted)
}

// --- Search --------------------------------------------------------------------------------------

/// Index of documents: description, file name and full text of the current version, type. Confidential content never
/// gets into the index.
pub async fn search_documents(db: &SqlitePool) -> Result<Vec<SearchDoc>, sqlx::Error> {
    type Row = (i64, String, Option<String>, Option<String>, Option<String>, Option<String>);
    let mut c = db.acquire().await?;
    let types = document_types(&mut c).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT d.id, d.title, d.description, d.type_key, f.name, CASE WHEN d.sensitive OR f.encrypted THEN NULL ELSE f.extracted_text END
         FROM documents d LEFT JOIN document_versions v ON v.document_id = d.id
           AND v.version = (SELECT max(version) FROM document_versions WHERE document_id = d.id)
         LEFT JOIN files f ON f.id = v.file_id",
    )
    .fetch_all(&mut *c)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, title, description, key, name, text)| {
            let label = types.iter().find(|t| Some(&t.key) == key.as_ref()).map(|t| t.label.clone());
            SearchDoc { id, title, text: vec![description, name, label, text] }
        })
        .collect())
}

/// may use the documents area at all
fn allowed(user: &SessionUser) -> bool {
    ["documents.view", "documents.upload", "documents.manage", "documents.personnel", "children.own"].iter().any(|p| user.can(p))
}

pub async fn search_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !allowed(me) || ids.is_empty() {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, me, p).await?;
    let types = document_types(&mut c).await?;
    let docs = load(&mut c, Which::Ids(&ids.iter().copied().collect::<Vec<_>>())).await?;
    Ok(docs
        .into_iter()
        .filter(|d| v.sees(d))
        .map(|d| {
            let label = types.iter().find(|t| Some(&t.key) == d.type_key.as_ref()).map_or("Dokument", |t| t.label.as_str());
            let subtitle = match d.child_name.as_ref().or(d.person_name.as_ref()) {
                Some(name) => format!("{label} · {name}"),
                None => v.folder(d.folder_id).map_or_else(|| "Ohne Ordner".into(), |f| f.name.clone()),
            };
            Hit { id: d.id, link: d.link(me), subtitle: Some(subtitle), title: d.title }
        })
        .collect())
}

/// Index of folders: name
pub async fn folder_documents(db: &SqlitePool) -> Result<Vec<SearchDoc>, sqlx::Error> {
    let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM folders").fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, title)| SearchDoc { id, title, text: vec![] }).collect())
}

pub async fn folder_hits(db: &SqlitePool, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !allowed(me) || ids.is_empty() {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, me, p).await?;
    let counts = v.folder_counts(&mut c).await?;
    Ok(v.folders
        .iter()
        .filter(|f| ids.contains(&f.id) && v.folder_visible(Some(f.id)))
        .map(|f| Hit {
            id: f.id,
            title: f.name.clone(),
            subtitle: Some(format!("{} Dokumente", counts.get(&f.id).copied().unwrap_or(0))),
            link: format!("/dokumente?ordner={}", f.id),
        })
        .collect())
}

// --- Routes: types and folders -------------------------------------------------------------------

/// Signed in and may use the documents area
async fn member(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_user(state, &db, headers).await?;
    if allowed(&me) { Ok((db, me)) } else { Err(forbidden()) }
}

/// GET /api/documents/types
pub async fn list_types(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = member(&state, &headers).await?;
    let mut c = db.acquire().await?;
    let types = document_types(&mut c).await?;
    Ok(Json(types_json(&mut c, &types).await?))
}

fn type_input(v: &Value) -> Result<(Option<String>, DocType), ApiError> {
    let Value::Object(m) = v else { return Err(invalid("types", "Objekt erwartet")) };
    let o = Obj(m);
    let choice = |k: &str, allowed: &[&str]| {
        o.opt_enum(k, allowed, false)?.flatten().ok_or_else(|| invalid(k, &format!("Erwartet: {}", allowed.join(", "))))
    };
    let months = o.opt_nullable_int("retentionMonths", 0, 600)?.ok_or_else(|| invalid("retentionMonths", "Zahl erwartet"))?;
    let t = DocType {
        key: String::new(),
        label: o.text("label", 1, 80, "Bezeichnung fehlt")?,
        scope: choice("scope", &["kind", "person"])?,
        retention_months: months.and_then(|m| i32::try_from(m).ok()),
        from: choice("from", &["austritt", "hochladen"])?,
        hint: o.opt_text_required("hint", 0, 300, "")?.unwrap_or_default(),
        archived: o.opt_bool("archived")?.unwrap_or(false),
    };
    Ok((o.opt_text_required("key", 0, 60, "")?, t))
}

/// PUT /api/documents/types { types } – order as given
pub async fn write_types(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let (db, _) = member(&state, &headers).await?;
    let me = require_permission(&state, &db, &headers, "settings.manage").await?;
    let m = validate::object(body)?;
    let Some(Value::Array(types)) = m.get("types") else { return Err(invalid("types", "Liste erwartet")) };
    if types.len() > 40 {
        return Err(invalid("types", "Höchstens 40 Einträge"));
    }
    let input = types.iter().map(type_input).collect::<Result<Vec<_>, _>>()?;
    let labels = |types: &[DocType]| types.iter().map(DocType::summary).collect::<Vec<_>>().join(", ");
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let before = labels(&document_types(&mut tx).await?);
    let next = save_types(&mut tx, input).await?;
    let mut changes = Map::new();
    changes.insert("documentTypes".into(), json!([before, labels(&next)]));
    let actor = Some((me.id, me.name.as_str()));
    audit::write_changes(&mut *tx, actor, "settings.documentTypes", "settings", None, "Dokumentarten geändert", Some(&changes)).await?;
    let out = types_json(&mut tx, &next).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// GET /api/documents/folders
pub async fn list_folders(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, &me, p).await?;
    let counts = v.folder_counts(&mut c).await?;
    Ok(Json(v.folders.iter().filter(|f| v.folder_visible(Some(f.id))).map(|f| v.folder_json(f, &counts)).collect()))
}

/// Signed in and may manage folders
async fn manager(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "documents.manage").await?;
    Ok((db, me))
}

/// POST /api/documents/folders
pub async fn create_folder(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.text("name", 1, 100, "Name fehlt")?;
    let parent = o.opt_nullable_int("parentId", i64::MIN, i64::MAX)?.flatten();
    let audience = audiences::parse("audience", o.get("audience"))?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    Viewer::load(&mut tx, &me, p.clone()).await?.require_folder(parent)?;
    let audience_id = audiences::save_audience(&mut tx, None, &audience).await?;
    let id: i64 = sqlx::query_scalar("INSERT INTO folders (name, parent_id, audience_id, created_by) VALUES (?, ?, ?, ?) RETURNING id")
        .bind(name)
        .bind(parent)
        .bind(audience_id)
        .bind(me.id)
        .fetch_one(&mut *tx)
        .await?;
    let out = Viewer::load(&mut tx, &me, p).await?.saved_folder(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// PATCH /api/documents/folders/{id}
pub async fn update_folder(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let name = o.opt_text_required("name", 1, 100, "Name fehlt")?;
    let parent = o.opt_nullable_int("parentId", i64::MIN, i64::MAX)?;
    let audience = o.get("audience").map(|a| audiences::parse("audience", Some(a))).transpose()?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let v = Viewer::load(&mut tx, &me, p.clone()).await?;
    let f = v.folder(Some(id)).filter(|f| v.folder_visible(Some(f.id))).ok_or_else(folder_not_found)?;
    let mut values: Vec<(&'static str, Value)> = Vec::new();
    if let Some(name) = name {
        values.push(("name", json!(name)));
    }
    if let Some(parent) = parent {
        v.require_folder(parent)?;
        // no cycles: the new parent must not lie below this folder
        let mut next = v.folder(parent);
        while let Some(above) = next {
            if above.id == id {
                return Err(ApiError::new(400, "Ein Ordner kann nicht in sich selbst liegen"));
            }
            next = v.folder(above.parent_id);
        }
        values.push(("parent_id", json!(parent)));
    }
    let mut unused = None;
    if let Some(rules) = audience {
        let next = audiences::save_audience(&mut tx, f.audience_id, &rules).await?;
        unused = f.audience_id.filter(|_| next.is_none());
        values.push(("audience_id", json!(next)));
    }
    set_columns(&mut tx, "folders", id, values).await?;
    audiences::drop_audience(&mut *tx, unused).await?;
    let out = Viewer::load(&mut tx, &me, p).await?.saved_folder(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// DELETE /api/documents/folders/{id} – only empty folders
pub async fn delete_folder(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = manager(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    Viewer::load(&mut tx, &me, p).await?.require_folder(Some(id))?;
    let used: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM folders WHERE parent_id = ?1) OR EXISTS (SELECT 1 FROM documents WHERE folder_id = ?1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if used {
        return Err(ApiError::new(409, "Der Ordner ist nicht leer"));
    }
    sqlx::query("DELETE FROM folders WHERE id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Routes: documents ---------------------------------------------------------------------------

/// GET /api/documents?folderId=&q=&childId=&personId= – a folder (none: top level), a search over all folders, or
/// everything about a child or a person
pub async fn list(State(state): State<AppState>, headers: HeaderMap, Query(q): Queries) -> Result<Json<Value>, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let params = Params(&q);
    let text = q.get("q").map_or("", String::as_str);
    if text.chars().count() > 100 {
        return Err(invalid("q", "Höchstens 100 Zeichen"));
    }
    let (child, person) = (params.opt_id("childId")?, params.opt_id("personId")?);
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, &me, p).await?;
    let which = match (child, person) {
        (Some(id), _) => Which::Child(id),
        (None, Some(id)) => Which::Person(id),
        (None, None) => Which::Folders,
    };
    let in_folders = matches!(which, Which::Folders);
    let mut docs = load(&mut c, which).await?;
    docs.retain(|d| v.sees(d));
    if in_folders && text.is_empty() {
        match q.get("folderId").filter(|s| !s.is_empty()) {
            None => docs.retain(|d| d.folder_id.is_none()),
            // something that is not a number matches no folder
            Some(s) => {
                let id = path_int("folderId", s).ok();
                docs.retain(|d| id.is_some() && d.folder_id == id);
            }
        }
    }
    let mut out = v.to_json(&mut c, &docs).await?;
    let needle = text.trim().to_lowercase();
    if in_folders && !needle.is_empty() {
        let found = |t: &Value| t.as_str().is_some_and(|t| t.to_lowercase().contains(&needle));
        out.retain(|d| found(&d["title"]) || found(&d["description"]) || found(&d["current"]["file"]["name"]) || found(&d["folderName"]));
    }
    Ok(Json(Value::Array(out)))
}

/// GET /api/documents/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let v = Viewer::load(&mut c, &me, p).await?;
    let d = require_doc(&mut c, &v, id).await?;
    Ok(Json(v.to_json(&mut c, &[d]).await?.pop().unwrap_or_default()))
}

/// Only files the person has just uploaded: otherwise a file could be passed on from a protected place
async fn own_file(c: &mut SqliteConnection, me: &SessionUser, id: i64) -> Result<FileRow, ApiError> {
    match files::load(&mut *c, id).await? {
        Some(f) if f.created_by == Some(me.id) && !files::is_used(&mut *c, id).await? => Ok(f),
        _ => Err(ApiError::new(400, "Bitte zuerst die Datei hochladen")),
    }
}

/// Reads the full text of new files in the background, so that the search finds it soon
fn extract_soon(state: &AppState, db: &SqlitePool) {
    let (files, db) = (state.files.clone(), db.clone());
    tokio::spawn(async move {
        if let Err(e) = files::extract_pending_texts(&files, &db).await {
            tracing::error!(error = %e, "extracting the full text failed");
        }
    });
}

struct Input {
    folder_id: Option<i64>,
    child_id: Option<i64>,
    person_id: Option<i64>,
    type_key: Option<String>,
    guardian_visible: bool,
    sensitive: bool,
    title: String,
    description: Option<String>,
    audience: Vec<Rule>,
    file_id: i64,
    note: Option<String>,
}

fn file_id(o: &Obj) -> Result<i64, ApiError> {
    o.opt_id("fileId")?.ok_or_else(|| invalid("fileId", "Ganze Zahl erwartet"))
}

impl Input {
    fn parse(body: Body) -> Result<Self, ApiError> {
        let m = validate::object(body)?;
        let o = Obj(&m);
        Ok(Self {
            folder_id: o.opt_nullable_int("folderId", i64::MIN, i64::MAX)?.flatten(),
            child_id: o.opt_id("childId")?,
            person_id: o.opt_id("personId")?,
            type_key: o.opt_text("typeKey", 60)?.flatten(),
            guardian_visible: o.opt_bool("guardianVisible")?.unwrap_or(false),
            sensitive: o.opt_bool("sensitive")?.unwrap_or(false),
            title: o.text("title", 1, 200, "Titel fehlt")?,
            description: empty_to_null(o.opt_text("description", 2000)?.flatten()),
            audience: audiences::parse("audience", o.get("audience"))?,
            file_id: file_id(&o)?,
            note: empty_to_null(o.opt_text("note", 300)?.flatten()),
        })
    }

    /// May this person upload here? Returns type and release for guardians as they are stored.
    async fn check(&self, c: &mut SqliteConnection, v: &Viewer<'_>) -> Result<(Option<String>, bool), ApiError> {
        let key = self.type_key.as_deref();
        match (self.child_id, self.person_id) {
            (Some(_), Some(_)) => Err(ApiError::new(400, "Entweder zu einem Kind oder zu einer Person")),
            (Some(child), None) => {
                families::child(c, child).await?;
                if !v.uploads_for_child(child) {
                    return Err(no_upload());
                }
                // guardians upload for themselves and the kita: they always see their document
                Ok((require_type(c, key, "kind").await?, if v.manages_child_docs() { self.guardian_visible } else { true }))
            }
            (None, Some(person)) => {
                let known: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE id = ? AND is_service = 0)")
                    .bind(person)
                    .fetch_one(&mut *c)
                    .await?;
                if !known {
                    return Err(ApiError::new(404, "Person nicht gefunden"));
                }
                if !v.uploads_for_person(person) {
                    return Err(no_upload());
                }
                Ok((require_type(c, key, "person").await?, false))
            }
            (None, None) if v.uploads_to_folder(self.folder_id) => Ok((None, false)),
            (None, None) => Err(no_upload()),
        }
    }
}

async fn insert_version(
    c: &mut SqliteConnection,
    me: &SessionUser,
    document: i64,
    file: i64,
    note: Option<&String>,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "INSERT INTO document_versions (document_id, version, file_id, note, created_by)
         VALUES (?1, (SELECT coalesce(max(version), 0) + 1 FROM document_versions WHERE document_id = ?1), ?2, ?3, ?4) RETURNING version",
    )
    .bind(document)
    .bind(file)
    .bind(note)
    .bind(me.id)
    .fetch_one(c)
    .await
}

/// POST /api/documents
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let b = Input::parse(body)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let restricted = b.child_id.is_some() || b.person_id.is_some();
    let sensitive = restricted || b.sensitive;
    // A confidential document needs an encrypted file. Encrypting talks to the storage and cannot happen inside the
    // transaction, so everything is checked again afterwards.
    let (mut tx, v, type_key, guardian_visible, f) = loop {
        let mut tx = db.begin_with(IMMEDIATE).await?;
        let v = Viewer::load(&mut tx, &me, p.clone()).await?;
        let (type_key, guardian_visible) = b.check(&mut tx, &v).await?;
        let f = own_file(&mut tx, &me, b.file_id).await?;
        if f.encrypted || !sensitive {
            break (tx, v, type_key, guardian_visible, f);
        }
        tx.rollback().await?;
        files::ensure_encrypted(&state.files, &db, &f).await?;
    };
    let audience_id = if restricted { None } else { audiences::save_audience(&mut tx, None, &b.audience).await? };
    let subject = subjects::create(&mut *tx, "document").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO documents (subject_id, folder_id, child_id, person_id, type_key, guardian_visible, sensitive, title, description,
           audience_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(subject)
    .bind(b.folder_id.filter(|_| !restricted))
    .bind(b.child_id)
    .bind(b.person_id)
    .bind(type_key)
    .bind(guardian_visible)
    .bind(sensitive)
    .bind(&b.title)
    .bind(&b.description)
    .bind(audience_id)
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    insert_version(&mut tx, &me, id, f.id, b.note.as_ref()).await?;
    let d = v.saved(&mut tx, id).await?;
    let about = d["childName"].as_str().or(d["personName"].as_str()).map(|n| format!(" zu {n}")).unwrap_or_default();
    log(&mut tx, &me, "document.created", id, Some(subject), &format!("Dokument hochgeladen{about}: {} ({})", b.title, f.name)).await?;
    tx.commit().await?;
    if !restricted {
        subjects::watch(&db, subject, &[me.id], "autor").await?;
    }
    if !sensitive {
        extract_soon(&state, &db);
    }
    Ok((StatusCode::CREATED, Json(d)).into_response())
}

async fn log(
    c: &mut SqliteConnection,
    me: &SessionUser,
    action: &str,
    id: i64,
    subject_id: Option<i64>,
    summary: &str,
) -> Result<(), sqlx::Error> {
    let actor = Some((me.id, me.name.as_str()));
    audit::Entry { actor, action, entity_type: "document", entity_id: Some(id.to_string()), subject_id, summary, changes: None }
        .write(c)
        .await
}

/// POST /api/documents/{id}/versions
pub async fn add_version(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Response, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let file_id = file_id(&o)?;
    let note = empty_to_null(o.opt_text("note", 300)?.flatten());
    let p = principals_of(&db, me.id, &me.roles).await?;
    // see `create`
    let (mut tx, v, d, f) = loop {
        let mut tx = db.begin_with(IMMEDIATE).await?;
        let v = Viewer::load(&mut tx, &me, p.clone()).await?;
        let d = require_editable(&mut tx, &v, id).await?;
        let f = own_file(&mut tx, &me, file_id).await?;
        if f.encrypted || !d.sensitive {
            break (tx, v, d, f);
        }
        tx.rollback().await?;
        files::ensure_encrypted(&state.files, &db, &f).await?;
    };
    let version = insert_version(&mut tx, &me, id, f.id, note.as_ref()).await?;
    sqlx::query("UPDATE documents SET updated_at = ? WHERE id = ?").bind(iso_now()).bind(id).execute(&mut *tx).await?;
    log(&mut tx, &me, "document.version", id, d.subject_id, &format!("Neue Version {version}: {} ({})", d.title, f.name)).await?;
    let out = v.saved(&mut tx, id).await?;
    tx.commit().await?;
    if !d.sensitive {
        extract_soon(&state, &db);
    }
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

/// PATCH /api/documents/{id} – only the given fields
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let folder = o.opt_nullable_int("folderId", i64::MIN, i64::MAX)?;
    let title = o.opt_text_required("title", 1, 200, "Titel fehlt")?;
    let description = o.opt_text("description", 2000)?;
    let audience = o.get("audience").map(|a| audiences::parse("audience", Some(a))).transpose()?;
    let type_key = o.opt_text("typeKey", 60)?;
    let guardian_visible = o.opt_bool("guardianVisible")?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let v = Viewer::load(&mut tx, &me, p).await?;
    let d = require_editable(&mut tx, &v, id).await?;
    let mut values: Vec<(&'static str, Value)> = vec![("updated_at", json!(iso_now()))];
    if d.restricted() {
        // they stay where they are; only the management releases them for guardians
        if folder.is_some() || audience.is_some() {
            return Err(ApiError::new(400, "Dokumente zu Kindern und Personen liegen in keinem Ordner"));
        }
        if let Some(key) = &type_key {
            let scope = if d.child_id.is_some() { "kind" } else { "person" };
            values.push(("type_key", json!(require_type(&mut tx, key.as_deref(), scope).await?)));
        }
        if let Some(visible) = guardian_visible {
            if d.child_id.is_none() || !v.manages_child_docs() {
                return Err(ApiError::new(403, "Für Erziehungsberechtigte freigeben darf nur, wer Dokumente verwaltet"));
            }
            values.push(("guardian_visible", json!(visible)));
        }
    } else if type_key.is_some() || guardian_visible.is_some() {
        return Err(ApiError::new(400, "Dokumentarten gibt es nur bei Kindern und Personen"));
    }
    if let Some(folder) = folder {
        if !v.uploads_to_folder(folder) {
            return Err(ApiError::new(403, "Keine Berechtigung für diesen Ordner"));
        }
        values.push(("folder_id", json!(folder)));
    }
    if let Some(title) = title {
        values.push(("title", json!(title)));
    }
    if let Some(text) = description {
        values.push(("description", json!(empty_to_null(text))));
    }
    let mut unused = None;
    if let Some(rules) = audience {
        let next = audiences::save_audience(&mut tx, d.audience_id, &rules).await?;
        unused = d.audience_id.filter(|_| next.is_none());
        values.push(("audience_id", json!(next)));
    }
    set_columns(&mut tx, "documents", id, values).await?;
    audiences::drop_audience(&mut *tx, unused).await?;
    let out = v.saved(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(out))
}

/// DELETE /api/documents/{id} – the scheduler removes the files
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = member(&state, &headers).await?;
    let id = path_int("id", &id)?;
    let p = principals_of(&db, me.id, &me.roles).await?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let v = Viewer::load(&mut tx, &me, p).await?;
    let d = require_editable(&mut tx, &v, id).await?;
    sqlx::query("DELETE FROM documents WHERE id = ?").bind(id).execute(&mut *tx).await?;
    log(&mut tx, &me, "document.deleted", id, None, &format!("Dokument gelöscht: {}", d.title)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn confidential_text_is_not_searchable() {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        // 1: open; 2: marked confidential; 3: only the file is encrypted. The newest version counts.
        for (id, sensitive, encrypted) in [(1, false, false), (2, true, false), (3, false, true)] {
            for (sql, version) in [("INSERT INTO documents (id, title, sensitive) VALUES (?1, 'D', ?2)", 0), (VERSION, 1), (VERSION, 2)] {
                if version > 0 {
                    sqlx::query("INSERT INTO files (id, storage_key, name, content_type, size, sha256, encrypted, extracted_text) VALUES (?1, ?1, 'f', 'text/plain', 1, '', ?2, 'Text ' || ?1)")
                        .bind(id * 10 + version)
                        .bind(encrypted)
                        .execute(&db)
                        .await
                        .unwrap();
                }
                sqlx::query(sql).bind(id).bind(if version > 0 { version } else { i64::from(sensitive) }).execute(&db).await.unwrap();
            }
        }
        let docs = search_documents(&db).await.unwrap();
        let texts: Vec<Option<&str>> = docs.iter().map(|d| d.text.last().and_then(|t| t.as_deref())).collect();
        assert_eq!(texts, [Some("Text 12"), None, None]);
    }

    const VERSION: &str = "INSERT INTO document_versions (document_id, version, file_id) VALUES (?1, ?2, ?1 * 10 + ?2)";
}
