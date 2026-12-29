# Engine & WebAssembly Rules (`engine/CLAUDE.md`)

Applies to `engine/` (`mame/`, `libdeflate/`, `libm/`, `lz4/`, `FILES`, `mame-0.289.diff`), `wasm/` (`Makefile`, `sources.mk`, `link.sh`, `par_lib.js`, `wasm_helper.cpp`, `ciso.cpp`, `ecm.cpp`, `audio.cpp`, `7z_stream.c`, `stb_vorbis.c`, `minimp3.h`, `minimp3_ex.h`, `version.cpp`, `shim/`), and `build.sh`.

## Fork Layout & Licensing

- **`engine/mame/`** holds MAME 0.289 (`mame0289`, commit `f34f02505e32c1993c6a782b6814232cbfc74e36`) `chdman` and the MAME source/header/3rdparty files it links (including LZMA SDK 23.01 7z decoder C files for browser `.7z` streaming, all listed in `engine/FILES` sorted in `LC_ALL=C`), at MAME's original paths.
  - Edit forked MAME files in place, keep their paths, and run `./scripts/engine-diff.sh` to update `engine/mame-0.289.diff` (displayed in Help → About; verified in CI via `--check`; see root `CLAUDE.md` for macOS GNU `diffutils`).
  - **All new code goes outside `engine/mame/`** (e.g., `wasm/`, `engine/libdeflate/`, `engine/libm/`, `engine/lz4/`). Browser-only C/C++ helpers live in `wasm/` (`ciso.cpp`, `audio.cpp`, `7z_stream.c`, `stb_vorbis.c`, `minimp3.h`, `minimp3_ex.h`).
  - Unmodified MAME 0.289 is fetched on demand into `third_party/mame` via `./scripts/fetch-mame.sh` for diffing and building the upstream oracle (`scripts/build-upstream.sh`).
- **Permissive licensing only (`scripts/check-licenses.sh`):**
  - Every file under `engine/mame/src/` must declare `license:BSD-3-Clause` in its first 3 lines (exception: `engine/mame/src/lib/util/md5.h` is `license:Public Domain`).
  - No GPL, LGPL, AGPL, or CC-BY-NC code or license text may exist anywhere in `engine/` or `wasm/` (third-party `wasm/` code must also stay permissive: `stb_vorbis.c` Unlicense, `minimp3*.h` CC0-1.0). Top-level entries in `engine/` are restricted to an allowlist (`mame`, `libdeflate`, `libm`, `FILES`, `mame-0.289.diff`, `README.md`, `CLAUDE.md`).
  - Bundled MAME 3rdparty libraries (`zlib`, `lzma`, `flac`, `zstd` under its BSD option) and external libraries (`engine/libdeflate` and `engine/libm`, both MIT, and `engine/lz4`, BSD 2-Clause) must retain their license files.

## Output Compatibility Contract (`docs/chd/fork-plan.md`)

Check `docs/chd/fork-plan.md` §3 before any change that affects CHD output:

