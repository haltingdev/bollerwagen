//! Wiki: page tree, versions, inherited rights, images (ADR 9).
//!
//! - Reading: `wiki.view`, all pages above are visible and the effective audience matches (the page's own or that of
//!   the nearest page above with one; none at all: everyone signed in). Whoever created a page always sees it.
//! - Editing: visible and `wiki.manage`, or `wiki.edit` and the effective edit audience matches (none: everyone with
//!   `wiki.edit`).
//! - New pages: at the top only `wiki.manage`, below a page whoever may edit that page.
//! - Trash: a deleted page is gone for everyone, except in the list of the trash (`wiki.manage`), for 30 days. Only pages
//!   without subpages can go there, because subpages would otherwise lose the rights they inherit.
//! - Automatic saves of one person within ten minutes are one version (ADR 32).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use sqlx::{SqliteConnection, SqlitePool};

use crate::audiences::{self, Principals, Rule, drop_audience, principals_of, save_audience};
use crate::auth::{SessionUser, load_user, require_permission};
use crate::notifications::{NotifyInput, notify};
use crate::search::{self, Doc, Hit, compare_de};
use crate::subjects::{self, Resolved};
use crate::vacation::IMMEDIATE;
use crate::validate::{self, Obj, empty_to_null, invalid, path_int};
use crate::{ApiError, AppState, audit, files, iso_now};

type Body = Result<Json<Value>, JsonRejection>;

// --- Tree and rights ------------------------------------------------------------------------

/// A page without its content
#[derive(sqlx::FromRow, Clone)]
struct Page {
    id: i64,
    subject_id: Option<i64>,
    parent_id: Option<i64>,
    title: String,
    version: i64,
    audience_id: Option<i64>,
    edit_audience_id: Option<i64>,
    sort_order: i64,
    created_by: Option<i64>,
    updated_at: Option<String>,
    created_at: String,
    is_template: bool,
    deleted_at: Option<String>,
}

/// All pages in their order, with the rules of their audiences
struct Tree {
    pages: Vec<Page>,
    index: HashMap<i64, usize>,
    rules: HashMap<i64, Vec<Rule>>,
}

#[derive(Clone, Copy)]
enum Access {
    Read,
    Edit,
}

impl Tree {
    async fn load(c: &mut SqliteConnection) -> Result<Self, sqlx::Error> {
        Self::load_with(c, false).await
    }

    async fn load_with(c: &mut SqliteConnection, trash: bool) -> Result<Self, sqlx::Error> {
        let pages: Vec<Page> = sqlx::query_as(
            "SELECT id, subject_id, parent_id, title, version, audience_id, edit_audience_id, sort_order, created_by, updated_at, created_at,
               is_template, deleted_at
             FROM wiki_pages WHERE ? OR deleted_at IS NULL ORDER BY sort_order, title",
        )
        .bind(trash)
        .fetch_all(&mut *c)
        .await?;
        let rules = audiences::rules_of_all(c, pages.iter().flat_map(|p| [p.audience_id, p.edit_audience_id]).flatten().collect()).await?;
        Ok(Self { index: pages.iter().enumerate().map(|(i, p)| (p.id, i)).collect(), pages, rules })
    }

    fn get(&self, id: i64) -> Option<&Page> {
        self.index.get(&id).map(|i| &self.pages[*i])
    }

    /// The page and those above it, upwards
    fn up(&self, id: Option<i64>) -> impl Iterator<Item = &Page> {
        std::iter::successors(id.and_then(|i| self.get(i)), |p| self.get(p.parent_id?))
    }

    /// Effective audience, own or inherited; `None`: no restriction
    fn effective(&self, id: i64, access: Access) -> Option<&[Rule]> {
        let audience = |p: &Page| match access {
            Access::Read => p.audience_id,
            Access::Edit => p.edit_audience_id,
        };
        self.up(Some(id)).find_map(audience).map(|a| self.own(a))
    }

    fn own(&self, audience: i64) -> &[Rule] {
        self.rules.get(&audience).map(Vec::as_slice).unwrap_or_default()
    }

    /// Path from the top to the page, without the page itself
    fn breadcrumb(&self, id: i64) -> Vec<&Page> {
        let mut path: Vec<&Page> = self.up(self.get(id).and_then(|p| p.parent_id)).collect();
        path.reverse();
        path
    }

    /// Children in their order
    fn children(&self, parent: Option<i64>) -> impl Iterator<Item = &Page> {
        self.pages.iter().filter(move |p| p.parent_id == parent)
    }
}

/// The tree through the eyes of one person
struct View<'a> {
    tree: &'a Tree,
    user: &'a SessionUser,
    p: &'a Principals,
}

impl<'a> View<'a> {
    fn sees(&self, id: i64) -> bool {
        self.user.can("wiki.view")
            && self.tree.get(id).is_some()
            && self
                .tree
                .up(Some(id))
                .all(|pg| pg.created_by == Some(self.user.id) || audiences::matches(self.tree.effective(pg.id, Access::Read), self.p))
    }

    fn edits(&self, id: i64) -> bool {
        let Some(pg) = self.tree.get(id).filter(|_| self.sees(id)) else { return false };
        self.user.can("wiki.manage")
            || (self.user.can("wiki.edit")
                && (pg.created_by == Some(self.user.id) || audiences::matches(self.tree.effective(id, Access::Edit), self.p)))
    }

    fn creates_under(&self, parent: Option<i64>) -> bool {
        parent.map_or_else(|| self.user.can("wiki.manage"), |p| self.edits(p))
    }

    fn require(&self, id: i64) -> Result<&'a Page, ApiError> {
        self.tree.get(id).filter(|_| self.sees(id)).ok_or_else(|| ApiError::new(404, "Seite nicht gefunden"))
    }

    fn require_editable(&self, id: i64) -> Result<&'a Page, ApiError> {
        let pg = self.require(id)?;
        if self.edits(id) { Ok(pg) } else { Err(ApiError::new(403, "Keine Berechtigung, diese Seite zu bearbeiten")) }
    }

    /// A new place for `page`: visible, and not below the page itself
    fn require_parent(&self, parent: i64, page: i64) -> Result<(), ApiError> {
        self.require(parent)?;
        if self.tree.up(Some(parent)).any(|p| p.id == page) {
            return Err(ApiError::new(400, "Eine Seite kann nicht unter sich selbst liegen"));
        }
        Ok(())
    }
}

// --- Who is editing? ------------------------------------------------------------------------

/// Who is editing which page right now? Only in memory and no lock: the editor reports every 20 seconds; after 45
/// seconds without a report the person no longer counts.
#[derive(Default)]
pub struct Editors(Mutex<HashMap<i64, Vec<Editor>>>);

