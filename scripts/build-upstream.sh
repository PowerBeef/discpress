#!/usr/bin/env bash
# Build unmodified chdman 0.289 from the MAME release, with the same compiler flags as the
# engine: build/chdman-0.289. The tests prefer it as the reference, so the page is checked
# against upstream rather than against its own engine. Fetches MAME (scripts/fetch-mame.sh)
# if needed; needs a C++20 compiler and make.
# Usage: scripts/build-upstream.sh [0.290]
# With 0.290: that version's chdman instead, as build/chdman-0.290. It is no reference for anything
# Discpress writes: the tests only check that the CHDs it makes are read right (tests/layouts/). Its
# banner says 0.289 too, as the version is set for the release alone.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-0.289}"
if [ "$VERSION" = 0.289 ]; then UP="${MAME_DIR:-$ROOT/third_party/mame}" OBJ=obj-upstream
else UP="$ROOT/third_party/mame-$VERSION" OBJ="obj-$VERSION"; fi
[ -f "$UP/src/tools/chdman.cpp" ] || "$ROOT/scripts/fetch-mame.sh" "$UP" "$VERSION"
JOBS="${JOBS:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 2)}"
UP_ABS="$(cd "$UP" && pwd)"
# Relative paths avoid breaking GNU Make if the repo path contains spaces
case "$UP_ABS" in
  "$ROOT"/*) UP_MAKE="../${UP_ABS#"$ROOT"/}" ;;
  *) UP_MAKE="$UP_ABS" ;;
esac
MORE=()
if [ "$VERSION" != 0.289 ]; then
  # what its chdman needs beyond 0.289's list (wasm/sources.mk), given here so that the engine's build doesn't change
  MORE=(UTIL="avhuff aviio bitmap cdrom chd chdcodec corefile corestr flac hashing huffman ioprocs ioprocsstream palette path strformat unicode vbiparse vecstream"
    UTF8_SRC="$UP_MAKE/3rdparty/utf8proc/utf8proc.c $UP_MAKE/3rdparty/zstd/lib/compress/zstd_preSplit.c")
fi
make -s -C "$ROOT/wasm" -j"$JOBS" T=native UPSTREAM=1 M="$UP_MAKE" O=../build/$OBJ NATIVE=../build/chdman-$VERSION ${MORE[@]+"${MORE[@]}"} native
{ "$ROOT/build/chdman-$VERSION" || true; } 2>&1 | head -1
