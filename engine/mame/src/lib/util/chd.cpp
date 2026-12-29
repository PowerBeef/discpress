// license:BSD-3-Clause
// copyright-holders:Aaron Giles
/***************************************************************************

    MAME Compressed Hunks of Data file format

***************************************************************************/

#include "chd.h"

#include "avhuff.h"
#include "cdrom.h"
#include "corefile.h"
#include "flac.h"
#include "hashing.h"
#include "multibyte.h"

#include "eminline.h"

#include <zlib.h>

#include <algorithm>
#include <cassert>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <new>
#include <tuple>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
extern "C" {
	// provided by the JavaScript host (browser build): offload hunk compression to helper workers
	int wasm_par_enabled(uint32_t hunkbytes, uint32_t unitbytes, const uint32_t *compression, uint32_t flags);
	void wasm_par_submit(void *item, const uint8_t *data, uint32_t length, uint32_t codecs, uint32_t hunknum);
	// the page lets helpers read the source (chd_file_compressor::source_run), and hashes the data in order
	void wasm_par_source_run(const char *file, double dst, double src, double units, uint32_t src_unit, uint32_t dst_unit, int swap);
	int wasm_par_source_ready(double logical_bytes);
	int wasm_par_hash_begin(const uint8_t *sha1_state92, uint32_t first_hunk, uint32_t hunk_count, double logical_bytes, int planned);
	int wasm_par_hash_state(uint32_t hunk, uint8_t *sha1_state92);
	// and decompression, for commands that read (see chd_file::wasm_read_ahead)
	int wasm_rd_enabled(const void *chd, uint32_t hunkbytes, uint32_t unitbytes, const uint32_t *compression);
	void wasm_rd_submit(const void *chd, uint32_t hunknum, uint32_t codec, const uint8_t *data, uint32_t length, uint32_t crc16);
	int wasm_rd_direct(const void *chd, const uint8_t *header, uint32_t length);
	void wasm_rd_submit_at(const void *chd, uint32_t hunknum, uint32_t codec, double offset, uint32_t length, uint32_t crc16);
	int wasm_rd_hold(const void *chd, uint32_t hunk_count, double logical_bytes, const uint32_t *tracks, uint32_t segments, uint32_t trackcount, int crc);
	int wasm_rd_hold_result(uint8_t *sha1_state92, uint32_t *crcs, double *sizes);
	void wasm_rd_close(const void *chd);
	// crash-resumable checkpoints (browser build, OPFS-backed compressed non-parent runs)
	uint32_t wasm_ckpt_enabled(uint32_t hunkbytes, uint32_t hunkcount);
	int wasm_ckpt_requested();
	int wasm_ckpt_save(uint32_t next_hunk, uint32_t hunk_count, double write_offset, double total_out, const uint8_t *sha1_state92, const uint8_t *delta32, uint32_t delta_count);
	int wasm_ckpt_try_resume(void *compressor, uint32_t hunk_bytes, uint32_t hunk_count, uint32_t unit_bytes, const uint32_t *comps4, double logical_bytes, double meta_end, uint8_t *out_state112);
}
static int s_wasm_par = 0;

// a SHA-1 in progress, as 92 bytes: 8 count, 20 state, 64 buffer
static void put_sha1_state(uint8_t *dst, util::sha1_creator::state_t const &st) noexcept
{
	put_u64le(&dst[0], st.cnt);
	for (int i = 0; i < 5; i++)
		put_u32le(&dst[8 + i * 4], st.st[i]);
	for (int i = 0; i < 16; i++)
		put_u32le(&dst[28 + i * 4], st.buf[i]);
}

static util::sha1_creator::state_t get_sha1_state(uint8_t const *src) noexcept
{
	util::sha1_creator::state_t st{};
	st.cnt = get_u64le(&src[0]);
	for (int i = 0; i < 5; i++)
		st.st[i] = get_u32le(&src[8 + i * 4]);
	for (int i = 0; i < 16; i++)
		st.buf[i] = get_u32le(&src[28 + i * 4]);
	return st;
}
#endif


//**************************************************************************
//  CONSTANTS
//**************************************************************************

// standard metadata formats
const char *HARD_DISK_METADATA_FORMAT = "CYLS:%d,HEADS:%d,SECS:%d,BPS:%d";
const char *CDROM_TRACK_METADATA_FORMAT = "TRACK:%d TYPE:%s SUBTYPE:%s FRAMES:%d";
const char *CDROM_TRACK_METADATA2_FORMAT = "TRACK:%d TYPE:%s SUBTYPE:%s FRAMES:%d PREGAP:%d PGTYPE:%s PGSUB:%s POSTGAP:%d";
const char *GDROM_TRACK_METADATA_FORMAT = "TRACK:%d TYPE:%s SUBTYPE:%s FRAMES:%d PAD:%d PREGAP:%d PGTYPE:%s PGSUB:%s POSTGAP:%d";
const char *AV_METADATA_FORMAT = "FPS:%d.%06d WIDTH:%d HEIGHT:%d INTERLACED:%d CHANNELS:%d SAMPLERATE:%d";

static const uint32_t METADATA_HEADER_SIZE = 16;          // metadata header size

static const uint8_t V34_MAP_ENTRY_FLAG_TYPE_MASK = 0x0f;     // what type of hunk
static const uint8_t V34_MAP_ENTRY_FLAG_NO_CRC = 0x10;        // no CRC is present



// V3-V4 entry types
enum
{
	V34_MAP_ENTRY_TYPE_INVALID = 0,             // invalid type
	V34_MAP_ENTRY_TYPE_COMPRESSED = 1,          // standard compression
	V34_MAP_ENTRY_TYPE_UNCOMPRESSED = 2,        // uncompressed data
	V34_MAP_ENTRY_TYPE_MINI = 3,                // mini: use offset as raw data
	V34_MAP_ENTRY_TYPE_SELF_HUNK = 4,           // same as another hunk in this file
	V34_MAP_ENTRY_TYPE_PARENT_HUNK = 5,         // same as a hunk in the parent file
	V34_MAP_ENTRY_TYPE_2ND_COMPRESSED = 6       // compressed with secondary algorithm (usually FLAC CDDA)
};

// V5 compression types
enum
{
	///< codec #0
	// these types are live when running
	COMPRESSION_TYPE_0 = 0,
	///< codec #1
	COMPRESSION_TYPE_1 = 1,
	///< codec #2
	COMPRESSION_TYPE_2 = 2,
	///< codec #3
	COMPRESSION_TYPE_3 = 3,
	///< no compression; implicit length = hunkbytes
	COMPRESSION_NONE = 4,
	///< same as another block in this chd
	COMPRESSION_SELF = 5,
	///< same as a hunk's worth of units in the parent chd
	COMPRESSION_PARENT = 6,

	///< start of small RLE run (4-bit length)
	// these additional pseudo-types are used for compressed encodings:
	COMPRESSION_RLE_SMALL,
	///< start of large RLE run (8-bit length)
	COMPRESSION_RLE_LARGE,
	///< same as the last COMPRESSION_SELF block
	COMPRESSION_SELF_0,
	///< same as the last COMPRESSION_SELF block + 1
	COMPRESSION_SELF_1,
	///< same block in the parent
	COMPRESSION_PARENT_SELF,
	///< same as the last COMPRESSION_PARENT block
	COMPRESSION_PARENT_0,
	///< same as the last COMPRESSION_PARENT block + 1
	COMPRESSION_PARENT_1
};



//**************************************************************************
//  TYPE DEFINITIONS
//**************************************************************************

// ======================> metadata_entry

// description of where a metadata entry lives within the file
struct chd_file::metadata_entry
{
	uint64_t                offset;         // offset within the file of the header
	uint64_t                next;           // offset within the file of the next header
	uint64_t                prev;           // offset within the file of the previous header
	uint32_t                length;         // length of the metadata
	uint32_t                metatag;        // metadata tag
	uint8_t                 flags;          // flag bits
};


// ======================> metadata_hash

struct chd_file::metadata_hash
{
	uint8_t                 tag[4];         // tag of the metadata in big-endian
	util::sha1_t            sha1;           // hash data
};



//**************************************************************************
//  INLINE FUNCTIONS
//**************************************************************************

//-------------------------------------------------
//  be_read_sha1 - fetch a sha1_t from a data
//  stream in bigendian order
//-------------------------------------------------

inline util::sha1_t chd_file::be_read_sha1(const uint8_t *base) const noexcept
{
	util::sha1_t result;
	memcpy(&result.m_raw[0], base, sizeof(result.m_raw));
	return result;
}


//-------------------------------------------------
//  be_write_sha1 - write a sha1_t to a data
//  stream in bigendian order
//-------------------------------------------------

inline void chd_file::be_write_sha1(uint8_t *base, util::sha1_t value) noexcept
{
	memcpy(base, &value.m_raw[0], sizeof(value.m_raw));
}


//-------------------------------------------------
//  file_read - read from the file at the given
//  offset.
//-------------------------------------------------

inline std::error_condition chd_file::file_read(uint64_t offset, void *dest, uint32_t length) const noexcept
{
	// no file = failure
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// seek and read
	std::error_condition err;
	err = m_file->seek(offset, SEEK_SET);
	if (UNEXPECTED(err))
		return err;
	size_t count;
	std::tie(err, count) = read(*m_file, dest, length);
	if (UNEXPECTED(!err && (count != length)))
		return std::error_condition(std::errc::io_error); // TODO: revisit this error code (happens if file is truncated)
	return err;
}


//-------------------------------------------------
//  file_write - write to the file at the given
//  offset.
//-------------------------------------------------

inline std::error_condition chd_file::file_write(uint64_t offset, const void *source, uint32_t length) noexcept
{
	// no file = failure
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// seek and write
	std::error_condition err;
	err = m_file->seek(offset, SEEK_SET);
	if (UNEXPECTED(err))
		return err;
	return write(*m_file, source, length).first;
}


//-------------------------------------------------
//  file_append - append to the file at the given
//  offset, ensuring we start at the given
//  alignment; on failure throw an error
//-------------------------------------------------

inline uint64_t chd_file::file_append(const void *source, uint32_t length, uint32_t alignment)
{
	// no file = failure
	if (UNEXPECTED(!m_file))
		throw std::error_condition(error::NOT_OPEN);

	// seek to the end and align if necessary
	std::error_condition err;
	err = m_file->seek(0, SEEK_END);
	if (UNEXPECTED(err))
		throw err;
	if (alignment != 0)
	{
		uint64_t offset;
		err = m_file->tell(offset);
		if (UNEXPECTED(err))
			throw err;
		uint32_t delta = offset % alignment;
		if (delta != 0)
		{
			// pad with 0's from a local buffer
			uint8_t buffer[1024];
			memset(buffer, 0, sizeof(buffer));
			delta = alignment - delta;
			while (delta != 0)
			{
				uint32_t bytes_to_write = std::min<std::size_t>(sizeof(buffer), delta);
				size_t count;
				std::tie(err, count) = write(*m_file, buffer, bytes_to_write);
				if (UNEXPECTED(err))
					throw err;
				delta -= count;
			}
		}
	}

	// write the real data
	uint64_t offset;
	err = m_file->tell(offset);
	if (UNEXPECTED(err))
		throw err;
	std::tie(err, std::ignore) = write(*m_file, source, length);
	if (UNEXPECTED(err))
		throw err;
	return offset;
}


//-------------------------------------------------
//  bits_for_value - return the number of bits
//  necessary to represent all numbers 0..value
//-------------------------------------------------

inline uint8_t chd_file::bits_for_value(uint64_t value) noexcept
{
	uint8_t result = 0;
	while (value != 0)
	{
		value >>= 1;
		result++;
	}
	return result;
}



//**************************************************************************
//  CHD FILE MANAGEMENT
//**************************************************************************

/**
 * @fn  chd_file::chd_file()
 *
 * @brief   -------------------------------------------------
 *            chd_file - constructor
 *          -------------------------------------------------.
 */

chd_file::chd_file()
{
	// reset state
	close();
}

/**
 * @fn  chd_file::~chd_file()
 *
 * @brief   -------------------------------------------------
 *            ~chd_file - destructor
 *          -------------------------------------------------.
 */

chd_file::~chd_file()
{
	// close any open files
	close();
}

/**
 * @fn  util::random_read chd_file::file()
 *
 * @brief   -------------------------------------------------
 *            file - return our underlying file
 *          -------------------------------------------------.
 *
 * @return  A random_read.
 */

util::random_read &chd_file::file()
{
	assert(m_file);
	return *m_file;
}

bool chd_file::parent_missing() const noexcept
{
	if (m_parent_missing)
		return true;
	else if (!m_parent)
		return false;
	else
		return m_parent->parent_missing();
}

/**
 * @fn  util::sha1_t chd_file::sha1()
 *
 * @brief   -------------------------------------------------
 *            sha1 - return our SHA1 value
 *          -------------------------------------------------.
 *
 * @return  A sha1_t.
 */

util::sha1_t chd_file::sha1() const noexcept
{
	// read the big-endian version
	uint8_t rawbuf[sizeof(util::sha1_t)];
	std::error_condition err = file_read(m_sha1_offset, rawbuf, sizeof(rawbuf));
	if (UNEXPECTED(err))
		return util::sha1_t::null; // on failure, return null
	return be_read_sha1(rawbuf);
}

/**
 * @fn  util::sha1_t chd_file::raw_sha1()
 *
 * @brief   -------------------------------------------------
 *            raw_sha1 - return our raw SHA1 value
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_UNSUPPORTED_VERSION  Thrown when a chderr unsupported version error
 *                                          condition occurs.
 *
 * @return  A sha1_t.
 */

util::sha1_t chd_file::raw_sha1() const noexcept
{
	try
	{
		// determine offset within the file for data-only
		if (UNEXPECTED(!m_rawsha1_offset))
			throw std::error_condition(error::UNSUPPORTED_VERSION);

		// read the big-endian version
		uint8_t rawbuf[sizeof(util::sha1_t)];
		std::error_condition err = file_read(m_rawsha1_offset, rawbuf, sizeof(rawbuf));
		if (UNEXPECTED(err))
			throw err;
		return be_read_sha1(rawbuf);
	}
	catch (std::error_condition const &)
	{
		// on failure, return null
		return util::sha1_t::null;
	}
}

/**
 * @fn  util::sha1_t chd_file::parent_sha1()
 *
 * @brief   -------------------------------------------------
 *            parent_sha1 - return our parent's SHA1 value
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_UNSUPPORTED_VERSION  Thrown when a chderr unsupported version error
 *                                          condition occurs.
 *
 * @return  A sha1_t.
 */

util::sha1_t chd_file::parent_sha1() const noexcept
{
	try
	{
		// determine offset within the file
		if (UNEXPECTED(!m_parentsha1_offset))
			throw std::error_condition(error::UNSUPPORTED_VERSION);

		// read the big-endian version
		uint8_t rawbuf[sizeof(util::sha1_t)];
		std::error_condition err = file_read(m_parentsha1_offset, rawbuf, sizeof(rawbuf));
		if (UNEXPECTED(err))
			throw err;
		return be_read_sha1(rawbuf);
	}
	catch (std::error_condition const &)
	{
		// on failure, return nullptr
		return util::sha1_t::null;
	}
}

/**
 * @fn  std::error_condition chd_file::hunk_info(uint32_t hunknum, chd_codec_type &compressor, uint32_t &compbytes)
 *
 * @brief   -------------------------------------------------
 *            hunk_info - return information about this hunk
 *          -------------------------------------------------.
 *
 * @param   hunknum             The hunknum.
 * @param [in,out]  compressor  The compressor.
 * @param [in,out]  compbytes   The compbytes.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::hunk_info(uint32_t hunknum, chd_codec_type &compressor, uint32_t &compbytes)
{
	// error if invalid
	if (hunknum >= m_hunkcount)
		return std::error_condition(error::HUNK_OUT_OF_RANGE);

	// get the map pointer
	switch (m_version)
	{
	// v3/v4 map entries
	case 3:
	case 4:
		{
			uint8_t const *const rawmap = &m_rawmap[16 * hunknum];
			switch (rawmap[15] & V34_MAP_ENTRY_FLAG_TYPE_MASK)
			{
			case V34_MAP_ENTRY_TYPE_COMPRESSED:
				compressor = CHD_CODEC_ZLIB;
				compbytes = get_u16be(&rawmap[12]) + (rawmap[14] << 16);
				break;

			case V34_MAP_ENTRY_TYPE_UNCOMPRESSED:
				compressor = CHD_CODEC_NONE;
				compbytes = m_hunkbytes;
				break;

			case V34_MAP_ENTRY_TYPE_MINI:
				compressor = CHD_CODEC_MINI;
				compbytes = 0;
				break;

			case V34_MAP_ENTRY_TYPE_SELF_HUNK:
				compressor = CHD_CODEC_SELF;
				compbytes = 0;
				break;

			case V34_MAP_ENTRY_TYPE_PARENT_HUNK:
				compressor = CHD_CODEC_PARENT;
				compbytes = 0;
				break;
			}
		}
		break;

	// v5 map entries
	case 5:
		{
			uint8_t const *const rawmap = &m_rawmap[m_mapentrybytes * hunknum];

			if (!compressed())
			{
				// uncompressed case
				if (get_u32be(&rawmap[0]) == 0)
				{
					compressor = CHD_CODEC_PARENT;
					compbytes = 0;
				}
				else
				{
					compressor = CHD_CODEC_NONE;
					compbytes = m_hunkbytes;
				}
			}
			else
			{
				// compressed case
				switch (rawmap[0])
				{
				case COMPRESSION_TYPE_0:
				case COMPRESSION_TYPE_1:
				case COMPRESSION_TYPE_2:
				case COMPRESSION_TYPE_3:
					compressor = m_compression[rawmap[0]];
					compbytes = get_u24be(&rawmap[1]);
					break;

				case COMPRESSION_NONE:
					compressor = CHD_CODEC_NONE;
					compbytes = m_hunkbytes;
					break;

				case COMPRESSION_SELF:
					compressor = CHD_CODEC_SELF;
					compbytes = 0;
					break;

				case COMPRESSION_PARENT:
					compressor = CHD_CODEC_PARENT;
					compbytes = 0;
					break;

				default:
					return error::UNKNOWN_COMPRESSION;
				}
			}
		}
		break;
	}

	return std::error_condition();
}

/**
 * @fn  void chd_file::set_raw_sha1(sha1_t rawdata)
 *
 * @brief   -------------------------------------------------
 *            set_raw_sha1 - set our SHA1 values
 *          -------------------------------------------------.
 *
 * @param   rawdata The rawdata.
 */

std::error_condition chd_file::set_raw_sha1(util::sha1_t rawdata) noexcept
{
	uint64_t const offset = (m_rawsha1_offset != 0) ? m_rawsha1_offset : m_sha1_offset;
	assert(offset != 0);

	// create a big-endian version
	uint8_t rawbuf[sizeof(util::sha1_t)];
	be_write_sha1(rawbuf, rawdata);

	// write to the header
	std::error_condition err = file_write(offset, rawbuf, sizeof(rawbuf));
	if (UNEXPECTED(err))
		return err;

	try
	{
		// if we have a separate rawsha1_offset, update the full sha1 as well
		if (m_rawsha1_offset != 0)
			metadata_update_hash();
	}
	catch (std::error_condition const &err)
	{
		return err;
	}
	catch (std::bad_alloc const &)
	{
		return std::errc::not_enough_memory;
	}

	return std::error_condition();
}

/**
 * @fn  void chd_file::set_parent_sha1(sha1_t parent)
 *
 * @brief   -------------------------------------------------
 *            set_parent_sha1 - set the parent SHA1 value
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_FILE Thrown when a chderr invalid file error condition occurs.
 *
 * @param   parent  The parent.
 */

std::error_condition chd_file::set_parent_sha1(util::sha1_t parent) noexcept
{
	// if no file, fail
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::INVALID_FILE);

	assert(m_parentsha1_offset != 0);

	// create a big-endian version
	uint8_t rawbuf[sizeof(util::sha1_t)];
	be_write_sha1(rawbuf, parent);

	// write to the header
	return file_write(m_parentsha1_offset, rawbuf, sizeof(rawbuf));
}

