# Discpress tests and benchmarks

End-to-end UI tests and conversion benchmarks that drive the real single-file app
(`dist/discpress.html`, or a page freshly assembled from `app/`) in headless Chromium
with [Playwright](https://playwright.dev). For physical iPhones and iPads, the default is
[XCUITest with a temporary WKWebView host](ios/README.md). Nothing here is part of the app.

## Setup

From the repository root, run `npm --prefix tests run preview` to assemble and serve the current
app at [127.0.0.1:4174](http://127.0.0.1:4174/). This only needs Python 3, Node.js and npm.
After edits run `npm --prefix tests run dev-page` in another terminal and reload. Stop the server
with Ctrl-C. Set `PORT` on the preview command to choose another port.

For automated tests, use Node.js 22.12 or newer (required by the pinned axe integration).
Run these setup commands from the repo root on a fresh checkout.

```sh
python3 -m venv .venv
.venv/bin/python3 -m pip install numpy
npm --prefix tests ci --no-audit --no-fund
tests/node_modules/.bin/playwright install chromium
npm --prefix tests run smoke
```

The lockfile pins Playwright, which selects its browser revision. Reinstall Chromium after a Playwright
upgrade. For the full verification run, build both native references with
`./scripts/build-upstream.sh` (fetches unmodified MAME 0.289) and `./scripts/build-native.sh`.
See the [environment setup guide](../.claude/skills/discpress-env-setup/SKILL.md) for GNU diff,
Emscripten, and setup diagnostics.

## Running

Run these commands from `tests/` or use `npm --prefix tests` from the root. Avoid simultaneous
Playwright runs in the same checkout because they share reports and temporary files.

| Command | What it does |
|---|---|
| `npm run preview` | assemble and serve the dev page on port 4174 |
| `npm run smoke` | run `smoke.spec.js` on the freshly assembled dev page, including file URL and emulated phones |
| `npm run verify` | check dist, engine diff (if upstream sources exist), licenses and the full suite on dist with both native builds required and focused tests forbidden |
| `npm run test:ios` | [physical iPhone or iPad](ios/README.md) on a Mac with Xcode and XcodeGen. Run CD, DVD recovery and mixed queue tests, compare native hashes and remove the test apps |
| `npm run fixtures` | generate synthetic test discs into `.cache/fixtures/` (uses repo-local `.venv/` when present; pass `-- --bench` or `-- --force` as needed) |
| `npm run native` | build the engine's native `chdman` reference (`build/chdman-native`) |
| `npm run dev-page` | extract wasm from `dist/discpress.html` if stale and assemble `build/discpress-dev.html` |
| `npm test` | all UI tests against `dist/discpress.html` (about 10 minutes on 4 cores) |
| `npm run test:dev` | the same against a page assembled from the current `app/` and `db/` (with `build/`'s wasm, taken first from `dist/discpress.html` when that is newer and differs) |
| `npm run test:dev -- ui/convert.spec.js -g ps2 --project=desktop` | run matching conversions on the dev page |
| `npm test -- ui/convert.spec.js` | run one file on dist by default |
| `npx playwright test --project=iphone` | one project: `desktop`, `file-url`, `iphone`, `android`, `layout` |
| `EXTRA_BROWSERS=1 npx playwright test --project=webkit` | real WebKit and Firefox too (`webkit`, `iphone-webkit`, `firefox`), once installed: `PLAYWRIGHT_BROWSERS_PATH=<dir> npx playwright install webkit firefox` and `npx playwright install-deps webkit firefox`, with Chromium linked into `<dir>`. Playwright's Linux WebKit has no `navigator.storage` and fails navigations while offline, so the private-storage tests and the offline reload skip there; `engine.spec`, `facts.spec` and `database.spec` run in the Chromium projects only |
| `npm run faults -- --runs 1000 --seed 3` | [random faults](#fault-tests) in random runs |
| `npm run report` | open the HTML report of the last run (traces and screenshots of failures) |
| `npm run bench -- --quick` | quick benchmark on the small fixtures (under a minute) |
| `npm run bench` | full benchmark on large generated images (300 MB CD, 1 GB DVD) |
| `npm run bench:dev -- --compare latest` | benchmark the current `app/` and compare with the last run |

Environment: `DISCPRESS_HTML` picks the page (relative to the repo root), `WORKERS` the number of
parallel test workers (default 2), `CHDMAN` a native chdman binary, `CHDMAN_ENGINE` and `CDPROBE_ENGINE` the engine binaries used by `ui/engine.spec.js` (e.g. sanitizer builds; see In CI), `DISCPRESS_FIXTURES` the fixtures folder (default `.cache/fixtures/`), `REGEN_FIXTURES=1` makes every fixture again (`make_fixtures.py --force`; the run does it by itself when the generator changed), `REQUIRE_NATIVE=1` fails the run without both native references (see In CI).
Outside CI a test server already running on `PORT` (default 4173) is reused; its `/healthz` names the page
it serves, and the run stops if that isn't the page `DISCPRESS_HTML` picks (stop it, or use another `PORT`).

## In CI

`.github/workflows/ci.yml` runs the whole suite on every push to `main` and every pull request, on
`dist/discpress.html`, after building both references (`scripts/build-upstream.sh`, cached, and
`scripts/build-native.sh`). It sets `REQUIRE_NATIVE=1`, which makes the run fail before any test if
`build/chdman-0.289` or a current `build/chdman-native` is missing: without them the byte-for-byte
checks skip. Set it locally too to be sure a run compared everything. The same workflow runs
`scripts/check-dist.sh`, `scripts/engine-diff.sh --check` and `scripts/check-licenses.sh`.

The same job then runs [random disc layouts](#random-disc-layouts), 60 CDs and 10 Dreamcast discs, always the same.
`.github/workflows/layouts.yml` makes 2,000 and 100, other ones every week.

`.github/workflows/browsers.yml` runs the `firefox`, `webkit` and `iphone-webkit` projects the same way, when
the page or the tests change, and weekly. A release doesn't wait for it, so look at it before one.

`.github/workflows/sanitizers.yml` runs `ui/engine.spec.js` on the engine built with AddressSanitizer,
LeakSanitizer and UndefinedBehaviorSanitizer (`scripts/build-sanitized.sh`, producing `build/chdman-san`
and `build/cdprobe-san`), named by `CHDMAN_ENGINE` and `CDPROBE_ENGINE`: a sanitizer report in chdman's or
cdprobe's output fails the test, whatever its exit code; a `CHDMAN_ENGINE` build that is missing or older
than `engine/` or `wasm/` fails the run rather than skip every test (so does `REQUIRE_NATIVE` without a
current `build/chdman-native`). It runs when `engine/`, `wasm/`, the build/sanitized scripts, `cdprobe.cpp`,
`native.js`, `paths.js`, the spec, the fixtures or the suppressions change, and weekly. Leaks unmodified
chdman 0.289 has too are suppressed (`support/lsan.supp`, each with how that was checked). Locally on Linux (matching `.github/workflows/sanitizers.yml`):
`CHDMAN_ENGINE=../build/chdman-san CDPROBE_ENGINE=../build/cdprobe-san ASAN_OPTIONS=detect_leaks=1:strict_string_checks=1:detect_stack_use_after_return=1 LSAN_OPTIONS=suppressions=$PWD/support/lsan.supp UBSAN_OPTIONS=print_stacktrace=1 npx playwright test ui/engine.spec.js --project=desktop`
(on macOS Apple Silicon, Apple Clang does not support LeakSanitizer, so use `ASAN_OPTIONS=detect_leaks=0`).

On Apple Silicon, unmodified 0.289 can spin on the zero-sector-size NRG and GDI fixtures.
Only those two upstream calls have a two-second timeout on this platform. The Discpress
engine must still exit with code 1 and report the expected error for each input.

## How correctness is checked

- **Native chdman is the oracle.** Every CHD the app creates is compared with what native chdman
  makes from the same files: preferably `build/chdman-0.289`, unmodified chdman from the MAME 0.289
  release (`scripts/build-upstream.sh`), otherwise the engine's own `build/chdman-native`. With
  either, the outputs must be **byte-identical**, for every compression preset made of chdman's own
  options, thread count, SIMD and non-SIMD build, and storage mode. With another chdman version only
  the data checksums are compared.
  The Automatic target can choose balanced compression. The engine options that change a CHD's bytes but not its checksums (`--codecplan` and
  `--libdeflate` in "Nearly as small, faster" and "Faster to create", `--ultra` in
  Advanced, `--zstd-level 19` in "Faster to load (Zstd)" and "For MiSTer FPGA", and `--keepcue`)
  are checked against 0.289's checksums, and against `build/chdman-native`'s bytes when it is current.
- **Extraction** is compared file by file with native `extractcd`/`extractdvd`/`extracthd`, and DVD
  and hard disk images must come back identical to the original input.
- **Every test** also fails if the page logs a console error or uncaught exception, or makes any
  network request (the app promises to work offline and upload nothing).

## Fixtures

`fixtures/make_fixtures.py` generates synthetic discs into `.cache/fixtures/` (deterministic,
about a second, 97 manifest entries including benchmark images): ISO 9660 file systems, raw CD sectors with valid EDC/ECC (Mode 1 and Mode 2),
CD audio, a CloneCD image, a cdrdao TOC and a Nero image (compared with the engine's native build, `engine: true`, or a cue twin, since chdman 0.289 reads their pregaps wrongly), a PlayStation disc booting `PSX.EXE`, a NAOMI 2 GD-ROM, compressed ISOs (CSO v1 and v2, ZSO; the generator has its own LZ4 encoder), ECM images (the generator's encoder writes the same bytes as the ecm tools' `bin2ecm`, including Mode 2 Form 2 sectors and silence stored as sectors), cue sheets chdman 0.289 misreads (each with a plain twin), cue sheets with more than a CHD's tracks hold (CATALOG, FLAGS, ISRC, INDEX 02, `CDI/2352`), console boot headers for the consoles the page recognizes (PlayStation, PS2 on CD and DVD, PSP and UMD Video, Saturn, Sega CD, Dreamcast, NAOMI, PC Engine CD, PC-FX, Neo Geo CD, 3DO, CD-i and CD-i Bridge, CD32 and CDTV, Jaguar CD, Xbox 360, PS3, GameCube, Wii, Video CD, DVD-Video; plus a PC-98 disc matched via `testdb.json` alongside header-marker tests for PC-98 `IPL1`, FM Towns, and Nuon), Sega first-party serials, discs of a set and releases told apart by size and region, PlayStation EBOOT.PBP files, LibCrypt discs (with an `.sbi`, a CloneCD `.sub`, or neither), multi-session discs, the layouts the rules in `app/quirks.js` look at, a music CD and a hard disk image.
Additional v2.0.x synthetic inputs (Original Xbox XISO, streaming `.7z`, Alcohol 120% `.mds`/`.mdf`, DiscJuggler `.cdi`, FLAC/24-bit WAV/AIFF/MP3 audio cues, FM Towns, PC-98 `IPL1`, and Nuon) are generated inline by `ui/overhaul6.spec.js` and `ui/identify.spec.js`.
They carry serial numbers of real games, so identification can be tested against the built-in
Redump database, but contain no game data. `manifest.json` lists each fixture with the job and
identification the app should produce, the name a result keeps (`out`), the rule ids its card must show (`quirks`; none when there are none) and the console's own note (`note`; none without one). `--bench` adds large, realistic images for benchmarks.
`generator.sha256` records which version of `make_fixtures.py` and `discgen.py` made the fixtures: when
either changes, the next run makes every fixture again (existing files are otherwise kept), and drops
what was made from the old ones (native chdman's references, cached in `.cache/native/` keyed by binary content, fixtures dir, input size/mtime, command and flags, and the
CHDs and files tests derived from them). Each run also removes the folders earlier runs extracted
native CHDs into.
The two `codec mix` images change content every hunk (data, noise, and audio in both byte orders),
so that each codec wins, loses and stops early in turn.

The driver stores a per-device speed test result before each page opens (`Math.min(4, cores)` threads),
so tests don't each spend seconds measuring; `app.open({ tuned: false })` leaves it out.

Synthetic discs can't match real Redump checksums, so `make_fixtures.py` also writes `testdb.json`:
database rows matching some fixtures' size and CRC-32. The test server merges them into the page's
game database when it is requested as `/discpress.html?testdb=1` (`app.open({ testdb: true })`).

## What the tests cover (`ui/`)

| Spec | Covers |
|---|---|
| `smoke` | loading, tabs, help, settings persistence, one conversion (also from `file://` and on phones) |
| `device` | browser and OS labels, desktop-mode iPad, hidden hardware hints, automatic worker and memory limits, live CPU pressure, cache invalidation and manual overrides |
| `compression` | Automatic console and media selection, Universal fallbacks, identification timing, target changes, saved preferences and manual overrides |
| `convert` | Universal reference bytes for every input type and console, identification, output naming, version choice, presets (including `Zstd` L19), thread counts, Start all / Download all |
| `chd` | CHD inputs: identification from inside the CHD, extract (Redump's layout, which gives back the fixtures' own files; cue, split bins, toc, gdi, iso, img), verify (good and damaged, and compared with Redump), both with and without helper workers, info, rename, parent CHDs |
| `identify` | checksum-verified identification (via extra database rows, above), also of the ISO inside a compressed ISO, conversions that start before the checksum finishes and are renamed after it, a version picked meanwhile is kept, starting while identification is still running, audio CDs not named after a game, CHDs matched by size or with Mode 2 data tracks, a reader worker that dies, Phase 2 detection (FM Towns, PC-98 `IPL1`, Nuon over `VIDEO_TS`, Dreamcast WinCE, Saturn 4 MB RAM cart, single-bin CUE track slicing) |
| `tuning` | the automatic thread count: found while the first long conversion runs, reuse, a measurement that is interrupted, not capped by the reported core count, manual override, Measure again |
| `checksums` | the checksums that a queued or converting card waits for come from its conversion, with no second read of the disc; the ordinary way when it can't give them, fails or is taken out of the queue |
| `ciso` | CSO v1, CSO v2 and ZSO files made from an ISO, a CSO and DVD CHDs, with helpers and without, read back by a decoder of the tests' own: a helper that can't read, stops or packs a block wrongly, and damaged sources |
| `readers` | damaged CSO, ZSO, PBP, ECM, zip and CloneCD files: each ends as a card that says why, or a conversion that finishes or fails |
| `source-plan` | who reads and hashes, when creating, extracting and verifying: the helpers or the job worker, with a hash worker or without, a helper that can't read or stops, a hash worker that stops, a source that shrinks or is deleted; the same CHD, files, checksums and errors each way |
| `gdrom` | Dreamcast GD-ROM layout from a `.gdi` and a Redump cue: no pregaps, track 3 at LBA 45000; CHDs in MAME 0.290's layout (`support/gdrom.js`) extract, verify and are repaired as the disc they were made from |
| `engine` | the engine's own command line against unmodified chdman 0.289: the 0.289 defects it fixes, identical CHDs when codec trials stop early, checksums and codecs of the codec plan / libdeflate, single-pass `verify --redump`, TOSEC mixed-track GD-ROM `--redump`, and hostile CHD/metadata/Huffman/AVHUFF hardening |
| `profiles` | settings picked from the console (`PROFILES`): type and hunk size (PSP 2,048), Zstd warnings, the compatibility mode for older emulators (PS2 DVD games as CD CHDs, and the setting it replaced), Xbox 360 and PS3 notes, `.sbi` files (also made from a CloneCD `.sub`), `.m3u` playlists (lettered discs too), the PCSX2 and Flycast notes, the MiSTer preset |
| `quirks` | the rules in `app/quirks.js` (Saturn, Sega CD and PC Engine CD leave out `--keepcue`, NAOMI keeps its name) and the `PROFILES` warnings next to them: Zstd and MiSTer for PS2, Dreamcast, NAOMI and PC-FX (and Zstd for every console in the compatibility mode), `data-quirk` ids, more than two notes grouped, the LibCrypt warning until an `.sbi` or `.lsd` is added (including post-ident `.sbi` pairing by Redump name/PS1 serial and redumper `.subcode`), an `.sbi` of another console left out, a set's "Disc 1 of 3" note, CloneCD v2 `[Entry N]`, ImgBurn `.mds` sidecar skip, `.hdi` header refusal, and PS2/PSP emulator disc-swap guidance instead of `.m3u` |
| `database` | `db/mkdb.py` stops when a DAT is missing, keeps the releases the DATs lost, takes corrected checksums |
| `facts` | `scripts/assemble.py` refuses a `db/facts` line with an unknown system, serial or fact, or without a source |
| `archives` | discs in `.zip` and `.7z` archives: the same cards as from their files, at most two discs unpacked at once and none left afterwards, solid blocks, damaged files, cancel and remove, the card of an archive being opened, checksums, resuming, no private storage |
| `zip` | `.zip` input: stored and deflated entries, zip64, entries it refuses, no private storage |
| `pbp` | PS1 `EBOOT.PBP` files: one card per disc, files it refuses |
| `dat` | DAT files: every track matched before converting and after Verify, verified discs named after them, kept for later visits |
| `verify` | Verify on a finished card, the verify-after setting, verify by itself after a helper failed (or lied), the question before results too large for memory |
| `advanced` | the Advanced tab: form, text commands, validation, listtemplates |
| `edge-cases` | missing tracks, lone tracks, duplicates, unsupported files, descriptors and CloneCD images chdman can't convert, truncated images, compressed ISOs (as a CD, not one at all, damaged), ECM images (finding their cue sheet, not one at all, damaged), tracks of the same name in several game folders, cue sheets with unquoted, single-quoted or macOS-style names, DVD/CD switch, cancel, remove, the questions before unsaved results are thrown away |
| `fallbacks` | the self-check that catches a helper which compresses wrongly, no SIMD, no OPFS, memory-only, input staging and page streaming (iOS web views, also of a compressed ISO and an ECM image), single core, helper workers that fail to start or trap (the others, or a second run, finish the job; extract and verify go on), the message when the browser's engine fails again, SIMD vs non-SIMD CD-audio FLAC parity, and warm worker pool reuse, idle-reap, and memory-cap eviction |
| `mobile` | phone layout, thread defaults (the iPhone speed test tries up to 4, and one stored at 1.3.1's limit of 2 is measured again), the fixed-header scrolling used inside iOS app web views, saving through the share sheet (its failure falls back to a download, results too large for it download), the Safari tip in iOS app web views, the Safari fallback for big results in a Home Screen web app |
| `recovery` | results kept from an earlier visit (listed after a reload, saved, deleted), a conversion stopped by a reload, OPFS checkpoint resume after reload (1 and 4 threads, a DVD, a CD and a compressed ISO, byte-for-byte match with native chdman; a source changed in the converted part starts over, one changed after it gives the CHD of the file as it is), where results live in memory (also from `file://`, where Chrome gives no private storage), and which results a reload lost |
| `folder` | writing results into a folder (a fake File System Access folder): a file already there is replaced only if the user agrees, and never deleted by a cancel; a cancel leaves no new file |
| `hosted` | the online version (`web/`), on desktop and emulated phones: manifest, icons, service worker, working offline, opening from its saved copy on a slow network or when the site answers with an error, a copy without `web/`'s files; the Content Security Policy blocks network requests |
| `layout` | 9 screen sizes (from a 320-pixel phone to a 1920-pixel desktop, phones and tablets in both orientations) × light/dark × 5 screens: no horizontal overflow, tap targets under 32 pixels noted; screenshots in `.cache/screens/` |
| `a11y` | axe-core audit of every screen in both themes; serious problems fail |
| `overhaul5` | Target Environment selector across PS2/Saturn/Dreamcast/PC, reversible `DPRC0001` gap/dcgaps layout repairs, 12-check CHD Health Auditor + 1-click `copy --stripmeta` and `-hs 2048` fixes, console folder grouping, ES-DE `<Game>.m3u/` layout, and pre-flight `#collisionDlg` overwrite dialog |
| `overhaul6` | lossless FLAC / extended 24-bit WAV / AIFF and lossy GOG `.ins` + MP3 audio cues, streaming `.7z` archives, Alcohol 120% `.mds`/`.mdf` v1.5 (+PS1 interleaved Q `.sbi`, v2 refusal), DiscJuggler `.cdi` v3.5 (1-session CHD, multi-session DC MIL-CD extract & Flycast 2.8+ CHD), CD+G `TRACK nn CDG` & CloneCD `.sub` `RW_RAW`, CSO v1/v2 & ZSO `--block=2048` from ISO/DVD CHD, and scrubbed Original Xbox `.xiso.iso` |
| `damage` | damaged, cut and mislabelled sources end as an error or a warning, never as a finished CHD: FLAC, MP3, Ogg Vorbis, WAV and AIFF tracks (and healthy ones with odd lengths, sizes and tags that must still convert), `.mdf` without all its sectors, ISO shorter than its volume, a stored zip entry with a wrong CRC-32; 99-track discs with FLAC audio; one BIN of mixed sector sizes against the same disc as separate tracks, on each target that repairs layouts |

`plan/plan.test.js` checks the source plan itself without a browser (`node --test tests/plan/plan.test.js`): random discs, hunk by hunk, against a plain frame-by-frame model of what chdman reads. `plan/stores.test.js` checks what the reader of picked files keeps in memory.

A bug found but not fixed yet can be pinned in the relevant spec with `test.fail(true, 'why')`: the
test passes while the bug exists and Playwright reports it when a fix lands, so the marker can be removed.

Emulated phones use Chromium with phone viewports, touch and user agents; they catch layout and
logic problems but not WebKit-specific rendering.

## Random disc layouts

`layouts/random_layouts.py` makes discs with random track lists (1 to 6 tracks, one file or several, gaps in the
file and outside it, every sector size) and checks the native engine on them: its CHD must be chdman 0.289's byte
for byte, and extracting must give the tracks back. Dreamcast discs come as a `.gdi` and as a Redump cue sheet. With
`--newer build/chdman-0.290`, MAME 0.290's CHDs of them must give the same files and checksums too, and the page's
repair must make 0.289's CHD.

```sh
./scripts/build-native.sh && ./scripts/build-upstream.sh && ./scripts/build-upstream.sh 0.290
python3 tests/layouts/random_layouts.py cd --seed 1 --count 60
python3 tests/layouts/random_layouts.py gd --seed 1 --count 10 --newer build/chdman-0.290
```

A failure names the seed and the disc's number; the same seed makes the same discs.

## Fault tests

`npm run faults` makes, verifies and extracts small CHDs over and over, and breaks something in most runs. A run must end with the right file or with a message that says what went wrong. A wrong file, or a run that never ends, fails.

| Fault | What happens | The run must |
|---|---|---|
| `kill`, `stall`, `trap`, `garble` | a helper is terminated, stops answering, fails in WebAssembly, or sends an answer that can't be | finish with the right file |
| `spoil` | a helper compresses one bit wrongly, and the self-check is on | finish with the right file (or one that chdman 0.289 verifies with the same SHA-1s: some bits don't matter) |
| `unread`, `plain` | helpers can't read the source, or don't | finish with the right file |
| `full` | private storage is full after a random number of bytes | finish, or say so |
| `cancel` | Cancel, at a random moment or right after a checkpoint, then again from the start | finish the second time |
| `reload` | the page reloads during a conversion | finish on the next visit, from its checkpoint if there is one |

Every run also draws its preset (the MiSTer one has a work buffer of 768 hunks, no power of two), an ISO or a CSO, read by the helpers or by the job worker, a hashing worker or none, how far apart checkpoints are, and whether the page is in the background, where it saves one every 256 hunks.

`--seed` repeats the same runs, though not their timing. `--only kill,full` picks faults, `--keep-going` doesn't stop at the first failure and `--html` tests another page. 1,000 runs take about half an hour on two cores. It needs both native chdmans. CI does 60.

## Fuzzing

`./scripts/fuzz.sh` feeds the engine damaged and made-up files under AddressSanitizer: see [`fuzz/README.md`](fuzz/README.md).

## Rewritten loops

`tests/loops/check.sh` runs the inner loops the engine has in a faster form (SHA-1, zlib's match search, libFLAC's predictor), and libdeflate before zlib's inflate, beside MAME 0.289's on the same inputs, and fails if one result differs. It compiles the engine's for the machine it runs on and, if `em++` is on the PATH, for WebAssembly with and without SIMD, because some of the fast forms only exist there and the native test suites never run them. `tests/loops/check.sh 10` takes ten times the inputs. The Rebuild workflow runs it.

## Benchmarks (`bench/bench.js`)

The harness times real UI runs and compares outputs to native chdman. It uses a fresh persistent profile per run. Choose `--browser chromium` or `--browser webkit` and optionally `--phone` for touch emulation. Keep device measurements separate.

```sh
# From the repository root
npm --prefix tests run bench -- --fixtures psp-umd --browser webkit --phone --ops create --presets default,plan,fast,zstd --threads 4 --no-native-timing
npm --prefix tests run bench -- --fixtures bench-psp-96 --ops create,extract,verify --threads 1,4,auto --repeat 5
npm --prefix tests run bench -- --fixtures bench-cd,bench-dvd --cd-mb 64 --dvd-mb 128 --threads 4 --ops create
bash tests/bench/check-huffman.sh
```

Use `--fixtures` to select ordinary fixtures such as `psp-cso` or synthetic UMD images named `bench-psp-` followed by `96`, `512`, `1536`, `mixed`, `pcm`, `random` or `padding`. Large inputs need several GiB of free memory and disk space. They are generated on demand. For a short run use `--quick`. Other options include `--simd on,off`, `--html PATH`, `--label NAME`, `--compare FILE|latest`, `--no-native`, `--no-native-timing` and `--no-verify`. Extraction and verification require native input. Uncompressed CHDs lack the raw checksum required by the verify benchmark.

The benchmark explicitly uses the Universal target so `--presets default` always measures MAME settings. The expected arguments come from the fixture and preset, independently of the page. PSP uses 2,048-byte hunks. Standard output is checked against upstream 0.289. Engine options require `build/chdman-native`. Extraction compares the file set including cue sheets, normalizing cue line endings. Verify checks both readers. `--adaptive --threads auto` enables a benchmark-only experiment that tries one fewer helper after three comparable slow windows and restores the original limit if throughput drops. It leaves product policy unchanged.

Two thirds of `bench-dvd-mixed` is video and archives that are already compressed, as on many games, and `bench-audio` is an audio CD. Use them next to `bench-dvd` and `bench-cd`: skipping hopeless codec trials only shows on the first, and the job worker's own share is largest on the second.

Each row also says where the time went. **Job worker ms/MiB** is what the worker that reads, orders and writes spent per MiB of disc image, waits left out. **Helpers busy** is the share of the run the helpers spent on hunks. In a create it should stay above 90% on discs of a few hundred MB. Lower means they wait for the job worker or are held back. **First hunk** is the time from Start to the first finished hunk. Compare these ratios between machines rather than seconds. They are wall clock times, so with more workers than free cores they include waiting for a core.

Reports go to `tests/.cache/bench/`. JSON includes worker arguments, helper count, storage path, fallback and quota, progress milestones, worker timing, checkpoint and transfer counters, plus selection-to-ready and export timings. RSS is sampled across the browser process tree. Read it separately from WebAssembly heap sizes. Use a quiet machine and interleave candidate and baseline trials.

The Huffman check compiles a temporary differential driver against both the upstream checkout in `third_party/mame` and the fork. To inspect native codec attempts, capacity rejections, winners, exceptions and sampled time in nanoseconds, build with a separate object directory. The default build excludes this instrumentation.

```sh
make -s -C wasm -j4 T=native M=../engine/mame O=../build/obj-profile NATIVE=../build/chdman-profile OPT='-O2 -g0 -DDISCPRESS_CODEC_PROFILE' native
build/chdman-profile createdvd -i tests/.cache/fixtures/frwl.iso -o tests/.cache/profile.chd -hs 2048 -np 1
```

## Slower than the last release? (`bench/compare.js`)

`npm run bench:compare` runs the same 16 conversions, checks and extractions in the last release's page and in `dist/discpress.html`, by turns on the same machine, and compares the times as ratios. A job is slower if both its median and its best time are, by more than 10% and 0.1 s. Those that look slower after three rounds get up to six more before the script says so and fails. Creating a CD, music, 64 MB of the browser's own program file and a DVD covers every preset; the made-up discs alone would hide what real data costs. It also shows how much larger or smaller the files are.

By the times of a page run against itself, one run in 800 fails for nothing, and a page that is 15% slower in everything nearly always fails. 15% in a single job is found about every other time, so look at the table too.

`--base v2.3.1` or `--base page.html` compares with another page, `--only create,audio` runs only some jobs and `--json` keeps the times. All of it takes about ten minutes on two cores. `.github/workflows/speed.yml` runs it on x86 and on ARM when the page changes, and weekly. If a slowdown is meant, say so in the commit: the next release is what later pages are compared with.

## Interaction benchmark

From the project root, generate the synthetic inputs and measure the committed page.

```sh
npm --prefix tests run fixtures -- --bench --cd-mb 64 --dvd-mb 128
npm --prefix tests run bench:ui -- 3
```

The argument is the repeat count. Run this separately from the conversion benchmarks on an idle machine. Use the same fixture sizes and browser version for comparisons. The default loopback port is 4187. Set `PORT` or `DISCPRESS_HTML` to change the server port or page. The fixture and test cache must share a filesystem for temporary hard links.

Each run writes a new `.cache/interactions-*/measurements.jsonl` with page and fixture hashes, CPU, browser version and individual observations in milliseconds. The queue test records the first mutation, identity labels, element count, summary rewrites, long tasks and frame gaps. Target dispatch and two-frame measurements are synthetic. The narrow layout runs in Chromium with 4× CPU throttling. It does not measure iOS hardware. Conversion samples cover cold and cached profiles, including a separate calibration if the short desktop path skipped it. The same-tab sample reruns the cached job using the same source, verifies the output and waits for a successful browser download. Worker sizes are reported wasm heap sizes on return. Process RSS is measured separately by the conversion benchmark. No measurements leave the test browser and local harness.
