# Bollerwagen

- **Language:** everything for developers is English: code, comments, API, docs, commits. What users read (interface, emails, legal texts) is German; write „Erziehungsberechtigte“ there, not „Eltern“.
- **This repository becomes public.** Never commit keys, `.env`, real data of a kita, or names, addresses and procedures of anyone's hosting, not even while it is still private.
- **Checks before every pull request:** `scripts/ci.sh`. Don't bypass the git hooks. Lints only with `#[expect(..., reason = "…")]`, no `unwrap()` outside tests.
- **HTTP tests** are in `tests` and run with `scripts/test-http.sh [file]` (`KITA_RUST_BIN` for a server already built; debug builds are too slow). Every answer is checked against `openapi.json`: change it together with the route, then `npm run contract`. New tables and columns also go into `tests/schema`.
- **Boundaries:** in the web app, import other areas only through `pages/<area>/index.ts`.
- **Migrations** only add; the previous version keeps running for a moment during an update (`scripts/check-migrations.mjs`).
