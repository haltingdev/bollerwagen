# 22. English for developers, German for users

- Status: accepted
- Date: 2026-12-22

## Context

The app is made for kitas in Germany, but its code is open. Contributors should be able to follow the reasons, not only the code.

## Decision

- **English:** code, comments, tests, API paths, enum values, keys of the audit log, log messages, docs, decision records, backlog, commits, pull requests, issues.
- **German:** everything users read, that is interface, mails, error messages, legal texts.
- **German domain words stay where a translation would mislead** (Kita, Vorstand, Kita-Jahr). The [glossary](../interface.md#glossary) explains them.
- In texts for users, „Erziehungsberechtigte“ instead of „Eltern“.

## Consequences

- Existing German values in the database and the API (`krank`, `urlaub`, `gruppe_team`) stay. Changing them would need migrations and break clients.
- An error message is written for its reader: German if the interface shows it, English if only the log does.

## What didn't work

- Nothing recorded.
