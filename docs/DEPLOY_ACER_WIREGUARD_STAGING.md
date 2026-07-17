# Acer WireGuard staging deployment

This document describes the staging deployment for `tonalli-commerce-relay` without Vercel. The Acer stays private and runs Docker Compose. A public VPS terminates HTTPS and proxies traffic through WireGuard.

## Architecture

```text
Internet
  -> relay-staging.xolosarmy.xyz
  -> VPS public IP
     - Caddy or Nginx
     - TCP 80/443 open
     - UDP WireGuard open
  -> WireGuard tunnel
  -> Acer private host
     - Docker Compose
       - web: Next.js production server
       - postgres: PostgreSQL 16
       - prisma migrate deploy runs before web
```

Recommended tunnel addresses:

| Node | WireGuard IP |
| --- | --- |
| VPS | `10.66.0.1` |
| Acer | `10.66.0.2` |

The VPS reverse proxy should target `http://10.66.0.2:3000`.

## VPS requirements

- Public Linux VPS with static public IP.
- DNS `A` or `AAAA` record for `relay-staging.xolosarmy.xyz` pointing to the VPS.
- Caddy or Nginx installed for HTTPS reverse proxy.
- WireGuard installed and enabled.
- Firewall management with `ufw`, `firewalld`, `nftables`, or cloud security groups.
- A non-root deploy/admin user with SSH key access.

## Acer requirements

- Linux host on a private network.
- Git access to this repository.
- Docker Engine with the Compose plugin.
- WireGuard installed and configured as the private peer.
- Local file `apps/web/.env.staging` created from `apps/web/.env.staging.example`.
- No public inbound exposure required.

## Ports

Open on the VPS:

| Port | Protocol | Purpose |
| --- | --- | --- |
| `22` | TCP | SSH administration |
| `80` | TCP | HTTP challenge and redirect |
| `443` | TCP | HTTPS traffic |
| `51820` | UDP | WireGuard, or your chosen WireGuard port |

Closed on the VPS:

- `3000/tcp`
- `5432/tcp`
- Any Docker daemon ports

Open on the Acer:

- WireGuard tunnel traffic from the VPS.
- LAN SSH only if needed for local administration.
- `3000/tcp` only bound to the Acer WireGuard IP, for example `10.66.0.2:3000`, or to `127.0.0.1` for local-only testing.

Closed on the Acer:

- Public internet access to `3000/tcp`.
- Public internet access to `5432/tcp`.
- Any Docker daemon ports.

## Environment

Create staging env from the example:

```bash
cp apps/web/.env.staging.example apps/web/.env.staging
chmod 600 apps/web/.env.staging
```

Required application variables:

```dotenv
DATABASE_URL=postgresql://tonalli:<strong-password>@postgres:5432/tonalli_commerce_relay?schema=public
TONALLI_AUTH_SESSION_SECRET=<random-at-least-32-chars>
TONALLI_AUTH_DEV_BYPASS=false
TONALLI_REQUIRE_AUTH=true
TONALLI_AUTH_STORE=prisma
TONALLI_ORDER_STORE=prisma
TONALLI_EVIDENCE_STORE=prisma
TONALLI_DISPUTE_STORE=prisma
TONALLI_REPUTATION_STORE=prisma
TONALLI_RATE_LIMIT_ENABLED=true
ALLOWED_DOMAINS=relay-staging.xolosarmy.xyz
ALLOWED_ORIGINS=https://relay-staging.xolosarmy.xyz
NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=d8772b58056b6812d57c181501dd854c
NEXT_PUBLIC_TONALLI_WALLET_CONNECTOR=walletconnect
```

Required Docker Compose variables:

```dotenv
POSTGRES_DB=tonalli_commerce_relay
POSTGRES_USER=tonalli
POSTGRES_PASSWORD=<strong-password>
WEB_BIND_IP=10.66.0.2
```

`DATABASE_URL` must use the same PostgreSQL username, password, and database as the `POSTGRES_*` variables. Use the Docker service hostname `postgres`, not `localhost`, inside Compose.

Never commit `apps/web/.env.staging` or real secrets.

## WireGuard

Use `deploy/wireguard/README.md` for example peer shapes.

Key points:

- VPS peer is public and listens on UDP WireGuard.
- Acer peer is private and uses `PersistentKeepalive = 25`.
- VPS `AllowedIPs` for the Acer peer should be the Acer tunnel IP only, for example `10.66.0.2/32`.
- Acer `AllowedIPs` for the VPS peer should be the VPS tunnel IP only, for example `10.66.0.1/32`.
- Do not route public traffic directly to the Acer.

## Reverse proxy

Caddy example:

```caddy
relay-staging.xolosarmy.xyz {
	reverse_proxy 10.66.0.2:3000
}
```

The same example is stored at `deploy/Caddyfile.vps.example`.

## Deploy commands on Acer

From the repo root:

```bash
cp apps/web/.env.staging.example apps/web/.env.staging
$EDITOR apps/web/.env.staging
chmod 600 apps/web/.env.staging
./scripts/deploy-acer-staging.sh
```

The deploy script performs:

1. `git pull --ff-only`
2. environment validation
3. `docker compose -f docker-compose.staging.yml build`
4. `docker compose -f docker-compose.staging.yml up -d postgres`
5. `prisma migrate deploy`
6. `docker compose -f docker-compose.staging.yml up -d web`
7. local `/api/healthz` smoke test

If `WEB_BIND_IP=10.66.0.2`, set the smoke-test URL explicitly when running from the Acer:

```bash
HEALTH_URL=http://10.66.0.2:3000/api/healthz ./scripts/deploy-acer-staging.sh
```

## Manual operations

Build:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml build
```

Start database:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml up -d postgres
```

Run migrations:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml run --rm web pnpm --filter @xolosarmy/db prisma migrate deploy
```

Start web:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml up -d web
```

Check health:

```bash
curl -fsS http://127.0.0.1:3000/api/healthz
```

## Security checklist

- DNS for `relay-staging.xolosarmy.xyz` points only to the VPS.
- VPS firewall allows only `22/tcp`, `80/tcp`, `443/tcp`, and WireGuard UDP.
- VPS does not expose `3000/tcp` or `5432/tcp`.
- Acer firewall allows inbound `3000/tcp` only from the WireGuard interface or VPS tunnel IP.
- Acer does not expose PostgreSQL outside Docker networking.
- `TONALLI_AUTH_DEV_BYPASS=false`.
- `TONALLI_REQUIRE_AUTH=true`.
- `TONALLI_AUTH_SESSION_SECRET` is random and at least 32 characters.
- `POSTGRES_PASSWORD` is unique for staging and not reused elsewhere.
- `apps/web/.env.staging` exists only on the Acer and is not committed.
- Docker daemon is not exposed over TCP.
- WireGuard private keys are readable only by root.
- Caddy or Nginx HTTPS certificate renewal is active.

## Rollback

Rollback application code:

```bash
git log --oneline -n 10
git checkout <known-good-commit>
./scripts/deploy-acer-staging.sh
```

Rollback only the web container to the previous locally available image if you tagged it before deploying:

```bash
docker image ls tonalli-commerce-relay-web
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml up -d web
```

Database migrations are forward-only by default. Before applying risky migrations, take a database backup:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml exec postgres pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" > staging-backup.sql
```

Restore from backup only during a planned maintenance window:

```bash
docker compose --env-file apps/web/.env.staging -f docker-compose.staging.yml exec -T postgres psql -U "$POSTGRES_USER" "$POSTGRES_DB" < staging-backup.sql
```
