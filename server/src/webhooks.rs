//! Events and outgoing webhooks (docs/api.md, ADR 11).
//!
//! Areas only call `emit_event`, after their transaction has ended. For each active webhook that subscribed to the
//! type, a delivery is stored (`webhook_deliveries`); the `Outbox` signs and sends it and repeats failures at growing
//! intervals. So no action ever fails because of a receiver.
//!
//! Events are "thin" on purpose: ids, dates and kind, no names, notes or health data. That also holds for `Summary`
//! (Slack): titles of events, tasks, announcements and duties, never names of children or families.
//!
//! **No access to internal networks:** in production the resolver of the HTTP client checks every address it returns.
//! So the check and the connection use the same answer; a name that first resolves to a public and then to an
//! internal address (DNS rebinding) does not get through.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use hmac::{Hmac, Mac};
use rand_core::{OsRng, RngCore};
use reqwest::Url;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::SqlitePool;

use crate::{AppState, iso_ms, iso_now, now_ms};
use fundament_mail::outbox::Flusher;

/// Type of event, description (interface, OpenAPI, docs), short heading for messages
pub const EVENT_TYPES: &[(&str, &str, &str)] = &[
    ("attendance.report_created", "Meldung abgegeben (krank, Urlaub, später, andere Abholung …)", "Neue Meldung"),
    ("attendance.report_updated", "Meldung geändert", "Meldung geändert"),
    ("attendance.report_cancelled", "Meldung zurückgenommen", "Meldung zurückgenommen"),
    ("event.created", "Termin angelegt", "Termin angelegt"),
    ("event.updated", "Termin geändert", "Termin geändert"),
    ("event.deleted", "Termin gelöscht", "Termin gelöscht"),
    ("task.created", "Aufgabe angelegt", "Aufgabe angelegt"),
    ("task.updated", "Aufgabe geändert (z. B. Status)", "Aufgabe geändert"),
    ("announcement.published", "Mitteilung veröffentlicht", "Mitteilung veröffentlicht"),
    ("duty.signed_up", "Familie hat sich für einen Dienst eingetragen", "Dienst übernommen"),
    ("duty.open_week", "Wochenüberblick (montags): Dienste dieser Woche mit freien Plätzen", "Dienste noch offen"),
    ("admission.received", "Neue Bewerbung über das Formular", "Neue Bewerbung"),
    ("hiring.application_received", "Neue Bewerbung auf eine Stelle (ohne Namen)", "Neue Bewerbung auf eine Stelle"),
    ("webhook.test", "Testereignis (Schaltfläche „Testen“)", "Test"),
];

const MAX_ATTEMPTS: i64 = 8;
const CLAIM_MS: i64 = 2 * 60_000;
const TIMEOUT: Duration = Duration::from_secs(10);
/// 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h
const BACKOFF_MIN: [i64; 7] = [1, 5, 30, 120, 360, 720, 1440];
const KEEP_MS: i64 = 30 * 24 * 3_600_000;
const USER_AGENT: &str = "Bollerwagen-Webhooks/1";

fn backoff_ms(attempts: i64) -> i64 {
    BACKOFF_MIN[(attempts.max(1) as usize - 1).min(BACKOFF_MIN.len() - 1)] * 60_000
}

/// Readable summary for Slack; nothing in it may name children or families
#[derive(Default, Clone, Debug)]
pub struct Summary {
    /// e.g. title of the event or „Gruppe Sonnen“
    pub title: Option<String>,
    /// YYYY-MM-DD, with an end if there is one
    pub date: Option<String>,
    pub end_date: Option<String>,
    /// path in the app, e.g. `/kalender`
    pub path: Option<String>,
}

