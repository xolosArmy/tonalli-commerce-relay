#!/usr/bin/env bash
set -Eeuo pipefail

COMPOSE_FILE="docker-compose.staging.yml"
ENV_FILE="apps/web/.env.staging"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/healthz}"

required_env=(
  DATABASE_URL
  TONALLI_AUTH_SESSION_SECRET
  TONALLI_AUTH_DEV_BYPASS
  TONALLI_REQUIRE_AUTH
  TONALLI_AUTH_STORE
  TONALLI_ORDER_STORE
  TONALLI_EVIDENCE_STORE
  TONALLI_DISPUTE_STORE
  TONALLI_REPUTATION_STORE
  TONALLI_RATE_LIMIT_ENABLED
  ALLOWED_DOMAINS
  ALLOWED_ORIGINS
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
  NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR
  POSTGRES_DB
  POSTGRES_USER
  POSTGRES_PASSWORD
)

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing $ENV_FILE. Copy apps/web/.env.staging.example and fill staging values." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

for name in "${required_env[@]}"; do
  value="${!name:-}"
  if [ -z "$value" ]; then
    echo "Missing required env: $name" >&2
    exit 1
  fi
done

if [ "${TONALLI_AUTH_DEV_BYPASS}" = "true" ]; then
  echo "TONALLI_AUTH_DEV_BYPASS must be false for staging." >&2
  exit 1
fi

if [ "${TONALLI_REQUIRE_AUTH}" != "true" ]; then
  echo "TONALLI_REQUIRE_AUTH must be true for staging." >&2
  exit 1
fi

git pull --ff-only

docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" build
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d postgres
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" run --rm web pnpm --filter @xolosarmy/db prisma migrate deploy
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d web

for attempt in $(seq 1 30); do
  if curl -fsS "$HEALTH_URL" >/dev/null; then
    echo "Staging health check passed: $HEALTH_URL"
    exit 0
  fi

  echo "Waiting for web health check ($attempt/30)..."
  sleep 2
done

echo "Health check failed: $HEALTH_URL" >&2
docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" logs --tail=120 web >&2
exit 1
