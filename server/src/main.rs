//! The server of Bollerwagen: the API and the web app, on one SQLite database.
//!
//!   cargo run --release                         database DATABASE_PATH (data/kita.db), port PORT (3000)
//!   KITA_TEST_API=1 cargo run --release         test server: database in memory, /api/__test, only 127.0.0.1

mod admissions;
mod admissions_public;
mod admissions_routes;
mod announcements;
mod applicants;
mod attendance;
mod attention;
mod audiences;
mod audit;
mod auth;
mod backup;
mod calendar;
mod commands;
mod csv;
mod dates;
mod db;
mod demo;
mod documents;
mod duties;
mod duty_routes;
mod environment;
mod events;
mod export;
mod families;
mod family_routes;
mod files;
mod hiring;
mod hiring_public;
mod hiring_routes;
mod ical;
mod import;
mod integrations;
mod invitations;
mod leave_days;
mod mail;
mod mail_html;
mod members;
mod metrics;
mod notifications;
mod numbers;
mod onboarding;
mod organisation;
mod own;
mod pdf;
mod people;
mod permissions;
mod planning;
mod planning_routes;
mod product;
mod push;
mod reviews;
mod roster;
mod search;
mod settings;
mod setup;
mod sick_leave;
mod staff_onboarding;
mod staffing;
mod state_holidays;
mod step_back;
mod subjects;
mod subscription;
mod tabular;
mod tasks;
mod testing;
mod users;
mod vacation;
mod vacation_notify;
mod validate;
mod web;
mod webhooks;
mod wiki;
mod work_time;
mod zip;

use std::net::SocketAddr;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::Json;
use axum::Router;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, patch, post, put};
use fundament_core::{Drain, Shutdown};
use fundament_db::scheduler::{Job, Lease, Scheduler};
use serde_json::json;
use sqlx::SqlitePool;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct AppState {
    pool: Arc<RwLock<SqlitePool>>,
    migrations: Arc<db::Migrations>,
    started_at: Arc<String>,
    cookie: fundament_auth::cookie::SessionCookie,
    throttle: Arc<fundament_auth::throttle::SignInThrottle>,
    /// wrong sign-in codes over a day, on top of `throttle`
    code_throttle: Arc<fundament_auth::throttle::SignInThrottle>,
    /// sessions that began with a link or code from a mail, and when: for a while they may set a password without
    /// the old one. Only in memory: after a restart one signs in by link again.
    link_sessions: Arc<auth::LinkSessions>,
    trust_proxy: usize,
    public_url: Option<String>,
    /// storage and keys for files, virus scanner
    files: Arc<files::Files>,
    /// backups made by the kita itself; None without BACKUP_*
    backup: Option<Arc<backup::Service>>,
    /// on a hosting platform, which then makes the backups
    on_platform: bool,
    /// of a hosted kita; None without SUBSCRIPTION_*
    subscription: Option<Arc<subscription::Subscription>>,
    /// search index: is it prepared? (and a lock for refreshing it)
    search: Arc<search::Index>,
    shutdown: Shutdown,
    /// DATABASE_PATH, as it is reported (`:memory:` in the test server)
    db_path: Arc<String>,
    /// requests since the last heartbeat
    http: Arc<metrics::HttpCounters>,
    /// not set in the test server, which reports `off`
    scheduler: Arc<OnceLock<Scheduler>>,
    /// latest mail access from the platform; None until it has answered
    product_mail: Arc<std::sync::RwLock<Option<Option<product::ProductMail>>>>,
    /// outgoing mail (SMTP, the platform's relay or the development mailbox)
    outbox: Arc<mail::Outbox>,
    /// test server: what was sent (`/api/__test/mails`)
    test_mails: Option<Arc<mail::MemoryMailer>>,
    /// development without SMTP: `/api/dev/mails`
    dev_mailbox: Option<Arc<mail::DevMailbox>>,
    /// APP_URL for links in mails
    app_url: Arc<String>,
    /// live counters: changes to the notifications of a person (`notifications::stream`)
    bus: tokio::sync::broadcast::Sender<notifications::Bus>,
    /// web push to the devices (the test server records instead of sending)
    push: Arc<push::Sender>,
    /// outgoing webhooks (the test server records instead of sending)
    webhooks: Arc<webhooks::Outbox>,
    /// `environment::mode`: HSTS
    production: bool,
    /// test server: made-up subjects (`/api/__test/subject`)
    test_subjects: Option<Arc<subjects::TestSubjects>>,
    /// who is editing which wiki page right now
    wiki_editors: Arc<wiki::Editors>,
    /// wiki pages saved automatically whose watchers are told once editing has settled
    wiki_unsettled: Arc<wiki::Unsettled>,
    /// public job applications per IP
    job_applications: Arc<applicants::Limiter>,
    /// The same for applications of families
    admissions: Arc<applicants::Limiter>,
    /// registrations of OAuth apps per IP
    oauth_registrations: Arc<applicants::Limiter>,
    /// calls per access key and minute
    key_limit: Arc<integrations::tokens::RateLimit>,
    /// the internal API without a check of the origin: the public API calls it in the name of a person
    internal: Arc<OnceLock<Router>>,
}

impl AppState {
    /// The current database (a reset of the test server replaces it)
    pub async fn db(&self) -> SqlitePool {
        self.pool.read().await.clone()
    }

    /// Puts a mail into the outbox and starts sending at once; if that fails, the scheduler tries again
    pub async fn mail(&self, db: &SqlitePool, to: &str, subject: &str, text: &str) -> Result<(), ApiError> {
        mail::enqueue(db, to, subject, text).await?;
        let (outbox, db) = (self.outbox.clone(), db.clone());
        tokio::spawn(async move { outbox.flush(&db).await });
        Ok(())
    }

    /// The notifications of this person have changed (for open live counters); without listeners nothing happens
    pub fn changed(&self, user_id: i64) {
        let _ = self.bus.send(notifications::Bus::Changed(user_id));
    }
}

/// The JSON body, or 400
pub fn body<T>(r: Result<Json<T>, axum::extract::rejection::JsonRejection>) -> Result<T, ApiError> {
    r.map(|Json(v)| v).map_err(|e| ApiError::new(400, format!("Ungültige Eingabe: {}", e.body_text())))
}

