# 21. The same checks for people, agents and CI

- Status: accepted
- Date: 2026-12-21

## Context

Checks that only run in CI come late; checks that differ locally lead to "works for me". Tools without a fixed version turn red without a change.

## Decision

- **`scripts/ci.sh` is the one place for all checks**, as single steps: format, lints, tests, known vulnerabilities and licences, unused dependencies, web app, browser, migrations, secrets, shell scripts.
- **The browser test compares with a list, not with pictures.** `web/e2e/pages.json` says for each page and role which heading it shows, which operations it calls and which error text is expected. The list is generated and its diff is read; script errors, answers from 500 on and empty pages can't be written into it.
- **Git hooks run the quick ones:** secrets and format before a commit, lints before a push. They are not bypassed.
- **Tools come at fixed versions with a checksum** from `scripts/tools.sh`, the compiler from `rust-toolchain.toml`.
- **Warnings are errors.** An exception stands at the line, with a reason: `#[expect(…, reason = "…")]`. It fails when it is no longer needed.
- **Secrets are searched in the whole history.** Exceptions are listed one by one with a reason.

## Consequences

- A green run at home means a green run in CI, apart from the operating system.
- The first run takes minutes and needs the network.

## What didn't work

- **mise as tool manager:** asks a server or the GitHub API for each version, which was blocked in some of the environments where the checks run. Plain downloads of releases work.
