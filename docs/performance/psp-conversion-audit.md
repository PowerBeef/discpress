# Discpress 2.1.1 conversion engine audit

**Decision** — Keep Universal byte-compatible. Make the existing speed choices easier to find, fix recovery and worker failures first, then optimize the measured codec and data movement costs. Keep the 2,048-byte PSP layout.

This review investigates slow **compression** on iPhone and iPad, particularly PSP ISO → CHD. It covers [v2.1.1 at f31c2b4](https://github.com/PowerBeef/discpress/tree/f31c2b4ce2efe8f5bac49b0b7931b79c539a3a87) and compares v2.1.0 at `97ef0cb`. It changes no app, engine, preset or release artifact. [Individual PSP runs and output hashes](psp-v2.1.1.csv) · [Reproduction](#reproduction) · [Implementation plan](#implementation-plan)

## What to try today

1. For a balance of time and size, use **Target → Fast Universal**, or **Options → Compression → Nearly as small, faster** for just one disc. Both use the codec plan for a PSP ISO.
2. For the shortest creation time, try **Options → Compression → Faster to create**. It uses Deflate for PSP. Size depends on the disc. Both choices preserve the ISO data and change the CHD file bytes. Keep **Universal** when exact reference output matters.
3. If every conversion is unusually slow, check **Settings → CPU threads for compression**. With Auto selected, use **Measure again** once in the foreground on an idle device. Leave the page visible, save each important result promptly, and retain the ISO until the CHD verifies. Avoid forcing a higher thread count on the strength of a Mac benchmark.

## Findings in order of impact

- **Codec selection dominates sustained time in this workload.** A 513.05 MiB synthetic PSP ISO took 14.80 s with Universal, 8.56 s with Fast Universal and 1.75 s with Faster to create at four workers. On this input the latter added 0.85 MiB. A separate experiment isolates most of the Fast Universal gain to the codec plan.
- **There is a plausible persistent slowdown path.** When two calibration helpers silently failed to participate, Auto stored a single-thread result and retained it across reload. A separate sweep took 9.12 s at one thread versus 2.82 s at four on a 97 MiB ISO. There is no evidence that this specific failure occurred on the user's phone.
- **Two reliability failures were reproduced.** A missing first worker response blocked forward progress. A failed record of a finished result caused cleanup on reload to discard that unsaved browser copy. Neither test affected original files.
- **No broad v2.1.1 slowdown appeared here.** The tagged releases share the worker, engine, wasm sources and build script. Their 97 MiB PSP worker medians at four threads were 2.836 s in 2.1.0 and 2.820 s in 2.1.1. This small difference is inside observed variation. Desktop CD and DVD results also track the [previous review](../performance-plan-2026-12-11.md#conversion-throughput).
- **Measurement boundary.** All new runs used the Mac. Playwright WebKit exercises mobile browser behavior and Discpress's device policies. It cannot establish physical Safari throughput, sustained thermal throttling, memory pressure, background survival or a device-specific regression. No physical device was used. No actual game image was used.

## Measured performance

### PSP creation on the release page

Apple M6, 12 logical CPUs, 16 GiB RAM, arm64 macOS. WebKit 27.2, Playwright 1.65.1. Fresh persistent browser profile for each trial. The phone profile used the iPhone 15 Pro descriptor, the tablet profile used iPad Pro 11. The phone profile reported eight logical processors on this Mac. The app capped Auto at four. Each large run used the origin private file system (OPFS) and produced 16 checkpoints.

**513.05 MiB input, phone profile, three runs per row.** Medians, alternating order. Worker time runs from just before chdman to output finalization. Click-to-done includes calibration, source checks and worker setup. File selection, initial identification, download and independent validation are outside both clocks.

| Choice | Workers | Worker range, s | Worker median, s | Input MiB/s | Click to done, s | Output bytes |
|---|---:|---:|---:|---:|---:|---:|
| Universal, first Auto | 4 selected | 14.254–14.893 | 14.707 | 34.88 | 17.987 | 380,248,221 |
| Universal, fixed | 4 | 14.624–14.892 | 14.795 | 34.68 | 15.081 | 380,248,221 |
| Fast Universal, fixed | 4 | 7.964–8.694 | 8.559 | 59.94 | 8.842 | 380,247,036 |
| Faster to create, fixed | 4 | 1.750–1.760 | 1.754 | 292.50 | 2.040 | 381,142,989 |

At the same worker count, Fast Universal used **42.1% less worker time** (1.73× throughput), with 1,185 fewer output bytes. Faster to create used **88.1% less worker time** (8.44× throughput), with 894,768 more bytes (+0.24%). This fixture deliberately includes large incompressible stretches. These ratios are specific to its content. A new Auto profile still pays for calibration when a faster preset is chosen.

The first Auto runs spent about 3.0 s before the recovery check and 0.26 s checking the source. At four fixed workers, about 98% of Universal click-to-done time was inside the worker's measured interval. Progress samples nearest 5–30% and 70–95% showed median throughput of 34.6 and 35.0 MiB/s respectively for fixed Universal. No sustained fade appeared over these roughly 15-second Mac runs. A phone running for several minutes could behave differently.

Single-run controls on the same image and hardware found 9.278 s in the worker and 14.075 s click-to-done with tablet Auto (eight helpers, 4.52 s before source checking). Chromium 159.0.8154.6 with a phone descriptor and four fixed workers took 15.320 s and 15.712 s. Neither comparison predicts a hardware speed ratio.

### What makes PSP different

[Discpress's PSP profile](../../app/ui.js#L1877) uses [createdvd with a 2,048-byte hunk](../../app/ui.js#L3243). A hunk is the independent compression unit. [MAME's createdvd default](https://docs.mamedev.org/tools/chdman.html#createdvd) uses 4,096 bytes when no parent or override applies. [PPSSPP's guide](https://www.ppsspp.org/docs/getting-started/dumping-games/) explains the original performance issue with other sizes in 1.17, describes the later improvement and still shows 2,048-byte commands. The [Discpress compatibility contract](../chd/fork-plan.md#3-the-compatibility-contract) retains 2,048 for PSP.

The large ISO has **262,682** PSP hunks. A 4 KiB layout would halve that count. Each extra hunk incurs codec initialization or reset work, independent trials, checksums, result handling and a map entry. At 2 KiB, checkpoint deltas cost 16 MiB per GiB of source (32 bytes per hunk) and the raw map costs another 6 MiB per GiB (12 bytes per hunk). The log is on disk, the in-flight delta is bounded on successful saves, and the raw map is in memory.

| Controlled comparison, same 97.05 MiB ISO | Median worker time | Reading |
|---|---:|---|
| 2 KiB Universal, private storage, 4 workers | 2.820 s | Current PSP layout |
| 4 KiB Universal, private storage, 4 workers | 2.348 s | 16.7% less time on this input, different CHD layout |
| 2 KiB Universal, memory output, 4 workers | 2.849 s | No material speed advantage from removing recovery |
| 2 KiB Universal, 1 / 2 / 3 workers requested | 9.118 / 4.706 / 3.592 s | One run per count. At one the coordinator does the compression |

The other rows in this table have three repeats. For the 2 KiB private storage and memory rows, click-to-done medians were 2.890 and 2.877 s. Removing durable storage to save 13 ms here would be a poor trade. The 4 KiB control changed the output bytes. It is evidence to optimize the small-hunk path while keeping compatibility.

### Which part of Fast Universal helps

A separate four-worker WebKit experiment held the small ISO, hunk size, OPFS and page fixed. It removed one option at a time from the worker command for two diagnostic cases. Those two combinations are laboratory controls. Three runs per cell.

| Options on top of createdvd -hs 2048 | Median worker time | Output bytes |
|---|---:|---:|
| Neither | 2.894 s | 70,998,089 |
| Only `--libdeflate` | 2.728 s | 70,993,774 |
| Only `--codecplan` | 1.862 s | 71,000,459 |
| Both, as in Fast Universal | 1.622 s | 70,996,140 |

[Codec planning](../../engine/mame/src/lib/util/chd.cpp#L3743) on PSP data retains LZMA, Deflate and Huffman, then [selectively considers FLAC after a PCM probe](../../engine/mame/src/lib/util/chdcodec.cpp#L812). The plan alone cut time by 35.7% here. Libdeflate alone cut it by 5.7%. These effects interact. They do not give an exact CPU percentage for a specific codec.

The large Universal CHD's actual map from upstream `chdman info -v` contained 163,868 uncompressed hunks (62.4%), 49,003 self-references (18.7%), 39,113 Huffman, 8,388 LZMA, 1,937 Deflate and **373 FLAC** wins. Expensive trials often end with raw storage. FLAC still wins some blocks. Skipping it unconditionally would break reference identity. This also explains why a raw size prediction or a preset name alone is a weak indicator of compression time.

### Desktop controls

The standard Chromium benchmark used fixed worker counts, SIMD, three runs each, and the current release. Timings are running-to-done and include applicable source checking. All 18 outputs matched upstream 0.289. Peak RSS is the largest observed sum across sampled browser descendants at 250 ms intervals. It includes shared memory and browser overhead and does not establish an iOS memory limit.

| Universal input | 1 thread | 4 threads | 8 threads | Peak RSS MiB, 1 / 4 / 8 |
|---|---:|---:|---:|---:|
| DVD, 127.16 MiB | 9.354 s | 2.926 s | 1.928 s | 498 / 543 / 571 |
| Mixed CD, 71.00 MiB | 4.403 s | 1.344 s | 0.891 s | 520 / 607 / 630 |

The earlier four-thread medians were 2.89 s and 1.34 s. Results from different fixture content, engines, browsers or timing boundaries should stay separate. In particular, the desktop DVD uses a different mix of compressible data and a different hunk size.

## Inside the engine

### Where time went

I assembled a separate diagnostic page from the same sources and compiled modules. It sampled one additional large conversion per preset. It timed helper calls to [wasm_helper_compress_batch](../../wasm/wasm_helper.cpp#L119), the coordinator's [wait for ordered work](../../app/worker.js#L1586), [source reads](../../app/worker.js#L76) and successful [checkpoint saves](../../app/worker.js#L1978). It counted helper replies, returned payloads and binary progress messages. Counters went to a local debug notice at the end. This page is separate from the release medians.

| Four helpers, 513 MiB | Universal | Fast Universal | Faster to create |
|---|---:|---:|---:|
| Worker interval | 14.932 s | 8.601 s | 1.846 s |
| Sum of helper batch durations ÷ (4 × worker interval) | 96.7% | 94.7% | 54.7% |
| Coordinator time awaiting ordered work | 13.632 s | 7.275 s | 0.811 s |
| Blob reads including copies | 248 ms | 236 ms | 195 ms |
| 16 checkpoint saves combined | 37 ms | 34 ms | 36 ms |
| Longest observed checkpoint | 4 ms | 4 ms | 3 ms |
| Batches / binary progress events | 4,105 / 2,310 | 4,105 / 1,784 | 4,105 / 1,729 |

The clocks overlap. Never sum the columns' component times. The helper percentage measures wall time inside the wasm call, including hashing, duplicate checks, codec work and any descheduling. It is neither a CPU counter nor energy use. Timers are coarse, so short individual samples are especially noisy. Under Universal, helper sums ranged from 14.392 to 14.510 s each. Sustained work is well distributed here. Faster to create leaves more scope for read, copy and scheduling improvements. Timing a coordinator wait alone would misleadingly attribute most compression work to the scheduler.

### Path and implications

| Stage and code | Audit observation | Engineering consequence |
|---|---|---|
| [Identification](../../app/ident.js#L1341) and [job start](../../app/ui.js#L4482) | A database size match may trigger a separate CRC scan. The UI can start from a provisional identification. Calibration pauses and restarts checksum work. A matched real title could see more I/O than these synthetic files. | Record concurrent checksum bytes and restarts. Compare a synthetic database hit and miss, plus immediate Start and waiting for identification. |
| [Auto](../../app/ui.js#L779) and [worker reuse](../../app/ui.js#L467) | One synthetic 4 KiB DVD workload, 16 hunks per batch, 250 ms warmup and 500 ms sample per count. It accepts a gain over 8%, caches by reported cores and user agent, and reuses warm helpers. A touch device always calibrates on eligible cold starts. | The sample omits the 2 KiB PSP path, real coordinator, writes and long-run device conditions. No timestamp expiry, algorithm version or workload class invalidates an old result. [Reported logical cores can be limited by the browser](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency). |
| [Source identity](../../app/ui.js#L287) and [staging](../../app/worker.js#L1329) | Eligible recovery jobs digest every source byte in 8 MiB chunks. Results are cached per Blob. Workers probe for direct reads. If those fail, a 4 MiB copy loop can stage the whole input to OPFS or memory. | Preserve full identity checks. Show the actual staging destination and budget for staged input plus outputs, prior unsaved jobs, heaps and workspace. The [current memory estimate](../../app/ui.js#L4868) covers memory outputs and writable inputs, excluding this fallback. |
| [Window and ordered writer](../../engine/mame/src/lib/util/chd.cpp#L3437) | The normal PSP ring has 4,096 work items, an 8 MiB input window and a similar compressed buffer. Reads refill a free half. Self references, map writes and appends commit in order. The [final partial hunk rule](../../engine/mame/src/lib/util/chd.cpp#L3830) emulates upstream's 256-hunk ring. | Preserve write order, duplicate resolution and tail bytes. In the Universal probe, 1,740 replies arrived away from an unfinished queue head. Out-of-order delivery is expected. Measure actual time lost to a blocked head before changing scheduling. |
| [Dispatch](../../app/worker.js#L1408), [helpers](../../app/worker.js#L1740), [completion](../../app/worker.js#L1498) | Four workers each accept up to two active batches of 64 PSP hunks, 128 KiB each. Input buffers are transferred and recycled. Data still crosses JS/wasm views. Each nonempty result uses a buffer lookup and a completion call per hunk. | The normal CHD queue is bounded. A [transferred buffer loses its old owner](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects). Retain the coordinator's original wasm input until validation and ordered release, so failed batches can be replayed. |
| [Codec selection](../../engine/mame/src/lib/util/chdcodec.cpp#L805) | The previous winner goes first, a losing codec can stop early, and a tie goes to the lower slot. [LZMA already reuses its encoder](../../engine/mame/src/lib/util/chdcodec.cpp#L1440). [FLAC](../../engine/mame/src/lib/util/chdcodec.cpp#L1669) tries both byte orders and saves the better result. [Expected failures to beat the current limit](../../engine/mame/src/lib/util/chdcodec.cpp#L1103) can throw and the group catches all exceptions. | Profile per-codec attempts, stops and unexpected errors. Preserve exact tie handling. [Native wasm exceptions](https://emscripten.org/docs/porting/exceptions.html) are already enabled. The cost of repeated throws here remains unmeasured. |
| [Storage](../../app/worker.js#L816) and [resume](../../app/worker.js#L1917) | Up to four 2 MiB write buffers, a 32 MiB source stride by default, 16 MiB on the low-battery path and urgent requests on visibility changes. Flush output, then log, then alternating metadata. [WebKit supports synchronous file handles in workers](https://webkit.org/blog/12257/the-file-system-access-api-with-origin-private-file-system/). | Continue checking [actual write counts](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle/write). A quota estimate cannot guarantee a write under [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/). Browser storage remains temporary. |
| [Progress](../../app/worker.js#L2029) and [ETA](../../app/ui.js#L4718) | CHD publishes binary counters after coroutine steps, but the normal CHD card consumes [text progress throttled around 0.5 s](../../engine/mame/src/tools/chdman.cpp#L1239). Its binary handler exits for ordinary CHD. The custom writer uses 0–100 while CHD uses fractions. [Preflight estimates](../../app/ui.js#L5820) use fixed multipliers. | Coalesce unused messages at the producer. Normalize units before reusing counters. Use committed hunks for progress and exclude hidden intervals. Avoid exposing read-ahead as completion. No evidence that a UI repaint dominates Universal. |

The large Universal probe ended with a 37.38 MiB coordinator wasm heap and four 16 MiB helper heaps, about 101.4 MiB total linear memory. This excludes browser memory, JS objects, other workers, staging, filesystem cache and transient allocation. [Apple's memory-pressure guidance](https://developer.apple.com/documentation/xcode/identifying-high-memory-use-with-jetsam-event-reports) supports measuring the actual process on device. A fixed iOS kill threshold cannot be inferred here.

### Other conversion routes

- CD/GD creation shares the scheduler, with track-aware planning, ECC/subchannel preparation and audio codecs. Preserve the separate [CD and DVD contracts](../chd/fork-plan.md#3-the-compatibility-contract). Never extrapolate the PSP preset gain to audio.
- [Extraction and verification](../../app/worker.js#L1597) use different read-ahead queues, CRC checks and file writes. [CSO/ZSO sources](../../app/worker.js#L390) add block decoding. Archive extraction, [XISO repacking](../../app/worker.js#L2942) and [CDI extraction](../../app/worker.js#L3084) need distinct time and memory budgets. Their sustained rates were outside this PSP investigation.
- [CSO/ZSO output](../../app/worker.js#L2842) has a separate ordering risk. Each helper has at most two outstanding requests, but `readyMap` can grow while the earliest sequence is missing. Other workers can continue pulling 1 MiB batches. Folder backpressure sees committed output only. Cap total bytes across in-flight and completed-but-uncommitted results, validate sequence ownership and lengths, and test a delayed sequence zero. This is a code finding, separate from the CHD stall tested below.

## Reliability audit

### Reproduced on the release page

The control and three fault cases used the same 97.05 MiB PSP fixture, a fresh persistent WebKit phone profile, localhost and OPFS. These tests deliberately simulated faults to establish consequences. They provide no estimate of how frequently a real device encounters them.

| Severity | Test and observed result | Cause and required behavior |
|---|---|---|
| High, unsaved result loss | One OPFS result survived reload in the control. For the fault test, make `Storage.setItem` throw `QuotaExceededError` only for the first session record containing a result. The UI reached Done. Before reload there was a slot file, a stale 98.9% record and no checkpoint files. After reload there were no files or earlier results. | [Recovery.write](../../app/ui.js#L1136) swallows failure, [completion](../../app/ui.js#L4808) clears the checkpoint unconditionally and [startup](../../app/ui.js#L1045) deletes the unrecognized folder. Make completion recoverable even when localStorage fails. |
| High, silent stall | Suppress the first helper's initialization message with four fixed workers. After 15 s the card was still running with one progress message, zero checkpoints and no completion. Cancel worked and emptied the test directory. A normal run took about 2.8 s. | [Dispatch and ordered wakeup](../../app/worker.js#L1438) depend on a reply or explicit error. [The page's stall detector](../../app/ui.js#L4454) recognizes a NaN progress string. There is no deadline for a missing response. Recover the missing batch or expose a bounded failure. |
| High, persistent slow selection | During Auto, allow the first calibration worker to start and suppress initialization of subsequent workers. Measured rates were 9.61, 9.61 and 9.88 MiB/s. The job ran without helpers. The record survived reload. | [Tuning](../../app/ui.js#L833) counts aggregate results and can persist a positive rate while other participants never replied. Require per-helper readiness, sample participation and a versioned validity rule. |

Normal recovery also worked with interruptions. After the first natural checkpoint, I terminated the coordinator, reloaded, supplied the original ISO and resumed with one and four requested threads in separate trials. Both resumed at hunk 16,384 of 49,690 (32.97%). Each output matched the 70,998,089-byte upstream reference. The single-thread case matters because synchronous wasm can block worker message handling.

### Additional code findings to test

- **Durability ambiguity.** Buffered output errors propagate via [backing.flush](../../app/worker.js#L2251). A later [handle flush failure](../../app/worker.js#L1289) becomes an informational notice, and a [failed checkpoint save](../../engine/mame/src/lib/util/chd.cpp#L3607) disables later saves. Distinguish readable, verified, durable and exported states. Keep the last known valid checkpoint and surface loss of recovery. A successful write count alone cannot confirm durability.
- **Retry cost.** Explicit helper errors are handled. Surviving workers replay lost batches and suspicious runs trigger [verification](../../app/ui.js#L4887). On a recognized engine failure the [page can discard state and retry from the beginning once](../../app/ui.js#L4848) at the same chosen concurrency. Record the reason and wasted work. Before reusing state after a trap, validate it and independently verify the result. Never auto-resume a suspect checkpoint, user cancellation or a permanent input/storage error.
- **Tuning can drift.** The stored choice does not account for codec class, simulation versus real work, skewed historical samples or subsequent slowdowns. A desktop [PressureObserver hook](../../app/ui.js#L6918) cannot be assumed available in Safari. Use measured progress with visibility and storage context. Do not diagnose thermal throttling from a single slow section.
- **Weak benchmark coverage.** [bench.js](../../tests/bench/bench.js#L55) omits the PSP hunk override. Running it on `psp-umd` produced a false failure. Upstream info showed 4,096 bytes in the reference and 2,048 in the app with identical raw and overall CHD SHA-1s. The wider [conversion tests](../../tests/ui/convert.spec.js#L53) do set 2,048. The benchmark also expects zlib plus Huffman for DVD fast, omits CD fast planning, lacks Zstd level 19 and CD planning, and names Ultra without corresponding arguments. Compare [the UI presets](../../app/ui.js#L1858) with the benchmark and test the oracle selection independently. These are measurement defects.

## Implementation plan

The numbers below are proposed engineering gates. They are deliberately separate from the observed results. Each change should have its own tests, artifact check and rollback point.

| Priority | Deliverable | Start when | Primary success measure |
|---|---|---|---|
| P0 | Reliable PSP benchmark and recovery transaction | Immediately, in separate changes | Correct independent reference and no lost unsaved output under injected faults |
| P0 | Missing-worker handling and tuning validation | With fault tests in place | No indefinite silent stall or persisted partial sample |
| P1 | Bounded memory and workload-aware Auto | Once phase counters are available | Stable memory across a queue and ≥90% of the best safe fixed rate |
| P1 | Explicit speed choice and progress updates | Once presets have independent tests | Clear output guarantees, bounded message traffic and an accurate ETA |
| P2 | Codec and copy experiments | After an instrumented baseline | Repeatable gain with identical required output |
| Release gate | Cross-browser, physical and compatibility checks | Before changing device policy | No unexplained regressions or lost work |

### 1. Make measurements trustworthy and protect unsaved work

**First changes, independent of codec development**

- **Repair the benchmark.** Define a reviewed test matrix for system, hunk size, input format, preset, native binary and options. Use it for references and timed native runs. Capture the actual worker arguments and fail on drift. Keep an independent expected command so a bug in the page cannot redefine the oracle. Include the two generated PSP sizes, a more compressible mix, audio-like data, repeated padding, incompressible data, mixed CD and a PS2 DVD. Use a persistent WebKit project for OPFS. Report usable storage, fallback, actual helper count and skips.
- **Record completion as a recoverable transaction.** In the OPFS job directory write a bounded, versioned completion record after output flush and close. Include job identity, slot names, sizes and captured headers. Read it back and validate the files before retiring the last resumable checkpoint. Use a two-generation or equivalent crash-safe write. Treat localStorage as a discovery cache. On startup reconcile valid completion records first, then checkpoints, before deleting stale directories. Respect live-session locks, explicit deletion and save acknowledgements. If persistence fails, keep the result accessible, leave recoverable state intact and immediately ask the user to save. Retain memory-only behavior when no persistent store is available.
- **Add local, bounded phase counters.** Record selection, recognition/CRC, tuning, fingerprint, staging, first committed hunk, active compression, hidden time, checkpoint time, flush, optional verification and export separately. Record capping, retry and fallback reasons, per-helper completed batches, oldest outstanding batch age, byte budgets and wasm high-water marks. Keep local aggregates only. Exclude names, paths, game identities and content. Keep the offline CSP unchanged.

**Exit** — Reproduce the old PSP mismatch in a regression test, then match the correct oracle on every repeat. Force failure or reload before and after each persistence boundary, including filled localStorage with working OPFS, failed final flush, corrupt metadata, concurrent tabs and a changed ISO. No silent deletion of an unsaved valid result. Every offered resume must validate the source and settings. Target less than 2% timing overhead from measurement with diagnostics off.

### 2. Bound stalls, CPU selection errors and memory

- **Worker lifecycle.** Require an acknowledged generation and codec initialization per helper. Track outstanding batch IDs and ownership. In the foreground, when another helper advances but an overdue batch does not, send a liveness probe. Start with a conservative threshold such as the greater of 5 s or 10× the rolling 95th-percentile batch duration, followed by a second grace interval. Validate this on slow devices. Distinguish an idle or blocked sink from a missing result. Freeze deadlines while hidden and grant fresh grace on return. [WebKit can suspend background tabs on iOS](https://webkit.org/blog/8970/how-web-content-can-affect-power-usage/).
- **Recover safely.** Quarantine the offending worker, discard late replies, invalidate its generation and reuse the existing replay path once. Ensure it cannot re-enter the warm pool. With no healthy helpers, preserve valid recovery state and offer a bounded restart at lower concurrency. A nonresponsive single-thread coordinator needs a page-level warning and user-controlled cancel or resume. Never kill synchronous work using the multi-helper deadline. Bound CSO/ZSO reordering separately.
- **Calibration.** Invalidate partial samples and stale versions, reject missing helpers and exclude hidden or interrupted windows. Keep the last known good choice only when still valid. Use a conservative provisional choice if calibration fails. Compare the present sweep against a short 2 KiB PSP probe, using the selected codec class and a measured knee in throughput. Use bounded, versioned records per workload. Keep manual choices and current Auto caps. During a long conversion, test reducing active helpers at batch boundaries only after several comparable windows show degradation. Roll back the adjustment if throughput worsens. Avoid oscillation or silently switching codecs.
- **Memory.** Before staging, account for held results, staged bytes, job workspace, active and idle workers, output, checkpoint log and worst-case reorder buffers. Release idle workers before a large memory fallback. Apply the budget across the pool. Refuse or prompt before copying a large source into memory when measured headroom is insufficient. Avoid leaving a stale notice saying a memory copy went to private storage.

**Exit** — Dropped, delayed, duplicated and malformed replies must produce the correct file or an actionable stopped state. With healthy peers, replay the injected silent miss within two bounded foreground deadlines. No false timeout during hidden/resume, slow folder writes or single-thread work. No failed tuning sample persists. Target at least 90% of the best safe fixed rate for each tested device and workload, with under 1 s extra setup on a warm visit. Observe a repeatable memory plateau over ten jobs and idle eviction.

### 3. Improve speed without changing the default file

**First user-visible change.** Bring the existing choices into the primary PSP conversion controls. Explain exact reference output, balanced speed and fastest creation in one concise selector. Show a forecast only after a reliable sample. Use a rolling rate of committed input over active time, reset on phase change or resume and expose a separate checking phase. Coalesce or suppress unused CHD binary messages before crossing threads. Keep initial, final, checkpoint and error messages immediate. Target at most 5–10 routine updates per second and a responsive Cancel action. Do not add another progress bar.

**First engine experiment.** Count attempts, winners, rejected outputs, early exits and exceptions by codec in a diagnostic build. Time sampled batches, including the incompressible case. Prototype an explicit “cannot beat current best” return for expected capacity exhaustion. Propagate genuine allocation, I/O and codec errors. Preserve previous-winner ordering, slot tie breaks, LZMA properties and FLAC byte-order choice. Test the existing encoder against a bounded, bit-identical shortcut only where a losing candidate can be proven to lose. Drop the change if the counters or byte comparisons do not justify it.

**Second engine experiment.** The Universal probe returned 380,533,014 payload bytes from helpers. Stored hunks alone account for 163,868 × 2,048 = 335,601,664 bytes (about 88%). For stored hunks, try returning a validated stored marker and using the still-owned coordinator input for the writer. Keep logical length separate from payload length. Preserve the distinct duplicate marker and replay path. Compare this with a packed, validated result batch that reduces per-hunk JS/wasm crossings. Test each independently, especially on the faster preset. Avoid calling bytes avoided a speedup until measured.

**Then evaluate scheduling.** Compare 16, 32 and 64 hunks with one or two batches in flight per helper, fixed total memory, identical inputs and interleaved runs. Measure starvation and idle time alongside arrival order. Try smaller final batches if tail delays dominate. Universal's high observed helper occupancy makes a scheduler rewrite a lower priority. Keep the single-file worker architecture. [Emscripten pthreads require cross-origin isolation for shared memory](https://emscripten.org/docs/porting/pthreads.html), which the offline file and current hosting cannot guarantee.

**Exit** — Aim for ≥10% median improvement on the high-entropy PSP Universal workload, or ≥10% faster speed-oriented creation with a measurable reduction in peak live buffers. Keep improvements only after repeated paired trials show a consistent gain and no unexplained regression over 3% on the protected CD/DVD controls. Reject any default byte difference. Measure future gains against each preset’s existing performance.

### 4. Validate on the right devices before changing policy

**Browser-only work completed in this audit.** The targeted project suite on `dist/discpress.html` passed 23 tests across desktop Chromium and desktop WebKit. Three WebKit cases skipped at the [OPFS preflight](../../tests/ui/recovery.spec.js#L12). Separate persistent WebKit runs covered unsaved-result discovery and one- and four-thread PSP resumes. The standard suite also exercised PSP ISO/CSO/CSO2/ZSO input, explicit helper failures, scalar fallback, warm reuse and touch tuning. These were targeted checks. No full release suite, simulator or physical hardware run was performed for this audit.

**Proposed validation sequence**

| Stage | Workload and method | Decision |
|---|---|---|
| Browser correctness | Fresh and warm persistent WebKit and Chromium, offline file startup, SIMD and scalar, 1/2/4/8 workers, byte and metadata checks, reload at every checkpoint boundary, final partial hunk, false duplicates, malformed helpers, quota and staging failures | Block on any output mismatch, unbounded queue, lost valid result or failure to cancel. Keep a no-OPFS project as a distinct fallback test. |
| Sustained speed | At least five paired, interleaved baseline/candidate samples per cell after warmup. Use a 512 MiB and 1.5 GiB synthetic UMD mix, highly compressible and high-entropy variants, PCM-like regions, PS2 DVD, CD data/audio and a CSO input. Include extract and verify. Record medians, spread, first/last quarter throughput, stalls, peak live bytes and retries. | Compare equivalent output modes on the same device. Separate cold/retuned from warm. Repeat noisy cells and reject any change explained by trial order or altered output settings. Use enough repeated events for tail percentiles. |
| Physical validation, if authorized later | Use the [project XCUITest host](../../tests/ios/README.md) with the exact artifact and generated inputs. Test a recent iPhone, a lower-memory phone and an iPad. Run Auto and safe fixed counts. Separately compare Safari and Home Screen, picker, local versus cloud-backed input, private storage, background/return and save. Record OS, battery mode, charging, starting thermal state where available and consecutive jobs. | Require practical gains on real devices before changing caps. Check output against native, check memory termination reports, verify cleanup and report Safari separately from WKWebView. Test both cooled and sustained runs. No device data is inferred from emulation. |

For each engine candidate enforce [Tier R/C/X](../chd/fork-plan.md#output-tiers). Default files must match upstream MAME 0.289 with the same arguments on the Linux reference, across thread counts and SIMD paths. Keep the existing compatible presets matched to the native fork, with upstream data and overall SHA-1 verification and byte-identical extracted content. Keep extended formats explicit. Include native sanitizers, the engine diff, licensing and the clean build check. Use pinned Emscripten 6.0.10 for any hashed engine change, then rebuild and check the single offline artifact. Keep one active conversion and no runtime network access. Roll back each experiment independently if its gate fails.

## Reproduction

**Build fingerprints.** Node 24.24.0, Python 3.15.3, NumPy 2.5.5, Playwright 1.65.1, bundled native 0.289 and the project native fork. macOS native matches here establish these specific generated cases. Linux CI remains the release reference.

| Item | SHA-256 |
|---|---|
| v2.1.1 HTML | `a96d48bfead73fdf6067ed3e8fceb38e0f87a6e7c0c49a3eaae6faca5df45e5b` |
| v2.1.0 HTML | `78e54f5b3d119245866b327310e5ba38513b941c024dc8abbfb6adee7b83d1c5` |
| 97.05 MiB ISO | `f22589c8a39c599ce253a92aa53af66fbdcf89eb74c1f4060ba68cb6442b0d54` |
| 513.05 MiB ISO | `6d2abb8c3b3a31dfc43546f61953b0cd2ac98692e976e1e17174a019fa5d162e` |

From the repository root, with the [test dependencies](../../tests/README.md) and native binaries installed, run each step separately to avoid concurrent CPU-heavy work.

```sh
node tests/bench/bench.js --cd-mb 64 --dvd-mb 128 \
  --fixtures bench-dvd,bench-cd --ops create --threads 1,4,8 \
  --repeat 3 --no-native-timing --label audit-v2.1.1

EXTRA_BROWSERS=1 REQUIRE_NATIVE=1 npm --prefix tests test -- \
  ui/convert.spec.js ui/recovery.spec.js ui/tuning.spec.js ui/fallbacks.spec.js \
  --project=desktop --project=webkit \
  -g 'create: psp-|a touch device measures|a helper whose WebAssembly|interrupted conversion resumes|a finished but unsaved|warm worker pool reuses|single CPU core|baseline build'
```

The independent benchmark defect is reproduced on v2.1.1 with `node tests/bench/bench.js --fixtures psp-umd --ops create --threads 4 --repeat 1 --no-native-timing`. The expected result on that revision is a failed comparison. Check both files with `chdman info` and compare with `createdvd -hs 2048`.

### Generate the synthetic PSP inputs

This uses only [Discpress's fixture library](../../tests/fixtures/discgen.py). Half the data payload is pseudorandom. The other half uses mixed zero, structured, gradient and random runs. The generator builds images in memory, so run it on a development machine. The serial exercises the PSP profile. All image bytes are generated.

```sh
.venv/bin/python3 - <<'PY'
import sys
from pathlib import Path
import numpy as np
sys.path.insert(0, 'tests/fixtures')
import discgen as g

out = Path('tests/.cache')
out.mkdir(exist_ok=True)
for mb in [96, 512]:
    rng = np.random.default_rng(298)
    data = b''.join(g.filler(1 << 20, 812 + i) + rng.bytes(1 << 20)
                    for i in range(mb // 2))
    iso = g.pad_sectors(g.iso9660({
        'UMD_DATA.BIN': b'ULUS-10080|0000000000000001|0001|G',
        'PSP_GAME/PARAM.SFO': g.sfo({'CATEGORY': 'UG', 'DISC_ID': 'ULUS10080',
                                     'DISC_VERSION': '1.00', 'TITLE': 'AUDIT UMD'}),
        'PSP_GAME/SYSDIR/EBOOT.BIN': g.filler(1 << 20, 31),
        'PSP_GAME/USRDIR/DATA.BIN': data
    }, 'PSP_GAME', 'PSP GAME'))
    (out / f'audit-{mb}.iso').write_bytes(iso)
PY
```

### Repeat the browser and native comparisons

1. Serve the unmodified release HTML on loopback. Use a new Playwright persistent profile per trial and a single file chooser. Wait for the engine and card identification to settle. Check the PSP badge. Select thread count in settings, then the desired compression option. The test harness used `chdman-web-debug.shareMax = 1` to route completed outputs to a download for hashing. It left OPFS and recovery enabled except for the explicit memory control.
2. Record the primary click and the card's done state on the same page clock. Observe outgoing worker `run` arguments, ports and storage mode, then the `ckpt`, `progress` and `done` events. Read the worker's own `done.ms`. Use the first visible source-check phase to split preflight from source checking. Download and hash outside the timing interval. Repeat the combinations and order in the CSV.
3. Use `build/chdman-0.289 createdvd -hs 2048 -np 4 -i INPUT.iso -o REFERENCE.chd` for Universal. Use 4096 for the diagnostic layout control. With `build/chdman-native`, add `--codecplan --libdeflate` for plan and `-c zlib --libdeflate` for fast. For the isolated flag checks use only the named flag. Compare SHA-256 of the entire downloaded file to its matching reference.
4. Run upstream `verify`, check both success messages, then `extractdvd` and compare the entire ISO with the source. All 47 timed PSP results matched their corresponding native file. The nine distinct matching files passed the upstream checks and extracted exactly. A tenth native-only large 4 KiB control also verified. Neither the generated files nor an instrumented app belongs in the release.

**CSV key.** `large` is the primary comparison, `check` the initial small controls, `compare` the layout, concurrency and storage comparisons, `prev` the previous release, `probe` the instrumented page and `ab` the separate codec experiment. Only `cp` and `ld` in the latter change the outgoing command to isolate one flag. The `ready_ms` field covers file selection through the harness's ready check. `before_source_ms` starts at click and includes any calibration. `source_ms` ends at dispatch and includes any intervening setup. For memory mode, `before_source_ms` ends at dispatch and `source_ms` is zero. `coord_heap_bytes` is final wasm linear memory for the job worker only. The two resume checks and fault injections are excluded from timing statistics.
