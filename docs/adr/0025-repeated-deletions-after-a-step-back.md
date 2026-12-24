# 25. After a step back, deletions of people's data are repeated

- Status: accepted
- Date: 2026-12-23

## Context

A hosting platform can take an instance back to an earlier state of its database, for example after a mistake that deleted a lot. Everything deleted since then is back in it, also what was deleted for privacy: a child who left, an application after its retention period, allergies after a withdrawn consent, a photo. The [interface](../spec/product-interface.md) (section 2) therefore asks the app to repeat such deletions before its health path answers 200. It starts the app with a number for the step (`<PREFIX>_RESTORE_ID`) and a directory with the newer database (`<PREFIX>_RESTORE_PREVIOUS_DIR`, the prefix from `PLATFORM_PREFIX`).

## Decision

1. **The two databases are compared, not the audit log.** The log doesn't name every deletion (retention periods, pickup persons, absence reports). Ids are never used twice, so a row only the earlier state has was deleted since.
2. **Repeated is what concerns people or their access** (`REPEATED` and `FIELDS` in `server/src/step_back.rs`):
   - deleted accounts, children, families, applications, job applications, pickup persons, absence reports, leave and sick notes, reviews and answers, memberships, and documents about people or marked confidential, with everything that belongs to them;
   - emptied fields such as allergies, care notes, notes, phone numbers and addresses, single staffing flags taken off a child, deleted comments, withdrawn consents;
   - access: roles, links between guardians and children, deactivated accounts, signed-out devices, revoked tokens and connections, changed passwords, used invitations. Documents that became confidential stay so, with their encrypted file.
3. **Everything else comes back**: tasks, wiki, events, announcements, general documents, plans, hours, settings. That is what a step back is for. An attachment comes back if it went with its task, not if it was taken off a task that still exists.
4. **Files** that belonged to repeated deletions, or were deleted since and are used in neither state, are deleted from storage at once. The daily clean-up would wait, and the platform brings back files the app doesn't delete itself.
5. **Retention periods run before the comparison**, with the same code as the daily jobs.
6. **Mails and webhooks already sent** are taken out of the queue of the earlier state, so nobody gets them twice.
7. **Undoing a step back** is a step back, too, but then the "newer" database lacks what was entered between the first moment and that step, without it having been deleted. So each step notes the ids that existed at its moment, and an undo repeats only deletions of those. The first step of both states in which they differ says where they parted.
8. **Once per number, safe to interrupt.** The progress is in `app_settings`. The database part is one transaction; the files follow and can be repeated. An error stops the start. The newer database is copied before it is opened, because opening one in WAL mode writes beside it.
9. **A test compares the lists with the schema**, so each new table has to be decided on.

## Consequences

- **A step back does not bring back a person deleted by mistake**, nor their documents, or an emptied field. The app can't tell a mistake from a request for erasure. Getting such data from the platform's copies is work by hand, as long as they exist.
- After an undo, passwords stay as in the state one returns to, and everybody whose session isn't in both states signs in again.
- If the newer database doesn't descend from this one at all, nothing but sessions is removed; an error in the log and an entry in the audit log ask for a check by hand. If the directory is missing, nothing can be compared or repeated; a warning in the log and the audit log say so.
- The audit log gets one entry per step with numbers, no names. The note in `app_settings` holds ids only.

## What didn't work

- **Repeating from the audit log:** incomplete, and it names the row but not what went with it.
- **Taking the difference without a note of the moment:** an undo would have deleted every child entered since the first moment.
- **Always using the note of the first step in which the states differ:** when a second step goes back further than the first, it missed what was deleted between the two moments. Now the state's progress (sum of all ids given out) decides whether the newer state descends from it.
