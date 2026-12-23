//! Web push: notifications on phone or computer, even when the app is closed (ADR 6).
//!
//! - One VAPID key pair per instance (table `push_keys`, created when first needed): public key 65 bytes
//!   (uncompressed), private 32 bytes, both base64url. Existing subscriptions depend on it.
//! - Contents are encrypted end to end (RFC 8291, `aes128gcm`); the push service only sees that something comes.
//! - Only the known push services of the browsers (`is_push_endpoint`), no redirects.
//! - No outbox with retries: push is an extra channel, the entry in the inbox stays.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use axum::Json;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::Generate;
use p256::elliptic_curve::sec1::ToSec1Point;
use p256::{PublicKey, SecretKey};
use rand_core::{OsRng, RngCore};
use serde_json::{Value, json};
use sha2::Sha256;
use sqlx::SqlitePool;
use tokio::sync::Notify;

use crate::auth::require_user;
use crate::validate::{Obj, invalid, object};
use crate::{ApiError, AppState, iso_now};

/// Most devices per person; beyond that the oldest one goes
const MAX_DEVICES: usize = 10;
/// How long the push service keeps a message for a device that is offline
const TTL_SECONDS: u32 = 24 * 60 * 60;
const TIMEOUT: Duration = Duration::from_secs(10);
/// After so many failures in a row (without 404/410) a subscription counts as dead
const MAX_FAILURES: i64 = 20;
/// Record size in the header of aes128gcm (a message always fits into one record)
const RECORD_SIZE: u32 = 4096;

/// Push services of the common browsers: Chrome/Edge (Android)/Samsung/Opera (FCM), Firefox, Safari, Edge (Windows)
pub fn is_push_endpoint(endpoint: &str) -> bool {
    let Ok(u) = reqwest::Url::parse(endpoint) else { return false };
    let host = u.host_str().unwrap_or_default();
    let known = matches!(host, "fcm.googleapis.com" | "updates.push.services.mozilla.com" | "web.push.apple.com")
        || host
            .strip_suffix(".notify.windows.com")
            .is_some_and(|sub| !sub.is_empty() && sub.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'));
    u.scheme() == "https" && u.port().is_none() && u.username().is_empty() && known
}

#[derive(Clone, Default)]
pub struct Message {
    pub title: String,
    pub body: Option<String>,
    /// path in the app, opened with a tap
    pub url: Option<String>,
    /// the same tag replaces the previous notification on the device
    pub tag: Option<String>,
    /// topic; devices with `discreet` show only this instead of title and text
    pub topic: Option<String>,
}

/// VAPID keys of the instance (public, private), both base64url; created when first needed
pub async fn vapid_keys(db: &SqlitePool) -> Result<(String, String), sqlx::Error> {
    let q = "SELECT public_key, private_key FROM push_keys WHERE id = 1";
    if let Some(k) = sqlx::query_as(q).fetch_optional(db).await? {
        return Ok(k);
    }
    let secret = SecretKey::generate();
    let public = URL_SAFE_NO_PAD.encode(secret.public_key().to_sec1_point(false).as_bytes());
    let private = URL_SAFE_NO_PAD.encode(secret.to_bytes());
    sqlx::query("INSERT INTO push_keys (id, public_key, private_key) VALUES (1, ?, ?) ON CONFLICT DO NOTHING")
        .bind(public)
        .bind(private)
        .execute(db)
        .await?;
    sqlx::query_as(q).fetch_one(db).await
}

/// Contact for the push services (required in the VAPID token): the address of the instance, otherwise a placeholder
fn vapid_subject() -> String {
    if let Some(s) = std::env::var("VAPID_SUBJECT").ok().filter(|s| !s.is_empty()) {
        return s;
    }
    let app = std::env::var("APP_URL").unwrap_or_default();
    let local = reqwest::Url::parse(&app).ok().and_then(|u| u.host_str().map(|h| h.ends_with("localhost"))).unwrap_or(true);
    if app.starts_with("https://") && !local { app } else { "mailto:push@example.invalid".into() }
}

/// VAPID (RFC 8292): `Authorization: vapid t=<JWT ES256>, k=<public key>`
fn vapid_header(endpoint: &str, public: &str, private: &str) -> Result<String, String> {
    let u = reqwest::Url::parse(endpoint).map_err(|e| e.to_string())?;
    let aud = u.origin().ascii_serialization();
    let exp = jiff::Timestamp::now().as_second() + 12 * 60 * 60;
    let header = URL_SAFE_NO_PAD.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = URL_SAFE_NO_PAD.encode(json!({ "aud": aud, "exp": exp, "sub": vapid_subject() }).to_string());
    let input = format!("{header}.{claims}");
    let raw = URL_SAFE_NO_PAD.decode(private).map_err(|e| e.to_string())?;
    let key = SigningKey::from_slice(&raw).map_err(|e| e.to_string())?;
    let sig: Signature = key.sign(input.as_bytes());
    Ok(format!("vapid t={input}.{}, k={public}", URL_SAFE_NO_PAD.encode(sig.to_bytes())))
}

/// Key from the browser: base64url, as `PushSubscription.toJSON()` gives it; standard base64 is accepted, too
fn decode_key(s: &str) -> Result<Vec<u8>, String> {
    let t = s.trim_end_matches('=');
    URL_SAFE_NO_PAD.decode(t).or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(t)).map_err(|e| e.to_string())
}

