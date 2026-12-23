//! Mail (ADR 6).
//!
//! The areas only put mails into the outbox (`mail_outbox`, [`enqueue`]). It sends at once and tries again after errors, 1,
//! 2, 4 … minutes later, at most 6 hours, 8 times (`fundament_mail::outbox`). Each mail is claimed before it is sent, so
//! that during an update only one of two processes sends it. Afterwards its text is deleted (sign-in links, personal data).
//!
//! Sent by SMTP (`SMTP_URL`), otherwise by the relay of the hosting platform, otherwise in development into the
//! development mailbox, in production not at all. All mails get sender name, reply address, footer and HTML from the
//! profile of the kita.

use std::collections::HashSet;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub use fundament_mail::Mail;
use fundament_mail::outbox::{Flusher, RetryPolicy};
use serde_json::{Value, json};
use sqlx::SqlitePool;

use crate::product::{self, ProductMail, RelaySend};

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Error with a hint for the outbox: `retry_after` not before then (429), `permanent` not again (400 from the relay)
#[derive(Debug, Clone, PartialEq)]
pub struct SendError {
    pub message: String,
    pub retry_after: Option<Duration>,
    pub permanent: bool,
}

impl SendError {
    pub fn temporary(message: impl Into<String>) -> Self {
        Self { message: message.into(), retry_after: None, permanent: false }
    }
}

pub trait Sender: Send + Sync {
    fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>>;
}

/// SMTP, development mailbox and "not set up" from fundament: every error is tried again (only the relay knows permanent
/// ones)
pub struct Fundament<M>(pub M);

impl<M: fundament_mail::Mailer> Sender for Fundament<M> {
    fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
        Box::pin(async move { self.0.send(mail).await.map_err(|e| SendError::temporary(e.to_string())) })
    }
}

/// Collects mails in memory (test server, `/api/__test/mails`)
#[derive(Default)]
pub struct MemoryMailer {
    sent: Mutex<Vec<Mail>>,
}

impl MemoryMailer {
    pub fn sent(&self) -> Vec<Mail> {
        self.sent.lock().expect("mailbox").clone()
    }
    pub fn clear(&self) {
        self.sent.lock().expect("mailbox").clear();
    }
}

impl Sender for MemoryMailer {
    fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
        Box::pin(async move {
            self.sent.lock().expect("mailbox").push(mail.clone());
            Ok(())
        })
    }
}

/// Development mailbox: prints mails to the console and keeps the last 50 with their time for `/api/dev/mails`. Never in
/// production.
#[derive(Default)]
pub struct DevMailbox {
    console: fundament_mail::DevMailbox,
    mails: Mutex<(u64, Vec<Value>)>,
}

impl DevMailbox {
    /// newest first, optionally only to one address
    pub fn list(&self, to: Option<&str>) -> Vec<Value> {
        let g = self.mails.lock().expect("mailbox");
        g.1.iter().filter(|m| to.is_none_or(|t| m["to"].as_array().is_some_and(|a| a.iter().any(|x| x == t)))).cloned().collect()
    }
}

impl Sender for DevMailbox {
    fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
        Box::pin(async move {
            let _ = fundament_mail::Mailer::send(&self.console, mail).await;
            let mut g = self.mails.lock().expect("mailbox");
            g.0 += 1;
            let mut v = mail_json(mail);
            v["id"] = json!(g.0);
            v["sentAt"] = json!(crate::iso_now());
            g.1.insert(0, v);
            g.1.truncate(50);
            Ok(())
        })
    }
}

/// Fields without a value are left out
pub fn mail_json(m: &Mail) -> Value {
    let mut v = json!({ "to": m.to, "subject": m.subject, "text": m.text });
    for (k, val) in [("html", &m.html), ("fromName", &m.from_name), ("replyTo", &m.reply_to)] {
        if let Some(s) = val {
            v[k] = json!(s);
        }
    }
    v
}

/// The platform's mail access from its last answer to a heartbeat
pub type RelayAccess = Arc<dyn Fn() -> Option<ProductMail> + Send + Sync>;

/// Sends through the relay of the hosting platform, which sets the sender. Addresses it reports as undeliverable get
/// nothing (only their number goes to the log). 207 counts as sent.
pub struct RelayMailer {
    pub access: RelayAccess,
    pub client: reqwest::Client,
}

