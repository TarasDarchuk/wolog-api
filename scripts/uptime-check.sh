#!/usr/bin/env bash
# External uptime check for the Wolog API, run by .github/workflows/uptime.yml
# every 5 minutes — outside Railway, so it still works when Railway is down
# (Dec 2026: an unpaid Railway invoice stopped every service for 4 days and
# nobody noticed until a user wrote on Reddit).
#
# Telegram messages go to the same chat as AlertingLogger:
#   🔴 on the first failed check, a reminder every REMIND_EVERY_S while down,
#   ✅ when it is back, and a weekly 🟢 heartbeat so a silent monitor
#   (e.g. GitHub disabled the schedule) does not look like "all good".
#
# State lives in $STATE_FILE (kept between runs by actions/cache):
#   status=up|down  down_since=<epoch>  last_alert=<epoch>  last_heartbeat=<epoch>
#   failure=<text>
#
# Env: TELEGRAM_ALERT_BOT_TOKEN, TELEGRAM_ALERT_CHAT_ID (without them it only
# prints), STATE_FILE (default .uptime/state), TEST_ALERT=true sends a test
# message, RUN_URL is linked in alerts.
set -uo pipefail

STATE_FILE="${STATE_FILE:-.uptime/state}"
REMIND_EVERY_S=$((2 * 3600))
HEARTBEAT_EVERY_S=$((7 * 24 * 3600))
ATTEMPTS=3
RETRY_DELAY_S=20

# name | url | expected HTTP code | text the body must contain
CHECKS=(
  "API health (DB)|https://api.wolog.app/api/v1/health|200|\"status\":\"ok\""
  "MCP metadata|https://api.wolog.app/.well-known/oauth-protected-resource/mcp|200|\"resource\""
  "Web app|https://wolog.app|200|"
)

now=$(date +%s)

status=up down_since=0 last_alert=0 last_heartbeat=0 failure=""
if [[ -f "$STATE_FILE" ]]; then
  # shellcheck disable=SC1090
  source "$STATE_FILE"
fi

send() {
  echo "Telegram: $1"
  if [[ -z "${TELEGRAM_ALERT_BOT_TOKEN:-}" || -z "${TELEGRAM_ALERT_CHAT_ID:-}" ]]; then
    echo "::warning::TELEGRAM_ALERT_BOT_TOKEN / TELEGRAM_ALERT_CHAT_ID not set, alert not sent"
    return
  fi
  local code
  code=$(curl -sS -o /dev/null -w '%{http_code}' -m 15 \
    "https://api.telegram.org/bot${TELEGRAM_ALERT_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${TELEGRAM_ALERT_CHAT_ID}" \
    --data-urlencode "text=$1" \
    --data-urlencode "disable_web_page_preview=true")
  [[ "$code" == 200 ]] || echo "::warning::Telegram sendMessage failed: HTTP $code"
}

duration() {
  local s=$1
  if ((s < 3600)); then echo "$((s / 60)) min"
  elif ((s < 86400)); then echo "$((s / 3600)) h $((s % 3600 / 60)) min"
  else echo "$((s / 86400)) d $((s % 86400 / 3600)) h"; fi
}

# Returns 0 if the check passes; prints the reason otherwise.
check_once() {
  local url=$1 want_code=$2 want_text=$3 body code
  body=$(mktemp)
  code=$(curl -sS -L -o "$body" -w '%{http_code}' -m 20 "$url" 2>&1) || {
    echo "no response: ${code##*curl: }"; rm -f "$body"; return 1; }
  if [[ "$code" != "$want_code" ]]; then
    echo "HTTP $code: $(head -c 200 "$body" | tr '\n' ' ')"; rm -f "$body"; return 1
  fi
  if [[ -n "$want_text" ]] && ! grep -qF "$want_text" "$body"; then
    echo "HTTP $code but body lacks $want_text: $(head -c 200 "$body" | tr '\n' ' ')"
    rm -f "$body"; return 1
  fi
  rm -f "$body"
}

failures=()
for entry in "${CHECKS[@]}"; do
  IFS='|' read -r name url want_code want_text <<<"$entry"
  reason=""
  for ((i = 1; i <= ATTEMPTS; i++)); do
    if reason=$(check_once "$url" "$want_code" "$want_text"); then reason=""; break; fi
    echo "$name attempt $i/$ATTEMPTS failed: $reason"
    ((i < ATTEMPTS)) && sleep "$RETRY_DELAY_S"
  done
  if [[ -n "$reason" ]]; then
    failures+=("• $name — $reason")
  else
    echo "$name OK"
  fi
done

run_link="${RUN_URL:+

$RUN_URL}"
hint="Check Railway first: billing (unpaid invoice stops every service), then the deploy logs."

if [[ "${TEST_ALERT:-false}" == "true" ]]; then
  send "🧪 Wolog uptime monitor test — alerts reach this chat. Current state: ${status}${run_link}"
fi

if ((${#failures[@]})); then
  text=$(printf '%s\n' "${failures[@]}")
  if [[ "$status" != down ]]; then
    send "🔴 Wolog is DOWN
${text}

${hint}${run_link}"
    status=down down_since=$now last_alert=$now
  elif ((now - last_alert >= REMIND_EVERY_S)); then
    send "🔴 Wolog still DOWN for $(duration $((now - down_since)))
${text}${run_link}"
    last_alert=$now
  fi
  failure=$text
  exit_code=1
else
  if [[ "$status" == down ]]; then
    send "✅ Wolog is back UP after $(duration $((now - down_since)))"
  fi
  status=up down_since=0 failure=""
  exit_code=0
fi

if ((last_heartbeat == 0)); then
  last_heartbeat=$now # first run: start counting, no message
elif ((now - last_heartbeat >= HEARTBEAT_EVERY_S)); then
  send "🟢 Wolog uptime monitor is running (weekly check-in). Current state: ${status}"
  last_heartbeat=$now
fi

mkdir -p "$(dirname "$STATE_FILE")"
{
  echo "status=$status"
  echo "down_since=$down_since"
  echo "last_alert=$last_alert"
  echo "last_heartbeat=$last_heartbeat"
  printf 'failure=%q\n' "$failure"
} >"$STATE_FILE"

# The job itself stays green: a red run would email on every 5-minute failure.
# The exit code only matters when run locally.
[[ "${GITHUB_ACTIONS:-}" == true ]] && exit 0
exit "$exit_code"
