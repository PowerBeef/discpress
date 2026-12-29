// CSO (CISO, versions 1 and 2) and ZSO (ZISO) files: compressed ISOs, for PSP and PlayStation 2. Their blocks are
// unpacked when one is the source (CisoStore in app/worker/stores.js), and packed when one is made from an ISO or a
// CHD (runCisoWrite in app/worker/convert.js). A block is raw deflate or an LZ4 block, or stored as it is; which one,
// the page keeps in the file's index. License: BSD-3-Clause (Discpress).
#include <emscripten.h>

#include <algorithm>
#include <cstdint>
#include <cstring>

#include <libdeflate.h>
#include <zlib.h>
#define LZ4_HC_STATIC_LINKING_ONLY
#include <lz4.h>
#include <lz4hc.h>

namespace {

constexpr uint32_t BLOCK = 2048; // of the files made here: what every PSP and PS2 loader reads

z_stream s_inflate;
bool s_inflate_ready = false;
libdeflate_decompressor *s_unpacker = nullptr;
libdeflate_compressor *s_packer = nullptr;
int s_packer_level = -1;
LZ4_streamHC_t s_lz4;
bool s_lz4_ready = false;

// An LZ4 block: returns the bytes written to dst, or less than dstlen if it is damaged. Like maxcso, it stops at
// dstlen: a block can be followed by padding, and an image's last block can decode to more, the zeros that fill it
// to the block size.
int lz4_unpack(const uint8_t *src, uint32_t srclen, uint8_t *dst, uint32_t dstlen)
{
	return LZ4_decompress_safe_partial(reinterpret_cast<const char *>(src), reinterpret_cast<char *>(dst), int(srclen), int(dstlen), int(dstlen));
}

// both return the packed size, or 0 if it is more than room
uint32_t lz4_pack(const uint8_t *src, int level, uint8_t *dst, uint32_t room)
{
	if (!s_lz4_ready)
		s_lz4_ready = LZ4_initStreamHC(&s_lz4, sizeof(s_lz4)) != nullptr;
	// (with room for the worst case, LZ4 never gives up halfway, after which it would clear its tables: 256 KB)
	uint8_t packed[LZ4_COMPRESSBOUND(BLOCK)];
	int const size = LZ4_compress_HC_extStateHC_fastReset(&s_lz4, reinterpret_cast<const char *>(src), reinterpret_cast<char *>(packed), BLOCK, sizeof(packed), level);
	if (size <= 0 || uint32_t(size) > room)
		return 0;
	std::memcpy(dst, packed, size);
	return uint32_t(size);
}

uint32_t deflate_pack(const uint8_t *src, int level, uint8_t *dst, uint32_t room)
{
	if (s_packer_level != level)
	{
		libdeflate_free_compressor(s_packer);
		s_packer = libdeflate_alloc_compressor(level);
		s_packer_level = s_packer ? level : -1;
	}
	return s_packer ? uint32_t(libdeflate_deflate_compress(s_packer, src, BLOCK, dst, room)) : 0;
}

}

// Raw deflate: returns the bytes written to dst, or -1. libdeflate does it if it can; zlib decides about what it
// refuses (chdcodec.cpp's chd_zlib_decompressor does the same).
extern "C" EMSCRIPTEN_KEEPALIVE int wasm_inflate_raw(const uint8_t *src, uint32_t srclen, uint8_t *dst, uint32_t dstlen)
{
	if (!s_unpacker)
		s_unpacker = libdeflate_alloc_decompressor();
	size_t used = 0, written = 0;
	if (s_unpacker && (libdeflate_deflate_decompress_ex(s_unpacker, src, srclen, dst, dstlen, &used, &written) == LIBDEFLATE_SUCCESS))
		return int(written);
	if (!s_inflate_ready)
	{
		std::memset(&s_inflate, 0, sizeof(s_inflate));
		if (inflateInit2(&s_inflate, -MAX_WBITS) != Z_OK)
			return -1;
		s_inflate_ready = true;
	}
	else if (inflateReset(&s_inflate) != Z_OK)
		return -1;
	s_inflate.next_in = const_cast<Bytef *>(src);
	s_inflate.avail_in = srclen;
	s_inflate.next_out = dst;
	s_inflate.avail_out = dstlen;
	int const err = inflate(&s_inflate, Z_FINISH);
	if ((err != Z_STREAM_END) && !((err == Z_BUF_ERROR || err == Z_OK) && (s_inflate.avail_out == 0)))
		return -1;
	return int(dstlen - s_inflate.avail_out);
}

