//! Hiring: job postings, applications of staff, interviews and trial days.
//!
//! - `hiring.manage` (board, management) sees and changes everything
//! - people from the team see an application only while they are invited to one of its appointments
//! - applicants have no account: a personal link shows them their status. Only its hash is stored, and every mail with
//!   a link replaces the one before.
//!
//! The routes are in `hiring_public.rs` (without login) and `hiring_routes.rs`, the checklists for new staff in
//! `staff_onboarding.rs`.

use jiff::civil::Date;
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{AssertSqlSafe, SqliteConnection, SqliteExecutor, SqlitePool};

use crate::applicants::{Labels, closed_expiry, first_name, german, label, link_expiry, link_invalid, new_token, nullable_num};
use crate::auth::{SessionUser, hash_token};
use crate::calendar::{Item, Ref};
use crate::dates::{add_months, today};
use crate::notifications::{NotifyInput, notify};
use crate::subjects::{self, Resolved};
use crate::vacation::IMMEDIATE;
use crate::validate::{Obj, empty_to_null, invalid};
use crate::{ApiError, AppState, audit, files, iso_now, organisation, people, settings};

pub const POSTING_KINDS: Labels = &[
    ("fachkraft", "Pädagogische Fachkraft"),
    ("assistenz", "Assistenz / Quereinstieg"),
    ("aushilfe", "Aushilfe"),
    ("fsj_bfd", "FSJ / BFD"),
    ("praktikum", "Praktikum"),
    ("ausbildung", "Ausbildung"),
    ("kueche", "Küche / Hauswirtschaft"),
    ("sonstiges", "Sonstiges"),
];

pub const STATUS: Labels = &[
    ("eingegangen", "eingegangen"),
    ("pruefung", "in Prüfung"),
    ("gespraech", "Gespräch"),
    ("probetag", "Probetag"),
    ("angebot", "Angebot"),
    ("eingestellt", "eingestellt"),
    ("absage", "abgesagt"),
    ("zurueckgezogen", "zurückgezogen"),
];

pub const APPOINTMENT_KINDS: Labels = &[("gespraech", "Vorstellungsgespräch"), ("probetag", "Probetag")];

/// Decided: applicants cannot change anything any more
pub fn is_closed(status: &str) -> bool {
    matches!(status, "eingestellt" | "absage" | "zurueckgezogen")
}

fn status_link(state: &AppState, token: &str) -> String {
    format!("{}/stellen/status?token={token}", state.app_url)
}

// --- Rows --------------------------------------------------------------------------------------

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Posting {
    pub id: i64,
    pub title: String,
    pub kind: String,
    /// hours per week, from–to; both empty: to be agreed
    pub hours_min: Option<f64>,
    pub hours_max: Option<f64>,
    pub start_date: Option<String>,
    pub fixed_term_until: Option<String>,
    pub description: String,
    /// entwurf, offen, geschlossen
    pub status: String,
    pub created_by: Option<i64>,
    pub created_at: String,
    pub published_at: Option<String>,
    pub closed_at: Option<String>,
}

impl Posting {
    pub async fn find(db: impl SqliteExecutor<'_>, id: i64) -> Result<Option<Self>, sqlx::Error> {
        sqlx::query_as("SELECT * FROM job_postings WHERE id = ?").bind(id).fetch_optional(db).await
    }

    pub async fn load(db: impl SqliteExecutor<'_>, id: i64) -> Result<Self, ApiError> {
        Self::find(db, id).await?.ok_or_else(|| ApiError::new(404, "Stelle nicht gefunden"))
    }

    pub async fn load_open(db: impl SqliteExecutor<'_>, id: i64) -> Result<Self, ApiError> {
        Self::find(db, id)
            .await?
            .filter(|p| p.status == "offen")
            .ok_or_else(|| ApiError::new(404, "Diese Stelle ist nicht (mehr) ausgeschrieben."))
    }

