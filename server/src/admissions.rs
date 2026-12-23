//! Admissions: applications of families, appointments, free places, taking a child over.
//!
//! - `admissions.manage` sees and changes everything; the team of a group sees only the appointments in its group
//! - families have no account: a personal link shows them their status. Only its hash is stored, and every mail with a
//!   link replaces the one before.
//!
//! The routes are in `admissions_public.rs` (without login) and `admissions_routes.rs`.

use std::collections::HashSet;

use jiff::civil::Date;
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqliteExecutor, SqlitePool};

use crate::applicants::{Labels, SOURCES, closed_expiry, first_name, german, label, link_expiry, link_invalid, new_token, nullable_num};
use crate::audiences::principals_of;
use crate::auth::{SessionUser, hash_token};
use crate::calendar::{Item, Ref};
use crate::dates::{add_months, today};
use crate::notifications::{NotifyInput, notify};
use crate::organisation::{self, require_active_group};
use crate::people::{self, NewPerson, ids_with_permission};
use crate::search::{Doc, Hit};
use crate::subjects::{self, Resolved};
use crate::vacation::{IMMEDIATE, db_date, id_list};
use crate::validate::{Obj, empty_to_null, invalid};
use crate::{ApiError, AppState, audit, families, iso_now, settings};

pub const STATUS: Labels = &[
    ("eingegangen", "eingegangen"),
    ("gesichtet", "gesichtet"),
    ("hospitation", "Hospitation"),
    ("gespraech", "Kennenlernen/Gespräch"),
    ("angebot", "Platzangebot"),
    ("zugesagt", "zugesagt"),
    ("warteliste", "Warteliste"),
    ("abgesagt", "abgesagt"),
    ("zurueckgezogen", "zurückgezogen"),
];

pub const APPOINTMENT_KINDS: Labels = &[("hospitation", "Hospitation"), ("kennenlernen", "Kennenlernen"), ("gespraech", "Gespräch")];

/// Decided: the family cannot change anything any more
fn is_closed(status: &str) -> bool {
    matches!(status, "zugesagt" | "abgesagt" | "zurueckgezogen")
}

// --- Rows --------------------------------------------------------------------------------------

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Application {
    pub id: i64,
    /// anchor of the internal notes
    pub subject_id: Option<i64>,
    pub token_expires_at: Option<String>,
    pub status: String,
    pub source: String,
    pub child_first_name: String,
    pub child_last_name: String,
    pub child_birth_date: Option<String>,
    pub desired_start: String,
    pub care_hours: Option<f64>,
    pub group_wish_id: Option<i64>,
    pub contact_name: String,
    pub contact_email: String,
    pub contact_phone: Option<String>,
    pub second_name: Option<String>,
    pub second_email: Option<String>,
    pub second_phone: Option<String>,
    pub street: Option<String>,
    pub postal_code: Option<String>,
    pub city: Option<String>,
    pub sibling_in_kita: bool,
    pub association: bool,
    pub motivation: Option<String>,
    pub involvement: Option<String>,
    pub questions: Option<String>,
    pub consent_at: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    /// the child created from it
    pub child_id: Option<i64>,
}

/// Without `token_hash`: it never leaves the database
const COLUMNS: &str =
    "id, subject_id, token_expires_at, status, source, child_first_name, child_last_name, child_birth_date, desired_start,
    care_hours, group_wish_id, contact_name, contact_email, contact_phone, second_name, second_email, second_phone, street, postal_code,
    city, sibling_in_kita, association, motivation, involvement, questions, consent_at, created_at, updated_at, child_id";

/// Applications matching a condition from the code
async fn select(db: impl SqliteExecutor<'_>, rest: &str) -> Result<Vec<Application>, sqlx::Error> {
    sqlx::query_as(AssertSqlSafe(format!("SELECT {COLUMNS} FROM applications {rest}"))).fetch_all(db).await
}

/// All applications, the latest first
pub async fn all(db: impl SqliteExecutor<'_>) -> Result<Vec<Application>, sqlx::Error> {
    select(db, "ORDER BY created_at DESC").await
}

/// Promised (or also offered) places without a child yet, for the forecast
pub async fn pending(db: impl SqliteExecutor<'_>, include_offers: bool) -> Result<Vec<Application>, sqlx::Error> {
    let statuses = if include_offers { "'zugesagt', 'angebot'" } else { "'zugesagt'" };
    select(db, &format!("WHERE status IN ({statuses}) AND child_id IS NULL ORDER BY id")).await
}

