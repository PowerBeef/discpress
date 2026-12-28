// license:BSD-3-Clause
// copyright-holders:Aaron Giles
/***************************************************************************

    Codecs used by the CHD format

***************************************************************************/

#include "chdcodec.h"

#include "avhuff.h"
#include "cdrom.h"
#include "chd.h"
#include "flac.h"
#include "hashing.h"
#include "multibyte.h"

#include "lzma/C/LzmaDec.h"
#include "lzma/C/LzmaEnc.h"

#include <zlib.h>
#include <zstd.h>
#include <libdeflate.h>

#include <algorithm> // Discpress
#include <cstddef>
#include <cstring>
#include <new>
#include <type_traits>

#ifdef DISCPRESS_CODEC_PROFILE
#include <atomic>
#include <chrono>
#include <cstdio>
#endif


namespace {

//**************************************************************************
//  GLOBAL VARIABLES
//**************************************************************************

constexpr uint8_t f_cd_sync_header[12] = { 0x00,0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff,0x00 };



//**************************************************************************
//  TYPE DEFINITIONS
//**************************************************************************

// Discpress: the zlib and LZMA allocators keep each block's size in front of it; 0.289 kept it in 4 bytes, so every
// block (zlib's and LZMA's state structures among them) was only 4-byte aligned, which C leaves undefined (UBSan
// flags each access). A header as large as the strictest alignment keeps blocks aligned as new[] returns them.
constexpr size_t ALLOC_HEADER = alignof(std::max_align_t);

// ======================> chd_zlib_allocator

// allocation helper class for zlib
class chd_zlib_allocator
{
public:
	// construction/destruction
	chd_zlib_allocator();
	~chd_zlib_allocator();

	// installation
	void install(z_stream &stream);

private:
	// internal helpers
	static voidpf fast_alloc(voidpf opaque, uInt items, uInt size);
	static void fast_free(voidpf opaque, voidpf address);

	static constexpr int MAX_ZLIB_ALLOCS = 64;

	uint8_t *                 m_allocptr[MAX_ZLIB_ALLOCS]; // Discpress: matches new uint8_t[] / delete[]
};


// ======================> chd_zlib_compressor

// ZLIB compressor
class chd_zlib_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_zlib_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_zlib_compressor();

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

private:
	// internal state
	z_stream                m_deflater;
	chd_zlib_allocator      m_allocator;
	libdeflate_compressor * m_libdeflate = nullptr; // Discpress: libdeflate instead (chd_file::libdeflate)
};


// ======================> chd_zlib_decompressor

// ZLIB decompressor
class chd_zlib_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_zlib_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_zlib_decompressor();

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	z_stream                m_inflater;
	chd_zlib_allocator      m_allocator;
	libdeflate_decompressor *m_fast = nullptr; // Discpress: tried before zlib (without it, zlib does everything)
};


// ======================> chd_zstd_compressor

// Zstandard compressor
class chd_zstd_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_zstd_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_zstd_compressor();

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

private:
	// internal state
	ZSTD_CStream *          m_stream;
};


// ======================> chd_zstd_decompressor

// Zstandard decompressor
class chd_zstd_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_zstd_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_zstd_decompressor();

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	ZSTD_DStream *          m_stream;
};


// ======================> chd_lzma_allocator

// allocation helper clas for zlib
class chd_lzma_allocator : public ISzAlloc
{
public:
	// construction/destruction
	chd_lzma_allocator();
	~chd_lzma_allocator();

private:
	// internal helpers
	static void *fast_alloc(ISzAllocPtr p, size_t size);
	static void fast_free(ISzAllocPtr p, void *address);

	static constexpr int MAX_LZMA_ALLOCS = 64;
	uint8_t *m_allocptr[MAX_LZMA_ALLOCS]; // Discpress: matches new uint8_t[] / delete[]
};


// ======================> chd_lzma_compressor

// LZMA compressor
class chd_lzma_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_lzma_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_lzma_compressor();

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

	// helpers
	static void configure_properties(CLzmaEncProps &props, uint32_t hunkbytes, bool ultra = false);

private:
	// internal state
	CLzmaEncProps           m_props;
	chd_lzma_allocator      m_allocator;
	CLzmaEncHandle          m_encoder = nullptr; // Discpress: persisted across hunks (epoch hash reuse)
};


// ======================> chd_lzma_decompressor

// LZMA decompressor
class chd_lzma_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_lzma_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_lzma_decompressor();

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	CLzmaDec                m_decoder;
	chd_lzma_allocator      m_allocator;
};


// ======================> chd_huffman_compressor

// Huffman compressor
class chd_huffman_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_huffman_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

private:
	// internal state
	huffman_8bit_encoder    m_encoder;
};


// ======================> chd_huffman_decompressor

// Huffman decompressor
class chd_huffman_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_huffman_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	huffman_8bit_decoder    m_decoder;
};


// ======================> chd_flac_compressor

// FLAC compressor
class chd_flac_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_flac_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

	// static helpers
	static uint32_t blocksize(uint32_t bytes);

private:
	// internal state
	bool            m_big_endian;
	flac_encoder    m_encoder;
	std::vector<uint8_t> m_buffer_be;   // Discpress: the big-endian encoding, kept for when it wins
};


// ======================> chd_flac_decompressor

// FLAC decompressor
class chd_flac_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_flac_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	bool            m_big_endian;
	flac_decoder    m_decoder;
};


// ======================> chd_cd_flac_compressor

// CD/FLAC compressor
class chd_cd_flac_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_cd_flac_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_cd_flac_compressor();

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

	// static helpers
	static uint32_t blocksize(uint32_t bytes);

private:
	// internal state
	bool                m_swap_endian;
	flac_encoder        m_encoder;
	z_stream            m_deflater;
	chd_zlib_allocator  m_allocator;
	libdeflate_compressor *m_libdeflate = nullptr; // Discpress: libdeflate subcode when chd.libdeflate()
	std::vector<uint8_t>      m_buffer;
};


// ======================> chd_cd_flac_decompressor

// FLAC decompressor
class chd_cd_flac_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_cd_flac_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);
	~chd_cd_flac_decompressor();

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;

private:
	// internal state
	bool                m_swap_endian;
	flac_decoder        m_decoder;
	z_stream            m_inflater;
	chd_zlib_allocator  m_allocator;
	std::vector<uint8_t>      m_buffer;
};


// ======================> chd_cd_compressor

