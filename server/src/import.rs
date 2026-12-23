//! Import of children with their guardians, team and members (ADR 19): read the file (in memory only) → assign columns →
//! preview → take over; every import is a batch that can be undone for 7 days.
//!
//! One pass (`Run`) serves both preview and take-over, so the preview shows exactly what happens. Taking over is one
//! transaction that locks the database from the start: either the whole file or nothing, and a second import at the
//! same time already sees the people and children of the first.
//!
//! - Children: same name and birthday (in the file or already there) → skipped.
//! - Guardians and team are recognised by email. Existing people are linked or get the role, new ones are created
//!   without a password and **without an invitation**. No email, no account.
//! - Unknown groups are created unless switched off; columns without a target are ignored.

use std::collections::{HashMap, HashSet};

use axum::Json;
use axum::extract::multipart::MultipartRejection;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Multipart, Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};
use tokio::sync::Semaphore;
use unicode_normalization::UnicodeNormalization;

use crate::auth::{SessionUser, require_permission};
use crate::dates::{instant, today};
use crate::people::{ROLE_GUARDIAN, ROLE_MEMBER};
use crate::product::plain_address;
use crate::tabular::{self, MAX_COLS, MAX_ROWS, parse_date, parse_number, trim};
use crate::vacation::{IMMEDIATE, id_list};
use crate::validate::{self, Obj, invalid, path_int};
use crate::{ApiError, AppState, audit, db, families, members, people, settings, users, vacation};

const MAX_BYTES: usize = 5 * 1024 * 1024;
const UNDO_DAYS: i64 = 7;
/// Reading a spreadsheet takes a lot of memory for a moment: one at a time
static READING: Semaphore = Semaphore::const_new(1);

// --- Fields and columns ---------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Children,
    Team,
    Members,
}

/// key, label, headers that mean this field (normalised)
type Field = (&'static str, &'static str, &'static [&'static str]);

/// In the order of the template and the selection
const CHILD_FIELDS: &[Field] = &[
    ("child.firstName", "Kind: Vorname", &["vorname", "vorname kind", "kind vorname", "vorname des kindes", "rufname"]),
    ("child.lastName", "Kind: Nachname", &["nachname", "nachname kind", "kind nachname", "nachname des kindes", "familienname"]),
    ("child.fullName", "Kind: Name (Vor- und Nachname)", &["kind", "name", "name des kindes", "name kind", "kindername"]),
    (
        "child.birthDate",
        "Kind: Geburtsdatum",
        &["geburtsdatum", "geb", "geb datum", "geboren", "geburtstag", "geburtsdatum kind", "geboren am"],
    ),
    ("child.group", "Kind: Gruppe", &["gruppe", "gruppenname", "stammgruppe"]),
    (
        "child.startDate",
        "Kind: Betreuungsbeginn",
        &[
            "betreuungsbeginn",
            "aufnahme",
            "aufnahmedatum",
            "eintritt",
            "eintrittsdatum",
            "beginn",
            "vertragsbeginn",
            "startdatum",
            "kita start",
        ],
    ),
    (
        "child.careHours",
        "Kind: Betreuungsstunden je Woche",
        &["betreuungszeit", "betreuungsumfang", "wochenstunden", "stunden", "betreuungsstunden", "stunden pro woche"],
    ),
    ("g1.name", "Erziehungsberechtigte 1: Name", &[]),
    ("g1.firstName", "Erziehungsberechtigte 1: Vorname", &[]),
    ("g1.lastName", "Erziehungsberechtigte 1: Nachname", &[]),
    ("g1.email", "Erziehungsberechtigte 1: E-Mail", &[]),
    ("g1.phone", "Erziehungsberechtigte 1: Telefon", &[]),
    ("g1.relation", "Erziehungsberechtigte 1: Beziehung (z. B. Mutter)", &[]),
    ("g2.name", "Erziehungsberechtigte 2: Name", &[]),
    ("g2.firstName", "Erziehungsberechtigte 2: Vorname", &[]),
    ("g2.lastName", "Erziehungsberechtigte 2: Nachname", &[]),
    ("g2.email", "Erziehungsberechtigte 2: E-Mail", &[]),
    ("g2.phone", "Erziehungsberechtigte 2: Telefon", &[]),
    ("g2.relation", "Erziehungsberechtigte 2: Beziehung (z. B. Mutter)", &[]),
];

const PERSON_FIELDS: &[Field] = &[
    ("person.name", "Name (Vor- und Nachname)", &["name", "vollstandiger name", "mitarbeiterin", "mitarbeiter", "mitglied"]),
    ("person.firstName", "Vorname", &["vorname", "rufname"]),
    ("person.lastName", "Nachname", &["nachname", "familienname"]),
    ("person.email", "E-Mail", &["e mail", "email", "mail", "e mail adresse", "emailadresse"]),
    ("person.phone", "Telefon", &["telefon", "tel", "handy", "mobil", "telefonnummer", "mobilnummer"]),
];

const TEAM_FIELDS: &[Field] = &[
    ("person.role", "Rolle (Mitarbeiter oder Leitung)", &["rolle", "funktion", "position"]),
    ("person.group", "Stammgruppe", &["gruppe", "stammgruppe"]),
];

const MEMBER_FIELDS: &[Field] = &[
    ("person.street", "Straße", &["strasse", "str", "adresse", "anschrift", "strasse und hausnummer", "strasse hausnummer"]),
    ("person.postalCode", "PLZ", &["plz", "postleitzahl"]),
    ("person.city", "Ort", &["ort", "stadt", "wohnort"]),
    ("member.joinedAt", "Mitglied seit", &["mitglied seit", "eintritt", "eintrittsdatum", "beitritt", "beitrittsdatum"]),
    ("member.number", "Mitgliedsnummer", &["mitgliedsnummer", "mitglieds nr", "mitgliedsnr", "nr", "nummer"]),
];

impl Kind {
    const ALL: [Kind; 3] = [Kind::Children, Kind::Team, Kind::Members];

    fn parse(s: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.key() == s)
    }

    fn key(self) -> &'static str {
        match self {
            Kind::Children => "children",
            Kind::Team => "team",
            Kind::Members => "members",
        }
    }

    fn fields(self) -> impl Iterator<Item = &'static Field> {
        let (a, b): (&[Field], &[Field]) = match self {
            Kind::Children => (CHILD_FIELDS, &[]),
            Kind::Team => (PERSON_FIELDS, TEAM_FIELDS),
            Kind::Members => (PERSON_FIELDS, MEMBER_FIELDS),
        };
        a.iter().chain(b)
    }

    fn field(self, key: &str) -> Option<&'static str> {
        self.fields().map(|f| f.0).find(|k| *k == key)
    }

    /// Headers and an example row
    fn template(self) -> [&'static [&'static str]; 2] {
        match self {
            Kind::Children => [
                &[
                    "Vorname",
                    "Nachname",
                    "Geburtsdatum",
                    "Gruppe",
                    "Betreuungsbeginn",
                    "Wochenstunden",
                    "Mutter Name",
                    "Mutter E-Mail",
                    "Mutter Telefon",
                    "Vater Name",
                    "Vater E-Mail",
                    "Vater Telefon",
                ],
                &[
                    "Mia",
                    "Beispiel",
                    "14.03.2022",
                    "Raupen",
                    "01.08.2024",
                    "35",
                    "Sara Beispiel",
                    "sara@example.org",
                    "0171 3920000",
                    "Tom Beispiel",
                    "tom@example.org",
                    "",
                ],
            ],
            Kind::Team => [
                &["Vorname", "Nachname", "E-Mail", "Telefon", "Rolle", "Stammgruppe"],
                &["Jana", "Muster", "jana@example.org", "0171 3920001", "Mitarbeiter", "Raupen"],
            ],
            Kind::Members => [
                &["Vorname", "Nachname", "E-Mail", "Telefon", "Straße", "PLZ", "Ort", "Mitglied seit", "Mitgliedsnummer"],
                &["Alex", "Beispiel", "alex@example.org", "", "Musterweg 3", "12345", "Musterstadt", "01.09.2023", "42"],
            ],
        }
    }
}