impl Application {
    pub async fn load(db: impl SqliteExecutor<'_>, id: i64) -> Result<Self, ApiError> {
        let found =
            sqlx::query_as(AssertSqlSafe(format!("SELECT {COLUMNS} FROM applications WHERE id = ?"))).bind(id).fetch_optional(db).await?;
        found.ok_or_else(|| ApiError::new(404, "Bewerbung nicht gefunden"))
    }

    /// By the personal link of the family
    pub async fn by_token(db: impl SqliteExecutor<'_>, token: &str) -> Result<Self, ApiError> {
        if token.len() < 20 {
            return Err(link_invalid());
        }
        let sql = format!("SELECT {COLUMNS} FROM applications WHERE token_hash = ? AND (token_expires_at IS NULL OR token_expires_at > ?)");
        sqlx::query_as(AssertSqlSafe(sql)).bind(hash_token(token)).bind(iso_now()).fetch_optional(db).await?.ok_or_else(link_invalid)
    }

    pub fn child_name(&self) -> String {
        format!("{} {}", self.child_first_name, self.child_last_name)
    }

    /// After the application was deleted: no names in the log, no notifications about it
    pub async fn forget(&self, c: &mut SqliteConnection) -> Result<(), sqlx::Error> {
        let full = self.child_name();
        let optional = [&self.second_name, &self.second_email].map(|v| v.as_deref().unwrap_or_default());
        let mut names = vec![full.as_str(), &self.child_first_name, &self.child_last_name, &self.contact_name, &self.contact_email];
        names.extend(optional);
        audit::forget(c, "application", self.id, &names, &[app_link(self.id)]).await
    }

    pub fn is_closed(&self) -> bool {
        is_closed(&self.status)
    }

    /// Stores the status; a decision shortens the life of the family's link
    pub async fn store_status(&mut self, c: &mut SqliteConnection, to: &str) -> Result<(), sqlx::Error> {
        let now = iso_now();
        let expires = if is_closed(to) { Some(closed_expiry(self.token_expires_at.as_deref())) } else { self.token_expires_at.take() };
        sqlx::query("UPDATE applications SET status = ?, updated_at = ?, token_expires_at = ? WHERE id = ?")
            .bind(to)
            .bind(&now)
            .bind(&expires)
            .bind(self.id)
            .execute(c)
            .await?;
        self.status = to.into();
        self.updated_at = Some(now);
        self.token_expires_at = expires;
        Ok(())
    }

    /// A new personal link; the one before stops working
    async fn rotate_token(&self, c: &mut SqliteConnection) -> Result<String, sqlx::Error> {
        let token = new_token();
        let expires = if self.is_closed() { closed_expiry(None) } else { link_expiry() };
        sqlx::query("UPDATE applications SET token_hash = ?, token_expires_at = ? WHERE id = ?")
            .bind(hash_token(&token))
            .bind(expires)
            .bind(self.id)
            .execute(c)
            .await?;
        Ok(token)
    }
}

/// Appointment the kita proposes; the family confirms or declines it
#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Appointment {
    pub id: i64,
    pub application_id: i64,
    pub kind: String,
    pub date: String,
    pub start_time: String,
    pub end_time: Option<String>,
    /// the team of this group sees it
    pub group_id: Option<i64>,
    pub location: Option<String>,
    pub note: Option<String>,
    /// vorgeschlagen, bestaetigt, abgelehnt, abgesagt, stattgefunden
    pub status: String,
    pub family_note: Option<String>,
    pub created_by: Option<i64>,
    pub created_at: String,
    pub responded_at: Option<String>,
    pub group_name: Option<String>,
}

pub const APPOINTMENTS: &str = "SELECT p.*, g.name AS group_name FROM application_appointments p LEFT JOIN groups g ON g.id = p.group_id";

impl Appointment {
    pub async fn load(db: impl SqliteExecutor<'_>, id: i64) -> Result<Self, ApiError> {
        let found = sqlx::query_as(AssertSqlSafe(format!("{APPOINTMENTS} WHERE p.id = ?"))).bind(id).fetch_optional(db).await?;
        found.ok_or_else(|| ApiError::new(404, "Termin nicht gefunden"))
    }

    pub async fn of_application(db: impl SqliteExecutor<'_>, id: i64) -> Result<Vec<Self>, sqlx::Error> {
        let sql = format!("{APPOINTMENTS} WHERE p.application_id = ? ORDER BY p.date, p.start_time");
        sqlx::query_as(AssertSqlSafe(sql)).bind(id).fetch_all(db).await
    }

