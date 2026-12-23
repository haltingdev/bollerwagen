# 20. The interface to a hosting platform is optional

- Status: accepted
- Date: 2026-12-21

## Context

The app should run on a single server as well as on a platform that looks after many kitas. A platform needs to know whether an instance is healthy, and often sends its mail. It should not see the data.

## Decision

- **The interface is a specification of its own** in [docs/spec](../spec/README.md), taken over without the name of the platform, with test vectors that the server is checked against. It is switched on by the variables of the platform; without them the code does nothing.
- **The name of the platform is a setting.** A platform names its variables and headers after itself. `PLATFORM_PREFIX` says which name that is, so the code knows no platform. If it is missing while variables are set that only a platform sets, the server doesn't start: otherwise it would send no heartbeat and repeat no deletions after a step back ([ADR 25](0025-repeated-deletions-after-a-step-back.md)).
- **Heartbeat every minute**, signed: version, state, counters. Numbers only, no names, addresses or error texts.
- **Mail through a relay** if no SMTP server is set. The access comes with the answer to the heartbeat and is short-lived.
- **On a platform the server insists on production mode and an S3 store**, because a local directory would not survive a move.
- **`/api/health` is the same everywhere.**

## Consequences

- One image for both ways of running it.
- The platform learns the number of children and of active accounts.
- The answer to the heartbeat can contain `billing` and `limits`; the app ignores both.
- Backups are the platform's task there, the app's own stay off.

## What didn't work

- **A separate timer for the first heartbeat:** the scheduler runs everything once at start anyway, so two went out.
- **Writing to a local directory when the store is not configured:** nobody noticed that files were in the wrong place. Now the start fails.