template <class BaseCompressor, class SubcodeCompressor>
class chd_cd_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_cd_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
		: chd_compressor(chd, hunkbytes, lossy)
		, m_base_compressor(chd, (hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SECTOR_DATA, lossy)
		, m_subcode_compressor(chd, (hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SUBCODE_DATA, lossy)
		, m_buffer(hunkbytes + (hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SUBCODE_DATA)
	{
		// make sure the CHD's hunk size is an even multiple of the frame size
		if (hunkbytes % cdrom_file::FRAME_SIZE != 0)
			throw std::error_condition(chd_file::error::CODEC_ERROR);
	}

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override
	{
		cd_prep_cache prep;
		return compress_prepared(prep, src, srclen, dest);
	}

	virtual uint32_t compress_prepared(cd_prep_cache &prep, const uint8_t *src, uint32_t srclen, uint8_t *dest) override
	{
		// determine header bytes
		uint32_t frames = srclen / cdrom_file::FRAME_SIZE;
		uint32_t complen_bytes = (srclen < 65536) ? 2 : 3;
		uint32_t ecc_bytes = (frames + 7) / 8;
		uint32_t header_bytes = ecc_bytes + complen_bytes;

		// Discpress: deinterleave frames & run ECC verify/clear once per hunk across cdlz/cdzl/cdzs
		if (!prep.prepared)
		{
			prep.ecc_mask.assign(ecc_bytes, 0);
			prep.base_data.resize(size_t(frames) * cdrom_file::MAX_SECTOR_DATA);
			prep.subcode_data.resize(size_t(frames) * cdrom_file::MAX_SUBCODE_DATA);
			for (uint32_t framenum = 0; framenum < frames; framenum++)
			{
				uint8_t *sector = &prep.base_data[framenum * cdrom_file::MAX_SECTOR_DATA];
				memcpy(sector, &src[framenum * cdrom_file::FRAME_SIZE], cdrom_file::MAX_SECTOR_DATA);
				memcpy(&prep.subcode_data[framenum * cdrom_file::MAX_SUBCODE_DATA], &src[framenum * cdrom_file::FRAME_SIZE + cdrom_file::MAX_SECTOR_DATA], cdrom_file::MAX_SUBCODE_DATA);

				// clear out ECC data if we can
				if (memcmp(sector, f_cd_sync_header, sizeof(f_cd_sync_header)) == 0 && cdrom_file::ecc_verify(sector))
				{
					prep.ecc_mask[framenum / 8] |= 1 << (framenum % 8);
					memset(sector, 0, sizeof(f_cd_sync_header));
					cdrom_file::ecc_clear(sector);
				}
			}
			prep.subcode_zlib_tried = false;
			prep.subcode_zlib_len = 0;
			prep.prepared = true;
		}

		// write ECC header and zero length slot
		memcpy(dest, prep.ecc_mask.data(), ecc_bytes);
		memset(dest + ecc_bytes, 0, complen_bytes);

		// encode the base portion (Discpress: it may give up once header + base reach the limit)
		m_base_compressor.set_limit((m_limit > header_bytes) ? (m_limit - header_bytes) : 1);
		uint32_t complen = m_base_compressor.compress(prep.base_data.data(), frames * cdrom_file::MAX_SECTOR_DATA, &dest[header_bytes]);
		if (complen >= srclen)
			return UINT32_MAX;

		// write compressed length
		if (complen_bytes > 2)
			put_u24be(&dest[ecc_bytes], complen);
		else
			put_u16be(&dest[ecc_bytes], complen);

		// encode the subcode (Discpress: into what is left of the hunk-sized buffer; 0.289 let it write
		// up to frames * 96 bytes past it. A result that doesn't fit reaches the limit, so it never wins)
		uint32_t const limit = std::min(m_limit, hunkbytes());
		if (header_bytes + complen >= limit)
			return UINT32_MAX;
		uint32_t const sub_limit = limit - header_bytes - complen;
		uint32_t const sub_srclen = frames * cdrom_file::MAX_SUBCODE_DATA;
		if constexpr (std::is_same_v<SubcodeCompressor, chd_zlib_compressor>)
		{
			if (!prep.subcode_zlib_tried)
			{
				prep.subcode_zlib_tried = true;
				prep.subcode_zlib.resize(sub_srclen);
				m_subcode_compressor.set_limit(sub_srclen);
				prep.subcode_zlib_len = m_subcode_compressor.compress(prep.subcode_data.data(), sub_srclen, prep.subcode_zlib.data());
			}
			if (prep.subcode_zlib_len >= sub_limit)
				return UINT32_MAX;
			memcpy(&dest[header_bytes + complen], prep.subcode_zlib.data(), prep.subcode_zlib_len);
			return header_bytes + complen + prep.subcode_zlib_len;
		}
		else
		{
			m_subcode_compressor.set_limit(sub_limit);
			uint32_t const sub = m_subcode_compressor.compress(prep.subcode_data.data(), sub_srclen, &dest[header_bytes + complen]);
			return sub >= sub_limit ? UINT32_MAX : header_bytes + complen + sub;
		}
	}

private:
	// internal state
	BaseCompressor     m_base_compressor;
	SubcodeCompressor  m_subcode_compressor;
	std::vector<uint8_t>      m_buffer;
};


// ======================> chd_cd_decompressor

template <class BaseDecompressor, class SubcodeDecompressor>
class chd_cd_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_cd_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
		: chd_decompressor(chd, hunkbytes, lossy)
		, m_base_decompressor(chd, (hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SECTOR_DATA, lossy)
		, m_subcode_decompressor(chd, (hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SUBCODE_DATA, lossy)
		, m_buffer(hunkbytes)
	{
		// make sure the CHD's hunk size is an even multiple of the frame size
		if (hunkbytes % cdrom_file::FRAME_SIZE != 0)
			throw std::error_condition(chd_file::error::CODEC_ERROR);
	}

	// core functionality
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override
	{
		// determine header bytes
		if (destlen != hunkbytes())
			throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
		uint32_t frames = destlen / cdrom_file::FRAME_SIZE;
		uint32_t complen_bytes = (destlen < 65536) ? 2 : 3;
		uint32_t ecc_bytes = (frames + 7) / 8;
		uint32_t header_bytes = ecc_bytes + complen_bytes;
		if (complen < header_bytes) // Discpress: don't over-read or underflow on damaged hunks
			throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

		// extract compressed length of base
		uint32_t complen_base = (complen_bytes > 2) ? get_u24be(&src[ecc_bytes]) : get_u16be(&src[ecc_bytes]);
		if (complen_base > complen - header_bytes)
			throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

		// reset and decode
		m_base_decompressor.decompress(&src[header_bytes], complen_base, &m_buffer[0], frames * cdrom_file::MAX_SECTOR_DATA);
		m_subcode_decompressor.decompress(&src[header_bytes + complen_base], complen - complen_base - header_bytes, &m_buffer[frames * cdrom_file::MAX_SECTOR_DATA], frames * cdrom_file::MAX_SUBCODE_DATA);

		// reassemble the data
		for (uint32_t framenum = 0; framenum < frames; framenum++)
		{
			memcpy(&dest[framenum * cdrom_file::FRAME_SIZE], &m_buffer[framenum * cdrom_file::MAX_SECTOR_DATA], cdrom_file::MAX_SECTOR_DATA);
			memcpy(&dest[framenum * cdrom_file::FRAME_SIZE + cdrom_file::MAX_SECTOR_DATA], &m_buffer[frames * cdrom_file::MAX_SECTOR_DATA + framenum * cdrom_file::MAX_SUBCODE_DATA], cdrom_file::MAX_SUBCODE_DATA);

			// reconstitute the ECC data and sync header
			uint8_t *sector = &dest[framenum * cdrom_file::FRAME_SIZE];
			if ((src[framenum / 8] & (1 << (framenum % 8))) != 0)
			{
				memcpy(sector, f_cd_sync_header, sizeof(f_cd_sync_header));
				cdrom_file::ecc_generate(sector);
			}
		}
	}

private:
	// internal state
	BaseDecompressor   m_base_decompressor;
	SubcodeDecompressor m_subcode_decompressor;
	std::vector<uint8_t>      m_buffer;
};


// ======================> chd_avhuff_compressor

// A/V compressor
class chd_avhuff_compressor : public chd_compressor
{
public:
	// construction/destruction
	chd_avhuff_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual uint32_t compress(const uint8_t *src, uint32_t srclen, uint8_t *dest) override;

private:
	// internal helpers
	void postinit();

	// internal state
	avhuff_encoder              m_encoder;
	bool                        m_postinit;
};


// ======================> chd_avhuff_decompressor

// A/V decompressor
class chd_avhuff_decompressor : public chd_decompressor
{
public:
	// construction/destruction
	chd_avhuff_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy);

	// core functionality
	virtual void process(const uint8_t *src, uint32_t complen) override;
	virtual void decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen) override;
	virtual void configure(int param, void *config) override;

private:
	// internal state
	avhuff_decoder              m_decoder;
};



//**************************************************************************
//  CODEC LIST
//**************************************************************************

// an entry in the list
struct codec_entry
{
	chd_codec_type         m_type;
	bool                   m_lossy;
	const char *           m_name;
	chd_compressor::ptr    (*m_construct_compressor)(chd_file &, uint32_t, bool);
	chd_decompressor::ptr  (*m_construct_decompressor)(chd_file &, uint32_t, bool);

	template <class CompressorClass>
	static chd_compressor::ptr construct_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	{
		return std::make_unique<CompressorClass>(chd, hunkbytes, lossy);
	}

	template <class DecompressorClass>
	static chd_decompressor::ptr construct_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	{
		return std::make_unique<DecompressorClass>(chd, hunkbytes, lossy);
	}
};


// static list of available known codecs
const codec_entry f_codec_list[] =
{
	// general codecs
	{ CHD_CODEC_ZLIB,       false,  "Deflate",              &codec_entry::construct_compressor<chd_zlib_compressor>,     &codec_entry::construct_decompressor<chd_zlib_decompressor> },
	{ CHD_CODEC_ZSTD,       false,  "Zstandard",            &codec_entry::construct_compressor<chd_zstd_compressor>,     &codec_entry::construct_decompressor<chd_zstd_decompressor> },
	{ CHD_CODEC_LZMA,       false,  "LZMA",                 &codec_entry::construct_compressor<chd_lzma_compressor>,     &codec_entry::construct_decompressor<chd_lzma_decompressor> },
	{ CHD_CODEC_HUFFMAN,    false,  "Huffman",              &codec_entry::construct_compressor<chd_huffman_compressor>,  &codec_entry::construct_decompressor<chd_huffman_decompressor> },
	{ CHD_CODEC_FLAC,       false,  "FLAC",                 &codec_entry::construct_compressor<chd_flac_compressor>,     &codec_entry::construct_decompressor<chd_flac_decompressor> },

	// general codecs with CD frontend
	{ CHD_CODEC_CD_ZLIB,    false,  "CD Deflate",           &codec_entry::construct_compressor<chd_cd_compressor<chd_zlib_compressor, chd_zlib_compressor> >,        &codec_entry::construct_decompressor<chd_cd_decompressor<chd_zlib_decompressor, chd_zlib_decompressor> > },
	{ CHD_CODEC_CD_ZSTD,    false,  "CD Zstandard",         &codec_entry::construct_compressor<chd_cd_compressor<chd_zstd_compressor, chd_zstd_compressor> >,        &codec_entry::construct_decompressor<chd_cd_decompressor<chd_zstd_decompressor, chd_zstd_decompressor> > },
	{ CHD_CODEC_CD_LZMA,    false,  "CD LZMA",              &codec_entry::construct_compressor<chd_cd_compressor<chd_lzma_compressor, chd_zlib_compressor> >,        &codec_entry::construct_decompressor<chd_cd_decompressor<chd_lzma_decompressor, chd_zlib_decompressor> > },
	{ CHD_CODEC_CD_FLAC,    false,  "CD FLAC",              &codec_entry::construct_compressor<chd_cd_flac_compressor>,                                              &codec_entry::construct_decompressor<chd_cd_flac_decompressor> },

	// A/V codecs
	{ CHD_CODEC_AVHUFF,     false,  "A/V Huffman",          &codec_entry::construct_compressor<chd_avhuff_compressor>,   &codec_entry::construct_decompressor<chd_avhuff_decompressor> },
};


//-------------------------------------------------
//  find_in_list - create a new compressor
//  instance of the given type
//-------------------------------------------------

const codec_entry *find_in_list(chd_codec_type type) noexcept
{
	// find in the list and construct the class
	for (auto & elem : f_codec_list)
		if (elem.m_type == type)
			return &elem;
	return nullptr;
}

} // anonymous namespace



