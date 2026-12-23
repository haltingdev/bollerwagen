//! Data export: all data in readable formats and all files as one ZIP. **Not a backup**, it cannot be imported again.
//! Only with a session (no access tokens) and `data.export`.
//!
//! What may leave the database is an allow-list: `export_catalog.json` names every table and column. A test compares it
//! with the migrated database, so a new table or a column with a password hash cannot slip in unnoticed.
//!
//! The database is read in one transaction (one consistent state), then the archive is written entry by entry and
//! streamed. Files come one at a time from the storage, are decrypted and checked against their checksum; one that
//! cannot be read is listed in FEHLER.txt. Nothing is written to the disk of the server.

use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use axum::Json;
use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use fundament_files::content_disposition;
use jiff::Timestamp;
use serde::ser::SerializeMap;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::sqlite::SqliteRow;
use sqlx::{AssertSqlSafe, Row as _, SqlitePool, TypeInfo, ValueRef};
use tokio::sync::{Semaphore, SemaphorePermit, mpsc};
use unicode_normalization::UnicodeNormalization;

use crate::auth::{self, SessionUser, require_permission};
use crate::dates::{berlin, instant, today};
use crate::files::{FileRow, Files};
use crate::search::compare_de;
use crate::validate::{Params, invalid};
use crate::zip::ZipWriter;
use crate::{ApiError, AppState, audit, csv, files, permissions, settings};

/// Exports at the same time (memory, load on the storage)
static RUNNING: Semaphore = Semaphore::const_new(2);

// --- Catalogue ------------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    areas: Vec<Area>,
    omitted_tables: Vec<OmittedTable>,
    omitted_columns_reason: String,
}

#[derive(Deserialize)]
struct Area {
    folder: String,
    label: String,
    module: Option<String>,
    tables: Vec<TableSpec>,
}

#[derive(Deserialize)]
struct OmittedTable {
    name: String,
    reason: String,
}

#[derive(Deserialize)]
struct TableSpec {
    name: String,
    label: String,
    columns: Vec<Column>,
    /// columns that stay out
    omitted: Vec<String>,
}

/// `name` or `name:kind`
#[derive(Deserialize)]
#[serde(from = "String")]
struct Column {
    name: String,
    /// name in the export: `child_id` → `childId`
    key: String,
    kind: Kind,
}

/// How to write a value if SQLite alone does not tell
#[derive(Clone, Copy)]
enum Kind {
    Plain,
    Boolean,
    /// milliseconds since 1970
    Timestamp,
    Json,
}

impl From<String> for Column {
    fn from(s: String) -> Self {
        let (name, kind) = s.split_once(':').unwrap_or((&s, ""));
        let kind = match kind {
            "boolean" => Kind::Boolean,
            "timestamp" => Kind::Timestamp,
            "json" => Kind::Json,
            _ => Kind::Plain,
        };
        let mut parts = name.split('_');
        let mut key = parts.next().unwrap_or_default().to_string();
        for p in parts {
            key.extend(p.chars().next().map(|c| c.to_ascii_uppercase()));
            key.extend(p.chars().skip(1));
        }
        Column { name: name.into(), key, kind }
    }
}

static CATALOG: LazyLock<Catalog> =
    LazyLock::new(|| serde_json::from_str(include_str!("export_catalog.json")).expect("export_catalog.json is checked by the tests"));

// --- Reading the database -------------------------------------------------------------------------

struct Table {
    area: &'static Area,
    spec: &'static TableSpec,
    rows: Vec<Vec<Value>>,
}

struct Snapshot {
    at: Timestamp,
    tables: Vec<Table>,
    files: HashMap<i64, FileRow>,
    modules_off: Vec<String>,
}

#[derive(Clone, Copy)]
struct Row<'a> {
    spec: &'static TableSpec,
    values: &'a [Value],
}

impl<'a> Row<'a> {
    fn get(self, key: &str) -> &'a Value {
        static NULL: Value = Value::Null;
        self.spec.columns.iter().position(|c| c.key == key).map_or(&NULL, |i| &self.values[i])
    }

    fn id(self, key: &str) -> Option<i64> {
        self.get(key).as_i64()
    }

    fn text(self, key: &str) -> String {
        match self.get(key) {
            Value::Null => String::new(),
            Value::String(s) => s.clone(),
            v => v.to_string(),
        }
    }
}

/// One row as an object in the order of the columns
struct RowJson<'a>(Row<'a>);

impl Serialize for RowJson<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_map(self.0.spec.columns.iter().map(|c| &c.key).zip(self.0.values))
    }
}

/// Whole numbers without a decimal point: 35, not 35.0
fn number(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 { json!(x as i64) } else { json!(x) }
}

fn decode(row: &SqliteRow, columns: &[Column]) -> Result<Vec<Value>, sqlx::Error> {
    let mut out = Vec::with_capacity(columns.len());
    for (i, column) in columns.iter().enumerate() {
        let raw = row.try_get_raw(i)?;
        let value = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" => {
                    let n: i64 = row.try_get(i)?;
                    match column.kind {
                        Kind::Boolean => json!(n != 0),
                        Kind::Timestamp => json!(crate::iso_ms(n)),
                        Kind::Plain | Kind::Json => json!(n),
                    }
                }
                "REAL" => number(row.try_get(i)?),
                "TEXT" => {
                    let s: String = row.try_get(i)?;
                    match column.kind {
                        Kind::Json => serde_json::from_str(&s).unwrap_or(Value::String(s)),
                        _ => Value::String(s),
                    }
                }
                other => return Err(sqlx::Error::Decode(format!("{}: {other} in the export", column.name).into())),
            }
        };
        out.push(value);
    }
    Ok(out)
}

impl Snapshot {
    /// Everything in one transaction, so all tables belong together
    async fn read(db: &SqlitePool, at: Timestamp) -> Result<Self, sqlx::Error> {
        let mut tx = db.begin().await?;
        let mut tables = Vec::new();
        for area in &CATALOG.areas {
            for spec in &area.tables {
                let columns: Vec<String> = spec.columns.iter().map(|c| format!("\"{}\"", c.name)).collect();
                let sql = format!("SELECT {} FROM \"{}\"", columns.join(", "), spec.name);
                let rows = sqlx::query(AssertSqlSafe(sql)).fetch_all(&mut *tx).await?;
                let rows = rows.iter().map(|r| decode(r, &spec.columns)).collect::<Result<_, _>>()?;
                tables.push(Table { area, spec, rows });
            }
        }
        let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM files").fetch_all(&mut *tx).await?;
        let files = files::load_all(&mut tx, &ids).await?;
        let off = settings::get_in(&mut tx).await?.remove("modulesOff").unwrap_or_default();
        tx.commit().await?;
        Ok(Snapshot { at, tables, files, modules_off: serde_json::from_value(off).unwrap_or_default() })
    }