    /// „30–39 Std./Woche“, „20 Std./Woche“, „Stunden nach Absprache“
    pub fn hours_text(&self) -> String {
        let f = |n: f64| n.to_string().replace('.', ",");
        match (self.hours_min, self.hours_max) {
            (Some(min), Some(max)) if min != max => format!("{}–{} Std./Woche", f(min), f(max)),
            (Some(h), _) | (None, Some(h)) => format!("{} Std./Woche", f(h)),
            (None, None) => "Stunden nach Absprache".into(),
        }
    }
}

#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Application {
    pub id: i64,
    /// empty: unsolicited
    pub posting_id: Option<i64>,
    /// anchor of the internal notes
    pub subject_id: Option<i64>,
    pub token_expires_at: Option<String>,
    pub status: String,
    pub source: String,
    pub name: String,
    pub email: String,
    pub phone: Option<String>,
    pub earliest_start: Option<String>,
    pub hours_wish: Option<f64>,
    pub qualification: Option<String>,
    pub message: Option<String>,
    /// may be kept longer after a rejection
    pub pool_consent: bool,
    pub consent_at: String,
    pub created_at: String,
    pub updated_at: Option<String>,
    /// the person created when hired
    pub staff_user_id: Option<i64>,
}

/// Without `token_hash`: it never leaves the database
pub const APPLICATIONS: &str = "SELECT id, posting_id, subject_id, token_expires_at, status, source, name, email, phone, earliest_start,
    hours_wish, qualification, message, pool_consent, consent_at, created_at, updated_at, staff_user_id FROM job_applications";

impl Application {
    pub async fn load(db: impl SqliteExecutor<'_>, id: i64) -> Result<Self, ApiError> {
        sqlx::query_as(AssertSqlSafe(format!("{APPLICATIONS} WHERE id = ?")))
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or_else(|| ApiError::new(404, "Bewerbung nicht gefunden"))
    }

    /// By the personal link of the applicant
    pub async fn by_token(db: impl SqliteExecutor<'_>, token: &str) -> Result<Self, ApiError> {
        let found: Option<Self> = if token.len() < 20 {
            None
        } else {
            sqlx::query_as(AssertSqlSafe(format!(
                "{APPLICATIONS} WHERE token_hash = ? AND (token_expires_at IS NULL OR token_expires_at > ?)"
            )))
            .bind(hash_token(token))
            .bind(iso_now())
            .fetch_optional(db)
            .await?
        };
        found.ok_or_else(link_invalid)
    }

    pub fn is_closed(&self) -> bool {
        is_closed(&self.status)
    }

    /// Stores the status; a decision shortens the life of the applicant's link
    pub async fn store_status(&mut self, c: &mut SqliteConnection, to: &str) -> Result<(), sqlx::Error> {
        let now = iso_now();
        let expires = if is_closed(to) { Some(closed_expiry(self.token_expires_at.as_deref())) } else { self.token_expires_at.take() };
        sqlx::query("UPDATE job_applications SET status = ?, updated_at = ?, token_expires_at = ? WHERE id = ?")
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
    pub async fn rotate_token(&self, c: &mut SqliteConnection) -> Result<String, sqlx::Error> {
        let token = new_token();
        let expires = if self.is_closed() { closed_expiry(None) } else { link_expiry() };
        sqlx::query("UPDATE job_applications SET token_hash = ?, token_expires_at = ? WHERE id = ?")
            .bind(hash_token(&token))
            .bind(expires)
            .bind(self.id)
            .execute(c)
            .await?;
        Ok(token)
    }
}

/// Interview or trial day
#[derive(sqlx::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Appointment {
    pub id: i64,
    pub application_id: i64,
    pub kind: String,
    pub date: String,
    pub start_time: String,
    pub end_time: Option<String>,
    pub location: Option<String>,
    pub note: Option<String>,
    /// ids of the people invited, separated by commas
    pub participant_ids: String,
    /// vorgeschlagen, bestaetigt, abgelehnt, abgesagt, stattgefunden
    pub status: String,
    pub applicant_note: Option<String>,
    pub created_by: Option<i64>,
    pub created_at: String,
    pub responded_at: Option<String>,
}

impl Appointment {
    pub async fn of_application(db: impl SqliteExecutor<'_>, id: i64) -> Result<Vec<Self>, sqlx::Error> {
        sqlx::query_as("SELECT * FROM job_appointments WHERE application_id = ? ORDER BY date, start_time").bind(id).fetch_all(db).await
    }

