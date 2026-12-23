# Architecture

One kita, one server process, one SQLite database. The server (`server/`, Rust) answers the API, runs the background jobs and serves the web app (`web/`, React). Reasons for the main decisions are in the [ADRs](adr/README.md); German domain words are explained in the [glossary](interface.md#glossary).

```
Browser ──┬─ web app (static files)
          └─ /api ─────────┐
Scripts ──── /api/v1 ──────┤   kita server ──┬── SQLite file (all data)
Assistants ─ /api/mcp ─────┤   (one process) ├── file store: directory or S3-compatible
Calendars ── /api/ical ────┘                 ├── SMTP server or mail relay
                                             ├── push services of the browsers, webhooks
                                             └── virus scanner (optional)
```

## Parts of the repository

| Part | Content |
|---|---|
| `server/src` | The server, one crate. One or more files per area, shared concepts in files of their own |
| `web/src` | The web app. `pages/<area>/` per area, `components/` and `lib/` shared, navigation in `nav.ts` |
| `shared/src` | Rules the web app also needs before saving: dates, leave days, public holidays, staffing, permissions |
| `shared/vectors` | Test cases in JSON for these rules. The server has its own version in Rust and is checked against the same file |
| `openapi.json` | The contract between web app and server. `npm run contract` generates the types in `web/src/api-contract.gen.ts` from it ([ADR 16](adr/0016-openapi-contract.md)) |
| `migrations` | The database schema, applied at start |

General building blocks (configuration, shutdown, SQLite pool, migrations, scheduler, password hashing, sessions, SMTP, file store, encryption) come from the shared Rust library `fundament`. The library holds formats and rules, the app holds the tables ([ADR 15](adr/0015-rust-server.md)).

## Areas

The core is always on: people, roles, kita profile, groups, children and families. Everything else can be switched off per kita. A switched-off area answers 404, disappears from navigation, calendar, search, hints and reminders, and its permissions are gone. Its data stays, and retention periods continue to run.

| Area (key) | What it does | Server files |
|---|---|---|
| Core | People and accounts, roles, profile, groups, children, guardians, families, consents, change requests | `people`, `users`, `organisation`, `families`, `family_routes`, `own` |
| Leave (`urlaub`) | Leave requests and accounts, sick notes, working time and overtime, closing days, holidays | `vacation`, `sick_leave`, `work_time`, `vacation_notify`, `state_holidays` |
| Roster (`dienstplan`) | Template per person and weekday, weeks as draft and published | `roster` |
| Attendance (`anwesenheit`) | Daily list, reports by guardians, statistics | `attendance` |
| Members (`mitglieder`) | Members of the association that runs the kita | `members` |
| Events (`termine`) | Events with audience, participants, recurrence | `events` |
| Family duties (`elterndienste`) | Types, slots, series, swaps, hour account per family | `duties`, `duty_routes` |
| Tasks (`aufgaben`) | Board, projects, purchases with approval | `tasks` |
| Documents (`dokumente`) | Folders, versions, documents about children and people | `documents` |
| Wiki (`wiki`) | Page tree, versions, images, templates, trash | `wiki` |
| Announcements (`mitteilungen`) | Announcements, confirmation of reading, polls | `announcements` |
| Admissions (`akquise`) | Public form, waiting list, appointments, free places | `admissions`, `admissions_public`, `admissions_routes`, `applicants` |
| Planning (`planung`) | Occupancy, staff needed, scenarios, ratio of the day | `planning`, `planning_routes`, `staffing` |
| Hiring (`personal`) | Job postings, applications, checklists for new staff | `hiring`, `hiring_public`, `hiring_routes`, `staff_onboarding` |
| Staff reviews (`gespraeche`) | Questionnaires, meetings, feedback | `reviews` |

Across areas: import (`import`, `tabular`), export of all data (`export`), public API (`integrations/`), first set-up (`setup`, `onboarding`).

### Boundaries

- Areas use the shared concepts below, not each other's tables. Where one needs another's data (the roster needs absences), it calls a function of that area.
- The web app imports from another area only through `pages/<area>/index.ts`.
- Code checks permissions, never roles.
- Both rules are conventions kept in review. No check enforces them today.

### Conventions in the server

- **Check and write in one transaction.** Loading, checking and writing run in one `BEGIN IMMEDIATE` transaction, so two requests at once can't both pass the check. Mails, notifications and webhooks go out after the commit.
- **"Today" comes from `dates::today()`** (time zone Europe/Berlin) and is bound as a value, never computed in SQL.
- **SQL is written as literals.** Where a statement is assembled, only parts from the code go in, values are always bound.
- **`null` and "missing" differ** in a request body: missing leaves a field as it is, `null` empties it.
- **The order of JSON fields counts**, because it decides the columns of CSV exports. Remove fields with `shift_remove`.
- **A new table or column** has to be entered in `export_catalog.json` and in the lists of `step_back.rs`; tests fail otherwise.

## Shared concepts

### People, roles, permissions

A person exists once (`users`), whatever they are to the kita: staff, guardian, member of the association. Sign-in is a property of the person, not a separate object. Roles are assigned n:m; kitas can add their own.

Permissions (46, `shared/src/permissions.ts` and `server/src/permissions.rs`) follow from roles, the kita's own matrix of role and permission, and the areas switched on. `Vorstand` always keeps user management, settings and the data export, and the last active one can't be removed. There is no technical administrator ([ADR 2](adr/0002-people-roles-permissions.md)).

### Families and guardians

Legal guardianship (`child_guardians`) and household (`families`) are separate. Separated guardians are two families with the same child. Duties and hours count per family. Guardians see each other's contact data and entries only if both have switched sharing on, and the team can block it ([ADR 3](adr/0003-groups-families-guardians.md)).

### Audiences

Events, announcements, tasks, projects, folders, documents and wiki pages can be limited to an audience: a list of rules, of which one has to match. No audience means everyone signed in, or whatever the folder or parent page says. No role bypasses audiences ([ADR 4](adr/0004-audiences-and-subjects.md)).

| Rule in the database | Matches |
|---|---|
| `alle` | everyone |
| `rolle` | people with a role |
| `gruppe_team` | the team of a group |
| `gruppe_familien` | guardians of children in a group |
| `familie` | members of a family |
| `person` | one person |

### Subjects

A subject (`subjects`) is the common anchor for comments, attachments and watchers. Each commentable thing creates one and stores its id; a trigger deletes it together with the thing. `subjects::resolve` asks the area whether a person may see it and may comment.

### Calendar

The calendar stores nothing itself. It collects items from leave, roster, events, family duties, tasks, admissions, hiring and staff reviews, and each source checks the rights itself. The same list feeds the download as `.ics` and the personal subscription ([ADR 5](adr/0005-calendar-from-sources.md)).

### Notifications and mail

Areas call `notify` and nothing else. It writes to the inbox and, as each person has set per topic, to the mail outbox and to web push. Sending happens later and is repeated on failure, so a broken mail server never makes an action fail ([ADR 6](adr/0006-notifications-and-jobs.md)).

Live updates use server-sent events in two places: the counter of notifications and the daily list of attendance. They carry only the hint that something changed; the browser then loads what the person may see.

### Hints

Hints at the top of the overview (`attention.rs`) say what a person should do now, for example a duty that needs confirmation. They are derived from the data each time and not stored, so they disappear when the matter is done. Sources: family duties, announcements, planning.

### Jobs

A scheduler in the same process runs reminders, outboxes, text extraction, retention periods and clean-up. A lease in the database makes sure that only one process does so when two run side by side during an update. The list is in [operations.md](operations.md#background-jobs).

### Files

File contents are in a directory or an S3-compatible store, never in SQLite. Uploads and downloads always pass through the server. It checks size, type, content and viruses, encrypts confidential files, and decides who may read a file by where it is used ([ADR 7](adr/0007-files-through-the-server.md), [ADR 13](adr/0013-encrypted-confidential-files.md)).

### Search

One search over all areas. An index in SQLite (FTS5, trigrams) proposes candidates; each source then checks the rights like its own page ([ADR 12](adr/0012-search-index.md)). Health data, notes about children and comments are not in the index.

### Audit log

`audit_log` records who changed what: a key such as `user.updated`, a sentence in German and, where useful, the changed fields. Entries are only added and have no foreign keys, so they survive what they describe. Values of health data are not written. Old versions of content are kept only where people need them: documents and wiki pages.

### Import and export

- **Import** reads CSV and Excel, shows what would happen, and can be undone for 7 days ([limits](adr/0019-content-from-strangers.md)).
- **Export** gives everything as a ZIP: tables as CSV and JSON, all files decrypted, the wiki as Markdown. It only contains what `export_catalog.json` lists; hashes, keys and tokens are marked there as left out. It reads from a snapshot, at most two run at once, and it needs `data.export` and a session, not an access key.

## Data

All tables are in `migrations`. Dates are ISO texts (`2027-03-01`), times `HH:MM`, durations minutes. Ids are never used twice.

| Area | Tables |
|---|---|
| People and access | `users`, `person_profiles`, `roles`, `user_roles`, `sessions`, `login_tokens`, `invitations`, `memberships`, `onboarding_flags` |
| Kita | `app_settings`, `kita_profile`, `groups`, `staff_groups` |
| Children and families | `children`, `child_groups`, `child_guardians`, `families`, `family_members`, `family_children`, `pickup_persons`, `child_consents`, `child_change_requests`, `guardian_sharing` |
| Leave and time | `leave_requests`, `vacation_entitlements`, `work_schedules`, `time_entries`, `overtime_entries`, `closures`, `holidays`, `holiday_exclusions` |
| Roster | `roster_template`, `roster_weeks`, `roster_shifts` |
| Attendance | `attendance`, `absence_reports` |
| Events | `events`, `event_groups`, `event_participants`, `event_tags`, `calendar_feeds` |
| Family duties | `duty_types`, `duty_series`, `duty_slots`, `duty_assignments`, `duty_hours`, `duty_obligations` |
| Tasks | `projects`, `tasks`, `task_assignees`, `task_purchases` |
| Documents and files | `folders`, `documents`, `document_versions`, `files`, `attachments` |
| Wiki | `wiki_pages`, `wiki_revisions`, `wiki_page_files` |
| Announcements | `announcements`, `announcement_reads`, `polls`, `poll_options`, `poll_votes` |
| Admissions | `applications`, `application_events`, `application_appointments` |
| Hiring | `job_postings`, `job_applications`, `job_application_files`, `job_application_events`, `job_appointments`, `staff_onboarding_items` |
| Planning | `staff_planning`, `planning_scenarios` |
| Staff reviews | `reviews`, `review_questions`, `review_requests` |
| Shared | `subjects`, `subject_watchers`, `comments`, `audiences`, `audience_rules`, `notifications`, `notification_preferences`, `reminders`, `audit_log`, `import_batches`, `import_items` |
| Sending and integrations | `mail_outbox`, `push_keys`, `push_subscriptions`, `webhooks`, `webhook_deliveries`, `api_tokens`, `oauth_clients`, `oauth_codes`, `oauth_grants` |
| Operation | `job_leases`; the search index `search_docs`, `search_fts`, `search_dirty` is created at start and can be rebuilt |

Some rules that the tables alone don't show:

- **Groups** are never deleted, only archived. Children belong to a group from a date on, so the past stays right.
- **Accounts are calculated, not stored:** leave, overtime and duty hours are the sum of entries each time they are shown.
- **Events recur by rule** (`repeat`, `repeat_until`), and changes apply to the whole series. Duties are generated as single slots, because families sign up for them.
- **A roster week** is a draft until it is published; only `roster.edit` sees drafts. People without the right to see reasons read only that somebody is absent.
- **Health data** (allergies, care notes) needs a guardian's consent, the permission `health.view` to read, and is deleted when consent is withdrawn. Health certificates among the documents of a child need `health.view` as well.

### Retention

Daily jobs delete what is no longer needed. The kita sets the periods; these are the defaults:

| Data | Deleted after |
|---|---|
| Attendance and reports by guardians | 12 months; free text in reports after 3 |
| Sick notes of staff | 12 months |
| Allergies and care notes | 3 months after the child left |
| Applications for a place | 6 months after they are closed or the child was taken in; open ones stay |
| Job applications | 6 months, with consent for later openings 24 |
| Answers in staff reviews | 36 months after the review is closed; the feedback stays |
| Documents about children and people | per document type, counted from leaving or from the upload |
| Wiki pages in the trash | 30 days, fixed |

## Planning: occupancy and staff

The forecast answers whether children and staff fit together, month by month to the end of the next kita year. It does not replace the calculation by the authorities.

- **The rule is data, not code** (`shared/src/staffing.ts`, `server/src/staffing.rs`): age bands, scopes of care, children per full-time position, surcharges, full-time hours, management, and sources. A preset exists for Berlin with links to the law. Kitas elsewhere enter their own values, and every value can be changed.
- **Need** is the sum over all children of 1 ÷ children per position plus surcharges. Of several surcharges in one group only the highest counts.
- **Staff** is the contract hours on the first of the month times the share that counts, compared overall and per group. Management is shown separately. Absences already entered are subtracted in a second figure.
- **Missing data is counted and shown**, never guessed.
- **Scenarios** store changes (a child comes, somebody reduces hours) and never touch real data.
- **The ratio of the day** compares shifts with the children expected or present. "Too few" means more than half an hour below the rule, or children present with nobody on duty. The reminder goes out once a day from 06:30 and contains no names.

## Deployment shape

One container with the server and the web app, a volume for the database, and either the same volume or an object store for files. The server needs no other service; mail, virus scanner and object store are optional. It must run as one process per database; a second one for a few seconds during an update is fine.

- Hosting it yourself: [deploy/README.md](../deploy/README.md), backups: [backup.md](backup.md), settings: [operations.md](operations.md).
- A hosting platform that runs many kitas can use the optional interface in [docs/spec](spec/README.md) ([ADR 20](adr/0020-optional-hosting-interface.md)).
