# 9. A wiki of our own, without editing together live

- Status: amended by 32
- Date: 2026-11-13

## Context

Procedures, checklists and handovers have to survive the yearly change of the board. The text belongs beside tasks and documents, with the same rights.

## Decision

- **The wiki is an area of the app:** page tree, Markdown, versions, comments, audiences for reading and for editing.
- **Saving names the version it is based on.** If somebody else saved in between, the answer is 409, and the interface shows both texts. Nobody overwrites others unnoticed.
- **"Is being edited by …" is a hint, not a lock**, and only in memory.
- **Pages can't be moved below each other in a circle:** the tree is loaded and changed in one transaction.

## Consequences

- Two people can't write in the same text at the same time. That is rare in a kita.
- Markdown puts some people off. A richer editor with Markdown behind it is planned.

## What didn't work

- **An external wiki:** second sign-in, second rights, one more system to run.
- **Editing together live** (Yjs with Hocuspocus) was planned and set aside until it is really needed.
- **Hosted services for editing together:** texts about children and families would pass through a third party.
- **A visual editor with its own format:** converting from and to Markdown loses something, and versions, links and search would have to be built again.