    pub fn participants(&self) -> Vec<i64> {
        participants(&self.participant_ids)
    }

    /// „Probetag am 02.03.2027, 09:00–12:00 Uhr (Büro)“
    pub fn text(&self) -> String {
        let end = self.end_time.as_deref().filter(|t| !t.is_empty()).map(|t| format!("–{t}")).unwrap_or_default();
        let place = self.location.as_deref().filter(|l| !l.is_empty()).map(|l| format!(" ({l})")).unwrap_or_default();
        format!("{} am {}, {}{end} Uhr{place}", label(APPOINTMENT_KINDS, &self.kind), german(&self.date), self.start_time)
    }

    pub fn is_past(&self) -> bool {
        self.date < today().to_string()
    }

    /// May the applicant still answer?
    pub fn can_respond(&self, a: &Application) -> bool {
        self.status == "vorgeschlagen" && !self.is_past() && !a.is_closed()
    }
}

fn participants(ids: &str) -> Vec<i64> {
    ids.split(',').filter_map(|p| p.parse().ok()).collect()
}

/// An entry in the history of an application. `by` None: the applicant
#[derive(Default)]
pub struct Event<'a> {
    /// status, termin, mail, bewerber
    pub kind: &'a str,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub note: Option<&'a str>,
    pub by: Option<i64>,
}

impl Event<'_> {
    pub async fn log(self, c: &mut SqliteConnection, application_id: i64) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO job_application_events (application_id, kind, from_status, to_status, note, by_user_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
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

/// Title of the posting, or „Initiativbewerbung“
pub async fn posting_title(db: impl SqliteExecutor<'_>, posting_id: Option<i64>) -> Result<String, sqlx::Error> {
    let Some(id) = posting_id else { return Ok("Initiativbewerbung".into()) };
    let title: Option<String> = sqlx::query_scalar("SELECT title FROM job_postings WHERE id = ?").bind(id).fetch_optional(db).await?;
    Ok(title.unwrap_or_else(|| "Stelle".into()))
}

// --- Access ------------------------------------------------------------------------------------

/// Applications whose appointments the person is invited to (unless cancelled)
pub async fn invited_applications(db: impl SqliteExecutor<'_>, user_id: i64) -> Result<Vec<i64>, sqlx::Error> {
    let rows: Vec<(i64, String)> =
        sqlx::query_as("SELECT application_id, participant_ids FROM job_appointments WHERE status != 'abgesagt'").fetch_all(db).await?;
    Ok(rows.into_iter().filter(|r| participants(&r.1).contains(&user_id)).map(|r| r.0).collect())
}

pub async fn can_see(db: impl SqliteExecutor<'_>, user: &SessionUser, application_id: i64) -> Result<bool, sqlx::Error> {
    Ok(user.can("hiring.manage") || invited_applications(db, user.id).await?.contains(&application_id))
}

/// Attachments: for everyone who may see the application
pub async fn can_read_file(db: &SqlitePool, file_id: i64, user: &SessionUser) -> Result<bool, sqlx::Error> {
    let of: Vec<i64> =
        sqlx::query_scalar("SELECT application_id FROM job_application_files WHERE file_id = ?").bind(file_id).fetch_all(db).await?;
    if of.is_empty() {
        return Ok(false);
    }
    if user.can("hiring.manage") {
        return Ok(true);
    }
    let invited = invited_applications(db, user.id).await?;
    Ok(of.iter().any(|a| invited.contains(a)))
}

/// Subject `job_application`: the internal notes
pub async fn subject(db: &SqlitePool, subject_id: i64, user: &SessionUser) -> Result<Option<Resolved>, sqlx::Error> {
    let row: Option<(i64, String)> =
        sqlx::query_as("SELECT id, name FROM job_applications WHERE subject_id = ?").bind(subject_id).fetch_optional(db).await?;
    let Some((id, name)) = row else { return Ok(None) };
    let visible = can_see(db, user, id).await?;
    Ok(visible.then(|| Resolved { title: format!("Bewerbung {name}"), link: app_link(id), can_comment: true }))
}

fn app_link(id: i64) -> String {
    format!("/personal/bewerbungen?bewerbung={id}")
}

/// After an application was deleted: no names in the log, no notifications about it
pub async fn forget(c: &mut SqliteConnection, id: i64, name: &str, email: &str) -> Result<(), sqlx::Error> {
    let parts = name.split_whitespace();
    let names: Vec<&str> = [name, email].into_iter().chain(parts).collect();
    audit::forget(c, "job_application", id, &names, &[app_link(id)]).await
}

/// Calendar source: `hiring.manage` sees all appointments, people from the team those they are invited to
pub async fn calendar(db: &SqlitePool, user: &SessionUser, from: &str, to: &str) -> Result<Vec<Item>, sqlx::Error> {
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(flatten)]
        ap: Appointment,
        name: String,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT p.*, a.name FROM job_appointments p JOIN job_applications a ON a.id = p.application_id
         WHERE p.status IN ('vorgeschlagen', 'bestaetigt') AND p.date >= ? AND p.date <= ? ORDER BY p.id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(db)
    .await?;
    let manage = user.can("hiring.manage");
    Ok(rows
        .into_iter()
        .filter(|r| manage || r.ap.participants().contains(&user.id))
        .map(|Row { ap, name }| Item {
            id: format!("job_appointment:{}", ap.id),
            kind: "termin",
            title: format!("{}: {name}", label(APPOINTMENT_KINDS, &ap.kind)),
            start_date: ap.date.clone(),
            end_date: ap.date,
            start_time: Some(Some(ap.start_time)),
            end_time: Some(ap.end_time),
            location: Some(ap.location),
            private: Some(true),
            status: (ap.status == "vorgeschlagen").then(|| "noch nicht bestätigt".into()),
            source: Some(Ref { kind: "job_application", id: ap.application_id }),
            ..Default::default()
        })
        .collect())
}

