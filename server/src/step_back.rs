//! Repeats privacy deletions after a step back (ADR 25; the hosting platform's product interface, section 2 point 5).
//!
//! An operator can take the database back to an earlier moment. What was deleted about people since then is in it
//! again. The platform starts the server with `<PREFIX>_RESTORE_ID` and `<PREFIX>_RESTORE_PREVIOUS_DIR`, the
//! directory with the newer database. Before the server answers its first request, this module compares the two and
//! repeats
//!
//! - deleted rows about people ([`REPEATED`]),
//! - emptied fields, withdrawn consents and access ([`FIELDS`]),
//! - deleted files that nothing uses any more,
//!
//! and drops mails and webhooks that were already sent. Everything else comes back ([`RETURNS`]): that is what a step
//! back is for. Ids are never used twice (`AUTOINCREMENT`), so a row that only the earlier state has was deleted
//! since.
//!
//! **Undoing a step back** is a step back, too, but then the "newer" database does not descend from this one: both
//! come from the moment M of the first step. What was added between M and that step is missing there without having
//! been deleted. So each step notes what existed at its moment (`known`, only ids), and an undo only repeats
//! deletions of that.
//!
//! The progress is kept in `app_settings`, so an interrupted start goes on where it was, and a finished one does
//! nothing.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};

use crate::audit;
use crate::dates::today;
use crate::files::{self, Files};

/// Key in `app_settings`, followed by the number of the step
const MARKER: &str = "stepBack:";

pub type Outcome<T> = Result<T, String>;

pub struct StepBack {
    pub id: u64,
    pub previous_dir: PathBuf,
}

/// `None`: a normal start
pub fn from_env(env: impl Fn(&str) -> Option<String>) -> Outcome<Option<StepBack>> {
    use crate::environment::{platform_name, platform_var};
    let Some(id) = platform_var(&env, "RESTORE_ID") else { return Ok(None) };
    let name = |suffix| platform_name(&env, suffix).unwrap_or_default();
    let id = id.parse().ok().filter(|n| *n > 0).ok_or_else(|| format!("{} must be a positive integer", name("RESTORE_ID")))?;
    let previous_dir =
        platform_var(&env, "RESTORE_PREVIOUS_DIR").ok_or_else(|| format!("{} is missing", name("RESTORE_PREVIOUS_DIR")))?.into();
    Ok(Some(StepBack { id, previous_dir }))
}

/// Rows about people. One that is missing in the newer state is deleted again; what belongs to it goes by `ON DELETE
/// CASCADE`. The condition limits it to some rows of the table (`main.` is the earlier state, `newer.` the newer one).
const REPEATED: &[(&str, &str)] = &[
    ("users", ""),
    ("children", ""),
    ("families", ""),
    ("applications", ""),
    ("job_applications", ""),
    ("job_application_files", ""),
    ("pickup_persons", ""),
    ("absence_reports", ""),
    ("leave_requests", ""),
    ("child_change_requests", ""),
    ("reviews", ""),
    ("review_requests", ""),
    ("staff_onboarding_items", ""),
    ("person_profiles", ""),
    ("memberships", ""),
    // general documents come back
    ("documents", "(child_id IS NOT NULL OR person_id IS NOT NULL OR sensitive = 1)"),
    // a photo taken off a task that still exists; one that went with its task comes back with it
    ("attachments", "EXISTS (SELECT 1 FROM newer.subjects s WHERE s.id = main.attachments.subject_id)"),
    // access to other people's data
    ("user_roles", ""),
    ("child_guardians", ""),
    ("family_members", ""),
    ("family_children", ""),
    ("invitations", ""),
    ("api_tokens", ""),
    ("oauth_grants", ""),
    ("calendar_feeds", ""),
    ("push_subscriptions", ""),
    ("webhooks", ""),
];

/// Only what both states have is kept, also when undoing: at worst somebody signs in again
const BOTH_ONLY: &[&str] = &["sessions", "login_tokens", "oauth_codes"];

/// Waiting to be sent: dropped when the newer state has sent it or gave up
const QUEUES: &[(&str, &str)] = &[("mail_outbox", "sent_at IS NULL"), ("webhook_deliveries", "delivered_at IS NULL AND failed_at IS NULL")];

/// Come back as they were, with the reason. Every table is in one of these lists; a test compares them with the schema.
#[cfg(test)]
const RETURNS: &[(&str, &[&str])] = &[
    (
        "shared content, the reason for a step back",
        &[
            "announcements",
            "polls",
            "poll_options",
            "events",
            "event_groups",
            "event_tags",
            "tasks",
            "task_purchases",
            "projects",
            "wiki_pages",
            "wiki_page_files",
            "wiki_revisions",
            "folders",
            "document_versions",
            "subjects",
            "comments",
            "audiences",
            "audience_rules",
            "duty_types",
            "duty_series",
            "duty_slots",
            "job_postings",
            "planning_scenarios",
        ],
    ),
    (
        "settings and lists of the kita",
        &[
            "app_settings",
            "kita_profile",
            "groups",
            "roles",
            "holidays",
            "holiday_exclusions",
            "closures",
            "review_questions",
            "roster_weeks",
            "import_batches",
            "import_items",
            "oauth_clients",
            "push_keys",
            "job_leases",
        ],
    ),
    (
        "plans, hours and assignments: changed all the time, and gone with the person",
        &[
            "attendance",
            "child_groups",
            "staff_groups",
            "staff_planning",
            "duty_assignments",
            "duty_hours",
            "duty_obligations",
            "roster_shifts",
            "roster_template",
            "time_entries",
            "overtime_entries",
            "vacation_entitlements",
            "work_schedules",
            "task_assignees",
            "event_participants",
            "poll_votes",
            "announcement_reads",
            "subject_watchers",
            "reminders",
            "notifications",
            "notification_preferences",
            "onboarding_flags",
            "application_appointments",
            "application_events",
            "job_appointments",
            "job_application_events",
        ],
    ),
    ("handled field by field or on their own", &["child_consents", "guardian_sharing", "audit_log", "files"]),
];

#[derive(Clone, Copy, PartialEq)]
enum When {
    /// filled here, empty in the newer state
    Emptied,
    /// 1 here, 0 in the newer state
    SwitchedOff,
    /// empty or 0 here, set in the newer state (a date like `revoked_at`)
    Set,
    /// a list as JSON: entries that the newer state no longer has are taken out, the others stay
    Removed,
    /// any other value in the newer state; not when undoing, where the newer state may have the older value
    Changed,
}

use When::{Changed, Emptied, Removed, Set, SwitchedOff};