    fn text_in(&self, group: Option<&str>) -> String {
        let end = self.end_time.as_deref().filter(|t| !t.is_empty()).map(|t| format!("–{t}")).unwrap_or_default();
        let group = group.map(|g| format!(" in der Gruppe {g}")).unwrap_or_default();
        let place = self.location.as_deref().filter(|l| !l.is_empty()).map(|l| format!(" ({l})")).unwrap_or_default();
        format!("{} am {}, {}{end} Uhr{group}{place}", label(APPOINTMENT_KINDS, &self.kind), german(&self.date), self.start_time)
    }

    /// „Hospitation am 02.03.2027, 09:00–11:00 Uhr (Haupteingang)“
    pub fn text(&self) -> String {
        self.text_in(None)
    }

    /// The same with the group: „… Uhr in der Gruppe Igel (Haupteingang)“
    pub fn text_with_group(&self) -> String {
        self.text_in(self.group_name.as_deref())
    }

    pub fn is_past(&self) -> bool {
        self.date < today().to_string()
    }

    /// May the family still answer?
    pub fn can_respond(&self, a: &Application) -> bool {
        self.status == "vorgeschlagen" && !self.is_past() && !a.is_closed()
    }
}

/// An entry in the history of an application. `by` None: the family
#[derive(Default)]
pub struct Event<'a> {
    /// status, termin, mail, familie
    pub kind: &'a str,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub note: Option<&'a str>,
    pub by: Option<i64>,
}

impl Event<'_> {
    pub async fn log(self, c: &mut SqliteConnection, application_id: i64) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO application_events (application_id, kind, from_status, to_status, note, by_user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(application_id)
        .bind(self.kind)
        .bind(self.from)
        .bind(self.to)
        .bind(self.note)
        .bind(self.by)
        .bind(iso_now())
        .execute(c)
        .await?;
        Ok(())
    }
}

// --- Letters and notifications -------------------------------------------------------------------

/// A mail to the family, to both guardians if there are two. The entry in the history belongs to the transaction; the
/// mail goes out after it.
#[must_use = "send it after the transaction"]
pub struct Letter {
    to: Vec<String>,
    subject: String,
    text: String,
}

impl Letter {
    async fn log(c: &mut SqliteConnection, a: &Application, subject: String, text: String, by: Option<i64>) -> Result<Self, sqlx::Error> {
        Event { kind: "mail", note: Some(&subject), by, ..Default::default() }.log(c, a.id).await?;
        let second = a.second_email.clone().filter(|e| !e.is_empty());
        Ok(Self { to: [Some(a.contact_email.clone()), second].into_iter().flatten().collect(), subject, text })
    }

    pub async fn send(self, state: &AppState, db: &SqlitePool) -> Result<(), ApiError> {
        for to in &self.to {
            state.mail(db, to, &self.subject, &self.text).await?;
        }
        Ok(())
    }
}

pub async fn kita_name(db: &SqlitePool) -> Result<String, sqlx::Error> {
    Ok(organisation::profile(db).await?["name"].as_str().unwrap_or_default().to_string())
}

/// What the letters need to know besides the application
pub struct Texts<'a> {
    pub state: &'a AppState,
    pub kita: String,
}

