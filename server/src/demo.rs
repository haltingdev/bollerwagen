//! `demo-data`: fills an empty database with a small made-up kita, for development, screenshots and the browser test.
//! Two groups, fourteen children, families with duties and hour accounts, announcements, tasks, a wiki and
//! applications. All people are invented, the phone numbers are reserved for fiction, and all dates follow today.
use std::collections::HashMap;

use fundament_auth::token::{self, Encoding};
use jiff::Timestamp;
use jiff::civil::{Date, date};
use sha2::{Digest, Sha256};
use sqlx::{SqliteConnection, SqlitePool};

use crate::audiences::{self, Rule};
use crate::auth::PASSWORDS;
use crate::dates::{add_days, monday_of, parse, today};
use crate::state_holidays::state_holidays;
use crate::vacation::IMMEDIATE;
use crate::{db, duties, environment, families, iso_ms, iso_now, subjects};

/// Password of all demo accounts (also in the README and in web/e2e/browser.mjs)
pub const DEMO_PASSWORD: &str = "demo-passwort-1";

const DAY_MS: i64 = 86_400_000;

type Error = Box<dyn std::error::Error + Send + Sync>;
type Result<T> = std::result::Result<T, Error>;

/// Accounts with the demo password
const ACCOUNTS: &[(&str, &str, &[&str])] = &[
    ("vorstand@kita.local", "Vera Lindner", &["vorstand", "erziehungsberechtigt", "vereinsmitglied"]),
    ("anna@kita.local", "Anna Hartmann", &["mitarbeiter", "leitung"]),
    ("ben@kita.local", "Ben Kaya", &["mitarbeiter"]),
    ("clara@kita.local", "Clara Moll", &["mitarbeiter", "vereinsmitglied"]),
    ("emil@kita.local", "Emil Weber", &["erziehungsberechtigt", "vereinsmitglied"]),
];

/// Guardians without a login
const GUARDIANS: &[(&str, &str)] = &[
    ("marta@kita.local", "Marta Weber"),
    ("hoffmann@kita.local", "Sarah Hoffmann"),
    ("j.hoffmann@kita.local", "Jan Hoffmann"),
    ("schneider@kita.local", "Lea Schneider"),
    ("yilmaz@kita.local", "Deniz Yılmaz"),
    ("a.yilmaz@kita.local", "Ayşe Yılmaz"),
    ("becker@kita.local", "Tobias Becker"),
    ("wagner@kita.local", "Julia Wagner"),
    ("m.wagner@kita.local", "Markus Wagner"),
    ("richter@kita.local", "Nora Richter"),
    ("schaefer@kita.local", "Kai Schäfer"),
    ("l.schaefer@kita.local", "Laura Schäfer"),
    ("koch@kita.local", "Miriam Koch"),
    ("neumann@kita.local", "Felix Neumann"),
    ("s.neumann@kita.local", "Sophie Neumann"),
    ("krueger@kita.local", "Hannah Krüger"),
];

struct Kid {
    name: (&'static str, &'static str),
    /// Birth and start are written for the kita year 2026/27 and move along with the current one (`Demo::moved`)
    birth: &'static str,
    start: &'static str,
    group: &'static str,
    hours: f64,
    guardians: &'static [(&'static str, &'static str)],
}

const HOFFMANN: &[(&str, &str)] = &[("hoffmann@kita.local", "Mutter"), ("j.hoffmann@kita.local", "Vater")];
const WEBER: &[(&str, &str)] = &[("emil@kita.local", "Vater"), ("marta@kita.local", "Mutter")];

#[rustfmt::skip]
const KIDS: &[Kid] = &[
    Kid { name: ("Mia", "Weber"), birth: "2022-05-14", start: "2023-08-01", group: "Wolken", hours: 35.0, guardians: WEBER },
    Kid { name: ("Jonas", "Weber"), birth: "2024-02-03", start: "2025-02-01", group: "Wolken", hours: 45.0, guardians: WEBER },
    Kid { name: ("Lotta", "Lindner"), birth: "2021-11-30", start: "2022-09-01", group: "Sonnen", hours: 45.0, guardians: &[("vorstand@kita.local", "Mutter")] },
    Kid { name: ("Ella", "Hoffmann"), birth: "2021-06-02", start: "2023-08-01", group: "Sonnen", hours: 45.0, guardians: HOFFMANN },
    Kid { name: ("Emma", "Hoffmann"), birth: "2024-04-18", start: "2025-08-01", group: "Wolken", hours: 35.0, guardians: HOFFMANN },
    Kid { name: ("Paul", "Schneider"), birth: "2021-09-21", start: "2022-09-01", group: "Sonnen", hours: 45.0, guardians: &[("schneider@kita.local", "Mutter")] },
    Kid { name: ("Noah", "Yılmaz"), birth: "2022-01-11", start: "2023-02-01", group: "Sonnen", hours: 45.0, guardians: &[("yilmaz@kita.local", "Vater"), ("a.yilmaz@kita.local", "Mutter")] },
    Kid { name: ("Lina", "Becker"), birth: "2022-07-30", start: "2024-08-01", group: "Sonnen", hours: 35.0, guardians: &[("becker@kita.local", "Vater")] },
    Kid { name: ("Theo", "Wagner"), birth: "2021-03-08", start: "2022-08-01", group: "Sonnen", hours: 45.0, guardians: &[("wagner@kita.local", "Mutter"), ("m.wagner@kita.local", "Vater")] },
    Kid { name: ("Ida", "Richter"), birth: "2022-10-05", start: "2024-09-01", group: "Sonnen", hours: 45.0, guardians: &[("richter@kita.local", "Mutter")] },
    Kid { name: ("Leo", "Schäfer"), birth: "2024-06-12", start: "2025-09-01", group: "Wolken", hours: 35.0, guardians: &[("schaefer@kita.local", "Vater"), ("l.schaefer@kita.local", "Mutter")] },
    Kid { name: ("Frieda", "Koch"), birth: "2024-01-27", start: "2025-03-01", group: "Wolken", hours: 45.0, guardians: &[("koch@kita.local", "Mutter")] },
    Kid { name: ("Anton", "Neumann"), birth: "2023-11-14", start: "2025-01-01", group: "Wolken", hours: 45.0, guardians: &[("neumann@kita.local", "Vater"), ("s.neumann@kita.local", "Mutter")] },
    Kid { name: ("Mila", "Krüger"), birth: "2024-08-09", start: "2025-10-01", group: "Wolken", hours: 35.0, guardians: &[("krueger@kita.local", "Mutter")] },
];