/// Fields that take the value of the newer state again: table, when, field, further fields that go with it
const FIELDS: &[(&str, When, &str, &[&str])] = &[
    ("children", Emptied, "allergies", &[]),
    ("children", Emptied, "care_notes", &[]),
    ("children", Emptied, "notes", &[]),
    ("children", Emptied, "voucher", &[]),
    ("person_profiles", Emptied, "phone", &[]),
    ("person_profiles", Emptied, "street", &[]),
    ("person_profiles", Emptied, "postal_code", &[]),
    ("person_profiles", Emptied, "city", &[]),
    ("person_profiles", Emptied, "notes", &[]),
    ("memberships", Emptied, "notes", &[]),
    ("families", Emptied, "note", &[]),
    ("staff_planning", Emptied, "note", &[]),
    ("pickup_persons", Emptied, "phone", &[]),
    ("pickup_persons", Emptied, "note", &[]),
    ("absence_reports", Emptied, "note", &[]),
    ("absence_reports", Emptied, "pickup_name", &[]),
    ("leave_requests", Emptied, "comment", &[]),
    ("leave_requests", Emptied, "decision_note", &[]),
    ("applications", Emptied, "contact_phone", &[]),
    ("applications", Emptied, "second_name", &[]),
    ("applications", Emptied, "second_email", &[]),
    ("applications", Emptied, "second_phone", &[]),
    ("applications", Emptied, "street", &[]),
    ("applications", Emptied, "postal_code", &[]),
    ("applications", Emptied, "city", &[]),
    ("applications", Emptied, "motivation", &[]),
    ("applications", Emptied, "involvement", &[]),
    ("applications", Emptied, "questions", &[]),
    ("job_applications", Emptied, "phone", &[]),
    ("job_applications", Emptied, "qualification", &[]),
    ("job_applications", Emptied, "message", &[]),
    ("job_applications", SwitchedOff, "pool_consent", &[]),
    ("reviews", Emptied, "feedback", &[]),
    ("reviews", Set, "answers_deleted_at", &[]),
    ("staff_onboarding_items", Emptied, "note", &[]),
    ("children", SwitchedOff, "integration_status", &[]),
    ("children", Removed, "staffing_flags", &[]),
    ("documents", Set, "sensitive", &[]),
    ("documents", SwitchedOff, "guardian_visible", &[]),
    ("comments", Set, "deleted_at", &[]),
    ("child_consents", SwitchedOff, "granted", &["changed_by", "changed_at"]),
    ("guardian_sharing", SwitchedOff, "shares", &["changed_at"]),
    ("guardian_sharing", Set, "blocked_at", &["blocked_by", "block_note"]),
    ("users", SwitchedOff, "active", &["deactivated_at"]),
    ("users", Changed, "password_hash", &[]),
    ("applications", Changed, "token_hash", &[]),
    ("job_applications", Changed, "token_hash", &[]),
    ("calendar_feeds", Changed, "token_hash", &[]),
    ("webhooks", SwitchedOff, "active", &[]),
    ("api_tokens", Set, "revoked_at", &[]),
    ("oauth_grants", Set, "revoked_at", &["refresh_hash", "refresh_family_hash"]),
    ("invitations", Set, "used_at", &["used_by"]),
    ("invitations", Set, "revoked_at", &[]),
    ("login_tokens", Set, "used_at", &[]),
    ("oauth_codes", Set, "used_at", &[]),
];

/// What existed at the moment of a step: keys per table, and per `table.field` those whose field was filled; for a list
/// one key per entry, see [`entry_key`]
type Known = BTreeMap<String, Vec<String>>;

/// How the newer state is related to this one
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Relation {
    /// it went on from this state
    Later,
    /// undo: both come from the moment of this step, and one of them has its note
    SinceStep(u64),
    /// neither can be shown
    Unknown,
    /// no newer state was given
    Missing,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Compare,
    Files,
    Done,
}

#[derive(Serialize, Deserialize, Debug)]
struct Progress {
    phase: Phase,
    relation: Relation,
    /// storage keys still to be deleted
    files: Vec<String>,
    /// how far the state had come, see [`moment`]
    moment: i64,
    known: Known,
}

/// The whole step; an error means the server must not start. `db_path` is the database that was taken back.
pub async fn run(db: &SqlitePool, files: &Files, db_path: &str, step: &StepBack) -> Outcome<()> {
    let sql = |e: sqlx::Error| format!("Step back {}: {e}", step.id);
    let copy = NewerCopy::path(db_path, step.id);
    let mut progress = load(&mut *db.acquire().await.map_err(sql)?, step.id).await?;
    if progress.as_ref().is_some_and(|p| p.phase == Phase::Done) {
        copy.remove()?;
        return Ok(());
    }
    if progress.as_ref().is_none_or(|p| p.phase == Phase::Compare) {
        let found = copy.make(&step.previous_dir, db_path)?;
        let mut conn = db.acquire().await.map_err(sql)?;
        if found {
            sqlx::query("ATTACH DATABASE ? AS newer").bind(copy.file()?).execute(&mut *conn).await.map_err(sql)?;
        }
        let first = async {
            let p = match progress.take() {
                Some(p) => p,
                None => note(&mut conn, step.id, found).await?,
            };
            if p.relation != Relation::Missing && !found {
                return Err(format!("Step back {}: the newer database is gone before the comparison was finished", step.id));
            }
            Ok(p)
        }
        .await;
        // The retention periods run on the pool, so the connection is given back meanwhile (a pool of one in tests)
        if found {
            sqlx::query("DETACH DATABASE newer").execute(&mut *conn).await.map_err(sql)?;
        }
        drop(conn);
        let mut p = first?;
        retention(db).await.map_err(sql)?;
        let mut conn = db.acquire().await.map_err(sql)?;
        if found {
            sqlx::query("ATTACH DATABASE ? AS newer").bind(copy.file()?).execute(&mut *conn).await.map_err(sql)?;
        }
        let repeated = repeat(&mut conn, step.id, &mut p).await;
        if found {
            sqlx::query("DETACH DATABASE newer").execute(&mut *conn).await.map_err(sql)?;
        }
        repeated?;
        progress = Some(p);
    }
    copy.remove()?;
    let mut p = progress.expect("set above");
    for key in &p.files {
        // also when the storage has no such file: the platform may be about to bring it back
        files.store.delete(key).await.map_err(|e| format!("Step back {}: a file could not be deleted: {e}", step.id))?;
    }
    p.phase = Phase::Done;
    let deleted = std::mem::take(&mut p.files).len();
    save(&mut *db.acquire().await.map_err(sql)?, step.id, &p).await.map_err(sql)?;
    match p.relation {
        Relation::Missing => {
            tracing::warn!(
                step = step.id,
                "Step back: no newer database was given, so nothing could be compared and no deletion was repeated"
            );
        }
        // the error is in the log already
        Relation::Unknown => {}
        Relation::Later | Relation::SinceStep(_) => {
            tracing::info!(step = step.id, files = deleted, relation = ?p.relation, "Step back: privacy deletions repeated");
        }
    }
    Ok(())
}

/// Number for a step that no hosting platform counts: one above all that either state has been through, so it is neither
/// taken for one that is done nor for one the states have in common.
pub async fn next_id(db: &SqlitePool, previous: &Path, db_path: &str) -> Outcome<u64> {
    let copy = NewerCopy::path(db_path, 0);
    if !copy.make(previous, db_path)? {
        return Err(format!("{} does not exist", previous.display()));
    }
    let read = async {
        let mut c = db.acquire().await?;
        sqlx::query("ATTACH DATABASE ? AS newer").bind(copy.file().map_err(sqlx::Error::Protocol)?).execute(&mut *c).await?;
        let keys = sqlx::query_scalar::<_, String>(
            "SELECT key FROM main.app_settings WHERE key LIKE 'stepBack:%' UNION SELECT key FROM newer.app_settings WHERE key LIKE 'stepBack:%'",
        )
        .fetch_all(&mut *c)
        .await;
        sqlx::query("DETACH DATABASE newer").execute(&mut *c).await?;
        keys
    }
    .await;
    copy.remove()?;
    let keys = read.map_err(|e| format!("Steps back so far: {e}"))?;
    Ok(keys.iter().filter_map(|k| k.strip_prefix(MARKER)?.parse::<u64>().ok()).max().unwrap_or(0) + 1)
}