//**************************************************************************
//  CHD CODEC
//**************************************************************************

//-------------------------------------------------
//  chd_codec - constructor
//-------------------------------------------------

chd_codec::chd_codec(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: m_chd(chd)
	, m_hunkbytes(hunkbytes)
	, m_lossy(lossy)
{
}


//-------------------------------------------------
//  ~chd_codec - destructor
//-------------------------------------------------

chd_codec::~chd_codec()
{
}


//-------------------------------------------------
//  configure - configuration
//-------------------------------------------------

void chd_codec::configure(int param, void *config)
{
	// if not overridden, it is always a failure
	throw std::error_condition(std::errc::invalid_argument);
}



//**************************************************************************
//  CHD COMPRESSOR
//**************************************************************************

chd_compressor::chd_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_codec(chd, hunkbytes, lossy)
{
}



//**************************************************************************
//  CHD DECOMPRESSOR
//**************************************************************************

chd_decompressor::chd_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_codec(chd, hunkbytes, lossy)
{
}

void chd_decompressor::process(const uint8_t *src, uint32_t complen)
{
	throw std::error_condition(chd_file::error::UNSUPPORTED_FORMAT);
}



//**************************************************************************
//  CHD CODEC LIST
//**************************************************************************

//-------------------------------------------------
//  new_compressor - create a new compressor
//  instance of the given type
//-------------------------------------------------

chd_compressor::ptr chd_codec_list::new_compressor(chd_codec_type type, chd_file &chd)
{
	// find in the list and construct the class
	codec_entry const *const entry = find_in_list(type);
	return entry ? (*entry->m_construct_compressor)(chd, chd.hunk_bytes(), entry->m_lossy) : nullptr;
}


//-------------------------------------------------
//  new_compressor - create a new decompressor
//  instance of the given type
//-------------------------------------------------

chd_decompressor::ptr chd_codec_list::new_decompressor(chd_codec_type type, chd_file &chd)
{
	// find in the list and construct the class
	const codec_entry *entry = find_in_list(type);
	return entry ? (*entry->m_construct_decompressor)(chd, chd.hunk_bytes(), entry->m_lossy) : nullptr;
}


//-------------------------------------------------
//  codec_exists - determine whether a codec type
//  corresponds to a supported codec
//-------------------------------------------------

bool chd_codec_list::codec_exists(chd_codec_type type) noexcept
{
	// find in the list and construct the class
	return bool(find_in_list(type));
}


//-------------------------------------------------
//  codec_name - return the name of the given
//  codec
//-------------------------------------------------

const char *chd_codec_list::codec_name(chd_codec_type type) noexcept
{
	// find in the list and construct the class
	const codec_entry *entry = find_in_list(type);
	return entry ? entry->m_name : nullptr;
}



//**************************************************************************
//  CODEC INSTANCE
//**************************************************************************

//-------------------------------------------------
//  chd_compressor_group - constructor
//-------------------------------------------------

chd_compressor_group::chd_compressor_group(chd_file &chd, uint32_t compressor_list[4])
	: m_hunkbytes(chd.hunk_bytes())
	, m_compress_test(m_hunkbytes)
#if CHDCODEC_VERIFY_COMPRESSION
	, m_decompressed(m_hunkbytes)
#endif
{
	// verify the compression types and initialize the codecs
	for (int codecnum = 0; codecnum < std::size(m_compressor); codecnum++)
	{
		m_codec_types[codecnum] = compressor_list[codecnum];
		if (compressor_list[codecnum] != CHD_CODEC_NONE)
		{
			m_compressor[codecnum] = chd_codec_list::new_compressor(compressor_list[codecnum], chd);
			if (!m_compressor[codecnum])
				throw std::error_condition(chd_file::error::UNKNOWN_COMPRESSION);
#if CHDCODEC_VERIFY_COMPRESSION
			m_decompressor[codecnum] = chd_codec_list::new_decompressor(compressor_list[codecnum], chd);
			if (!m_decompressor[codecnum])
				throw std::error_condition(chd_file::error::UNKNOWN_COMPRESSION);
#endif
		}
	}
}


//-------------------------------------------------
//  ~chd_compressor_group - destructor
//-------------------------------------------------

chd_compressor_group::~chd_compressor_group()
{
	// codecs and test buffer deleted automatically
}


//-------------------------------------------------
//  cd_data_is_noise - Discpress: do a CD hunk's
//  sectors hold bytes that all occur about as
//  often, as compressed data's do? A guess that
//  costs next to nothing (LZMA takes 1000 times
//  as long)
//-------------------------------------------------

static bool cd_data_is_noise(uint8_t const *src, uint32_t length) noexcept
{
	// every other byte of what all kinds of data sector keep user data in
	uint32_t counts[256] = { 0 }, n = 0;
	for (uint32_t frame = 0; frame + cdrom_file::FRAME_SIZE <= length; frame += cdrom_file::FRAME_SIZE)
		for (uint32_t i = 24; i < 2048; i += 2, n++)
			counts[src[frame + i]]++;
	// how often two of them are the same, against 1 in 256 for noise
	uint64_t pairs = 0;
	for (uint32_t const count : counts)
		pairs += uint64_t(count) * count;
	return n && (pairs - n) * 256 < uint64_t(n) * n * 3 / 2;
}


//-------------------------------------------------
//  bytes_are_related - Discpress: is a byte close
//  to the one 1, 2 or 4 before it more often than
//  in noise? Pictures and samples can be like that
//  and give deflate nothing to work with, but LZMA
//  makes use of it. cd: only the user data of
//  sectors counts
//-------------------------------------------------

static bool bytes_are_related(uint8_t const *src, uint32_t length, bool cd) noexcept
{
	uint32_t const unit = cd ? uint32_t(cdrom_file::FRAME_SIZE) : length, step = std::max<uint32_t>(1, length / 2048);
	uint32_t n = 0, near[3] = { 0 };
	for (uint32_t base = 0; base + unit <= length; base += unit)
		for (uint32_t i = cd ? 28 : 4; i < (cd ? 2048 : length); i += step, n++)
			for (int d = 0; d < 3; d++)
				near[d] += ((src[base + i] ^ src[base + i - (1 << d)]) >> 5) == 0;
	// 1 in 8 has the same top three bits in noise
	return std::max({ near[0], near[1], near[2] }) * 32 > n * 5;
}


//-------------------------------------------------
//  find_best_compressor - iterate over all codecs
//  to determine which one produces the best
//  compression for this hunk
//-------------------------------------------------

int8_t chd_compressor_group::find_best_compressor(const uint8_t *src, uint8_t *compressed, uint32_t &complen, uint32_t codecs, bool copy_stored)
{
	// determine best compression technique
	complen = m_hunkbytes;
	int8_t compression = -1;
	m_cd_prep.prepared = false;

	// Discpress: adaptive codec-plan flags (never set in Tier-R default where codecs == 0x0f)
	bool const adaptive_cdzl = (codecs & 0x10) != 0;
	bool const probe_pcm = (codecs & 0x20) != 0;
	uint32_t active_mask = codecs & 0x0fu;
	if (probe_pcm && m_hunkbytes >= 256)
	{
		// ~200ns stereo consecutive-pair PCM probe (LE & BE) for DVD/raw flac gating.
		// Samples 8 regions x 4 stereo pairs (64 16-bit samples) and requires zero-centered
		// signed variation (rejecting ASCII text, constant fills, and 8-bit monotonic gradients).
		uint32_t const stride = m_hunkbytes / 8;
		bool is_pcm = false;
		for (int be = 0; be < 2 && !is_pcm; be++)
		{
			uint64_t mag = 0, diff = 0;
			uint32_t pos = 0, neg = 0, nonzero = 0, same_b = 0;
			for (uint32_t r = 0; r < 8; r++)
			{
				uint32_t const base = (r * stride) & ~3u;
				auto rd16 = [&](uint32_t o) -> int32_t
				{
					uint16_t const u = be
						? uint16_t((uint16_t(src[o]) << 8) | uint16_t(src[o + 1]))
						: uint16_t(uint16_t(src[o]) | (uint16_t(src[o + 1]) << 8));
					return int32_t(int16_t(u));
				};
				int32_t prev_l = rd16(base);
				int32_t prev_r = rd16(base + 2);
				for (uint32_t k = 1; k <= 4; k++)
				{
					uint32_t const o = base + k * 4;
					if (src[o] == src[o + 1]) same_b++;
					if (src[o + 2] == src[o + 3]) same_b++;
					int32_t const s_l = rd16(o);
					int32_t const s_r = rd16(o + 2);
					int32_t const dl = s_l - prev_l;
					int32_t const dr = s_r - prev_r;
					mag += uint32_t(s_l < 0 ? -s_l : s_l) + uint32_t(s_r < 0 ? -s_r : s_r);
					diff += uint32_t(dl < 0 ? -dl : dl) + uint32_t(dr < 0 ? -dr : dr);
					if (dl != 0) nonzero++;
					if (dr != 0) nonzero++;
					if (s_l > 64) pos++; else if (s_l < -64) neg++;
					if (s_r > 64) pos++; else if (s_r < -64) neg++;
					prev_l = s_l;
					prev_r = s_r;
				}
			}
			if (mag > 64 * 128 && nonzero >= 32 && same_b < 16 && diff * 2 < mag && pos >= 8 && neg >= 8)
				is_pcm = true;
		}
		if (is_pcm)
		{
			for (int slot = 0; slot < 4; slot++)
				if (m_codec_types[slot] == CHD_CODEC_FLAC)
					active_mask |= (1u << slot);
		}
	}

	// Discpress: the codec that won the previous hunk goes first, and every other codec only
	// has to beat the best result so far, so it can give up as soon as it can't (set_limit).
	// Ties still go to the lower codec number, so the choice and the data are upstream's.
	// Only the codecs in active_mask are tried: all of them unless a codec plan says otherwise.
	int order[std::extent_v<decltype(m_compressor)>], count = 0;
	if (m_last_best >= 0)
		order[count++] = m_last_best;
	for (int codecnum = 0; codecnum < std::size(m_compressor); codecnum++)
		if (codecnum != m_last_best)
			order[count++] = codecnum;

#ifdef DISCPRESS_CODEC_PROFILE
	// Diagnostic native build only. Sample one attempt per 64 per slot.
	struct slot_stats
	{
		std::atomic<uint64_t> attempts{}, capacity{}, wins{}, errors{}, samples{}, nanos{};
		~slot_stats()
		{
			if (attempts)
				std::fprintf(stderr, "slot %d attempts %llu capacity %llu wins %llu exceptions %llu samples %llu ns %llu\n",
					slot, (unsigned long long)attempts.load(), (unsigned long long)capacity.load(),
					(unsigned long long)wins.load(), (unsigned long long)errors.load(),
					(unsigned long long)samples.load(), (unsigned long long)nanos.load());
		}
		int slot;
	};
	static slot_stats stats[4] = { { .slot = 0 }, { .slot = 1 }, { .slot = 2 }, { .slot = 3 } };
#endif
	auto try_slot = [&](int codecnum)
	{
		try
		{
			bool const precedes = (compression >= 0) && (codecnum < compression);
			m_compressor[codecnum]->set_limit(precedes ? complen + 1 : complen);

#ifdef DISCPRESS_CODEC_PROFILE
			auto &stat = stats[codecnum];
			bool const sample = (stat.attempts.fetch_add(1) % 64 == 0);
			auto const start = sample ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
#endif
			uint32_t compbytes = m_compressor[codecnum]->compress_prepared(m_cd_prep, src, m_hunkbytes, &m_compress_test[0]);
#ifdef DISCPRESS_CODEC_PROFILE
			if (sample)
			{
				stat.nanos += std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - start).count();
				stat.samples++;
			}
			if (compbytes == UINT32_MAX)
				stat.capacity++;
#endif
			if (compbytes == UINT32_MAX)
				return;
#if CHDCODEC_VERIFY_COMPRESSION
			try
			{
				memset(m_decompressed, 0, m_hunkbytes);
				m_decompressor[codecnum]->decompress(m_compress_test, compbytes, m_decompressed, m_hunkbytes);
			}
			catch (...)
			{
			}

			if (memcmp(src, m_decompressed, m_hunkbytes) != 0)
			{
				compbytes = m_compressor[codecnum]->compress(src, m_hunkbytes, m_compress_test);
				try
				{
					m_decompressor[codecnum]->decompress(m_compress_test, compbytes, m_decompressed, m_hunkbytes);
				}
				catch (...)
				{
					memset(m_decompressed, 0, m_hunkbytes);
				}
			}
printf("   codec%d=%d bytes            \n", codecnum, compbytes);
#endif
			if ((compbytes < complen) || ((compbytes == complen) && (compression >= 0) && (codecnum < compression)))
			{
				compression = codecnum;
				complen = compbytes;
				memcpy(compressed, &m_compress_test[0], compbytes);
			}
		}
		catch (std::error_condition const &err)
		{
#ifdef DISCPRESS_CODEC_PROFILE
			stats[codecnum].errors++;
#endif
			// AVHU uses compression errors to decline individual frames.
			if (m_codec_types[codecnum] != CHD_CODEC_AVHUFF || err != chd_file::error::COMPRESSION_ERROR)
				throw;
		}
	};

	// 98% of what there is to compress in a CD hunk: not the sync and ECC bytes that can be made again, nor
	// what sectors of 2,048 bytes are filled up with
	auto const cd_data_left = [this](uint8_t const *src)
	{
		uint32_t left = 0;
		static uint8_t const zeros[cdrom_file::MAX_SECTOR_DATA - 2048] = { 0 };
		for (uint32_t frame = 0; frame < m_hunkbytes / cdrom_file::FRAME_SIZE; frame++)
		{
			bool const ecc = (m_cd_prep.ecc_mask[frame / 8] >> (frame % 8)) & 1;
			bool const cooked = !ecc && !memcmp(src + frame * cdrom_file::FRAME_SIZE + 2048, zeros, sizeof(zeros));
			left += cdrom_file::MAX_SECTOR_DATA - (ecc ? 288 : cooked ? sizeof(zeros) : 0);
		}
		return left - left / 50;
	};
	auto const slot_of = [this](chd_codec_type type)
	{
		for (int slot = 0; slot < 4; slot++)
			if (m_compressor[slot] && m_codec_types[slot] == type)
				return slot;
		return -1;
	};

	// Discpress: with --codecplan, deflate says whether LZMA, which takes most of the time, can do anything
	// for a hunk of data. What deflate can't make 2% smaller is video, music or an archive that is compressed
	// already, and LZMA is left out. Deflate goes first, without a limit, so the choice depends on the hunk alone.
	bool cdzl_tried = false;
	if ((codecs & 0x40) != 0)
	{
		int const deflate = slot_of(CHD_CODEC_ZLIB), lzma = slot_of(CHD_CODEC_LZMA);
		if (deflate >= 0 && lzma >= 0 && ((active_mask >> deflate) & 1))
		{
			try_slot(deflate);
			active_mask &= ~(1u << deflate);
			if (complen >= m_hunkbytes - m_hunkbytes / 50 && !bytes_are_related(src, m_hunkbytes, false))
				active_mask &= ~(1u << lzma);
		}
	}
	// (a CD's data hunks don't try deflate otherwise, so only those whose bytes look like noise do)
	else if (adaptive_cdzl && cd_data_is_noise(src, m_hunkbytes))
	{
		int const deflate = slot_of(CHD_CODEC_CD_ZLIB), lzma = slot_of(CHD_CODEC_CD_LZMA);
		if (deflate >= 0 && lzma >= 0)
		{
			try_slot(deflate);
			cdzl_tried = true;
			if (complen >= cd_data_left(src) && !bytes_are_related(src, m_hunkbytes, true))
				active_mask &= ~(1u << lzma);
		}
	}

	for (int const codecnum : order)
		if (m_compressor[codecnum] && ((active_mask >> codecnum) & 1))
			try_slot(codecnum);

	// Discpress: in --codecplan CD data mode, if cdlz output exceeded 75% (high-entropy hunk),
	// try cdzl as fallback using the already-prepared ECC/subcode cache
	if (adaptive_cdzl && !cdzl_tried && complen > (m_hunkbytes * 3) / 4)
	{
		int const slot = slot_of(CHD_CODEC_CD_ZLIB);
		if (slot >= 0 && !((active_mask >> slot) & 1))
			try_slot(slot);
	}

#ifdef DISCPRESS_CODEC_PROFILE
	if (compression >= 0)
		stats[compression].wins++;
#endif
	// if the best is none, copy it over
	if (compression == -1 && copy_stored)
		memcpy(compressed, src, m_hunkbytes);
	m_last_best = compression;
	return compression;
}



