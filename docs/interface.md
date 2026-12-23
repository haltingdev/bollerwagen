# Interface

Rules for the web app. Users are board members who change every year, staff at a shared computer, and guardians on their phone. It should be reliable, calm and a little warm.

## Language

- **Everything users read is German:** interface, mails, error messages from the server, legal texts. Everything for developers is English ([ADR 22](adr/0022-english-for-developers.md)).
- Write **„Erziehungsberechtigte“**, not „Eltern“: not every child lives with its parents. Established compounds such as „Elternabend“ are fine, and the search finds pages by „Eltern“, too. In the interface, duties are „Familiendienste“; `elterndienste` is only the key in code and database.
- Plain sentences, no exclamation marks, no emojis. Name the thing („Termin anlegen“), not the technology.
- Count correctly: „1 neue Meldung“, not „1 neue Meldung(en)“.
- German quotation marks „…“, dates as 12.01.2027.

## Glossary

German words that appear in code, API or database:

| German | Meaning |
|---|---|
| Kita | kindergarten or day-care centre for children up to school age |
| Elterninitiative | a Kita run by an association of its families; the kind this app is made for |
| Trägerverein, Verein | the association that runs the Kita |
| Vereinsmitglied | member of that association, whether or not with a child in the Kita |
| Vorstand | the elected board of the association; employs the staff and manages accounts |
| Leitung | the head of the Kita, responsible for the daily work |
| Mitarbeiter | staff |
| Erziehungsberechtigte | parents and others with custody; "guardians" in code |
| Dienstkoordination | the person who organises family duties |
| Familiendienst, Elterndienst | work families do for the Kita, such as cleaning, cooking or the garden |
| Pflichtstunden, Stundenkonto | hours a family owes per year, and the account of them |
| Kita-Jahr | the year of the Kita, usually from August |
| Gruppe | a group of children with its own team |
| Springer | staff without a fixed group |
| Dienst, Dienstplan | shift, duty roster |
| Tagesliste | the list for ticking off who is there |
| Meldung | what guardians report: absent, late, somebody else picks up |
| Abholberechtigte | people allowed to pick up a child |
| Einverständniserklärung | consent, for example to photos |
| Schließzeit, Schließtage | days on which the Kita is closed; count as leave for the team |
| Feiertag | public holiday; differs by federal state (Bundesland) |
| Krankmeldung, AU | sick note, and the doctor's certificate for it |
| Überstunden, Ü-Frei | overtime, and time off for it |
| Mitarbeitergespräch | staff review |
| Bewerbung, Akquise | application for a place, and the work with these applications |
| Hospitation | visit of a family before a decision; in hiring, a trial day |
| Warteliste | waiting list |
| Belegung | occupancy: how many places are taken, by whom |
| Betreuungsschlüssel | how many children one full-time position may care for; set by law per state |
| Tagesschlüssel | the same ratio for today, from attendance and roster |
| Betreuungsumfang, Gutschein | agreed hours of care, and the voucher that grants them (Berlin) |
| VZÄ | full-time equivalent |
| I-Status | recognised need for integration support |
| Mitteilung | announcement |
| Protokoll | in the settings the audit log, elsewhere minutes of a meeting |

## Navigation

One sidebar with three areas, defined in `web/src/nav.ts` ([ADR 8](adr/0008-one-sidebar.md)). Everybody sees only what they have permissions for.

| Area | Content |
|---|---|
| Kita | calendar, announcements, my children, tasks, documents, wiki, attendance or reports, families, family duties |
| Mitarbeiter | roster, leave and time, my feedback |
| Organisation | absences, overtime, leave administration, staff reviews, admissions, hiring, planning, members |

- **Areas are named after the subject, not after a role.** Many people have several roles, and „Organisation“ is not only for the board.
- **Areas fold.** The one of the current page is always open; the state is kept per browser. Pages can be pinned to the top.
- **Settings are behind the gear in the header,** not in the sidebar.
- **Closely related pages are tabs** on top of the main page (`tabOf` and `tab`), each with its own address. If somebody can't see the main page, the tab appears in the sidebar as an entry.
- **Deep areas bring their own navigation.** In the wiki the sidebar shows the page tree, with a way back to all areas. There is never a second sidebar.
- **No breadcrumbs.** Areas are not pages, so most steps of a path would not be links. The marked entry shows where one is.
- **A new page** needs an entry in `nav.ts` with permission, description and search words, and a route in `router.tsx`. The search finds pages by everyday words, for example „krank“.
- **Tiles on the overview** can be moved and hidden, per browser and account.

## Look

Use the tokens and building blocks in `web/src/index.css` and `components/ui.tsx`; don't build a new variant on a page.

- **Colour means something.** `brand-*` for actions and the current place, `danger`, `warning` and `success` for states, group colours for groups. Everything else is neutral, icons included. Don't use raw palettes in pages except for data, such as groups, calendar kinds and charts.
- **The dot in the colour of the group** is the mark of the app. It appears wherever a group is meant, and nowhere else.
- **States** use `badge` with a `tone-*`, messages `notice-warning`, `notice-success` and `notice-danger`.
- **Contrast** of text is at least 4.5:1: `slate-500` is the lightest text colour, buttons and links use `brand-700`. Lighter greys are for icons only.
- **Type:** Inter. Titles and sections semibold, never bolder; nothing in italics; no spaced capitals. At least 11 px. Figures in tables line up (`tabular-nums`).
- **Flat:** no gradients, no coloured shadows, no stripe at the side of a card. Exceptions carry meaning: hatching for half days and requested leave, the coloured edge of calendar entries.
- **Quiet:** no zoom or lift on hover, no pulsing. `prefers-reduced-motion` is respected.
- **Figures as a line** (`Stats`), not as a row of tiles with icons.
- There is no dark mode, on purpose.

## Use

- **Nothing only on hover.** What a mouse finds by hovering must be reachable by touch and keyboard.
- **Phone first for guardians, desktop first for the team.** Check pages at 375 px and 1440 px.
- **Dialogs** keep the focus and return it. Inputs have labels, icon buttons an `aria-label`.
- **Tooltips** come from the `title` attribute through one component. Longer explanations are a „?“ next to the heading (`InfoHint`).
- **An empty list says what to do next** (`Empty` with `hint` and `action`).
- **Destructive actions** ask first and name what will be deleted.
- A pass with a screen reader is still missing ([backlog](../BACKLOG.md)).