impl Sender for RelayMailer {
    fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
        Box::pin(async move {
            let Some(relay) = (self.access)() else {
                return Err(SendError::temporary("No mail token from the platform yet, sending later"));
            };
            let blocked: HashSet<&str> = relay.undeliverable.iter().map(|u| u.address.as_str()).collect();
            let to: Vec<String> = mail.to.iter().filter(|a| !blocked.contains(product::address_hash(a).as_str())).cloned().collect();
            if to.len() < mail.to.len() {
                tracing::info!(skipped = mail.to.len() - to.len(), "Mail relay: undeliverable addresses left out");
            }
            if to.is_empty() {
                return Ok(());
            }
            let req = RelaySend {
                to,
                subject: mail.subject.clone(),
                text: mail.text.clone(),
                html: mail.html.clone(),
                reply_to: mail.reply_to.clone(),
            };
            if let Err(field) = req.validate() {
                return Err(SendError {
                    message: format!("The mail does not fit the relay ({field})"),
                    retry_after: None,
                    permanent: true,
                });
            }
            let res = self
                .client
                .post(format!("{}/v1/send", relay.relay_url.trim_end_matches('/')))
                .bearer_auth(&relay.token)
                .json(&req)
                .timeout(Duration::from_secs(30))
                .send()
                .await
                .map_err(|e| SendError::temporary(format!("Mail relay not reachable: {}", e.without_url())))?;
            let status = res.status().as_u16();
            if status == 202 {
                return Ok(());
            }
            let retry = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok());
            let body: Value = res.json().await.unwrap_or(Value::Null);
            if status == 207 {
                let failed = body["results"].as_array().map(|r| r.iter().filter(|x| !x["error"].is_null()).count());
                tracing::warn!(failed, recipients = req.to.len(), "Mail relay: not delivered to all recipients");
                return Ok(());
            }
            let message = format!("Mail relay {status}: {}", body["error"].as_str().unwrap_or("error"));
            Err(match status {
                429 => SendError {
                    message,
                    retry_after: retry.filter(|s| *s > 0).map(|s| Duration::from_secs(s.min(24 * 3600))),
                    permanent: false,
                },
                400 => SendError { message, retry_after: None, permanent: true },
                _ => SendError::temporary(message),
            })
        })
    }
}

/// What mails need to know about the kita (its profile)
#[derive(Debug, Clone, Default)]
pub struct Brand {
    pub name: String,
    pub street: Option<String>,
    pub postal_code: Option<String>,
    pub city: Option<String>,
    pub phone: Option<String>,
    pub email: Option<String>,
    pub website: Option<String>,
    /// where the app is reached; not from the profile but from the settings of the server
    pub app_url: String,
}

fn non_empty(v: &Option<String>) -> Option<&str> {
    v.as_deref().filter(|s| !s.is_empty())
}

/// Footer: name, address, contact; only what the profile has
pub fn footer(b: &Brand) -> Vec<String> {
    let join = |parts: Vec<Option<&str>>, sep: &str| parts.into_iter().flatten().collect::<Vec<_>>().join(sep);
    let place = join(vec![non_empty(&b.postal_code), non_empty(&b.city)], " ");
    let address = join(vec![non_empty(&b.street), Some(place.as_str()).filter(|s| !s.is_empty())], ", ");
    let contact = join(vec![non_empty(&b.phone), non_empty(&b.email), non_empty(&b.website)], " · ");
    [b.name.clone(), address, contact].into_iter().filter(|s| !s.is_empty()).collect()
}

/// Sender name, reply address, footer and HTML
pub fn branded(mail: &Mail, b: &Brand) -> Mail {
    let lines = footer(b);
    Mail {
        to: mail.to.clone(),
        subject: mail.subject.clone(),
        text: format!("{}\n\n-- \n{}", mail.text, lines.join("\n")),
        html: Some(mail.html.clone().unwrap_or_else(|| crate::mail_html::render(&b.name, &mail.text, &lines, &b.app_url))),
        from_name: mail.from_name.clone().or_else(|| Some(b.name.clone())),
        reply_to: mail.reply_to.clone().or_else(|| non_empty(&b.email).map(String::from)),
    }
}

