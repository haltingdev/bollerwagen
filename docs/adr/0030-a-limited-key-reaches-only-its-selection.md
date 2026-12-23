# 30. A key with a selection of permissions reaches only that selection

- Status: accepted
- Date: 2026-12-23

## Context

An access key or an OAuth connection acts as its person, "limited to a selection" ([ADR 10](0010-public-api.md)). The limit worked by removing the other permissions from the person and then calling the internal API. But many internal routes ask for no permission: reading an event by its number, comments, notifications, the own profile, the own working times. They decide by who the person is. A key chosen for one area reached all of them, and for operations that call the internal API the permissions named in the catalogue were not checked at all.

## Decision

1. **The permissions of the catalogue are checked for every operation**, before the internal API is called.
2. **For operations without a permission a limited key needs one that fits** (`FOR_LIMITED_KEYS` in `integrations/run.rs`): the calendar for an event, announcements for an announcement, the own leave for working times and sick notes, and so on.
3. **What fits no permission is for keys with all permissions of the person:** comments and attachments, notifications, the own profile, the profile of other people, search, the overview of what needs attention.
4. **Every key reaches** who it is, the profile of the kita, groups, holidays, closures and files. A file is checked with what it belongs to.
5. **Keys of the kita** (service accounts) count as limited.
6. The list of tools for assistants shows only what the key reaches.

## Consequences

- Limited keys that existed before can do less. Who needs comments or search in an integration creates a key with all permissions, or a key of the kita gets no comments at all.
- A new operation without a permission is not reachable for limited keys until it is put on one of the two lists. That is the safe side.

## What didn't work

- **A permission for every internal route:** people would need permissions to read their own notifications.
