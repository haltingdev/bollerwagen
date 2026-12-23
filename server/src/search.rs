//! Search over all areas with an index (ADR 12).
//!
//! Each kind has an entry in `SOURCES`, an arm in `index_entries` (what can be searched: only what everybody sees who
//! may see the entry) and one in `hits` (checks the permissions like the page it belongs to). The index only proposes
//! candidates, so the search never shows more than the page.
//!
//! Index: SQLite FTS5 with the trigram tokenizer over folded text. Search words from three characters on also find
//! parts of words, shorter ones only beginnings; without a hit the search is fuzzy, by common trigrams.
//!
//! Keeping it current: triggers note changed tables in `search_dirty`; before each search and every minute the kinds
//! concerned are brought up to date. The first access after the start compares everything.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use axum::Json;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use base64::Engine;
use icu_collator::{Collator, CollatorBorrowed, options::CollatorOptions};
use serde::Deserialize;
use serde_json::{Value, json};
use sha1::{Digest, Sha1};
use sqlx::{AssertSqlSafe, SqlitePool};
use tokio::sync::Mutex;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::auth::{SessionUser, require_user};
use crate::validate::invalid;
use crate::{ApiError, AppState, admissions, announcements, audit, documents, duties, events, families, people, settings, tasks, wiki};

/// A kind that can be searched
struct Source {
    kind: &'static str,
    label: &'static str,
    /// tables whose changes concern the entries (also names from linked tables)
    tables: &'static [&'static str],
    /// entries are only added, never changed: only new rows are loaded
    append_only: bool,
    /// keep the order of the source instead of the alphabet when the score is equal
    keep_order: bool,
    /// comes after all other groups, even with a better score
    secondary: bool,
}

/// The order decides between groups that are otherwise equal
const SOURCES: &[Source] = &[
    Source {
        kind: "kind",
        label: "Kinder",
        tables: &["children", "pickup_persons"],
        append_only: false,
        keep_order: false,
        secondary: false,
    },
    Source { kind: "person", label: "Personen", tables: &["users"], append_only: false, keep_order: false, secondary: false },
    Source {
        kind: "familie",
        label: "Familien",
        tables: &["families", "family_members", "family_children", "users", "children"],
        append_only: false,
        keep_order: false,
        secondary: false,
    },
    Source { kind: "termin", label: "Termine", tables: &["events", "event_tags"], append_only: false, keep_order: false, secondary: false },
    Source {
        kind: "mitteilung",
        label: "Mitteilungen",
        tables: &["announcements"],
        append_only: false,
        keep_order: false,
        secondary: false,
    },
    Source { kind: "aufgabe", label: "Aufgaben", tables: &["tasks", "projects"], append_only: false, keep_order: false, secondary: false },
    Source { kind: "projekt", label: "Projekte", tables: &["projects"], append_only: false, keep_order: false, secondary: false },
    Source {
        kind: "dienst",
        label: "Familiendienste",
        tables: &["duty_slots", "duty_types", "groups", "duty_assignments", "families"],
        append_only: false,
        keep_order: true,
        secondary: false,
    },
    Source {
        kind: "stundenkonto",
        label: "Stundenkonten",
        tables: &["families", "family_members", "family_children", "users", "children"],
        append_only: false,
        keep_order: false,
        secondary: false,
    },
    Source { kind: "wiki", label: "Wiki", tables: &["wiki_pages"], append_only: false, keep_order: false, secondary: false },
    Source {
        kind: "dokument",
        label: "Dokumente",
        tables: &["documents", "document_versions", "files"],
        append_only: false,
        keep_order: false,
        secondary: false,
    },
    Source { kind: "ordner", label: "Ordner", tables: &["folders"], append_only: false, keep_order: false, secondary: false },
    Source { kind: "bewerbung", label: "Bewerbungen", tables: &["applications"], append_only: false, keep_order: false, secondary: false },
    Source { kind: "protokoll", label: "Protokoll", tables: &["audit_log"], append_only: true, keep_order: true, secondary: true },
];

/// An entry that can be searched: title and further fields
pub struct Doc {
    pub id: i64,
    pub title: String,
    pub text: Vec<Option<String>>,
}

pub struct Hit {
    pub id: i64,
    pub title: String,
    pub subtitle: Option<String>,
    pub link: String,
}

