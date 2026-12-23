# 13. Confidential files are encrypted by the server

- Status: accepted
- Date: 2026-11-20

## Context

Contracts, certificates and applications lie in an object store or a directory, and in its backups. A wrong setting or a leaked access would show them in the clear.

## Decision

- **Documents about children and people, files of job applications, and whatever is marked confidential are encrypted before they are stored.** AES-256-GCM, a random nonce per file, the id of the key as authenticated data, format `KKF1`.
- **The key is in the environment** (`FILE_ENCRYPTION_KEYS`), not in the database. Several keys are possible, the first is used for new files.
- **Without a key, the upload of a confidential document is refused** (503) in production instead of storing it in the clear.
- **Text of confidential files is not extracted** and not searchable.
- **In addition, S3 stores can encrypt everything with a key they don't keep** (SSE-C, since 2026-11-22). A job stores older files again after a change of that key.

## Consequences

- Access to the store alone is worth nothing.
- **Whoever loses the key loses the files.** It has to be kept outside the server and apart from the backups.
- Whoever controls the running server can read everything. This doesn't protect against that.
- Without a key, applications for a job can only be sent without files.
- After a change of the file key, existing files keep the old one (backlog).

## What didn't work

- **Relying on the encryption of the store alone:** with the text readable for the store, a wrong access rule is enough to expose it. The two layers complement each other.
