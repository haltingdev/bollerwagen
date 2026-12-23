# 15. The server is written in Rust, with building blocks from fundament

- Status: accepted
- Date: 2026-12-21

## Context

Every kita has a server of its own, so memory and size of the image count many times over. The app should be small enough for the cheapest server, start at once and run for years with few updates of dependencies.

## Decision

- **Rust with axum, tokio and sqlx** on SQLite. One crate with a flat list of files, one binary, one image without a shell.
- **General building blocks come from `fundament`:** configuration, shutdown, SQLite pool, migrations, scheduler, passwords, sessions, SMTP, file store and encryption. **Formats and rules are in the library, tables and texts in the app.**
- **Rules needed on both sides** (leave days, holidays, dates, staffing) exist in Rust and TypeScript, checked against the same test cases in `shared/vectors`.
- **`panic = "abort"`** and `unwrap()` only in tests: an error is an answer, not a crash.
- Password checks (scrypt) use much memory for a moment; the image is set up to give it back.

## Consequences

- Some megabytes of memory at rest.
- Compiling takes minutes, and contributors need Rust.
- A change of a shared rule has to be made twice. The common test cases catch a forgotten side.
- `fundament` is versioned separately; a change there needs a release first.

## What didn't work

- **Reading input into fixed structures with optional fields:** "missing" and `null` became the same, although one means "leave it" and the other "empty it".
- **The default of the memory allocator:** after many sign-ins 134 MiB stayed occupied. A fixed threshold brings that down to 7, for about 12 % fewer sign-ins per second.
- **SQLite in memory with several connections:** each one sees a database of its own. Tests use exactly one.