/// Header in one spelling: lower case, no accents, only letters, digits and single spaces
fn normalize_header(h: &str) -> String {
    let plain: String = h
        .to_lowercase()
        .replace('ß', "ss")
        .nfkd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() { c } else { ' ' })
        .collect();
    plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// „mutter …“, „eb 2 …“, „erziehungsberechtigter1 …“ → which guardian, and the rest of the header
fn guardian_slot(h: &str) -> Option<(usize, &str)> {
    let boundary = |rest: &str| !rest.starts_with(|c: char| c.is_ascii_alphanumeric());
    for (slot, word) in [(1, "mutter"), (2, "vater")] {
        if let Some(rest) = h.strip_prefix(word).filter(|r| boundary(r)) {
            return Some((slot, rest.trim()));
        }
    }
    const WORDS: &[&str] = &[
        "eb",
        "erziehungsberechtigter",
        "erziehungsberechtigte",
        "erziehungsberechtigt",
        "elternteil",
        "eltern",
        "sorgeberechtigter",
        "sorgeberechtigte",
        "sorgeberechtigt",
        "kontakt",
        "elter",
    ];
    WORDS.iter().find_map(|word| {
        let rest = h.strip_prefix(word)?;
        let rest = rest.strip_prefix(' ').unwrap_or(rest);
        let (slot, rest) = [(1, '1'), (2, '2')].into_iter().find_map(|(slot, d)| Some((slot, rest.strip_prefix(d)?)))?;
        boundary(rest).then_some((slot, rest.trim()))
    })
}

fn guess_field(kind: Kind, h: &str) -> Option<&'static str> {
    if kind == Kind::Children
        && let Some((slot, rest)) = guardian_slot(h)
    {
        const ATTRIBUTES: &[(&[&str], &str)] = &[
            (&["email", "mail"], "email"),
            (&["telefon", "tel", "handy", "mobil", "telefonnummer", "mobilnummer"], "phone"),
            (&["vorname"], "firstName"),
            (&["nachname", "familienname"], "lastName"),
            (&["beziehung", "verhaltnis"], "relation"),
        ];
        let attribute = ATTRIBUTES.iter().find(|(words, _)| rest.split(' ').any(|w| words.contains(&w))).map(|a| a.1);
        let attribute = attribute.or((rest.is_empty() || rest == "name").then_some("name"))?;
        return kind.field(&format!("g{slot}.{attribute}"));
    }
    kind.fields().find(|f| f.2.contains(&h)).map(|f| f.0)
}

/// Remembered assignment, otherwise from the headers; every field at most once
fn suggest_mapping(kind: Kind, headers: &[String], remembered: &Value) -> Vec<Option<&'static str>> {
    let mut used = HashSet::new();
    let mut out: Vec<Option<&'static str>> = headers
        .iter()
        .map(|raw| {
            let h = normalize_header(raw);
            let known = remembered.get(&h).and_then(Value::as_str).and_then(|f| kind.field(f));
            known.or_else(|| guess_field(kind, &h)).filter(|f| used.insert(*f))
        })
        .collect();
    // “Vorname” + “Name”: then “Name” is the last name
    for (full, first, last) in
        [("child.fullName", "child.firstName", "child.lastName"), ("person.name", "person.firstName", "person.lastName")]
    {
        if out.contains(&Some(first))
            && !out.contains(&Some(last))
            && let Some(f) = out.iter_mut().find(|f| **f == Some(full))
        {
            *f = Some(last);
        }
    }
    out
}

/// Keeps the assignment for the next file of this kind
async fn remember_mapping(c: &mut SqliteConnection, input: &Input) -> Result<(), sqlx::Error> {
    let mine: Map<String, Value> =
        input.headers.iter().zip(&input.mapping).filter_map(|(h, f)| Some((normalize_header(h), json!((*f)?)))).collect();
    let mut all = settings::get_in(c).await?.remove("importMappings").unwrap_or_default();
    if !all.is_object() {
        all = json!({});
    }
    all[input.kind.key()] = Value::Object(mine);
    settings::update_in(c, &Map::from_iter([("importMappings".to_string(), all)])).await
}

// --- One pass over the file -----------------------------------------------------------------------

struct Input {
    kind: Kind,
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
    mapping: Vec<Option<&'static str>>,
    /// create unknown groups (otherwise the row is an error)
    create_groups: bool,
    file_name: Option<String>,
}

/// Stored as JSON in this order
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Counts {
    children: i64,
    guardians_new: i64,
    guardians_linked: i64,
    families: i64,
    groups: i64,
    team: i64,
    members: i64,
    skipped: i64,
    errors: i64,
}

impl Counts {
    fn text(&self, kind: Kind) -> String {
        let mut parts = match kind {
            Kind::Children => {
                let mut p = vec![format!("{} Kinder", self.children), format!("{} Erziehungsberechtigte neu", self.guardians_new)];
                if self.guardians_linked > 0 {
                    p.push(format!("{} verknüpft", self.guardians_linked));
                }
                p.push(format!("{} Familien", self.families));
                p
            }
            Kind::Team => vec![format!("{} Personen im Team", self.team)],
            Kind::Members => vec![format!("{} Vereinsmitglieder", self.members)],
        };
        if self.groups > 0 {
            parts.push(format!("{} Gruppen neu", self.groups));
        }
        parts.join(", ")
    }
}

#[derive(Serialize)]
struct RowResult {
    /// line in the file (1 = header)
    line: usize,
    /// new, partial, existing, error
    status: &'static str,
    label: String,
    notes: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    rows: Vec<RowResult>,
    counts: Counts,
    new_groups: Vec<String>,
    ignored: Vec<String>,
    /// Only after an import, not in the preview
    #[serde(skip_serializing_if = "Option::is_none")]
    batch_id: Option<i64>,
}

/// What the batch created or added, for undoing it
struct Item {
    entity_type: &'static str,
    entity_id: i64,
    extra: Option<String>,
}

#[derive(Clone)]
struct KnownUser {
    id: i64,
    name: String,
    is_service: bool,
}

struct Group {
    id: i64,
    archived: bool,
}

