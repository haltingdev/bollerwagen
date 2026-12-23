# 28. Names leave the audit log together with the data

- Status: accepted
- Date: 2026-12-23

## Context

The audit log says who changed what, and its entries used to carry the name of whom they were about: "Bewerbung Mia Beispiel: eingegangen → abgesagt". When an application, a job application, a child or a family was deleted, by hand or after the retention period, these entries stayed, and so did notifications that linked to it and the copy of the log in the search index. The data was gone, the name was not.

## Decision

1. **Deleting forgets the name in the log** (`audit::forget`). In all entries about the deleted thing the names are replaced by "[gelöscht]", the recorded changes of fields are removed, and the copy in the search index is rewritten. That the entry exists, who made it and when stays: the log still shows that something was decided and deleted.
2. **Notifications that link to the deleted thing are deleted.** They lead nowhere any more.
3. **The entry about the deletion itself has no name** ("Bewerbung gelöscht").
4. **The same after a retention period**, with the same code.
5. **After a step back the removal is repeated** like other deletions ([ADR 25](0025-repeated-deletions-after-a-step-back.md)), because the earlier state has the names again.

## Consequences

- Afterwards nobody can read from the log whose application was declined. Who needs that for a dispute has to keep it elsewhere before deleting.
- A name that also appears in entries about something else (a task named after a family) is not found. The log is not searched as a whole, on purpose: replacing "Beispiel" everywhere would damage entries about other people.
- Names shorter than two characters are not replaced.

## What didn't work

- **Deleting the entries:** the log would have gaps exactly where somebody decided about people.
- **Leaving names out of the log from the start:** while the application exists, an entry without a name is of little use to the people who work with the log.