/// Emits an event: stores the deliveries and starts sending. `only`: just to this webhook, even if it did not
/// subscribe to the type (button „Testen“). Returns the id of the event.
pub async fn emit_event(
    state: &AppState,
    db: &SqlitePool,
    kind: &str,
    data: Value,
    summary: Summary,
    only: Option<i64>,
) -> Result<String, sqlx::Error> {
    let id = store_event(db, &state.app_url, kind, data, &summary, only).await?;
    let (outbox, db) = (state.webhooks.clone(), db.clone());
    tokio::spawn(async move { outbox.flush(&db).await });
    Ok(id)
}

async fn store_event(
    db: &SqlitePool,
    app_url: &str,
    kind: &str,
    data: Value,
    summary: &Summary,
    only: Option<i64>,
) -> Result<String, sqlx::Error> {
    debug_assert!(EVENT_TYPES.iter().any(|e| e.0 == kind), "unknown event type {kind}");
    let (id, now) = (uuid_v4(), iso_now());
    let payload = json!({ "id": id, "type": kind, "occurredAt": now, "data": data }).to_string();
    let hooks: Vec<(i64, String, String, String, bool)> =
        sqlx::query_as("SELECT id, url, events, format, active FROM webhooks ORDER BY id").fetch_all(db).await?;
    for (hook, url, events, format, active) in hooks {
        let wanted = match only {
            Some(o) => o == hook,
            None => active && serde_json::from_str::<Vec<String>>(&events).unwrap_or_default().iter().any(|e| e == "*" || e == kind),
        };
        if !wanted {
            continue;
        }
        let body = if format == "slack" { slack_body(&url, app_url, kind, summary).to_string() } else { payload.clone() };
        sqlx::query("INSERT INTO webhook_deliveries (webhook_id, event_id, event_type, payload, next_attempt_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)")
            .bind(hook)
            .bind(&id)
            .bind(kind)
            .bind(body)
            .bind(&now)
            .execute(db)
            .await?;
    }
    Ok(id)
}

fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    OsRng.fill_bytes(&mut b);
    b[6] = b[6] & 0x0f | 0x40;
    b[8] = b[8] & 0x3f | 0x80;
    let h = hex::encode(b);
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

// --- Format "Slack" -----------------------------------------------------------------

const SLACK_HOST: &str = "hooks.slack.com";

/// Incoming webhook (`/services/…`) or trigger of the Workflow Builder (`/triggers/…`)
#[derive(PartialEq)]
enum SlackKind {
    Incoming,
    Workflow,
}

fn slack_kind(url: &Url) -> Option<SlackKind> {
    match url.path() {
        p if p.starts_with("/triggers/") => Some(SlackKind::Workflow),
        p if p.starts_with("/services/") => Some(SlackKind::Incoming),
        _ => None,
    }
}

/// „12.01.2027“ or „12.01.2027 – 14.01.2027“
fn summary_date(s: &Summary) -> String {
    let german = |d: &str| d.rsplit('-').collect::<Vec<_>>().join(".");
    match (&s.date, &s.end_date) {
        (None, _) => String::new(),
        (Some(d), Some(e)) if e != d => format!("{} – {}", german(d), german(e)),
        (Some(d), _) => german(d),
    }
}

/// Message for Slack; the path decides about the form (Block Kit, or flat values for workflows)
fn slack_body(raw_url: &str, app_url: &str, kind: &str, s: &Summary) -> Value {
    let label = EVENT_TYPES.iter().find(|e| e.0 == kind).map_or(kind, |e| e.2);
    let title = s.title.as_deref().unwrap_or_default().trim();
    let date = summary_date(s);
    let link = format!("{app_url}{}", s.path.as_deref().unwrap_or("/"));
    let join = |parts: [&str; 3]| parts.into_iter().filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" · ");
    let plain = join([label, title, &date]);
    if Url::parse(raw_url).ok().and_then(|u| slack_kind(&u)) == Some(SlackKind::Workflow) {
        // workflows only take flat text values
        return json!({ "event": kind, "label": label, "title": title, "date": date, "url": link, "text": plain });
    }
    // special characters of Slack's mrkdwn
    let esc = |t: &str| t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let line = join([&format!("*{}*", esc(label)), &esc(title), &date]);
    json!({
        "text": plain,
        "blocks": [
            { "type": "section", "text": { "type": "mrkdwn", "text": line } },
            { "type": "context", "elements": [{ "type": "mrkdwn", "text": format!("<{link}|In der App ansehen>") }] },
        ],
    })
}

