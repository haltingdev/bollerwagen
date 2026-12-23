# 27. Restoring is part of the server program

- Status: accepted
- Date: 2026-12-23

## Context

Somebody who hosts the app has to be able to restore a backup alone, perhaps years later and in a hurry. The image has no shell, the database must not be lost on the way, and a backup brings back people whose data was deleted since.

## Decision

- **The program that makes the backups also restores them** (`backup list`, `backup restore`, `backup discard`), in the format described in [docs/backup.md](../backup.md). It is made of standard parts (age, zstd, SQLite), so a backup can also be opened without the app.
- **`DATABASE_PATH` is a complete database at every moment.** The old one is copied into a dated folder first, then the new one takes its place by a rename. Files are restored before that. After an interruption the command is simply run again.
- **A running server is recognised by two signs:** a lock on the file and the scheduler's lease. Neither is enough alone. After a crash the lease can mean waiting up to 90 seconds.
- **`repeat-deletions`** uses the comparison of [ADR 25](0025-repeated-deletions-after-a-step-back.md) on a copy and swaps it in only if the comparison went through.
- **Private keys are only read, never kept.** For a key on a device (YubiKey) the program talks to the age plugin itself, in one session.

## Consequences

- One image is enough for running, backing up and restoring.
- The old database stays until somebody discards it. It holds data of a kita, so the guide says when to do that.
- If the newer database is lost, deletions have to be repeated by hand.

## What didn't work

- **The plugin support of the age library:** it opens a session per file and would ask for the PIN each time.
- **Only checking the lock:** a server at rest may have closed its connections and then holds none.
- **Mounting a folder of the host for a copy of the backups:** not every Docker installation shares that folder. The guide uses `tar`.
