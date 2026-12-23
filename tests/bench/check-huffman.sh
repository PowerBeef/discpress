#!/usr/bin/env bash
# Compare bytes using each engine's own headers and implementation.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p tests/.cache
out=$(mktemp -d tests/.cache/huffman.XXXXXXXX)
trap 'rm -rf "$out"' EXIT
for src in third_party engine; do
  root=$src/mame/src
  "${CXX:-c++}" -std=c++20 -O2 -I"$root/osd" -I"$root/lib/util" \
    tests/bench/huffman.cpp "$root/lib/util/huffman.cpp" -o "$out/$src"
  "$out/$src" >"$out/$src.bin"
done
cmp "$out/third_party.bin" "$out/engine.bin"
echo '3,328 Huffman cases match MAME 0.289 including exact and short buffers'
