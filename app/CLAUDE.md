# App Layer Rules (`app/CLAUDE.md`)

Applies to `app/` (`index.html`, `ui.js`, `ident.js`, `quirks.js`, `archives.js`, `worker/`, `style.css`, `help.html`) and how they assemble into `dist/discpress.html`.

## Single-File Assembly (`scripts/assemble.py`)

`scripts/assemble.py` substitutes exact placeholders (each must appear **exactly once** via `replace_once`):

- `/*STYLE*/` ← `app/style.css`
- `<!--HELP-->` ← `app/help.html`, with `/*DBVER*/` (database version) and `/*VERSION*/` (root `VERSION`) substituted (contains `#patchBox` / `#patchPre`, lazily populated by `loadPatch()`)
- `/*UI*/` ← `app/ui.js`, with `/*IDENT*/` (`app/ident.js`), `/*QUIRKS*/` (`app/quirks.js`), `/*ARCHIVES*/` (`app/archives.js`), `/*VERSION*/` (root `VERSION`), and `/*ENGINE_SHA*/` (first 12 hex chars of `engine-sources.sha256`, or `'dev'`) substituted; `/*GAMEFACTS*/{}` inside `ident.js` ← validated JSON built from `db/facts/*.tsv` (`game_facts`; schema and licensing rules live in `db/facts/README.md` and `discpress-db-and-brand`)
- `/*WORKER*/` + `/*WORKER_CRC*/` ← Emscripten glue `build/chdman.js` + the files of `app/worker/` joined in the order of `scripts/worker_source.py`, embedded as `text/plain` with its CRC-32 in `data-crc` (verified at runtime by `Engine.workerUrl()` before creating the Blob URL)
- `/*WASM_SIMD*/`, `/*WASM_BASE*/`, `/*PATCH*/`, `/*GAMEDB*/` ← gzip (`mtime=0`, OS byte `3`) + base64 payloads (plus `/*SIMD_SIZE*/`, `/*BASE_SIZE*/`, `/*PATCH_SIZE*/`, `/*DB_SIZE*/`):
  - `/*GAMEDB*/` packs `db/db.json.gz` compiled into the compact columnar binary format `DPDB\x02` (`encode_gamedb_bin`), then gzipped and base64-encoded
  - `/*PATCH*/` embeds `engine/mame-0.289.diff` + the 10 new files (`wasm_helper.cpp`, `ciso.cpp`, `ecm.cpp`, `audio.cpp`, `7z_stream.c`, `par_lib.js`, `version.cpp`, `shim/SDL2/SDL.h`, `engine/libm/flac_libm.h`, `engine/libm/flac_libm.c`) in `#patch-src`, lazily inflated by `loadPatch()`
- After `</html>`, `assemble.py` appends `<!-- engine sources sha256 … -->` from `build/engine-sources.sha256` (without it, `assemble.py` warns and `scripts/check-dist.sh` refuses the page).

**Hard syntax rules:**
- Plain ES5-style browser JS (`var`/functions, no modules/imports).
- No inlined JS (`ui.js`, `ident.js`, `quirks.js`, `archives.js`, `worker/*.js`) may contain `</script`, `<!--`, or `<script` (case-insensitive).
- `app/style.css` may not contain `</style`.
- `app/worker/core.js` must open with its header comment (`/* chdman web worker:`) because `scripts/extract-build.py` uses it as a fallback boundary when `app/worker/` has been edited since `dist/discpress.html` was last built.
- `ui.js` selects the SIMD or baseline wasm at runtime via `WebAssembly.validate`.

## Main Thread Architecture (`app/ui.js`, `app/quirks.js` & `app/archives.js`)

`app/ui.js` is one IIFE owning the job model, CLI builder, OPFS bookkeeping (`Store`), persistent handles (`HandleStore`), settings, recovery, and worker orchestration (`Engine`):