    fn rows<'a>(&'a self, table: &str) -> impl Iterator<Item = Row<'a>> + use<'a> {
        let table = self.tables.iter().find(|t| t.spec.name == table);
        table.into_iter().flat_map(|t| t.rows.iter().map(|values| Row { spec: t.spec, values }))
    }

    fn by_id(&self, table: &str) -> HashMap<i64, Row<'_>> {
        self.rows(table).filter_map(|r| Some((r.id("id")?, r))).collect()
    }

    fn is_off(&self, area: &Area) -> bool {
        area.module.as_ref().is_some_and(|m| self.modules_off.contains(m))
    }
}

// --- Paths ----------------------------------------------------------------------------------------

/// White space including the byte order mark
fn is_space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// One part of a path: without characters Windows or macOS do not accept, not too long
fn segment(s: &str) -> String {
    let mut v = String::new();
    for c in s.nfc() {
        match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'..='\x1f' => v.push('_'),
            c if is_space(c) => {
                if !v.ends_with(' ') {
                    v.push(' ');
                }
            }
            c => v.push(c),
        }
    }
    let mut units = 0;
    let short: String = v
        .trim_matches(' ')
        .trim_end_matches(['.', ' '])
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 100
        })
        .collect();
    let short = short.trim_matches(' ');
    if matches!(short, "" | "." | "..") { "ohne Titel".into() } else { short.into() }
}

/// Name and extension („.pdf“ in lower case, empty if there is none)
fn split_ext(name: &str) -> (&str, String) {
    match name.rfind('.') {
        Some(i) if (1..=5).contains(&(name.len() - i - 1)) && name[i + 1..].bytes().all(|b| b.is_ascii_alphanumeric()) => {
            (&name[..i], name[i..].to_ascii_lowercase())
        }
        _ => (name, String::new()),
    }
}

/// Unique paths, upper and lower case being the same: „a.pdf“, „a (2).pdf“ …
#[derive(Default)]
struct Paths(HashSet<String>);

impl Paths {
    fn take(&mut self, dir: &str, base: &str, ext: &str) -> String {
        let start = if dir.is_empty() { base.to_string() } else { format!("{dir}/{base}") };
        let mut path = format!("{start}{ext}");
        let mut n = 1;
        while !self.0.insert(path.to_lowercase()) {
            n += 1;
            path = format!("{start} ({n}){ext}");
        }
        path
    }
}

fn encode_uri(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b";,/?:@&=+$-_.!~*'()#".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

// --- What goes where ------------------------------------------------------------------------------

struct Planned {
    file: i64,
    path: String,
    /// what for (dateien.csv)
    used_in: String,
}

struct WikiDoc {
    path: String,
    body: String,
}

/// Tables with `subject_id`: attachments can hang on their entries
const SUBJECT_TABLES: &[(&str, &str)] = &[
    ("events", "termine"),
    ("tasks", "aufgaben"),
    ("projects", "projekte"),
    ("announcements", "mitteilungen"),
    ("documents", "dokumente"),
    ("wiki_pages", "wiki"),
    ("applications", "bewerbungen"),
    ("job_applications", "stellenbewerbungen"),
    ("duty_slots", "dienste"),
];

fn subject_title(table: &str, r: Row) -> String {
    for key in ["title", "name"] {
        let s = r.text(key);
        if !s.is_empty() {
            return s;
        }
    }
    if table == "applications" {
        return format!("{} {}", r.text("childFirstName"), r.text("childLastName")).trim().to_string();
    }
    let date = r.text("date");
    if date.is_empty() { "Eintrag".into() } else { date }
}

struct Plan<'a> {
    s: &'a Snapshot,
    paths: Paths,
    files: Vec<Planned>,
    wiki: Vec<WikiDoc>,
}

impl<'a> Plan<'a> {
    fn new(s: &'a Snapshot) -> Self {
        let mut p = Plan { s, paths: Paths::default(), files: vec![], wiki: vec![] };
        if let Some(logo) = s.rows("kita_profile").next().and_then(|k| k.id("logoFileId")) {
            p.add(logo, "", Some("logo"), "Kita-Logo".into());
        }
        p.documents();
        p.attachments();
        p.job_applications();
        p.wiki();
        p
    }

    /// `base`: name in the export without extension, otherwise the name of the file
    fn add(&mut self, file: i64, dir: &str, base: Option<&str>, used_in: String) -> Option<String> {
        let (name, ext) = split_ext(&self.s.files.get(&file)?.name);
        let path = self.paths.take(dir, &segment(base.unwrap_or(name)), &ext);
        self.files.push(Planned { file, path: path.clone(), used_in });
        Some(path)
    }

    /// Path of the folder, or a folder per child or person; the latest version without an addition
    fn documents(&mut self) {
        let s = self.s;
        let (folders, children, users) = (s.by_id("folders"), s.by_id("children"), s.by_id("users"));
        let mut versions: HashMap<i64, Vec<Row>> = HashMap::new();
        for v in s.rows("document_versions") {
            versions.entry(v.id("documentId").unwrap_or_default()).or_default().push(v);
        }
        for d in s.rows("documents") {
            let dir = if let Some(id) = d.id("childId") {
                let name =
                    children.get(&id).map_or_else(|| format!("Kind {id}"), |c| format!("{}, {}", c.text("lastName"), c.text("firstName")));
                format!("dokumente-zu-kindern/{}", segment(&name))
            } else if let Some(id) = d.id("personId") {
                let name = users.get(&id).map_or_else(|| format!("Person {id}"), |u| u.text("name"));
                format!("dokumente-zu-personen/{}", segment(&name))
            } else {
                let mut parts = Vec::new();
                let mut folder = d.id("folderId").and_then(|id| folders.get(&id));
                while let Some(f) = folder.filter(|_| parts.len() <= 50) {
                    parts.push(segment(&f.text("name")));
                    folder = f.id("parentId").and_then(|id| folders.get(&id));
                }
                parts.push("dokumente".into());
                parts.reverse();
                parts.join("/")
            };
            let title = d.text("title");
            let mut of_document = d.id("id").and_then(|id| versions.remove(&id)).unwrap_or_default();
            of_document.sort_by_key(|v| Reverse(v.id("version")));
            for (i, v) in of_document.iter().enumerate() {
                let version = v.text("version");
                let base = if i == 0 { title.clone() } else { format!("{title} (Fassung {version})") };
                let used_in = format!("Dokument „{title}“, Fassung {version}");
                self.add(v.id("fileId").unwrap_or_default(), &dir, Some(&base), used_in);
            }
        }
    }

    fn attachments(&mut self) {
        let s = self.s;
        let mut subjects: HashMap<i64, (&str, String, String)> = HashMap::new();
        for (table, folder) in SUBJECT_TABLES {
            for r in s.rows(table) {
                if let Some(id) = r.id("subjectId") {
                    subjects.insert(id, (folder, subject_title(table, r), r.text("id")));
                }
            }
        }
        let mut dirs: HashMap<i64, String> = HashMap::new();
        for a in s.rows("attachments") {
            let id = a.id("subjectId").unwrap_or_default();
            let subject = subjects.get(&id);
            let dir = dirs.entry(id).or_insert_with(|| match subject {
                Some((folder, title, entry)) => {
                    self.paths.take(&format!("anhaenge/{folder}"), &format!("{} (#{entry})", segment(title)), "")
                }
                None => self.paths.take("anhaenge/sonstige", &format!("Eintrag {id}"), ""),
            });
            let dir = dir.clone();
            let used_in = match subject {
                Some((folder, title, _)) => format!("Anhang an {folder} „{title}“"),
                None => format!("Anhang an Eintrag {id}"),
            };
            self.add(a.id("fileId").unwrap_or_default(), &dir, None, used_in);
        }
    }