//**************************************************************************
//  ZLIB ALLOCATOR HELPER
//**************************************************************************

//-------------------------------------------------
//  chd_zlib_allocator - constructor
//-------------------------------------------------

chd_zlib_allocator::chd_zlib_allocator()
{
	// reset pointer list
	memset(m_allocptr, 0, sizeof(m_allocptr));
}


//-------------------------------------------------
//  ~chd_zlib_allocator - destructor
//-------------------------------------------------

chd_zlib_allocator::~chd_zlib_allocator()
{
	// free our memory
	for (auto & elem : m_allocptr)
		delete[] elem;
}


//-------------------------------------------------
//  install - configure the allocators for a
//  stream
//-------------------------------------------------

void chd_zlib_allocator::install(z_stream &stream)
{
	stream.zalloc = &chd_zlib_allocator::fast_alloc;
	stream.zfree = &chd_zlib_allocator::fast_free;
	stream.opaque = this;
}


//-------------------------------------------------
//  zlib_fast_alloc - fast malloc for ZLIB, which
//  allocates and frees memory frequently
//-------------------------------------------------

voidpf chd_zlib_allocator::fast_alloc(voidpf opaque, uInt items, uInt size)
{
	auto *codec = reinterpret_cast<chd_zlib_allocator *>(opaque);

	// compute the size, rounding to the nearest 1k
	size = (size * items + 0x3ff) & ~0x3ff;

	// reuse a hunk if we can
	for (int scan = 0; scan < MAX_ZLIB_ALLOCS; scan++)
	{
		uint8_t *raw = codec->m_allocptr[scan];
		if (raw != nullptr)
		{
			auto *ptr = reinterpret_cast<uint32_t *>(raw);
			if (size == *ptr)
			{
				// set the low bit of the size so we don't match next time
				*ptr |= 1;
				return raw + ALLOC_HEADER; // Discpress: aligned (0.289: ptr + 1)
			}
		}
	}

	// alloc a new one and put it into the list
	auto *raw = new uint8_t[size + ALLOC_HEADER];
	auto *ptr = reinterpret_cast<uint32_t *>(raw);
	for (int scan = 0; scan < MAX_ZLIB_ALLOCS; scan++)
		if (codec->m_allocptr[scan] == nullptr)
		{
			codec->m_allocptr[scan] = raw;
			break;
		}

	// set the low bit of the size so we don't match next time
	*ptr = size | 1;
	return raw + ALLOC_HEADER;
}


