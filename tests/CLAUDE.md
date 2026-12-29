# Testing & Benchmark Rules (`tests/CLAUDE.md`)

Applies to `tests/` (Playwright UI suite, native engine tests, synthetic disc generators, benchmarks). See `tests/README.md` for the full spec matrix and benchmark CLI flags.

## Fast Iteration Loop

Run npm commands from `tests/`, or use `npm --prefix tests` from the root. See `tests/README.md` for setup.

- `npm run preview` assembles the dev page and serves it at `http://127.0.0.1:4174/`. Use a browser tool for interaction. Run `npm run dev-page` after edits and reload. For the committed page use `node support/server.js 4174`.
- The server reads the HTML on every request. Check `/healthz` for its absolute path. Use `/discpress.html?testdb=1` with the synthetic CRC rows from `npm run fixtures`. Hosted tests use `/blank.html`, `/alt/<id>/...`, `/alt/nosw-<id>/...` and `/__slow/<id>`, `/__fail/<id>`, `/__reset/<id>`.
- `npm run smoke` checks the dev page on desktop, file URL and emulated phones. `npm run test:dev -- ui/convert.spec.js -g ps2 --project=desktop` rebuilds and targets a spec. `npm test -- ui/convert.spec.js` targets dist by default.
- Run one Playwright invocation at a time per checkout. Runs share `.cache/` and remove earlier results. Use `PORT` to avoid another server on 4173. Inspect failures with `npm run report` and retained traces in `.cache/test-results/`.
- After updating the release artifact, `npm run verify` checks dist and licenses and runs the suite on dist with `REQUIRE_NATIVE=1`. Check the output for a skipped MAME diff if upstream sources are absent. CI also runs independent rebuild and sanitizer workflows under their path filters.

### Choose tests by change

| Change | Specs in `ui/` |
|---|---|
| Styling, controls and mobile | `smoke`, `layout` (project `layout`), `a11y`, `mobile` (projects `iphone`, `android`) |
| Recognition, game facts and targets | `compression`, `identify`, `facts`, `database`, `profiles`, `quirks`, `dat` |
| Archives (`app/archives.js`) | `archives`, `zip`, `overhaul6`, `readers`, `dat` |
| Storage, helpers and cancellation | `recovery`, `folder`, `fallbacks`, `edge-cases`, `tuning`, `source-plan` (and `node --test tests/plan/*.test.js`), then `npm run faults` |
| CHD output and formats | `engine`, `convert`, `chd`, `verify`, `gdrom` and relevant format specs (see the README matrix), and `python3 tests/layouts/random_layouts.py` |
| Service worker or installability | `hosted`, plus `smoke` on `file-url` for offline startup |

Inspect layout images in `.cache/screens/<size>/<theme>-<screen>.png`. Phone projects emulate devices using Chromium. With WebKit installed, run `EXTRA_BROWSERS=1 npm run test:dev -- ui/smoke.spec.js --project=webkit --project=iphone-webkit` for a second engine. Hardware-specific iOS behavior still needs a real device.

### Physical iOS and iPadOS

Use `npm run test:ios` by default for on-device tests. Follow [the device guide](ios/README.md). With the paired device available for automation, run the temporary XCUITest host against a fresh, checked `dist/discpress.html`. Wireless pairing is supported. There is no Safari Web Inspector prerequisite. Keep signing configuration and test evidence local. Report the device, OS, HTML hash, native comparisons, recovery and cleanup status. A Mac-only build, simulator or Playwright run cannot satisfy a request for physical validation.

Keep WKWebView findings separate from Safari, Home Screen and system picker or share-sheet results. Use the appropriate surface when that is what needs testing.

Use `npm run bench:dev -- --quick --compare latest` when there is a comparable baseline. Keep timing runs separate from other CPU-heavy tests.

## Correctness & Oracle Rules

