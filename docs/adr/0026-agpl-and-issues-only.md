# 26. AGPL-3.0, and issues only at first

- Status: accepted
- Date: 2026-12-23

## Context

The app is to be open: kitas should be able to check what happens to data about children, run it themselves and never be locked in. Hosting it as a service may cost money, for anyone who offers it.

## Decision

- **AGPL-3.0.** Whoever offers a changed version as a service gives its users the source. The name Bollerwagen and the logo are not part of the licence.
- **`fundament` is public under MIT or Apache-2.0**, otherwise nobody else could build the app. It is general and useful elsewhere.
- **Issues are welcome, code from others not yet.** All rights stay in one hand, so the question of the licence stays open. This can change.
- **The repository starts without the history** of the private one it comes from.

## Consequences

- The app has to link to the source of the running version.
- Some companies avoid AGPL software. For a kita that doesn't matter.
- Fixes offered as a pull request can't be merged for now. An issue describing the problem helps.

## What didn't work

- **MIT or Apache-2.0 for the app:** would allow a closed competing service on this work.
- **Copying `fundament` into the app:** the code would exist twice.
