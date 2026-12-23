#!/bin/sh
# Builds the server for the image's architecture, inside the build stage of the Dockerfile. The stage runs on the
# build machine's own architecture; for the other one Debian's cross gcc links and compiles the C parts (ring, SQLite,
# zstd), so no emulation is needed.
#
#   build-release <output folder>        TARGETARCH (amd64 or arm64) comes from BuildKit
set -eu
out=$1
case "${TARGETARCH:?TARGETARCH is not set (build with BuildKit)}" in
  amd64) triple=x86_64-unknown-linux-gnu prefix=x86_64-linux-gnu gcc_pkg=gcc-x86-64-linux-gnu ;;
  arm64) triple=aarch64-unknown-linux-gnu prefix=aarch64-linux-gnu gcc_pkg=gcc-aarch64-linux-gnu ;;
  *) echo "build-release: architecture $TARGETARCH is not supported" >&2; exit 1 ;;
esac

if [ "$(dpkg --print-architecture)" != "$TARGETARCH" ]; then
  if ! command -v "$prefix-gcc" >/dev/null; then
    apt-get update -qq
    apt-get install -y -qq --no-install-recommends "$gcc_pkg" "libc6-dev-$TARGETARCH-cross" >/dev/null
    rustup target add "$triple"
  fi
  upper=$(echo "$triple" | tr 'a-z-' 'A-Z_')
  lower=$(echo "$triple" | tr '-' '_')
  export "CARGO_TARGET_${upper}_LINKER=$prefix-gcc" "CC_${lower}=$prefix-gcc" "AR_${lower}=$prefix-ar"
fi

cargo build --release --locked --target "$triple"
mkdir -p "$out"
cp "target/$triple/release/bollerwagen-server" "$out/"
