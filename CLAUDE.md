# Discpress Development Rules (`CLAUDE.md`)

## What this project is

Discpress is MAME 0.289's `chdman` compiled to WebAssembly and shipped as **one self-contained, offline HTML file** (`dist/discpress.html`) that converts game disc images to/from CHD in the browser, on phones and desktops. It identifies the console and game and names outputs from a built-in Redump database.

Each release ships that one file twice, byte for byte: as the GitHub Release download (the **offline build**) and as `index.html` on GitHub Pages (the **online build**, for users who don't want to download it and for big games on iPhone and iPad). The app has no server, no bundler, and no runtime npm dependencies; `tests/` (Playwright, see `tests/README.md`) is the only tooling with a `package.json`. There is no linter.

## Architecture & Context Map

- **Directory-scoped rules.** Claude Code loads each of these when you open a file in its directory. Read the relevant one before planning an edit or running a build there. For `wasm/` and `build.sh`, use the engine rules.
  - `app/CLAUDE.md`: single-file assembly placeholders & syntax rules, `ui.js` / `ident.js` / `quirks.js` / `worker.js` runtime architecture, iOS/WebKit workarounds, warm worker pool, OPFS checkpoints, and all 15 `chdman-web-debug` flags.
  - `engine/CLAUDE.md`: MAME 0.289 fork rules, permissive licensing, Tier R/C/X contract, C++20 coroutines & browser hooks, `engine/libm`, compiler flag bans, and Emscripten `6.0.10` reproducibility.
  - `tests/CLAUDE.md`: dev-page loop, test server routes, interactive preview vs. Playwright suite, native chdman oracles, synthetic fixtures, and CI workflows.
- **On-demand project skills** (`.agents/skills/`). Claude Code doesn't discover this folder. Open the matching `.agents/skills/<name>/SKILL.md` before that kind of work:
  - `discpress-env-setup`: local macOS/Linux toolchain audit and bootstrap.
  - `discpress-app-dev`: editing `app/`, `db/`, or `VERSION`, previewing, testing, benchmarking, and assembling.
  - `discpress-engine-build`: modifying `engine/`, `wasm/`, or `build.sh`, diff/license/sanitizer checks, and reproducible `./build.sh`.
  - `discpress-release`: pre-flight checks (`VERSION` bump, CI) and the 5-job atomic offline+online release workflow.
  - `discpress-db-and-brand`: refreshing `db/db.json.gz`, maintaining `db/facts/*.tsv`, and rendering README screenshots/brand graphics.
- **Research & design docs**:
  - `docs/chd/README.md` and `docs/chd/fork-plan.md`: CHD format, chdman internals, emulator compatibility contract (Tier R/C/X), measurements, and roadmap. **Check any change that alters CHD output against the compatibility contract first.**
  - `docs/ios/README.md`: iPhone/iPad limits (saving large results, memory, WebKit OMG bugs, iOS 26 edge blur, backgrounding, storage).
  - `web/README.md`: online version service worker, manifest, and icons.

## Non-Negotiable Invariants

1. **Zero network & offline guarantee.** `app/index.html`'s CSP enforces `connect-src 'none'`. Nothing in the app may make network requests, and tests fail on any console error or unexpected network request.
2. **Single-file assembly safety.** App JS is plain ES5-style browser script (`var`/functions, no ES modules/imports). No inlined script may contain `</script`, `<!--`, or `<script`, and `app/style.css` may not contain `</style` (`scripts/assemble.py` asserts this).
3. **Byte-identical Universal output (Tier R).** The Automatic target may use the balanced Tier C preset on supported console and disc pairs. It must match both reference disc checksums and the native engine’s balanced bytes. For Universal and all Automatic fallbacks, the app's CHDs must match unmodified MAME 0.289 `chdman` (as built on Linux with MAME's bundled codecs and glibc `libm`) byte for byte, across all thread counts and SIMD/non-SIMD builds. Never pull engine code from MAME `master` (post-0.289 lowered LZMA level 8 → 6 and broke Dreamcast GD-ROM layout).
4. **Reproducible committed artifact (`dist/discpress.html`).** Always regenerate and commit `dist/discpress.html` whenever `app/`, `db/`, `VERSION`, `engine/`, `wasm/`, or `build.sh` change:
   - After `app/`, `db/`, or `VERSION` changes only: `python3 scripts/assemble.py` (run `python3 scripts/extract-build.py --if-stale` first).
   - After `engine/`, `wasm/`, or `build.sh` changes: **only `./build.sh` with pinned Emscripten `6.0.10`** (`d6c521a7f...`, see `engine/CLAUDE.md`) updates `build/engine-sources.sha256` so `scripts/check-dist.sh` and CI pass.
   - **Watch the hash boundary:** `scripts/engine-sources.py` hashes `build.sh`, `engine/`, and `wasm/` (excluding `*.md`, `engine/FILES`, and `engine/mame-0.289.diff`). Do not edit `build.sh` or `wasm/*` casually without doing a full Emscripten `6.0.10` rebuild.
