# 4. One model for who may see something, one anchor for comments and files

- Status: accepted
- Date: 2026-11-12

## Context

Events, announcements, tasks, documents and wiki pages all need "visible for …", and all need comments, attachments and watchers. Built per area, each would differ a little, and each would have its own gaps.

## Decision

- **An audience is a list of rules**, one of which has to match: everyone, role, team of a group, families of a group, a family, a person. No audience means no restriction beyond that of the folder or parent page.
- **No role bypasses audiences.** The board doesn't see a page made for the team unless it is included.
- **A subject is the anchor** for comments, attachments and watchers. Whatever can be commented on creates one; a trigger deletes it with the thing. The area answers who may see it.
- Lists filter in SQL, single entries are checked in code. A test compares both.

## Consequences

- A new area gets comments, files and visibility with a few lines.
- **A change that doesn't mention the audience must leave it alone.** Treating "missing" as "everyone" opens things silently; the API therefore tells missing from `null`.
- Watchers are notified only if they may still see the subject.
- The board can be unable to find something it is responsible for. That is the price of the rule being true.

## What didn't work

- **Type and id without a foreign key** for comments: no protection by the database, orphans.
- **A link table per area:** the same thing again for each.
- **A role that sees everything:** staff reviews and internal pages of the board would have been open to it.
