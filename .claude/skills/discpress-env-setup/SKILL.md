---
name: discpress-env-setup
description: >-
  Check or set up a Discpress clone or worktree on macOS or Linux. Use for missing build outputs,
  stale fixtures, browser launch errors, native chdman references, or the pinned Emscripten toolchain.
---

# Discpress environment setup

Run commands from the repository root. Start with the read-only diagnostic.

```sh
./.claude/skills/discpress-env-setup/scripts/check-env.sh
```

The diagnostic reports individual prerequisites. A missing optional tool does not block unrelated work.
With `--brief` it only lists absent files, and stays quiet when they exist.
The full command checks source stamps, versions and the headless browser installation. Use a smoke
test to confirm that the browser launches.

## Choose the setup needed for this task

### App preview

With Python 3, Node.js and npm, run `npm --prefix tests run preview`. This recovers wasm
from dist, assembles an ignored dev page and serves it on loopback port 4174. It needs no
packages, compiler or native builds. See `discpress-app-dev` for interactive testing.
A new worktree only needs `npm --prefix tests run dev-page`.

### Playwright tests

Use Node.js 22.12 or later. For a new checkout, run the missing steps below. Use a local
virtual environment on Homebrew Python. The fixture generator prefers `.venv/bin/python3`
when present. CI uses Python 3.12 and numpy 2.4.6.

```sh
python3 -m venv .venv
.venv/bin/python3 -m pip install numpy
npm --prefix tests ci --no-audit --no-fund
tests/node_modules/.bin/playwright install chromium
npm --prefix tests run smoke
```

Playwright generates synthetic fixtures automatically. Use `npm --prefix tests run fixtures`
before a manual preview with `?testdb=1` or test discovery with `--list` on a fresh checkout.
The engine and facts specs can run without a browser download. Python Playwright is a separate
optional dependency for `discpress-db-and-brand`.

### Full local verification

Use a C++20 compiler and GNU Make. On macOS, install GNU diffutils with
`brew install diffutils` if missing. The upstream build fetches pinned MAME 0.289 when needed.

```sh
./scripts/build-upstream.sh
./scripts/build-native.sh
npm --prefix tests run verify
```

If only the upstream sources are needed, run `./scripts/fetch-mame.sh` and
`./scripts/engine-diff.sh --check`. See root `CLAUDE.md` for macOS math, sanitizer and path caveats.

### Engine edits only

Use `discpress-engine-build` for changes inside the source hash boundary. For a new SDK
installation, use the same emsdk revision as `.github/workflows/rebuild.yml`. Skip the
checkout steps if an existing SDK already provides the pinned compiler.

```sh
git init ~/emsdk
git -C ~/emsdk remote add origin https://github.com/emscripten-core/emsdk.git
git -C ~/emsdk fetch --depth 1 origin 708dcbcc9ee23bc7d2dad44fc90db377e38b771c
git -C ~/emsdk checkout --detach FETCH_HEAD
~/emsdk/emsdk install 6.0.10
~/emsdk/emsdk activate 6.0.10
source ~/emsdk/emsdk_env.sh
em++ --version
```

Check the first line against both compiler pins in `build.sh`. Source the environment
in the same shell invocation as the build. A later command may start a fresh shell.
