#!/usr/bin/env bash
set -euo pipefail

QRELS="${1:-$HOME/.gbrain/eval/golden-v2.json}"
OUT_DIR="${2:-$HOME/.gbrain/eval/out}"
K="${K:-5}"

if [[ ! -f "$QRELS" ]]; then
  echo "Error: qrels file not found: $QRELS" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

echo "== [1/2] GBRAIN_TERNARY=1 (ON) =="
GBRAIN_TERNARY=1 bun run src/cli.ts eval --qrels "$QRELS" --strategy hybrid --k "$K" | tee "$OUT_DIR/ternary-1.txt"

echo ""
echo "== [2/2] GBRAIN_TERNARY=0 (OFF) =="
GBRAIN_TERNARY=0 bun run src/cli.ts eval --qrels "$QRELS" --strategy hybrid --k "$K" | tee "$OUT_DIR/ternary-0.txt"

echo ""
echo "== Summary (Mean P@$K / R@$K / MRR / nDCG@$K) =="
grep -E "^Mean" "$OUT_DIR/ternary-1.txt" | sed 's/^Mean/ON (TERNARY=1) /'
grep -E "^Mean" "$OUT_DIR/ternary-0.txt" | sed 's/^Mean/OFF(TERNARY=0) /'
