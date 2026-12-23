# Backup

How the app backs itself up when you host it yourself. Setting it up and restoring step by step: [deploy/README.md](../deploy/README.md). On a hosting platform that makes the backups, the app's own backup stays off.

## Principles

- **Encrypted before it leaves the server.** The storage provider, a leaked access key or a bucket opened by mistake reveal nothing.
- **The app can write backups but not read them.** It only has public keys ([age](https://age-encryption.org)). Whoever takes over the server can't open earlier backups. They could delete them, though, or put a backup of their own in their place: encrypting to a public key does not prove who wrote a backup. Keep a second copy somewhere the server has no access to, and restore only from storage you trust.
- **No copy older than six months.** What was deleted in the app is then gone from the backups, too.

## What and when

| Data | How |
|---|---|
| Database: everything entered in the app, names of files, the change log | a full copy in every backup |
| Files: documents, attachments, the logo | only new ones, each encrypted on its own |

**Not in a backup:** the settings in `.env`. Without `FILE_ENCRYPTION_KEYS` the confidential documents in a backup can't be read, so keep it together with the backup key.

A backup is made

- every day from 2:30 (German time), after a failure again every hour,
- at the start, before the database is changed for a new version. If it fails, the app does not start; `BACKUP_SKIP_BEFORE_MIGRATION=1` overrides that in an emergency,
- by hand under *Einstellungen → Datensicherung*.

The board gets a message when the daily backup fails, and when there has been none for 48 hours.

## Settings

| Variable | Meaning |
|---|---|
| `BACKUP_AGE_RECIPIENTS` | public keys (`age1…`, or `age1yubikey1…` for a key on a YubiKey), separated by commas or spaces |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, optional `BACKUP_S3_REGION` | a bucket only for backups |
| `BACKUP_DIR` | a folder, instead of the bucket |

With only keys or only storage the app does not start; with neither it runs without backups and says so in the log.

## Keys

`backup keygen` prints a key pair. Every backup can be opened with any one of the keys in `BACKUP_AGE_RECIPIENTS`. Two make sense: one in the password manager for everyday use, one on paper in a safe. When somebody who had the key leaves, make a new one and change the setting. Destroy the old private key after six months, when the last backup made for it is gone.

A private key can also stay on a YubiKey, with [age-plugin-yubikey](https://github.com/str4d/age-plugin-yubikey). Restoring then needs a machine with the YubiKey, the plugin and the program. `--key` takes the output of `age-plugin-yubikey --identity`; the PIN is asked for once.

Before relying on a new key, try it: `backup encrypt` encrypts exactly as the backups are.

```bash
echo test | bollerwagen-server backup encrypt --to age1… > test.age
age -d -i backup-key.txt test.age
```

## How long

| Kind | Kept |
|---|---|
| `daily` | the newest of each of the last 14 days, 8 weeks and 6 months that have one |
| `manual`, `migration` | the 3 newest of each, at most 30 days |

Nothing is kept longer than six months. The app deletes what has expired after every backup, along with files that no backup needs any more.

## Format

```
db/<id>.sqlite.zst.age     the database: VACUUM INTO, integrity_check, zstd, age
manifest/<id>.json.age     storage keys and checksums of the files
files/<sha256>.age         one file each, named by the SHA-256 of its storage key
index/<id>.json            readable: ID, time, checksum, names of the objects; no content and no file names
```

The index is written last: a backup without one is not complete. An ID is the time in UTC and the kind, such as `20261114T013000Z-daily`.

Everything is in standard formats, so the database can also be read without this program:

```bash
age -d -i backup-key.txt db/<id>.sqlite.zst.age | zstd -d > kita.db
```

## Restoring

- `backup restore <id> --key <file> --target <folder> --files` restores into an empty folder, to look at it or on another machine.
- `backup restore <id> --key <file> --replace --files` puts the database in the place of the current one. The server must be stopped, which is checked. The old database stays in a folder beside it. `DATABASE_PATH` is a complete database at every moment, the old one or the new one, so an interruption loses nothing.

Checksums are compared and names checked before anything is written. If a file can't be restored, `--replace` leaves the database alone and names the file; the same command without `--files` goes on without it.

**Deletions.** A backup still has people in it who were deleted afterwards. `repeat-deletions --previous <folder>` compares the restored database with the newer one and deletes again what was deleted about people since: people, children, applications, their documents and files, emptied fields, withdrawn consents and access. Mails already sent are not sent again. Shared content, such as events, tasks or the wiki, comes back, because that is what a restore is for. Retention periods apply at once as well. If the newer database does not go on from the restored one, the command changes nothing and says so.

If the newer database is lost, repeat such deletions by hand. For this, note deletion requests outside the app, too.

## Testing

A backup nobody has restored is only a hope. Every three months, on another machine with an encrypted disk, restore one into an empty folder with `--target` and `--files`, start the app with it, sign in, open a few documents, and note the date and the result. Cut that machine off the network meanwhile, so that the app sends no mails, notifications and webhooks. Then delete everything again.

`scripts/restore-test.sh` runs this whole way with made-up data and is part of the checks.
