#!/usr/bin/env bash
# Runs the engine's rewritten inner loops beside those of unmodified MAME 0.289 on the same inputs, and fails if a
# single result differs. The engine's are compiled for this machine and, if Emscripten is on the PATH, for WebAssembly
# with and without SIMD, as the page has them: some of these loops only exist there.
# Usage: tests/loops/check.sh [scale]   (default 1; 10 takes ten times the inputs)
set -euo pipefail
cd "$(dirname "$0")/../.."
SCALE="${1:-1}"
mkdir -p tests/.cache
out=$(mktemp -d tests/.cache/loops.XXXXXXXX)
trap 'rm -rf "$out"' EXIT
FLAGS="-O2 -DNDEBUG -DLSB_FIRST"
# (wasm/Makefile's FLACDEF, as far as these files need it)
FLAC_FLAGS="-ffp-contract=off -DHAVE_CONFIG_H -DFLAC__NO_ASM -DENABLE_64_BIT_WORDS=1 -DHAVE_LROUND=1 -DHAVE_INTTYPES_H -DHAVE_STDBOOL_H -DHAVE_STDINT_H"
echo '{"type":"commonjs"}' > "$out/package.json" # tests/package.json makes .js files modules, em++ writes scripts

# build <name> <tree> <C++ compiler> <C compiler> [flags]
build() {
  local name=$1 tree=$2 m=$2/mame cxx=$3 cc=$4 obj="$out/o-$1" src
  shift 4
  mkdir -p "$obj"
  local flac="$m/3rdparty/flac"
  local inc="-I$m/src/osd -I$m/src/lib/util -I$m/3rdparty -I$m/3rdparty/zlib -I$flac/include -I$flac/src/libFLAC/include -Iengine/libm"
  for src in adler32 crc32 deflate inffast inflate inftrees trees zutil; do
    # shellcheck disable=SC2086
    "$cc" $FLAGS "$@" $inc -std=gnu11 -c "$m/3rdparty/zlib/$src.c" -o "$obj/z_$src.o" &
  done
  if [ "$tree" = engine ]; then
    inc="$inc -Iengine/libdeflate"
    for src in deflate_decompress utils x86/cpu_features; do
      # shellcheck disable=SC2086
      "$cc" $FLAGS "$@" -std=gnu11 -c "engine/libdeflate/lib/$src.c" -o "$obj/ld_$(basename "$src").o" &
    done
  fi
  for src in bitmath format lpc; do
    # shellcheck disable=SC2086
    "$cc" $FLAGS $FLAC_FLAGS "$@" $inc -std=gnu11 -c "$flac/src/libFLAC/$src.c" -o "$obj/flac_$src.o" &
  done
  # shellcheck disable=SC2086
  "$cc" $FLAGS -ffp-contract=off "$@" $inc -std=gnu11 -c engine/libm/flac_libm.c -o "$obj/libm.o" &
  for src in hashing strformat; do
    # shellcheck disable=SC2086
    "$cxx" $FLAGS "$@" $inc -std=c++20 -c "$m/src/lib/util/$src.cpp" -o "$obj/$src.o" &
  done
  # shellcheck disable=SC2086
  "$cxx" $FLAGS "$@" $inc -std=c++20 -c tests/loops/loops.cpp -o "$obj/loops.o" &
  wait
  if [ "$cxx" = em++ ]; then
    em++ -O2 "$@" -sALLOW_MEMORY_GROWTH "$obj"/*.o -o "$out/$name.js"
  else
    "$cxx" "$@" "$obj"/*.o -o "$out/$name"
  fi
}

./scripts/original-files.sh "$out/original"
build reference "$out/original" "${CXX:-c++}" "${CC:-cc}"
"$out/reference" "$SCALE" > "$out/reference.txt"
build native engine "${CXX:-c++}" "${CC:-cc}"
"$out/native" "$SCALE" > "$out/native.txt"
kinds=(native)
if command -v em++ > /dev/null; then
  build simd engine em++ emcc -msimd128
  build nosimd engine em++ emcc
  for kind in simd nosimd; do node "$out/$kind.js" "$SCALE" > "$out/$kind.txt"; kinds+=("$kind"); done
elif [ "${REQUIRE_WASM:-}" = 1 ]; then
  echo "no em++ on the PATH" >&2
  exit 1
fi
for kind in "${kinds[@]}"; do
  diff "$out/reference.txt" "$out/$kind.txt" || { echo "the engine's loops ($kind) differ from MAME 0.289's" >&2; exit 1; }
done
cat "$out/reference.txt"
echo "the engine's loops give the same as MAME 0.289's: ${kinds[*]}"
