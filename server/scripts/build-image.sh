#!/bin/sh
# Builds the image: server and web app. Arguments go to `docker buildx build`:
#
#   server/scripts/build-image.sh -t bollerwagen:dev --load                             # for this machine
#   server/scripts/build-image.sh --platform linux/amd64,linux/arm64 -t <name> --push   # both architectures
#
# fundament is cloned here, at the tag from Cargo.toml.
# FUNDAMENT_REPO: another address or a local clone (CI).
set -eu
cd "$(dirname "$0")/.."
tag=$(sed -n 's/^fundament-core = .*tag = "\([^"]*\)".*/\1/p' Cargo.toml)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -c advice.detachedHead=false clone -q --bare --branch "${tag:?no tag of fundament in Cargo.toml}" \
  "${FUNDAMENT_REPO:-https://github.com/haltingdev/fundament.git}" "$work/fundament.git"
# no credentials or addresses from the clone in a build layer
git -C "$work/fundament.git" remote remove origin
docker buildx build -f Dockerfile --build-context fundament="$work/fundament.git" "$@" ..