- **Input grouping & container formats:**
  - Files group into jobs by descriptor (`.cue`, `.gdi`, `.toc`, `.nrg`, GOG `.ins`, Alcohol 120% `.mds`/`.mdf`, etc.).
  - CloneCD `.ccd` (v2 `[Entry N]` and v3 `[TRACK n]`) translates into a cue sheet for its `.img` by `ccdToCue`, with an opt-in Tier-X `"Include subchannel data (CD+G / RW_RAW)"` toggle when `.sub` is present (transposing planar 8×12 `.sub` → interleaved `RW_RAW`).
  - Alcohol 120% v1.x (`.mds` + `.mdf`) reads DVDs directly and CDs via `StrideSliceStore` + synthetic `.cue` (auto-extracting PS1 LibCrypt `.sbi` from `+96B` interleaved Q subchannels via `sbiFromMdf`); v2 `.mdx` is refused; ImgBurn DVD-9 `.mds` sidecars next to `.iso` are skipped cleanly.
  - DiscJuggler `.cdi` (v2/v3/v3.5) parses trailer/sessions/tracks via `parseCdi`: 1-session `.cdi` converts to CHD; multi-session `.cdi` identifies the disc (`IP.BIN`), recommends keeping `.cdi`, defaults to 1-click `.cue + .bin` extraction (`cdi-extract`), and offers guarded Tier-X Flycast 2.8+ CHD mode on compatible 2-session Audio+Data MIL-CDs.
  - Audio track cues (`.flac`, extended/RF64/24-bit/float `.wav`, `.aiff`/`.aifc`, `.ogg`, `.mp3`, plus GOG `.ins`) decode on demand via WASM `AudioStore` (`wasm/audio.cpp`) into Red Book 44.1 kHz 16-bit LE stereo PCM (matching Redump/DAT checksums for lossless tracks, warning with `lossy-audio`/`resampled-audio` otherwise).
  - `.cso` / `.zso` becomes an input flagged `ciso`, passed to chdman as `<name>.iso`. PSP/PS2 DVD cards and DVD CHD `Extract` can also write `--block=2048` CSO v1, CSO v2, or ZSO (`ciso-write`): helpers read or unpack the source, pack each block, and unpack it again to compare (`cisoBatch`).
  - Original Xbox `.iso` (XGD1 `0x18300000` or un-scrubbed XISO `0`) defaults to creating a scrubbed `.xiso.iso` for `xemu` via pure-JS `xiso-repack` (preserving exact XDVDFS AVL trees and `FILETIME`).
  - ECM `<name>.ecm` stands for `<name>` (referenced by a descriptor or a lone `.bin` via `trackFile`), flagged `ecm`.
  - PS1 `EBOOT.PBP` creates one job per disc; `sniffPbp` reads each disc's TOC into a cue sheet and flags the image `pbp`.
  - `.zip` and `.7z` archives join the picked file list (`zipEntries`, `un7zEntries` in `app/archives.js`): cards come from the archive's directory, whose CRC-32s seed `crcCache`.
    - Only `UNPACK_FIRST` files (descriptors, and formats a worker opens: `.chd`, `.pbp`, `.ecm`, `.cso`, audio …) are unpacked when added. A disc image is a `PackedFile`: `size`, `name` and `slice().arrayBuffer()` like a `File`, unpacked from its start as far as it is read. It isn't a `Blob`, so posting one to a worker throws: pass `Unpacked.file(f)`, as `unpackedInputs` and `crcWorker` do.
    - While an archive is opened, a card (`Opening`, `#opening`, not one of `jobs`) takes the start screen's place, with progress and Cancel. It shows after 150 ms, so most archives never need it.
    - `unpackForJob` unpacks a job's files when it starts, checked by a `FileSink` with the engine's `crc32`, into OPFS `chdman-unzip/` (else memory up to `UNZIP_MEM_MAX`). `Unpacked` holds two sets of files at most (one in memory): the running job's and the next one's (`unpackNext`). Never wait for one hold while keeping another.
    - A `.7z` block can only be unpacked from its start (`runUn7z`: one pass per block). Images before a cue sheet of 32 MiB or more are kept if a set is free, else only their first bytes are.
    - Checksums of parts of a packed file (a disc in one `.bin`) wait for its conversion (`sumsWait`).
  - Unsupported formats (`UNSUPPORTED`: `.mdx`, `.isz`, `.hdi`, `.nhd`, `.vhd`, `.rar`) produce an explanatory card instead of being ignored.
