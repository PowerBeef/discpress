// The engine's rewritten inner loops give what MAME 0.289's do (tests/loops/check.sh). This driver is compiled once
// with each tree's own sources, and prints a digest of what the loops give for the same inputs; check.sh compares them.
#include "hashing.h"

#include <zlib.h>
#if __has_include(<libdeflate.h>)
#include <libdeflate.h>
#define LIBDEFLATE_FIRST // only the engine has it
#endif

extern "C" {
#include "FLAC/ordinals.h"
#include "private/lpc.h"
}

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <random>
#include <string>
#include <vector>

namespace {

using bytes = std::vector<uint8_t>;

// FNV-1a, so that nothing under test checks itself
struct digest
{
	uint64_t h = 0xcbf29ce484222325U;
	void add(void const *data, size_t length)
	{
		for (size_t i = 0; i < length; i++)
			h = (h ^ static_cast<uint8_t const *>(data)[i]) * 0x100000001b3U;
	}
};

void report(char const *what, unsigned cases, digest const &d)
{
	std::printf("%s: %u cases, %016llx\n", what, cases, (unsigned long long)d.h);
}

// SHA-1 at every length up to 1,000 bytes and at every alignment, whole and in pieces
void sha1(unsigned scale)
{
	struct { char const *text; unsigned times; char const *sum; } const published[] = {
		{ "", 1, "da39a3ee5e6b4b0d3255bfef95601890afd80709" },
		{ "abc", 1, "a9993e364706816aba3e25717850c26c9cd0d89d" },
		{ "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 1, "84983e441c3bd26ebaae4aa1f95129e5e54670f1" },
		{ "a", 1000000, "34aa973cd4c4daa4f61eeb2bdbad27316534016f" },
		{ "0123456701234567012345670123456701234567012345670123456701234567", 10, "dea356a2cddd90c7a7ecedc5ebb563934f460452" },
	};
	for (auto const &p : published)
	{
		util::sha1_creator sum;
		for (unsigned i = 0; i < p.times; i++)
			sum.append(p.text, uint32_t(std::strlen(p.text)));
		if (sum.finish().as_string() != p.sum)
		{
			std::printf("SHA-1 of a published test text is wrong: %s\n", p.sum);
			std::exit(1);
		}
	}
	std::mt19937 rng(1);
	digest d;
	unsigned cases = 0;
	bytes data(4096 + 16);
	for (unsigned round = 0; round < scale; round++)
	{
		for (auto &b : data)
			b = uint8_t(rng() >> 11);
		for (unsigned length = 0; length <= 1000; length++, cases++)
		{
			uint8_t const *const from = &data[rng() % 3016];
			util::sha1_t const whole = util::sha1_creator::simple(from, length);
			util::sha1_creator pieces;
			for (unsigned at = 0, n; at < length; at += n)
			{
				n = 1 + rng() % (length - at);
				pieces.append(from + at, n);
			}
			if (!(pieces.finish() == whole))
				std::exit(2);
			d.add(whole.m_raw, sizeof(whole.m_raw));
		}
	}
	report("sha1", cases, d);
}

// (the compilers must draw the random numbers in the same order: one call of rng() to an expression, or in an order C++ sets)

// data with something to find: noise, few different bytes, text, records with counters, runs, and copies of what
// came before at any distance and length, with bytes changed here and there
void fill(bytes &data, size_t size, std::mt19937 &rng)
{
	static char const *const words[] = { "the ", "disc ", "sector ", "of ", "and ", "a ", "track ", "0123", "\r\n", "data ", "PLAYSTATION ", "\0\0\0\0" };
	data.resize(size);
	unsigned const kind = rng() % 8, few = 2 + rng() % 14, stride = 3 + rng() % 60, longest = 4 << (rng() % 8), odd = 20 + rng() % 400;
	uint32_t counter = rng();
	for (size_t at = 0; at < size; )
	{
		unsigned const now = kind < 7 ? kind : rng() % 7;
		size_t length = std::min<size_t>(size - at, 1 + rng() % 600);
		if (now == 0)
			for (size_t i = 0; i < length; i++)
				data[at + i] = uint8_t(rng() >> 9);
		else if (now == 1)
			for (size_t i = 0; i < length; i++)
				data[at + i] = uint8_t((rng() >> 9) % few);
		else if (now == 2)
		{
			unsigned const w = rng() % std::size(words);
			length = std::min(length, w == std::size(words) - 1 ? 4 : std::strlen(words[w]));
			std::memcpy(&data[at], words[w], length);
		}
		else if (now == 3)
			for (size_t i = 0; i < length; i++)
				data[at + i] = (at + i) % stride < 4 ? uint8_t((counter += (at + i) % stride == 0) >> (8 * ((at + i) % stride))) : uint8_t((at + i) % stride);
		else if (now == 4)
			std::memset(&data[at], (rng() % 3) ? 0 : int(rng() % 256), length);
		else if (at == 0)
			data[at] = uint8_t(rng()), length = 1;
		else
		{
			unsigned const furthest = (rng() % 2) ? 300 : 40000;
			size_t const back = 1 + rng() % std::min<size_t>(at, furthest);
			length = std::min<size_t>(size - at, 3 + rng() % longest);
			for (size_t i = 0; i < length; i++)
				data[at + i] = (now == 6 && rng() % odd == 0) ? uint8_t(rng() >> 7) : data[at + i - back];
		}
		at += length;
	}
}

void check(int const result, int const wanted, char const *what)
{
	if (result != wanted)
	{
		std::printf("%s gave %d\n", what, result);
		std::exit(3);
	}
}

// zlib's deflate as the CHD codecs use it (one stream, reset for each hunk, level 9), then in every way its
// interface allows: levels, windows, strategies, input and output in pieces, flushes, dictionaries, copies and changes
// of the parameters on the way
void deflate_hunks(unsigned count)
{
	std::mt19937 rng(2);
	digest d;
	bytes data, out;
	z_stream strm{};
	check(deflateInit2(&strm, Z_BEST_COMPRESSION, Z_DEFLATED, -MAX_WBITS, 8, Z_DEFAULT_STRATEGY), Z_OK, "deflateInit2");
	// thousands of tiny ones in between, so that the stream is reset 65,536 times while it does the second half of the
	// others: nothing may add up over resets
	unsigned const half = count / 2, tiny = 65536 - half * 3 / 2 % 65536;
	for (unsigned i = 0; i < count + tiny; i++)
	{
		static unsigned const sizes[] = { 768, 2048, 2048, 4096, 4096, 4096, 16384, 18816, 18816, 32768, 65536 };
		unsigned const most = (rng() % 50) ? 40000 : 200000;
		if (i >= half && i < half + tiny)
			data.assign(5, uint8_t(i));
		else
			fill(data, (rng() % 4) ? sizes[rng() % std::size(sizes)] : 1 + rng() % most, rng);
		out.resize(deflateBound(&strm, data.size()));
		strm.next_in = data.data(); strm.avail_in = uInt(data.size());
		strm.next_out = out.data(); strm.avail_out = uInt(out.size());
		check(deflate(&strm, Z_FINISH), Z_STREAM_END, "deflate");
		d.add(out.data(), strm.total_out);
		check(deflateReset(&strm), Z_OK, "deflateReset");
	}
	deflateEnd(&strm);
	report("deflate, as for hunks", count, d);
}

void deflate_streams(unsigned count)
{
	std::mt19937 rng(3);
	digest d;
	bytes data, dictionary, out(1 << 20);
	for (unsigned i = 0; i < count; i++)
	{
		z_stream strm{};
		int level = (rng() % 3) ? 8 + rng() % 2 : 1 + rng() % 9, strategy = (rng() % 4) ? Z_DEFAULT_STRATEGY : rng() % (Z_FIXED + 1);
		int const window = (rng() % 2) ? 15 : 9 + rng() % 7;
		check(deflateInit2(&strm, level, Z_DEFLATED, -window, (rng() % 2) ? 8 : 1 + rng() % 9, strategy), Z_OK, "deflateInit2");
		if (rng() % 8 == 0)
		{
			int const good = 4 + rng() % 30, lazy = 4 + rng() % 254, nice = 8 + rng() % 250, chain = 4 + rng() % 5000;
			deflateTune(&strm, good, lazy, nice, chain);
		}
		if (rng() % 4 == 0)
		{
			fill(dictionary, 1 + rng() % 40000, rng);
			check(deflateSetDictionary(&strm, dictionary.data(), uInt(dictionary.size())), Z_OK, "deflateSetDictionary");
		}
		unsigned const most = (rng() % 4) ? 30000 : 150000;
		fill(data, 1 + rng() % most, rng);
		unsigned const pieces = 1 + rng() % 6, largest = (rng() % 4) ? 1 + data.size() : 1 + rng() % 20;
		bool const whole = rng() % 3 == 0;
		size_t given = 0;
		for (int result = Z_OK; result != Z_STREAM_END; )
		{
			size_t const n = whole ? data.size() - given : std::min<size_t>(data.size() - given, rng() % (1 + std::max<size_t>(largest, data.size() / (pieces * 400))));
			strm.next_in = data.data() + given; strm.avail_in = uInt(n);
			given += n;
			static int const flushes[] = { Z_NO_FLUSH, Z_NO_FLUSH, Z_NO_FLUSH, Z_PARTIAL_FLUSH, Z_SYNC_FLUSH, Z_FULL_FLUSH, Z_BLOCK };
			int const flush = (given == data.size()) ? Z_FINISH : flushes[rng() % std::size(flushes)];
			do
			{
				strm.next_out = out.data(); strm.avail_out = (rng() % 8) ? uInt(out.size()) : 7 + rng() % 500;
				result = deflate(&strm, flush);
				if (result != Z_OK && result != Z_STREAM_END && result != Z_BUF_ERROR)
					check(result, Z_OK, "deflate");
				d.add(out.data(), strm.next_out - out.data());
			}
			while (result != Z_STREAM_END && (strm.avail_out == 0 || flush == Z_FINISH));
			if (result != Z_STREAM_END && rng() % 20 == 0)
			{
				level = rng() % 10; strategy = (rng() % 2) ? Z_DEFAULT_STRATEGY : rng() % (Z_FIXED + 1);
				strm.next_in = nullptr; strm.avail_in = 0;
				strm.next_out = out.data(); strm.avail_out = uInt(out.size());
				result = deflateParams(&strm, level, strategy);
				d.add(out.data(), strm.next_out - out.data());
			}
			if (result != Z_STREAM_END && rng() % 20 == 0)
			{
				z_stream copy{};
				check(deflateCopy(&copy, &strm), Z_OK, "deflateCopy");
				deflateEnd(&strm);
				strm = copy;
				// the copy's state points back at its z_stream
				check(deflateCopy(&strm, &copy), Z_OK, "deflateCopy");
				deflateEnd(&copy);
			}
		}
		deflateEnd(&strm);
	}
	report("deflate, as streams", count, d);
}

// deflate streams, whole and damaged, unpacked as chd_zlib_decompressor does it: libdeflate first in the engine, and
// zlib if that refuses. The same ones must come out, with the same bytes, and the others be refused
void inflate_blocks(unsigned count)
{
	std::mt19937 rng(5);
	digest d;
	bytes data, stream, out;
	z_stream strm{};
	check(inflateInit2(&strm, -MAX_WBITS), Z_OK, "inflateInit2");
#ifdef LIBDEFLATE_FIRST
	libdeflate_decompressor *const fast = libdeflate_alloc_decompressor();
	unsigned taken = 0;
#endif
	unsigned good = 0;
	for (unsigned i = 0; i < count; i++)
	{
		if (i % 50 == 0)
		{
			static unsigned const sizes[] = { 768, 2048, 4096, 18816 };
			static int const strategies[] = { Z_DEFAULT_STRATEGY, Z_DEFAULT_STRATEGY, Z_DEFAULT_STRATEGY, Z_HUFFMAN_ONLY, Z_FIXED };
			fill(data, sizes[rng() % std::size(sizes)], rng);
			z_stream from{};
			int const level = rng() % 10;
			check(deflateInit2(&from, level, Z_DEFLATED, -MAX_WBITS, 8, strategies[rng() % std::size(strategies)]), Z_OK, "deflateInit2");
			stream.resize(data.size() * 2 + 1000);
			from.next_in = data.data(); from.avail_in = uInt(data.size());
			from.next_out = stream.data(); from.avail_out = uInt(stream.size());
			check(deflate(&from, Z_FINISH), Z_STREAM_END, "deflate");
			stream.resize(from.total_out);
			deflateEnd(&from);
		}
		bytes damaged(stream);
		unsigned const changes = (i % 50) ? rng() % 3 : 0, within = (rng() % 2) ? 40 : 1000000;
		for (unsigned k = 0; k < changes; k++)
			damaged[rng() % std::min<size_t>(damaged.size(), within)] ^= uint8_t(1 << (rng() % 8));
		out.assign(data.size(), 0);
		bool ok = false;
#ifdef LIBDEFLATE_FIRST
		size_t used = 0, written = 0;
		ok = libdeflate_deflate_decompress_ex(fast, damaged.data(), damaged.size(), out.data(), out.size(), &used, &written) == LIBDEFLATE_SUCCESS && written == out.size();
		taken += ok;
#endif
		if (!ok)
		{
			check(inflateReset(&strm), Z_OK, "inflateReset");
			strm.next_in = damaged.data(); strm.avail_in = uInt(damaged.size());
			strm.next_out = out.data(); strm.avail_out = uInt(out.size());
			ok = inflate(&strm, Z_FINISH) == Z_STREAM_END && strm.total_out == out.size();
		}
		d.add(&ok, 1);
		if (ok)
			d.add(out.data(), out.size());
		good += ok;
	}
#ifdef LIBDEFLATE_FIRST
	if (taken < good / 2)
	{
		std::printf("libdeflate only took %u of %u streams\n", taken, good);
		std::exit(4);
	}
	libdeflate_free_decompressor(fast);
#endif
	inflateEnd(&strm);
	d.add(&good, sizeof(good));
	report("inflate", count, d);
}

// a signal of up to 16 bits (17 for the difference of two channels): waves, noise, both, silence, extremes
void signal(std::vector<FLAC__int32> &samples, size_t size, unsigned bits, std::mt19937 &rng)
{
	samples.resize(size);
	int const most = (1 << (bits - 1)) - 1;
	unsigned const kind = rng() % 6;
	int const step1 = 1 + rng() % 300, step2 = 1 + rng() % 3000, noise = 1 + (most >> (rng() % 15));
	int a = rng() % 4096, b = rng() % 4096;
	// (triangle waves: sin() isn't the same everywhere)
	auto const wave = [](int at) { at &= 4095; return at < 2048 ? at - 1024 : 3071 - at; };
	for (size_t i = 0; i < size; i++)
	{
		a += step1;
		b += step2;
		int64_t v = 0;
		if (kind == 0 || kind == 2)
			v = (int64_t(wave(a)) * most / 1100 * 3 + int64_t(wave(b)) * most / 1100) / 4;
		if (kind == 1 || kind == 2)
			v += int(rng() % (2 * unsigned(noise))) - noise;
		else if (kind == 3)
			v = (i / 200 % 3) ? 0 : 1;
		else if (kind == 4)
			v = (rng() & 1024) ? most : -most - 1;
		else if (kind == 5)
			v = int32_t(uint32_t(rng())) >> (32 - bits);
		samples[i] = FLAC__int32(std::clamp<int64_t>(v, -int64_t(most) - 1, most));
	}
}

// libFLAC's predictor: the sums its coefficients come from, to the last bit, and what remains of the signal after it
void flac(unsigned count)
{
	std::mt19937 rng(4);
	digest sums, residuals;
	std::vector<FLAC__int32> samples, residual;
	std::vector<FLAC__real> windowed;
	for (unsigned i = 0; i < count; i++)
	{
		static unsigned const sizes[] = { 588, 1176, 2352, 2352, 2352, 4096, 1024, 2048 };
		size_t const size = (rng() % 2) ? sizes[rng() % std::size(sizes)] : 33 + rng() % 5000;
		unsigned const bits = (rng() % 4) ? 16 : 17;
		signal(samples, size, bits, rng);
		windowed.resize(size);
		for (size_t k = 0; k < size; k++)
			windowed[k] = FLAC__real(samples[k]) * (FLAC__real(std::min(k, size - 1 - k)) / FLAC__real(size));
		uint32_t const lag = (rng() % 2) ? 13 : 1 + rng() % 17;
		double autoc[FLAC__MAX_LPC_ORDER + 1] = { 0 };
#ifdef __wasm_simd128__
		FLAC__lpc_compute_autocorrelation_intrin_wasm(windowed.data(), uint32_t(size), lag, autoc);
#else
		FLAC__lpc_compute_autocorrelation(windowed.data(), uint32_t(size), lag, autoc);
#endif
		sums.add(autoc, lag * sizeof(double));

		// (coefficients whose sums fit 32 bits, as the encoder makes sure of)
		unsigned const highest = (rng() % 8) ? 12 : 32;
		uint32_t const order = 1 + rng() % highest, precision = 32 - bits - (order > 1 ? 32 - __builtin_clz(order) : 0);
		FLAC__int32 coefficients[FLAC__MAX_LPC_ORDER] = { 0 };
		for (uint32_t k = 0; k < order; k++)
			coefficients[k] = (rng() % 8) ? int32_t(uint32_t(rng())) >> (32 - precision) : -(1 << (precision - 1));
		int const shift = rng() % 16;
		residual.assign(size - order, 0);
#ifdef __wasm_simd128__
		auto const function = bits <= 16 ? FLAC__lpc_compute_residual_from_qlp_coefficients_16_intrin_wasm : FLAC__lpc_compute_residual_from_qlp_coefficients;
#else
		auto const function = FLAC__lpc_compute_residual_from_qlp_coefficients;
#endif
		function(samples.data() + order, uint32_t(size - order), coefficients, order, shift, residual.data());
		residuals.add(residual.data(), residual.size() * sizeof(FLAC__int32));
	}
	report("FLAC predictor sums", count, sums);
	report("FLAC residuals", count, residuals);
}

} // anonymous namespace

int main(int argc, char **argv)
{
	unsigned const scale = argc > 1 ? std::strtoul(argv[1], nullptr, 10) : 1;
	sha1(8 * scale);
	deflate_hunks(3000 * scale);
	deflate_streams(1500 * scale);
	inflate_blocks(100000 * scale);
	flac(20000 * scale);
	return std::fflush(stdout) != 0;
}
