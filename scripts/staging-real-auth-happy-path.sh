#!/usr/bin/env bash
set -Eeuo pipefail

BASE_URL="${BASE_URL:-https://relay-staging.xolosarmy.xyz}"
BASE_URL="${BASE_URL%/}"
ORIGIN="${ORIGIN:-$BASE_URL}"
BUYER_COOKIE_HEADER_FILE="${BUYER_COOKIE_HEADER_FILE:-}"
INTERMEDIARY_COOKIE_HEADER_FILE="${INTERMEDIARY_COOKIE_HEADER_FILE:-}"
BUYER_PUBLIC_KEY="${BUYER_PUBLIC_KEY:-}"
INTERMEDIARY_PUBLIC_KEY="${INTERMEDIARY_PUBLIC_KEY:-}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: $1 is required." >&2
    exit 1
  fi
}

require_cookie_header_file() {
  local label="$1"
  local path="$2"

  if [[ -z "$path" || ! -r "$path" ]]; then
    echo "Error: ${label} must point to a readable cookie header file." >&2
    exit 1
  fi

  if ! grep -Eq '^Cookie:[[:space:]]*tonalli_session=' "$path"; then
    echo "Error: ${label} must contain a Cookie: tonalli_session=... header." >&2
    exit 1
  fi
}

print_step() {
  printf '\n== %s ==\n' "$1"
}

assert_jq() {
  local response="$1"
  local filter="$2"
  local message="$3"

  if ! jq -e "$filter" >/dev/null <<<"$response"; then
    echo "Error: ${message}" >&2
    jq . <<<"$response" >&2
    exit 1
  fi
}

get_json() {
  local cookie_header_file="$1"
  local path="$2"

  curl --fail-with-body --silent --show-error \
    --header "@${cookie_header_file}" \
    "${BASE_URL}${path}"
}

get_public_json() {
  local path="$1"

  curl --fail-with-body --silent --show-error "${BASE_URL}${path}"
}

post_json() {
  local cookie_header_file="$1"
  local path="$2"
  local payload="$3"

  curl --fail-with-body --silent --show-error \
    --header "@${cookie_header_file}" \
    --header "Content-Type: application/json" \
    --header "Origin: ${ORIGIN}" \
    --request POST \
    --data "$payload" \
    "${BASE_URL}${path}"
}

post_public_json() {
  local path="$1"
  local payload="$2"

  curl --fail-with-body --silent --show-error \
    --header "Content-Type: application/json" \
    --header "Origin: ${ORIGIN}" \
    --request POST \
    --data "$payload" \
    "${BASE_URL}${path}"
}

expect_forbidden() {
  local cookie_header_file="$1"
  local path="$2"
  local payload="$3"
  local label="$4"
  local response_file
  local status

  response_file="$(mktemp "${TMPDIR:-/tmp}/tonalli-real-auth-forbidden.XXXXXX")"
  status="$(
    curl --silent --show-error \
      --header "@${cookie_header_file}" \
      --header "Content-Type: application/json" \
      --header "Origin: ${ORIGIN}" \
      --request POST \
      --data "$payload" \
      --output "$response_file" \
      --write-out '%{http_code}' \
      "${BASE_URL}${path}"
  )"

  if [[ "$status" != "403" ]]; then
    echo "Error: ${label}; expected HTTP 403, got ${status}." >&2
    jq . <"$response_file" >&2 || true
    rm -f "$response_file"
    exit 1
  fi

  rm -f "$response_file"
}

require_command curl
require_command jq
require_command grep
require_cookie_header_file BUYER_COOKIE_HEADER_FILE "$BUYER_COOKIE_HEADER_FILE"
require_cookie_header_file INTERMEDIARY_COOKIE_HEADER_FILE "$INTERMEDIARY_COOKIE_HEADER_FILE"

print_step "Verify staging health"
health_response="$(get_public_json "/api/healthz")"
assert_jq "$health_response" '.ok == true and .db == "ok"' "staging health or database is not ready"