/// Were the two states compared, or could it not be shown how they are related (then nothing was deleted)?
pub async fn was_compared(db: &SqlitePool, id: u64) -> Outcome<bool> {
    let progress = load(&mut *db.acquire().await.map_err(|e| e.to_string())?, id).await?;
    Ok(progress.is_some_and(|p| p.phase == Phase::Done && matches!(p.relation, Relation::Later | Relation::SinceStep(_))))
}

/// The newer database is input only, and reading one in WAL mode writes beside it. So it is copied next to our own
/// database, with its `-wal` file, and removed at the end.
struct NewerCopy {
    dir: PathBuf,
    name: std::ffi::OsString,
}

impl NewerCopy {
    fn path(db_path: &str, id: u64) -> Self {
        let db = Path::new(db_path);
        let dir = db.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        Self { dir: dir.join(format!(".step-back-{id}")), name: db.file_name().unwrap_or_default().into() }
    }

    fn file(&self) -> Outcome<String> {
        self.dir.join(&self.name).into_os_string().into_string().map_err(|_| "DATABASE_PATH is not valid UTF-8".into())
    }

    fn remove(&self) -> Outcome<()> {
        match std::fs::remove_dir_all(&self.dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", self.dir.display())),
            _ => Ok(()),
        }
    }

    /// `false`: there is no newer state
    fn make(&self, previous: &Path, db_path: &str) -> Outcome<bool> {
        self.remove()?;
        if !previous.exists() {
            return Ok(false);
        }
        let from = previous.join(&self.name);
        if !from.exists() {
            return Err(format!("{} has no {}", previous.display(), Path::new(db_path).display()));
        }
        let io = |e: std::io::Error| format!("Copy of the newer database: {e}");
        std::fs::create_dir_all(&self.dir).map_err(io)?;
        std::fs::copy(&from, self.dir.join(&self.name)).map_err(io)?;
        let mut wal = self.name.clone();
        wal.push("-wal");
        if previous.join(&wal).exists() {
            std::fs::copy(previous.join(&wal), self.dir.join(&wal)).map_err(io)?;
        }
        Ok(true)
    }
}

async fn load(c: &mut SqliteConnection, id: u64) -> Outcome<Option<Progress>> {
    let value: Option<String> = sqlx::query_scalar("SELECT value FROM app_settings WHERE key = ?")
        .bind(format!("{MARKER}{id}"))
        .fetch_optional(c)
        .await
        .map_err(|e| e.to_string())?;
    value.map(|v| serde_json::from_str(&v).map_err(|e| format!("Progress of step back {id}: {e}"))).transpose()
}

async fn save(c: &mut SqliteConnection, id: u64, p: &Progress) -> Result<(), sqlx::Error> {
    let value = serde_json::to_string(p).map_err(|e| sqlx::Error::Encode(e.into()))?;
    sqlx::query("INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
        .bind(format!("{MARKER}{id}"))
        .bind(value)
        .execute(c)
        .await?;
    Ok(())
}

/// First thing after a step: how the states are related, and what exists now, before anything changes
async fn note(c: &mut SqliteConnection, id: u64, found: bool) -> Outcome<Progress> {
    let sql = |e: sqlx::Error| format!("Step back {id}: {e}");
    let relation = if found { relation(c).await.map_err(sql)? } else { Relation::Missing };
    let (moment, known) = (moment(c).await.map_err(sql)?, known(c).await.map_err(sql)?);
    let p = Progress { phase: Phase::Compare, relation, files: vec![], moment, known };
    save(c, id, &p).await.map_err(sql)?;
    Ok(p)
}

/// How far a state has come: rows ever added to it. Only grows, so it orders the states of one line.
async fn moment(c: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("SELECT coalesce(sum(seq), 0) FROM main.sqlite_sequence").fetch_one(c).await
}

async fn relation(c: &mut SqliteConnection) -> Result<Relation, sqlx::Error> {
    // Steps only one of the two went through. They parted at the earliest of these moments, so its note says what both
    // had. If this state is from before that moment, the newer one still descends from it.
    let steps: Vec<(String, String)> = sqlx::query_as(
        "SELECT key, value FROM (SELECT key, value FROM newer.app_settings UNION ALL SELECT key, value FROM main.app_settings)
         WHERE key LIKE 'stepBack:%' GROUP BY key HAVING count(*) = 1",
    )
    .fetch_all(&mut *c)
    .await?;
    let mut parted: Option<(i64, u64)> = None;
    for (key, value) in steps {
        let p: Progress = serde_json::from_str(&value).map_err(|e| sqlx::Error::Decode(e.into()))?;
        if let Some(id) = key.strip_prefix(MARKER).and_then(|id| id.parse().ok()) {
            parted = Some(parted.map_or((p.moment, id), |x| x.min((p.moment, id))));
        }
    }
    if let Some((moment, id)) = parted {
        return Ok(if self::moment(c).await? <= moment { Relation::Later } else { Relation::SinceStep(id) });
    }
    // The log is only ever added to, so a later state has our last entry, too
    let later: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS (SELECT 1 FROM main.audit_log) OR EXISTS (
           SELECT 1 FROM newer.audit_log n JOIN (SELECT id, at, action FROM main.audit_log ORDER BY id DESC LIMIT 1) m
           ON n.id = m.id AND n.at = m.at AND n.action = m.action)",
    )
    .fetch_one(c)
    .await?;
    Ok(if later { Relation::Later } else { Relation::Unknown })
}

/// Names of the primary key, from the schema of this state
async fn key_columns(c: &mut SqliteConnection, table: &str) -> Result<Vec<String>, sqlx::Error> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").bind(table).fetch_all(c).await
}

/// The primary key as text, the same for every table
fn key_of(schema: &str, table: &str, keys: &[String]) -> String {
    format!("json_array({})", keys.iter().map(|k| format!("{schema}.{table}.{k}")).collect::<Vec<_>>().join(", "))
}

fn same_row(table: &str, keys: &[String]) -> String {
    keys.iter().map(|k| format!("newer.{table}.{k} = main.{table}.{k}")).collect::<Vec<_>>().join(" AND ")
}

/// The entries of a list as JSON, as a table; what can't be read counts as empty
fn entries(schema: &str, table: &str, field: &str) -> String {
    format!("json_each(iif(json_valid({schema}.{table}.{field}), {schema}.{table}.{field}, '[]'))")
}

/// The primary key followed by the `entry` of a list
fn entry_key(table: &str, keys: &[String]) -> String {
    format!("json_insert({}, '$[#]', entry.value)", key_of("main", table, keys))
}

fn filled(schema: &str, table: &str, when: When, field: &str) -> String {
    match when {
        SwitchedOff => format!("{schema}.{table}.{field} = 1"),
        // a date, or a switch that is on
        Set => format!("coalesce({schema}.{table}.{field}, 0) NOT IN (0, '')"),
        _ => format!("coalesce({schema}.{table}.{field}, '') != ''"),
    }
}

