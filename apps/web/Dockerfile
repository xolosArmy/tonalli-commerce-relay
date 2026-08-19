FROM node:22-bookworm-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

WORKDIR /app

FROM base AS deps

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/escrow-core/package.json packages/escrow-core/package.json
COPY packages/models/package.json packages/models/package.json
COPY packages/pricing/package.json packages/pricing/package.json
COPY packages/reputation/package.json packages/reputation/package.json
COPY packages/tonalli-auth/package.json packages/tonalli-auth/package.json

RUN pnpm install --frozen-lockfile

FROM deps AS builder

COPY . .

ARG DATABASE_URL=postgresql://tonalli:tonalli_staging_password@postgres:5432/tonalli_commerce_relay?schema=public
ARG TONALLI_AUTH_SESSION_SECRET=build-time-session-secret-placeholder-32-chars
ARG TONALLI_AUTH_DEV_BYPASS=false
ARG TONALLI_REQUIRE_AUTH=true
ARG ALLOWED_DOMAINS=relay-staging.xolosarmy.xyz
ARG ALLOWED_ORIGINS=https://relay-staging.xolosarmy.xyz
ARG NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=d8772b58056b6812d57c181501dd854c
ARG NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR=walletconnect

ENV DATABASE_URL=$DATABASE_URL
ENV TONALLI_AUTH_SESSION_SECRET=$TONALLI_AUTH_SESSION_SECRET
ENV TONALLI_AUTH_DEV_BYPASS=$TONALLI_AUTH_DEV_BYPASS
ENV TONALLI_REQUIRE_AUTH=$TONALLI_REQUIRE_AUTH
ENV ALLOWED_DOMAINS=$ALLOWED_DOMAINS
ENV ALLOWED_ORIGINS=$ALLOWED_ORIGINS
ENV NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=$NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
ENV NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR=$NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR

RUN pnpm db:generate
RUN pnpm --filter @xolosarmy/web build

FROM base AS runner

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=builder /app /app

EXPOSE 3000

CMD ["pnpm", "--filter", "@xolosarmy/web", "exec", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
