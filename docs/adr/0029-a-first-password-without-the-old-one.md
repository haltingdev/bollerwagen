# 29. A password can be set without the old one right after signing in by mail

- Status: accepted
- Date: 2026-12-23

## Context

People who were imported or invited by link have no password. Changing the password asked for the current one, so they could not set one alone. Dropping the question altogether would turn every open session, for example on a shared computer, into a way to take over the account for good.

## Decision

1. **For 15 minutes after signing in with a link or code from a mail**, that session may set a password without the current one, once. The server remembers such sessions in memory only (`auth::LinkSessions`); after a restart one signs in by mail again.
2. **Never with an access key or an OAuth connection**, and never in a session that began with a password.
3. **A mail tells the person** that a password was set this way, and all other sessions end before it is sent.
4. `GET /api/auth/me` says with `passwordWithoutCurrent` whether the session may do so, and the account page then leaves the field out.

## Consequences

- Who controls the mailbox controls the account. That was true before: the same person could sign in by link at any time. New is only that they can leave a password behind, and the mail makes that visible.
- With several server processes the note would have to move into the database. There is one process today.

## What didn't work

- **Asking only whether the account has no password yet:** imported people would be covered, but nobody who forgot theirs, and a session of unknown age could set it.
