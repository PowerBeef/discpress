# Discpress performance and interface plan

11 December 2026 · v2.0.2 baseline at `6aea19a` · pre-release measurements for v2.1.0

[Queue concept](performance/queue-concept.html) · [Measurements](#measurements) · [Architecture](#architecture) · [Implementation sequence](#implementation-sequence) · [Validation](#validation)

## Implementation report

The [offline build](../dist/discpress.html) includes the queue, tuning, catalog and recovery changes. The MAME engine, codec defaults, worker memory limits and CHD layout are unchanged.

- **First conversion.** A desktop automatic run with up to 128 MiB of known image data uses the existing bounded thread estimate when there is no stored measurement. Start all considers the cumulative eligible queue. The estimate is never saved as a calibration. Larger workloads, unknown sizes and mobile devices retain calibration. Manual settings and saved results take priority.
- **Queue.** The footer separates ready, missing, running and unsaved work. A single eligible game in a mixed batch can start from the footer. Narrow screens link directly to the target setting and missing inputs. Simple jobs in batches of three or more build their editor on demand. Warnings and edited jobs keep their details. The page reads the live Options state before rebuilding controls, including changes that arrive before a browser toggle event.
- **Catalogs.** Built-in indexing, standard flat XML DAT imports and saved-catalog processing yield to the browser. Large imports can be canceled before a replacement index is published. Complex XML still uses the full browser parser. Reading the input file, parsing a single large entry and decoding saved JSON can still take uninterrupted time.
- **Recovery.** Source checking reports bytes processed. Successful workers keep the checkpoint until the page records completion. A regression test drops the completion message, reloads, resumes and compares the result to native output. This closes a race seen during single-thread tests.

The [interaction benchmark](../tests/bench/interactions.js) records timings locally. See the [test instructions](../tests/README.md#interaction-benchmark) to repeat it. The historical measurements and proposed gates below describe the original review.

### Local results

Three-run medians on the same Apple M6 with Chromium 159 and synthetic inputs. The narrow viewport uses 4× CPU throttling. The measurements below compare the original review with the rebuilt HTML (`8fe7b3edc1fc`). They indicate direction on this host. The sample is too small to estimate tail latency.

| Workload | Original | Rebuilt |
|---|---:|---:|
| 127.16 MiB DVD, first automatic conversion | 8.52 s | 1.95 s |
| Same DVD, stored calibration in a new context | 1.78 s | 1.83 s |
| Desktop, 250 games, elements inside the queue | 19,000 | 6,250 |
| Desktop, 250 games, Start all footer rewrites | 499 | 1 |
| Desktop, 250 games, target handler | 54 ms | 11.7 ms |
| Desktop, 250 games, Start all to second frame | 68 ms | 33.4 ms |
| Narrow, 100 games, first card mutation | 104 ms | 83.5 ms |
| Narrow, 100 games, all labels | 2,214 ms | 1,880 ms |
| Narrow, 100 games, Start all to second frame | 83 ms | 50.3 ms |
| Narrow, 30,000-game DAT, time to list | 217 ms | 227 ms |

The first-run improvement comes from avoiding a calibration on this workload. Cached performance changed little. Rerunning in the same tab took 1.71 s, followed by 814 ms for verification and 101 ms for download completion. The queue timings use synthetic events. Conversion timing starts at the card click. Neither test measures a user's reaction time.

The DAT took about 10 ms longer to appear. Chromium reported no tasks of 50 ms or longer during the sampled queue or catalog imports, compared with a median 211 ms longest task for the original narrow DAT run. This tradeoff favors interruptibility. Cancel is tested functionally. Its latency is still unmeasured.

### Verification of the rebuilt page

| Suite | Passed | Skipped |
|---|---:|---:|
| Chromium desktop with both native references | 448 | 0 |
| Chromium file URL | 7 | 9 |
| Chromium emulated iPhone and Android | 40 | 10 |
| Light and dark layouts | 18 | 0 |
| WebKit desktop, targeted | 24 | 10 |
| WebKit emulated iPhone, targeted | 20 | 0 |
| Firefox desktop, targeted | 34 | 0 |

The file URL suite excludes private-storage recovery. Android excludes iOS-only checks. The WebKit test environment could not create and reopen private storage, so those checks skipped. Chromium and Firefox both passed recovery after a lost completion message. The extra projects ran applicable queue, catalog, tuning, recovery, smoke and mobile tests. The full suite also checked the assembled artifact and licenses.

All 16 native comparisons passed with two runs per configuration. The SIMD benchmark covered CD and DVD creation and extraction, default and opt-in plan presets, and four and eight threads. Created CHDs matched byte for byte. Extraction compared all files after normalizing CD cue line endings.

### Physical iPhone follow-up · 12 December 2026

The [project XCUITest command](../tests/ios/README.md) passed all three cases on an iPhone 17 Pro running iOS 27.2.1. The installed WKWebView host loaded the same HTML (`8fe7b3edc1fc`). Both downloaded CHDs matched native 0.289 by SHA-256, including the DVD recovered after termination and relaunch. The mixed queue identified two ready games and one incomplete game. The missing-file shortcut brought the repair action into reach.

The synthetic 1.41 MiB CD and 127.16 MiB DVD took 3.13 s and 8.25 s from Create CHD to completion, respectively. Each case started with fresh website data. The earlier exploratory DVD run took 5.14 s with the previous website data still present. These are individual observations under different conditions. The host directed saves to a test download so the system share sheet stayed closed.

## Original assessment

**Start with the first conversion, first import and batch queue.** On this machine a first automatic conversion spent about 80% of its time choosing a thread count. On the throttled browser, unpacking the bundled game index occupied the main thread for 124 ms. A mixed queue of three games can summarize only two in its footer and leave a cleanup button as its only visible action. These are three different problems with different fixes.

Keep the offline HTML, existing WebAssembly workers, one active conversion, and Universal output contract. A faster codec would leave most of the first-run delay intact. Treat the new interface as a change to which information is visible and when the browser builds it. That gives design and performance work the same target.

| Order | Work | User outcome | Effort and uncertainty |
|---|---|---|---|
| 0 | Capture phases and queue events in the test harness | Reproducible cold and warm comparisons | Small, low risk |
| 1 | Count every job and batch shared updates | The footer explains what needs attention, even with one runnable job | Small to medium, high confidence |
| 2 | Use a bounded first-run thread policy | A small game starts compressing promptly | Medium, device-dependent |
| 3 | Split up built-in catalog indexing | The page responds while identifying the first disc | Medium, high confidence in cause |
| 4 | Build compact rows and update only changed content | More of the queue fits on a phone and target changes do less work | Large, split into independent changes |
| 5 | Handle large user catalogs and long storage operations | Import, recovery and saving show progress without locking the page | Medium to large, workload-dependent |
| 6 | Profile sustained conversion and worker memory | Spend engineering time on the actual limiting phase | Investigation first, engine work conditional |

Steps 2 and 3 can proceed independently after instrumentation. Step 4 should use the summary model from step 1. Estimates express relative engineering effort. The targets below are proposed decision thresholds, not observed improvements.

## Measurements

### What users wait for

Local Chromium 159.0.8154.6 on a 12-core Apple M6, macOS arm64, Playwright 1.65.1 and Node 24.24.0. All measurements used synthetic inputs. The page was the committed 3.2 MiB HTML served over loopback. Each run used a fresh browser context or profile. Browser processes and disk caches could be warm. Cold here means no stored tuning result. Desktop conditions are specific to this machine.

A single 127.16 MiB DVD was already identified. Timings run from the card action to the completed job state, before saving, with three samples per row. The first visible compression message follows some engine work.

| Thread choice | Storage preference | Median click to done | First compression message | Interpretation |
|---|---|---:|---:|---|
| Auto, no stored result | Automatic | 8.52 s | 6.90 s | All three chose 10 threads. The measurement phase took 6.79 s. |
| Fixed 4 | Automatic | 2.96 s | 127 ms | Includes the recovery eligibility and source check path |
| Fixed 4 | Memory | 2.88 s | 35 ms | Different output backend and recovery behavior |

On the first automatic run, the page reported no main-thread tasks over 50 ms during conversion. The wait is real even when the UI is responsive. A progress animation alone cannot recover those seconds. The 84 ms difference between the two four-thread medians combines several costs. It does not isolate hashing or justify turning recovery off.

**Repeat check.** Three additional sequences used a fresh context for each conversion and copied only the previous tuning record into the second context. The median fell from 8.55 s cold to 1.78 s with the stored 10-thread choice. A fixed eight-thread comparison took 2.00 s. In this example the measured choice saved about 0.22 s per subsequent conversion relative to eight, at an up-front cost of 6.79 s. Large games, slower CPUs and many queued jobs can change that tradeoff. Eight is a comparison point for this desktop, not a universal default.

### Conversion throughput

The repository benchmark recorded **36 timed runs across 18 configurations**, two repeats each, SIMD enabled. It measures running to done, with explicit thread counts. It excludes picking files, initial identification, automatic tuning and export. All creation outputs matched their respective native references. All extraction comparisons passed, including the harness's cue line-ending normalization. The default uses upstream 0.289, while the opt-in codec plan uses the native fork.

| Input and operation | 1 thread | 4 threads | 8 threads | 4 → 8 peak browser RSS, MiB |
|---|---:|---:|---:|---:|
| CD, 71.00 MiB, Universal create | 4.26 s | 1.34 s | 0.89 s | 581 → 614 |
| CD, Fast Universal codec plan | 2.60 s | 0.83 s | 0.58 s | 573 → 593 |
| DVD, 127.16 MiB, Universal create | 9.33 s | 2.89 s | 1.91 s | 577 → 645 |
| DVD, Fast Universal codec plan | 5.95 s | 1.89 s | 1.31 s | 608 → 643 |
| CD, default extract | 0.50 s | 0.19 s | 0.17 s | 475 → 476 |
| DVD, default extract | 0.42 s | 0.20 s | 0.20 s | 467 → 464 |

Eight versus four threads cut default creation time by about a third. DVD extraction was already flat at four on this fixture. The codec plan saved 35–38% of default creation time at four threads. Keep it a clearly explained choice. It can change CHD bytes. The browser process tree was sampled every 250 ms, so RSS includes shared/browser overhead and can miss short peaks, especially for extraction. It cannot establish a safe mobile memory cap.

### Queue cost

Medians of three runs. Each job had a distinct filename with the same synthetic ISO content. Desktop used 1366 × 768. The narrow case used Chromium's iPhone SE device settings at 320 × 568 and 4× CPU throttling. It measures a constrained layout and main thread, with no claim about Safari or phone hardware.

| Browser and jobs | First card mutation | All identity labels | Elements under jobs | Target handler | Return to Convert | Start all | Footer rewrites on start |
|---|---:|---:|---:|---:|---:|---:|---:|
| Desktop 1 | 30 ms | 80 ms | 76 | 2 ms | 33 ms | — | — |
| Desktop 25 | 33 ms | 212 ms | 1,900 | 8 ms | 34 ms | 35 ms | 49 |
| Desktop 100 | 38 ms | 606 ms | 7,600 | 29 ms | 33 ms | 34 ms | 199 |
| Desktop 250 | 66 ms | 1,593 ms | 19,000 | 54 ms | 67 ms | 68 ms | 499 |
| Narrow 1 | 35 ms | 228 ms | 76 | 4 ms* | 33 ms | — | — |
| Narrow 25 | 51 ms | 669 ms | 1,900 | 16 ms* | 34 ms | 40 ms | 49 |
| Narrow 100 | 104 ms | 2,214 ms | 7,600 | 57 ms* | 83 ms | 83 ms | 199 |

- The import clock starts at the file input change. First card means the observer ran after insertion. All identity labels means a poll found one match explanation per job. Neither measures first paint or completion of all background checksums.
- Target is synchronous event dispatch from Universal to Fast Universal. *The small header hides Target, so this is a programmatic measurement of the shared handler. Test the actual Settings flow separately.*
- Return and Start all measure from a frame-aligned action to the second animation frame. The floor is approximately 33 ms. This is a laboratory proxy, distinct from interaction-to-next-paint. The test checks that the remaining jobs entered the queue, then closes the page.
- Footer rewrites count child-removal mutations on the summary during the action. No filesystem collision dialogs were involved. Repeated names, multiple formats, archives and slow storage need their own workloads.

**A controlled experiment.** A temporary page served from memory deferred the per-item summary and queue pump until all approved jobs had been enqueued. Both versions retained per-card updates. Five alternating trials per version left 249 or 99 jobs queued. No product files changed.

| Case | Footer rewrites | Click through two microtask turns | Through second frame |
|---|---:|---:|---:|
| Desktop 250 | 499 → 1 | 28.6 → 15.0 ms | 68.3 → 51.6 ms |
| Narrow 100 | 199 → 1 | 20.4 → 12.6 ms | 67.1 → 73.0 ms |

Batching removes repeated computation. The narrow frame result went in the wrong direction in this sample. Measure layout, paint and per-card work before claiming a mobile win. The temporary variant only exercised enqueue order and counts. It still needs all folder and cancellation tests before adoption.

### Catalog work

A timer around the DPDB v2 metadata decode, row reconstruction and map population measured 44.4 ms desktop and 124.1 ms throttled in the five stock trials. The timer starts after gzip decompression. The independent one-job narrow runs recorded long tasks of 124, 128 and 124 ms. A large batch adds a second problem, with another 64–65 ms task on narrow 100-job imports.

| Synthetic XML DAT | File size | Desktop to list | Narrow to list | Narrow longest task, median |
|---|---:|---:|---:|---:|
| 1,000 one-track games | 85 KB | 31 ms | 43 ms | None observed over 50 ms |
| 10,000 | 882 KB | 34 ms | 96 ms | 75 ms |
| 30,000 | 2.70 MB | 53 ms | 217 ms | 211 ms |

These three-run medians end at the first catalog list mutation. They exclude completion of asynchronous persistence. A user catalog and the bundled database take different code paths. Optimizing one will leave the other intact.

## Architecture

### Where the work happens

```text
scripts/assemble.py → one HTML document with UI, catalogs, worker text and two wasm variants
  Main thread
    File selection → group related files → jobs → inspect headers / identify → cards and summary
    Settings + target + user edits → effective command, input mapping and destination
    Start → permissions and collision checks → queue → one active conversion
                 ↕ progress, cancellation, streamed writes, checkpoint records
  Coordinator worker
    Virtual files → native chdman in wasm → ordered output → OPFS / memory / folder sink
                 ↕ transferable hunk batches over message ports
  Helper workers
    Codec search and compression, or decompression ahead of reads
  Main thread
    Results → verify, playlist, export, recovery and cleanup
```

| Boundary | What works well | Where time or complexity accumulates |
|---|---|---|
| [Assembly](../scripts/assemble.py) and [boot](../app/ui.js#L444) | The browser chooses SIMD or scalar, clears both embedded strings and compiles one module. Workers can receive the compiled module or use bytes. | The whole HTML still parses. Observed engine-ready text arrived in roughly 43 ms desktop and 149 ms narrow. This does not include first identification. Keep startup work lazy. |
| [File intake](../app/ui.js#L2374) and [identification](../app/ui.js#L1533) | Serialized intake protects descriptor pairing, sidecars, parents and deduplication. A provisional identity can unblock Start. | The loop at [card creation](../app/ui.js#L2627) builds the entire batch, then refreshes earlier jobs. Identification is serialized and waits for tuning. Unbounded reads would compete with compression. |
| [Bundled catalog](../app/ident.js#L195) and [imported catalog](../app/ident.js#L1485) | Compact binary columns, front-coded titles and lookup maps make repeated matches inexpensive. | Reconstructing 33,312 entries is synchronous. XML parsing, text DAT parsing, [serialization and reload](../app/ui.js#L5027) also run on the UI thread. |
| [Cards](../app/ui.js#L3339), [controls](../app/ui.js#L3465) and [target changes](../app/ui.js#L6518) | The existing model preserves manual choices, compatibility notes and accessible completion announcements. | A full refresh rebuilds controls, notes, command preview, result and footer. Command construction can happen twice. Each card also rewrites shared tab content. [Chip fitting](../app/ui.js#L6400) reads widths after DOM writes. Forced layout cost needs tracing. |
| [Queue](../app/ui.js#L4139) and [summary](../app/ui.js#L5688) | Scheduling one conversion limits memory and destination conflicts. Approval is scoped to the chosen folder and filenames. | Each enqueue refreshes the dock and calls [pump](../app/ui.js#L4332), which refreshes again when occupied. A full summary scans jobs and outputs. N added jobs can cause quadratic work. [Removal](../app/ui.js#L4268) and [playlist refresh](../app/ui.js#L3943) deserve the same profiling. |
| [Thread selection](../app/ui.js#L778) and [worker reuse](../app/ui.js#L466) | Automatic tuning uses actual codec work, accounts for underreported cores, discards skewed samples from persistence and reuses helpers. | The sweep pays 250 ms warmup plus 500 ms sampling per candidate. It can try ten counts. Both [Convert](../app/ui.js#L4411) and [Advanced](../app/ui.js#L6051) can wait for it. A higher steady rate can cost more than it saves on a short job. |
| [Coordinator](../app/worker.js#L1392), [wasm bridge](../wasm/par_lib.js) and [MAME fork](../engine/mame/src/lib/util/chd.cpp#L3437) | Transferable buffers, bounded helper work and ordered completion protect deterministic results and allow retry. | Copies between wasm and transferable buffers, pending work at the front of the queue, codec time and output writes are distinct costs. Their contribution at disc scale remains unmeasured. |
| [Source checks](../app/ui.js#L287), [private storage](../app/worker.js#L834) and [folder sink](../app/ui.js#L329) | Eligible compressed jobs fingerprint source data in 8 MiB chunks. The worker uses [checkpoint records](../app/worker.js#L1889). The folder path serializes writes per file. | Reading all eligible source bytes before compression can matter on external storage. Saving may require a second copy. Recovery, direct folder writes and in-memory downloads have different guarantees. |
| [Progress](../app/ui.js#L4048) and [results](../app/ui.js#L4616) | Work proceeds in workers. Progress already arrives at a limited rate on the measured DVD. | A percentage tick can still rebuild queue-wide summaries. Membership, percentage, saving, matching and verification change at different rates and need separate updates. |

### Boundaries to introduce in place

Keep plain scripts inside the current assembly. With about 6,800 lines in `ui.js`, changing file layout and behavior together would make regressions hard to isolate. Start with named functions in the existing closure and tests around their effects.

1. **Job model.** Keep identity, inputs, edit flags, queue state and output handles authoritative. Derive a row summary from those values. An unmounted options panel must never be the only copy of a user's selection.
2. **Queue summary.** Calculate state counts and output actions in a single pass per logical change. Distinguish job counts from file counts. Keep the existing unload protection synchronous when output ownership changes. Introduce incremental counters only if one pass still matters.
3. **Rendering.** Track changed job IDs and sections. Commit visible summaries and affected rows together. Use the latest progress sample per frame for cosmetics only. Error, cancellation, cleanup, checkpoint and permission transitions must run even in a hidden tab.
4. **Run specification.** Share computed presentation data within a refresh. Rebuild and validate the actual command at start, including effective preset, new identity, destination and recovery signature. A display cache must never authorize an overwrite or resume.
5. **Execution policy.** Give Convert and Advanced the same thread selection policy. Keep the worker protocol and ordered writer unchanged while tuning the main thread.

## Implementation sequence

### 0 · Establish a repeatable baseline

Extend [the existing benchmark](../tests/bench/bench.js) with an optional interaction run. Keep its existing conversion timer for historical comparisons. Collect local timestamps for selection, first row painted, identity available, Start, tuning start/end, recovery check, first hunk, final write, verification and save acknowledgment. Report phases as a timeline because some overlap. Measure queue actions with real pointer and keyboard events plus a frame trace. Keep test probes out of the shipped HTML.

- Use two cold conditions, a clean profile and a new tab with a valid tuning record. Add a same-tab second job to isolate worker reuse. Test automatic, fixed and manually retuned settings.
- Record tasks over 50 ms, maximum frame gap, work on the main thread, summary mutations, element count, peak worker memory, storage mode, bytes read and whether helpers were reused. Track queue interaction during active conversion separately from idle import.
- Run a small stable subset on pull requests. Assert correctness and deterministic counts there. Use repeated, paired runs on a fixed host for timing decisions. Save browser, fixture hashes, build SHA, CPU and individual samples. Keep all data local with no product telemetry.

**Done when** a run can distinguish slow compression from slow startup or export, and a ten-run baseline establishes variability. Use at least 20 samples before interpreting a p95. Treat the small samples in this review as direction for experiments.

### 1 · Fix the queue summary and batch actions

[The current dock](../app/ui.js#L5688) counts ready, queued, running, done, failed and invalid. Blocked, probing and canceled jobs lack distinct entries. Start all requires two ready jobs and bulk download requires two non-disk outputs. A mixed queue can strand its most useful action in a card below the fold.

1. Derive mutually exclusive job states. Give invalid precedence over error. Count blocked, probing and canceled explicitly. Include each game once in the total. Separately report downloadable files, completed folder writes, pending verification and recoverable results.
2. Keep the existing prompt and skip/replace logic in [startAll](../app/ui.js#L4185). After permission and collision checks, recheck membership and readiness, enqueue the approved snapshot in order, then update the summary and run the pump once. Keep individual Start using the same primitive. Guard double taps and cancellation during a pending picker.
3. Move shared tab updates to job membership changes. Split percentage updates from full summaries. Refresh estimates, quota and action availability only when their inputs change. Preserve synchronous unload guards, error messages and terminal announcements.
4. Profile Clear finished, large CHD audits and multi-disc results separately. Coalesce their final UI work while still canceling readers, releasing file references and preserving recovery entries per job.

**Acceptance.** One initial summary replacement for the controlled Start all case, independent of N. Allow later state changes to update it. Keep exactly one active job. The three-job example must say “1 ready · 1 needs a track · 1 to save” and expose Start 1 game. With no runnable work, one unsaved output must have a visible save action. Clearing results must not displace that action.

### 2 · Reduce first-run latency without changing compression

Evaluate two policies against the current full sweep. Estimate pending eligible input bytes across the batch. Never infer a device limit from this desktop alone.

- **Short queue experiment.** Use the existing bounded fallback from [threadCount](../app/ui.js#L890) for the first small batch when there is no valid record. Start with experimental cutoffs of 64, 128 and 256 MiB. Do not store the fallback as measured. Honor fixed threads, current platform caps, hidden-tab behavior and manual measurement. Explain the current choice in Settings.
- **Long queue experiment.** For large inputs, compare the sweep with two or three spaced candidates followed by refinement only when the improvement pays for the extra sampling time. Include low-core devices and browsers that underreport cores. Retain the full manual sweep. Keep fast, partial and complete records distinguishable, with a versioned policy key. Never replace a valid full measurement with a provisional result.
- **Decision.** Pick the policy with the lowest time from Start to the last completed job for each workload. Hold the chosen count constant within a run. No automatic background calibration while importing, compressing, verifying or hidden. Keep failure fallback, checksum pause/resume and helper cleanup paths intact.

**Acceptance.** On the measured 127 MiB case, aim for cold median under 3 s, first compression feedback within 500 ms and cached median within 5% of the 1.78 s reference. Require multi-GiB and sustained batches to stay within 5% of the previous time on each reference device, with no additional pressure failures. Leave the current policy in place for unproven device classes. Adapt [tuning tests](../tests/ui/tuning.spec.js) to cover both small and large queues, stale records, Advanced, manual selection, cancellation and backgrounding.

### 3 · Yield during identification and large imports

Keep the compact DPDB format. In [GameDB._load](../app/ident.js#L195), change the synchronous iteration into a resumable loop. Keep system, previous name, row, CRC and digest offsets across yields. Check elapsed time every small group of rows and yield to a new browser task after roughly 6–8 ms. A resolved promise alone does not allow paint. Avoid a dependency on animation frames for eventual completion in a hidden tab.

- Publish one complete index through the existing shared readiness promise. Keep fallback formats, ambiguous matches, serial suffixes, multi-track digests, test rows and catalog errors equivalent. Remove any stale completion effects after a job is deleted.
- Keep file pairing, ZIP grouping and deduplication atomic. Once relationships are known, render a first group of rows promptly and yield before subsequent groups. Show “Reading 24 of 100” while keeping Add and Cancel responsive. Let identification update the affected rows.
- If synchronous metadata decoding alone still exceeds the budget, compare a worker-owned index returning compact matches. Measure total memory and message volume. Cloning entire maps back to the page would recreate much of the work.

**Acceptance.** No bundled-index task above 50 ms on the throttled profile. Acknowledge 100 files within 100 ms, target a first row within 100 ms, and keep all identity labels within 10% of the current 2.21 s while improving interactivity. Verify the same names, compatibility choices, checksum evidence and output filenames across fixtures. Exercise immediate Start before identification finishes.

### 4 · Redesign the queue around the next action

[Open the interactive layout study](performance/queue-concept.html) locally. Expand rows and use the pink button to step through a mixed queue. The study uses fictional data. “Show completion” and “Reset preview” are demonstration controls. The production running state needs progress, Cancel and a way to reach the active job. The study uses an in-flow footer to test space and preserves the retro palette, outlined controls and offset shadow.

**Current friction.** On the 320 × 568 sample, one ready card was 435 CSS px tall. With 100 jobs the top area measured 112 px and the footer 89 px, leaving 367 px before other content. The reviewed mixed queue places the first card roughly 278 px down, repeats the platform name and hides the target. On desktop the sample card was 322 px tall. A persistent add area takes space even after files are present. These dimensions vary with content.

| State | Keep visible | Reveal on demand |
|---|---|---|
| Empty | Choose files, add folder where supported, local-only explanation, accepted inputs, recovery if present | Full format matrix and advanced command help |
| One game | Title, platform and type once, target, expected output, relevant warnings, Start | Identity evidence, codec controls, full command, log |
| Several games | Compact rows in selection order, one-line target and destination, counts and one primary batch action | Editable details per row, optional filters for needs attention and unsaved |
| Blocked or incompatible | Specific missing filename or reason, action to add or correct it, destructive or compatibility warnings | Diagnostics and full input list |
| Running | Active title, phase, progress, approximate time when stable, accessible Cancel | Per-codec details and log |
| Finished | File count and size, Save or Download, verification status, recovery implications | Checksums, playlist, alternate export and cleanup |

**Design rules**

- Keep the existing single-game workflow. Collapse the drop illustration into an Add files control after import. Maintain full-page drop behavior on desktop. Show the active target even at 320 px through a short label linking to Settings. Explain full values under the control instead of relying on a truncated native option.
- Use a compact list by default for multiple games. Never hide a blocking reason, required compatibility decision, pending save or destructive confirmation inside a collapsed panel. Show matched by serial, verified against data and saved to folder as independent facts. A browser download request alone warrants “Download started.”
- Make each row stable across identity and progress updates. Create advanced controls when expanded and preserve edits, selection, focus, open panels and scroll position. Keep source names discoverable. Update the effective preset only for eligible unedited jobs. Keep PS2 layout changes and user overrides intact.
- Prefer CSS container rules for layout. Separate size reads from writes in [fitChips](../app/ui.js#L6400). Compare compact rows with the existing cards before trying viewport virtualization. Preserve keyboard traversal, browser find, screen-reader order, drag/drop, deep focus and the [mobile keyboard and safe-area behavior](../app/style.css#L576).
- Keep text and icons alongside color, use at least 44 CSS px for primary touch actions, visible focus, a logical tab order, reduced motion and sparse live announcements. A changing percentage should not interrupt the screen reader. Keep the footer from covering focused content.

**Acceptance.** In the mixed three-game example at 320 × 568, show the missing track and primary action without scrolling at default text size. The study places the bottom of the footer at 541 px in headless Chromium. Test longer titles and 200% text separately and allow vertical scrolling. No horizontal overflow or occluded action. For 100 collapsed sample rows, target ≤3,500 queue elements versus 7,600 today. Aim for a median under 50 ms to the second frame on narrow 100-job Start and return to Convert, with p95 under 100 ms, and under 25 ms synchronous Target work on desktop 250. Retest actual interactions through Settings on mobile.

### 5 · Keep catalog imports, recovery and saving responsive

**DAT import.** Measure file reading, XML parsing, traversal, index creation, JSON serialization and saved-catalog load separately. First chunk traversal and indexing where possible. If XML parsing alone blocks the page, prototype a worker-compatible streaming parser and compare its accepted grammar against [the current parser](../app/ident.js#L1485). The browser DOM parser is not generally available in dedicated workers. Keep XML and clrmamepro support, duplicate replacement, partial matches, rechecking, private-storage failure and per-visit fallback. Add cancellation before publishing a new complete catalog. Gate adoption on matching results, license and bundle cost.

**Recovery and export.** Show bytes checked during source fingerprinting and distinguish checking, staging, compressing, finalizing and saving. Measure actual reads and bytes copied on large local, external and cloud-backed files. Retain complete ordered fingerprints, signatures, resume validation, existing-file approvals and cancellation cleanup. Reuse the current per-file cache only when valid. Test browser memory, private storage, a user-picked folder, share-sheet dismissal, full storage and resume after reload.

**Acceptance.** For the 30,000-game synthetic catalog, target a longest task below 50 ms at 4× throttle and a useful response to Cancel within 100 ms. For long I/O, show the current phase promptly and bound progress updates. Confirm that canceled, failed or partially saved files never appear as fully saved. Preserve the ability to recover eligible results after interruption.

### 6 · Gate engine work on sustained measurements

Instrument coordinator time waiting for input, helper availability, the oldest unfinished batch, encoded data transfer, OPFS flushes and folder write acknowledgments. Measure total outstanding bytes, worker reuse, retained memory after cancellation and the idle period. Existing idle timers are 20 s on mobile and 60 s elsewhere. The 64 MiB helper and 96 MiB coordinator parking thresholds are per worker.

- If the ordered writer frequently waits for a single slow batch, sweep smaller batches on mixed audio/data and compare tail latency, transfer overhead and retry cost. Keep final hunk order deterministic.
- If storage dominates, test bounded write buffering and backpressure on the specific backend. Exercise seek-heavy metadata writes, read-after-write, quota failure and checkpoint durability.
- If retained memory dominates, compare fewer idle helpers and earlier release on constrained devices against second-job latency. Never increase thread caps solely from a desktop throughput graph.

Only pursue a codec, wasm or worker protocol change with a demonstrated bottleneck and a repeatable gain large enough to justify risk. A useful starting bar is 10% faster sustained throughput or 15% lower peak memory on the affected workload without material regressions elsewhere. Defer multiple concurrent conversions, a framework migration, shared-memory requirements and a new default preset.

## Validation

### Reference workloads and release criteria

| Workload | Evidence required before shipping |
|---|---|
| 1, 25, 100 and 250 jobs | First feedback, all labels, Start, change target, switch tabs, cancel, remove and clear. Capture layout and frame traces at rest and while converting. Include duplicate names, mixed ready/blocked/done jobs, CHD parents and multi-disc sets. |
| Short CD and DVD through multi-GiB images | Cold, cached, fixed and same-tab automatic runs, default and opt-in plan, create/extract/verify, mixed audio and GD-ROM. Repeat batches long enough to expose throttling. |
| Portable and hosted paths | Local file URL, hosted-equivalent loopback, offline restart, no unexpected requests, storage unavailable, private mode, resume and disk-full handling. Verify no changes to the offline guarantee. |
| Browser and device | Desktop Chromium, Firefox, WebKit and mobile emulation. Then real iPhone Safari, iPad Safari and a constrained Android device with background/foreground, rotation, keyboard, large text, save and thermal checks. |
| Design | Light and dark at 320, 390, 768, 1366 and wide desktop, short landscape, keyboard-only, reduced motion, focus return, long Unicode names, VoiceOver and TalkBack. Ask users to identify the missing file, start only ready games and locate every unsaved result. |
| Output contract | [Tier R/C/X contract](chd/fork-plan.md), upstream and native fork oracles as applicable, default byte parity on scalar and SIMD across counts, opt-in compatibility and warnings, helper failure and recovery. Account for the documented macOS music-CD libm exception with the deterministic fork and Linux reference. |

Check [queue and conversion](../tests/ui/convert.spec.js), [folder](../tests/ui/folder.spec.js), [recovery](../tests/ui/recovery.spec.js), [profiles](../tests/ui/profiles.spec.js), [identification](../tests/ui/identify.spec.js), [DAT](../tests/ui/dat.spec.js), [mobile](../tests/ui/mobile.spec.js), [layout](../tests/ui/layout.spec.js) and [accessibility](../tests/ui/a11y.spec.js) with each relevant slice. Add regression cases for the mixed summary and the real Settings route before changing markup. Keep semantic assertions strong when replacing selectors.

### Reproduction

Run from the repository root with both native builds available. The following commands reproduce the conversion matrix. Use the same fixture hashes and browser build for comparison.

```sh
npm --prefix tests run bench -- --cd-mb 64 --dvd-mb 128 --threads 1,4,8 --presets default,plan --ops create --repeat 2 --no-native-timing --label architecture
npm --prefix tests run bench -- --cd-mb 64 --dvd-mb 128 --threads 1,4,8 --presets default --ops extract --repeat 2 --no-native-timing --label architecture-extract
```

The interaction study used separate local Playwright probes against the test server on port 4187. For each run wait for engine and storage readiness, choose distinct paths to synthetic `agent.iso`, observe the job list and footer, switch Universal to Fast Universal, visit Advanced, return to Convert and start the batch. Use fresh contexts and the timings defined above. The standalone design study was checked in Chromium at 320 × 568, 390 × 844, 568 × 320, 768 × 1024 and 1366 × 768 in both themes, including expanded rows with doubled root text. Those checks cover the concept only.

For implementation, keep each change bisectable. Reassemble and check the committed artifact for each app change. Engine changes require the pinned Emscripten 6.0.10 build, fork diff, licensing and sanitizer checks. Run the normal verification suite and extra browsers before publication. Compare paired results at each step and revert a policy independently if it regresses a device class.

**Note added for 2.3.2.** Until 2.3.1 the page ran a single helper for five seconds at a time whenever Chromium reported "critical" CPU pressure, which a conversion causes by itself. The Chromium figures above were measured with that rule active, so runs longer than a few seconds may read too slow. Measure them again before comparing with newer versions.

**Remaining validation.** Standalone Safari and Home Screen behavior, physical iPad and Android hardware, sustained heat, multi-GiB storage pressure, external and cloud-backed writes, screen readers and production deployment remain outside these local tests. The engine experiments are conditional on sustained profiling.
