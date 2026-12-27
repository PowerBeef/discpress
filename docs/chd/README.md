# CHD and chdman: research dossier for the Discpress fork

This is research done on 2026-09-27 to prepare a hard fork of MAME's `chdman` for Discpress. It covers:

- the CHD format and its codecs;
- chdman's internals;
- how CD, GD-ROM and DVD discs are modelled;
- how some 60 emulators, frontends and tools read CHDs;
- chdman's history and community;
- encoder technology;
- first-hand measurements.

**How it was produced.** Seven research lanes worked in parallel from primary sources: MAME's git history, plus the source of each emulator and library at a recorded commit. Each lane ran its own experiments. A codec lab (in [lab/](lab/)) produced the measurements.

**How to read it.** Start with this page and [fork-plan.md](fork-plan.md). The lane reports are the reference material behind them.

| Document | What it covers |
|---|---|
| [fork-plan.md](fork-plan.md) | **The synthesis:** the compatibility contract, output tiers, and a milestone roadmap with measured gains and each milestone's status as of Discpress 2.0.1 (milestones 0, 5, 6 and 7 done; 1 to 4 nearly complete) |
| [measurements.md](measurements.md) | Per-codec economics, codec-selection policies, encoder variants, hunk sizes, the 0.289 drift, native vs wasm |
| [format.md](format.md) (lane A) | Byte-level spec of CHD V1–V5 (headers, maps, metadata, hashes), every codec, and what decoders let an encoder change (tested with MAME, five libchdr versions and chd-rs) |
| [chdman-internals.md](chdman-internals.md) (lane B) | Every command and option, the compression pipeline and threading, performance, defects, the Discpress wasm patch, licensing of every file |
| [optical-media.md](optical-media.md) (lane C) | The CD/GD/DVD data model, cue/gdi/toc/nrg parsing, sessions, CD+G, round-trips against 72,022 Redump cues, parser bugs, input formats |
| [ecosystem-sony-dreamcast.md](ecosystem-sony-dreamcast.md) (lane D1) | PS1/PS2/PSP/Dreamcast emulators, RetroArch's scanner, RetroAchievements hashing, MiSTer, frontend conventions |
| [ecosystem-other.md](ecosystem-other.md) (lane D2) | Sega CD, Saturn, NEC, Neo Geo CD, 3DO, Amiga, CD-i, Jaguar, PC and multi-system emulators; the libchdr family tree; who can read zstd |
| [history-community.md](history-community.md) (lane E) | Release-by-release history of chdman and CHD, user pain points, third-party tools, alternative implementations, competing formats |
| [encoders.md](encoders.md) (lane G) | Deflate, LZMA, FLAC and zstd encoders the readers still accept, hashing, WebAssembly and platform features, a ranked option table |
| [lab/](lab/README.md) | The measurement harness, encoder-variant build, corpus builder and scripts |

---

## Problems in the shipped app (1.0–1.2.0)

Found during this research and verified independently of the lane that found them. Discpress 1.2.1 fixes 1–3 and guards against 4 (see [fork-plan.md](fork-plan.md), milestone 0).

### 1. Dreamcast CHDs made by Discpress 1.0–1.2 don't load in any released Flycast, and GDI-sourced ones are mis-mastered

**Cause.** Discpress builds chdman from MAME **master** `76c7d19`, which is not the 0.289 release. Two unreleased commits from July/August 2026 changed the GD-ROM layout:

- #15808 keeps Redump pregaps as `PREGAP:n PGTYPE:V…`;
- #15870 turns `.gdi` gaps into virtual pregaps.

**Consequences:**

- Every Flycast release up to v2.7 (August 2026) throws "Unsupported subtype or pre/postgap" on such CHDs. I checked this against the `v2.7` tag's `core/imgread/chd.cpp:183-184`.
- For `.gdi` input, the high-density area also lands 150 or more sectors late in MAME's own reader and in Flycast master. For example, the repo's `aerowings.gdi` fixture puts track 3 at LBA 45,428 instead of 45,000.
- Round-trip tests pass anyway, which is why nobody noticed.

