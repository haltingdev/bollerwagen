# 5. The calendar collects from areas and stores nothing

- Status: accepted
- Date: 2026-11-12

## Context

Families and team want one calendar with events, closing days, duties, leave and appointments. Each of these has its own rules and its own rights.

## Decision

- **Each area supplies its items** for a period and a person, with the same shape, and checks the rights itself. The calendar only knows the list of sources.
- **Events recur by rule** (repeat, until), expanded when read. A change applies to the whole series.
- **Family duties are generated as single slots**, because each one needs a person and a status.
- **The subscription for phones** uses a secret address per person. It contains titles, times and places and a link into the app, but no descriptions, because phones and their providers store it.

## Consequences

- No copy can get out of step, and a switched-off area disappears by itself.
- Single occurrences of a recurring event can't be moved or cancelled (backlog).
- Loading a long period asks every area, which is fast enough at this size.

## What didn't work

- **A table with all calendar entries:** would hold the data of every area twice and has to be kept in step.
- **A library for the full recurrence standard:** more than the few patterns a kita needs.
