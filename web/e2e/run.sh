#!/usr/bin/env bash
# Opens and uses the web app in Google Chrome, on the real server with the demo data (see browser.mjs):
#   web/e2e/run.sh                  # every page for every role, compared with pages.json
#   web/e2e/run.sh pages --write    # update pages.json after an intended change
#   web/e2e/run.sh actions          # every button and form; takes some minutes
# KITA_SERVER_BIN: a finished server instead of a debug build. E2E_LOGS: folder for the results.
set -euo pipefail
cd "$(dirname "$0")/.."

root="$(cd .. && pwd)"
bin="${KITA_SERVER_BIN:-}"
if [ -z "$bin" ]; then
  (cd "$root/server" && cargo build --locked)
  bin="$root/server/target/debug/bollerwagen-server"
fi
npm run --silent build >/dev/null

work="$(mktemp -d)"
logs="${E2E_LOGS:-$work}"
mkdir -p "$logs"
pids=()
# shellcheck disable=SC2329 # called by the trap
cleanup() {
  kill ${pids[@]+"${pids[@]}"} 2>/dev/null || true
  wait 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

export KITA_ENV=test
DATABASE_PATH="$work/base.db" "$bin" demo-data >/dev/null

free_port() { node -e 'const s = require("net").createServer().listen(0, () => { console.log(s.address().port); s.close(); })'; }

# start <name>: a server on its own copy of the data; sets $url
start() {
  local dir="$work/$1" port
  port="$(free_port)"
  mkdir -p "$dir"
  cp "$work/base.db" "$dir/kita.db"
  url="http://localhost:$port"
  env DATABASE_PATH="$dir/kita.db" FILES_DIR="$dir/files" PORT="$port" APP_URL="$url" STATIC_DIR="$PWD/dist" "$bin" >"$logs/$1.server.log" 2>&1 &
  pids+=("$!")
  for _ in $(seq 60); do curl -sf -o /dev/null "$url/api/health" && return; sleep 0.5; done
  echo "the server does not start" >&2
  tail -n 20 "$logs/$1.server.log" >&2
  return 1
}

case "${1:-pages}" in
  pages)
    start pages
    node e2e/browser.mjs pages "$url" "${@:2}"
    ;;
  actions)
    status=0
    # two browsers at once
    while read -r a b; do
      runs=()
      for who in $a $b; do
        name="actions-${who//[:\/]/-}"
        start "$name"
        node e2e/browser.mjs actions "$who" "$url" >"$logs/$name.txt" 2>&1 &
        runs+=("$!")
        names+=("$name")
      done
      for r in "${runs[@]}"; do wait "$r" || status=1; done
    done <<<$'vorstand:1/3 vorstand:2/3\nvorstand:3/3 emil\nanna:1/2 anna:2/2\nben'
    for name in "${names[@]}"; do cat "$logs/$name.txt"; done
    exit "$status"
    ;;
  *) echo "usage: web/e2e/run.sh [pages [--write] | actions]" >&2; exit 2 ;;
esac