/// „Vorname Nachname“ or „Nachname, Vorname“
fn split_name(full: &str) -> (String, String) {
    let v = full.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some((last, rest)) = v.split_once(',') {
        let first = rest.split(',').next().unwrap_or_default();
        return (first.trim().into(), last.trim().into());
    }
    match v.rsplit_once(' ') {
        Some((first, last)) => (first.into(), last.into()),
        None => (v, String::new()),
    }
}

fn staff_role(s: &str) -> Option<&'static str> {
    match normalize_header(s).as_str() {
        "mitarbeiter" | "mitarbeiterin" | "erzieher" | "erzieherin" | "fachkraft" | "padagogische fachkraft" | "team" => {
            Some("mitarbeiter")
        }
        "leitung" | "kitaleitung" | "kita leitung" | "leiterin" | "leiter" => Some("leitung"),
        _ => None,
    }
}

/// first name, last name, birthday
type ChildKey = (String, String, String);

fn child_key(first: &str, last: &str, birth: Option<&str>) -> ChildKey {
    (trim(first).to_lowercase(), trim(last).to_lowercase(), birth.unwrap_or_default().to_string())
}

fn or<'a>(a: &'a str, b: &'a str) -> &'a str {
    if a.is_empty() { b } else { a }
}

/// Status as in `RowResult` or „skipped“, label, notes
type Checked = (&'static str, String, Vec<String>);

const TWICE: &str = "Steht weiter oben schon in der Datei";

struct Run<'a> {
    c: &'a mut SqliteConnection,
    input: &'a Input,
    write: bool,
    /// Roles are given by those who manage accounts. Without that an import adds staff with the plain role only.
    gives_roles: bool,
    columns: HashMap<&'static str, usize>,
    groups: HashMap<String, Group>,
    /// by email
    users: HashMap<String, KnownUser>,
    roles: HashSet<(i64, String)>,
    /// in the database before
    children: HashSet<ChildKey>,
    seen_children: HashSet<ChildKey>,
    seen_people: HashSet<String>,
    /// created in this run, by email
    created: HashMap<String, i64>,
    families_before: i64,
    counts: Counts,
    new_groups: Vec<String>,
    items: Vec<Item>,
}

impl<'a> Run<'a> {
    async fn new(c: &'a mut SqliteConnection, input: &'a Input, write: bool, actor: &SessionUser) -> Result<Self, sqlx::Error> {
        let mut columns = HashMap::new();
        for (i, field) in input.mapping.iter().enumerate() {
            if let Some(f) = field {
                columns.entry(*f).or_insert(i);
            }
        }
        let mut groups: HashMap<String, Group> = HashMap::new();
        let rows: Vec<(i64, String, bool)> =
            sqlx::query_as("SELECT id, name, archived_at IS NOT NULL FROM groups ORDER BY sort_order, name").fetch_all(&mut *c).await?;
        for (id, name, archived) in rows {
            let key = trim(&name).to_lowercase();
            // an active group wins over an archived one of the same name
            if !archived || !groups.contains_key(&key) {
                groups.insert(key, Group { id, archived });
            }
        }
        let users: Vec<(String, i64, String, bool)> =
            sqlx::query_as("SELECT email, id, name, is_service FROM users").fetch_all(&mut *c).await?;
        let children: Vec<(String, String, Option<String>)> =
            sqlx::query_as("SELECT first_name, last_name, birth_date FROM children").fetch_all(&mut *c).await?;
        Ok(Run {
            columns,
            groups,
            users: users.into_iter().map(|(email, id, name, is_service)| (email, KnownUser { id, name, is_service })).collect(),
            roles: sqlx::query_as("SELECT user_id, role_key FROM user_roles").fetch_all(&mut *c).await?.into_iter().collect(),
            children: children.into_iter().map(|(f, l, b)| child_key(&f, &l, b.as_deref())).collect(),
            seen_children: HashSet::new(),
            seen_people: HashSet::new(),
            created: HashMap::new(),
            families_before: families::max_family_id(c).await?,
            counts: Counts::default(),
            new_groups: vec![],
            items: vec![],
            c,
            input,
            write,
            gives_roles: actor.can("users.manage"),
        })
    }