/// Runs a statement with its values
macro_rules! sql {
    ($c:expr, $q:expr $(, $v:expr)* $(,)?) => { sqlx::query($q)$(.bind($v))*.execute(&mut *$c).await? };
}

/// The same for a statement that returns one number (`RETURNING id`)
macro_rules! id {
    ($c:expr, $q:expr $(, $v:expr)* $(,)?) => { sqlx::query_scalar::<_, i64>($q)$(.bind($v))*.fetch_one(&mut *$c).await? };
}

/// Creates the demo data; `env` reads the environment. Refuses in production and in a database with accounts.
pub async fn create(path: &str, env: impl Fn(&str) -> Option<String>) -> std::result::Result<String, String> {
    if environment::mode(env).production {
        return Err("Demo data is not created in production (KITA_ENV=production, a hosting platform or an https:// APP_URL).".into());
    }
    let migrations = db::Migrations::load(&db::default_migrations_dir()).map_err(|e| e.to_string())?;
    let pool = db::open(path, &migrations).await.map_err(|e| e.to_string())?;
    let done = fill(&pool, today()).await.map_err(|e| e.to_string());
    pool.close().await;
    done?;
    let accounts: Vec<&str> = ACCOUNTS.iter().map(|a| a.0).collect();
    Ok(format!("Demo data created. Accounts, all with the password {DEMO_PASSWORD}: {}", accounts.join(", ")))
}

/// Everything in one transaction: after an error the database is as empty as before
async fn fill(db: &SqlitePool, today: Date) -> Result<()> {
    let hash = PASSWORDS.hash(DEMO_PASSWORD.into()).await.map_err(|e| e.to_string())?;
    let mut tx = db.begin_with(IMMEDIATE).await?;
    if id!(tx, "SELECT count(*) FROM users") > 0 {
        return Err("This database already has accounts; demo data needs an empty one.".into());
    }
    let mut demo = Demo {
        c: &mut tx,
        today,
        monday: monday_of(today),
        now: iso_now(),
        users: HashMap::new(),
        groups: HashMap::new(),
        kids: HashMap::new(),
        families: HashMap::new(),
    };
    demo.kita().await?;
    demo.accounts(&hash).await?;
    demo.team().await?;
    demo.children().await?;
    demo.attendance().await?;
    demo.events().await?;
    demo.duties().await?;
    demo.announcements().await?;
    demo.tasks().await?;
    demo.wiki().await?;
    demo.applications().await?;
    tx.commit().await?;
    Ok(())
}

struct Demo<'a> {
    c: &'a mut SqliteConnection,
    today: Date,
    /// of the current week
    monday: Date,
    now: String,
    /// email → id
    users: HashMap<&'static str, i64>,
    /// name → id
    groups: HashMap<&'static str, i64>,
    /// first name → id
    kids: HashMap<&'static str, i64>,
    /// name („Familie Weber“) → id
    families: HashMap<String, i64>,
}

#[derive(Default)]
struct Event {
    title: &'static str,
    day: Date,
    time: Option<(&'static str, Option<&'static str>)>,
    location: Option<&'static str>,
    description: Option<&'static str>,
    weekly: bool,
    private: bool,
    group: Option<&'static str>,
    participants: &'static [&'static str],
    tag: &'static str,
    audience: Vec<Rule>,
}

#[derive(Default)]
struct Task {
    title: &'static str,
    category: &'static str,
    description: Option<&'static str>,
    urgent: bool,
    in_progress: bool,
    done_by: Option<&'static str>,
    due_in_days: Option<i32>,
    group: Option<&'static str>,
    help_wanted: bool,
    assignees: &'static [&'static str],
    estimated_cost: Option<f64>,
}

