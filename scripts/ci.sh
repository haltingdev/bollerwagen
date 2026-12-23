#!/usr/bin/env bash
# All checks, the same for people, agents and CI:
#   scripts/ci.sh               # everything
#   scripts/ci.sh fmt clippy    # single steps: fmt | clippy | test | deny | unused | web | http | browser | migrations | secrets | workflows | shell | restore | staged
# The tools come at fixed versions from scripts/tools.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

step_fmt() { (cd server && cargo fmt --check); }

# Warnings fail, too (levels in Cargo.toml). Exceptions with `#[expect(..., reason = "...")]`.
step_clippy() { (cd server && cargo clippy --all-targets --locked -- -D warnings); }

step_test() { (cd server && cargo test --locked); }

# Known vulnerabilities, licences and sources of the dependencies (deny.toml); needs the network
step_deny() {
  local deny
  deny="$(scripts/tools.sh path cargo-deny)"
  (cd server && "$deny" --all-features --locked check)
  # the same for the packages of the web app
  npm audit --omit=dev --audit-level=moderate
  node scripts/licences.mjs --check
}

# Dependencies no code uses
step_unused() {
  local machete
  machete="$(scripts/tools.sh path cargo-machete)"
  "$machete" server
}

# Web app: types from openapi.json up to date, type check, build
step_web() {
  npm run --silent contract -- --check
  npm run typecheck
  npm run build
}

# The tests of the server over HTTP (folder tests)
step_http() { scripts/test-http.sh; }

# Every page for every demo role in Google Chrome (web/e2e/browser.mjs)
step_browser() { web/e2e/run.sh; }

step_migrations() { node scripts/check-migrations.mjs; }

# Secrets in the whole history (exceptions in .gitleaks.toml)
step_secrets() {
  local gitleaks
  gitleaks="$(scripts/tools.sh path gitleaks)"
  "$gitleaks" git . --redact --no-banner --verbose
}

# Workflows: mistakes (actionlint) and security (zizmor: actions pinned by commit, least permissions)
step_workflows() {
  local actionlint zizmor shellcheck
  actionlint="$(scripts/tools.sh path actionlint)"
  zizmor="$(scripts/tools.sh path zizmor)"
  shellcheck="$(scripts/tools.sh path shellcheck)"
  "$actionlint" -shellcheck "$shellcheck"
  "$zizmor" --offline --no-progress .github
}

step_shell() {
  local shellcheck
  shellcheck="$(scripts/tools.sh path shellcheck)"
  "$shellcheck" --severity=warning scripts/*.sh server/scripts/*.sh web/e2e/*.sh .githooks/*
}

# Backup, restore and repeated deletions with the built program and made-up data
step_restore() { scripts/restore-test.sh; }

# The pre-commit hook: only what takes seconds
step_staged() {
  local gitleaks
  gitleaks="$(scripts/tools.sh path gitleaks)"
  "$gitleaks" git . --staged --redact --no-banner --verbose
  if ! git diff --cached --quiet --diff-filter=d -- '*.rs'; then
    step_fmt
  fi
}

if [ $# -eq 0 ]; then
  set -- fmt clippy test deny unused web http browser migrations secrets workflows shell restore
fi
for step in "$@"; do
  case "$step" in
    fmt | clippy | test | deny | unused | web | http | browser | migrations | secrets | workflows | shell | restore | staged) "step_$step" ;;
    *) echo "unknown step: $step" >&2; exit 2 ;;
  esac
done
