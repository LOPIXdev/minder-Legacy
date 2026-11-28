#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SEND_SCRIPT="$SCRIPT_DIR/minder_send.sh"

BEGIN_MARKER="# BEGIN MINDER DETERMINISTIC"
END_MARKER="# END MINDER DETERMINISTIC"

SEND_TELEGRAM=0

if [ "${1:-}" = "--telegram" ]; then
  SEND_TELEGRAM=1
fi

decode_msg() {
  local msg64="$1"
  if [ -z "$msg64" ]; then
    printf "unknown"
    return 0
  fi
  printf "%s" "$msg64" | base64 -d 2>/dev/null || printf "unknown"
}

extract_meta() {
  local line="$1"
  local key="$2"
  printf "%s\n" "$line" | grep -oE "${key}=[^[:space:]]+" | head -1 | cut -d= -f2- || true
}

build_list() {
  local crontab_content
  crontab_content="$(crontab -l 2>/dev/null || true)"

  if ! printf "%s\n" "$crontab_content" | grep -qF "$BEGIN_MARKER"; then
    echo "No MINDER reminders found"
    return 0
  fi

  local lines
  lines="$(
    printf "%s\n" "$crontab_content" | awk -v begin="$BEGIN_MARKER" -v end="$END_MARKER" '
      $0 == begin {inside=1; next}
      $0 == end {inside=0}
      inside && $0 !~ /^#/ && $0 ~ /MINDER_ID=/ {print}
    '
  )"

  if [ -z "$lines" ]; then
    echo "No MINDER reminders found"
    return 0
  fi

  while IFS= read -r line; do
    [ -n "$line" ] || continue

    id="$(extract_meta "$line" "MINDER_ID")"
    kind="$(extract_meta "$line" "MINDER_KIND")"
    spec="$(extract_meta "$line" "MINDER_SPEC")"
    msg64="$(extract_meta "$line" "MINDER_MSG64")"
    msg="$(decode_msg "$msg64")"

    [ -n "$id" ] || id="unknown"
    [ -n "$kind" ] || kind="unknown"
    [ -n "$spec" ] || spec="unknown"

    echo "$id | $kind $spec | $msg"
  done <<< "$lines"
}

OUTPUT="$(build_list)"

if [ "$SEND_TELEGRAM" -eq 1 ]; then
  "$SEND_SCRIPT" "Aktif hatirlaticilar:
$OUTPUT"
else
  printf "%s\n" "$OUTPUT"
fi