//-------------------------------------------------
//  zlib_fast_free - fast free for ZLIB, which
//  allocates and frees memory frequently
//-------------------------------------------------

void chd_zlib_allocator::fast_free(voidpf opaque, voidpf address)
{
	auto *codec = reinterpret_cast<chd_zlib_allocator *>(opaque);

	// find the hunk
	uint8_t *raw = reinterpret_cast<uint8_t *>(address) - ALLOC_HEADER;
	for (int scan = 0; scan < MAX_ZLIB_ALLOCS; scan++)
		if (raw == codec->m_allocptr[scan])
		{
			// clear the low bit of the size to allow matches
			*reinterpret_cast<uint32_t *>(raw) &= ~1;
			return;
		}
}



//**************************************************************************
//  ZLIB COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_zlib_compressor - constructor
//-------------------------------------------------

chd_zlib_compressor::chd_zlib_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
{
	// Discpress: libdeflate at level 6 (or 12 with --ultra), if asked for; skip allocating an unused zlib stream
	// (level 9 takes twice as long, for 0.3% smaller hunks)
	if (chd.libdeflate())
	{
		m_libdeflate = libdeflate_alloc_compressor(chd.ultra() ? 12 : 6);
		if (!m_libdeflate)
			throw std::bad_alloc();
		return;
	}

	// initialize the deflater
	m_deflater.next_in = (Bytef *)this; // bogus, but that's ok
	m_deflater.avail_in = 0;
	m_allocator.install(m_deflater);
	int zerr = deflateInit2(&m_deflater, Z_BEST_COMPRESSION, Z_DEFLATED, -MAX_WBITS, 8, Z_DEFAULT_STRATEGY);

	// convert errors
	if (zerr == Z_MEM_ERROR)
		throw std::bad_alloc();
	else if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::CODEC_ERROR);
}


//-------------------------------------------------
//  ~chd_zlib_compressor - destructor
//-------------------------------------------------

chd_zlib_compressor::~chd_zlib_compressor()
{
	if (m_libdeflate)
		libdeflate_free_compressor(m_libdeflate);
	else
		deflateEnd(&m_deflater);
}


//-------------------------------------------------
//  compress - compress data using the ZLIB codec
//-------------------------------------------------

uint32_t chd_zlib_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// Discpress: libdeflate returns 0 when the result doesn't fit, which here means it must be
	// smaller than the hunk and the limit, as with zlib below
	if (m_libdeflate)
	{
		uint32_t const destlen = std::min(srclen, m_limit);
		size_t const complen = (destlen > 1) ? libdeflate_deflate_compress(m_libdeflate, src, srclen, dest, destlen - 1) : 0;
		if (!complen)
			return UINT32_MAX;
		return uint32_t(complen);
	}

	// reset the compressor
	m_deflater.next_in = const_cast<Bytef *>(src);
	m_deflater.avail_in = srclen;
	m_deflater.total_in = 0;
	uint32_t const destlen = std::min(srclen, m_limit); // Discpress: stop at the limit
	m_deflater.next_out = dest;
	m_deflater.avail_out = destlen;
	m_deflater.total_out = 0;
	int zerr = deflateReset(&m_deflater);
	if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);

	// do it
	zerr = deflate(&m_deflater, Z_FINISH);

	// Full output buffers are expected for incompressible input.
	if (zerr == Z_OK || zerr == Z_BUF_ERROR || (zerr == Z_STREAM_END && m_deflater.total_out >= destlen))
		return UINT32_MAX;
	if (zerr != Z_STREAM_END)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);

	// otherwise, return the length
	return m_deflater.total_out;
}



//**************************************************************************
//  ZLIB DECOMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_zlib_decompressor - constructor
//-------------------------------------------------

chd_zlib_decompressor::chd_zlib_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
{
	// init the inflater
	m_inflater.next_in = (Bytef *)this; // bogus, but that's ok
	m_inflater.avail_in = 0;
	m_allocator.install(m_inflater);
	int zerr = inflateInit2(&m_inflater, -MAX_WBITS);

	// convert errors
	if (zerr == Z_MEM_ERROR)
		throw std::bad_alloc();
	else if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::CODEC_ERROR);
	m_fast = libdeflate_alloc_decompressor();
}


//-------------------------------------------------
//  ~chd_zlib_decompressor - destructor
//-------------------------------------------------

chd_zlib_decompressor::~chd_zlib_decompressor()
{
	libdeflate_free_decompressor(m_fast);
	inflateEnd(&m_inflater);
}


//-------------------------------------------------
//  decompress - decompress data using the ZLIB
//  codec
//-------------------------------------------------

void chd_zlib_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	// Discpress: libdeflate first. It takes only what zlib takes too (engine/libdeflate/README.md); zlib decides
	// about what it refuses, so that errors stay the same
	size_t used = 0, written = 0;
	if (m_fast && (libdeflate_deflate_decompress_ex(m_fast, src, complen, dest, destlen, &used, &written) == LIBDEFLATE_SUCCESS) && (written == destlen))
		return;

	// reset the decompressor
	m_inflater.next_in = const_cast<Bytef *>(src);
	m_inflater.avail_in = complen;
	m_inflater.total_in = 0;
	m_inflater.next_out = dest;
	m_inflater.avail_out = destlen;
	m_inflater.total_out = 0;
	int zerr = inflateReset(&m_inflater);
	if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// do it
	zerr = inflate(&m_inflater, Z_FINISH);
	if (zerr != Z_STREAM_END)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	if (m_inflater.total_out != destlen)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
}



//**************************************************************************
//  ZSTANDARD COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_zstd_compressor - constructor
//-------------------------------------------------

chd_zstd_compressor::chd_zstd_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
	, m_stream(nullptr)
{
	// initialize the stream
	m_stream = ZSTD_createCStream();

	// convert errors
	if (!m_stream)
		throw std::bad_alloc();
}


//-------------------------------------------------
//  ~chd_zstd_compressor - destructor
//-------------------------------------------------

chd_zstd_compressor::~chd_zstd_compressor()
{
	ZSTD_freeCStream(m_stream);
}


//-------------------------------------------------
//  compress - compress data using the Zstandard
//  codec
//-------------------------------------------------

uint32_t chd_zstd_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// reset the compressor (Discpress: chd().zstd_level() defaults to 22 = ZSTD_maxCLevel())
	auto result = ZSTD_initCStream(m_stream, chd().zstd_level());
	if (ZSTD_isError(result))
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);

	// do it
	ZSTD_inBuffer input{ src, srclen, 0 };
	ZSTD_outBuffer output = { dest, std::min(srclen, m_limit), 0 }; // Discpress: stop at the limit
	while (output.pos < output.size)
	{
		result = ZSTD_compressStream2(m_stream, &output, &input, ZSTD_e_end);
		if (ZSTD_isError(result))
			throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
		else if (!result)
			break;
	}

	// Full output buffers are expected for incompressible input.
	if (output.pos == output.size)
		return UINT32_MAX;

	// otherwise, return the length
	return output.pos;
}



//**************************************************************************
//  ZSTANDARD DECOMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_zstd_compressor - constructor
//-------------------------------------------------

chd_zstd_decompressor::chd_zstd_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
	, m_stream(nullptr)
{
	// initialize the stream
	m_stream = ZSTD_createDStream();

	// convert errors
	if (!m_stream)
		throw std::bad_alloc();
}


//-------------------------------------------------
//  ~chd_zstd_decompressor - destructor
//-------------------------------------------------

chd_zstd_decompressor::~chd_zstd_decompressor()
{
	ZSTD_freeDStream(m_stream);
}


//-------------------------------------------------
//  decompress - decompress data using the
//  Zstandard codec
//-------------------------------------------------

void chd_zstd_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	// reset the decompressor
	auto result = ZSTD_initDStream(m_stream);
	if (ZSTD_isError(result))
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// do it
	ZSTD_inBuffer input{ src, complen, 0 };
	ZSTD_outBuffer output = { dest, destlen, 0 };
	while ((input.pos < input.size) && (output.pos < output.size))
	{
		result = ZSTD_decompressStream(m_stream, &output, &input);
		if (ZSTD_isError(result))
			throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	}

	// ensure the expected amount of output was generated
	if (output.pos != output.size)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
}



//**************************************************************************
//  LZMA ALLOCATOR HELPER
//**************************************************************************

//-------------------------------------------------
//  chd_lzma_allocator - constructor
//-------------------------------------------------

chd_lzma_allocator::chd_lzma_allocator()
{
	// reset pointer list
	memset(m_allocptr, 0, sizeof(m_allocptr));

	// set our pointers
	Alloc = &chd_lzma_allocator::fast_alloc;
	Free = &chd_lzma_allocator::fast_free;
}


//-------------------------------------------------
//  ~chd_lzma_allocator - constructor
//-------------------------------------------------