// --- Letters and notifications -------------------------------------------------------------------

/// A mail to the applicant. The entry in the history belongs to the transaction; the mail goes out after it.
#[must_use = "send it after the transaction"]
pub struct Letter {
    to: String,
    subject: String,
    text: String,
}

impl Letter {
    pub async fn log(
        c: &mut SqliteConnection,
        a: &Application,
        subject: String,
        text: String,
        by: Option<i64>,
    ) -> Result<Self, sqlx::Error> {
        Event { kind: "mail", note: Some(&subject), by, ..Default::default() }.log(c, a.id).await?;
        Ok(Self { to: a.email.clone(), subject, text })
    }

    pub async fn send(self, state: &AppState, db: &SqlitePool) -> Result<(), ApiError> {
        state.mail(db, &self.to, &self.subject, &self.text).await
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
    pub async fn confirmation(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        token: &str,
        by: Option<i64>,
    ) -> Result<Letter, sqlx::Error> {
        let what = if a.posting_id.is_some() { format!(" als {}", posting_title(&mut *c, a.posting_id).await?) } else { String::new() };
        let text = format!(
            "Hallo {},\n\nvielen Dank für deine Bewerbung{what}! Wir sehen sie uns in Ruhe an und melden uns bei dir.\n\nDen aktuellen Stand siehst du jederzeit hier – dort kannst du die Bewerbung auch zurückziehen (bitte nicht weitergeben):\n{}",
            first_name(&a.name),
            status_link(self.state, token)
        );
        Letter::log(c, a, format!("Deine Bewerbung bei {}", self.kita), text, by).await
    }

    /// The letter for a new status, if there is one. `pruefung` and `angebot` carry a new link; for the others the
    /// applicant's link stays as it is.
    pub async fn status(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        note: Option<&str>,
        by: i64,
    ) -> Result<Option<Letter>, sqlx::Error> {
        let link = match a.status.as_str() {
            "pruefung" | "angebot" => Some(status_link(self.state, &a.rotate_token(c).await?)),
            _ => None,
        };
        let what = if a.posting_id.is_some() { format!("als {}", posting_title(&mut *c, a.posting_id).await?) } else { String::new() };
        let Some((subject, text)) = status_text(&self.kita, a, &what, link.as_deref(), note) else { return Ok(None) };
        Letter::log(c, a, subject, text, Some(by)).await.map(Some)
    }

    pub async fn invitation(&self, c: &mut SqliteConnection, a: &Application, ap: &Appointment, by: i64) -> Result<Letter, sqlx::Error> {
        let token = a.rotate_token(c).await?;
        let note = ap.note.as_deref().map(|n| format!("\n\n{n}")).unwrap_or_default();
        let text = format!(
            "Hallo {},\n\nwir möchten dich gern kennenlernen und schlagen vor:\n\n{}{note}\n\nBitte bestätige den Termin oder sag uns, wenn er nicht passt:\n{}",
            first_name(&a.name),
            ap.text(),
            status_link(self.state, &token)
        );
        Letter::log(c, a, format!("Einladung: {} – {}", label(APPOINTMENT_KINDS, &ap.kind), self.kita), text, Some(by)).await
    }

    pub async fn cancellation(
        &self,
        c: &mut SqliteConnection,
        a: &Application,
        ap: &Appointment,
        note: Option<&str>,
        by: i64,
    ) -> Result<Letter, sqlx::Error> {
        let note = note.map(|n| format!("\n\n{n}")).unwrap_or_default();
        let text = format!(
            "Hallo {},\n\nleider müssen wir den Termin absagen:\n{}{note}\n\nWir melden uns mit einem neuen Vorschlag.",
            first_name(&a.name),
            ap.text()
        );
        Letter::log(c, a, format!("Termin abgesagt – {}", self.kita), text, Some(by)).await
    }
}

/// Subject and text for a new status; None: no mail for it. `what`: „als Erzieher*in“, or empty
fn status_text(kita: &str, a: &Application, what: &str, link: Option<&str>, note: Option<&str>) -> Option<(String, String)> {
    let hello = format!("Hallo {},", first_name(&a.name));
    let extra = note.filter(|n| !n.is_empty()).map(|n| format!("\n\n{n}")).unwrap_or_default();
    let link = link
        .map(|l| format!("\n\nDen aktuellen Stand deiner Bewerbung siehst du jederzeit hier (bitte nicht weitergeben):\n{l}"))
        .unwrap_or_default();
    // without a posting `what` is empty and leaves two spaces
    let one_space = |t: String| t.replacen("  ", " ", 1);
    Some(match a.status.as_str() {
        "pruefung" => (
            format!("Deine Bewerbung – {kita}"),
            one_space(format!("{hello}\n\nwir haben deine Bewerbung {what} gelesen und melden uns in Kürze bei dir.{extra}{link}")),
        ),
        "angebot" => (
            format!("Wir möchten dich einstellen – {kita}"),
            one_space(format!(
                "{hello}\n\nwir freuen uns, dir die Stelle {what} anbieten zu können.{extra}\n\nBitte sag uns über den Link unten, ob du das Angebot annimmst.{link}"
            )),
        ),
        "absage" => (
            format!("Deine Bewerbung – {kita}"),
            format!(
                "{hello}\n\nvielen Dank für dein Interesse und deine Zeit. Leider können wir dir keine Stelle anbieten.{extra}\n\nAlles Gute für deinen weiteren Weg!"
            ),
        ),
        "eingestellt" => (
            format!("Willkommen bei {kita}!"),
            format!("{hello}\n\nschön, dass du zu uns kommst! Wir melden uns mit allem Weiteren zu deinem Start.{extra}"),
        ),
        _ => return None,
    })
}

/// Tells everyone with `hiring.manage`, plus `extra`, about an application
pub struct Notice<'a> {
    pub kind: &'a str,
    pub title: String,
    pub body: Option<String>,
    pub application_id: i64,
    pub extra: Vec<i64>,
    /// who did it does not need to be told
    pub except: Option<i64>,
}

