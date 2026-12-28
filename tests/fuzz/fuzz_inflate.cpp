// Fuzzer: a raw deflate stream, which the engine gives to libdeflate first (chd_zlib_decompressor, wasm_inflate_raw)
// and only then, if libdeflate refuses it, to zlib. So whatever libdeflate accepts, zlib must accept too, with the
// same bytes and the same end (tests/fuzz/README.md; engine/libdeflate/README.md says what was changed for that).
// Bytes 0-1 are the size of the output; the rest is the stream, in a buffer of exactly its size, as is the output.

#include <libdeflate.h>
#include <zlib.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

extern "C" int LLVMFuzzerTestOneInput(uint8_t const *input, size_t size)
{
	static libdeflate_decompressor *const s_fast = libdeflate_alloc_decompressor();
	if (size < 3)
		return 0;
	std::vector<uint8_t> in(input + 2, input + size), ours(1 + (input[0] | (input[1] << 8))), zlibs(ours.size());
	size_t used = 0, written = 0;
	if (libdeflate_deflate_decompress_ex(s_fast, in.data(), in.size(), ours.data(), ours.size(), &used, &written) != LIBDEFLATE_SUCCESS)
		return 0;
	z_stream strm{};
	if (inflateInit2(&strm, -MAX_WBITS) != Z_OK)
		std::abort();
	strm.next_in = in.data();
	strm.avail_in = uInt(in.size());
	strm.next_out = zlibs.data();
	strm.avail_out = uInt(zlibs.size());
	int const result = inflate(&strm, Z_FINISH);
	// (libdeflate may write past what it returns, though not past the buffer)
	bool const same = (result == Z_STREAM_END) && (strm.total_out == written) && (strm.total_in == used)
			&& std::equal(ours.begin(), ours.begin() + written, zlibs.begin());
	if (!same)
	{
		std::fprintf(stderr, "libdeflate takes %zu bytes for %zu, zlib gives %d after %lu for %lu (%s)\n",
				used, written, result, (unsigned long)strm.total_in, (unsigned long)strm.total_out, strm.msg ? strm.msg : "no message");
		std::abort();
	}
	inflateEnd(&strm);
	return 0;
}