async fn known(c: &mut SqliteConnection) -> Result<Known, sqlx::Error> {
    let mut out = Known::new();
    let mut tables: Vec<(&str, &str)> = REPEATED.iter().map(|(t, _)| (*t, "1")).chain(QUEUES.iter().copied()).collect();
    tables.push(("files", "1"));
    for (table, ..) in FIELDS {
        if !tables.iter().any(|(t, _)| t == table) && !BOTH_ONLY.contains(table) {
            tables.push((table, "1"));
        }
    }
    for (table, condition) in tables {
        let key = key_of("main", table, &key_columns(c, table).await?);
        let rows =
            sqlx::query_scalar(AssertSqlSafe(format!("SELECT {key} FROM main.{table} WHERE {condition}"))).fetch_all(&mut *c).await?;
        out.insert(table.into(), rows);
    }
    for (table, when, field, _) in FIELDS.iter().filter(|f| f.1 != Changed && !BOTH_ONLY.contains(&f.0)) {
        let keys = key_columns(c, table).await?;
        let sql = if *when == Removed {
            format!("SELECT {} FROM main.{table}, {} entry", entry_key(table, &keys), entries("main", table, field))
        } else {
            format!("SELECT {} FROM main.{table} WHERE {}", key_of("main", table, &keys), filled("main", table, *when, field))
        };
        out.insert(format!("{table}.{field}"), sqlx::query_scalar(AssertSqlSafe(sql)).fetch_all(&mut *c).await?);
    }
    Ok(out)
}

/// Deletes what is due by its retention period, as the daily jobs do. Before the comparison: expired sick notes also
/// correct the overtime account.
async fn retention(db: &SqlitePool) -> Result<(), sqlx::Error> {
    let now = today();
    crate::families::apply_health_retention(db, now).await?;
    crate::attendance::apply_retention(db, now).await?;
    crate::work_time::apply_sick_retention(db, now).await?;
    crate::documents::apply_retention(db, now).await?;
    crate::reviews::apply_retention(db, now).await?;
    crate::hiring::apply_retention(db, now).await?;
    crate::admissions::apply_retention(db, now).await?;
    Ok(())
}

/// Everything in the database, in one transaction together with the progress
async fn repeat(c: &mut SqliteConnection, id: u64, p: &mut Progress) -> Outcome<()> {
    let sql = |e: sqlx::Error| format!("Step back {id}: {e}");
    // An undo only looks at what the newer state had at the moment both come from
    let limit: Option<Known> = match p.relation {
        Relation::SinceStep(first) => {
            let value: String = sqlx::query_scalar(
                "SELECT value FROM newer.app_settings WHERE key = ?1 UNION ALL SELECT value FROM main.app_settings WHERE key = ?1 LIMIT 1",
            )
            .bind(format!("{MARKER}{first}"))
            .fetch_one(&mut *c)
            .await
            .map_err(sql)?;
            let step: Progress = serde_json::from_str(&value).map_err(|e| format!("Progress of step back {first}: {e}"))?;
            Some(step.known)
        }
        _ => None,
    };
    let mut tx = sqlx::Connection::begin_with(c, "BEGIN IMMEDIATE").await.map_err(sql)?;
    let mut summary = String::from("Kita auf einen früheren Stand zurückgesetzt. ");
    match p.relation {
        Relation::Missing => summary += "Es gab keinen neueren Stand zum Abgleichen.",
        Relation::Unknown => {
            both_only(&mut tx).await.map_err(sql)?;
            tracing::error!(step = id, "Step back: the newer state does not descend from this one, deletions are not repeated");
            summary += "Der neuere Stand ließ sich nicht zuordnen: Seither gelöschte Angaben zu Personen bitte von Hand erneut löschen.";
        }
        Relation::Later | Relation::SinceStep(_) => {
            let (rows, fields, files) = compare(&mut tx, limit.as_ref()).await.map_err(sql)?;
            summary +=
                &format!("Seither Gelöschtes zu Personen erneut gelöscht: {rows} Einträge, {fields} Angaben, {} Dateien.", files.len());
            p.files = files;
        }
    }
    p.phase = Phase::Files;
    save(&mut tx, id, p).await.map_err(sql)?;
    audit::write(&mut *tx, None, "system.step_back", "system", Some(id.to_string()), &summary).await.map_err(sql)?;
    tx.commit().await.map_err(sql)
}

/// Notifications come back as they were, also those about somebody who is deleted again: their text names the person.
/// Where a link starts like this and its row is gone, the notification goes too.
const NOTIFIED_ABOUT: &[(&str, &str)] = &[
    ("/akquise?bewerbung=", "applications"),
    ("/personal/bewerbungen?bewerbung=", "job_applications"),
    ("/kinder/", "children"),
    ("/familien?familie=", "families"),
];

async fn orphaned_notifications(c: &mut SqliteConnection) -> Result<u64, sqlx::Error> {
    let mut n = 0;
    for (prefix, table) in NOTIFIED_ABOUT {
        n += sqlx::query(AssertSqlSafe(format!(
            "DELETE FROM main.notifications WHERE substr(link, 1, length(?1)) = ?1
             AND CAST(substr(link, length(?1) + 1) AS INTEGER) NOT IN (SELECT id FROM main.{table})"
        )))
        .bind(prefix)
        .execute(&mut *c)
        .await?
        .rows_affected();
    }
    Ok(n)
}