    fn get(&self, row: &'a [String], field: &str) -> &'a str {
        self.columns.get(field).and_then(|i| row.get(*i)).map_or("", |s| trim(s))
    }

    fn item(&mut self, entity_type: &'static str, entity_id: i64, extra: Option<String>) {
        self.items.push(Item { entity_type, entity_id, extra });
    }

    /// `Err` = the group cannot be used; the note says why
    async fn group(&mut self, raw: &str, notes: &mut Vec<String>) -> Result<Result<Option<i64>, ()>, sqlx::Error> {
        let name: String = raw.chars().take(50).collect();
        let name = trim(&name);
        if name.is_empty() {
            return Ok(Ok(None));
        }
        let key = name.to_lowercase();
        match self.groups.get(&key) {
            Some(g) if g.archived => {
                notes.push(format!("Gruppe „{name}“ ist archiviert"));
                return Ok(Err(()));
            }
            Some(g) => return Ok(Ok(Some(g.id))),
            None if !self.input.create_groups => {
                notes.push(format!("Gruppe „{name}“ gibt es nicht"));
                return Ok(Err(()));
            }
            None => {}
        }
        let mut id = 0;
        if self.write {
            id = sqlx::query_scalar("INSERT INTO groups (name) VALUES (?) RETURNING id").bind(name).fetch_one(&mut *self.c).await?;
            self.item("group", id, None);
        }
        self.new_groups.push(name.to_string());
        self.groups.insert(key, Group { id, archived: false });
        self.counts.groups += 1;
        Ok(Ok(Some(id)))
    }

    async fn new_person(&mut self, email: &str, name: &str, role: &str, profile: &[(&str, &str)]) -> Result<i64, sqlx::Error> {
        let mut id = 0;
        if self.write {
            id = sqlx::query_scalar("INSERT INTO users (email, name, password_hash) VALUES (?, ?, '') RETURNING id")
                .bind(email)
                .bind(name)
                .fetch_one(&mut *self.c)
                .await?;
            people::add_role(self.c, id, role).await?;
            let profile: Vec<_> = profile.iter().filter(|p| !p.1.is_empty()).map(|(col, v)| (*col, Some(v.to_string()))).collect();
            people::upsert_profile_in(self.c, id, &profile).await?;
            self.roles.insert((id, role.to_string()));
            self.item("user", id, None);
        }
        self.created.insert(email.to_string(), id);
        Ok(id)
    }

    /// Whether the existing person did not have the role before
    async fn grant_role(&mut self, id: i64, role: &str) -> Result<bool, sqlx::Error> {
        let added = self.roles.insert((id, role.to_string()));
        if added && self.write {
            people::add_role(self.c, id, role).await?;
            self.item("role", id, Some(role.to_string()));
        }
        Ok(added)
    }

    async fn child(&mut self, row: &'a [String]) -> Result<Checked, ApiError> {
        let mut notes = Vec::new();
        let (mut first, mut last) = (self.get(row, "child.firstName").to_string(), self.get(row, "child.lastName").to_string());
        let full = self.get(row, "child.fullName");
        if (first.is_empty() || last.is_empty()) && !full.is_empty() {
            let (f, l) = split_name(full);
            first = or(&first, &f).to_string();
            last = or(&last, &l).to_string();
        }
        let name = format!("{first} {last}");
        let label = or(name.trim(), "(ohne Namen)").to_string();
        if first.is_empty() || last.is_empty() {
            return Ok(("error", label, vec!["Vor- und Nachname des Kindes fehlen".into()]));
        }
        let raw = self.get(row, "child.birthDate");
        let birth = parse_date(raw).map(|d| d.to_string());
        if !raw.is_empty() && birth.is_none() {
            notes.push(format!("Geburtsdatum „{raw}“ nicht lesbar (TT.MM.JJJJ)"));
        }
        let raw = self.get(row, "child.startDate");
        let start = parse_date(raw);
        if !raw.is_empty() && start.is_none() {
            notes.push(format!("Betreuungsbeginn „{raw}“ nicht lesbar"));
        }
        let raw = self.get(row, "child.careHours");
        let hours = parse_number(raw);
        if !raw.is_empty() && hours.is_none() {
            notes.push(format!("Stunden „{raw}“ nicht lesbar"));
        }
        if !notes.is_empty() {
            return Ok(("error", label, notes));
        }
        let key = child_key(&first, &last, birth.as_deref());
        if self.seen_children.contains(&key) {
            return Ok(("skipped", label, vec![TWICE.into()]));
        }
        if self.children.contains(&key) {
            let note = "Kind ist schon angelegt (gleicher Name und Geburtstag) – übersprungen";
            return Ok(("skipped", label, vec![note.into()]));
        }
        let Ok(group) = self.group(self.get(row, "child.group"), &mut notes).await? else {
            return Ok(("error", label, notes));
        };
        self.seen_children.insert(key);
        let mut child = 0;
        if self.write {
            let start_date = start.map(|d| d.to_string());
            child = families::create_child(self.c, &first, &last, birth.as_deref(), start_date.as_deref(), hours).await?;
            self.item("child", child, None);
            if group.is_some() {
                families::set_child_group(self.c, child, group, start.unwrap_or_else(today).min(today())).await?;
            }
        }
        self.counts.children += 1;
        if group.is_some() && birth.is_none() {
            notes.push("ohne Geburtsdatum".into());
        }
        let mut status = "new";
        let mut linked = HashSet::new();
        for n in [1, 2] {
            if !self.guardian(row, n, child, &last, &mut linked, &mut notes).await? {
                status = "partial";
            }
        }
        Ok((status, label, notes))
    }

    /// `false`: the guardian in the file could not be taken over
    async fn guardian(
        &mut self,
        row: &'a [String],
        n: usize,
        child: i64,
        child_last_name: &str,
        linked: &mut HashSet<i64>,
        notes: &mut Vec<String>,
    ) -> Result<bool, ApiError> {
        let field = |attribute: &str| format!("g{n}.{attribute}");
        let email = self.get(row, &field("email")).to_lowercase();
        let mut name = self.get(row, &field("name")).to_string();
        if name.is_empty() {
            let first = self.get(row, &field("firstName"));
            let last = or(self.get(row, &field("lastName")), if first.is_empty() { "" } else { child_last_name });
            name = format!("{first} {last}").trim().to_string();
        }
        if email.is_empty() && name.is_empty() {
            return Ok(true);
        }
        if !plain_address(&email) {
            let who = if name.is_empty() { format!("Erziehungsberechtigte {n}") } else { name };
            let why = if email.is_empty() { "ohne E-Mail".to_string() } else { format!("E-Mail „{email}“ ungültig") };
            notes.push(format!("{who}: {why} – nicht übernommen"));
            return Ok(false);
        }
        let display = or(&name, &email).to_string();
        let existing = self.users.get(&email).cloned();
        if existing.as_ref().is_some_and(|u| u.is_service) {
            notes.push(format!("{display}: Die E-Mail gehört zu einem Dienstkonto – nicht übernommen"));
            return Ok(false);
        }
        let user = if let Some(id) = self.created.get(&email) {
            *id
        } else if let Some(u) = existing {
            self.counts.guardians_linked += 1;
            notes.push(format!("{display}: bestehende Person verknüpft"));
            self.grant_role(u.id, ROLE_GUARDIAN).await?;
            u.id
        } else {
            self.counts.guardians_new += 1;
            let name = or(&name, email.split('@').next().unwrap_or_default());
            let phone = self.get(row, &field("phone"));
            self.new_person(&email, name, ROLE_GUARDIAN, &[("phone", phone)]).await?
        };
        // the same person in both places: the first one counts
        if self.write && linked.insert(user) {
            let before = families::family_ids_of_user(self.c, user).await?;
            let relation = self.relation(row, n);
            families::link_guardian(self.c, child, user, relation).await?;
            // joined a family that was there before: undoing the import takes the person out again
            for f in families::family_ids_of_user(self.c, user).await? {
                if f <= self.families_before && !before.contains(&f) {
                    self.item("family_member", user, Some(f.to_string()));
                }
            }
        }
        Ok(true)
    }

    /// From its column, otherwise from the header („Mutter E-Mail“)
    fn relation(&self, row: &'a [String], n: usize) -> Option<String> {
        let given = self.get(row, &format!("g{n}.relation"));
        if !given.is_empty() {
            return Some(given.to_string());
        }
        let column = self.columns.get(format!("g{n}.email").as_str()).or_else(|| self.columns.get(format!("g{n}.name").as_str()))?;
        let header = self.input.headers[*column].to_lowercase();
        [("mutter", "Mutter"), ("vater", "Vater")].into_iter().find(|(start, _)| header.starts_with(start)).map(|r| r.1.to_string())
    }

    /// Team and members
    async fn person(&mut self, row: &'a [String]) -> Result<Checked, ApiError> {
        let team = self.input.kind == Kind::Team;
        let mut notes = Vec::new();
        let email = self.get(row, "person.email").to_lowercase();
        let mut name = self.get(row, "person.name").to_string();
        if name.is_empty() {
            name = format!("{} {}", self.get(row, "person.firstName"), self.get(row, "person.lastName")).trim().to_string();
        }
        let label = or(or(&name, &email), "(leer)").to_string();
        if name.is_empty() {
            notes.push("Name fehlt".into());
        }
        if email.is_empty() {
            notes.push("E-Mail fehlt (nötig für das Konto)".into());
        } else if !plain_address(&email) {
            notes.push(format!("E-Mail „{email}“ ungültig"));
        }
        let mut role = if team { "mitarbeiter" } else { ROLE_MEMBER };
        let raw = self.get(row, "person.role");
        if team && !raw.is_empty() {
            match staff_role(raw) {
                Some(r) if r != role && !self.gives_roles => {
                    notes.push(format!("Rolle „{raw}“ kann nur vergeben, wer Nutzer und Rollen verwalten darf"));
                }
                Some(r) => role = r,
                None => notes.push(format!("Rolle „{raw}“ unbekannt (Mitarbeiter oder Leitung)")),
            }
        }
        let raw = self.get(row, "member.joinedAt");
        let joined = parse_date(raw);
        if !raw.is_empty() && joined.is_none() {
            notes.push(format!("„Mitglied seit“ nicht lesbar: {raw}"));
        }
        if !notes.is_empty() {
            return Ok(("error", label, notes));
        }
        if !self.seen_people.insert(email.clone()) {
            return Ok(("skipped", label, vec![TWICE.into()]));
        }
        let existing = self.users.get(&email).cloned();
        let status = if existing.is_some() { "existing" } else { "new" };
        let user = match existing {
            Some(u) if u.is_service => return Ok(("error", label, vec!["Die E-Mail gehört zu einem Dienstkonto".into()])),
            Some(u) => {
                let added = self.grant_role(u.id, role).await?;
                notes.push(format!("bestehende Person ({}) – {}", u.name, if added { "Rolle ergänzt" } else { "hat die Rolle schon" }));
                u.id
            }
            None => {
                let profile =
                    [("phone", "person.phone"), ("street", "person.street"), ("postal_code", "person.postalCode"), ("city", "person.city")]
                        .map(|(col, f)| (col, self.get(row, f)));
                self.new_person(&email, &name, role, &profile).await?
            }
        };
        if team {
            match self.group(self.get(row, "person.group"), &mut notes).await? {
                // the person is still taken over, only without the group
                Err(()) => notes.push("ohne Stammgruppe übernommen".into()),
                Ok(Some(g)) if self.write => {
                    if vacation::assign_home_group(self.c, user, g).await? {
                        self.item("staff_group", user, Some(g.to_string()));
                    }
                }
                Ok(_) => {}
            }
            self.counts.team += 1;
        } else {
            let number = Some(self.get(row, "member.number")).filter(|s| !s.is_empty());
            if self.write && members::ensure_membership(self.c, user, joined.unwrap_or_else(today), number).await? {
                self.item("membership", user, None);
            }
            self.counts.members += 1;
        }
        Ok((status, label, notes))
    }

    async fn all(mut self, actor: Option<&SessionUser>) -> Result<Outcome, ApiError> {
        let input = self.input;
        let mut rows = Vec::with_capacity(input.rows.len());
        for (i, row) in input.rows.iter().enumerate() {
            let (mut status, label, notes) = match input.kind {
                Kind::Children => self.child(row).await?,
                Kind::Team | Kind::Members => self.person(row).await?,
            };
            match status {
                "error" => self.counts.errors += 1,
                "skipped" => {
                    self.counts.skipped += 1;
                    status = "existing";
                }
                _ => {}
            }
            rows.push(RowResult { line: i + 2, status, label, notes });
        }
        let mut batch_id = None;
        if let Some(actor) = actor {
            let families = families::family_ids_above(self.c, self.families_before).await?;
            self.counts.families = families.len() as i64;
            for f in families {
                self.item("family", f, None);
            }
            batch_id = Some(self.store(actor).await?);
        } else if input.kind == Kind::Children {
            self.counts.families = self.estimate_families();
        }
        let ignored = input.headers.iter().zip(&input.mapping).filter(|(_, f)| f.is_none()).map(|(h, _)| h.clone()).collect();
        Ok(Outcome { rows, counts: self.counts, new_groups: self.new_groups, ignored, batch_id })
    }

    /// Batch and items
    async fn store(&mut self, actor: &SessionUser) -> Result<i64, ApiError> {
        let summary = serde_json::to_string(&self.counts).map_err(|e| ApiError::new(500, e.to_string()))?;
        let id =
            sqlx::query_scalar("INSERT INTO import_batches (kind, file_name, created_by, summary_json) VALUES (?, ?, ?, ?) RETURNING id")
                .bind(self.input.kind.key())
                .bind(&self.input.file_name)
                .bind(actor.id)
                .bind(summary)
                .fetch_one(&mut *self.c)
                .await?;
        for item in &self.items {
            sqlx::query("INSERT INTO import_items (batch_id, entity_type, entity_id, extra) VALUES (?, ?, ?, ?)")
                .bind(id)
                .bind(item.entity_type)
                .bind(item.entity_id)
                .bind(&item.extra)
                .execute(&mut *self.c)
                .await?;
        }
        Ok(id)
    }

    /// Families in the preview: children that share the email of a guardian form one family
    fn estimate_families(&self) -> i64 {
        fn root(parent: &mut [usize], mut i: usize) -> usize {
            while parent[i] != i {
                parent[i] = parent[parent[i]];
                i = parent[i];
            }
            i
        }
        let mut parent: Vec<usize> = Vec::new();
        let mut by_email: HashMap<String, usize> = HashMap::new();
        for row in &self.input.rows {
            let emails = ["g1.email", "g2.email"].map(|f| self.get(row, f).to_lowercase());
            let emails: Vec<String> = emails.into_iter().filter(|e| plain_address(e)).collect();
            if emails.is_empty() || or(self.get(row, "child.firstName"), self.get(row, "child.fullName")).is_empty() {
                continue;
            }
            let me = parent.len();
            parent.push(me);
            for email in emails {
                let other = *by_email.entry(email).or_insert(me);
                let (a, b) = (root(&mut parent, other), root(&mut parent, me));
                parent[a] = b;
            }
        }
        parent.iter().enumerate().filter(|(i, p)| i == *p).count() as i64
    }
}

/// The whole import, in one transaction
async fn take_over(db: &SqlitePool, input: &Input, actor: &SessionUser) -> Result<Outcome, ApiError> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let outcome = Run::new(&mut tx, input, true, actor).await?.all(Some(actor)).await?;
    remember_mapping(&mut tx, input).await?;
    let summary = format!("Import: {}", outcome.counts.text(input.kind));
    let id = outcome.batch_id.map(|id| id.to_string());
    audit::write(&mut *tx, Some((actor.id, &actor.name)), "import.completed", "import_batch", id, &summary).await?;
    tx.commit().await?;
    Ok(outcome)
}

