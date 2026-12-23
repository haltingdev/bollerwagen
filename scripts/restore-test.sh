#!/usr/bin/env bash
# The whole way of a backup with the built program and made-up data, in a folder of its own that is removed at the end:
# create, back up, delete a person, restore, repeat the deletion, start, compare. What docs/backup.md promises.
#   scripts/restore-test.sh [program]      # without it: builds server/target/debug/bollerwagen-server
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD

if [ $# -gt 0 ]; then
  program=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
else
  (cd server && cargo build --locked)
  program=$root/server/target/debug/bollerwagen-server
fi

work=$(mktemp -d)
server=
cleanup() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

step() { echo "restore-test: $*"; }
fail() {
  echo "restore-test: FAILED: $*" >&2
  tail -n 20 "$work/server.log" >&2 2>/dev/null || true
  exit 1
}
kita() { "${settings[@]}" "$program" "$@"; }
start() {
  # not through the function: that would be a shell of its own, and $! its number
  "${settings[@]}" "$program" >"$work/server.log" 2>&1 &
  server=$!
  for _ in $(seq 100); do
    if kita healthcheck >/dev/null 2>&1; then return; fi
    kill -0 "$server" 2>/dev/null || { server=; fail "the server does not start"; }
    sleep 0.1
  done
  fail "the server does not answer"
}
stop() { kill "$server"; wait "$server" || true; server=; }
# api <method> <path> [curl arguments]; the answer goes to stdout, an error status ends the test
api() {
  curl --silent --show-error --fail-with-body --max-time 20 -X "$1" "http://127.0.0.1:$port/api$2" \
    -H "Origin: http://127.0.0.1:$port" -H "Cookie: $cookie" "${@:3}" || fail "$1 $2"
}
json() { api "$1" "$2" -H 'Content-Type: application/json' -d "$3"; }
# field <name>: the first field of this name in the JSON on stdin
field() { node -e '
  const find = (v) => { if (!v || typeof v !== "object") return; if (process.argv[1] in v) return v[process.argv[1]];
    for (const x of Object.values(v)) { const f = find(x); if (f !== undefined) return f; } };
  console.log(find(JSON.parse(require("fs").readFileSync(0, "utf8"))) ?? "")' "$1"; }
login() {
  cookie=
  api POST /auth/login -H 'Content-Type: application/json' -d '{"email":"board@example.org","password":"made-up-password"}' \
    -D "$work/headers" -o /dev/null
  cookie=$(sed -n 's/^set-cookie: \([^;]*\).*/\1/p' "$work/headers" | head -n 1)
}
# upload <content> <person>: a confidential document about the person
upload() {
  printf '%s' "$1" >"$work/upload.txt"
  local file
  file=$(api POST '/files?sensitive=1' -F "file=@$work/upload.txt;type=text/plain" | field id)
  json POST /documents "{\"title\":\"$1\",\"fileId\":$file,\"personId\":$2,\"typeKey\":null}" >/dev/null
  echo "$file"
}

port=$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
file_key=$("$program" new-file-key)
"$program" backup keygen >"$work/key.txt" 2>/dev/null
public=$(sed -n 's/^# public key: //p' "$work/key.txt")
mkdir -p "$work/data" "$work/backups"
# the settings of the kita and nothing else from this environment
settings=(env -i PATH="$PATH" HOME="$work" TMPDIR="$work" MIGRATIONS_DIR="$root/migrations" PORT="$port" RUST_LOG=warn
  KITA_ENV=production DATABASE_PATH="$work/data/kita.db" FILES_DIR="$work/data/files" SMTP_URL=smtp://127.0.0.1:9
  MAIL_FROM=kita@example.org FILE_ENCRYPTION_KEYS="$file_key" BACKUP_DIR="$work/backups" BACKUP_AGE_RECIPIENTS="$public"
  VORSTAND_EMAIL=board@example.org VORSTAND_PASSWORD=made-up-password)

step "create a kita with two people and their documents"
kita board-account >/dev/null
start
login
stays=$(json POST /users '{"email":"stays@example.org","name":"Stays","roles":["mitarbeiter"]}' | field id)
leaves=$(json POST /users '{"email":"leaves@example.org","name":"Leaves","roles":["mitarbeiter"]}' | field id)
file_stays=$(upload "contract of the one who stays" "$stays")
file_leaves=$(upload "contract of the one who leaves" "$leaves")

step "back up, then delete a person"
id=$(api POST /settings/backup | field id)
grep -q "^$id .* 2 files" <<<"$(kita backup list)" || fail "the backup $id is not listed with 2 files"
# her documents go with her
api DELETE "/users/$leaves" >/dev/null

step "a running server is noticed"
if out=$(kita backup restore "$id" --key "$work/key.txt" --replace --files 2>&1); then fail "replaced the database of a running server"; fi
grep -q "is in use" <<<"$out" || fail "expected a refusal because of the running server: $out"
stop

step "restore, on a server that has lost its files"
rm -rf "$work/data/files"
kita backup restore "$id" --key /dev/stdin --replace --files <"$work/key.txt" >"$work/out.txt" || fail "restore"
grep -q "Files: 2 restored" "$work/out.txt" || fail "$(cat "$work/out.txt")"
grep -q "2 of 2 checked are fine" <<<"$(kita verify-files)" || fail "the restored files"
kept=$(sed -n 's/^The old database is in //p' "$work/out.txt")

step "repeat the deletion"
kita repeat-deletions --previous "$kept" >/dev/null || fail "repeat-deletions"

step "start and compare"
start
login
people=$(api GET /users)
grep -q stays@example.org <<<"$people" || fail "a person is missing after the restore"
if grep -q leaves@example.org <<<"$people"; then fail "the deleted person is back"; fi
[ "$(api GET "/files/$file_stays")" = "contract of the one who stays" ] || fail "the content of a document"
status=$(curl --silent -o /dev/null -w '%{http_code}' -H "Cookie: $cookie" "http://127.0.0.1:$port/api/files/$file_leaves")
[ "$status" = 404 ] || fail "the document of the deleted person is back ($status)"
grep -q "1 of 1 checked are fine" <<<"$(kita verify-files)" || fail "files after the deletion"
stop
kita backup discard "$kept" >/dev/null
[ ! -e "$kept" ] || fail "the old database is still there"

step "a step back without the newer database is noticed"
settings+=(PLATFORM_PREFIX=ACME ACME_RESTORE_ID=99 ACME_RESTORE_PREVIOUS_DIR="$work/missing")
start
stop
grep -q "nothing could be compared" "$work/server.log" || fail "no warning"
step "ok"