    /// Documents applicants sent with a job application
    fn job_applications(&mut self) {
        let applicants = self.s.by_id("job_applications");
        for f in self.s.rows("job_application_files") {
            let id = f.id("applicationId").unwrap_or_default();
            let name = applicants.get(&id).map(|a| a.text("name")).unwrap_or_default();
            let dir = format!("stellenbewerbungen/{} (#{id})", segment(&name));
            self.add(f.id("fileId").unwrap_or_default(), &dir, None, format!("Bewerbung von {name}"));
        }
    }

    /// Page tree as folders, a page as .md; images in wiki/_bilder with relative links
    fn wiki(&mut self) {
        let s = self.s;
        let mut pages: HashMap<Option<i64>, Vec<Row>> = HashMap::new();
        for p in s.rows("wiki_pages") {
            pages.entry(p.id("parentId")).or_default().push(p);
        }
        for siblings in pages.values_mut() {
            siblings.sort_by_key(|p| (p.id("sortOrder"), p.id("id")));
        }
        let mut images: HashMap<i64, String> = HashMap::new();
        for f in s.rows("wiki_page_files") {
            let id = f.id("fileId").unwrap_or_default();
            let Some(file) = s.files.get(&id).filter(|_| !images.contains_key(&id)) else { continue };
            let base = format!("{id} {}", split_ext(&file.name).0);
            if let Some(path) = self.add(id, "wiki/_bilder", Some(&base), "Bild im Wiki".into()) {
                images.insert(id, path);
            }
        }
        self.wiki_level(&pages, &images, None, "wiki", 0);
    }

    fn wiki_level(
        &mut self,
        pages: &HashMap<Option<i64>, Vec<Row>>,
        images: &HashMap<i64, String>,
        parent: Option<i64>,
        dir: &str,
        depth: usize,
    ) {
        for p in pages.get(&parent).into_iter().flatten() {
            let title = p.text("title");
            let in_trash = if p.text("deletedAt").is_empty() { "" } else { " (Papierkorb)" };
            let path = self.paths.take(dir, &segment(&format!("{title}{in_trash}")), ".md");
            let body = relative_images(&p.text("body"), images, depth);
            let below = path.trim_end_matches(".md").to_string();
            self.wiki.push(WikiDoc { path, body: format!("# {title}\n\n{body}\n") });
            if depth < 30 {
                self.wiki_level(pages, images, p.id("id"), &below, depth + 1);
            }
        }
    }
}

/// `/api/files/12?inline=1` → `../_bilder/12%20name.png`
fn relative_images(body: &str, images: &HashMap<i64, String>, depth: usize) -> String {
    const LINK: &str = "/api/files/";
    let mut out = String::new();
    let mut rest = body;
    while let Some(at) = rest.find(LINK) {
        let (before, link) = rest.split_at(at);
        let tail = &link[LINK.len()..];
        let digits = tail.bytes().take_while(u8::is_ascii_digit).count();
        let mut len = LINK.len() + digits;
        if digits > 0 && link[len..].starts_with('?') {
            len += link[len..].find(|c: char| is_space(c) || matches!(c, ')' | '"' | '\'')).unwrap_or(link.len() - len);
        }
        out.push_str(before);
        match tail[..digits].parse().ok().and_then(|id: i64| images.get(&id)) {
            Some(path) => out.push_str(&encode_uri(&format!("{}{}", "../".repeat(depth), path.trim_start_matches("wiki/")))),
            None => out.push_str(&link[..len]),
        }
        rest = &link[len..];
    }
    out + rest
}

// --- Readable overviews ---------------------------------------------------------------------------

fn children_csv(s: &Snapshot) -> String {
    let day = today().to_string();
    let (users, groups) = (s.by_id("users"), s.by_id("groups"));
    let mut guardians: HashMap<Option<i64>, Vec<String>> = HashMap::new();
    for g in s.rows("child_guardians") {
        let label = match g.id("userId").and_then(|id| users.get(&id)) {
            Some(u) => {
                let relation = g.text("relation");
                let relation = if relation.is_empty() { relation } else { format!(", {relation}") };
                format!("{} ({}{relation})", u.text("name"), u.text("email"))
            }
            None => format!("Person {}", g.text("userId")),
        };
        guardians.entry(g.id("childId")).or_default().push(label);
    }
    let mut group_of: HashMap<Option<i64>, (String, String)> = HashMap::new();
    for g in s.rows("child_groups") {
        let (from, to) = (g.text("validFrom"), g.text("validTo"));
        let later = group_of.get(&g.id("childId")).is_none_or(|(other, _)| *other <= from);
        if from <= day && (to.is_empty() || to >= day) && later {
            let name = g.id("groupId").and_then(|id| groups.get(&id)).map(|g| g.text("name")).unwrap_or_default();
            group_of.insert(g.id("childId"), (from, name));
        }
    }
    let mut children: Vec<Row> = s.rows("children").collect();
    children.sort_by(|a, b| {
        compare_de(&a.text("lastName"), &b.text("lastName")).then_with(|| compare_de(&a.text("firstName"), &b.text("firstName")))
    });
    let columns = [
        "Nachname",
        "Vorname",
        "Geburtsdatum",
        "Gruppe heute",
        "Betreuungsbeginn",
        "Betreuungsende",
        "Wochenstunden",
        "Gutschein",
        "I-Status",
        "Erziehungsberechtigte",
        "Allergien",
        "Hinweise der Familie",
        "Notiz der Kita",
    ];
    let rows = children.into_iter().map(|c| {
        let cell = |key: &str| csv::cell(c.get(key));
        let id = c.id("id");
        vec![
            cell("lastName"),
            cell("firstName"),
            cell("birthDate"),
            csv::text(group_of.get(&id).map_or("", |g| &g.1)),
            cell("startDate"),
            cell("endDate"),
            cell("careHours"),
            cell("voucher"),
            cell("integrationStatus"),
            csv::text(&guardians.get(&id).map(|g| g.join("; ")).unwrap_or_default()),
            cell("allergies"),
            cell("careNotes"),
            cell("notes"),
        ]
    });
    csv::table(&columns, rows)
}

