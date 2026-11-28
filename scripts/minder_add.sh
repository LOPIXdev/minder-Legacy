#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SEND_SCRIPT="$SCRIPT_DIR/minder_send.sh"
WORKSPACE_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="$WORKSPACE_DIR/logs"
CRON_OUT="$LOG_DIR/minder_cron.out"
ADD_LOG="$LOG_DIR/minder_add.log"
BACKUP_DIR="$WORKSPACE_DIR/backups"

BEGIN_MARKER="# BEGIN MINDER DETERMINISTIC"
END_MARKER="# END MINDER DETERMINISTIC"

mode=""
time_value=""
date_value=""
message=""
day_value=""
in_minutes=""
in_hours=""
dry_run=0

log() {
  mkdir -p "$LOG_DIR"
  printf "%s %s\n" "$(date '+%Y-%m-%d %H:%M:%S %z')" "$*" >> "$ADD_LOG"
}

fail() {
  echo "ERROR: $*" >&2
  log "error $*"
  exit 1
}

usage() {
  cat <<USAGE
Usage:
  minder_add.sh --daily --time HH:MM --message "Message"
  minder_add.sh --once --date YYYY-MM-DD --time HH:MM --message "Message"
  minder_add.sh --weekly --day MON --time HH:MM --message "Message"
  minder_add.sh --in-minutes N --message "Message"
  minder_add.sh --in-hours N --message "Message"

Options:
  --dry-run    Print the cron line without changing crontab
USAGE
}

set_mode() {
  local new_mode="$1"
  if [ -n "$mode" ] && [ "$mode" != "$new_mode" ]; then
    fail "multiple modes specified: $mode and $new_mode"
  fi
  mode="$new_mode"
}

is_int() {
  [[ "${1:-}" =~ ^[0-9]+$ ]]
}

validate_time() {
  local t="$1"
  [[ "$t" =~ ^([0-9]{1,2}):([0-9]{2})$ ]] || fail "time must be HH:MM"
  local h="${BASH_REMATCH[1]}"
  local m="${BASH_REMATCH[2]}"
  (( h >= 0 && h <= 23 )) || fail "hour must be 0-23"
  (( m >= 0 && m <= 59 )) || fail "minute must be 0-59"
}

validate_date() {
  local d="$1"
  [[ "$d" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail "date must be YYYY-MM-DD"
  local normalized
  normalized="$(date -d "$d" '+%Y-%m-%d' 2>/dev/null || true)"
  [ "$normalized" = "$d" ] || fail "invalid date: $d"
}

quote_shell() {
  local s="$1"
  local i ch
  printf "'"
  for ((i=0; i<${#s}; i++)); do
    ch="${s:i:1}"
    if [[ "$ch" == "'" ]]; then
      printf "'\\''"
    else
      printf "%s" "$ch"
    fi
  done
  printf "'"
}

encode_msg64() {
  printf "%s" "$1" | base64 | tr -d '\n'
}

generate_id() {
  local ts rand
  ts="$(date '+%Y%m%d-%H%M%S')"
  rand="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  echo "minder-$ts-$rand"
}

backup_crontab() {
  mkdir -p "$BACKUP_DIR"
  local backup="$BACKUP_DIR/minder-crontab-before-$(date '+%Y%m%d-%H%M%S').txt"
  crontab -l > "$backup" 2>/dev/null || true
  echo "$backup"
}

weekday_to_cron() {
  local input="$1"
  local upper item out=""
  upper="$(printf "%s" "$input" | tr '[:lower:]' '[:upper:]')"
  IFS=',' read -ra parts <<< "$upper"
  for item in "${parts[@]}"; do
    item="$(printf "%s" "$item" | tr -d ' ')"
    case "$item" in
      SUN|SUNDAY|0|7) val="0" ;;
      MON|MONDAY|1) val="1" ;;
      TUE|TUESDAY|2) val="2" ;;
      WED|WEDNESDAY|3) val="3" ;;
      THU|THURSDAY|4) val="4" ;;
      FRI|FRIDAY|5) val="5" ;;
      SAT|SATURDAY|6) val="6" ;;
      *) fail "invalid weekly day: $item" ;;
    esac
    if [ -z "$out" ]; then out="$val"; else out="$out,$val"; fi
  done
  echo "$out"
}