- **Target Environments, CHD Auditor & Reversible Repairs:**
  - `#targetSelect` in `#chips` (mirrored by `#setTarget` in `#settings`) selects one of 7 `TARGETS` (`auto` by default, `universal`, `fast-universal`, `esde-modern`, `handheld-linux`, `mister`, `legacy`), coordinating default preset, PS2 CD/DVD mode, reversible layout repairs, `--keepcue`, and `.m3u` folder layouts (`flat`, `esde`, `discs`, `minui`); `settings.folderLayout` (`flat`, `tree`, `console` via `CONSOLE_DIRS`) controls folder organization.
  - `buildRepairedCueJob` (`app/quirks.js`) implements reversible Tier-X cue/disc layout repairs (`gaps`, `sessions`, `mode2`, `dcgaps`, `pcsession`) using `ZeroStore`/`ConcatStore`, `--sessions` (`CHSE`), and `--trailer` (`DPRC0001` reversed on `extractcd --redump`).
  - `auditChd` (`app/quirks.js`) runs 12 health checks on loaded `.chd` files, rendered in `#chdAudit` with 1-click `copy` (`--stripmeta`, `-hs 2048`, codec re-encode) and 2-step rebuild repairs.
- **Command building, profiles & quirks:**
  - `buildJob` builds chdman argument lists; `PROFILES` (applied via `applyIdent`) provides console-specific CHD type and hunk size (e.g., PSP `2048`), Zstd warnings (`noZstd`, for all presets using Zstd), MiSTer warnings (`noMister`), Xbox XISO defaulting (`xiso: true`), notes for systems whose emulators don't load CHDs (`keep`: does not force CHD type), and DOSBox Pure hints.
  - **Compatibility mode & target presets:** `settings.compat` (migrating stored `ps2dvd: 'cd'` from ≤ 1.8; `COMPAT_NAME`) turns PS2 DVD games into CD CHDs (for AetherSX2, NetherSX2, and PCSX2 builds before April 2023) and makes Zstd presets warn for every console (`ZSTD_OLD`). The Automatic target selects `plan` for supported `PROFILES[sys].balanced` media and `default` elsewhere. `job.opts.preset` is always concrete. Keep the `auto` sentinel in the Options selector only. A compatible manual preset (`job.presetEdited`) wins until the user returns to Automatic. Jobs capture the target at enqueue time. On the `mister` target, `defaultPresetFor` falls back from `mister` to `plan` for non-MiSTer consoles / Sega CD 32X / DVDs, and on `legacy` target switches `pc` discs to `none` (DOSBox Pure).
  - Per-console and per-disc rules live in `QUIRKS` (`app/quirks.js`), each with a stable `id` rendered as `data-quirk` on its note:
    - `act: 'nokeepcue'` omits `--keepcue` (Saturn, Sega CD, and PC Engine CD: Kronos, Yabause, jgenesis reject unknown metadata tags).
    - `act: 'serialname'` names NAOMI, NAOMI 2, Triforce, and Chihiro GD-ROMs `<serial>.chd` (e.g. `gds-0014.chd`) when a `GD[LSTX]-nnnn` serial is known, falling back to `act: 'norename'` (`naomi-name`); `arcade-norename` (`ks573`, `ns246`) uses `act: 'norename'` (via `renameWanted`).
    - `warn: true` renders in warning colour; more than two non-warning notes are grouped.
    - Evaluated against `quirkCtx` (identification + `discModel` from `cueModel`/`tocModel`/`nrgModel` in `ident.js`: tracks, sessions, `INDEX 00`, `PREGAP`, `POSTGAP`).
  - PAL PS1 `.sbi` or DuckStation `.lsd` sidecars pair by filename, identified title, or PS1 serial (`sbiJob`, `pairLooseSbi`), save alongside the CHD under its name, or generate from CloneCD `.sub`/`.subcode` (`scanSub`, `sbiFromSub`) or Alcohol `.mdf` subchannels (`sbiFromMdf`), detaching if identified as another console (`detachSbi`). `GameFacts` loads `db/facts/libcrypt.tsv` (`libcrypt-missing`) and `db/facts/saturn-cart.tsv` (`saturn-rom-cart`, `saturn-mpeg-card`, `saturn-ram-4m`, `saturn-ram-1m`).
  - Multi-disc sets show disc count (`GameDB.discCount`; `data-quirk="set-incomplete"` set by `renderResult`, not `QUIRKS`) until all discs convert; two or more `(Disc N)` / `(Disc A)` results generate an `.m3u` on the first disc's card (`discSet`).