- **Strict page invariants:** Every test using the `app` fixture (`tests/support/app.js`) fails on any browser console error, uncaught exception, or network request.
- **Native chdman oracles (`tests/support/native.js`):**
  - Order of preference: `CHDMAN` env var → `build/chdman-0.289` (`scripts/build-upstream.sh`) → `build/chdman-native` (`scripts/build-native.sh`) → `chdman` on `PATH`.
  - Universal CHDs must be **byte-identical** to `0.289`. Check Automatic against `ui/compression.spec.js` and `support/compression.js` for balanced output. Engine options (`--codecplan`, `--libdeflate`, `--ultra`, `--zstd-level`, `--keepcue`, `--sessions`, `--trailer`, `--stripmeta`, `verify --redump`) are checked against `0.289`'s checksums and `build/chdman-native`'s bytes.
  - **CI parity (`REQUIRE_NATIVE=1`):** Without both `build/chdman-0.289` and a `build/chdman-native` newer than `engine/` and `wasm/`, byte-for-byte checks and `ui/engine.spec.js` skip unless `REQUIRE_NATIVE=1` (or `CHDMAN_ENGINE` for `ui/engine.spec.js`) is set, which fails fast instead of silently skipping.
- **macOS Apple Silicon caveats:** See root `CLAUDE.md` (`build/chdman-0.289` Apple `libm` vs. `engine/libm` on `music-cd`, and Apple Clang ASan+UBSan without LSan).

## Fixtures & Bug Markers

- **Synthetic fixtures only (`tests/fixtures/`):**
  - Generated into `tests/.cache/fixtures/` by `make_fixtures.py` (requires `numpy`; `pythonBin()` in `tests/support/paths.js` and `npm run fixtures` auto-detect `.venv/bin/python3` before falling back to `python3`).
  - Never add real game dumps or copyrighted data to the repo.
  - `tests/support/global-setup.js` hashes `make_fixtures.py` + `discgen.py` into `generator.sha256` and regenerates fixtures (clearing cached native references) automatically when either changes, or when `REGEN_FIXTURES=1`.
  - `manifest.json` defines expected jobs, identification, output names (`out`), expected `quirks` rule ids, and console `note`s; `testdb.json` supplies synthetic CRC-32 database rows for `?testdb=1`.
- **Known unfixed bugs:** Pin with `test.fail(true, 'why')` in the relevant spec, or add to `ACCEPTED` in `tests/ui/a11y.spec.js`. Remove the marker as soon as the fix lands.
- **CI workflows:**
  - `.github/workflows/ci.yml`: `check-dist.sh`, `check-licenses.sh`, `engine-diff.sh --check`, full Playwright suite with `REQUIRE_NATIVE=1` on every PR and push to `main`.
  - `.github/workflows/layouts.yml`: `tests/layouts/random_layouts.py` weekly with new discs (`ci.yml` runs a few fixed ones). Run it after any change to `cdrom.cpp` or `chdman.cpp`'s CD commands.
  - `.github/workflows/browsers.yml`: the suite in Firefox and WebKit (`EXTRA_BROWSERS=1`) when `dist/`, `tests/` or `web/` change, and weekly. Name a download with `downloadName` (`support/app.js`), not `suggestedFilename()`: Playwright's WebKit changes it.
  - `.github/workflows/sanitizers.yml`: `ui/engine.spec.js` with `CHDMAN_ENGINE=../build/chdman-san` and `CDPROBE_ENGINE=../build/cdprobe-san` (ASan + LSan + UBSan).
  - `.github/workflows/rebuild.yml`: clean Emscripten `6.0.10` rebuild verifying byte-identical `dist/discpress.html`, and `tests/loops/check.sh`, the engine's rewritten inner loops against MAME 0.289's, in WebAssembly too. Extend it when you rewrite another one.
  - `.github/workflows/speed.yml`: `tests/bench/compare.js`, the page against the last release's on x86 and ARM (`npm run bench:compare`). Run it after a change to the engine, the workers or the scheduler.