struct Editor {
    id: i64,
    name: String,
    at: Instant,
}

const EDIT_TTL: Duration = Duration::from_secs(45);

impl Editors {
    /// Test server: new database
    pub fn clear(&self) {
        self.0.lock().expect("wiki editors").clear();
    }

    fn mark(&self, page: i64, user: &SessionUser, active: bool, now: Instant) {
        let mut all = self.0.lock().expect("wiki editors");
        let editors = all.entry(page).or_default();
        match editors.iter_mut().find(|e| e.id == user.id) {
            Some(e) if active => e.at = now,
            None if active => editors.push(Editor { id: user.id, name: user.name.clone(), at: now }),
            _ => editors.retain(|e| e.id != user.id),
        }
        if editors.is_empty() {
            all.remove(&page);
        }
    }

    fn others(&self, page: i64, except: i64, now: Instant) -> Value {
        let mut all = self.0.lock().expect("wiki editors");
        let Some(editors) = all.get_mut(&page) else { return json!([]) };
        editors.retain(|e| now.duration_since(e.at) <= EDIT_TTL);
        editors.iter().filter(|e| e.id != except).map(|e| json!({ "id": e.id, "name": e.name })).collect()
    }
}

// --- Automatic saves ------------------------------------------------------------------------

/// Pages saved automatically whose watchers have not been told yet, by page and person. Only in memory: when the server
/// stops, `notify_settled` empties it.
#[derive(Default)]
pub struct Unsettled(Mutex<HashMap<(i64, i64), (String, Instant)>>);

/// Editing has settled once nothing was saved for this long
pub const SETTLED: Duration = Duration::from_secs(5 * 60);

impl Unsettled {
    /// Test server: new database
    pub fn clear(&self) {
        self.0.lock().expect("unsettled wiki pages").clear();
    }

    fn saved(&self, page: i64, user: &SessionUser, now: Instant) {
        self.0.lock().expect("unsettled wiki pages").insert((page, user.id), (user.name.clone(), now));
    }

    fn forget(&self, page: i64, user: i64) {
        self.0.lock().expect("unsettled wiki pages").remove(&(page, user));
    }

    /// Takes out what has been quiet for `quiet`: page, person, name
    fn take(&self, quiet: Duration, now: Instant) -> Vec<(i64, i64, String)> {
        let mut all = self.0.lock().expect("unsettled wiki pages");
        all.extract_if(|_, (_, at)| now.duration_since(*at) >= quiet).map(|((page, user), (name, _))| (page, user, name)).collect()
    }
}

/// Tells the watchers about automatic saves once nobody has written for `quiet` (every minute, and at the end)
pub async fn notify_settled(state: &AppState, db: &SqlitePool, quiet: Duration) -> Result<(), ApiError> {
    for (id, by, name) in state.wiki_unsettled.take(quiet, Instant::now()) {
        let page: Option<(Option<i64>, String, i64)> =
            sqlx::query_as("SELECT subject_id, title, version FROM wiki_pages WHERE id = ? AND deleted_at IS NULL")
                .bind(id)
                .fetch_optional(db)
                .await?;
        if let Some((subject_id, title, version)) = page {
            notify_changed(state, db, (id, subject_id, &title), (by, &name), format!("Version {version}")).await?;
        }
    }
    Ok(())
}

/// Is the current version an automatic or plain save of the same person from the last ten minutes? Then the next
/// automatic save takes its place. The first version and versions with a note stay.
async fn continues(c: &mut SqliteConnection, page_id: i64, version: i64, me: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM wiki_revisions WHERE page_id = ? AND version = ? AND version > 1 AND author_id = ?
           AND summary IS NULL AND created_at > datetime('now', '-10 minutes'))",
    )
    .bind(page_id)
    .bind(version)
    .bind(me)
    .fetch_one(c)
    .await
}

// --- Text -----------------------------------------------------------------------------------

/// Is the image (still) in the content of the page?
fn image_used_in(body: &str, file_id: i64) -> bool {
    let link = format!("/api/files/{file_id}");
    body.match_indices(&link).any(|(i, _)| !body[i + link.len()..].starts_with(|c: char| c.is_ascii_digit()))
}

/// Title, bar and text of a link at their longest, in bytes
const MAX_LINK: usize = 4 * (200 + 1 + 200);

/// Titles of all `[[Title]]` and `[[Title|text]]` links (both parts 1–200 characters, no line breaks)
fn wiki_links(body: &str) -> impl Iterator<Item = &str> {
    let part = |s: &str| (1..=200).contains(&s.chars().count()) && !s.contains('\n');
    let mut rest = body;
    std::iter::from_fn(move || {
        while let Some(i) = rest.find("[[") {
            let link = &rest[i + 2..];
            // no further than a link can be long, or a text of nothing but brackets is read again from every one of them
            let near = &link[..link.floor_char_boundary(MAX_LINK)];
            let inner = near.split(']').next().unwrap_or_default();
            let (title, text) = inner.split_once('|').map_or((inner, None), |(t, x)| (t, Some(x)));
            if link[inner.len()..].starts_with("]]") && part(title) && text.is_none_or(part) {
                rest = &link[inner.len() + 2..];
                // in a table the bar has a backslash in front
                return Some(title.trim_end_matches('\\'));
            }
            rest = &rest[i + 1..];
        }
        None
    })
}

/// Kinds of the search that a page can link to as `[[aufgabe:12]]`; `[[wiki:12]]` is a page, whatever its title is
const RECORDS: [&str; 3] = ["aufgabe", "termin", "dokument"];

/// Kind and id in a link such as `aufgabe:12`
fn reference(target: &str) -> Option<(&str, i64)> {
    let (kind, id) = target.trim().split_once(':')?;
    let known = kind == "wiki" || RECORDS.contains(&kind);
    (known && id.bytes().all(|b| b.is_ascii_digit())).then(|| id.parse().ok().map(|id| (kind, id)))?
}

/// Does a link lead to the page with this id and title (in lower case)?
fn leads_to(link: &str, id: i64, title: &str) -> bool {
    match reference(link) {
        Some((kind, to)) => kind == "wiki" && to == id,
        None => link.trim().to_lowercase() == title,
    }
}

/// Links by number out of the text, which say nothing to a reader; their own text stays
fn without_references(s: &str) -> String {
    let mut parts = s.split("[[");
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        match part.split_once("]]") {
            Some((link, rest)) if reference(link.split('|').next().unwrap_or_default()).is_some() => {
                out.push_str(link.split_once('|').map_or("", |(_, text)| text));
                out.push_str(rest);
            }
            _ => {
                out.push_str("[[");
                out.push_str(part);
            }
        }
    }
    out
}

