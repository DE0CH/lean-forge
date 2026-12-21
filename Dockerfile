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
COPY backend/src ./src
RUN cargo build --release

# --- Stage 3: Runtime with Lean 4 + Prebuilt Harness ---
FROM debian:bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git zstd \
    && rm -rf /var/lib/apt/lists/*

ENV ELAN_HOME=/opt/elan
ENV PATH="/opt/elan/bin:${PATH}"

WORKDIR /app
COPY lean-env/lean-toolchain /app/lean-env/lean-toolchain
RUN curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh \
      | sh -s -- -y --no-modify-path --default-toolchain "$(cat /app/lean-env/lean-toolchain)"

COPY lean-env/ /app/lean-env/
RUN cd /app/lean-env && lake build

COPY drills/ /app/drills/
COPY --from=frontend-build /src/frontend/dist /app/frontend/dist
COPY --from=rust-build /src/backend/target/release/lean-forge /usr/local/bin/lean-forge

RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 3000

ENTRYPOINT ["lean-forge", "serve", "--host", "0.0.0.0", "--port", "3000", "--data-dir", "/app/data", "--drills-dir", "/app/drills", "--lean-env", "/app/lean-env", "--static-dir", "/app/frontend/dist"]
