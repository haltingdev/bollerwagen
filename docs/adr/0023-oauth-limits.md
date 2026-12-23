# 23. OAuth: a limit on registrations, and reused refresh tokens end the connection

- Status: accepted
- Date: 2026-12-22

## Context

Anyone can register an app without signing in, as the MCP standard provides. With only a total of 500, whoever fills the list keeps every new app out. And if a refresh token was merely refused the second time, a thief who refreshes first would keep the access unnoticed.

## Decision

- **20 registrations per IP address and hour**, then 429. Only accepted ones count. That is more than for the application forms, because large services register for many people from few addresses.
- **When the list is full, registrations without a connection make room after one hour**, otherwise after a week.
- **All refresh tokens of a connection share a part:** `kkr_<family>.<secret>`. Only a hash of the family is stored. Any older token is recognised by it, without a list of used ones.
- **An older token ends the connection**, access tokens included, with an entry `oauth.reuse_detected` in the audit log. The person connects the app again.
- **60 seconds of grace:** right after the exchange an old token is only refused. Apps repeat a request when the answer got lost; that is not theft.

## Consequences

- A copy used within the 60 seconds is refused and not reported. If the copy was used first, the next attempt of the real app ends the connection.
- An app that loses an answer has to be connected again.
- The limit needs `TRUST_PROXY` behind a proxy.
- Someone with many addresses can still fill the list for an hour. Existing connections are not affected.

## What didn't work

- **Remembering only the previous token** misses an older copy, for example from a backup.
- **The number of the connection in the token** needs no column, but anyone could guess it and end other people's connections.
