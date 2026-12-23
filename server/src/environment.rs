//! Switches from the environment that protect a live server ([ADR 20](../../docs/adr/0020-optional-hosting-interface.md)):
//! production or development, private webhook targets, and the time limit for stopping. All read through a function
//! instead of `std::env`, so that tests need no process environment.

use std::time::Duration;

/// A hosting platform names its variables and headers after itself (`<PREFIX>_INSTANCE_ID`, `x-<prefix>-instance`).
/// Which name that is, is a setting: `PLATFORM_PREFIX`, for example `ACME`.
pub const PLATFORM_PREFIX: &str = "PLATFORM_PREFIX";

fn prefix(get: &impl Fn(&str) -> Option<String>) -> Option<String> {
    let p = get(PLATFORM_PREFIX)?.trim().to_string();
    let valid = (1..=32).contains(&p.len())
        && p.starts_with(|c: char| c.is_ascii_uppercase())
        && !p.ends_with('_')
        && p.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
    valid.then_some(p)
}

/// Name of a variable of the platform (`platform_name(get, "INSTANCE_ID")`); without a valid `PLATFORM_PREFIX` there
/// is none
pub fn platform_name(get: &impl Fn(&str) -> Option<String>, suffix: &str) -> Option<String> {
    prefix(get).map(|p| format!("{p}_{suffix}"))
}