// Unpacks count blocks one after the other into dst: bs bytes each, the last one what is left of total.
// table: 3 uint32_t per block, [offset in src, length, how it is stored: 0 = as it is, 1 = deflate, 2 = LZ4].
// Returns how many blocks came out whole: count, or the place of the first that didn't.
extern "C" EMSCRIPTEN_KEEPALIVE uint32_t wasm_ciso_unpack(const uint32_t *table, uint32_t count, const uint8_t *src, uint32_t srclen, uint8_t *dst, uint32_t total, uint32_t bs)
{
	for (uint32_t k = 0; k < count; k++, table += 3)
	{
		uint32_t const offset = table[0], length = table[1], done = k * bs, want = std::min(bs, total - done);
		if (offset > srclen || length > srclen - offset)
			return k;
		if (table[2] == 0)
		{
			if (length < want)
				return k;
			std::memcpy(dst + done, src + offset, want);
		}
		else if ((table[2] == 1 ? wasm_inflate_raw(src + offset, length, dst + done, want) : lz4_unpack(src + offset, length, dst + done, want)) != int(want))
			return k;
	}
	return count;
}

// Packs count blocks of 2,048 bytes one after the other into dst, which has room for them as they are.
// format: 0 = ZSO (LZ4), 1 = CSO v1 (deflate), 2 = CSO v2 (the smaller of both). level: LZ4's or libdeflate's.
// align: blocks start at multiples of it, a power of 2: zeros fill the gaps.
// lens: each block's size with those; flags: the top bit of its index entry (CSO v1 and ZSO: stored as it is, CSO v2: LZ4).
// Every packed block is unpacked again and compared. Returns the size of it all, or -1 if one came out wrong.
// spoil: a test, which changes the first packed block as a faulty browser engine would.
extern "C" EMSCRIPTEN_KEEPALIVE int wasm_ciso_pack(uint32_t format, const uint8_t *src, uint32_t count, int level, uint32_t align, uint8_t *dst, uint16_t *lens, uint8_t *flags, int spoil)
{
	uint8_t other[BLOCK], back[BLOCK];
	uint8_t *out = dst;
	for (uint32_t k = 0; k < count; k++, src += BLOCK)
	{
		uint32_t const room = BLOCK - align;
		uint32_t size = format == 0 ? lz4_pack(src, level, out, room) : deflate_pack(src, level, out, room);
		bool lz4 = format == 0;
		if (format == 2)
		{
			// (LZ4 seldom wins by much, so a quick search has to do)
			uint32_t const with = lz4_pack(src, 2, other, size ? size - 1 : room);
			if (with)
			{
				std::memcpy(out, other, with);
				size = with;
				lz4 = true;
			}
		}
		if (size)
		{
			if (spoil)
			{
				out[size / 2] ^= 0x10;
				spoil = 0;
			}
			int const got = lz4 ? LZ4_decompress_safe(reinterpret_cast<const char *>(out), reinterpret_cast<char *>(back), int(size), BLOCK) : wasm_inflate_raw(out, size, back, BLOCK);
			if (got != int(BLOCK) || std::memcmp(back, src, BLOCK))
				return -1;
			while (size % align)
				out[size++] = 0;
			flags[k] = format == 2 && lz4;
		}
		else
		{
			std::memcpy(out, src, BLOCK);
			size = BLOCK;
			flags[k] = format != 2;
		}
		lens[k] = uint16_t(size);
		out += size;
	}
	return int(out - dst);
}