// --- Batches and undo -----------------------------------------------------------------------------

#[derive(sqlx::FromRow)]
struct Batch {
    id: i64,
    kind: String,
    file_name: Option<String>,
    created_at: String,
    created_by: Option<String>,
    summary_json: String,
    undone_at: Option<String>,
}

const BATCHES: &str = "SELECT b.id, b.kind, b.file_name, b.created_at, u.name AS created_by, b.summary_json, b.undone_at
     FROM import_batches b LEFT JOIN users u ON u.id = b.created_by";

impl Batch {
    /// Why the batch cannot be undone (any more)
    async fn blocker(&self, c: &mut SqliteConnection, now: Timestamp) -> Result<Option<String>, sqlx::Error> {
        if self.undone_at.is_some() {
            return Ok(Some("schon zurückgenommen".into()));
        }
        if instant(&self.created_at).is_none_or(|t| now.as_millisecond() - t.as_millisecond() > UNDO_DAYS * 86_400_000) {
            return Ok(Some(format!("älter als {UNDO_DAYS} Tage")));
        }
        let people: Vec<i64> = sqlx::query_scalar("SELECT entity_id FROM import_items WHERE batch_id = ? AND entity_type = 'user'")
            .bind(self.id)
            .fetch_all(&mut *c)
            .await?;
        // without a password people can sign in with a link by email
        let used: bool = sqlx::query_scalar(
            "WITH p AS (SELECT value AS id FROM json_each(?))
             SELECT EXISTS (SELECT 1 FROM invitations WHERE kind = 'account' AND user_id IN (SELECT id FROM p))
                 OR EXISTS (SELECT 1 FROM users WHERE password_hash != '' AND id IN (SELECT id FROM p))
                 OR EXISTS (SELECT 1 FROM sessions WHERE user_id IN (SELECT id FROM p))
                 OR EXISTS (SELECT 1 FROM login_tokens WHERE used_at IS NOT NULL AND user_id IN (SELECT id FROM p))",
        )
        .bind(id_list(&people))
        .fetch_one(&mut *c)
        .await?;
        if used {
            return Ok(Some("Personen aus dem Import wurden schon eingeladen".into()));
        }
        // Taking back deletes the children with everything about them. What was entered since is not from the file
        // and cannot be read in again, so it must not go along unnoticed.
        let children: Vec<i64> = sqlx::query_scalar("SELECT entity_id FROM import_items WHERE batch_id = ? AND entity_type = 'child'")
            .bind(self.id)
            .fetch_all(&mut *c)
            .await?;
        let list = id_list(&children);
        // the import itself fills these
        if touched(c, "children", "child", &list, &["child_groups", "child_guardians", "family_children"]).await? {
            return Ok(Some("Zu Kindern aus dem Import wurde seither etwas eingetragen".into()));
        }
        // the same for people: their documents, entitlements and working times go with the account
        // Not counted: what the import writes itself, what the check above has looked at already, and messages that
        // go to everybody
        let own = [
            "user_roles",
            "memberships",
            "staff_groups",
            "family_members",
            "child_guardians",
            "import_items",
            "login_tokens",
            "invitations",
            "sessions",
            "notifications",
        ];
        if touched(c, "users", "user", &id_list(&people), &own).await? {
            return Ok(Some("Zu Personen aus dem Import wurde seither etwas eingetragen".into()));
        }
        Ok(None)
    }
}