- **Input guard rails (`app/ui.js`):**
  - chdman 0.289 reads descriptors byte-for-byte with case-sensitive keywords and loops forever on 0 tracks. `descriptorJob` decodes descriptors (`decodeText`: BOM, UTF-16, Windows-1252), and `fixDescriptor` supplies a normalized copy (LF line ends, upper-cased cue keywords, quoted filenames with spaces/apostrophes, and `TRACK nn CDG` rewritten to `AUDIO RW_RAW` parsed natively by chdman 0.289 with `cdg-subcode` warning) or rejects the job (`job.invalid`: no tracks, track numbers outside 1–99).
  - Engine reads cdrdao TOCs and Nero stored pregaps natively; `probePlan` in `ident.js` finds data tracks the same way.
  - Descriptor filenames split via `chdWords` (single/double quotes as chdman does); typed Advanced tab commands split via `shellWords`.
  - Binary `.toc` files are skipped; raw-sector `.iso` files get an `autoCue`; any `nan% complete` progress aborts the run (`STALLED`, including in Advanced tab).
  - Track matching (`pickTrack`) resolves from the descriptor's own folder, referenced subfolder, or individually picked files—never another game folder's same-named file (e.g., `track01.bin`) or an already-claimed file. Names compare in NFC (`nameKey`, handling macOS NFD `é`), indexed once per added batch (`nameIndex`); duplicates key by path, size, and date (`fileKey`).
- **Execution, warm worker pool, threading & saving:**
  - `Engine.run` borrows one **job worker** (`coordPool`, max 2) plus `N` **helper workers** (`helperPool`, max `Tuning.cap`) connected via `MessageChannel` (`borrowCoord`/`returnCoord`, `borrowHelpers`/`releaseHelpers`, reattached via `attach`/`detach`), with idle-reap timers (`poolIdleMs`: 60 s desktop / 20 s mobile) and WASM memory-cap eviction (`poolMemCap`: 96 MiB coordinator / 64 MiB helper).
  - End every worker with `Engine.stop(w)`, never `w.terminate()`: Firefox before 159 crashes the tab when a worker is terminated while it starts its WebAssembly. `Engine.post` marks a worker as starting. `stop` then asks it to stop and terminates it once it answers `wasm-ready` (`stopWorker` in `app/worker/core.js`), or after 10 s. A new role that blocks before it starts the engine, or never starts it, must post `wasm-ready` first (see `main.js`).
  - `detectDevice()` treats browser names as labels. Probe SIMD and private storage directly. Reported RAM can lower the 1 GiB mobile or 2 GiB desktop working budget and the 4 iPhone, 8 touch or 16 desktop Auto thread ceiling. Idle workers share 3/16 of the budget and expire after 10 seconds when RAM lowers the budget. Lasting CPU pressure rests helpers one at a time on phones and tablets, never on computers, without changing the stored choice. Preserve the user's target, manual choices and default CHD bytes.
  - Without a stored measurement, a conversion of more than 128 MiB (any on a phone or tablet) starts at once with the guessed thread count and finds the right one while it runs: `Tuning.plan` picks the counts to try, `makeTuner` (`scheduler.js`) compares them by a fixed piece of work that helpers time between batches, and the run keeps the best (`tuned`, `spare`). It gives up when the page is hidden, a helper stops or the CPU limit drops. Never delay the first hunk to measure.
  - `Tuning.measure` (the Measure button) measures generic DVD or 2 KiB PSP default, plan and fast workloads. Require a complete foreground sample with initialized helpers. Version 3 caches by browser, CPU count, reported RAM, SIMD support and workload for 45 days. The latest result is also at `chdman-web-tuning`.
  - Extract and verify jobs allocate `readHelpers()`: as many helpers as the thread setting. The job worker mostly waits for them, so don't reserve a core for it.
  - `verifyResult` runs single-pass `verify --redump` (for CD/GD-ROM/DVD; plain `verify` otherwise) on finished CHDs (button, `verifyAfter` setting, or automatically after a helper failure/retry).
  - Memory-only jobs (no OPFS) prompt before running when results may exceed 2 GB (1 GB on touch devices; `memoryNeed`/`confirmMemory`, also in Advanced tab).
  - When `showSaveFilePicker` exists (Chrome/Edge), results ≥ 1 GB (`SAVE_PICKER_MIN`) prompt for destination (`savePicked`) so cancelling keeps them unsaved; plain downloads count as saved once started. Batch folder starts (`startAll` with 2+ folder jobs) show `<dialog id="collisionDlg">` (`showCollisionDialog`: Cancel / Skip existing / Replace all); single-job overwrites use `confirmReplace`.
  - Jobs can be cancelled/removed before chdman starts (`abortStart`); a helper failing to start fails the job immediately instead of hanging.