impl Texts<'_> {
    fn link(&self, token: &str) -> String {
        format!("{}/bewerbung/status?token={token}", self.state.app_url)
    }

    pub async fn confirmation(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        token: &str,
        by: Option<i64>,
    ) -> Result<Letter, sqlx::Error> {
        let text = format!(
            "Hallo {},\n\nvielen Dank für eure Bewerbung für {}! Wir melden uns, sobald wir sie gesichtet haben – meist mit einem Vorschlag für eine Hospitation oder ein Kennenlernen.\n\nDen aktuellen Stand seht ihr jederzeit hier (bitte nicht weitergeben):\n{}",
            first_name(&a.contact_name),
            a.child_first_name,
            self.link(token)
        );
        Letter::log(c, a, format!("Eure Bewerbung bei {}", self.kita), text, by).await
    }

    /// The letter for the new status, if there is one. `angebot` and `warteliste` carry a new link; for the others the
    /// family's link stays as it is.
    pub async fn status(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        note: Option<&str>,
        by: i64,
    ) -> Result<Option<Letter>, sqlx::Error> {
        let link = match a.status.as_str() {
            "angebot" | "warteliste" => self.link(&a.rotate_token(c).await?),
            _ => String::new(),
        };
        let Some((subject, text)) = status_text(&self.kita, a, &link, note) else { return Ok(None) };
        Letter::log(c, a, subject, text, Some(by)).await.map(Some)
    }

    pub async fn proposal(&self, c: &mut SqliteConnection, a: &Application, ap: &Appointment, by: i64) -> Result<Letter, sqlx::Error> {
        let token = a.rotate_token(c).await?;
        let note = ap.note.as_deref().map(|n| format!("\n\n{n}")).unwrap_or_default();
        let text = format!(
            "Hallo {},\n\nwir möchten euch gern kennenlernen und schlagen vor:\n\n{}{note}\n\nBitte bestätigt den Termin oder sagt uns, wenn er nicht passt:\n{}",
            first_name(&a.contact_name),
            ap.text_with_group(),
            self.link(&token)
        );
        Letter::log(c, a, format!("Terminvorschlag: {} – {}", label(APPOINTMENT_KINDS, &ap.kind), self.kita), text, Some(by)).await
    }

    pub async fn cancellation(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        ap: &Appointment,
        note: &str,
        by: i64,
    ) -> Result<Letter, sqlx::Error> {
        let note = if note.is_empty() { String::new() } else { format!("\n\n{note}") };
        let text = format!(
            "Hallo {},\n\nleider müssen wir den Termin absagen:\n{}{note}\n\nWir melden uns mit einem neuen Vorschlag.",
            first_name(&a.contact_name),
            ap.text()
        );
        Letter::log(c, a, format!("Termin abgesagt – {}", self.kita), text, Some(by)).await
    }
}

/// Subject and text for the status; None: no mail for it
fn status_text(kita: &str, a: &Application, link: &str, note: Option<&str>) -> Option<(String, String)> {
    let hello = format!("Hallo {},", first_name(&a.contact_name));
    let (child, start) = (&a.child_first_name, german(&a.desired_start));
    let extra = note.filter(|n| !n.is_empty()).map(|n| format!("\n\n{n}")).unwrap_or_default();
    let link = format!("\n\nDen aktuellen Stand eurer Bewerbung seht ihr jederzeit hier (bitte nicht weitergeben):\n{link}");
    Some(match a.status.as_str() {
        "angebot" => (
            format!("Platzangebot für {child} – {kita}"),
            format!(
                "{hello}\n\nwir freuen uns, euch für {child} einen Platz ab {start} anbieten zu können.{extra}\n\nBitte sagt uns über den Link unten, ob ihr den Platz annehmt.{link}"
            ),
        ),
        "warteliste" => (
            format!("Warteliste – {kita}"),
            format!(
                "{hello}\n\ndanke für euer Interesse. Im Moment haben wir für {child} leider keinen freien Platz und haben euch auf unsere Warteliste gesetzt. Sobald sich etwas ändert, melden wir uns.{extra}{link}"
            ),
        ),
        "abgesagt" => (
            format!("Eure Bewerbung – {kita}"),
            format!("{hello}\n\nleider können wir euch für {child} keinen Platz anbieten. Danke für euer Interesse und alles Gute!{extra}"),
        ),
        "zugesagt" => (
            format!("Willkommen bei {kita}!"),
            format!("{hello}\n\nschön, dass {child} zu uns kommt! Wir melden uns mit allem Weiteren zum Start am {start}.{extra}"),
        ),
        _ => return None,
    })
}

/// Tells everyone with `admissions.manage` about an application, except who did it
pub async fn notify_team(
    state: &AppState,
    db: &SqlitePool,
    a: &Application,
    kind: &str,
    (title, body): (&str, Option<String>),
    except: Option<i64>,
) -> Result<(), ApiError> {
    let mut user_ids = ids_with_permission(db, "admissions.manage").await?;
    user_ids.retain(|u| Some(*u) != except);
    let n = NotifyInput {
        user_ids,
        category: "aufnahme".into(),
        kind: kind.into(),
        title: format!("{title}: {}", a.child_name()),
        body,
        link: Some(app_link(a.id)),
        ..Default::default()
    };
    notify(state, db, &n).await
}

fn app_link(id: i64) -> String {
    format!("/akquise?bewerbung={id}")
}

// --- Changes shared by the routes ------------------------------------------------------------------

