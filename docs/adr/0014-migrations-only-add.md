# 14. Migrations only add

- Status: accepted
- Date: 2026-11-16

## Context

During an update the previous version keeps running for some seconds with the new schema. And if something goes wrong, going back should mean starting the old image, not restoring a backup.

## Decision

- **A migration may only contain what the previous version can live with:** new tables, new columns with a default or empty.
- **Removing takes two versions:** first stop using it, one version later remove it.
- **`scripts/check-migrations.mjs` checks this** and that the times in the journal rise, because an older one would be skipped silently. An exception needs a reason in the file (`-- previous-version-checked: …`).
- If backups are set up, one is made before migrations; if it fails, the server doesn't start.

## Consequences

- Going back one version works without touching the data.
- Unused columns stay for a while.
- The oldest migrations are from before this rule and are excluded.

## What didn't work

- **Relying on the backup before the migration to go back:** it is the last resort, because everything entered since would be lost.
- **Trusting the order of the files:** a migration with an older time in the journal is skipped silently. The check now looks at the times, too.