## Worker & Storage Architecture (`app/worker/`)

One classic script in several files that share a global scope. New files go in the list in `scripts/worker_source.py`.

| File | Holds |
|---|---|
| `core.js` | Errors, module loading, `instantiate` |
| `plan.js` | The source plan: which file bytes each hunk is made of (pure functions, tested in Node) |
| `stores.js` | Every readable and writable store |
| `fs.js` | The Emscripten filesystem driver over the stores |
| `output.js` | Where results go (OPFS, memory, folder) and input staging |
| `scheduler.js` | Batches for the helpers, watchdog, replay, order of the hashed data (job side) |
| `helper.js` | The helper role: read, compress, decompress. The hash role |
| `job.js` | Checkpoints and `runJob` |
| `identify.js`, `archives.js`, `convert.js` | Readers and CRCs; `.zip` and `.7z`; CSO, XISO and CDI output |
| `main.js` | The page's messages |

Appended to Emscripten glue (`build/chdman.js`). Handles **9 roles**: `run` (`chdman_begin`/`chdman_resume`/`chdman_abort`), `helper` (CHD hunk compress/decompress + `ciso-batch`), `reader` (CHD/CSO/ECM/audio sector reads + `wasm_chd_inspect`/`wasm_chd_metadata_list`/`wasm_chd_sha1`), `crc`, `unzip`, `un7z`, `ciso-write`, `xiso-repack`, and `cdi-extract`, plus pool/lifecycle messages (`attach`, `detach`, `visibility`, `throttle`).