/// A new status set by the team, with history and audit log. Nothing happens if it is the status already.
pub async fn set_status(
    c: &mut SqliteConnection,
    me: &SessionUser,
    a: &mut Application,
    to: &str,
    note: Option<&str>,
) -> Result<bool, sqlx::Error> {
    if a.status == to {
        return Ok(false);
    }
    let from = a.status.clone();
    a.store_status(c, to).await?;
    Event { kind: "status", from: Some(&from), to: Some(to), note, by: Some(me.id) }.log(c, a.id).await?;
    let summary = format!("Bewerbung {}: {} → {}", a.child_name(), label(STATUS, &from), label(STATUS, to));
    audit::write(c, Some((me.id, &me.name)), "admission.status", "application", Some(a.id.to_string()), &summary).await?;
    Ok(true)
}

/// What a family tells about itself
pub struct ApplicationInput {
    child_first_name: String,
    child_last_name: String,
    child_birth_date: Option<Date>,
    pub desired_start: Date,
    care_hours: Option<f64>,
    group_wish_id: Option<i64>,
    contact_name: String,
    contact_email: String,
    contact_phone: Option<String>,
    second_name: Option<String>,
    second_email: Option<String>,
    second_phone: Option<String>,
    street: Option<String>,
    postal_code: Option<String>,
    city: Option<String>,
    sibling_in_kita: bool,
    association: bool,
    motivation: Option<String>,
    involvement: Option<String>,
    questions: Option<String>,
}

impl ApplicationInput {
    pub fn parse(o: &Obj) -> Result<Self, ApiError> {
        let text = |k: &str, max| Ok::<_, ApiError>(o.opt_text(k, max)?.flatten());
        // what goes into greetings, subjects and addresses is one line
        let line = |k: &str, max| {
            let value = o.opt_text(k, max)?.flatten();
            value.as_deref().map_or(Ok(()), |v| crate::validate::one_line(k, v))?;
            Ok::<_, ApiError>(value)
        };
        let email = |k: &str| o.email(k).map_err(|_| invalid(k, "Bitte eine gültige E-Mail-Adresse angeben"));
        let second = o.get("secondEmail").is_some_and(|v| !v.is_null() && v != "");
        Ok(Self {
            child_first_name: o.line("childFirstName", 1, 100, "Vorname des Kindes fehlt")?,
            child_last_name: o.line("childLastName", 1, 100, "Nachname des Kindes fehlt")?,
            child_birth_date: o.opt_nullable_date("childBirthDate")?.flatten(),
            desired_start: o.date("desiredStart")?,
            care_hours: nullable_num(o, "careHours", 5.0, 60.0)?.flatten(),
            group_wish_id: o.opt_nullable_int("groupWishId", i64::MIN, i64::MAX)?.flatten(),
            contact_name: o.line("contactName", 1, 200, "Name fehlt")?,
            contact_email: email("contactEmail")?,
            contact_phone: line("contactPhone", 50)?,
            second_name: line("secondName", 200)?,
            second_email: if second { Some(email("secondEmail")?) } else { None },
            second_phone: line("secondPhone", 50)?,
            street: line("street", 200)?,
            postal_code: line("postalCode", 20)?,
            city: line("city", 100)?,
            sibling_in_kita: o.opt_bool("siblingInKita")?.unwrap_or(false),
            association: o.opt_bool("association")?.unwrap_or(false),
            motivation: text("motivation", 3000)?,
            involvement: text("involvement", 3000)?,
            questions: text("questions", 3000)?,
        })
    }
}

/// Where an application came from
pub struct Origin<'a> {
    pub source: &'a str,
    /// received on an earlier day
    pub received_on: Option<Date>,
    pub note: &'a str,
    pub by: Option<i64>,
}

/// Stores the application with the first entry of its history → the application and its link token
pub async fn insert(c: &mut SqliteConnection, b: &ApplicationInput, origin: Origin<'_>) -> Result<(Application, String), ApiError> {
    if let Some(g) = b.group_wish_id {
        require_active_group(&mut *c, g).await?;
    }
    let token = new_token();
    let subject = subjects::create(&mut *c, "application").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO applications (child_first_name, child_last_name, child_birth_date, desired_start, care_hours, group_wish_id,
           contact_name, contact_email, contact_phone, second_name, second_email, second_phone, street, postal_code, city,
           sibling_in_kita, association, motivation, involvement, questions, source, created_at, subject_id, token_hash,
           token_expires_at, consent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, CURRENT_TIMESTAMP), ?, ?, ?, ?) RETURNING id",
    )
    .bind(&b.child_first_name)
    .bind(&b.child_last_name)
    .bind(b.child_birth_date.map(|d| d.to_string()))
    .bind(b.desired_start.to_string())
    .bind(b.care_hours)
    .bind(b.group_wish_id)
    .bind(&b.contact_name)
    .bind(&b.contact_email)
    .bind(&b.contact_phone)
    .bind(&b.second_name)
    .bind(&b.second_email)
    .bind(&b.second_phone)
    .bind(&b.street)
    .bind(&b.postal_code)
    .bind(&b.city)
    .bind(b.sibling_in_kita)
    .bind(b.association)
    .bind(&b.motivation)
    .bind(&b.involvement)
    .bind(&b.questions)
    .bind(origin.source)
    .bind(origin.received_on.map(|d| format!("{d} 12:00:00")))
    .bind(subject)
    .bind(hash_token(&token))
    .bind(link_expiry())
    .bind(iso_now())
    .fetch_one(&mut *c)
    .await?;
    Event { kind: "status", to: Some("eingegangen"), note: Some(origin.note), by: origin.by, ..Default::default() }.log(c, id).await?;
    Ok((Application::load(c, id).await?, token))
}