impl Demo<'_> {
    fn user(&self, email: &str) -> Result<i64> {
        self.users.get(email).copied().ok_or_else(|| format!("demo data: no account {email}").into())
    }

    fn group(&self, name: &str) -> Result<i64> {
        self.groups.get(name).copied().ok_or_else(|| format!("demo data: no group {name}").into())
    }

    fn kid(&self, first_name: &str) -> Result<i64> {
        self.kids.get(first_name).copied().ok_or_else(|| format!("demo data: no child {first_name}").into())
    }

    fn family(&self, name: &str) -> Result<i64> {
        self.families.get(name).copied().ok_or_else(|| format!("demo data: no family {name}").into())
    }

    /// Day relative to today
    fn day(&self, n: i32) -> String {
        add_days(self.today, n).to_string()
    }

    /// Day relative to Monday of this week
    fn week(&self, n: i32) -> String {
        add_days(self.monday, n).to_string()
    }

    /// A day written for the kita year 2026/27, moved to the current one, so that children keep their age
    fn moved(&self, day: &str) -> Result<Date> {
        let d = parse(day).ok_or_else(|| format!("demo data: {day} is not a day"))?;
        let years = duties::kita_year_of(self.today, 8) - 2026;
        Ok(date(d.year() + i16::try_from(years)?, d.month(), d.day()))
    }

    fn days_ago(&self, n: i64) -> String {
        iso_ms(Timestamp::now().as_millisecond() - n * DAY_MS)
    }

    async fn subject(&mut self, kind: &str) -> Result<i64> {
        Ok(subjects::create(&mut *self.c, kind).await?)
    }

    async fn watch(&mut self, subject: i64, user: i64, reason: &str) -> Result<()> {
        sql!(
            self.c,
            "INSERT INTO subject_watchers (subject_id, user_id, reason) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
            subject,
            user,
            reason
        );
        Ok(())
    }

    /// The next closing days: at Christmas and three weeks from the last Monday in July
    fn closures(&self) -> [(Date, Date, &'static str); 2] {
        let summer = |year| monday_of(date(year, 7, 31));
        let year = self.today.year();
        let christmas = if self.today < date(year, 12, 23) { year } else { year + 1 };
        let summer = if self.today < summer(year) { summer(year) } else { summer(year + 1) };
        [(date(christmas, 12, 23), date(christmas + 1, 1, 1), "Weihnachtsschließzeit"), (summer, add_days(summer, 18), "Sommerschließzeit")]
    }

    async fn kita(&mut self) -> Result<()> {
        sql!(self.c, "UPDATE kita_profile SET name = 'Kita Bollerwagen', association_name = 'Bollerwagen e. V.', city = 'Musterstadt'");
        // no state chosen: only the holidays all states have
        for year in [self.today.year(), self.today.year() + 1] {
            for (day, name) in state_holidays("", year) {
                sql!(self.c, "INSERT INTO holidays (date, name) VALUES (?, ?)", day.to_string(), name);
            }
        }
        for (start, end, name) in self.closures() {
            sql!(self.c, "INSERT INTO closures (start_date, end_date, name) VALUES (?, ?, ?)", start.to_string(), end.to_string(), name);
        }
        for (i, (name, color, age, capacity, description)) in
            [("Sonnen", "amber", "elementar", 15, "Elementargruppe, 3–6 Jahre"), ("Wolken", "sky", "krippe", 10, "Krippe, 1–3 Jahre")]
                .into_iter()
                .enumerate()
        {
            let id = id!(
                self.c,
                "INSERT INTO groups (name, color, age_range, capacity, sort_order, description) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
                name,
                color,
                age,
                capacity,
                i as i64 + 1,
                description
            );
            self.groups.insert(name, id);
        }
        Ok(())
    }

    async fn accounts(&mut self, hash: &str) -> Result<()> {
        let guardians = GUARDIANS.iter().map(|&(email, name)| {
            let roles: &[&str] =
                if email == "marta@kita.local" { &["erziehungsberechtigt"] } else { &["erziehungsberechtigt", "vereinsmitglied"] };
            (email, name, roles, "")
        });
        for (email, name, roles, hash) in ACCOUNTS.iter().map(|a| (a.0, a.1, a.2, hash)).chain(guardians) {
            let id = id!(self.c, "INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?) RETURNING id", email, name, hash);
            for role in roles {
                sql!(self.c, "INSERT INTO user_roles (user_id, role_key) VALUES (?, ?)", id, role);
            }
            self.users.insert(email, id);
        }
        // numbers from the ranges the Bundesnetzagentur keeps free for films and books
        for (email, phone, street, postal_code) in [
            ("emil@kita.local", "0176 04069001", Some("Kitaweg 3"), Some("12345")),
            ("marta@kita.local", "0176 04069002", Some("Kitaweg 3"), Some("12345")),
            ("vorstand@kita.local", "030 23125001", Some("Beispielallee 12"), Some("12345")),
            ("clara@kita.local", "0176 04069003", None, None),
        ] {
            sql!(
                self.c,
                "INSERT INTO person_profiles (user_id, phone, street, postal_code, city) VALUES (?, ?, ?, ?, 'Musterstadt')",
                self.user(email)?,
                phone,
                street,
                postal_code
            );
        }
        for (email, number, kind, joined) in [
            ("vorstand@kita.local", "M-001", "ordentlich", "2019-09-01"),
            ("emil@kita.local", "M-002", "ordentlich", "2023-08-01"),
            ("clara@kita.local", "M-003", "foerdernd", "2021-03-15"),
        ] {
            sql!(
                self.c,
                "INSERT INTO memberships (user_id, member_number, type, joined_at) VALUES (?, ?, ?, ?)",
                self.user(email)?,
                number,
                kind,
                self.moved(joined)?.to_string()
            );
        }
        Ok(())
    }

    /// Working hours, leave and groups of the team
    async fn team(&mut self) -> Result<()> {
        let year = self.today.year();
        // Clara works part time, Monday to Thursday
        for (email, weekdays, hours, start, end, leave) in [
            ("anna@kita.local", "1,2,3,4,5", 35, "07:30", "14:30", 30.0),
            ("ben@kita.local", "1,2,3,4,5", 39, "09:00", "16:30", 30.0),
            ("clara@kita.local", "1,2,3,4", 20, "08:00", "13:00", 24.0),
        ] {
            let user = self.user(email)?;
            sql!(
                self.c,
                "INSERT INTO work_schedules (user_id, valid_from, weekdays, weekly_minutes) VALUES (?, ?, ?, ?)",
                user,
                date(year - 1, 1, 1).to_string(),
                weekdays,
                hours * 60
            );
            for weekday in weekdays.split(',') {
                sql!(
                    self.c,
                    "INSERT INTO roster_template (user_id, weekday, start, end) VALUES (?, ?, ?, ?)",
                    user,
                    weekday.parse::<i64>()?,
                    start,
                    end
                );
            }
            for (year, carried_over) in [(year, 3.0), (year + 1, 0.0)] {
                sql!(
                    self.c,
                    "INSERT INTO vacation_entitlements (user_id, year, days, carried_over) VALUES (?, ?, ?, ?)",
                    user,
                    year,
                    leave,
                    carried_over
                );
            }
        }
        for (email, start, end, status, comment, decision) in [
            ("anna@kita.local", -112, -101, "genehmigt", Some("Urlaub mit der Familie"), None),
            ("ben@kita.local", 28, 32, "genehmigt", None, None),
            ("anna@kita.local", 35, 39, "beantragt", Some("Familienbesuch"), None),
            ("clara@kita.local", 37, 46, "beantragt", None, None),
            ("ben@kita.local", -28, -24, "abgelehnt", None, Some("Zu viele Krankmeldungen in der Woche")),
        ] {
            let decided = status != "beantragt";
            sql!(
                self.c,
                "INSERT INTO leave_requests (user_id, start_date, end_date, status, comment, decision_note, decided_by, decided_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                self.user(email)?,
                self.week(start),
                self.week(end),
                status,
                comment,
                decision,
                if decided { Some(self.user("vorstand@kita.local")?) } else { None },
                decided.then(|| self.now.clone())
            );
        }
        for (email, group, kind) in [
            ("anna@kita.local", "Sonnen", "stamm"),
            ("ben@kita.local", "Wolken", "stamm"),
            ("clara@kita.local", "Wolken", "stamm"),
            ("clara@kita.local", "Sonnen", "springer"),
        ] {
            let (user, group) = (self.user(email)?, self.group(group)?);
            sql!(self.c, "INSERT INTO staff_groups (user_id, group_id, kind) VALUES (?, ?, ?)", user, group, kind);
        }
        Ok(())
    }

    async fn children(&mut self) -> Result<()> {
        for k in KIDS {
            let (birth, start) = (self.moved(k.birth)?.to_string(), self.moved(k.start)?);
            let (first, last) = k.name;
            let id = families::create_child(self.c, first, last, Some(&birth), Some(&start.to_string()), Some(k.hours)).await?;
            families::set_child_group(self.c, id, Some(self.group(k.group)?), start).await?;
            for (email, relation) in k.guardians {
                families::link_guardian(self.c, id, self.user(email)?, Some((*relation).into())).await?;
            }
            self.kids.insert(first, id);
        }
        // Mia started with the little ones and has moved up since
        families::set_child_group(self.c, self.kid("Mia")?, Some(self.group("Sonnen")?), self.moved("2025-08-01")?).await?;
        sql!(self.c, "UPDATE children SET notes = 'Wird meist von der Oma abgeholt.' WHERE id = ?", self.kid("Lotta")?);
        self.families =
            sqlx::query_as::<_, (String, i64)>("SELECT name, id FROM families").fetch_all(&mut *self.c).await?.into_iter().collect();
        Ok(())
    }

    /// An ordinary morning: who has arrived, who is ill, who comes later
    async fn attendance(&mut self) -> Result<()> {
        let anna = self.user("anna@kita.local")?;
        for (kid, time) in [
            ("Ella", "07:42"),
            ("Paul", "07:55"),
            ("Noah", "08:05"),
            ("Lotta", "08:10"),
            ("Ida", "08:20"),
            ("Mia", "08:25"),
            ("Emma", "07:44"),
            ("Leo", "08:15"),
            ("Anton", "08:02"),
        ] {
            sql!(
                self.c,
                "INSERT INTO attendance (child_id, date, status, arrived_at, recorded_by, recorded_at) VALUES (?, ?, 'da', ?, ?, ?)",
                self.kid(kid)?,
                self.day(0),
                time,
                anna,
                &self.now
            );
        }
        let mut grandmother = None;
        for (kid, name, relation, phone) in
            [("Mia", "Nachbarin Frau Özdemir", "Nachbarin", "0176 04069004"), ("Lotta", "Oma Gisela", "Großmutter", "030 23125002")]
        {
            grandmother = Some(id!(
                self.c,
                "INSERT INTO pickup_persons (child_id, name, relation, phone) VALUES (?, ?, ?, ?) RETURNING id",
                self.kid(kid)?,
                name,
                relation,
                phone
            ));
        }
        for (kid, kind, start, end, time, pickup, note, by, seen) in [
            ("Jonas", "krank", 0, 1, None, None, Some("Fieber"), "marta@kita.local", false),
            ("Lotta", "abholung", 0, 0, Some("14:30"), grandmother, None, "vorstand@kita.local", false),
            ("Mia", "spaeter", 1, 1, Some("09:30"), None, Some("Arzttermin"), "emil@kita.local", false),
            ("Frieda", "krank", 0, 2, None, None, Some("Magen-Darm, sie bleibt noch bis übermorgen zu Hause"), "koch@kita.local", false),
            ("Theo", "spaeter", 0, 0, Some("09:30"), None, Some("Zahnarzt"), "wagner@kita.local", true),
        ] {
            sql!(
                self.c,
                "INSERT INTO absence_reports
                 (child_id, kind, start_date, end_date, time, pickup_person_id, note, reported_by, acknowledged_by, acknowledged_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                self.kid(kid)?,
                kind,
                self.day(start),
                self.day(end),
                time,
                pickup,
                note,
                self.user(by)?,
                seen.then_some(anna),
                seen.then(|| self.now.clone())
            );
        }
        Ok(())
    }

    async fn events(&mut self) -> Result<()> {
        let day = |n| add_days(self.monday, n);
        let staff = || Rule::Role("mitarbeiter".into());
        let events = [
            Event {
                title: "Laternenumzug",
                day: self.next_thursday(),
                time: Some(("17:00", Some("18:30"))),
                location: Some("Treffpunkt Kita-Garten"),
                description: Some("Bitte Laternen mitbringen. Danach Punsch und Brezeln."),
                tag: "Fest",
                ..Event::default()
            },
            Event {
                title: "Ausflug in den Tierpark",
                day: day(9),
                location: Some("Tierpark"),
                description: Some("Bitte bis 8:30 bringen, Rucksack mit Trinkflasche und Wechselkleidung."),
                group: Some("Sonnen"),
                participants: &["anna@kita.local"],
                tag: "Ausflug",
                audience: vec![staff(), Rule::FamilyGroup(self.group("Sonnen")?)],
                ..Event::default()
            },
            Event {
                title: "Teamsitzung",
                day: day(1),
                time: Some(("16:30", Some("18:00"))),
                weekly: true,
                tag: "Teamsitzung",
                audience: vec![staff()],
                ..Event::default()
            },
            Event {
                title: "Mitgliederversammlung",
                day: day(16),
                time: Some(("19:30", None)),
                location: Some("Gruppenraum Sonnen"),
                tag: "Verein",
                audience: vec![Rule::Role("vereinsmitglied".into())],
                ..Event::default()
            },
            Event {
                title: "Entwicklungsgespräch Ben",
                day: day(11),
                time: Some(("13:00", Some("14:00"))),
                private: true,
                participants: &["ben@kita.local", "anna@kita.local"],
                tag: "Mitarbeitergespräch",
                ..Event::default()
            },
        ];
        for e in events {
            let board = self.user("vorstand@kita.local")?;
            let subject = self.subject("event").await?;
            let audience = audiences::save_audience(self.c, None, &e.audience).await?;
            let id = id!(
                self.c,
                "INSERT INTO events (title, start_date, end_date, all_day, start_time, end_time, location, description, repeat, is_private,
                 created_by, audience_id, subject_id) VALUES (?1, ?2, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) RETURNING id",
                e.title,
                e.day.to_string(),
                e.time.is_none(),
                e.time.map(|t| t.0),
                e.time.and_then(|t| t.1),
                e.location,
                e.description,
                if e.weekly { "weekly" } else { "none" },
                e.private,
                board,
                audience,
                subject
            );
            self.watch(subject, board, "autor").await?;
            sql!(self.c, "INSERT INTO event_tags (event_id, tag) VALUES (?, ?)", id, e.tag);
            if let Some(g) = e.group {
                sql!(self.c, "INSERT INTO event_groups (event_id, group_id) VALUES (?, ?)", id, self.group(g)?);
            }
            for p in e.participants {
                let user = self.user(p)?;
                self.watch(subject, user, "beteiligt").await?;
                sql!(self.c, "INSERT INTO event_participants (event_id, user_id) VALUES (?, ?)", id, user);
            }
        }
        Ok(())
    }

    /// Day of the lantern walk: the announcement speaks of „Donnerstag“, so it must not be over
    fn next_thursday(&self) -> Date {
        let thursday = add_days(self.monday, 3);
        if thursday > self.today { thursday } else { add_days(thursday, 7) }
    }

    async fn duties(&mut self) -> Result<()> {
        let mut types = Vec::new();
        for (name, description, minutes, capacity, in_roster) in [
            ("Putzdienst", "Gruppenräume und Küche nach Liste putzen", 120, 1, false),
            ("Aushilfe Betreuung", "Vormittags in der Gruppe mithelfen", 240, 1, true),
            ("Gartentag", "Beete, Sandkasten, Laub", 180, 4, false),
        ] {
            types.push(id!(
                self.c,
                "INSERT INTO duty_types (name, description, default_minutes, capacity, shows_in_roster) VALUES (?, ?, ?, ?, ?) RETURNING id",
                name,
                description,
                minutes,
                capacity,
                in_roster
            ));
        }
        let [cleaning, helping, gardening] = types[..] else { return Err("demo data: three kinds of duties expected".into()) };

        let from = add_days(self.monday, -28);
        let series = id!(
            self.c,
            "INSERT INTO duty_series (type_id, weekday, start_time, end_time, minutes, capacity, valid_from)
             VALUES (?, 5, '15:30', '17:30', 120, 1, ?) RETURNING id",
            cleaning,
            from.to_string()
        );
        let row = duties::series(self.c, series).await?.ok_or("demo data: duty series is missing")?;
        duties::generate_slots(self.c, &row, from).await?;

        let mut slots = Vec::new();
        for (kind, day, start, end, minutes, capacity, group, note) in [
            (helping, 8, "08:00", "12:00", 240, 1, Some("Sonnen"), None),
            (helping, 10, "08:00", "12:00", 240, 1, Some("Wolken"), None),
            (gardening, 19, "10:00", "13:00", 180, 4, None, Some("Bitte Handschuhe mitbringen")),
        ] {
            let subject = self.subject("duty_slot").await?;
            slots.push(id!(
                self.c,
                "INSERT INTO duty_slots (subject_id, type_id, date, start_time, end_time, minutes, capacity, group_id, note)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
                subject,
                kind,
                self.week(day),
                start,
                end,
                minutes,
                capacity,
                group.map(|g| self.group(g)).transpose()?,
                note
            ));
        }

        // the first five cleaning duties take turns, three later ones were given to other families
        let cleaning: Vec<(i64, String)> = sqlx::query_as("SELECT id, date FROM duty_slots WHERE series_id = ? ORDER BY date")
            .bind(series)
            .fetch_all(&mut *self.c)
            .await?;
        for (i, (slot, _)) in cleaning.iter().take(5).enumerate() {
            let who = if i % 2 == 0 { ("Familie Weber", "marta@kita.local") } else { ("Familie Lindner", "vorstand@kita.local") };
            self.assign(*slot, who, true).await?;
        }
        let today = self.today.to_string();
        let coming = cleaning.iter().skip(5).filter(|s| s.1 >= today);
        for ((slot, _), who) in coming.zip([
            ("Familie Becker", "becker@kita.local"),
            ("Familie Richter", "richter@kita.local"),
            ("Familie Schäfer", "l.schaefer@kita.local"),
        ]) {
            self.assign(*slot, who, true).await?;
        }
        self.assign(slots[0], ("Familie Weber", "emil@kita.local"), false).await?;
        for who in [
            ("Familie Hoffmann", "j.hoffmann@kita.local"),
            ("Familie Yılmaz", "yilmaz@kita.local"),
            ("Familie Neumann", "s.neumann@kita.local"),
        ] {
            self.assign(slots[2], who, false).await?;
        }

        for (family, hours, note) in [
            ("Familie Hoffmann", 14, "Gartentag und zwei Putzdienste"),
            ("Familie Schneider", 6, "Kochdienst"),
            ("Familie Yılmaz", 11, "Laternen basteln, Putzdienst"),
            ("Familie Becker", 3, "Einkauf Getränke Sommerfest"),
            ("Familie Wagner", 17, "Regal im Flur gebaut"),
            ("Familie Richter", 8, "Aushilfe Betreuung"),
            ("Familie Schäfer", 5, "Wäsche"),
            ("Familie Koch", 9, "Aushilfe Betreuung, Putzdienst"),
            ("Familie Neumann", 12, "Infoabend vorbereitet"),
            ("Familie Krüger", 2, "Eingewöhnungsfest"),
        ] {
            sql!(
                self.c,
                "INSERT INTO duty_hours (family_id, date, minutes, note, created_by) VALUES (?, ?, ?, ?, ?)",
                self.family(family)?,
                self.day(-30),
                hours * 60,
                note,
                self.user("vorstand@kita.local")?
            );
        }
        Ok(())
    }

    /// Family and person for a duty: given by the board, or signed up themselves
    async fn assign(&mut self, slot: i64, (family, email): (&str, &str), by_board: bool) -> Result<()> {
        sql!(
            self.c,
            "INSERT INTO duty_assignments (slot_id, family_id, user_id, assigned_by) VALUES (?, ?, ?, ?)",
            slot,
            self.family(family)?,
            self.user(email)?,
            if by_board { Some(self.user("vorstand@kita.local")?) } else { None }
        );
        Ok(())
    }

    async fn announce(&mut self, title: &str, body: &str, days_ago: i64, important: bool) -> Result<i64> {
        let board = self.user("vorstand@kita.local")?;
        let subject = self.subject("announcement").await?;
        self.watch(subject, board, "autor").await?;
        Ok(id!(
            self.c,
            "INSERT INTO announcements (subject_id, title, body, requires_ack, pinned, allow_comments, published_at, created_by)
             VALUES (?1, ?2, ?3, ?4, ?4, ?4, ?5, ?6) RETURNING id",
            subject,
            title,
            body,
            important,
            self.days_ago(days_ago),
            board
        ))
    }

    async fn announcements(&mut self) -> Result<()> {
        let lanterns = self
            .announce(
                "Laternenumzug am Donnerstag",
                "Wir treffen uns um 17 Uhr im Kita-Garten. Bitte Laternen mitbringen, für Punsch und Brezeln ist gesorgt. \
                 Wer kann einen Kuchen beisteuern? Bitte kurz in den Kommentaren melden.",
                2,
                true,
            )
            .await?;
        let [_, (start, end, _)] = self.closures();
        let year = start.year();
        self.announce(
            &format!("Schließzeiten {year} stehen fest"),
            &format!(
                "Die Mitgliederversammlung hat die Schließzeiten beschlossen: Sommer vom {} bis {}, dazu zwei Teamtage im März und Oktober. \
                 Die Sommerschließzeit steht schon im Kalender.",
                long_day(start),
                long_day(end)
            ),
            6,
            false,
        )
        .await?;
        let evening =
            self.announce("Termin für den nächsten Infoabend", "Bitte stimmt bis Mittwoch ab, welcher Abend euch passt.", 1, false).await?;

        let users: Vec<i64> = sqlx::query_scalar("SELECT id FROM users ORDER BY id").fetch_all(&mut *self.c).await?;
        // two thirds have read it, most of them confirmed
        for (i, user) in users.iter().take((users.len() * 7).div_ceil(10)).enumerate() {
            sql!(
                self.c,
                "INSERT INTO announcement_reads (announcement_id, user_id, read_at, acknowledged_at) VALUES (?, ?, ?, ?)",
                lanterns,
                user,
                &self.now,
                (i % 4 != 3).then(|| self.now.clone())
            );
        }
        let poll = id!(self.c, "INSERT INTO polls (announcement_id, kind) VALUES (?, 'single') RETURNING id", evening);
        let mut options = Vec::new();
        for i in 0..3 {
            let day = add_days(self.monday, 15 + i);
            let label = format!("{}, {}", ["Dienstag", "Mittwoch", "Donnerstag"][i as usize], long_day(day));
            options.push(id!(self.c, "INSERT INTO poll_options (poll_id, label, position) VALUES (?, ?, ?) RETURNING id", poll, label, i));
        }
        for (i, user) in users.iter().take(11).enumerate() {
            let choice = if i % 5 == 0 { 0 } else { 1 + usize::from(i % 3 == 0) };
            sql!(self.c, "INSERT INTO poll_votes (option_id, user_id) VALUES (?, ?)", options[choice], user);
        }
        Ok(())
    }

    async fn tasks(&mut self) -> Result<()> {
        let tasks = [
            Task {
                title: "Sand im Sandkasten erneuern",
                category: "garten",
                description: Some("3 Kubikmeter Spielsand, Lieferung ist bestellt. Wir brauchen vier Leute mit Schubkarren."),
                due_in_days: Some(19),
                help_wanted: true,
                ..Task::default()
            },
            Task {
                title: "Matschhosen für die Wolken",
                category: "anschaffung",
                urgent: true,
                due_in_days: Some(10),
                group: Some("Wolken"),
                assignees: &["ben@kita.local"],
                estimated_cost: Some(240.0),
                ..Task::default()
            },
            Task {
                title: "Tür am Fahrradschuppen reparieren",
                category: "reparatur",
                in_progress: true,
                due_in_days: Some(7),
                assignees: &["m.wagner@kita.local"],
                ..Task::default()
            },
            Task {
                title: "Brandschutzbegehung vorbereiten",
                category: "organisation",
                urgent: true,
                due_in_days: Some(14),
                assignees: &["vorstand@kita.local", "anna@kita.local"],
                ..Task::default()
            },
            Task { title: "Fotos vom Sommerfest sortieren", category: "sonstiges", help_wanted: true, ..Task::default() },
            Task {
                title: "Laternen-Bastelnachmittag",
                category: "organisation",
                done_by: Some("a.yilmaz@kita.local"),
                assignees: &["a.yilmaz@kita.local"],
                ..Task::default()
            },
            Task {
                title: "Erste-Hilfe-Kasten auffüllen",
                category: "anschaffung",
                done_by: Some("clara@kita.local"),
                assignees: &["clara@kita.local"],
                ..Task::default()
            },
        ];
        let board = self.user("vorstand@kita.local")?;
        for t in tasks {
            let subject = self.subject("task").await?;
            self.watch(subject, board, "autor").await?;
            let status = match t.done_by {
                Some(_) => "erledigt",
                None if t.in_progress => "in_arbeit",
                None => "offen",
            };
            let id = id!(
                self.c,
                "INSERT INTO tasks (subject_id, title, description, category, priority, status, due_date, group_id, help_wanted, created_by,
                 completed_at, completed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
                subject,
                t.title,
                t.description,
                t.category,
                if t.urgent { "hoch" } else { "normal" },
                status,
                t.due_in_days.map(|n| self.week(n)),
                t.group.map(|g| self.group(g)).transpose()?,
                t.help_wanted,
                board,
                t.done_by.map(|_| self.now.clone()),
                t.done_by.map(|u| self.user(u)).transpose()?
            );
            for a in t.assignees {
                sql!(self.c, "INSERT INTO task_assignees (task_id, user_id, assigned_by) VALUES (?, ?, ?)", id, self.user(a)?, board);
            }
            if let Some(cost) = t.estimated_cost {
                sql!(self.c, "INSERT INTO task_purchases (task_id, estimated_cost) VALUES (?, ?)", id, cost);
            }
        }
        Ok(())
    }

    async fn page(&mut self, parent: Option<i64>, order: i64, title: &str, body: &str) -> Result<i64> {
        let board = self.user("vorstand@kita.local")?;
        let subject = self.subject("wiki_page").await?;
        let id = id!(
            self.c,
            "INSERT INTO wiki_pages (subject_id, parent_id, title, body, sort_order, created_by, updated_by, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?7) RETURNING id",
            subject,
            parent,
            title,
            body,
            order,
            board,
            &self.now
        );
        sql!(
            self.c,
            "INSERT INTO wiki_revisions (page_id, version, title, body, author_id) VALUES (?, 1, ?, ?, ?)",
            id,
            title,
            body,
            board
        );
        Ok(id)
    }

    /// What would otherwise get lost when the board changes
    async fn wiki(&mut self) -> Result<()> {
        let club = "Alles, was der Vorstand wissen muss – und was beim Wechsel an die Nächsten geht.";
        let club = self.page(None, 1, "Verein und Vorstand", club).await?;
        let checklist = "## Vor der Mitgliederversammlung\n\n- Kassenprüfung terminieren\n- Rechenschaftsbericht vorbereiten\n\n\
             ## Danach\n\n- Bankvollmachten umschreiben\n- Eintragung ins Vereinsregister (Notar)\n- Rechte in der App übertragen\n- Schlüssel übergeben";
        self.page(Some(club), 1, "Vorstandswechsel – Checkliste", checklist).await?;
        let contacts = "| Wer | Wofür |\n|---|---|\n| Jugendamt | Betriebserlaubnis, Belegung |\n\
             | Elektrobetrieb | Prüfung ortsveränderlicher Geräte |";
        self.page(Some(club), 2, "Kontakte: Jugendamt, Träger, Handwerker", contacts).await?;
        let everyday = self.page(None, 2, "Alltag in der Kita", "Wie bei uns die Dinge laufen.").await?;
        let cooking = "1. Einkaufsliste vom Vortag aus der Küche mitnehmen\n2. Um 10 Uhr in der Kita sein\n\
             3. Allergien hängen am Kühlschrank\n4. Nach dem Essen Küche aufräumen, Spülmaschine starten";
        self.page(Some(everyday), 1, "Kochdienst – so geht’s", cooking).await?;
        let settling_in = "Wir gewöhnen nach dem Berliner Modell ein. Plant zwei bis drei Wochen ein.";
        self.page(Some(everyday), 2, "Eingewöhnung", settling_in).await?;
        Ok(())
    }

    /// Applications for the next kita year. Nobody knows the links to their status pages.
    async fn applications(&mut self) -> Result<()> {
        for (first, last, birth, start, group, contact, email, status, days_ago) in [
            ("Oskar", "Brandt", "2026-05-20", "2027-08-01", "Wolken", "Pia Brandt", "pia.brandt@example.org", "hospitation", 21),
            ("Greta", "Lehmann", "2026-02-02", "2027-08-01", "Wolken", "Moritz Lehmann", "m.lehmann@example.org", "gespraech", 30),
            ("Karl", "Vogel", "2025-12-11", "2027-09-01", "Wolken", "Ines Vogel", "ines.vogel@example.org", "eingegangen", 2),
            ("Romy", "Fischer", "2024-03-03", "2027-08-01", "Sonnen", "Ali Fischer", "a.fischer@example.org", "warteliste", 60),
            ("Jakob", "Wolf", "2026-01-15", "2027-08-01", "Wolken", "Lena Wolf", "lena.wolf@example.org", "angebot", 45),
        ] {
            let subject = self.subject("application").await?;
            sql!(
                self.c,
                "INSERT INTO applications (subject_id, token_hash, status, child_first_name, child_last_name, child_birth_date, desired_start,
                 care_hours, group_wish_id, contact_name, contact_email, city, consent_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 45, ?, ?, ?, 'Musterstadt', ?, ?)",
                subject,
                hex::encode(Sha256::digest(token::random(Encoding::Hex))),
                status,
                first,
                last,
                self.moved(birth)?.to_string(),
                self.moved(start)?.to_string(),
                self.group(group)?,
                contact,
                email,
                &self.now,
                self.days_ago(days_ago)
            );
        }
        Ok(())
    }
}

