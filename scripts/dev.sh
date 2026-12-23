#!/usr/bin/env bash
# The app on this machine with demo data (data/demo, not in git):
#   scripts/dev.sh demo-data            # once: create the demo database
#   scripts/dev.sh demo-data --fresh    # throw it away and create it again
#   scripts/dev.sh                      # server and web app with live reload; Ctrl-C stops both
set -euo pipefail
cd "$(dirname "$0")/.."

demo="$PWD/data/demo"
export KITA_ENV=development DATABASE_PATH="$demo/kita.db" FILES_DIR="$demo/files" PORT=3000 APP_URL=http://localhost:5173
server=server/target/debug/bollerwagen-server
(cd server && cargo build --locked)

case "${1:-run}" in
  demo-data)
    if [ "${2:-}" = --fresh ]; then rm -rf "$demo"; fi
    exec "$server" demo-data
    ;;
  run) ;;
  *) echo "usage: scripts/dev.sh [demo-data [--fresh]]" >&2; exit 2 ;;
esac

if [ ! -f "$DATABASE_PATH" ]; then
  echo "No demo database yet: npm run demo-data" >&2
  exit 1
fi

pids=()
# shellcheck disable=SC2329 # called by the trap
stop() {
  trap - EXIT INT TERM
  kill "${pids[@]}" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap stop EXIT
trap 'stop; exit 0' INT TERM

"$server" &
pids+=("$!")
(cd web && exec ../node_modules/.bin/vite --strictPort) &
pids+=("$!")

# When one of the two ends, the other has to stop as well
while kill -0 "${pids[0]}" 2>/dev/null && kill -0 "${pids[1]}" 2>/dev/null; do sleep 1; done
echo "The server or the web app has stopped; see the messages above." >&2
exit 1