chd_lzma_allocator::~chd_lzma_allocator()
{
	// free our memory
	for (auto & elem : m_allocptr)
		delete[] elem;
}


//-------------------------------------------------
//  lzma_fast_alloc - fast malloc for lzma, which
//  allocates and frees memory frequently
//-------------------------------------------------

void *chd_lzma_allocator::fast_alloc(ISzAllocPtr p, size_t size)
{
	auto *const codec = static_cast<chd_lzma_allocator *>(const_cast<ISzAlloc *>(p));

	// compute the size, rounding to the nearest 1k
	size = (size + 0x3ff) & ~0x3ff;

	// reuse a hunk if we can
	for (int scan = 0; scan < MAX_LZMA_ALLOCS; scan++)
	{
		uint8_t *raw = codec->m_allocptr[scan];
		if (raw != nullptr)
		{
			auto *ptr = reinterpret_cast<uint32_t *>(raw);
			if (size == *ptr)
			{
				// set the low bit of the size so we don't match next time
				*ptr |= 1;
				return raw + ALLOC_HEADER; // Discpress: aligned (0.289: ptr + 1)
			}
		}
	}

	// alloc a new one and put it into the list
	auto *raw = new uint8_t[size + ALLOC_HEADER];
	auto *ptr = reinterpret_cast<uint32_t *>(raw);
	for (int scan = 0; scan < MAX_LZMA_ALLOCS; scan++)
		if (codec->m_allocptr[scan] == nullptr)
		{
			codec->m_allocptr[scan] = raw;
			break;
		}

	// set the low bit of the size so we don't match next time
	*ptr = size | 1;
	return raw + ALLOC_HEADER;
}


//-------------------------------------------------
//  lzma_fast_free - fast free for lzma, which
//  allocates and frees memory frequently
//-------------------------------------------------

void chd_lzma_allocator::fast_free(ISzAllocPtr p, void *address)
{
	if (address == nullptr)
		return;

	auto *const codec = static_cast<chd_lzma_allocator *>(const_cast<ISzAlloc *>(p));

	// find the hunk
	uint8_t *raw = reinterpret_cast<uint8_t *>(address) - ALLOC_HEADER;
	for (int scan = 0; scan < MAX_LZMA_ALLOCS; scan++)
		if (raw == codec->m_allocptr[scan])
		{
			// clear the low bit of the size to allow matches
			*reinterpret_cast<uint32_t *>(raw) &= ~1;
			return;
		}
}



//**************************************************************************
//  LZMA COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_lzma_compressor - constructor
//-------------------------------------------------

chd_lzma_compressor::chd_lzma_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
{
	// initialize the properties and create the persistent encoder once (activates LzFind epoch hash reuse)
	configure_properties(m_props, hunkbytes, chd.ultra());
	m_encoder = LzmaEnc_Create(&m_allocator);
	if (m_encoder == nullptr)
		throw std::bad_alloc();
	if (LzmaEnc_SetProps(m_encoder, &m_props) != SZ_OK)
	{
		LzmaEnc_Destroy(m_encoder, &m_allocator, &m_allocator);
		m_encoder = nullptr;
		throw std::error_condition(chd_file::error::CODEC_ERROR);
	}
}


//-------------------------------------------------
//  ~chd_lzma_compressor - destructor
//-------------------------------------------------

chd_lzma_compressor::~chd_lzma_compressor()
{
	if (m_encoder)
		LzmaEnc_Destroy(m_encoder, &m_allocator, &m_allocator);
}


//-------------------------------------------------
//  compress - compress data using the LZMA codec
//-------------------------------------------------

uint32_t chd_lzma_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// run it (Discpress: reuse persistent m_encoder; stop early once output reaches m_limit)
	SizeT complen = std::min<SizeT>(srclen, SizeT(m_limit) - 1);
	SRes res = LzmaEnc_MemEncode(m_encoder, dest, &complen, src, srclen, 0, nullptr, &m_allocator, &m_allocator);
	if (res == SZ_ERROR_OUTPUT_EOF)
		return UINT32_MAX;
	if (res != SZ_OK)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
	return complen;
}


//-------------------------------------------------
//  configure_properties - configure the LZMA
//  codec
//-------------------------------------------------

void chd_lzma_compressor::configure_properties(CLzmaEncProps &props, uint32_t hunkbytes, bool ultra)
{
	LzmaEncProps_Init(&props);
	if (ultra)
	{
		props.level = 9;
		props.fb = 273;
		props.mc = 1000;
	}
	else
	{
		props.level = 8;
	}
	props.reduceSize = hunkbytes;
	LzmaEncProps_Normalize(&props);
}



//**************************************************************************
//  LZMA DECOMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_lzma_decompressor - constructor
//-------------------------------------------------

chd_lzma_decompressor::chd_lzma_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
{
	// construct the decoder
	LzmaDec_Construct(&m_decoder);

	// FIXME: this code is written in a way that makes it impossible to safely upgrade the LZMA SDK
	// This code assumes that the current version of the encoder imposes the same requirements on the
	// decoder as the encoder used to produce the file.  This is not necessarily true.  The format
	// needs to be changed so the encoder properties are written to the file.

	// configure the properties like the compressor did
	CLzmaEncProps encoder_props;
	chd_lzma_compressor::configure_properties(encoder_props, hunkbytes);

	// convert to decoder properties
	CLzmaEncHandle enc = LzmaEnc_Create(&m_allocator);
	if (!enc)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	if (LzmaEnc_SetProps(enc, &encoder_props) != SZ_OK)
	{
		LzmaEnc_Destroy(enc, &m_allocator, &m_allocator);
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	}
	Byte decoder_props[LZMA_PROPS_SIZE];
	SizeT props_size = sizeof(decoder_props);
	if (LzmaEnc_WriteProperties(enc, decoder_props, &props_size) != SZ_OK)
	{
		LzmaEnc_Destroy(enc, &m_allocator, &m_allocator);
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	}
	LzmaEnc_Destroy(enc, &m_allocator, &m_allocator);

	// do memory allocations
	if (LzmaDec_Allocate(&m_decoder, decoder_props, LZMA_PROPS_SIZE, &m_allocator) != SZ_OK)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
}


//-------------------------------------------------
//  ~chd_lzma_decompressor - destructor
//-------------------------------------------------

chd_lzma_decompressor::~chd_lzma_decompressor()
{
	// free memory
	LzmaDec_Free(&m_decoder, &m_allocator);
}


//-------------------------------------------------
//  decompress - decompress data using the LZMA
//  codec
//-------------------------------------------------

void chd_lzma_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	// initialize
	LzmaDec_Init(&m_decoder);

	// decode
	SizeT consumedlen = complen;
	SizeT decodedlen = destlen;
	ELzmaStatus status;
	SRes res = LzmaDec_DecodeToBuf(&m_decoder, dest, &decodedlen, src, &consumedlen, LZMA_FINISH_END, &status);
	if ((res != SZ_OK && res != LZMA_STATUS_MAYBE_FINISHED_WITHOUT_MARK) || consumedlen != complen || decodedlen != destlen)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
}



//**************************************************************************
//  HUFFMAN COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_huffman_compressor - constructor
//-------------------------------------------------

chd_huffman_compressor::chd_huffman_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
{
}


//-------------------------------------------------
//  compress - compress data using the Huffman
//  codec
//-------------------------------------------------

uint32_t chd_huffman_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	uint32_t complen;
	auto const err = m_encoder.encode(src, srclen, dest, std::min(srclen, m_limit - 1), complen);
	if (err == HUFFERR_OUTPUT_BUFFER_TOO_SMALL)
		return UINT32_MAX;
	if (err != HUFFERR_NONE)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
	return complen;
}



//**************************************************************************
//  HUFFMAN DECOMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_huffman_decompressor - constructor
//-------------------------------------------------

chd_huffman_decompressor::chd_huffman_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
{
}


//-------------------------------------------------
//  decompress - decompress data using the Huffman
//  codec
//-------------------------------------------------

void chd_huffman_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	if (m_decoder.decode(src, complen, dest, destlen) != HUFFERR_NONE)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
}



//**************************************************************************
//  FLAC COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_flac_compressor - constructor
//-------------------------------------------------

chd_flac_compressor::chd_flac_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
{
	// determine whether we want native or swapped samples
	uint16_t native_endian = 0;
	*reinterpret_cast<uint8_t *>(&native_endian) = 1;
	m_big_endian = (native_endian == 0x100);

	// configure the encoder
	m_encoder.set_sample_rate(44100);
	m_encoder.set_num_channels(2);
	m_encoder.set_block_size(blocksize(hunkbytes));
	m_encoder.set_strip_metadata(true);
	m_encoder.set_ultra(chd.ultra());
	m_buffer_be.resize(hunkbytes);
}


//-------------------------------------------------
//  compress - compress data using the FLAC codec
//-------------------------------------------------