/// „26. Juli“
fn long_day(d: Date) -> String {
    const MONTHS: [&str; 12] =
        ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
    format!("{}. {}", d.day(), MONTHS[d.month() as usize - 1])
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn empty() -> SqlitePool {
        db::open(":memory:", &db::Migrations::load(&db::default_migrations_dir()).unwrap()).await.unwrap()
    }

    async fn count(db: &SqlitePool, query: &'static str) -> i64 {
        sqlx::query_scalar(query).fetch_one(db).await.unwrap()
    }

    #[tokio::test]
    async fn fills_an_empty_database_once() {
        let db = empty().await;
        fill(&db, today()).await.unwrap();
        for (table, rows) in [
            ("SELECT count(*) FROM users", 21),
            ("SELECT count(*) FROM users WHERE password_hash != ''", 5),
            ("SELECT count(*) FROM children", 14),
            ("SELECT count(*) FROM families", 12),
            ("SELECT count(*) FROM child_groups", 15),
            ("SELECT count(*) FROM attendance", 9),
            ("SELECT count(*) FROM absence_reports", 5),
            ("SELECT count(*) FROM events", 5),
            ("SELECT count(*) FROM duty_assignments", 12),
            ("SELECT count(*) FROM duty_hours", 10),
            ("SELECT count(*) FROM announcements", 3),
            ("SELECT count(*) FROM poll_votes", 11),
            ("SELECT count(*) FROM tasks", 7),
            ("SELECT count(*) FROM wiki_pages", 6),
            ("SELECT count(*) FROM applications", 5),
            ("SELECT count(*) FROM leave_requests", 5),
            ("SELECT count(*) FROM pragma_foreign_key_check", 0),
        ] {
            assert_eq!(count(&db, table).await, rows, "{table}");
        }
        let hash: String =
            sqlx::query_scalar("SELECT password_hash FROM users WHERE email = 'ben@kita.local'").fetch_one(&db).await.unwrap();
        assert!(PASSWORDS.verify(DEMO_PASSWORD.into(), Some(hash)).await == Ok(true));

        let again = fill(&db, today()).await.unwrap_err();
        assert!(again.to_string().contains("already has accounts"), "{again}");
        assert_eq!(count(&db, "SELECT count(*) FROM users").await, 21);
    }

    /// The dates follow today: no part of the year may break them or leave the kita without children
    #[tokio::test]
    async fn works_all_year_round() {
        for day in [date(2027, 1, 1), date(2027, 7, 31), date(2028, 2, 29), date(2028, 8, 1), date(2028, 12, 31)] {
            let db = empty().await;
            fill(&db, day).await.unwrap_or_else(|e| panic!("{day}: {e}"));
            let here: i64 =
                sqlx::query_scalar("SELECT count(*) FROM child_groups WHERE valid_from <= ?1 AND (valid_to IS NULL OR valid_to >= ?1)")
                    .bind(day.to_string())
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert_eq!(here, 14, "{day}");
            let ahead: i64 = sqlx::query_scalar("SELECT count(*) FROM closures WHERE start_date > ?")
                .bind(day.to_string())
                .fetch_one(&db)
                .await
                .unwrap();
            assert_eq!(ahead, 2, "{day}");
        }
    }

    #[tokio::test]
    async fn refuses_in_production() {
        for (key, value) in [("KITA_ENV", "production"), ("ACME_INSTANCE_ID", "kita-sonne"), ("APP_URL", "https://sonne.example")] {
            let e =
                create(":memory:", |k| if k == "PLATFORM_PREFIX" { Some("ACME".into()) } else { (k == key).then(|| value.to_string()) })
                    .await
                    .unwrap_err();
            assert!(e.contains("not created in production"), "{key}: {e}");
        }
    }
}