/// Encrypts the contents (RFC 8291, `aes128gcm`, one record): header (salt, rs, keyid = own public key) and
/// ciphertext
pub fn encrypt(p256dh: &str, auth: &str, plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let ua_raw = decode_key(p256dh)?;
    let ua_public = PublicKey::from_sec1_bytes(&ua_raw).map_err(|_| "invalid device key".to_string())?;
    let auth_secret = decode_key(auth)?;
    let ephemeral = p256::ecdh::EphemeralSecret::generate();
    let as_public = ephemeral.public_key().to_sec1_point(false);
    let shared = ephemeral.diffie_hellman(&ua_public);

    let ua_point = ua_public.to_sec1_point(false);
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_point.as_bytes());
    key_info.extend_from_slice(as_public.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(&auth_secret), shared.raw_secret_bytes()).expand(&key_info, &mut ikm).map_err(|e| e.to_string())?;

    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let prk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|e| e.to_string())?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|e| e.to_string())?;

    // last (only) record: contents, then the delimiter 2
    let mut record = plaintext.to_vec();
    record.push(2);
    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|e| e.to_string())?;
    let sealed = cipher.encrypt(Nonce::from_slice(&nonce), record.as_slice()).map_err(|e| e.to_string())?;

    let mut out = Vec::with_capacity(16 + 4 + 1 + 65 + sealed.len());
    out.extend_from_slice(&salt);
    out.extend_from_slice(&RECORD_SIZE.to_be_bytes());
    out.push(as_public.as_bytes().len() as u8);
    out.extend_from_slice(as_public.as_bytes());
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// At most `n` characters, otherwise shortened with “…”
fn cut(s: &str, n: usize) -> String {
    if s.chars().count() > n { format!("{}…", s.chars().take(n - 1).collect::<String>()) } else { s.to_string() }
}

/// Test server: push services record and answer with a fixed status (`/api/__test/push`)
#[derive(Default)]
pub struct Recorder {
    pub status: AtomicU16,
    pub calls: Mutex<Vec<Value>>,
}

/// Sends to the push services; counts running deliveries, so that tests and the shutdown can wait for them
pub struct Sender {
    client: reqwest::Client,
    recorder: Option<Arc<Recorder>>,
    pending: AtomicUsize,
    done: Notify,
}

impl Sender {
    pub fn new(recorder: Option<Arc<Recorder>>) -> Self {
        let client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(TIMEOUT).build().expect("HTTP client");
        Self { client, recorder, pending: AtomicUsize::new(0), done: Notify::new() }
    }

    pub fn recorder(&self) -> Option<&Arc<Recorder>> {
        self.recorder.as_ref()
    }

    /// In the background to all devices of the person; never fails for the caller
    pub fn queue(self: &Arc<Self>, db: SqlitePool, user_id: i64, msg: Message) {
        self.pending.fetch_add(1, Ordering::SeqCst);
        let me = self.clone();
        tokio::spawn(async move {
            if let Err(e) = me.send_to_user(&db, user_id, &msg).await {
                tracing::warn!(error = %e, "Sending push failed");
            }
            if me.pending.fetch_sub(1, Ordering::SeqCst) == 1 {
                me.done.notify_waiters();
            }
        });
    }

    /// Waits for running deliveries
    pub async fn idle(&self) {
        loop {
            let notified = self.done.notified();
            if self.pending.load(Ordering::SeqCst) == 0 {
                return;
            }
            notified.await;
        }
    }