/// The search words, for sources that check a hit against single fields themselves
pub struct Terms<'a> {
    pub text: &'a str,
    words: &'a [String],
    fuzzy: bool,
}

impl Terms<'_> {
    /// Does every search word match these fields?
    pub fn matches<'b>(&self, fields: impl IntoIterator<Item = &'b str>) -> bool {
        let words: Vec<String> = fields.into_iter().flat_map(words_of).collect();
        let joined = format!(" {} ", words.join(" "));
        !self.words.is_empty() && self.words.iter().all(|t| term_hits(t, &words, &joined, self.fuzzy))
    }
}

/// All entries of a kind; with `append_only` only those with an id above `after`
async fn index_entries(db: &SqlitePool, kind: &str, after: i64) -> Result<Vec<Doc>, sqlx::Error> {
    match kind {
        "kind" => families::child_documents(db).await,
        "person" => people::search_documents(db).await,
        "familie" => families::family_documents(db).await,
        "termin" => events::search_documents(db).await,
        "mitteilung" => announcements::search_documents(db).await,
        "dokument" => documents::search_documents(db).await,
        "ordner" => documents::folder_documents(db).await,
        "aufgabe" => tasks::task_documents(db).await,
        "projekt" => tasks::project_documents(db).await,
        "dienst" => duties::slot_documents(db).await,
        "stundenkonto" => families::family_documents(db).await,
        "wiki" => wiki::search_documents(db).await,
        "bewerbung" => admissions::documents(db).await,
        "protokoll" => audit::search_documents(db, after).await,
        _ => Ok(vec![]),
    }
}

/// Hits of a kind among the candidates `ids`: only what the person may see
async fn hits(db: &SqlitePool, kind: &str, me: &SessionUser, terms: &Terms<'_>, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    match kind {
        "kind" => families::child_hits(db, me, terms, ids).await,
        "person" => people::search_hits(db, me, ids).await,
        "familie" => families::family_hits(db, me, ids).await,
        "termin" if settings::module_on(db, "termine").await? => events::search_hits(db, me, ids).await,
        "mitteilung" if settings::module_on(db, "mitteilungen").await? => announcements::search_hits(db, me, ids).await,
        "dokument" if settings::module_on(db, "dokumente").await? => documents::search_hits(db, me, ids).await,
        "ordner" if settings::module_on(db, "dokumente").await? => documents::folder_hits(db, me, ids).await,
        "aufgabe" if settings::module_on(db, "aufgaben").await? => tasks::task_hits(db, me, ids).await,
        "projekt" if settings::module_on(db, "aufgaben").await? => tasks::project_hits(db, me, ids).await,
        "dienst" if settings::module_on(db, "elterndienste").await? => duties::slot_hits(db, me, ids).await,
        "stundenkonto" if settings::module_on(db, "elterndienste").await? => duties::account_hits(db, me, ids).await,
        "wiki" if settings::module_on(db, "wiki").await? => wiki::search_hits(db, me, terms.text, ids).await,
        "bewerbung" if settings::module_on(db, "akquise").await? => admissions::hits(db, me, ids).await,
        "protokoll" => audit::search_hits(db, me, ids).await,
        _ => Ok(vec![]),
    }
}

/// Entries by their ids, only those the person may see: for links from other areas. Only for kinds whose `hits` do not
/// look at the search words.
pub async fn records(db: &SqlitePool, kind: &str, me: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    hits(db, kind, me, &Terms { text: "", words: &[], fuzzy: false }, ids).await
}

// --- Text -------------------------------------------------------------------------------

/// Lower case, ß → ss, letters with accents and umlauts to their base letter (müller ≙ muller)
pub fn fold(s: &str) -> String {
    s.to_lowercase().replace('ß', "ss").nfkd().filter(|c| !is_combining_mark(*c)).collect()
}

/// Words of a text (folded); hyphens, punctuation and @ separate
fn words_of(s: &str) -> Vec<String> {
    fold(s).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from).collect()
}

/// Shorter search words only match beginnings of words, longer ones also parts
const MIN_INFIX: usize = 3;
/// Share of the trigrams of the search word that occur in the word; from 0.6 on it counts as a typing error
const FUZZY_MIN: f64 = 0.6;

fn len(s: &str) -> usize {
    s.chars().count()
}

fn trigrams(w: &str) -> BTreeSet<String> {
    let c: Vec<char> = w.chars().collect();
    c.windows(3).map(|g| g.iter().collect()).collect()
}

