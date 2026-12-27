# Discpress on iPhone and iPad: what limits it, and the plan

Originally researched 2026-09-28 (iOS 26/27, Safari 27.0); **living status updated for Discpress v2.0.1**. Four historical research reports sit next to this file; every research claim below links to one of them, and they cite WebKit source (file:line), Apple and WebKit documents, and 2026-09-28 measurements. This file is the single source of truth for current iOS status and measurements:

- [export.md](export.md): every way a web page can hand a large file to the Files app, from WebKit's source.
- [limits.md](limits.md): memory, WebAssembly, storage, picked files and background limits.
- [hosting.md](hosting.md): serving Discpress over https (GitHub Pages and others) and as a home-screen web app.
- [apps-and-native.md](apps-and-native.md): HTML viewer apps, a-Shell, a native wrapper app, a native chdman.

## Testing on a physical device

The default is [XCUITest with the bundled offline page](../../tests/ios/README.md). Run `npm --prefix tests run test:ios` from the repository root on a Mac. The temporary WKWebView host exercises real iOS WebKit, conversion, private storage and downloads. Use Safari or the installed web app separately for browser-specific and Home Screen behavior. The test host is never distributed.

## What happened

A user converted Crisis Core (PSP, a 1.6 GB `.iso`) on an iPhone in Sitecase, an App Store app that shows local HTML files in a web view. The page reported "Large files OK" (it has private disk storage there), identified the game by its checksum and made a 1.03 GB CHD in 1 min 42 s. Then the result could not leave the app:

1. **"Save to Files"** (the share sheet) closed Sitecase.
2. **"Download"** (added in PR #11 for results over 512 MB) showed "Erreur: Chargement du cadre interrompu" (Frame load interrupted).

## What the research found

**There are only two ways out of a web page into Files on iOS, and inside a viewer app like Sitecase neither works for large files.** ([export.md](export.md))

| | Safari | Home-screen web app | Viewer app (Sitecase) |
|---|---|---|---|
| Share sheet (`navigator.share` with files) | Works, but **the whole file is copied into memory 3 to 4 times**, once in the host app itself; files ≥ 4 GiB are refused | Same | Same: a 1 GB CHD gets the host app killed |
| Download (`<a download>` of the OPFS file) | **Streamed from disk to disk in 512 KiB pieces, no size limit**; lands in Files → Downloads | Unreliable (an "Open in…" card on iOS 18.4; unverified on 26) | **Only if the app implements WebKit downloads** (`WKDownload`, iOS 14.5+). Sitecase doesn't: error 102, "Frame load interrupted" |
| Save pickers (`showSaveFilePicker`) | Not in WebKit (position: oppose) | — | — |
| Service-worker download | Works from 15.4 (streamed), needs https | Unverified | Disabled for ordinary apps |

A page can't tell in advance whether downloads work; the best hint is an iOS user agent without the `Safari/` token (a web view), which the page already uses for its layout.

**iOS Safari can't run a local HTML file.** Tapping it in Files shows a Quick Look preview without JavaScript, Safari isn't offered to open it, and `file://` doesn't open. That's why the README used to send iPhone users to viewer apps; it now sends them to the online version in Safari. ([hosting.md](hosting.md) §1)

**So the page has to be served from https for iPhone users to use Safari.** GitHub Pages is free, can be deployed from the existing release workflow, and needs no special headers, since Discpress uses no SharedArrayBuffer. Added to the Home Screen, it runs as a web app, and on iOS 26 every site added there opens as a web app by default. Home-screen web apps are exempt from Safari's 7-day storage deletion and can get persistent storage. ([hosting.md](hosting.md))

**Other iOS limits a 1–4 GB conversion runs into** ([limits.md](limits.md)):

- **Memory.**
  - The page and all its workers share one process. iOS kills that process at about 1.5 GB on iPhones (reports range from 1.5 to 3 GB), with no warning to the page. Safari reloads the tab; a viewer app reloads the page once, then shows it blank.
  - Up to iOS 17, all wasm heaps and ArrayBuffers together get 2 GB of address space, even on an 8 GB iPad.
- **WebAssembly.**
  - iOS 18+ gives fast memory to only 3 wasm instances per process. The others are bounds-checked, and each `memory.grow` copies the whole heap.
  - Every iPhone reports 4 cores (2 performance cores).
  - Discpress starts each heap at 16 MB and grows it, and allows up to 8 threads on touch devices, 4 on iPhones (`iosThreadCap` and `Tuning.cap` in `app/ui.js`).
  - Lockdown Mode turns WebAssembly off entirely.
- **Background.**
  - Once the page is hidden (screen lock, app switch), WebKit freezes it within 20 s, workers included, and a frozen process is a prime target for being killed.
  - Screen Wake Lock works in Safari 16.4+, and in home-screen web apps from 18.4.
- **Storage.**
  - OPFS with synchronous access handles works from 16.4.
  - Quotas: 60% of the disk per origin in Safari, 15% in other apps.
  - Safari deletes a site's storage after 7 days without a visit.
  - In viewer apps, every `file://` page shares one origin.
- **Picked files.** iOS copies each picked file into the host app's temporary folder, and it can be deleted while the page still reads it. That is a plausible cause of the "worker can't read the file" failures already seen in viewer apps.
- **After a reload.** Originally Discpress deleted the previous session's files in private storage (`Store.cleanupStale`), losing finished unsaved CHDs and interrupted progress. (Fixed since: `Recovery` in 1.3.1 kept unsaved results, and v2.0.0 added crash-resumable OPFS checkpoints; see Phase 2, step 4.)

**Routes other than Safari** ([apps-and-native.md](apps-and-native.md)):

- **iCab Mobile ($2.99)** opens local HTML, supports `blob:` downloads (10.4+) and shows its downloads in Files. Every step is documented, but the whole chain is untested with a 1 GB file.
- **Sitecase is actively maintained** (v2.3.3, 2026-09-27; contact on sitecase.io). Adding downloads is about 30–100 lines in the app (an estimate: [apps-and-native.md](apps-and-native.md)).
- **A thin native wrapper app** (WKWebView plus downloads into a Documents folder visible in Files) is 200–400 lines of Swift. It costs $99 a year for the App Store or TestFlight, with a review risk under guideline 4.2 ("repackaged website").
- **A fully native chdman app** would be the fastest, since the engine builds natively from `engine/`, but it means 1–3 weeks of UI work. No iOS app creates CHDs today.
- **a-Shell (WASI build)** is feasible but slow: every read and write crosses a text bridge, it runs single-threaded, and the app must stay in the foreground.
- **Rejected:** iSH and UTM (too slow), Shortcuts (can't do it), and "save in parts" (joining the parts needs a terminal).

## Current v2.0.1 measurements

- **Single-file payload (`dist/discpress.html`):** **3,337,926 bytes** (3.34 MB / 3.18 MiB); **2,140,275 bytes** (2.14 MB) after `gzip -9` (~46,700 uncached loads per 100 GB/month on GitHub Pages).
- **WebAssembly function sizes (WebKit bug 304810 watch):** `build/chdman.wasm` has **1,753 functions**, max **32,884 bytes** (0 over 40 KB); `build/chdman-nosimd.wasm` has **1,754 functions**, max **32,229 bytes** (still below the 40 KB+ trigger in the bug 304810 repro).

## Plan

### Phase 0: in PR #11 & refined in v2.0.0 (done)

- An identified PSP game is a DVD CHD, and the other type moves into Options.
- On iPhone and iPad, results over `SHARE_MAX` skip the share sheet and download instead: **512 MiB** in Safari/WKWebView and **256 MiB** in Home Screen web apps (`SHARE_MAX = (iosHomeApp ? 256 : 512) * 1048576` in `app/ui.js`), since Home Screen web apps have tighter Jetsam budgets.
- In Home Screen web apps, `<a download>` targets a hidden `<iframe name="dl-sink">` (`app/index.html`) so failed standalone downloads don't hijack the page, inputs larger than `SHARE_MAX * 1.4` show an upfront Safari tip, and iOS does not mark `<a download>` saved immediately so unsaved results stay recoverable.

### Phase 1: an https copy for Safari (the main fix): done

**Status.**
- `release.yml` has a `pages` job that publishes the release file as `index.html` at https://powerbeef.github.io/discpress/, next to `web/` (`sw.js`, `manifest.webmanifest`, icons) and `discpress.html.sha256`, which the release also carries.
- The page adds the manifest, the PNG touch icon and the service worker only when served over https, so the file stays the same everywhere.
- The Content-Security-Policy with `connect-src 'none'` is in `app/index.html`.
- In an iPhone/iPad app's web view, a notice (`#iosTip`) points big games to the online version.
- README and Help send iPhone users to Safari.
- Tests: `tests/ui/hosted.spec.js`, `tests/ui/mobile.spec.js`.
- The service worker that shipped (`web/sw.js`, `web/README.md`) is network first, not the cache-first design of [hosting.md](hosting.md) §3.3: it takes over at once (`skipWaiting()`, `clients.claim()`), a new release reaches the next visit, and its saved copy answers after 4 s on a slow network or when the site answers the page with an error. It never reloads an open page, so a running job is left alone.
- Pages is set up (Settings → Pages → Source: GitHub Actions). The `pages` job deploys a release there only when its tag is the newest version (`scripts/newest-release.sh`); re-running an older tag fixes its release and leaves the site alone.

The plan as it was:

1. **Publish the release file** byte for byte on GitHub Pages as `index.html`. Deploy it from a second job in `.github/workflows/release.yml` (a separate workflow triggered by the release would never run: [hosting.md](hosting.md) §2.1). Then:
   - enable Pages with source "GitHub Actions";
   - give the `github-pages` environment an allowed-tag rule for `v*` (superseded: a tag's run reruns itself on `main`, which the environment allows; `web/README.md`);
   - optionally add a custom domain. `powerbeef.github.io` is shared with every other PowerBeef project site, and so is its storage.
2. **Keep "nothing is uploaded" checkable.** Add a `Content-Security-Policy` meta tag with `connect-src 'none'` to `app/index.html` (it covers both the file and the hosted copy), and publish the file's SHA-256 with each release so anyone can compare the hosted copy.
3. **Make it an offline home-screen web app.** Add a manifest, icons and a small service worker that caches the one file and switches to a new version only when no job is running (superseded: the worker that shipped is network first and takes over at once, see Status above and `web/README.md`). The single-file download stays the main release for desktop and Android.
4. **In the page:**
   - in a viewer app, show a notice up front: large results can't be saved in this app; open the hosted copy in Safari instead;
   - in Safari, results over `SHARE_MAX` download (512 MiB in Safari/viewers; lowered to 256 MiB in Home Screen web apps in v2.0.0);
   - the Help page and README get new iPhone instructions: "open it in Safari, or add it to your Home Screen".
5. **Test on a device** (checklist below), including downloads from a home-screen web app.

### Phase 2: making big jobs survive on iOS (engine and page): done, except as noted

**Status (updated for v2.0.1).**
1. **Threads:** the speed test decides, as on other devices, trying at most 4 threads on iPhones (`iosThreadCap` in `app/ui.js`) and 8 on iPads.
   - **1.3.1** capped iPhones at 2 threads and iPads at 4, following the research, before measuring on a device.
   - **1.3.2** reverted this. Threads were not what closed Sitecase: the share sheet was. An iPhone 17 Pro converted the 1.6 GB PSP game in 1 min 42 s without the cap. A thread costs about 16 MB of memory, and the speed test runs on the device, so it already picks fewer threads where more don't help.
   - A stored speed test that stopped at the old cap is run again.
2. **Heaps:** not needed. Measured in the page (bench CD and 1 GB DVD, every preset): a helper's heap never grows past its initial 16 MB, and the job worker's peaks at 23–40 MB. Growth copies are small and rare.
3. **Wake lock:** already there. It is taken when a job starts and again whenever the page becomes visible. The Help page now says what iOS does when the phone is locked.
4. **Recovery & OPFS checkpoints:** done (`Recovery` in `app/ui.js`, `setupCheckpoint` in `app/worker/job.js`, `tests/ui/recovery.spec.js`). A record in `localStorage` tracks finished results not saved yet and active checkpoints. During OPFS conversions, v2.0.0 writes dual-buffered checkpoints (`ckpt.log`, `ckpt.0`, `ckpt.1`) every ~32 MiB of output (~16 MiB when unplugged below 25% battery) and urgently on `pagehide`/`visibilitychange`. After a reload or Jetsam kill, `Store.cleanupStale` preserves both unsaved results ("From your last visit") and valid checkpoints ("Resume interrupted conversion" with `% saved`). Because picked file handles don't survive a reload ([limits.md](limits.md) §1.3), re-adding the original source files fingerprint-matches the checkpoint and offers **Resume CHD** to finish byte-for-byte. (Jobs killed before the first checkpoint, or in memory-only mode, are named with "Add its files again to start over.")
5. **Staging inputs in viewer apps:** not done. The 1.6 GB job read its input for its whole run in Sitecase, and a copy would double the time and disk space of every job. The existing fallback remains: the page streams an input the worker can't read.
6. **Messages:** done. Lockdown Mode gets its own message, and a share-sheet read failure ("error while reading" in the `AbortError`'s message) is no longer taken for the user closing the sheet: for a single result since 1.3.1 (`saveOutput` in `app/ui.js`, which then downloads the file instead), for "Save all" since 1.8.2 (`downloadMany`).
7. **v2.0.0–v2.0.1 mobile & runtime resilience:**
   - **Warm worker pool reaping:** workers are reused across sequential jobs for zero reload overhead, idle-reaped after 20 s on mobile (60 s on desktop), evicted immediately when memory exceeds caps, and reaped on `pagehide` (`Engine.reapPools` in `app/ui.js`).
   - **Thermal & battery awareness:** on phones and tablets with `PressureObserver` (Chromium on Android), one helper rests after each 30 seconds of unbroken `critical` CPU pressure, never below half of them. Computers ignore it: Chromium reports plain CPU use, and a conversion fills the CPU on purpose. Low battery (`<25%` unplugged via `navigator.getBattery()`) halves the checkpoint stride to 16 MiB.
   - **Standalone PWA storage persistence:** installed Home Screen / standalone web apps automatically call `navigator.storage.persist()` on startup when OPFS is available (`Store.init` in `app/ui.js`).
   - **Worker-side OPFS archive unpacking:** `.zip` and `.7z` unpacking runs in a worker using OPFS `createSyncAccessHandle()`, unblocking iOS 16.4–25.x without needing `createWritable()` (only persistent custom DAT storage in `DatStore.save` uses `createWritable()`).

The plan as it was:

1. **Threads.** Cap iOS WebKit at the job worker plus 2 helpers on iPhones (3 fast wasm memories, 2 performance cores); on iPads, go by the reported cores. Measure first: time and peak memory for a DVD at 1, 2 and 3 threads on a device.
2. **Heaps.** Give each worker a heap that doesn't grow: measure the peak per role and codec list, then start at that size. Growing a bounds-checked heap copies it.
3. **Keeping the phone awake.** Take a Screen Wake Lock when a job starts and again whenever the page becomes visible, and say that locking the phone or switching apps pauses the job and may stop it.
4. **Recovery after a reload.**
   - A job leaves a "running" marker in storage.
   - After a reload, the page says the job was stopped and offers to start it again. (Shipped in 1.3.1 as a notice; upgraded in v2.0.0 to OPFS checkpoint resume once source files are re-added: see Status above.)
   - Finished CHDs that weren't saved yet stay in private storage and are listed, instead of being deleted (`Store.cleanupStale`).
   - Saved results are deleted, as Safari's 7-day rule would delete them anyway.
5. **Inputs in viewer apps.** Copy picked inputs into private storage at the start when running in a web view, so iOS deleting its temporary copy can't break a job; check `estimate()` for the input plus the output.
6. **Clear messages.**
   - "WebAssembly is turned off (Lockdown Mode)".
   - A share-sheet read failure (`AbortError` with its own message, e.g. for files ≥ 4 GiB) reported as such, not taken for the user closing the sheet.

### Phase 3: outreach and alternatives (no code)

1. Ask the Sitecase developer to add downloads. The request would describe `shouldPerformDownload` → `.download`, a `WKDownloadDelegate` writing to Documents, and `UIFileSharingEnabled`/`LSSupportsOpeningDocumentsInPlace`. With that, Sitecase would work as is.
2. Test iCab Mobile end to end with a 1 GB result. If it works, list it in the README as the app to use for the downloaded file.

### Phase 4: only if there is demand

- A thin wrapper app: WKWebView, downloads to Documents shown in Files, TestFlight or App Store.
- Later, a native chdman app built from `engine/` (multithreaded, can keep working in the background on iOS 26).
- An a-Shell WASI build only as a curiosity.

## WebKit's WebAssembly compiler: "Out of bounds memory access"

A conversion in Playwright's WebKit once failed with "Multi-core compression failed (Out of bounds memory access (evaluating 'M._wasm_helper_compress(…)'))". Investigated (2026-09-30) with Playwright's Linux WebKit builds, the JSC options that force its optimizing tier early (`JSC_thresholdForOMGOptimizeAfterWarmUp=10` and the like, passed as environment variables), and the same PSP conversion in each:

| WebKit build | Normal settings | OMG tier forced early |
|---|---|---|
| 2024-09-25 (about Safari 18.0) | PSP and PS2 DVD conversions fail every time, 1 thread too | 24 of 24 fail |
| 2025-04-14 | | 0 of 24 |
| 2025-09-30 (about Safari 26.0) | rare | 11 of 54 fail or crash the page |
| 2026-01-14, 05-04, 07-20, 09-01 | | 0 of 24 each |

- Both are JSC bugs in its optimizing tier (OMG), not in the page. Every failure was a WebAssembly trap or a crash of the page's process, never a wrong CHD. The 2024 bug needs only OMG; the 2025 one needs OMG, the SIMD build and concurrent compilation together (without any of them: none in 40). Not memory: bounds-checked or mixed fast memories changed nothing. WebKit bug 316918 (SIMD inlined into non-SIMD code) is one such fix, but turning OMG inlining off didn't stop the 2025 crashes.
- These are x86-64 builds; iPhones and Apple silicon Macs compile with JSC's ARM64 backend, where the same bugs may or may not exist. A PSP or PS2 ISO converted on iOS 18.x and on early iOS 26 would tell.
- What the page does (`app/worker/`, `app/ui.js`): a helper that traps is dropped and the others do its batches (the job worker keeps each batch until it is answered; with none left, extract and verify decompress in the job worker). A conversion whose helpers all fail, or whose job worker traps, runs once more from the start. Both give the same CHD, since compression is deterministic. When the second run fails too, the error says it is the browser's fault and to update it (on iOS: iOS; on a Mac: Safari, or another browser). A crash of the whole page can't be caught; Recovery reports it after the reload.
- Tests: `DEBUG.failHelpers` (`'one'`, `'all'` or `'always'`) makes helpers trap like this (`tests/ui/fallbacks.spec.js`); `'lie'` makes the first one answer for other hunks than it was given (`tests/ui/verify.spec.js`).

## The blurred top of the Home Screen web app (iOS 26)

Since iOS 26, a Home Screen web app gets the Liquid Glass "scroll edge effect": a blur the system draws over the top of the page, the status bar and about 40pt below it, which covered our header (logo, name, Settings). No CSS property or meta tag turns it off, and taking the backdrop filter off the header didn't either. WebKit skips it when the page has a box at that edge it can take a colour from (`LocalFrameView::fixedContainerEdges`). From the element 4px below the middle of the top edge, it looks for the first `position: fixed` or `sticky` ancestor at least 90% as wide as the viewport (and not more than 5% taller than it), and for a plain `background-color` on a box taller and wider than 10px on the way. A `backdrop-filter` on the way makes the edge glass. Found, the status bar takes that colour; not found, the blur.

So in the app layout (`mode-shell`: Home Screen apps and app web views) the header is `position: sticky; top: 0`, with its solid background and no backdrop filter. Nothing scrolls it there (the page scrolls in `#scroller` below it), so it looks the same on every device. In Safari tabs and other browsers (`mode-doc`) the header was already sticky, and its frosted background is intended. `tests/ui/mobile.spec.js` replays WebKit's rule for both.

## Device test checklist

On an iPhone (4 GB and 6+ GB if possible) and an iPad, iOS 18 and 26:

- [ ] Safari, hosted copy: 1.6 GB PSP ISO → CHD → Download lands in Files → Downloads. Note the time and whether Safari asks first.
- [ ] Home-screen web app: the same, including whether the download works or shows the "Open in…" card.
- [ ] Safari with the screen locked mid-job: does the job pause and resume, or is the page reloaded?
- [ ] A 4 GB PS2 DVD at 1, 2 and 3 threads: time, and whether the page is reloaded (memory).
- [ ] Sitecase: a small result (under 512 MB) through the share sheet still works.
- [ ] iCab Mobile: open the file, convert, download 1 GB, find it in Files.
- [ ] On iOS 18.x and on the first iOS 26 releases: a PSP and a PS2 DVD ISO at the default threads. Do they finish, or say that the browser engine failed (see above)?
- [ ] Home Screen web app on iOS 26: the header (logo, name, Settings) is sharp, and the status bar has the page's colour.

## Decisions

1. **GitHub Pages:** yes, at `powerbeef.github.io/discpress/` (no custom domain for now).
2. **Phase 2:** yes.
3. **Who contacts the Sitecase developer:** open.
4. **A wrapper app later?** Open ($99 a year, and App Store review).
