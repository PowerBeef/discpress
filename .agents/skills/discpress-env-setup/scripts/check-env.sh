#!/usr/bin/env bash
# Read-only readiness check for a local Discpress workspace.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"

# SessionStart only checks file presence. Do not run builds, binaries, or installers here.
if [ "${1:-}" = --brief ]; then
  missing=""
  for f in build/chdman.js build/chdman.wasm build/chdman-nosimd.wasm build/engine-sources.sha256 \
           tests/node_modules/.bin/playwright tests/.cache/fixtures/manifest.json \
           build/chdman-native build/chdman-0.289; do
    [ -f "$f" ] || missing="$missing $f"
  done
  if [ -n "$missing" ]; then
    printf 'Discpress local files absent:%s. Use discpress-env-setup for the prerequisites of this task.\n' "$missing"
  fi
  exit 0
fi

# Keep the compiler pin in build.sh.
EMSCRIPTEN_VERSION=$(sed -n 's/^EMSCRIPTEN_VERSION=//p' build.sh)
EMSCRIPTEN_COMMIT=$(sed -n 's/^EMSCRIPTEN_COMMIT=//p' build.sh)

ok()   { printf '  [ok]   %s\n' "$1"; }
miss() { printf '  [miss] %s\n' "$1"; }

echo "Discpress environment check ($ROOT)"

for tool in python3 node npm; do
  if version=$("$tool" --version 2>/dev/null); then
    ok "$tool ($version)"
  else
    miss "$tool"
  fi
done

if [ -f build/chdman.wasm ] && [ -f build/chdman-nosimd.wasm ] && [ -f build/chdman.js ] && [ -f build/engine-sources.sha256 ]; then
  want_sha="$(python3 scripts/engine-sources.py 2>/dev/null || true)"
  have_sha="$(tr -d '[:space:]' < build/engine-sources.sha256)"
  if [ -n "$want_sha" ] && [ "$have_sha" = "$want_sha" ]; then
    ok "extracted wasm + matching engine-sources.sha256 in build/"
  else
    miss "build/engine-sources.sha256 is stale vs scripts/engine-sources.py (run: python3 scripts/extract-build.py --if-stale, or ./build.sh if engine/wasm changed)"
  fi
else
  miss "build/ wasm outputs (run: python3 scripts/extract-build.py --if-stale)"
fi

if [ -x build/chdman-native ]; then
  if python3 -c '
import os, subprocess, sys
bin_m = os.path.getmtime("build/chdman-native")
out = subprocess.check_output([sys.executable, "scripts/engine-sources.py", "--list"], text=True)
newest = 0.0
for ln in out.splitlines():
    p = ln[66:]
    if p and p != "build.sh" and os.path.exists(p):
        newest = max(newest, os.path.getmtime(p))
sys.exit(0 if bin_m >= newest else 1)
' 2>/dev/null; then
    ok "build/chdman-native ($({ build/chdman-native || true; } 2>&1 | head -1))"
  else
    miss "build/chdman-native is older than engine/ or wasm/ (run: ./scripts/build-native.sh)"
  fi
else
  miss "build/chdman-native (run: ./scripts/build-native.sh)"
fi

if [ -x build/chdman-0.289 ]; then
  ok "build/chdman-0.289 ($({ build/chdman-0.289 || true; } 2>&1 | head -1))"
else
  miss "build/chdman-0.289 (run: ./scripts/build-upstream.sh)"
fi

up="${MAME_DIR:-third_party/mame}"
if [ -f "$up/src/tools/chdman.cpp" ]; then
  ok "upstream source present in $up"
else
  miss "upstream source (run: ./scripts/fetch-mame.sh)"
fi

# Match tests/support/paths.js even if only the system Python has numpy.
PY=python3
[ ! -x .venv/bin/python3 ] || PY=.venv/bin/python3
if numpy=$("$PY" -B -c 'import numpy; print(numpy.__version__)' 2>/dev/null); then
  ok "numpy $numpy via $PY"
