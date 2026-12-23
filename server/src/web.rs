//! What surrounds the API: the built web app, protective headers, size limits and areas that are switched off.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, BodyDataStream};
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use futures_util::{StreamExt, stream};
use tower_http::services::{ServeDir, ServeFile};

use crate::files::MAX_FILE_BYTES;
use crate::{ApiError, AppState, settings};

/// Margin for multipart boundaries and form fields next to the files
const FORM_OVERHEAD: u64 = 1024 * 1024;

/// The server accepts at most this much of a request that is too large, to throw it away
const MAX_DISCARD: usize = 128 * 1024 * 1024;

/// Largest body per path: JSON is small; uploads may carry one file, the public API the same file as Base64 in JSON,
/// the public job application its attachments (20 MB together, as the form says).
///
/// The router nested under `/api` hands on the path without that prefix; both forms are understood.
pub fn max_body_bytes(path: &str) -> u64 {
    match path.strip_prefix("/api").unwrap_or(path) {
        "/files" | "/import/parse" => MAX_FILE_BYTES + FORM_OVERHEAD,
        "/hiring/public/apply" => 20 * 1024 * 1024 + FORM_OVERHEAD,
        p if p == "/mcp" || p.starts_with("/v1/") => (MAX_FILE_BYTES * 4).div_ceil(3) + FORM_OVERHEAD,
        _ => 2 * 1024 * 1024,
    }
}

fn too_large() -> ApiError {
    ApiError::new(413, "Anfrage zu groß")
}

/// Refuses requests that are too large: by the announced length before a route reads them, otherwise while reading.
/// The limit of axum is switched off for this.
///
/// The server accepts the rest and throws it away. If it stopped in the middle, the browser would show a network
/// error instead of this message.
pub async fn limit_body(req: Request, next: Next) -> Response {
    let max = max_body_bytes(req.uri().path());
    let announced = req.headers().get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    if announced.is_some_and(|n| n > max) {
        discard(req.into_body().into_data_stream()).await;
        return too_large().into_response();
    }
    let exceeded = Arc::new(AtomicBool::new(false));
    let flag = exceeded.clone();
    let stalled = Arc::new(AtomicBool::new(false));
    let slow = stalled.clone();
    let deadline = tokio::time::Instant::now() + BODY_TOTAL;
    let limited = req.map(|body| {
        Body::from_stream(stream::unfold(Some((body.into_data_stream(), 0)), move |st| {
            let (flag, slow) = (flag.clone(), slow.clone());
            async move {
                let (mut body, seen) = st?;
                // A sender that stops or trickles would hold the connection and the memory read so far
                let wait = BODY_IDLE.min(deadline.saturating_duration_since(tokio::time::Instant::now()));
                let Ok(chunk) = tokio::time::timeout(wait, body.next()).await else {
                    slow.store(true, Ordering::SeqCst);
                    return Some((Err(axum::Error::new("Anfrage zu langsam")), None));
                };
                let chunk = chunk?;
                let seen = seen + chunk.as_ref().map_or(0, |c| c.len() as u64);
                if seen > max {
                    flag.store(true, Ordering::SeqCst);
                    discard(body).await;
                    return Some((Err(axum::Error::new("Anfrage zu groß")), None));
                }
                Some((chunk, Some((body, seen))))
            }
        }))
    });
    let res = next.run(limited).await;
    // whatever the route made of the body that was cut off
    if exceeded.load(Ordering::SeqCst) {
        too_large().into_response()
    } else if stalled.load(Ordering::SeqCst) {
        let mut res = ApiError::new(408, "Die Anfrage kam zu langsam an. Bitte versuche es noch einmal.").into_response();
        // the rest is not read: the connection ends with this answer
        res.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
        res
    } else {
        res
    }
}

/// Longest pause while a request's body arrives, and longest time for all of it. The head has its own limit in the
/// server (`fundament`).
#[cfg(not(test))]
const BODY_IDLE: Duration = Duration::from_secs(30);
#[cfg(test)]
const BODY_IDLE: Duration = Duration::from_millis(200);
const BODY_TOTAL: Duration = Duration::from_secs(10 * 60);

