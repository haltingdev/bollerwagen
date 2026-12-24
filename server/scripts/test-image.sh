#!/bin/sh
# Starts an image the way a server does (production, read-only except /data and /tmp) and waits until it answers:
#   server/scripts/test-image.sh <image> <expected version>
set -eu
image=$1 version=$2
name="bollerwagen-test-$$"
cleanup() { docker rm -f -v "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --name "$name" --read-only --tmpfs /tmp -p 127.0.0.1::3000 -e APP_URL=https://kita.example.org "$image" >/dev/null
url="http://$(docker port "$name" 3000/tcp | head -n 1)"
i=0
until health=$(curl -sf "$url/api/health"); do
  i=$((i + 1))
  if [ "$i" -ge 60 ]; then
    echo "the image does not answer" >&2
    docker logs "$name" >&2
    exit 1
  fi
  sleep 1
done
echo "$health"
echo "$health" | grep -q "\"version\":\"$version\"" || { echo "expected version $version" >&2; exit 1; }
curl -sf "$url/" | grep -qi '<!doctype html' || { echo "the web app is missing" >&2; exit 1; }
docker exec "$name" /app/bollerwagen-server healthcheck
echo "ok"