fn people_csv(s: &Snapshot) -> String {
    let labels: HashMap<String, String> = s.rows("roles").map(|r| (r.text("key"), r.text("label"))).collect();
    let mut roles: HashMap<Option<i64>, Vec<String>> = HashMap::new();
    for r in s.rows("user_roles") {
        let key = r.text("roleKey");
        roles.entry(r.id("userId")).or_default().push(labels.get(&key).cloned().unwrap_or(key));
    }
    let profiles: HashMap<Option<i64>, Row> = s.rows("person_profiles").map(|p| (p.id("userId"), p)).collect();
    let mut users: Vec<Row> = s.rows("users").collect();
    users.sort_by(|a, b| compare_de(&a.text("name"), &b.text("name")));
    let rows = users.into_iter().map(|u| {
        let cell = |key: &str| csv::cell(u.get(key));
        let profile = |key: &str| profiles.get(&u.id("id")).map(|p| csv::cell(p.get(key))).unwrap_or_default();
        vec![
            cell("name"),
            cell("email"),
            csv::text(&roles.get(&u.id("id")).map(|r| r.join("; ")).unwrap_or_default()),
            profile("phone"),
            profile("street"),
            profile("postalCode"),
            profile("city"),
            cell("active"),
            cell("isService"),
            cell("createdAt"),
        ]
    });
    csv::table(&["Name", "E-Mail", "Rollen", "Telefon", "Straße", "PLZ", "Ort", "Aktiv", "Dienstkonto", "Angelegt"], rows)
}

// --- Explanation ----------------------------------------------------------------------------------

/// One decimal; a tie goes up
fn one_decimal(x: f64) -> String {
    let tie = (x * 4.0).fract() == 0.0 && (x * 2.0).fract() != 0.0;
    format!("{:.1}", if tie { x + 0.01 } else { x }).replace('.', ",")
}

fn size(bytes: usize) -> String {
    let n = bytes as f64;
    if n >= 1e9 {
        format!("{} GB", one_decimal(n / 1e9))
    } else if n >= 1e6 {
        format!("{} MB", one_decimal(n / 1e6))
    } else {
        format!("{} KB", bytes.div_ceil(1000))
    }
}