/**
 * @fn  std::error_condition chd_file::create(util::random_read_write::ptr &&file, uint64_t logicalbytes, uint32_t hunkbytes, uint32_t unitbytes, const chd_codec_type (&compression)[4])
 *
 * @brief   -------------------------------------------------
 *            create - create a new file with no parent using an existing opened file handle
 *          -------------------------------------------------.
 *
 * @param [in,out]  file    The file.
 * @param   logicalbytes    The logicalbytes.
 * @param   hunkbytes       The hunkbytes.
 * @param   unitbytes       The unitbytes.
 * @param   compression     The compression.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::create(
		util::random_read_write::ptr &&file,
		uint64_t logicalbytes,
		uint32_t hunkbytes,
		uint32_t unitbytes,
		const chd_codec_type (&compression)[4])
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;
	else if (UNEXPECTED(!file))
		return std::errc::invalid_argument;

	// set the header parameters
	m_logicalbytes = logicalbytes;
	m_hunkbytes = hunkbytes;
	m_unitbytes = unitbytes;
	memcpy(m_compression, compression, sizeof(m_compression));
	m_parent.reset();

	// take ownership of the file
	m_file = std::move(file);
	return create_common();
}

/**
 * @fn  std::error_condition chd_file::create(util::random_read_write::ptr &&file, uint64_t logicalbytes, uint32_t hunkbytes, const chd_codec_type (&compression)[4], chd_file &parent)
 *
 * @brief   -------------------------------------------------
 *            create - create a new file with a parent using an existing opened file handle
 *          -------------------------------------------------.
 *
 * @param [in,out]  file    The file.
 * @param   logicalbytes    The logicalbytes.
 * @param   hunkbytes       The hunkbytes.
 * @param   compression     The compression.
 * @param [in,out]  parent  The parent.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::create(
		util::random_read_write::ptr &&file,
		uint64_t logicalbytes,
		uint32_t hunkbytes,
		const chd_codec_type (&compression)[4],
		chd_file &parent)
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;
	else if (UNEXPECTED(!file))
		return std::errc::invalid_argument;

	// set the header parameters
	m_logicalbytes = logicalbytes;
	m_hunkbytes = hunkbytes;
	m_unitbytes = parent.unit_bytes();
	memcpy(m_compression, compression, sizeof(m_compression));
	m_parent = std::shared_ptr<chd_file>(std::shared_ptr<chd_file>(), &parent);

	// take ownership of the file
	m_file = std::move(file);
	return create_common();
}

/**
 * @fn  std::error_condition chd_file::create(std::string_view filename, uint64_t logicalbytes, uint32_t hunkbytes, uint32_t unitbytes, const chd_codec_type (&compression)[4])
 *
 * @brief   -------------------------------------------------
 *            create - create a new file with no parent using a filename
 *          -------------------------------------------------.
 *
 * @param   filename        Filename of the file.
 * @param   logicalbytes    The logicalbytes.
 * @param   hunkbytes       The hunkbytes.
 * @param   unitbytes       The unitbytes.
 * @param   compression     The compression.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::create(
		std::string_view filename,
		uint64_t logicalbytes,
		uint32_t hunkbytes,
		uint32_t unitbytes,
		const chd_codec_type (&compression)[4])
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;

	// create the new file
	util::core_file::ptr file;
	std::error_condition filerr = util::core_file::open(filename, OPEN_FLAG_READ | OPEN_FLAG_WRITE | OPEN_FLAG_CREATE, file);
	if (UNEXPECTED(filerr))
		return filerr;

	// create the file normally, then claim the file
	std::error_condition chderr = create(std::move(file), logicalbytes, hunkbytes, unitbytes, compression);

	// if an error happened, close and delete the file
	if (UNEXPECTED(chderr))
	{
		file.reset();
		osd_file::remove(std::string(filename)); // FIXME: allow osd_file to use std::string_view
	}
	return chderr;
}

/**
 * @fn  std::error_condition chd_file::create(std::string_view filename, uint64_t logicalbytes, uint32_t hunkbytes, const chd_codec_type (&compression)[4], chd_file &parent)
 *
 * @brief   -------------------------------------------------
 *            create - create a new file with a parent using a filename
 *          -------------------------------------------------.
 *
 * @param   filename        Filename of the file.
 * @param   logicalbytes    The logicalbytes.
 * @param   hunkbytes       The hunkbytes.
 * @param   compression     The compression.
 * @param [in,out]  parent  The parent.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::create(
		std::string_view filename,
		uint64_t logicalbytes,
		uint32_t hunkbytes,
		const chd_codec_type (&compression)[4],
		chd_file &parent)
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;

	// create the new file
	util::core_file::ptr file;
	std::error_condition filerr = util::core_file::open(filename, OPEN_FLAG_READ | OPEN_FLAG_WRITE | OPEN_FLAG_CREATE, file);
	if (UNEXPECTED(filerr))
		return filerr;

	// create the file normally, then claim the file
	std::error_condition chderr = create(std::move(file), logicalbytes, hunkbytes, compression, parent);

	// if an error happened, close and delete the file
	if (UNEXPECTED(chderr))
	{
		file.reset();
		osd_file::remove(std::string(filename)); // FIXME: allow osd_file to use std::string_view
	}
	return chderr;
}

/**
 * @fn  std::error_condition chd_file::open(std::string_view filename, bool writeable, chd_file *parent)
 *
 * @brief   -------------------------------------------------
 *            open - open an existing file for read or read/write
 *          -------------------------------------------------.
 *
 * @param   filename        Filename of the file.
 * @param   writeable       true if writeable.
 * @param [in,out]  parent  If non-null, the parent.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::open(
		std::string_view filename,
		bool writeable,
		chd_file *parent,
		const open_parent_func &open_parent)
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;

	// open the file
	const uint32_t openflags = writeable ? (OPEN_FLAG_READ | OPEN_FLAG_WRITE) : OPEN_FLAG_READ;
	util::core_file::ptr file;
	std::error_condition filerr = util::core_file::open(filename, openflags, file);
	if (UNEXPECTED(filerr))
		return filerr;

	// now open the CHD
	return open(std::move(file), writeable, parent, open_parent);
}

/**
 * @fn  std::error_condition chd_file::open(util::random_read_write::ptr &&file, bool writeable, chd_file *parent)
 *
 * @brief   -------------------------------------------------
 *            open - open an existing file for read or read/write
 *          -------------------------------------------------.
 *
 * @param [in,out]  file    The file.
 * @param   writeable       true if writeable.
 * @param [in,out]  parent  If non-null, the parent.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::open(
		util::random_read_write::ptr &&file,
		bool writeable,
		chd_file *parent,
		const open_parent_func &open_parent)
{
	// make sure we don't already have a file open
	if (UNEXPECTED(m_file))
		return error::ALREADY_OPEN;
	else if (UNEXPECTED(!file))
		return std::errc::invalid_argument;

	// open the file
	m_file = std::move(file);
	m_parent = std::shared_ptr<chd_file>(std::shared_ptr<chd_file>(), parent);
	m_cachehunk = ~0;
	return open_common(writeable, open_parent);
}

/**
 * @fn  void chd_file::close()
 *
 * @brief   -------------------------------------------------
 *            close - close a CHD file for access
 *          -------------------------------------------------.
 */

void chd_file::close()
{
#ifdef __EMSCRIPTEN__
	// Discpress: results from helper workers that are still coming are dropped
	if (m_wasm_rd > 0)
		wasm_rd_close(this);
	m_wasm_rd = -1;
	m_wasm_hold = false;
	std::vector<wasm_ahead_slot>().swap(m_wasm_slots);
	std::vector<uint8_t>().swap(m_wasm_buf);
	m_wasm_ring_mask = 0;
	std::vector<uint8_t>().swap(m_wasm_span);
	m_wasm_first = m_wasm_count = 0;
	m_wasm_scan = m_wasm_queued = 0;
#endif

	// reset file characteristics
	m_file.reset();
	m_allow_reads = false;
	m_allow_writes = false;

	// reset core parameters from the header
	m_version = HEADER_VERSION;
	m_logicalbytes = 0;
	m_mapoffset = 0;
	m_metaoffset = 0;
	m_hunkbytes = 0;
	m_hunkcount = 0;
	m_unitbytes = 0;
	m_unitcount = 0;
	std::fill(std::begin(m_compression), std::end(m_compression), 0);
	m_parent.reset();
	m_parent_missing = false;

	// reset key offsets within the header
	m_mapoffset_offset = 0;
	m_metaoffset_offset = 0;
	m_sha1_offset = 0;
	m_rawsha1_offset = 0;
	m_parentsha1_offset = 0;

	// reset map information
	m_mapentrybytes = 0;
	m_rawmap.clear();

	// reset compression management
	for (auto & elem : m_decompressor)
		elem.reset();
	m_compressed.clear();

	// reset caching
	m_cache.clear();
	m_cachehunk = ~0;
}

/**
 * @fn  std::error_condition chd_file::self_target(uint64_t hunknum, uint32_t &target) const noexcept
 *
 * @brief   -------------------------------------------------
 *            self_target - Discpress: find the hunk that holds the data of a hunk stored as a copy
 *            of hunk hunknum of this file. chdman only writes copies of hunks that hold data, so that
 *            is hunknum itself. Another writer's file may copy a copy: the chain is followed here,
 *            in a loop. 0.289 followed it by calling read_hunk again, so a map that makes a hunk a
 *            copy of itself, or of hunks that lead back to it (a damaged or crafted file),
 *            overflowed the stack. More steps than the file has hunks is such a circle: an error.
 *          -------------------------------------------------.
 */

std::error_condition chd_file::self_target(uint64_t hunknum, uint32_t &target) const noexcept
{
	for (uint32_t steps = 0; ; steps++)
	{
		if (UNEXPECTED(hunknum >= m_hunkcount))
			return std::error_condition(error::HUNK_OUT_OF_RANGE);
		uint64_t next;
		if (m_version >= 5)
		{
			uint8_t const *const rawmap = &m_rawmap[m_mapentrybytes * hunknum];
			if (rawmap[0] != COMPRESSION_SELF)
				break;
			next = get_u48be(&rawmap[4]);
		}
		else
		{
			uint8_t const *const rawmap = &m_rawmap[16 * hunknum];
			if ((rawmap[15] & V34_MAP_ENTRY_FLAG_TYPE_MASK) != V34_MAP_ENTRY_TYPE_SELF_HUNK)
				break;
			next = get_u64be(&rawmap[0]);
		}
		if (UNEXPECTED(steps >= m_hunkcount))
			return std::error_condition(error::INVALID_DATA);
		hunknum = next;
	}
	target = uint32_t(hunknum);
	return std::error_condition();
}

std::error_condition chd_file::codec_process_hunk(uint32_t hunknum)
{
	// punt if no file
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// return an error if out of range
	if (UNEXPECTED(hunknum >= m_hunkcount))
		return std::error_condition(error::HUNK_OUT_OF_RANGE);

	// wrap this for clean reporting
	try
	{
		// get a pointer to the map entry
		switch (m_version)
		{
		// v3/v4 map entries
		case 3:
		case 4:
			{
				uint8_t const *const rawmap = &m_rawmap[size_t(16) * hunknum];
				uint64_t const blockoffs = get_u64be(&rawmap[0]);
				switch (rawmap[15] & V34_MAP_ENTRY_FLAG_TYPE_MASK)
				{
				case V34_MAP_ENTRY_TYPE_COMPRESSED:
					{
						uint32_t const blocklen = get_u16be(&rawmap[12]) | (uint32_t(rawmap[14]) << 16);
						// Discpress: more than the buffer holds, or no codec in slot 0 (a damaged or crafted map)
						if (UNEXPECTED(blocklen > m_compressed.size() || !m_decompressor[0]))
							return std::error_condition(error::INVALID_DATA);
						std::error_condition err = file_read(blockoffs, &m_compressed[0], blocklen);
						if (UNEXPECTED(err))
							return err;
						m_decompressor[0]->process(&m_compressed[0], blocklen);
						return std::error_condition();
					}

				case V34_MAP_ENTRY_TYPE_UNCOMPRESSED:
				case V34_MAP_ENTRY_TYPE_MINI:
					return std::error_condition(error::UNSUPPORTED_FORMAT);

				case V34_MAP_ENTRY_TYPE_SELF_HUNK:
					{
						// Discpress: a copy of another hunk of this file (see self_target)
						uint32_t target;
						std::error_condition const err = self_target(blockoffs, target);
						if (UNEXPECTED(err))
							return err;
						return codec_process_hunk(target);
					}

				case V34_MAP_ENTRY_TYPE_PARENT_HUNK:
					if (UNEXPECTED(m_parent_missing || !m_parent)) // Discpress: or a map that names a parent the header doesn't (damaged)
						return std::error_condition(error::REQUIRES_PARENT);
					return m_parent->codec_process_hunk(blockoffs);
				}
			}
			break;

		// v5 map entries
		case 5:
			{
				if (UNEXPECTED(!compressed()))
					return std::error_condition(error::UNSUPPORTED_FORMAT);

				// compressed case
				uint8_t const *const rawmap = &m_rawmap[size_t(m_mapentrybytes) * hunknum];
				uint32_t const blocklen = get_u24be(&rawmap[1]);
				uint64_t const blockoffs = get_u48be(&rawmap[4]);
				switch (rawmap[0])
				{
				case COMPRESSION_TYPE_0:
				case COMPRESSION_TYPE_1:
				case COMPRESSION_TYPE_2:
				case COMPRESSION_TYPE_3:
					{
						// Discpress: more than the buffer holds, or unused codec slot (a damaged or crafted map)
						if (UNEXPECTED(blocklen > m_compressed.size() || !m_decompressor[rawmap[0]]))
							return std::error_condition(error::INVALID_DATA);
						std::error_condition err = file_read(blockoffs, &m_compressed[0], blocklen);
						if (UNEXPECTED(err))
							return err;
						auto &decompressor = *m_decompressor[rawmap[0]];
						decompressor.process(&m_compressed[0], blocklen);
						return std::error_condition();
					}

				case COMPRESSION_NONE:
					return std::error_condition(error::UNSUPPORTED_FORMAT);

				case COMPRESSION_SELF:
					{
						// Discpress: a copy of another hunk of this file (see self_target)
						uint32_t target;
						std::error_condition const err = self_target(blockoffs, target);
						if (UNEXPECTED(err))
							return err;
						return codec_process_hunk(target);
					}

				case COMPRESSION_PARENT:
					if (UNEXPECTED(m_parent_missing || !m_parent)) // Discpress: or a map that names a parent the header doesn't (damaged)
						return std::error_condition(error::REQUIRES_PARENT);
					return m_parent->codec_process_hunk(blockoffs / (m_parent->hunk_bytes() / m_parent->unit_bytes()));
				}
				break;
			}
		}

		// if we get here, the map contained an unsupported block type
		return std::error_condition(error::INVALID_DATA);
	}
	catch (std::error_condition const &err)
	{
		// just return errors
		return err;
	}
}

/**
 * @fn  std::error_condition chd_file::read_hunk(uint32_t hunknum, void *buffer)
 *
 * @brief   -------------------------------------------------
 *            read - read a single hunk from the CHD file
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_NOT_OPEN             Thrown when a chderr not open error condition occurs.
 * @exception   CHDERR_HUNK_OUT_OF_RANGE    Thrown when a chderr hunk out of range error
 *                                          condition occurs.
 * @exception   CHDERR_DECOMPRESSION_ERROR  Thrown when a chderr decompression error error
 *                                          condition occurs.
 * @exception   CHDERR_REQUIRES_PARENT      Thrown when a chderr requires parent error condition
 *                                          occurs.
 * @exception   CHDERR_READ_ERROR           Thrown when a chderr read error error condition
 *                                          occurs.
 *
 * @param   hunknum         The hunknum.
 * @param [in,out]  buffer  If non-null, the buffer.
 *
 * @return  An error condition.
 */

std::error_condition chd_file::read_hunk(uint32_t hunknum, void *buffer)
{
	// punt if no file
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// return an error if out of range
	if (UNEXPECTED(hunknum >= m_hunkcount))
		return std::error_condition(error::HUNK_OUT_OF_RANGE);

	auto *const dest = reinterpret_cast<uint8_t *>(buffer);

	// wrap this for clean reporting
	try
	{
		// get a pointer to the map entry
		switch (m_version)
		{
		// v3/v4 map entries
		case 3:
		case 4:
			{
				uint8_t const *const rawmap = &m_rawmap[size_t(16) * hunknum];
				uint64_t const blockoffs = get_u64be(&rawmap[0]);
				util::crc32_t const blockcrc = get_u32be(&rawmap[8]);
				bool const nocrc = rawmap[15] & V34_MAP_ENTRY_FLAG_NO_CRC;
				switch (rawmap[15] & V34_MAP_ENTRY_FLAG_TYPE_MASK)
				{
				case V34_MAP_ENTRY_TYPE_COMPRESSED:
					{
						uint32_t const blocklen = get_u16be(&rawmap[12]) | (uint32_t(rawmap[14]) << 16);
						// Discpress: more than the buffer holds, or no codec in slot 0 (a damaged or crafted map)
						if (UNEXPECTED(blocklen > m_compressed.size() || !m_decompressor[0]))
							return std::error_condition(error::INVALID_DATA);
						std::error_condition err = file_read(blockoffs, &m_compressed[0], blocklen);
						if (UNEXPECTED(err))
							return err;
						m_decompressor[0]->decompress(&m_compressed[0], blocklen, dest, m_hunkbytes);
						if (UNEXPECTED(!nocrc && (util::crc32_creator::simple(dest, m_hunkbytes) != blockcrc)))
							return std::error_condition(error::DECOMPRESSION_ERROR);
						return std::error_condition();
					}

				case V34_MAP_ENTRY_TYPE_UNCOMPRESSED:
					{
						std::error_condition err = file_read(blockoffs, dest, m_hunkbytes);
						if (UNEXPECTED(err))
							return err;
						if (UNEXPECTED(!nocrc && (util::crc32_creator::simple(dest, m_hunkbytes) != blockcrc)))
							return std::error_condition(error::DECOMPRESSION_ERROR);
						return std::error_condition();
					}

				case V34_MAP_ENTRY_TYPE_MINI:
					put_u64be(dest, blockoffs);
					for (uint32_t bytes = 8; bytes < m_hunkbytes; bytes++)
						dest[bytes] = dest[bytes - 8];
					if (UNEXPECTED(!nocrc && (util::crc32_creator::simple(dest, m_hunkbytes) != blockcrc)))
						return std::error_condition(error::DECOMPRESSION_ERROR);
					return std::error_condition();

				case V34_MAP_ENTRY_TYPE_SELF_HUNK:
					{
						// Discpress: a copy of another hunk of this file (see self_target)
						uint32_t target;
						std::error_condition const err = self_target(blockoffs, target);
						if (UNEXPECTED(err))
							return err;
						return read_hunk(target, dest);
					}

				case V34_MAP_ENTRY_TYPE_PARENT_HUNK:
					if (UNEXPECTED(m_parent_missing || !m_parent)) // Discpress: or a map that names a parent the header doesn't (damaged)
						return std::error_condition(error::REQUIRES_PARENT);
					return m_parent->read_hunk(blockoffs, dest);
				}
			}
			break;

		// v5 map entries
		case 5:
			{
				uint8_t const *const rawmap = &m_rawmap[size_t(m_mapentrybytes) * hunknum];

				if (!compressed())
				{
					// uncompressed case
					uint64_t const blockoffs = mulu_32x32(get_u32be(rawmap), m_hunkbytes);
					if (blockoffs != 0)
						return file_read(blockoffs, dest, m_hunkbytes);
					else if (UNEXPECTED(m_parent_missing))
						return std::error_condition(error::REQUIRES_PARENT);
					else if (m_parent)
						return m_parent->read_hunk(hunknum, dest);
					else
						memset(dest, 0, m_hunkbytes);
					return std::error_condition();
				}
				else
				{
					// compressed case
					uint32_t const blocklen = get_u24be(&rawmap[1]);
					uint64_t const blockoffs = get_u48be(&rawmap[4]);
					util::crc16_t const blockcrc = get_u16be(&rawmap[10]);
					switch (rawmap[0])
					{
					case COMPRESSION_TYPE_0:
					case COMPRESSION_TYPE_1:
					case COMPRESSION_TYPE_2:
					case COMPRESSION_TYPE_3:
						{
#ifdef __EMSCRIPTEN__
							// Discpress: the read-ahead may have it (see wasm_read_ahead; lossless codecs only)
							if (wasm_read_checked(hunknum, dest))
								return std::error_condition();
							if (wasm_read_cached(hunknum, rawmap[0], dest))
								return (util::crc16_creator::simple(dest, m_hunkbytes) != blockcrc) ? std::error_condition(error::DECOMPRESSION_ERROR) : std::error_condition();
#endif
							// Discpress: more than the buffer holds, or unused codec slot (a damaged or crafted map)
							if (UNEXPECTED(blocklen > m_compressed.size() || !m_decompressor[rawmap[0]]))
								return std::error_condition(error::INVALID_DATA);
							std::error_condition err = file_read(blockoffs, &m_compressed[0], blocklen);
							if (UNEXPECTED(err))
								return err;
							auto &decompressor = *m_decompressor[rawmap[0]];
							decompressor.decompress(&m_compressed[0], blocklen, dest, m_hunkbytes);
							util::crc16_t const calculated = !decompressor.lossy()
									? util::crc16_creator::simple(dest, m_hunkbytes)
									: util::crc16_creator::simple(&m_compressed[0], blocklen);
							if (UNEXPECTED(calculated != blockcrc))
								return std::error_condition(error::DECOMPRESSION_ERROR);
							return std::error_condition();
						}

					case COMPRESSION_NONE:
						{
#ifdef __EMSCRIPTEN__
							// Discpress: the read-ahead may have read it already
							if (wasm_read_checked(hunknum, dest))
								return std::error_condition();
							if (!wasm_read_cached(hunknum, rawmap[0], dest))
#endif
							{
							std::error_condition err = file_read(blockoffs, dest, m_hunkbytes);
							if (UNEXPECTED(err))
								return err;
							}
							if (UNEXPECTED(util::crc16_creator::simple(dest, m_hunkbytes) != blockcrc))
								return std::error_condition(error::DECOMPRESSION_ERROR);
							return std::error_condition();
						}

					case COMPRESSION_SELF:
						{
							// Discpress: a copy of another hunk of this file (see self_target)
#ifdef __EMSCRIPTEN__
							if (wasm_read_checked(hunknum, dest))
								return std::error_condition();
#endif
							uint32_t target;
							std::error_condition const err = self_target(blockoffs, target);
							if (UNEXPECTED(err))
								return err;
							return read_hunk(target, dest);
						}

					case COMPRESSION_PARENT:
						if (UNEXPECTED(m_parent_missing || !m_parent)) // Discpress: or a map that names a parent the header doesn't (damaged)
							return std::error_condition(error::REQUIRES_PARENT);
						return m_parent->read_bytes(blockoffs * m_parent->unit_bytes(), dest, m_hunkbytes);
					}
				}
				break;
			}
		}

		// if we get here, the map contained an unsupported block type
		return std::error_condition(error::INVALID_DATA);
	}
	catch (std::error_condition const &err)
	{
		// just return errors
		return err;
	}
}

