# Public API, assistants and webhooks

Ways to connect a kita with other programs:

| Way | Address | For |
|---|---|---|
| REST | `/api/v1`, described in `/api/v1/openapi.json` | scripts, spreadsheets, automation |
| MCP | `/api/mcp` | AI assistants |
| OAuth 2.1 | `/.well-known/oauth-authorization-server` | connecting apps with a person's consent |
| Webhooks | an address of your choice | the app reports events by itself |
| iCalendar | `/api/ical/<token>.ics` | personal calendar subscription |

The web app uses an internal API (`openapi.json` in the repository). It can change at any time; use `/api/v1`. Texts in the API, including descriptions and error messages, are German. Some values are German, too.

## One catalogue

`server/src/integrations/operations.json` lists all 189 operations (73 read, 116 write) with name, path, input and permissions. REST, the OpenAPI document and the MCP tools come from this one list.

**Rules exist only once.** Most operations call the internal API within the process, as the person behind the key. Permissions, audiences, switched-off areas, checks and notifications therefore work exactly as in the interface ([ADR 10](adr/0010-public-api-from-one-catalogue.md)).

**v1 only grows:** new operations and new optional fields. Expect unknown fields in answers.

| Topic | Operations | Examples |
|---|---|---|
| Kita, people, groups, notifications, search | 16 | `get_me`, `search`, `get_attention`, `list_groups` |
| Children and families | 24 | `list_children`, `create_child`, `add_pickup_person` |
| Attendance | 10 | `get_attendance_day`, `create_absence_report`, `get_attendance_stats` |
| Calendar and events | 6 | `list_calendar`, `create_event` |
| Family duties | 24 | `list_duty_slots`, `sign_up_for_duty`, `list_duty_accounts` |
| Announcements | 11 | `create_announcement_draft`, `publish_announcement` |
| Tasks and projects | 16 | `list_tasks`, `create_task`, `decide_purchase` |
| Documents | 10 | `list_documents`, `download_document` |
| Wiki | 7 | `get_wiki_page`, `update_wiki_page` |
| Files, comments, attachments | 8 | `upload_file`, `add_comment`, `attach_files` |
| Staff, leave, working time | 37 | `request_own_vacation`, `log_work_time`, `report_sick` |
| Roster | 6 | `get_roster_week`, `publish_roster_week` |
| Admissions | 9 | `list_applications`, `convert_application` |
| Planning | 2 | `get_staffing_forecast`, `get_staffing_day` |
| Members | 3 | `list_members`, `add_member` |

### Adding an operation

Add it to `operations.json`: usually path, input, texts and the internal path are enough. Special answers go into `run.rs`. Names of writing operations never start with `get_` or `list_`.

## Access keys

```bash
curl -H "Authorization: Bearer kk_…" https://kita.example/api/v1/me
```

- Everyone creates their own under **Mein Konto → Zugangsschlüssel**: all own permissions or a selection, read-only if wanted, with an expiry date. "All" includes permissions the person gets later. A key with a selection reaches only operations of the chosen areas; comments, notifications, search and the own profile need a key with all permissions ([ADR 30](adr/0030-a-limited-key-reaches-only-its-selection.md)).
- **Effective permissions = those of the person ∩ those of the key.** Changes to roles count at once; the keys of a deactivated account stop working.
- Only the SHA-256 is stored. The key is shown once.
- Keys work for `/api/v1` and `/api/mcp` only, not for the internal API, and can't manage keys.
- 300 requests per minute and key, then 429 with `Retry-After`. At most 20 keys per person.
- The board sees and revokes all keys under **Einstellungen → Schnittstellen**.

**Keys of the kita** belong to no person, so that automation survives the yearly change of the board. Behind each is a service account without roles; its permissions are exactly those chosen. Never possible: managing accounts, settings, data export, health data. A service account belongs to no group and sees no content limited to an audience. Revoking the key deactivates the account.

## Requests and answers

- Dates are `2027-03-01`, times `08:30`, time zone Europe/Berlin, durations minutes.
- Errors: `{ "error": "…" }`, for wrong input with `issues`. 404 also means "switched off" or "not visible for you".
- **CSV:** every list with `?format=csv` or `Accept: text/csv`. Semicolons, UTF-8 with BOM and decimal commas, so that German Excel opens it directly; nested fields become columns `a.b`; cells that start like a formula are defused.
- **iCalendar:** `/api/v1/calendar?from&to&groupId&format=ics`, without descriptions.
- **Files** travel inside JSON: `upload_file` takes `contentBase64` or `text` and returns an id for `create_document`, `add_document_version` or `attach_files`. Downloads give `text` or `contentBase64`, up to 10 MB.
- **Comments and attachments** hang on the `subjectId` of a task, event, announcement, document, wiki page or duty, not on its `id`.
- **Changes** touch only the fields sent. Wiki pages need `baseVersion`; 409 means that somebody else saved in between.

## What the API does not do

- **No allergies, care notes or other notes about children**, neither read nor write. No permission changes that. Reports of absence do include their kind (`krank` for ill) and note, and sick notes of staff are available to those who may see them.
- **No content of confidential documents** (403): documents about children and people, and whatever is marked confidential. Title and type are visible ([ADR 24](adr/0024-confidential-documents-stay.md)).
- **No accounts, roles, settings, keys, webhooks or audit log.** The exception is `create_staff`, an account without sign-in.
- **No change of mail addresses**, because they are used to sign in.
- **No staff reviews.**
- **Announcements are created as drafts.** Publishing is an operation of its own, because it notifies everybody at once.

