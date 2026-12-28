# CHD codec measurements

Measured on 2026-09-27 for the chdman fork dossier. Everything here can be reproduced with [`lab/lab.sh`](lab/lab.sh); see [lab/README.md](lab/README.md).

**What was measured.** The subject is chdman built from the source Discpress shipped at the time: MAME `76c7d19`, i.e. 0.289 plus 1,167 commits. Codecs were driven through MAME's own classes (`chdcodec.cpp`), linked from `build/obj-native`. Discpress 1.2.1 moved to the 0.289 release, whose only codec difference is LZMA level 8 instead of 6 (§5): LZMA figures shift by about 0.1% in size and LZMA is about 1.35× slower there; everything else is unchanged.

**What the lab builds against today.** The scripts moved to the 0.289 pin with 1.2.1, and to the engine (`engine/mame`, the fork of chdman 0.289) when it was forked. Their two patches (`lab/chdcodec-variants.diff` and `lab/flac-variants.diff`) were rebased onto the v2.0.1 engine (supporting the persistent LZMA encoder, `chd().zstd_level()`, `cdfl` libdeflate, and `--ultra`); `--ultra` and `--zstd-level` are also now built-in engine flags. A run today measures the current engine: LZMA level 8 by default, plus early abort, `cd_prep_cache`, persistent LZMA, and the faster hashing/ECC/SIMD paths. The tables of §1, §3 and §4 are the 2026-09-27 research runs and were not repeated; the "as built" tables in §2 and §8 are the engine's.

**Build and host.** The native build uses `-O2`, `FLAC__NO_ASM` and `Z7_ST`, as `scripts/build-native.sh` builds it. The host is a 4 vCPU Intel Xeon at 2.1 GHz shared with other jobs. **Timings are per-thread CPU time** (`CLOCK_THREAD_CPUTIME_ID`, or `rusage` for whole processes), so contention mostly cancels out. Wall-clock comparisons are marked as such.

## Test material

No game data was used. The corpora are built by [`lab/build_corpus.py`](lab/build_corpus.py) from freely licensed sources, downloaded locally and never committed.

| Corpus | Contents | Size |
|---|---|---|
| `payload.iso` (2048-byte sectors) | Freedoom 0.13 WADs (BSD-3; classic uncompressed game graphics, sound and maps, 57.6 MB), ~8 MB of ELF shared objects, ~4 MB of Python sources, 8 MB of random bytes (stands in for FMV and other pre-compressed data), 4 MB of zeros (padding files) | 40,668 sectors, 83.3 MB |
| `data_m1.bin` / `data_m2.bin` | the same payload as raw MODE1/2352 and MODE2/2352 (Form 1, PS1-style) sectors with valid EDC/ECC (`tests/fixtures/discgen.py`) | 95.7 MB each |
| `audio.bin` (CD-DA) | Chopin, *Albumleaf* and *Berceuse* (Musopen, CC0); Nine Inch Nails, *999,999* and *Lights in the Sky* (*The Slip*, CC BY-NC-SA 4.0). 24-bit masters resampled to 44.1 kHz / 16-bit with TPDF dither | 48,471 frames, 10.8 min, 114.0 MB |
| `mixed.cue` | Redump-style mixed-mode disc: the MODE2 data track, then the four audio tracks, each with a 2-second INDEX 00 pregap | 210 MB |

These are *representative*, not *real* game discs. Ratios on commercial games will differ; the relative codec economics are what matter here.

## 1. Per-codec economics

Single thread, per-hunk CPU time. "Size alone" is the output size if that codec were the only one. "Hunks won" applies chdman's rule: smallest output wins, ties go to the earlier codec, and a hunk is stored uncompressed if nothing beats it.

**CD data, MODE2 (5,084 hunks of 19,584 bytes, 99.6 MB):**

| Codec | Size alone | Compress MB/s | Decompress MB/s | Hunks won (default set) | Share of default-trial CPU |
|---|---|---|---|---|---|
| `cdlz` | 32.94% | 6.26 | 35.7 | 4,559 | 49.0% |
| `cdzl` | 36.73% | 9.43 | 118.1 | 525 | 32.5% |
| `cdfl` | 90.19% | 16.58 | 190.1 | **0** | 18.5% |
| `cdzs` (zstd level 22) | 35.00% | 2.18 | 173.7 | not in default | not in default |

**CD audio (6,059 hunks, 118.7 MB):**

| Codec | Size alone | Compress MB/s | Decompress MB/s | Hunks won (default set) | Share of default-trial CPU |
|---|---|---|---|---|---|
| `cdlz` | 68.48% | 11.25 | 19.8 | **0** | 48.1% |
| `cdzl` | 83.37% | 34.08 | 141.5 | **0** | 15.9% |
| `cdfl` | 26.57% | 15.02 | 174.4 | 6,059 (all) | 36.0% |
| `cdzs` | 82.97% | 12.58 | 458.4 | not in default | not in default |

**DVD, 2048-byte sectors in 4 KiB hunks (19,293 unique hunks plus 1,041 duplicates, 79.0 MB):**

