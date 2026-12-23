# 31. Who may do what: five rules tightened before the code became public

- Status: accepted
- Date: 2026-12-23

## Context

A security review before publishing found places where a permission reached further than its name says. Each change takes something away from somebody, so they were decided together.

## Decision

1. **Health certificates of children need `health.view`** in addition to `families.view` (document type `gesundheitsnachweis`). Guardians see what is released for them as before, and who uploaded a certificate still sees it. With the standard permissions nobody loses access.
2. **An import gives roles only with `users.manage`.** Without it, staff from a file get the plain role; a row that asks for another one is refused with a message.
3. **The author of an announcement edits and publishes it only while they still have `announcements.create`.**
4. **Nobody manages the staff review about themselves**, also not with `reviews.manage`: no reading of what colleagues answered by name, no creating, closing or deleting.
5. **Invitation links never give a role that has `users.manage` or `settings.manage`**, whatever the role is called. Before, only the roles named `vorstand` and `admin` were excluded.
6. **The settings of the settings pages go only to people with `settings.manage`**: who may do what, the state of the set-up, how imports were mapped, the templates for new staff and for the staffing rule. Everybody signed in gets the rest of the document, which pages need.
7. **Changing a password ends access keys, connections of other programs and the calendar link only when the person ticks it.** They work without the password, and ending them unasked would break integrations of somebody who merely chose a new password.

## Consequences

- A kita with a single person who has `reviews.manage` cannot hold a review about that person in the app.
- A kita that took `health.view` from a role: its people no longer find health certificates in lists, search and files.