/// `X-Kita-Signature: t=<Unix time>,v1=<HMAC-SHA256(secret, "t.body")>`; the timestamp protects against replays
fn sign_payload(secret: &str, body: &str, t: i64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("HMAC takes keys of any length");
    mac.update(format!("{t}.{body}").as_bytes());
    format!("t={t},v1={}", hex::encode(mac.finalize().into_bytes()))
}

// --- Checking targets (no access to internal networks) -----------------------------

const INTERNAL: &str = "Adresse zeigt in ein internes Netz";

/// Private, local and reserved ranges. IPv6 forms of IPv4 (`::ffff:…`) count like the IPv4 address; transition
/// networks (NAT64, 6to4) are blocked as a whole, because they can wrap any IPv4 address.
fn is_internal(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || a == 0
                || (a == 100 && (64..128).contains(&b))
                || (a, b, c) == (192, 0, 0)
                || (a == 198 && b & 0xfe == 18)
                || a >= 224
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if s[..5] == [0; 5] && (s[5] == 0xffff || s[5] == 0) {
                let v4 = Ipv4Addr::from((u32::from(s[6]) << 16) | u32::from(s[7]));
                return s[5] == 0 || is_internal(v4.into());
            }
            // fc00::/7 (private networks), fe80::/10 and fec0::/10 (local), ff00::/8 (multicast), 64:ff9b::/16,
            // 2002::/16
            s[0] & 0xfe00 == 0xfc00 || s[0] & 0xff80 == 0xfe80 || s[0] >= 0xff00 || s[..2] == [0x64, 0xff9b] || s[0] == 0x2002
        }
    }
}

/// Checks the address of a webhook when it is saved and before sending; errors as a message people understand.
/// `allow_private`: local development (http and internal targets)
pub fn check_webhook_url(raw: &str, format: &str, allow_private: bool) -> Result<Url, String> {
    let url = Url::parse(raw).ok().filter(|u| u.has_host()).ok_or("Keine gültige Adresse")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Zugangsdaten gehören nicht in die Adresse".into());
    }
    if format == "slack" {
        // always strict: only Slack's own webhook addresses, also in development
        if url.scheme() != "https" || url.host_str() != Some(SLACK_HOST) || url.port().is_some() || slack_kind(&url).is_none() {
            return Err(format!("Für Slack eine Adresse von {SLACK_HOST} angeben (…/services/… oder …/triggers/…)"));
        }
        return Ok(url);
    }
    if url.scheme() != "https" && !(allow_private && url.scheme() == "http") {
        return Err("Nur https-Adressen sind erlaubt".into());
    }
    Ok(url)
}