fn similar(term: &str, word: &str) -> bool {
    let t = trigrams(term);
    if t.len() < 2 {
        return false;
    }
    let w = trigrams(word);
    t.intersection(&w).count() as f64 / t.len() as f64 >= FUZZY_MIN
}

/// Does a search word match the words of a text?
fn term_hits(term: &str, words: &[String], joined: &str, fuzzy: bool) -> bool {
    if len(term) < MIN_INFIX {
        return words.iter().any(|w| w.starts_with(term));
    }
    joined.contains(term) || (fuzzy && len(term) > MIN_INFIX && words.iter().any(|w| similar(term, w)))
}

/// German sort order, as in the web app
pub fn compare_de(a: &str, b: &str) -> std::cmp::Ordering {
    static COLLATOR: LazyLock<CollatorBorrowed<'static>> =
        LazyLock::new(|| Collator::try_new(icu_locale_core::locale!("de").into(), CollatorOptions::default()).expect("collation de"));
    COLLATOR.compare(a, b)
}

// --- Index ------------------------------------------------------------------------------

/// Raise when structure or folding change: the index is then built anew
const INDEX_VERSION: &str = "1";
/// A source checks at most this many candidates per kind (audit log: the newest)
const CANDIDATES_PER_KIND: usize = 500;

/// Has this process prepared the index? The lock allows only one update at a time. While it runs, this is `false`: if
/// it breaks off (error, request cancelled by the browser), the next access compares everything.
#[derive(Default)]
pub struct Index(Mutex<bool>);

impl Index {
    /// Test server: new database
    pub async fn reset(&self) {
        *self.0.lock().await = false;
    }
}

/// Stored form: folded words with a space in front, so that `LIKE '% mi%'` finds beginnings of words
fn norm<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
    let joined = parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ");
    format!(" {} ", words_of(&joined).join(" "))
}

/// Tables whose changes concern the kinds of this server
fn own_tables() -> BTreeSet<&'static str> {
    SOURCES.iter().flat_map(|s| s.tables.iter().copied()).collect()
}

/// `'a','b'` for `IN (…)`, only for the fixed names from `SOURCES`
fn in_list(names: &BTreeSet<&str>) -> String {
    names.iter().map(|n| format!("'{n}'")).collect::<Vec<_>>().join(",")
}

/// Creates tables and triggers. Only touches what belongs to the kinds in `SOURCES`: during an update another version
/// with other kinds may use the same database for a moment. Only a new `INDEX_VERSION` builds everything anew.
async fn prepare(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)").execute(&mut *tx).await?;
    let version: Option<String> =
        sqlx::query_scalar("SELECT value FROM search_meta WHERE key = 'version'").fetch_optional(&mut *tx).await?;
    if version.as_deref() != Some(INDEX_VERSION) {
        for sql in [
            "DROP TABLE IF EXISTS search_fts",
            "DROP TABLE IF EXISTS search_docs",
            "DROP TABLE IF EXISTS search_dirty",
            "CREATE TABLE search_docs (rowid INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref_id INTEGER NOT NULL, sig TEXT NOT NULL, UNIQUE (kind, ref_id))",
            "CREATE VIRTUAL TABLE search_fts USING fts5(title, body, tokenize = 'trigram')",
            "CREATE TABLE search_dirty (tbl TEXT PRIMARY KEY)",
        ] {
            sqlx::query(sql).execute(&mut *tx).await?;
        }
        sqlx::query("INSERT INTO search_meta (key, value) VALUES ('version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
            .bind(INDEX_VERSION)
            .execute(&mut *tx)
            .await?;
    }
    // The triggers of our own tables are created anew, as they can change with the code; others stay
    let tables = own_tables();
    for t in &tables {
        for op in ["insert", "update", "delete"] {
            sqlx::query(AssertSqlSafe(format!("DROP TRIGGER IF EXISTS \"search_dirty_{t}_{op}\""))).execute(&mut *tx).await?;
            sqlx::query(AssertSqlSafe(format!(
                "CREATE TRIGGER \"search_dirty_{t}_{op}\" AFTER {op} ON \"{t}\" BEGIN INSERT INTO search_dirty (tbl) VALUES ('{t}') ON CONFLICT DO NOTHING; END"
            )))
            .execute(&mut *tx)
            .await?;
        }
    }
    // Entries and notes of unknown kinds stay, too; the search never shows them (`run` only goes over `SOURCES`). Our
    // own notes are covered by the full comparison that follows `prepare`.
    sqlx::query(AssertSqlSafe(format!("DELETE FROM search_dirty WHERE tbl IN ({})", in_list(&tables)))).execute(&mut *tx).await?;
    tx.commit().await
}

