// The engine's rewritten inner loops give what MAME 0.289's do (tests/loops/check.sh). This driver is compiled once
// with each tree's own sources, and prints a digest of what the loops give for the same inputs; check.sh compares them.
#include "hashing.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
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
			uint8_t const *const from = &data[rng() % 16 + rng() % 3000];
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

} // anonymous namespace

int main(int argc, char **argv)
{
	unsigned const scale = argc > 1 ? std::strtoul(argv[1], nullptr, 10) : 1;
	sha1(8 * scale);
	return std::fflush(stdout) != 0;
}
