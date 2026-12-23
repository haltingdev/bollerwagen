# 11. Webhooks carry ids, not contents, and never reach internal addresses

- Status: accepted
- Date: 2026-11-17

## Context

Webhooks send data to addresses that the kita enters. They end up in automation services, logs and chat channels. And a server that calls any address can be used to reach its own network.

## Decision

- **Events contain ids, dates and kinds.** Who needs more asks the API with a key that may see it.
- **Signed** with a secret per webhook, including the time against replays. Repeated with growing pauses, 8 times.
- **The check of the address is part of the connection:** the HTTP client resolves names through a resolver that refuses private, local and reserved addresses. A name that answers differently the second time gets nowhere. No redirects, no proxy from the environment.
- **The Slack format** (2026-12-20) sends readable text, only to `hooks.slack.com`, with titles but never names of children, families or applicants.

## Consequences

- Receivers need a second request for details.
- Titles in Slack are visible to the whole channel, even if the entry has an audience.
- For a receiver in the own network there is a switch, `WEBHOOKS_ALLOW_PRIVATE=1`.

## What didn't work

- **Checking the address only before the request:** between check and connection the name can change its address.
- **Comparing addresses as text:** `::ffff:127.0.0.1` has several spellings, and one got through. Now the number counts.