pub async fn load_brand(db: &SqlitePool) -> Result<Brand, sqlx::Error> {
    type Row = (String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = sqlx::query_as("SELECT name, street, postal_code, city, phone, email, website FROM kita_profile WHERE id = 1")
        .fetch_optional(db)
        .await?;
    Ok(row.map_or_else(
        || Brand { name: "Kita".into(), ..Brand::default() },
        |r| Brand { name: r.0, street: r.1, postal_code: r.2, city: r.3, phone: r.4, email: r.5, website: r.6, app_url: String::new() },
    ))
}

// ---------- Outbox ----------

fn iso_in(d: Duration) -> String {
    let ms = i64::try_from(d.as_millis()).unwrap_or(i64::MAX / 2);
    jiff::Timestamp::from_millisecond(crate::now_ms().saturating_add(ms))
        .unwrap_or(jiff::Timestamp::MAX)
        .strftime("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string()
}

pub struct Outbox {
    /// APP_URL, for the links in the HTML version
    app_url: String,
    sender: Arc<dyn Sender>,
    flusher: Flusher,
    policy: RetryPolicy,
}

impl Outbox {
    pub fn new(sender: Arc<dyn Sender>) -> Self {
        Self { app_url: String::new(), sender, flusher: Flusher::new(), policy: RetryPolicy::default() }
    }

    pub fn at(mut self, app_url: &str) -> Self {
        self.app_url = app_url.to_string();
        self
    }

    /// Sends everything due; if a round is running, one more follows it (and is waited for)
    pub async fn flush(&self, db: &SqlitePool) {
        self.flusher
            .run(|| async {
                if let Err(err) = self.send_due(db).await {
                    tracing::error!(%err, "Mail outbox: database");
                }
            })
            .await;
    }

    async fn send_due(&self, db: &SqlitePool) -> Result<(), sqlx::Error> {
        let now = crate::iso_now();
        type Row = (i64, String, Option<String>, String, String, i64);
        let due: Vec<Row> = sqlx::query_as(
            "SELECT id, to_address, from_name, subject, body, attempts FROM mail_outbox WHERE sent_at IS NULL AND next_attempt_at <= ?1 \
             AND attempts <= ?2 AND (claimed_until IS NULL OR claimed_until < ?1) ORDER BY id LIMIT 100",
        )
        .bind(&now)
        .bind(i64::from(self.policy.max_attempts) - 1)
        .fetch_all(db)
        .await?;
        if due.is_empty() {
            return Ok(());
        }
        let brand = Brand { app_url: self.app_url.clone(), ..load_brand(db).await? };
        for (id, to, from_name, subject, body, attempts) in due {
            // claim it; another process may be sending it right now
            let claimed = sqlx::query("UPDATE mail_outbox SET claimed_until = ?1 WHERE id = ?2 AND sent_at IS NULL AND (claimed_until IS NULL OR claimed_until < ?3)")
                .bind(iso_in(self.policy.claim))
                .bind(id)
                .bind(crate::iso_now())
                .execute(db)
                .await?
                .rows_affected();
            if claimed == 0 {
                continue;
            }
            let mail = branded(&Mail { to: vec![to], subject, text: body, from_name, ..Mail::default() }, &brand);
            match self.sender.send(&mail).await {
                Ok(()) => {
                    sqlx::query(
                        "UPDATE mail_outbox SET sent_at = ?, attempts = ?, last_error = NULL, body = '', claimed_until = NULL WHERE id = ?",
                    )
                    .bind(crate::iso_now())
                    .bind(attempts + 1)
                    .bind(id)
                    .execute(db)
                    .await?;
                }
                Err(e) => {
                    let attempts = if e.permanent { i64::from(self.policy.max_attempts) } else { attempts + 1 };
                    let backoff = self.policy.backoff(u32::try_from(attempts).unwrap_or(u32::MAX));
                    let wait = backoff.max(e.retry_after.unwrap_or_default());
                    // without the address (personal data): the mail can be found in the outbox by its id
                    tracing::warn!(mail_id = id, attempts, err = %e.message, "Sending a mail failed");
                    sqlx::query(
                        "UPDATE mail_outbox SET attempts = ?, last_error = ?, next_attempt_at = ?, claimed_until = NULL WHERE id = ?",
                    )
                    .bind(attempts)
                    .bind(e.message.chars().take(500).collect::<String>())
                    .bind(iso_in(wait))
                    .bind(id)
                    .execute(db)
                    .await?;
                }
            }
        }
        Ok(())
    }

    /// Is a round running? (for stopping)
    pub fn busy(&self) -> bool {
        self.flusher.is_running()
    }

    /// Deletes sent entries after 30 days, finally failed ones with their text after 7 days
    pub async fn prune(&self, db: &SqlitePool) -> Result<(u64, u64), sqlx::Error> {
        let ago = |d: Duration| {
            let ms = i64::try_from(d.as_millis()).unwrap_or(0);
            jiff::Timestamp::from_millisecond(crate::now_ms() - ms).expect("time").strftime("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
        };
        let sent = sqlx::query("DELETE FROM mail_outbox WHERE sent_at IS NOT NULL AND sent_at < ?")
            .bind(ago(self.policy.keep_sent))
            .execute(db)
            .await?
            .rows_affected();
        let failed = sqlx::query("DELETE FROM mail_outbox WHERE sent_at IS NULL AND attempts >= ? AND next_attempt_at < ?")
            .bind(i64::from(self.policy.max_attempts))
            .bind(ago(self.policy.keep_failed))
            .execute(db)
            .await?
            .rows_affected();
        Ok((sent, failed))
    }
}

/// Puts a mail into the outbox (also plain ones such as the sign-in link); the caller starts sending
pub async fn enqueue(db: &SqlitePool, to: &str, subject: &str, text: &str) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO mail_outbox (to_address, subject, body, next_attempt_at) VALUES (?, ?, ?, ?)")
        .bind(to)
        .bind(subject)
        .bind(text)
        .bind(crate::iso_now())
        .execute(db)
        .await?;
    Ok(())
}

/// The sender and, only in development, the mailbox for `/api/dev/mails`
pub type Senders = (Arc<dyn Sender>, Option<Arc<DevMailbox>>);

pub fn sender_from_env(production: bool, relay: Option<RelayAccess>, client: &reqwest::Client) -> Result<Senders, String> {
    let url = std::env::var("SMTP_URL").ok().filter(|v| !v.trim().is_empty());
    if let Some(url) = url {
        let config = fundament_mail::smtp::SmtpConfig::from_url(&url).map_err(|e| format!("SMTP_URL: {e}"))?;
        let from = std::env::var("MAIL_FROM").unwrap_or_else(|_| "Kita-Verwaltung <kita@localhost>".into());
        return Ok((Arc::new(Fundament(fundament_mail::SmtpMailer::new(config, from))), None));
    }
    if let Some(access) = relay {
        return Ok((Arc::new(RelayMailer { access, client: client.clone() }), None));
    }
    if !production {
        let dev = Arc::new(DevMailbox::default());
        return Ok((dev.clone(), Some(dev)));
    }
    tracing::warn!("SMTP_URL is missing: in production no mails are sent, not even sign-in links. Please set up SMTP.");
    Ok((Arc::new(Fundament(fundament_mail::Unconfigured)), None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn brand_from_profile() {
        let b = Brand {
            name: "Kita Sonne".into(),
            street: Some("Hauptstr. 1".into()),
            postal_code: Some("12345".into()),
            city: Some("Berlin".into()),
            phone: Some("030 123".into()),
            email: Some("info@sonne.example".into()),
            website: None,
            app_url: String::new(),
        };
        let m = branded(&Mail { to: vec!["a@example.org".into()], subject: "Test".into(), text: "Hallo".into(), ..Mail::default() }, &b);
        assert_eq!(m.from_name.as_deref(), Some("Kita Sonne"));
        assert_eq!(m.reply_to.as_deref(), Some("info@sonne.example"));
        assert_eq!(m.text, "Hallo\n\n-- \nKita Sonne\nHauptstr. 1, 12345 Berlin\n030 123 · info@sonne.example");
        assert!(m.html.unwrap().contains("Hauptstr. 1, 12345 Berlin<br>030 123 · info@sonne.example"));
        let only = Brand { name: "Kita Sonne".into(), ..Brand::default() };
        assert_eq!(footer(&only), vec!["Kita Sonne".to_string()]);
        assert_eq!(branded(&Mail::default(), &only).reply_to, None);
    }

    struct Failing(Mutex<Vec<SendError>>);
    impl Sender for Failing {
        fn send<'a>(&'a self, _: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
            Box::pin(async move { self.0.lock().unwrap().pop().map_or(Ok(()), Err) })
        }
    }

    async fn db() -> SqlitePool {
        let m = crate::db::Migrations::load(&crate::db::default_migrations_dir()).unwrap();
        crate::db::open(":memory:", &m).await.unwrap()
    }

    #[tokio::test]
    async fn outbox_retries_waits_for_retry_after_and_gives_up_on_400() {
        let db = db().await;
        let errors = vec![
            SendError { message: "Mail relay 400".into(), retry_after: None, permanent: true },
            SendError { message: "Mail relay 429".into(), retry_after: Some(Duration::from_secs(3 * 3600)), permanent: false },
        ];
        let outbox = Outbox::new(Arc::new(Failing(Mutex::new(errors))));
        enqueue(&db, "x@test.local", "Hallo", "Text").await.unwrap();
        outbox.flush(&db).await;
        let (attempts, next, err): (i64, String, String) =
            sqlx::query_as("SELECT attempts, next_attempt_at, last_error FROM mail_outbox").fetch_one(&db).await.unwrap();
        assert_eq!((attempts, err.as_str()), (1, "Mail relay 429"));
        let wait = next.parse::<jiff::Timestamp>().unwrap().as_millisecond() - crate::now_ms();
        assert!(wait > (2.9 * 3600.0 * 1000.0) as i64, "retry-after instead of 1 min");
        // not due yet: no new attempt
        outbox.flush(&db).await;
        assert_eq!(sqlx::query_scalar::<_, i64>("SELECT attempts FROM mail_outbox").fetch_one(&db).await.unwrap(), 1);
        sqlx::query("UPDATE mail_outbox SET next_attempt_at = '1970-01-01T00:00:00.000Z'").execute(&db).await.unwrap();
        outbox.flush(&db).await;
        let (attempts, sent): (i64, Option<String>) =
            sqlx::query_as("SELECT attempts, sent_at FROM mail_outbox").fetch_one(&db).await.unwrap();
        assert_eq!((attempts, sent), (8, None), "400: final at once");
        // from then on no attempt, even when due
        sqlx::query("UPDATE mail_outbox SET next_attempt_at = '1970-01-01T00:00:00.000Z'").execute(&db).await.unwrap();
        outbox.flush(&db).await;
        assert_eq!(sqlx::query_scalar::<_, i64>("SELECT attempts FROM mail_outbox").fetch_one(&db).await.unwrap(), 8);
        assert_eq!(outbox.prune(&db).await.unwrap(), (0, 1));
    }

    #[tokio::test]
    async fn sent_mail_loses_its_body() {
        let db = db().await;
        let mem = Arc::new(MemoryMailer::default());
        let outbox = Outbox::new(mem.clone());
        enqueue(&db, "x@test.local", "Hallo", "Geheimer Link").await.unwrap();
        outbox.flush(&db).await;
        assert_eq!(mem.sent().len(), 1);
        assert_eq!(mem.sent()[0].from_name.as_deref(), Some("Kita"));
        let body: String = sqlx::query_scalar("SELECT body FROM mail_outbox").fetch_one(&db).await.unwrap();
        assert_eq!(body, "");
    }

    /// Two processes for a moment, during an update
    #[tokio::test]
    async fn two_outboxes_send_each_mail_once_and_respect_claims() {
        struct Slow(MemoryMailer);
        impl Sender for Slow {
            fn send<'a>(&'a self, mail: &'a Mail) -> BoxFut<'a, Result<(), SendError>> {
                Box::pin(async move {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                    self.0.send(mail).await
                })
            }
        }
        let db = db().await;
        let sender = Arc::new(Slow(MemoryMailer::default()));
        let (a, b) = (Outbox::new(sender.clone()), Outbox::new(sender.clone()));
        for i in 0..10 {
            enqueue(&db, &format!("p{i}@test.local"), "Hallo", "Text").await.unwrap();
        }
        tokio::join!(a.flush(&db), b.flush(&db));
        let mut to: Vec<String> = sender.0.sent().into_iter().flat_map(|m| m.to).collect();
        to.sort();
        assert_eq!(to, (0..10).map(|i| format!("p{i}@test.local")).collect::<Vec<_>>());

        // claimed by a process that died while sending: waits until the claim has run out
        enqueue(&db, "last@test.local", "Hallo", "Text").await.unwrap();
        let claim = async |until: String| {
            sqlx::query("UPDATE mail_outbox SET claimed_until = ? WHERE to_address = 'last@test.local'")
                .bind(until)
                .execute(&db)
                .await
                .unwrap()
        };
        claim(iso_in(Duration::from_secs(60))).await;
        a.flush(&db).await;
        assert_eq!(sender.0.sent().len(), 10);
        claim("1970-01-01T00:00:00.000Z".into()).await;
        a.flush(&db).await;
        assert_eq!(sender.0.sent().len(), 11);
    }
}
