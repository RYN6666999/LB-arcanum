#!/bin/bash
# Manual sync: Apple Notes → gbrain (Obsidian raw vault import gated behind --include-raw-vault)
# Usage: bash scripts/sync-all.sh [--dry-run] [--include-raw-vault]

set -euo pipefail

DRY_RUN=false
INCLUDE_RAW_VAULT=false
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    --include-raw-vault) INCLUDE_RAW_VAULT=true ;;
  esac
done

OB_VAULT='/Users/ryan/Library/Mobile Documents/iCloud~md~obsidian/Documents/Fun'

echo "=== gbrain sync-all ==="
echo ""

# ── 1. Apple Notes ──────────────────────────────────────────────
echo "[1/2] Apple Notes"
if $DRY_RUN; then
  bash "$(dirname "$0")/export-apple-notes.sh" --dry-run
else
  bash "$(dirname "$0")/export-apple-notes.sh"
fi
echo ""

# ── 2. Obsidian vault (guarded to prevent raw uncleaned pollution) ──
echo "[2/2] Obsidian vault"
if ! $INCLUDE_RAW_VAULT; then
  echo "  [guarded] 略過直接匯入原始 Obsidian Vault（防止 TODO_CANARY / todolist 等看板檔污染腦庫）。"
  echo "  若確定要匯入原始 Vault，請明確加上 --include-raw-vault。"
elif $DRY_RUN; then
  echo "  [dry-run] Would run: gbrain import \"$OB_VAULT\""
  FILE_COUNT=$(find "$OB_VAULT" -name "*.md" 2>/dev/null | wc -l | tr -d ' ')
  echo "  Found $FILE_COUNT .md files"
else
  gbrain import "$OB_VAULT"
fi

echo ""
echo "=== Done ==="
