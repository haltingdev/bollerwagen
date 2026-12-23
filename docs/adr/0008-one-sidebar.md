# 8. One sidebar with areas, tabs for related pages

- Status: accepted
- Date: 2026-11-12

## Context

The app has many pages, but each person sees few: guardians a handful, the board most. People have several roles. The board changes every year and has to find its way quickly.

## Decision

- **One sidebar with three areas** named after subjects: Kita, Mitarbeiter, Organisation. At most two levels.
- **Closely related pages are tabs** on top of the main page and keep their addresses (2026-12-16).
- **Settings are behind the gear.**
- **Deep areas replace the content of the sidebar** with their own, such as the page tree of the wiki. There is never a second one.
- **Search** finds pages and content by everyday words and complements the navigation.

## Consequences

- One list in `nav.ts` feeds sidebar, tabs, search and the overview.
- The board has a long list. Folding, pinning and tabs keep it bearable.

## What didn't work

- **Areas on top, pages at the side:** areas have few entries, so most of the space would be empty. Guardians would need two clicks for three pages.
- **A switch between roles:** people with several roles had to know in which one a page is.
- **Breadcrumbs:** most steps would not have been links.
- **A second sidebar for the wiki:** took the space from the text.
