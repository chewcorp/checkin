#!/usr/bin/env bash
set -euo pipefail
source scripts/curl-request.sh

# A file records calls even when the pipeline runs curl in a subshell.
calls="$(mktemp)"
trap 'rm -f "$calls"' EXIT
curl() {
  echo called >>"$calls"
  cat >/dev/null
}

args=(https://example.invalid dummy-bearer)
for count in 0 1 2; do
  status=0
  message="$(curl_request "${args[@]:0:count}" 2>&1)" || status=$?
  [[ "$status" == 2 && "$message" == "curl_request: url, bearer and body required" && ! -s "$calls" ]] || {
    echo "expected rejection before curl with $count arguments" >&2
    exit 1
  }
done

# An explicitly empty body remains valid.
curl_request "${args[@]}" ""
[[ "$(cat "$calls")" == called ]]