/// Resolver that refuses internal addresses
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if addrs.is_empty() || addrs.iter().any(|a| is_internal(a.ip())) {
                return Err(INTERNAL.into());
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

// --- Outbox ------------------------------------------------------------------------

/// Test server: records webhooks and accepts them (`/api/__test/outbound`)
pub struct Recorder {
    pub calls: Mutex<Vec<Value>>,
    /// the answer of every receiver
    pub status: AtomicU16,
}

impl Default for Recorder {
    fn default() -> Self {
        Self { calls: Mutex::default(), status: AtomicU16::new(200) }
    }
}

pub struct Outbox {
    client: reqwest::Client,
    allow_private: bool,
    recorder: Option<Arc<Recorder>>,
    flusher: Flusher,
}

/// a delivery that is due, with its webhook
#[derive(sqlx::FromRow)]
struct Due {
    id: i64,
    event_id: String,
    event_type: String,
    payload: String,
    attempts: i64,
    url: String,
    secret: String,
    format: String,
    active: bool,
}

impl Outbox {
    /// `allow_private`: targets in one's own network and http (development or `WEBHOOKS_ALLOW_PRIVATE=1`)
    pub fn new(allow_private: bool, recorder: Option<Arc<Recorder>>) -> Self {
        // without a proxy from the environment: it would resolve the name itself, past the check
        let mut client =
            reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().timeout(TIMEOUT).user_agent(USER_AGENT);
        if !allow_private {
            client = client.dns_resolver(Arc::new(PublicOnly));
        }
        Self { client: client.build().expect("HTTP client"), allow_private, recorder, flusher: Flusher::new() }
    }

    pub fn recorder(&self) -> Option<&Arc<Recorder>> {
        self.recorder.as_ref()
    }

    /// Address for a new or changed webhook
    pub fn check_url(&self, raw: &str, format: &str) -> Result<Url, String> {
        check_webhook_url(raw, format, self.allow_private)
    }

    pub fn busy(&self) -> bool {
        self.flusher.is_running()
    }

    /// Sends everything that is due; if a run is going on, once more after it (and waits for that)
    pub async fn flush(&self, db: &SqlitePool) {
        self.flusher
            .run(|| async {
                if let Err(err) = self.send_due(db).await {
                    tracing::error!(%err, "Webhook outbox: database");
                }
            })
            .await;
    }

    async fn send_due(&self, db: &SqlitePool) -> Result<(), sqlx::Error> {
        let due: Vec<Due> = sqlx::query_as(
            "SELECT d.id, d.event_id, d.event_type, d.payload, d.attempts, h.url, h.secret, h.format, h.active \
             FROM webhook_deliveries d JOIN webhooks h ON h.id = d.webhook_id \
             WHERE d.delivered_at IS NULL AND d.failed_at IS NULL AND d.next_attempt_at <= ?1 AND (d.claimed_until IS NULL OR d.claimed_until < ?1) ORDER BY d.id LIMIT 50",
        )
        .bind(iso_now())
        .fetch_all(db)
        .await?;
        for d in due {
            // claim it; another process may be delivering it right now
            let claimed = sqlx::query("UPDATE webhook_deliveries SET claimed_until = ?1 WHERE id = ?2 AND delivered_at IS NULL AND (claimed_until IS NULL OR claimed_until < ?3)")
                .bind(iso_ms(now_ms() + CLAIM_MS))
                .bind(d.id)
                .bind(iso_now())
                .execute(db)
                .await?;
            if claimed.rows_affected() == 0 {
                continue;
            }
            let attempts = d.attempts + 1;
            let (status, error) = match self.deliver(&d).await {
                Ok(s) if (200..300).contains(&s) => {
                    sqlx::query("UPDATE webhook_deliveries SET delivered_at = ?, attempts = ?, last_status = ?, last_error = NULL, claimed_until = NULL WHERE id = ?")
                        .bind(iso_now())
                        .bind(attempts)
                        .bind(s)
                        .bind(d.id)
                        .execute(db)
                        .await?;
                    continue;
                }
                Ok(s) => (Some(s), format!("Antwort {s}")),
                Err(e) => (None, e),
            };
            let last = attempts >= MAX_ATTEMPTS || !d.active;
            sqlx::query(
                "UPDATE webhook_deliveries SET attempts = ?1, last_status = ?2, last_error = ?3, claimed_until = NULL, \
                 failed_at = CASE WHEN ?4 THEN ?5 ELSE failed_at END, next_attempt_at = CASE WHEN ?4 THEN next_attempt_at ELSE ?6 END WHERE id = ?7",
            )
            .bind(attempts)
            .bind(status)
            .bind(error.chars().take(300).collect::<String>())
            .bind(last)
            .bind(iso_now())
            .bind(iso_ms(now_ms() + backoff_ms(attempts)))
            .bind(d.id)
            .execute(db)
            .await?;
        }
        Ok(())
    }

    /// Status of the answer, or the reason why none came
    async fn deliver(&self, d: &Due) -> Result<u16, String> {
        // webhook switched off: only test events still go out
        if !d.active && d.event_type != "webhook.test" {
            return Err("Webhook ist ausgeschaltet".into());
        }
        let url = check_webhook_url(&d.url, &d.format, self.allow_private)?;
        // an address instead of a name: the resolver is not asked then
        let literal: Option<IpAddr> = url.host_str().and_then(|h| h.trim_start_matches('[').trim_end_matches(']').parse().ok());
        if !self.allow_private && literal.is_some_and(is_internal) {
            return Err(INTERNAL.into());
        }
        let mut headers = vec![("content-type", "application/json".to_string())];
        if d.format != "slack" {
            headers.push(("x-kita-event", d.event_type.clone()));
            headers.push(("x-kita-delivery", d.event_id.clone()));
            headers.push(("x-kita-signature", sign_payload(&d.secret, &d.payload, now_ms() / 1000)));
        }
        if let Some(r) = &self.recorder {
            let mut h: serde_json::Map<String, Value> = headers.into_iter().map(|(k, v)| (k.into(), v.into())).collect();
            h.insert("user-agent".into(), USER_AGENT.into());
            r.calls.lock().expect("recorder").push(json!({ "url": url.as_str(), "headers": h, "body": d.payload }));
            return Ok(r.status.load(Ordering::SeqCst));
        }
        let mut req = self.client.post(url).body(d.payload.clone());
        for (k, v) in headers {
            req = req.header(k, v);
        }
        req.send().await.map(|r| r.status().as_u16()).map_err(|e| root_cause(&e.without_url()))
    }
}

/// innermost cause of an error ("error sending request" alone helps nobody in the list of deliveries)
fn root_cause(e: &dyn std::error::Error) -> String {
    let mut cur = e;
    while let Some(next) = cur.source() {
        cur = next;
    }
    cur.to_string()
}

/// Scheduler: deletes finished deliveries after 30 days
pub async fn prune(db: &SqlitePool) -> Result<u64, sqlx::Error> {
    let r = sqlx::query("DELETE FROM webhook_deliveries WHERE delivered_at < ?1 OR failed_at < ?1")
        .bind(iso_ms(now_ms() - KEEP_MS))
        .execute(db)
        .await?;
    Ok(r.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        crate::db::open(":memory:", &m).await.unwrap()
    }

    async fn hook(db: &SqlitePool, url: &str, events: &str, format: &str, active: bool) -> i64 {
        sqlx::query_scalar("INSERT INTO webhooks (name, url, secret, events, format, active, created_at) VALUES ('x', ?, 'whsec_test', ?, ?, ?, '2027-01-01') RETURNING id")
            .bind(url)
            .bind(events)
            .bind(format)
            .bind(active)
            .fetch_one(db)
            .await
            .unwrap()
    }

    type State = (i64, Option<i64>, Option<String>, bool, bool);
    async fn state(db: &SqlitePool) -> Vec<State> {
        sqlx::query_as(
            "SELECT attempts, last_status, last_error, delivered_at IS NOT NULL, failed_at IS NOT NULL FROM webhook_deliveries ORDER BY id",
        )
        .fetch_all(db)
        .await
        .unwrap()
    }

    #[test]
    fn internal_addresses() {
        for ip in [
            "10.1.2.3",
            "127.0.0.1",
            "0.0.0.0",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "100.64.0.1",
            "192.0.0.1",
            "198.19.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:7f00:1",
            "::ffff:a00:1",
            "::7f00:1",
            "fc00::1",
            "fdff::1",
            "fe80::1",
            "febf::1",
            "fec0::1",
            "ff02::1",
            "64:ff9b::7f00:1",
            "2002:7f00:1::",
        ] {
            assert!(is_internal(ip.parse().unwrap()), "{ip}");
        }
        for ip in
            ["1.1.1.1", "172.32.0.1", "100.128.0.1", "198.20.0.1", "223.1.1.1", "2606:4700::1111", "2001:4860:4860::8888", "::ffff:1.1.1.1"]
        {
            assert!(!is_internal(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn allowed_urls() {
        let ok = |u: &str, f: &str, p: bool| check_webhook_url(u, f, p).is_ok();
        assert!(ok("https://example.org/hook", "standard", false));
        assert!(!ok("http://example.org/hook", "standard", false));
        assert!(ok("http://localhost:5678/x", "standard", true));
        for bad in ["ftp://example.org", "no url", "https://a:b@example.org", "mailto:x@example.org"] {
            assert!(!ok(bad, "standard", true), "{bad}");
        }
        assert!(ok("https://hooks.slack.com/services/T0/B0/x", "slack", false));
        for bad in [
            "https://hooks.slack.com/other/x",
            "https://example.org/services/x",
            "http://hooks.slack.com/services/x",
            "https://hooks.slack.com:8443/services/x",
        ] {
            assert!(!ok(bad, "slack", true), "{bad}");
        }
    }

    #[test]
    fn slack_messages_and_signature() {
        let s = Summary {
            title: Some(" Fest <A&B> ".into()),
            date: Some("2027-01-12".into()),
            end_date: Some("2027-01-14".into()),
            path: Some("/kalender".into()),
        };
        let b = slack_body("https://hooks.slack.com/services/T/B/x", "https://kita.example", "event.created", &s);
        assert_eq!(b["text"], "Termin angelegt · Fest <A&B> · 12.01.2027 – 14.01.2027");
        assert_eq!(b["blocks"][0]["text"]["text"], "*Termin angelegt* · Fest &lt;A&amp;B&gt; · 12.01.2027 – 14.01.2027");
        assert_eq!(b["blocks"][1]["elements"][0]["text"], "<https://kita.example/kalender|In der App ansehen>");
        let w = slack_body("https://hooks.slack.com/triggers/T/1/x", "https://kita.example", "webhook.test", &Summary::default());
        assert_eq!(
            w,
            json!({ "event": "webhook.test", "label": "Test", "title": "", "date": "", "url": "https://kita.example/", "text": "Test" })
        );
        // a fixed value: receivers check signatures in this format
        assert_eq!(
            sign_payload("whsec_test", r#"{"a":1}"#, 1_700_000_000),
            "t=1700000000,v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789"
        );
        let id = uuid_v4();
        assert!(id.len() == 36 && &id[14..15] == "4" && "89ab".contains(&id[19..20]), "{id}");
    }

    #[tokio::test]
    async fn only_subscribed_hooks_get_the_event() {
        let db = db().await;
        let recorder = Arc::new(Recorder::default());
        let out = Outbox::new(true, Some(recorder.clone()));
        hook(&db, "https://example.org/all", r#"["*"]"#, "standard", true).await;
        hook(&db, "https://example.org/other", r#"["task.created"]"#, "standard", true).await;
        let off = hook(&db, "https://example.org/off", r#"["*"]"#, "standard", false).await;
        hook(&db, "https://hooks.slack.com/services/T/B/x", r#"["event.created"]"#, "slack", true).await;
        let id =
            store_event(&db, "https://kita.example", "event.created", json!({ "eventId": 7 }), &Summary::default(), None).await.unwrap();
        out.flush(&db).await;
        let calls = std::mem::take(&mut *recorder.calls.lock().unwrap());
        assert_eq!(
            calls.iter().map(|c| c["url"].as_str().unwrap()).collect::<Vec<_>>(),
            ["https://example.org/all", "https://hooks.slack.com/services/T/B/x"]
        );
        let body: Value = serde_json::from_str(calls[0]["body"].as_str().unwrap()).unwrap();
        assert_eq!((&body["id"], &body["type"], &body["data"]), (&json!(id), &json!("event.created"), &json!({ "eventId": 7 })));
        assert_eq!(calls[0]["headers"]["x-kita-delivery"], json!(id));
        // Slack gets no signature
        assert!(calls[1]["headers"].get("x-kita-signature").is_none());
        assert_eq!(state(&db).await, vec![(1, Some(200), None, true, false); 2]);
        // testing also works with a webhook that is switched off; other events fail there for good
        store_event(&db, "", "webhook.test", json!({}), &Summary::default(), Some(off)).await.unwrap();
        store_event(&db, "", "task.updated", json!({}), &Summary::default(), Some(off)).await.unwrap();
        out.flush(&db).await;
        assert_eq!(recorder.calls.lock().unwrap().len(), 1);
        let s = state(&db).await;
        assert!(s[2].3 && s[3].4, "{s:?}");
        // clean-up: only old ones
        assert_eq!(prune(&db).await.unwrap(), 0);
        sqlx::query("UPDATE webhook_deliveries SET delivered_at = '2020-01-01T00:00:00.000Z' WHERE id = 1").execute(&db).await.unwrap();
        assert_eq!(prune(&db).await.unwrap(), 1);
    }

    /// Receiver on 127.0.0.1 that answers with `status` and counts the requests
    async fn receiver(status: &'static str) -> (u16, Arc<std::sync::atomic::AtomicUsize>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (port, hits) = (l.local_addr().unwrap().port(), Arc::new(std::sync::atomic::AtomicUsize::new(0)));
        let n = hits.clone();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                n.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let _ = s.read(&mut [0; 4096]).await;
                let _ = s
                    .write_all(
                        format!("HTTP/1.1 {status}\r\nlocation: http://127.0.0.1:1/\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                            .as_bytes(),
                    )
                    .await;
            }
        });
        (port, hits)
    }

    #[tokio::test]
    async fn retries_and_never_reaches_internal_targets() {
        let db = db().await;
        let (port, hits) = receiver("302 Found").await;
        let count = || hits.load(std::sync::atomic::Ordering::SeqCst);
        hook(&db, &format!("http://localhost:{port}/x"), r#"["*"]"#, "standard", true).await;
        store_event(&db, "", "webhook.test", json!({}), &Summary::default(), None).await.unwrap();
        // development: arrives, redirects are not followed, next attempt later
        let dev = Outbox::new(true, None);
        dev.flush(&db).await;
        assert_eq!((count(), state(&db).await), (1, vec![(1, Some(302), Some("Antwort 302".into()), false, false)]));
        dev.flush(&db).await;
        assert_eq!(count(), 1);
        // production: the name resolves to 127.0.0.1, the connection is never made
        let live = Outbox::new(false, None);
        for (url, attempts) in [
            (format!("https://localhost:{port}/x"), 2),
            (format!("https://127.0.0.1:{port}/x"), 3),
            (format!("https://[::ffff:127.0.0.1]:{port}/x"), 8),
        ] {
            sqlx::query("UPDATE webhooks SET url = ?").bind(url).execute(&db).await.unwrap();
            sqlx::query("UPDATE webhook_deliveries SET next_attempt_at = '2020', attempts = ?")
                .bind(attempts - 1)
                .execute(&db)
                .await
                .unwrap();
            live.flush(&db).await;
            assert_eq!(state(&db).await, [(attempts, None, Some(INTERNAL.into()), false, attempts == MAX_ATTEMPTS)]);
        }
        assert_eq!(count(), 1);
    }

    #[test]
    fn growing_intervals() {
        assert_eq!([1, 2, 3, 4, 5, 6, 7, 8].map(|a| backoff_ms(a) / 60_000), [1, 5, 30, 120, 360, 720, 1440, 1440]);
    }
}