/// Rows, fields and the storage keys of files
async fn compare(c: &mut SqliteConnection, limit: Option<&Known>) -> Result<(u64, u64, Vec<String>), sqlx::Error> {
    let used_before: Vec<i64> = sqlx::query_scalar(AssertSqlSafe(files::uses("main"))).fetch_all(&mut *c).await?;
    let (mut rows, mut fields) = (0, 0);
    let known = |name: &str| limit.map(|k| serde_json::Value::from(k.get(name).cloned().unwrap_or_default()).to_string());
    for (table, condition) in REPEATED {
        if !comparable(c, table, &[]).await? {
            continue;
        }
        let keys = key_columns(c, table).await?;
        let filter = if condition.is_empty() { String::new() } else { format!(" AND {condition}") };
        let gone = format!(
            "NOT EXISTS (SELECT 1 FROM newer.{table} WHERE {}) AND (?1 IS NULL OR {} IN (SELECT value FROM json_each(?1))){filter}",
            same_row(table, &keys),
            key_of("main", table, &keys),
        );
        if *table == "users" {
            let ids: Vec<i64> = sqlx::query_scalar(AssertSqlSafe(format!("SELECT id FROM main.users WHERE {gone}")))
                .bind(known(table))
                .fetch_all(&mut *c)
                .await?;
            crate::users::delete_users(c, &ids).await?;
            rows += ids.len() as u64;
            continue;
        }
        rows += sqlx::query(AssertSqlSafe(format!("DELETE FROM main.{table} WHERE {gone}")))
            .bind(known(table))
            .execute(&mut *c)
            .await?
            .rows_affected();
    }
    rows += orphaned_notifications(c).await?;
    both_only(c).await?;
    for (table, when, field, more) in FIELDS {
        if (*when == Changed && limit.is_some()) || !comparable(c, table, &[&[*field], *more].concat()).await? {
            continue;
        }
        let keys = key_columns(c, table).await?;
        if *when == Removed {
            let (here, there) = (entries("main", table, field), entries("newer", table, field));
            let gone = format!(
                "(entry.value NOT IN (SELECT value FROM {there})
                  AND (?1 IS NULL OR {} IN (SELECT value FROM json_each(?1))))",
                entry_key(table, &keys),
            );
            let statement = format!(
                "UPDATE main.{table} SET {field} = (SELECT json_group_array(entry.value) FROM {here} entry WHERE NOT {gone})
                 FROM newer.{table} WHERE {} AND EXISTS (SELECT 1 FROM {here} entry WHERE {gone})",
                same_row(table, &keys),
            );
            fields +=
                sqlx::query(AssertSqlSafe(statement)).bind(known(&format!("{table}.{field}"))).execute(&mut *c).await?.rows_affected();
            continue;
        }
        let (here, there) = (filled("main", table, *when, field), filled("newer", table, *when, field));
        let changed = match when {
            Emptied | SwitchedOff => format!("{here} AND NOT ({there})"),
            Set => format!("NOT ({here}) AND {there}"),
            Removed => unreachable!("handled above"),
            Changed => format!("main.{table}.{field} IS NOT newer.{table}.{field}"),
        };
        // Undoing: the field was filled at the common moment, or for a date, it wasn't set yet
        let key = key_of("main", table, &keys);
        let since = if *when == Set { "NOT IN" } else { "IN" };
        let set = [&[*field], *more].concat().iter().map(|f| format!("{f} = newer.{table}.{f}")).collect::<Vec<_>>().join(", ");
        let statement = format!(
            "UPDATE main.{table} SET {set} FROM newer.{table} WHERE {} AND {changed}
             AND (?1 IS NULL OR ({key} IN (SELECT value FROM json_each(?1)) AND {key} {since} (SELECT value FROM json_each(?2))))",
            same_row(table, &keys),
        );
        let both = BOTH_ONLY.contains(table);
        fields += sqlx::query(AssertSqlSafe(statement))
            .bind(if both { None } else { known(table) })
            .bind(known(&format!("{table}.{field}")))
            .execute(&mut *c)
            .await?
            .rows_affected();
    }
    for (table, waiting) in QUEUES {
        if !comparable(c, table, &[]).await? {
            continue;
        }
        let keys = key_columns(c, table).await?;
        let statement = format!(
            "DELETE FROM main.{table} WHERE {waiting} AND NOT EXISTS (SELECT 1 FROM newer.{table} WHERE {} AND {waiting})
             AND (?1 IS NULL OR {} IN (SELECT value FROM json_each(?1)))",
            same_row(table, &keys),
            key_of("main", table, &keys),
        );
        sqlx::query(AssertSqlSafe(statement)).bind(known(table)).execute(&mut *c).await?;
    }
    // Entries of the log are only ever changed to take out what was deleted (sick notes)
    sqlx::query(
        "UPDATE main.audit_log SET summary = n.summary, changes = n.changes FROM newer.audit_log n
         WHERE n.id = main.audit_log.id AND n.at = main.audit_log.at AND n.action = main.audit_log.action
           AND (n.summary IS NOT main.audit_log.summary OR n.changes IS NOT main.audit_log.changes)",
    )
    .execute(&mut *c)
    .await?;
    let readable = encrypted_since(c, known("files")).await?;
    // Files: unused in both states, and either gone since or unused through what was just deleted
    let statement = format!(
        "SELECT id, storage_key FROM main.files f WHERE id NOT IN ({}) AND id NOT IN ({})
         AND ((NOT EXISTS (SELECT 1 FROM newer.files n WHERE n.id = f.id) AND (?1 IS NULL OR json_array(id) IN (SELECT value FROM json_each(?1))))
              OR id IN (SELECT value FROM json_each(?2)))",
        files::uses("main"),
        files::uses("newer"),
    );
    let gone: Vec<(i64, String)> = sqlx::query_as(AssertSqlSafe(statement))
        .bind(known("files"))
        .bind(serde_json::json!(used_before).to_string())
        .fetch_all(&mut *c)
        .await?;
    let (ids, mut storage_keys): (Vec<i64>, Vec<String>) = gone.into_iter().unzip();
    storage_keys.extend(readable);
    sqlx::query("DELETE FROM main.files WHERE id IN (SELECT value FROM json_each(?))")
        .bind(serde_json::json!(ids).to_string())
        .execute(&mut *c)
        .await?;
    Ok((rows, fields, storage_keys))
}

/// Files that became confidential since: this state knows only the readable object, which was deleted then. Takes over the
/// encrypted one and returns the readable ones, to be deleted again. Also notes a storage key changed since.
async fn encrypted_since(c: &mut SqliteConnection, known: Option<String>) -> Result<Vec<String>, sqlx::Error> {
    if !comparable(c, "files", &["storage_key", "encrypted", "sha256", "size", "extracted_text", "sse_key_id"]).await? {
        return Ok(vec![]);
    }
    let same = "n.id = main.files.id AND (?1 IS NULL OR json_array(main.files.id) IN (SELECT value FROM json_each(?1)))";
    let readable: Vec<String> = sqlx::query_scalar(AssertSqlSafe(format!(
        "SELECT main.files.storage_key FROM main.files JOIN newer.files n ON {same}
         WHERE main.files.encrypted = 0 AND n.encrypted = 1 AND n.storage_key != main.files.storage_key"
    )))
    .bind(&known)
    .fetch_all(&mut *c)
    .await?;
    let statement = format!(
        "UPDATE main.files SET storage_key = n.storage_key, encrypted = n.encrypted, sha256 = n.sha256, size = n.size,
           extracted_text = n.extracted_text, sse_key_id = n.sse_key_id
         FROM newer.files n WHERE {same} AND ((main.files.encrypted = 0 AND n.encrypted = 1)
           OR (n.storage_key = main.files.storage_key AND n.sse_key_id IS NOT main.files.sse_key_id))"
    );
    sqlx::query(AssertSqlSafe(statement)).bind(&known).execute(c).await?;
    Ok(readable)
}

async fn both_only(c: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    for table in BOTH_ONLY {
        if comparable(c, table, &[]).await? {
            let same = same_row(table, &key_columns(c, table).await?);
            let statement = format!("DELETE FROM main.{table} WHERE NOT EXISTS (SELECT 1 FROM newer.{table} WHERE {same})");
            sqlx::query(AssertSqlSafe(statement)).execute(&mut *c).await?;
        }
    }
    Ok(())
}