    /// To all devices of the person; the result is for the button „Testnachricht“
    pub async fn send_to_user(&self, db: &SqlitePool, user_id: i64, msg: &Message) -> Result<(usize, usize), sqlx::Error> {
        let subs: Vec<(i64, String, String, String, i64, bool)> =
            sqlx::query_as("SELECT id, endpoint, p256dh, auth, failures, discreet FROM push_subscriptions WHERE user_id = ?")
                .bind(user_id)
                .fetch_all(db)
                .await?;
        if subs.is_empty() {
            return Ok((0, 0));
        }
        let (public, private) = vapid_keys(db).await?;
        let url = msg.url.clone().unwrap_or_else(|| "/benachrichtigungen".into());
        let mut full = json!({ "title": cut(&msg.title, 120), "url": url });
        if let Some(b) = msg.body.as_deref().filter(|b| !b.is_empty()) {
            full["body"] = json!(cut(b, 300));
        }
        // lock screen without names: title and text stay on the server, the device only learns the topic
        let mut discreet = json!({
            "title": msg.topic.clone().unwrap_or_else(|| "Neue Benachrichtigung".into()),
            "body": "Neue Benachrichtigung – zum Lesen öffnen",
            "url": url,
        });
        if let Some(t) = &msg.tag {
            full["tag"] = json!(t);
            discreet["tag"] = json!(t);
        }
        let sends = subs.iter().map(|(id, endpoint, p256dh, auth, failures, is_discreet)| {
            let payload = if *is_discreet { &discreet } else { &full }.to_string();
            let (public, private) = (&public, &private);
            async move { (*id, *failures, self.deliver(endpoint, p256dh, auth, public, private, payload.as_bytes()).await) }
        });
        let mut delivered = 0;
        for (id, failures, result) in futures_util::future::join_all(sends).await {
            match result {
                Ok(404 | 410) => {
                    // subscription expired or revoked in the browser
                    sqlx::query("DELETE FROM push_subscriptions WHERE id = ?").bind(id).execute(db).await?;
                }
                Ok(s) if (200..300).contains(&s) => {
                    delivered += 1;
                    sqlx::query("UPDATE push_subscriptions SET last_success_at = ?, failures = 0 WHERE id = ?")
                        .bind(iso_now())
                        .bind(id)
                        .execute(db)
                        .await?;
                }
                other => {
                    // without the endpoint (it contains an identifier of the device)
                    let error = match other {
                        Ok(s) => format!("push service answers {s}"),
                        Err(e) => e,
                    };
                    tracing::warn!(subscription_id = id, %error, "Push to a device failed");
                    if failures + 1 >= MAX_FAILURES {
                        sqlx::query("DELETE FROM push_subscriptions WHERE id = ?").bind(id).execute(db).await?;
                    } else {
                        sqlx::query("UPDATE push_subscriptions SET failures = ? WHERE id = ?")
                            .bind(failures + 1)
                            .bind(id)
                            .execute(db)
                            .await?;
                    }
                }
            }
        }
        Ok((subs.len(), delivered))
    }

    async fn deliver(&self, endpoint: &str, p256dh: &str, auth: &str, public: &str, private: &str, payload: &[u8]) -> Result<u16, String> {
        let body = encrypt(p256dh, auth, payload)?;
        let headers = [
            ("Authorization", vapid_header(endpoint, public, private)?),
            ("Content-Encoding", "aes128gcm".to_string()),
            ("Content-Type", "application/octet-stream".to_string()),
            ("TTL", TTL_SECONDS.to_string()),
            ("Urgency", "normal".to_string()),
        ];
        if let Some(r) = &self.recorder {
            let h: HashMap<String, String> = headers.iter().map(|(k, v)| (k.to_lowercase(), v.clone())).collect();
            r.calls.lock().expect("recorder").push(json!({ "url": endpoint, "headers": h, "body": STANDARD.encode(&body) }));
            return Ok(r.status.load(Ordering::SeqCst));
        }
        let mut req = self.client.post(endpoint).body(body);
        for (k, v) in headers {
            req = req.header(k, v);
        }
        req.send().await.map(|r| r.status().as_u16()).map_err(|e| e.without_url().to_string())
    }
}

// --- Routes under /api/notifications/push ---------------------------------------------------------------------

/// GET /push/key
pub async fn key(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    require_user(&state, &db, &headers).await?;
    Ok(Json(json!({ "publicKey": vapid_keys(&db).await?.0 })))
}

/// Row of the list of devices: id, endpoint, label, discreet, created_at, last_success_at
type DeviceRow = (i64, String, Option<String>, bool, String, Option<String>);

