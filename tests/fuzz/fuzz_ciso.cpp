// Fuzzer: the blocks of CSO and ZSO files (wasm/ciso.cpp; tests/fuzz/README.md). Byte 0 says what to do:
//   0 to 2: pack the rest as blocks of a ZSO, a CSO v1 or a CSO v2 (bytes 1 and 2: level and alignment). Unpacked
//           again, as the page reads such a file, they must be the same
//   3:      unpack the rest as blocks of a damaged file: byte 1 is how many, byte 2 their size, then 5 bytes for each
//           (where it is, its length, how it is stored) and what the last block holds, 2 bytes. Nothing may be read
//           or written outside the buffers, which are exactly as large as they are said to be

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

extern "C" {
uint32_t wasm_ciso_unpack(const uint32_t *table, uint32_t count, const uint8_t *src, uint32_t srclen, uint8_t *dst, uint32_t total, uint32_t bs);
int wasm_ciso_pack(uint32_t format, const uint8_t *src, uint32_t count, int level, uint32_t align, uint8_t *dst, uint16_t *lens, uint8_t *flags, int spoil);
}

#define CHECK(ok, what) do { if (!(ok)) { std::fprintf(stderr, "%s\n", what); std::abort(); } } while (0)

static void pack(uint32_t format, int level, uint32_t align, uint8_t const *data, size_t size)
{
	uint32_t const count = uint32_t(std::clamp<size_t>((size + 2047) / 2048, 1, 4)), total = count * 2048;
	std::vector<uint8_t> src(total), packed(total), back(total), flags(count);
	std::vector<uint16_t> lens(count);
	std::copy_n(data, std::min<size_t>(size, total), src.begin());
	int const length = wasm_ciso_pack(format, src.data(), count, level, align, packed.data(), lens.data(), flags.data(), 0);
	CHECK(length > 0 && length <= int(total), "it doesn't fit, or came out wrong");
	std::vector<uint32_t> table;
	uint32_t at = 0;
	for (uint32_t k = 0; k < count; k++)
	{
		// (as CisoStore.unpack reads the index)
		CHECK(lens[k] && lens[k] <= 2048 && !(lens[k] % align) && flags[k] <= 1, "not a block of a CSO or ZSO");
		table.insert(table.end(), { at, lens[k], format == 2 ? (lens[k] >= 2048 ? 0u : flags[k] ? 2u : 1u) : flags[k] ? 0u : format == 0 ? 2u : 1u });
		at += lens[k];
	}
	CHECK(at == uint32_t(length), "the blocks' lengths don't add up");
	packed.resize(length);
	packed.shrink_to_fit();
	CHECK(wasm_ciso_unpack(table.data(), count, packed.data(), at, back.data(), total, 2048) == count && back == src, "it unpacks to something else");
}

extern "C" int LLVMFuzzerTestOneInput(uint8_t const *input, size_t size)
{
	if (size < 4)
		return 0;
	uint32_t const mode = input[0] & 3;
	if (mode < 3)
	{
		static int const levels[3][3] = { { 2, 4, 9 }, { 6, 7, 12 }, { 6, 7, 1 } };
		pack(mode, levels[mode][input[1] % 3], input[2] & 1 ? 4 : 1, input + 3, size - 3);
		return 0;
	}
	uint32_t const count = 1 + input[1] % 6, bs = 2048 << (input[2] % 4);
	if (size < 3 + count * 5 + 2)
		return 0;
	std::vector<uint32_t> table;
	uint8_t const *p = input + 3;
	for (uint32_t k = 0; k < count; k++, p += 5)
		table.insert(table.end(), { uint32_t(p[0] | (p[1] << 8)), uint32_t(p[2] | (p[3] << 8)), uint32_t(p[4] % 3) });
	uint32_t const total = (count - 1) * bs + 1 + (p[0] | (p[1] << 8)) % bs;
	std::vector<uint8_t> const src(p + 2, input + size);
	std::vector<uint8_t> dst(total);
	CHECK(wasm_ciso_unpack(table.data(), count, src.data(), uint32_t(src.size()), dst.data(), total, bs) <= count, "more blocks than there are");
	return 0;
}