print_step "Resolve buyer from the real TonalliAuth session"
buyer_session="$(get_json "$BUYER_COOKIE_HEADER_FILE" "/api/auth/session")"
assert_jq "$buyer_session" '.authenticated == true and .commerceReady == true and (.userId | type == "string" and length > 0) and (.address | type == "string" and length > 0)' "buyer session is not authenticated and commerce-ready"
buyer_user_id="$(jq -r '.userId' <<<"$buyer_session")"
buyer_address="$(jq -r '.address' <<<"$buyer_session")"
buyer_alias="$(jq -r '.alias // empty' <<<"$buyer_session")"

print_step "Resolve intermediary from the real TonalliAuth session"
intermediary_session="$(get_json "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/auth/session")"
assert_jq "$intermediary_session" '.authenticated == true and .commerceReady == true and (.userId | type == "string" and length > 0) and (.address | type == "string" and length > 0)' "intermediary session is not authenticated and commerce-ready"
intermediary_user_id="$(jq -r '.userId' <<<"$intermediary_session")"
intermediary_address="$(jq -r '.address' <<<"$intermediary_session")"
intermediary_alias="$(jq -r '.alias // empty' <<<"$intermediary_session")"

if [[ "$buyer_user_id" == "$intermediary_user_id" || "$buyer_address" == "$intermediary_address" ]]; then
  echo "Error: buyer and intermediary must be distinct authenticated identities." >&2
  exit 1
fi

print_step "Create quote"
quote_response="$(post_public_json "/api/quote" '{
  "amount": 100,
  "currency": "MXN",
  "intermediaryFeePercent": 5,
  "platformFeePercent": 1,
  "networkFeeReserveXec": 100
}')"
assert_jq "$quote_response" '.quote.totalFiat and .quote.totalXec' "quote was not created"
quote_json="$(jq -c '.quote' <<<"$quote_response")"

print_step "Buyer creates order"
order_payload="$(jq -n \
  --arg buyerUserId "$buyer_user_id" \
  --arg buyerAddress "$buyer_address" \
  --arg buyerAlias "$buyer_alias" \
  --argjson quote "$quote_json" \
  '({
    buyerUserId: $buyerUserId,
    buyerAddress: $buyerAddress,
    product: {
      provider: "other",
      productUrl: "https://example.invalid/staging-real-auth-product",
      title: "Staging real-auth happy path",
      quantity: 1
    },
    quote: $quote
  } + if $buyerAlias == "" then {} else {buyerAlias: $buyerAlias} end)'
)"
order_response="$(post_json "$BUYER_COOKIE_HEADER_FILE" "/api/orders" "$order_payload")"
assert_jq "$order_response" '.order.status == "WAITING_DEPOSIT"' "order was not created"
order_id="$(jq -r '.order.id' <<<"$order_response")"

buyer_participant="$(jq -n \
  --arg userId "$buyer_user_id" \
  --arg address "$buyer_address" \
  --arg publicKey "$BUYER_PUBLIC_KEY" \
  '{userId: $userId, address: $address} + if $publicKey == "" then {} else {publicKey: $publicKey} end'
)"
fund_payload="$(jq -n \
  --argjson buyer "$buyer_participant" \
  '{buyer: $buyer, simulatedDepositTxid: "staging-real-auth-simulated-deposit"}'
)"

print_step "Prove intermediary cannot fund buyer order"
expect_forbidden "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/fund" "$fund_payload" "intermediary was allowed to fund the buyer order"

print_step "Buyer funds order (simulated escrow)"
fund_response="$(post_json "$BUYER_COOKIE_HEADER_FILE" "/api/orders/${order_id}/fund" "$fund_payload")"
assert_jq "$fund_response" '.order.status == "FUNDED"' "order was not funded"

accept_payload="$(jq -n \
  --arg userId "$intermediary_user_id" \
  --arg address "$intermediary_address" \
  --arg alias "$intermediary_alias" \
  --arg updatedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{
    intermediary: ({userId: $userId, address: $address} + if $alias == "" then {} else {alias: $alias} end),
    reputationProfile: ({
      userId: $userId,
      address: $address,
      level: "new",
      score: 0,
      completedOrders: 0,
      completedEligibleOrders: 0,
      totalVolumeXec: 0,
      totalVolumeFiatMxn: 0,
      openDisputes: 0,
      wonDisputes: 0,
      lostDisputes: 0,
      limits: {maxOrderFiatMxn: 300, maxDailyFiatMxn: 500},
      isFrozen: false,
      updatedAt: $updatedAt
    } + if $alias == "" then {} else {alias: $alias} end),
    currentDailyVolumeFiatMxn: 0
  }'
)"