/// GET /push/devices
pub async fn devices(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let rows: Vec<DeviceRow> = sqlx::query_as(
        "SELECT id, endpoint, label, discreet, created_at, last_success_at FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC",
    )
    .bind(me.id)
    .fetch_all(&db)
    .await?;
    Ok(Json(json!(
        rows.into_iter()
            .map(|(id, endpoint, label, discreet, created_at, last)| json!({ "id": id, "endpoint": endpoint, "label": label, "discreet": discreet, "createdAt": created_at, "lastSuccessAt": last }))
            .collect::<Vec<_>>()
    )))
}

fn key_text(o: &serde_json::Map<String, Value>, k: &str, min: usize, max: usize) -> Result<String, ApiError> {
    let field = format!("keys.{k}");
    match o.get(k) {
        Some(Value::String(s)) if s.chars().count() < min => Err(invalid(&field, "Zu kurz")),
        Some(Value::String(s)) if s.chars().count() > max => Err(invalid(&field, &format!("Höchstens {max} Zeichen"))),
        Some(Value::String(s)) => Ok(s.clone()),
        _ => Err(invalid(&field, "Text erwartet")),
    }
}

/// POST /push/devices – registers a device; same device, other person: the subscription moves to the new person
pub async fn add_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let b = object(body)?;
    let o = Obj(&b);
    let endpoint = match o.get("endpoint") {
        Some(Value::String(s)) if s.chars().count() > 1000 => return Err(invalid("endpoint", "Höchstens 1000 Zeichen")),
        Some(Value::String(s)) if !is_push_endpoint(s) => return Err(invalid("endpoint", "Unbekannter Push-Dienst")),
        Some(Value::String(s)) => s.clone(),
        _ => return Err(invalid("endpoint", "Text erwartet")),
    };
    let Some(Value::Object(keys)) = o.get("keys") else { return Err(invalid("keys", "Objekt erwartet")) };
    let p256dh = key_text(keys, "p256dh", 20, 200)?;
    let auth = key_text(keys, "auth", 8, 100)?;
    let label = o.opt_text("label", 80)?.flatten();
    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, label, failures) VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, failures = 0",
    )
    .bind(me.id)
    .bind(&endpoint)
    .bind(&p256dh)
    .bind(&auth)
    .bind(&label)
    .execute(&db)
    .await?;
    let mine: Vec<i64> =
        sqlx::query_scalar("SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY id DESC").bind(me.id).fetch_all(&db).await?;
    for old in mine.iter().skip(MAX_DEVICES) {
        sqlx::query("DELETE FROM push_subscriptions WHERE id = ?").bind(old).execute(&db).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// PATCH /push/devices/:id – lock screen per device: only the topic instead of names and contents
pub async fn patch_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let id = id.parse::<i64>().ok().filter(|i| *i > 0).ok_or_else(|| ApiError::new(400, "Ungültige ID"))?;
    let b = object(body)?;
    let discreet = Obj(&b).opt_bool("discreet")?.ok_or_else(|| invalid("discreet", "Wahr oder falsch erwartet"))?;
    let changed = sqlx::query("UPDATE push_subscriptions SET discreet = ? WHERE id = ? AND user_id = ?")
        .bind(discreet)
        .bind(id)
        .bind(me.id)
        .execute(&db)
        .await?
        .rows_affected();
    if changed == 0 {
        return Err(ApiError::new(404, "Gerät nicht gefunden"));
    }
    Ok(Json(json!({ "ok": true })))
}

/// POST /push/devices/remove – by id (list of devices) or by endpoint (this device, e.g. when signing out)
pub async fn remove_device(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let b = object(body)?;
    let o = Obj(&b);
    let id = o.opt_int("id", i64::MIN, i64::MAX)?;
    let endpoint = match o.get("endpoint") {
        None => None,
        Some(Value::String(s)) if s.chars().count() <= 1000 => Some(s.clone()),
        Some(Value::String(_)) => return Err(invalid("endpoint", "Höchstens 1000 Zeichen")),
        Some(_) => return Err(invalid("endpoint", "Text erwartet")),
    };
    match (id, endpoint) {
        (Some(id), _) => {
            sqlx::query("DELETE FROM push_subscriptions WHERE user_id = ? AND id = ?").bind(me.id).bind(id).execute(&db).await?
        }
        (None, Some(e)) => {
            sqlx::query("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?").bind(me.id).bind(e).execute(&db).await?
        }
        (None, None) => return Err(ApiError::new(400, "Gerät fehlt")),
    };
    Ok(Json(json!({ "ok": true })))
}

