#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORKSPACE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
LOG_DIR="$WORKSPACE_DIR/logs"
LOG_FILE="$LOG_DIR/minder_send.log"
ALLOW_FROM_FILE="${MINDER_ALLOW_FROM_FILE:-}"
OPENCLAW_BIN="${MINDER_OPENCLAW_BIN:-openclaw}"
ACCOUNT_ID="${MINDER_ACCOUNT:-hatirlatici}"
TITLE="${MINDER_TITLE:-}"
MESSAGE="${MINDER_MESSAGE:-}"
TARGET="${MINDER_TARGET:-}"
DRY_RUN=0

usage() {
  echo "Usage: $0 [--dry-run] [--target TARGET] [--title TITLE] [--message MESSAGE] [MESSAGE]" >&2
}

log_line() {
  mkdir -p "$LOG_DIR"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S %z')" "$1" >> "$LOG_FILE"
}

mask_target() {
  local value="${1:-}"
  local prefix=""
  local suffix="$value"
  if [[ "$value" == *:* ]]; then
    prefix="${value%%:*}:"
    suffix="${value#*:}"
  fi
  if [ "${#suffix}" -le 4 ]; then
    printf '%s****' "$prefix"
    return
  fi
  printf '%s***%s' "$prefix" "${suffix: -4}"
}

resolve_target() {
  if [ -n "$TARGET" ]; then
    return 0
  fi
  if [ ! -f "$ALLOW_FROM_FILE" ]; then
    return 1
  fi
  local raw_target
  raw_target="$(jq -r '.allowFrom[0] // empty' "$ALLOW_FROM_FILE")"
  if [ -z "$raw_target" ] || [ "$raw_target" = "null" ]; then
    return 1
  fi
  if [[ "$raw_target" == telegram:* ]]; then
    TARGET="$raw_target"
  else
    TARGET="telegram:$raw_target"
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --target)
      [ $# -ge 2 ] || { usage; exit 2; }
      TARGET="$2"
      shift 2
      ;;
    --title)
      [ $# -ge 2 ] || { usage; exit 2; }
      TITLE="$2"
      shift 2
      ;;
    --message)
      [ $# -ge 2 ] || { usage; exit 2; }
      MESSAGE="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      if [ -z "$MESSAGE" ]; then
        MESSAGE="$1"
      elif [ -z "$TITLE" ]; then
        TITLE="$1"
      else
        usage
        exit 2
      fi
      shift
      ;;
  esac
done

BODY=""
if [ -n "$TITLE" ] && [ -n "$MESSAGE" ]; then
  BODY="$TITLE - $MESSAGE"
elif [ -n "$MESSAGE" ]; then
  BODY="$MESSAGE"
elif [ -n "$TITLE" ]; then
  BODY="$TITLE"
fi

if [ -z "$BODY" ]; then
  usage
  exit 2
fi

if ! resolve_target; then
  log_line "error target_unavailable"
  echo "MINDER target could not be resolved." >&2
  exit 3
fi

FORMATTED_MESSAGE="⏰ MINDER: $BODY"
MASKED_TARGET="$(mask_target "$TARGET")"

if [ "$DRY_RUN" -eq 1 ]; then
  printf 'dry-run target=%s\n' "$MASKED_TARGET"
  printf 'dry-run message=%s\n' "$FORMATTED_MESSAGE"
  log_line "dry_run target=$MASKED_TARGET message_length=${#FORMATTED_MESSAGE}"
  exit 0
fi

if "$OPENCLAW_BIN" message send \
  --channel telegram \
  --account "$ACCOUNT_ID" \
  --target "$TARGET" \
  --message "$FORMATTED_MESSAGE" >/dev/null; then
  log_line "sent target=$MASKED_TARGET message_length=${#FORMATTED_MESSAGE}"
  exit 0
else
  status=$?
fi
log_line "error send_failed code=$status target=$MASKED_TARGET"
echo "MINDER message delivery failed." >&2
exit 4
