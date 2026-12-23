# Bollerwagen

An app for small, parent-run kindergartens (Kitas) in Germany: children and families, attendance, duty roster, leave and sick notes, documents, events, announcements, tasks and a wiki. The interface is German.

<p>
  <img src="docs/images/attendance.png" height="380" alt="The attendance list of a day: how many children are expected, here and absent, and buttons for each child">
  <img src="docs/images/phone.png" height="380" alt="The start page of a guardian on a phone, with buttons to report a child absent or late">
</p>

The screenshots show the demo data; all people in them are made up.

| Folder | What |
|---|---|
| `server` | The server in Rust: API, background jobs, serves the web app; one SQLite database per kita |
| `web` | The web app (React) |
| `shared` | Rules both use, such as dates, public holidays and leave days, with test vectors |
| `tests` | Tests of the server over HTTP, and checks of the shared rules |
| `openapi.json` | The API between the two |
| `migrations` | The database schema |
| `deploy` | [Hosting it yourself](deploy/README.md) ([deutsch](deploy/README.de.md)) with Docker Compose |
| `docs/spec` | Interface to a hosting platform (optional) |

## Documentation

| Document | What |
|---|---|
| [Architecture](docs/architecture.md) | Areas, shared concepts, data |
| [Interface](docs/interface.md) | Rules for navigation, look and language, with a glossary of the German words |
| [Public API](docs/api.md) | REST, AI assistants (MCP), OAuth and webhooks |
| [Operation](docs/operations.md) | Environment variables, health, logs, keys |
| [Backup](docs/backup.md) | What is backed up, keys, restoring |
| [Decisions](docs/adr/README.md) | What was decided, why, and what was rejected |
| [Backlog](BACKLOG.md) | What is open |

## Development

You need Rust (the version in `server/rust-toolchain.toml`) and Node 22 or newer.

```bash
npm install
npm run demo-data    # once: a small made-up kita in data/demo
npm run dev:all      # server and web app with live reload; Ctrl-C stops both
```

The app then answers on <http://localhost:5173>. The demo accounts all have the password `demo-passwort-1`:

| Account | Who |
|---|---|
| `vorstand@kita.local` | Board, also a guardian: may do everything |
| `anna@kita.local` | Educator who leads the team |
| `ben@kita.local` | Educator |
| `clara@kita.local` | Educator in part time, member of the association |
| `emil@kita.local` | Guardian of two children, member of the association |

The dates follow the day the data was created; `npm run demo-data -- --fresh` throws everything away and starts again. Mails are not sent, <http://localhost:5173/dev/postfach> shows them.

`scripts/setup.sh` turns on the git hooks, `scripts/ci.sh` runs all checks, `scripts/test-http.sh wiki` only the HTTP tests with `wiki` in their file name. One of the checks opens every page in Google Chrome and compares it with `web/e2e/pages.json`; after an intended change, `web/e2e/run.sh pages --write` updates that list. `web/e2e/run.sh actions` also uses every button and form, which takes some minutes.

## Licence

[AGPL-3.0](LICENSE). Whoever offers a changed version as a service has to offer its source to the users. The name Bollerwagen and the logo are not part of the licence.