/// Takes a promised application over: the child with its group from the first day, the guardians (new, or people who are
/// there already) and their family. All or nothing. They get their login later, with an invitation.
pub async fn convert(c: &mut SqliteConnection, a: &Application, group: Option<i64>, by: i64) -> Result<(i64, Vec<Value>), ApiError> {
    let child: i64 = sqlx::query_scalar(
        "INSERT INTO children (first_name, last_name, birth_date, start_date, care_hours) VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(&a.child_first_name)
    .bind(&a.child_last_name)
    .bind(&a.child_birth_date)
    .bind(&a.desired_start)
    .bind(a.care_hours)
    .fetch_one(&mut *c)
    .await?;
    if group.is_some() {
        families::set_child_group(c, child, group, db_date(&a.desired_start)?).await?;
    }
    let mut people = vec![(&a.contact_name, a.contact_email.trim().to_lowercase(), &a.contact_phone)];
    if let (Some(name), Some(email)) = (&a.second_name, &a.second_email) {
        let email = email.trim().to_lowercase();
        // both may share one address: one address is one person
        if !name.is_empty() && !email.is_empty() && email != people[0].1 {
            people.push((name, email, &a.second_phone));
        }
    }
    // The addresses come from a form anyone can fill in. A family that was there before must not gain a member by it:
    // whoever names a guardian of the kita as first contact and themselves as second would otherwise see that family.
    let families_before: i64 = sqlx::query_scalar("SELECT coalesce(max(id), 0) FROM families").fetch_one(&mut *c).await?;
    let mut apart = Vec::new();
    let mut linked = Vec::new();
    for (name, email, phone) in people {
        let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?").bind(&email).fetch_optional(&mut *c).await?;
        let user = match existing {
            Some(id) => {
                people::add_role(c, id, "erziehungsberechtigt").await?;
                id
            }
            None => {
                let person = NewPerson::new(name, &email, phone.as_deref()).at_address(&a.street, &a.postal_code, &a.city);
                people::create(c, person, "erziehungsberechtigt").await?
            }
        };
        let older_family: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM family_children WHERE child_id = ? AND family_id <= ?)")
            .bind(child)
            .bind(families_before)
            .fetch_one(&mut *c)
            .await?;
        if existing.is_none() && older_family {
            families::link_guardian_only(c, child, user).await?;
            apart.push(name.as_str());
        } else {
            families::link_guardian(c, child, user, None).await?;
        }
        linked.push((user, name, existing.is_some()));
    }
    sqlx::query("UPDATE applications SET child_id = ?, updated_at = ? WHERE id = ?")
        .bind(child)
        .bind(iso_now())
        .bind(a.id)
        .execute(&mut *c)
        .await?;
    let names: Vec<&str> = linked.iter().map(|l| l.1.as_str()).collect();
    let mut note = format!("Als Kind übernommen ({})", names.join(", "));
    if !apart.is_empty() {
        note +=
            &format!(". Nicht in die bestehende Familie aufgenommen: {}. Bitte prüfen und bei Bedarf von Hand zuordnen.", apart.join(", "));
    }
    Event { kind: "status", note: Some(&note), by: Some(by), ..Default::default() }.log(c, a.id).await?;
    Ok((child, linked.iter().map(|(id, name, existed)| json!({ "id": id, "name": name, "existed": existed })).collect()))
}

// --- Free places ----------------------------------------------------------------------------------

