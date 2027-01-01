# Operation

What the server reads, writes and reports. To set it up on your own machine see [deploy/README.md](../deploy/README.md); backups and restoring are in [backup.md](backup.md).

## Process

At start the server checks its settings, makes a backup if migrations are pending and backups are set up, applies the migrations, and only then listens on `PORT`. Wrong or incomplete settings stop the start with a message instead of running half-configured.

On `SIGTERM`, `/api/health` answers 503 at once. The server keeps serving for `DRAIN_DELAY_MS`, finishes running requests and jobs, and ends after `SHUTDOWN_TIMEOUT_MS` at the latest. Give the container more time than both together (`docker stop -t 30`).

The image runs as uid 1000, needs `/data` as a volume and contains no shell. Run one process per database.

## Releases

A tag `vX.Y.Z` on `main` publishes a version:

```bash
git switch main && git pull
git tag v0.1.0 && git push origin v0.1.0
```

`.github/workflows/release.yml` then builds the image, starts it once as a test, and publishes `ghcr.io/haltingdev/bollerwagen` for amd64 and arm64 under the version, with a GitHub release that names its digest. `latest` moves along only if no higher version exists. A published version is never changed: a mistake gets a new one.

## Environment variables

### General

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | `http://localhost:5173` | Public address, without a slash at the end. Used in mails and for OAuth, and as the allowed origin of writing requests. Set it in production |
| `KITA_ENV` | (none) | `production`, `development` or `test`. The image sets `production`. If it is missing or misspelled, the server counts as production as soon as `APP_URL` starts with `https://` or the instance id of a hosting platform is set |
| `PORT` | `3000` | Port: on all interfaces in production, otherwise only on this machine (`127.0.0.1`), because the development mailbox can be read without signing in |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front. Without it, all visitors behind a proxy share one address and one limit; set too high, visitors can choose their address |
| `DATABASE_PATH` | `data/kita.db`, image `/data/kita.db` | SQLite file |
| `MIGRATIONS_DIR` | the folder in the repository, image `/app/migrations` | Migrations |
| `STATIC_DIR` | `web/dist`, image `/app/web` | Built web app |
| `RUST_LOG` | `info` | Log filter, for example `warn` or `info,sqlx=debug` |
| `DRAIN_DELAY_MS` | `0`, on a hosting platform `5000` | How long to keep serving after `SIGTERM` |
| `SHUTDOWN_TIMEOUT_MS` | `20000` | How long running requests and jobs may take after that |
| `TMPDIR` | system default | Uploads wait here until they are checked |
| `APP_VERSION`, `GIT_SHA`, `BUILT_AT` | set in the image | Build information in the health answer |
| `SOURCE_URL` | this repository | Address of the source behind the link at the bottom of every page; `{commit}` is replaced by `GIT_SHA`. Whoever runs a changed version sets it to their own source, as the AGPL asks |
| `MALLOC_MMAP_THRESHOLD_` | image `131072` | Gives the memory of password checks back to the system; read by the C library, not by the app |

Production means: session cookie only over HTTPS (`__Host-` prefix), HSTS, no development mailbox, webhooks only to public addresses.

### Files