impl Notice<'_> {
    pub async fn send(self, state: &AppState, db: &SqlitePool) -> Result<(), ApiError> {
        let mut user_ids = people::ids_with_permission(db, "hiring.manage").await?;
        user_ids.extend(self.extra);
        user_ids.retain(|u| Some(*u) != self.except);
        let n = NotifyInput {
            user_ids,
            category: "personal".into(),
            kind: self.kind.into(),
            title: self.title,
            body: self.body,
            link: Some(app_link(self.application_id)),
            ..Default::default()
        };
        notify(state, db, &n).await
    }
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
    let summary = format!("Bewerbung {}: {} → {}", a.name, label(STATUS, &from), label(STATUS, to));
    audit::write(c, Some((me.id, &me.name)), "hiring.status", "job_application", Some(a.id.to_string()), &summary).await?;
    Ok(true)
}

/// What an applicant tells about themselves
pub struct ApplicationInput {
    pub posting_id: Option<i64>,
    name: String,
    email: String,
    phone: Option<String>,
    pub earliest_start: Option<Date>,
    hours_wish: Option<f64>,
    qualification: Option<String>,
    message: Option<String>,
}

impl ApplicationInput {
    pub fn parse(o: &Obj) -> Result<Self, ApiError> {
        let text = |k: &str, max| Ok::<_, ApiError>(empty_to_null(o.opt_text(k, max)?.flatten()));
        Ok(Self {
            posting_id: if o.get("postingId").is_some_and(Value::is_null) { None } else { o.opt_id("postingId")? },
            name: o.line("name", 1, 200, "Name fehlt")?,
            email: o.email("email").map_err(|_| invalid("email", "Bitte eine gültige E-Mail-Adresse angeben"))?,
            phone: text("phone", 50)?.map(|v| crate::validate::one_line("phone", &v).map(|()| v)).transpose()?,
            earliest_start: o.opt_nullable_date("earliestStart")?.flatten(),
            hours_wish: nullable_num(o, "hoursWish", 1.0, 60.0)?.flatten(),
            qualification: text("qualification", 300)?,
            message: text("message", 5000)?,
        })
    }
}

