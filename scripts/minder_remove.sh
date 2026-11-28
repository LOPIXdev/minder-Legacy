#!/bin/bash

# MINDER - Memory and Reminder System for OpenClaw
# Removes reminders from crontab by ID

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="$(dirname "$SCRIPT_DIR")"
LOG_DIR="$BASE_DIR/logs"
BACKUP_DIR="$BASE_DIR/backups"
MINDER_BLOCK_START="# BEGIN MINDER DETERMINISTIC"
MINDER_BLOCK_END="# END MINDER DETERMINISTIC"

# Ensure directories exist
mkdir -p "$LOG_DIR"
mkdir -p "$BACKUP_DIR"

# Logging function
log() {
    local level="$1"
    shift
    local message="$*"
    local timestamp
    timestamp=$(date '+%Y-%m-%d %H:%M:%S')
    echo "[$timestamp] [$level] $message" >> "$LOG_DIR/minder.log"
}

# Generate unique ID for reminder
generate_id() {
    echo "minder_$(date +%s)_$$"
}

# Quote string for shell safety
quote_string() {
    printf '%q' "$1"
}

# Backup current crontab
backup_crontab() {
    local backup_file="$BACKUP_DIR/crontab_$(date +%Y%m%d_%H%M%S).bak"
    crontab -l > "$backup_file" 2>/dev/null || true
    log "INFO" "Backed up crontab to $backup_file"
}

# Check if MINDER block exists in crontab
has_minder_block() {
    local crontab_content
    crontab_content=$(crontab -l 2>/dev/null || true)
    echo "$crontab_content" | grep -qF "$MINDER_BLOCK_START"
}

# Extract MINDER block from crontab
get_minder_block() {
    local crontab_content
    crontab_content=$(crontab -l 2>/dev/null || true)
    sed -n "/$MINDER_BLOCK_START/,/$MINDER_BLOCK_END/p" <<< "$crontab_content"
}

# Remove MINDER block from crontab content
remove_minder_block() {
    local crontab_content="$1"
    sed "/$MINDER_BLOCK_START/,/$MINDER_BLOCK_END/d" <<< "$crontab_content"
}

# Add MINDER block to crontab content
add_minder_block() {
    local crontab_content="$1"
    local minder_entries="$2"
    echo "$crontab_content"
    echo "$MINDER_BLOCK_START"
    echo "$minder_entries"
    echo "$MINDER_BLOCK_END"
}

# Remove reminder by ID
remove_reminder() {
    local reminder_id="$1"
    
    local crontab_content
    crontab_content=$(crontab -l 2>/dev/null || true)
    
    local has_block
    has_block=$(has_minder_block)
    
    if [[ "$has_block" == "false" ]]; then
        log "ERROR" "No MINDER block found in crontab"
        exit 1
    fi
    
    local existing_block
    existing_block=$(get_minder_block)
    
    # Find and remove the entry with the given ID
    local updated_block=""
    while IFS= read -r line; do
        if [[ -n "$line" && ! "$line" =~ ^# ]]; then
            if [[ "$line" != *"$reminder_id"* ]]; then
                updated_block+="$line"$'\n'
            fi
        fi
    done <<< "$existing_block"
    
    # Remove trailing newline
    updated_block="${updated_block%$'\n'}"
    
    local final_content=""
    if [[ "$has_block" == "true" ]]; then
        final_content=$(remove_minder_block "$crontab_content")
    fi
    final_content+="$MINDER_BLOCK_START"$'\n'
    final_content+="$updated_block"$'\n'
    final_content+="$MINDER_BLOCK_END"$'\n'
    
    echo "$final_content" | crontab -
    log "INFO" "Removed reminder: $reminder_id"
}

# Main function
main() {
    local reminder_id=""
    
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --id)
                reminder_id="$2"
                shift 2
                ;;
            --dry-run)
                dry_run=true
                shift
                ;;
            *)
                log "ERROR" "Unknown option: $1"
                exit 1
                ;;
        esac
    done
    
    if [[ -z "$reminder_id" ]]; then
        log "ERROR" "No reminder ID specified. Use --id"
        exit 1
    fi
    
    if [[ "${dry_run:-false}" == "true" ]]; then
        echo "DRY RUN: Would remove reminder: $reminder_id"
        exit 0
    fi
    
    backup_crontab
    remove_reminder "$reminder_id"
}

main "$@"
