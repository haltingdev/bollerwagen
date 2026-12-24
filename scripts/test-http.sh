#!/usr/bin/env bash
# The tests of the server over HTTP (folder tests):
#   scripts/test-http.sh                 # everything
#   scripts/test-http.sh wiki session    # only files with this in their name; all arguments go to vitest
# KITA_RUST_BIN: a built server instead of `cargo build --release`. KITA_TEST_SERVERS: how many servers, and with them
# test files at the same time (3).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${KITA_RUST_BIN:-}" ]; then
  (cd server && cargo build --release --locked)
  KITA_RUST_BIN="$PWD/server/target/release/bollerwagen-server"
fi
# also for the tests that start a server of their own
export KITA_RUST_BIN
export MIGRATIONS_DIR="$PWD/migrations"
# "today" in the tests is the local date, in the server the one in Berlin; after midnight they differ elsewhere
export TZ=Europe/Berlin

work="$(mktemp -d)"
pids=()
cleanup() {
  kill "${pids[@]}" 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

count="${KITA_TEST_SERVERS:-3}"
urls=()
for i in $(seq 1 "$count"); do
  port="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')"
  KITA_TEST_API=1 PORT="$port" "$KITA_RUST_BIN" >"$work/$i.log" 2>&1 &
  pids+=($!)
  urls+=("http://127.0.0.1:$port")
done

status=0
for url in "${urls[@]}"; do
  curl --silent --output /dev/null --fail --retry 60 --retry-delay 1 --retry-connrefused "$url/api/health" || status=$?
done
if [ "$status" -eq 0 ]; then
  # as many workers as servers: each one resets only its own
  (cd tests && KITA_TEST_URLS="$(IFS=,; echo "${urls[*]}")" npx vitest run --maxWorkers="$count" "$@") || status=$?
else
  echo "test server does not answer" >&2
fi
if [ "$status" -ne 0 ]; then
  for log in "$work"/*.log; do echo "== $(basename "$log")"; tail -n 20 "$log"; done >&2
fi
exit "$status"