/// „22. Dezember 2026 um 14:05“
fn long_date(t: Timestamp) -> String {
    const MONTHS: [&str; 12] =
        ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
    let z = berlin(t);
    format!("{}. {} {} um {:02}:{:02}", z.day(), MONTHS[usize::from(z.month().unsigned_abs()) - 1], z.year(), z.hour(), z.minute())
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The same text as TXT and as HTML
#[derive(Default)]
struct Text {
    txt: Vec<String>,
    html: Vec<String>,
}

impl Text {
    fn underlined(&mut self, s: &str, line: &str) {
        self.txt.push(s.into());
        self.txt.push(line.repeat(s.encode_utf16().count()));
    }

    fn p(&mut self, s: &str) {
        self.txt.extend([s.into(), String::new()]);
        self.html.push(format!("<p>{}</p>", escape(s)));
    }

    fn head(&mut self, s: &str) {
        self.underlined(s, "-");
        self.html.push(format!("<h2>{}</h2>", escape(s)));
    }

    /// path (or empty) and text
    fn list<S: AsRef<str>>(&mut self, items: &[(S, S)]) {
        let mut html = String::from("<ul>");
        for (href, text) in items {
            let (href, text) = (href.as_ref(), text.as_ref());
            if href.is_empty() {
                self.txt.push(format!("- {text}"));
                html.push_str(&format!("<li>{}</li>", escape(text)));
            } else {
                self.txt.push(format!("- {href}: {text}"));
                html.push_str(&format!("<li><a href=\"{}\">{}</a> – {}</li>", escape(&encode_uri(href)), escape(href), escape(text)));
            }
        }
        self.txt.push(String::new());
        self.html.push(html + "</ul>");
    }
}

/// What the archive contains in the end
#[derive(Default)]
struct Totals {
    files: usize,
    bytes: usize,
    encrypted: usize,
    /// also the ones that could not be read
    listed: usize,
    errors: usize,
}

struct Job {
    s: Snapshot,
    files: std::sync::Arc<Files>,
    by: String,
    kita: String,
    with_files: bool,
}

const STYLE: &str = "body{font:16px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1e293b}h2{margin-top:2rem;border-bottom:1px solid #e2e8f0}h3{margin-bottom:.25rem}small{font-weight:normal;color:#64748b}a{color:#0f766e}";

impl Job {
    /// LIESMICH.txt and index.html
    fn readme(&self, totals: &Totals) -> (String, String) {
        let mut t = Text::default();
        let title = format!("Datenexport {}", self.kita);
        t.underlined(&title, "=");
        t.txt.push(String::new());
        let what = if self.with_files { ", mit allen Dateien" } else { ", nur Daten (ohne Dateien)" };
        t.p(&format!("Erstellt am {} von {}{what}.", long_date(self.s.at), self.by));
        t.p("Dieser Export enthält alle Daten eurer Kita aus Bollerwagen in lesbaren Formaten – auch aus Bereichen, die gerade ausgeschaltet sind. Er ist für euch, eure Unterlagen und den Umzug in andere Programme gedacht. Er ist kein Backup: Er lässt sich nicht wieder in Bollerwagen einspielen; dafür gibt es die Datensicherung, die unabhängig davon läuft.");
        t.p("Achtung: Der Export enthält Gesundheitsdaten (Allergien, Hinweise zu Kindern, Krankmeldungen), vertrauliche Dokumente und Personalunterlagen. Bitte bewahrt ihn so sorgfältig auf wie die Akten im Büro und löscht ihn, wenn ihr ihn nicht mehr braucht.");

        t.head("Aufbau");
        let mut layout = vec![
            (
                "daten/",
                "jede Tabelle als CSV (für Excel/LibreOffice: UTF-8, Semikolon) und als JSON (vollständig, mit Zahlen und Listen), nach Bereich",
            ),
            ("uebersichten/kinder.csv", "Kinder mit Gruppe, Erziehungsberechtigten, Allergien und Hinweisen"),
            ("uebersichten/personen.csv", "Personen mit Rollen und Kontaktdaten"),
        ];
        if self.with_files {
            layout.extend([
                ("dokumente/", "Dokumente in ihren Ordnern; ältere Fassungen mit „(Fassung N)“"),
                ("dokumente-zu-kindern/", "Dokumente zu Kindern (z. B. Betreuungsverträge), je Kind ein Ordner"),
                ("dokumente-zu-personen/", "Dokumente zu Personen (Personalunterlagen), je Person ein Ordner"),
                ("anhaenge/", "Anhänge je Eintrag (Termine, Aufgaben, Mitteilungen, Bewerbungen …), Ordnername mit Nummer des Eintrags"),
                ("stellenbewerbungen/", "Unterlagen zu Bewerbungen auf Stellen, je Bewerbung ein Ordner"),
                ("dateien.csv", "Verzeichnis aller Dateien: Pfad im Export, ursprünglicher Name, Typ, Größe, Prüfsumme, wofür"),
            ]);
        }
        layout.extend([
            (
                "wiki/",
                if self.with_files {
                    "Wiki-Seiten als Markdown (Unterseiten im gleichen Ordner) mit ihren Bildern"
                } else {
                    "Wiki-Seiten als Markdown (Unterseiten im gleichen Ordner)"
                },
            ),
            ("export.json", "maschinenlesbare Übersicht: Tabellen, Spalten, Anzahl Zeilen"),
        ]);
        t.list(&layout);
        t.p("Die Tabellen hängen über Nummern zusammen: z. B. child_guardians.childId verweist auf children.id und userId auf users.id. Zeitpunkte stehen in UTC (ISO 8601), Tage als JJJJ-MM-TT, Dauern meist in Minuten. In CSV steht „ja“/„nein“ für wahr/falsch; Listen und Objekte stehen dort als JSON in einer Zelle.");

        t.head("Bereiche und Tabellen");
        for area in &CATALOG.areas {
            const OFF: &str = "(Bereich ausgeschaltet – Daten trotzdem enthalten)";
            let off = self.s.is_off(area);
            t.txt.push(if off { format!("{} {OFF}", area.label) } else { area.label.clone() });
            t.html.push(format!("<h3>{}{}</h3>", escape(&area.label), if off { format!(" <small>{OFF}</small>") } else { String::new() }));
            let tables: Vec<(String, String)> = self
                .s
                .tables
                .iter()
                .filter(|x| x.area.folder == area.folder)
                .map(|x| {
                    let unit = if x.rows.len() == 1 { "Zeile" } else { "Zeilen" };
                    (format!("daten/{}/{}.csv", area.folder, x.spec.name), format!("{} ({} {unit})", x.spec.label, x.rows.len()))
                })
                .collect();
            t.list(&tables);
        }

        if self.with_files {
            t.head("Dateien");
            t.p(&format!(
                "{} Dateien, zusammen {}. Vertrauliche Dateien ({}) sind im Export entschlüsselt. Jede Datei wurde beim Export gegen ihre gespeicherte Prüfsumme (SHA-256) geprüft. Hochgeladene, aber nirgends verwendete Dateien (z. B. abgebrochene Uploads) sind nicht enthalten.",
                totals.files,
                size(totals.bytes),
                totals.encrypted
            ));
        }
        if totals.errors > 0 {
            t.p(&format!(
                "{} Datei(en) ließen sich nicht lesen oder passten nicht zur Prüfsumme – siehe FEHLER.txt. Bitte meldet euch bei uns, wir helfen.",
                totals.errors
            ));
        }

        t.head("Bewusst nicht enthalten");
        let mut omitted: Vec<(String, String)> =
            CATALOG.omitted_tables.iter().map(|o| (String::new(), format!("{}: {}", o.name, o.reason))).collect();
        omitted.push((String::new(), format!("einzelne Spalten: {}", CATALOG.omitted_columns_reason)));
        t.list(&omitted);
        t.p("Diese Angaben sind Zugangsgeheimnisse oder rein technisch; ohne Bollerwagen haben sie keinen Nutzen, in falschen Händen könnten sie schaden.");

        let title = escape(&title);
        let html = format!(
            "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\"><title>{title}</title><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><style>{STYLE}</style></head><body><h1>{title}</h1>{}</body></html>\n",
            t.html.join("\n")
        );
        (t.txt.join("\r\n"), html)
    }

    /// export.json
    fn manifest(&self, totals: &Totals) -> serde_json::Result<Vec<u8>> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Entry<'a> {
            area: &'a str,
            name: &'a str,
            description: &'a str,
            rows: usize,
            columns: Vec<&'a str>,
            omitted_columns: &'a [String],
        }
        struct Omitted;
        impl Serialize for Omitted {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                let mut m = s.serialize_map(Some(CATALOG.omitted_tables.len()))?;
                for o in &CATALOG.omitted_tables {
                    m.serialize_entry(&o.name, &o.reason)?;
                }
                m.end()
            }
        }
        #[derive(Serialize)]
        struct FileTotals {
            count: usize,
            bytes: usize,
            errors: usize,
        }
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Manifest<'a> {
            kind: &'a str,
            format_version: u8,
            kita: &'a str,
            created_at: String,
            created_by: &'a str,
            with_files: bool,
            modules_off: &'a [String],
            tables: Vec<Entry<'a>>,
            omitted_tables: Omitted,
            files: Option<FileTotals>,
        }
        let tables = self.s.tables.iter().map(|t| Entry {
            area: &t.area.folder,
            name: &t.spec.name,
            description: &t.spec.label,
            rows: t.rows.len(),
            columns: t.spec.columns.iter().map(|c| c.key.as_str()).collect(),
            omitted_columns: &t.spec.omitted,
        });
        serde_json::to_vec_pretty(&Manifest {
            kind: "bollerwagen-data-export",
            format_version: 1,
            kita: &self.kita,
            created_at: crate::iso_ms(self.s.at.as_millisecond()),
            created_by: &self.by,
            with_files: self.with_files,
            modules_off: &self.s.modules_off,
            tables: tables.collect(),
            omitted_tables: Omitted,
            files: self.with_files.then_some(FileTotals { count: totals.listed, bytes: totals.bytes, errors: totals.errors }),
        })
    }

    /// The archive piece by piece. `emit` fails when nobody is reading any more.
    fn write(&self, runtime: &tokio::runtime::Handle, emit: impl FnMut(Vec<u8>) -> std::io::Result<()>) -> std::io::Result<()> {
        let mut out = Out { zip: ZipWriter::new(), at: self.s.at, emit };
        for t in &self.s.tables {
            let path = format!("daten/{}/{}", t.area.folder, t.spec.name);
            let columns: Vec<&str> = t.spec.columns.iter().map(|c| c.key.as_str()).collect();
            out.put(&format!("{path}.csv"), csv::table(&columns, t.rows.iter().map(|r| r.iter().map(csv::cell).collect())))?;
            let rows: Vec<RowJson> = t.rows.iter().map(|values| RowJson(Row { spec: t.spec, values })).collect();
            out.put(&format!("{path}.json"), serde_json::to_vec_pretty(&rows)?)?;
        }
        out.put("uebersichten/kinder.csv", children_csv(&self.s))?;
        out.put("uebersichten/personen.csv", people_csv(&self.s))?;

        let plan = Plan::new(&self.s);
        for w in plan.wiki {
            out.put(&w.path, w.body)?;
        }
        let mut totals = Totals::default();
        if self.with_files {
            let mut errors = Vec::new();
            let mut index = Vec::new();
            let checksums: HashMap<i64, String> = self.s.rows("files").filter_map(|f| Some((f.id("id")?, f.text("sha256")))).collect();
            for p in &plan.files {
                let Some(f) = self.s.files.get(&p.file) else { continue };
                let stored = checksums.get(&p.file).map_or("", |s| s);
                let mut listed = |size: usize, sha: &str, state: &str| {
                    let mut line: Vec<String> = [&p.path, &f.name, &f.content_type].map(|s| csv::text(s)).into();
                    line.push(size.to_string());
                    line.extend([csv::text(sha), csv::cell(&json!(f.encrypted)), csv::text(&p.used_in), state.into()]);
                    index.push(line);
                };
                let data = match runtime.block_on(files::read_bytes(&self.files, f)) {
                    Ok(data) => data,
                    Err(e) => {
                        tracing::warn!(file = f.id, error = %e, "file missing from the data export");
                        errors.push(format!("{}: nicht lesbar ({})", p.path, e.message()));
                        listed(usize::try_from(f.size).unwrap_or(0), stored, "fehlt");
                        continue;
                    }
                };
                let sha = hex::encode(Sha256::digest(&data));
                if sha != stored {
                    errors.push(format!("{}: Prüfsumme passt nicht (gespeichert {stored}, gelesen {sha})", p.path));
                }
                listed(data.len(), &sha, if sha == stored { "ok" } else { "Prüfsumme abweichend" });
                totals.files += 1;
                totals.bytes += data.len();
                totals.encrypted += usize::from(f.encrypted);
                let kind = f.content_type.as_str();
                let compress = kind.starts_with("text/") || matches!(kind, "application/json" | "image/svg+xml");
                out.entry(&p.path, data, instant(&f.created_at).unwrap_or(self.s.at), compress)?;
            }
            totals.listed = index.len();
            totals.errors = errors.len();
            let columns = ["Pfad im Export", "Ursprünglicher Name", "Typ", "Größe (Byte)", "SHA-256", "Vertraulich", "Wofür", "Prüfung"];
            out.put("dateien.csv", csv::table(&columns, index.into_iter()))?;
            if !errors.is_empty() {
                out.put("FEHLER.txt", format!("Probleme beim Export\r\n\r\n{}\r\n", errors.join("\r\n")))?;
            }
        }
        let (txt, html) = self.readme(&totals);
        out.put("LIESMICH.txt", txt)?;
        out.put("index.html", html)?;
        out.put("export.json", self.manifest(&totals)?)?;
        (out.emit)(out.zip.end())
    }
}