/// Per group on a day: capacity − children in care − promised places without a child yet
pub async fn places(c: &mut SqliteConnection, date: Date) -> Result<Value, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Group {
        id: i64,
        name: String,
        color: Option<String>,
        capacity: Option<i64>,
    }
    let groups: Vec<Group> =
        sqlx::query_as("SELECT id, name, color, capacity FROM groups WHERE archived_at IS NULL ORDER BY sort_order, name")
            .fetch_all(&mut *c)
            .await?;
    let day = date.to_string();
    let in_care: Vec<Option<i64>> = families::children_in_care_on(c, &day).await?.into_iter().map(|k| k.group.map(|g| g.0)).collect();
    let mut open = pending(c, true).await?;
    open.retain(|a| a.desired_start <= day);
    let wish = |status: &str, group: Option<i64>| open.iter().filter(|a| a.status == status && a.group_wish_id == group).count() as i64;
    let occupied = |group: Option<i64>| in_care.iter().filter(|g| **g == group).count() as i64;
    let rows: Vec<Value> = groups
        .iter()
        .map(|g| {
            let (taken, promised) = (occupied(Some(g.id)), wish("zugesagt", Some(g.id)));
            json!({
                "groupId": g.id, "name": g.name, "color": g.color, "capacity": g.capacity, "occupied": taken, "promised": promised,
                "offered": wish("angebot", Some(g.id)), "free": g.capacity.map(|n| n - taken - promised),
            })
        })
        .collect();
    let without = json!({ "occupied": occupied(None), "promised": wish("zugesagt", None), "offered": wish("angebot", None) });
    Ok(json!({ "date": day, "groups": rows, "withoutGroup": without }))
}

// --- What others see --------------------------------------------------------------------------------

/// What the family sees through the link: no internal notes
pub async fn family_view(c: &mut SqliteConnection, kita: &str, a: &Application) -> Result<Value, sqlx::Error> {
    let appointments = Appointment::of_application(c, a.id).await?;
    Ok(json!({
        "kitaName": kita,
        "child": a.child_name(),
        "desiredStart": a.desired_start,
        "status": a.status,
        "statusLabel": label(STATUS, &a.status),
        "createdAt": a.created_at,
        "canWithdraw": !a.is_closed(),
        "offerPending": a.status == "angebot",
        "appointments": appointments.iter().filter(|ap| ap.status != "abgesagt").map(|ap| json!({
            "id": ap.id, "text": ap.text_with_group(), "kind": ap.kind, "date": ap.date, "status": ap.status, "note": ap.note,
            "canRespond": ap.can_respond(a),
        })).collect::<Vec<_>>(),
    }))
}

/// Everything about an application, for `admissions.manage`
pub async fn detail(c: &mut SqliteConnection, id: i64) -> Result<Value, ApiError> {
    #[derive(sqlx::FromRow, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Entry {
        id: i64,
        application_id: i64,
        kind: String,
        from_status: Option<String>,
        to_status: Option<String>,
        note: Option<String>,
        by_user_id: Option<i64>,
        at: String,
        by_name: Option<String>,
    }
    let a = Application::load(&mut *c, id).await?;
    let events: Vec<Entry> = sqlx::query_as(
        "SELECT e.*, u.name AS by_name FROM application_events e LEFT JOIN users u ON u.id = e.by_user_id
         WHERE e.application_id = ? ORDER BY e.id DESC",
    )
    .bind(id)
    .fetch_all(&mut *c)
    .await?;
    let appointments = Appointment::of_application(&mut *c, id).await?;
    let group: Option<(i64, String, Option<String>)> =
        sqlx::query_as("SELECT id, name, color FROM groups WHERE id = ?").bind(a.group_wish_id).fetch_optional(c).await?;
    let mut v = json!(a);
    v["statusLabel"] = json!(label(STATUS, &a.status));
    v["sourceLabel"] = json!(label(SOURCES, &a.source));
    v["groupWish"] = json!(group.map(|(id, name, color)| json!({ "id": id, "name": name, "color": color })));
    v["events"] = json!(events);
    v["appointments"] = appointments
        .iter()
        .map(|ap| {
            let mut v = json!(ap);
            v["text"] = json!(ap.text_with_group());
            v
        })
        .collect();
    Ok(v)
}

