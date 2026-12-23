# The product interface, contract version 2

What an application implements to run as a product on the hosting
platform: how it is started, what it reports, and how it sends mail.
Written for the people who build the application's own client; nothing
here depends on the platform's code.

- Version: contract 2 (2026-12-21)
- Vectors: [`vectors/product-v2.json`](vectors/product-v2.json)
- Licence: this document CC BY 4.0, the vectors MIT. Copy both into a
  product's repository, with the version they were made for.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

In this copy the platform's own name is left out: `<PREFIX>` stands for
the prefix a platform gives its variables, `<prefix>` for the same in
lower case in its headers. Nothing else is changed.

## 1. The image and the process

1. A release is one OCI image, referenced by digest, for linux/amd64 and
   linux/arm64.
2. The process listens on the product's configured port (1024 or
   higher), on all interfaces. TLS ends in front of it; it gets plain
   HTTP. It runs as uid 1000 with a read-only root file system; only
   `/data` and `/tmp` are writable.
   An instance can have several hostnames (one per app of a suite, for
   example); all of them reach this one port, and the application tells
   them apart by the `Host` header. Ports on loopback inside the
   container are the application's own (for peers in one process).
3. `GET <health path>` answers 200 once the application can serve
   requests, and anything else while it can't. There is one health
   check per instance: a process with several apps answers 200 only
   when all of them can serve. It MUST answer within
   2 s and MUST NOT need a login.
4. **Draining on SIGTERM**: answer the health check with 503 at once,
   keep serving for a few seconds (the proxy checks health every
   second and then sends traffic to the other version), finish the
   requests in flight, and exit. It MUST NOT wait for idle keep-alive
   connections; after 30 s it is killed.
5. Outbound connections are allowed (APIs, the customer's own mail
   servers on 587, 465, 993). Port 25 isn't guaranteed.
6. Logs go to stdout and stderr, one line per event. Logs MUST NOT
   contain secrets, mail contents or personal data beyond IDs.

## 2. Data

1. Everything that must survive a restart lives in the SQLite files
   under `/data` that the product declares (`/data/<name>.db`). They are
   replicated continuously and restored before the process starts on a
   new host. Anything else on the volume can be lost.
2. Files the application stores (uploads) go to its own object storage,
   never to the volume.
3. **Two processes, one volume.** During a release the old and the new
   version run side by side for a short while on the same files.
   So:
   - migrations only add (tables, columns with defaults, indexes);
     removing something takes a second release, after nothing reads it;
   - the older version MUST still start against the newer database;
   - SQLite runs in WAL mode with a busy timeout (5 s is plenty) and
     takes no exclusive locks. `BEGIN IMMEDIATE` for a transaction that
     writes is fine and recommended;
   - periodic jobs SHOULD hold a lease in the database (a row with an
     owner and an expiry) so only one process runs each.
4. **What the platform guarantees for WAL mode.** The volume is a local
   file system, never a network one. Every process that opens a database
   runs on the same host, also during a release. Copies are made by
   SQLite-aware means (replication, `VACUUM INTO`), never of the `.db`
   file alone while a process has it open.

5. **After a step back.** An operator can take an instance back to an
   earlier state of its databases. It then starts with
   `<PREFIX>_RESTORE_ID`, a number for this step, and
   `<PREFIX>_RESTORE_PREVIOUS_DIR`, a directory with the newer
   databases under their file names (with their `-wal` files). Data of
   people that was deleted in between is back in the earlier state, so
   the application MUST repeat such deletions, in its database and its
   object storage, before its health path answers 200:
   - it does so once per `<PREFIX>_RESTORE_ID`, and can be interrupted
     and started again at any point;
   - it treats the directory as input only; it is deleted after the
     instance is healthy. If it is missing, there is nothing to do;
   - the earlier state may have an older schema than the newer
     databases.

   Files deleted between that moment and the step back reappear in the
   object storage shortly after the start, except those the application
   deletes from then on.

## 3. The environment

The platform sets these variables. Names starting with `<PREFIX>_` are
reserved: an application MUST NOT expect others with that prefix.

| Variable | What |
|---|---|
| `<PREFIX>_INSTANCE_ID` | The instance's ID: 3–40 characters of `a-z`, `0-9` and `-`, not starting or ending with `-` |
| `<PREFIX>_HEARTBEAT_URL` | Where to send the heartbeat, an absolute `https://` URL (plain `http://` only in development) |
| `<PREFIX>_HEARTBEAT_KEYS` | One or more keys separated by commas, the first being the newest. Whitespace around each and empty entries are ignored |

After a step back to an earlier state (section 2, point 5), and only
until it has succeeded, also:

| Variable | What |
|---|---|
| `<PREFIX>_RESTORE_ID` | Which step back this is, a positive integer |
| `<PREFIX>_RESTORE_PREVIOUS_DIR` | The directory with the newer databases |