build_send_cmd() {
  local msg="$1"
  printf "%s %s >> %s 2>&1" \
    "$SEND_SCRIPT" \
    "$(quote_shell "$msg")" \
    "$CRON_OUT"
}

add_line_to_crontab() {
  local line="$1"

  if [ "$dry_run" -eq 1 ]; then
    echo "DRY_RUN cron_line:"
    echo "$line"
    return 0
  fi

  local backup tmp current inserted current_line
  backup="$(backup_crontab)"
  tmp="$(mktemp)"
  current="$(crontab -l 2>/dev/null || true)"
  inserted=0

  if printf "%s\n" "$current" | grep -qF "$BEGIN_MARKER"; then
    while IFS= read -r current_line; do
      if [ "$current_line" = "$END_MARKER" ] && [ "$inserted" -eq 0 ]; then
        printf "%s\n" "$line" >> "$tmp"
        inserted=1
      fi
      printf "%s\n" "$current_line" >> "$tmp"
    done <<CRONTAB_CURRENT
$current
CRONTAB_CURRENT
  else
    {
      printf "%s\n" "$current"
      printf "\n%s\n" "$BEGIN_MARKER"
      printf "# MINDER deterministic reminders. No LLM, no agentTurn.\n"
      printf "# Timezone expectation: Europe/Istanbul / server local time.\n\n"
      printf "%s\n" "$line"
      printf "\n%s\n" "$END_MARKER"
    } > "$tmp"
  fi

  crontab "$tmp"
  rm -f "$tmp"

  echo "Reminder added."
  echo "Crontab backup: $backup"
  log "added id=$id kind=$kind backup=$backup"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --daily)
      set_mode "daily"
      shift
      ;;
    --once)
      set_mode "once"
      shift
      ;;
    --weekly)
      set_mode "weekly"
      shift
      ;;
    --in-minutes)
      set_mode "in_minutes"
      shift
      [ "$#" -gt 0 ] || fail "--in-minutes requires a value"
      in_minutes="$1"
      shift
      ;;
    --in-hours)
      set_mode "in_hours"
      shift
      [ "$#" -gt 0 ] || fail "--in-hours requires a value"
      in_hours="$1"
      shift
      ;;
    --time)
      shift
      [ "$#" -gt 0 ] || fail "--time requires a value"
      time_value="$1"
      shift
      ;;
    --date)
      shift
      [ "$#" -gt 0 ] || fail "--date requires a value"
      date_value="$1"
      shift
      ;;
    --day|--days)
      shift
      [ "$#" -gt 0 ] || fail "--day requires a value"
      day_value="$1"
      shift
      ;;
    --message)
      shift
      [ "$#" -gt 0 ] || fail "--message requires a value"
      message="$1"
      shift
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "unknown argument: $1"
      ;;
  esac
done

[ -n "$mode" ] || fail "no mode specified"
[ -n "$message" ] || fail "message is required"
[[ "$message" != *$'\n'* ]] || fail "message cannot contain newline"
[ "${#message}" -le 300 ] || fail "message too long; max 300 characters"
[ -x "$SEND_SCRIPT" ] || fail "send script not executable: $SEND_SCRIPT"

cron_spec=""
kind=""
spec=""
target_date=""
target_time=""

