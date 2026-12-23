# 19. Content from strangers: limits first, risky parsing apart

- Status: accepted
- Date: 2026-12-22

## Context

Application forms are public and accept files. Imports read spreadsheets of unknown origin. One broken file must not stop the server, and nobody should be able to keep it busy.

## Decision

- **Limits count before the body is read.** A form takes one of 5 places per IP address and hour first; an upload in progress holds its place, and a rejected form gives it back.
- **Files wait in temporary files** until all fields and types are fine.
- **Applicants have no account but a personal link.** Only its hash is stored, it expires, and it is never loaded into the record, so no answer can contain it.
- **Text from PDFs is read by a separate process** that the server starts for each file: no environment and so no keys, 30 seconds, 1 GiB of memory on Linux.
- **Excel files are read by a small reader of our own** with limits on unpacked size, rows and columns.
- Requests that are too large get 413, and the rest is read and thrown away, so that browsers show the message.

## Consequences

- A PDF that breaks the parser costs its own text and nothing else.
- Several families behind one address, for example in a home, can hit the limit.
- The Excel reader knows only what an import needs.

## What didn't work

- **Reading PDFs in the server:** of 400 files damaged on purpose, 67 crashed the parser, and each would have ended the server.
- **A general library for Excel** (`calamine`): a small file unpacked to 719 MB, dates and numbers came as floating point, and it brought some 60 packages.
- **Counting an application only when it is accepted:** many uploads at once would all have passed.