/// Links to images, `(/api/files/12…)`, out of the text
fn without_image_links(s: &str) -> String {
    const START: &str = "(/api/files/";
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find(START) {
        let link = &rest[i + START.len()..];
        match link.find(')').filter(|_| link.starts_with(|c: char| c.is_ascii_digit())) {
            Some(end) => {
                out.push_str(&rest[..i]);
                rest = &link[end + 1..];
            }
            None => {
                out.push_str(&rest[..i + START.len()]);
                rest = link;
            }
        }
    }
    out + rest
}

/// Short excerpt around the first hit, without Markdown characters
fn snippet(body: &str, text: &str) -> Option<String> {
    const LEN: usize = 140;
    let plain: String = without_references(body).chars().map(|c| if "#>*_`~[]|-".contains(c) { ' ' } else { c }).collect();
    let plain: Vec<char> = without_image_links(&plain).split_whitespace().collect::<Vec<_>>().join(" ").chars().collect();
    // one character stays one character, so positions fit
    let lower = |c: &char| c.to_lowercase().next().unwrap_or(*c);
    let hay: Vec<char> = plain.iter().map(lower).collect();
    let first: Vec<char> = text.split_whitespace().next().unwrap_or_default().chars().map(|c| lower(&c)).collect();
    let hit = if first.is_empty() { None } else { hay.windows(first.len()).position(|w| w == first.as_slice()) };
    let Some(hit) = hit else {
        return Some(plain.iter().take(LEN).collect::<String>()).filter(|s| !s.is_empty());
    };
    let start = hit.saturating_sub(50);
    let end = (start + LEN).min(plain.len());
    let (before, after) = (if start > 0 { "…" } else { "" }, if end < plain.len() { "…" } else { "" });
    Some(format!("{before}{}{after}", plain[start..end].iter().collect::<String>()))
}

// --- Search, comments, files, notifications ----------------------------------------------------

async fn bodies(c: &mut SqliteConnection, ids: &[i64]) -> Result<Vec<(i64, String, String)>, sqlx::Error> {
    sqlx::query_as("SELECT id, title, body FROM wiki_pages WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")
        .bind(json!(ids).to_string())
        .fetch_all(c)
        .await
}

pub async fn search_documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows: Vec<(i64, String, String)> =
        sqlx::query_as("SELECT id, title, body FROM wiki_pages WHERE deleted_at IS NULL").fetch_all(db).await?;
    Ok(rows.into_iter().map(|(id, title, body)| Doc { id, title, text: vec![Some(body)] }).collect())
}

/// Search: visible pages by title and content
pub async fn search_hits(db: &SqlitePool, me: &SessionUser, text: &str, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !me.can("wiki.view") {
        return Ok(vec![]);
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    let mut c = db.acquire().await?;
    let tree = Tree::load(&mut c).await?;
    let view = View { tree: &tree, user: me, p: &p };
    let visible: Vec<i64> = ids.iter().copied().filter(|id| view.sees(*id)).collect();
    let path = |id| tree.breadcrumb(id).iter().map(|p| p.title.as_str()).collect::<Vec<_>>().join(" › ");
    Ok(bodies(&mut c, &visible)
        .await?
        .into_iter()
        .map(|(id, title, body)| Hit {
            id,
            title,
            subtitle: Some(snippet(&body, text).unwrap_or_else(|| path(id))),
            link: format!("/wiki/{id}"),
        })
        .collect())
}

/// Subject type `wiki_page`: comments, watching and attachments
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let p = principals_of(db, user.id, &user.roles).await?;
    let tree = Tree::load(&mut *db.acquire().await?).await?;
    let view = View { tree: &tree, user, p: &p };
    let page = tree.pages.iter().find(|pg| pg.subject_id == Some(subject_id) && view.sees(pg.id));
    Ok(page.map(|pg| Resolved { title: pg.title.clone(), link: format!("/wiki/{}", pg.id), can_comment: true }))
}

/// Images in pages: visible to whoever may read one of the pages
pub async fn can_read_image(db: &SqlitePool, file_id: i64, user: &SessionUser) -> Result<bool, sqlx::Error> {
    let pages: Vec<i64> = sqlx::query_scalar("SELECT page_id FROM wiki_page_files WHERE file_id = ?").bind(file_id).fetch_all(db).await?;
    if pages.is_empty() {
        return Ok(false);
    }
    let p = principals_of(db, user.id, &user.roles).await?;
    let tree = Tree::load(&mut *db.acquire().await?).await?;
    let view = View { tree: &tree, user, p: &p };
    Ok(pages.iter().any(|id| view.sees(*id)))
}

/// Tells the watchers of a page about a change: only those who may (still) see it, not the person who changed it,
/// and nobody who had a message about this page in the last half hour (several saves in a row).
async fn notify_changed(
    state: &AppState,
    db: &SqlitePool,
    (id, subject_id, title): (i64, Option<i64>, &str),
    (by, by_name): (i64, &str),
    text: String,
) -> Result<(), ApiError> {
    let Some(subject_id) = subject_id else { return Ok(()) };
    let link = format!("/wiki/{id}");
    let recent: Vec<i64> = sqlx::query_scalar(
        "SELECT user_id FROM notifications WHERE kind = 'wiki.changed' AND link = ? AND created_at > datetime('now', '-30 minutes')",
    )
    .bind(&link)
    .fetch_all(db)
    .await?;
    let tree = Tree::load(&mut *db.acquire().await?).await?;
    let mut user_ids = Vec::new();
    for u in subjects::active_watchers(db, subject_id).await? {
        if u == by || recent.contains(&u) {
            continue;
        }
        let Some(user) = load_user(db, u).await? else { continue };
        let p = principals_of(db, u, &user.roles).await?;
        if (View { tree: &tree, user: &user, p: &p }).sees(id) {
            user_ids.push(u);
        }
    }
    let n = NotifyInput {
        user_ids,
        category: "wiki".into(),
        kind: "wiki.changed".into(),
        subject_id: Some(subject_id),
        title: format!("{} hat „{title}“ geändert", by_name),
        body: Some(text),
        link: Some(link),
        ..Default::default()
    };
    notify(state, db, &n).await
}

async fn names(c: &mut SqliteConnection, ids: Vec<Option<i64>>) -> Result<HashMap<i64, String>, sqlx::Error> {
    let ids = json!(ids.into_iter().flatten().collect::<BTreeSet<_>>()).to_string();
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT id, name FROM users WHERE id IN (SELECT value FROM json_each(?))").bind(ids).fetch_all(c).await?;
    Ok(rows.into_iter().collect())
}

// --- Routes ---------------------------------------------------------------------------------