Custom Emscripten filesystem (`makeFS`) backends (12 stores):
- `BlobStore`: reads picked files in place via `FileReaderSync`.
- `OpfsStore`: writes outputs to Origin Private File System (also supports preserving `slot0` on checkpoint resume).
- `MemStore`: in-memory fallback when OPFS is unavailable.
- `ZeroStore` & `ConcatStore`: virtual zero-filled sectors and spliced multi-source segments for reversible Tier-X repairs (`buildRepairedCueJob`).
- `StrideSliceStore`: reads fixed-stride sectors from Alcohol `.mdf` / interleaved subchannel images.
- `AudioStore`: windowed WASM audio decoding (`wasm/audio.cpp`) into 44.1 kHz 16-bit LE stereo PCM. `AUD_DAMAGED` (-2) from `wasm_aud_open` or `wasm_aud_read` stops the job and names the file. Never pad or shorten a damaged track.
- `CisoStore`: reads CSO v1/v2 or ZSO as an ISO, all the blocks of a read with one call to `wasm_ciso_unpack`, and the index of the blocks piece by piece. Also used by `reader`, `crc` and the helpers (`unpack`).
- `PbpStore`: reads a PS1 PBP disc as its raw image (16-sector blocks, deflated via `wasm_inflate_raw` or stored).
- `EcmStore`: scans ECM chunk headers placing checkpoints every 1 MiB, rebuilds sync/headers/EDC/ECC windows via `wasm_ecm_decode` (`wasm/ecm.cpp`), verifies final EDC, emits `scan` progress messages to prevent reader timeouts; also serves `reader` and `crc`.
- `CrcStore` (`outMode: 'crc'`): checksums outputs without storing bytes—fallback used by `redumpCheck` (`extractcd --redump` / `extractdvd`) only if single-pass `verify --redump` emits no `Redump:` lines.
- `StreamStore`: streams outputs directly into a chosen folder via File System Access API (`s-*` messages handled by `makeSink` in `ui.js`; guarded by `confirmReplace` / `#collisionDlg`, never deletes an existing file on cancel/error; pins the first 8 MiB and expands dynamically up to 64 MiB via `checkPin` for uncompressed CHD v5 maps; `s-ack` flow control pauses chdman via `wasm_out_full` whenever > 64 MB is unwritten).
- **iOS web-view staging fallback:** if a worker cannot read picked files, it sends `stage-request` and the page streams chunks (`stage-chunk`/`stage-ack`/`stage-end`).

**Who reads and who hashes (create).** chdman describes its input as runs of units (`parSourceRun`), and `planSource` turns them into pieces of the picked files. With a plan, a batch carries hunk numbers and no data: the helper reads its own hunks with `FileReaderSync`, compresses them and returns the bytes, and the job worker puts the batches back in order for the SHA-1.

- There is a plan when every input is a `BlobStore`, a `CisoStore` of one (the helpers unpack its blocks: `plan.packed`), a `ZeroStore` or a `ConcatStore` of those (`storeParts`). For the others (ECM, PBP, audio, stride and staged inputs) the job worker reads and copies hunks into the batches, as before 2.4.
- The SHA-1 runs in a **hash worker** when the job has at least 3 helpers on a computer with at least 4 cores (`wantsHashWorker`), else in the job worker. The engine asks for the hash state at a checkpoint and at the end, and waits until it is there (`parHashState`).
- Batches wait when hashing is more than 32 MiB behind.
- A helper that can't read its hunks answers `unread`. chdman then reads them itself and, if it can't either, reports the error with its own words.
- A retry after an engine failure runs without the plan and without the hash worker (`plain`).

**Extract and verify** work the same way when the CHD is a picked file (`rdDirect`): helpers read, decompress and check the hunks. Extract puts them into the engine's slots, as the job worker writes the files. Verify never sees the data: it goes from the helpers to the hasher (`rdHold`). A hash worker that stops makes chdman verify again in the job worker, with no second run by the page.

**Resuming.** A conversion starts without reading its source first. A checkpoint knows its inputs by name, size and a digest of their first and last MiB (`sourceFingerprint`), and its log has the SHA-1 of every converted hunk. Before a resumed run compresses anything, the converted part is read again and compared (`sourceCheck`): by the helpers with a source plan, else by the job worker. If it matches, the finished CHD is the one a fresh conversion of that file would give, even if the file has changed further on. If it doesn't, the page starts over and leaves the checkpoint listed (`changed`). Keep it that way: never resume on names, dates or the digest alone.

**Helper failure resilience.** Each run gets fresh MessagePorts. Validate the codec acknowledgement, owner, batch ID, lengths, codec mask and item addresses before committing any result. A foreground deadline and probe cover unanswered batches. Freeze these while hidden or waiting for a folder sink. Quarantine a failed worker before releasing helpers. Replay a missing compression batch once, then retry once at lower concurrency and verify the CHD. Only a pure missed deadline may reuse a matching flushed checkpoint. Extract and verify can decompress locally. In Safari, and for the rest of a run in which a helper failed, helpers decompress what they compressed and compare (`selfCheck`, about a tenth more time); a mismatch drops that helper like a trap. Keep the CSO window bounded by the next ordered commit.

## Game Identification (`app/ident.js`)