/**
 * @fn  std::error_condition chd_file::write_hunk(uint32_t hunknum, const void *buffer)
 *
 * @brief   -------------------------------------------------
 *            write - write a single hunk to the CHD file
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_NOT_OPEN             Thrown when a chderr not open error condition occurs.
 * @exception   CHDERR_HUNK_OUT_OF_RANGE    Thrown when a chderr hunk out of range error
 *                                          condition occurs.
 * @exception   CHDERR_FILE_NOT_WRITEABLE   Thrown when a chderr file not writeable error
 *                                          condition occurs.
 *
 * @param   hunknum The hunknum.
 * @param   buffer  The buffer.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::write_hunk(uint32_t hunknum, const void *buffer)
{
	// punt if no file
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// return an error if out of range
	if (UNEXPECTED(hunknum >= m_hunkcount))
		return std::error_condition(error::HUNK_OUT_OF_RANGE);

	// if not writeable, fail
	if (UNEXPECTED(!m_allow_writes))
		return std::error_condition(error::FILE_NOT_WRITEABLE);

	// uncompressed writes only via this interface
	if (UNEXPECTED(compressed()))
		return std::error_condition(error::FILE_NOT_WRITEABLE);

	// see if we have allocated the space on disk for this hunk
	uint8_t *const rawmap = &m_rawmap[hunknum * 4];
	uint32_t rawentry = get_u32be(rawmap);

	// if not, allocate one now
	if (rawentry == 0)
	{
		// first make sure we need to allocate it
		bool all_zeros = true;
		const auto *scan = reinterpret_cast<const uint32_t *>(buffer);
		for (uint32_t index = 0; index < m_hunkbytes / 4; index++)
		{
			if (scan[index] != 0)
			{
				all_zeros = false;
				break;
			}
		}

		// if it's all zeros, do nothing more
		if (all_zeros)
			return std::error_condition();

		// wrap this for clean reporting
		try
		{
			// append new data to the end of the file, aligning the first chunk
			rawentry = file_append(buffer, m_hunkbytes, m_hunkbytes) / m_hunkbytes;
		}
		catch (std::error_condition const &err)
		{
			// just return errors
			return err;
		}

		// write the map entry back
		put_u32be(rawmap, rawentry);
		std::error_condition err = file_write(m_mapoffset + hunknum * 4, rawmap, 4);
		if (UNEXPECTED(err))
			return err;

		// update the cached hunk if we just wrote it
		if (hunknum == m_cachehunk && buffer != &m_cache[0])
			memcpy(&m_cache[0], buffer, m_hunkbytes);

		return std::error_condition();
	}
	else
	{
		// otherwise, just overwrite
		return file_write(uint64_t(rawentry) * uint64_t(m_hunkbytes), buffer, m_hunkbytes);
	}
}

/**
 * @fn  std::error_condition chd_file::read_units(uint64_t unitnum, void *buffer, uint32_t count)
 *
 * @brief   -------------------------------------------------
 *            read_units - read the given number of units from the CHD
 *          -------------------------------------------------.
 *
 * @param   unitnum         The unitnum.
 * @param [in,out]  buffer  If non-null, the buffer.
 * @param   count           Number of.
 *
 * @return  The units.
 */

std::error_condition chd_file::read_units(uint64_t unitnum, void *buffer, uint32_t count)
{
	return read_bytes(unitnum * uint64_t(m_unitbytes), buffer, count * m_unitbytes);
}

/**
 * @fn  std::error_condition chd_file::write_units(uint64_t unitnum, const void *buffer, uint32_t count)
 *
 * @brief   -------------------------------------------------
 *            write_units - write the given number of units to the CHD
 *          -------------------------------------------------.
 *
 * @param   unitnum The unitnum.
 * @param   buffer  The buffer.
 * @param   count   Number of.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::write_units(uint64_t unitnum, const void *buffer, uint32_t count)
{
	return write_bytes(unitnum * uint64_t(m_unitbytes), buffer, count * m_unitbytes);
}

/**
 * @fn  std::error_condition chd_file::read_bytes(uint64_t offset, void *buffer, uint32_t bytes)
 *
 * @brief   -------------------------------------------------
 *            read_bytes - read from the CHD at a byte level, using the cache to handle partial
 *            hunks
 *          -------------------------------------------------.
 *
 * @param   offset          The offset.
 * @param [in,out]  buffer  If non-null, the buffer.
 * @param   bytes           The bytes.
 *
 * @return  The bytes.
 */

std::error_condition chd_file::read_bytes(uint64_t offset, void *buffer, uint32_t bytes)
{
	// iterate over hunks
	uint32_t const first_hunk = offset / m_hunkbytes;
	uint32_t const last_hunk = (offset + bytes - 1) / m_hunkbytes;
	auto *dest = reinterpret_cast<uint8_t *>(buffer);
	for (uint32_t curhunk = first_hunk; curhunk <= last_hunk; curhunk++)
	{
		// determine start/end boundaries
		uint32_t const startoffs = (curhunk == first_hunk) ? (offset % m_hunkbytes) : 0;
		uint32_t const endoffs = (curhunk == last_hunk) ? ((offset + bytes - 1) % m_hunkbytes) : (m_hunkbytes - 1);

		if ((startoffs == 0) && (endoffs == m_hunkbytes - 1) && (curhunk != m_cachehunk))
		{
			// if it's a full block, just read directly from disk unless it's the cached hunk
			std::error_condition err = read_hunk(curhunk, dest);
			if (UNEXPECTED(err))
				return err;
		}
		else
		{
			// otherwise, read from the cache
			if (curhunk != m_cachehunk)
			{
				std::error_condition err = read_hunk(curhunk, &m_cache[0]);
				if (UNEXPECTED(err))
					return err;
				m_cachehunk = curhunk;
			}
			memcpy(dest, &m_cache[startoffs], endoffs + 1 - startoffs);
		}

		// advance
		dest += endoffs + 1 - startoffs;
	}
	return std::error_condition();
}

/**
 * @fn  std::error_condition chd_file::write_bytes(uint64_t offset, const void *buffer, uint32_t bytes)
 *
 * @brief   -------------------------------------------------
 *            write_bytes - write to the CHD at a byte level, using the cache to handle partial
 *            hunks
 *          -------------------------------------------------.
 *
 * @param   offset  The offset.
 * @param   buffer  The buffer.
 * @param   bytes   The bytes.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::write_bytes(uint64_t offset, const void *buffer, uint32_t bytes)
{
	// iterate over hunks
	uint32_t const first_hunk = offset / m_hunkbytes;
	uint32_t const last_hunk = (offset + bytes - 1) / m_hunkbytes;
	auto const *source = reinterpret_cast<uint8_t const *>(buffer);
	for (uint32_t curhunk = first_hunk; curhunk <= last_hunk; curhunk++)
	{
		// determine start/end boundaries
		uint32_t const startoffs = (curhunk == first_hunk) ? (offset % m_hunkbytes) : 0;
		uint32_t const endoffs = (curhunk == last_hunk) ? ((offset + bytes - 1) % m_hunkbytes) : (m_hunkbytes - 1);

		std::error_condition err;
		if ((startoffs == 0) && (endoffs == m_hunkbytes - 1) && (curhunk != m_cachehunk))
		{
			// if it's a full block, just write directly to disk unless it's the cached hunk
			err = write_hunk(curhunk, source);
		}
		else
		{
			// otherwise, write from the cache
			if (curhunk != m_cachehunk)
			{
				err = read_hunk(curhunk, &m_cache[0]);
				if (UNEXPECTED(err))
					return err;
				m_cachehunk = curhunk;
			}
			memcpy(&m_cache[startoffs], source, endoffs + 1 - startoffs);
			err = write_hunk(curhunk, &m_cache[0]);
		}

		// handle errors and advance
		if (UNEXPECTED(err))
			return err;
		source += endoffs + 1 - startoffs;
	}
	return std::error_condition();
}

/**
 * @fn  std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::string &output)
 *
 * @brief   -------------------------------------------------
 *            read_metadata - read the indexed metadata of the given type
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_METADATA_NOT_FOUND   Thrown when a chderr metadata not found error
 *                                          condition occurs.
 *
 * @param   searchtag       The searchtag.
 * @param   searchindex     The searchindex.
 * @param [in,out]  output  The output.
 *
 * @return  An error condition.
 */

std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::string &output)
{
	// if we didn't find it, just return
	metadata_entry metaentry;
	if (std::error_condition err = metadata_find(searchtag, searchindex, metaentry))
		return err;

	// read the metadata
	try { output.assign(metaentry.length, '\0'); }
	catch (std::bad_alloc const &) { return std::errc::not_enough_memory; }
	return file_read(metaentry.offset + METADATA_HEADER_SIZE, &output[0], metaentry.length);
}

/**
 * @fn  std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::vector<uint8_t> &output)
 *
 * @brief   Reads a metadata.
 *
 * @exception   CHDERR_METADATA_NOT_FOUND   Thrown when a chderr metadata not found error
 *                                          condition occurs.
 *
 * @param   searchtag       The searchtag.
 * @param   searchindex     The searchindex.
 * @param [in,out]  output  The output.
 *
 * @return  An error condition.
 */

std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::vector<uint8_t> &output)
{
	// if we didn't find it, just return
	metadata_entry metaentry;
	if (std::error_condition err = metadata_find(searchtag, searchindex, metaentry))
		return err;

	// read the metadata
	try { output.resize(metaentry.length); }
	catch (std::bad_alloc const &) { return std::errc::not_enough_memory; }
	return file_read(metaentry.offset + METADATA_HEADER_SIZE, &output[0], metaentry.length);
}

/**
 * @fn  std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, void *output, uint32_t outputlen, uint32_t &resultlen)
 *
 * @brief   Reads a metadata.
 *
 * @exception   CHDERR_METADATA_NOT_FOUND   Thrown when a chderr metadata not found error
 *                                          condition occurs.
 *
 * @param   searchtag           The searchtag.
 * @param   searchindex         The searchindex.
 * @param [in,out]  output      If non-null, the output.
 * @param   outputlen           The outputlen.
 * @param [in,out]  resultlen   The resultlen.
 *
 * @return  An error condition.
 */

std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, void *output, uint32_t outputlen, uint32_t &resultlen)
{
	// if we didn't find it, just return
	metadata_entry metaentry;
	if (std::error_condition err = metadata_find(searchtag, searchindex, metaentry))
		return err;

	// read the metadata
	resultlen = metaentry.length;
	return file_read(metaentry.offset + METADATA_HEADER_SIZE, output, std::min(outputlen, resultlen));
}

/**
 * @fn  std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::vector<uint8_t> &output, chd_metadata_tag &resulttag, uint8_t &resultflags)
 *
 * @brief   Reads a metadata.
 *
 * @exception   CHDERR_METADATA_NOT_FOUND   Thrown when a chderr metadata not found error
 *                                          condition occurs.
 *
 * @param   searchtag           The searchtag.
 * @param   searchindex         The searchindex.
 * @param [in,out]  output      The output.
 * @param [in,out]  resulttag   The resulttag.
 * @param [in,out]  resultflags The resultflags.
 *
 * @return  An error condition.
 */

std::error_condition chd_file::read_metadata(chd_metadata_tag searchtag, uint32_t searchindex, std::vector<uint8_t> &output, chd_metadata_tag &resulttag, uint8_t &resultflags)
{
	std::error_condition err;

	// if we didn't find it, just return
	metadata_entry metaentry;
	err = metadata_find(searchtag, searchindex, metaentry);
	if (err)
		return err;

	// read the metadata (Discpress: avoid &output[0] UB when length is 0)
	try { output.resize(metaentry.length); }
	catch (std::bad_alloc const &) { return std::errc::not_enough_memory; }
	if (metaentry.length > 0)
	{
		err = file_read(metaentry.offset + METADATA_HEADER_SIZE, output.data(), metaentry.length);
		if (UNEXPECTED(err))
			return err;
	}
	resulttag = metaentry.metatag;
	resultflags = metaentry.flags;
	return std::error_condition();
}

/**
 * @fn  std::error_condition chd_file::write_metadata(chd_metadata_tag metatag, uint32_t metaindex, const void *inputbuf, uint32_t inputlen, uint8_t flags)
 *
 * @brief   -------------------------------------------------
 *            write_metadata - write the indexed metadata of the given type
 *          -------------------------------------------------.
 *
 * @param   metatag     The metatag.
 * @param   metaindex   The metaindex.
 * @param   inputbuf    The inputbuf.
 * @param   inputlen    The inputlen.
 * @param   flags       The flags.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::write_metadata(chd_metadata_tag metatag, uint32_t metaindex, const void *inputbuf, uint32_t inputlen, uint8_t flags)
{
	// must write at least 1 byte and no more than 16MB
	if (UNEXPECTED((inputlen < 1) || (inputlen >= 16 * 1024 * 1024)))
		return std::error_condition(std::errc::invalid_argument);

	// find the entry if it already exists
	metadata_entry metaentry;
	bool finished = false;
	std::error_condition err = metadata_find(metatag, metaindex, metaentry);
	if (!err)
	{
		if (inputlen <= metaentry.length)
		{
			// if the new data fits over the old data, just overwrite
			err = file_write(metaentry.offset + METADATA_HEADER_SIZE, inputbuf, inputlen);
			if (UNEXPECTED(err))
				return err;

			// if the lengths don't match, we need to update the length in our header
			if (inputlen != metaentry.length)
			{
				uint8_t length[3];
				put_u24be(length, inputlen);
				err = file_write(metaentry.offset + 5, length, sizeof(length));
				if (UNEXPECTED(err))
					return err;
			}

			// indicate we did everything
			finished = true;
		}
		else
		{
			// if it doesn't fit, unlink the current entry
			err = metadata_set_previous_next(metaentry.prev, metaentry.next);
			if (UNEXPECTED(err))
				return err;
		}
	}
	else if (UNEXPECTED(err != error::METADATA_NOT_FOUND))
	{
		return err;
	}

	// wrap this for clean reporting
	try
	{
		// if not yet done, create a new entry and append
		if (!finished)
		{
			// now build us a new entry
			uint8_t raw_meta_header[METADATA_HEADER_SIZE];
			put_u32be(&raw_meta_header[0], metatag);
			raw_meta_header[4] = flags;
			put_u24be(&raw_meta_header[5], inputlen & 0x00ffffff);
			put_u64be(&raw_meta_header[8], 0);

			// append the new header, then the data
			uint64_t offset = file_append(raw_meta_header, sizeof(raw_meta_header));
			file_append(inputbuf, inputlen);

			// set the previous entry to point to us
			err = metadata_set_previous_next(metaentry.prev, offset);
			if (UNEXPECTED(err))
				return err;
		}

		// update the hash
		metadata_update_hash();
		return std::error_condition();
	}
	catch (std::error_condition const &err)
	{
		// return any errors
		return err;
	}
	catch (std::bad_alloc const &)
	{
		return std::errc::not_enough_memory;
	}
}

/**
 * @fn  std::error_condition chd_file::delete_metadata(chd_metadata_tag metatag, uint32_t metaindex)
 *
 * @brief   -------------------------------------------------
 *            delete_metadata - remove the given metadata from the list
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_METADATA_NOT_FOUND   Thrown when a chderr metadata not found error
 *                                          condition occurs.
 *
 * @param   metatag     The metatag.
 * @param   metaindex   The metaindex.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::delete_metadata(chd_metadata_tag metatag, uint32_t metaindex)
{
	// find the entry
	metadata_entry metaentry;
	if (std::error_condition err = metadata_find(metatag, metaindex, metaentry))
		return err;

	// point the previous to the next, unlinking us
	return metadata_set_previous_next(metaentry.prev, metaentry.next);
}

/**
 * @fn  std::error_condition chd_file::clone_all_metadata(chd_file &source)
 *
 * @brief   -------------------------------------------------
 *            clone_all_metadata - clone the metadata from one CHD to a second
 *          -------------------------------------------------.
 *
 * @exception   err Thrown when an error error condition occurs.
 *
 * @param [in,out]  source  Another instance to copy.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::clone_all_metadata(chd_file &source)
{
	// iterate over metadata entries in the source
	std::vector<uint8_t> filedata;
	metadata_entry metaentry;
	metaentry.metatag = 0;
	metaentry.length = 0;
	metaentry.next = 0;
	metaentry.flags = 0;
	std::error_condition err;
	for (err = source.metadata_find(CHDMETATAG_WILDCARD, 0, metaentry); !err; err = source.metadata_find(CHDMETATAG_WILDCARD, 0, metaentry, true))
	{
		// read the metadata item
		try { filedata.resize(metaentry.length); }
		catch (std::bad_alloc const &) { return std::errc::not_enough_memory; }
		err = source.file_read(metaentry.offset + METADATA_HEADER_SIZE, &filedata[0], metaentry.length);
		if (UNEXPECTED(err))
			return err;

		// write it to the destination
		err = write_metadata(metaentry.metatag, (uint32_t)-1, &filedata[0], metaentry.length, metaentry.flags);
		if (UNEXPECTED(err))
			return err;
	}
	if (err == error::METADATA_NOT_FOUND)
		return std::error_condition();
	else
		return err;
}

/**
 * @fn  util::sha1_t chd_file::compute_overall_sha1(sha1_t rawsha1)
 *
 * @brief   -------------------------------------------------
 *            compute_overall_sha1 - iterate through the metadata and compute the overall hash of
 *            the CHD file
 *          -------------------------------------------------.
 *
 * @param   rawsha1 The first rawsha.
 *
 * @return  The calculated overall sha 1.
 */

util::sha1_t chd_file::compute_overall_sha1(util::sha1_t rawsha1)
{
	// only works for v4 and above
	if (m_version < 4)
		return rawsha1;

	// iterate over metadata
	std::vector<uint8_t> filedata;
	std::vector<metadata_hash> hasharray;
	metadata_entry metaentry;
	std::error_condition err;
	for (err = metadata_find(CHDMETATAG_WILDCARD, 0, metaentry); !err; err = metadata_find(CHDMETATAG_WILDCARD, 0, metaentry, true))
	{
		// if not checksumming, continue
		if (!(metaentry.flags & CHD_MDFLAGS_CHECKSUM))
			continue;

		// allocate memory and read the data
		filedata.resize(metaentry.length);
		err = file_read(metaentry.offset + METADATA_HEADER_SIZE, &filedata[0], metaentry.length);
		if (UNEXPECTED(err))
			throw err;

		// create an entry for this metadata and add it
		metadata_hash hashentry;
		put_u32be(hashentry.tag, metaentry.metatag);
		hashentry.sha1 = util::sha1_creator::simple(&filedata[0], metaentry.length);
		hasharray.push_back(hashentry);
	}
	if (err != error::METADATA_NOT_FOUND)
		throw err;

	// sort the array
	if (!hasharray.empty())
		qsort(&hasharray[0], hasharray.size(), sizeof(hasharray[0]), metadata_hash_compare);

	// read the raw data hash from our header and start a new SHA1 with that data
	util::sha1_creator overall_sha1;
	overall_sha1.append(&rawsha1, sizeof(rawsha1));
	if (!hasharray.empty())
		overall_sha1.append(&hasharray[0], hasharray.size() * sizeof(hasharray[0]));
	return overall_sha1.finish();
}