/// Everything about one page for its reader
async fn detail(state: &AppState, db: &SqlitePool, me: &SessionUser, p: &Principals, id: i64) -> Result<Value, ApiError> {
    let mut c = db.acquire().await?;
    let tree = Tree::load(&mut c).await?;
    let view = View { tree: &tree, user: me, p };
    let pg = view.require(id)?;
    let (body, updated_by): (String, Option<i64>) =
        sqlx::query_as("SELECT body, updated_by FROM wiki_pages WHERE id = ?").bind(id).fetch_one(&mut *c).await?;
    let names = names(&mut c, vec![pg.created_by, updated_by]).await?;
    let name = |u: Option<i64>| u.and_then(|u| names.get(&u));
    let rules = |r: &[Rule]| r.iter().map(Rule::to_json).collect::<Vec<_>>();
    let short = |p: &Page| json!({ "id": p.id, "title": p.title });
    // back links: visible pages whose content has [[title]] (case does not matter) or [[wiki:id]]
    let others: Vec<i64> = tree.pages.iter().map(|x| x.id).filter(|x| *x != id && view.sees(*x)).collect();
    let needle = pg.title.trim().to_lowercase();
    let mut linked: Vec<(i64, String)> = bodies(&mut c, &others)
        .await?
        .into_iter()
        .filter(|(_, _, body)| wiki_links(body).any(|t| leads_to(t, id, &needle)))
        .map(|(id, title, _)| (id, title))
        .collect();
    linked.sort_by(|a, b| compare_de(&a.1, &b.1));
    Ok(json!({
        "id": id, "subjectId": pg.subject_id, "parentId": pg.parent_id, "title": pg.title, "body": body, "version": pg.version,
        "createdAt": pg.created_at, "createdByName": name(pg.created_by),
        "updatedAt": pg.updated_at.as_ref().unwrap_or(&pg.created_at), "updatedByName": name(updated_by.or(pg.created_by)),
        "breadcrumb": tree.breadcrumb(id).into_iter().map(short).collect::<Vec<_>>(),
        "children": tree.children(Some(id)).filter(|x| view.sees(x.id)).map(short).collect::<Vec<_>>(),
        // own audiences (null: inherited) and the effective ones
        "audience": pg.audience_id.map(|a| rules(tree.own(a))),
        "editAudience": pg.edit_audience_id.map(|a| rules(tree.own(a))),
        "effectiveAudience": tree.effective(id, Access::Read).map(rules),
        "effectiveEditAudience": tree.effective(id, Access::Edit).map(rules),
        "isTemplate": pg.is_template,
        "canEdit": view.edits(id), "canManage": me.can("wiki.manage"), "canCreateChild": view.creates_under(Some(id)),
        "editingBy": state.wiki_editors.others(id, me.id, Instant::now()),
        "linkedFrom": linked.into_iter().map(|(id, title)| json!({ "id": id, "title": title })).collect::<Vec<_>>(),
    }))
}

async fn add_revision(
    c: &mut SqliteConnection,
    page_id: i64,
    version: i64,
    (title, body, summary): (&str, &str, Option<&str>),
    author: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO wiki_revisions (page_id, version, title, body, summary, author_id) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(page_id)
        .bind(version)
        .bind(title)
        .bind(body)
        .bind(summary)
        .bind(author)
        .execute(c)
        .await?;
    Ok(())
}

/// Signed-in person with `permission` and `wiki.view`, and what the audiences need to know about them
async fn enter(state: &AppState, db: &SqlitePool, headers: &HeaderMap, permission: &str) -> Result<(SessionUser, Principals), ApiError> {
    let me = require_permission(state, db, headers, "wiki.view").await?;
    if !me.can(permission) {
        return Err(ApiError::new(403, "Keine Berechtigung"));
    }
    let p = principals_of(db, me.id, &me.roles).await?;
    Ok((me, p))
}

/// Page text: up to 200,000 characters, not trimmed
fn page_body(o: &Obj) -> Result<Option<String>, ApiError> {
    match o.get("body") {
        None => Ok(None),
        Some(Value::String(s)) if s.chars().count() <= 200_000 => Ok(Some(s.clone())),
        Some(Value::String(_)) => Err(invalid("body", "Die Seite ist zu lang")),
        Some(_) => Err(invalid("body", "Text erwartet")),
    }
}

fn required_id(o: &Obj, k: &str) -> Result<i64, ApiError> {
    o.opt_id(k)?.ok_or_else(|| invalid(k, "Ganze Zahl erwartet"))
}

/// `parentId`: missing, `null` (top level) or a page
fn parent_id(o: &Obj) -> Result<Option<Option<i64>>, ApiError> {
    o.opt_nullable_int("parentId", i64::MIN, i64::MAX)
}

fn opt_audience(o: &Obj, k: &str) -> Result<Option<Vec<Rule>>, ApiError> {
    o.get(k).map(|v| audiences::parse(k, Some(v))).transpose()
}

/// GET /api/wiki – page tree without content
pub async fn list(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let tree = Tree::load(&mut *db.acquire().await?).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    let pages: Vec<Value> = tree
        .pages
        .iter()
        .filter(|x| view.sees(x.id))
        .map(|x| {
            json!({
                "id": x.id, "parentId": x.parent_id, "title": x.title, "sortOrder": x.sort_order,
                "updatedAt": x.updated_at.as_ref().unwrap_or(&x.created_at), "restricted": x.audience_id.is_some(),
                "isTemplate": x.is_template, "canEdit": view.edits(x.id),
            })
        })
        .collect();
    Ok(Json(json!({ "canCreateTop": view.creates_under(None), "pages": pages })))
}

/// GET /api/wiki/media – images of all visible pages, with the pages they are on
pub async fn media(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let mut c = db.acquire().await?;
    let tree = Tree::load(&mut c).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    let links: Vec<(i64, i64)> = sqlx::query_as("SELECT page_id, file_id FROM wiki_page_files ORDER BY rowid").fetch_all(&mut *c).await?;
    let links: Vec<(i64, i64)> = links.into_iter().filter(|l| view.sees(l.0)).collect();
    let bodies: HashMap<i64, String> =
        bodies(&mut c, &links.iter().map(|l| l.0).collect::<Vec<_>>()).await?.into_iter().map(|(id, _, body)| (id, body)).collect();
    let mut found = Vec::new();
    for id in links.iter().map(|l| l.1).collect::<BTreeSet<_>>() {
        found.extend(files::load(&mut *c, id).await?);
    }
    found.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let names = names(&mut c, found.iter().map(|f| f.created_by).collect()).await?;
    let out = found.iter().map(|f| {
        let pages: Vec<(bool, Value)> = links
            .iter()
            .filter(|l| l.1 == f.id)
            .map(|(page, _)| {
                let used = bodies.get(page).is_some_and(|b| image_used_in(b, f.id));
                (used, json!({ "id": page, "title": tree.get(*page).map(|p| &p.title), "inUse": used }))
            })
            .collect();
        let mut v = files::meta(f);
        v["uploadedByName"] = json!(f.created_by.and_then(|u| names.get(&u)));
        v["inUse"] = json!(pages.iter().any(|p| p.0));
        v["pages"] = pages.into_iter().map(|p| p.1).collect();
        v
    });
    Ok(Json(out.collect()))
}

