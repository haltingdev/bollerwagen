# Architecture decision records

Every decision that others would otherwise have to guess gets a record, in the same pull request as the work. It says what was decided and why, and what was tried or rejected, so nobody has to go the same way twice.

## Format

One decision per file, `NNNN-short-title.md`, numbered in order:

```markdown
# N. Title that states the decision

- Status: accepted        # proposed | accepted | superseded by N | amended by N
- Date: YYYY-MM-DD

## Context
## Decision
## Consequences
## What didn't work
```

- **Consequences** include the unpleasant ones.
- **What didn't work** covers failed attempts and rejected alternatives. Only what really happened or was really considered; otherwise "Nothing recorded".
- A record is not rewritten when the decision changes. A new one replaces it, and the old one says so in its status.

Records 1 to 26 were summarised from earlier notes when this repository was created. The dates are those of the original decisions.

## Index

| Nr. | Decision | Date |
|---|---|---|
| [1](0001-one-process-one-sqlite-database.md) | One process and one SQLite database per kita | 2026-11-12 |
| [2](0002-people-roles-permissions.md) | A person exists once; permissions follow from roles, and there is no technical administrator | 2026-11-13 |
| [3](0003-groups-families-guardians.md) | Groups over time, families apart from guardianship, sharing only if both want it | 2026-11-12 |
| [4](0004-audiences-and-subjects.md) | One model for who may see something, one anchor for comments and files | 2026-11-12 |
| [5](0005-calendar-from-sources.md) | The calendar collects from areas and stores nothing | 2026-11-12 |
| [6](0006-notifications-and-jobs.md) | Notifications in one place, sent through an outbox; jobs in the server process | 2026-11-12 |
| [7](0007-files-through-the-server.md) | Files outside the database, always through the server | 2026-11-12 |
| [8](0008-one-sidebar.md) | One sidebar with areas, tabs for related pages | 2026-11-12 |
| [9](0009-own-wiki.md) | A wiki of our own, without editing together live | 2026-11-13 |
| [10](0010-public-api-from-one-catalogue.md) | The public API comes from one catalogue and calls the internal API | 2026-11-17 |
| [11](0011-thin-webhooks.md) | Webhooks carry ids, not contents, and never reach internal addresses | 2026-11-17 |
| [12](0012-search-index.md) | The search index only proposes, the areas decide | 2026-11-20 |
| [13](0013-encrypted-confidential-files.md) | Confidential files are encrypted by the server | 2026-11-20 |
| [14](0014-migrations-only-add.md) | Migrations only add | 2026-11-16 |
| [15](0015-rust-server.md) | The server is written in Rust, with building blocks from fundament | 2026-12-21 |
| [16](0016-openapi-contract.md) | openapi.json is the contract between web app and server | 2026-12-21 |
| [17](0017-http-test-suite.md) | Tests talk to the real server over HTTP | 2026-12-21 |
| [18](0018-sign-in.md) | Sign-in by mail link or password, invitations instead of registration | 2026-12-21 |
| [19](0019-content-from-strangers.md) | Content from strangers: limits first, risky parsing apart | 2026-12-22 |
| [20](0020-optional-hosting-interface.md) | The interface to a hosting platform is optional | 2026-12-21 |
| [21](0021-same-checks-everywhere.md) | The same checks for people, agents and CI | 2026-12-21 |
| [22](0022-english-for-developers.md) | English for developers, German for users | 2026-12-22 |
| [23](0023-oauth-limits.md) | OAuth: a limit on registrations, and reused refresh tokens end the connection | 2026-12-22 |
| [24](0024-confidential-documents-stay.md) | Confidential documents do not leave through the API and assistants | 2026-12-22 |
| [25](0025-repeated-deletions-after-a-step-back.md) | After a step back, deletions of people's data are repeated | 2026-12-23 |
| [26](0026-agpl-and-issues-only.md) | AGPL-3.0, and issues only at first | 2026-12-23 |
| [27](0027-restore-with-the-server-program.md) | Restoring is part of the server program | 2026-12-23 |
| [28](0028-names-leave-the-audit-log-with-the-data.md) | Names leave the audit log together with the data | 2026-12-23 |
| [29](0029-a-first-password-without-the-old-one.md) | A password can be set without the old one right after signing in by mail | 2026-12-23 |
| [30](0030-a-limited-key-reaches-only-its-selection.md) | A key with a selection of permissions reaches only that selection | 2026-12-23 |
| [31](0031-who-may-do-what-after-the-review.md) | Who may do what: five rules tightened before the code became public | 2026-12-23 |
| [32](0032-writing-the-wiki-on-the-page.md) | Writing the wiki on the page itself, with Markdown behind it | 2026-12-23 |
| [33](0033-read-only-without-a-subscription.md) | A hosted kita without a subscription can only be read | 2027-01-01 |
