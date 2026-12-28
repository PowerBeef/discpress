#!/usr/bin/env bash
# The files the engine (engine/mame) was forked from, as MAME 0.289 has them, in <folder>/mame, for tests that build
# both. They come from third_party/mame (scripts/fetch-mame.sh) if it is there, or else from engine/mame with the
# changes engine/mame-0.289.diff records taken back, so that no download is needed (CI checks that the diff is right).
# Usage: scripts/original-files.sh <folder>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
[ $# -eq 1 ] || { echo "usage: scripts/original-files.sh <folder>" >&2; exit 2; }
rm -rf "$1/mame"
mkdir -p "$1/mame"
DEST="$(cd "$1/mame" && pwd)"
if [ -f "$ROOT/third_party/mame/src/tools/chdman.cpp" ]; then
  tar -C "$ROOT/third_party/mame" -cf - -T "$ROOT/engine/FILES" | tar -C "$DEST" -xf -
else
  cp -R "$ROOT/engine/mame/." "$DEST/"
  patch -s -R -p1 -d "$DEST" < "$ROOT/engine/mame-0.289.diff"
fi
