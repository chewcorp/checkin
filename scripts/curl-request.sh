# Sourced by the smoke and decision scripts. Keep the URL, bearer and
# optional JSON body on curl's stdin. Only non-sensitive flags go in "$@".
curl_request() {
  (( $# >= 3 )) || { echo "curl_request: url, bearer and body required" >&2; return 2; }
  local url="$1" bearer="$2" body="$3" value
  shift 3

  # Each quoted curl config value must stay on one line.
  for value in "$url" "$bearer" "$body"; do
    if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
      echo "invalid newline in curl request" >&2
      return 1
    fi
  done

  {
    curl_config_line url "$url"
    if [[ -n "$bearer" ]]; then
      curl_config_line header "Authorization: Bearer $bearer"
    fi
    if [[ -n "$body" ]]; then
      curl_config_line data "$body"
    fi
  } | curl -sS --config - -w '%{http_code}' "$@"
}

curl_config_line() {
  local value="$2"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s = "%s"\n' "$1" "$value"
}
