#!/usr/bin/env bash
# Writes main's re-timing code and aligner into scripts/main/, for `CODE=main bun after3.ts ...` (the "before" run).
# Usage: bash main-from-git.sh [ref]   (default: main)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REF="${1:-main}"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel)"
mkdir -p "$HERE/main"
git -C "$ROOT" show "$REF:apps/api/aligner/align.py" > "$HERE/main/align.py"
git -C "$ROOT" show "$REF:apps/api/src/clips/retime.ts" \
  | sed -e "s#from \"@studio/shared\"#from \"$ROOT/packages/shared/src/index.ts\"#" \
        -e "s#from \"\.\./#from \"$ROOT/apps/api/src/#" \
        -e "s#from \"\./#from \"$ROOT/apps/api/src/clips/#" > "$HERE/main/retime.ts"
echo "wrote $HERE/main/{align.py,retime.ts} from $REF"