print_step "Prove buyer cannot accept as intermediary"
expect_forbidden "$BUYER_COOKIE_HEADER_FILE" "/api/orders/${order_id}/accept" "$accept_payload" "buyer was allowed to accept as intermediary"

print_step "Intermediary accepts order"
accept_response="$(post_json "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/accept" "$accept_payload")"
assert_jq "$accept_response" '.order.status == "ACCEPTED"' "order was not accepted"

print_step "Intermediary records purchase"
purchase_payload="$(jq -n \
  --arg intermediaryUserId "$intermediary_user_id" \
  '{
    intermediaryUserId: $intermediaryUserId,
    evidence: {type: "receipt", hash: "staging-real-auth-receipt"},
    externalOrderId: "STAGING-REAL-AUTH",
    purchasedAt: (now | todateiso8601)
  }'
)"
purchase_response="$(post_json "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/purchase" "$purchase_payload")"
assert_jq "$purchase_response" '.order.status == "PURCHASED"' "order was not marked purchased"

print_step "Intermediary records shipment"
ship_payload="$(jq -n \
  --arg intermediaryUserId "$intermediary_user_id" \
  '{
    intermediaryUserId: $intermediaryUserId,
    tracking: {carrier: "STAGING_SIMULATED", trackingNumber: "STAGING-REAL-AUTH"},
    shippedAt: (now | todateiso8601)
  }'
)"
ship_response="$(post_json "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/ship" "$ship_payload")"
assert_jq "$ship_response" '.order.status == "SHIPPED"' "order was not marked shipped"

print_step "Intermediary requests release"
release_request_payload="$(jq -n \
  --arg intermediaryUserId "$intermediary_user_id" \
  '{
    intermediaryUserId: $intermediaryUserId,
    message: "Staging real-auth release request",
    requestedAt: (now | todateiso8601)
  }'
)"
release_request_response="$(post_json "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/release-request" "$release_request_payload")"
assert_jq "$release_request_response" '.order.status == "RELEASE_PENDING"' "release was not requested"

intermediary_participant="$(jq -n \
  --arg userId "$intermediary_user_id" \
  --arg address "$intermediary_address" \
  --arg publicKey "$INTERMEDIARY_PUBLIC_KEY" \
  '{userId: $userId, address: $address} + if $publicKey == "" then {} else {publicKey: $publicKey} end'
)"
release_payload="$(jq -n \
  --arg buyerUserId "$buyer_user_id" \
  --argjson buyer "$buyer_participant" \
  --argjson intermediary "$intermediary_participant" \
  '{
    buyerUserId: $buyerUserId,
    buyer: $buyer,
    intermediary: $intermediary,
    simulatedReleaseTxid: "staging-real-auth-simulated-release",
    networkFeeXec: 10
  }'
)"

print_step "Prove intermediary cannot release buyer escrow"
expect_forbidden "$INTERMEDIARY_COOKIE_HEADER_FILE" "/api/orders/${order_id}/release" "$release_payload" "intermediary was allowed to release buyer escrow"

print_step "Buyer releases order (simulated escrow)"
release_response="$(post_json "$BUYER_COOKIE_HEADER_FILE" "/api/orders/${order_id}/release" "$release_payload")"
assert_jq "$release_response" '.order.status == "RELEASED"' "order was not released"

print_step "Verify persisted terminal state"
final_order="$(get_json "$BUYER_COOKIE_HEADER_FILE" "/api/orders/${order_id}")"
if ! jq -e --arg orderId "$order_id" \
  '.order.id == $orderId and .order.status == "RELEASED"' \
  >/dev/null <<<"$final_order"; then
  echo "Error: persisted order did not reach RELEASED" >&2
  jq . <<<"$final_order" >&2
  exit 1
fi

printf '\nReal-auth staging happy path reached RELEASED for order %s.\n' "$order_id"
