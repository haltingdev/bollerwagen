# 17. Tests talk to the real server over HTTP

- Status: accepted
- Date: 2026-12-21

## Context

Most mistakes with consequences are about rights: who gets which field at which moment. They show at the border of the app, across several modules. Many cases need a state that the API can't create, such as records from last year.

## Decision

- **The test suite starts the real server and talks to it over HTTP**, with sign-in, cookies and rights.
- **With `KITA_TEST_API=1` the server offers test endpoints** under `/api/__test`: reset, SQL, create people, run a job for a given date, read mails, webhooks and push messages.
- **They can do anything**, so the server then keeps its database in memory, listens on 127.0.0.1 only and refuses to start in production.
- Each worker has its own server, so files run in parallel.
- Every answer is checked against `openapi.json`, those of the public API against the description the server hands out.
- Tests that need other settings start a server of their own.
- Calculations and formats are tested in Rust next to the code.

## Consequences

- The tests don't know the inside of the server and survive rebuilding it.
- Simultaneous requests can be tested for real: two people taking the last place.
- They are slower than tests in the process, and errors need a look into the log of the server.

## What didn't work

- **Creating all data through the public API:** old records and past times are out of reach, so retention periods and reminders could not be tested.
- **One server for all workers:** each test resets the database, and files running in parallel overwrote each other.
- **Comparing refusals only:** a wrong id gives 404, too, and the test looks fine. Each case needs one that succeeds.
- **Debug builds:** hashing passwords for the test accounts took most of the time. The suite runs against a release build.