/// Brings changed kinds up to date (before each search and every minute)
pub async fn refresh(index: &Index, db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut ready = index.0.lock().await;
    if !std::mem::replace(&mut *ready, false) {
        prepare(db).await?;
        sync(db, SOURCES.iter(), true).await?;
    } else {
        // only our own notes, see `prepare`
        let own = in_list(&own_tables());
        let any: bool = sqlx::query_scalar(AssertSqlSafe(format!("SELECT EXISTS (SELECT 1 FROM search_dirty WHERE tbl IN ({own}))")))
            .fetch_one(db)
            .await?;
        if any {
            let dirty: Vec<String> =
                sqlx::query_scalar(AssertSqlSafe(format!("DELETE FROM search_dirty WHERE tbl IN ({own}) RETURNING tbl")))
                    .fetch_all(db)
                    .await?;
            sync(db, SOURCES.iter().filter(|s| s.tables.iter().any(|t| dirty.iter().any(|d| d == t))), false).await?;
        }
    }
    *ready = true;
    Ok(())
}

/// Compares the whole index and merges the FTS segments (deleted contents also disappear physically)
pub async fn rebuild(index: &Index, db: &SqlitePool) -> Result<(), sqlx::Error> {
    let mut ready = index.0.lock().await;
    if !std::mem::replace(&mut *ready, false) {
        prepare(db).await?;
    }
    sync(db, SOURCES.iter(), true).await?;
    sqlx::query("INSERT INTO search_fts (search_fts) VALUES ('optimize')").execute(db).await?;
    *ready = true;
    Ok(())
}

/// Writes entries into the index at once, for kinds that are otherwise only appended to and so never compared again
/// while the server runs. Entries the index does not hold yet are left to the next update.
pub async fn replace(c: &mut sqlx::SqliteConnection, kind: &str, docs: &[Doc]) -> Result<(), sqlx::Error> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'search_docs')")
        .fetch_one(&mut *c)
        .await?;
    if !exists {
        return Ok(());
    }
    for d in docs {
        let rowid: Option<i64> = sqlx::query_scalar("SELECT rowid FROM search_docs WHERE kind = ? AND ref_id = ?")
            .bind(kind)
            .bind(d.id)
            .fetch_optional(&mut *c)
            .await?;
        let Some(rowid) = rowid else { continue };
        let (title, body, sig) = indexed(d);
        sqlx::query("DELETE FROM search_fts WHERE rowid = ?").bind(rowid).execute(&mut *c).await?;
        sqlx::query("UPDATE search_docs SET sig = ? WHERE rowid = ?").bind(sig).bind(rowid).execute(&mut *c).await?;
        sqlx::query("INSERT INTO search_fts (rowid, title, body) VALUES (?, ?, ?)")
            .bind(rowid)
            .bind(title)
            .bind(body)
            .execute(&mut *c)
            .await?;
    }
    Ok(())
}

/// Title and text as the index stores them, and their signature
fn indexed(d: &Doc) -> (String, String, String) {
    let title = norm([d.title.as_str()]);
    let body = norm(d.text.iter().flatten().map(String::as_str));
    let sig = base64::engine::general_purpose::STANDARD
        .encode(Sha1::new().chain_update(&title).chain_update(b"\0").chain_update(&body).finalize());
    (title, body, sig)
}

