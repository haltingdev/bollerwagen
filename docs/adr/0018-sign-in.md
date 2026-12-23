# 18. Sign-in by mail link or password, invitations instead of registration

- Status: accepted
- Date: 2026-12-21

## Context

Guardians sign in rarely and forget passwords. The server is reachable from everywhere. Nobody should find out whether a mail address belongs to a family of this kita.

## Decision

- **A mail with a link and a code**, valid for 15 minutes and once. The code belongs to its link and allows 5 attempts. A password is optional.
- **The answer is the same whether the address exists or not.**
- **Limits:** 5 failures per address and 30 per IP address in 15 minutes. Requests for links and sign-ins count separately, otherwise a stranger could lock somebody out by asking for links. Wrong codes also add up over a day (20 per address): six digits and 5 tries every 15 minutes would otherwise be 480 guesses a day. Whoever is locked out of codes still gets in with the link in the same mail.
- **Sessions** last 30 days. The cookie carries a random token, the database only its hash.
- **No open registration.** Invitations are for one account (7 days) or for one role, each used once. The role of the board is never given by link.
- **The first account** is created with a one-time token or a command on the server.
- **The mail address is the key to the account.** Only `users.manage` changes it, so that nobody can take over an account of the board by changing its address. For people who are only guardians or members, `people.manage` is enough. A change ends all sessions and is noted in the audit log.

## Consequences

- Whoever can read the mailbox can sign in. That is also true for resetting a password.
- Without working mail there are only passwords.
- The counters are in memory and start again with the server.
- Behind a proxy, `TRUST_PROXY` has to be right, otherwise all share one limit.
- Somebody without a password can't set one alone yet (backlog).

## What didn't work

- **One counter for links and passwords:** see above.
- **Not counting requests for links at all:** would allow testing addresses and sending mail without limit.
- **Reports without signing in, by a permanent personal link:** convenient, but a risk for data about health.