**Track offsets:** byte positions inside an image with several tracks come from `trackRanges` only (identification, DAT items and `buildRepairedCueJob`). Tracks can have different sector sizes, so a frame number times a track's own sector size is wrong.

Runs on the main thread; reads boot headers via ISO 9660 from raw images or from CHDs via the `reader` role of a pooled job worker (`wasm_probe_*` in `wasm/wasm_helper.cpp`; `doProbe` takes a CHD's header for its card from the same reader, `close()` gives the worker back), and computes CRC-32 in a worker via wasm zlib `crc32` (with JS fallbacks).

- **`detectTrack` detection order:** Sega headers (`saturn` + `satCart`, `dc`/`naomi`/`naomi2`/`triforce`/`chihiro` + WinCE, `segacd` + 32X) → 3DO → GameCube/Wii → FM Towns (`IPL4`), PC-98 (`IPL1`), X68000 (`X68SCSI1`), Bandai Pippin (`detectPippin`) → sectors 0–15 boot scan (PC Engine CD, PC-FX, backup 3DO OperaFS) → CD-i volume descriptor → ISO 9660 volume (PSP / UMD Video / UMD Audio, PS1/PS2 with `hasUdf` & DVD-9 layer break, Konami System 573 `ks573`, `PSX.EXE`-only PS1, PS3, Video CD, CD-i Bridge, Neo Geo CD, Playdia, ISO fallbacks for FM Towns / PC-98 / X68000, CDTV / CD32 / Amiga CD `DISK.INFO`, Xbox/Xbox 360, VM Labs Nuon before `VIDEO_TS`, video discs, else weak `pc`) → without ISO 9660, Xbox/Xbox 360 XDVDFS partition (`XDVDFS_AT`). Audio-only cues check Jaguar CD (`detectJaguar`, `plan.audio`).
- **Serial lookup & ranking:** `canonKey` normalizes per system (e.g., Sega `MK-51064` → `51064`). `serialCandidates` checks exact serial, version-suffix-trimmed serial, and PS1 boot filename. `bySerial` ranks by Sega header disc number (`det.disc`) → size → match kind (`serial`, `trim`, `boot`, `base`) → region (`det.area`, `regionFits`). Trimmed/base matches without size match never auto-name on region mismatch, and if a Sega header title disagrees (`titleFits`), are only offered (`serial-related` with *Use this name*). Note attributes `data-method`, `data-how`, `data-disc`, `data-region` record what matched.
- **Two-phase identification:** `onProvisional` unblocks conversion (`job.identKnown`) as soon as console/serial/sizes are known; checksum later confirms exact release and `renameOutputs` updates finished results unless already saved, user-named, or streamed to a folder (which waits for checksum). Removing a card cancels its checksum (`abortChecksums`).
- **One read of a disc:** a checksum that a card still waits for when its conversion starts, or while it is queued (`sumsWait`), comes from the conversion. `lendChecksums` takes it from its worker, `planSums` (`plan.js`) finds where the file or track lies in the image, the hasher sums it with `wasm_hash_append`, and `giveChecksum` settles the promise in `crcCache`. Whatever the conversion can't give (no helpers, a resumed run, repaired layouts, a failure) goes back to a worker (`returnChecksums`, also from `refreshJob` once the job neither waits nor runs). Every new wait on `identPromise` before chdman starts must return them first, or it never ends.
- **Database & user DATs:** `db/db.json.gz` stores `{version, systems: {key: tsv_rows}}` (6 core fields `name\tserial\tsize\tcrc\ttrack\text`, plus optional `ntrk\tdigest` from `--redump-xml` for full-disc `discDigest` verification) with multiple serials joined by `|` (`entry.serials`); `scripts/assemble.py` compiles it into columnar binary `DPDB\x02` decoded by `GameDB._load` (with JSON fallback). Every key in `db/mkdb.py` must exist in `SYSTEMS` in `ident.js` (35 keys total, including 8 non-DB keys: `gc`, `wii`, `xbox`, `xbox360`, `ps3`, `vcd`, `video`, `pc`). User Logiqx XML / clrmamepro DATs parse via `parseDat` into `Dats` and persist in OPFS `chdman-dats/` (`DatStore`); `datCheck`/`datMatch`/`datApply` match every track by size + CRC-32 (for CHDs via single-pass `verify --redump`, falling back to `redumpCheck`).

## iPhone, iPad & Hosted Version (`docs/ios/README.md`, `web/`)

- **Hosted registration (`initHosted`):** Over `https://`, the page registers `'sw.js'` (deployed flat from `web/sw.js`; network-first, cached fallback after 4 s or on server error) and then injects manifest and PNG icon links.
- **Saving limits:** Share sheet copies files into memory; on iOS, results over `SHARE_MAX` (**256 MB** in Home Screen web apps `iosHomeApp`, **512 MB** in Safari) download instead (routing `<a download>` through `<iframe name="dl-sink">` in `iosHomeApp`). App web views (`iosWebView`) usually cannot download, so `#iosTip` directs users to the online version in Safari.
- **iOS 26 edge blur:** Home Screen web apps get Liquid Glass top blur unless a fixed/sticky box ≥ 90% viewport wide with a solid background and no `backdrop-filter` sits at the top (`LocalFrameView::fixedContainerEdges`). Keep the header `position: sticky` with solid background and no backdrop filter in `mode-shell`. Verified by `tests/ui/mobile.spec.js`.
- **Recovery and storage.** An OPFS job publishes a bounded, CRC-protected `result.v1` after closing its outputs. Validate identity, slot sizes and CHD headers before retiring `ckpt.log` and the alternating `ckpt.0` and `ckpt.1`. `Store.cleanupStale` respects session Web Locks, reads result records and per-slot save acknowledgements, then looks for checkpoints. Treat localStorage as a discovery cache and a record of memory-only losses. `HandleStore` persists chosen output directory handles in IndexedDB.

## Debug Flags (`localStorage['chdman-web-debug']`)

*(Sole reference for all debug flags.)* JSON object supporting:
- `"stage": 1` (async-copy inputs into storage + main-thread CRC) or `2` (fail worker reads to force page chunk streaming, iOS web-view path)
- `"identDelay"`, `"crcDelay"`, `"crcSlow"` (ms delays)
- `"sinkMax"`, `"memMax"`, `"shareMax"`, `"savePickerMin"` (override byte thresholds)
- `"ckptStride"` (override OPFS checkpoint interval in hunks for deterministic mid-conversion resume testing)
- `"pressureStep"` (override the ms between resting one more helper under lasting CPU pressure on phones and tablets, default 30000)
- `"sourcePlan"`: `false` (the job worker reads the source, as before 2.4), `"hashWorker"`: `true` or `false` (always or never hash in a worker of its own)
- `"selfCheck"`: `true` or `false` (always or never let helpers decompress and compare what they compressed)
- `"storageFull"` (bytes a run can write to private storage before it is full), `"helperDeadline"` (override the 5000 ms after which a silent helper is asked, and then given up)
- `"poolIdleMs"`, `"poolMemCap"` (override warm worker pool idle-reap delay in ms and memory-eviction threshold in bytes)
- `"failHelpers"`: `"one"`, `"all"`, `"always"` (simulate WASM traps), `"lie"` (wrong hunk response), `"unread"` (one helper can't read the source), `"spoil"` (one helper compresses wrongly, as faulty browser engines have; also for CSO and ZSO) or `"hash"` (the hash worker traps)
- `"failStorage"`: `"lock"` or truthy (simulate locked/missing OPFS)
- `"unzipFull"`: simulate full storage while a file of an archive is unpacked (`"shared"`: only while another disc is, too)
- `"keepFrom"`: bytes of images before a `.7z` block's cue sheet from which they are kept (32 MiB)
- `"stallMs"`: ms without a word from the job worker before the card says so (instead of 30 s, or 90 s with helpers)
- `"storeDelay"`: ms before the page looks for private storage (a slow check, as Firefox's can be)
- `"hosted"`: simulate `https://` online mode (service worker + manifest) locally