/// DELETE /api/wiki/media/{fileId} – only once no page uses the image any more
pub async fn delete_media(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("fileId", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let pages: Vec<i64> = sqlx::query_scalar("SELECT page_id FROM wiki_page_files WHERE file_id = ?").bind(id).fetch_all(&mut *tx).await?;
    // as in the list: an image is there for this person only through pages they see
    let tree = Tree::load(&mut tx).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    if !pages.iter().any(|page| view.sees(*page)) {
        return Err(ApiError::new(404, "Bild nicht gefunden"));
    }
    if pages.iter().any(|page| !view.sees(*page)) {
        return Err(ApiError::new(409, "Das Bild gehört auch zu einer Seite, die du nicht sehen kannst oder die im Papierkorb liegt."));
    }
    let used: Vec<String> = bodies(&mut tx, &pages)
        .await?
        .into_iter()
        .filter(|(_, _, body)| image_used_in(body, id))
        .map(|(_, title, _)| format!("„{title}“"))
        .collect();
    if !used.is_empty() {
        return Err(ApiError::new(409, format!("Das Bild ist noch eingebunden: {}. Bitte dort zuerst entfernen.", used.join(", "))));
    }
    // only the links go; the cleanup of orphaned files removes the file itself
    sqlx::query("DELETE FROM wiki_page_files WHERE file_id = ?").bind(id).execute(&mut *tx).await?;
    let summary = format!("Bild aus der Wiki-Mediathek entfernt (#{id})");
    audit::write(&mut *tx, Some((me.id, &me.name)), "wiki.media.deleted", "file", Some(id.to_string()), &summary).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/wiki/{id}
pub async fn get(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    Ok(Json(detail(&state, &db, &me, &p, path_int("id", &id)?).await?))
}

/// POST /api/wiki
pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Response, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.edit").await?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let parent = parent_id(&o)?.flatten();
    let title = o.text("title", 1, 200, "Titel fehlt")?;
    let text = page_body(&o)?.unwrap_or_default();
    // only wiki.manage sets rights; otherwise the page inherits them
    let manage = me.can("wiki.manage");
    let audience = opt_audience(&o, "audience")?.filter(|_| manage).unwrap_or_default();
    let edit_audience = opt_audience(&o, "editAudience")?.filter(|_| manage).unwrap_or_default();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    if let Some(parent) = parent {
        view.require(parent)?;
    }
    if !view.creates_under(parent) {
        return Err(ApiError::new(403, "Keine Berechtigung, hier eine Seite anzulegen"));
    }
    let subject = subjects::create(&mut *tx, "wiki_page").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO wiki_pages (subject_id, parent_id, title, body, version, audience_id, edit_audience_id, sort_order, created_by)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?) RETURNING id",
    )
    .bind(subject)
    .bind(parent)
    .bind(&title)
    .bind(&text)
    .bind(save_audience(&mut tx, None, &audience).await?)
    .bind(save_audience(&mut tx, None, &edit_audience).await?)
    .bind(tree.children(parent).map(|x| x.sort_order + 1).max().unwrap_or(0))
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    add_revision(&mut tx, id, 1, (&title, &text, Some("Seite angelegt")), me.id).await?;
    log(&mut tx, &me, "wiki.created", id, Some(subject), &format!("Wiki-Seite angelegt: {title}")).await?;
    tx.commit().await?;
    subjects::watch(&db, subject, &[me.id], "autor").await?;
    Ok((StatusCode::CREATED, Json(detail(&state, &db, &me, &p, id).await?)).into_response())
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
    audit::Entry { actor, action, entity_type: "wiki_page", entity_id: Some(id.to_string()), subject_id, summary, changes: None }
        .write(c)
        .await
}

/// Stores title and content as version `next`
async fn store(
    c: &mut SqliteConnection,
    id: i64,
    next: i64,
    (title, body, summary): (&str, &str, Option<&str>),
    me: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE wiki_pages SET title = ?, body = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?")
        .bind(title)
        .bind(body)
        .bind(next)
        .bind(me)
        .bind(iso_now())
        .bind(id)
        .execute(&mut *c)
        .await?;
    add_revision(c, id, next, (title, body, summary), me).await
}

/// PUT /api/wiki/{id} – `baseVersion` must be the current version, otherwise someone else saved in between (409).
/// `autosave`: the editor saves by itself while somebody writes; see `continues` and `notify_settled`.
pub async fn update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let title = o.text("title", 1, 200, "Titel fehlt")?;
    let text = page_body(&o)?.ok_or_else(|| invalid("body", "Text erwartet"))?;
    let base = required_id(&o, "baseVersion")?;
    let summary = empty_to_null(o.opt_text("summary", 300)?.flatten());
    let autosave = o.opt_bool("autosave")?.unwrap_or(false);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let pg = View { tree: &tree, user: &me, p: &p }.require_editable(id)?.clone();
    if base != pg.version {
        return Err(ApiError::new(
            409,
            "Die Seite wurde inzwischen von jemand anderem geändert. Bitte die Änderungen vergleichen und erneut speichern.",
        ));
    }
    let current: String = sqlx::query_scalar("SELECT body FROM wiki_pages WHERE id = ?").bind(id).fetch_one(&mut *tx).await?;
    if pg.title != title || current != text {
        let next = pg.version + 1;
        if autosave && summary.is_none() && continues(&mut tx, id, pg.version, me.id).await? {
            // the number goes up all the same: other editors notice by it that the text has changed
            sqlx::query("DELETE FROM wiki_revisions WHERE page_id = ? AND version = ?").bind(id).bind(pg.version).execute(&mut *tx).await?;
        }
        store(&mut tx, id, next, (&title, &text, summary.as_deref()), me.id).await?;
        tx.commit().await?;
        if autosave {
            state.wiki_unsettled.saved(id, &me, Instant::now());
        } else {
            state.wiki_unsettled.forget(id, me.id);
            let note = summary.unwrap_or_else(|| format!("Version {next}"));
            notify_changed(&state, &db, (id, pg.subject_id, &title), (me.id, &me.name), note).await?;
        }
        if let Some(s) = pg.subject_id {
            subjects::watch(&db, s, &[me.id], "beteiligt").await?;
        }
    } else {
        tx.rollback().await?;
    }
    Ok(Json(detail(&state, &db, &me, &p, id).await?))
}

