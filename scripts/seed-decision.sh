#!/usr/bin/env bash
# Enqueue the CCP-586 seed decision. Its id is a secret (DECISION_SEED_ID)
# because this repo is public; without it the step is a no-op.
# 201 = seeded, 409 = already there (answered or not); both are fine.
set -euo pipefail

if [ -z "${DECISION_SEED_ID:-}" ]; then
  echo "decision_seed=skipped (DECISION_SEED_ID not set)"
  exit 0
fi
: "${BASE_URL:?BASE_URL is required}"
: "${EXPORT_BEARER_TOKEN:?EXPORT_BEARER_TOKEN is required}"

body="$(python3 -c 'import json, os; print(json.dumps({
  "id": os.environ["DECISION_SEED_ID"],
  "prompt": "Inbox note: file it, or leave it in the inbox?",
  "options": ["file", "leave"],
  "blocks": "inbox",
}))')"

status="$(curl -sS --retry 5 --retry-delay 3 -o /dev/null -w '%{http_code}' \
  -X POST -H "Authorization: Bearer ${EXPORT_BEARER_TOKEN}" \
  -H "content-type: application/json" --data "$body" \
  "${BASE_URL%/}/api/decisions")"
echo "decision_seed_status=${status}"
case "$status" in
  201|409) ;;
  *) echo "seeding failed" >&2; exit 1 ;;
esac