/// Calendar source: `admissions.manage` sees all appointments, the team of a group those in its group
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        ap: Appointment,
        child_first_name: String,
        child_last_name: String,
    }
    let manage = user.can("admissions.manage");
    let team = if manage { vec![] } else { principals_of(db, user.id, &user.roles).await?.team_groups };
    if !manage && team.is_empty() {
        return Ok(vec![]);
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT p.*, g.name AS group_name, a.child_first_name, a.child_last_name FROM application_appointments p
         JOIN applications a ON a.id = p.application_id LEFT JOIN groups g ON g.id = p.group_id
         WHERE p.status IN ('vorgeschlagen', 'bestaetigt') AND p.date >= ? AND p.date <= ? ORDER BY p.id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .filter(|r| manage || r.ap.group_id.is_some_and(|g| team.contains(&g)))
        .map(|Row { ap, child_first_name, child_last_name }| Item {
            id: format!("admission:{}", ap.id),
            kind: "hospitation",
            title: format!(
                "{}: {child_first_name} {}.{}",
                label(APPOINTMENT_KINDS, &ap.kind),
                child_last_name.chars().take(1).collect::<String>(),
                ap.group_name.as_ref().map(|g| format!(" ({g})")).unwrap_or_default()
            ),
            start_date: ap.date.clone(),
            end_date: ap.date,
            start_time: Some(Some(ap.start_time)),
            end_time: Some(ap.end_time),
            location: Some(ap.location),
            group_ids: ap.group_id.into_iter().collect(),
            status: (ap.status == "vorgeschlagen").then(|| "noch nicht bestätigt".into()),
            source: manage.then_some(Ref { kind: "application", id: ap.application_id }),
            ..Default::default()
        })
        .collect())
}

/// Subject `application`: the internal notes
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    if !user.can("admissions.manage") {
        return Ok(None);
    }
    let row: Option<(i64, String, String)> =
        sqlx::query_as("SELECT id, child_first_name, child_last_name FROM applications WHERE subject_id = ?")
            .bind(subject_id)
            .fetch_optional(db)
            .await?;
    Ok(row.map(|(id, first, last)| Resolved { title: format!("Bewerbung {first} {last}"), link: app_link(id), can_comment: true }))
}

/// Search index: child, contact and email
pub async fn documents(db: &SqlitePool) -> Result<Vec<Doc>, sqlx::Error> {
    let rows = select(db, "ORDER BY id").await?;
    Ok(rows.into_iter().map(|a| Doc { id: a.id, title: a.child_name(), text: vec![Some(a.contact_name), Some(a.contact_email)] }).collect())
}

/// Search hits, only for `admissions.manage`
pub async fn hits(db: &SqlitePool, user: &SessionUser, ids: &HashSet<i64>) -> Result<Vec<Hit>, sqlx::Error> {
    if !user.can("admissions.manage") {
        return Ok(vec![]);
    }
    let sql = format!("SELECT {COLUMNS} FROM applications WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id");
    let rows: Vec<Application> =
        sqlx::query_as(AssertSqlSafe(sql)).bind(id_list(&ids.iter().copied().collect::<Vec<_>>())).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|a| Hit {
            id: a.id,
            title: a.child_name(),
            subtitle: Some(format!("{} · {}", label(STATUS, &a.status), a.contact_name)),
            link: app_link(a.id),
        })
        .collect())
}

// --- Retention -----------------------------------------------------------------------------------

/// Deletes rejected and withdrawn applications after `admissionsRetentionMonths`, and those whose child was taken in
/// as long after that: what the kita needs from them is in the child's record. Open ones stay until somebody decides
/// them. A trigger deletes the notes. Returns how many.
pub async fn apply_retention(db: &SqlitePool, now: Date) -> Result<u64, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let months = settings::get_in(&mut tx).await?["admissionsRetentionMonths"].as_i64().and_then(|m| i32::try_from(m).ok()).unwrap_or(6);
    let gone: Vec<Application> = sqlx::query_as(
        "SELECT * FROM applications WHERE (status IN ('abgesagt', 'zurueckgezogen') OR child_id IS NOT NULL)
         AND replace(coalesce(updated_at, created_at), 'T', ' ') < ?",
    )
    .bind(format!("{} 23:59:59", add_months(now, -months)))
    .fetch_all(&mut *tx)
    .await?;
    for a in &gone {
        sqlx::query("DELETE FROM applications WHERE id = ?").bind(a.id).execute(&mut *tx).await?;
        a.forget(&mut tx).await?;
    }
    let gone = gone.len() as u64;
    tx.commit().await?;
    Ok(gone)
}

/// Text that may be missing or `null`, empty is none
pub fn note(o: &Obj, k: &str, max: usize) -> Result<Option<String>, ApiError> {
    Ok(empty_to_null(o.opt_text(k, max)?.flatten()))
}
