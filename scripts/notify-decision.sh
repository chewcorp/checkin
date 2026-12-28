#!/usr/bin/env bash
# Send Russell the Pushover link for one open decision.
# Run logs are public: print the status only, never the response, question or link.
# No retry: a retry after a lost reply could send a second notification.
set -euo pipefail
source "$(dirname "$0")/curl-request.sh"

export DECISION_ID="${1:?decision id is required}"
: "${BASE_URL:?BASE_URL is required}"
: "${EXPORT_BEARER_TOKEN:?EXPORT_BEARER_TOKEN is required}"

body="$(python3 -c 'import json, os; print(json.dumps({"id": os.environ["DECISION_ID"]}))')"
status="$(curl_request "${BASE_URL%/}/api/decisions/notify" "$EXPORT_BEARER_TOKEN" "$body" \
  -o /dev/null -X POST -H "content-type: application/json")"
echo "decision_notify_status=${status}"
[ "$status" = "200" ] || { echo "no notification confirmed; docs/decide-page.md lists what each status means" >&2; exit 1; }
