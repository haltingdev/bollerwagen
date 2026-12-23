//! Counters for requests to /api since the last heartbeat: number, 5xx, response times (for p95). Without paths, ids or
//! contents. There is one process, so they are simply in memory.

use std::sync::Mutex;
use std::time::Instant;

use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::Response;

use crate::AppState;

const MAX_SAMPLES: usize = 10_000;

#[derive(Default)]
pub struct HttpCounters {
    inner: Mutex<Counts>,
}

#[derive(Default, Clone)]
struct Counts {
    requests: u64,
    errors5xx: u64,
    samples: Vec<f64>,
}

/// Window since the last heartbeat; `samples` only to put it back after a failure
pub struct HttpWindow {
    pub requests: u64,
    pub errors5xx: u64,
    pub p95_ms: Option<u64>,
    samples: Vec<f64>,
}

impl HttpCounters {
    pub fn record(&self, status: u16, ms: f64) {
        let mut c = self.inner.lock().expect("not poisoned");
        c.requests += 1;
        if status >= 500 {
            c.errors5xx += 1;
        }
        if c.samples.len() < MAX_SAMPLES {
            c.samples.push(ms);
        }
    }

    /// Takes the window and resets the counters
    pub fn drain(&self) -> HttpWindow {
        let c = std::mem::take(&mut *self.inner.lock().expect("not poisoned"));
        let mut sorted = c.samples.clone();
        sorted.sort_by(f64::total_cmp);
        let p95_ms = (!sorted.is_empty()).then(|| {
            let i = ((sorted.len() as f64 * 0.95).ceil() as usize).saturating_sub(1).min(sorted.len() - 1);
            sorted[i].round() as u64
        });
        HttpWindow { requests: c.requests, errors5xx: c.errors5xx, p95_ms, samples: c.samples }
    }

    /// After a failed delivery: adds the window again, so nothing is lost
    pub fn restore(&self, w: HttpWindow) {
        let mut c = self.inner.lock().expect("not poisoned");
        c.requests += w.requests;
        c.errors5xx += w.errors5xx;
        let mut samples = w.samples;
        samples.append(&mut c.samples);
        samples.truncate(MAX_SAMPLES);
        c.samples = samples;
    }
}

/// Middleware for /api: counts every request with status and duration
pub async fn count(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let start = Instant::now();
    let res = next.run(req).await;
    state.http.record(res.status().as_u16(), start.elapsed().as_secs_f64() * 1000.0);
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_drains_and_restores() {
        let c = HttpCounters::default();
        assert_eq!(c.drain().p95_ms, None);
        for ms in 1..=100 {
            c.record(if ms == 50 { 503 } else { 200 }, ms as f64);
        }
        let w = c.drain();
        assert_eq!((w.requests, w.errors5xx, w.p95_ms), (100, 1, Some(95)));
        assert_eq!(c.drain().requests, 0);
        c.record(200, 7.0);
        c.restore(w);
        let w = c.drain();
        assert_eq!((w.requests, w.errors5xx), (101, 1));
    }
}