| Codec | Size alone | Compress MB/s | Decompress MB/s | Hunks won (default set) | Share of default-trial CPU |
|---|---|---|---|---|---|
| `lzma` | 44.51% | 5.62 | 34.7 | 13,847 | 45.0% |
| `zlib` | 47.42% | 15.84 | 125.8 | 2,661 | 16.0% |
| `huff` | 61.40% | 75.07 | 74.4 | 661 | 3.4% |
| `flac` | 88.27% | 7.10 | 150.6 | **76** | 35.6% |
| `zstd` (level 22) | 46.06% | 3.69 | 237.0 | not in default | not in default |

In the DVD run, the 2,048 random-data hunks stay uncompressed.

**Findings:**

- **chdman's default trial is dominated by codecs that lose.** chdman already knows each track's type from the cue, but still runs every codec on every hunk. On audio, `cdlz` and `cdzl` take 64% of the CPU and never win. On data, `cdfl` takes 18.5% and never wins, and `cdzl` takes 32.5% to win 10% of hunks by a few bytes. On DVD, `flac` takes 35.6% to win 0.4% of hunks.
  - The generic `flac` codec is slow on data because it encodes each hunk two or three times (big-endian, little-endian, then the winner again).
  - Lane B measured the same pattern on the synthetic benchmark fixtures.
- **zstd at level 22** (chdman's only zstd setting) is the slowest encoder of all, and never smaller than LZMA overall. It decodes 5–7× faster than LZMA.
- **CD sectors never deduplicate.** Their headers carry the sector address, so no two hunks are identical. On DVD, 5% of hunks were duplicates (the zero padding).

## 2. What smarter codec selection would buy

These figures are computed from the per-hunk data (`lab/analyze.py`). "Size" is the total compressed hunk payload relative to chdman's default rule.

| Corpus | Policy | Size vs default | CPU vs default |
|---|---|---|---|
| CD data | default `cdlz+cdzl+cdfl` | — | 1.00× |
| CD data | oracle (only the eventual winner runs) | identical | 2.09× faster |
| CD data | data tracks: `cdlz` only | **+0.22%** | **2.04× faster** |
| CD data | data tracks: `cdlz+cdzl` (skip `cdfl`) | identical | 1.23× faster |
| CD data | add `cdzs` as a 4th codec | −0.17% | 2.4× slower |
| CD audio | default | — | 1.00× |
| CD audio | audio tracks: `cdfl` only | **identical** | **2.78× faster** |
| DVD | default `lzma+zlib+huff+flac` | — | 1.00× |
| DVD | skip `flac` | **+0.06%** | **1.55× faster** |
| DVD | `lzma+zlib` | +0.24% | 1.64× faster |
| DVD | `lzma` only | +0.64% | 2.22× faster |
| DVD | add `zstd` (level 22) as a 5th codec | −0.36% | 1.7× slower |

A "codec plan per track type" keeps the same codec list in the header, so every existing reader decodes the result. But the output bytes differ from chdman on the hunks where a skipped codec would have won. The audio case is identical here because `cdfl` won every hunk. Digital silence would be the exception to watch, but silent hunks mostly deduplicate anyway.

**Byte-identical alternative: run the likely winner first, and stop other codecs early.** Tie-breaking still follows slot order, so the output is unchanged. This is an estimate that assumes output grows linearly with input consumed:

| Corpus | Trial order | Size | CPU |
|---|---|---|---|
| CD data | `cdlz`, `cdzl`, `cdfl` | identical | 1.21× faster |
| CD audio | `cdfl`, `cdlz`, `cdzl` | identical | 1.65× faster |
| DVD | `lzma`, `zlib`, `huff`, `flac` | identical | 1.24× faster |

How easy this is depends on the library:

- zlib stops by itself when `avail_out` runs out.
- libFLAC can abort from its write callback, at frame granularity.
- The LZMA SDK has a pack-size stop in `LzmaEnc_CodeOneBlock` (used by LZMA2). In the one-shot LZMA1 path, however, the encoder only returns every 128 KB and the range coder buffers 64 KB. Early abort for hunk-sized inputs therefore needs a small SDK patch, which cannot change the bits.

**Measured, as built (milestone 2.4, `engine/README.md`).** The tables from here to the end of §2 come from separate runs, one for each milestone as it was built, and times are only comparable within a table. CPU time over all threads, `-np 4`, the engine against unmodified chdman 0.289, same bytes every time (4-core Xeon, 2.1 GHz):

| Input | chdman 0.289 | Engine | Less CPU |
|---|---|---|---|
| CD data (`data_m2`, 96 MB) | 30.2 s | 28.5 s | 1.06× |
| CD audio (the music, 114 MB) | 20.4 s | 13.9 s | 1.47× |
| DVD (`payload.iso`, 83 MB) | 30.5 s | 27.8 s | 1.10× |
| Benchmark CD (300 MB, 70% data) | 58.5 s | 50.6 s | 1.16× |
| Benchmark DVD (1 GB) | 211.8 s | 192.0 s | 1.10× |

The gains are below the estimate because codecs don't emit output evenly. Deflate writes a hunk as one block, so it can't stop early. Generic FLAC on 4 KB DVD hunks encodes one frame. CD FLAC stops after the first of its two frames. LZMA stops as soon as its output passes the best result, which is where CD audio gains the most. The DVD figure also includes the generic `flac` codec no longer encoding a third time (milestone 2.2).

**The codec plan, as built (milestone 2.5, `--codecplan`, opt-in).** Data tracks `cdlz` only, audio tracks `cdfl` only, other CHDs every codec but `flac`; a CD hunk that holds both tries all of them. Against the engine's default (which already has early abort), `-np 4`, CPU over all threads; the SHA-1s are the same and 0.289 verifies every result:

| Input | Default | Plan | Less CPU | Size |
|---|---|---|---|---|
| CD data (`data_m2`, 96 MB) | 33.1 s | 18.3 s | 1.81× | +0.22% |
| CD data, Mode 1 (`data_m1`) | 32.4 s | 18.6 s | 1.74× | +0.24% |
| CD audio (the music, 114 MB) | 15.3 s | 8.0 s | 1.91× | ±0 |
| Mixed CD (`mixed.cue`, 210 MB) | 52.2 s | 26.1 s | 2.00× | +0.11% |
| DVD (`payload.iso`, 83 MB) | 33.7 s | 24.4 s | 1.38× | +0.06% |

The "Default" column is the engine's default on the same inputs, as the "Engine" column of the table above is, but from a later run (for commit `a67e3f1`; the table above is `bac044a`'s, earlier the same day), and it is slower throughout: 33.1 s against 28.5 s on CD data, 15.3 s against 13.9 s on CD audio, 33.7 s against 27.8 s on the DVD, which is even above chdman 0.289's 30.5 s in the first run. The cause was not looked into (the host is shared with other jobs). Each "Less CPU" figure compares two columns of one run.

