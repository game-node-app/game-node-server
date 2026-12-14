#!/usr/bin/env bash
# Runs SQL from stdin against production telemetry (OpenObserve) and prints one JSON object per row.
#   scripts/telemetry-query.sh <traces|logs> [hours=24] [max rows=100] < query.sql
# Needs a `prod-vps` host in ~/.ssh/config.
# The stream is always "default"; durations are in microseconds. Saved queries: docs/observability.md.
set -euo pipefail
type=${1:?traces or logs}
now=$(date +%s)
jq -Rsc --argjson now "$now" --argjson hours "${2:-24}" --argjson size "${3:-100}" \
    '{query: {sql: ., start_time: (($now - $hours * 3600) * 1000000 | floor), end_time: ($now * 1000000), size: $size}}' |
    ssh prod-vps '
        container=$(docker ps -qf name=^openobserve-)
        address=$(docker port "$container" 5080/tcp | head -n 1)
        env=$(docker inspect "$container" --format "{{range .Config.Env}}{{println .}}{{end}}")
        user=$(sed -n "s/^ZO_ROOT_USER_EMAIL=//p" <<<"$env")
        password=$(sed -n "s/^ZO_ROOT_USER_PASSWORD=//p" <<<"$env")
        # Credentials go through a file descriptor, so they stay out of the process list.
        curl -sS -K <(printf "user = \"%s:%s\"\n" "$user" "$password") -H "content-type: application/json" \
            "http://$address/api/default/_search?type='"$type"'" -d @-' |
    jq -c 'if .hits then .hits[] else error(tostring) end'
