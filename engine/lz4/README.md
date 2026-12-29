# LZ4

The browser build packs the blocks of ZSO files, and tries them for CSO v2, with [LZ4](https://github.com/lz4/lz4)'s high-compression search (`wasm/ciso.cpp`), and unpacks LZ4 blocks of ZSO and CSO v2 files. No CHD contains LZ4, so nothing here changes one.

A block has 2,048 bytes. On those of a synthetic 495 MB DVD, in WebAssembly, one thread, each block unpacked again and compared:

| Search | Size | Speed |
|---|---:|---:|
| Discpress's own up to 2.5 (one match tried per position, not checked) | 63.7% | 250 MB/s |
| Level 2 (with CSO v2's deflate, which mostly wins) | 61.5% | 250 MB/s |
| **Level 4** (ZSO) | 59.5% | 140 MB/s |
| Level 9 | 59.2% | 85 MB/s |

`LZ4_compress_HC_extStateHC_fastReset` keeps one state from block to block. The ordinary function clears 256 KB of tables for each, which costs a quarter of the time.

## Source

LZ4 v1.10.0, commit `ebb370ca83af193212df4dcbadcc5d87bc0de2f0`, unchanged: `lz4.c`, `lz4.h`, `lz4hc.c`, `lz4hc.h` and `LICENSE` from its `lib/`. License: BSD 2-Clause ([`LICENSE`](LICENSE)).