**Fix.** Lane C validated a fix: restore 0.289's GD handling. The output then matches official 0.289 byte for byte (optical-media.md §5, §13; ecosystem-sony-dreamcast.md §1.5).

**Status: fixed in 1.2.1** by building the `mame0289` tag; `tests/ui/gdrom.spec.js` checks the layout. Dreamcast CHDs made with 1.0–1.2.0 should be converted again from the original files.

### 2. "Byte for byte the same as chdman 0.289" is not true

Three separate causes:

- **The LZMA level changed.** Commit `c23567b509` (2026-08-04, after 0.289) lowered it from 8 to 6. Every CHD with LZMA hunks differs from 0.289 in its file bytes, and the size is within ±0.05%. I rebuilt the actual `mame0289` tag and compared all fixtures; lanes B and C showed that setting the level back to 8 alone restores identity.
- **CD audio isn't deterministic across builds.** libFLAC's window functions use `cosf`/`log`, and Emscripten's libm differs from glibc by one unit in the last place. The app's wasm output therefore differs from its own native build by a few bytes on real music (reproduced here on a Chopin recording). Official ARM64 builds (NEON) differ from x86 for the same kind of reason. The tests missed this because their audio is synthetic sine waves and the oracle was built from the same tree. **Fixed in milestone 2.3:** libFLAC now uses copies of glibc's `cosf` and `log` in every build (`engine/libm`), and the page's CD audio matches chdman on Linux byte for byte. The `music-cd` fixture, 10 s of synthetic piano, would catch a regression.
- **What does hold is the CHD SHA-1**, i.e. content identity (data plus metadata), for everything except GD-ROM. That is what MAME and DAT tools check.

The research recommended rewording the claim in the README, the help page, `CLAUDE.md` and the release notes until the fork restored identity (fork-plan.md, milestones 0 and 2.3).

**Status: resolved in milestone 2.3 (Discpress 1.3.0).** 1.2.1 built the 0.289 tag, which restored byte identity for data (verified on every fixture against an independent 0.289 build), and its wording said "the same bytes for data" while the FLAC caveat remained. Since `engine/libm`, CD audio matches too, so the README, the help page and `CLAUDE.md` say "byte for byte" again, for default settings and against chdman 0.289 as built on Linux with MAME's bundled libraries. chdman builds for other platforms can still differ from it on CD audio (fork-plan.md, 2.3).

### 3. Other unreleased upstream changes shipped with the pin

- **The `CHSE` session tag.** It is written for multi-session sources, and changes the SHA-1 compared with 0.289. Virtual Jaguar requires it for Jaguar CD. Kronos, Yabause and jgenesis refuse any disc that has it.
- **CD+G cue input.** Every Beetle core and Flycast ≤ 2.7 refuse discs with subcode.

**Status:** gone in 1.2.1; 0.289 has neither. Since 2.0.0, both are available opt-in without affecting defaults: `createcd --sessions` writes `CHSE` only for Jaguar CD, and CD+G cues are rewritten to `AUDIO RW_RAW` with per-emulator warnings (see [fork-plan.md](fork-plan.md), milestones 4 and 7).

### 4. Inputs that hang or crash chdman

Any input that yields 0 tracks makes chdman loop forever; this is also in 0.289. Causes include:

- a lone `.bin`;
- a `.ccd`;
- a lowercase or BOM-prefixed cue;
- redumper's binary `.toc`.

A 100-track cue crashes it.

Hostile CHDs are a risk too: a malformed FLAC hunk hangs MAME's decoder, and a self-referencing hunk overflows the stack. Discpress reads user-supplied CHDs for identification, so these apply to the app. See optical-media.md §12 and format.md §11.