/// Where an application came from
pub struct Origin<'a> {
    pub source: &'a str,
    pub pool_consent: bool,
    /// received on an earlier day
    pub received_on: Option<Date>,
    pub note: &'a str,
    pub by: Option<i64>,
}

/// Stores the application with its attachments and the first entry of its history → the application and its link token
pub async fn insert(
    c: &mut SqliteConnection,
    b: &ApplicationInput,
    origin: Origin<'_>,
    file_ids: &[i64],
) -> Result<(Application, String), ApiError> {
    let token = new_token();
    let subject = subjects::create(&mut *c, "job_application").await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO job_applications (posting_id, name, email, phone, earliest_start, hours_wish, qualification, message, source,
           pool_consent, created_at, subject_id, token_hash, token_expires_at, consent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, CURRENT_TIMESTAMP), ?, ?, ?, ?) RETURNING id",
    )
    .bind(b.posting_id)
    .bind(&b.name)
    .bind(&b.email)
    .bind(&b.phone)
    .bind(b.earliest_start.map(|d| d.to_string()))
    .bind(b.hours_wish)
    .bind(&b.qualification)
    .bind(&b.message)
    .bind(origin.source)
    .bind(origin.pool_consent)
    .bind(origin.received_on.map(|d| format!("{d} 12:00:00")))
    .bind(subject)
    .bind(hash_token(&token))
    .bind(link_expiry())
    .bind(iso_now())
    .fetch_one(&mut *c)
    .await?;
    for file in file_ids {
        add_file(c, id, *file).await?;
    }
    Event { kind: "status", to: Some("eingegangen"), note: Some(origin.note), by: origin.by, ..Default::default() }.log(c, id).await?;
    Ok((Application::load(c, id).await?, token))
}

pub async fn add_file(c: &mut SqliteConnection, application_id: i64, file_id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO job_application_files (application_id, file_id) VALUES (?, ?)")
        .bind(application_id)
        .bind(file_id)
        .execute(c)
        .await?;
    Ok(())
}