/// Was anything entered about these rows of `table` that the import did not write itself (`own`)?
async fn touched(c: &mut SqliteConnection, table: &str, entity: &str, list: &str, own: &[&str]) -> Result<bool, sqlx::Error> {
    let logged: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM audit_log WHERE entity_type = ? AND entity_id IN (SELECT CAST(value AS TEXT) FROM json_each(?)))",
    )
    .bind(entity)
    .bind(list)
    .fetch_one(&mut *c)
    .await?;
    if logged {
        return Ok(true);
    }
    for r in db::references(c, table).await? {
        if own.iter().any(|o| r.table == format!("\"{o}\"")) {
            continue;
        }
        let found: bool = sqlx::query_scalar(AssertSqlSafe(format!(
            "SELECT EXISTS (SELECT 1 FROM {} WHERE {} IN (SELECT value FROM json_each(?)))",
            r.table, r.column
        )))
        .bind(list)
        .fetch_one(&mut *c)
        .await?;
        if found {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Takes back everything the batch created
async fn undo(db: &SqlitePool, id: i64, actor: &SessionUser) -> Result<(), ApiError> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let batch: Option<Batch> = sqlx::query_as(AssertSqlSafe(format!("{BATCHES} WHERE b.id = ?"))).bind(id).fetch_optional(&mut *tx).await?;
    let batch = batch.ok_or_else(|| ApiError::new(404, "Import nicht gefunden"))?;
    if let Some(why) = batch.blocker(&mut tx, Timestamp::now()).await? {
        return Err(ApiError::new(409, format!("Kann nicht zurückgenommen werden: {why}")));
    }
    let items: Vec<(String, i64, Option<String>)> =
        sqlx::query_as("SELECT entity_type, entity_id, extra FROM import_items WHERE batch_id = ? ORDER BY id")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    let of = |kind: &str| -> Vec<(i64, Option<String>)> { items.iter().filter(|i| i.0 == kind).map(|i| (i.1, i.2.clone())).collect() };
    let ids = |kind: &str| -> Vec<i64> { of(kind).into_iter().map(|i| i.0).collect() };
    // items of older batches have no group here
    let with_other = |kind: &str| -> Vec<(i64, i64)> { of(kind).into_iter().filter_map(|(id, x)| Some((id, x?.parse().ok()?))).collect() };

    sqlx::query("DELETE FROM children WHERE id IN (SELECT value FROM json_each(?))").bind(id_list(&ids("child"))).execute(&mut *tx).await?;
    for (user, role) in of("role") {
        people::remove_role(&mut tx, user, role.as_deref().unwrap_or_default()).await?;
    }
    for user in ids("membership") {
        sqlx::query("DELETE FROM memberships WHERE user_id = ?").bind(user).execute(&mut *tx).await?;
    }
    for (user, group) in with_other("staff_group") {
        sqlx::query("DELETE FROM staff_groups WHERE user_id = ? AND group_id = ?").bind(user).bind(group).execute(&mut *tx).await?;
    }
    for (user, family) in with_other("family_member") {
        sqlx::query("DELETE FROM family_members WHERE family_id = ? AND user_id = ?").bind(family).bind(user).execute(&mut *tx).await?;
    }
    users::delete_users(&mut tx, &ids("user")).await?;
    // families that others use by now stay: children entered by hand, duties, hours
    delete_unused(&mut tx, "families", &ids("family"), &["\"family_members\""]).await?;
    delete_unused(&mut tx, "groups", &ids("group"), &[]).await?;
    sqlx::query("UPDATE import_batches SET undone_at = ? WHERE id = ?").bind(crate::iso_now()).bind(id).execute(&mut *tx).await?;
    let counts: Counts = serde_json::from_str(&batch.summary_json).unwrap_or_default();
    let text = Kind::parse(&batch.kind).map(|k| counts.text(k)).unwrap_or_default();
    let summary = format!("Import zurückgenommen ({text})");
    let entity = Some(id.to_string());
    audit::write(&mut *tx, Some((actor.id, &actor.name)), "import.undone", "import_batch", entity, &summary).await?;
    tx.commit().await?;
    Ok(())
}

/// Deletes the rows no other table refers to, apart from the `ignored` (quoted) ones
async fn delete_unused(c: &mut SqliteConnection, table: &str, ids: &[i64], ignored: &[&str]) -> Result<(), sqlx::Error> {
    if ids.is_empty() {
        return Ok(());
    }
    let references: Vec<db::Reference> =
        db::references(c, table).await?.into_iter().filter(|r| !ignored.contains(&r.table.as_str())).collect();
    'rows: for id in ids {
        for r in &references {
            if r.is_used(c, *id).await? {
                continue 'rows;
            }
        }
        sqlx::query(AssertSqlSafe(format!("DELETE FROM {table} WHERE id = ?"))).bind(id).execute(&mut *c).await?;
    }
    Ok(())
}

// --- Routes ---------------------------------------------------------------------------------------

async fn start(state: &AppState, headers: &HeaderMap) -> Result<(SqlitePool, SessionUser), ApiError> {
    let db = state.db().await;
    let me = require_permission(state, &db, headers, "import.run").await?;
    Ok((db, me))
}

fn text_cells(v: &Value, at: &str) -> Result<Vec<String>, ApiError> {
    let cells = v.as_array().ok_or_else(|| invalid(at, "Liste erwartet"))?;
    if cells.len() > MAX_COLS {
        return Err(invalid(at, &format!("Höchstens {MAX_COLS} Spalten")));
    }
    cells
        .iter()
        .map(|c| match c.as_str() {
            Some(s) if s.chars().count() <= 2000 => Ok(s.to_string()),
            Some(_) => Err(invalid(at, "Höchstens 2000 Zeichen je Zelle")),
            None => Err(invalid(at, "Text erwartet")),
        })
        .collect()
}

