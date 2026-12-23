# 32. Writing the wiki on the page itself, with Markdown behind it

- Status: accepted
- Date: 2026-12-23

## Context

Markdown in a text field kept people from writing in the wiki ([ADR 9](0009-own-wiki.md) already planned something better). Saving was a separate step that could be forgotten, links broke when a page got a new title, and a deleted page was gone.

## Decision

- **The editor is Milkdown Crepe (MIT), and Markdown stays what is stored.** Versions, comparison, search, export and the public API keep working on text. Blocks nobody touched keep their exact text. The editor is loaded only when somebody writes; the Markdown field remains available.
- **Editing happens on the page and saves itself** a second after typing stops. Saves with `autosave` by the same person within ten minutes become one version. The number still rises with every save, so an outdated editor always gets the 409 of ADR 9. A save with a note, or by somebody else, starts a new version.
- **Watchers hear once writing has settled**, five minutes after the last automatic save. Who still has to be told about what is only in memory; a regular stop of the server sends it first.
- **Links can name a record by its number:** `[[wiki:5]]`, `[[aufgabe:5]]`, `[[termin:5]]`, `[[dokument:5]]`, each with an own text after `|`. The page stores only the number. The title comes from the server for each reader, and only if they may see the record; everybody else sees the kind of record without a title. Links by title still work.
- **Deleting puts a page into the trash for 30 days**, with its versions and comments. Only pages without subpages can go there: subpages inherit who may read them, and must not lose that. For the same reason a page comes back only below its old parent.
- **Every page can be marked as a template.** Two templates for a kita are built in.

## Consequences

- A crash of the server loses the notices of the last minutes, not the text.
- The editor brings about 240 KB (compressed) for whoever writes, and many small packages to keep up to date.
- A whole area has to be deleted from the bottom up.
- Whoever writes a title into a link's own text shows it to every reader of the page.

## What didn't work

- **The ready-made `Crepe` class** brings a code editor and formulas along even when they are switched off. The builder with single features does not.
- **The editor's own image upload** put addresses into the text that only worked in that browser tab. Images go through the upload of the app instead.
