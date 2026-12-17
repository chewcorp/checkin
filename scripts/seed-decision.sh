#!/usr/bin/env bash
# Enqueue the CCP-586 seed decision. The id is a plain label, not a
# credential, so it lives in scripts/decision-seed-id; DECISION_SEED_ID
# overrides it.
# 201 = seeded, 409 = already there (answered or not); both are fine.
set -euo pipefail
source "$(dirname "$0")/curl-request.sh"

export DECISION_SEED_ID="${DECISION_SEED_ID:-$(cat "$(dirname "$0")/decision-seed-id")}"
: "${DECISION_SEED_ID:?scripts/decision-seed-id is missing or empty}"
: "${BASE_URL:?BASE_URL is required}"
: "${EXPORT_BEARER_TOKEN:?EXPORT_BEARER_TOKEN is required}"

body="$(python3 -c 'import json, os; print(json.dumps({
  "id": os.environ["DECISION_SEED_ID"],
  "prompt": "Inbox note: file it, or leave it in the inbox?",
  "options": ["file", "leave"],
  "blocks": "inbox",
}))')"

status="$(curl_request "${BASE_URL%/}/api/decisions" "$EXPORT_BEARER_TOKEN" "$body" \
  --retry 5 --retry-delay 3 -o /dev/null -X POST -H "content-type: application/json")"
echo "decision_seed_status=${status}"
case "$status" in
  201|409) ;;
  *) echo "seeding failed" >&2; exit 1 ;;
esac