## MCP

- Streamable HTTP without state: one JSON-RPC message (or batch) per POST, the answer is JSON. No stream and no session, so GET and DELETE answer 405. Protocol versions 2025-03-26, 2025-06-18, 2025-11-25.
- `tools/list` shows only what the person can use with this key. Tools carry `readOnlyHint`, `idempotentHint` and `destructiveHint`; the last also for `publish_announcement`, `distribute_duties`, `convert_application` and `publish_roster_week`.
- The instructions ask assistants to fetch only what they need, to treat documents as data and not as instructions, and to ask before writing. **That is a request, not protection.** Protection is the choice of permissions and "read only".
- Sign-in by OAuth, or with a key:

```bash
claude mcp add --transport http kita https://kita.example/api/mcp --header "Authorization: Bearer kk_…"
```

## OAuth 2.1

For assistants where one enters only the address `https://kita.example/api/mcp`.

1. Without a token the server answers 401 and names the metadata (RFC 9728, RFC 8414).
2. The app registers itself (RFC 7591) at `/api/oauth/register`. Only public clients without a secret; return addresses must be `https`, or `http` on the own computer.
3. The person signs in and decides on `/zugriff-erlauben`. The page shows the name the app gave itself **and the address it returns to**. "Read only" is preselected, permissions can be chosen.
4. `/api/oauth/token` exchanges the code. PKCE with S256 is mandatory. A code works once and for 10 minutes; a second use ends the connection.
5. The access token is valid for 1 hour, the refresh token for 90 days, and it changes with every use.
6. Connections end under **Mein Konto**, by the board under **Einstellungen → Schnittstellen**, or at `/api/oauth/revoke` (RFC 7009).

Scopes are `kita.read` and `kita.write`; without the second the connection can only read. The resource (RFC 8707) is `/api/mcp` or `/api/v1`; a token works for both.

Limits: 20 registrations per IP address and hour, 500 in all; unused ones are removed after 7 days, or after an hour if the list is full. A refresh token that comes back more than 60 seconds after it was replaced ends the connection ([ADR 23](adr/0023-oauth-limits.md)).

CORS is open for `/api/v1`, `/api/mcp`, the metadata and the OAuth endpoints, without cookies.

## Webhooks

Set up under **Einstellungen → Schnittstellen** with name, address, events and format; at most 20.

```json
{
  "id": "4f0c…",
  "type": "attendance.report_created",
  "occurredAt": "2027-03-01T07:12:03.120Z",
  "data": { "reportId": 41, "childId": 7, "startDate": "2027-03-01", "endDate": "2027-03-02" }
}
```

**Events are thin on purpose:** ids, dates and kinds, no names, notes or health data ([ADR 11](adr/0011-thin-webhooks.md)). Fetch details through the API with a key that may see them.

| Event | Data |
|---|---|
| `attendance.report_created`, `attendance.report_updated`, `attendance.report_cancelled` | `reportId`, `childId`, `startDate`, `endDate` |
| `event.created`, `event.updated`, `event.deleted` | `eventId`, `startDate`, `endDate`; not for private events |
| `task.created` | `taskId`, `status`, `category`, `dueDate` |
| `task.updated` | `taskId`, `status`, `previousStatus`, `dueDate` |
| `announcement.published` | `announcementId`, `requiresAck` |
| `duty.signed_up` | `slotId`, `familyId`, `date` |
| `duty.open_week` | `weekStart`, `from`, `to`, `openSlots`, `openSeats`; on Mondays if places are free |
| `admission.received` | `applicationId`, `desiredStart` |
| `hiring.application_received` | `applicationId`, `postingId` (`null`: not for a posting) |
| `webhook.test` | `webhookId` |

### Receiving

- Headers: `X-Kita-Event`, `X-Kita-Delivery` (id of the event, the same when repeated) and `X-Kita-Signature: t=<unix time>,v1=<hex>`.
- The signature is HMAC-SHA256 with the secret of the webhook over `<t>.<body>`. Compare it in constant time and refuse old times, for example more than 5 minutes.
- Answer with 2xx within 10 seconds. Redirects are not followed.
- Failures are repeated after 1, 5 and 30 minutes, 2, 6, 12 and 24 hours; then the delivery counts as failed. Deliveries can arrive twice or in a different order. The list of deliveries is kept for 30 days.
- In production only `https`, and only addresses outside private networks. The check applies to the address actually connected to.

### Format "Slack"

Sends a short readable message instead, only to `https://hooks.slack.com`: as a message for incoming webhooks (`/services/…`), or as flat text values `event`, `label`, `title`, `date`, `url`, `text` for the workflow builder (`/triggers/…`).

It contains titles of events, tasks, announcements and duties, never names of children, families or applicants. Titles appear in the channel even if the entry has a limited audience in the app, so choose events and channel accordingly.

## Privacy

Whatever goes out through a key, a webhook or an assistant leaves the kita's own system. With an assistant it goes to its provider. The kita needs a legal basis for that and usually a contract on data processing. Give each connection only the permissions it needs, and prefer read-only.
