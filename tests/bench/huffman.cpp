// Compile this driver twice, with the fork and with the independent 0.289
// sources. Compare complete trees and encoded payloads, including ties.
#include "huffman.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <vector>

int main()
{
	std::mt19937 rng(289);
	huffman_8bit_encoder encoder;
	std::vector<uint8_t> input, output, exact;
	for (unsigned size : { 1, 2, 7, 16, 128, 255, 256, 511, 1024, 2048, 4096, 19584, 32768 })
	{
		input.resize(size);
		output.resize(2 * size + 1024);
		for (unsigned n = 0; n < 256; ++n)
		{
			for (unsigned i = 0; i < size; ++i)
				input[i] = n % 4 == 0 ? i % (n + 1) : n % 4 == 1 ? rng() % (n + 1)
					: n % 4 == 2 ? (rng() % 256 < n ? 0 : rng() % 256) : rng() % 256;

			uint32_t bytes = 0, written = 0;
			if (encoder.encode(input.data(), size, output.data(), output.size(), bytes) != HUFFERR_NONE || !bytes)
				return 1;
			exact.resize(bytes);
			if (encoder.encode(input.data(), size, exact.data(), bytes, written) != HUFFERR_NONE ||
				written != bytes || !std::equal(exact.begin(), exact.end(), output.begin()))
				return 2;
			if (encoder.encode(input.data(), size, exact.data(), bytes - 1, written) != HUFFERR_OUTPUT_BUFFER_TOO_SMALL)
				return 3;
			if (std::fwrite(&bytes, sizeof(bytes), 1, stdout) != 1 || std::fwrite(output.data(), 1, bytes, stdout) != bytes)
				return 4;
		}
	}
	return std::fflush(stdout) != 0;
}
