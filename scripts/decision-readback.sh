#!/usr/bin/env bash
# CCP-586 done-check: the authenticated readback of one answered decision
# matches its D1 row, and the same read without credentials gets 401.
# Needs BASE_URL, EXPORT_BEARER_TOKEN, and wrangler auth for the remote D1.
set -euo pipefail

id="${1:?decision id is required}"
: "${BASE_URL:?BASE_URL is required}"
: "${EXPORT_BEARER_TOKEN:?EXPORT_BEARER_TOKEN is required}"

url="${BASE_URL%/}/api/decisions/${id}"
api="$(mktemp)"
d1="$(mktemp)"
trap 'rm -f "$api" "$d1"' EXIT

anon_status="$(curl -sS -o /dev/null -w '%{http_code}' "$url")"
echo "unauthenticated_status=${anon_status}"
[ "$anon_status" = "401" ] || { echo "expected 401 without credentials" >&2; exit 1; }

status="$(curl -sS -o "$api" -w '%{http_code}' -H "Authorization: Bearer ${EXPORT_BEARER_TOKEN}" "$url")"
echo "authenticated_status=${status}"
[ "$status" = "200" ] || { echo "expected 200 with credentials" >&2; exit 1; }

npx wrangler d1 execute checkin --remote --env production --json \
  --command "SELECT id, answer, answered_at FROM decision WHERE id = '${id//\'/\'\'}'" >"$d1"

python3 - "$api" "$d1" <<'PY'
import json, sys
api = json.load(open(sys.argv[1]))
rows = json.load(open(sys.argv[2]))[0]["results"]
if len(rows) != 1:
    sys.exit(f"expected one D1 row, got {len(rows)}")
row = rows[0]
# The repo and its run logs are public: report agreement, never the answer itself.
print(f"route_keys={sorted(api)}")
if api != row:
    sys.exit("route and D1 disagree")
if not row["answer"] or not row["answered_at"]:
    sys.exit("decision is not answered yet")
print("readback_matches_d1=yes")
PY