/// Milliseconds since 1970 as `2026-12-21T10:00:00.000Z`
pub fn iso_ms(ms: i64) -> String {
    jiff::Timestamp::from_millisecond(ms).unwrap_or(jiff::Timestamp::UNIX_EPOCH).strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Every error answers with a status and `{ error }`
pub use fundament_core::ApiError;

pub fn now_ms() -> i64 {
    jiff::Timestamp::now().as_millisecond()
}

/// Now, as [`iso_ms`] writes it
pub fn iso_now() -> String {
    jiff::Timestamp::now().strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Key of the scheduler's lease in `job_leases`. It is stored in databases and stays as it is, so that during an update
/// only one of two versions works.
const SCHEDULER_LEASE: &str = "zeitplaner";

/// The health answer (schema 1), also part of the heartbeat
pub async fn health_doc(state: &AppState) -> serde_json::Value {
    let db = state.db().await;
    let database = match db::applied(&db).await {
        Ok((count, last)) => {
            json!({ "status": "ok", "migrations": count, "lastMigration": last.and_then(|w| state.migrations.tag_for(w)) })
        }
        Err(_) => json!({ "status": "error", "migrations": 0, "lastMigration": null }),
    };
    let ok = database["status"] == "ok" && !state.shutdown.is_draining();
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    json!({
        "schema": 1,
        "ok": ok,
        "build": { "version": env("APP_VERSION").unwrap_or("dev".into()), "gitSha": env("GIT_SHA").unwrap_or("unknown".into()), "builtAt": env("BUILT_AT") },
        "startedAt": *state.started_at,
        "database": database,
        "storage": { "kind": state.files.store.kind() },
        "scheduler": match state.scheduler.get().map(Scheduler::status) {
            Some(s) if s.started => json!({ "status": if s.failing.is_empty() { "ok" } else { "error" }, "failingJobs": s.failing, "leader": s.leader }),
            _ => json!({ "status": "off", "failingJobs": [], "leader": false }),
        },
    })
}

/// GET /api/health – failing background jobs are reported, but don't make the instance unavailable
async fn health(State(state): State<AppState>) -> Response {
    let body = health_doc(&state).await;
    let ok = body["ok"] == true;
    (state.shutdown.health_status(ok), Json(body)).into_response()
}

async fn not_found() -> ApiError {
    ApiError::new(404, "Nicht gefunden")
}

/// Writing requests only from the app's own origin (CSRF)
async fn same_origin(State(state): State<AppState>, req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    let exempt = integrations::without_cookie(req.uri().path(), req.headers());
    if exempt || fundament_auth::origin::same_origin_allowed(req.method(), req.headers(), state.public_url.as_deref()) {
        next.run(req).await
    } else {
        ApiError::forbidden("Anfrage von fremder Herkunft abgelehnt").into_response()
    }
}

#[derive(serde::Deserialize)]
struct DevQuery {
    to: Option<String>,
}

/// GET /api/dev/mails – only with the development mailbox (never in production)
async fn dev_mails(State(state): State<AppState>, axum::extract::Query(q): axum::extract::Query<DevQuery>) -> Json<serde_json::Value> {
    let to = q.to.map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty());
    Json(serde_json::Value::Array(state.dev_mailbox.as_ref().map(|d| d.list(to.as_deref())).unwrap_or_default()))
}

fn router(state: AppState, test_api: bool, static_dir: Option<&std::path::Path>) -> Router {
    let mut api = Router::new()
        .route("/health", get(health))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/auth/me", get(auth::me))
        .route("/auth/link", post(auth::link))
        .route("/auth/link/verify", post(auth::link_verify))
        .route("/auth/link/code", post(auth::link_code))
        .route("/auth/password", axum::routing::put(auth::change_password))
        .route("/auth/invitation", get(invitations::describe))
        .route("/auth/register", post(invitations::register))
        .route("/invite-links", get(invitations::list_links).post(invitations::create_link))
        .route("/invite-links/{id}", axum::routing::delete(invitations::revoke_link))
        .route("/export", get(export::summary))
        .route("/export/download", get(export::download))
        .route("/import", post(import::create))
        .route("/import/fields", get(import::fields))
        .route("/import/templates/{kind}", get(import::template))
        .route("/import/parse", post(import::parse))
        .route("/import/preview", post(import::preview))
        .route("/import/batches", get(import::batches))
        .route("/import/batches/{id}", delete(import::delete))
        .route("/setup", get(setup::status).post(setup::complete))
        .route("/subscription/refresh", post(subscription::refresh))
        .route("/subscription/session", post(subscription::session))
        .route("/users", get(users::list_users).post(users::create))
        .route("/users/{id}", get(users::get_user).patch(users::update).delete(users::delete))
        .route("/users/{id}/invite", post(users::invite))
        .route("/users/{id}/roles", axum::routing::put(users::put_roles))
        .route("/roles", get(users::list_roles).post(users::create_role))
        .route("/roles/{key}", axum::routing::patch(users::rename_role).delete(users::delete_role))
        .route("/settings", get(settings::read).patch(settings::patch))
        .route(
            "/settings/permissions",
            get(settings::read_permissions).put(settings::write_permissions).delete(settings::reset_permissions),
        )
        .route("/settings/modules", axum::routing::put(settings::write_modules))
        .route("/settings/consent-kinds", get(settings::read_consent_kinds).put(settings::write_consent_kinds))
        .route("/settings/backup", get(backup::read).post(backup::start))
        .route("/kita", get(organisation::get_profile).patch(organisation::patch_profile))
        .route("/kita/public", get(organisation::public))
        .route("/kita/hello", get(organisation::hello))
        .route("/kita/manifest.webmanifest", get(organisation::manifest))
        .route("/groups", get(organisation::list_groups).post(organisation::create_group))
        .route("/groups/{id}", axum::routing::patch(organisation::update_group))
        .route("/groups/{id}/archive", post(organisation::archive_group))
        .route("/people", get(people::search))
        .route("/people/{id}", get(people::get).patch(people::patch))
        .route("/families/children", get(family_routes::list_children).post(family_routes::create_child))
        .route(
            "/families/children/{id}",
            get(family_routes::get_child).patch(family_routes::update_child).delete(family_routes::delete_child),
        )
        .route("/families/children/{id}/guardians/{user_id}", put(family_routes::put_guardian).delete(family_routes::delete_guardian_link))
        .route("/families/children/{id}/pickup", get(family_routes::list_pickup).post(family_routes::create_pickup))
        .route("/families/children/{id}/pickup/{pid}", patch(family_routes::update_pickup).delete(family_routes::delete_pickup))
        .route("/families/guardians", get(family_routes::list_guardians).post(family_routes::create_guardian))
        .route("/families/guardians/{user_id}", delete(family_routes::delete_guardian))
        .route("/families/guardians/{user_id}/sharing-block", put(family_routes::block_sharing).delete(family_routes::unblock_sharing))
        .route("/families/households", get(family_routes::list_households).post(family_routes::create_household))
        .route("/families/households/mine", get(family_routes::my_households))
        .route("/families/households/{id}", patch(family_routes::update_household).delete(family_routes::delete_household))
        .route(
            "/families/households/{id}/members/{user_id}",
            put(family_routes::put_household_member).delete(family_routes::delete_household_member),
        )
        .route(
            "/families/households/{id}/children/{child_id}",
            put(family_routes::put_household_child).delete(family_routes::delete_household_child),
        )
        .route("/families/change-requests", get(family_routes::list_change_requests))
        .route("/families/change-requests/{id}", post(family_routes::handle_change_request))
        .route("/my/profile", get(own::get_profile).patch(own::patch_profile))
        .route("/my/children", get(own::list_children))
        .route("/my/sharing", get(own::get_sharing).put(own::put_sharing))
        .route("/my/children/{id}/consents", post(own::answer_consents))
        .route("/my/children/{id}/consents/{kind}/revoke", post(own::revoke_consent))
        .route("/my/children/{id}/consents/{kind}/request", post(own::request_consent))
        .route("/my/children/{id}/health-consent", post(own::health_consent))
        .route("/my/children/{id}/care-info", patch(own::care_info))
        .route("/my/children/{id}/change-requests", post(own::request_change))
        .route("/members", get(members::get).post(members::create))
        .route("/members/{user_id}", patch(members::update).delete(members::delete))
        .route("/onboarding", get(onboarding::get))
        .route("/onboarding/flags/{key}", put(onboarding::put_flag))
        .route("/onboarding/flags", delete(onboarding::reset_flags))
        .route("/onboarding/checklist", patch(onboarding::patch_checklist))
        .route("/documents", get(documents::list).post(documents::create))
        .route("/documents/types", get(documents::list_types).put(documents::write_types))
        .route("/documents/folders", get(documents::list_folders).post(documents::create_folder))
        .route("/documents/folders/{id}", patch(documents::update_folder).delete(documents::delete_folder))
        .route("/documents/{id}", get(documents::get).patch(documents::update).delete(documents::delete))
        .route("/documents/{id}/versions", post(documents::add_version))
        .route("/announcements", get(announcements::list).post(announcements::create))
        .route("/announcements/unread", get(announcements::unread))
        .route("/announcements/{id}", get(announcements::get).put(announcements::update).delete(announcements::delete))
        .route("/announcements/{id}/read", post(announcements::read))
        .route("/announcements/{id}/ack", post(announcements::acknowledge))
        .route("/announcements/{id}/remind", post(announcements::remind))
        .route("/announcements/{id}/vote", post(announcements::vote))
        .route("/announcements/{id}/poll/close", post(announcements::close_poll))
        .route("/attendance/day", get(attendance::day))
        .route("/attendance/day/{date}/children/{child_id}", put(attendance::put_status))
        .route("/attendance/reports", get(attendance::reports).post(attendance::create_report))
        .route("/attendance/reports/{id}", put(attendance::update_report))
        .route("/attendance/reports/{id}/cancel", post(attendance::cancel_report))
        .route("/attendance/reports/{id}/ack", post(attendance::acknowledge))
        .route("/attendance/my-children", get(attendance::my_children))
        .route("/attendance/stream", get(attendance::stream))
        .route("/audit", get(audit::list))
        .route("/search", get(search::get))
        .route("/attention", get(attention::get))
        .route("/notifications", get(notifications::list))
        .route("/notifications/unread", get(notifications::unread_count))
        .route("/notifications/read-all", post(notifications::read_all))
        .route("/notifications/{id}/read", post(notifications::read_one))
        .route("/notifications/stream", get(notifications::stream))
        .route("/notifications/preferences", get(notifications::preferences).put(notifications::set_preference))
        .route("/notifications/push/key", get(push::key))
        .route("/notifications/push/devices", get(push::devices).post(push::add_device))
        .route("/notifications/push/devices/remove", post(push::remove_device))
        .route("/notifications/push/devices/{id}", axum::routing::patch(push::patch_device))
        .route("/notifications/push/test", post(push::test))
        .route("/files", post(files::upload))
        .route("/files/{id}", get(files::download))
        .route("/kita/logo", axum::routing::put(organisation::put_logo))
        .route("/subjects/{id}/comments", get(subjects::comments).post(subjects::add_comment))
        .route("/subjects/comments/{id}", axum::routing::patch(subjects::edit_comment).delete(subjects::delete_comment))
        .route("/subjects/{id}/watch", axum::routing::put(subjects::set_watch))
        .route("/subjects/{id}/attachments", get(files::attachments).post(files::add_attachments))
        .route("/subjects/attachments/{id}", axum::routing::delete(files::remove_attachment))
        .route("/vacation/requests", get(vacation::list).post(vacation::create))
        .route("/vacation/requests/{id}/overlaps", get(vacation::overlaps))
        .route("/vacation/requests/{id}/decide", post(vacation::decide))
        .route("/vacation/requests/{id}/cancel", post(vacation::cancel))
        .route("/vacation/calendar", get(vacation::team_calendar))
        .route("/vacation/balance", get(vacation::get_balance))
        .route("/vacation/staff", get(vacation::staff))
        .route(
            "/vacation/staff/{userId}/groups/{groupId}",
            axum::routing::put(vacation::put_staff_group).delete(vacation::delete_staff_group),
        )
        .route("/vacation/schedules/{userId}", get(vacation::get_schedules))
        .route("/vacation/schedules/{userId}/{validFrom}", axum::routing::put(vacation::put_schedule).delete(vacation::delete_schedule))
        .route("/vacation/entitlements", get(vacation::list_entitlements))
        .route("/vacation/entitlements/{userId}/{year}", axum::routing::put(vacation::put_entitlement))
        .route("/vacation/closures", get(vacation::list_closures).post(vacation::create_closure))
        .route("/vacation/closures/{id}", axum::routing::delete(vacation::delete_closure))
        .route("/vacation/holidays", get(vacation::list_holidays))
        .route("/vacation/holidays/restore", post(vacation::restore_holidays))
        .route("/vacation/holidays/{date}", axum::routing::put(vacation::put_holiday).delete(vacation::delete_holiday))
        .route("/vacation/time", get(work_time::list).post(work_time::create))
        .route("/vacation/time/{id}", axum::routing::patch(work_time::update).delete(work_time::delete))
        .route("/vacation/overtime", get(work_time::get_overtime).post(work_time::book))
        .route("/vacation/overtime/staff", get(work_time::overtime_staff))
        .route("/vacation/overtime/{id}", axum::routing::delete(work_time::delete_booking))
        .route("/vacation/sick", get(sick_leave::list).post(sick_leave::report))
        .route("/vacation/sick/overview", get(sick_leave::overview))
        .route("/vacation/sick/{id}", axum::routing::patch(sick_leave::update))
        .route("/calendar", get(calendar::list))
        .route("/calendar/export.ics", get(calendar::export))
        .route("/calendar/feed", get(calendar::feed).post(calendar::create_feed).delete(calendar::delete_feed))
        .route("/ical/{file}", get(calendar::public_feed))
        .route("/events", post(events::create))
        .route("/events/tags", get(events::tags))
        .route("/events/{id}", get(events::get).put(events::update).delete(events::delete))
        .route("/wiki", get(wiki::list).post(wiki::create))
        .route("/wiki/media", get(wiki::media))
        .route("/wiki/media/{fileId}", axum::routing::delete(wiki::delete_media))
        .route("/wiki/link-labels", post(wiki::link_labels))
        .route("/wiki/trash", get(wiki::trash))
        .route("/wiki/trash/{id}", axum::routing::delete(wiki::delete_from_trash))
        .route("/wiki/trash/{id}/restore", post(wiki::restore_from_trash))
        .route("/wiki/{id}", get(wiki::get).put(wiki::update).delete(wiki::delete))
        .route("/wiki/{id}/editing", post(wiki::editing))
        .route("/wiki/{id}/settings", axum::routing::patch(wiki::update_settings))
        .route("/wiki/{id}/move", post(wiki::move_page))
        .route("/wiki/{id}/revisions", get(wiki::revisions))
        .route("/wiki/{id}/revisions/{version}", get(wiki::get_revision))
        .route("/wiki/{id}/restore", post(wiki::restore))
        .route("/wiki/{id}/images", post(wiki::add_image))
        .route("/admissions/public/form", get(admissions_public::form))
        .route("/admissions/public/apply", post(admissions_public::apply))
        .route("/admissions/public/status/{token}", get(admissions_public::status))
        .route("/admissions/public/status/{token}/withdraw", post(admissions_public::withdraw))
        .route("/admissions/public/status/{token}/offer", post(admissions_public::answer_offer))
        .route("/admissions/public/status/{token}/appointments/{id}", post(admissions_public::answer_appointment))
        .route("/admissions", get(admissions_routes::list).post(admissions_routes::create))
        .route("/admissions/places", get(admissions_routes::places))
        .route("/admissions/appointments/{id}", patch(admissions_routes::update_appointment))
        .route("/admissions/{id}", get(admissions_routes::get).patch(admissions_routes::update).delete(admissions_routes::delete))
        .route("/admissions/{id}/status", post(admissions_routes::change_status))
        .route("/admissions/{id}/appointments", post(admissions_routes::propose))
        .route("/admissions/{id}/convert", post(admissions_routes::convert))
        .route("/planning/rule", get(planning_routes::get_rule).put(planning_routes::put_rule).delete(planning_routes::delete_rule))
        .route("/planning/forecast", get(planning_routes::forecast))
        .route("/planning/detail", get(planning_routes::detail))
        .route("/planning/day", get(planning_routes::day))
        .route("/planning/scenarios", get(planning_routes::scenarios).post(planning_routes::create_scenario))
        .route("/planning/scenarios/{id}", patch(planning_routes::update_scenario).delete(planning_routes::delete_scenario))
        .route("/planning/staff", get(planning_routes::staff))
        .route("/planning/staff/{id}", put(planning_routes::put_staff))
        .route("/planning/children/{id}", put(planning_routes::put_child))
        .route("/hiring/public/postings", get(hiring_public::postings))
        .route("/hiring/public/postings/{id}", get(hiring_public::posting))
        .route("/hiring/public/apply", post(hiring_public::apply))
        .route("/hiring/public/status/{token}", get(hiring_public::status))
        .route("/hiring/public/status/{token}/withdraw", post(hiring_public::withdraw))
        .route("/hiring/public/status/{token}/offer", post(hiring_public::answer_offer))
        .route("/hiring/public/status/{token}/appointments/{id}", post(hiring_public::answer_appointment))
        .route("/hiring/onboarding", get(staff_onboarding::overview))
        .route("/hiring/onboarding/mine", get(staff_onboarding::mine))
        .route("/hiring/onboarding/mine/{id}", patch(staff_onboarding::check_mine))
        .route("/hiring/onboarding/template", get(staff_onboarding::get_template).put(staff_onboarding::put_template))
        .route("/hiring/onboarding/items/{id}", patch(staff_onboarding::update_item).delete(staff_onboarding::delete_item))
        .route("/hiring/onboarding/{userId}", get(staff_onboarding::get).post(staff_onboarding::create).delete(staff_onboarding::delete))
        .route("/hiring/onboarding/{userId}/items", post(staff_onboarding::add_item))
        .route("/hiring/postings", get(hiring_routes::list_postings).post(hiring_routes::create_posting))
        .route("/hiring/postings/{id}", patch(hiring_routes::update_posting).delete(hiring_routes::delete_posting))
        .route("/hiring/postings/{id}/status", post(hiring_routes::set_posting_status))
        .route("/hiring/team", get(hiring_routes::team))
        .route("/hiring/applications", get(hiring_routes::list_applications).post(hiring_routes::create_application))
        .route("/hiring/applications/{id}", get(hiring_routes::get_application).delete(hiring_routes::delete_application))
        .route("/hiring/applications/{id}/status", post(hiring_routes::set_application_status))
        .route("/hiring/applications/{id}/files", post(hiring_routes::add_file))
        .route("/hiring/applications/{id}/files/{fileId}", delete(hiring_routes::remove_file))
        .route("/hiring/applications/{id}/appointments", post(hiring_routes::create_appointment))
        .route("/hiring/applications/{id}/hire", post(hiring_routes::hire))
        .route("/hiring/appointments/{id}", patch(hiring_routes::update_appointment))
        .route("/reviews", get(reviews::list).post(reviews::create))
        .route("/reviews/questions", get(reviews::questions).put(reviews::put_questions))
        .route("/reviews/mine", get(reviews::mine))
        .route("/reviews/questionnaires", get(reviews::questionnaires))
        .route("/reviews/questionnaires/{id}", get(reviews::questionnaire).put(reviews::answer))
        .route("/reviews/{id}", get(reviews::get).patch(reviews::update).delete(reviews::delete))
        .route("/reviews/{id}/requests", post(reviews::add_requests))
        .route("/reviews/{id}/close-questionnaire", post(reviews::close_questionnaire))
        .route("/reviews/{id}/share", post(reviews::share))
        .route("/reviews/{id}/close", post(reviews::close))
        .route("/roster/template", get(roster::template))
        .route("/roster/template/{userId}/{weekday}", put(roster::put_template))
        .route("/roster/week/{weekStart}", get(roster::week).delete(roster::delete_week))
        .route("/roster/week/{weekStart}/create", post(roster::create_week))
        .route("/roster/week/{weekStart}/publish", post(roster::publish))
        .route("/roster/week/{weekStart}/shifts/{userId}/{date}", put(roster::put_shifts))
        .route("/roster/helpers/{slotId}/needed", post(roster::helper_needed))
        .route("/duties/overview", get(duty_routes::overview))
        .route("/duties/slots", get(duty_routes::list_slots).post(duty_routes::create_slot))
        .route("/duties/slots/{id}", get(duty_routes::get_slot).patch(duty_routes::update_slot).delete(duty_routes::delete_slot))
        .route("/duties/slots/{id}/signup", post(duty_routes::sign_up))
        .route("/duties/slots/{id}/assign", post(duty_routes::assign))
        .route("/duties/assignments/{id}", patch(duty_routes::update_assignment).delete(duty_routes::remove_assignment))
        .route("/duties/assignments/{id}/confirm", post(duty_routes::confirm))
        .route("/duties/assignments/{id}/offer", post(duty_routes::offer))
        .route("/duties/assignments/{id}/take", post(duty_routes::take))
        .route("/duties/distribute", post(duty_routes::distribute))
        .route("/duties/types", get(duty_routes::list_types).post(duty_routes::create_type))
        .route("/duties/types/{id}", patch(duty_routes::update_type))
        .route("/duties/series", get(duty_routes::list_series).post(duty_routes::create_series))
        .route("/duties/series/{id}", put(duty_routes::put_series).delete(duty_routes::delete_series))
        .route("/duties/accounts", get(duty_routes::list_accounts))
        .route("/duties/accounts/{id}", get(duty_routes::get_account))
        .route("/duties/accounts/{id}/target", put(duty_routes::put_target))
        .route("/duties/accounts/{id}/corrections", post(duty_routes::create_correction))
        .route("/duties/accounts/{id}/corrections/{cid}", delete(duty_routes::delete_correction))
        .route("/tasks", get(tasks::list).post(tasks::create))
        .route("/tasks/people", get(tasks::people))
        .route("/tasks/{id}", get(tasks::get).patch(tasks::update).delete(tasks::delete))
        .route("/tasks/{id}/assignees", put(tasks::put_assignees))
        .route("/tasks/{id}/take", post(tasks::take).delete(tasks::untake))
        .route("/tasks/{id}/purchase", put(tasks::put_purchase))
        .route("/tasks/{id}/purchase/decide", post(tasks::decide))
        .route("/tasks/{id}/credit", post(tasks::credit))
        .route("/tasks/{id}/credits", get(tasks::credits))
        .route("/projects", get(tasks::list_projects).post(tasks::create_project))
        .route("/projects/{id}", patch(tasks::update_project).delete(tasks::delete_project))
        .route("/integrations/catalog", get(integrations::overview))
        .route("/integrations/export/{file}", get(integrations::export))
        .route("/integrations/tokens", get(integrations::list_tokens).post(integrations::create_token))
        .route("/integrations/tokens/all", get(integrations::list_all_tokens))
        .route("/integrations/tokens/{id}", delete(integrations::delete_token))
        .route("/integrations/kita-keys", get(integrations::list_kita_keys).post(integrations::create_kita_key))
        .route("/integrations/kita-keys/{id}", delete(integrations::delete_kita_key))
        .route("/integrations/grants", get(integrations::list_grants))
        .route("/integrations/grants/all", get(integrations::list_all_grants))
        .route("/integrations/grants/{id}", delete(integrations::delete_grant))
        .route("/integrations/webhooks", get(integrations::list_webhooks).post(integrations::create_webhook))
        .route("/integrations/webhooks/{id}", patch(integrations::update_webhook).delete(integrations::delete_webhook))
        .route("/integrations/webhooks/{id}/secret", post(integrations::renew_secret))
        .route("/integrations/webhooks/{id}/test", post(integrations::test_webhook))
        .route("/integrations/webhooks/{id}/deliveries", get(integrations::list_deliveries))
        .route("/oauth/request", get(integrations::oauth::request))
        .route("/oauth/decision", post(integrations::oauth::decision))
        .route("/oauth/register", post(integrations::oauth::register))
        .route("/oauth/token", post(integrations::oauth::token))
        .route("/oauth/revoke", post(integrations::oauth::revoke))
        .route("/v1/{*path}", any(integrations::v1::serve))
        .route("/mcp", post(integrations::mcp::post).fallback(integrations::mcp::other));
    if test_api {
        api = api
            .route("/__test/reset", post(testing::reset))
            .route("/__test/sql", post(testing::sql))
            .route("/__test/users", post(testing::users))
            .route("/__test/jobs/{key}", post(testing::job))
            .route("/__test/flush", post(testing::flush))
            .route("/__test/mails", get(testing::mails))
            .route("/__test/webhooks/flush", post(testing::webhooks_flush))
            .route("/__test/outbound", get(testing::outbound))
            .route("/__test/notify", post(testing::notify))
            .route("/__test/subject", post(testing::subject))
            .route("/__test/push/idle", post(testing::push_idle))
            .route("/__test/push", get(testing::push_calls));
    }
    if state.dev_mailbox.is_some() {
        api = api.route("/dev/mails", get(dev_mails));
    }
    let api = api
        .fallback(any(not_found))
        // a known path with another method: 404 with a message, not an empty 405
        .method_not_allowed_fallback(not_found)
        .layer(axum::middleware::from_fn_with_state(state.clone(), web::module_gate))
        .layer(axum::middleware::from_fn_with_state(state.clone(), subscription::gate))
        // web::limit_body sets the limits per path
        .layer(axum::extract::DefaultBodyLimit::disable())
        .layer(axum::middleware::from_fn(web::limit_body));
    // the same table once more for the public API: rights and rules exist only there
    let _ = state.internal.set(api.clone().with_state(state.clone()));
    let api = api
        .layer(axum::middleware::from_fn_with_state(state.clone(), same_origin))
        .layer(axum::middleware::from_fn_with_state(state.clone(), metrics::count));
    let mut app = Router::new()
        .nest("/api", api)
        .route("/api/", any(not_found))
        // unknown paths are 404, not the page of the frontend (200, HTML)
        .route("/.well-known/{*path}", get(integrations::oauth::well_known))
        .with_state(state.clone());
    if let Some(dir) = static_dir {
        app = app.fallback_service(web::frontend(state.clone(), dir));
    }
    app.layer(axum::middleware::from_fn(integrations::cors)).layer(axum::middleware::from_fn_with_state(state, web::security_headers))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some(pdf::COMMAND) {
        pdf::child();
    }
    if !args.is_empty() {
        let code = match commands::run(&args).await {
            Ok(text) => {
                // `backup encrypt` has already written its output, to which nothing may be added
                if !text.is_empty() {
                    println!("{text}");
                }
                0
            }
            Err(text) => {
                eprintln!("{text}");
                1
            }
        };
        std::process::exit(code);
    }
    fundament_core::telemetry::init(fundament_core::telemetry::LogFormat::Json);
    fundament_core::error::set_internal_message("Interner Fehler");
    // production even without KITA_ENV as soon as the environment looks live (environment::mode)
    let mode = environment::mode(|k| std::env::var(k).ok());
    let production = mode.production;
    if let Some(w) = &mode.warning {
        tracing::warn!("{w}");
    }
    let test_api = std::env::var("KITA_TEST_API").as_deref() == Ok("1");
    if test_api && production {
        eprintln!("The test server does not start in production (KITA_ENV=production, a hosting platform or APP_URL with https://).");
        std::process::exit(1);
    }
    let fail = |msg: String| -> ! {
        eprintln!("{msg}");
        std::process::exit(1)
    };
    environment::platform_check(|k| std::env::var(k).ok(), std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()))
        .unwrap_or_else(|e| fail(e));
    let product_cfg = product::config_from_env(|k| std::env::var(k).ok(), production).unwrap_or_else(|e| fail(e));
    let migrations = Arc::new(db::Migrations::load(&db::default_migrations_dir()).unwrap_or_else(|e| {
        eprintln!("Migrations not readable: {e}");
        std::process::exit(1)
    }));
    let path = if test_api { ":memory:".to_string() } else { std::env::var("DATABASE_PATH").unwrap_or_else(|_| "data/kita.db".into()) };
    let dev_keys = std::path::Path::new(&path).parent().filter(|_| !production);
    let files = if test_api { files::Files::for_tests() } else { files::Files::from_env(dev_keys).unwrap_or_else(|e| fail(e)) };
    // Backup before migrations. If it fails, the server doesn't start, unless BACKUP_SKIP_BEFORE_MIGRATION=1.
    // The test server only writes to a folder, so that a test never reaches a real store.
    let no_backup = test_api && std::env::var_os("BACKUP_S3_ENDPOINT").is_some();
    let backup_target = if no_backup { None } else { backup::target_from_env(&files.store).unwrap_or_else(|e| fail(e)) };
    if let Some(t) = &backup_target
        && let Err(e) = backup::before_migrations(&path, &migrations, t).await
    {
        if std::env::var("BACKUP_SKIP_BEFORE_MIGRATION").as_deref() != Ok("1") {
            fail(format!("Backup before migrations failed, the server does not start: {e}"));
        }
        tracing::error!(error = %e, "Backup before migrations failed, going on anyway (BACKUP_SKIP_BEFORE_MIGRATION=1)");
    }
    if backup_target.is_none() && product_cfg.is_none() && !test_api {
        tracing::warn!("Backups are not set up (BACKUP_S3_ENDPOINT or BACKUP_DIR, and BACKUP_AGE_RECIPIENTS are missing)");
    }
    let pool = db::open(&path, &migrations).await.unwrap_or_else(|e| {
        eprintln!("Database not usable: {e}");
        std::process::exit(1)
    });
    // Before anything is sent, planned or answered: what was deleted about people must not be seen again (ADR 25)
    if !test_api && let Some(step) = step_back::from_env(|k| std::env::var(k).ok()).unwrap_or_else(|e| fail(e)) {
        step_back::run(&pool, &files, &path, &step).await.unwrap_or_else(|e| fail(e));
    }
    let client =
        reqwest::Client::builder().user_agent(concat!("bollerwagen-server/", env!("CARGO_PKG_VERSION"))).build().expect("HTTP client");
    let product_mail: Arc<std::sync::RwLock<Option<Option<product::ProductMail>>>> = Arc::default();
    let relay: Option<mail::RelayAccess> = product_cfg.as_ref().map(|_| {
        let pm = product_mail.clone();
        Arc::new(move || pm.read().expect("mail access").clone().flatten()) as mail::RelayAccess
    });
    let test_mails = test_api.then(|| Arc::new(mail::MemoryMailer::default()));
    let (sender, dev_mailbox): (Arc<dyn mail::Sender>, _) = match &test_mails {
        Some(m) => (m.clone(), None),
        None => mail::sender_from_env(production, relay, &client).unwrap_or_else(|e| fail(e)),
    };
    let app_url = std::env::var("APP_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "http://localhost:5173".into());
    let subscription = subscription::from_env(|k| std::env::var(k).ok(), production, &client).unwrap_or_else(|e| fail(e));
    if let Some(s) = &subscription {
        s.load(&pool).await.unwrap_or_else(|e| fail(format!("Subscription: {e}")));
    }
    let state = AppState {
        pool: Arc::new(RwLock::new(pool)),
        migrations,
        started_at: Arc::new(iso_now()),
        cookie: auth::session_cookie(production),
        throttle: Arc::new(fundament_auth::throttle::SignInThrottle::default()),
        code_throttle: Arc::new(auth::code_throttle()),
        link_sessions: Arc::default(),
        trust_proxy: std::env::var("TRUST_PROXY").ok().and_then(|v| v.parse().ok()).unwrap_or(0),
        public_url: std::env::var("APP_URL").ok().filter(|v| !v.is_empty()),
        files: Arc::new(files),
        backup: backup_target.map(|t| Arc::new(backup::Service::new(t))),
        on_platform: product_cfg.is_some(),
        subscription,
        search: Arc::default(),
        shutdown: Shutdown::new(),
        db_path: Arc::new(path.clone()),
        http: Arc::default(),
        scheduler: Arc::default(),
        product_mail,
        outbox: Arc::new(mail::Outbox::new(sender).at(&app_url)),
        test_mails,
        dev_mailbox,
        app_url: Arc::new(app_url),
        bus: tokio::sync::broadcast::channel(256).0,
        test_subjects: test_api.then(Arc::default),
        wiki_editors: Arc::default(),
        wiki_unsettled: Arc::default(),
        job_applications: Arc::default(),
        admissions: Arc::default(),
        oauth_registrations: Arc::default(),
        key_limit: Arc::default(),
        internal: Arc::default(),
        webhooks: Arc::new(webhooks::Outbox::new(
            environment::webhooks_allow_private(|k| std::env::var(k).ok(), production),
            test_api.then(Arc::default),
        )),
        production,
        push: Arc::new(push::Sender::new(test_api.then(|| {
            let r = push::Recorder::default();
            r.status.store(201, std::sync::atomic::Ordering::SeqCst);
            Arc::new(r)
        }))),
    };
    let mut jobs = Vec::new();
    let st = state.clone();
    jobs.push(Job::new("Mail outbox", Duration::from_secs(60), move || {
        let st = st.clone();
        async move {
            st.outbox.flush(&st.db().await).await;
            Ok(())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Mail outbox clean-up", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { st.outbox.prune(&st.db().await).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Webhook deliveries", Duration::from_secs(60), move || {
        let st = st.clone();
        async move {
            st.webhooks.flush(&st.db().await).await;
            Ok(())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Webhook clean-up", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { webhooks::prune(&st.db().await).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Full text from files", Duration::from_secs(60), move || {
        let st = st.clone();
        async move { files::extract_pending_texts(&st.files, &st.db().await).await.map(|_| ()).map_err(Into::into) }
    }));
    if state.files.store.sse_key_id().is_some() {
        let backlog = files::sse_backlog(&state.files, &state.db().await).await.unwrap_or(0);
        if backlog > 0 {
            tracing::info!(backlog, "SSE-C: files are stored again bit by bit");
        }
        let st = state.clone();
        jobs.push(Job::new("SSE-C conversion", Duration::from_secs(60), move || {
            let st = st.clone();
            async move { files::migrate_sse(&st.files, &st.db().await, false).await.map(|_| ()).map_err(Into::into) }
        }));
    }
    let st = state.clone();
    jobs.push(Job::new("Orphaned files", Duration::from_secs(6 * 3600), move || {
        let st = st.clone();
        async move { files::cleanup_orphans(&st.files, &st.db().await).await.map(|_| ()).map_err(Into::into) }
    }));
    if let Some(b) = state.backup.clone() {
        let st = state.clone();
        jobs.push(Job::new("Backup", Duration::from_secs(15 * 60), move || {
            let (st, b) = (st.clone(), b.clone());
            async move { b.tick(&st, jiff::Timestamp::now()).await.map_err(|e| format!("{e:?}").into()) }
        }));
    }
    let st = state.clone();
    jobs.push(Job::new("Search index sync", Duration::from_secs(60), move || {
        let st = st.clone();
        async move { search::refresh(&st.search, &st.db().await).await.map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Search index rebuild", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { search::rebuild(&st.search, &st.db().await).await.map_err(Into::into) }
    }));
    // Retention also applies while a module is switched off
    let st = state.clone();
    jobs.push(Job::new("Retention periods", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move {
            let (db, today) = (st.db().await, dates::today());
            let attendance = attendance::apply_retention(&db, today).await?;
            let health = families::apply_health_retention(&db, today).await?;
            let sick = work_time::apply_sick_retention(&db, today).await?;
            let expired = ["attendanceDeleted", "reportsDeleted", "reportsAnonymised"].iter().any(|k| attendance[*k] != 0);
            if sick > 0 || health > 0 || expired {
                tracing::info!(sick, health, %attendance, "Retention periods applied");
            }
            Ok(())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Public holidays", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { vacation::sync_upcoming_state_holidays(&st.db().await).await.map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Work time reminders", Duration::from_secs(3600), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "urlaub").await? {
                return Ok(());
            }
            work_time::send_time_log_reminders(&st, &db).await.map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Event reminders", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "termine").await? {
                return Ok(());
            }
            events::send_reminders(&st, &db, dates::today()).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Poll reminders", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "mitteilungen").await? {
                return Ok(());
            }
            announcements::send_poll_reminders(&st, &db, dates::today()).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Documents past retention", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "dokumente").await? {
                return Ok(());
            }
            documents::apply_retention(&db, dates::today()).await.map(|_| ()).map_err(Into::into)
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Duty reminders", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "elterndienste").await? {
                return Ok(());
            }
            duties::send_reminders(&st, &db, dates::today()).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Open duties of the week", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "elterndienste").await? {
                return Ok(());
            }
            duties::report_open(&st, &db, dates::today(), &dates::now_time()).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Duty series ahead", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "elterndienste").await? {
                return Ok(());
            }
            duties::extend_all_series(&db).await.map(|_| ()).map_err(Into::into)
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Task reminders", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "aufgaben").await? {
                return Ok(());
            }
            tasks::send_reminders(&st, &db, dates::today()).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    let st = state.clone();
    jobs.push(Job::new("Settled wiki pages", Duration::from_secs(60), move || {
        let st = st.clone();
        async move { wiki::notify_settled(&st, &st.db().await, wiki::SETTLED).await.map_err(|e| format!("{e:?}").into()) }
    }));
    // also while the module is switched off: the period keeps applying
    let st = state.clone();
    jobs.push(Job::new("Wiki trash", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { wiki::empty_trash(&st.db().await, dates::today()).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Session clean-up", Duration::from_secs(6 * 3600), move || {
        let st = st.clone();
        async move { auth::prune(&st.db().await, now_ms()).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("OAuth clean-up", Duration::from_secs(6 * 3600), move || {
        let st = st.clone();
        async move { integrations::oauth::prune(&st.db().await).await.map_err(Into::into) }
    }));
    // also while the module is switched off: retention periods keep applying
    let st = state.clone();
    jobs.push(Job::new("Questionnaire clean-up", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { reviews::apply_retention(&st.db().await, dates::today()).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Job application clean-up", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { hiring::apply_retention(&st.db().await, dates::today()).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Application clean-up", Duration::from_secs(24 * 3600), move || {
        let st = st.clone();
        async move { admissions::apply_retention(&st.db().await, dates::today()).await.map(|_| ()).map_err(Into::into) }
    }));
    let st = state.clone();
    jobs.push(Job::new("Staffing ratio today", Duration::from_secs(15 * 60), move || {
        let st = st.clone();
        async move {
            let db = st.db().await;
            if !settings::module_on(&db, "planung").await? {
                return Ok(());
            }
            let (date, time) = (dates::today(), dates::now_time());
            planning::report_shortfall(&st, &db, date, &time).await.map(|_| ()).map_err(|e| format!("{e:?}").into())
        }
    }));
    if let Some(cfg) = product_cfg.clone() {
        tracing::info!(instance = %cfg.instance, "Hosting platform: heartbeat");
        let st = state.clone();
        jobs.push(Job::new("Heartbeat", Duration::from_secs(60), move || {
            let (st, cfg, client) = (st.clone(), cfg.clone(), client.clone());
            async move { product::send(&st, &cfg, &client).await.map(|_| ()).map_err(Into::into) }
        }));
    }
    if let Some(s) = state.subscription.clone() {
        let st = state.clone();
        jobs.push(Job::new("Subscription", subscription::INTERVAL, move || {
            let (st, s) = (st.clone(), s.clone());
            async move { s.refresh(&st.db().await).await.map_err(Into::into) }
        }));
    }
    let lease = Lease::new("job_leases", SCHEDULER_LEASE, Lease::process_holder(), Duration::from_secs(90));
    let scheduler = Scheduler::new(state.db().await, lease, Duration::from_secs(15), jobs);
    if !test_api {
        // every job once as soon as this process holds the lease, then at its interval
        state.scheduler.set(scheduler.clone()).ok();
        scheduler.start().await;
    }
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3000);
    // Outside production the mails of everyone can be read at /api/dev/mails: only this machine may ask
    let host = if production { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let addr = SocketAddr::from((host, port));
    let listener = tokio::net::TcpListener::bind(addr).await.expect("port is free");
    tracing::info!(%addr, test_api, "Server is running");
    let pool = state.pool.clone();
    let shutdown = state.shutdown.clone();
    let state_for_stop = state.clone();
    let outbox_for_stop = state.outbox.clone();
    let push_for_stop = state.push.clone();
    let webhooks_for_stop = state.webhooks.clone();
    let static_dir = web::static_dir();
    if static_dir.is_none() {
        tracing::warn!("No built web app found (STATIC_DIR): only the API answers");
    }
    // SIGTERM: health answers 503 at once, requests are served for DRAIN_DELAY_MS more (5 s on a hosting platform,
    // otherwise 0), then the server ends without waiting for idle connections
    let delay_ms =
        std::env::var("DRAIN_DELAY_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(if product_cfg.is_some() { 5000 } else { 0 });
    // Time limit for everything after that (SHUTDOWN_TIMEOUT_MS): a quarter for running requests, half for running jobs,
    // the rest for mails, push and the database
    let timeout = environment::shutdown_timeout(|k| std::env::var(k).ok());
    let drain = Drain { delay: Duration::from_millis(if test_api { 0 } else { delay_ms }), grace: timeout / 4 };
    let (bus, watch) = (state.bus.clone(), state.shutdown.clone());
    tokio::spawn(async move {
        while !watch.is_draining() {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        // Ends hard after the time limit, otherwise a stuck request or job holds the process until the platform kills it.
        // A thread of its own, so that the limit also applies when the runtime is blocked.
        std::thread::spawn(move || {
            std::thread::sleep(drain.delay + timeout);
            eprintln!("Stopping took longer than {} ms, giving up", timeout.as_millis());
            std::process::exit(1);
        });
        // closes open live counters, which would hold up the end; the browser connects again, then to the new process
        let _ = bus.send(notifications::Bus::Shutdown);
    });
    fundament_core::serve(listener, router(state, test_api, static_dir.as_deref()), shutdown, drain).await.expect("server");
    // no new runs, wait for running ones, release the lease: then the next process takes over at once
    scheduler.stop(timeout / 2).await;
    // who watches a wiki page still hears about the last automatic saves
    if let Err(e) = wiki::notify_settled(&state_for_stop, &state_for_stop.db().await, Duration::ZERO).await {
        tracing::warn!("Wiki changes not notified: {e:?}");
    }
    // mails and webhooks that are being sent may still finish
    for _ in 0..100 {
        if !outbox_for_stop.busy() && !webhooks_for_stop.busy() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // running push deliveries (at most as long as their timeout)
    let _ = tokio::time::timeout(Duration::from_secs(10), push_for_stop.idle()).await;
    // writes the WAL back
    pool.read().await.close().await;
}