fn input(body: Result<Json<Value>, JsonRejection>) -> Result<Input, ApiError> {
    let m = validate::object(body)?;
    let o = Obj(&m);
    let kinds = Kind::ALL.map(Kind::key);
    let kind = o.opt_enum("kind", &kinds, false)?.flatten().and_then(|k| Kind::parse(&k));
    let kind = kind.ok_or_else(|| invalid("kind", &format!("Erwartet: {}", kinds.join(", "))))?;
    let headers = text_cells(o.get("headers").unwrap_or(&Value::Null), "headers")?;
    if headers.is_empty() {
        return Err(invalid("headers", "Mindestens eine Spalte erwartet"));
    }
    let rows = o.get("rows").and_then(Value::as_array).ok_or_else(|| invalid("rows", "Liste erwartet"))?;
    if rows.is_empty() {
        return Err(invalid("rows", "Die Datei enthält keine Zeilen"));
    }
    if rows.len() > MAX_ROWS {
        return Err(invalid("rows", &format!("Höchstens {MAX_ROWS} Zeilen")));
    }
    let rows = rows.iter().enumerate().map(|(i, r)| text_cells(r, &format!("rows.{i}"))).collect::<Result<_, _>>()?;
    let mapping = o.get("mapping").and_then(Value::as_array).ok_or_else(|| invalid("mapping", "Liste erwartet"))?;
    if mapping.len() != headers.len() {
        return Err(ApiError::new(400, "Zuordnung passt nicht zu den Spalten"));
    }
    let mapping = mapping
        .iter()
        .map(|v| match v {
            Value::Null => Ok(None),
            Value::String(s) => kind.field(s).map(Some).ok_or_else(|| ApiError::new(400, "Unbekanntes Feld in der Zuordnung")),
            _ => Err(invalid("mapping", "Text erwartet")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let create_groups = o.opt_bool("createGroups")?.unwrap_or(true);
    let file_name = match o.get("fileName") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.chars().count() <= 200 => Some(s.clone()),
        Some(_) => return Err(invalid("fileName", "Text mit höchstens 200 Zeichen erwartet")),
    };
    // at least the name (and for people the email) must be assigned
    let has = |f: &str| mapping.contains(&Some(f));
    if kind == Kind::Children {
        if !has("child.fullName") && !(has("child.firstName") && has("child.lastName")) {
            return Err(ApiError::new(400, "Bitte die Spalten für den Namen des Kindes zuordnen."));
        }
    } else if !has("person.email") || !["person.name", "person.firstName", "person.lastName"].into_iter().any(has) {
        return Err(ApiError::new(400, "Bitte die Spalten für Name und E-Mail zuordnen."));
    }
    Ok(Input { kind, headers, rows, mapping, create_groups, file_name })
}

/// GET /api/import/fields
pub async fn fields(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    start(&state, &headers).await?;
    let of = |k: Kind| k.fields().map(|(key, label, _)| json!({ "key": key, "label": label })).collect::<Value>();
    Ok(Json(Kind::ALL.into_iter().map(|k| (k.key().to_string(), of(k))).collect()))
}

/// GET /api/import/templates/{children,team,members}.csv
pub async fn template(State(state): State<AppState>, headers: HeaderMap, Path(file): Path<String>) -> Result<Response, ApiError> {
    start(&state, &headers).await?;
    let kind = file.strip_suffix(".csv").and_then(Kind::parse).ok_or_else(|| invalid("kind", "Unbekannte Vorlage"))?;
    let name = match kind {
        Kind::Children => "kinderliste",
        Kind::Team => "team",
        Kind::Members => "vereinsmitglieder",
    };
    let headers = [
        (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"vorlage-{name}.csv\"")),
    ];
    Ok((headers, tabular::to_csv(&kind.template())).into_response())
}

/// POST /api/import/parse (multipart: file, kind) – rows and suggested columns; nothing is stored
pub async fn parse(
    State(state): State<AppState>,
    headers: HeaderMap,
    mp: Result<Multipart, MultipartRejection>,
) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    let no_file = || ApiError::new(400, "Bitte eine Datei auswählen");
    let mut mp = mp.map_err(|_| no_file())?;
    let mut file: Option<(String, Vec<u8>, bool)> = None;
    let mut kind = None;
    while let Some(mut field) = mp.next_field().await.map_err(|_| no_file())? {
        match (field.name(), field.file_name().map(String::from)) {
            (Some("file"), Some(name)) => {
                let (mut data, mut too_large) = (Vec::new(), false);
                while let Some(chunk) = field.chunk().await.map_err(|_| no_file())? {
                    too_large |= data.len() + chunk.len() > MAX_BYTES;
                    if too_large {
                        data = Vec::new();
                    } else {
                        data.extend_from_slice(&chunk);
                    }
                }
                file = Some((name, data, too_large));
            }
            (Some("kind"), None) => kind = Kind::parse(&field.text().await.map_err(|_| no_file())?),
            _ => {}
        }
    }
    let (file_name, data, too_large) = file.ok_or_else(no_file)?;
    let kind = kind.ok_or_else(|| ApiError::new(400, "Unbekannte Art"))?;
    if too_large {
        return Err(ApiError::new(413, "Die Datei ist zu groß (höchstens 5 MB)."));
    }
    let _permit = READING.acquire().await.map_err(|e| ApiError::new(500, e.to_string()))?;
    let table = tokio::task::spawn_blocking(move || tabular::read(&data)).await.map_err(|e| ApiError::new(500, e.to_string()))?;
    let table = table
        .map_err(|e| ApiError::new(400, format!("Die Datei lässt sich nicht lesen: {e}. Bitte als CSV oder Excel (.xlsx) speichern.")))?;
    if table.rows.is_empty() {
        return Err(ApiError::new(400, "Die Datei enthält keine Zeilen unter der Überschrift."));
    }
    let settings = settings::get(&db).await?;
    let mapping = suggest_mapping(kind, &table.headers, &settings["importMappings"][kind.key()]);
    Ok(Json(json!({
        "fileName": file_name,
        "headers": table.headers,
        "rows": table.rows,
        "truncated": table.truncated,
        "mapping": mapping,
    })))
}

/// POST /api/import/preview
pub async fn preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers).await?;
    let input = input(body)?;
    let mut tx = db.begin().await?;
    let outcome = Run::new(&mut tx, &input, false, &me).await?.all(None).await?;
    Ok(Json(outcome).into_response())
}