struct Out<F> {
    zip: ZipWriter,
    at: Timestamp,
    emit: F,
}

impl<F: FnMut(Vec<u8>) -> std::io::Result<()>> Out<F> {
    fn put(&mut self, path: &str, data: impl Into<Vec<u8>>) -> std::io::Result<()> {
        self.entry(path, data.into(), self.at, true)
    }

    fn entry(&mut self, path: &str, data: Vec<u8>, at: Timestamp, compress: bool) -> std::io::Result<()> {
        for part in self.zip.entry(path, data, at, compress)? {
            (self.emit)(part)?;
        }
        Ok(())
    }
}

/// „bollerwagen-export-kita-pusteblume-2026-11-24.zip“
fn file_name(kita: &str, day: &str, with_files: bool) -> String {
    let plain = kita.to_lowercase().replace('ä', "ae").replace('ö', "oe").replace('ü', "ue").replace('ß', "ss");
    let words: Vec<&str> = plain.split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit()).filter(|w| !w.is_empty()).collect();
    let slug: String = words.join("-").chars().take(40).collect();
    let slug = if slug.is_empty() { "kita" } else { &slug };
    format!("bollerwagen-export-{slug}-{day}{}.zip", if with_files { "" } else { "-nur-daten" })
}

// --- Routes ---------------------------------------------------------------------------------------

/// Only people who signed in themselves: the export contains everything, whatever an access key was made for. No
/// operation of the public API leads here; this holds even if one is added by mistake.
async fn start(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    if auth::with_access_key() {
        return Err(ApiError::new(403, "Mit einem Zugangsschlüssel nicht erlaubt"));
    }
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "data.export").await?;
    Ok((db, me))
}

/// GET /api/export – areas with their number of entries, files with their size, the latest exports
pub async fn summary(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    let recent: Vec<(String, Option<String>, String)> =
        sqlx::query_as("SELECT at, actor_name, summary FROM audit_log WHERE entity_type = 'data_export' ORDER BY id DESC LIMIT 5")
            .fetch_all(&db)
            .await?;
    let s = Snapshot::read(&db, Timestamp::now()).await?;
    let areas: Vec<Value> = CATALOG
        .areas
        .iter()
        .filter_map(|area| {
            let tables: Vec<&Table> = s.tables.iter().filter(|t| t.area.folder == area.folder).collect();
            (!tables.is_empty()).then(|| {
                json!({
                    "key": area.folder,
                    "label": area.label,
                    "module": area.module,
                    "moduleLabel": area.module.as_deref().map(permissions::module_label),
                    "off": s.is_off(area),
                    "rows": tables.iter().map(|t| t.rows.len()).sum::<usize>(),
                    "tables": tables.len(),
                })
            })
        })
        .collect();
    let planned = Plan::new(&s).files;
    let distinct: HashSet<i64> = planned.iter().map(|p| p.file).collect();
    let bytes: i64 = distinct.iter().filter_map(|id| s.files.get(id)).map(|f| f.size).sum();
    Ok(Json(json!({
        "areas": areas,
        "files": { "count": planned.len(), "distinct": distinct.len(), "bytes": bytes },
        "recent": recent.into_iter().map(|(at, by, summary)| json!({ "at": at, "by": by, "summary": summary })).collect::<Vec<_>>(),
    })))
}

fn slot() -> Result<SemaphorePermit<'static>, ApiError> {
    let busy = "Gerade laufen schon Exporte – bitte in ein paar Minuten noch einmal versuchen.";
    RUNNING.try_acquire().map_err(|_| ApiError::new(429, busy))
}

