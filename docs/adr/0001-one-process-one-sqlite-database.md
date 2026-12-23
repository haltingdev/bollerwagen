# 1. One process and one SQLite database per kita

- Status: accepted
- Date: 2026-11-12

## Context

A kita has some dozens of families, a small team and few writes per minute. It is often run by volunteers, on a small server and with little time for operation. The data is about children, so mixing up two kitas must be impossible.

## Decision

- **One modular server process** with areas behind clear boundaries, no separate services.
- **One SQLite file per kita** in WAL mode. The app knows only one kita; there is no tenant column.
- **Load, check and write run in one `BEGIN IMMEDIATE` transaction.** Two requests at once can't both pass a check for the last free place. Mails, notifications and webhooks follow after the commit.
- Background jobs run in the same process and take a lease in the database, so a second process during an update does no harm ([ADR 6](0006-notifications-and-jobs.md)).

## Consequences

- There is one file to back up, moving means copying a folder, and a test database is there in milliseconds.
- One writer at a time is enough here. It would not be for a chat with many messages; that would become a separate system.
- The process can't run several times in parallel for more than an update. Limits and live updates therefore stay in memory.
- Evaluations across kitas are not possible in the app, on purpose.

## What didn't work

- **One database for many kitas:** a tenant column in every table, and one forgotten filter would show data of other people's children.
- **Several server processes in parallel:** would need a shared store for limits and live updates, and a worker of its own for the jobs.