else
  miss "numpy for $PY (see discpress-env-setup)"
fi
if ! "$PY" -B -c 'import playwright.sync_api' 2>/dev/null; then
  echo "  [info] Python Playwright unavailable via $PY (optional, README graphics only)"
fi

if [ -f tests/.cache/fixtures/manifest.json ] && [ -f tests/.cache/fixtures/generator.sha256 ]; then
  if python3 -c '
import hashlib, sys
h = hashlib.sha256()
for n in ("tests/fixtures/make_fixtures.py", "tests/fixtures/discgen.py"):
    with open(n, "rb") as f:
        h.update(f.read())
with open("tests/.cache/fixtures/generator.sha256", "r", encoding="utf-8") as f:
    have = f.read().strip()
sys.exit(0 if have == h.hexdigest() else 1)
' 2>/dev/null; then
    ok "synthetic fixtures in tests/.cache/fixtures/ (up to date)"
  else
    miss "synthetic fixtures are stale vs generator.sha256 (run: $PY tests/fixtures/make_fixtures.py)"
  fi
elif [ -f tests/.cache/fixtures/manifest.json ]; then
  miss "synthetic fixtures missing generator.sha256 (run: $PY tests/fixtures/make_fixtures.py)"
else
  miss "synthetic fixtures (run: $PY tests/fixtures/make_fixtures.py)"
fi

compiler=$(command -v em++ || true)
if [ -z "$compiler" ] && [ -x "$HOME/emsdk/upstream/emscripten/em++" ]; then
  compiler="$HOME/emsdk/upstream/emscripten/em++"
  echo "  [info] Run source ~/emsdk/emsdk_env.sh before ./build.sh"
fi
if [ -n "$compiler" ]; then
  em_ver=$("$compiler" --version 2>/dev/null || true)
  em_ver=${em_ver%%$'\n'*}
  if [[ "$em_ver" == *" $EMSCRIPTEN_VERSION ($EMSCRIPTEN_COMMIT)" ]]; then
    ok "em++ ($em_ver)"
  else
    miss "$compiler reported '$em_ver' (build.sh requires $EMSCRIPTEN_VERSION ($EMSCRIPTEN_COMMIT))"
  fi
else
  miss "Emscripten $EMSCRIPTEN_VERSION (needed only for engine/, wasm/, or build.sh changes)"
fi

if diff --version 2>/dev/null | grep -qi 'GNU diffutils'; then
  ok "GNU diff on PATH"
elif command -v gdiff >/dev/null 2>&1; then
  ok "GNU gdiff available ($(gdiff --version | head -1))"
else
  miss "GNU diffutils (on macOS run: brew install diffutils for GNU diff/gdiff, needed by scripts/engine-diff.sh)"
fi

cd tests
if [ ! -x node_modules/.bin/playwright ]; then
  miss "Playwright Test (run in tests/: npm ci --no-audit --no-fund)"
elif ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 12)) process.exit(1);
  for (const [name, version] of Object.entries(require("./package.json").devDependencies)) {
    if (require("./node_modules/" + name + "/package.json").version !== version) process.exit(1);
  }
' 2>/dev/null; then
  miss "check Node >=22.12 and pinned Playwright/axe versions (run npm ci in tests/)"
else
  ok "Playwright Test and axe match tests/package.json"
  # Ask the local CLI for its exact headless build, respecting PLAYWRIGHT_BROWSERS_PATH.
  shell_dir=$(node_modules/.bin/playwright install --dry-run --only-shell chromium |
    sed -n '/^Chrome Headless Shell/{n;s/.*Install location: *//p;}' || true)
  if [ -n "$shell_dir" ] && [ -f "$shell_dir/INSTALLATION_COMPLETE" ]; then
    ok "Chromium headless shell ($shell_dir)"
  else
    miss "Chromium headless shell (run in tests/: npx playwright install chromium)"
  fi
fi