/// POST /api/wiki/{id}/editing – the editor is open (every 20 s) or was closed; answers with others editing now
pub async fn editing(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let id = path_int("id", &id)?;
    let active = Obj(&validate::object(body)?).opt_bool("active")?.unwrap_or(true);
    let tree = Tree::load(&mut *db.acquire().await?).await?;
    let version = View { tree: &tree, user: &me, p: &p }.require_editable(id)?.version;
    let now = Instant::now();
    state.wiki_editors.mark(id, &me, active, now);
    Ok(Json(json!({ "editingBy": state.wiki_editors.others(id, me.id, now), "version": version })))
}

/// PATCH /api/wiki/{id}/settings – place, rights, and whether new pages can start from it
pub async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let parent = parent_id(&o)?;
    let sort_order = o.opt_id("sortOrder")?;
    let audience = opt_audience(&o, "audience")?;
    let edit_audience = opt_audience(&o, "editAudience")?;
    let is_template = o.opt_bool("isTemplate")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    let pg = view.require(id)?;
    if let Some(Some(parent)) = parent {
        view.require_parent(parent, id)?;
    }
    let mut ids = [pg.audience_id, pg.edit_audience_id];
    for (slot, rules) in ids.iter_mut().zip([audience, edit_audience]) {
        if let Some(rules) = rules {
            *slot = save_audience(&mut tx, *slot, &rules).await?;
        }
    }
    sqlx::query("UPDATE wiki_pages SET parent_id = ?, sort_order = ?, audience_id = ?, edit_audience_id = ?, is_template = ? WHERE id = ?")
        .bind(parent.unwrap_or(pg.parent_id))
        .bind(sort_order.unwrap_or(pg.sort_order))
        .bind(ids[0])
        .bind(ids[1])
        .bind(is_template.unwrap_or(pg.is_template))
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for (old, new) in [pg.audience_id, pg.edit_audience_id].into_iter().zip(ids) {
        if new.is_none() {
            drop_audience(&mut *tx, old).await?;
        }
    }
    let summary = format!("Wiki-Seite verschoben bzw. Rechte geändert: {}", pg.title);
    log(&mut tx, &me, "wiki.settings", id, pg.subject_id, &summary).await?;
    tx.commit().await?;
    Ok(Json(detail(&state, &db, &me, &p, id).await?))
}

/// POST /api/wiki/{id}/move – drag and drop in the tree: below `parentId`, before `beforeId` or at the end. All
/// siblings are renumbered.
pub async fn move_page(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let o = Obj(&m);
    let parent = parent_id(&o)?.ok_or_else(|| invalid("parentId", "Ganze Zahl erwartet"))?;
    let before = o.opt_nullable_int("beforeId", i64::MIN, i64::MAX)?.flatten();
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    let pg = view.require(id)?;
    if let Some(parent) = parent {
        view.require_parent(parent, id)?;
    }
    // all siblings in their order, including those this person cannot see
    let mut order: Vec<i64> = tree.children(parent).map(|x| x.id).filter(|x| *x != id).collect();
    let at = match before {
        None => order.len(),
        Some(b) => order.iter().position(|x| *x == b).ok_or_else(|| ApiError::new(400, "Die Zielposition gibt es nicht mehr"))?,
    };
    order.insert(at, id);
    sqlx::query("UPDATE wiki_pages SET parent_id = ? WHERE id = ?").bind(parent).bind(id).execute(&mut *tx).await?;
    for (i, page) in order.iter().enumerate() {
        sqlx::query("UPDATE wiki_pages SET sort_order = ? WHERE id = ?").bind(i as i64).bind(page).execute(&mut *tx).await?;
    }
    if pg.parent_id != parent {
        let target = parent.and_then(|p| tree.get(p)).map_or("oberste Ebene", |p| p.title.as_str());
        log(&mut tx, &me, "wiki.moved", id, pg.subject_id, &format!("Wiki-Seite verschoben: {} → {target}", pg.title)).await?;
    }
    tx.commit().await?;
    Ok(Json(detail(&state, &db, &me, &p, id).await?))
}

/// DELETE /api/wiki/{id} – into the trash; only pages without subpages
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let pg = View { tree: &tree, user: &me, p: &p }.require(id)?;
    if tree.children(Some(id)).next().is_some() {
        return Err(ApiError::new(409, "Die Seite hat noch Unterseiten"));
    }
    sqlx::query("UPDATE wiki_pages SET deleted_at = ?, deleted_by = ? WHERE id = ?")
        .bind(iso_now())
        .bind(me.id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    log(&mut tx, &me, "wiki.trashed", id, pg.subject_id, &format!("Wiki-Seite in den Papierkorb gelegt: {}", pg.title)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

// --- Trash ----------------------------------------------------------------------------------

/// Days a page stays in the trash
const TRASH_DAYS: i64 = 30;

/// A page in the trash that this person would see if it were not there
fn trashed<'a>(view: &View<'a>, id: i64) -> Result<&'a Page, ApiError> {
    view.require(id).ok().filter(|pg| pg.deleted_at.is_some()).ok_or_else(|| ApiError::new(404, "Seite nicht im Papierkorb"))
}

/// GET /api/wiki/trash – newest first
pub async fn trash(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let mut c = db.acquire().await?;
    let tree = Tree::load_with(&mut c, true).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    type Row = (i64, String, Option<String>);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT w.id, date(w.deleted_at, ?), u.name FROM wiki_pages w LEFT JOIN users u ON u.id = w.deleted_by
         WHERE w.deleted_at IS NOT NULL ORDER BY w.deleted_at DESC, w.id DESC",
    )
    .bind(format!("+{TRASH_DAYS} days"))
    .fetch_all(&mut *c)
    .await?;
    let out = rows.into_iter().filter(|r| view.sees(r.0)).filter_map(|(id, until, by)| {
        let pg = tree.get(id)?;
        let parent = pg.parent_id.and_then(|x| tree.get(x)).map(|x| &x.title);
        Some(json!({
            "id": id, "title": pg.title, "parentTitle": parent, "deletedAt": pg.deleted_at, "deletedByName": by, "keptUntil": until,
        }))
    });
    Ok(Json(out.collect()))
}

