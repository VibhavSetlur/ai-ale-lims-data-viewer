# syntax=docker/dockerfile:1

FROM node:20-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# NEXT_PUBLIC_* values are compiled into the server/client bundle. In
# particular, changing the portal slug (NEXT_PUBLIC_BASE_PATH) needs a rebuild.
ARG NEXT_PUBLIC_BASE_PATH=""
ARG NEXT_PUBLIC_VIEWER_VERSION="1.15.0"
ARG NEXT_PUBLIC_GIT_COMMIT="local"
ARG NEXT_PUBLIC_DEPLOYMENT_CHANNEL="server"
ARG NEXT_PUBLIC_DEPLOYMENT_BRANCH="dynamic-dev"
ENV NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH} \
    NEXT_PUBLIC_VIEWER_VERSION=${NEXT_PUBLIC_VIEWER_VERSION} \
    NEXT_PUBLIC_GIT_COMMIT=${NEXT_PUBLIC_GIT_COMMIT} \
    NEXT_PUBLIC_DEPLOYMENT_CHANNEL=${NEXT_PUBLIC_DEPLOYMENT_CHANNEL} \
    NEXT_PUBLIC_DEPLOYMENT_BRANCH=${NEXT_PUBLIC_DEPLOYMENT_BRANCH}

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
# Fail closed before the build: only the verified trimmed public artifact may
# be present; public/db and every SQLite/HTTPVFS database under public/ are
# forbidden in the dynamic portal image.
RUN node deploy/gen2/verify-artifacts.mjs
RUN npm run build

FROM node:20-slim AS runner

ARG NEXT_PUBLIC_BASE_PATH=""
ARG NEXT_PUBLIC_VIEWER_VERSION="1.15.0"
ARG NEXT_PUBLIC_GIT_COMMIT="local"
ARG NEXT_PUBLIC_DEPLOYMENT_CHANNEL="server"
ARG NEXT_PUBLIC_DEPLOYMENT_BRANCH="dynamic-dev"

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH} \
    NEXT_PUBLIC_VIEWER_VERSION=${NEXT_PUBLIC_VIEWER_VERSION} \
    NEXT_PUBLIC_GIT_COMMIT=${NEXT_PUBLIC_GIT_COMMIT} \
    NEXT_PUBLIC_DEPLOYMENT_CHANNEL=${NEXT_PUBLIC_DEPLOYMENT_CHANNEL} \
    NEXT_PUBLIC_DEPLOYMENT_BRANCH=${NEXT_PUBLIC_DEPLOYMENT_BRANCH} \
    SQLITE_PATH=/data/full/lims_indexed.db \
    SQLITE_PATH_PUBLIC=/data/public/lims_TFMN1_indexed.db \
    VIEWER_PAYLOAD_DISK=0 \
    AIALE_WARMUP=0

# Runtime SQLite paths are mount points, never image contents. The final image
# runs as the unprivileged "node" user and contains no auth/dev/internal token.
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/package.json ./package.json
# next start loads next.config.ts at runtime; without it the server would lose
# the compiled basePath/assetPrefix even though the client bundle has them.
COPY --from=builder --chown=node:node /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=node:node /app/tsconfig.json ./tsconfig.json

USER node
EXPOSE 3000

CMD ["node", "node_modules/next/dist/bin/next", "start"]