Every other variable the application reads is declared by the product
(names in upper case: `A-Z`, `0-9`, `_`, starting with a letter), with
its value or its source. An application SHOULD fail at start, with the
variable's name, when one it needs is missing.

Without `<PREFIX>_HEARTBEAT_URL` (local development, tests) the
application runs normally and sends no heartbeat.

A product that scans uploads asks for ClamAV in its configuration.
Then, and only then, the platform also sets:

| Variable | What |
|---|---|
| `CLAMAV_HOST` | The host name of a clamd the application reaches over its own network |
| `CLAMAV_PORT` | Its TCP port, `3310` |

The application sends each file with clamd's `INSTREAM` command
(chunks of a 4-byte big-endian length and the data, then a zero
length) and reads `stream: OK` or `stream: <name> FOUND`. Streams over
100 MB are refused. clamd pauses for a few seconds while it loads new
signatures, and is briefly away when it restarts: the application
SHOULD wait some seconds before it gives up and SHOULD then refuse the
upload rather than store it unscanned. Without `CLAMAV_HOST` it does
not scan. These values win over any the product declares itself.

## 4. The heartbeat

### 4.1 Sending

Every 60 s (± a few seconds of jitter), and once shortly after start:

```
POST <PREFIX>_HEARTBEAT_URL
content-type: application/json
x-<prefix>-instance: <instance id>
x-<prefix>-signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
```

- A timeout of about 10 s is enough. A failed heartbeat isn't retried;
  the next one comes a minute later.