/// POST /api/wiki/trash/{id}/restore – back to its place. The page above has to be there: at another place the page would
/// get other rights.
pub async fn restore_from_trash(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load_with(&mut tx, true).await?;
    let pg = trashed(&View { tree: &tree, user: &me, p: &p }, id)?;
    if let Some(parent) = pg.parent_id.and_then(|x| tree.get(x)).filter(|x| x.deleted_at.is_some()) {
        return Err(ApiError::new(409, format!("Bitte zuerst die Seite darüber wiederherstellen: „{}“", parent.title)));
    }
    sqlx::query("UPDATE wiki_pages SET deleted_at = NULL, deleted_by = NULL WHERE id = ?").bind(id).execute(&mut *tx).await?;
    let summary = format!("Wiki-Seite aus dem Papierkorb geholt: {}", pg.title);
    log(&mut tx, &me, "wiki.untrashed", id, pg.subject_id, &summary).await?;
    tx.commit().await?;
    Ok(Json(detail(&state, &db, &me, &p, id).await?))
}

/// DELETE /api/wiki/trash/{id} – for good, with all versions and comments
pub async fn delete_from_trash(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.manage").await?;
    let id = path_int("id", &id)?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load_with(&mut tx, true).await?;
    let pg = trashed(&View { tree: &tree, user: &me, p: &p }, id)?;
    if tree.children(Some(id)).next().is_some() {
        return Err(ApiError::new(409, "Im Papierkorb liegen noch Unterseiten dieser Seite"));
    }
    sqlx::query("DELETE FROM wiki_pages WHERE id = ?").bind(id).execute(&mut *tx).await?;
    log(&mut tx, &me, "wiki.deleted", id, None, &format!("Wiki-Seite gelöscht: {}", pg.title)).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes for good what has been in the trash for 30 days. Subpages first; they got there before the page above.
pub async fn empty_trash(db: &SqlitePool, today: jiff::civil::Date) -> Result<u64, sqlx::Error> {
    let mut deleted = 0;
    loop {
        let n = sqlx::query(
            "DELETE FROM wiki_pages WHERE date(deleted_at, ?) < ? AND id NOT IN (SELECT parent_id FROM wiki_pages WHERE parent_id IS NOT NULL)",
        )
        .bind(format!("+{TRASH_DAYS} days"))
        .bind(today.to_string())
        .execute(db)
        .await?
        .rows_affected();
        if n == 0 {
            return Ok(deleted);
        }
        deleted += n;
    }
}

// --- Links to records -------------------------------------------------------------------------

/// POST /api/wiki/link-labels {links} – title and address of the tasks, events and documents behind links such as
/// `aufgabe:12`, checked like the page they belong to. What is missing in the answer does not exist or is not for this
/// person; the answer does not say which.
pub async fn link_labels(State(state): State<AppState>, headers: HeaderMap, body: Body) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, _) = enter(&state, &db, &headers, "wiki.view").await?;
    let links = Obj(&validate::object(body)?).opt_str_array("links")?.unwrap_or_default();
    if links.len() > 500 {
        return Err(invalid("links", "Höchstens 500 Verweise"));
    }
    let mut out = Vec::new();
    for kind in RECORDS {
        let ids: HashSet<i64> = links.iter().filter_map(|l| reference(l)).filter(|r| r.0 == kind).map(|r| r.1).collect();
        if ids.is_empty() {
            continue;
        }
        for h in search::records(&db, kind, &me, &ids).await? {
            out.push(json!({ "target": format!("{kind}:{}", h.id), "title": h.title, "link": h.link }));
        }
    }
    Ok(Json(Value::Array(out)))
}

// --- Versions -------------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Revision {
    version: i64,
    title: String,
    body: String,
    summary: Option<String>,
    author_id: Option<i64>,
    created_at: String,
}

async fn revision(c: &mut SqliteConnection, page_id: i64, version: i64) -> Result<Revision, ApiError> {
    sqlx::query_as("SELECT version, title, body, summary, author_id, created_at FROM wiki_revisions WHERE page_id = ? AND version = ?")
        .bind(page_id)
        .bind(version)
        .fetch_optional(c)
        .await?
        .ok_or_else(|| ApiError::new(404, "Version nicht gefunden"))
}

/// GET /api/wiki/{id}/revisions – newest first, without content
pub async fn revisions(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let id = path_int("id", &id)?;
    let mut c = db.acquire().await?;
    let tree = Tree::load(&mut c).await?;
    View { tree: &tree, user: &me, p: &p }.require(id)?;
    type Row = (i64, String, Option<String>, Option<String>, String);
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT r.version, r.title, r.summary, u.name, r.created_at FROM wiki_revisions r LEFT JOIN users u ON u.id = r.author_id
         WHERE r.page_id = ? ORDER BY r.version DESC",
    )
    .bind(id)
    .fetch_all(&mut *c)
    .await?;
    let out = rows.into_iter().map(|(version, title, summary, author, at)| {
        json!({ "version": version, "title": title, "summary": summary, "createdAt": at, "authorName": author })
    });
    Ok(Json(out.collect()))
}

/// GET /api/wiki/{id}/revisions/{version}
pub async fn get_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, version)): Path<(String, String)>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let (id, version) = (path_int("id", &id)?, path_int("version", &version)?);
    let mut c = db.acquire().await?;
    let tree = Tree::load(&mut c).await?;
    View { tree: &tree, user: &me, p: &p }.require(id)?;
    let r = revision(&mut c, id, version).await?;
    let author = names(&mut c, vec![r.author_id]).await?.into_values().next();
    Ok(Json(json!({
        "version": r.version, "title": r.title, "body": r.body, "summary": r.summary, "createdAt": r.created_at, "authorName": author,
    })))
}

/// POST /api/wiki/{id}/restore – an older version becomes a new version with the old content
pub async fn restore(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let id = path_int("id", &id)?;
    let m = validate::object(body)?;
    let (version, base) = (required_id(&Obj(&m), "version")?, required_id(&Obj(&m), "baseVersion")?);
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let pg = View { tree: &tree, user: &me, p: &p }.require_editable(id)?;
    if base != pg.version {
        return Err(ApiError::new(409, "Die Seite wurde inzwischen geändert. Bitte neu laden."));
    }
    let r = revision(&mut tx, id, version).await?;
    let last: Option<i64> =
        sqlx::query_scalar("SELECT max(version) FROM wiki_revisions WHERE page_id = ?").bind(id).fetch_one(&mut *tx).await?;
    let summary = format!("Version {version} wiederhergestellt");
    store(&mut tx, id, last.unwrap_or(pg.version) + 1, (&r.title, &r.body, Some(&summary)), me.id).await?;
    log(&mut tx, &me, "wiki.restored", id, pg.subject_id, &format!("Wiki-Seite „{}“: {summary}", r.title)).await?;
    tx.commit().await?;
    notify_changed(&state, &db, (id, pg.subject_id, &r.title), (me.id, &me.name), summary).await?;
    Ok(Json(detail(&state, &db, &me, &p, id).await?))
}