/// GET /api/export/download – the ZIP; `?files=0`: only data
pub async fn download(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers).await?;
    let with_files = Params(&q).opt_enum("files", &["0", "1"])? != Some("0");
    let permit = slot()?;
    let at = Timestamp::now();
    let kita: Option<String> = sqlx::query_scalar("SELECT name FROM kita_profile WHERE id = 1").fetch_optional(&db).await?;
    let kita = kita.unwrap_or_default();
    let summary = if with_files {
        "Datenexport heruntergeladen (alle Daten und Dateien)"
    } else {
        "Datenexport heruntergeladen (nur Daten, ohne Dateien)"
    };
    audit::write(&db, Some((me.id, &me.name)), "data.exported", "data_export", None, summary).await?;
    let name = file_name(&kita, &today().to_string(), with_files);
    let job = Job { s: Snapshot::read(&db, at).await?, files: state.files.clone(), by: me.name, kita, with_files };

    // compressing is work for a thread of its own; one piece waits while the browser is still reading the one before
    let (tx, rx) = mpsc::channel::<std::io::Result<Bytes>>(1);
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let gone = || std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        let done = job.write(&runtime, |part| tx.blocking_send(Ok(part.into())).map_err(|_| gone()));
        if let Err(e) = done
            && !tx.is_closed()
        {
            tracing::error!(error = %e, "data export aborted");
            // breaks the connection, so that a broken archive does not look complete
            let _ = tx.blocking_send(Err(e));
        }
    });
    let body = Body::from_stream(futures_util::stream::unfold(rx, |mut rx| async move { Some((rx.recv().await?, rx)) }));
    let disposition = HeaderValue::from_str(&content_disposition(&name, false)).map_err(|_| invalid("name", "Dateiname nicht möglich"))?;
    let headers = [
        (header::CONTENT_TYPE, HeaderValue::from_static("application/zip")),
        (header::CONTENT_DISPOSITION, disposition),
        (header::CACHE_CONTROL, HeaderValue::from_static("private, no-store")),
        (header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")),
    ];
    Ok((headers, body).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::zip::Archive;

    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        crate::db::open(":memory:", &m).await.unwrap()
    }

    async fn run(db: &SqlitePool, statements: &[&'static str]) {
        for sql in statements {
            sqlx::query(*sql).execute(db).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
        }
    }

    /// Every table is described or left out on purpose, and so is every column. Fails when a migration adds something
    /// that `export_catalog.json` does not know: add it there.
    #[tokio::test]
    async fn the_catalogue_knows_the_whole_database() {
        let db = db().await;
        let in_database: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' ORDER BY name",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        let tables = || CATALOG.areas.iter().flat_map(|a| &a.tables);
        // the search index is created at start-up and only repeats the data
        let in_database: Vec<String> = in_database.into_iter().filter(|t| !t.starts_with("search_")).collect();
        let mut known: Vec<String> =
            tables().map(|t| t.name.clone()).chain(CATALOG.omitted_tables.iter().map(|t| t.name.clone())).collect();
        known.sort();
        assert_eq!(known, in_database);
        for t in tables() {
            assert!(!t.label.is_empty(), "{}", t.name);
            let mut in_table: Vec<String> =
                sqlx::query_scalar("SELECT name FROM pragma_table_info(?)").bind(&t.name).fetch_all(&db).await.unwrap();
            let mut known: Vec<String> = t.columns.iter().map(|c| c.name.clone()).chain(t.omitted.iter().cloned()).collect();
            in_table.sort();
            known.sort();
            assert_eq!(known, in_table, "{}", t.name);
        }
    }

    /// Hash, secret, token, private key: left out or explicitly harmless
    #[test]
    fn suspicious_columns_stay_out() {
        const HARMLESS: &[&str] = &[
            "files.sha256",
            "api_tokens.prefix",
            "applications.token_expires_at",
            "job_applications.token_expires_at",
            "oauth_grants.refresh_expires_at",
            "app_settings.key",
            "roles.key",
            "onboarding_flags.key",
            "push_keys.public_key",
            "events.is_private",
        ];
        const SUSPICIOUS: &[&str] = &["hash", "secret", "token", "password", "private", "key", "p256dh", "endpoint"];
        for t in CATALOG.areas.iter().flat_map(|a| &a.tables) {
            for c in t.columns.iter().map(|c| &c.name) {
                let suspicious = SUSPICIOUS.iter().any(|w| c.contains(w)) || c.ends_with("auth");
                let name = format!("{}.{c}", t.name);
                assert!(!suspicious || c.ends_with("_key") || HARMLESS.contains(&name.as_str()), "{name}");
            }
        }
    }

    #[test]
    fn paths() {
        assert_eq!(segment("a/b:c*?\"<>|"), "a_b_c______");
        assert_eq!(segment("  ..  "), "ohne Titel");
        assert_eq!(segment("Plan. "), "Plan");
        assert_eq!(segment("a \u{a0} b\n"), "a b_");
        assert_eq!(segment("Mu\u{308}ller"), "Müller");
        assert_eq!(segment(&"ä".repeat(120)).chars().count(), 100);
        assert_eq!(split_ext("Plan.v2.PDF"), ("Plan.v2", ".pdf".into()));
        assert_eq!(split_ext("Plan. alt"), ("Plan. alt", String::new()));
        let mut p = Paths::default();
        assert_eq!(p.take("x", "Plan", ".pdf"), "x/Plan.pdf");
        assert_eq!(p.take("x", "plan", ".pdf"), "x/plan (2).pdf");
        assert_eq!(p.take("", "plan", ".pdf"), "plan.pdf");
        assert_eq!(file_name("Kita „Größe“ & Co.", "2026-12-22", false), "bollerwagen-export-kita-groesse-co-2026-12-22-nur-daten.zip");
        assert_eq!(file_name("!!", "2026-12-22", true), "bollerwagen-export-kita-2026-12-22.zip");
    }

    #[test]
    fn texts() {
        assert_eq!(size(0), "0 KB");
        assert_eq!(size(1001), "2 KB");
        assert_eq!(size(2_250_000), "2,3 MB");
        assert_eq!(size(1_500_000_000), "1,5 GB");
        assert_eq!(long_date("2026-01-02T08:05:00Z".parse().unwrap()), "2. Januar 2026 um 09:05");
        let images = HashMap::from([(12, "wiki/_bilder/12 a.png".to_string())]);
        let body = "![x](/api/files/12?inline=1) /api/files/13?a /api/files/ /api/files/12";
        assert_eq!(relative_images(body, &images, 1), "![x](../_bilder/12%20a.png) /api/files/13?a /api/files/ ../_bilder/12%20a.png");
        assert_eq!(number(35.0).to_string(), "35");
        assert_eq!(number(32.5).to_string(), "32.5");
    }

    /// Kita with a file of every sort
    async fn kita() -> (SqlitePool, std::sync::Arc<Files>) {
        let db = db().await;
        let store = Files::for_tests();
        for (id, name, kind, encrypted) in [
            (1, "satzung-alt.pdf", "application/pdf", 0),
            (2, "satzung-neu.pdf", "application/pdf", 0),
            (3, "Foto.PNG", "image/png", 0),
            (4, "beet.png", "image/png", 0),
            (5, "Lebenslauf.pdf", "application/pdf", 0),
            (6, "logo.png", "image/png", 0),
            (7, "nie benutzt.txt", "text/plain", 0),
        ] {
            let content = format!("Inhalt {id}").into_bytes();
            let sha = hex::encode(Sha256::digest(&content));
            sqlx::query("INSERT INTO files (id, storage_key, name, content_type, size, sha256, encrypted) VALUES (?, ?, ?, ?, 8, ?, ?)")
                .bind(id)
                .bind(format!("geheimer-ort/{id}"))
                .bind(name)
                .bind(kind)
                .bind(sha)
                .bind(encrypted)
                .execute(&db)
                .await
                .unwrap();
            store.store.put(&format!("geheimer-ort/{id}"), content).await.unwrap();
        }
        run(
            &db,
            &[
                "INSERT INTO users (id, email, name, password_hash) VALUES (1, 'eb@x.example', 'Eva', 'geheimer-hash')",
                "INSERT INTO children (id, first_name, last_name, care_hours, allergies) VALUES (1, 'Mia', 'Müller', 35, 'Erdnüsse'), (2, 'Ali', 'Ärmel', 32.5, '=1+1')",
                "INSERT INTO child_guardians (child_id, user_id, relation) VALUES (1, 1, 'Mutter')",
                "INSERT INTO groups (id, name) VALUES (1, 'Sonnen')",
                "INSERT INTO child_groups (child_id, valid_from, group_id) VALUES (1, '2020-01-01', 1)",
                "UPDATE kita_profile SET name = 'Kita Pusteblume', logo_file_id = 6",
                "INSERT INTO subjects (id, type) VALUES (1, 'document'), (2, 'task'), (3, 'wiki_page'), (4, 'wiki_page')",
                "INSERT INTO folders (id, name) VALUES (1, 'Satzung & Protokolle')",
                "INSERT INTO folders (id, name, parent_id) VALUES (2, '2026', 1)",
                "INSERT INTO documents (id, title, folder_id, subject_id) VALUES (1, 'Satzung', 2, 1)",
                "INSERT INTO document_versions (document_id, version, file_id) VALUES (1, 1, 1), (1, 2, 2)",
                "INSERT INTO tasks (id, title, subject_id) VALUES (9, 'Lampe: tauschen', 2)",
                "INSERT INTO attachments (subject_id, file_id) VALUES (2, 3)",
                "INSERT INTO wiki_pages (id, title, body, subject_id) VALUES (1, 'Garten', 'Start', 3)",
                "INSERT INTO wiki_pages (id, title, body, parent_id, subject_id) VALUES (2, 'Beete', '![b](/api/files/4?inline=1)', 1, 4)",
                "INSERT INTO wiki_page_files (page_id, file_id) VALUES (2, 4)",
                "INSERT INTO app_settings (key, value) VALUES ('modulesOff', '[\"wiki\"]')",
            ],
        )
        .await;
        (db, store.into())
    }

    async fn export(db: &SqlitePool, files: &std::sync::Arc<Files>, with_files: bool) -> Vec<u8> {
        let s = Snapshot::read(db, Timestamp::now()).await.unwrap();
        let job = Job { s, files: files.clone(), by: "Vera".into(), kita: "Kita Pusteblume".into(), with_files };
        let runtime = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || {
            let mut out = Vec::new();
            job.write(&runtime, |part| {
                out.extend(part);
                Ok(())
            })
            .unwrap();
            out
        })
        .await
        .unwrap()
    }

    fn text(zip: &mut Archive, name: &str) -> String {
        let data = zip.read(name).unwrap().unwrap_or_else(|| panic!("{name} is missing"));
        String::from_utf8(data).unwrap()
    }

    #[tokio::test]
    async fn everything_at_a_readable_place_and_no_secrets() {
        let (db, files) = kita().await;
        let bytes = export(&db, &files, true).await;
        let mut zip = Archive::open(&bytes, usize::MAX).unwrap();
        for t in CATALOG.areas.iter().flat_map(|a| a.tables.iter().map(move |t| format!("daten/{}/{}", a.folder, t.name))) {
            for ext in ["csv", "json"] {
                let content = text(&mut zip, &format!("{t}.{ext}"));
                assert!(!content.contains("geheimer-"), "{t}.{ext}");
            }
        }
        assert!(zip.read("daten/kern/sessions.csv").unwrap().is_none());

        let children = text(&mut zip, "daten/kinder-und-familien/children.json");
        assert!(children.starts_with("[\n  {\n    \"id\": 1,\n    \"firstName\": \"Mia\","), "{children}");
        assert!(children.contains("\"careHours\": 35,") && children.contains("\"careHours\": 32.5,"));
        assert!(children.contains("\"integrationStatus\": false") && children.contains("\"staffingFlags\": ["));
        let overview = text(&mut zip, "uebersichten/kinder.csv");
        let lines: Vec<&str> = overview.lines().collect();
        assert!(lines[1].starts_with("Ärmel;Ali;") && lines[1].contains(";'=1+1;"), "{overview}");
        assert!(lines[2].starts_with("Müller;Mia;;Sonnen;") && lines[2].contains(";Eva (eb@x.example, Mutter);Erdnüsse;"), "{overview}");

        for (path, id) in [
            ("dokumente/Satzung & Protokolle/2026/Satzung.pdf", 2),
            ("dokumente/Satzung & Protokolle/2026/Satzung (Fassung 1).pdf", 1),
            ("anhaenge/aufgaben/Lampe_ tauschen (#9)/Foto.png", 3),
            ("wiki/_bilder/4 beet.png", 4),
            ("logo.png", 6),
        ] {
            assert_eq!(text(&mut zip, path), format!("Inhalt {id}"), "{path}");
        }
        assert_eq!(text(&mut zip, "wiki/Garten/Beete.md"), "# Beete\n\n![b](../_bilder/4%20beet.png)\n");
        let index = text(&mut zip, "dateien.csv");
        assert_eq!(index.lines().count(), 6);
        assert!(index.lines().skip(1).all(|l| l.ends_with(";ok")) && !index.contains("nie benutzt"), "{index}");
        assert!(zip.read("FEHLER.txt").unwrap().is_none());

        let readme = text(&mut zip, "LIESMICH.txt");
        assert!(readme.starts_with("Datenexport Kita Pusteblume\r\n===========================\r\n\r\nErstellt am "));
        assert!(readme.contains("Wiki (Bereich ausgeschaltet – Daten trotzdem enthalten)"));
        assert!(readme.contains("sessions: ") && readme.contains("5 Dateien, zusammen 1 KB."), "{readme}");
        assert!(text(&mut zip, "index.html").contains("<a href=\"daten/kinder-und-familien/children.csv\">"));
        let manifest: Value = serde_json::from_str(&text(&mut zip, "export.json")).unwrap();
        assert_eq!(manifest["files"], json!({ "count": 5, "bytes": 40, "errors": 0 }));
        assert_eq!(manifest["modulesOff"], json!(["wiki"]));
    }

    #[tokio::test]
    async fn only_data_and_damaged_files() {
        let (db, files) = kita().await;
        let bytes = export(&db, &files, false).await;
        let mut zip = Archive::open(&bytes, usize::MAX).unwrap();
        for path in ["logo.png", "dateien.csv", "dokumente/Satzung & Protokolle/2026/Satzung.pdf"] {
            assert!(zip.read(path).unwrap().is_none(), "{path}");
        }
        text(&mut zip, "daten/kern/files.csv");
        text(&mut zip, "wiki/Garten/Beete.md");
        assert!(text(&mut zip, "export.json").contains("\"files\": null"));

        files.store.delete("geheimer-ort/6").await.unwrap();
        files.store.put("geheimer-ort/2", b"anders".to_vec()).await.unwrap();
        let bytes = export(&db, &files, true).await;
        let mut zip = Archive::open(&bytes, usize::MAX).unwrap();
        let errors = text(&mut zip, "FEHLER.txt");
        assert!(errors.contains("logo.png: nicht lesbar") && !errors.contains("geheimer-ort"), "{errors}");
        assert!(errors.contains("Satzung.pdf: Prüfsumme passt nicht"), "{errors}");
        assert_eq!(text(&mut zip, "dokumente/Satzung & Protokolle/2026/Satzung.pdf"), "anders");
        assert!(text(&mut zip, "LIESMICH.txt").contains("2 Datei(en) ließen sich nicht lesen"));
        let index = text(&mut zip, "dateien.csv");
        assert!(index.contains(";fehlt\r\n") && index.contains(";Prüfsumme abweichend\r\n"), "{index}");
    }

    #[test]
    fn at_most_two_at_once() {
        let (one, two) = (slot().unwrap(), slot().unwrap());
        assert_eq!(slot().err().unwrap().status(), 429);
        drop(one);
        assert!(slot().is_ok());
        drop(two);
    }
}
