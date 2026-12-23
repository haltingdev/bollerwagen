# syntax=docker/dockerfile:1
# One program that serves the API and the web app. Build it with server/scripts/build-image.sh: fundament
# comes as a second context, a bare clone. Cargo.lock names the commit, --locked checks it.
#
# Both build stages run on the build machine's own architecture and cross-compile: no emulation.

# --- web app: the same on every platform ---
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
COPY shared/package.json shared/
COPY tsconfig/package.json tsconfig/
RUN npm ci --ignore-scripts
COPY web web
COPY shared shared
COPY tsconfig tsconfig
RUN npm run build -w @bollerwagen/web

# --- server ---
# the version of rust-toolchain.toml
FROM --platform=$BUILDPLATFORM rust:1.100.1-slim-bookworm AS build
ARG TARGETARCH
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY server/scripts/build-release.sh /usr/local/bin/build-release
COPY --from=fundament . /fundament.git
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
RUN git config --global --add safe.directory '*' \
  && git config --global url."file:///fundament.git".insteadOf https://github.com/haltingdev/fundament.git
COPY server/Cargo.toml server/Cargo.lock ./
# dependencies first, in a layer of their own
RUN mkdir src && echo 'fn main() {}' > src/main.rs && build-release /tmp/out && rm -rf src
COPY server/src ./src
RUN touch src/main.rs && build-release /out && mkdir -p /empty

# --- runtime: glibc and certificates only, no shell and no package manager ---
FROM gcr.io/distroless/cc-debian12:nonroot
# Build info for /api/health
ARG APP_VERSION=dev
ARG GIT_SHA=unknown
ARG BUILT_AT=
LABEL org.opencontainers.image.source="https://github.com/haltingdev/bollerwagen" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.version="${APP_VERSION}"
COPY --from=build /out/bollerwagen-server /app/bollerwagen-server
COPY migrations /app/migrations
COPY --from=web /app/web/dist /app/web
# uid 1000 is part of the contract with volumes and with programs beside the server that read the database, such as
# one that replicates it. A new volume takes over owner and rights of these folders.
COPY --from=build --chown=1000:1000 /empty /data
COPY --from=build --chown=1000:1000 /empty /backups
# MALLOC_MMAP_THRESHOLD_: glibc gives large blocks (scrypt: 16 MiB per check) back to the system at once; without it
# 134 MiB instead of 7 MiB stay after many sign-ins (ADR 15)
ENV KITA_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/kita.db \
    FILES_DIR=/data/files \
    MIGRATIONS_DIR=/app/migrations \
    STATIC_DIR=/app/web \
    RUST_LOG=info \
    MALLOC_MMAP_THRESHOLD_=131072 \
    APP_VERSION=${APP_VERSION} \
    GIT_SHA=${GIT_SHA} \
    BUILT_AT=${BUILT_AT}
WORKDIR /app
USER 1000:1000
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD ["/app/bollerwagen-server", "healthcheck"]
# other commands: docker exec <container> /app/bollerwagen-server help
CMD ["/app/bollerwagen-server"]
