# 12. The search index only proposes, the areas decide

- Status: accepted
- Date: 2026-11-20

## Context

One search field for everything, also with parts of words and typing errors. What somebody may see depends on roles, audiences and families, and changes at any time.

## Decision

- **An index in SQLite** (FTS5 with trigrams) over folded text returns candidates only.
- **Each source then checks the rights** with the same functions as its page. The index holds only text that everybody who may see the entry may see.
- **Triggers note changed tables**; before each search and every minute the affected kinds are compared and updated. Once a day the index is rebuilt.
- From three letters it finds parts of words, below that only beginnings. If nothing matches, it looks for similar words.
- **Not in the index:** health data, notes about children, comments, contents of confidential files.

## Consequences

- The search can't show more than the page, even with an outdated index.
- A change of rights needs no new index.
- The index can be deleted at any time and comes back.

## What didn't work

- **Queries per area without an index:** found only beginnings of words („dienst“ did not find „Putzdienst“).
- **Rights in the index:** every change of a role, group or audience would have to be carried over, otherwise the search shows more than the page.