/**
 * @fn  std::error_condition chd_file::codec_configure(chd_codec_type codec, int param, void *config)
 *
 * @brief   -------------------------------------------------
 *            codec_config - set internal codec parameters
 *          -------------------------------------------------.
 *
 * @param   codec           The codec.
 * @param   param           The parameter.
 * @param [in,out]  config  If non-null, the configuration.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::codec_configure(chd_codec_type codec, int param, void *config)
{
	// wrap this for clean reporting
	try
	{
		// find the codec and call its configuration
		for (int codecnum = 0; codecnum < std::size(m_compression); codecnum++)
			if (m_compression[codecnum] == codec)
			{
				m_decompressor[codecnum]->configure(param, config);
				return std::error_condition();
			}
		return std::errc::invalid_argument;
	}
	catch (std::error_condition const &err)
	{
		// return any errors
		return err;
	}
}

/**
 * @fn  const char *chd_file::error_string(chd_error err)
 *
 * @brief   -------------------------------------------------
 *            error_string - return an error string for the given CHD error
 *          -------------------------------------------------.
 *
 * @param   err The error.
 *
 * @return  null if it fails, else a char*.
 */

std::error_category const &chd_category() noexcept
{
	class chd_category_impl : public std::error_category
	{
		virtual char const *name() const noexcept override { return "chd"; }

		virtual std::string message(int condition) const override
		{
			using namespace std::literals;
			static std::string_view const s_messages[] = {
					"No error"sv,
					"No drive interface"sv,
					"File not open"sv,
					"File already open"sv,
					"Invalid file"sv,
					"Invalid data"sv,
					"Requires parent"sv,
					"File not writeable"sv,
					"Codec error"sv,
					"Invalid parent"sv,
					"Hunk out of range"sv,
					"Decompression error"sv,
					"Compression error"sv,
					"Can't verify file"sv,
					"Can't find metadata"sv,
					"Invalid metadata size"sv,
					"Mismatched DIFF and CHD or unsupported CHD version"sv,
					"Incomplete verify"sv,
					"Invalid metadata"sv,
					"Invalid state"sv,
					"Operation pending"sv,
					"Unsupported format"sv,
					"Unknown compression type"sv,
					"Currently examining parent"sv,
					"Currently compressing"sv };
			if ((0 <= condition) && (std::size(s_messages) > condition))
				return std::string(s_messages[condition]);
			else
				return "Unknown error"s;
		}
	};
	static chd_category_impl const s_chd_category_instance;
	return s_chd_category_instance;
}



//**************************************************************************
//  INTERNAL HELPERS
//**************************************************************************

/**
 * @fn  uint32_t chd_file::guess_unitbytes()
 *
 * @brief   -------------------------------------------------
 *            guess_unitbytes - for older CHD formats, take a guess at the bytes/unit based on
 *            metadata
 *          -------------------------------------------------.
 *
 * @return  An uint32_t.
 */

uint32_t chd_file::guess_unitbytes()
{
	// look for hard disk metadata; if found, then the unit size == sector size
	std::string metadata;
	int i0, i1, i2, i3;
	if (!read_metadata(HARD_DISK_METADATA_TAG, 0, metadata) && sscanf(metadata.c_str(), HARD_DISK_METADATA_FORMAT, &i0, &i1, &i2, &i3) == 4 && i3 > 0)
		return i3;

	// look for CD-ROM metadata; if found, then the unit size == CD frame size
	if (!read_metadata(CDROM_OLD_METADATA_TAG, 0, metadata) ||
		!read_metadata(CDROM_TRACK_METADATA_TAG, 0, metadata) ||
		!read_metadata(CDROM_TRACK_METADATA2_TAG, 0, metadata) ||
		!read_metadata(GDROM_OLD_METADATA_TAG, 0, metadata) ||
		!read_metadata(GDROM_TRACK_METADATA_TAG, 0, metadata))
		return cdrom_file::FRAME_SIZE;

	// otherwise, just map 1:1 with the hunk size
	return m_hunkbytes;
}

/**
 * @fn  void chd_file::parse_v3_header(uint8_t *rawheader, sha1_t &parentsha1)
 *
 * @brief   -------------------------------------------------
 *            parse_v3_header - parse the header from a v3 file and configure core parameters
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_FILE         Thrown when a chderr invalid file error condition
 *                                          occurs.
 * @exception   CHDERR_UNKNOWN_COMPRESSION  Thrown when a chderr unknown compression error
 *                                          condition occurs.
 *
 * @param [in,out]  rawheader   If non-null, the rawheader.
 * @param [in,out]  parentsha1  The first parentsha.
 */

void chd_file::parse_v3_header(uint8_t *rawheader, util::sha1_t &parentsha1)
{
	// verify header length
	if (UNEXPECTED(get_u32be(&rawheader[8]) != V3_HEADER_SIZE))
		throw std::error_condition(error::INVALID_FILE);

	// extract core info
	m_logicalbytes = get_u64be(&rawheader[28]);
	m_mapoffset = 120;
	m_metaoffset = get_u64be(&rawheader[36]);
	m_hunkbytes = get_u32be(&rawheader[76]);
	m_hunkcount = get_u32be(&rawheader[24]);
	if (UNEXPECTED(m_hunkbytes == 0 || m_hunkcount == 0))
		throw std::error_condition(error::INVALID_FILE);

	// extract parent SHA-1
	uint32_t flags = get_u32be(&rawheader[16]);
	m_allow_writes = (flags & 2) == 0;

	// determine compression
	switch (get_u32be(&rawheader[20]))
	{
		case 0: m_compression[0] = CHD_CODEC_NONE;      break;
		case 1: m_compression[0] = CHD_CODEC_ZLIB;      break;
		case 2: m_compression[0] = CHD_CODEC_ZLIB;      break;
		case 3: m_compression[0] = CHD_CODEC_AVHUFF;    break;
		default: throw std::error_condition(error::UNKNOWN_COMPRESSION);
	}
	m_compression[1] = m_compression[2] = m_compression[3] = CHD_CODEC_NONE;

	// describe the format
	m_mapoffset_offset = 0;
	m_metaoffset_offset = 36;
	m_sha1_offset = 80;
	m_rawsha1_offset = 0;
	m_parentsha1_offset = 100;

	// determine properties of map entries
	m_mapentrybytes = 16;

	// extract parent SHA-1
	if (flags & 1)
		parentsha1 = be_read_sha1(&rawheader[m_parentsha1_offset]);

	// guess at the units based on snooping the metadata
	m_unitbytes = guess_unitbytes();
	if (UNEXPECTED(m_unitbytes == 0))
		throw std::error_condition(error::INVALID_FILE);
	m_unitcount = (m_logicalbytes / m_unitbytes) + ((m_logicalbytes % m_unitbytes) ? 1 : 0);
}

/**
 * @fn  void chd_file::parse_v4_header(uint8_t *rawheader, sha1_t &parentsha1)
 *
 * @brief   -------------------------------------------------
 *            parse_v4_header - parse the header from a v4 file and configure core parameters
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_FILE         Thrown when a chderr invalid file error condition
 *                                          occurs.
 * @exception   CHDERR_UNKNOWN_COMPRESSION  Thrown when a chderr unknown compression error
 *                                          condition occurs.
 *
 * @param [in,out]  rawheader   If non-null, the rawheader.
 * @param [in,out]  parentsha1  The first parentsha.
 */

void chd_file::parse_v4_header(uint8_t *rawheader, util::sha1_t &parentsha1)
{
	// verify header length
	if (UNEXPECTED(get_u32be(&rawheader[8]) != V4_HEADER_SIZE))
		throw std::error_condition(error::INVALID_FILE);

	// extract core info
	m_logicalbytes = get_u64be(&rawheader[28]);
	m_mapoffset = 108;
	m_metaoffset = get_u64be(&rawheader[36]);
	m_hunkbytes = get_u32be(&rawheader[44]);
	m_hunkcount = get_u32be(&rawheader[24]);
	if (UNEXPECTED(m_hunkbytes == 0 || m_hunkcount == 0))
		throw std::error_condition(error::INVALID_FILE);

	// extract parent SHA-1
	uint32_t flags = get_u32be(&rawheader[16]);
	m_allow_writes = (flags & 2) == 0;

	// determine compression
	switch (get_u32be(&rawheader[20]))
	{
		case 0: m_compression[0] = CHD_CODEC_NONE;      break;
		case 1: m_compression[0] = CHD_CODEC_ZLIB;      break;
		case 2: m_compression[0] = CHD_CODEC_ZLIB;      break;
		case 3: m_compression[0] = CHD_CODEC_AVHUFF;    break;
		default: throw std::error_condition(error::UNKNOWN_COMPRESSION);
	}
	m_compression[1] = m_compression[2] = m_compression[3] = CHD_CODEC_NONE;

	// describe the format
	m_mapoffset_offset = 0;
	m_metaoffset_offset = 36;
	m_sha1_offset = 48;
	m_rawsha1_offset = 88;
	m_parentsha1_offset = 68;

	// determine properties of map entries
	m_mapentrybytes = 16;

	// extract parent SHA-1
	if (flags & 1)
		parentsha1 = be_read_sha1(&rawheader[m_parentsha1_offset]);

	// guess at the units based on snooping the metadata
	m_unitbytes = guess_unitbytes();
	if (UNEXPECTED(m_unitbytes == 0))
		throw std::error_condition(error::INVALID_FILE);
	m_unitcount = (m_logicalbytes / m_unitbytes) + ((m_logicalbytes % m_unitbytes) ? 1 : 0);
}

/**
 * @fn  void chd_file::parse_v5_header(uint8_t *rawheader, sha1_t &parentsha1)
 *
 * @brief   -------------------------------------------------
 *            parse_v5_header - read the header from a v5 file and configure core parameters
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_FILE Thrown when a chderr invalid file error condition occurs.
 *
 * @param [in,out]  rawheader   If non-null, the rawheader.
 * @param [in,out]  parentsha1  The first parentsha.
 */

void chd_file::parse_v5_header(uint8_t *rawheader, util::sha1_t &parentsha1)
{
	// verify header length
	if (UNEXPECTED(get_u32be(&rawheader[8]) != V5_HEADER_SIZE))
		throw std::error_condition(error::INVALID_FILE);

	// extract core info (Discpress: validate non-zero hunk/unit sizes, divisibility and 32-bit hunkcount)
	m_logicalbytes = get_u64be(&rawheader[32]);
	m_mapoffset = get_u64be(&rawheader[40]);
	m_metaoffset = get_u64be(&rawheader[48]);
	m_hunkbytes = get_u32be(&rawheader[56]);
	m_unitbytes = get_u32be(&rawheader[60]);
	if (UNEXPECTED(m_hunkbytes == 0 || m_unitbytes == 0 || (m_hunkbytes % m_unitbytes) != 0))
		throw std::error_condition(error::INVALID_FILE);
	uint64_t const hunkcount = (m_logicalbytes / m_hunkbytes) + ((m_logicalbytes % m_hunkbytes) ? 1 : 0);
	if (UNEXPECTED(hunkcount == 0 || hunkcount > UINT32_MAX))
		throw std::error_condition(error::INVALID_FILE);
	m_hunkcount = uint32_t(hunkcount);
	m_unitcount = (m_logicalbytes / m_unitbytes) + ((m_logicalbytes % m_unitbytes) ? 1 : 0);

	// determine compression
	m_compression[0] = get_u32be(&rawheader[16]);
	m_compression[1] = get_u32be(&rawheader[20]);
	m_compression[2] = get_u32be(&rawheader[24]);
	m_compression[3] = get_u32be(&rawheader[28]);

	m_allow_writes = !compressed();

	// describe the format
	m_mapoffset_offset = 40;
	m_metaoffset_offset = 48;
	m_sha1_offset = 84;
	m_rawsha1_offset = 64;
	m_parentsha1_offset = 104;

	// determine properties of map entries
	m_mapentrybytes = compressed() ? 12 : 4;

	// extract parent SHA-1
	parentsha1 = be_read_sha1(&rawheader[m_parentsha1_offset]);
}

/**
 * @fn  std::error_condition chd_file::compress_v5_map()
 *
 * @brief   -------------------------------------------------
 *            compress_v5_map - compress the v5 map and write it to the end of the file
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_COMPRESSION_ERROR    Thrown when a chderr compression error error
 *                                          condition occurs.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::compress_v5_map()
{
	try
	{
		// first get a CRC-16 of the original rawmap
		util::crc16_t mapcrc = util::crc16_creator::simple(&m_rawmap[0], size_t(m_hunkcount) * 12);

		// create a buffer to hold the RLE data
		std::vector<uint8_t> compression_rle(m_hunkcount);
		uint8_t *dest = &compression_rle[0];

		// use a huffman encoder for 16 different codes, maximum length is 8 bits
		huffman_encoder<16, 8> encoder;
		encoder.histo_reset();

		// RLE-compress the compression type since we expect runs of the same
		uint32_t max_self = 0;
		uint32_t last_self = 0;
		uint64_t max_parent = 0;
		uint64_t last_parent = 0;
		uint32_t max_complen = 0;
		uint8_t lastcomp = 0;
		int count = 0;
		for (uint32_t hunknum = 0; hunknum < m_hunkcount; hunknum++)
		{
			uint8_t curcomp = m_rawmap[size_t(hunknum) * 12 + 0];

			if (curcomp == COMPRESSION_SELF)
			{
				// promote self block references to more compact forms
				uint32_t refhunk = get_u48be(&m_rawmap[size_t(hunknum) * 12 + 4]);
				if (refhunk == last_self)
					curcomp = COMPRESSION_SELF_0;
				else if (refhunk == last_self + 1)
					curcomp = COMPRESSION_SELF_1;
				else
					max_self = std::max(max_self, refhunk);
				last_self = refhunk;
			}
			else if (curcomp == COMPRESSION_PARENT)
			{
				// promote parent block references to more compact forms
				uint32_t refunit = get_u48be(&m_rawmap[size_t(hunknum) * 12 + 4]);
				if (refunit == mulu_32x32(hunknum, m_hunkbytes) / m_unitbytes)
					curcomp = COMPRESSION_PARENT_SELF;
				else if (refunit == last_parent)
					curcomp = COMPRESSION_PARENT_0;
				else if (refunit == last_parent + m_hunkbytes / m_unitbytes)
					curcomp = COMPRESSION_PARENT_1;
				else
					max_parent = std::max(max_parent, uint64_t(refunit));
				last_parent = refunit;
			}

			// track maximum compressed length
			else //if (curcomp >= COMPRESSION_TYPE_0 && curcomp <= COMPRESSION_TYPE_3)
				max_complen = std::max<uint32_t>(max_complen, get_u24be(&m_rawmap[size_t(hunknum) * 12 + 1]));

			// track repeats
			if (curcomp == lastcomp)
				count++;

			// if no repeat, or we're at the end, flush it
			if (curcomp != lastcomp || hunknum == m_hunkcount - 1)
			{
				while (count != 0)
				{
					if (count < 3)
						encoder.histo_one(*dest++ = lastcomp), count--;
					else if (count <= 3+15)
					{
						encoder.histo_one(*dest++ = COMPRESSION_RLE_SMALL);
						encoder.histo_one(*dest++ = count - 3);
						count = 0;
					}
					else
					{
						int this_count = std::min(count, 3+16+255);
						encoder.histo_one(*dest++ = COMPRESSION_RLE_LARGE);
						encoder.histo_one(*dest++ = (this_count - 3 - 16) >> 4);
						encoder.histo_one(*dest++ = (this_count - 3 - 16) & 15);
						count -= this_count;
					}
				}
				if (curcomp != lastcomp)
					encoder.histo_one(*dest++ = lastcomp = curcomp);
			}
		}

		// determine the number of bits we need to hold the a length and a hunk index
		const uint8_t lengthbits = bits_for_value(max_complen);
		const uint8_t selfbits = bits_for_value(max_self);
		const uint8_t parentbits = bits_for_value(max_parent);

		// determine the needed size of the output buffer
		// 16 bytes is required for the header
		// max len per entry given to huffman encoder at instantiation is 8 bits
		// this corresponds to worst-case max 12 bits per entry when RLE encoded.
		// max additional bits per entry after RLE encoded tree is
		// for COMPRESSION_TYPE_0-3: lengthbits+16
		// for COMPRESSION_NONE: 16
		// for COMPRESSION_SELF: selfbits
		// for COMPRESSION_PARENT: parentbits
		// the overall size is clamped later with bitbuf.flush()
		uint64_t nbits_needed = (8 * 16) + uint64_t(12 + std::max<int>({ lengthbits + 16, selfbits, parentbits })) * m_hunkcount;
		// Discpress: plus the tree, at most 8 bits for each of the 16 codes. 0.289 left it out, which only
		// matters for a few hunks: then the map overflowed, was cut short, and the CHD couldn't be read.
		// Where 0.289's map fit, it is the same; the size of the buffer doesn't change what goes into it.
		nbits_needed += 16 * 8;
		uint64_t const compbytes = nbits_needed / 8 + 1;
		if (UNEXPECTED(compbytes > SIZE_MAX))
			throw std::bad_alloc();
		std::vector<uint8_t> compressed(static_cast<size_t>(compbytes));
		bitstream_out bitbuf(&compressed[16], compressed.size() - 16);

		// compute a tree and export it to the buffer
		huffman_error err = encoder.compute_tree_from_histo();
		if (UNEXPECTED(err != HUFFERR_NONE))
			throw std::error_condition(error::COMPRESSION_ERROR);
		err = encoder.export_tree_rle(bitbuf);
		if (UNEXPECTED(err != HUFFERR_NONE))
			throw std::error_condition(error::COMPRESSION_ERROR);

		// encode the data
		for (uint8_t *src = &compression_rle[0]; src < dest; src++)
			encoder.encode_one(bitbuf, *src);

		// for each compression type, output the relevant data
		lastcomp = 0;
		count = 0;
		uint8_t *src = &compression_rle[0];
		uint64_t firstoffs = 0;
		for (uint32_t hunknum = 0; hunknum < m_hunkcount; hunknum++)
		{
			uint8_t *rawmap = &m_rawmap[size_t(hunknum) * 12];
			uint32_t length = get_u24be(&rawmap[1]);
			uint64_t offset = get_u48be(&rawmap[4]);
			uint16_t crc = get_u16be(&rawmap[10]);

			// if no count remaining, fetch the next entry
			if (count == 0)
			{
				uint8_t val = *src++;
				if (val == COMPRESSION_RLE_SMALL)
					count = 2 + *src++;
				else if (val == COMPRESSION_RLE_LARGE)
					count = 2 + 16 + (*src++ << 4), count += *src++;
				else
					lastcomp = val;
			}
			else
				count--;

			// output additional data needed for this entry
			switch (lastcomp)
			{
				case COMPRESSION_TYPE_0:
				case COMPRESSION_TYPE_1:
				case COMPRESSION_TYPE_2:
				case COMPRESSION_TYPE_3:
					assert(length < (1 << lengthbits));
					bitbuf.write(length, lengthbits);
					bitbuf.write(crc, 16);
					if (firstoffs == 0)
						firstoffs = offset;
					break;

				case COMPRESSION_NONE:
					bitbuf.write(crc, 16);
					if (firstoffs == 0)
						firstoffs = offset;
					break;

				case COMPRESSION_SELF:
					assert(offset < (uint64_t(1) << selfbits));
					bitbuf.write(offset, selfbits);
					break;

				case COMPRESSION_PARENT:
					assert(offset < (uint64_t(1) << parentbits));
					bitbuf.write(offset, parentbits);
					break;

				case COMPRESSION_SELF_0:
				case COMPRESSION_SELF_1:
				case COMPRESSION_PARENT_SELF:
				case COMPRESSION_PARENT_0:
				case COMPRESSION_PARENT_1:
					break;
			}
		}

		// write the map header
		uint32_t complen = bitbuf.flush();
		if (bitbuf.overflow()) // Discpress: an error, not a truncated map (and a read past the buffer)
			throw std::error_condition(error::COMPRESSION_ERROR);
		put_u32be(&compressed[0], complen);
		put_u48be(&compressed[4], firstoffs);
		put_u16be(&compressed[10], mapcrc);
		compressed[12] = lengthbits;
		compressed[13] = selfbits;
		compressed[14] = parentbits;
		compressed[15] = 0;

		// write the result
		m_mapoffset = file_append(&compressed[0], complen + 16);

		// then write the map offset
		uint8_t rawbuf[sizeof(uint64_t)];
		put_u64be(rawbuf, m_mapoffset);
		return file_write(m_mapoffset_offset, rawbuf, sizeof(rawbuf));
	}
	catch (std::error_condition const &err)
	{
		return err;
	}
	catch (std::bad_alloc const &)
	{
		return std::errc::not_enough_memory;
	}
}

/**
 * @fn  void chd_file::decompress_v5_map()
 *
 * @brief   -------------------------------------------------
 *            decompress_v5_map - decompress the v5 map
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_DECOMPRESSION_ERROR  Thrown when a chderr decompression error error
 *                                          condition occurs.
 */

