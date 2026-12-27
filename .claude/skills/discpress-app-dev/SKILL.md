---
name: discpress-app-dev
description: >-
  Guides editing, previewing, testing, benchmarking, and assembling changes to app/, db/, or VERSION in Discpress
  without requiring Emscripten. Use when modifying the UI, CSS, game identification, quirks, worker storage
  backends, help text, game facts, or app version, and before committing dist/discpress.html.
---

# Discpress App & UI Development Workflow

Use this workflow whenever changes are confined to `app/`, `db/`, or `VERSION` (no `engine/`, `wasm/`, or `build.sh` edits).

## Step 1. Check constraints before editing

Review `app/CLAUDE.md` (single-file placeholders, ES5/`</script`/`</style` syntax rules, `worker/core.js` header comment, iOS 26 `mode-shell` header) and root `CLAUDE.md` (zero-network CSP and commit discipline).

## Step 2. Iterate against the dev page

Run these commands from the repository root. `npm --prefix tests run dev-page` recovers the wasm from dist if stale and assembles `build/discpress-dev.html`. `preview`, `smoke` and `test:dev` already do this. After engine changes, follow `discpress-engine-build` first.

### Interactive review

1. Run `npm --prefix tests run preview` in a terminal you can stop with Ctrl-C. Use `PORT=4184` or another free port if 4174 is occupied. Leave 4173 for Playwright.
2. Open the printed loopback URL with a browser tool when the session has one. Confirm **Engine ready**. For synthetic checksum matches run `npm --prefix tests run fixtures` and open `/discpress.html?testdb=1`.
3. After editing, run `npm --prefix tests run dev-page` and reload the tab. Check the affected interaction and console. Use `app/CLAUDE.md` for `chdman-web-debug` flags. Prefer the Playwright fixture's `app.open({ debug: … })` for reproducible fault injection.
4. Stop only the server you started when finished. If interactive inspection is unavailable, run the corresponding Playwright specs and inspect local screenshots.

## Step 3. Test the edited sources

Follow `tests/CLAUDE.md` to select additional specs. The `app` fixture checks for unexpected requests and console errors. Use the dev commands below so targeted tests run against the latest app and database edits.

```sh
npm --prefix tests run smoke
npm --prefix tests run test:dev -- ui/convert.spec.js -g ps2 --project=desktop
npm --prefix tests run test:dev -- ui/layout.spec.js --project=layout
npm --prefix tests run test:dev -- ui/a11y.spec.js --project=desktop
npm --prefix tests run bench:dev -- --quick --compare latest
```

Inspect relevant light and dark screenshots with the local image viewer in `tests/.cache/screens/<size>/<theme>-<screen>.png`. Compare benchmark runs using the same fixtures and options.

## Step 4. Regenerate and verify dist

```sh
python3 scripts/extract-build.py --if-stale
python3 scripts/assemble.py
./scripts/check-dist.sh
```

Use `npm --prefix tests run verify` for full local verification with both native references. Commit `dist/discpress.html` alongside the corresponding `app/`, `db/` or `VERSION` changes.

## Physical iOS and iPadOS

For on-device tests, default to the [XCUITest workflow](../../../tests/ios/README.md). Use the paired physical device when available. After assembling and verifying dist, run `npm --prefix tests run test:ios`. The temporary signed WKWebView host runs the exact offline HTML with synthetic discs. Check both native comparisons, relaunch recovery, queue screenshots, and removal of the host and runner. Keep the local signing team and device selection out of tracked files.

Use `npm --prefix tests run test:ios -- --build-only` to check the harness on a Mac without a device. Report that separately from a physical test. Safari Web Inspector is unnecessary for the default method. Test Safari, installed web apps and system sharing separately for those specific behaviors.