/// Its value, trimmed; an empty one counts as not set
pub fn platform_var(get: &impl Fn(&str) -> Option<String>, suffix: &str) -> Option<String> {
    get(&platform_name(get, suffix)?).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Name of a header for the platform (`platform_header(get, "instance")`)
pub fn platform_header(get: &impl Fn(&str) -> Option<String>, name: &str) -> Option<String> {
    prefix(get).map(|p| format!("x-{}-{name}", p.to_ascii_lowercase().replace('_', "-")))
}

/// What only a platform sets. With one of them in the environment and no usable `PLATFORM_PREFIX` the server would
/// overlook the platform: no heartbeat, and after a step back nothing deleted again. So the start is refused.
const ONLY_FROM_A_PLATFORM: &[&str] = &["_HEARTBEAT_URL", "_HEARTBEAT_KEYS", "_RESTORE_ID", "_RESTORE_PREVIOUS_DIR"];

/// Checked once at the start, over the names of all variables
pub fn platform_check(get: impl Fn(&str) -> Option<String>, names: impl IntoIterator<Item = String>) -> Result<(), String> {
    if prefix(&get).is_some() {
        return Ok(());
    }
    if get(PLATFORM_PREFIX).is_some_and(|p| !p.trim().is_empty()) {
        return Err(format!("{PLATFORM_PREFIX} is invalid (1–32 characters from A-Z, 0-9 and _, starting with a letter)"));
    }
    match names.into_iter().find(|n| ONLY_FROM_A_PLATFORM.iter().any(|s| n.len() > s.len() && n.ends_with(s))) {
        Some(n) => Err(format!("{n} is set, but {PLATFORM_PREFIX} is missing: set it to what stands before the underscore")),
        None => Ok(()),
    }
}

/// Does this process count as production? The session cookie (`__Host-`, `Secure`), the development mailbox
/// (`/api/dev/mails` shows sign-in links without signing in), `http://` for the heartbeat and the test server depend on it.
///
/// - `KITA_ENV=production`: yes (the image sets it).
/// - `KITA_ENV=development` or `test`: no. That is an explicit choice, for example for a hosting platform imitated on
///   one's own computer; `warning` then says what speaks against it.
/// - otherwise (not set, empty, misspelled): yes as soon as the environment looks live, which means on a hosting platform
///   (`<PREFIX>_INSTANCE_ID`, see [`PLATFORM_PREFIX`]) or with a public address (`APP_URL` with `https://`). So a forgotten variable turns no
///   protection off. Without these signs it is development (`cargo run`).
pub struct Mode {
    pub production: bool,
    /// For the log, when `KITA_ENV` and the rest of the environment don't fit together
    pub warning: Option<String>,
}

pub fn mode(get: impl Fn(&str) -> Option<String>) -> Mode {
    let val = |k: &str| get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let kita_env = val("KITA_ENV");
    let mut signs = Vec::new();
    if platform_var(&get, "INSTANCE_ID").is_some() {
        signs.push("the instance id of a hosting platform is set");
    }
    if val("APP_URL").is_some_and(|u| u.to_ascii_lowercase().starts_with("https://")) {
        signs.push("APP_URL starts with https://");
    }
    let looks_live = !signs.is_empty();
    let (production, warning) = match kita_env.as_deref() {
        Some("production") => (true, None),
        Some(e @ ("development" | "test")) => (
            false,
            looks_live.then(|| {
                format!(
                    "KITA_ENV={e}, although {}: the protection of a live server is off (cookie without Secure, development mailbox)",
                    signs.join(" and ")
                )
            }),
        ),
        other => (
            looks_live,
            looks_live.then(|| {
                format!(
                    "KITA_ENV is {}, but {}: the server runs as production",
                    other.map_or("not set".into(), |e| format!("\"{e}\"")),
                    signs.join(" and ")
                )
            }),
        ),
    };
    Mode { production, warning }
}

/// `SHUTDOWN_TIMEOUT_MS` (20 s): how long stopping may take after the wait `DRAIN_DELAY_MS`, then the process ends hard.
/// With a wait of 5 s that is 25 s, less than the 30 s after which a hosting platform kills the container.
pub fn shutdown_timeout(get: impl Fn(&str) -> Option<String>) -> Duration {
    Duration::from_millis(get("SHUTDOWN_TIMEOUT_MS").and_then(|v| v.trim().parse().ok()).unwrap_or(20_000))
}

/// `WEBHOOKS_ALLOW_PRIVATE=1`: webhooks also over http and to addresses in one's own network; always outside production
pub fn webhooks_allow_private(get: impl Fn(&str) -> Option<String>, production: bool) -> bool {
    !production || get("WEBHOOKS_ALLOW_PRIVATE").as_deref() == Some("1")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |k| pairs.iter().find(|p| p.0 == k).map(|p| p.1.to_string())
    }

    #[test]
    fn production_unless_plainly_development() {
        let m = |pairs| mode(env(pairs));
        assert!(m(&[("KITA_ENV", "production")]).production);
        assert!(m(&[("KITA_ENV", "production")]).warning.is_none());
        assert!(!m(&[]).production);
        assert!(m(&[]).warning.is_none());
        assert!(!m(&[("KITA_ENV", "test")]).production);
        assert!(!m(&[("APP_URL", "http://localhost:5173")]).production);
        // forgotten or misspelled: a platform or a public address make it production
        for pairs in [
            &[("PLATFORM_PREFIX", "ACME"), ("ACME_INSTANCE_ID", "kita-sonne")][..],
            &[("APP_URL", "https://sonne.example")],
            &[("APP_URL", " HTTPS://sonne.example ")],
            &[("KITA_ENV", ""), ("PLATFORM_PREFIX", "ACME"), ("ACME_INSTANCE_ID", "kita-sonne")],
            &[("KITA_ENV", "prod"), ("APP_URL", "https://sonne.example")],
        ] {
            let got = mode(|k| pairs.iter().find(|p| p.0 == k).map(|p| p.1.to_string()));
            assert!(got.production, "{pairs:?}");
            assert!(got.warning.is_some(), "{pairs:?}");
        }
        assert!(!m(&[("KITA_ENV", "prod")]).production);
        assert!(!m(&[("PLATFORM_PREFIX", "ACME"), ("ACME_INSTANCE_ID", "  ")]).production);
        assert!(!m(&[("ACME_INSTANCE_ID", "kita-sonne")]).production);
        // explicitly development: stays, but with a warning
        let dev = m(&[
            ("KITA_ENV", "development"),
            ("PLATFORM_PREFIX", "ACME"),
            ("ACME_INSTANCE_ID", "kita-sonne"),
            ("APP_URL", "https://sonne.example"),
        ]);
        assert!(!dev.production);
        assert!(dev.warning.unwrap().contains("the instance id of a hosting platform is set and APP_URL starts with https://"));
    }

    #[test]
    fn the_platform_is_named_by_a_setting() {
        let acme = env(&[("PLATFORM_PREFIX", " ACME_HOST "), ("ACME_HOST_INSTANCE_ID", " kita-sonne "), ("ACME_HOST_EMPTY", " ")]);
        assert_eq!(platform_name(&acme, "INSTANCE_ID").as_deref(), Some("ACME_HOST_INSTANCE_ID"));
        assert_eq!(platform_var(&acme, "INSTANCE_ID").as_deref(), Some("kita-sonne"));
        assert_eq!(platform_var(&acme, "EMPTY"), None);
        assert_eq!(platform_header(&acme, "instance").as_deref(), Some("x-acme-host-instance"));
        for bad in ["", "acme", "1A", "A-B", "A_", "A B"] {
            let get = move |k: &str| (k == PLATFORM_PREFIX).then(|| bad.to_string());
            assert_eq!(platform_name(&get, "INSTANCE_ID"), None, "{bad}");
        }
    }

    #[test]
    fn a_platform_without_its_name_is_not_overlooked() {
        let names = |n: &[&str]| n.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(platform_check(env(&[]), names(&["PATH", "APP_URL", "SMTP_URL"])).is_ok());
        assert!(platform_check(env(&[("PLATFORM_PREFIX", "ACME")]), names(&["ACME_RESTORE_ID"])).is_ok());
        for only in ["ACME_HEARTBEAT_URL", "ACME_HEARTBEAT_KEYS", "ACME_RESTORE_ID", "ACME_RESTORE_PREVIOUS_DIR"] {
            let e = platform_check(env(&[]), names(&["PATH", only])).unwrap_err();
            assert!(e.starts_with(only) && e.contains(PLATFORM_PREFIX), "{e}");
        }
        assert!(platform_check(env(&[("PLATFORM_PREFIX", "acme")]), names(&[])).unwrap_err().contains("invalid"));
    }

    #[test]
    fn private_webhook_targets_only_when_asked() {
        assert!(webhooks_allow_private(env(&[]), false));
        assert!(!webhooks_allow_private(env(&[]), true));
        assert!(webhooks_allow_private(env(&[("WEBHOOKS_ALLOW_PRIVATE", "1")]), true));
    }

    #[test]
    fn shutdown_timeout_defaults_to_20_seconds() {
        assert_eq!(shutdown_timeout(env(&[])), Duration::from_secs(20));
        assert_eq!(shutdown_timeout(env(&[("SHUTDOWN_TIMEOUT_MS", "1500")])), Duration::from_millis(1500));
        assert_eq!(shutdown_timeout(env(&[("SHUTDOWN_TIMEOUT_MS", "bald")])), Duration::from_secs(20));
    }
}
