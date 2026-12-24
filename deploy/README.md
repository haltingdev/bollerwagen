# Hosting Bollerwagen yourself

[Deutsch](README.de.md)

The app runs entirely on your own server and needs no connection to anyone else's. This guide sets up one kita with Docker Compose: the app, and [Caddy](https://caddyserver.com) in front of it, which gets and renews the HTTPS certificate.

## What you need

- A Linux server with Git, Docker and Docker Compose, ports 80 and 443 open. 1 GB of memory is enough to run the app, 2 GB with the virus scan.
- A domain whose DNS entry (A or AAAA) points to the server, such as `kita.example.org`
- A mailbox with SMTP access for sending (sign-in codes, invitations, notifications)
- A password manager of the association for two keys (see below)

## Setting up

```bash
git clone https://github.com/haltingdev/bollerwagen.git && cd bollerwagen
cd deploy
cp .env.example .env
```

> The image comes ready-made from `ghcr.io/haltingdev/bollerwagen`. To run a changed version, build it with `server/scripts/build-image.sh -t bollerwagen:local --load` (takes about 6 GB of memory) and enter `bollerwagen:local` as `image` in `compose.yaml`.

All further commands run in the folder `deploy`. Enter in `.env`: `DOMAIN` and `APP_URL`, the first account (`VORSTAND_*`), `SMTP_URL` and `MAIL_FROM`.

**Make two keys and put both into the association's password manager at once.** Without them nobody can read confidential documents and backups any more.

1. The **file key** for confidential documents (about children and people). The whole output goes into `FILE_ENCRYPTION_KEYS`:

   ```bash
   docker compose run --rm --no-deps app new-file-key
   ```

2. The **backup key**. The file `backup-key.txt` goes into the password manager, best also printed into a safe, and is then deleted from the server. Only the public key (`age1…`), which the command shows as well, goes into `BACKUP_AGE_RECIPIENTS`:

   ```bash
   docker compose run --rm --no-deps -T app backup keygen > backup-key.txt
   ```

Then start the app and create the first account:

```bash
docker compose up -d
docker compose run --rm --no-deps app board-account
```

Sign in at `https://<your domain>` with `VORSTAND_EMAIL` and `VORSTAND_PASSWORD`, change the password, and empty `VORSTAND_PASSWORD` in `.env`. The start page then leads through the rest: profile of the kita, groups, team, children, guardians and areas.

If nobody can sign in as the board any more: the same command gives the account in `VORSTAND_EMAIL` its access back, with `VORSTAND_RESET_PASSWORD=1` in `.env` also a new password.

## Backup

The app makes a backup every day from 2:30 (German time) and before every update that changes the database, encrypted for the backup key. *Einstellungen → Datensicherung* shows how it stands and has a button for a backup right now. When there has been no backup for two days, the app writes to the board.

With `BACKUP_DIR=/backups` the backups lie in the volume `backups`, **on the same server**: if the server is lost, so are they. Better is an S3 bucket at another provider or in another region: set `BACKUP_S3_*` in `.env` and remove `BACKUP_DIR`. At the very least copy the volume somewhere else regularly; the copy stays encrypted:

```bash
docker compose cp app:/backups ./backups-copy
```

What is in a backup, how long it is kept and how to test one: [docs/backup.md](../docs/backup.md).

## Restoring

You need `backup-key.txt` from the password manager and the same `.env`, above all the same `FILE_ENCRYPTION_KEYS`. The key is only passed through; delete the file from the server afterwards.

Look for the backup, then stop the app:

```bash
docker compose run --rm --no-deps app backup list
docker compose stop app
```

Restore it, with its ID from the list:

```bash
docker compose run --rm --no-deps -T app backup restore <id> --key /dev/stdin --replace --files < backup-key.txt
```

This checks the backup, brings the files back and puts the database in the place of the current one, which it keeps in a folder `/data/before-restore-<time>`. If the command is interrupted, the old database is still in use; run it again.

The backup still has people in it who were deleted since. Before the app starts, delete them again, with the folder the restore has named:

```bash
docker compose run --rm --no-deps app repeat-deletions --previous /data/before-restore-<time>
docker compose up -d app
```

This also takes back access and consents withdrawn since. Everything else comes back as it was at the time of the backup. When everything is fine, delete the old database:

```bash
docker compose run --rm --no-deps app backup discard /data/before-restore-<time>
```

### On a new server

Set up as above, but with the `.env` you have kept, without new keys, and without starting the app or running `board-account`. If the backups come from a copy of the volume, bring it back first:

```bash
docker compose up --no-start
tar -C backups-copy -cf - . | docker run --rm -i -v bollerwagen_backups:/backups busybox sh -c 'tar -xf - -C /backups && chown -R 1000:1000 /backups'
```

Then restore as above and start everything with `docker compose up -d`. The newer database is gone, so there is nothing to repeat deletions from: delete again by hand what was deleted since the backup, for example on request.

## Updates

```bash
git pull
docker compose pull app
docker compose up -d
```

Before changes to the database the app makes a backup. If that fails, it does not start; the reason is in `docker compose logs app`.

## Optional

- **Files in S3** instead of the volume `data`: set `S3_*` in `.env`. With `S3_SSE_CUSTOMER_KEYS` the storage encrypts them with a key it doesn't keep. Files that are already there are stored again bit by bit; `files sse-status` shows how many are left. After a restore run `files sse-migrate --all` once.
- **Virus scan** of uploads: uncomment the service `clamav` in `compose.yaml` and set `CLAMAV_HOST=clamav`. Then nothing is stored unless the scanner has answered.
- **Check the stored files** against their checksums, read only: `docker compose run --rm --no-deps app verify-files`
- **All commands:** `docker compose run --rm --no-deps app help`

## What lies where

| Volume | Content |
|---|---|
| `data` | the database `kita.db`, and uploaded files under `files/` (without S3) |
| `backups` | backups (with `BACKUP_DIR=/backups`), encrypted for the backup key |
| `caddy-data` | HTTPS certificates |

`.env` has passwords and the file key in it: don't pass it on, and never commit it.