In the page (4-core Xeon, SIMD), the "Nearly as small, faster" preset against the default: the benchmark CD in 35.8 s instead of 62.0 s with 1 thread (1.73×) and 10.9 s instead of 17.6 s with 4 (1.62×); the benchmark DVD in 158.0 s instead of 241.3 s (1.53×) and 55.5 s instead of 72.6 s (1.31×). Each CHD equals the native engine's byte for byte. With 4 threads less of the time is compression, so the gain is smaller.

**LZMA only where it can help (part of `--codecplan`, 2026-12-27).** Deflate goes first, and a hunk it can't make 2% smaller skips LZMA, unless its bytes are close to those just before them (pictures and samples, which LZMA packs and deflate can't). `--codecplan --libdeflate`, `-np 2`, user CPU before and after; 0.289 verifies the results:

| Input | Before | After | Less CPU | Size |
|---|---|---|---|---|
| DVD (`payload.iso`) | 12.11 s | 11.80 s | 1.03× | ±0 |
| DVD, half of it compressed already | 9.20 s | 7.61 s | 1.21× | +0.018% |
| `bench-dvd-mixed`, two thirds | 4.15 s | 2.18 s | 1.90× | +0.004% |
| `bench-dvd` | 8.86 s | 7.53 s | 1.18× | ±0 |
| CD data (`data_m2`) | 12.00 s | 11.65 s | 1.03× | ±0 |
| CD, Mode 1, half compressed already | 3.93 s | 2.00 s | 1.96× | +0.004% |
| CD, Mode 2, the same | 3.92 s | 2.02 s | 1.94× | +0.008% |
| CD of MPEG-2 video in Form 2 sectors | 1.58 s | 0.80 s | 1.98× | ±0 |

**Other settings for the LZMA encoder (tried on the same day, not used).** The rule was at least 1.5× faster for at most 0.5% more bytes, on DVD and CD hunks. LZMA alone, one thread, best of 4 interleaved runs:

| Settings | DVD (`payload.iso`, 4 KiB) | CD data (`data_m2`, 18,816 bytes) |
|---|---|---|
| `fb=20` | 1.29×, +0.35% | 1.34×, +0.71% |
| hash chains of 5 bytes, `fb=24`, `mc=16` | 1.43×, +0.42% | 1.58×, +0.68% |
| the same with `mc=32` | 1.38×, +0.37% | 1.51×, +0.71% |
| `fb=16` | 1.35×, +0.49% | 1.42×, +0.88% |
| fast mode (`algo=0`) | 3.4×, +4.2% | 2.6×, +5.2% |

None passes. Half of the time goes to the parser and a third to finding matches. Setting up a hunk takes under 2%, so there is nothing to save there either.

