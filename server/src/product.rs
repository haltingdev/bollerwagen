//! Heartbeat to the hosting platform, contract version 2 of the product interface (`docs/spec/product-interface.md`;
//! the numbers in brackets below are its sections). Optional (ADR 20).
//!
//! Switched on by `<PREFIX>_HEARTBEAT_URL`; `<PREFIX>_INSTANCE_ID` and `<PREFIX>_HEARTBEAT_KEYS` are then needed,
//! too. The prefix is the platform's and comes from `PLATFORM_PREFIX` (`environment::platform_var`). The answer only brings the access for mail. Checked against the test vectors in
//! `docs/spec/vectors/product-v2.json`.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::AppState;

pub const CONTRACT_VERSION: u32 = 2;
const URL: &str = "HEARTBEAT_URL";
const INSTANCE: &str = "INSTANCE_ID";
const KEYS: &str = "HEARTBEAT_KEYS";

// ---------- Format (4.2) ----------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Heartbeat {
    pub schema: u32,
    pub instance: String,
    pub sent_at: String,
    pub build: Build,
    pub started_at: String,
    /// `deserialize_with`: the field has to be there, even if it is null
    #[serde(deserialize_with = "Option::deserialize")]
    pub last_migration: Option<String>,
    pub http: Http,
    pub jobs: Jobs,
    pub storage: Storage,
    pub mail: MailCounts,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics: Option<BTreeMap<String, serde_json::Number>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Build {
    pub version: String,
    pub git_sha: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub built_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Http {
    pub requests: u64,
    pub errors5xx: u64,
    #[serde(deserialize_with = "Option::deserialize")]
    pub p95_ms: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Jobs {
    pub failing: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Storage {
    pub databases: Vec<Database>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub volume_free_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Database {
    pub path: String,
    pub bytes: u64,
    pub wal_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MailCounts {
    pub queued: u64,
    pub failed24h: u64,
}

/// 3–40 characters from a-z, 0-9 and -, no - at the start or end
pub fn valid_instance_id(s: &str) -> bool {
    (3..=40).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !s.starts_with('-')
        && !s.ends_with('-')
}

fn valid_metric_name(s: &str) -> bool {
    let mut b = s.bytes();
    matches!(b.next(), Some(c) if c.is_ascii_lowercase())
        && s.len() <= 40
        && b.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

/// Databases as the platform knows them: only /data/<name>.db (2)
pub fn declared_database(path: &str) -> bool {
    path.strip_prefix("/data/")
        .and_then(|rest| rest.strip_suffix(".db"))
        .is_some_and(|name| !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')))
}

fn utc_time(s: &str) -> bool {
    s.ends_with('Z') && s.parse::<jiff::Timestamp>().is_ok()
}

impl Heartbeat {
    /// What the schema demands beyond the types (4.2). Checked before sending, so that a mistake shows here and not
    /// only as a 400 from the platform.
    pub fn validate(&self) -> Result<(), String> {
        let check = |ok: bool, what: &str| if ok { Ok(()) } else { Err(what.to_string()) };
        check(self.schema == CONTRACT_VERSION, "schema")?;
        check(valid_instance_id(&self.instance), "instance")?;
        check(utc_time(&self.sent_at) && utc_time(&self.started_at), "sentAt/startedAt")?;
        check(self.build.built_at.as_deref().is_none_or(utc_time), "build.builtAt")?;
        check(self.http.p95_ms.is_none_or(|p| p.is_finite() && p >= 0.0), "http.p95Ms")?;
        check(self.jobs.failing.len() <= 32, "jobs.failing")?;
        check(self.storage.databases.iter().all(|d| declared_database(&d.path)), "storage.databases")?;
        if let Some(m) = &self.metrics {
            check(m.len() <= 32 && m.keys().all(|k| valid_metric_name(k)), "metrics")?;
        }
        Ok(())
    }
}

// ---------- Signature (4.3) ----------

/// `t=<s>,v1=<hex HMAC-SHA256(key, "t.body")>`; the key as UTF-8, not decoded from hex
pub fn sign(key: &str, t: i64, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC takes keys of any length");
    mac.update(format!("{t}.").as_bytes());
    mac.update(body);
    format!("t={t},v1={}", hex::encode(mac.finalize().into_bytes()))
}

/// List separated by commas; spaces and empty entries are dropped. The first key signs.
pub fn parse_keys(env: &str) -> Vec<String> {
    env.split(',').map(str::trim).filter(|k| !k.is_empty()).map(String::from).collect()
}

// ---------- Response (4.4) ----------

#[derive(Debug, Default, Deserialize)]
pub struct HeartbeatResponse {
    #[serde(default)]
    pub mail: Option<ProductMail>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductMail {
    pub token: String,
    pub relay_url: String,
    #[serde(default)]
    pub undeliverable: Vec<Undeliverable>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Undeliverable {
    /// hash of the address (5.2)
    pub address: String,
    /// `bounce`, `mailbox_not_found`, `complaint`, `blocklisted`; unknown kinds are treated like these
    pub kind: String,
    pub at: String,
}

// ---------- Mail (5) ----------

/// First 16 hex characters of the SHA-256 of the trimmed address in lower case (5.2)
pub fn address_hash(address: &str) -> String {
    let digest = Sha256::digest(address.trim().to_lowercase().as_bytes());
    hex::encode(digest)[..16].to_string()
}

/// Request to the mail relay (5.1). The platform sets sender and display name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RelaySend {
    pub to: Vec<String>,
    pub subject: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
}

/// Only the address, without a display name: `name@domain.tld`
pub fn plain_address(s: &str) -> bool {
    let allowed = |c: char| !c.is_whitespace() && !matches!(c, '<' | '>' | ',' | ';' | '"' | '@');
    let Some((local, domain)) = s.split_once('@') else {
        return false;
    };
    let dot = domain.char_indices().any(|(i, c)| c == '.' && i > 0 && i < domain.len() - 1);
    s.len() <= 254 && !local.is_empty() && local.chars().all(allowed) && domain.chars().all(allowed) && dot
}

impl RelaySend {
    pub fn validate(&self) -> Result<(), String> {
        let len = |s: &str| s.chars().count();
        let check = |ok: bool, what: &str| if ok { Ok(()) } else { Err(what.to_string()) };
        check((1..=100).contains(&self.to.len()) && self.to.iter().all(|a| plain_address(a)), "to")?;
        check((1..=300).contains(&len(&self.subject)) && !self.subject.contains(['\r', '\n']), "subject")?;
        check((1..=200_000).contains(&len(&self.text)), "text")?;
        check(self.html.as_deref().is_none_or(|h| (1..=500_000).contains(&len(h))), "html")?;
        check(self.reply_to.as_deref().is_none_or(plain_address), "replyTo")?;
        Ok(())
    }
}

// ---------- Configuration (3) ----------

#[derive(Debug, Clone)]
pub struct ProductConfig {
    pub url: reqwest::Url,
    pub instance: String,
    pub keys: Vec<String>,
    /// `x-<prefix>-instance` and `x-<prefix>-signature`
    pub header_instance: String,
    pub header_signature: String,
}

/// From the environment; None without `<PREFIX>_HEARTBEAT_URL`. If something is missing or wrong, the start fails
/// with the name of the variable. `http://` only outside production.
pub fn config_from_env(get: impl Fn(&str) -> Option<String>, production: bool) -> Result<Option<ProductConfig>, String> {
    use crate::environment::{platform_header, platform_name, platform_var};
    let Some(url) = platform_var(&get, URL) else {
        return Ok(None);
    };
    let name = |suffix| platform_name(&get, suffix).unwrap_or_default();
    let instance = platform_var(&get, INSTANCE).unwrap_or_default();
    if !valid_instance_id(&instance) {
        return Err(format!("{} is missing or invalid (3–40 characters from a-z, 0-9 and -)", name(INSTANCE)));
    }
    let keys = parse_keys(&get(&name(KEYS)).unwrap_or_default());
    if keys.is_empty() {
        return Err(format!("{} is missing", name(KEYS)));
    }
    let url = reqwest::Url::parse(&url).map_err(|_| format!("{} is not an absolute URL", name(URL)))?;
    if url.scheme() != "https" && !(!production && url.scheme() == "http") {
        return Err(format!("{} has to start with https://", name(URL)));
    }
    let header = |h| platform_header(&get, h).unwrap_or_default();
    Ok(Some(ProductConfig { url, instance, keys, header_instance: header("instance"), header_signature: header("signature") }))
}

// ---------- Collecting and sending (4.1) ----------

fn file_size(p: &str) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn free_bytes(dir: &Path) -> Option<u64> {
    let s = rustix::fs::statvfs(dir).ok()?;
    Some(s.f_bavail.saturating_mul(s.f_frsize))
}

/// Children in care today
pub async fn children_in_care(db: &sqlx::SqlitePool) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT count(*) FROM children WHERE (start_date IS NULL OR start_date <= ?1) AND (end_date IS NULL OR end_date >= ?1)",
    )
    .bind(crate::dates::today().to_string())
    .fetch_one(db)
    .await
}

/// Heartbeat without the HTTP window: only numbers, no names, addresses or error texts (4.2)
pub async fn collect(state: &AppState, instance: &str) -> Result<Heartbeat, sqlx::Error> {
    let db = state.db().await;
    let health = crate::health_doc(state).await;
    let one = |sql: &'static str| sqlx::query_scalar::<_, i64>(sql);
    let n = |v: i64| u64::try_from(v).unwrap_or(0);
    let children = children_in_care(&db).await?;
    let active = sqlx::query_scalar::<_, i64>("SELECT count(DISTINCT user_id) FROM sessions WHERE expires_at > ?")
        .bind(crate::now_ms())
        .fetch_one(&db)
        .await?;
    let users = one("SELECT count(*) FROM users").fetch_one(&db).await?;
    let file_bytes = one("SELECT coalesce(sum(size), 0) FROM files").fetch_one(&db).await?;
    let queued = one("SELECT count(*) FROM mail_outbox WHERE sent_at IS NULL").fetch_one(&db).await?;
    // created_at is CURRENT_TIMESTAMP (`YYYY-MM-DD HH:MM:SS`, UTC) like datetime()
    let failed =
        one("SELECT count(*) FROM mail_outbox WHERE sent_at IS NULL AND last_error IS NOT NULL AND created_at > datetime('now', '-1 day')")
            .fetch_one(&db)
            .await?;

    let path = state.db_path.as_str();
    let metrics = BTreeMap::from([
        ("children".to_string(), n(children).into()),
        ("accounts_active_30d".to_string(), n(active).into()),
        ("setup_done".to_string(), u64::from(users > 0).into()),
        ("file_bytes".to_string(), n(file_bytes).into()),
    ]);
    let s = |v: &serde_json::Value| v.as_str().map(String::from);
    Ok(Heartbeat {
        schema: CONTRACT_VERSION,
        instance: instance.to_string(),
        sent_at: crate::iso_now(),
        build: Build {
            version: s(&health["build"]["version"]).unwrap_or_default(),
            git_sha: s(&health["build"]["gitSha"]).unwrap_or_default(),
            built_at: s(&health["build"]["builtAt"]),
        },
        started_at: state.started_at.to_string(),
        last_migration: s(&health["database"]["lastMigration"]),
        http: Http { requests: 0, errors5xx: 0, p95_ms: None },
        jobs: Jobs { failing: health["scheduler"]["failingJobs"].as_array().into_iter().flatten().filter_map(s).take(32).collect() },
        storage: Storage {
            databases: if declared_database(path) {
                vec![Database { path: path.to_string(), bytes: file_size(path), wal_bytes: file_size(&format!("{path}-wal")) }]
            } else {
                vec![]
            },
            volume_free_bytes: if path == ":memory:" { None } else { Path::new(path).parent().and_then(free_bytes) },
        },
        mail: MailCounts { queued: n(queued), failed24h: n(failed) },
        metrics: Some(metrics),
    })
}

/// Sends a heartbeat. Errors go to the scheduler (log, without contents); the HTTP window is then kept, so that the
/// counters cover the time since the last heartbeat answered with 200.
pub async fn send(state: &AppState, cfg: &ProductConfig, client: &reqwest::Client) -> Result<Option<ProductMail>, String> {
    let window = state.http.drain();
    let result = async {
        let mut doc = collect(state, &cfg.instance).await.map_err(|e| format!("database: {e}"))?;
        doc.http = Http { requests: window.requests, errors5xx: window.errors5xx, p95_ms: window.p95_ms.map(|p| p as f64) };
        doc.validate().map_err(|f| format!("heartbeat invalid ({f}): mistake in the client"))?;
        // serialize once, sign and send these bytes (4.3)
        let body = serde_json::to_vec(&doc).expect("JSON");
        let signature = sign(&cfg.keys[0], jiff::Timestamp::now().as_second(), &body);
        let res = client
            .post(cfg.url.clone())
            .header("content-type", "application/json")
            .header(&cfg.header_instance, &cfg.instance)
            .header(&cfg.header_signature, signature)
            .body(body)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|e| format!("platform not reachable: {}", e.without_url()))?;
        match res.status().as_u16() {
            200 => {}
            400 => {
                return Err("platform refuses the heartbeat (400): mistake in the client".to_string());
            }
            401 => {
                return Err("platform does not know the instance or the signature (401): check the keys".to_string());
            }
            s => return Err(format!("platform answers {s}")),
        }
        let parsed: HeartbeatResponse = res.json().await.map_err(|_| "answer of the platform is unreadable".to_string())?;
        Ok(parsed.mail)
    }
    .await;
    match result {
        Ok(mail) => {
            *state.product_mail.write().expect("mail access") = Some(mail.clone());
            Ok(mail)
        }
        Err(e) => {
            state.http.restore(window);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    //! Test vectors of the platform (`docs/spec/vectors/product-v2.json`)
    use super::*;
    use serde_json::Value;

    fn vectors() -> Value {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/spec/vectors/product-v2.json");
        serde_json::from_str(&std::fs::read_to_string(path).expect("vectors")).expect("JSON")
    }

    fn cases<'a>(v: &'a Value, section: &str, key: &str) -> &'a Vec<Value> {
        v[section][key].as_array().expect(key)
    }

    #[test]
    fn contract_version() {
        assert_eq!(vectors()["contract"], CONTRACT_VERSION);
    }

    #[test]
    fn documents() {
        let v = vectors();
        for c in cases(&v, "heartbeat", "documents") {
            let parsed = serde_json::from_value::<Heartbeat>(c["document"].clone())
                .map_err(|e| e.to_string())
                .and_then(|h| h.validate().map(|()| h));
            assert_eq!(parsed.is_ok(), c["valid"] == true, "{}: {:?}", c["name"], parsed.err());
            if let Ok(h) = parsed {
                // what we send is the same document
                assert_eq!(serde_json::to_value(&h).unwrap(), c["document"], "{}", c["name"]);
            }
        }
    }

    #[test]
    fn signing() {
        let v = vectors();
        let s = &v["heartbeat"]["signing"];
        let t = s["now"].as_str().unwrap().parse::<jiff::Timestamp>().unwrap().as_second();
        assert_eq!(sign(s["key"].as_str().unwrap(), t, s["body"].as_str().unwrap().as_bytes()), s["header"]);
    }

    /// The check as the platform does it, only for the vectors: the client only signs
    fn verify(keys: &[String], header: &str, body: &[u8], now: i64) -> bool {
        let mut t = None;
        let mut v1 = None;
        for part in header.split(',') {
            match part.split_once('=') {
                Some(("t", x)) => t = x.parse::<i64>().ok(),
                Some(("v1", x)) => v1 = Some(x.to_ascii_lowercase()),
                _ => {}
            }
        }
        let (Some(t), Some(v1)) = (t, v1) else {
            return false;
        };
        if (now - t).abs() > 120 || v1.len() != 64 || !v1.bytes().all(|b| b.is_ascii_hexdigit()) {
            return false;
        }
        keys.iter().any(|k| sign(k, t, body) == format!("t={t},v1={v1}"))
    }

    #[test]
    fn verify_cases() {
        let v = vectors();
        let now = v["now"].as_str().unwrap().parse::<jiff::Timestamp>().unwrap().as_second();
        assert_eq!(v["signatureToleranceSecs"], 120);
        for c in cases(&v, "heartbeat", "verify") {
            let keys: Vec<String> = serde_json::from_value(c["keys"].clone()).unwrap();
            let ok = verify(&keys, c["header"].as_str().unwrap(), c["body"].as_str().unwrap().as_bytes(), now);
            assert_eq!(ok, c["valid"] == true, "{}", c["name"]);
        }
    }

    #[test]
    fn key_lists() {
        let v = vectors();
        for c in cases(&v, "heartbeat", "keyLists") {
            assert_eq!(serde_json::to_value(parse_keys(c["env"].as_str().unwrap())).unwrap(), c["keys"]);
        }
    }

    #[test]
    fn responses() {
        let v = vectors();
        for c in cases(&v, "heartbeat", "responses") {
            let r: HeartbeatResponse = serde_json::from_value(c["document"].clone()).expect("response");
            assert_eq!(serde_json::to_value(r.mail).unwrap(), c["mail"]);
        }
    }

    #[test]
    fn address_hashes() {
        let v = vectors();
        for c in cases(&v, "mail", "addressHashes") {
            assert_eq!(address_hash(c["address"].as_str().unwrap()), c["hash"], "{}", c["address"]);
        }
    }

    #[test]
    fn send_requests() {
        let v = vectors();
        for c in cases(&v, "mail", "send") {
            let parsed = serde_json::from_value::<RelaySend>(c["request"].clone()).map_err(|e| e.to_string()).and_then(|r| r.validate());
            assert_eq!(parsed.is_ok(), c["valid"] == true, "{}: {:?}", c["name"], parsed.err());
        }
    }

    #[test]
    fn configuration() {
        let env =
            |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string());
        const P: (&str, &str) = ("PLATFORM_PREFIX", "ACME");
        const ENV_URL: &str = "ACME_HEARTBEAT_URL";
        const ENV_INSTANCE: &str = "ACME_INSTANCE_ID";
        const ENV_KEYS: &str = "ACME_HEARTBEAT_KEYS";
        assert!(config_from_env(env(&[]), true).unwrap().is_none());
        assert!(config_from_env(env(&[(ENV_URL, "https://p.example/hb")]), true).unwrap().is_none(), "no prefix, no platform");
        let ok = config_from_env(env(&[P, (ENV_URL, "https://p.example/hb"), (ENV_INSTANCE, "kita-a"), (ENV_KEYS, " new, old ")]), true)
            .unwrap()
            .unwrap();
        assert_eq!((ok.instance.as_str(), ok.keys.clone()), ("kita-a", vec!["new".to_string(), "old".to_string()]));
        assert_eq!((ok.header_instance.as_str(), ok.header_signature.as_str()), ("x-acme-instance", "x-acme-signature"));
        let err = |pairs, prod| config_from_env(env(pairs), prod).unwrap_err();
        assert!(err(&[P, (ENV_URL, "https://p.example"), (ENV_KEYS, "k")], true).starts_with(ENV_INSTANCE));
        assert!(err(&[P, (ENV_URL, "https://p.example"), (ENV_INSTANCE, "kita-a")], true).starts_with(ENV_KEYS));
        assert!(err(&[P, (ENV_URL, "http://p.example"), (ENV_INSTANCE, "kita-a"), (ENV_KEYS, "k")], true).contains("https://"));
        assert!(
            config_from_env(env(&[P, (ENV_URL, "http://127.0.0.1:9"), (ENV_INSTANCE, "kita-a"), (ENV_KEYS, "k")]), false)
                .unwrap()
                .is_some()
        );
        assert!(err(&[P, (ENV_URL, "no-url"), (ENV_INSTANCE, "kita-a"), (ENV_KEYS, "k")], false).contains("absolute"));
    }
}