/// The newer state may come from another version. What it doesn't have can't be compared: skipped with a warning, never
/// taken for deleted.
async fn comparable(c: &mut SqliteConnection, table: &str, fields: &[&str]) -> Result<bool, sqlx::Error> {
    let mut needed = key_columns(c, table).await?;
    needed.extend(fields.iter().map(ToString::to_string));
    let there: Vec<String> = sqlx::query_scalar("SELECT name FROM pragma_table_info(?, 'newer')").bind(table).fetch_all(c).await?;
    let ok = needed.iter().all(|f| there.contains(f));
    if !ok {
        tracing::warn!(table, ?fields, "Step back: the newer state has no such table or field, not compared");
    }
    Ok(ok)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use fundament_files::store::KeyHint;

    use super::*;
    use crate::db;

    /// A folder like the volume of an instance; removed at the end
    struct Volume(PathBuf);

    impl Drop for Volume {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    impl Volume {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kita-step-back-{name}-{}", std::process::id()));
            std::fs::remove_dir_all(&dir).ok();
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn db(&self) -> String {
            self.0.join("kita.db").to_str().unwrap().into()
        }

        async fn open(&self) -> SqlitePool {
            db::open(&self.db(), &db::Migrations::load(&db::default_migrations_dir()).unwrap()).await.unwrap()
        }

        /// What a restore of the volume would bring back: the state now
        async fn moment(&self, db: &SqlitePool, name: &str) -> PathBuf {
            let to = self.0.join(name);
            sqlx::query("VACUUM INTO ?").bind(to.to_str().unwrap()).execute(db).await.unwrap();
            to
        }

        /// As the platform's agent does it: the newer database is set aside with its `-wal`, the earlier one takes its place
        async fn step_back(&self, db: SqlitePool, id: u64, to: &Path) -> (SqlitePool, StepBack) {
            let previous_dir = self.0.join(format!("before-{id}"));
            std::fs::create_dir_all(&previous_dir).unwrap();
            // while it is open, so that the last changes are only in the `-wal`
            for f in ["kita.db", "kita.db-wal"] {
                std::fs::copy(self.0.join(f), previous_dir.join(f)).unwrap();
            }
            db.close().await;
            for f in ["kita.db-wal", "kita.db-shm"] {
                std::fs::remove_file(self.0.join(f)).ok();
            }
            std::fs::copy(to, self.db()).unwrap();
            (self.open().await, StepBack { id, previous_dir })
        }

        async fn run(&self, db: &SqlitePool, files: &Files, step: &StepBack) -> Outcome<()> {
            run(db, files, &self.db(), step).await
        }
    }

    async fn sql(db: &SqlitePool, statements: &str) {
        sqlx::raw_sql(AssertSqlSafe(statements.to_string())).execute(db).await.unwrap_or_else(|e| panic!("{statements}: {e}"));
    }

    /// One value as text
    async fn one(db: &SqlitePool, query: &str) -> String {
        let q = format!("SELECT coalesce(CAST(({query}) AS TEXT), 'NULL')");
        sqlx::query_scalar(AssertSqlSafe(q)).fetch_one(db).await.unwrap_or_else(|e| panic!("{query}: {e}"))
    }

    async fn list(db: &SqlitePool, table: &str) -> String {
        one(db, &format!("SELECT group_concat(id, ',') FROM (SELECT id FROM {table} ORDER BY id)")).await
    }

    async fn stored(files: &Files, key: &str) -> bool {
        files.store.get(key, KeyHint::from_column(None)).await.is_ok()
    }

    /// A small kita: 4 people, 3 children, documents and files 1–6, a task with an attachment, mails
    async fn kita(v: &Volume) -> (SqlitePool, Files) {
        let (db, files) = (v.open().await, Files::for_tests());
        for n in 1..=6 {
            files.store.put(&format!("f{n}"), format!("file {n}")).await.unwrap();
        }
        sql(
            &db,
            "INSERT INTO users (id, email, name, password_hash) VALUES (1,'a@x.invalid','A','old'),(2,'b@x.invalid','B','h'),(3,'c@x.invalid','C','h'),(4,'d@x.invalid','D','h');
             INSERT INTO user_roles VALUES (1,'vorstand'),(2,'vorstand'),(3,'erziehungsberechtigt');
             INSERT INTO children (id, first_name, last_name, allergies, care_notes) VALUES (1,'K1','X','Nuss','Spray'),(2,'K2','X',NULL,NULL),(3,'K3','X','Milch',NULL);
             INSERT INTO child_guardians (child_id, user_id, relation) VALUES (1,3,'mutter'),(2,3,'mutter'),(3,4,'vater');
             INSERT INTO child_consents VALUES (3,'fotos_extern',1,4,'2026-01-01');
             INSERT INTO files (id, storage_key, name, content_type, size, sha256) VALUES (1,'f1','a','text/plain',6,'x'),(2,'f2','b','text/plain',6,'x'),(3,'f3','c','text/plain',6,'x'),(4,'f4','d','text/plain',6,'x'),(5,'f5','e','text/plain',6,'x'),(6,'f6','f','text/plain',6,'x');
             INSERT INTO documents (id, title, child_id) VALUES (1,'about child 2',2),(2,'general',NULL),(3,'about child 1',1),(4,'becomes confidential',1);
             INSERT INTO document_versions (document_id, version, file_id) VALUES (1,1,1),(2,1,2),(3,1,3),(4,1,6);
             INSERT INTO subjects (id, type) VALUES (1,'task'),(2,'task');
             INSERT INTO tasks (id, subject_id, title) VALUES (1,1,'stays'),(2,2,'deleted by mistake');
             INSERT INTO attachments (id, subject_id, file_id) VALUES (1,1,4),(2,2,5);
             INSERT INTO comments (id, subject_id, author_id, body) VALUES (1,1,3,'text');
             INSERT INTO sessions VALUES ('s1',1,9999999999),('s3',3,9999999999);
             INSERT INTO mail_outbox (id, to_address, subject, body, next_attempt_at) VALUES (1,'b@x.invalid','s','b','2026-01-01'),(2,'a@x.invalid','s','b','2026-01-01');
             INSERT INTO audit_log (at, action, entity_type, summary) VALUES ('2026-01-01','a','b','before');
             UPDATE children SET staffing_flags = '[\"integration_high\"]' WHERE id = 1;
             UPDATE children SET staffing_flags = '[\"integration_high\",\"berlinpass\",\"language_voucher\"]' WHERE id = 3;
             INSERT INTO notifications (id, user_id, category, kind, title, link) VALUES (1,1,'c','k','about K2','/kinder/2'),(2,1,'c','k','about K1','/kinder/1?tab=x'),(3,1,'c','k','elsewhere','/aufgaben');",
        )
        .await;
        (db, files)
    }

    /// What happens after the moment: deletions for privacy and by mistake, withdrawn access, new entries
    async fn afterwards(db: &SqlitePool, files: &Files) {
        sql(
            db,
            "DELETE FROM users WHERE id = 2;
             DELETE FROM children WHERE id = 2;
             DELETE FROM documents WHERE id = 3;
             DELETE FROM documents WHERE id = 2;
             DELETE FROM tasks WHERE id = 2;
             DELETE FROM attachments WHERE id = 1;
             DELETE FROM files WHERE id IN (1, 4, 5);
             DELETE FROM child_guardians WHERE child_id = 1;
             DELETE FROM sessions WHERE id = 's3';
             UPDATE children SET allergies = NULL, staffing_flags = '[]' WHERE id = 1;
             UPDATE children SET staffing_flags = '[\"language_voucher\",\"new\",\"integration_high\"]' WHERE id = 3;
             DELETE FROM notifications WHERE id = 1;
             UPDATE child_consents SET granted = 0, changed_at = '2026-02-02';
             UPDATE users SET active = 0, deactivated_at = '2026-02-02' WHERE id = 4;
             UPDATE users SET password_hash = 'new' WHERE id = 1;
             UPDATE comments SET deleted_at = '2026-02-02';
             UPDATE documents SET sensitive = 1 WHERE id = 4;
             UPDATE files SET encrypted = 1, storage_key = 'secret6' WHERE id = 6;
             UPDATE mail_outbox SET sent_at = '2026-02-02', body = '' WHERE id = 1;
             INSERT INTO children (first_name, last_name, allergies) VALUES ('K4','new','Ei');
             INSERT INTO audit_log (at, action, entity_type, summary) VALUES ('2026-02-02','c','d','after');",
        )
        .await;
        files.store.put("secret6", "encrypted").await.unwrap();
        for key in ["f1", "f4", "f5", "f6"] {
            files.store.delete(key).await.unwrap();
        }
    }

    /// The platform brings deleted objects back soon after the start, except those the app deletes from then on. Here
    /// they are back before, and must be gone afterwards.
    async fn objects_return(files: &Files) {
        for n in 1..=6 {
            files.store.put(&format!("f{n}"), "back").await.unwrap();
        }
    }

    async fn repeated(db: &SqlitePool, files: &Files) {
        assert_eq!(list(db, "users").await, "1,3,4");
        assert_eq!(list(db, "children").await, "1,3");
        assert_eq!(list(db, "documents").await, "2,4", "about people: gone; the general one is back");
        assert_eq!(list(db, "tasks").await, "1,2", "deleted by mistake: back");
        assert_eq!(list(db, "attachments").await, "2", "taken off a task: gone; deleted with its task: back");
        assert_eq!(list(db, "files").await, "2,5,6");
        assert_eq!(one(db, "SELECT count(*) FROM child_guardians WHERE child_id = 1").await, "0");
        assert_eq!(one(db, "SELECT group_concat(id) FROM sessions").await, "s1");
        assert_eq!(one(db, "SELECT allergies FROM children WHERE id = 1").await, "NULL");
        assert_eq!(one(db, "SELECT care_notes FROM children WHERE id = 1").await, "Spray");
        assert_eq!(one(db, "SELECT staffing_flags FROM children WHERE id = 1").await, "[]");
        assert_eq!(
            one(db, "SELECT staffing_flags FROM children WHERE id = 3").await,
            r#"["integration_high","language_voucher"]"#,
            "one of several removed: gone; added since: not taken over"
        );
        assert_eq!(list(db, "notifications").await, "2,3", "about a child that is gone again: gone");
        assert_eq!(one(db, "SELECT allergies FROM children WHERE id = 3").await, "Milch");
        assert_eq!(one(db, "SELECT granted || changed_at FROM child_consents").await, "02026-02-02");
        assert_eq!(one(db, "SELECT active || deactivated_at FROM users WHERE id = 4").await, "02026-02-02");
        assert_eq!(one(db, "SELECT password_hash FROM users WHERE id = 1").await, "new");
        assert_eq!(one(db, "SELECT deleted_at FROM comments").await, "2026-02-02");
        assert_eq!(one(db, "SELECT sensitive FROM documents WHERE id = 4").await, "1");
        assert_eq!(one(db, "SELECT encrypted || storage_key FROM files WHERE id = 6").await, "1secret6");
        assert_eq!(list(db, "mail_outbox").await, "2", "already sent: not again");
        assert_eq!(one(db, "SELECT count(*) FROM audit_log WHERE action = 'system.step_back'").await, "1");
        assert_eq!(one(db, "SELECT count(*) FROM pragma_foreign_key_check").await, "0");
        let mut there = vec![];
        for key in ["f1", "f2", "f3", "f4", "f5", "f6", "secret6"] {
            if stored(files, key).await {
                there.push(key);
            }
        }
        assert_eq!(there, ["f2", "f5", "secret6"]);
    }

    fn no_copy_left(v: &Volume) {
        let left = std::fs::read_dir(&v.0)
            .unwrap()
            .filter(|f| f.as_ref().unwrap().file_name().to_string_lossy().starts_with(".step-back"))
            .count();
        assert_eq!(left, 0);
    }

    #[tokio::test]
    async fn deletions_are_repeated_and_the_rest_comes_back() {
        let v = Volume::new("repeat");
        let (db, files) = kita(&v).await;
        let moment = v.moment(&db, "m").await;
        afterwards(&db, &files).await;
        let (db, step) = v.step_back(db, 7, &moment).await;
        objects_return(&files).await;
        assert_eq!(list(&db, "children").await, "1,2,3", "without the module they are back");
        let input = std::fs::read(step.previous_dir.join("kita.db")).unwrap();
        v.run(&db, &files, &step).await.unwrap();
        repeated(&db, &files).await;
        no_copy_left(&v);
        assert_eq!(std::fs::read(step.previous_dir.join("kita.db")).unwrap(), input, "input only");
        assert_eq!(std::fs::read_dir(&step.previous_dir).unwrap().count(), 2);

        // once per number: what comes later is not touched, and the directory may be gone
        sql(&db, "INSERT INTO children (first_name, last_name) VALUES ('K5','later')").await;
        v.run(&db, &files, &step).await.unwrap();
        std::fs::remove_dir_all(&step.previous_dir).unwrap();
        v.run(&db, &files, &step).await.unwrap();
        assert_eq!(one(&db, "SELECT count(*) FROM children").await, "3");
        assert_eq!(one(&db, "SELECT count(*) FROM audit_log WHERE action = 'system.step_back'").await, "1");
    }

    #[tokio::test]
    async fn an_interrupted_start_goes_on() {
        // stopped after the note, before anything was compared
        let v = Volume::new("interrupted");
        let (db, files) = kita(&v).await;
        let moment = v.moment(&db, "m").await;
        afterwards(&db, &files).await;
        let (db, step) = v.step_back(db, 7, &moment).await;
        objects_return(&files).await;
        let copy = NewerCopy::path(&v.db(), 7);
        assert!(copy.make(&step.previous_dir, &v.db()).unwrap());
        let mut c = db.acquire().await.unwrap();
        sqlx::query("ATTACH DATABASE ? AS newer").bind(copy.file().unwrap()).execute(&mut *c).await.unwrap();
        let mut p = note(&mut c, 7, true).await.unwrap();
        // the retention jobs write to the log before the comparison, which must not change how the states are related
        sqlx::query("INSERT INTO main.audit_log (at, action, entity_type, summary) VALUES ('2026-03-03','r','r','retention')")
            .execute(&mut *c)
            .await
            .unwrap();
        assert_ne!(relation(&mut c).await.unwrap(), p.relation, "so it is noted once, before");
        sqlx::query("DETACH DATABASE newer").execute(&mut *c).await.unwrap();
        drop(c);
        v.run(&db, &files, &step).await.unwrap();
        repeated(&db, &files).await;

        // stopped between the database and the files: only the files are left, without the directory
        files.store.put("f1", "back").await.unwrap();
        (p.phase, p.files) = (Phase::Files, vec!["f1".into()]);
        save(&mut db.acquire().await.unwrap(), 7, &p).await.unwrap();
        std::fs::remove_dir_all(&step.previous_dir).unwrap();
        v.run(&db, &files, &step).await.unwrap();
        assert!(!stored(&files, "f1").await);
        assert_eq!(load(&mut db.acquire().await.unwrap(), 7).await.unwrap().unwrap().phase, Phase::Done);
    }

    #[tokio::test]
    async fn undo_keeps_what_was_added_in_between() {
        let v = Volume::new("undo");
        let (db, files) = kita(&v).await;
        let moment = v.moment(&db, "m").await;
        afterwards(&db, &files).await;
        // entered after the moment: the earlier state never had it
        sql(
            &db,
            "UPDATE children SET care_notes = 'since' WHERE id = 3;
             INSERT INTO child_guardians (child_id, user_id, relation) VALUES (1,1,'vater');
             INSERT INTO mail_outbox (id, to_address, subject, body, next_attempt_at) VALUES (3,'a@x.invalid','s','b','2026-01-01');",
        )
        .await;
        let n = v.moment(&db, "n").await;
        let (db, one_step) = v.step_back(db, 1, &moment).await;
        v.run(&db, &files, &one_step).await.unwrap();
        // the earlier state is used for a while: another child gets the same id, a child and a field are deleted
        sql(
            &db,
            "INSERT INTO children (first_name, last_name) VALUES ('K4','another one');
             DELETE FROM children WHERE id = 1;
             UPDATE children SET allergies = NULL, staffing_flags = '[\"language_voucher\"]' WHERE id = 3;
             INSERT INTO audit_log (at, action, entity_type, summary) VALUES ('2026-04-04','e','e','in the earlier state');",
        )
        .await;
        assert_eq!(one(&db, "SELECT last_name FROM children WHERE id = 4").await, "another one");
        let e = v.moment(&db, "e").await;

        let (db, undo) = v.step_back(db, 2, &n).await;
        v.run(&db, &files, &undo).await.unwrap();
        let p = load(&mut db.acquire().await.unwrap(), 2).await.unwrap().unwrap();
        assert_eq!(p.relation, Relation::SinceStep(1));
        assert_eq!(list(&db, "children").await, "3,4", "deleted in the earlier state: gone; added in between: there");
        assert_eq!(one(&db, "SELECT last_name || allergies FROM children WHERE id = 4").await, "newEi");
        assert_eq!(one(&db, "SELECT care_notes FROM children WHERE id = 3").await, "since");
        assert_eq!(one(&db, "SELECT allergies FROM children WHERE id = 3").await, "NULL");
        assert_eq!(
            one(&db, "SELECT staffing_flags FROM children WHERE id = 3").await,
            r#"["language_voucher","new"]"#,
            "removed in the earlier state: gone; added in between: there"
        );
        assert_eq!(one(&db, "SELECT password_hash FROM users WHERE id = 1").await, "new", "not the older password");
        assert_eq!(list(&db, "users").await, "1,3,4");
        assert_eq!(list(&db, "mail_outbox").await, "1,2,3", "still waiting");
        assert_eq!(one(&db, "SELECT count(*) FROM pragma_foreign_key_check").await, "0");

        // and back again: both still come from the first moment
        let (db, again) = v.step_back(db, 3, &e).await;
        v.run(&db, &files, &again).await.unwrap();
        let p = load(&mut db.acquire().await.unwrap(), 3).await.unwrap().unwrap();
        assert_eq!(p.relation, Relation::SinceStep(1));
        assert_eq!(list(&db, "children").await, "3,4");
        assert_eq!(one(&db, "SELECT last_name FROM children WHERE id = 4").await, "another one");
        no_copy_left(&v);
    }

    #[tokio::test]
    async fn a_second_step_goes_back_further() {
        let v = Volume::new("further");
        let (db, files) = kita(&v).await;
        let early = v.moment(&db, "early").await;
        afterwards(&db, &files).await;
        let late = v.moment(&db, "late").await;
        sql(&db, "DELETE FROM children WHERE id = 3").await;
        let (db, first) = v.step_back(db, 1, &late).await;
        v.run(&db, &files, &first).await.unwrap();
        assert_eq!(list(&db, "children").await, "1,4");
        // what was deleted between the two moments isn't in the note of the first step
        let (db, second) = v.step_back(db, 2, &early).await;
        v.run(&db, &files, &second).await.unwrap();
        assert_eq!(load(&mut db.acquire().await.unwrap(), 2).await.unwrap().unwrap().relation, Relation::Later);
        assert_eq!(list(&db, "children").await, "1");
        assert_eq!(list(&db, "users").await, "1,3,4");
    }

    #[tokio::test]
    async fn without_a_newer_state_nothing_is_deleted() {
        let v = Volume::new("nothing");
        let (db, files) = kita(&v).await;
        let gone = StepBack { id: 1, previous_dir: v.0.join("no-such-directory") };
        v.run(&db, &files, &gone).await.unwrap();
        assert_eq!(list(&db, "children").await, "1,2,3");
        // a directory without our database is a mistake: better not start
        let empty = StepBack { id: 2, previous_dir: v.0.join("empty") };
        std::fs::create_dir_all(&empty.previous_dir).unwrap();
        assert!(v.run(&db, &files, &empty).await.unwrap_err().contains("has no"));
        assert_eq!(list(&db, "children").await, "1,2,3");
    }

    #[tokio::test]
    async fn an_unrelated_state_deletes_nothing() {
        let v = Volume::new("unrelated");
        let (db, files) = kita(&v).await;
        let moment = v.moment(&db, "m").await;
        sql(&db, "DELETE FROM children; UPDATE audit_log SET at = '2025-12-31'").await;
        let (db, step) = v.step_back(db, 1, &moment).await;
        v.run(&db, &files, &step).await.unwrap();
        assert_eq!(list(&db, "children").await, "1,2,3");
        assert!(one(&db, "SELECT summary FROM audit_log ORDER BY id DESC LIMIT 1").await.contains("von Hand"));
    }

    #[tokio::test]
    async fn every_table_is_decided_and_every_field_exists() {
        let v = Volume::new("schema");
        let db = v.open().await;
        let schema: BTreeSet<String> = sqlx::query_scalar(
            r"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\_\_%' ESCAPE '\' AND name NOT LIKE 'search_%'",
        )
        .fetch_all(&db)
        .await
        .unwrap()
        .into_iter()
        .collect();
        let decided: Vec<&str> = REPEATED
            .iter()
            .map(|t| t.0)
            .chain(BOTH_ONLY.iter().copied())
            .chain(QUEUES.iter().map(|t| t.0))
            .chain(RETURNS.iter().flat_map(|t| t.1.iter().copied()))
            .collect();
        assert_eq!(decided.iter().map(ToString::to_string).collect::<BTreeSet<_>>(), schema, "a new table has to go into one of the lists");
        assert_eq!(decided.len(), schema.len(), "and only into one");
        for (table, _, field, more) in FIELDS {
            for f in [&[*field], *more].concat() {
                let there: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pragma_table_info(?) WHERE name = ?)")
                    .bind(table)
                    .bind(f)
                    .fetch_one(&db)
                    .await
                    .unwrap();
                assert!(there, "{table}.{f}");
            }
        }
    }

    #[test]
    fn environment() {
        let env = |id: &str, dir: &str| {
            let (id, dir) = (id.to_string(), dir.to_string());
            from_env(move |k| {
                Some(match k {
                    "PLATFORM_PREFIX" => "ACME".into(),
                    "ACME_RESTORE_ID" => id.clone(),
                    _ => dir.clone(),
                })
            })
        };
        assert!(from_env(|_| None).unwrap().is_none());
        let step = env("12", "/data/.restore/before-12").unwrap().unwrap();
        assert_eq!((step.id, step.previous_dir), (12, "/data/.restore/before-12".into()));
        assert!(env("0", "/x").is_err() && env("-1", "/x").is_err() && env("a", "/x").is_err() && env("3", "").is_err());
    }
}