case "$mode" in
  daily)
    [ -n "$time_value" ] || fail "--daily requires --time HH:MM"
    validate_time "$time_value"
    hour="${time_value%%:*}"
    minute="${time_value##*:}"
    hour="$((10#$hour))"
    minute="$((10#$minute))"
    cron_spec="$minute $hour * * *"
    kind="daily"
    spec="$(printf "%02d:%02d" "$hour" "$minute")"
    ;;

  once)
    [ -n "$date_value" ] || fail "--once requires --date YYYY-MM-DD"
    [ -n "$time_value" ] || fail "--once requires --time HH:MM"
    validate_date "$date_value"
    validate_time "$time_value"
    year="${date_value%%-*}"
    month_day="${date_value#*-}"
    month="${month_day%%-*}"
    day="${month_day##*-}"
    hour="${time_value%%:*}"
    minute="${time_value##*:}"
    month="$((10#$month))"
    day="$((10#$day))"
    hour="$((10#$hour))"
    minute="$((10#$minute))"
    cron_spec="$minute $hour $day $month *"
    kind="once"
    spec="$date_value@$(printf "%02d:%02d" "$hour" "$minute")"
    ;;

  weekly)
    [ -n "$day_value" ] || fail "--weekly requires --day MON"
    [ -n "$time_value" ] || fail "--weekly requires --time HH:MM"
    validate_time "$time_value"
    dow="$(weekday_to_cron "$day_value")"
    hour="${time_value%%:*}"
    minute="${time_value##*:}"
    hour="$((10#$hour))"
    minute="$((10#$minute))"
    cron_spec="$minute $hour * * $dow"
    kind="weekly"
    spec="$day_value@$(printf "%02d:%02d" "$hour" "$minute")"
    ;;

  in_minutes)
    is_int "$in_minutes" || fail "--in-minutes must be a positive integer"
    (( in_minutes >= 1 && in_minutes <= 10080 )) || fail "--in-minutes must be between 1 and 10080"
    target_date="$(date -d "+$in_minutes minutes" '+%Y-%m-%d')"
    target_time="$(date -d "+$in_minutes minutes" '+%H:%M')"
    year="${target_date%%-*}"
    month_day="${target_date#*-}"
    month="${month_day%%-*}"
    day="${month_day##*-}"
    hour="${target_time%%:*}"
    minute="${target_time##*:}"
    month="$((10#$month))"
    day="$((10#$day))"
    hour="$((10#$hour))"
    minute="$((10#$minute))"
    cron_spec="$minute $hour $day $month *"
    kind="once"
    spec="$target_date@$(printf "%02d:%02d" "$hour" "$minute")"
    ;;

  in_hours)
    is_int "$in_hours" || fail "--in-hours must be a positive integer"
    (( in_hours >= 1 && in_hours <= 168 )) || fail "--in-hours must be between 1 and 168"
    minutes_total=$((in_hours * 60))
    target_date="$(date -d "+$minutes_total minutes" '+%Y-%m-%d')"
    target_time="$(date -d "+$minutes_total minutes" '+%H:%M')"
    year="${target_date%%-*}"
    month_day="${target_date#*-}"
    month="${month_day%%-*}"
    day="${month_day##*-}"
    hour="${target_time%%:*}"
    minute="${target_time##*:}"
    month="$((10#$month))"
    day="$((10#$day))"
    hour="$((10#$hour))"
    minute="$((10#$minute))"
    cron_spec="$minute $hour $day $month *"
    kind="once"
    spec="$target_date@$(printf "%02d:%02d" "$hour" "$minute")"
    ;;

  *)
    fail "unsupported mode: $mode"
    ;;
esac

id="$(generate_id)"
msg64="$(encode_msg64 "$message")"
send_cmd="$(build_send_cmd "$message")"

year_check=""
if [ "$kind" = "once" ]; then
  year="${spec%%-*}"
  year_check="test \"\$(date +\\%Y)\" = \"$year\" && "
fi

line="$cron_spec ${year_check}${send_cmd} # MINDER_ID=$id MINDER_KIND=$kind MINDER_SPEC=$spec MINDER_MSG64=$msg64"

add_line_to_crontab "$line"

if [ "$dry_run" -eq 0 ]; then
  echo "$id | $kind $spec | $message"
fi