void chd_file::decompress_v5_map()
{
	// if no offset, we haven't written it yet
	if (m_mapoffset == 0)
	{
		memset(&m_rawmap[0], 0xff, m_rawmap.size());
		return;
	}

	// read the reader
	uint8_t rawbuf[16];
	std::error_condition ioerr;
	ioerr = file_read(m_mapoffset, rawbuf, sizeof(rawbuf));
	if (UNEXPECTED(ioerr))
		throw ioerr;
	uint32_t const mapbytes = get_u32be(&rawbuf[0]);
	uint64_t const firstoffs = get_u48be(&rawbuf[4]);
	util::crc16_t const mapcrc = get_u16be(&rawbuf[10]);
	uint8_t const lengthbits = rawbuf[12];
	uint8_t const selfbits = rawbuf[13];
	uint8_t const parentbits = rawbuf[14];

	// Discpress: validate map header bounds before allocating or shifting (0.289 had shift UB and unbounded alloc)
	uint64_t filelen = 0;
	if (UNEXPECTED(mapbytes == 0 || lengthbits > 24 || selfbits > 31 || parentbits > 48 ||
			(!m_file->length(filelen) && (m_mapoffset > filelen || filelen - m_mapoffset < 16 || mapbytes > filelen - m_mapoffset - 16))))
		throw std::error_condition(error::INVALID_FILE);

	// now read the map
	std::vector<uint8_t> compressed(mapbytes);
	ioerr = file_read(m_mapoffset + 16, compressed.data(), mapbytes);
	if (UNEXPECTED(ioerr))
		throw ioerr;
	bitstream_in bitbuf(compressed.data(), compressed.size());

	// first decode the compression types
	huffman_decoder<16, 8> decoder;
	huffman_error const huferr = decoder.import_tree_rle(bitbuf);
	if (UNEXPECTED(huferr != HUFFERR_NONE))
		throw std::error_condition(error::DECOMPRESSION_ERROR);
	uint8_t lastcomp = 0;
	int repcount = 0;
	for (uint32_t hunknum = 0; hunknum < m_hunkcount; hunknum++)
	{
		uint8_t *rawmap = &m_rawmap[size_t(hunknum) * 12];
		if (repcount > 0)
			rawmap[0] = lastcomp, repcount--;
		else
		{
			uint8_t val = decoder.decode_one(bitbuf);
			if (val == COMPRESSION_RLE_SMALL)
				rawmap[0] = lastcomp, repcount = 2 + decoder.decode_one(bitbuf);
			else if (val == COMPRESSION_RLE_LARGE)
				rawmap[0] = lastcomp, repcount = 2 + 16 + (decoder.decode_one(bitbuf) << 4), repcount += decoder.decode_one(bitbuf);
			else
				rawmap[0] = lastcomp = val;
		}
	}

	// then iterate through the hunks and extract the needed data
	uint64_t curoffset = firstoffs;
	uint32_t last_self = 0;
	uint64_t last_parent = 0;
	for (uint32_t hunknum = 0; hunknum < m_hunkcount; hunknum++)
	{
		uint8_t *rawmap = &m_rawmap[size_t(hunknum) * 12];
		uint64_t offset = curoffset;
		uint32_t length = 0;
		uint16_t crc = 0;
		switch (rawmap[0])
		{
			// base types
			case COMPRESSION_TYPE_0:
			case COMPRESSION_TYPE_1:
			case COMPRESSION_TYPE_2:
			case COMPRESSION_TYPE_3:
				curoffset += length = bitbuf.read(lengthbits);
				crc = bitbuf.read(16);
				break;

			case COMPRESSION_NONE:
				curoffset += length = m_hunkbytes;
				crc = bitbuf.read(16);
				break;

			case COMPRESSION_SELF:
				last_self = offset = bitbuf.read(selfbits);
				break;

			case COMPRESSION_PARENT:
				offset = (parentbits > 31)
						? ((uint64_t(bitbuf.read(parentbits - 24)) << 24) | bitbuf.read(24))
						: uint64_t(bitbuf.read(parentbits));
				last_parent = offset;
				break;

			// pseudo-types; convert into base types
			case COMPRESSION_SELF_1:
				last_self++;
				[[fallthrough]];
			case COMPRESSION_SELF_0:
				rawmap[0] = COMPRESSION_SELF;
				offset = last_self;
				break;

			case COMPRESSION_PARENT_SELF:
				rawmap[0] = COMPRESSION_PARENT;
				last_parent = offset = mulu_32x32(hunknum, m_hunkbytes) / m_unitbytes;
				break;

			case COMPRESSION_PARENT_1:
				last_parent += m_hunkbytes / m_unitbytes;
				[[fallthrough]];
			case COMPRESSION_PARENT_0:
				rawmap[0] = COMPRESSION_PARENT;
				offset = last_parent;
				break;
		}
		put_u24be(&rawmap[1], length);
		put_u48be(&rawmap[4], offset);
		put_u16be(&rawmap[10], crc);
	}

	// verify the final CRC
	if (UNEXPECTED(util::crc16_creator::simple(&m_rawmap[0], size_t(m_hunkcount) * 12) != mapcrc))
		throw std::error_condition(error::DECOMPRESSION_ERROR);
}

/**
 * @fn  std::error_condition chd_file::create_common()
 *
 * @brief   -------------------------------------------------
 *            create_common - command path when creating a new CHD file
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_UNSUPPORTED_VERSION  Thrown when a chderr unsupported version error
 *                                          condition occurs.
 * @exception   CHDERR_INVALID_PARAMETER    Thrown when a chderr invalid parameter error
 *                                          condition occurs.
 * @exception   CHDERR_UNKNOWN_COMPRESSION  Thrown when a chderr unknown compression error
 *                                          condition occurs.
 *
 * @return  The new common.
 */

std::error_condition chd_file::create_common()
{
	// wrap in try for proper error handling
	try
	{
		m_version = HEADER_VERSION;
		m_metaoffset = 0;

		// if we have a parent, it must be V3 or later
		if (UNEXPECTED(m_parent && m_parent->version() < 3))
			throw std::error_condition(error::UNSUPPORTED_VERSION);

		// must be an even number of units per hunk
		if (UNEXPECTED(m_hunkbytes == 0 || m_unitbytes == 0 || m_hunkbytes % m_unitbytes != 0))
			throw std::error_condition(std::errc::invalid_argument);
		if (UNEXPECTED(m_parent && m_unitbytes != m_parent->unit_bytes()))
			throw std::error_condition(std::errc::invalid_argument);

		// verify the compression types
		bool found_zero = false;
		for (auto & elem : m_compression)
		{
			// once we hit an empty slot, all later slots must be empty as well
			if (elem == CHD_CODEC_NONE)
				found_zero = true;
			else if (found_zero)
				throw std::error_condition(std::errc::invalid_argument);
			else if (!chd_codec_list::codec_exists(elem))
				throw std::error_condition(error::UNKNOWN_COMPRESSION);
		}

		// create our V5 header
		uint8_t rawheader[V5_HEADER_SIZE];
		memcpy(&rawheader[0], "MComprHD", 8);
		put_u32be(&rawheader[8], V5_HEADER_SIZE);
		put_u32be(&rawheader[12], m_version);
		put_u32be(&rawheader[16], m_compression[0]);
		put_u32be(&rawheader[20], m_compression[1]);
		put_u32be(&rawheader[24], m_compression[2]);
		put_u32be(&rawheader[28], m_compression[3]);
		put_u64be(&rawheader[32], m_logicalbytes);
		put_u64be(&rawheader[40], compressed() ? 0 : V5_HEADER_SIZE);
		put_u64be(&rawheader[48], m_metaoffset);
		put_u32be(&rawheader[56], m_hunkbytes);
		put_u32be(&rawheader[60], m_unitbytes);
		be_write_sha1(&rawheader[64], util::sha1_t::null);
		be_write_sha1(&rawheader[84], util::sha1_t::null);
		be_write_sha1(&rawheader[104], m_parent ? m_parent->sha1() : util::sha1_t::null);

		// write the resulting header
		std::error_condition err = file_write(0, rawheader, sizeof(rawheader));
		if (UNEXPECTED(err))
			throw err;

		// parse it back out to set up fields appropriately
		util::sha1_t parentsha1;
		parse_v5_header(rawheader, parentsha1);

		// writes are obviously permitted; reads only if uncompressed
		m_allow_writes = true;
		m_allow_reads = !compressed();

		// write out the map (if not compressed)
		if (!compressed())
		{
			uint64_t mapsize = uint64_t(m_mapentrybytes) * m_hunkcount;
			uint8_t buffer[4096] = { 0 };
			uint64_t offset = m_mapoffset;
			while (mapsize != 0)
			{
				uint32_t const bytes_to_write = uint32_t(std::min<uint64_t>(mapsize, sizeof(buffer)));
				err = file_write(offset, buffer, bytes_to_write);
				if (UNEXPECTED(err))
					throw err;
				offset += bytes_to_write;
				mapsize -= bytes_to_write;
			}
		}

		// finish opening the file
		create_open_common();
	}
	catch (std::error_condition const &err)
	{
		// handle errors by closing ourself
		close();
		return err;
	}
	catch (std::bad_alloc const &)
	{
		close();
		return std::errc::not_enough_memory;
	}
	catch (...)
	{
		close();
		throw;
	}
	return std::error_condition();
}

/**
 * @fn  std::error_condition chd_file::open_common(bool writeable)
 *
 * @brief   -------------------------------------------------
 *            open_common - common path when opening an existing CHD file for input
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_FILE         Thrown when a chderr invalid file error condition
 *                                          occurs.
 * @exception   CHDERR_UNSUPPORTED_VERSION  Thrown when a chderr unsupported version error
 *                                          condition occurs.
 * @exception   CHDERR_FILE_NOT_WRITEABLE   Thrown when a chderr file not writeable error
 *                                          condition occurs.
 * @exception   CHDERR_INVALID_PARENT       Thrown when a chderr invalid parent error condition
 *                                          occurs.
 * @exception   CHDERR_INVALID_PARAMETER    Thrown when a chderr invalid parameter error
 *                                          condition occurs.
 *
 * @param   writeable   true if writeable.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file::open_common(bool writeable, const open_parent_func &open_parent)
{
	// wrap in try for proper error handling
	try
	{
		// reads are always permitted
		m_allow_reads = true;

		// read the raw header
		uint8_t rawheader[MAX_HEADER_SIZE];
		std::error_condition err = file_read(0, rawheader, sizeof(rawheader));
		if (UNEXPECTED(err))
			throw err;

		// verify the signature
		if (UNEXPECTED(memcmp(rawheader, "MComprHD", 8) != 0))
			throw std::error_condition(error::INVALID_FILE);

		m_version = get_u32be(&rawheader[12]);

		// read the header if we support it
		util::sha1_t parentsha1 = util::sha1_t::null;
		switch (m_version)
		{
			case 3:     parse_v3_header(rawheader, parentsha1); break;
			case 4:     parse_v4_header(rawheader, parentsha1); break;
			case 5:     parse_v5_header(rawheader, parentsha1); break;
			default:    throw std::error_condition(error::UNSUPPORTED_VERSION);
		}

		// only allow writes to the most recent version
		if (m_version < HEADER_VERSION)
			m_allow_writes = false;

		if (UNEXPECTED(writeable && !m_allow_writes))
			throw std::error_condition(error::FILE_NOT_WRITEABLE);

		// make sure we have a parent if we need one (and don't if we don't)
		if (parentsha1 != util::sha1_t::null)
		{
			if (!m_parent && open_parent)
				m_parent = open_parent(parentsha1);

			if (!m_parent)
				m_parent_missing = true;
			else if (m_parent->sha1() != parentsha1)
				throw std::error_condition(error::INVALID_PARENT);
		}
		else if (UNEXPECTED(m_parent))
		{
			throw std::error_condition(std::errc::invalid_argument);
		}

		// finish opening the file
		create_open_common();
		return std::error_condition();
	}
	catch (std::error_condition const &err)
	{
		// handle errors by closing ourself
		close();
		return err;
	}
	catch (std::bad_alloc const &)
	{
		close();
		return std::errc::not_enough_memory;
	}
}

/**
 * @fn  void chd_file::create_open_common()
 *
 * @brief   -------------------------------------------------
 *            create_open_common - common code for handling creation and opening of a file
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_UNKNOWN_COMPRESSION  Thrown when a chderr unknown compression error
 *                                          condition occurs.
 */

void chd_file::create_open_common()
{
	// verify the compression types and initialize the codecs
	for (int decompnum = 0; decompnum < std::size(m_compression); decompnum++)
	{
		m_decompressor[decompnum] = chd_codec_list::new_decompressor(m_compression[decompnum], *this);
		if (UNEXPECTED(!m_decompressor[decompnum] && (m_compression[decompnum] != 0)))
			throw std::error_condition(error::UNKNOWN_COMPRESSION);
	}

	// read the map; v5+ compressed drives need to read and decompress their map
	// Discpress: compute map size in 64 bits (0.289 overflowed 32-bit multiply on crafted headers)
	uint64_t const mapsize = uint64_t(m_hunkcount) * m_mapentrybytes;
	if (UNEXPECTED(mapsize > (uint64_t(1) << 30)))
		throw std::error_condition(error::INVALID_FILE);
	m_rawmap.resize(size_t(mapsize));
	if (m_version >= 5 && compressed())
	{
		decompress_v5_map();
	}
	else
	{
		std::error_condition err = file_read(m_mapoffset, m_rawmap.data(), m_rawmap.size());
		if (UNEXPECTED(err))
			throw err;
	}

	// allocate the temporary compressed buffer and a buffer for caching
	m_compressed.resize(m_hunkbytes);
	m_cache.resize(m_hunkbytes);
}

/**
 * @fn  void chd_file::verify_proper_compression_append(uint32_t hunknum)
 *
 * @brief   -------------------------------------------------
 *            verify_proper_compression_append - verify that the given hunk is a proper candidate
 *            for appending to a compressed CHD
 *          -------------------------------------------------.
 *
 * @param   hunknum The hunknum.
 */

std::error_condition chd_file::verify_proper_compression_append(uint32_t hunknum) const noexcept
{
	// punt if no file
	if (UNEXPECTED(!m_file))
		return std::error_condition(error::NOT_OPEN);

	// return an error if out of range
	if (UNEXPECTED(hunknum >= m_hunkcount))
		return std::error_condition(error::HUNK_OUT_OF_RANGE);

	// if not writeable, fail
	if (UNEXPECTED(!m_allow_writes))
		return std::error_condition(error::FILE_NOT_WRITEABLE);

	// compressed writes only via this interface
	if (UNEXPECTED(!compressed()))
		return std::error_condition(error::FILE_NOT_WRITEABLE);

	// only permitted to write new blocks
	uint8_t const *const rawmap = &m_rawmap[size_t(hunknum) * 12];
	if (UNEXPECTED(rawmap[0] != 0xff))
		return std::error_condition(error::COMPRESSION_ERROR);

	// if this isn't the first block, only permitted to write immediately after the previous one
	if (UNEXPECTED((hunknum != 0) && (rawmap[-12] == 0xff)))
		return std::error_condition(error::COMPRESSION_ERROR);

	return std::error_condition();
}

/**
 * @fn  void chd_file::hunk_write_compressed(uint32_t hunknum, int8_t compression, const uint8_t *compressed, uint32_t complength, crc16_t crc16)
 *
 * @brief   -------------------------------------------------
 *            hunk_write_compressed - write a hunk to a compressed CHD, discovering the best
 *            technique
 *          -------------------------------------------------.
 *
 * @param   hunknum     The hunknum.
 * @param   compression The compression.
 * @param   compressed  The compressed.
 * @param   complength  The complength.
 * @param   crc16       The CRC 16.
 */

void chd_file::hunk_write_compressed(uint32_t hunknum, int8_t compression, const uint8_t *compressed, uint32_t complength, util::crc16_t crc16)
{
	// verify that we are appending properly to a compressed file
	std::error_condition err = verify_proper_compression_append(hunknum);
	if (UNEXPECTED(err))
		throw err;

	// write the final result
	uint64_t offset = file_append(compressed, complength);

	// update the map entry
	uint8_t *rawmap = &m_rawmap[size_t(hunknum) * 12];
	rawmap[0] = (compression == -1) ? COMPRESSION_NONE : compression;
	put_u24be(&rawmap[1], complength);
	put_u48be(&rawmap[4], offset);
	put_u16be(&rawmap[10], crc16);
}

/**
 * @fn  void chd_file::hunk_copy_from_self(uint32_t hunknum, uint32_t otherhunk)
 *
 * @brief   -------------------------------------------------
 *            hunk_copy_from_self - mark a hunk as being a copy of another hunk in the same CHD
 *          -------------------------------------------------.
 *
 * @exception   CHDERR_INVALID_PARAMETER    Thrown when a chderr invalid parameter error
 *                                          condition occurs.
 *
 * @param   hunknum     The hunknum.
 * @param   otherhunk   The otherhunk.
 */

void chd_file::hunk_copy_from_self(uint32_t hunknum, uint32_t otherhunk)
{
	// verify that we are appending properly to a compressed file
	std::error_condition err = verify_proper_compression_append(hunknum);
	if (UNEXPECTED(err))
		throw err;

	// only permitted to reference prior hunks
	if (UNEXPECTED(otherhunk >= hunknum))
		throw std::error_condition(error::HUNK_OUT_OF_RANGE);

	// update the map entry
	uint8_t *rawmap = &m_rawmap[size_t(hunknum) * 12];
	rawmap[0] = COMPRESSION_SELF;
	put_u24be(&rawmap[1], 0);
	put_u48be(&rawmap[4], otherhunk);
	put_u16be(&rawmap[10], 0);
}

/**
 * @fn  void chd_file::hunk_copy_from_parent(uint32_t hunknum, uint64_t parentunit)
 *
 * @brief   -------------------------------------------------
 *            hunk_copy_from_parent - mark a hunk as being a copy of a hunk from a parent CHD
 *          -------------------------------------------------.
 *
 * @param   hunknum     The hunknum.
 * @param   parentunit  The parentunit.
 */

void chd_file::hunk_copy_from_parent(uint32_t hunknum, uint64_t parentunit)
{
	// verify that we are appending properly to a compressed file
	std::error_condition err = verify_proper_compression_append(hunknum);
	if (UNEXPECTED(err))
		throw err;

	// update the map entry
	uint8_t *const rawmap = &m_rawmap[size_t(hunknum) * 12];
	rawmap[0] = COMPRESSION_PARENT;
	put_u24be(&rawmap[1], 0);
	put_u48be(&rawmap[4], parentunit);
	put_u16be(&rawmap[10], 0);
}

/**
 * @fn  std::error_condition chd_file::metadata_find(chd_metadata_tag metatag, int32_t metaindex, metadata_entry &metaentry, bool resume)
 *
 * @brief   -------------------------------------------------
 *            metadata_find - find a metadata entry
 *          -------------------------------------------------.
 *
 * @param   metatag             The metatag.
 * @param   metaindex           The metaindex.
 * @param [in,out]  metaentry   The metaentry.
 * @param   resume              true to resume.
 *
 * @return  A std::error_condition (error::METADATA_NOT_FOUND if the search fails).
 */

std::error_condition chd_file::metadata_find(chd_metadata_tag metatag, int32_t metaindex, metadata_entry &metaentry, bool resume) const noexcept
{
	// start at the beginning unless we're resuming a previous search
	if (!resume)
	{
		metaentry.offset = m_metaoffset;
		metaentry.prev = 0;
	}
	else
	{
		metaentry.prev = metaentry.offset;
		metaentry.offset = metaentry.next;
	}

	// loop until we run out of options (Discpress: Brent cycle detection + cap so cyclic metadata cannot hang)
	uint64_t tortoise = metaentry.offset;
	uint32_t steps = 0, power = 1, total = 0;
	while (metaentry.offset != 0)
	{
		if (UNEXPECTED(++total > 100000))
			return error::INVALID_METADATA;

		// read the raw header
		uint8_t raw_meta_header[METADATA_HEADER_SIZE];
		std::error_condition err = file_read(metaentry.offset, raw_meta_header, sizeof(raw_meta_header));
		if (UNEXPECTED(err))
			return err;

		// extract the data
		metaentry.metatag = get_u32be(&raw_meta_header[0]);
		metaentry.flags = raw_meta_header[4];
		metaentry.length = get_u24be(&raw_meta_header[5]);
		metaentry.next = get_u64be(&raw_meta_header[8]);

		// if we got a match, proceed
		if (metatag == CHDMETATAG_WILDCARD || metaentry.metatag == metatag)
			if (metaindex-- == 0)
				return std::error_condition();

		// no match, fetch the next link
		metaentry.prev = metaentry.offset;
		metaentry.offset = metaentry.next;
		if (metaentry.offset != 0)
		{
			if (UNEXPECTED(metaentry.offset == tortoise))
				return error::INVALID_METADATA;
			if (++steps == power)
			{
				tortoise = metaentry.offset;
				power *= 2;
				steps = 0;
			}
		}
	}

	// if we get here, we didn't find it
	return error::METADATA_NOT_FOUND;
}