async fn sync(db: &SqlitePool, sources: impl Iterator<Item = &Source>, full: bool) -> Result<(), sqlx::Error> {
    for s in sources {
        let append = s.append_only && !full;
        let after: i64 = if append {
            sqlx::query_scalar("SELECT coalesce(max(ref_id), 0) FROM search_docs WHERE kind = ?").bind(s.kind).fetch_one(db).await?
        } else {
            0
        };
        // load before the transaction: the database of the test server has only one connection. What changes in
        // between is noted by the trigger for the next time.
        let docs = index_entries(db, s.kind, after).await?;
        let known: HashMap<i64, (i64, String)> = if append {
            HashMap::new()
        } else {
            let rows: Vec<(i64, i64, String)> =
                sqlx::query_as("SELECT ref_id, rowid, sig FROM search_docs WHERE kind = ?").bind(s.kind).fetch_all(db).await?;
            rows.into_iter().map(|(id, rowid, sig)| (id, (rowid, sig))).collect()
        };
        let mut seen = HashSet::new();
        let mut changed = Vec::new();
        for d in &docs {
            seen.insert(d.id);
            let (title, body, sig) = indexed(d);
            let prev = known.get(&d.id);
            if prev.is_none_or(|p| p.1 != sig) {
                changed.push((d.id, prev.map(|p| p.0), title, body, sig));
            }
        }
        let gone: Vec<i64> = known.iter().filter(|(id, _)| !seen.contains(id)).map(|(_, (rowid, _))| *rowid).collect();
        if changed.is_empty() && gone.is_empty() {
            continue;
        }
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        for (id, prev, title, body, sig) in changed {
            let rowid = match prev {
                Some(rowid) => {
                    sqlx::query("DELETE FROM search_fts WHERE rowid = ?").bind(rowid).execute(&mut *tx).await?;
                    sqlx::query("UPDATE search_docs SET sig = ? WHERE rowid = ?").bind(sig).bind(rowid).execute(&mut *tx).await?;
                    rowid
                }
                None => sqlx::query("INSERT INTO search_docs (kind, ref_id, sig) VALUES (?, ?, ?)")
                    .bind(s.kind)
                    .bind(id)
                    .bind(sig)
                    .execute(&mut *tx)
                    .await?
                    .last_insert_rowid(),
            };
            sqlx::query("INSERT INTO search_fts (rowid, title, body) VALUES (?, ?, ?)")
                .bind(rowid)
                .bind(title)
                .bind(body)
                .execute(&mut *tx)
                .await?;
        }
        for rowid in gone {
            sqlx::query("DELETE FROM search_fts WHERE rowid = ?").bind(rowid).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM search_docs WHERE rowid = ?").bind(rowid).execute(&mut *tx).await?;
        }
        tx.commit().await?;
    }
    Ok(())
}

type Candidate = (String, i64);

fn quote(t: &str) -> String {
    format!("\"{}\"", t.replace('"', "\"\""))
}

/// Entries that every search word matches (long ones as a part, short ones as the beginning of a word)
async fn exact_candidates(db: &SqlitePool, terms: &[String]) -> Result<Vec<Candidate>, sqlx::Error> {
    let (short, long): (Vec<&String>, Vec<&String>) = terms.iter().partition(|t| len(t) < MIN_INFIX);
    let mut conds = Vec::new();
    let mut params = Vec::new();
    if !long.is_empty() {
        conds.push("search_fts MATCH ?");
        params.push(long.iter().map(|t| quote(t)).collect::<Vec<_>>().join(" AND "));
    }
    for s in short {
        conds.push("(f.title LIKE ? OR f.body LIKE ?)");
        params.extend([format!("% {s}%"), format!("% {s}%")]);
    }
    let sql = format!(
        "SELECT d.kind, d.ref_id FROM search_fts f JOIN search_docs d ON d.rowid = f.rowid WHERE {} ORDER BY d.kind, d.ref_id DESC",
        conds.join(" AND ")
    );
    let mut q = sqlx::query_as(AssertSqlSafe(sql));
    for p in params {
        q = q.bind(p);
    }
    q.fetch_all(db).await
}

/// Fuzzy: entries with common trigrams, checked here against every search word
async fn fuzzy_candidates(db: &SqlitePool, terms: &[String]) -> Result<Vec<Candidate>, sqlx::Error> {
    let grams: BTreeSet<String> = terms.iter().filter(|t| len(t) > MIN_INFIX).flat_map(|t| trigrams(t)).collect();
    if grams.is_empty() {
        return Ok(vec![]);
    }
    let rows: Vec<(String, i64, String, String)> =
        sqlx::query_as("SELECT d.kind, d.ref_id, f.title, f.body FROM search_fts f JOIN search_docs d ON d.rowid = f.rowid WHERE search_fts MATCH ? ORDER BY d.kind, d.ref_id DESC LIMIT 5000")
            .bind(grams.iter().map(|g| quote(g)).collect::<Vec<_>>().join(" OR "))
            .fetch_all(db)
            .await?;
    Ok(rows
        .into_iter()
        .filter(|(_, _, title, body)| {
            let joined = format!("{title}{body}");
            let words: Vec<String> = joined.split_whitespace().map(String::from).collect();
            terms.iter().all(|t| term_hits(t, &words, &joined, true))
        })
        .map(|(kind, id, _, _)| (kind, id))
        .collect())
}