- Answers: 200 with a [response](#43-the-response); 400 the body was
  refused (a bug in the client: log it); 401 unknown instance or bad
  signature (log it; keys may be in rotation, keep trying); 5xx try
  again next minute.

### 4.2 The body

JSON, fields in camelCase. Unknown fields are refused. Send every
field below, `null` where it has no value; `metrics` may be left out
when there are none.

| Field | Type | What |
|---|---|---|
| `schema` | integer | `2` |
| `instance` | string | the same as `<PREFIX>_INSTANCE_ID` |
| `sentAt` | RFC 3339 time, UTC | when this heartbeat was made |
| `build.version` | string | the release's SemVer, or `dev` |
| `build.gitSha` | string | the commit the image was built from, or `unknown` |
| `build.builtAt` | time or null | when the image was built |
| `startedAt` | time | when the process started |
| `lastMigration` | string or null | the name of the last migration applied |
| `http.requests` | integer ≥ 0 | requests since the last heartbeat that was answered 200 |
| `http.errors5xx` | integer ≥ 0 | of those, answered with 5xx |
| `http.p95Ms` | number ≥ 0 or null | 95th percentile response time; null without requests |
| `jobs.failing` | array of strings, at most 32 | background jobs whose last run failed, by name |
| `storage.databases` | array, no fixed limit | per declared database: `path` (`/data/<name>.db`), `bytes`, `walBytes` |
| `storage.volumeFreeBytes` | integer or null | free space on the volume |
| `mail.queued` | integer ≥ 0 | mails waiting to be sent, through the relay or not (all the instance's outgoing mail) |
| `mail.failed24h` | integer ≥ 0 | of those, mails that failed for good in the last 24 h |
| `metrics` | object, at most 32 entries | product metrics: name → finite number. Names: `a-z`, `0-9`, `_`, starting with a letter, at most 40 characters |

Metrics are counts and technical figures (`children`, `tickets_open`).
A heartbeat MUST NOT carry names, addresses, free text or error
messages.

The counters in `http` cover the time since the last heartbeat that was
answered 200, so none are lost when one fails.

### 4.3 The signature

```
t  = current Unix time in seconds
v1 = lowercase hex of HMAC-SHA256(key, "<t>" + "." + <body bytes>)
header = "t=<t>,v1=<v1>"
```

- Sign with the first key of `<PREFIX>_HEARTBEAT_KEYS`. During a
  rotation the platform accepts each key it lists.
- Sign the exact bytes that are sent. Serialize once, sign, send that
  buffer.
- The platform refuses a `t` more than 120 s away from its own clock.
- The key is used as given (its UTF-8 bytes), not hex-decoded.

### 4.4 The response

```json
{
  "mail": {
    "token": "<opaque>",
    "relayUrl": "https://…",
    "undeliverable": [
      { "address": "<hash>", "kind": "bounce", "at": "2026-12-19T08:30:00Z" }
    ]
  },
  "billing": "paid",
  "limits": { "children": 50, "file_bytes": 10737418240 }
}
```

- A client MUST ignore fields it doesn't know.
- `mail` absent or null: the instance has no mail relay; don't send.
- `token` is opaque: keep the latest one and send it as it is. It is
  valid for 24 h and comes with every response.
- `undeliverable` (may be absent = empty): addresses that bounced or
  complained in the last 30 days, as [hashes](#52-address-hashes), with
  `kind` one of `bounce`, `mailbox_not_found`, `complaint`,
  `blocklisted`. Don't send to them; show it where the address is
  managed. The list is complete each time: an address missing from it
  can be sent to again.
- `billing` (may be absent or null = not said): `paid` or `free`. On a
  free instance the app shows no subscription and asks for no payment.
- `limits` (may be absent = none): the limits in force, name → integer
  from 0 to 2^53 − 1. Names are formed like metric names; which ones
  exist is agreed per product. The list is complete each time: a limit
  missing from it no longer applies. Ignore names you don't know.

The platform doesn't enforce limits, the app does:

- Keep `billing` and `limits` of the last 200 response in the database,
  so that they hold after a restart and while the platform can't be
  reached. Before the first response there are none.
- Being at the limit is allowed, being above it isn't. Use may already be
  above a limit that was lowered: an app MUST NOT delete anything
  because of it, and reading, deleting and exporting keep working.
- Report the use as a [metric](#42-the-body), so that the platform can
  show it beside the limit and alert.

## 5. Mail

### 5.1 Sending

```
POST <relayUrl>/v1/send
authorization: Bearer <token>
content-type: application/json

{ "to": ["…"], "subject": "…", "text": "…", "html": "…", "replyTo": "…" }
```

| Field | Rule |
|---|---|
| `to` | 1–100 plain addresses (`local@domain.tld`, no display names, no `<>,;"` or spaces, at most 254 characters) |
| `subject` | 1–300 characters, one line |
| `text` | 1–200 000 characters, required |
| `html` | optional, 1–500 000 characters |
| `replyTo` | optional, one plain address |

Other fields are refused: the sender's address and display name come
from the platform, so an instance can't send as anyone else. Each
recipient gets their own mail and doesn't see the others.

Answers, with `{ "results": [{ "to": "<hash>", "id": "…" } | { "to": "<hash>", "error": "…" }] }`
where there are results, otherwise `{ "error": "…" }`:

| Status | Meaning | What to do |
|---|---|---|
| 202 | all sent | — |
| 207 | some sent | retry only those with `error` |
| 502 | none sent | retry later with backoff |
| 429 | a limit was reached (`retry-after` header, seconds) | wait that long; nothing was sent |
| 400 | the request is invalid | don't retry |
| 401 | token missing, expired or revoked | wait for the next heartbeat's token, then retry |

Limits are checked for all recipients before any is sent, so a 429
means nothing went out.

### 5.2 Address hashes

An address is matched without being sent: the first 16 lowercase hex
characters of the SHA-256 of the address, trimmed of whitespace and
lowercased (Unicode lowercase).

## 6. Source and business

- **Source**: an application under the AGPL links, on every page or in
  its about page, the source of the commit it runs (`build.gitSha`).
- **Business** (accounts, sign-ups, billing, notices to customers) is
  the product's own, through the platform's product API and webhooks,
  never through the heartbeat.

## 7. Test vectors

[`vectors/product-v2.json`](vectors/product-v2.json):

- `heartbeat.documents`: heartbeat bodies with `valid` true or false
  and a `name` saying why. A client's serializer SHOULD produce only
  valid ones; its tests MAY check them against a schema of its own.
- `heartbeat.signing`: a key, a time, the body bytes and the exact
  header that results.
- `heartbeat.verify`: body, header, keys, and whether the platform
  accepts it at `now`, for clients that want to test their signing
  against edge cases.
- `heartbeat.keyLists`: values of `<PREFIX>_HEARTBEAT_KEYS` and the
  keys they mean.
- `heartbeat.responses`: responses and the `mail`, `billing` and
  `limits` a client takes from them.
- `mail.addressHashes`: addresses and their hashes.
- `mail.send`: send requests and whether the relay accepts them.

The keys and mail tokens in the vectors are examples, published here
and never used anywhere. Secret scanners (gitleaks and the like) may
still flag them; exempt the vectors file by path rather than changing
the values, which the tests compare byte for byte.

## Changes

- **2** (2026-12-22): `billing` and `limits` in the heartbeat response;
  additions only, older clients ignore them.
- **2** (2026-12-21): first published version.
- **2**, clarified (2026-12-21): several hostnames on one port, one
  health check per instance, outbound connections, what `mail.*`
  counts. No change to the wire format or the vectors.
- **2**, clarified (2026-12-21): the vectors' example keys and secret
  scanners (§7). No change to the wire format or the vectors.
- **2**, clarified (2026-12-21): the optional `CLAMAV_HOST` and
  `CLAMAV_PORT` for products that scan uploads (§3). No change to the
  wire format or the vectors.