/**
 * @fn  void chd_file::metadata_set_previous_next(uint64_t prevoffset, uint64_t nextoffset)
 *
 * @brief   -------------------------------------------------
 *            metadata_set_previous_next - set the 'next' offset of a piece of metadata
 *          -------------------------------------------------.
 *
 * @param   prevoffset  The prevoffset.
 * @param   nextoffset  The nextoffset.
 */

std::error_condition chd_file::metadata_set_previous_next(uint64_t prevoffset, uint64_t nextoffset) noexcept
{
	uint64_t offset = 0;

	if (prevoffset == 0)
	{
		// if we were the first entry, make the next entry the first
		offset = m_metaoffset_offset;
		m_metaoffset = nextoffset;
	}
	else
	{
		// otherwise, update the link in the previous header
		offset = prevoffset + 8;
	}

	// create a big-endian version
	uint8_t rawbuf[sizeof(uint64_t)];
	put_u64be(rawbuf, nextoffset);

	// write to the header and update our local copy
	return file_write(offset, rawbuf, sizeof(rawbuf));
}

/**
 * @fn  void chd_file::metadata_update_hash()
 *
 * @brief   -------------------------------------------------
 *            metadata_update_hash - compute the SHA1 hash of all metadata that requests it
 *          -------------------------------------------------.
 */

void chd_file::metadata_update_hash()
{
	// only works for V4 and above, and only for compressed CHDs
	if ((m_version < 4) || !compressed())
		return;

	// compute the new overall hash
	util::sha1_t fullsha1 = compute_overall_sha1(raw_sha1());

	// create a big-endian version
	uint8_t rawbuf[sizeof(util::sha1_t)];
	be_write_sha1(&rawbuf[0], fullsha1);

	// write to the header
	std::error_condition err = file_write(m_sha1_offset, rawbuf, sizeof(rawbuf));
	if (UNEXPECTED(err))
		throw err;
}

/**
 * @fn  int CLIB_DECL chd_file::metadata_hash_compare(const void *elem1, const void *elem2)
 *
 * @brief   -------------------------------------------------
 *            metadata_hash_compare - compare two hash entries
 *          -------------------------------------------------.
 *
 * @param   elem1   The first element.
 * @param   elem2   The second element.
 *
 * @return  A CLIB_DECL.
 */

int CLIB_DECL chd_file::metadata_hash_compare(const void *elem1, const void *elem2)
{
	return memcmp(elem1, elem2, sizeof(metadata_hash));
}



//**************************************************************************
//  CHD COMPRESSOR
//**************************************************************************

/**
 * @fn  chd_file_compressor::chd_file_compressor()
 *
 * @brief   -------------------------------------------------
 *            chd_file_compressor - constructor
 *          -------------------------------------------------.
 */

chd_file_compressor::chd_file_compressor() :
	m_walking_parent(false),
	m_total_in(0),
	m_total_out(0),
	m_read_queue_offset(0),
	m_read_done_offset(0),
	m_has_read_error(false),
#ifndef __EMSCRIPTEN__
	m_abort(false),
	m_read_pending(0),
	m_read_active(false),
	m_read_stop(false),
	m_work_head(0),
	m_work_tail(0),
	m_work_count(0),
	m_work_stop(false),
#endif
	m_write_hunk(0)
{
}

/**
 * @fn  chd_file_compressor::~chd_file_compressor()
 *
 * @brief   -------------------------------------------------
 *            ~chd_file_compressor - destructor
 *          -------------------------------------------------.
 */

chd_file_compressor::~chd_file_compressor()
{
	compress_abort();
}

void chd_file_compressor::compress_abort() noexcept
{
#ifndef __EMSCRIPTEN__
	m_abort.store(true, std::memory_order_release);
	{
		std::lock_guard<std::mutex> lock(m_read_mutex);
		m_read_stop = true;
		m_read_pending = 0;
	}
	m_read_cv.notify_all();
	if (m_read_thread.joinable())
		m_read_thread.join();

	{
		std::lock_guard<std::mutex> lock(m_work_mutex);
		m_work_stop = true;
		m_work_head = m_work_tail = m_work_count = 0;
	}
	m_work_cv.notify_all();
	for (auto &t : m_workers)
		if (t.joinable())
			t.join();
	m_workers.clear();

	m_read_stop = false;
	m_read_active = false;
	m_work_stop = false;
	m_abort.store(false, std::memory_order_relaxed);
#endif
}

#ifndef __EMSCRIPTEN__
void chd_file_compressor::wait_read_idle()
{
	if (!m_read_thread.joinable())
		return;
	std::unique_lock<std::mutex> lock(m_read_mutex);
	m_read_cv.wait(lock, [this]() { return m_read_pending == 0 && !m_read_active; });
}

void chd_file_compressor::reader_loop()
{
	while (true)
	{
		{
			std::unique_lock<std::mutex> lock(m_read_mutex);
			m_read_cv.wait(lock, [this]() { return m_read_stop || m_read_pending > 0; });
			if (m_read_stop)
				return;
			m_read_pending--;
			m_read_active = true;
		}
		async_read();
		{
			std::lock_guard<std::mutex> lock(m_read_mutex);
			m_read_active = false;
		}
		m_read_cv.notify_all();
	}
}

void chd_file_compressor::worker_loop(uint32_t threadid)
{
	while (true)
	{
		work_item *item = nullptr;
		{
			std::unique_lock<std::mutex> lock(m_work_mutex);
			m_work_cv.wait(lock, [this]() { return m_work_stop || m_work_count > 0; });
			if (m_work_stop)
				return;
			item = m_work_ring[m_work_head];
			m_work_head = (m_work_head + 1) % m_work_buffer_hunks;
			m_work_count--;
		}
		if (!m_abort.load(std::memory_order_acquire) && !m_has_read_error.load(std::memory_order_acquire))
		{
			try
			{
				if (item->m_walking_parent)
					async_walk_parent(*item);
				else
					async_compress_hunk(*item, threadid);
			}
			catch (std::error_condition const &err)
			{
				{
					std::lock_guard<std::mutex> lock(m_done_mutex);
					if (!m_has_read_error.load(std::memory_order_relaxed))
					{
						m_read_error = err;
						m_has_read_error.store(true, std::memory_order_release);
					}
				}
				m_done_cv.notify_one();
			}
			catch (...)
			{
				{
					std::lock_guard<std::mutex> lock(m_done_mutex);
					if (!m_has_read_error.load(std::memory_order_relaxed))
					{
						m_read_error = std::errc::not_enough_memory;
						m_has_read_error.store(true, std::memory_order_release);
					}
				}
				m_done_cv.notify_one();
			}
		}
		item->m_status.store(WS_COMPLETE, std::memory_order_release);
		{
			std::lock_guard<std::mutex> lock(m_done_mutex);
		}
		m_done_cv.notify_one();
	}
}
#endif

/**
 * @fn  void chd_file_compressor::compress_begin()
 *
 * @brief   -------------------------------------------------
 *            compress_begin - initiate compression
 *          -------------------------------------------------.
 */

void chd_file_compressor::compress_begin()
{
	compress_abort();

	// reset state
	m_walking_parent = bool(m_parent);
	m_total_in.store(0, std::memory_order_relaxed);
	m_total_out = 0;
	m_compsha1.reset();

	// reset our maps
	m_parent_map.reset();
	m_current_map.reset();

	// reset read state
	m_read_queue_offset = 0;
	m_read_done_offset.store(0, std::memory_order_relaxed);
	m_has_read_error.store(false, std::memory_order_relaxed);
	m_read_error.clear();

	// reset work item state (Discpress: target 8 MiB per buffer -> 4 MiB half-reads for DVD throughput;
	// keep 256 hunks when walking a parent; always a multiple of 256 for stateless Tier-R tail padding)
	uint32_t target_hunks = m_parent ? 256u : std::clamp<uint32_t>((8u << 20) / hunk_bytes(), 256u, 4096u);
#ifdef __EMSCRIPTEN__
	m_ckpt_stride = (!m_parent && compressed()) ? wasm_ckpt_enabled(hunk_bytes(), hunk_count()) : 0u;
	m_ckpt_snap_wr = 0;
	m_ckpt_delta.clear();
	for (auto &s : m_ckpt_snaps)
		s.hunk = ~uint32_t(0);
	if (m_ckpt_stride > 0u && m_ckpt_stride < target_hunks / 2u)
		target_hunks = std::max<uint32_t>(256u, m_ckpt_stride);
#endif
	m_work_buffer_hunks = (target_hunks / 256u) * 256u;
	if (m_work_buffer_hunks < 256u)
		m_work_buffer_hunks = 256u;
#ifdef __EMSCRIPTEN__
	if (m_ckpt_stride > 0u)
	{
		// (at hunks where a read ends and the page has the SHA-1, which it keeps every 256: half a buffer isn't
		// always a multiple of that. 9,792-byte hunks have 768, and a checkpoint at 3,456 waited for ever)
		uint32_t const half = m_work_buffer_hunks / 2u, step = (half % 256u) ? m_work_buffer_hunks : half;
		m_ckpt_stride = ((m_ckpt_stride + step - 1u) / step) * step;
	}
#endif
	m_work_buffer.resize(size_t(hunk_bytes()) * (m_work_buffer_hunks + 1));
	memset(m_work_buffer.data(), 0, m_work_buffer.size());
	m_compressed_buffer.resize(size_t(hunk_bytes()) * m_work_buffer_hunks);
	m_work_item = std::make_unique<work_item[]>(m_work_buffer_hunks);
	for (uint32_t itemnum = 0; itemnum < m_work_buffer_hunks; itemnum++)
	{
		work_item &item = m_work_item[itemnum];
		item.m_compressor = this;
		item.m_status.store(WS_READY, std::memory_order_relaxed);
		item.m_data = &m_work_buffer[size_t(hunk_bytes()) * itemnum];
		item.m_compressed = &m_compressed_buffer[size_t(hunk_bytes()) * itemnum];
		item.m_hash.resize(hunk_bytes() / unit_bytes());
	}

	// initialize codec instances (Discpress: 1 in browser; 1 per native worker with no 16-thread cap)
#ifdef __EMSCRIPTEN__
	uint32_t const nworkers = 1;
#else
	extern int osd_num_processors;
	uint32_t const hw = std::max<uint32_t>(1, std::thread::hardware_concurrency());
	uint32_t const req = (osd_num_processors > 0) ? uint32_t(osd_num_processors) : hw;
	uint32_t const cap = std::min<uint32_t>(m_work_buffer_hunks, std::max<uint32_t>(4 * hw, 64));
	uint32_t const nworkers = std::min(req, cap);
	m_work_ring.assign(m_work_buffer_hunks, nullptr);
#endif
	m_codecs.clear();
	m_codecs.reserve(nworkers);
	for (uint32_t i = 0; i < nworkers; i++)
		m_codecs.push_back(std::make_unique<chd_compressor_group>(*this, m_compression));

	// reset write state
	m_write_hunk = 0;

#ifdef __EMSCRIPTEN__
	// Discpress: helper workers, and whether they can read the source
	uint32_t const par_flags = (m_libdeflate ? 1u : 0u) | (m_ultra ? 2u : 0u) | (uint32_t(m_zstd_level) << 8);
	s_wasm_par = compressed() ? wasm_par_enabled(hunk_bytes(), unit_bytes(), m_compression, par_flags) : 0;
	m_wasm_plan = m_wasm_hash = false;
	if (s_wasm_par)
	{
		std::vector<source_run> runs;
		if (source_plan(runs))
		{
			for (source_run const &run : runs)
				wasm_par_source_run(run.file.c_str(), double(run.dst), double(run.src), double(run.units), run.src_unit, run.dst_unit, run.swap ? 1 : 0);
			m_wasm_plan = wasm_par_source_ready(double(logical_bytes())) != 0;
		}
	}

	// Discpress: restore from OPFS checkpoint if one matches this job & parameters
	if (m_ckpt_stride > 0u && !m_parent && compressed() && m_file)
	{
		uint64_t meta_end = 0;
		if (!m_file->length(meta_end))
		{
			uint8_t out_state[112] = { 0 };
			int const resumed = wasm_ckpt_try_resume(this, hunk_bytes(), hunk_count(), unit_bytes(), m_compression, double(logical_bytes()), double(meta_end), out_state);
			bool ok = false;
			if (resumed == 1)
			{
				uint32_t const next_hunk = get_u32le(&out_state[0]);
				uint64_t const write_offset = get_u64le(&out_state[4]);
				uint64_t const total_out = get_u64le(&out_state[12]);
				util::sha1_creator::state_t const st = get_sha1_state(&out_state[20]);
				auto *cf = dynamic_cast<util::core_file *>(m_file.get());
				if (cf && next_hunk > 0u && (next_hunk % 256u) == 0u && next_hunk + 256u < m_hunkcount &&
						write_offset >= meta_end && !cf->truncate(write_offset))
				{
					uint64_t const byte_pos = uint64_t(next_hunk) * hunk_bytes();
					m_write_hunk = next_hunk;
					m_read_queue_offset = byte_pos;
					m_read_done_offset.store(byte_pos, std::memory_order_relaxed);
					m_total_in.store(byte_pos, std::memory_order_relaxed);
					m_total_out = total_out;
					m_compsha1.load_state(st);
					ok = true;
				}
			}
			if (resumed < 0) // the source isn't what the checkpoint was made from: the page starts again
			{
				m_read_error = std::errc::operation_canceled;
				m_has_read_error.store(true, std::memory_order_release);
			}
			if (!ok)
			{
				memset(m_rawmap.data(), 0xff, m_rawmap.size());
				m_current_map.reset();
			}
		}
	}
	if (s_wasm_par)
	{
		uint8_t sha92[92];
		put_sha1_state(sha92, m_compsha1.save_state());
		m_wasm_hash = wasm_par_hash_begin(sha92, m_write_hunk, m_hunkcount, double(logical_bytes()), m_wasm_plan ? 1 : 0) != 0;
	}
#else
	if (nworkers > 1)
	{
		m_read_pending = 0;
		m_read_active = false;
		m_read_stop = false;
		m_work_head = m_work_tail = m_work_count = 0;
		m_work_stop = false;
		m_abort.store(false, std::memory_order_relaxed);
		m_read_thread = std::thread(&chd_file_compressor::reader_loop, this);
		m_workers.reserve(nworkers);
		for (uint32_t i = 0; i < nworkers; i++)
			m_workers.emplace_back(&chd_file_compressor::worker_loop, this, i);
	}
#endif
}

/**
 * @fn  std::error_condition chd_file_compressor::compress_continue(double &progress, double &ratio)
 *
 * @brief   -------------------------------------------------
 *            compress_continue - continue compression
 *          -------------------------------------------------.
 *
 * @param [in,out]  progress    The progress.
 * @param [in,out]  ratio       The ratio.
 *
 * @return  A std::error_condition.
 */