// --- Query --------------------------------------------------------------------------------

/// Score (smaller is better): title begins with the search text > all words at the beginning of words in the title >
/// in the title > only in other fields > fuzzy in the title > fuzzy in other fields
fn score(title: &str, terms: &[String], fuzzy: bool) -> u8 {
    let words = words_of(title);
    let joined = words.join(" ");
    let starts = |t: &String| words.iter().any(|w| w.starts_with(t.as_str()));
    if fuzzy {
        let padded = format!(" {joined} ");
        return if terms.iter().all(|t| term_hits(t, &words, &padded, true)) { 4 } else { 5 };
    }
    if joined.starts_with(&terms.join(" ")) {
        0
    } else if terms.iter().all(starts) {
        1
    } else if terms.iter().all(|t| if len(t) < MIN_INFIX { starts(t) } else { joined.contains(t.as_str()) }) {
        2
    } else {
        3
    }
}

/// Scored hits per kind, best group first, secondary ones last
async fn run(
    db: &SqlitePool,
    me: &SessionUser,
    text: &str,
    terms: &[String],
    candidates: Vec<Candidate>,
    fuzzy: bool,
) -> Result<Vec<(&'static Source, Vec<(u8, Hit)>)>, sqlx::Error> {
    let mut by_kind: HashMap<String, HashSet<i64>> = HashMap::new();
    for (kind, id) in candidates {
        let ids = by_kind.entry(kind).or_default();
        if ids.len() < CANDIDATES_PER_KIND {
            ids.insert(id);
        }
    }
    let mut out = Vec::new();
    for s in SOURCES {
        let Some(ids) = by_kind.get(s.kind) else { continue };
        let mut found: Vec<(u8, Hit)> = hits(db, s.kind, me, &Terms { text, words: terms, fuzzy }, ids)
            .await?
            .into_iter()
            .filter(|h| ids.contains(&h.id))
            .map(|h| (score(&h.title, terms, fuzzy), h))
            .collect();
        // stable: with keep_order the order of the source stays within the same score
        found.sort_by(|a, b| {
            a.0.cmp(&b.0).then_with(|| if s.keep_order { std::cmp::Ordering::Equal } else { compare_de(&a.1.title, &b.1.title) })
        });
        if !found.is_empty() {
            out.push((s, found));
        }
    }
    out.sort_by_key(|(s, h)| (s.secondary, h[0].0));
    Ok(out)
}

pub async fn search(index: &Index, db: &SqlitePool, me: &SessionUser, text: &str, per_kind: usize) -> Result<Value, sqlx::Error> {
    let terms = words_of(text);
    if terms.is_empty() {
        return Ok(json!([]));
    }
    refresh(index, db).await?;
    let mut groups = run(db, me, text, &terms, exact_candidates(db, &terms).await?, false).await?;
    if groups.is_empty() {
        groups = run(db, me, text, &terms, fuzzy_candidates(db, &terms).await?, true).await?;
    }
    Ok(groups
        .into_iter()
        .map(|(s, found)| {
            let more = found.len() > per_kind;
            let hits: Vec<Value> = found
                .into_iter()
                .take(per_kind)
                .map(|(_, h)| json!({ "id": h.id, "title": h.title, "subtitle": h.subtitle, "link": h.link }))
                .collect();
            json!({ "kind": s.kind, "label": s.label, "hits": hits, "more": more })
        })
        .collect())
}

#[derive(Deserialize)]
pub struct SearchParams {
    q: Option<String>,
}