- **Tier R (Reference — default):** Default settings must produce CHDs **byte-identical to unmodified MAME 0.289 `chdman`** (as built on Linux with MAME's bundled codecs and glibc FMA `libm`), regardless of thread count or SIMD vs. non-SIMD build.
  - Never pull code blindly from MAME `master`: post-0.289 lowered LZMA level `8 → 6` and broke Dreamcast GD-ROM layout (`tests/ui/gdrom.spec.js`).
- **Tier C (Compatible — opt-in):** Same CHD SHA-1 and codec list/hunk size as Tier R, but different compressed bytes or non-checksummed metadata (e.g., `--codecplan`, `--libdeflate`, `--ultra`, `--keepcue`), plus lossless utilities (`copy --stripmeta`, single-pass `verify --redump`). Must remain strictly opt-in.
- **Tier X (Extended — opt-in with emulator warnings):** Zstd (`cdzs`/`zstd`, `--zstd-level 1–22`), non-default hunk sizes (except PSP `2048`), subcode ingest, sessions (`--sessions` / `CHSE`), reversible layout provenance (`--trailer` / `DPRC0001`), parent CHDs.
- **Deterministic libFLAC math (`engine/libm/`):** libFLAC's Tukey window (`cosf`) and residual estimation (`log`) depend on the last bits of `libm`. Every engine build (native and wasm) must call `engine/libm/flac_libm.c` (`discpress_cosf`, `discpress_log`, compiled with `-ffp-contract=off`) and **never** the system `libm`, or `music-cd` fails byte-for-byte checks.

## Multi-Core Coroutines & Browser Hooks

Discpress achieves multi-core compression and decompression **without pthreads or `SharedArrayBuffer`** (no COOP/COEP headers required):

- **Resumable C++20 coroutines (`chdman_task` in `chdman.cpp`, no Asyncify):**
  - Compressing commands (`createraw`, `createhd`, `createcd`, `createdvd`, `createld`, `copy`, `compress_common`) and reading commands (`verify`, `extractraw`, `extracthd`, `extractdvd`, `extractcd`) are C++20 coroutines.
  - In the browser (`#ifdef __EMSCRIPTEN__`), `app/worker/job.js` calls `chdman_begin` and, while it returns `-1` (paused), awaits `Module.parWait()` or `Module.rdWait()` and calls `chdman_resume` (or `chdman_abort` on cancel; binary progress lives at `_wasm_progress_ptr`). Natively, `main` runs commands straight through.
- **C++20 native thread pool, work buffer & memory footprint (`chd.h`, `chd.cpp`):** `chd_file_compressor` replaces MAME's `osd_work_queue` with a C++20 `std::thread`/`std::mutex`/`std::condition_variable` worker pool (no 16-thread cap; `-np 1` runs inline with zero worker threads; `hashmap` uses `std::atomic` acquire/release bucket heads; `compress_abort()` stops and joins reader/worker threads cleanly on early error/unwind). Dynamic work buffer `m_work_buffer_hunks` sizes to `clamp(8 MiB / hunk_bytes, 256, 4096)` rounded to 256-hunk multiples (256 for parent CHDs). Under `#ifdef __EMSCRIPTEN__`, it allocates only 1 `chd_compressor_group` instead of 16 (~30 MiB less memory per browser job worker).
- **Multi-core compression:** `chd_file_compressor` (`chd.cpp`) passes `par_flags = (libdeflate ? 1 : 0) | (ultra ? 2 : 0) | (zstd_level << 8)` to `wasm_par_enabled` and hands hunks via `wasm/par_lib.js` (`Module.parSubmit`) with per-hunk codec-slot bitmasks (`codec_plan_codecs`) to helper workers running `wasm_helper_*` (`wasm/wasm_helper.cpp`, including batched `wasm_helper_compress_batch` and `wasm_par_complete_batch` with coordinator-owned addresses, eight metadata words per hunk and payload bytes for compressed hunks only).
- **Source plan & hashing (create):** `chd_file_compressor::source_plan` describes the input as `source_run`s (file, offsets, unit sizes, byte swap); `chd_rawfile_compressor` and `chd_cd_compressor` implement it, and a compressor that can't returns no runs. When the page takes the plan (`wasm_par_source_ready`), chdman reads no hunks: items go out without data, helpers return stored hunks as payload too, and the SHA-1 comes from the page as a 92-byte state (`put_sha1_state`/`get_sha1_state`, `wasm_par_hash_state`). `wasm_par_load` makes chdman read a batch after all.
- **Multi-core extract & verify:** Before each buffer's reads, commands `co_await read_ahead(...)`. `chd_file::wasm_read_ahead` (`chd.cpp`, browser-only) hands the hunks of two windows to helpers. When the CHD is a picked file (`wasm_rd_direct` compares headers), `wasm_rd_submit_at` passes only offsets and helpers read the file; otherwise chdman reads the stored window in one go and passes the bytes (`wasm_rd_submit`). Helpers check each hunk's CRC-16 before `wasm_rd_done`. `read_hunk` does by itself what they couldn't, so errors keep chdman's words.
- **Verify without the data:** `do_verify` asks the page to keep what the helpers decompress and hash it in order (`wasm_hold_begin`, `wasm_held`, `wasm_hold_result`): SHA-1, and the tracks' CRC-32s for `--redump`. If hashing fails, it starts again with the plain loop. Change both loops together.
- **Crash-resumable OPFS checkpoints:** `wasm_ckpt_enabled`, `wasm_ckpt_requested`, `wasm_ckpt_save`, and `wasm_ckpt_try_resume` (`wasm/par_lib.js`) persist/restore compression state (SHA-1 + delta map) across reloads, restoring map chunks via exported `_wasm_ckpt_restore_chunk` (`chd.cpp`). Helpers and the source plan are set up before `wasm_ckpt_try_resume`, which checks the converted hunks against the source (`_wasm_ckpt_hash_source` where helpers can't) and returns -1 if they changed. A checkpoint is due at a multiple of 256 (the page keeps the SHA-1 there) and of half the work buffer (where a read ends); in the background at every 256, so `async_read` must cope with a start in the middle of half a buffer. The buffer isn't always a power of two: MiSTer's 9,792-byte hunks give 768.
- **Streamed output backpressure:** `wasm_out_full` pauses compression and `read_ahead` while `StreamStore` has > 64 MB unwritten.
- **Exporting C functions:** Any new `extern "C" EMSCRIPTEN_KEEPALIVE` symbol in `wasm/` or `engine/` **must** be added to `-sEXPORTED_FUNCTIONS=...` in `wasm/link.sh`.
- **`wasm/` support files:** `sources.mk` lists compiled engine sources; `shim/SDL2/SDL.h` stubs minimal SDL types; `version.cpp` supplies version strings; `ecm.cpp` implements ECM sector reconstruction reusing `cdrom.cpp`'s word-at-a-time `ecc_generate`; `audio.cpp` (with `stb_vorbis.c`, `minimp3.h`, `minimp3_ex.h`) decodes audio cue tracks; `7z_stream.c` streams `.7z` solid folders via `wasm_7z_write`; `ciso.cpp` unpacks the blocks of CSO and ZSO sources and packs those of the ones the page makes, with libdeflate and LZ4, and unpacks each again to compare.

## Compiler Flags & Reproducible Build Rules

- **Experiment flags:** `make -C wasm ... EXTRA="<flags>"` appends flags to every compile (empty by default).
  - **Never use `-flto`:** yields no measurable speedup and breaks C++ exceptions under `-fwasm-exceptions` (DVD creation dies with an uncaught `WebAssembly.Exception`).
  - **Never use output-changing flags** such as `-ffast-math` (alters FLAC bytes).
- **Pinned Emscripten version (`6.0.10`):**
  - `build.sh` requires exact Emscripten `6.0.10` (commit `d6c521a7f05449857c76bd99e396895583cf2083`) so `.github/workflows/rebuild.yml` reproduces `dist/discpress.html` byte for byte on another machine.
  - `EMSCRIPTEN_ANY=1` allows experimental builds with other versions, but omits `build/engine-sources.sha256` so `scripts/check-dist.sh` and releases refuse the output.
  - `build.sh` fails if the SIMD and non-SIMD Emscripten JS glue differ, and tracks compiler version + `EXTRA` in `.build-stamp` inside `build/obj-wasm*` to clean stale object dirs automatically.
- **Source hash boundary (`scripts/engine-sources.py`):**
  - Hashes `build.sh` plus every tracked or non-ignored file in `engine/` and `wasm/` **except** `*.md`, `engine/FILES`, and `engine/mame-0.289.diff`.
  - Any edit to `build.sh`, `engine/`, or `wasm/` (other than those exclusions) **requires running `./build.sh` with Emscripten `6.0.10` and committing the updated `dist/discpress.html`**.
- **Paths with spaces & macOS caveats:** Relative Make paths keep spaces-in-paths working (see root `CLAUDE.md`).
- **Rewritten inner loops (`tests/loops/check.sh`):** a loop that must give what MAME's gives (SHA-1, zlib's `longest_match_deep`, libFLAC's predictor, libdeflate before zlib) is compared with the original there, natively and in WebAssembly with and without SIMD, because native tests never run the `__wasm_simd128__` code. Add yours, put a mistake into it on purpose and see that the check fails. `scripts/original-files.sh` gives the unmodified files.
- **Sanitizers (`scripts/build-sanitized.sh`):** Builds `build/chdman-san` and `build/cdprobe-san` with ASan + UBSan (`-fno-sanitize-recover=undefined`), passed to `ui/engine.spec.js` via `CHDMAN_ENGINE` and `CDPROBE_ENGINE`. Full ASan + LSan + UBSan parity with `tests/support/lsan.supp` runs in `.github/workflows/sanitizers.yml` (see root `CLAUDE.md` for macOS Apple Silicon `ASAN_OPTIONS=detect_leaks=0`). Only leaks verified present in unmodified chdman 0.289 belong in `tests/support/lsan.supp`.
