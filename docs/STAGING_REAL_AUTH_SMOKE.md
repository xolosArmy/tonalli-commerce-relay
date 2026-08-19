# Staging real-auth commerce smoke

This smoke proves the authenticated commercial state machine against staging:

```text
quote -> order -> fund -> accept -> purchase -> ship -> release-request -> release -> RELEASED
```

Funding and release remain simulated. The smoke does not broadcast, deposit, or
release real XEC.

## Preconditions

- Staging runs with `TONALLI_AUTH_DEV_BYPASS=false`.
- Auth, user, order, evidence, and reputation stores use Prisma.
- The buyer and intermediary each have a `User` row whose `address` matches the
  eCash address authenticated by TonalliAuth.
- The two roles use distinct addresses and distinct internal user IDs.
- `curl`, `jq`, and `grep` are installed on the operator machine.

The smoke never queries PostgreSQL and never invokes `docker exec`. It calls
`GET /api/auth/session` for each cookie and uses the server-resolved `userId`.
The UUID is resolved from the signed address on every commercial request; it is
not stored in the session token. Legacy participant IDs in request bodies are
compatibility assertions only: the routes reject them unless both the ID and
the acting participant address match the server-resolved Tonalli identity.

## Capture two real sessions

Authenticate through `/auth/wallet` with RMZWallet/Tonalli Wallet in two separate
browser profiles: one buyer identity and one intermediary identity. Confirm in
each profile that `GET /api/auth/session` reports:

```json
{
  "authenticated": true,
  "commerceReady": true,
  "userId": "server-resolved-id",
  "address": "ecash:..."
}
```

Create two local files containing only the corresponding request cookie header:

```text
Cookie: tonalli_session=<cookie-value>
```

Protect those files and do not commit them:

```bash
chmod 600 /secure/path/buyer.headers /secure/path/intermediary.headers
```

The script passes these files to `curl` as header files. It does not print or
copy the cookie value into command-line arguments.

## Run

```bash
BUYER_COOKIE_HEADER_FILE=/secure/path/buyer.headers \
INTERMEDIARY_COOKIE_HEADER_FILE=/secure/path/intermediary.headers \
bash scripts/staging-real-auth-happy-path.sh
```

Optional public keys may be supplied for the simulated escrow drafts:

```bash
BUYER_PUBLIC_KEY=... \
INTERMEDIARY_PUBLIC_KEY=... \
BUYER_COOKIE_HEADER_FILE=/secure/path/buyer.headers \
INTERMEDIARY_COOKIE_HEADER_FILE=/secure/path/intermediary.headers \
bash scripts/staging-real-auth-happy-path.sh
```

The script first validates `/api/healthz`, resolves both identities, proves the
wrong role receives HTTP 403 at critical transitions, runs the complete flow,
and re-reads the persisted order. Success is reported only when the persisted
status is `RELEASED`.

## Failure modes

- `authenticated: false`: the cookie is missing, expired, or invalid.
- `commerceReady: false`: TonalliAuth is valid, but no matching internal `User`
  exists for the authenticated address.
- same buyer/intermediary identity: the script stops before creating a quote.
- HTTP 403 for the correct role: compare `/api/auth/session` with the order's
  server-side participant IDs; do not obtain UUIDs with SQL as a workaround.
- HTTP 403 with matching IDs but a different participant address: use the
  address returned by that role's own `/api/auth/session` response.

Delete the local header files when the smoke is complete.