5. **Permissive licensing only in `engine/` and `wasm/`.** Every file under `engine/mame/src` must be BSD-3-Clause (`md5.h` public domain); no GPL, LGPL, AGPL, or CC-BY-NC code or text may enter `engine/` or `wasm/`. Keep `engine/mame-0.289.diff` synced via `./scripts/engine-diff.sh` and verify with `./scripts/check-licenses.sh`.
6. **No real game data.** All test fixtures in `tests/fixtures/` are synthetic (`make_fixtures.py`). Never commit copyrighted game dumps, BIOS files, or restricted databases (e.g., DuckStation CC BY-NC-ND or GPL game lists).
7. **Atomic dual-build releases & explicit approval.** Never update the GitHub Release asset or GitHub Pages independently; only `.github/workflows/release.yml` publishes them together. **Merging to `main`, tagging, and triggering releases always require explicit user confirmation.**
8. **Bisectable, self-contained commits with rationale.** Every commit must include a non-empty multi-line body explaining *why* and *what* changed (never subject-only commits), keep one logical feature, format, or bugfix per commit (no omnibus commits bundling unrelated format families), and leave `dist/discpress.html` freshly assembled so `./scripts/check-dist.sh` passes on *every* commit that touches `app/`, `db/`, `VERSION`, `engine/`, `wasm/`, or `build.sh`.

## Working in Claude Code

Start with `git status -sb`. Keep existing work intact. Inspect source files and targeted diffs instead of reading generated HTML, base64 data or the entire MAME patch into context. Use `git diff --stat` and the artifact checks for generated files.

Run these commands from the repository root. The dev page is assembled from the committed wasm, is ignored by Git, and needs no packages or downloads.

| Task | Command |
|---|---|
| Check environment and diagnose missing tools | `./.agents/skills/discpress-env-setup/scripts/check-env.sh` |
| Preview the current UI at `http://127.0.0.1:4174/` | `npm --prefix tests run preview` |
| Smoke test the dev page across desktop, file URL and emulated phones | `npm --prefix tests run smoke` |
| Verify dist, licenses and the full Playwright suite with both native references | `npm --prefix tests run verify` |
| Run physical iPhone or iPad tests with XCUITest | `npm --prefix tests run test:ios` |
| Reassemble the dev page after edits, then reload | `npm --prefix tests run dev-page` |
| Target a dev test | `npm --prefix tests run test:dev -- ui/convert.spec.js -g ps2 --project=desktop` |
| Benchmark a dev change | `npm --prefix tests run bench:dev -- --quick --compare latest` |
| Refresh dist for app, DB or VERSION changes | `python3 scripts/extract-build.py --if-stale && python3 scripts/assemble.py && ./scripts/check-dist.sh` |
| Build native references | `./scripts/build-native.sh` and `./scripts/build-upstream.sh` (fetches MAME if missing) |
| Rebuild wasm after engine changes | `source ~/emsdk/emsdk_env.sh && ./build.sh`, then `./scripts/check-dist.sh` |

- **Browser.** Use a browser tool for interactive checks when the session has one. Keep Playwright on its own port (4173 by default) for conversions, offline assertions, screenshots and traces. See `tests/CLAUDE.md` for test selection. Report the page and projects exercised, skips, and any missing references.
- **Physical iOS and iPadOS.** Default to [XCUITest on the paired device](tests/ios/README.md). Bundle the exact `dist/discpress.html` in the temporary signed WKWebView host. Use synthetic inputs, compare against native chdman and verify removal of the host and runner. Use Safari separately for Safari-specific behavior. Keep the hardware run separate from Playwright emulation, standard verification and CI.
- **GitHub.** Use `gh` or the GitHub connector for PRs, checks, job logs and artifacts. Match runs to the exact commit and trigger event. Keep release operations in `discpress-release`. No separate hosting service is needed.
- **Fresh checkout.** Run the environment check in the table first. No hook runs it in Claude Code. Use `discpress-env-setup` for missing prerequisites. Keep build products, virtual environments and test caches local to each checkout. A dev page reuses existing wasm and cannot validate C++ changes until rebuilt.

## Local macOS and Linux notes

- **Workspace path with spaces (`build.sh`):** GNU Make splits paths containing spaces, so `build.sh`, `wasm/sources.mk`, and `scripts/build-{native,upstream,sanitized}.sh` all pass relative paths to GNU Make (`M=../engine/mame`, `O=../build/...`). Do not reintroduce `$(abspath ...)` or absolute paths into Make variables so checkouts with spaces (e.g., `Coding projects/Discpress`) continue to build natively.
- **Python venv (`.venv/`):** macOS Homebrew Python is externally managed; `numpy` for `tests/fixtures/make_fixtures.py` (and Python Playwright for `scripts/brand/*.py`, if installed) lives in `.venv/` (gitignored).
- **macOS `libm`, GNU `diffutils` & sanitizer nuances:** On macOS, `build/chdman-0.289` links Apple's `libm` (which can differ from Linux glibc / `engine/libm` on `music-cd`), whereas `build/chdman-native` uses `engine/libm` and matches WASM byte for byte. `scripts/engine-diff.sh` (and `check-dist.sh` once `third_party/mame` exists) requires GNU `diffutils` (`diff` or `gdiff`, via `brew install diffutils` on macOS) because Apple's BSD `diff` emits different hunk alignment than CI's Ubuntu `diff`. On Apple Silicon, Apple Clang supports ASan and UBSan (`ASAN_OPTIONS=detect_leaks=0`), while LeakSanitizer runs in CI (`.github/workflows/sanitizers.yml`).
- **Network use.** Local checks and previews work offline once dependencies are present. Run developer network operations separately under the active environment’s permissions. These include dependency installs, upstream fetches, database refreshes, brand font downloads and release checks.