uint32_t chd_flac_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// Discpress: an encoding of more than this can't give a usable result (complen + 1 < limit),
	// so the encoder may give up on it early; a byte order that gives up counts as too large
	uint32_t const give_up = (m_limit >= 2) ? (m_limit - 2) : 0;

	// reset and encode big-endian (Discpress: into its own buffer, so it needn't be encoded again if it wins)
	m_encoder.reset(&m_buffer_be[0], hunkbytes() - 1);
	m_encoder.set_give_up(give_up);
	bool const encoded_be = m_encoder.encode_interleaved(reinterpret_cast<const int16_t *>(src), srclen / 4, !m_big_endian);
	uint32_t complen_be = m_encoder.finish();
	if (!encoded_be)
	{
		if (!m_encoder.gave_up())
			throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
		complen_be = UINT32_MAX;
	}

	// reset and encode little-endian
	m_encoder.reset(dest + 1, hunkbytes() - 1);
	m_encoder.set_give_up(give_up);
	bool const encoded_le = m_encoder.encode_interleaved(reinterpret_cast<const int16_t *>(src), srclen / 4, m_big_endian);
	uint32_t complen_le = m_encoder.finish();
	if (!encoded_le)
	{
		if (!m_encoder.gave_up())
			throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
		complen_le = UINT32_MAX;
	}
	if ((complen_be == UINT32_MAX) && (complen_le == UINT32_MAX))
		return UINT32_MAX;

	// pick the best one and add a byte (Discpress: the caller can't use complen + 1 >= limit either)
	uint32_t complen = std::min(complen_le, complen_be);
	if (complen + 1 >= hunkbytes() || complen + 1 >= m_limit)
		return UINT32_MAX;

	// if big-endian was better, use it (Discpress: copied, not encoded a third time)
	dest[0] = 'L';
	if (complen != complen_le)
	{
		dest[0] = 'B';
		memcpy(dest + 1, &m_buffer_be[0], complen);
	}
	return complen + 1;
}


//-------------------------------------------------
//  blocksize - return the optimal block size
//-------------------------------------------------

uint32_t chd_flac_compressor::blocksize(uint32_t bytes)
{
	// determine FLAC block size, which must be 16-65535
	// clamp to 2k since that's supposed to be the sweet spot
	uint32_t hunkbytes = bytes / 4;
	while (hunkbytes > 2048)
		hunkbytes /= 2;
	return hunkbytes;
}



//**************************************************************************
//  FLAC DECOMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_flac_decompressor - constructor
//-------------------------------------------------

chd_flac_decompressor::chd_flac_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
{
	// determine whether we want native or swapped samples
	uint16_t native_endian = 0;
	*reinterpret_cast<uint8_t *>(&native_endian) = 1;
	m_big_endian = (native_endian == 0x100);
}


//-------------------------------------------------
//  decompress - decompress data using the FLAC
//  codec
//-------------------------------------------------

void chd_flac_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	if (complen < 2) // Discpress: need endian marker plus FLAC payload
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// determine the endianness
	bool swap_endian;
	if (src[0] == 'L')
		swap_endian = m_big_endian;
	else if (src[0] == 'B')
		swap_endian = !m_big_endian;
	else
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// reset and decode
	if (!m_decoder.reset(44100, 2, chd_flac_compressor::blocksize(destlen), src + 1, complen - 1))
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	if (!m_decoder.decode_interleaved(reinterpret_cast<int16_t *>(dest), destlen / 4, swap_endian))
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// finish up
	m_decoder.finish();
}



//**************************************************************************
//  CD FLAC COMPRESSOR
//**************************************************************************

//-------------------------------------------------
//  chd_cd_flac_compressor - constructor
//-------------------------------------------------

chd_cd_flac_compressor::chd_cd_flac_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
	, m_buffer(hunkbytes)
{
	// make sure the CHD's hunk size is an even multiple of the frame size
	if (hunkbytes % cdrom_file::FRAME_SIZE != 0)
		throw std::error_condition(chd_file::error::CODEC_ERROR);

	// determine whether we want native or swapped samples
	uint16_t native_endian = 0;
	*reinterpret_cast<uint8_t *>(&native_endian) = 1;
	m_swap_endian = (native_endian == 1);

	// configure the encoder
	m_encoder.set_sample_rate(44100);
	m_encoder.set_num_channels(2);
	m_encoder.set_block_size(blocksize((hunkbytes / cdrom_file::FRAME_SIZE) * cdrom_file::MAX_SECTOR_DATA));
	m_encoder.set_strip_metadata(true);
	m_encoder.set_ultra(chd.ultra());

	// Discpress: route cdfl subcode through libdeflate when --libdeflate is requested
	if (chd.libdeflate())
	{
		m_libdeflate = libdeflate_alloc_compressor(chd.ultra() ? 12 : 6);
		if (!m_libdeflate)
			throw std::bad_alloc();
		return;
	}

	// initialize the deflater
	m_deflater.next_in = (Bytef *)this; // bogus, but that's ok
	m_deflater.avail_in = 0;
	m_allocator.install(m_deflater);
	int zerr = deflateInit2(&m_deflater, Z_BEST_COMPRESSION, Z_DEFLATED, -MAX_WBITS, 8, Z_DEFAULT_STRATEGY);

	// convert errors
	if (zerr == Z_MEM_ERROR)
		throw std::bad_alloc();
	else if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::CODEC_ERROR);
}


//-------------------------------------------------
//  ~chd_cd_flac_compressor - destructor
//-------------------------------------------------

chd_cd_flac_compressor::~chd_cd_flac_compressor()
{
	if (m_libdeflate)
		libdeflate_free_compressor(m_libdeflate);
	else
		deflateEnd(&m_deflater);
}


//-------------------------------------------------
//  compress - compress data using the FLAC codec,
//  and use zlib on the subcode data
//-------------------------------------------------

uint32_t chd_cd_flac_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// copy audio data followed by subcode data
	uint32_t frames = hunkbytes() / cdrom_file::FRAME_SIZE;
	for (uint32_t framenum = 0; framenum < frames; framenum++)
	{
		memcpy(&m_buffer[framenum * cdrom_file::MAX_SECTOR_DATA], &src[framenum * cdrom_file::FRAME_SIZE], cdrom_file::MAX_SECTOR_DATA);
		memcpy(&m_buffer[frames * cdrom_file::MAX_SECTOR_DATA + framenum * cdrom_file::MAX_SUBCODE_DATA], &src[framenum * cdrom_file::FRAME_SIZE + cdrom_file::MAX_SECTOR_DATA], cdrom_file::MAX_SUBCODE_DATA);
	}

	// reset and encode the audio portion (Discpress: giving up once the result can't be usable)
	m_encoder.reset(dest, hunkbytes());
	m_encoder.set_give_up((m_limit >= 1) ? (m_limit - 1) : 0);
	uint8_t *buffer = &m_buffer[0];
	bool const encoded = m_encoder.encode_interleaved(reinterpret_cast<int16_t *>(buffer), frames * cdrom_file::MAX_SECTOR_DATA/4, m_swap_endian);

	// finish up
	uint32_t complen = m_encoder.finish();
	if (!encoded && !m_encoder.gave_up())
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
	if (!encoded || complen >= std::min(m_limit, hunkbytes()))
		return UINT32_MAX;

	// deflate the subcode data
	if (m_libdeflate)
	{
		uint32_t const limit = std::min(m_limit, srclen);
		if (complen >= limit)
			return UINT32_MAX;
		size_t const sublen = (limit - complen > 1)
			? libdeflate_deflate_compress(m_libdeflate, &m_buffer[frames * cdrom_file::MAX_SECTOR_DATA], frames * cdrom_file::MAX_SUBCODE_DATA, &dest[complen], limit - complen - 1)
			: 0;
		if (!sublen)
			return UINT32_MAX;
		return complen + uint32_t(sublen);
	}
	m_deflater.next_in = const_cast<Bytef *>(&m_buffer[frames * cdrom_file::MAX_SECTOR_DATA]);
	m_deflater.avail_in = frames * cdrom_file::MAX_SUBCODE_DATA;
	m_deflater.total_in = 0;
	m_deflater.next_out = &dest[complen];
	m_deflater.avail_out = hunkbytes() - complen;
	m_deflater.total_out = 0;
	int zerr = deflateReset(&m_deflater);
	if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);

	// do it
	zerr = deflate(&m_deflater, Z_FINISH);

	// Full output buffers are expected for incompressible input.
	complen += m_deflater.total_out;
	if (zerr == Z_OK || zerr == Z_BUF_ERROR || (zerr == Z_STREAM_END && complen >= srclen))
		return UINT32_MAX;
	if (zerr != Z_STREAM_END)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
	return complen;
}

/**
 * @fn  uint32_t chd_cd_flac_compressor::blocksize(uint32_t bytes)
 *
 * @brief   -------------------------------------------------
 *            blocksize - return the optimal block size
 *          -------------------------------------------------.
 *
 * @param   bytes   The bytes.
 *
 * @return  An uint32_t.
 */

uint32_t chd_cd_flac_compressor::blocksize(uint32_t bytes)
{
	// for CDs it seems that CD_MAX_SECTOR_DATA is the right target
	uint32_t blocksize = bytes / 4;
	while (blocksize > cdrom_file::MAX_SECTOR_DATA)
		blocksize /= 2;
	return blocksize;
}



//**************************************************************************
//  CD FLAC DECOMPRESSOR
//**************************************************************************

/**
 * @fn  chd_cd_flac_decompressor::chd_cd_flac_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
 *
 * @brief   -------------------------------------------------
 *            chd_cd_flac_decompressor - constructor
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_CODEC_ERROR  Thrown when a chderr codec error error condition occurs.
 *
 * @param [in,out]  chd The chd.
 * @param   hunkbytes   The hunkbytes.
 * @param   lossy       true to lossy.
 */