| Variable | Default | Meaning |
|---|---|---|
| `FILES_DIR` | `data/files`, image `/data/files` | Directory for files when no S3 store is set |
| `S3_ENDPOINT` | (none) | Turns on the S3-compatible store |
| `S3_BUCKET` | `kita` | Bucket |
| `S3_REGION` | `auto` | Region |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | (none) | Access |
| `S3_PREFIX` | (none) | Prefix for all objects |
| `S3_SSE_CUSTOMER_KEYS` | (none) | Keys for encryption by the store with keys it doesn't keep (SSE-C), see [below](#keys) |
| `FILE_ENCRYPTION_KEYS` | (none) | Keys for confidential files, see [below](#keys). Without it, uploading confidential documents and files of job applications answers 503 in production |
| `CLAMAV_HOST` | (none) | Turns on virus scanning with clamd |
| `CLAMAV_PORT` | `3310` | Its port |

### Mail and push

| Variable | Default | Meaning |
|---|---|---|
| `SMTP_URL` | (none) | `smtps://user:password@host` (port 465) or `smtp://…` (port 587). Remote servers must offer STARTTLS |
| `MAIL_FROM` | `Kita-Verwaltung <kita@localhost>` | Sender. The name is replaced by the name of the kita |
| `VAPID_SUBJECT` | `APP_URL` | Contact for push services, `mailto:` or `https://`. The key pair is created in the database |

Without `SMTP_URL` nothing is sent in production, **including sign-in links**; the log warns at start. In development mails end up in a mailbox at `/api/dev/mails` instead.

### First set-up

| Variable | Meaning |
|---|---|
| `SETUP_TOKEN_HASH` | SHA-256 (hex) of a one-time token. Whoever opens `/einrichtung?token=…` with the token creates the first account. It only works while no account exists |
| `SETUP_TOKEN_EXPIRES_AT` | Optional expiry, ISO time in UTC |
| `SETUP_KITA_NAME`, `SETUP_CONTACT_NAME`, `SETUP_CONTACT_EMAIL` | Fill in the form for whoever has the token |

Without a token, create the first account with the command [`board-account`](#commands).

### Backup

| Variable | Meaning |
|---|---|
| `BACKUP_DIR` | Directory for backups, or |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET` (`kita-backup`), `BACKUP_S3_REGION` (`auto`), `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | an S3-compatible store for them |
| `BACKUP_AGE_RECIPIENTS` | Public age keys that can open the backups. Belongs together with the target; one without the other stops the start |
| `BACKUP_SKIP_BEFORE_MIGRATION` | `1`: start even if the backup before a migration failed |

### Integrations

| Variable | Meaning |
|---|---|
| `WEBHOOKS_ALLOW_PRIVATE` | `1`: webhooks may go to `http://` and to addresses in the own network. Outside production always allowed |

### Hosting platform (optional)

Only for operation on a platform that implements [docs/spec](spec/README.md). Leave them out otherwise. `<PREFIX>` is the value of `PLATFORM_PREFIX`.

| Variable | Meaning |
|---|---|
| `PLATFORM_PREFIX` | What the platform's variables start with, for example `ACME` for `ACME_INSTANCE_ID`. Its headers are named the same way (`x-acme-instance`). The server doesn't start if this is missing while the heartbeat or a step back is set |
| `<PREFIX>_INSTANCE_ID` | Id of the instance. Turns on the rules for a platform: production mode, and files only in an S3 store |
| `<PREFIX>_HEARTBEAT_URL`, `<PREFIX>_HEARTBEAT_KEYS` | Turn on the heartbeat, signed with the keys. Without `SMTP_URL`, mail then goes through the relay of the platform |
| `<PREFIX>_RESTORE_ID`, `<PREFIX>_RESTORE_PREVIOUS_DIR` | A step back to an earlier state, see [ADR 25](adr/0025-repeated-deletions-after-a-step-back.md) |

### Subscription (optional)

Only for providers who host kitas for a fee ([ADR 33](adr/0033-read-only-without-a-subscription.md)). Both or neither.

| Variable | Meaning |
|---|---|
| `SUBSCRIPTION_URL` | Address the server asks every ten minutes until when the kita may be written to. It has to start with `https://` in production |
| `SUBSCRIPTION_TOKEN` | Access of this kita to it, sent as `Authorization: Bearer` |

`GET <SUBSCRIPTION_URL>` answers `{ "phase", "readOnlyFrom", "trialEndsAt", "periodEnd", "cancelled" }`: times in UTC or `null`, `phase` one of `trial`, `trial_expired`, `active`, `past_due`, `unpaid`, `canceled`, `free`. `POST <SUBSCRIPTION_URL>/session` with `{ "children": 42 }` answers `{ "url" }`, the page for booking and paying, on the same host.

### Tests

`KITA_TEST_API=1` starts a server for tests: database in memory, extra endpoints under `/api/__test` that can do anything, only on 127.0.0.1. It refuses to start in production.

## Commands

The same program has commands for use inside the container (`docker exec <container> /app/bollerwagen-server <command>`):

| Command | What it does |
|---|---|
| `healthcheck` | Exit code 0 when the server answers with 200 |
| `board-account` | Creates the first account of the board, or gives an existing one its access back. Reads `VORSTAND_EMAIL`, `VORSTAND_PASSWORD`, `VORSTAND_NAME`; `VORSTAND_RESET_PASSWORD=1` replaces the password |
| `verify-files [--sample <n>]` | Reads stored files (all, or `n` at random), decrypts them and compares checksums. Changes nothing |
| `new-file-key` | Prints a value for `FILE_ENCRYPTION_KEYS` or `S3_SSE_CUSTOMER_KEYS` |
| `backup keygen`, `list`, `restore`, `discard`, `encrypt` | Keys, restoring and what goes with it: [backup.md](backup.md) |
| `repeat-deletions --previous <folder>` | After a restore: deletes again what was deleted about people since |
| `files sse-status`, `sse-migrate [--all]`, `sse-check <id>` | Encryption by the storage with a key of our own |
| `demo-data` | Fills an empty database with a made-up kita, for development. Refuses in production and when there are accounts |
| `help` | Lists the commands and their options |

## Health

`GET /api/health` needs no sign-in and contains no personal data:

| Field | Meaning |
|---|---|
| `ok` | `true` with status 200; `false` with 503 when the database can't be used or the server is shutting down |
| `build` | `version`, `gitSha`, `builtAt` |
| `startedAt` | Start of the process |
| `database` | `status`, number of applied `migrations`, `lastMigration` |
| `storage.kind` | Where files are |
| `scheduler` | `status` (`ok`, `error`, `off`), `failingJobs`, and `leader`: whether this process runs the jobs |

A failing job doesn't make the answer 503, because a restart would not help. Watch `scheduler.status` as well.

## Logs

One JSON object per line on stdout. Errors carry ids, never names or contents. Individual requests are not logged; add that at the reverse proxy if you need it, and mind that personal links contain tokens in the address.

Worth an alert: `level` is `ERROR`; messages about the backup; and at start, warnings that mail, file key or backup are not set up. Many messages are still German.

## Metrics

There is no metrics endpoint. The server counts API requests, answers with 5xx and the 95th percentile of response times in memory, and sends them with the heartbeat if a platform is set up. The heartbeat adds sizes of the database, free space, waiting and failed mails, failing jobs, and `children`, `accounts_active_30d`, `setup_done`, `file_bytes`: numbers only. Without a platform, use the health answer and the figures of your container runtime.

## Background jobs

They run in the server. If two processes share a database for a moment during an update, only the holder of a lease (90 seconds, table `job_leases`) runs them.

| Interval | Jobs |
|---|---|
| 1 minute | send mail and webhooks, tell watchers about wiki pages nobody is writing on any more, update the search index, extract text from files, re-encrypt files after a change of the SSE-C key, heartbeat |
| 15 minutes | reminders for events, polls, duties and tasks, weekly overview of open duties, staff ratio of the day, check whether a backup is due |
| 1 hour | reminders for missing working time |
| 6 hours | delete files nothing uses, expired OAuth data, sessions and sign-in links that ran out |
| 1 day | [retention periods](architecture.md#retention), empty the trash of the wiki, holidays of the coming year, continue duty series, clean up mail and webhooks, rebuild the search index |

Mails are tried 8 times, with pauses of 1, 2, 4 … 64 minutes, so for about two hours. The body is deleted once a mail has been sent.

## Limits

| What | Limit |
|---|---|
| Uploaded file | 25 MB; images, PDF, Office and OpenDocument, text, CSV |
| Request body otherwise | 2 MB |
| Job application | 5 files, 20 MB together |
| Public application forms | 5 per IP address and hour |
| Import | 5 MB, 2000 rows, 60 columns |
| Failed sign-ins | 5 per mail address and 30 per IP address in 15 minutes |
| Wrong sign-in codes | on top of that 20 per mail address and 100 per IP address in a day; link and password keep working |
| Request body | given up after 30 seconds without data or 10 minutes in all (answer 408) |
| Public API | 300 requests per minute and key |

A proxy in front has to allow bodies of at least 40 MB, because the public API sends files as Base64.

## Keys

Both kinds of file key use the same format: `id:base64`, several separated by commas, **the newest first**. A key is 32 random bytes.

```bash
echo "k1:$(openssl rand -base64 32)"
```

New files get the first key. Older ones stay readable as long as their key is in the list.

| | `FILE_ENCRYPTION_KEYS` | `S3_SSE_CUSTOMER_KEYS` |
|---|---|---|
| Protects | documents about children and people, files of job applications, and what is marked confidential | all files in the S3 store |
| Who encrypts | the server, before storing | the store, with a key sent along with each request |
| Protects against | access to the store, its backups or the directory | access to the store without the key |
| Changing the key | put the new one in front: `k2:…,k1:…`. Existing files keep the old key, so **keep `k1`** | put the new one in front. A job stores existing files again with the new key; remove the old one only when none are left and old versions in the store have expired |

- **A lost key means lost files.** Keep a copy outside the server, and apart from the backups. Nobody can recover them.
- In development without `FILE_ENCRYPTION_KEYS`, the server creates `file-encryption.key` next to the database.
- Setting `S3_SSE_CUSTOMER_KEYS` for an existing store is possible; the same job re-encrypts what is there.

Reasons and format: [ADR 13](adr/0013-encrypted-confidential-files.md).

## Virus scan

With `CLAMAV_HOST`, every upload goes to clamd before it is stored. An infected file is refused. **If the scanner can't be reached within 30 seconds, uploads are refused, too**: a check that silently does nothing would be worse. Without the variable there is no scan. The server still checks type and content, but opening files from strangers, such as job applications, is then at your own risk.

clamd needs 1 to 2 GB of memory for its signatures and must keep them up to date itself. Allow at least 25 MB in its `StreamMaxLength`.
