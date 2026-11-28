#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BEGIN_MARKER="# BEGIN MINDER DETERMINISTIC"
END_MARKER="# END MINDER DETERMINISTIC"
BACKUP_DIR="$(dirname "$SCRIPT_DIR")/backups"

DRY_RUN=0
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN=1
fi

extract_meta() {
  local line="$1"
  local key="$2"
  printf "%s\n" "$line" | grep -oE "${key}=[^[:space:]]+" | head -1 | cut -d= -f2- || true
}

decode_msg() {
  local msg64="$1"
  if [ -z "$msg64" ]; then
    printf "unknown"
    return 0
  fi
  printf "%s" "$msg64" | base64 -d 2>/dev/null || printf "unknown"
}

is_past_once_line() {
  local line="$1"
  local kind spec date_part time_part target_epoch now_epoch

  kind="$(extract_meta "$line" "MINDER_KIND")"
  spec="$(extract_meta "$line" "MINDER_SPEC")"

  [ "$kind" = "once" ] || return 1
  [[ "$spec" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}@[0-9]{2}:[0-9]{2}$ ]] || return 1

  date_part="${spec%@*}"
  time_part="${spec#*@}"

  target_epoch="$(date -d "$date_part $time_part" +%s 2>/dev/null || true)"
  now_epoch="$(date +%s)"

  [ -n "$target_epoch" ] || return 1

  # 60 saniye tolerans: o dakika icinde calismakta olan reminder'a dokunma.
  [ "$target_epoch" -lt $((now_epoch - 60)) ]
}

print_prune_candidate() {
  local line="$1"
  local id kind spec msg64 msg

  id="$(extract_meta "$line" "MINDER_ID")"
  kind="$(extract_meta "$line" "MINDER_KIND")"
  spec="$(extract_meta "$line" "MINDER_SPEC")"
  msg64="$(extract_meta "$line" "MINDER_MSG64")"
  msg="$(decode_msg "$msg64")"

  echo "$id | $kind $spec | $msg"
}

crontab_content="$(crontab -l 2>/dev/null || true)"

if ! printf "%s\n" "$crontab_content" | grep -qF "$BEGIN_MARKER"; then
  echo "No MINDER block found."
  exit 0
fi

candidates=""
while IFS= read -r line; do
  if printf "%s\n" "$line" | grep -q "MINDER_ID=" && is_past_once_line "$line"; then
    candidates="${candidates}$(print_prune_candidate "$line")"$'\n'
  fi
done <<< "$crontab_content"

if [ -z "${candidates//$'\n'/}" ]; then
  echo "No past one-time reminders to prune."
  exit 0
fi

echo "Past one-time reminders to prune:"
printf "%s" "$candidates"

if [ "$DRY_RUN" -eq 1 ]; then
  echo
  echo "Dry-run only. No changes made."
  exit 0
fi

mkdir -p "$BACKUP_DIR"
backup="$BACKUP_DIR/minder-crontab-before-prune-$(date +%Y%m%d-%H%M%S).txt"
crontab -l > "$backup" 2>/dev/null || true

tmp="$(mktemp)"
inside=0

while IFS= read -r line; do
  if [ "$line" = "$BEGIN_MARKER" ]; then
    inside=1
    printf "%s\n" "$line" >> "$tmp"
    continue
  fi

  if [ "$line" = "$END_MARKER" ]; then
    inside=0
    printf "%s\n" "$line" >> "$tmp"
    continue
  fi

  if [ "$inside" -eq 1 ] && printf "%s\n" "$line" | grep -q "MINDER_ID=" && is_past_once_line "$line"; then
    continue
  fi

  printf "%s\n" "$line" >> "$tmp"
done <<< "$crontab_content"

crontab "$tmp"
rm -f "$tmp"

echo
echo "Prune completed."
echo "Crontab backup: $backup"
