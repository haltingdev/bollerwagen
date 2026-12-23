# 7. Files outside the database, always through the server

- Status: accepted
- Date: 2026-11-12

## Context

Contracts, certificates and photos belong to records in the app, with the same rights. Object stores are cheap, a directory is simpler. Uploads come partly from strangers.

## Decision

- **SQLite holds only what describes a file:** name, type, size, checksum, storage key. The content is in a directory or an S3-compatible store, with the same layout.
- **Uploads and downloads pass through the server.** An upload waits in a temporary file until size, type, content and virus scan are fine.
- **Who may read a file follows from where it is used**, for example a document, an attachment or a wiki page.
- **With a scanner set up, an upload is refused if it can't be reached.**
- A job deletes files nothing uses any more.

## Consequences

- Rights are checked on every download.
- The server carries the traffic. At 25 MB per file that is fine.
- Whoever adds a new place for files has to enter it in the reading rule and in the list of uses. Otherwise the clean-up deletes them.

## What didn't work

- **Files in SQLite:** size, backup and throughput are easier to handle apart from the database.
- **Uploading directly to the store with signed addresses** (the first plan): needs access rules for browsers at the store, and checks are harder.
- **Signed addresses for downloads** were used at first. They don't work when files are encrypted with keys the store doesn't have.
