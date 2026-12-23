# --- Stage 1: Build Frontend ---
FROM node:22-slim AS frontend-build
RUN corepack enable && corepack prepare pnpm@12.21.0 --activate
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# --- Stage 2: Build Rust Backend ---
FROM rust:1-slim-bookworm AS rust-build
WORKDIR /src/backend
COPY backend/Cargo.toml backend/Cargo.lock ./
RUN mkdir -p src && echo 'fn main() {}' > src/main.rs && cargo build --release && rm -rf src
COPY backend/src ./src
RUN touch src/main.rs && cargo build --release

# --- Stage 3: Runtime with Lean 4 + Prebuilt Harness (non-root 65532, read-only rootfs safe) ---
FROM debian:bookworm-slim AS runtime
LABEL org.opencontainers.image.source="https://github.com/DE0CH/lean-forge"
LABEL org.opencontainers.image.description="Interactive Lean 4 & Dependent Type Theory trainer"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git zstd \
    && rm -rf /var/lib/apt/lists/*

ENV ELAN_HOME=/opt/elan
ENV HOME=/tmp
ENV TMPDIR=/tmp
ENV PATH="/opt/elan/toolchains/leanprover--lean4---v4.37.1/bin:/opt/elan/bin:${PATH}"
ENV LEAN_PATH="/app/lean-env/.lake/build/lib/lean:/opt/elan/toolchains/leanprover--lean4---v4.37.1/lib/lean"

WORKDIR /app
COPY lean-env/lean-toolchain /app/lean-env/lean-toolchain
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh \
      | sh -s -- -y --no-modify-path --default-toolchain "$(cat /app/lean-env/lean-toolchain)"

COPY lean-env/ /app/lean-env/
RUN cd /app/lean-env && lake build && chmod -R a+rX /opt/elan /app/lean-env

COPY drills/ /app/drills/
COPY --from=frontend-build /src/frontend/dist /app/frontend/dist
COPY --from=rust-build /src/backend/target/release/lean-forge /usr/local/bin/lean-forge

RUN mkdir -p /app/data && chown -R 65532:65532 /app/data && chmod -R a+rX /app/drills /app/frontend/dist
VOLUME ["/app/data"]
EXPOSE 3000

USER 65532:65532
ENTRYPOINT ["lean-forge", "serve", "--host", "0.0.0.0", "--port", "3000", "--data-dir", "/app/data", "--drills-dir", "/app/drills", "--lean-env", "/app/lean-env", "--static-dir", "/app/frontend/dist"]
