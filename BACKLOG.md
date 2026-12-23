# Backlog

Open work on the app, not in order of priority. Finished items are removed. Decisions are in [docs/adr](docs/adr/README.md).

## Security and correctness

- [ ] Write new passwords in the stronger format: `Format::V2` in `auth.rs`, one release after 0.6 of `fundament` is in use everywhere.
- [ ] Check the boundaries between areas of the web app automatically.
- [ ] After a step back, one staffing flag of several that was removed comes back; only the removal of all is repeated.

## Licence and operation

- [ ] Show undeliverable mail addresses where they are maintained.
- [ ] Show `billing` and `limits` from a hosting platform, which the app ignores today.
- [ ] Backup recipients with post-quantum keys, once age supports them everywhere.

## Documents and files

- [ ] Re-encrypt existing confidential files after a change of the key.
- [ ] Full text from Office files, not only from PDF, text and CSV.
- [ ] Overview of documents about people who left that have no document type and so no deletion date.
- [ ] People without an account have no leaving date, so periods counted from leaving never start.
- [ ] Write uploads to the store while reading them, instead of holding them in memory for encryption.

## Wiki

- [ ] Edit on the page itself with a rich editor. Markdown stays the stored format; candidate: Milkdown Crepe (MIT). It has to keep images and links to documents, and work with a screen reader.
- [ ] Search while typing `[[` to link pages.
- [ ] Save automatically: one version per ten minutes, notify watchers only when editing has settled.
- [ ] Add, move and rename pages in the tree.
- [ ] Templates, and a trash that keeps pages for 30 days.
- [ ] Links to tasks, events and documents that show only what the reader may see.
- [ ] Decide on links for people without an account.

## Children, families, guardians

- [ ] Photo or a note on ID for people allowed to pick up a child.
- [ ] Share contact data and entries separately between guardians.
- [ ] Show in the family list and on the person's page that sharing is blocked, and a hint in the daily list.
- [ ] Reports and photos for families.

## Events, duties, tasks

- [ ] Move or cancel a single occurrence of a recurring event.
- [ ] Recurring tasks.
- [ ] Excursions that show in the attendance list.

## Admissions and hiring

- [ ] Applicants upload documents through their link.
- [ ] Ask families on the waiting list from time to time whether they are still interested.
- [ ] Edit the texts of the mails.

## Staff

- [ ] Monthly sheet of working time as PDF for signing.
- [ ] Fill in working time from the roster.
- [ ] Limits and expiry for overtime.
- [ ] Hint when somebody has been ill for six weeks, and a count of days for sick children.
- [ ] Public holidays that apply only to some municipalities, by the address of the kita.
- [ ] Staff reviews: a reminder before the deadline of a questionnaire.

## Planning

- [ ] Presets for other federal states, with sources.
- [ ] Training as a kind of absence.
- [ ] Forecast as PDF, and dates by quarter.

## API and integrations

- [ ] Try the common AI assistants and automation services against a running instance.
- [ ] Bundle tools: 189 are many for an assistant.
- [ ] Describe the answers in the OpenAPI document, not only the input.
- [ ] Pages and `updatedSince` for long lists.
- [ ] Say how long v1 will be supported.
- [ ] Client ID metadata documents for OAuth, once assistants use them.
- [ ] Let a key of the kita see content of chosen groups.
- [ ] German column headings and hours instead of minutes in CSV exports.
- [ ] Webhook formats for Mattermost and Discord.
- [ ] Help pages for connecting programs, with notes on privacy.

## Interface

- [ ] The forms for events and announcements start with an audience that educators without a leading role may not use, and saving is refused. Offer only what they may choose.
- [ ] Go through the app with a screen reader.
- [ ] Tooltips on touch screens.
- [ ] Highlight the matching part in search results.
- [ ] Try web push on more devices, and offer it on the overview.
- [ ] Use address and logo from the profile of the kita in letters and templates.

## Ideas

- Switches for trying new features in single kitas.
- A forum or chat, as a separate system connected to the app. The load doesn't fit one SQLite file.
- Exchange of members with software for associations.
