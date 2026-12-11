# Discpress engineering remediation — 11 December 2026

The review covered 18 findings against `0606276`. The last change to the application is `9125d4d`. The version stays at 2.0.1 for local testing. No tag, release or deployment was made.

The [assembled offline file](../dist/discpress.html) has SHA-256 `ac26cf29b827e6a914aa1a4a699ae3139985a48952ec6a225bd4bdbb271343a8`. The engine, WebAssembly, compression settings for default conversions and packaged database bytes are unchanged.

## Changes and evidence

| Finding | Behavior after remediation | Regression evidence or review |
| --- | --- | --- |
| 1 | Recovery checks every byte of each source and binds the checkpoint to engine, app version, arguments and input layout. A mismatch starts a fresh conversion. | [Recovery](../tests/ui/recovery.spec.js) changes two unsampled bytes and switches presets. Unchanged one- and four-thread resumes must match native output. |
| 2 | Approval applies to a specific destination, relative directory and filenames for one run. Cancel clears it. | [Folder scenarios](../tests/ui/overhaul5.spec.js) retarget a canceled queued job and check the original sentinel. |
| 3 | Batch conflicts include correction files. A late sidecar still needs approval if a file exists. | A seeded CHD and SBI appear together in the replacement dialog. |
| 4 | Automatic, manual and Save all playlist writes ask before replacing an existing file. | Declining the automatic prompt preserves the custom playlist. |
| 5 | A successful exit alone cannot establish a raw SHA-1 check. Missing evidence yields “Verification unavailable”. | Import and creation with compression disabled, plus [verification controls](../tests/ui/verify.spec.js). |
| 6 | A DAT must account for the complete track set and any explicit track positions. Split tracks and a merged image are alternate layouts. Descriptors are separate. | [DAT tests](../tests/ui/dat.spec.js) cover extra, reversed, duplicate, merged and split tracks, plus CHD verification. |
| 7 | Reopening a saved CHD checks length and the original 124-byte header before trusting the handle. Verification still checks the data. | Both a different CHD in a folder and an equal-length replacement after Save all are rejected. |
| 8 | The browser understands cooked, raw and absent subcode as distinct values. | Stock CD and GD-ROM images no longer receive false findings. |
| 9 | Folder playlists use relative paths from successful writes. A missing file or a different root prevents writing an incomplete playlist. | Separate additions produce paths to the actual files. Root comparison is conservative and may skip equivalent folders selected through different handles. |
| 10 | Both rebuild stages handle storage fallback, including memory already held by the temporary extraction. New CHDs from repair honor automatic verification. | Synthetic PSP repair tests decline a fallback and compare a successful round trip to the original ISO. |
| 11 | Legacy switches incompatible DVD-only output back to CHD and displays a notice. | ISO and CSO inputs exercise ZSO and both CSO variants, switching to Legacy and back. |
| 12 | Removing a DAT leaves completed files alone and restores automatic naming on rerun. Explicit edits are retained. | A second download after removal no longer uses the withdrawn catalog title. |
| 13 | The batch summary is in a named region after the jobs. | [Accessibility tests](../tests/ui/a11y.spec.js) check the landmark in both themes. |
| 14 | Release tags must match the selected commit's VERSION. CI must succeed for that SHA on the default branch via push or manual dispatch. | [Offline guard tests](../scripts/test-release-guards.sh) cover wrong labels, missing VERSION, branch, event, SHA, tags and draft retries. |
| 15 | A retry skips upload only when the actual HTML digest and checksum sidecar agree with the expected release. | Local stubs exercise both mismatch directions and a missing asset. [Recovery instructions](../web/README.md#release-retries) cover a failure after Pages deployment. |
| 16 | Browser tests probe private storage, handle memory-only sessions and exercise both downloads and simulated iPhone sharing. | [Mobile](../tests/ui/mobile.spec.js), smoke, verification, DAT and recovery cases run across the applicable projects. |
| 17 | Benchmarks validate each repeat before files can be reused, compare complete filename sets and contents, record input and tool provenance, reject incompatible comparisons and display MiB/s. | [Comparison tests](../tests/bench/checks.test.js) cover a missing audio track, duplicate names and different inputs. |
| 18 | Recovery availability is visible before starting. Redump results distinguish track-only matches from full-disc checks. An enriched mismatch cannot promote a release. | [CHD cases](../tests/ui/chd.spec.js) inject synthetic records with no digest, matching digest, different digest and different track count. The generator reports coverage. |

## Operating limits

- Recovery adds an initial read of eligible inputs. It hashes 8 MiB chunks and then the ordered chunk digests. A pre-remediation sampled checkpoint cannot establish a safe match. Keep the original files and restart those jobs. The additional read cost on multi-gigabyte physical media has not been measured.
- The packaged database is still the 2026.08.01 snapshot. All 33,312 entries in 17 system groups matched the source fields. It contains zero full multitrack digests. For a track-by-track comparison, load a suitable DAT.
- Historical commits without VERSION are ineligible for automatic republication under the new release guard. All release testing used local fixtures. Publishing still requires separate approval.
- Emulated devices and simulated file handles do not establish performance, screen reader usability or storage reliability on physical phones. No Apple device or live Pages deployment was used for these checks.

## Validation record

The final Chromium suite used the committed HTML and both native references. The additional projects ran smoke, hosted/offline, verification, recovery, DAT and mobile tests where applicable. All completed checks passed.

| Project | Passed | Skipped | Reason for skips |
| --- | ---: | ---: | --- |
| Desktop Chromium | 440 | 0 | |
| File URL | 7 | 9 | Private storage unavailable in this mode |
| Emulated iPhone Chromium | 25 | 0 | |
| Emulated Android Chromium | 15 | 10 | iOS-specific tests |
| Layouts | 18 | 0 | |
| Desktop WebKit | 30 | 9 | Private storage probe failed |
| iPhone WebKit | 25 | 0 | |
| Firefox | 39 | 0 | |
| **Total** | **599** | **28** | |

The checkout used existing local Codex workflow changes, including the Apple Silicon upstream timeout handling in the engine suite. Each of the eight commits touching the HTML also passed an independent assembly check from an archive of its tracked sources. The working checkout passed the MAME diff and licensing checks. The release and CI workflows parsed as YAML and their 20 shell blocks passed Bash syntax checks after substituting placeholders for GitHub expressions.

Run the checks from the repository root with the dependencies and both native reference builds installed. Keep Playwright runs and benchmarks sequential.

```sh
./scripts/check-dist.sh
./scripts/check-licenses.sh
bash scripts/test-release-guards.sh
node --test tests/bench/checks.test.js
WORKERS=3 REQUIRE_NATIVE=1 npm --prefix tests test -- --forbid-only
EXTRA_BROWSERS=1 WORKERS=3 REQUIRE_NATIVE=1 npm --prefix tests test -- \
  --project=webkit --project=iphone-webkit --project=firefox \
  ui/{smoke,hosted,verify,recovery,dat,mobile}.spec.js
npm --prefix tests run bench -- --quick --threads 1,4 --presets default,plan \
  --repeat 2 --no-native-timing --compare latest
```

The quick benchmark checked 32 operations across two fixtures, two presets, one and four threads, creation and extraction, twice each. After the final recovery display change, two more four-thread runs each verified eight operations. The last run populated all eight baseline comparisons. These are correctness checks on synthetic images. They do not measure sustained throughput on large discs.
