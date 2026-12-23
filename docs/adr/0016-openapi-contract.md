# 16. openapi.json is the contract between web app and server

- Status: accepted
- Date: 2026-12-21

## Context

The web app is written in TypeScript, the server in Rust. With several hundred operations, a renamed field must be noticed while building and not by users.

## Decision

- **`openapi.json` in the repository describes the internal API** (374 operations on 274 paths).
- **`npm run contract` generates the types of the web app** from it (`api-contract.gen.ts`), used by the typed client of Hono. The generated file is checked in, and `scripts/ci.sh web` fails if it is out of date.
- **Error answers are described once**, `{ "error": "…" }`.
- **A test compares it with the router** in both directions (`server/tests/openapi.rs`). Routes that are not part of it on purpose are listed there with the reason.
- Two extensions say what OpenAPI can't: `x-format: body` for raw answers such as files and streams, `x-status: any` for answers without a fixed status.

## Consequences

- Whoever changes a route changes `openapi.json` in the same pull request. The HTTP tests check every answer against it ([ADR 17](0017-http-test-suite.md)).
- The file describes types, not every rule: limits on length are only in the code.
- It is about 1 MB. Repeated parts are components with stable but clumsy names.
- The public API is separate ([ADR 10](0010-public-api-from-one-catalogue.md)).

## What didn't work

- **A client library for OpenAPI** (openapi-fetch): every call would look different, without better checks.
- **Everything inline** without components: two and a half times the size.