/// POST /api/wiki/{id}/images – adds an image to the page, freshly uploaded or from the media library; the editor
/// then inserts the Markdown link
pub async fn add_image(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body,
) -> Result<Response, ApiError> {
    let db = state.db().await;
    let (me, p) = enter(&state, &db, &headers, "wiki.view").await?;
    let id = path_int("id", &id)?;
    let file_id = required_id(&Obj(&validate::object(body)?), "fileId")?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let tree = Tree::load(&mut tx).await?;
    let view = View { tree: &tree, user: &me, p: &p };
    view.require_editable(id)?;
    let missing = || ApiError::new(400, "Bitte zuerst das Bild hochladen");
    let f = files::load(&mut *tx, file_id).await?.ok_or_else(missing)?;
    // an own upload not used anywhere yet, or an image of a page this person may see
    let fresh = f.created_by == Some(me.id) && !files::is_used(&mut *tx, file_id).await?;
    let on: Vec<i64> =
        sqlx::query_scalar("SELECT page_id FROM wiki_page_files WHERE file_id = ?").bind(file_id).fetch_all(&mut *tx).await?;
    if !fresh && !on.iter().any(|x| view.sees(*x)) {
        return Err(missing());
    }
    if !f.content_type.starts_with("image/") {
        return Err(ApiError::new(400, "Nur Bilder können in eine Seite eingefügt werden"));
    }
    sqlx::query("INSERT INTO wiki_page_files (page_id, file_id) VALUES (?, ?) ON CONFLICT DO NOTHING")
        .bind(id)
        .bind(file_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(files::meta(&f))).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_and_images() {
        let body = "[[Telefonliste]] und [[Eis|Eis essen]], nicht [[a\nb]], [[]], [[x|]], [[offen], [[[Drei]]";
        assert_eq!(wiki_links(body).collect::<Vec<_>>(), ["Telefonliste", "Eis", "[Drei"]);
        assert!(image_used_in("![a](/api/files/12)", 12) && image_used_in("/api/files/123 /api/files/12?inline=1", 12));
        assert!(!image_used_in("/api/files/123", 12));
    }

    #[test]
    fn excerpt() {
        assert_eq!(snippet("# Hallo **Welt**\n![Bild](/api/files/3?inline=1) Ende", "x").as_deref(), Some("Hallo Welt ! Bild Ende"));
        assert_eq!(snippet("", "x"), None);
        let long = format!("{}Schlüssel {}", "a ".repeat(60), "b ".repeat(100));
        let s = snippet(&long, "SCHLÜSSEL liegt").unwrap();
        assert!(s.starts_with('…') && s.ends_with('…') && s.contains("Schlüssel") && s.chars().count() == 142, "{s}");
    }

    fn user(id: i64) -> SessionUser {
        SessionUser { id, email: String::new(), name: format!("u{id}"), roles: vec![], permissions: vec!["wiki.view"], is_service: false }
    }

    #[test]
    fn references() {
        assert_eq!(reference("aufgabe:12"), Some(("aufgabe", 12)));
        assert_eq!(reference(" wiki:3 "), Some(("wiki", 3)));
        for none in ["kind:1", "aufgabe:", "aufgabe:x", "aufgabe:-1", "Aufgabe 12", "aufgabe:99999999999999999999"] {
            assert_eq!(reference(none), None, "{none}");
        }
        assert!(
            leads_to("wiki:3", 3, "eis") && leads_to("Eis ", 3, "eis") && !leads_to("wiki:4", 3, "eis") && !leads_to("aufgabe:3", 3, "eis")
        );
        assert_eq!(without_references("Siehe [[aufgabe:12]] und [[termin:3|Fest]], [[Eis]] [[x"), "Siehe  und Fest, [[Eis]] [[x");
        assert_eq!(wiki_links(r"| [[Eis\|essen]] |").collect::<Vec<_>>(), ["Eis"]);
    }

    #[test]
    fn settling() {
        let (u, t, min) = (Unsettled::default(), Instant::now(), Duration::from_secs(60));
        u.saved(1, &user(1), t);
        u.saved(2, &user(1), t);
        u.saved(1, &user(1), t + 2 * min); // still writing
        assert_eq!(u.take(SETTLED, t + 5 * min), [(2, 1, "u1".to_string())]);
        assert_eq!(u.take(SETTLED, t + 7 * min), [(1, 1, "u1".to_string())]);
        u.saved(1, &user(1), t);
        u.forget(1, 1);
        assert!(u.take(Duration::ZERO, t).is_empty());
    }

    #[test]
    fn editors_expire() {
        let (e, t) = (Editors::default(), Instant::now());
        e.mark(1, &user(1), true, t);
        e.mark(1, &user(2), true, t + Duration::from_secs(30));
        assert_eq!(e.others(1, 2, t + Duration::from_secs(45)), json!([{ "id": 1, "name": "u1" }]));
        assert_eq!(e.others(1, 3, t + Duration::from_secs(46)), json!([{ "id": 2, "name": "u2" }]));
        e.mark(1, &user(2), false, t + Duration::from_secs(47));
        assert_eq!(e.others(1, 3, t + Duration::from_secs(47)), json!([]));
    }

    /// Rights come from the nearest page above with an audience; a hidden page hides everything below it
    #[test]
    fn inherited_rights() {
        let page = |id, parent_id, audience_id, created_by| Page {
            id,
            subject_id: None,
            parent_id,
            title: String::new(),
            version: 1,
            audience_id,
            edit_audience_id: None,
            sort_order: 0,
            created_by,
            updated_at: None,
            created_at: String::new(),
            is_template: false,
            deleted_at: None,
        };
        let pages = vec![page(1, None, Some(10), None), page(2, Some(1), None, Some(8)), page(3, Some(2), Some(11), None)];
        let rules = HashMap::from([(10, vec![Rule::Person(7)]), (11, vec![Rule::All])]);
        let tree = Tree { index: pages.iter().enumerate().map(|(i, p)| (p.id, i)).collect(), pages, rules };
        for (id, want) in [(7, [true, true, true]), (8, [false, false, false])] {
            let (user, p) = (user(id), Principals { user_id: id, ..Default::default() });
            let view = View { tree: &tree, user: &user, p: &p };
            assert_eq!([1, 2, 3].map(|x| view.sees(x)), want, "user {id}");
        }
        assert_eq!(tree.breadcrumb(3).iter().map(|p| p.id).collect::<Vec<_>>(), [1, 2]);
        assert!(!tree.breadcrumb(3).is_empty() && tree.effective(2, Access::Read) == Some(&[Rule::Person(7)][..]));
    }
}
