# 3. Groups over time, families apart from guardianship, sharing only if both want it

- Status: accepted
- Date: 2026-11-12

## Context

Children change groups, and last year's list must stay right. Families are not always one household. Duties are owed per family, while the law looks at guardians. Between separated guardians, a phone number shown to the other can be a danger.

## Decision

- **Groups are records of their own** and are archived, not deleted. Children belong to them from a date on; staff as fixed team or as stand-in.
- **Guardianship and household are separate.** `child_guardians` says who is responsible for a child, `families` who belongs together. Separated guardians are two families with the same child.
- **Duties and hours count per family**, noting who did the work.
- **Guardians see each other's contact data and entries only if both have switched sharing on** (2026-11-27). It is off by default, only the person can switch it on, and the team can block it. The team sees everything regardless.
- What the kita enters belongs to the child and is visible to all guardians; who made an entry can be hidden.

## Consequences

- Every place that shows data of guardians has to ask `hidden_guardians`: lists, notifications, calendar, search and API. A forgotten place is a privacy bug, so these cases need tests.
- Families living together have to switch sharing on once.
- A child in two families appears in the hour accounts of both.

## What didn't work

- **Group as text on the child:** groups are filter, audience and responsibility almost everywhere, and a text can't carry that.
- **Family derived from guardianship:** breaks with separated guardians.
- **Counting duties per person:** decided against; the account belongs to the family and notes who did the work.
- **Filtering only the overview page:** answers to other requests of the same area still showed the other guardian's entries.
