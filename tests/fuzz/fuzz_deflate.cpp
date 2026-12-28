// Fuzzer: zlib's deflate, whose match search the engine has in a faster form, against the unmodified zlib the engine
// was forked with (scripts/fuzz.sh builds it with z_ before every name): the same calls must give the same bytes
// (tests/fuzz/README.md). Bytes 0-5 choose the parameters and what happens on the way. The rest makes the data to
// compress, as an LZ77 decoder would, since only data with many near repeats gets the search anywhere: a byte below
// 0x80 is followed by that many bytes and one more, another one copies (n & 0x7f) + 3 bytes from 1 to 65,536 bytes
// back, the distance in the next two bytes.

#include <zlib.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <vector>

extern "C" {
int z_deflateInit2_(z_streamp strm, int level, int method, int window, int mem, int strategy, char const *version, int size);
int z_deflate(z_streamp strm, int flush);
int z_deflateReset(z_streamp strm);
int z_deflateParams(z_streamp strm, int level, int strategy);
int z_deflateSetDictionary(z_streamp strm, Bytef const *dictionary, uInt length);
int z_deflateCopy(z_streamp to, z_streamp from);
int z_deflateEnd(z_streamp strm);
}

namespace {

constexpr size_t MOST = 150000; // more than two windows

struct api
{
	decltype(&z_deflateInit2_) init;
	decltype(&z_deflate) deflate;
	decltype(&z_deflateReset) reset;
	decltype(&z_deflateParams) params;
	decltype(&z_deflateSetDictionary) dictionary;
	decltype(&z_deflateCopy) copy;
	decltype(&z_deflateEnd) end;
};

api const s_engine = { deflateInit2_, deflate, deflateReset, deflateParams, deflateSetDictionary, deflateCopy, deflateEnd };
api const s_zlib = { z_deflateInit2_, z_deflate, z_deflateReset, z_deflateParams, z_deflateSetDictionary, z_deflateCopy, z_deflateEnd };

void run(api const &z, uint8_t const *how, std::vector<uint8_t> &data, std::vector<uint8_t> &out)
{
	auto const wanted = [](int result) { if (result != Z_OK) std::abort(); };
	int const level = (how[0] & 0x80) ? 9 : 1 + (how[0] & 15) % 9;
	int const window = (how[1] & 0x80) ? 15 : 9 + (how[1] & 15) % 7;
	int const mem = (how[1] & 0x40) ? 8 : 1 + (how[2] & 15) % 9;
	int const strategy = (how[0] & 0x40) ? Z_DEFAULT_STRATEGY : (how[2] >> 4) % (Z_FIXED + 1);
	size_t const piece = 1 + (size_t(how[3]) << (how[4] & 7)) * 4;
	unsigned const mode = how[4] >> 3;
	z_stream strm{};
	wanted(z.init(&strm, level, Z_DEFLATED, -window, mem, strategy, ZLIB_VERSION, int(sizeof(z_stream))));
	out.clear();
	std::vector<uint8_t> buffer(65536);
	auto const write = [&](int flush) {
		int result;
		do
		{
			strm.next_out = buffer.data();
			strm.avail_out = uInt(buffer.size());
			result = z.deflate(&strm, flush);
			if ((result != Z_OK) && (result != Z_STREAM_END) && (result != Z_BUF_ERROR))
				std::abort();
			out.insert(out.end(), buffer.data(), strm.next_out);
		}
		while (!strm.avail_out);
	};
	size_t at = 0;
	if (mode & 1) // the start of the data as a dictionary
	{
		at = std::min(piece, data.size());
		wanted(z.dictionary(&strm, data.data(), uInt(at)));
	}
	for (unsigned n = 0; at < data.size(); n++)
	{
		size_t const length = std::min(piece, data.size() - at);
		strm.next_in = data.data() + at;
		strm.avail_in = uInt(length);
		at += length;
		if (mode & 2) // hunks: a stream each
		{
			write(Z_FINISH);
			wanted(z.reset(&strm));
			continue;
		}
		static int const flushes[] = { Z_NO_FLUSH, Z_PARTIAL_FLUSH, Z_SYNC_FLUSH, Z_FULL_FLUSH };
		write(flushes[(how[5] >> (2 * (n & 3))) & 3]);
		if ((mode & 4) && ((n & 3) == 1))
		{
			strm.next_out = buffer.data();
			strm.avail_out = uInt(buffer.size());
			int const result = z.params(&strm, int(n >> 2) % 10, (n & 16) ? strategy : int(Z_DEFAULT_STRATEGY));
			if ((result != Z_OK) && (result != Z_BUF_ERROR))
				std::abort();
			out.insert(out.end(), buffer.data(), strm.next_out);
		}
		if ((mode & 8) && ((n & 7) == 2)) // on with a copy (whose state points back at its z_stream)
		{
			z_stream other{};
			wanted(z.copy(&other, &strm));
			z.end(&strm);
			wanted(z.copy(&strm, &other));
			z.end(&other);
		}
	}
	strm.next_in = nullptr;
	strm.avail_in = 0;
	write(Z_FINISH);
	z.end(&strm);
}

} // anonymous namespace

extern "C" int LLVMFuzzerTestOneInput(uint8_t const *input, size_t size)
{
	if (size < 7)
		return 0;
	std::vector<uint8_t> data;
	for (size_t i = 6; (i < size) && (data.size() < MOST); )
	{
		unsigned const n = input[i++];
		if (n < 0x80)
		{
			size_t const length = std::min<size_t>(n + 1, size - i);
			data.insert(data.end(), input + i, input + i + length);
			i += length;
		}
		else if ((i + 2 <= size) && !data.empty())
		{
			size_t const back = 1 + (input[i] | (input[i + 1] << 8)) % data.size();
			i += 2;
			for (unsigned k = 0; k < (n & 0x7f) + 3; k++)
				data.push_back(data[data.size() - back]);
		}
	}
	if (data.empty())
		return 0;
	std::vector<uint8_t> ours, zlibs;
	run(s_engine, input, data, ours);
	run(s_zlib, input, data, zlibs);
	if (ours != zlibs)
	{
		size_t const at = std::mismatch(ours.begin(), ours.end(), zlibs.begin(), zlibs.end()).first - ours.begin();
		std::fprintf(stderr, "deflate gives other bytes than zlib from %zu on (%zu and %zu bytes)\n", at, ours.size(), zlibs.size());
		std::abort();
	}
	return 0;
}