**Status in 1.2.1:**
- The Convert tab refuses descriptors with no tracks or out-of-range track numbers, and repairs BOM, encoding, line endings and keyword case.
- It skips binary `.toc` files, and lone `.bin`/raw `.iso` images get a generated cue.
- A watchdog stops any run whose progress reads `nan%`, in the Advanced tab too.
- Hardening against hostile CHDs was left to the fork.

**Status in the fork:**
- The FLAC hang is fixed: a decoder whose damaged data ends the stream with 0 samples decoded stops with an error instead of looping (`flac.cpp`); since 2.0.0, legacy unpadded final `cdfl` hunks (`#16644`) that decode valid samples before EOS zero-fill the remainder and rely on `read_hunk`'s hunk CRC-16 to reject corrupt streams.
- The self-referencing hunk and crafted CHDs: 1.8.2 added a loop and cycle check for self-references (`read_hunk`, `chd.cpp`) and a block-length check; 1.9.0 added Brent cycle detection for cyclic metadata lists (`chd.cpp`), 64-bit map-size and header/map bounds validation, and codec decompression underflow guards (`chdcodec.cpp`, `flac.cpp`); 2.0.0 added bounded `cdrom.cpp` `sscanf` / `CHCD` alignment checks, `huffman.cpp`/`avhuff.cpp`/`bitstream.h` bounds checks, and `size_t` map math.
- The engine also fixes 0.289's crashes on bad input ([`engine/README.md`](../../engine/README.md)), and `.github/workflows/sanitizers.yml` runs its tests under ASan, LSan and UBSan.

---

## Main findings by topic

### The format leaves room for encoders but not for layout (A, G)

**Readers fix only a few things.** They re-derive codec parameters from the hunk size and never read them from the file. The constraints they impose are:

- LZMA lc/lp/pb = 3/0/2;
- raw deflate;
- zstd without dictionaries, one frame per hunk, window ≤ 2²⁷;
- FLAC frames ≤ 2352 samples (CD) with partition order ≤ 8;
- hunks contiguous and in order;
- compressed length ≤ hunk size;
- map fields ≤ 25 bits;
- no codec listed twice.

**Everything else is free:** the encoder implementation, its settings and the hunk size. Three decoder families (MAME, libchdr, chd-rs/rchd) decoded more than 17,000 variant streams correctly.

### chdman wastes most of its encoding time (B, G, measurements)

Every codec compresses every hunk, although chdman knows each track's type:

| Content | Codecs that never won | CPU they took |
|---|---|---|
| CD audio | `cdlz`, `cdzl` | 64% |
| CD data | `cdfl` | 18.5% |
| DVD | `flac` (won 0.4% of hunks) | 36% |

Separately, the generic FLAC codec encodes each hunk two or three times.

**Measured on a freely licensed corpus.** The first three rows are the lab's analysis of per-hunk times (one core, against chdman's default); the last two are the engine as built (`-np 4`, CPU over all threads):

| Change | Speed | Size |
|---|---|---|
| Codec plan per track type, CD audio | **2.8× faster** | identical |
| Codec plan per track type, CD data | 2.0× faster | +0.22% |
| Codec plan per track type, DVD | 1.55× faster | +0.06% |
| Byte-identical early abort (built, milestone 2.4) | 1.06× (CD data), 1.47× (CD audio), 1.10× (DVD) less CPU | identical |
| Codec plan (built, milestone 2.5, opt-in; on top of early abort) | 1.81× (CD data), 1.91× (CD audio), 1.38× (DVD) less CPU | +0.22%, identical, +0.06% |

There are serial bottlenecks too:

- MAME's SHA-1 ran at about 80 MB/s in wasm in lane G's harness (Node, wall clock; about 150 MB/s native in lane B's), for the whole-image hash on one thread. Milestone 2.1's own before-and-after measurement, a separate one, gave 120 MB/s in wasm for MAME's and 650 MB/s for the engine's;
- `-np N` gives N−1 workers, capped at 16 (fixed in the fork since 1.9.0 by the C++20 thread pool: `-np N` uses N workers without a 16-thread cap);
- `-np 1` busy-waits (fixed since 1.9.0: runs inline with zero worker threads);
- verify and extract are single-threaded (in the page, `verify`, extract, `copy`, and `-op` parent walks use several cores via `wasm_read_ahead` since milestones 2.8 and 2.0.0).

### Compatible ways to shrink files are small, except hunk size (A, G, measurements)

| Change | CD | DVD |
|---|---|---|
| LZMA fb 273 | −0.2% | −0.1% |
| libdeflate-12 | −0.1% | −0.8% |
| FLAC `-p` | −0.2% (2× CPU) | — |
| **Larger hunks** | −2.3% (16 frames) | **−9% (16 KiB), −16% (64 KiB)** |

*(Shipped in 2.0.0 as the opt-in Tier-C **Smaller still** preset via `--ultra --libdeflate`, combining LZMA level 9 `fb=273`/`mc=1000`, libdeflate-12, and FLAC `-e -p` + custom apodization within max LPC order 12. Since 2.4.0 it is only in Advanced: 6 to 15 times slower for 0.2 to 0.8% smaller files.)*

Larger hunks are the only big lever, and every reader decodes them. But MAME's own DVD reader accepts only 2048-byte hunks, rchd caps hunks at 512 KiB, and random reads cost more. So hunk size is a per-system policy choice, not a free win.

### The reader ecosystem is fragmented and moving (D1, D2)

- **zstd/cdzs.** At least ten current readers can't decode them: Opera, Kronos, Yabause, Beetle SuperGrafx, WinUAE, BlastEm-libretro, AetherSX2/NetherSX2, and RetroArch ≤ 1.21 for scanning and achievements. libchdr and MAME refuse to open a CHD whose header merely **lists** an unknown codec.
- **The meaning of `PGTYPE:V` is disputed:**
  - seven readers assume the pregap is always stored;
  - two read the `V` flag inverted;
  - BizHawk rejects `V` together with `PREGAP:0`.
- **Parent CHDs** load only in DuckStation, Beetle PSX, PCSX2, LRPS2 and MAME.
- **DVD CHDs** fail in every CD-system emulator.
- **Libraries are diverging.** libretro moved RetroArch and several cores to rchd, a clean-room reader with different limits. libchdr gained embedded targets and dozens of fixes in September 2026. Flycast changed its pregap rules.
- **Conclusion.** chdman's default layout is the only one that works everywhere, and compatibility must be tested against several reader families, not just libchdr.

### Fidelity is recoverable without breaking anything (C)

**What round-trips today.** Track data round-trips bit-exactly, including deliberately bad sectors. Only the cue text loses information: chdman can rebuild 77% of 72,022 real Redump cue sheets. The losses are:

- CATALOG, ISRC and FLAGS;
- INDEX 02 and later;
- `CDI/2352`;
- CRLF line endings and single-track naming.

**How to recover it.** Store the missing fields, or the original cue, as **non-checksummed metadata**. The CHD SHA-1 stays the same and most readers ignore the extra tags. Kronos and Yabause (Saturn) and jgenesis (Sega CD, PC Engine CD) refuse a CHD with any tag they don't know ([ecosystem-other.md](ecosystem-other.md) §0), so the app leaves `--keepcue` out for those consoles. That makes byte-exact Redump extraction possible, as well as per-track Redump verification straight from a CHD.

**Other fixes needed:**

- a family of cue/TOC/NRG parser bugs that silently corrupt data: MOTOROLA audio, shared files, multi-track WAVE, EAC gaps, NRG pregaps, `.iso` mis-typing;
- session geometry, which is still lost.

### Platform (G)

- The SIMD build originally doubled FLAC speed while doing little for LZ codecs; since 2.0.0 the engine also uses WASM SIMD128 and 64-bit paths in ECC, SHA-1, libdeflate/zlib matchfinders, and LZMA `LzFind` hash rebasing ([`engine/README.md`](../../engine/README.md)).
- JSPI is Baseline since 2026-09-14, so Asyncify can go. (It went: the engine's commands are C++20 coroutines, milestone 1.)
- Shared-memory threads are impossible from `file://`.
- WebGPU is not a fit.
- Safari reports only 4 or 8 cores, so measuring throughput, as Discpress's tuner does, is the right approach.

---

## Recommendation in one paragraph

The research's five recommendations, each with where it stands as of Discpress 2.0.1:

1. **Ship a correctness hotfix.** Shipped in 1.2.1:
   - GD-ROM back to the 0.289 layout;
   - LZMA level 8;
   - honest identity wording;
   - input guard rails.
2. **Hard-fork chdman's minimal BSD-3 closure** into `engine/` (`engine/FILES` now lists 228 files including 91 `.c`/`.cpp`: 75 core MAME/codec translation units, 14 LZMA SDK `.7z` decoder C files, and 2 `#include`d libFLAC `.c` files), exposed as a library that the browser drives directly, with no `callMain` or Asyncify, and with an explicit compatibility contract and output tiers: reference, compatible and extended. Done, except the push-input library API: the page drives chdman's commands step by step (`chdman_begin`/`chdman_resume`) without `callMain` or Asyncify, and the engine/worker expose a 48-byte binary progress snapshot (`_wasm_progress_ptr` / `prog-bin`), though `app/ui.js` currently uses `prog-bin` for custom workers (CSO/XISO/CDI) and still parses chdman's progress text.
3. **Take the free speed.** The lab estimated a 1.5–2.8× faster "compatible" mode from fast hashing, early abort, a per-track codec plan and parallel decoding. As built and measured:
   - fast hashing, early abort, `cd_prep_cache`, persistent LZMA encoder, SIMD128/64-bit paths, and memory reductions keep chdman's Tier-R bytes while cutting 4-thread browser peak RSS by 15–19% vs 1.8.2 ([measurements.md](measurements.md) §8);
   - the codec plan (opt-in, "Nearly as small, faster", with adaptive `cdzl` fallback and DVD/raw PCM probe) takes 1.38–2.00× less CPU natively and is 1.31–1.73× faster in the page, and `--ultra --libdeflate` ("Smaller still") shipped in 2.0.0;
   - parallel decoding (`wasm_read_ahead`) speeds up extracting (1.4–2.5× with 4 threads), `verify`, `copy`, and `-op` parent walks.
4. **Add fidelity features:** Redump-exact extraction and verification, the parser fixes, Tier-X layout repairs, and new input formats. Done: extraction in Redump's layout, single-pass `verify --redump`, the parser fixes, CloneCD (with opt-in `.sub` `RW_RAW`), CSO/ZSO, ECM, PBP, `.zip`, `.7z`, `.mds`/`.mdf`, `.cdi`, FLAC/WAV/RF64/AIFF/OGG/MP3 audio cues, CD+G cue rewrite, and Milestone 7 Tier-X repairs (`--sessions`, `--trailer` lossless reversal). Built-in Redump verification checks the file in `db/db.json.gz` (with `DPDB v2` multi-track schema for `--redump-xml`), and user DAT files check every track.
5. **Test every output** against several independent readers, not just the build it came from. In part: the tests compare with unmodified chdman 0.289 built from the MAME release, and the browser includes a 12-check CHD Health Auditor (`auditChd`); automated external C/Rust reader oracles (libchdr/rchd/chd-rs) and CLI `verify --layout` remain open ([fork-plan.md](fork-plan.md) §5).

Details, ordering and effort are in [fork-plan.md](fork-plan.md).