/// GET /api/search?q= (2–100 characters)
pub async fn get(
    State(state): State<AppState>,
    headers: HeaderMap,
    q: Result<Query<SearchParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let q = q.ok().and_then(|Query(q)| q.q).unwrap_or_default();
    let q = q.trim();
    if !(2..=100).contains(&len(q)) {
        return Err(invalid("q", "2 bis 100 Zeichen erwartet"));
    }
    Ok(Json(search(&state.search, &db, &me, q, 5).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(q: &str, text: &str, fuzzy: bool) -> bool {
        let words = words_of(text);
        let joined = format!(" {} ", words.join(" "));
        words_of(q).iter().all(|t| term_hits(t, &words, &joined, fuzzy))
    }

    #[test]
    fn folding_and_matching() {
        assert_eq!(fold("Müller Straße"), "muller strasse");
        assert!(matches("mia MULLER", "Mia Müller", false));
        assert!(!matches("mia MULLER", "Mia Muster", false));
        assert!(!matches("mi", "Emil Familie", false));
        assert!(matches("mi", "Lotta Müller-Mia", false));
        assert!(matches("dienst", "Putzdienst", false));
        assert!(!matches("sommerfst", "Sommerfest", false));
        assert!(matches("sommerfst", "Sommerfest", true));
    }

    #[test]
    fn scoring() {
        let t = |s: &str| words_of(s);
        assert_eq!(score("Fest der Laternen", &t("fest"), false), 0);
        assert_eq!(score("Kleines Fest", &t("fest"), false), 1);
        assert_eq!(score("Sommerfest", &t("fest"), false), 2);
        assert_eq!(score("Sommer", &t("fest"), false), 3);
        assert_eq!(score("Gartentag", &t("gartentg"), true), 4);
        assert_eq!(score("Umzug", &t("gartentg"), true), 5);
    }

    /// What another version of the server created for kinds unknown here stays when preparing and updating
    #[tokio::test]
    async fn prepare_leaves_foreign_kinds_alone() {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(":memory:", &m).await.unwrap();
        let count = |sql: &'static str| {
            let db = db.clone();
            async move { sqlx::query_scalar::<_, i64>(sql).fetch_one(&db).await.unwrap() }
        };
        refresh(&Index::default(), &db).await.unwrap();
        // entry, trigger and note of a kind that does not exist here
        for sql in [
            "INSERT INTO search_docs (rowid, kind, ref_id, sig) VALUES (9000, 'foreign', 1, 'x')",
            "INSERT INTO search_fts (rowid, title, body) VALUES (9000, ' sommerfest ', '  ')",
            "CREATE TRIGGER \"search_dirty_sessions_insert\" AFTER insert ON \"sessions\" BEGIN INSERT INTO search_dirty (tbl) VALUES ('sessions') ON CONFLICT DO NOTHING; END",
            "INSERT INTO search_dirty (tbl) VALUES ('sessions'), ('users')",
        ] {
            sqlx::query(sql).execute(&db).await.unwrap();
        }
        const FOREIGN: [&str; 4] = [
            "SELECT count(*) FROM search_docs WHERE kind = 'foreign'",
            "SELECT count(*) FROM search_fts WHERE rowid = 9000",
            "SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name = 'search_dirty_sessions_insert'",
            "SELECT count(*) FROM search_dirty WHERE tbl = 'sessions'",
        ];
        // new process: prepare and compare everything
        let index = Index::default();
        refresh(&index, &db).await.unwrap();
        for sql in FOREIGN {
            assert_eq!(count(sql).await, 1, "{sql}");
        }
        assert_eq!(count("SELECT count(*) FROM search_dirty WHERE tbl = 'users'").await, 0);
        assert_eq!(
            count("SELECT count(*) FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'search_dirty_%'").await,
            own_tables().len() as i64 * 3 + 1
        );
        // update while running: our own notes are worked off, others stay
        sqlx::query("INSERT INTO users (email, name, password_hash) VALUES ('mia@test.local', 'Mia Sommer', '')")
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(count("SELECT count(*) FROM search_dirty WHERE tbl = 'users'").await, 1);
        refresh(&index, &db).await.unwrap();
        rebuild(&index, &db).await.unwrap();
        for sql in FOREIGN {
            assert_eq!(count(sql).await, 1, "{sql}");
        }
        assert_eq!(count("SELECT count(*) FROM search_dirty WHERE tbl = 'users'").await, 0);
        assert_eq!(count("SELECT count(*) FROM search_docs WHERE kind = 'person'").await, 1);
    }

    #[test]
    fn german_order() {
        let want = ["_x", "10", "9", "a", "A", "Ähre", "Apfel", "Müller", "Muster", "Straße", "Strauß", "z"];
        let mut got = want;
        got.reverse();
        got.sort_by(|a, b| compare_de(a, b));
        assert_eq!(got, want);
    }
}