/// Own uploads that are not used anywhere yet become confidential attachments. Call `require_unused` in the transaction
/// that attaches them.
pub async fn adopt_files(state: &AppState, db: &SqlitePool, me: &SessionUser, ids: &[i64]) -> Result<Vec<i64>, ApiError> {
    let mut out: Vec<i64> = Vec::new();
    for id in ids {
        if out.contains(id) {
            continue;
        }
        let f = files::load(db, *id).await?.filter(|f| f.created_by == Some(me.id)).ok_or_else(upload_first)?;
        require_unused(&mut *db.acquire().await?, &[f.id]).await?;
        files::ensure_encrypted(&state.files, db, &f).await?;
        out.push(*id);
    }
    Ok(out)
}

pub async fn require_unused(c: &mut SqliteConnection, ids: &[i64]) -> Result<(), ApiError> {
    for id in ids {
        if files::is_used(&mut *c, *id).await? {
            return Err(upload_first());
        }
    }
    Ok(())
}

fn upload_first() -> ApiError {
    ApiError::new(400, "Bitte die Anlage zuerst hochladen")
}

// --- Retention -----------------------------------------------------------------------------------

/// Deletes decided applications after `hiringRetentionMonths`; with consent to the pool after `hiringPoolMonths`, unless
/// the person was hired. A trigger deletes the notes, the clean-up of unused files the attachments. Returns how many.
pub async fn apply_retention(db: &SqlitePool, now: Date) -> Result<u64, sqlx::Error> {
    let mut tx = db.begin_with(IMMEDIATE).await?;
    let s = settings::get_in(&mut tx).await?;
    let cut = |key: &str, default: i32| {
        let months = s[key].as_i64().and_then(|m| i32::try_from(m).ok()).unwrap_or(default);
        format!("{} 23:59:59", add_months(now, -months))
    };
    let gone: Vec<(i64, String, String)> = sqlx::query_as(
        "SELECT id, name, email FROM job_applications WHERE status IN ('eingestellt', 'absage', 'zurueckgezogen')
           AND replace(coalesce(updated_at, created_at), 'T', ' ') < CASE WHEN pool_consent AND status != 'eingestellt' THEN ? ELSE ? END",
    )
    .bind(cut("hiringPoolMonths", 24))
    .bind(cut("hiringRetentionMonths", 6))
    .fetch_all(&mut *tx)
    .await?;
    for (id, name, email) in &gone {
        sqlx::query("DELETE FROM job_applications WHERE id = ?").bind(id).execute(&mut *tx).await?;
        forget(&mut tx, *id, name, email).await?;
    }
    let gone = gone.len() as u64;
    tx.commit().await?;
    Ok(gone)
}