**libdeflate for the deflate codec, as built (milestone 2.6, `--libdeflate`, opt-in).** Raw deflate of each hunk, one core: zlib level 9 (chdman's) against libdeflate v1.24.

| Hunks | zlib-9 | libdeflate-6 | libdeflate-9 | libdeflate-12 |
|---|---|---|---|---|
| DVD (`payload.iso`, 4 KiB) | 4.05 s, 37,499,481 | 1.09 s, −0.17% | 2.01 s, −0.46% | 14.65 s, −2.32% |
| CD data (`data_m2`, 18,816 bytes) | 7.20 s, 48,438,103 | 1.14 s, −0.08% | 2.54 s, −0.41% | 17.77 s, −2.00% |

Since 2.5.0 the engine uses level 6. Whole CHDs in the page (2 helpers, 2 cores; the discs of the 2026-12-27 audit) against level 9:

| Input | Preset | Level 9 | Level 6 | Size |
|---|---|---|---|---|
| DVD, 495 MB | Faster to create | 10.2 s | 7.0 s | +0.29% |
| Data CD, 95 MB | Faster to create | 2.37 s | 1.25 s | +0.48% |
| Music CD | Faster to create | 2.5 s | 2.6 s | the same |
| DVD, 495 MB | Nearly as small, faster | — | — | +0.05% |
| Data CD, 95 MB | Nearly as small, faster | — | — | +0.003% |

At level 9, in the engine, `-np 4`, CPU and size against the same options without it:

| Input | Options | Less CPU | Size |
|---|---|---|---|
| CD data (`data_m2`) | default | 1.33× | −0.03% |
| Mixed CD (`mixed.cue`) | default | 1.50× | −0.02% |
| DVD (`payload.iso`) | default | 1.13× | −0.20% |
| CD data | `-c cdzl,cdfl` | 1.83× | −0.71% |
| Mixed CD | `-c cdzl,cdfl` | 1.53× | −0.38% |
| DVD | `-c zlib,huff` | 1.68× | −0.31% |
| DVD | `--codecplan` | 1.17× | −0.20% (−0.14% against chdman's default) |

In the page (SIMD) with 1 thread: "Faster to create" 23.3 → 18.5 s on the benchmark CD (45.0% → 43.8% of the input) and 40.3 → 30.5 s on the benchmark DVD; "Nearly as small, faster" 152.3 → 139.0 s on the DVD. With 4 threads the job worker sets the pace and the times don't change.

**The benchmark CD with everything built (measured again on 2026-11-11).** `createcd` of the 300 MB benchmark CD, `-np 4`, CPU over all threads, mean of 3 runs that agree within 1%. The host is not the one of the tables above (4 vCPUs, an Intel Xeon), and it was busy with other jobs, so wall-clock times were not usable:

| Build and options | CPU | Less CPU than 0.289's default | Size |
|---|---|---|---|
| chdman 0.289, default | 47.1 s | — | 154,521,453 |
| Engine, default | 39.1 s | 1.20× | the same file |
| Engine, `--codecplan` | 22.1 s | 2.13× | +0.27% |
| Engine, `--codecplan --libdeflate` ("Nearly as small, faster") | 22.3 s | 2.11× | +0.27% |
| Engine, `-c cdzl,cdfl --libdeflate` ("Faster to create") | 14.9 s | 3.17× | −1.15% |
| chdman 0.289, `-c cdzl,cdfl` | 24.7 s | 1.91× | +1.54% |

The milestone 2.4 table has this disc at 1.16× for the default, on its host; the faster hashing (2.1) and ECC (2.2) were built after it.

## 3. Encoder tuning that every reader can decode

This test used a chdman variant whose encoders are selected by environment variables (`lab/chdcodec-variants.diff`, `lab/flac-variants.diff`). With no variable set it is byte-identical to stock.

**Verification.** Every CHD below passed two independent decoders:

- stock chdman `verify`, i.e. MAME's decoders plus the SHA-1 check;
- a libchdr reader (`rtissera/libchdr@607694c`, dr_flac backend), which decoded every hunk and matched the recorded Data SHA-1.

What each variant changes:

- **LZMA variants** change only encoder-side properties. Dictionary and lc/lp/pb are unchanged, because readers rebuild those rather than read them.
- **FLAC variants** keep the block size, channels and bit depth.
- **Deflate variants** only replace the raw-deflate encoder.

| Variant | CD (`mixed.cue`, 210 MB) | Δ size | CPU | DVD (`payload.iso`, 83 MB) | Δ size | CPU |
|---|---|---|---|---|---|---|
| stock (LZMA level 6, zlib 9, FLAC 8) | 64,296,770 | — | 56.9 s | 35,019,351 | — | 33.4 s |
| LZMA level 9 (fb 64) | 64,188,797 | −0.17% | 59.2 s | 34,995,372 | −0.07% | 33.9 s |
| LZMA level 9, fb 273 | 64,172,233 | −0.19% | 67.9 s | 34,988,923 | −0.09% | 36.1 s |
| LZMA level 9, fb 273, mc 512 | 64,173,556 | −0.19% | 69.7 s | 34,988,945 | −0.09% | 36.6 s |
| libdeflate level 12 for all deflate | 64,239,217 | −0.09% | 75.1 s | 34,754,057 | **−0.76%** | 43.5 s |
| FLAC max LPC order 32 | 64,207,438 | −0.14% | 70.8 s | 35,019,415 | ±0 | 44.0 s |
| FLAC exhaustive model + precision search | 64,108,876 | −0.29% | **695 s** | 35,014,389 | −0.01% | 663 s |
| FLAC precision search (`-p`) | 64,164,215 | −0.21% | 113 s | — | — | — |
| **"Smaller still"** (`smallest` in `run_variants.py`; later shipped in 2.0.0 as `--ultra --libdeflate`, see note below): LZMA level 9 fb 273 mc 1000 + libdeflate-12 + FLAC `-p` | **63,991,305** | **−0.47%** | 140 s | **34,724,995** | **−0.84%** | 90 s |

**Findings:**

- **Compatible encoder tuning buys about 1% at most.**
  - The best single change is libdeflate on DVD/raw data: −0.76% for about 30% more CPU. The same encoder is also *faster* than zlib at comparable levels.
  - LZMA tuning gains 0.1–0.2%.
  - FLAC `-p` gains 0.2% on CD for 2× CPU, while exhaustive search costs 12× for 0.3%.
  - All together ("Smaller still", the plan's 2.7) the lab configuration gave −0.47% (CD) and −0.84% (DVD) for about 2.5× the CPU, and every reader decodes it. *(Shipped in Discpress 2.0.0 as the opt-in Tier-C **Smaller still** preset via `--ultra --libdeflate`, distinct from Tier-R "Smallest (default)". The shipped `--ultra` FLAC configuration uses `-e -p` with `"tukey(0.5);partial_tukey(2);punchout_tukey(3)"` apodization within max LPC order 12 rather than `-p` alone.)*
- **The 0.289 → HEAD LZMA level change (8 → 6)** cost about 0.1% in size and made LZMA about 1.35× faster (lane B). Level 9 recovers the size.
- None of these changes is worth breaking byte identity by default; they live behind the explicit, opt-in **Smaller still** preset (`--ultra --libdeflate`).

**Deflate at its limit.** zopfli (15 iterations) is too slow for the full corpus, so it ran on smaller discs built from the same material (`small.cue`: the first 6,000 data frames plus the Chopin *Albumleaf* and NIN *999,999* tracks, 46.6 MB; `small.iso`: the first 12,000 sectors of `payload.iso`, 24.6 MB). Four threads; CPU is the process total. MAME and libchdr decoded every output to the same data SHA-1.

| Deflate encoder | CD (`small.cue`) | Δ size | CPU | DVD (`small.iso`) | Δ size | CPU |
|---|---|---|---|---|---|---|
| zlib level 9 (stock) | 13,482,845 | — | 13.0 s | 8,899,830 | — | 11.1 s |
| libdeflate level 12 | 13,479,960 | −0.02% | 15.3 s | 8,816,313 | −0.94% | 14.7 s |
| zopfli, 15 iterations | 13,479,348 | −0.03% | 455 s | 8,773,999 | −1.41% | 867 s |

zopfli buys another 0.5% on DVD data over libdeflate for 30–60 times libdeflate's CPU time: at most an offline "archive" setting, never a default. On CD it gains almost nothing: LZMA wins about 90% of the data hunks, and deflate wins the rest by only a few bytes (§1).

## 4. Hunk size

Stock chdman with `-hs`; libchdr decoding. "Decode per hunk" is the libchdr CPU time to decode one hunk, i.e. the cost of a random read that misses the hunk cache.

| Media | Hunk | CHD size | vs default | Create CPU | Decode per hunk | Decode per KiB |
|---|---|---|---|---|---|---|
| CD (`mixed.cue`) | 9,792 (4 frames) | 66,072,624 | +2.76% | 52.7 s | 131 µs | 13.8 µs |
| CD | **19,584 (8 frames, default)** | 64,296,770 | — | 57.6 s | 246 µs | 12.9 µs |
| CD | 39,168 (16 frames) | 62,816,445 | −2.30% | 63.2 s | 481 µs | 12.6 µs |
| CD | 78,336 (32 frames) | 61,653,792 | −4.11% | 69.8 s | 923 µs | 12.1 µs |
| DVD (`payload.iso`) | 2,048 | 36,764,688 | +4.98% | 33.7 s | 39 µs | 19.5 µs |
| DVD | **4,096 (default)** | 35,019,351 | — | 32.1 s | 85 µs | 21.2 µs |
| DVD | 8,192 | 33,466,893 | −4.43% | 33.6 s | 177 µs | 22.1 µs |
| DVD | 16,384 | 31,871,468 | **−8.99%** | 33.0 s | 311 µs | 19.4 µs |
| DVD | 32,768 | 30,457,602 | −13.03% | 34.4 s | 586 µs | 18.3 µs |
| DVD | 65,536 | 29,330,656 | **−16.24%** | 36.9 s | 1,157 µs | 18.1 µs |

**Findings:**

- **Hunk size is the largest size lever that stays inside the format.**
  - Every size above decoded correctly in libchdr.
  - Throughput per KiB is flat, so sequential streaming is not slowed. Only a random single-sector read pays for the whole hunk.
- **The ecosystem, not the format, is the constraint.** See [ecosystem-other.md](ecosystem-other.md) §15.2 and [ecosystem-sony-dreamcast.md](ecosystem-sony-dreamcast.md) §8.2:
  - MAME's own `dvdrom_file` accepts **only 2048-byte DVD hunks**, even though chdman's default is 4096.
  - PPSSPP documents `-hs 2048`.
  - rchd rejects hunks over 512 KiB.
  - Small devices budget RAM for the defaults.

## 5. Version drift: Discpress (pinned master) vs the official 0.289 release

MAME was built at tag `mame0289` with the same Makefile, and both builds were run on every fixture in `tests/.cache/fixtures`:

| Fixture | File bytes | CHD SHA-1 | Data SHA-1 |
|---|---|---|---|
| ps1-multitrack, ps1-single, ps1-as-iso, ps1-verified, psp-umd, saturn, saturn-region, segacd, homebrew-iso | **differ** (±0.05% size) | same | same |
| ps2-dvd (`createdvd`) | **differ** | same | same |
| dreamcast-gdi (`aerowings.gdi`) | differ | **differ** | **differ** (GD-ROM layout change, see [optical-media.md](optical-media.md) §5) |

**Root cause of the byte differences.** Commit `c23567b509` (2026-08-04, four days after 0.289) updated the LZMA SDK to 26.02 *and* changed the CHD LZMA level from 8 to 6, "to keep the same dictionary size with updated LZMA SDK". Two checks confirm the level alone is responsible:

- Lanes B and C each showed that the pinned tree with the level set back to 8 reproduces the 0.289 files byte for byte.
- Here, 0.289's code rebuilt with only the new LZMA SDK 26.02 gives files **identical** to official 0.289 on the PS1, Saturn and PS2 fixtures. Lanes A and G also found SDKs 22.01, 23.01 and 26.02 byte-identical at chdman's settings.

The SDK update changes nothing. So the shipped claim of "byte for byte the same as chdman 0.289" is inaccurate. The CHD identity (SHA-1) matches, except for GD-ROM.

**Resolved in Discpress 1.2.1.** The pin is now the `mame0289` tag. Its native build gives files byte-identical to the independent 0.289 build on every fixture above, GD-ROM included, and `tests/ui/gdrom.spec.js` guards the GD-ROM layout.

## 6. Mode 1 vs Mode 2: ECC stripping check

**Hypothesis.** chdman's CD codecs strip regenerable ECC only when `ecc_verify()` passes, and Mode 2 ECC is computed with a zeroed header. PS1 discs might therefore keep 276 bytes of incompressible parity per sector.

**Result: refuted.** The identical payload compresses to 32,695,083 bytes as MODE1 and 32,746,765 bytes as MODE2 (+0.16%). `cdrom_file::ecc_source_byte` already masks the header for Mode 2 (`cdrom.cpp:1323-1327` in MAME 0.289). The engine no longer has that function: its ECC works on a copy of the sector with those four bytes zeroed (`cdrom_file::ecc_region`), to the same effect.

What is still never stripped:

- the 4-byte EDC;
- the Mode 2 subheader;
- whole Form 2 sectors (XA audio and video), which have no P/Q parity to verify.

Stripping these would need a new codec, which no reader has.

## 7. Native vs WebAssembly

This uses the same harness compiled with Emscripten 6.0.10 at `-O3 -fwasm-exceptions`, with and without `-msimd128`, as the app builds it, run in Node 22. It is **wall-clock, best of three runs**, on 1,600-hunk subsets. Throughput is in MB/s.

| Corpus | Codec | Native | wasm SIMD | wasm without SIMD | SIMD vs native |
|---|---|---|---|---|---|
| CD data | `cdlz` compress / decompress | 5.40 / 43.3 | 4.52 / 40.5 | 4.54 / 41.1 | 0.84 / 0.93 |
| CD data | `cdzl` | 4.62 / 121 | 3.61 / 112 | 3.60 / 107 | 0.78 / 0.93 |
| CD data | `cdfl` | 16.7 / 183 | **22.7** / 139 | 12.4 / 132 | **1.36** / 0.76 |
| CD audio | `cdlz` | 11.4 / 21.3 | 8.36 / 20.3 | 8.30 / 20.1 | 0.73 / 0.95 |
| CD audio | `cdfl` | 15.7 / 179 | **24.3** / 151 | 12.0 / 147 | **1.55** / 0.84 |
| CD audio | `cdzs` | 12.0 / 473 | 10.7 / 243 | 10.4 / 236 | 0.89 / 0.51 |
| DVD | `lzma` | 4.98 / 42.4 | 4.09 / 39.7 | 4.02 / 39.8 | 0.82 / 0.94 |
| DVD | `zlib` | 10.3 / 140 | 8.36 / 125 | 8.26 / 123 | 0.81 / 0.89 |
| DVD | `huff` | 66.3 / 79.3 | 35.3 / 90.4 | 34.7 / 61.8 | **0.53** / 1.14 |
| DVD | `flac` | 7.40 / 158 | **9.06** / 118 | 5.13 / 108 | **1.23** / 0.74 |
| DVD | `zstd` | 2.98 / 258 | 2.64 / 157 | 2.63 / 150 | 0.89 / 0.61 |

**Findings:**

- **LZMA and deflate run at 0.73–0.84× native** in the browser. End to end, lane B and the project's own benchmark measured about 1.1× slower overall.
- **FLAC is faster in the SIMD wasm build than in the native reference.** LLVM auto-vectorises libFLAC's LPC loops for SIMD128, whereas the native reference uses gcc `-O2` with FLAC's intrinsics disabled. **Without SIMD, wasm FLAC is about 1.9× slower than with it.** Devices without wasm SIMD (Safari before 16.4) therefore pay most on audio.
- **Huffman encoding is the weakest wasm path (0.53×).** It is a small share of a DVD trial, but the obvious target if `huff` ever matters.
- **Decompression** (extract, verify, identification) runs at 0.5–0.95× native. zstd decoding suffers most.

## 8. Browser end-to-end speed & peak RSS (`v1.8.2` → `v1.9.0` → `v2.0.1`)

Measured on 2026-11-22 in headless Chromium via Playwright (`tests/bench/bench.js` methodology: fresh persistent profile per run, `treeRss()` browser process-tree peak RSS sampled every 250 ms, SIMD build) on a 12-core Apple Silicon macOS host against synthetic `bench-cd` (`--cd-mb 64`, 70.9 MiB total input) and `bench-dvd` (`--dvd-mb 128`, 127.2 MiB ISO). All three builds were run interleaved per workload (A/B/C back-to-back) to eliminate thermal clock drift. All 16 `v2.0.1` create/extract configurations (`default` and `plan`, 1T and 4T) were independently verified byte-identical to native `chdman` via `node tests/bench/bench.js --fixtures bench-cd,bench-dvd --cd-mb 64 --dvd-mb 128 --ops create,extract --threads 1,4 --presets default,plan --simd on --no-native-timing`.

| Workload (SIMD, interleaved) | `v1.8.2` | `v1.9.0` | `v2.0.1` | Speed (`2.0.1` vs `1.9.0`) | Peak RSS (`2.0.1` vs `1.8.2` / `1.9.0`) |
|---|---:|---:|---:|---:|---:|
| `bench-cd` default 1T | 5.43 s (13.1 MB/s, 562 MB) | 5.47 s (13.0 MB/s, 503 MB) | **5.48 s** (13.0 MB/s, 516 MB) | +0.2% (parity) | −46 MB / +13 MB |
| `bench-cd` default 4T | 2.10 s (33.8 MB/s, 696 MB) | 2.08 s (34.1 MB/s, 657 MB) | **2.08 s** (34.1 MB/s, **566 MB**) | 0.0% (parity) | **−130 MB (−19%) / −91 MB (−14%)** |
| `bench-cd` plan 1T | 3.40 s (20.9 MB/s, 578 MB) | 3.31 s (21.4 MB/s, 531 MB) | **3.20 s** (22.2 MB/s, 518 MB) | **−3.3% faster** | −60 MB / −13 MB |
| `bench-cd` plan 4T | 1.22 s (58.2 MB/s, 658 MB) | 1.20 s (59.0 MB/s, 631 MB) | **1.18 s** (60.0 MB/s, **559 MB**) | **−1.7% faster** | **−99 MB (−15%) / −72 MB (−11%)** |
| `bench-dvd` default 1T | 11.59 s (11.0 MB/s, 539 MB) | 11.10 s (11.5 MB/s, 506 MB) | **11.36 s** (11.2 MB/s, 521 MB) | +2.3% (−2.0% vs `1.8.2`) | −18 MB / +15 MB |
| `bench-dvd` default 4T | 4.43 s (28.7 MB/s, 659 MB) | 4.37 s (29.1 MB/s, 679 MB) | **4.30 s** (29.6 MB/s, **563 MB**) | **−1.6% faster** | **−96 MB (−15%) / −116 MB (−17%)** |
| `bench-dvd` plan 1T | 7.55 s (16.8 MB/s, 519 MB) | 7.35 s (17.3 MB/s, 495 MB) | **7.13 s** (17.8 MB/s, 508 MB) | **−3.0% faster** | −11 MB / +13 MB |
| `bench-dvd` plan 4T | 2.91 s (43.7 MB/s, 683 MB) | 2.93 s (43.4 MB/s, 677 MB) | **2.65 s** (48.0 MB/s, **565 MB**) | **−9.6% faster** | **−118 MB (−17%) / −112 MB (−17%)** |

**Findings:**

- **Memory regression check (`v1.8.2` → `v1.9.0` → `v2.0.1`):** Single-thread peak RSS dropped 33–59 MB from `v1.8.2` to `v1.9.0` (confirming `v1.9.0`'s single-`chd_compressor_group` reduction), and `v2.0.1` holds that 1T footprint (within ~13–15 MB despite added Phase 6 decoders and OPFS checkpointing) while cutting **4-thread peak RSS by an additional 72–116 MB (−11% to −17% vs `v1.9.0`, −96 to −130 MB vs `v1.8.2`)** via early working-memory release, 32-byte packed hash entries, and persistent helper buffer reuse.
- **Throughput:** Across all four 4-thread workloads, `v2.0.1` matches or beats both `v1.8.2` and `v1.9.0` (up to **9.6% faster** on `bench-dvd` `plan` 4T after refining `chdcodec.cpp`'s PCM probe to eliminate 43.3% non-audio DVD false positives, replacing ARM64-heavy `wasm_i8x16_bitmask` short-match loops with 64-bit `i64` XOR+`ctzll`, and aligning `worker.js` `halfHunks` batching with `chd.cpp`'s 256-hunk work-buffer rounding).
- **Single-file size:** `dist/discpress.html` grew from 3,095,096 bytes (`v1.9.0`) to 3,337,926 bytes (`v2.0.1`, +243 KB / ~3.18 MiB), reflecting the vendored Public Domain LZMA SDK `.7z` decoder, `stb_vorbis`/`minimp3` audio decoders, `.mds`/`.cdi`/CD+G parsers, and CSO/ZSO/XISO writers shipped in 2.0.

## 9. The engine overhaul, end to end (`v2.3.1` → `v2.4.0`)

Measured on 2026-12-27 in headless Chromium on a two-core Linux host: a fresh profile per run, runs interleaved, means of 2 or 3 runs (one for "automatic threads"). From pressing the button to the card saying done. "Scheduling" is commit `9f5c1c9`, which keeps every helper working under CPU pressure and gives verify and extract one more. "Now" adds what followed: helpers that read the source and the CHD themselves, no wait before the first hunk, and the balanced preset's skipped LZMA.

| Workload, 2 helpers | 2.3.1 | Scheduling | Now | Now against 2.3.1 |
|---|---:|---:|---:|---:|
| Create, default, 82 MB DVD | 13.6 s | 10.4 s | 10.2 s | 1.33× |
| Create, balanced, 495 MB DVD | 64.3 s | 50.9 s | 48.5 s | 1.33× |
| Create, fast, 495 MB DVD | 13.6 s | 10.8 s | 10.1 s | 1.34× |
| Create, balanced, 55 MB CD, half of it compressed already | 4.6 s | 3.1 s | 1.8 s | 2.6× |
| Verify, 495 MB DVD | 8.1 s | 5.7 s | 5.8 s | 1.40× |
| Extract, 495 MB DVD | 8.0 s | 4.9 s | 5.3 s | 1.49× |
| Create, default, 495 MB DVD, automatic threads, first conversion on the device | 95.4 s | – | 72.1 s | 1.32× |

**Findings:**

- **On two cores most of the gain is scheduling.** The helpers were busy already, so taking the reading off the job worker saves little time there. What it saves is the job worker's own time, which limits how many helpers it can keep busy: about 2.5 ms per MB in create (it was 9 to 11) and 0.3 in verify (it was 3.4 to 6.1) when a worker of its own hashes, which it does on computers from four cores and three helpers on. Without that worker, as in the table, it is about 6 and 5. That should show with eight cores and more, **which nobody has measured yet**.
- **Extract is 0.4 s (8%) slower than with the scheduling fixes alone** on this host. The helpers now also read the CHD and check each hunk, and with two cores there is no idle one to do it on.
- **No wait before the first hunk:** 2.3.1 read the whole source first (1.2 to 1.8 s for 495 MB here, longer from a slow disk) and measured the device. Now 0.02 to 0.03 s.

## 10. Faster loops, end to end (`v2.4.2` → `v2.5.0`)

Measured on 2026-12-28 in headless Chromium on a two-core x86-64 Linux host with 2 helpers, runs interleaved, from pressing the button to the card saying done. The discs are the synthetic ones of the 2026-12-27 audit.

| Workload | 2.4.2 | 2.5.0 | 2.5.0 with libdeflate's level 9 |
|---|---:|---:|---:|
| Create, Universal, data CD (95 MB) | 14.0 s | 11.2 s | the same |
| Create, Universal, music CD | 9.15 s | 6.95 s | the same |
| Create, Universal, DVD (82 MB) | 11.1 s | 9.25 s | the same |
| Create, Balanced, data CD | 8.8 s | 8.9 s | – |
| Create, Balanced, music CD | 3.71 s | 2.51 s | – |
| Create, Balanced, DVD (82 MB) | 7.25 s | 6.26 s | – |
| Create, Faster to create, DVD (495 MB) | 12.0 s | 6.95 s | 10.2 s |
| Create, Faster to create, data CD | 2.59 s | 1.25 s | 2.37 s |
| Create, Faster to create, music CD | 3.69 s | 2.5 s | 2.5 s |
| Verify, Faster to create, DVD (495 MB) | 3.10 s | 2.14 s | – |

What it comes from: SHA-1's schedule in vector registers (415 to 860 MB/s), zlib's match search from further along the string, libFLAC's predictor two lags and two samples at a time, libdeflate to unpack, and its level 6 to pack for the two faster presets (section 2). All but the last leave every byte as it was. The `Speed` workflow compares each push with the last release, on x86-64 and ARM (`npm --prefix tests run bench:compare` does so locally).
