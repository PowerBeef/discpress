# libdeflate

## Compressing

With `--libdeflate` (`chd_file::set_libdeflate`; the page's faster presets), chdman's deflate paths (`zlib`, `cdzl`, the subcode of `cdlz`, and the subcode of `cdfl` in `chdcodec.cpp`) encode with [libdeflate](https://github.com/ebiggers/libdeflate) at its level 6 instead of zlib's level 9. When combined with `--ultra` (the page's **Smaller still** preset), those same deflate paths encode at libdeflate level 12. The browser's CSO v1/v2 writer (`wasm/ciso.cpp`) also uses `libdeflate_deflate_compress`, at level 7: with level 9, as up to 2.5, files are 0.1% smaller and take a third longer to make. The result is standard raw deflate, so every CHD or CSO reader decodes it with zlib as before, and CHD checksums are unchanged. Only the compressed bytes differ, which is why `--libdeflate` and `--ultra` are opt-in.

Measured on 4 KiB DVD hunks and 18,816-byte CD hunks of a freely licensed corpus: 3.7 and 6.3 times faster than zlib's level 9 as MAME has it, and 0.17% and 0.08% smaller. Up to Discpress 2.4 it was level 9: 2.0 and 2.8 times faster, and 0.46% and 0.41% smaller. For "Faster to create" the time counts more: a DVD takes a third less of it than at level 9, a data CD half, for files at most 0.5% larger. "Nearly as small, faster" uses deflate mainly to see which hunks LZMA can help, and grows by less than 0.05%.

The compressor's output depends only on its input and level, not on the CPU's features: the page's CHDs equal the native build's (`tests/ui/convert.spec.js`).

## Decompressing

A `zlib` or `cdzl` hunk, the subcode of a `cdlz` one, and a deflated CSO or PBP block go to libdeflate first (`chd_zlib_decompressor` in `chdcodec.cpp`, `wasm_inflate_raw` in `wasm/ciso.cpp`), which unpacks them about 1.8 times as fast as zlib. If it refuses one, zlib tries, and what zlib says counts, so errors are the ones MAME's chdman gives.

libdeflate accepts some streams that zlib refuses: symbols that mean nothing in a static block, a code with unused codewords, more codeword lengths than there are symbols. In a CSO, which has no checksums, damage could then pass as data. So here it refuses streams with any of those and leaves them to zlib. The `inflate` fuzzer checks that zlib accepts all that libdeflate accepts, with the same bytes; `tests/loops/check.sh` does so with damaged blocks in WebAssembly too.

## Source

libdeflate v1.24, commit `96836d7d9d10e3e0d53e6edb54eb908514e336c4`, with these changes:
- `common_defs.h` (lines 122–126): defines `typedef u64 machine_word_t;` under `#ifdef __wasm__` so WebAssembly uses 64-bit word operations instead of 32-bit `size_t`.
- `lib/matchfinder_common.h` (lines 93–126): adds `#elif defined(__wasm_simd128__)` implementations (`matchfinder_init_wasm` and `matchfinder_rebase_wasm`) using 128-bit SIMD saturating arithmetic and 64-byte unrolled stores.
- `lib/decompress_template.h` and `lib/deflate_decompress.c` (comments that start with "Discpress"): refuse static blocks, more than 286 and 30 codeword lengths, and incomplete codes, as said above.

Only what raw deflate needs is kept: `libdeflate.h`, `common_defs.h`, and from `lib/` `deflate_compress.c`, `deflate_decompress.c`, `utils.c`, the headers they include, and `x86/cpu_features.c`, with which the native build chooses the decompressor for the CPU (`arm/` and the rest of `x86/` are compile-time headers). License: MIT ([`COPYING`](COPYING)).