std::error_condition chd_file_compressor::compress_continue(double &progress, double &ratio)
{
	// if we got an error, return the error
	if (UNEXPECTED(m_has_read_error.load(std::memory_order_acquire)))
	{
#ifndef __EMSCRIPTEN__
		std::lock_guard<std::mutex> lock(m_done_mutex);
#endif
		return m_read_error;
	}

	// if done reading, queue some more
	while (m_read_queue_offset < m_logicalbytes)
	{
#ifndef __EMSCRIPTEN__
		if (!m_workers.empty())
		{
			std::lock_guard<std::mutex> lock(m_read_mutex);
			if (m_read_pending + (m_read_active ? 1 : 0) >= 2)
				break;
		}
#endif
		// see if we have enough free work items to read the next half of a buffer (Discpress: or what is left of
		// one, after a checkpoint in the middle)
		uint32_t const startitem = uint32_t(m_read_queue_offset / hunk_bytes());
		uint32_t const half = m_work_buffer_hunks / 2;
		uint32_t const enditem = startitem + half - startitem % half;
		uint32_t curitem = startitem;
		while ((curitem < enditem) && (m_work_item[curitem % m_work_buffer_hunks].m_status.load(std::memory_order_acquire) == WS_READY))
			++curitem;

		// if it's not all clear, defer
		if (curitem != enditem)
			break;

		// if we're walking the parent, we want one more item to have cleared so we
		// can read an extra hunk there
		if (m_walking_parent && m_work_item[curitem % m_work_buffer_hunks].m_status.load(std::memory_order_acquire) != WS_READY)
			break;

		// queue the next read
		for (curitem = startitem; curitem < enditem; curitem++)
			m_work_item[curitem % m_work_buffer_hunks].m_status.store(WS_READING, std::memory_order_release);
		m_read_queue_offset += uint64_t(enditem - startitem) * hunk_bytes();
#ifndef __EMSCRIPTEN__
		if (!m_workers.empty())
		{
			{
				std::lock_guard<std::mutex> lock(m_read_mutex);
				m_read_pending++;
			}
			m_read_cv.notify_one();
		}
		else
#endif
		{
			async_read();
			if (UNEXPECTED(m_has_read_error.load(std::memory_order_acquire)))
				return m_read_error;
		}
	}

	// flush out any finished items
	while (m_work_item[m_write_hunk % m_work_buffer_hunks].m_status.load(std::memory_order_acquire) == WS_COMPLETE)
	{
		if (UNEXPECTED(m_has_read_error.load(std::memory_order_acquire)))
		{
#ifndef __EMSCRIPTEN__
			std::lock_guard<std::mutex> lock(m_done_mutex);
#endif
			return m_read_error;
		}

		work_item &item = m_work_item[m_write_hunk % m_work_buffer_hunks];

#ifdef __EMSCRIPTEN__
		// Discpress: the page's SHA-1 has to be there before a checkpoint, or the end, needs it
		if (m_wasm_hash && !m_walking_parent)
		{
			uint32_t const next = m_write_hunk + 1;
			bool const ckpt = m_ckpt_stride > 0u && next + 256u < m_hunkcount && ((next % m_ckpt_stride == 0u) || ((next % 256u == 0u) && wasm_ckpt_requested()));
			if ((ckpt || next == m_hunkcount) && !wasm_par_hash_state(next, nullptr))
				break;
		}
#endif

		if (m_walking_parent)
		{
			// for parent walking, just add to the hashmap
			uint32_t const uph = hunk_bytes() / unit_bytes();
			uint32_t units = uph;
			if (item.m_hunknum == hunk_count() - 1 || !compressed())
				units = 1;
			for (uint32_t unit = 0; unit < units; unit++)
			{
				if (m_parent_map.find(item.m_hash[unit].m_crc16, item.m_hash[unit].m_sha1) == hashmap::NOT_FOUND)
					m_parent_map.add(uint64_t(item.m_hunknum) * uph + unit, item.m_hash[unit].m_crc16, item.m_hash[unit].m_sha1);
			}
		}
		else if (!compressed())
		{
			// if we're uncompressed, use regular writes
			std::error_condition err = write_hunk(item.m_hunknum, item.m_data);
			if (UNEXPECTED(err))
				return err;

			// writes of all-0 data don't actually take space, so see if we count this
			chd_codec_type codec = CHD_CODEC_NONE;
			uint32_t complen;
			err = hunk_info(item.m_hunknum, codec, complen);
			if (!err && codec == CHD_CODEC_NONE) // TODO: report error?
				m_total_out += m_hunkbytes;
		}
		else if (uint64_t const selfhunk = m_current_map.find(item.m_hash[0].m_crc16, item.m_hash[0].m_sha1); selfhunk != hashmap::NOT_FOUND)
		{
			// the hunk is in the self map
			hunk_copy_from_self(item.m_hunknum, selfhunk);
		}
		else
		{
			// if not, see if it's in the parent map
			uint64_t const parentunit = m_parent ? m_parent_map.find(item.m_hash[0].m_crc16, item.m_hash[0].m_sha1) : hashmap::NOT_FOUND;
			if (parentunit != hashmap::NOT_FOUND)
			{
				hunk_copy_from_parent(item.m_hunknum, parentunit);
			}
			else
			{
				uint8_t const *stored = item.m_data;
#ifdef __EMSCRIPTEN__
				// a helper worker skipped this hunk as a probable duplicate, but it is not in the map: compress it here
				if (item.m_compression == -2)
				{
					if (m_wasm_plan && !load_item(item))
						return m_read_error;
					item.m_compression = item.m_codecs->find_best_compressor(item.m_data, item.m_compressed, item.m_complen, item.m_try);
				}
				else if (m_wasm_plan)
					stored = item.m_compressed; // the helper read the data, and sent it back
#endif
				// otherwise, append it compressed and add to the self map
				// A parallel helper omits stored payloads. m_data stays live until WS_READY.
				hunk_write_compressed(item.m_hunknum, item.m_compression, item.m_compression == -1 ? stored : item.m_compressed, item.m_complen, item.m_hash[0].m_crc16);
				m_total_out += item.m_complen;
				m_current_map.add(item.m_hunknum, item.m_hash[0].m_crc16, item.m_hash[0].m_sha1);
			}
		}

#ifdef __EMSCRIPTEN__
		// Discpress: record 32B/hunk delta (12B rawmap + 20B sha1 for unique hunks) for crash-resumable checkpoints
		if (m_ckpt_stride > 0u && !m_walking_parent && compressed())
		{
			uint8_t const *const raw = &m_rawmap[size_t(item.m_hunknum) * 12];
			size_t const off = m_ckpt_delta.size();
			m_ckpt_delta.resize(off + 32);
			memcpy(&m_ckpt_delta[off], raw, 12);
			if (raw[0] <= COMPRESSION_NONE)
				memcpy(&m_ckpt_delta[off + 12], item.m_hash[0].m_sha1.m_raw, 20);
			else
				memset(&m_ckpt_delta[off + 12], 0, 20);
		}
#endif

		// reset the item and advance
		item.m_status.store(WS_READY, std::memory_order_release);
		m_write_hunk++;

#ifdef __EMSCRIPTEN__
		if (m_ckpt_stride > 0u && !m_walking_parent && compressed() && m_write_hunk + 256u < m_hunkcount)
		{
			bool const due = (m_write_hunk % m_ckpt_stride == 0u) || ((m_write_hunk % 256u == 0u) && wasm_ckpt_requested());
			if (due && !m_ckpt_delta.empty())
			{
				uint8_t sha92[92];
				bool snap = m_wasm_hash && wasm_par_hash_state(m_write_hunk, sha92);
				for (auto const &s : m_ckpt_snaps)
				{
					if (!m_wasm_hash && s.hunk == m_write_hunk)
					{
						put_sha1_state(sha92, s.sha1);
						snap = true;
						break;
					}
				}
				uint64_t file_len = 0;
				if (snap && m_file && !m_file->length(file_len))
				{
					int const ok = wasm_ckpt_save(m_write_hunk, m_hunkcount, double(file_len), double(m_total_out), sha92, m_ckpt_delta.data(), uint32_t(m_ckpt_delta.size() / 32));
					if (ok)
						m_ckpt_delta.clear();
					else
					{
						m_ckpt_stride = 0u;
						std::vector<uint8_t>().swap(m_ckpt_delta);
					}
				}
			}
		}
#endif

		// if we hit the end, finalize
		if (m_write_hunk == m_hunkcount)
		{
#ifndef __EMSCRIPTEN__
			wait_read_idle();
			if (UNEXPECTED(m_has_read_error.load(std::memory_order_acquire)))
			{
				std::lock_guard<std::mutex> lock(m_done_mutex);
				return m_read_error;
			}
#endif
			if (m_walking_parent)
			{
				// if this is just walking the parent, reset and get ready for compression
				m_walking_parent = false;
				m_read_queue_offset = 0;
				m_read_done_offset.store(0, std::memory_order_relaxed);
				m_write_hunk = 0;
				for (uint32_t itemnum = 0; itemnum < m_work_buffer_hunks; itemnum++)
					m_work_item[itemnum].m_status.store(WS_READY, std::memory_order_relaxed);
			}
			else
			{
				// stop threads and if we're compressed, write the final SHA1 and map
				compress_abort();
				// Discpress: release compression hash maps, buffers and codecs before compress_v5_map()
				// allocates its RLE/compressed map buffers (~80-110+ MiB lower DVD-9 peak RAM)
				m_current_map.reset();
				m_parent_map.reset();
				std::vector<uint8_t>().swap(m_work_buffer);
				std::vector<uint8_t>().swap(m_compressed_buffer);
				m_work_item.reset();
				m_codecs.clear();
				m_codecs.shrink_to_fit();
#ifdef __EMSCRIPTEN__
				std::vector<uint8_t>().swap(m_ckpt_delta);
				if (m_wasm_hash)
				{
					uint8_t sha92[92];
					if (!wasm_par_hash_state(m_hunkcount, sha92))
						return std::errc::io_error;
					m_compsha1.load_state(get_sha1_state(sha92));
				}
#endif
				if (!compressed())
					return std::error_condition();
				std::error_condition err = set_raw_sha1(m_compsha1.finish());
				if (UNEXPECTED(err))
					return err;
				return compress_v5_map();
			}
		}
	}

	// update progress and ratio
	if (m_walking_parent)
		progress = double(m_read_done_offset.load(std::memory_order_relaxed)) / double(logical_bytes());
	else
		progress = double(m_write_hunk) / double(m_hunkcount);
	uint64_t const total_in = m_total_in.load(std::memory_order_relaxed);
	ratio = (total_in == 0) ? 1.0 : double(m_total_out) / double(total_in);

	// if we're waiting for work, sleep on the condition variable until the next hunk finishes or errors
#ifndef __EMSCRIPTEN__
	if (!m_workers.empty())
	{
		std::unique_lock<std::mutex> lock(m_done_mutex);
		m_done_cv.wait(lock, [this]() {
			int32_t const st = m_work_item[m_write_hunk % m_work_buffer_hunks].m_status.load(std::memory_order_acquire);
			return st == WS_COMPLETE || st == WS_READY || m_has_read_error.load(std::memory_order_acquire);
		});
	}
#endif

	return m_walking_parent ? error::WALKING_PARENT : error::COMPRESSING;
}

/**
 * @fn  void chd_file_compressor::async_walk_parent(work_item &item)
 *
 * @brief   Asynchronous walk parent.
 *
 * @param [in,out]  item    The item.
 */

void chd_file_compressor::async_walk_parent(work_item &item)
{
	// compute CRC-16 and SHA-1 hashes for each unit, unless we're the last one or we're uncompressed
	uint32_t units = hunk_bytes() / unit_bytes();
	if (item.m_hunknum == m_hunkcount - 1 || !compressed())
		units = 1;
	for (uint32_t unit = 0; unit < units; unit++)
	{
		item.m_hash[unit].m_crc16 = util::crc16_creator::simple(item.m_data + unit * unit_bytes(), hunk_bytes());
		item.m_hash[unit].m_sha1 = util::sha1_creator::simple(item.m_data + unit * unit_bytes(), hunk_bytes());
	}
}

/**
 * @fn  void chd_file_compressor::async_compress_hunk(work_item &item, uint32_t threadid)
 *
 * @brief   Asynchronous compress hunk.
 *
 * @param [in,out]  item    The item.
 * @param   threadid        The threadid.
 */

void chd_file_compressor::async_compress_hunk(work_item &item, uint32_t threadid)
{
	// use our thread's codec
	assert(threadid < m_codecs.size());
	item.m_codecs = m_codecs[threadid].get();

	// compute CRC-16 and SHA-1 hashes
	item.m_hash[0].m_crc16 = util::crc16_creator::simple(item.m_data, hunk_bytes());
	item.m_hash[0].m_sha1 = util::sha1_creator::simple(item.m_data, hunk_bytes());

	// find the best compression scheme, unless we already have a self or parent match
	// (note we may miss a self match from blocks not yet added, but this just results in extra work)
	if ((m_current_map.find(item.m_hash[0].m_crc16, item.m_hash[0].m_sha1) == hashmap::NOT_FOUND) &&
			(m_parent_map.find(item.m_hash[0].m_crc16, item.m_hash[0].m_sha1) == hashmap::NOT_FOUND))
		item.m_compression = item.m_codecs->find_best_compressor(item.m_data, item.m_compressed, item.m_complen, item.m_try);
}

//-------------------------------------------------
//  codec_plan_codecs - Discpress: the codec slots
//  the codec plan tries for a hunk that holds
//  content, a bit per slot
//-------------------------------------------------

uint32_t chd_file_compressor::codec_plan_codecs(hunk_content content) const noexcept
{
	// CD audio: cdfl; CD data: cdlz (with adaptive bit 4 fallback to cdzl if >75% entropy);
	// other data: every codec but flac (with bit 5 200ns PCM probe if flac is configured).
	// Without those codecs in the list, or for a hunk that holds both kinds, every codec is tried.
	// Data whose list has LZMA and deflate (or cdlz and cdzl) tries deflate first where that can save LZMA
	// the work (find_best_compressor; bit 6, and bit 4 for CDs).
	uint32_t all = 0, flac = 0, cdlz = 0, cdzl = 0, raw_flac = 0, lzma = 0, deflate = 0;
	for (int slot = 0; slot < 4; slot++)
	{
		chd_codec_type const type = m_compression[slot];
		if (type == CHD_CODEC_NONE)
			continue;
		all |= 1u << slot;
		if ((type == CHD_CODEC_CD_FLAC) || (type == CHD_CODEC_FLAC))
			flac |= 1u << slot;
		if (type == CHD_CODEC_FLAC)
			raw_flac |= 1u << slot;
		if (type == CHD_CODEC_LZMA)
			lzma |= 1u << slot;
		if (type == CHD_CODEC_ZLIB)
			deflate |= 1u << slot;
		if (type == CHD_CODEC_CD_LZMA)
			cdlz |= 1u << slot;
		if (type == CHD_CODEC_CD_ZLIB)
			cdzl |= 1u << slot;
	}
	uint32_t codecs = all;
	if (content == hunk_content::AUDIO)
		codecs = flac;
	else if (content == hunk_content::DATA)
	{
		if (cdlz)
			codecs = cdlz | (cdzl ? 0x10u : 0u);
		else
			codecs = (all & ~flac) | (raw_flac ? 0x20u : 0u) | (lzma && deflate ? 0x40u : 0u);
	}
	return (codecs & 0x0fu) ? codecs : all;
}

/**
 * @fn  void chd_file_compressor::async_read()
 *
 * @brief   Asynchronous read.
 */

void chd_file_compressor::async_read()
{
	// if in the error or abort state, stop
#ifndef __EMSCRIPTEN__
	if (UNEXPECTED(m_abort.load(std::memory_order_acquire)))
		return;
#endif
	if (UNEXPECTED(m_has_read_error.load(std::memory_order_acquire)))
		return;

	uint64_t const read_done = m_read_done_offset.load(std::memory_order_relaxed);
	if (UNEXPECTED(read_done >= logical_bytes()))
		return;

	// determine parameters for the read
	uint64_t const work_buffer_bytes = uint64_t(m_work_buffer_hunks) * hunk_bytes();
	// Discpress: to the end of this half of the buffer. A conversion can go on from a checkpoint in the middle of one,
	// and a whole half read from there would run past the buffer, into which only its first part would then have gone
	uint32_t numbytes = uint32_t(std::min<uint64_t>(work_buffer_bytes / 2 - read_done % (work_buffer_bytes / 2), logical_bytes() - read_done));

	uint8_t *const dest = m_work_buffer.data() + (read_done % work_buffer_bytes);
	assert(!(read_done % hunk_bytes()));
	uint64_t const end_offset = read_done + numbytes;
	bool const walking_parent = m_walking_parent;

	// catch any exceptions coming out of here
	try
	{
		// do the read
		if (walking_parent)
		{
			// if walking the parent, read in hunks from the parent CHD
			uint64_t curoffs = read_done;
			uint8_t *curdest = dest;
			uint32_t curhunk = uint32_t(read_done / hunk_bytes());
			while (curoffs < end_offset + 1)
			{
				std::error_condition err = m_parent->read_hunk(curhunk, curdest);
				if (err && (error::HUNK_OUT_OF_RANGE != err)) // FIXME: fix the code so it doesn't depend on trying to read past the end of the parent CHD
					throw err;
				curoffs += hunk_bytes();
				curdest += hunk_bytes();
				++curhunk;
			}
		}
#ifdef __EMSCRIPTEN__
		else if (m_wasm_plan)
		{
			// Discpress: the helper workers read the source themselves
		}
#endif
		else
		{
			// otherwise, call the virtual function
			read_data(dest, read_done, numbytes);

			// Discpress: stateless Tier-R 256-hunk tail rule when m_work_buffer_hunks > 256.
			// Upstream MAME 0.289 leaves trailing bytes past logical_bytes in the final hunk
			// untouched from hunk (last_hunk - 256) (or 0 if last_hunk < 256). Replicate that
			// exact tail from our >=512-hunk ring so output stays 100% byte-identical.
			if (m_work_buffer_hunks > 256u && end_offset == logical_bytes())
			{
				uint32_t const tail = uint32_t(logical_bytes() % hunk_bytes());
				if (tail != 0)
				{
					uint32_t const last_hunk = m_hunkcount - 1;
					uint8_t *const last_ptr = &m_work_buffer[size_t(hunk_bytes()) * (last_hunk % m_work_buffer_hunks)];
					uint32_t const pad = hunk_bytes() - tail;
					if (last_hunk < 256u)
						memset(last_ptr + tail, 0, pad);
					else
					{
						uint8_t const *const prev_ptr = &m_work_buffer[size_t(hunk_bytes()) * ((last_hunk - 256u) % m_work_buffer_hunks)];
						memcpy(last_ptr + tail, prev_ptr + tail, pad);
					}
				}
			}
		}

		// continue the running SHA-1 and advance read pointer before handing off to workers
		if (!walking_parent)
		{
#ifdef __EMSCRIPTEN__
			if (compressed() && !m_wasm_hash)
#else
			if (compressed())
#endif
			{
				m_compsha1.append(dest, numbytes);
#ifdef __EMSCRIPTEN__
				if (m_ckpt_stride > 0u && end_offset < logical_bytes())
				{
					uint32_t const end_hunk = uint32_t(end_offset / hunk_bytes());
					if ((end_hunk % 256u) == 0u && end_hunk + 256u < m_hunkcount)
					{
						ckpt_snap_t &slot = m_ckpt_snaps[m_ckpt_snap_wr++ & 3u];
						slot.hunk = end_hunk;
						slot.sha1 = m_compsha1.save_state();
					}
				}
#endif
			}
			m_total_in.fetch_add(numbytes, std::memory_order_relaxed);
		}
		m_read_done_offset.store(end_offset, std::memory_order_relaxed);

		// spawn off work for each hunk
#ifndef __EMSCRIPTEN__
		if (!m_workers.empty())
		{
			if (!compressed() && !walking_parent)
			{
				for (uint64_t curoffs = read_done; curoffs < end_offset; curoffs += hunk_bytes())
				{
					uint32_t const hunknum = uint32_t(curoffs / hunk_bytes());
					work_item &item = m_work_item[hunknum % m_work_buffer_hunks];
					assert(item.m_status.load(std::memory_order_relaxed) == WS_READING);
					item.m_hunknum = hunknum;
					item.m_walking_parent = false;
					item.m_status.store(WS_COMPLETE, std::memory_order_release);
				}
				{
					std::lock_guard<std::mutex> lock(m_done_mutex);
				}
				m_done_cv.notify_one();
				return;
			}
			{
				std::lock_guard<std::mutex> lock(m_work_mutex);
				for (uint64_t curoffs = read_done; curoffs < end_offset; curoffs += hunk_bytes())
				{
					uint32_t const hunknum = uint32_t(curoffs / hunk_bytes());
					work_item &item = m_work_item[hunknum % m_work_buffer_hunks];
					assert(item.m_status.load(std::memory_order_relaxed) == WS_READING);
					item.m_hunknum = hunknum;
					item.m_walking_parent = walking_parent;
					item.m_try = (m_codec_plan && !walking_parent) ? codec_plan_codecs(read_content(curoffs, hunk_bytes())) : 0x0f;
					item.m_status.store(WS_QUEUED, std::memory_order_release);
					m_work_ring[m_work_tail] = &item;
					m_work_tail = (m_work_tail + 1) % m_work_buffer_hunks;
					m_work_count++;
				}
			}
			m_work_cv.notify_all();
			return;
		}
#endif
		for (uint64_t curoffs = read_done; curoffs < end_offset; curoffs += hunk_bytes())
		{
			uint32_t const hunknum = uint32_t(curoffs / hunk_bytes());
			work_item &item = m_work_item[hunknum % m_work_buffer_hunks];
			assert(item.m_status.load(std::memory_order_relaxed) == WS_READING);
			item.m_hunknum = hunknum;
			item.m_walking_parent = walking_parent;
			item.m_try = (m_codec_plan && !walking_parent) ? codec_plan_codecs(read_content(curoffs, hunk_bytes())) : 0x0f;
#ifdef __EMSCRIPTEN__
			if (s_wasm_par && !walking_parent && compressed())
			{
				item.m_codecs = m_codecs[0].get();
				item.m_status.store(WS_QUEUED, std::memory_order_release);
				wasm_par_submit(&item, m_wasm_plan ? nullptr : item.m_data, hunk_bytes(), item.m_try, hunknum);
				continue;
			}
#endif
			if (!compressed() && !walking_parent)
			{
				item.m_status.store(WS_COMPLETE, std::memory_order_release);
				continue;
			}
			item.m_status.store(WS_QUEUED, std::memory_order_release);
			if (walking_parent)
				async_walk_parent(item);
			else
				async_compress_hunk(item, 0);
			item.m_status.store(WS_COMPLETE, std::memory_order_release);
		}
	}
	catch (std::error_condition const &err)
	{
		fprintf(stderr, "CHD error occurred: %s\n", err.message().c_str());
#ifndef __EMSCRIPTEN__
		{
			std::lock_guard<std::mutex> lock(m_done_mutex);
			m_read_error = err;
			m_has_read_error.store(true, std::memory_order_release);
		}
		m_done_cv.notify_one();
#else
		m_read_error = err;
		m_has_read_error.store(true, std::memory_order_release);
#endif
	}
	catch (std::exception const &ex)
	{
		fprintf(stderr, "exception occurred: %s\n", ex.what());
#ifndef __EMSCRIPTEN__
		{
			std::lock_guard<std::mutex> lock(m_done_mutex);
			m_read_error = std::errc::io_error; // TODO: revisit this error code
			m_has_read_error.store(true, std::memory_order_release);
		}
		m_done_cv.notify_one();
#else
		m_read_error = std::errc::io_error; // TODO: revisit this error code
		m_has_read_error.store(true, std::memory_order_release);
#endif
	}
}



//**************************************************************************
//  CHD COMPRESSOR HASHMAP
//**************************************************************************

/**
 * @fn  chd_file_compressor::hashmap::hashmap()
 *
 * @brief   -------------------------------------------------
 *            hashmap - constructor
 *          -------------------------------------------------.
 */

chd_file_compressor::hashmap::hashmap() :
	m_block_list(new entry_block(nullptr))
{
	// initialize the map to empty
	for (auto &slot : m_map)
		slot.store(nullptr, std::memory_order_relaxed);
}

/**
 * @fn  chd_file_compressor::hashmap::~hashmap()
 *
 * @brief   -------------------------------------------------
 *            ~hashmap - destructor
 *          -------------------------------------------------.
 */

chd_file_compressor::hashmap::~hashmap()
{
	reset();
	delete m_block_list;
}

/**
 * @fn  void chd_file_compressor::hashmap::reset()
 *
 * @brief   -------------------------------------------------
 *            reset - reset the state of the map
 *          -------------------------------------------------.
 */

void chd_file_compressor::hashmap::reset()
{
	// delete all the blocks
	while (m_block_list->m_next != nullptr)
	{
		entry_block *block = m_block_list;
		m_block_list = block->m_next;
		delete block;
	}
	m_block_list->m_nextalloc = 0;

	// reset the hash
	for (auto &slot : m_map)
		slot.store(nullptr, std::memory_order_relaxed);
}

/**
 * @fn  uint64_t chd_file_compressor::hashmap::find(crc16_t crc16, sha1_t sha1)
 *
 * @brief   -------------------------------------------------
 *            find - find an item in the CRC map
 *          -------------------------------------------------.
 *
 * @param   crc16   The CRC 16.
 * @param   sha1    The first sha.
 *
 * @return  An uint64_t.
 */

uint64_t chd_file_compressor::hashmap::find(util::crc16_t crc16, util::sha1_t sha1) const noexcept
{
	// look up the entry in the map
	for (entry_t *entry = m_map[crc16].load(std::memory_order_acquire); entry; entry = entry->m_next)
		if (entry->m_sha1 == sha1)
			return uint64_t(entry->m_itemnum_lo) | (uint64_t(entry->m_itemnum_hi) << 32);
	return NOT_FOUND;
}

/**
 * @fn  void chd_file_compressor::hashmap::add(uint64_t itemnum, crc16_t crc16, sha1_t sha1)
 *
 * @brief   -------------------------------------------------
 *            add - add an item to the CRC map
 *          -------------------------------------------------.
 *
 * @param   itemnum The itemnum.
 * @param   crc16   The CRC 16.
 * @param   sha1    The first sha.
 */

