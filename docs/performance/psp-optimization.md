# PSP compression and recovery

This report covers Discpress 2.2.0 and 2.3.0 following [the v2.1.1 audit](psp-conversion-audit.md). The Universal target still uses the 2,048-byte PSP layout and the MAME 0.289 codec set. The file format and hosting requirements are unchanged.

## What a user can choose

In v2.2.0 a recognized PSP ISO shows Compression on the ready card. **Universal (MAME default)** keeps the reference output. **Nearly as small, faster** uses the Fast Universal codec plan. **Faster to create** uses Deflate, which usually needs more storage. The last two can produce different CHD files while preserving the original disc data. Other discs retain the control under Options.

In v2.3.0 the [Automatic target](../../README.md#target-profiles) picks the balanced preset for PSP games. All per-disc overrides are under **Options → Compression**. See [Automatic compression on iPhone](#automatic-compression-on-iphone) for the v2.3.0 checks.

Automatic measures 2 KiB PSP data separately for each of these three paths. A 45-day record is valid only for its tuning version, browser identifier, reported logical CPU count, RAM estimate, SIMD support and workload. Incomplete, hidden and interrupted measurements are discarded. A manual thread count takes precedence. During a conversion the time remaining uses up to eight seconds of recent progress and resets after a phase change, backgrounding or resume.

Expand the browser and OS name in **Settings** to check the limits on this device. Auto tests up to four threads on iPhone, eight on iPad and other mobile devices, and sixteen on desktop. When a browser reports limited RAM, Discpress can lower that ceiling and shrink its in-memory buffers. It skips calibration if only one thread fits. Where the browser reports CPU pressure, Discpress can temporarily reduce active compression work without overwriting a measured or manual thread count.

## Physical iPhone checks

The [standard XCUITest suite](../../tests/ios/README.md) passed on an iPhone 17 Pro running iOS 27.3. The signed test host opened the exact offline HTML in WKWebView. CD creation took 3.133 seconds and the 127 MiB DVD took 7.995 seconds, each timed once from Create CHD to completion. Both passed Verify. The DVD download came from the recovered result after terminating and reopening the host. Both downloaded files matched native MAME 0.289 by SHA-256. The mixed queue showed two ready jobs and the missing track shortcut reached Add missing files.

### PSP measurements on the phone

For this comparison a temporary variant of the XCUITest host bundled two unchanged pages and the [synthetic PSP images](psp-conversion-audit.md#generate-the-synthetic-psp-inputs). Each launch used a fresh website data store. The test chose the ISO through the host, tapped Create CHD and downloaded the result into the host's own sandbox. The test recorded the page hash, command, worker duration, actual helper count and progress events. The elapsed time from the tap to completion includes tuning and source checks. It excludes launching the app, selecting the input and downloading the output.

The 97 MiB trials used four helpers, alternating which build went first in each pair. The table shows medians across pairs. For the 513 MiB trial, v2.1.1 ran first and both builds selected four helpers automatically. That single comparison is preliminary.

| Synthetic PSP workload | Pairs | Tap to done, v2.1.1 → candidate | Less time | Worker, v2.1.1 → candidate | Less worker time |
|---|---:|---:|---:|---:|---:|
| 97 MiB Universal | 5 | 4.952 → 4.514 s | 8.8% | 4.751 → 4.311 s | 9.3% |
| 97 MiB Fast Universal | 3 | 2.808 → 2.393 s | 14.8% | 2.608 → 2.182 s | 16.3% |
| 513 MiB Universal, Auto | 1 | 30.745 → 27.638 s | 10.1% | 26.907 → 24.869 s | 7.6% |

[All 18 downloads](psp-iphone.csv) matched their native references by SHA-256. Universal used upstream MAME 0.289 with `-hs 2048`. Fast Universal used the native fork with `--codecplan --libdeflate -hs 2048`. On this particular 97 MiB image Fast Universal took 47% less time from tap to completion than Universal on the candidate. Its file was 1,949 bytes smaller. The size difference depends on the source.

All trials used private storage. Each smaller conversion made three checkpoints. Median binary progress messages fell from 372 to 22 for Universal. The large job kept all 16 checkpoints, reduced binary progress messages from 2,068 to 120 and avoided returning 335,601,664 bytes of already available input to the coordinator. Low Power Mode was off. The phone reported nominal thermal state at the beginning and end of each run. These measurements cover local WKWebView conversions on one phone. The host and runner were removed after testing.

## Desktop comparisons

Five pairs per row on the same Apple M6 host with four helpers. Each pair alternated which build ran first. These are medians. [All 40 measurements](psp-optimization.csv) include the slower runs. The baseline is the v2.1.1 artifact at `f31c2b4`. The candidate readings were collected after the final codec rebuild, before the final recovery and diagnostic refinements.

| Synthetic input | Browser and interval | v2.1.1 | Candidate | Less time |
|---|---|---:|---:|---:|
| 513 MiB PSP, Universal | WebKit 27.2, worker | 14.753 s | 13.134 s | 11.0% |
| 97 MiB PSP, Fast Universal | WebKit 27.2, worker | 1.624 s | 1.342 s | 17.4% |
| 127 MiB PS2 DVD, Universal | Chromium 159, running to done | 3.102 s | 2.939 s | 5.3% |
| 71 MiB mixed CD, Universal | Chromium 159, running to done | 1.421 s | 1.414 s | 0.5% |

The PSP runs used persistent private storage and an iPhone viewport in desktop WebKit. The worker interval excludes device tuning and the initial source fingerprint. The Chromium controls include those setup steps when applicable. Compare within rows. All PSP downloads matched the [recorded native hashes](psp-v2.1.1.csv). Every CD and DVD download was compared directly with upstream chdman. These desktop timings measure neither Safari on an iPhone nor iOS memory limits.

On the larger PSP workload the median helper payload was 44,924,883 bytes. The writer reused 335,601,664 bytes of stored data it already owned. These are cumulative buffer transfers, not a reduction in peak RAM. The median was 66 binary progress events versus 2,310 in the original diagnostic run. The original and candidate measurements both include 16 checkpoints. The initial exception and transfer changes alone improved the median by less than 1% on Universal. The larger timing gain appeared with the tree and FLAC changes.

## Why the engine is faster

- Huffman builds small histograms in stable weight buckets. The existing comparison handles wider distributions. Two queues merge leaves and parents while retaining the original precedence of equal weights. The exact sum of the tree bits and histogram-weighted code lengths lets the encoder stop before writing a losing payload. The [differential test](../../tests/bench/check-huffman.sh) compares 3,328 inputs to upstream, including exact capacity and a one-byte short buffer.
- Each single-threaded wasm instance caches one FLAC Tukey window of at most 2,048 coefficients. It requires identical length and shape. The original math, stream resets and endianness trials remain in place.
- Expected output exhaustion returns a sentinel. Unexpected errors still propagate. A native profiling build on the 97 MiB input recorded 42,074 attempts per slot and zero thrown codec errors. The LZMA, Deflate, Huffman and FLAC slots declined 39,124, 41,064, 34,588 and 41,250 trials respectively. A declined trial and a losing completed trial are different counts. The profile is compiled out of ordinary builds.
- The coordinator validates batch IDs, slot choices, lengths and ownership before invoking wasm once per batch. Stored and probable-duplicate markers stay distinct. A duplicate miss still goes through the ordinary compressor. The first committed hunk, transfers, per-helper work, heap sizes, oldest request, checkpoints, flush and setup are aggregated locally. Settings → Troubleshooting → Screen info includes counters for the last conversion, without file names or source contents.

## Failure behavior

| Condition | Response |
|---|---|
| Helper drops a reply | Probe after at least five seconds or ten times the recent 95th percentile, capped at 60 seconds. Allow a second interval. Quarantine the helper and replay a batch at most once. A pong alone cannot replace a result. |
| Hidden tab, suspended coordinator or blocked folder | Reset deadlines and grant fresh grace. Synchronous work gets a visible warning after 30 seconds and remains cancelable. |
| Repeated loss or engine trap | Retry once with fewer workers and verify the resulting CHD. A missed deadline can reuse a flushed prefix only after validating the source and arguments. A trap forces a fresh run. |
| Out-of-order CSO or ZSO | Validate ownership, lengths, flags and total payload. Limit outstanding and ready batches together to twice the helper count, at most 16 MiB of block payload. |
| Storage or memory pressure | Reserve space for held results, the current job, worker heaps, reorder buffers and checkpoint bookkeeping before staging. Reap idle workers and reject an unsafe input copy. The budget is an estimate. It cannot guarantee survival under OS memory pressure. |
| Completion interrupted | Write a bounded CRC-protected completion record after closing the files. Validate identity, sizes and CHD headers before clearing the alternating checkpoints. If publication fails, the page keeps the output accessible and asks for immediate saving. |
| Reload with missing localStorage | Scan inactive OPFS sessions for completed files and per-slot save acknowledgements before considering checkpoints. Retain ambiguous data on read errors. A memory-only result still requires saving before leaving. |

## Validation and rollout

The candidate used for the iPhone measurements and the following checks had SHA-256 `91f1a8b79eaea4a9e9ef03b1ab26dbba2c1e1244f19922994a21174f9e248e05`. These measurements predate the device summary and memory-aware automatic settings.

- The full Playwright run passed 526 tests with 21 environment-specific skips. It covered desktop Chromium, file URLs, emulated iPhone and Android, and layout checks. A follow-up run including WebKit, the duplicate batch test and a simulated final flush failure passed 24 tests with four private storage skips. The native AddressSanitizer and UndefinedBehaviorSanitizer suite passed all 41 cases on macOS with leak detection off.
- In persistent WebKit, all five compressed PSP presets produced the expected native bytes. CSO creation, extraction and verification passed. Universal matched upstream on the random, PCM, repeated padding and mixed fixtures. Interrupting the 97 MiB job and resuming from hunk 16,384 produced the same bytes as the uninterrupted reference. A completed result remained downloadable after session writes failed.
- Ten consecutive 14 MiB conversions produced the same download. The combined reported WebAssembly heaps held at 96,141,312 bytes with four helpers and a coordinator. All five workers exited after the shortened idle interval. This measures linear memory and worker lifetime. WebKit can run processes outside the sampled process tree, so the RSS sample cannot establish peak device memory.
- On a fresh profile, Auto selected four helpers for each of the three 97 MiB PSP workloads. Setup took about two seconds each, including calibration. A separate 1,537 MiB run took 46.72 seconds including setup. The worker took 43.99 seconds with 48 checkpoints. The first and last quarters took about 10.9 and 10.5 seconds, respectively. No sustained slowdown triggered the experimental reduction. The download matched upstream.
- A scheduling check on the 97 MiB fixture tried 16, 32 and 64 hunks with one and two batches in flight per helper. All twelve Universal and Deflate downloads matched their references. The current 64-hunk, two-batch configuration had the lowest observed time for both presets. These single runs only screen for regressions. The desktop comparison table above reports the repeated trials.

[Benchmark commands and the optional native profiler](../../tests/README.md#benchmarks-benchbenchjs) use synthetic input. The experiment that reduces helpers based on sustained throughput is confined to the benchmark. One high-end iPhone provides limited evidence for setting concurrency limits across devices. Keep the current iOS caps until there are comparable results on lower-memory phones and iPads. Safari, Home Screen, cloud storage and system share-sheet behavior need separate checks.

### Automatic settings validation

The automatic settings tests used the pre-release build at `57bc1e4` with SHA-256 `9bf92e1b7fe6873cf7b303999f07599349386b690b1bb52d7a6c9ca3b89b5c8d`. The full suite passed 542 tests with both native references. The 22 skips covered 12 private-storage recovery cases on file URLs and 10 iOS-only cases on Android. A separate run of the device and smoke tests passed 62 checks across Chromium, Firefox, WebKit and iPhone emulation in WebKit.

The [device tests](../../tests/ui/device.spec.js) supply simulated hardware hints to the real app. With eight reported logical CPUs and 1 GiB of reported RAM, Auto dispatched two compression helpers and produced the same PSP CHD as upstream. The tests also exercise hidden hardware hints, CPU pressure, restored defaults and invalidation of a saved measurement after the RAM estimate changes.

The same offline build passed a wireless XCUITest on an iPhone 17 Pro running iOS 27.3. The temporary WKWebView host reported four logical CPUs and no RAM estimate. Discpress selected the iPhone budget of 1,024 MiB, WebAssembly SIMD and private browser storage. The CD and DVD checks took 3.135 s and 8.074 s respectively, including calibration. Both passed Verify. The DVD was recovered and downloaded after relaunch. The mixed queue and missing-file shortcut also passed.

An extra test used the synthetic 97 MiB PSP ISO twice with Universal and automatic settings. Calibration measured 8.59, 14.06, 16.80 and 18.69 MiB/s of test data at one through four threads. All four workers processed batches in both conversions. After relaunch, the cached PSP measurement retained its original timestamp and samples.

| PSP run | Tap to completion | Compression worker |
|---|---:|---:|
| First use with calibration | 6.513 s | 4.398 s |
| After relaunch with saved calibration | 4.655 s | 4.449 s |

These are single observations in WKWebView. The second run saved time during setup. All four downloads matched native MAME 0.289 by SHA-256. Both temporary apps were confirmed absent after the run.

The v2.2.0 release file has SHA-256 `76782e1773a04460c5237b1d9263b9ccbeec655b85b1ad12b0f27e9b5840de74`. Its only difference from the automatic settings test build is the embedded version number.

## Automatic compression on iPhone

For v2.3.0 we ran the offline HTML in a temporary WKWebView host on an iPhone 17 Pro running iOS 27.3. A local extension of the [XCUITest suite](../../tests/ios/README.md) added a synthetic PSP game and a generic ISO. It recorded the selected preset, the worker arguments and the downloaded file hashes. Target, CPU threads and storage stayed on Automatic. Discpress used four compression threads and private browser storage.

| Synthetic image | Automatic choice | Tap to done | Worker time |
| --- | --- | ---: | ---: |
| PlayStation CD | Balanced | 3.131 s | 0.070 s |
| PS2 DVD, 127.2 MiB | Balanced | 6.166 s | 2.933 s |
| Generic ISO | Universal | 3.203 s | 0.138 s |
| PSP game, 97.1 MiB | Balanced, 2,048-byte hunks | 4.286 s | 2.174 s |
| Same PSP image after relaunch | Balanced, 2,048-byte hunks | 2.335 s | 2.131 s |

Each first run started with fresh website data. The second PSP run reused the recorded four-thread calibration. Each time is a single observation excluding verification and export. Both PSP runs produced the same 67.7 MiB CHD. The time difference includes the initial speed test, so it cannot measure the difference between presets.

All five results passed verification on the phone. The four balanced downloads matched the native Discpress engine byte for byte, and both disc checksums matched MAME 0.289. The generic ISO output matched stock chdman byte for byte. The PS2 download was recovered after relaunch. The mixed queue also passed the missing-track navigation check.

The tested page had SHA-256 `7685b97c98e00b9d3b2b96d9895ee6a36ef8aaa0ffdb4e3db613027653bcfbbb`. Replacing only the version string with `2.3.0` reproduces the release page, SHA-256 `688ca5307b84a7004e45c0be5572983639b208afb1e6adb87c3c6eff15ac1395`.

## Choosing the automatic PSP preset

The Automatic target uses the balanced codec plan for PSP games. To compare the two encoders independently of detection and calibration, the benchmark fixed four threads and ran each preset three times. This follow-up used a synthetic 97.1 MiB PSP ISO in WebKit 27.2 with phone emulation on an Apple M6 Mac.

| Preset | Create times (seconds) | Median | Output size relative to input |
| --- | --- | --- | --- |
| Universal | 2.539, 2.549, 2.580 | 2.549 s | 69.77% |
| Balanced | 1.390, 1.396, 1.403 | 1.396 s | 69.76% |

Balanced took 45% less time on this image. Both presets matched their native references byte for byte. Results vary with the game and hardware. The [mobile tests](../../tests/ui/mobile.spec.js) also run a PSP conversion using the automatic choice and check the disc hashes against stock chdman.

```sh
npm --prefix tests run bench -- --fixtures bench-psp-96 --browser webkit --phone --ops create --presets default,plan --threads 4 --repeat 3 --no-native-timing --label automatic-psp
```