/// What an applicant sees through the link: no notes, no attachments, nobody who is invited
pub async fn applicant_view(c: &mut SqliteConnection, kita: &str, a: &Application) -> Result<Value, sqlx::Error> {
    let appointments = Appointment::of_application(&mut *c, a.id).await?;
    Ok(json!({
        "kitaName": kita,
        "name": a.name,
        "posting": posting_title(c, a.posting_id).await?,
        "status": a.status,
        "statusLabel": label(STATUS, &a.status),
        "createdAt": a.created_at,
        "canWithdraw": !a.is_closed(),
        "offerPending": a.status == "angebot",
        "appointments": appointments.iter().filter(|ap| ap.status != "abgesagt").map(|ap| json!({
            "id": ap.id, "text": ap.text(), "kind": ap.kind, "date": ap.date, "status": ap.status, "note": ap.note,
            "canRespond": ap.can_respond(a),
        })).collect::<Vec<_>>(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::applicants::DAY_MS;
    use crate::{iso_ms, now_ms};

    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        crate::db::open(":memory:", &m).await.unwrap()
    }

    async fn application(db: &SqlitePool, status: &str, updated: Option<&str>, pool: bool) -> Application {
        let m = json!({ "name": "Lea Lang", "email": " Lea@Example.org ", "phone": " ", "hoursWish": 30.5 });
        let b = ApplicationInput::parse(&Obj(m.as_object().unwrap())).unwrap();
        let origin = Origin { source: "mail", pool_consent: pool, received_on: None, note: "", by: None };
        let mut tx = db.begin_with(IMMEDIATE).await.unwrap();
        let (a, _) = insert(&mut tx, &b, origin, &[]).await.unwrap();
        sqlx::query("UPDATE job_applications SET status = ?, updated_at = ? WHERE id = ?")
            .bind(status)
            .bind(updated)
            .bind(a.id)
            .execute(&mut *tx)
            .await
            .unwrap();
        let a = Application::load(&mut *tx, a.id).await.unwrap();
        tx.commit().await.unwrap();
        a
    }

    #[test]
    fn hours_in_words() {
        let p = |min, max| {
            Posting {
                id: 1,
                title: String::new(),
                kind: "kueche".into(),
                hours_min: min,
                hours_max: max,
                start_date: None,
                fixed_term_until: None,
                description: String::new(),
                status: "offen".into(),
                created_by: None,
                created_at: String::new(),
                published_at: None,
                closed_at: None,
            }
            .hours_text()
        };
        assert_eq!(p(Some(19.5), Some(39.0)), "19,5–39 Std./Woche");
        assert_eq!(p(Some(20.0), Some(20.0)), "20 Std./Woche");
        assert_eq!(p(None, Some(20.0)), "20 Std./Woche");
        assert_eq!(p(None, None), "Stunden nach Absprache");
    }

    #[tokio::test]
    async fn letters_and_links() {
        let db = db().await;
        let mut a = application(&db, "pruefung", None, false).await;
        assert_eq!((a.email.as_str(), a.phone.as_deref(), a.hours_wish), ("lea@example.org", None, Some(30.5)));
        let (_, text) = status_text("Sonne", &a, "", Some("L"), Some("Bis bald")).unwrap();
        assert!(
            text.starts_with("Hallo Lea,\n\nwir haben deine Bewerbung gelesen und melden uns in Kürze bei dir.\n\nBis bald\n\n"),
            "{text}"
        );
        a.status = "gespraech".into();
        assert!(status_text("Sonne", &a, "", None, None).is_none());

        let mut c = db.acquire().await.unwrap();
        let old = a.rotate_token(&mut c).await.unwrap();
        let new = a.rotate_token(&mut c).await.unwrap();
        assert!(Application::by_token(&mut *c, &old).await.is_err());
        let mut found = Application::by_token(&mut *c, &new).await.unwrap();
        // a decision shortens the link, but never makes it live longer
        found.store_status(&mut c, "absage").await.unwrap();
        assert!(found.token_expires_at.as_deref().unwrap() < iso_ms(now_ms() + 31 * DAY_MS).as_str());
        let soon = iso_ms(now_ms() + DAY_MS);
        assert_eq!(closed_expiry(Some(&soon)), soon);
        sqlx::query("UPDATE job_applications SET token_expires_at = ?").bind(iso_ms(now_ms() - 1)).execute(&mut *c).await.unwrap();
        assert!(Application::by_token(&mut *c, &new).await.is_err());
    }

    /// Time runs from the last change; the pool counts only without being hired; notes go too
    #[tokio::test]
    async fn retention() {
        let db = db().await;
        let on = |s: &'static str| Some(s);
        for (status, updated, pool) in [
            ("absage", on("2026-06-30T22:00:00.000Z"), false),
            ("absage", on("2026-07-02T08:00:00.000Z"), false),
            ("zurueckgezogen", on("2026-06-30T22:00:00.000Z"), true),
            ("eingestellt", on("2026-06-30T22:00:00.000Z"), true),
            ("angebot", on("2020-01-01T08:00:00.000Z"), false),
        ] {
            application(&db, status, updated, pool).await;
        }
        assert_eq!(apply_retention(&db, jiff::civil::date(2027, 1, 1)).await.unwrap(), 2);
        let left: Vec<i64> = sqlx::query_scalar("SELECT id FROM job_applications ORDER BY id").fetch_all(&db).await.unwrap();
        assert_eq!(left, [2, 3, 5]);
        let subjects: i64 =
            sqlx::query_scalar("SELECT count(*) FROM subjects WHERE type = 'job_application'").fetch_one(&db).await.unwrap();
        assert_eq!(subjects, 3);
        assert_eq!(apply_retention(&db, jiff::civil::date(2028, 7, 1)).await.unwrap(), 2);
    }
}
