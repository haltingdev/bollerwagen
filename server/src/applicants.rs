//! What the two public forms share, applications of families (`admissions.rs`) and of staff (`hiring.rs`): applicants
//! have no account but a personal link, and the form takes only a few applications per IP and hour.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand_core::{OsRng, RngCore};
use serde_json::Value;

use crate::validate::{Obj, invalid};
use crate::{ApiError, dates, iso_ms, now_ms};

/// Labels: (key, text)
pub type Labels = &'static [(&'static str, &'static str)];

pub fn label(labels: Labels, key: &str) -> &'static str {
    labels.iter().find(|l| l.0 == key).map_or("", |l| l.1)
}

/// How an application reached the kita
pub const SOURCES: Labels = &[
    ("formular", "Formular"),
    ("mail", "per Mail"),
    ("telefon", "per Telefon"),
    ("persoenlich", "persönlich"),
    ("sonstiges", "anderer Weg"),
];

/// One of the keys, or 400
pub fn one_of(o: &Obj, k: &str, labels: Labels, except: &str) -> Result<String, ApiError> {
    let keys: Vec<&str> = labels.iter().map(|l| l.0).filter(|l| *l != except).collect();
    o.opt_enum(k, &keys, false)?.flatten().ok_or_else(|| invalid(k, &format!("Erwartet: {}", keys.join(", "))))
}

/// Number that may be missing (None) or `null` (Some(None))
pub fn nullable_num(o: &Obj, k: &str, min: f64, max: f64) -> Result<Option<Option<f64>>, ApiError> {
    if o.get(k).is_some_and(Value::is_null) { Ok(Some(None)) } else { Ok(o.opt_num(k, min, max)?.map(Some)) }
}

/// `2027-03-01` → `01.03.2027`
pub fn german(date: &str) -> String {
    dates::parse(date).map_or_else(|| date.to_string(), dates::german)
}

pub fn first_name(name: &str) -> &str {
    name.split_whitespace().next().unwrap_or(name)
}

// --- Personal link -----------------------------------------------------------------------------------

pub const DAY_MS: i64 = 24 * 60 * 60 * 1000;

pub fn new_token() -> String {
    let mut raw = [0u8; 24];
    OsRng.fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

/// A new link is valid for 180 days
pub fn link_expiry() -> String {
    iso_ms(now_ms() + 180 * DAY_MS)
}

/// The link of a decided application ends after 30 days at the latest
pub fn closed_expiry(current: Option<&str>) -> String {
    let limit = iso_ms(now_ms() + 30 * DAY_MS);
    current.filter(|c| !c.is_empty() && *c < limit.as_str()).map_or(limit.clone(), String::from)
}

pub fn link_invalid() -> ApiError {
    ApiError::new(404, "Dieser Link ist nicht (mehr) gültig. Bitte den Link aus der neuesten E-Mail verwenden.")
}

// --- Limit per IP ----------------------------------------------------------------------------------

const PER_HOUR: usize = 5;
/// From everywhere together: more applications in an hour than a kita gets in a year are not applications. Each one
/// sends mails to addresses the sender chose and tells the team.
const ALL_PER_HOUR: usize = 60;
const HOUR_MS: i64 = 60 * 60 * 1000;
/// Key under which all requests are counted together; no IP looks like this
const EVERYONE: &str = "*";

/// What the limit counts as one sender: an IPv4 address, or the /64 of an IPv6 address, since a single line at home has
/// a whole /64 to choose from
pub(crate) fn sender(ip: &str) -> String {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(v6)) if v6.to_ipv4_mapped().is_none() => {
            let s = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}::/64", s[0], s[1], s[2], s[3])
        }
        Ok(std::net::IpAddr::V6(v6)) => v6.to_ipv4_mapped().map_or_else(|| ip.to_string(), |v4| v4.to_string()),
        _ => ip.to_string(),
    }
}

/// Limits what anyone can do without signing in, per IP and hour. Requests in progress count too.
#[derive(Default)]
pub struct Limiter(Mutex<HashMap<String, Vec<i64>>>);

/// A place taken for one request; given back on drop unless kept
pub struct Place {
    limiter: Arc<Limiter>,
    ip: String,
    at: i64,
    keep: bool,
}

impl Limiter {
    pub fn clear(&self) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }

    /// For the public forms: 5 applications
    pub fn reserve(self: &Arc<Self>, ip: String, now: i64) -> Result<Place, ApiError> {
        let busy = || ApiError::new(429, "Zu viele Bewerbungen von hier – bitte später erneut versuchen.");
        let place = self.take(ip, now, PER_HOUR).ok_or_else(busy)?;
        // counted when the request is let in, also if it then fails: an hour of trying is not cheaper than an hour of sending
        let mut seen = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let all = seen.entry(EVERYONE.into()).or_default();
        all.retain(|t| *t > now - HOUR_MS);
        if all.len() >= ALL_PER_HOUR {
            return Err(ApiError::new(429, "Im Moment gehen sehr viele Bewerbungen ein – bitte später erneut versuchen."));
        }
        all.push(now);
        Ok(place)
    }

    /// One of `max` places per IP and hour, `None` when all are taken
    pub fn take(self: &Arc<Self>, ip: String, now: i64, max: usize) -> Option<Place> {
        let mut seen = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let recent = |t: &i64| *t > now - HOUR_MS;
        if seen.len() > 5_000 {
            seen.retain(|_, times| times.iter().any(recent));
        }
        let ip = sender(&ip);
        let times = seen.entry(ip.clone()).or_default();
        times.retain(recent);
        if times.len() >= max {
            return None;
        }
        times.push(now);
        Some(Place { limiter: self.clone(), ip, at: now, keep: false })
    }
}

impl Place {
    pub fn keep(mut self) {
        self.keep = true;
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        if self.keep {
            return;
        }
        let mut seen = self.limiter.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(times) = seen.get_mut(&self.ip) {
            if let Some(i) = times.iter().position(|t| *t == self.at) {
                times.remove(i);
            }
            if times.is_empty() {
                seen.remove(&self.ip);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn five_places_per_ip_and_hour() {
        let l = Arc::new(Limiter::default());
        let take = |ip: &str, now| l.reserve(ip.into(), now);
        // applications in progress count
        let open: Vec<Place> = (0..5).map(|_| take("a", 1000).unwrap()).collect();
        assert_eq!(take("a", 1000).err().unwrap().status(), 429);
        assert!(take("b", 1000).is_ok());
        // given back on drop, unless kept
        for (i, p) in open.into_iter().enumerate() {
            if i < 4 { p.keep() } else { drop(p) }
        }
        take("a", 2000).unwrap().keep();
        assert!(take("a", 2000).is_err());
        // an hour later the first four are forgotten
        assert!(take("a", 1000 + HOUR_MS).is_ok());
        assert_eq!(l.0.lock().unwrap().len(), 2, "nothing left of b: only a and the count of everyone");
    }
}
