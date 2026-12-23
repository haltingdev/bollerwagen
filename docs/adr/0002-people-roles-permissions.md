# 2. A person exists once; permissions follow from roles, and there is no technical administrator

- Status: accepted
- Date: 2026-11-13

## Context

In a kita run by its families, one person is often several things: mother, member of the association, on the board. The board changes every year. Each kita divides the work differently.

## Decision

- **One person, one row.** Being a guardian, staff or member is a role or a relation. Sign-in is a property of the person; many never sign in.
- **Code asks for permissions, never for roles.** Permissions follow from the roles, a matrix that each kita can change, and the areas switched on.
- **The board (`vorstand`) manages accounts.** There is no administrator above it. It always keeps user management, settings and the data export, the last active board member can't be removed, and nobody can take user management or the settings away from themselves.
- **For emergencies** there is a command on the server that creates a board account or restores access (`board-account`).
- Deleting a person keeps what they did for others: references become empty, the audit log keeps the name.

## Consequences

- Changing the matrix takes effect at once, also for access keys.
- A new feature needs a permission with a sensible default, not a list of roles.
- Whoever runs the server can get in through the command. That can't be prevented and should be known.

## What didn't work

- **A role for technical administration:** it separated responsibility from authority, and was one more thing to go wrong at each change of the board.