void chd_file_compressor::hashmap::add(uint64_t itemnum, util::crc16_t crc16, util::sha1_t sha1)
{
	// add to the appropriate map
	if (m_block_list->m_nextalloc == std::size(m_block_list->m_array))
		m_block_list = new entry_block(m_block_list);
	entry_t *entry = &m_block_list->m_array[m_block_list->m_nextalloc++];
	entry->m_itemnum_lo = uint32_t(itemnum);
	entry->m_itemnum_hi = uint32_t(itemnum >> 32);
	entry->m_sha1 = sha1;
	entry->m_next = m_map[crc16].load(std::memory_order_relaxed);
	m_map[crc16].store(entry, std::memory_order_release);
}

std::error_condition chd_file::check_is_hd() const noexcept
{
	metadata_entry metaentry;
	return metadata_find(HARD_DISK_METADATA_TAG, 0, metaentry);
}

std::error_condition chd_file::check_is_cd() const noexcept
{
	metadata_entry metaentry;
	std::error_condition err = metadata_find(CDROM_OLD_METADATA_TAG, 0, metaentry);
	if (err == error::METADATA_NOT_FOUND)
		err = metadata_find(CDROM_TRACK_METADATA_TAG, 0, metaentry);
	if (err == error::METADATA_NOT_FOUND)
		err = metadata_find(CDROM_TRACK_METADATA2_TAG, 0, metaentry);
	return err;
}

std::error_condition chd_file::check_is_gd() const noexcept
{
	metadata_entry metaentry;
	std::error_condition err = metadata_find(GDROM_OLD_METADATA_TAG, 0, metaentry);
	if (err == error::METADATA_NOT_FOUND)
		err = metadata_find(GDROM_TRACK_METADATA_TAG, 0, metaentry);
	return err;
}

std::error_condition chd_file::check_is_dvd() const noexcept
{
	metadata_entry metaentry;
	return metadata_find(DVD_METADATA_TAG, 0, metaentry);
}

std::error_condition chd_file::check_is_av() const noexcept
{
	metadata_entry metaentry;
	return metadata_find(AV_METADATA_TAG, 0, metaentry);
}


#ifdef __EMSCRIPTEN__
// The coordinator validates the entire reply first. Only it supplies item
// addresses, in submission order. Meta uses wasm_helper_compress_batch's layout.
void chd_file_compressor::wasm_par_complete_batch(const uint32_t *items, const uint32_t *meta, const uint8_t *data, uint32_t count) noexcept
{
	for (uint32_t i = 0; i < count; ++i, meta += 8)
	{
		work_item &item = *reinterpret_cast<work_item *>(items[i]);
		item.m_compression = int8_t(meta[0]);
		item.m_complen = meta[1];
		item.m_hash[0].m_crc16 = util::crc16_t(uint16_t(meta[2]));
		memcpy(item.m_hash[0].m_sha1.m_raw, meta + 3, 20);
		// (a stored hunk comes along when the work item doesn't have its data)
		if (item.m_compression >= 0 || (item.m_compression == -1 && item.m_compressor->m_wasm_plan))
		{
			memcpy(item.m_compressed, data, item.m_complen);
			data += item.m_complen;
		}
		item.m_status = WS_COMPLETE;
	}
}

extern "C" EMSCRIPTEN_KEEPALIVE void wasm_par_complete_batch(const uint32_t *items, const uint32_t *meta, const uint8_t *data, uint32_t count)
{
	chd_file_compressor::wasm_par_complete_batch(items, meta, data, count);
}

// reads one hunk of the source into its work item, with the tail async_read gives a last hunk that the
// data doesn't fill; an error is kept as async_read keeps it
bool chd_file_compressor::load_item(work_item &item) noexcept
{
	uint64_t const offset = uint64_t(item.m_hunknum) * hunk_bytes();
	uint32_t const length = uint32_t(std::min<uint64_t>(hunk_bytes(), logical_bytes() - offset));
	try
	{
		read_data(item.m_data, offset, length);
		if (length < hunk_bytes())
		{
			if (item.m_hunknum < 256u)
				memset(item.m_data + length, 0, hunk_bytes() - length);
			else
			{
				std::vector<uint8_t> before(hunk_bytes());
				read_data(before.data(), offset - uint64_t(256) * hunk_bytes(), hunk_bytes());
				memcpy(item.m_data + length, before.data() + length, hunk_bytes() - length);
			}
		}
		return true;
	}
	catch (std::error_condition const &err)
	{
		fprintf(stderr, "CHD error occurred: %s\n", err.message().c_str());
		m_read_error = err;
	}
	catch (std::exception const &ex)
	{
		fprintf(stderr, "exception occurred: %s\n", ex.what());
		m_read_error = std::errc::io_error;
	}
	m_has_read_error.store(true, std::memory_order_release);
	return false;
}

bool chd_file_compressor::wasm_par_load(const uint32_t *items, uint32_t count, uint32_t *data)
{
	for (uint32_t i = 0; i < count; i++)
	{
		work_item &item = *reinterpret_cast<work_item *>(items[i]);
		if (!item.m_compressor->load_item(item))
			return false;
		data[i] = uint32_t(reinterpret_cast<uintptr_t>(item.m_data));
	}
	return true;
}

// 1 = the hunks are read, and data tells where they are; 0 = they can't be: the compression will say so
extern "C" EMSCRIPTEN_KEEPALIVE int wasm_par_load(const uint32_t *items, uint32_t count, uint32_t *data)
{
	return chd_file_compressor::wasm_par_load(items, count, data) ? 1 : 0;
}

bool chd_file_compressor::wasm_ckpt_restore_chunk(uint32_t start_hunk, const uint8_t *entries32, uint32_t count)
{
	if (!entries32 || start_hunk > m_hunkcount || count > m_hunkcount - start_hunk)
		return false;
	for (uint32_t i = 0; i < count; i++)
	{
		uint32_t const hunknum = start_hunk + i;
		uint8_t const *const src = entries32 + size_t(i) * 32;
		uint8_t *const rawmap = &m_rawmap[size_t(hunknum) * 12];
		memcpy(rawmap, src, 12);
		if (rawmap[0] <= COMPRESSION_NONE)
		{
			util::crc16_t const crc16 = get_u16be(&rawmap[10]);
			util::sha1_t sha1;
			memcpy(sha1.m_raw, src + 12, 20);
			m_current_map.add(hunknum, crc16, sha1);
		}
	}
	return true;
}

// the SHA-1s of hunks of the source, 20 bytes each: a resume compares those of the converted part
bool chd_file_compressor::wasm_ckpt_hash_source(uint32_t first, uint32_t count, uint8_t *sha1s) noexcept
{
	try
	{
		std::vector<uint8_t> hunk(hunk_bytes());
		for (uint32_t i = 0; i < count; i++)
		{
			if (read_data(hunk.data(), uint64_t(first + i) * hunk_bytes(), hunk_bytes()) != hunk_bytes())
				return false;
			util::sha1_t const sha1 = util::sha1_creator::simple(hunk.data(), hunk_bytes());
			memcpy(sha1s + size_t(i) * 20, sha1.m_raw, 20);
		}
		return true;
	}
	catch (...)
	{
		return false;
	}
}

extern "C" EMSCRIPTEN_KEEPALIVE int wasm_ckpt_hash_source(chd_file_compressor *comp, uint32_t first, uint32_t count, uint8_t *sha1s)
{
	return comp && comp->wasm_ckpt_hash_source(first, count, sha1s) ? 1 : 0;
}

extern "C" EMSCRIPTEN_KEEPALIVE int wasm_ckpt_restore_chunk(chd_file_compressor *comp, uint32_t start_hunk, const uint8_t *entries32, uint32_t count)
{
	return comp && comp->wasm_ckpt_restore_chunk(start_hunk, entries32, count) ? 1 : 0;
}

void chd_file::wasm_read_open()
{
	// only compressed v5 CHDs; helper workers decompress if the page has them for these codecs
	if (m_wasm_rd != -1)
		return;
	m_wasm_rd = (m_file && (m_version == 5) && compressed()) ? wasm_rd_enabled(this, m_hunkbytes, m_unitbytes, m_compression) : -2;
	// the page finds the file they can read by its header
	uint8_t header[V5_HEADER_SIZE];
	if (m_wasm_rd == 1 && !file_read(0, header, sizeof(header)) && wasm_rd_direct(this, header, sizeof(header)))
		m_wasm_rd = 2;
}

bool chd_file::wasm_hold_begin(const std::vector<uint32_t> &tracks, uint32_t trackcount, bool crc)
{
	wasm_read_open();
	m_wasm_hold = m_wasm_rd > 0 && wasm_rd_hold(this, m_hunkcount, double(m_logicalbytes), tracks.data(), tracks.size() / 5, trackcount, crc ? 1 : 0) != 0;
	return m_wasm_hold;
}

void chd_file::wasm_hold_end()
{
	m_wasm_hold = false;
	std::vector<wasm_ahead_slot>().swap(m_wasm_slots);
	m_wasm_first = m_wasm_count = 0;
	m_wasm_scan = m_wasm_queued = 0;
}

bool chd_file::wasm_held(uint32_t hunknum) const noexcept
{
	if (m_wasm_slots.empty())
		return false;
	wasm_ahead_slot const &slot = m_wasm_slots[hunknum & m_wasm_ring_mask];
	return slot.hunk == hunknum && slot.state == 5;
}

int chd_file::wasm_hold_result(util::sha1_t *sha1, std::vector<uint32_t> &crcs, std::vector<double> &sizes)
{
	uint8_t state[92];
	int const result = wasm_rd_hold_result(sha1 ? state : nullptr, crcs.data(), sizes.data());
	if (result > 0 && sha1)
	{
		util::sha1_creator creator;
		creator.load_state(get_sha1_state(state));
		*sha1 = creator.finish();
	}
	return result;
}

bool chd_file::wasm_hunk_place(uint32_t hunknum, uint32_t &codec, uint64_t &offset, uint32_t &length, uint32_t &crc16) const noexcept
{
	if (!m_file || (m_version != 5) || !compressed() || (hunknum >= m_hunkcount))
		return false;
	uint8_t const *rawmap = &m_rawmap[size_t(m_mapentrybytes) * hunknum];
	if (rawmap[0] == COMPRESSION_SELF)
	{
		uint32_t target;
		if (self_target(get_u48be(&rawmap[4]), target))
			return false;
		rawmap = &m_rawmap[size_t(m_mapentrybytes) * target];
	}
	codec = rawmap[0];
	if (codec > COMPRESSION_NONE || (codec <= COMPRESSION_TYPE_3 && (!m_decompressor[codec] || m_decompressor[codec]->lossy())))
		return false;
	offset = get_u48be(&rawmap[4]);
	length = (codec == COMPRESSION_NONE) ? m_hunkbytes : get_u24be(&rawmap[1]);
	crc16 = get_u16be(&rawmap[10]);
	return length > 0 && length <= m_hunkbytes;
}

bool chd_file::wasm_read_ahead(uint32_t first, uint32_t count)
{
	wasm_read_open();
	if (m_wasm_rd == -2)
		return true;

	// ensure flat power-of-2 ring covers [first, first + 2*count) with zero per-hunk allocations
	uint32_t need = 16u;
	uint64_t const want_slots = std::max<uint64_t>(2 * uint64_t(count), 16u);
	while (need < want_slots && need < 16384u)
		need <<= 1;
	if (m_wasm_slots.size() < need)
	{
		try
		{
			m_wasm_slots.assign(need, wasm_ahead_slot{});
			if (!m_wasm_hold || m_wasm_rd != 2)
				m_wasm_buf.resize(size_t(need) * m_hunkbytes);
			m_wasm_ring_mask = need - 1;
			m_wasm_queued = first;
		}
		catch (...)
		{
			std::vector<wasm_ahead_slot>().swap(m_wasm_slots);
			std::vector<uint8_t>().swap(m_wasm_buf);
			m_wasm_ring_mask = 0;
			m_wasm_rd = -2;
			return true;
		}
	}

	// a new window: drop slots before it; a window that goes back queues its hunks again
	if ((first != m_wasm_first) || (count != m_wasm_count))
	{
		m_wasm_first = first;
		m_wasm_count = count;
		m_wasm_scan = first;
		if (first < m_wasm_queued)
			m_wasm_queued = first;
		for (auto &slot : m_wasm_slots)
		{
			if (slot.hunk != ~uint32_t(0) && slot.hunk < first)
			{
				slot.hunk = ~uint32_t(0);
				slot.len = 0;
				slot.state = 0;
			}
		}
	}

	// the stored data of this window and the next, read in one go when it lies together in the file
	uint64_t const begin = std::max<uint64_t>(first, m_wasm_queued);
	uint64_t const max_end = std::min<uint64_t>(uint64_t(first) + m_wasm_slots.size(), m_hunkcount);
	uint64_t const end = std::min<uint64_t>(uint64_t(first) + 2 * uint64_t(count), max_end);
	if (begin < end && m_wasm_rd == 2)
	{
		// the helpers read these hunks from the file, and check their CRCs; what they can't, read_hunk does
		uint64_t const filelen = [this] { uint64_t len = 0; return m_file->length(len) ? uint64_t(0) : len; }();
		for (uint64_t hunknum = begin; hunknum < end; hunknum++)
		{
			wasm_ahead_slot &slot = m_wasm_slots[uint32_t(hunknum) & m_wasm_ring_mask];
			if (slot.hunk == uint32_t(hunknum))
				continue;
			if (slot.hunk != ~uint32_t(0) && slot.hunk >= first)
				break;
			uint32_t codec, length, crc16;
			uint64_t offset;
			if (!wasm_hunk_place(uint32_t(hunknum), codec, offset, length, crc16) || offset > filelen || length > filelen - offset)
				continue;
			slot = wasm_ahead_slot{ uint32_t(hunknum), 0, 0 };
			wasm_rd_submit_at(this, uint32_t(hunknum), codec, double(offset), length, crc16);
		}
		m_wasm_queued = end;
	}
	else if (begin < end)
	{
		uint64_t lo = ~uint64_t(0), hi = 0;
		for (uint64_t hunknum = begin; hunknum < end; hunknum++)
		{
			uint8_t const *const rawmap = &m_rawmap[size_t(m_mapentrybytes) * hunknum];
			if (rawmap[0] > COMPRESSION_NONE)
				continue;
			uint64_t const blockoffs = get_u48be(&rawmap[4]);
			uint32_t const blocklen = (rawmap[0] == COMPRESSION_NONE) ? m_hunkbytes : get_u24be(&rawmap[1]);
			lo = std::min(lo, blockoffs);
			hi = std::max(hi, blockoffs + blocklen);
		}
		uint8_t const *span = nullptr;
		if ((lo < hi) && ((hi - lo) <= 2 * (end - begin) * m_hunkbytes))
		{
			try
			{
				m_wasm_span.resize(hi - lo);
				if (!file_read(lo, &m_wasm_span[0], hi - lo))
					span = &m_wasm_span[0];
			}
			catch (...)
			{
			}
		}

		for (uint64_t hunknum = begin; hunknum < end; hunknum++)
		{
			uint32_t const idx = uint32_t(hunknum) & m_wasm_ring_mask;
			wasm_ahead_slot &slot = m_wasm_slots[idx];
			if (slot.hunk == uint32_t(hunknum))
				continue;
			if (slot.hunk != ~uint32_t(0) && slot.hunk >= first)
				break; // ring slot still holds an active in-window hunk
			uint8_t const *const rawmap = &m_rawmap[size_t(m_mapentrybytes) * hunknum];
			uint8_t const type = rawmap[0];
			uint64_t const blockoffs = get_u48be(&rawmap[4]);
			uint8_t *const dst = &m_wasm_buf[size_t(idx) * m_hunkbytes];
			if (type == COMPRESSION_NONE)
			{
				if (span)
				{
					memcpy(dst, span + (blockoffs - lo), m_hunkbytes);
					slot = wasm_ahead_slot{ uint32_t(hunknum), m_hunkbytes, 4 };
				}
				continue;
			}
			if ((type > COMPRESSION_TYPE_3) || !m_decompressor[type] || m_decompressor[type]->lossy())
				continue;
			uint32_t const blocklen = get_u24be(&rawmap[1]);
			if (blocklen == 0 || blocklen > m_compressed.size())
				continue;
			uint8_t const *data = span ? (span + (blockoffs - lo)) : nullptr;
			if (!data)
			{
				if (file_read(blockoffs, m_compressed.data(), blocklen))
					continue;
				data = m_compressed.data();
			}
			if (m_wasm_rd > 0)
			{
				slot = wasm_ahead_slot{ uint32_t(hunknum), 0, 0 };
				wasm_rd_submit(this, uint32_t(hunknum), type, data, blocklen, get_u16be(&rawmap[10]));
			}
			else
			{
				memcpy(dst, data, blocklen);
				slot = wasm_ahead_slot{ uint32_t(hunknum), blocklen, 3 };
			}
		}
		std::vector<uint8_t>().swap(m_wasm_span);
		m_wasm_queued = end;
	}

	// ready once no hunk of this window is still with a helper (m_wasm_scan: all before it are)
	uint64_t const ready = std::min<uint64_t>(uint64_t(first) + count, m_hunkcount);
	for ( ; m_wasm_scan < ready; m_wasm_scan++)
	{
		wasm_ahead_slot const &slot = m_wasm_slots[uint32_t(m_wasm_scan) & m_wasm_ring_mask];
		if (slot.hunk == uint32_t(m_wasm_scan) && slot.state == 0)
			return false;
	}
	return true;
}

uint8_t *chd_file::wasm_read_slot(uint32_t hunknum) noexcept
{
	if (m_wasm_slots.empty() || m_wasm_buf.empty())
		return nullptr;
	uint32_t const idx = hunknum & m_wasm_ring_mask;
	wasm_ahead_slot const &slot = m_wasm_slots[idx];
	if (slot.hunk != hunknum || slot.state != 0)
		return nullptr;
	return &m_wasm_buf[size_t(idx) * m_hunkbytes];
}

void chd_file::wasm_read_done(uint32_t hunknum, int ok) noexcept
{
	if (m_wasm_slots.empty())
		return;
	wasm_ahead_slot &slot = m_wasm_slots[hunknum & m_wasm_ring_mask];
	if (slot.hunk == hunknum && slot.state == 0)
	{
		slot.len = (ok == 1) ? m_hunkbytes : 0;
		slot.state = (ok == 1) ? 1 : (ok == 2) ? 5 : 2;
	}
}

// fills dest with a hunk that a helper decompressed and checked
bool chd_file::wasm_read_checked(uint32_t hunknum, void *dest) noexcept
{
	if (m_wasm_slots.empty() || m_wasm_buf.empty()) // (no buffer when the page keeps the data)
		return false;
	uint32_t const idx = hunknum & m_wasm_ring_mask;
	wasm_ahead_slot const &slot = m_wasm_slots[idx];
	if (slot.hunk != hunknum || slot.state != 1)
		return false;
	memcpy(dest, &m_wasm_buf[size_t(idx) * m_hunkbytes], m_hunkbytes);
	return true;
}

// fills dest from the read-ahead if it has this hunk (decompressing kept bytes, which throws
// like any decompression); the caller checks the CRC as usual
bool chd_file::wasm_read_cached(uint32_t hunknum, uint8_t type, void *dest)
{
	if (m_wasm_slots.empty() || m_wasm_buf.empty()) // (no buffer when the page keeps the data)
		return false;
	uint32_t const idx = hunknum & m_wasm_ring_mask;
	wasm_ahead_slot const &slot = m_wasm_slots[idx];
	if (slot.hunk != hunknum)
		return false;
	uint8_t const *const src = &m_wasm_buf[size_t(idx) * m_hunkbytes];
	switch (slot.state)
	{
	case 4: // stored uncompressed
		if (slot.len < m_hunkbytes)
			return false;
		memcpy(dest, src, m_hunkbytes);
		return true;
	case 3: // compressed bytes
		if (slot.len == 0 || !m_decompressor[type])
			return false;
		m_decompressor[type]->decompress(src, slot.len, reinterpret_cast<uint8_t *>(dest), m_hunkbytes);
		return true;
	default:
		return false;
	}
}

extern "C" EMSCRIPTEN_KEEPALIVE uint8_t *wasm_rd_slot(chd_file *chd, uint32_t hunknum)
{
	return chd->wasm_read_slot(hunknum);
}

// ok: 0 = the helper couldn't, 1 = the hunk is in its slot, 2 = the page keeps it; its CRC is right
extern "C" EMSCRIPTEN_KEEPALIVE void wasm_rd_done(chd_file *chd, uint32_t hunknum, int ok)
{
	chd->wasm_read_done(hunknum, ok);
}
#endif