chd_cd_flac_decompressor::chd_cd_flac_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
	, m_buffer(hunkbytes)
{
	// make sure the CHD's hunk size is an even multiple of the frame size
	if (hunkbytes % cdrom_file::FRAME_SIZE != 0)
		throw std::error_condition(chd_file::error::CODEC_ERROR);

	// determine whether we want native or swapped samples
	uint16_t native_endian = 0;
	*reinterpret_cast<uint8_t *>(&native_endian) = 1;
	m_swap_endian = (native_endian == 1);

	// init the inflater
	m_inflater.next_in = (Bytef *)this; // bogus, but that's ok
	m_inflater.avail_in = 0;
	m_allocator.install(m_inflater);
	int zerr = inflateInit2(&m_inflater, -MAX_WBITS);

	// convert errors
	if (zerr == Z_MEM_ERROR)
		throw std::bad_alloc();
	else if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::CODEC_ERROR);
}

/**
 * @fn  chd_cd_flac_decompressor::~chd_cd_flac_decompressor()
 *
 * @brief   -------------------------------------------------
 *            ~chd_cd_flac_decompressor - destructor
 *          -------------------------------------------------.
 */

chd_cd_flac_decompressor::~chd_cd_flac_decompressor()
{
	inflateEnd(&m_inflater);
}

/**
 * @fn  void chd_cd_flac_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
 *
 * @brief   -------------------------------------------------
 *            decompress - decompress data using the FLAC codec
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_DECOMPRESSION_ERROR  Thrown when a chderr decompression error error
 *                                          condition occurs.
 *
 * @param   src             Source for the.
 * @param   complen         The complen.
 * @param [in,out]  dest    If non-null, destination for the.
 * @param   destlen         The destlen.
 */

void chd_cd_flac_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	// reset and decode
	if (destlen != hunkbytes())
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	uint32_t frames = destlen / cdrom_file::FRAME_SIZE;
	if (!m_decoder.reset(44100, 2, chd_cd_flac_compressor::blocksize(frames * cdrom_file::MAX_SECTOR_DATA), src, complen))
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	uint8_t *buffer = &m_buffer[0];
	if (!m_decoder.decode_interleaved(reinterpret_cast<int16_t *>(buffer), frames * cdrom_file::MAX_SECTOR_DATA/4, m_swap_endian))
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// inflate the subcode data
	uint32_t offset = m_decoder.finish();
	if (offset > complen) // Discpress: don't underflow on damaged FLAC
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	m_inflater.next_in = const_cast<Bytef *>(src + offset);
	m_inflater.avail_in = complen - offset;
	m_inflater.total_in = 0;
	m_inflater.next_out = &m_buffer[frames * cdrom_file::MAX_SECTOR_DATA];
	m_inflater.avail_out = frames * cdrom_file::MAX_SUBCODE_DATA;
	m_inflater.total_out = 0;
	int zerr = inflateReset(&m_inflater);
	if (zerr != Z_OK)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// do it
	zerr = inflate(&m_inflater, Z_FINISH);
	if (zerr != Z_STREAM_END)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
	if (m_inflater.total_out != frames * cdrom_file::MAX_SUBCODE_DATA)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// reassemble the data
	for (uint32_t framenum = 0; framenum < frames; framenum++)
	{
		memcpy(&dest[framenum * cdrom_file::FRAME_SIZE], &m_buffer[framenum * cdrom_file::MAX_SECTOR_DATA], cdrom_file::MAX_SECTOR_DATA);
		memcpy(&dest[framenum * cdrom_file::FRAME_SIZE + cdrom_file::MAX_SECTOR_DATA], &m_buffer[frames * cdrom_file::MAX_SECTOR_DATA + framenum * cdrom_file::MAX_SUBCODE_DATA], cdrom_file::MAX_SUBCODE_DATA);
	}
}



//**************************************************************************
//  AVHUFF COMPRESSOR
//**************************************************************************

/**
 * @fn  chd_avhuff_compressor::chd_avhuff_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
 *
 * @brief   -------------------------------------------------
 *            chd_avhuff_compressor - constructor
 *          -------------------------------------------------.
 *
 * @param [in,out]  chd The chd.
 * @param   hunkbytes   The hunkbytes.
 * @param   lossy       true to lossy.
 */

chd_avhuff_compressor::chd_avhuff_compressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_compressor(chd, hunkbytes, lossy)
	, m_postinit(false)
{
	try
	{
		// attempt to do a post-init now
		postinit();
	}
	catch (std::error_condition const &)
	{
		// if we're creating a new CHD, it won't work but that's ok
	}
}

/**
 * @fn  uint32_t chd_avhuff_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
 *
 * @brief   -------------------------------------------------
 *            compress - compress data using the A/V codec
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_DATA         Thrown when a chderr invalid data error condition
 *                                          occurs.
 * @exception   CHDERR_COMPRESSION_ERROR    Thrown when a chderr compression error error
 *                                          condition occurs.
 *
 * @param   src             Source for the.
 * @param   srclen          The srclen.
 * @param [in,out]  dest    If non-null, destination for the.
 *
 * @return  An uint32_t.
 */

uint32_t chd_avhuff_compressor::compress(const uint8_t *src, uint32_t srclen, uint8_t *dest)
{
	// if we haven't yet set up the avhuff code, do it now
	if (!m_postinit)
		postinit();

	// make sure short frames are padded with 0
	if (src != nullptr)
	{
		int size = avhuff_encoder::raw_data_size(src);
		while (size < srclen)
			if (src[size++] != 0)
				throw std::error_condition(chd_file::error::INVALID_DATA);
	}

	// encode the audio and video
	uint32_t complen;
	avhuff_error averr = m_encoder.encode_data(src, dest, complen);
	if (averr != AVHERR_NONE || complen > srclen)
		throw std::error_condition(chd_file::error::COMPRESSION_ERROR);
	return complen;
}

/**
 * @fn  void chd_avhuff_compressor::postinit()
 *
 * @brief   -------------------------------------------------
 *            postinit - actual initialization of avhuff happens here, on the first attempt to
 *            compress or decompress data
 *          -------------------------------------------------.
 *
 * @exception   err                     Thrown when an error error condition occurs.
 * @exception   CHDERR_INVALID_METADATA Thrown when a chderr invalid metadata error condition
 *                                      occurs.
 */

void chd_avhuff_compressor::postinit()
{
	// get the metadata
	std::string metadata;
	std::error_condition err = chd().read_metadata(AV_METADATA_TAG, 0, metadata);
	if (err)
		throw err;

	// extract the info
	int fps, fpsfrac, width, height, interlaced, channels, rate;
	if (sscanf(metadata.c_str(), AV_METADATA_FORMAT, &fps, &fpsfrac, &width, &height, &interlaced, &channels, &rate) != 7)
		throw std::error_condition(chd_file::error::INVALID_METADATA);

	// compute the bytes per frame
	uint32_t fps_times_1million = fps * 1000000 + fpsfrac;
	uint32_t max_samples_per_frame = (uint64_t(rate) * 1000000 + fps_times_1million - 1) / fps_times_1million;
	uint32_t bytes_per_frame = 12 + channels * max_samples_per_frame * 2 + width * height * 2;
	if (bytes_per_frame > hunkbytes())
		throw std::error_condition(chd_file::error::INVALID_METADATA);

	// done with post-init
	m_postinit = true;
}



//**************************************************************************
//  AVHUFF DECOMPRESSOR
//**************************************************************************

/**
 * @fn  chd_avhuff_decompressor::chd_avhuff_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
 *
 * @brief   -------------------------------------------------
 *            chd_avhuff_decompressor - constructor
 *          -------------------------------------------------.
 *
 * @param [in,out]  chd The chd.
 * @param   hunkbytes   The hunkbytes.
 * @param   lossy       true to lossy.
 */

chd_avhuff_decompressor::chd_avhuff_decompressor(chd_file &chd, uint32_t hunkbytes, bool lossy)
	: chd_decompressor(chd, hunkbytes, lossy)
{
}

void chd_avhuff_decompressor::process(const uint8_t *src, uint32_t complen)
{
	// decode the audio and video
	avhuff_error averr = m_decoder.decode_data(src, complen, nullptr);
	if (averr != AVHERR_NONE)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);
}

void chd_avhuff_decompressor::decompress(const uint8_t *src, uint32_t complen, uint8_t *dest, uint32_t destlen)
{
	// decode the audio and video (Discpress: pass destlen so decode_data validates output bounds)
	avhuff_error averr = m_decoder.decode_data(src, complen, dest, destlen);
	if (averr != AVHERR_NONE)
		throw std::error_condition(chd_file::error::DECOMPRESSION_ERROR);

	// pad short frames with 0
	auto const size = avhuff_encoder::raw_data_size(dest);
	if (size < destlen)
		memset(dest + size, 0, destlen - size);
}

/**
 * @fn  void chd_avhuff_decompressor::configure(int param, void *config)
 *
 * @brief   -------------------------------------------------
 *            config - codec-specific configuration for the A/V codec
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_PARAMETER    Thrown when a chderr invalid parameter error
 *                                          condition occurs.
 *
 * @param   param           The parameter.
 * @param [in,out]  config  If non-null, the configuration.
 */

void chd_avhuff_decompressor::configure(int param, void *config)
{
	// if we're getting the decompression configuration, apply it now
	if (param == AVHUFF_CODEC_DECOMPRESS_CONFIG)
		m_decoder.configure(*reinterpret_cast<avhuff_decoder::config const *>(config));

	// anything else is invalid
	else
		throw std::error_condition(std::errc::invalid_argument);
}
