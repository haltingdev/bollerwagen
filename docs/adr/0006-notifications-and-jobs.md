# 6. Notifications in one place, sent through an outbox; jobs in the server process

- Status: accepted
- Date: 2026-11-12

## Context

Every area wants to tell people something: in the app, by mail, on the phone. Sending fails now and then, and reminders have to go out without anybody clicking.

## Decision

- **Areas call `notify`.** It writes to the inbox and decides by each person's settings about mail and push.
- **Mails go to an outbox table first** and are sent by a job, one recipient per message, with 8 attempts over about two hours. An entry is claimed before sending, so two processes don't send it twice. The body is deleted once it has been sent.
- **Web push without a service of our own** (2026-11-23): encrypted for the device, only to known push services. On request the lock screen shows the topic only.
- **A scheduler in the process** runs all jobs under a lease of 90 seconds. Reminders note in the database that they went out.
- **Live updates** by server-sent events, only as a hint to load again, and only for the notification counter and the attendance list.

## Consequences

- A failing mail server never stops an action, but a mail can arrive late.
- If a process dies between sending and noting it, a mail can come twice.
- Without another process nobody notices a stuck job except through the health answer.

## What didn't work

- **Mails built by each area itself:** became confusing as soon as several areas sent some, and reminders need a scheduler anyway.
- **An event bus between areas:** a direct call is easier to follow.
- **Chat in the app:** a different load, and SQLite has one writer. If at all, an existing system is connected.