/// POST /api/import
pub async fn create(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Response, ApiError> {
    let (db, me) = start(&state, &headers).await?;
    let outcome = take_over(&db, &input(body)?, &me).await?;
    Ok((StatusCode::CREATED, Json(outcome)).into_response())
}

/// GET /api/import/batches
pub async fn batches(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let (db, _) = start(&state, &headers).await?;
    let mut c = db.acquire().await?;
    let batches: Vec<Batch> = sqlx::query_as(AssertSqlSafe(format!("{BATCHES} ORDER BY b.id DESC LIMIT 50"))).fetch_all(&mut *c).await?;
    let mut out = Vec::with_capacity(batches.len());
    for b in batches {
        let blocker = b.blocker(&mut c, Timestamp::now()).await?;
        out.push(json!({
            "id": b.id,
            "kind": b.kind,
            "fileName": b.file_name,
            "createdAt": b.created_at,
            "createdBy": b.created_by,
            "counts": serde_json::from_str::<Value>(&b.summary_json).unwrap_or_default(),
            "undoneAt": b.undone_at,
            "canUndo": blocker.is_none(),
            "undoBlocker": blocker,
        }));
    }
    Ok(Json(Value::Array(out)))
}

/// DELETE /api/import/batches/{id}
pub async fn delete(State(state): State<AppState>, headers: HeaderMap, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    let (db, me) = start(&state, &headers).await?;
    undo(&db, path_int("id", &id)?, &me).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(kind: Kind, headers: &[&str], rows: &[&[&str]]) -> Input {
        let own = |r: &[&str]| -> Vec<String> { r.iter().map(|s| s.to_string()).collect() };
        let headers = own(headers);
        let mapping = suggest_mapping(kind, &headers, &Value::Null);
        Input { kind, headers, rows: rows.iter().map(|r| own(r)).collect(), mapping, create_groups: true, file_name: None }
    }

    fn actor() -> SessionUser {
        SessionUser { id: 1, email: "v@x.example".into(), name: "Vera".into(), roles: vec![], permissions: vec![], is_service: false }
    }

    /// Database as a file: several connections, like in production
    async fn db(name: &str) -> (SqlitePool, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("kita-import-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        let db = crate::db::open(dir.join("kita.db").to_str().unwrap(), &m).await.unwrap();
        sqlx::query("INSERT INTO users (id, email, name, password_hash) VALUES (1, 'v@x.example', 'Vera', 'x')")
            .execute(&db)
            .await
            .unwrap();
        (db, dir)
    }

    async fn count(db: &SqlitePool, sql: impl sqlx::SqlSafeStr) -> i64 {
        sqlx::query_scalar(sql).fetch_one(db).await.unwrap()
    }

    #[test]
    fn columns_from_headers() {
        assert_eq!(normalize_header(" Straße / Hausnr. "), "strasse hausnr");
        assert_eq!(normalize_header("Vollständiger  Name"), "vollstandiger name");
        for (header, field) in [
            ("Mutter", Some("g1.name")),
            ("Vater E-Mail", Some("g2.email")),
            ("Erziehungsberechtigte/r 1 Vorname", None),
            ("Erziehungsberechtigter 2 Vorname", Some("g2.firstName")),
            ("EB1 Handy", Some("g1.phone")),
            ("Elternteil 2: Nachname", Some("g2.lastName")),
            ("Eltern 1 Verhältnis", Some("g1.relation")),
            ("Kontakt 12", None),
            ("Mutter Beruf", None),
            ("Mutterschutz", None),
            ("Geb.-Datum", Some("child.birthDate")),
            ("Allergien", None),
        ] {
            assert_eq!(guess_field(Kind::Children, &normalize_header(header)), field, "{header}");
        }
        let headers: Vec<String> = ["Vorname", "Name", "Name"].map(String::from).into();
        assert_eq!(suggest_mapping(Kind::Team, &headers, &Value::Null), [Some("person.firstName"), Some("person.lastName"), None]);
        // remembered, but only fields that exist
        let known = json!({ "vorname": "child.group", "name": "gibt.esNicht" });
        assert_eq!(suggest_mapping(Kind::Children, &headers, &known), [Some("child.group"), Some("child.fullName"), None]);
    }

    #[test]
    fn names() {
        for (full, first, last) in
            [("Mia  Marie Muster", "Mia Marie", "Muster"), ("Muster, Mia", "Mia", "Muster"), ("Mia", "Mia", ""), ("Muster,", "", "Muster")]
        {
            assert_eq!(split_name(full), (first.to_string(), last.to_string()), "{full}");
        }
    }

    /// Two people import the same list at the same moment: the second one finds everything there already
    #[tokio::test(flavor = "multi_thread")]
    async fn two_imports_at_once() {
        let (db, dir) = db("two").await;
        let list = input(
            Kind::Children,
            &["Vorname", "Nachname", "Gruppe", "Mutter E-Mail"],
            &[&["Mia", "A", "Raupen", "m@x.example"], &["Tom", "A", "Raupen", "m@x.example"]],
        );
        let me = actor();
        let (one, two) = tokio::join!(take_over(&db, &list, &me), take_over(&db, &list, &me));
        let (one, two) = (one.unwrap(), two.unwrap());
        assert_eq!(one.counts.children + two.counts.children, 2);
        assert_eq!(one.counts.skipped + two.counts.skipped, 2);
        for (sql, n) in [
            ("SELECT count(*) FROM children", 2),
            ("SELECT count(*) FROM users", 2),
            ("SELECT count(*) FROM groups WHERE name = 'Raupen'", 1),
            ("SELECT count(*) FROM families", 1),
            ("SELECT count(*) FROM import_batches", 2),
        ] {
            assert_eq!(count(&db, sql).await, n, "{sql}");
        }

        // undoing it twice at once works once
        let id = if one.counts.children > 0 { one.batch_id } else { two.batch_id }.unwrap();
        let (a, b) = tokio::join!(undo(&db, id, &me), undo(&db, id, &me));
        let errors: Vec<ApiError> = [a, b].into_iter().filter_map(Result::err).collect();
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0].message(), "Kann nicht zurückgenommen werden: schon zurückgenommen");
        for table in ["children", "families", "groups", "child_guardians"] {
            assert_eq!(count(&db, AssertSqlSafe(format!("SELECT count(*) FROM {table}"))).await, 0, "{table}");
        }
        assert_eq!(count(&db, "SELECT count(*) FROM audit_log WHERE action = 'import.undone'").await, 1);
        db.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// An error in the middle leaves nothing behind: no people, no remembered columns, no log entry
    #[tokio::test]
    async fn all_or_nothing() {
        let (db, dir) = db("rollback").await;
        sqlx::query("CREATE TRIGGER stop BEFORE INSERT ON children WHEN NEW.first_name = 'Tom' BEGIN SELECT raise(ABORT, 'stop'); END")
            .execute(&db)
            .await
            .unwrap();
        let list =
            input(Kind::Children, &["Kind", "Gruppe", "Vater E-Mail"], &[&["Mia A", "Raupen", "v2@x.example"], &["Tom A", "Igel", ""]]);
        assert!(take_over(&db, &list, &actor()).await.is_err());
        for table in ["children", "groups", "families", "import_batches", "import_items", "audit_log"] {
            assert_eq!(count(&db, AssertSqlSafe(format!("SELECT count(*) FROM {table}"))).await, 0, "{table}");
        }
        assert_eq!(count(&db, "SELECT count(*) FROM users").await, 1);
        assert_eq!(count(&db, "SELECT count(*) FROM app_settings WHERE key = 'importMappings'").await, 0);
        db.close().await;
        std::fs::remove_dir_all(dir).unwrap();
    }
}