/// POST /push/test – test message to one's own devices
pub async fn test(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let db = state.db().await;
    let me = require_user(&state, &db, &headers).await?;
    let msg = Message {
        title: "Testnachricht".into(),
        body: Some("Push-Benachrichtigungen kommen auf diesem Gerät an.".into()),
        url: Some("/benachrichtigungen".into()),
        tag: Some("push.test".into()),
        topic: None,
    };
    let (devices, delivered) = state.push.send_to_user(&db, me.id, &msg).await?;
    Ok(Json(json!({ "devices": devices, "delivered": delivered })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_push_services_only() {
        assert!(is_push_endpoint("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(is_push_endpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"));
        assert!(is_push_endpoint("https://web.push.apple.com/abc"));
        assert!(is_push_endpoint("https://wns2-par02p.notify.windows.com/w/?token=abc"));
        assert!(is_push_endpoint("https://fcm.googleapis.com:443/x"));
        assert!(!is_push_endpoint("http://fcm.googleapis.com/fcm/send/abc"));
        assert!(!is_push_endpoint("https://fcm.googleapis.com:8443/x"));
        assert!(!is_push_endpoint("https://169.254.169.254/latest"));
        assert!(!is_push_endpoint("https://fcm.googleapis.com.evil.example/x"));
        assert!(!is_push_endpoint("https://user@fcm.googleapis.com/x"));
        assert!(!is_push_endpoint("https://.notify.windows.com/x"));
    }

    #[test]
    fn encrypted_record_has_rfc8291_header() {
        let device = SecretKey::generate();
        let p256dh = URL_SAFE_NO_PAD.encode(device.public_key().to_sec1_point(false).as_bytes());
        let auth = URL_SAFE_NO_PAD.encode([7u8; 16]);
        let out = encrypt(&p256dh, &auth, b"{\"title\":\"x\"}").unwrap();
        assert_eq!(&out[16..20], &4096u32.to_be_bytes());
        assert_eq!(out[20], 65);
        // contents + delimiter + 16 bytes of authentication tag
        assert_eq!(out.len(), 21 + 65 + 13 + 1 + 16);
        // what the browser does: derive the same keys from its private key and open the record
        let sender = &out[21..86];
        let shared = p256::ecdh::diffie_hellman(device.to_nonzero_scalar(), PublicKey::from_sec1_bytes(sender).unwrap().as_affine());
        let info = [b"WebPush: info\0".as_slice(), device.public_key().to_sec1_point(false).as_bytes(), sender].concat();
        let (mut ikm, mut cek, mut nonce) = ([0u8; 32], [0u8; 16], [0u8; 12]);
        Hkdf::<Sha256>::new(Some(&[7u8; 16]), shared.raw_secret_bytes()).expand(&info, &mut ikm).unwrap();
        let prk = Hkdf::<Sha256>::new(Some(&out[..16]), &ikm);
        prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).unwrap();
        prk.expand(b"Content-Encoding: nonce\0", &mut nonce).unwrap();
        let opened = Aes128Gcm::new_from_slice(&cek).unwrap().decrypt(Nonce::from_slice(&nonce), &out[86..]).unwrap();
        assert_eq!(opened, b"{\"title\":\"x\"}\x02");
    }

    #[test]
    fn vapid_token_verifies() {
        use p256::ecdsa::VerifyingKey;
        use p256::ecdsa::signature::Verifier;
        let secret = SecretKey::generate();
        let public = URL_SAFE_NO_PAD.encode(secret.public_key().to_sec1_point(false).as_bytes());
        let private = URL_SAFE_NO_PAD.encode(secret.to_bytes());
        let h = vapid_header("https://fcm.googleapis.com/fcm/send/abc", &public, &private).unwrap();
        let token = h.strip_prefix("vapid t=").unwrap().split(", k=").next().unwrap();
        let (input, sig) = token.rsplit_once('.').unwrap();
        let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(input.split('.').nth(1).unwrap()).unwrap()).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        let sig = Signature::from_slice(&URL_SAFE_NO_PAD.decode(sig).unwrap()).unwrap();
        VerifyingKey::from(secret.public_key()).verify(input.as_bytes(), &sig).unwrap();
    }

    #[test]
    fn cuts_with_an_ellipsis() {
        assert_eq!(cut("abcdef", 4), "abc…");
        assert_eq!(cut("abc", 4), "abc");
    }
}