async fn discard(mut rest: BodyDataStream) {
    let drain = async {
        let mut seen = 0;
        while let Some(Ok(chunk)) = rest.next().await {
            seen += chunk.len();
            if seen > MAX_DISCARD {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(30), drain).await;
}

/// Accepts the rest of a refused request in the background and throws it away, so that the answer can go out at once.
/// If the server closed the connection while the client is still sending, the client would often see a network error
/// instead of the answer. `limit_body` has limited the body already.
pub fn discard_later(req: Request) {
    tokio::spawn(discard(req.into_body().into_data_stream()));
}

/// Headers for all answers: no embedding in foreign pages, no guessing of the type
pub async fn security_headers(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let api = req.uri().path().starts_with("/api/");
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    let mut set = |k: HeaderName, v: &'static str| h.insert(k, HeaderValue::from_static(v));
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(header::X_FRAME_OPTIONS, "SAMEORIGIN");
    set(header::REFERRER_POLICY, "same-origin");
    if state.production {
        set(header::STRICT_TRANSPORT_SECURITY, "max-age=31536000");
    }
    // Forms and images only to and from the app itself: what a page of the wiki or a mistake in the app shows cannot
    // send anything elsewhere or load from there
    h.entry(header::CONTENT_SECURITY_POLICY).or_insert(HeaderValue::from_static(
        "frame-ancestors 'self'; form-action 'self'; base-uri 'self'; object-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:",
    ));
    // answers of the API are about people: no cache keeps them, unless the route says otherwise
    if api {
        h.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    }
    res
}

/// Areas that can be switched off and the first part of their path under /api
const MODULE_PATHS: &[(&str, &str)] = &[
    ("vacation", "urlaub"),
    ("roster", "dienstplan"),
    ("members", "mitglieder"),
    ("attendance", "anwesenheit"),
    ("events", "termine"),
    ("duties", "elterndienste"),
    ("announcements", "mitteilungen"),
    ("tasks", "aufgaben"),
    ("projects", "aufgaben"),
    ("documents", "dokumente"),
    ("wiki", "wiki"),
    ("admissions", "akquise"),
    ("hiring", "personal"),
    ("reviews", "gespraeche"),
    ("planning", "planung"),
];

fn module_of(path: &str) -> Option<&'static str> {
    let path = path.strip_prefix("/api").unwrap_or(path);
    let first = path.trim_start_matches('/').split('/').next()?;
    MODULE_PATHS.iter().find(|m| m.0 == first).map(|m| m.1)
}

/// Areas that are switched off can't be reached (404), nor can their public pages
pub async fn module_gate(State(state): State<AppState>, req: Request, next: Next) -> Response {
    if let Some(module) = module_of(req.uri().path()) {
        match settings::module_on(&state.db().await, module).await {
            Ok(true) => {}
            Ok(false) => return ApiError::new(404, "Dieser Bereich ist in der Kita ausgeschaltet").into_response(),
            Err(e) => return ApiError::from(e).into_response(),
        }
    }
    next.run(req).await
}

/// Directory of the built web app: `STATIC_DIR`, otherwise in the repository, otherwise the one in the image. None
/// without a build.
pub fn static_dir() -> Option<PathBuf> {
    let dir = match std::env::var("STATIC_DIR").ok().filter(|v| !v.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => {
            let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/dist");
            if repo.exists() { repo } else { PathBuf::from("/app/web") }
        }
    };
    dir.join("index.html").exists().then_some(dir)
}

/// Serves the web app; unknown paths get index.html, the browser chooses the page
pub fn frontend(state: AppState, dir: &Path) -> Router {
    let files = ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html")));
    Router::new().fallback_service(files).layer(axum::middleware::from_fn_with_state(state, static_headers))
}

/// Headers of the files served. Page `/hallo`: search engines only if the kita allows it (the page also sets `<meta
/// name="robots">`)
async fn static_headers(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let hello = req.uri().path() == "/hallo";
    let mut res = next.run(req).await;
    // ServeDir names no character set; the built files are UTF-8
    let text =
        res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).filter(|v| v.starts_with("text/") && !v.contains("charset"));
    if let Some(v) = text.and_then(|t| HeaderValue::from_str(&format!("{t}; charset=utf-8")).ok()) {
        res.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    if hello {
        // when in doubt (database can't be read) don't allow it
        let indexed = settings::get(&state.db().await).await.is_ok_and(|s| s.get("helloPage").is_some_and(|p| p["indexed"] == true));
        if !indexed {
            res.headers_mut().insert(HeaderName::from_static("x-robots-tag"), HeaderValue::from_static("noindex"));
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_body_that_stops_arriving_is_given_up() {
        use tower::ServiceExt;
        let app = Router::new()
            .route("/api/x", axum::routing::post(|body: axum::body::Bytes| async move { body.len().to_string() }))
            .layer(axum::middleware::from_fn(limit_body));
        let post = |body: Body| axum::http::Request::post("/api/x").body(body).unwrap();
        let ok = app.clone().oneshot(post(Body::from("abc"))).await.unwrap();
        assert_eq!(ok.status(), 200);
        // one piece, then nothing more
        let stuck = stream::once(async { Ok::<_, std::io::Error>("abc") }).chain(stream::pending());
        let started = std::time::Instant::now();
        let res = app.oneshot(post(Body::from_stream(stuck))).await.unwrap();
        assert_eq!(res.status(), 408);
        assert_eq!(res.headers().get(header::CONNECTION).unwrap(), "close");
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn limits_and_modules_by_path() {
        assert_eq!(max_body_bytes("/api/auth/login"), 2 * 1024 * 1024);
        assert_eq!(max_body_bytes("/api/files"), 26 * 1024 * 1024);
        assert_eq!(max_body_bytes("/api/files/1"), 2 * 1024 * 1024);
        assert_eq!(max_body_bytes("/api/hiring/public/apply"), 21 * 1024 * 1024);
        // 25 MB * 4 / 3, rounded up, + 1 MB
        assert_eq!(max_body_bytes("/api/v1/files"), 34_952_534 + 1024 * 1024);
        // as the nested router sees them
        assert_eq!(max_body_bytes("/files"), 26 * 1024 * 1024);
        assert_eq!(max_body_bytes("/hiring/public/apply"), 21 * 1024 * 1024);
        assert_eq!(max_body_bytes("/v1/files"), max_body_bytes("/api/v1/files"));
        assert_eq!(module_of("/wiki/3"), Some("wiki"));
        assert_eq!(module_of("/api/admissions/public/form"), Some("akquise"));
        assert_eq!(module_of("/wikis"), None);
        assert_eq!(module_of("/settings/modules"), None);
        // each key is a known area
        for (path, module) in MODULE_PATHS {
            assert!(crate::permissions::MODULES.iter().any(|m| m.0 == *module), "{path}");
        }
    }
}
