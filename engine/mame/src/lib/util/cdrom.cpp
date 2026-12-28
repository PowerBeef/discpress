// license:BSD-3-Clause
// copyright-holders:Aaron Giles,R. Belmont
/***************************************************************************

    cdrom.c

    Generic MAME CD-ROM utilties - build IDE and SCSI CD-ROMs on top of this

****************************************************************************

    IMPORTANT:
    "physical" block addresses are the actual addresses on the emulated CD.
    "chd" block addresses are the block addresses in the CHD file.
    Because we pad each track to a 4-frame boundary, these addressing
    schemes will differ after track 1!

***************************************************************************/

#include "cdrom.h"

#include "corestr.h"
#include "multibyte.h"
#include "osdfile.h"
#include "path.h"
#include "strformat.h"

#include <cassert>
#include <cstdlib>
#include <cstring>
#include <tuple>
#include <utility>
#include <vector>
#ifdef __wasm_simd128__
#include <wasm_simd128.h>
#endif


/***************************************************************************
    DEBUGGING
***************************************************************************/

/** @brief  The verbose. */
#define VERBOSE (0)
#define EXTRA_VERBOSE (0)

/**
 * @def LOG(x) do
 *
 * @brief   A macro that defines log.
 *
 * @param   x   The void to process.
 */

#define LOG(x) do { if (VERBOSE) { osd_printf_info x; } } while (0)



/***************************************************************************
    INLINE FUNCTIONS
***************************************************************************/

/*-------------------------------------------------
    physical_to_chd_lba - find the CHD LBA
    and the track number
-------------------------------------------------*/

/**
 * @fn  static inline uint32_t physical_to_chd_lba(uint32_t physlba, uint32_t &tracknum)
 *
 * @brief   Physical to chd lba.
 *
 * @param   physlba             The physlba.
 * @param [in,out]  tracknum    The tracknum.
 *
 * @return  An uint32_t.
 */

uint32_t cdrom_file::physical_to_chd_lba(uint32_t physlba, uint32_t &tracknum) const
{
	// loop until our current LBA is less than the start LBA of the next track
	for (int track = 0; track < cdtoc.numtrks; track++)
		if (physlba < cdtoc.tracks[track + 1].physframeofs)
		{
			uint32_t chdlba = physlba - cdtoc.tracks[track].physframeofs + cdtoc.tracks[track].chdframeofs;
			tracknum = track;
			return chdlba;
		}

	return physlba;
}

/*-------------------------------------------------
    logical_to_chd_lba - find the CHD LBA
    and the track number
-------------------------------------------------*/

/**
 * @fn  uint32_t logical_to_chd_lba(uint32_t loglba, uint32_t &tracknum)
 *
 * @brief   Logical to chd lba.
 *
 * @param   loglba              The loglba.
 * @param [in,out]  tracknum    The tracknum.
 *
 * @return  An uint32_t.
 */

uint32_t cdrom_file::logical_to_chd_lba(uint32_t loglba, uint32_t &tracknum) const
{
	// loop until our current LBA is less than the start LBA of the next track
	// Discpress: where the next track's pregap starts (its INDEX 00), stored or not: 0.289 went on to its INDEX 01,
	// so its pregap was read from this track's end, shifted by this track's padding, or for a pregap or postgap
	// that isn't in the CHD, from the next track's data
	for (int track = 0; track < cdtoc.numtrks; track++)
	{
		if (loglba < cdtoc.tracks[track + 1].logframeofs - ((track + 1 < cdtoc.numtrks) ? cdtoc.tracks[track + 1].pregap : 0))
		{
			// convert to physical and proceed
			uint32_t physlba = cdtoc.tracks[track].physframeofs + (loglba - cdtoc.tracks[track].logframeofs);
			uint32_t chdlba = physlba - cdtoc.tracks[track].physframeofs + cdtoc.tracks[track].chdframeofs;
			tracknum = track;
			return chdlba;
		}
	}

	return loglba;
}


// Discpress: which tracks each session of a CD holds, from its CHSE entries: SESSION:n TRACK:m, as MAME 0.290 writes
// them (m is the session's first track), or SESSION:n alone, just before that track's entry, as Discpress up to 2.4.1
// did. Entries that don't make sense count as none: nothing but a cue sheet's REM SESSION lines depends on them.
static constexpr chd_metadata_tag SESSION_METADATA_TAG = CHD_MAKE_TAG('C','H','S','E');
static void read_sessions(chd_file &chd, cdrom_file::toc &toc)
{
	int first[cdrom_file::MAX_TRACKS + 1], sessions = 0, tracks = 0;
	std::vector<uint8_t> entry;
	chd_metadata_tag tag;
	uint8_t flags;
	for (uint32_t index = 0; index < 1000 && !chd.read_metadata(CHDMETATAG_WILDCARD, index, entry, tag, flags); index++)
	{
		if (tag == CDROM_TRACK_METADATA_TAG || tag == CDROM_TRACK_METADATA2_TAG)
			tracks++;
		if (tag != SESSION_METADATA_TAG)
			continue;
		int session = 0, track = 0;
		int const fields = sscanf(std::string(entry.begin(), entry.end()).c_str(), "SESSION:%d TRACK:%d", &session, &track);
		if (fields == 1)
			track = tracks + 1;
		if (fields < 1 || sessions >= int(toc.numtrks) || session != sessions + 1 || track > int(toc.numtrks) || (sessions ? track <= first[sessions - 1] : track != 1))
			return;
		first[sessions++] = track;
	}
	if (sessions < 2)
		return;
	for (int i = 0, session = 0; i < int(toc.numtrks); i++)
	{
		if (session + 1 < sessions && i + 1 == first[session + 1])
			session++;
		toc.tracks[i].session = session;
	}
	toc.numsessions = sessions;
	toc.flags |= cdrom_file::CD_FLAG_MULTISESSION;
}

// Discpress: MAME 0.290's chdman no longer pads the gaps of a .gdi with zeros, as 0.264 to 0.289 do: it keeps each as
// a number (PREGAP, of a type without a V) that no frame of the CHD stands for. It also counts each gap on top of
// those before it, and leaves track 2's in the padding up to track 3 as well, so its own reader puts track 3 of such
// a CHD past LBA 45000 (parse_gdi there). This turns either count into 0.289's layout, where a gap is padding at the
// end of the track before it, so that everything after it knows one layout. The padding's frames read as zeros.
static void count_gdrom_gaps(cdrom_file::toc &toc)
{
	constexpr uint32_t HIGH_DENSITY = 45000; // where track 3 starts, which tells the two counts apart
	constexpr uint64_t MAX_FRAMES = 1000000; // more than a GD-ROM's 549,150, so damaged numbers are left alone
	if (!(toc.flags & cdrom_file::CD_FLAG_GDROM) || (toc.flags & cdrom_file::CD_FLAG_GDROMLE) || toc.numtrks < 3)
		return;

	bool any = false, grows = true;
	uint64_t total = 0;
	for (uint32_t i = 0; i < toc.numtrks; i++)
	{
		const cdrom_file::track_info &track = toc.tracks[i];
		if (track.pgdatasize != 0 || track.frames == 0) // a gap that is in the CHD (from a cue sheet) needs none of this
			return;
		any = any || track.pregap > 0;
		grows = grows && (i <= 3 || track.pregap >= toc.tracks[i - 1].pregap);
		total += uint64_t(track.frames) + track.pregap;
	}
	if (!any || toc.tracks[0].pregap != 0 || toc.tracks[2].pregap != 0 || total > MAX_FRAMES)
		return;

	cdrom_file::track_info &second = toc.tracks[1];
	uint32_t const start = toc.tracks[0].frames + second.frames;
	bool const ontop = start == HIGH_DENSITY && grows && second.padframes >= second.pregap;
	if (!ontop && start + second.pregap != HIGH_DENSITY)
		return;

	for (uint32_t i = 0; i < toc.numtrks; i++)
		toc.tracks[i].storedframes = toc.tracks[i].frames;
	if (ontop)
	{
		second.frames -= second.pregap;
		second.padframes -= second.pregap;
	}
	uint32_t before = 0;
	for (uint32_t i = 1; i < toc.numtrks; i++)
	{
		uint32_t const count = toc.tracks[i].pregap;
		uint32_t const gap = (ontop && i > 2) ? count - before : count;
		before = count;
		toc.tracks[i].pregap = 0;
		toc.tracks[i - 1].frames += gap;
		toc.tracks[i - 1].padframes += gap;
	}
}


/***************************************************************************
    BASE FUNCTIONALITY
***************************************************************************/

/**
 * @fn  constructor
 *
 * @brief   Open a cdrom for a file.
 *
 * @param   inputfile   The inputfile.
 */

cdrom_file::cdrom_file(std::string_view inputfile)
{
	// set up the CD-ROM module and get the disc info
	std::error_condition err = parse_toc(inputfile, cdtoc, cdtrack_info);
	if (err)
	{
		osd_printf_error("Error reading input file: %s\n", err.message());
		throw nullptr;
	}

	// fill in the data
	chd = nullptr;

	LOG(("CD has %d tracks\n", cdtoc.numtrks));

	for (int i = 0; i < cdtoc.numtrks; i++)
	{
		// Discpress: only chdman reads a track in pieces
		if (!cdtrack_info.track[i].pieces.empty())
		{
			osd_printf_error("Track %d is in several files, or holds zeros that no file does: convert it with chdman\n", i + 1);
			throw nullptr;
		}

		osd_file::ptr file;
		std::uint64_t length;
		std::error_condition const filerr = osd_file::open(cdtrack_info.track[i].fname, OPEN_FLAG_READ, file, length);
		if (filerr)
		{
			osd_printf_error("Unable to open file: %s\n", cdtrack_info.track[i].fname);
			throw nullptr;
		}
		fhandle[i] = util::osd_file_read(std::move(file));
		if (!fhandle[i])
		{
			osd_printf_error("Unable to open file: %s\n", cdtrack_info.track[i].fname);
			throw nullptr;
		}
	}

	/* calculate the starting frame for each track, keeping in mind that CHDMAN
	   pads tracks out with extra frames to fit 4-frame size boundries
	*/
	uint32_t physofs = 0, logofs = 0;
	for (int i = 0; i < cdtoc.numtrks; i++)
	{
		track_info &track = cdtoc.tracks[i];
		track.logframeofs = 0;

		if (track.pgdatasize == 0)
		{
			logofs += track.pregap;
		}
		else
		{
			track.logframeofs = track.pregap;
		}

		if ((cdtoc.flags & CD_FLAG_MULTISESSION) && (cdtrack_info.track[i].leadin != -1))
			logofs += cdtrack_info.track[i].leadin;

		track.physframeofs = physofs;
		track.chdframeofs = 0;
		track.logframeofs += logofs;
		track.logframes = track.frames - track.pregap;

		// postgap adds to the track length
		logofs += track.postgap;

		physofs += track.frames;
		logofs  += track.frames;

		if ((cdtoc.flags & CD_FLAG_MULTISESSION) && cdtrack_info.track[i].leadout != -1)
			logofs += cdtrack_info.track[i].leadout;

		if (EXTRA_VERBOSE)
		{
			osd_printf_verbose("session %d track %02d is format %d subtype %d datasize %d subsize %d frames %d extraframes %d pregap %d pgmode %d presize %d postgap %d logofs %d physofs %d chdofs %d logframes %d pad %d\n",
					track.session + 1,
					i + 1,
					track.trktype,
					track.subtype,
					track.datasize,
					track.subsize,
					track.frames,
					track.extraframes,
					track.pregap,
					track.pgtype,
					track.pgdatasize,
					track.postgap,
					track.logframeofs,
					track.physframeofs,
					track.chdframeofs,
					track.logframes,
					track.padframes);
		}
	}

	// fill out dummy entries for the last track to help our search
	track_info &track = cdtoc.tracks[cdtoc.numtrks];
	track.physframeofs = physofs;
	track.logframeofs = logofs;
	track.chdframeofs = 0;
	track.logframes = 0;
}

/*-------------------------------------------------
    constructor - "open" a CD-ROM file from an
    already-opened CHD file
-------------------------------------------------*/

/**
 * @fn  cdrom_file *cdrom_open(chd_file *chd)
 *
 * @brief   Queries if a given cdrom open.
 *
 * @param [in,out]  chd If non-null, the chd.
 *
 * @return  null if it fails, else a cdrom_file*.
 */

cdrom_file::cdrom_file(chd_file *_chd)
{
	chd = _chd;

	/* validate the CHD information */
	if (chd->hunk_bytes() % FRAME_SIZE != 0)
		throw nullptr;
	if (chd->unit_bytes() != FRAME_SIZE)
		throw nullptr;

	/* read the CD-ROM metadata */
	std::error_condition err = parse_metadata(chd, cdtoc);
	if (err)
		throw nullptr;

	read_sessions(*chd, cdtoc); // Discpress
	count_gdrom_gaps(cdtoc); // Discpress

	LOG(("CD has %d tracks\n", cdtoc.numtrks));

	/* calculate the starting frame for each track, keeping in mind that CHDMAN
	   pads tracks out with extra frames to fit 4-frame size boundries
	*/
	uint32_t physofs = 0, chdofs = 0, logofs = 0;
	for (int i = 0; i < cdtoc.numtrks; i++)
	{
		track_info &track = cdtoc.tracks[i];
		track.logframeofs = 0;

		if (track.pgdatasize == 0)
		{
			// Anything that isn't cue.
			// toc (cdrdao): Pregap data seems to be included at the end of previous track.
			// START/PREGAP is only issued in special cases, for instance alongside ZERO commands.
			// ZERO and SILENCE commands are supposed to generate additional data that's not included
			// in the image directly, so the total logofs value must be offset to point to index 1.
			logofs += track.pregap;
		}
		else
		{
			// cues: Pregap is the difference between index 0 and index 1 unless PREGAP is specified.
			// The data is assumed to be in the bin and not generated separately, so the pregap should
			// only be added to the current track's lba to offset it to index 1.
			track.logframeofs = track.pregap;
		}

		track.physframeofs = physofs;
		track.chdframeofs = chdofs;
		track.logframeofs += logofs;
		track.logframes = track.frames - track.pregap;

		// postgap counts against the next track
		logofs += track.postgap;

		physofs += track.frames;
		chdofs  += track.storedframes ? track.storedframes : track.frames; // Discpress: see count_gdrom_gaps
		chdofs  += track.extraframes;
		logofs  += track.frames;

		if (EXTRA_VERBOSE)
		{
			osd_printf_verbose("session %d track %02d is format %d subtype %d datasize %d subsize %d frames %d extraframes %d pregap %d pgmode %d presize %d postgap %d logofs %d physofs %d chdofs %d logframes %d pad %d\n",
					track.session + 1,
					i + 1,
					track.trktype,
					track.subtype,
					track.datasize,
					track.subsize,
					track.frames,
					track.extraframes,
					track.pregap,
					track.pgtype,
					track.pgdatasize,
					track.postgap,
					track.logframeofs,
					track.physframeofs,
					track.chdframeofs,
					track.logframes,
					track.padframes);
		}
	}

	// fill out dummy entries for the last track to help our search
	track_info &track = cdtoc.tracks[cdtoc.numtrks];
	track.physframeofs = physofs;
	track.logframeofs = logofs;
	track.chdframeofs = chdofs;
	track.logframes = 0;
}


/*-------------------------------------------------
    destructor - "close" a CD-ROM file
-------------------------------------------------*/

cdrom_file::~cdrom_file()
{
	if (chd == nullptr)
	{
		for (int i = 0; i < cdtoc.numtrks; i++)
		{
			fhandle[i].reset();
		}
	}
}



/***************************************************************************
    CORE READ ACCESS
***************************************************************************/

/**
 * @fn  std::error_condition read_partial_sector(void *dest, uint32_t lbasector, uint32_t chdsector, uint32_t tracknum, uint32_t startoffs, uint32_t length, bool phys)
 *
 * @brief   Reads partial sector.
 *
 * @param [in,out]  dest    If non-null, destination for the.
 * @param   lbasector       The lbasector.
 * @param   chdsector       The chdsector.
 * @param   tracknum        The tracknum.
 * @param   startoffs       The startoffs.
 * @param   length          The length.
 * @param   phys            true to physical.
 *
 * @return  The partial sector.
 */

std::error_condition cdrom_file::read_partial_sector(void *dest, uint32_t lbasector, uint32_t chdsector, uint32_t tracknum, uint32_t startoffs, uint32_t length, bool phys)
{
	std::error_condition result;
	bool needswap = false;

	// if this is pregap info that isn't actually in the file, just return blank data
	if (!phys)
	{
		if ((cdtoc.tracks[tracknum].pgdatasize == 0) && (lbasector < cdtoc.tracks[tracknum].logframeofs))
		{
			if (EXTRA_VERBOSE)
				osd_printf_verbose("PG missing sector: LBA %d, trklog %d\n", lbasector, cdtoc.tracks[tracknum].logframeofs);
			memset(dest, 0, length);
			return result;
		}

		// Discpress: and so is a postgap, or a gap between sessions, up to the next track's pregap
		const track_info &track = cdtoc.tracks[tracknum];
		if ((lbasector >= track.logframeofs + track.frames - (track.pgdatasize ? track.pregap : 0)) && (lbasector < cdtoc.tracks[cdtoc.numtrks].logframeofs))
		{
			memset(dest, 0, length);
			return result;
		}
	}

	// if a CHD, just read
	if (chd != nullptr)
	{
		// Discpress: a gap that the CHD only counts (see count_gdrom_gaps)
		const track_info &counted = cdtoc.tracks[tracknum];
		if (counted.storedframes != 0 && chdsector >= counted.chdframeofs + counted.storedframes)
		{
			memset(dest, 0, length);
			return result;
		}

		if (!phys && cdtoc.tracks[tracknum].pgdatasize != 0)
		{
			// chdman (phys=true) relies on chdframeofs to point to index 0 instead of index 1 for extractcd.
			// Actually playing CDs requires it to point to index 1 instead of index 0, so adjust the offset when phys=false.
			chdsector += cdtoc.tracks[tracknum].pregap;
		}

		result = chd->read_bytes(uint64_t(chdsector) * uint64_t(FRAME_SIZE) + startoffs, dest, length);

		// swap CDDA in the case of LE GDROMs
		if ((cdtoc.flags & CD_FLAG_GDROMLE) && (cdtoc.tracks[tracknum].trktype == CD_TRACK_AUDIO))
			needswap = true;
	}
	else
	{
		// else read from the appropriate file
		util::random_read &srcfile = *fhandle[tracknum];

		int bytespersector = cdtoc.tracks[tracknum].datasize + cdtoc.tracks[tracknum].subsize;
		uint64_t sourcefileoffset = cdtrack_info.track[tracknum].offset;

		if (cdtoc.tracks[tracknum].pgdatasize != 0)
			chdsector += cdtoc.tracks[tracknum].pregap;

		sourcefileoffset += chdsector * bytespersector + startoffs;

		if (EXTRA_VERBOSE)
			osd_printf_verbose("Reading %u bytes from sector %d from track %d at offset %lu\n", (unsigned)length, chdsector, tracknum + 1, (unsigned long)sourcefileoffset);

		result = srcfile.seek(sourcefileoffset, SEEK_SET);
		size_t actual;
		if (!result)
			std::tie(result, actual) = read(srcfile, dest, length);
		// FIXME: if (!result && (actual < length)) report error

		needswap = cdtrack_info.track[tracknum].swap;
	}

	if (needswap)
	{
		uint8_t *buffer = (uint8_t *)dest - startoffs;
		for (int swapindex = startoffs; swapindex < 2352; swapindex += 2)
		{
			using std::swap;
			swap(buffer[ swapindex ], buffer[ swapindex + 1 ]);
		}
	}
	return result;
}


/*-------------------------------------------------
    cdrom_read_data - read one or more sectors
    from a CD-ROM
-------------------------------------------------*/

/**
 * @fn  bool read_data(uint32_t lbasector, void *buffer, uint32_t datatype, bool phys)
 *
 * @brief   Cdrom read data.
 *
 * @param   lbasector       The lbasector.
 * @param [in,out]  buffer  If non-null, the buffer.
 * @param   datatype        The datatype.
 * @param   phys            true to physical.
 *
 * @return  An uint32_t.
 */

bool cdrom_file::read_data(uint32_t lbasector, void *buffer, uint32_t datatype, bool phys)
{
	// compute CHD sector and tracknumber
	uint32_t tracknum = 0;
	uint32_t chdsector;

	if (phys)
	{
		chdsector = physical_to_chd_lba(lbasector, tracknum);
	}
	else
	{
		chdsector = logical_to_chd_lba(lbasector, tracknum);
	}

	// copy out the requested sector
	uint32_t tracktype = cdtoc.tracks[tracknum].trktype;

	if ((datatype == tracktype) || (datatype == CD_TRACK_RAW_DONTCARE))
	{
		assert(cdtoc.tracks[tracknum].datasize != 0);
		return !read_partial_sector(buffer, lbasector, chdsector, tracknum, 0, cdtoc.tracks[tracknum].datasize, phys);
	}
	else
	{
		// return 2048 bytes of mode 1 data from a 2352 byte mode 1 raw sector
		if ((datatype == CD_TRACK_MODE1) && (tracktype == CD_TRACK_MODE1_RAW))
		{
			return !read_partial_sector(buffer, lbasector, chdsector, tracknum, 16, 2048, phys);
		}

		// return 2352 byte mode 1 raw sector from 2048 bytes of mode 1 data
		if ((datatype == CD_TRACK_MODE1_RAW) && (tracktype == CD_TRACK_MODE1))
		{
			auto *bufptr = (uint8_t *)buffer;
			uint32_t msf = lba_to_msf(lbasector);

			static const uint8_t syncbytes[12] = {0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00};
			memcpy(bufptr, syncbytes, 12);
			put_u24be(&bufptr[12], msf);
			bufptr[15] = 1; // mode 1
			LOG(("CDROM: promotion of mode1/form1 sector to mode1 raw is not complete!\n"));
			return !read_partial_sector(bufptr+16, lbasector, chdsector, tracknum, 0, 2048, phys);
		}

		// return 2048 bytes of mode 1 data from a mode2 form1 or raw sector
		if ((datatype == CD_TRACK_MODE1) && ((tracktype == CD_TRACK_MODE2_FORM1)||(tracktype == CD_TRACK_MODE2_RAW)))
		{
			return !read_partial_sector(buffer, lbasector, chdsector, tracknum, 24, 2048, phys);
		}

		// return 2048 bytes of mode 1 data from a mode2 form2 or XA sector
		if ((datatype == CD_TRACK_MODE1) && (tracktype == CD_TRACK_MODE2_FORM_MIX))
		{
			return !read_partial_sector(buffer, lbasector, chdsector, tracknum, 8, 2048, phys);
		}

		// return mode 2 2336 byte data from a 2352 byte mode 1 or 2 raw sector (skip the header)
		if ((datatype == CD_TRACK_MODE2) && ((tracktype == CD_TRACK_MODE1_RAW) || (tracktype == CD_TRACK_MODE2_RAW)))
		{
			return !read_partial_sector(buffer, lbasector, chdsector, tracknum, 16, 2336, phys);
		}

		LOG(("CDROM: Conversion from type %d to type %d not supported!\n", tracktype, datatype));
		return 0;
	}
}


/*-------------------------------------------------
    read_subcode - read subcode data for
    a sector
-------------------------------------------------*/

/**
 * @fn  bool read_subcode(uint32_t lbasector, void *buffer, bool phys)
 *
 * @brief   Cdrom read subcode.
 *
 * @param   lbasector       The lbasector.
 * @param [in,out]  buffer  If non-null, the buffer.
 * @param   phys            true to physical.
 *
 * @return  false on failure.
 */

bool cdrom_file::read_subcode(uint32_t lbasector, void *buffer, bool phys)
{
	// compute CHD sector and tracknumber
	uint32_t tracknum = 0;
	uint32_t chdsector;

	if (phys)
	{
		chdsector = physical_to_chd_lba(lbasector, tracknum);
	}
	else
	{
		chdsector = logical_to_chd_lba(lbasector, tracknum);
	}

	if (cdtoc.tracks[tracknum].subsize == 0)
		return false;

	// read the data
	std::error_condition err = read_partial_sector(buffer, lbasector, chdsector, tracknum, cdtoc.tracks[tracknum].datasize, cdtoc.tracks[tracknum].subsize, phys);
	return !err;
}



/***************************************************************************
    HANDY UTILITIES
***************************************************************************/

/*-------------------------------------------------
    get_track - get the track number
    for a physical frame number
-------------------------------------------------*/

/**
 * @fn  uint32_t get_track(uint32_t frame)
 *
 * @brief   Cdrom get track.
 *
 * @param   frame           The frame.
 *
 * @return  An uint32_t.
 */

uint32_t cdrom_file::get_track(uint32_t frame) const
{
	uint32_t track = 0;

	/* convert to a CHD sector offset and get track information */
	logical_to_chd_lba(frame, track);

	return track;
}

uint32_t cdrom_file::get_track_index(uint32_t frame) const
{
	const uint32_t track = get_track(frame);
	const uint32_t track_start = get_track_start(track);
	// Discpress: a frame before the track's INDEX 01 is in its pregap, which logical_to_chd_lba gives the track now
	// (0.289 gave it the track before); frame - track_start would wrap
	if (frame < track_start)
		return 0;
	const uint32_t index_offset = frame - track_start;
	int index = 0;

	for (int i = 0; i < std::size(cdtrack_info.track[track].idx); i++)
	{
		if (index_offset >= cdtrack_info.track[track].idx[i])
			index = i;
		else
			break;
	}

	if (cdtrack_info.track[track].idx[index] == -1)
		index = 1; // valid index not found, default to index 1

	return index;
}


/***************************************************************************
    EXTRA UTILITIES
***************************************************************************/

/*-------------------------------------------------
    get_info_from_type_string
    take a string and convert it into track type
    and track data size
-------------------------------------------------*/

/**
 * @fn  static void get_info_from_type_string(const char *typestring, uint32_t *trktype, uint32_t *datasize)
 *
 * @brief   Cdrom get information from type string.
 *
 * @param   typestring          The typestring.
 * @param [in,out]  trktype     If non-null, the trktype.
 * @param [in,out]  datasize    If non-null, the datasize.
 */

void cdrom_file::get_info_from_type_string(const char *typestring, uint32_t *trktype, uint32_t *datasize)
{
	if (!strcmp(typestring, "MODE1"))
	{
		*trktype = CD_TRACK_MODE1;
		*datasize = 2048;
	}
	else if (!strcmp(typestring, "MODE1/2048"))
	{
		*trktype = CD_TRACK_MODE1;
		*datasize = 2048;
	}
	else if (!strcmp(typestring, "MODE1_RAW"))
	{
		*trktype = CD_TRACK_MODE1_RAW;
		*datasize = 2352;
	}
	else if (!strcmp(typestring, "MODE1/2352"))
	{
		*trktype = CD_TRACK_MODE1_RAW;
		*datasize = 2352;
	}
	else if (!strcmp(typestring, "MODE2"))
	{
		*trktype = CD_TRACK_MODE2;
		*datasize = 2336;
	}
	else if (!strcmp(typestring, "MODE2/2336"))
	{
		*trktype = CD_TRACK_MODE2;
		*datasize = 2336;
	}
	else if (!strcmp(typestring, "MODE2_FORM1"))
	{
		*trktype = CD_TRACK_MODE2_FORM1;
		*datasize = 2048;
	}
	else if (!strcmp(typestring, "MODE2/2048"))
	{
		*trktype = CD_TRACK_MODE2_FORM1;
		*datasize = 2048;
	}
	else if (!strcmp(typestring, "MODE2_FORM2"))
	{
		*trktype = CD_TRACK_MODE2_FORM2;
		*datasize = 2324;
	}
	else if (!strcmp(typestring, "MODE2/2324"))
	{
		*trktype = CD_TRACK_MODE2_FORM2;
		*datasize = 2324;
	}
	else if (!strcmp(typestring, "MODE2_FORM_MIX"))
	{
		*trktype = CD_TRACK_MODE2_FORM_MIX;
		*datasize = 2336;
	}
	else if (!strcmp(typestring, "MODE2_RAW"))
	{
		*trktype = CD_TRACK_MODE2_RAW;
		*datasize = 2352;
	}
	else if (!strcmp(typestring, "MODE2/2352"))
	{
		*trktype = CD_TRACK_MODE2_RAW;
		*datasize = 2352;
	}
	else if (!strcmp(typestring, "CDI/2352"))
	{
		*trktype = CD_TRACK_MODE2_RAW;
		*datasize = 2352;
	}
	else if (!strcmp(typestring, "AUDIO"))
	{
		*trktype = CD_TRACK_AUDIO;
		*datasize = 2352;
	}
}

/*-------------------------------------------------
    convert_type_string_to_track_info -
    take a string and convert it into track type
    and track data size
-------------------------------------------------*/

/**
 * @fn  void convert_type_string_to_track_info(const char *typestring, track_info *info)
 *
 * @brief   Convert type string to track information.
 *
 * @param   typestring      The typestring.
 * @param [in,out]  info    If non-null, the information.
 */

void cdrom_file::convert_type_string_to_track_info(const char *typestring, track_info *info)
{
	get_info_from_type_string(typestring, &info->trktype, &info->datasize);
}

/*-------------------------------------------------
    convert_type_string_to_pregap_info -
    take a string and convert it into pregap type
    and pregap data size
-------------------------------------------------*/

/**
 * @fn  void convert_type_string_to_pregap_info(const char *typestring, track_info *info)
 *
 * @brief   Convert type string to pregap information.
 *
 * @param   typestring      The typestring.
 * @param [in,out]  info    If non-null, the information.
 */

void cdrom_file::convert_type_string_to_pregap_info(const char *typestring, track_info *info)
{
	get_info_from_type_string(typestring, &info->pgtype, &info->pgdatasize);
}

/*-------------------------------------------------
    convert_subtype_string_to_track_info -
    take a string and convert it into track subtype
    and track subcode data size
-------------------------------------------------*/

/**
 * @fn  void convert_subtype_string_to_track_info(const char *typestring, track_info *info)
 *
 * @brief   Convert subtype string to track information.
 *
 * @param   typestring      The typestring.
 * @param [in,out]  info    If non-null, the information.
 */

void cdrom_file::convert_subtype_string_to_track_info(const char *typestring, track_info *info)
{
	if (!strcmp(typestring, "RW"))
	{
		info->subtype = CD_SUB_NORMAL;
		info->subsize = 96;
	}
	else if (!strcmp(typestring, "RW_RAW"))
	{
		info->subtype = CD_SUB_RAW;
		info->subsize = 96;
	}
}

/*-------------------------------------------------
    convert_subtype_string_to_pregap_info -
    take a string and convert it into track subtype
    and track subcode data size
-------------------------------------------------*/

/**
 * @fn  void convert_subtype_string_to_pregap_info(const char *typestring, track_info *info)
 *
 * @brief   Convert subtype string to pregap information.
 *
 * @param   typestring      The typestring.
 * @param [in,out]  info    If non-null, the information.
 */

void cdrom_file::convert_subtype_string_to_pregap_info(const char *typestring, track_info *info)
{
	if (!strcmp(typestring, "RW"))
	{
		info->pgsub = CD_SUB_NORMAL;
		info->pgsubsize = 96;
	}
	else if (!strcmp(typestring, "RW_RAW"))
	{
		info->pgsub = CD_SUB_RAW;
		info->pgsubsize = 96;
	}
}

/*-------------------------------------------------
    get_type_string - get the string
    associated with the given type
-------------------------------------------------*/

/**
 * @fn  const char *get_type_string(uint32_t trktype)
 *
 * @brief   Get type string.
 *
 * @param   trktype The trktype.
 *
 * @return  null if it fails, else a char*.
 */

const char *cdrom_file::get_type_string(uint32_t trktype)
{
	switch (trktype)
	{
		case CD_TRACK_MODE1:            return "MODE1";
		case CD_TRACK_MODE1_RAW:        return "MODE1_RAW";
		case CD_TRACK_MODE2:            return "MODE2";
		case CD_TRACK_MODE2_FORM1:      return "MODE2_FORM1";
		case CD_TRACK_MODE2_FORM2:      return "MODE2_FORM2";
		case CD_TRACK_MODE2_FORM_MIX:   return "MODE2_FORM_MIX";
		case CD_TRACK_MODE2_RAW:        return "MODE2_RAW";
		case CD_TRACK_AUDIO:            return "AUDIO";
		default:                        return "UNKNOWN";
	}
}


/*-------------------------------------------------
    get_subtype_string - get the string
    associated with the given subcode type
-------------------------------------------------*/

/**
 * @fn  const char *get_subtype_string(uint32_t subtype)
 *
 * @brief   Get subtype string.
 *
 * @param   subtype The subtype.
 *
 * @return  null if it fails, else a char*.
 */

const char *cdrom_file::get_subtype_string(uint32_t subtype)
{
	switch (subtype)
	{
		case CD_SUB_NORMAL:             return "RW";
		case CD_SUB_RAW:                return "RW_RAW";
		default:                        return "NONE";
	}
}



/***************************************************************************
    INTERNAL UTILITIES
***************************************************************************/

/*-------------------------------------------------
    parse_metadata - parse metadata into the
    TOC structure
-------------------------------------------------*/

/**
 * @fn  std::error_condition cdrom_parse_metadata(chd_file *chd, toc *toc)
 *
 * @brief   Parse metadata.
 *
 * @param [in,out]  chd If non-null, the chd.
 * @param [in,out]  toc If non-null, the TOC.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::parse_metadata(chd_file *chd, toc &toc)
{
	std::string metadata;
	std::error_condition err;

	/* clear structures */
	memset(&toc, 0, sizeof(toc));

	toc.numsessions = 1;

	/* start with no tracks */
	for (toc.numtrks = 0; toc.numtrks < MAX_TRACKS; toc.numtrks++)
	{
		int tracknum, frames, pregap, postgap, padframes;
		char type[16], subtype[16], pgtype[16], pgsub[16];
		track_info *track;

		tracknum = -1;
		frames = pregap = postgap = padframes = 0;
		std::fill(std::begin(type), std::end(type), 0);
		std::fill(std::begin(subtype), std::end(subtype), 0);
		std::fill(std::begin(pgtype), std::end(pgtype), 0);
		std::fill(std::begin(pgsub), std::end(pgsub), 0);

		// fetch the metadata for this track (Discpress: bounded %15s prevents stack overflow on hostile metadata)
		if (!chd->read_metadata(CDROM_TRACK_METADATA_TAG, toc.numtrks, metadata))
		{
			if (sscanf(metadata.c_str(), "TRACK:%d TYPE:%15s SUBTYPE:%15s FRAMES:%d", &tracknum, type, subtype, &frames) != 4)
				return chd_file::error::INVALID_DATA;
		}
		else if (!chd->read_metadata(CDROM_TRACK_METADATA2_TAG, toc.numtrks, metadata))
		{
			if (sscanf(metadata.c_str(), "TRACK:%d TYPE:%15s SUBTYPE:%15s FRAMES:%d PREGAP:%d PGTYPE:%15s PGSUB:%15s POSTGAP:%d", &tracknum, type, subtype, &frames, &pregap, pgtype, pgsub, &postgap) != 8)
				return chd_file::error::INVALID_DATA;
		}
		else
		{
			// fall through to GD-ROM detection
			err = chd->read_metadata(GDROM_OLD_METADATA_TAG, toc.numtrks, metadata);
			if (!err)
				toc.flags |= CD_FLAG_GDROMLE; // legacy GDROM track was detected
			else
				err = chd->read_metadata(GDROM_TRACK_METADATA_TAG, toc.numtrks, metadata);

			if (err)
				break;

			if (sscanf(metadata.c_str(), "TRACK:%d TYPE:%15s SUBTYPE:%15s FRAMES:%d PAD:%d PREGAP:%d PGTYPE:%15s PGSUB:%15s POSTGAP:%d", &tracknum, type, subtype, &frames, &padframes, &pregap, pgtype, pgsub, &postgap) != 9)
				return chd_file::error::INVALID_DATA;

			toc.flags |= CD_FLAG_GDROM;
		}

		if (tracknum <= 0 || tracknum > MAX_TRACKS)
			return chd_file::error::INVALID_DATA;
		if (frames < 0 || pregap < 0 || postgap < 0 || padframes < 0)
			return chd_file::error::INVALID_DATA;

		track = &toc.tracks[tracknum - 1];

		// extract the track type and determine the data size
		track->trktype = CD_TRACK_MODE1;
		track->datasize = 0;
		convert_type_string_to_track_info(type, track);
		if (track->datasize == 0)
			return chd_file::error::INVALID_DATA;

		// extract the subtype and determine the subcode data size
		track->subtype = CD_SUB_NONE;
		track->subsize = 0;
		convert_subtype_string_to_track_info(subtype, track);

		// set the frames and extra frames data (Discpress: uint64_t prevents signed overflow on huge frames)
		track->frames = frames;
		track->padframes = padframes;
		uint64_t const padded = (uint64_t(frames) + TRACK_PADDING - 1) / TRACK_PADDING;
		if (padded * TRACK_PADDING > uint64_t(UINT32_MAX))
			return chd_file::error::INVALID_DATA;
		track->extraframes = uint32_t(padded * TRACK_PADDING - uint64_t(frames));

		// set the pregap info
		track->pregap = pregap;
		track->pgtype = CD_TRACK_MODE1;
		track->pgsub = CD_SUB_NONE;
		track->pgdatasize = 0;
		track->pgsubsize = 0;
		if (track->pregap > 0)
		{
			if (pgtype[0] == 'V')
			{
				convert_type_string_to_pregap_info(&pgtype[1], track);
			}

			convert_subtype_string_to_pregap_info(pgsub, track);
		}

		/* set the postgap info */
		track->postgap = postgap;
	}

	/* if we got any tracks this way, we're done */
	if (toc.numtrks > 0)
	{
		/* Discpress: every track needs a sector size: extractcd divides by it (damaged metadata can repeat or skip a track number) */
		for (uint32_t i = 0; i < toc.numtrks; i++)
			if (toc.tracks[i].datasize == 0)
				return chd_file::error::INVALID_DATA;
		return std::error_condition();
	}

	osd_printf_info("toc.numtrks = %u?!\n", toc.numtrks);

	/* look for old-style metadata */
	std::vector<uint8_t> oldmetadata;
	err = chd->read_metadata(CDROM_OLD_METADATA_TAG, 0, oldmetadata);
	if (err)
		return err;

	/* Discpress: validate size and read without unaligned uint32_t* casts */
	if (oldmetadata.size() < 4 + MAX_TRACKS * 24)
		return chd_file::error::INVALID_DATA;

	/* reconstruct the TOC from it */
	size_t ofs = 0;
	toc.numtrks = get_u32le(&oldmetadata[ofs]);
	ofs += 4;

	toc.numsessions = 1;

	for (int i = 0; i < MAX_TRACKS; i++)
	{
		toc.tracks[i].session = 0;
		toc.tracks[i].trktype = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].subtype = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].datasize = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].subsize = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].frames = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].extraframes = get_u32le(&oldmetadata[ofs]); ofs += 4;
		toc.tracks[i].pregap = 0;
		toc.tracks[i].postgap = 0;
		toc.tracks[i].pgtype = 0;
		toc.tracks[i].pgsub = 0;
		toc.tracks[i].pgdatasize = 0;
		toc.tracks[i].pgsubsize = 0;
	}

	/* TODO: I don't know why sometimes the data is one endian and sometimes another */
	if (toc.numtrks > MAX_TRACKS)
	{
		toc.numtrks = swapendian_int32(toc.numtrks);
		if (toc.numtrks > MAX_TRACKS)
			return chd_file::error::INVALID_DATA;
		for (int i = 0; i < MAX_TRACKS; i++)
		{
			toc.tracks[i].trktype = swapendian_int32(toc.tracks[i].trktype);
			toc.tracks[i].subtype = swapendian_int32(toc.tracks[i].subtype);
			toc.tracks[i].datasize = swapendian_int32(toc.tracks[i].datasize);
			toc.tracks[i].subsize = swapendian_int32(toc.tracks[i].subsize);
			toc.tracks[i].frames = swapendian_int32(toc.tracks[i].frames);
			toc.tracks[i].padframes = swapendian_int32(toc.tracks[i].padframes);
			toc.tracks[i].extraframes = swapendian_int32(toc.tracks[i].extraframes);
		}
	}

	/* Discpress: as above, for the old-style metadata */
	for (uint32_t i = 0; i < toc.numtrks; i++)
		if (toc.tracks[i].datasize == 0)
			return chd_file::error::INVALID_DATA;

	return std::error_condition();
}


/*-------------------------------------------------
    write_metadata - write metadata
-------------------------------------------------*/

/**
 * @fn  std::error_condition write_metadata(chd_file *chd, const toc *toc)
 *
 * @brief   Write metadata.
 *
 * @param [in,out]  chd If non-null, the chd.
 * @param   toc         The TOC.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::write_metadata(chd_file *chd, const toc &toc, bool write_sessions)
{
	std::error_condition err;
	int last_session = -1;
	uint32_t session_idx = 0;

	/* write the metadata */
	for (int i = 0; i < toc.numtrks; i++)
	{
		std::string metadata;
		if (toc.flags & CD_FLAG_GDROM)
		{
			metadata = util::string_format(GDROM_TRACK_METADATA_FORMAT, i + 1, get_type_string(toc.tracks[i].trktype),
					get_subtype_string(toc.tracks[i].subtype), toc.tracks[i].frames, toc.tracks[i].padframes,
					toc.tracks[i].pregap, get_type_string(toc.tracks[i].pgtype),
					get_subtype_string(toc.tracks[i].pgsub), toc.tracks[i].postgap);

			err = chd->write_metadata(GDROM_TRACK_METADATA_TAG, i, metadata);
		}
		else
		{
			// Discpress: opt-in CHSE session metadata (--sessions, e.g. Jaguar CD for Virtual Jaguar)
			// one entry per session, which names its first track, just before that track's (as MAME 0.290 does)
			if (write_sessions && toc.numsessions > 1 && int(toc.tracks[i].session) != last_session)
			{
				last_session = int(toc.tracks[i].session);
				err = chd->write_metadata(SESSION_METADATA_TAG, session_idx++, util::string_format("SESSION:%d TRACK:%d", last_session + 1, i + 1));
				if (err)
					return err;
			}
			char submode[32];

			if (toc.tracks[i].pgdatasize > 0)
			{
				strcpy(&submode[1], get_type_string(toc.tracks[i].pgtype));
				submode[0] = 'V';   // indicate valid submode
			}
			else
			{
				strcpy(submode, get_type_string(toc.tracks[i].pgtype));
			}

			metadata = util::string_format(CDROM_TRACK_METADATA2_FORMAT, i + 1, get_type_string(toc.tracks[i].trktype),
					get_subtype_string(toc.tracks[i].subtype), toc.tracks[i].frames, toc.tracks[i].pregap,
					submode, get_subtype_string(toc.tracks[i].pgsub),
					toc.tracks[i].postgap);
			err = chd->write_metadata(CDROM_TRACK_METADATA2_TAG, i, metadata);
		}
		if (err)
			return err;
	}
	return std::error_condition();
}

/**
 * @brief   -------------------------------------------------
 *            ECC lookup tables pre-calculated tables for ECC data calcs
 *          -------------------------------------------------.
 */

const uint8_t cdrom_file::ecclow[256] =
{
	0x00, 0x02, 0x04, 0x06, 0x08, 0x0a, 0x0c, 0x0e, 0x10, 0x12, 0x14, 0x16, 0x18, 0x1a, 0x1c, 0x1e,
	0x20, 0x22, 0x24, 0x26, 0x28, 0x2a, 0x2c, 0x2e, 0x30, 0x32, 0x34, 0x36, 0x38, 0x3a, 0x3c, 0x3e,
	0x40, 0x42, 0x44, 0x46, 0x48, 0x4a, 0x4c, 0x4e, 0x50, 0x52, 0x54, 0x56, 0x58, 0x5a, 0x5c, 0x5e,
	0x60, 0x62, 0x64, 0x66, 0x68, 0x6a, 0x6c, 0x6e, 0x70, 0x72, 0x74, 0x76, 0x78, 0x7a, 0x7c, 0x7e,
	0x80, 0x82, 0x84, 0x86, 0x88, 0x8a, 0x8c, 0x8e, 0x90, 0x92, 0x94, 0x96, 0x98, 0x9a, 0x9c, 0x9e,
	0xa0, 0xa2, 0xa4, 0xa6, 0xa8, 0xaa, 0xac, 0xae, 0xb0, 0xb2, 0xb4, 0xb6, 0xb8, 0xba, 0xbc, 0xbe,
	0xc0, 0xc2, 0xc4, 0xc6, 0xc8, 0xca, 0xcc, 0xce, 0xd0, 0xd2, 0xd4, 0xd6, 0xd8, 0xda, 0xdc, 0xde,
	0xe0, 0xe2, 0xe4, 0xe6, 0xe8, 0xea, 0xec, 0xee, 0xf0, 0xf2, 0xf4, 0xf6, 0xf8, 0xfa, 0xfc, 0xfe,
	0x1d, 0x1f, 0x19, 0x1b, 0x15, 0x17, 0x11, 0x13, 0x0d, 0x0f, 0x09, 0x0b, 0x05, 0x07, 0x01, 0x03,
	0x3d, 0x3f, 0x39, 0x3b, 0x35, 0x37, 0x31, 0x33, 0x2d, 0x2f, 0x29, 0x2b, 0x25, 0x27, 0x21, 0x23,
	0x5d, 0x5f, 0x59, 0x5b, 0x55, 0x57, 0x51, 0x53, 0x4d, 0x4f, 0x49, 0x4b, 0x45, 0x47, 0x41, 0x43,
	0x7d, 0x7f, 0x79, 0x7b, 0x75, 0x77, 0x71, 0x73, 0x6d, 0x6f, 0x69, 0x6b, 0x65, 0x67, 0x61, 0x63,
	0x9d, 0x9f, 0x99, 0x9b, 0x95, 0x97, 0x91, 0x93, 0x8d, 0x8f, 0x89, 0x8b, 0x85, 0x87, 0x81, 0x83,
	0xbd, 0xbf, 0xb9, 0xbb, 0xb5, 0xb7, 0xb1, 0xb3, 0xad, 0xaf, 0xa9, 0xab, 0xa5, 0xa7, 0xa1, 0xa3,
	0xdd, 0xdf, 0xd9, 0xdb, 0xd5, 0xd7, 0xd1, 0xd3, 0xcd, 0xcf, 0xc9, 0xcb, 0xc5, 0xc7, 0xc1, 0xc3,
	0xfd, 0xff, 0xf9, 0xfb, 0xf5, 0xf7, 0xf1, 0xf3, 0xed, 0xef, 0xe9, 0xeb, 0xe5, 0xe7, 0xe1, 0xe3
};

/** @brief  The ecchigh[ 256]. */
const uint8_t cdrom_file::ecchigh[256] =
{
	0x00, 0xf4, 0xf5, 0x01, 0xf7, 0x03, 0x02, 0xf6, 0xf3, 0x07, 0x06, 0xf2, 0x04, 0xf0, 0xf1, 0x05,
	0xfb, 0x0f, 0x0e, 0xfa, 0x0c, 0xf8, 0xf9, 0x0d, 0x08, 0xfc, 0xfd, 0x09, 0xff, 0x0b, 0x0a, 0xfe,
	0xeb, 0x1f, 0x1e, 0xea, 0x1c, 0xe8, 0xe9, 0x1d, 0x18, 0xec, 0xed, 0x19, 0xef, 0x1b, 0x1a, 0xee,
	0x10, 0xe4, 0xe5, 0x11, 0xe7, 0x13, 0x12, 0xe6, 0xe3, 0x17, 0x16, 0xe2, 0x14, 0xe0, 0xe1, 0x15,
	0xcb, 0x3f, 0x3e, 0xca, 0x3c, 0xc8, 0xc9, 0x3d, 0x38, 0xcc, 0xcd, 0x39, 0xcf, 0x3b, 0x3a, 0xce,
	0x30, 0xc4, 0xc5, 0x31, 0xc7, 0x33, 0x32, 0xc6, 0xc3, 0x37, 0x36, 0xc2, 0x34, 0xc0, 0xc1, 0x35,
	0x20, 0xd4, 0xd5, 0x21, 0xd7, 0x23, 0x22, 0xd6, 0xd3, 0x27, 0x26, 0xd2, 0x24, 0xd0, 0xd1, 0x25,
	0xdb, 0x2f, 0x2e, 0xda, 0x2c, 0xd8, 0xd9, 0x2d, 0x28, 0xdc, 0xdd, 0x29, 0xdf, 0x2b, 0x2a, 0xde,
	0x8b, 0x7f, 0x7e, 0x8a, 0x7c, 0x88, 0x89, 0x7d, 0x78, 0x8c, 0x8d, 0x79, 0x8f, 0x7b, 0x7a, 0x8e,
	0x70, 0x84, 0x85, 0x71, 0x87, 0x73, 0x72, 0x86, 0x83, 0x77, 0x76, 0x82, 0x74, 0x80, 0x81, 0x75,
	0x60, 0x94, 0x95, 0x61, 0x97, 0x63, 0x62, 0x96, 0x93, 0x67, 0x66, 0x92, 0x64, 0x90, 0x91, 0x65,
	0x9b, 0x6f, 0x6e, 0x9a, 0x6c, 0x98, 0x99, 0x6d, 0x68, 0x9c, 0x9d, 0x69, 0x9f, 0x6b, 0x6a, 0x9e,
	0x40, 0xb4, 0xb5, 0x41, 0xb7, 0x43, 0x42, 0xb6, 0xb3, 0x47, 0x46, 0xb2, 0x44, 0xb0, 0xb1, 0x45,
	0xbb, 0x4f, 0x4e, 0xba, 0x4c, 0xb8, 0xb9, 0x4d, 0x48, 0xbc, 0xbd, 0x49, 0xbf, 0x4b, 0x4a, 0xbe,
	0xab, 0x5f, 0x5e, 0xaa, 0x5c, 0xa8, 0xa9, 0x5d, 0x58, 0xac, 0xad, 0x59, 0xaf, 0x5b, 0x5a, 0xae,
	0x50, 0xa4, 0xa5, 0x51, 0xa7, 0x53, 0x52, 0xa6, 0xa3, 0x57, 0x56, 0xa2, 0x54, 0xa0, 0xa1, 0x55
};

//-------------------------------------------------
//  Discpress: P and Q are computed for eight vectors at a time, a byte each in 64-bit words.
//  The results are those of 0.289's byte-at-a-time loops over tables of offsets (poffsets and
//  qoffsets, removed), about 3.4 times faster.
//
//  The ECC covers a sector from its header (zeros in Mode 2) up to its P: 26 rows of 43 16-bit
//  words, the last two rows being P. P protects the 86 byte columns of the first 24 rows; Q the
//  52 byte diagonals of all 26 rows, 43 words each, one per column and a row further down per
//  column, wrapping around. For a vector x[0..n), with a = sum x[k] * 2^(n-k) and b = sum x[k]
//  over GF(2^8), the parity pair is p0 = (a * 2 + b) / 3 and p1 = p0 + b (ecclow multiplies
//  by 2, ecchigh divides by 3).
//-------------------------------------------------

namespace {

constexpr int ECC_REGION_BYTES = 2236; // the header, the 2,060 bytes after it, and P

inline uint64_t ecc_load64(const uint8_t *p)
{
	uint64_t v;
	memcpy(&v, p, 8);
	return v;
}

#ifdef __wasm_simd128__
// sixteen bytes, each multiplied by 2 in GF(2^8) (poly 0x11d)
inline v128_t ecc_mul2x16(v128_t a)
{
	v128_t const hi = wasm_i8x16_shr(a, 7);
	return wasm_v128_xor(wasm_i8x16_shl(a, 1), wasm_v128_and(hi, wasm_i8x16_splat(0x1d)));
}
#endif

// eight bytes, each multiplied by 2 in GF(2^8)
inline uint64_t ecc_mul2x8(uint64_t a)
{
	uint64_t const high = a & 0x8080808080808080ull;
	return ((a & 0x7f7f7f7f7f7f7f7full) << 1) ^ ((high >> 7) * 0x1d);
}

} // anonymous namespace

/**
 * @fn  void ecc_region(const uint8_t *sector, uint8_t *region)
 *
 * @brief   Discpress: what the ECC covers of a sector, from its header (zeros in Mode 2) up to
 *          and including its P.
 */

void cdrom_file::ecc_region(const uint8_t *sector, uint8_t *region)
{
	if (sector[MODE_OFFSET] == 2)
		memset(region, 0, 4);
	else
		memcpy(region, &sector[SYNC_OFFSET + SYNC_NUM_BYTES], 4);
	memcpy(region + 4, &sector[SYNC_OFFSET + SYNC_NUM_BYTES + 4], ECC_REGION_BYTES - 4);
}

/**
 * @fn  void ecc_parity(const uint8_t *region, bool q, uint8_t *parity)
 *
 * @brief   Discpress: the P (2 x 86 bytes) or Q (2 x 52 bytes) parity of a region.
 */

void cdrom_file::ecc_parity(const uint8_t *region, bool q, uint8_t *parity)
{
	int const count = q ? ECC_Q_NUM_BYTES : ECC_P_NUM_BYTES;
#ifdef __wasm_simd128__
	v128_t a[6], b[6];
	for (int l = 0; l < 6; l++)
		a[l] = b[l] = wasm_i8x16_splat(0);
	if (!q)
	{
		// 6 * 16 = 96 >= 86 bytes; row 23 + 80 + 16 = 2074 <= ECC_REGION_BYTES (2236)
		for (int row = 0; row < ECC_P_COMP; row++)
			for (int l = 0; l < 6; l++)
			{
				v128_t const x = wasm_v128_load(&region[ECC_P_NUM_BYTES * row + 16 * l]);
				a[l] = ecc_mul2x16(wasm_v128_xor(a[l], x));
				b[l] = wasm_v128_xor(b[l], x);
			}
	}
	else
	{
		uint8_t v[64] = { };
		for (int col = 0; col < ECC_Q_COMP; col++)
		{
			int row = col % 26;
			for (int d = 0; d < 26; d++)
			{
				memcpy(&v[2 * d], &region[ECC_P_NUM_BYTES * row + 2 * col], 2);
				if (++row == 26)
					row = 0;
			}
			for (int l = 0; l < 4; l++)
			{
				v128_t const x = wasm_v128_load(&v[16 * l]);
				a[l] = ecc_mul2x16(wasm_v128_xor(a[l], x));
				b[l] = wasm_v128_xor(b[l], x);
			}
		}
	}
	uint8_t av[96], bv[96];
	for (int l = 0; l < 6; l++)
	{
		wasm_v128_store(&av[16 * l], a[l]);
		wasm_v128_store(&bv[16 * l], b[l]);
	}
#else
	uint64_t a[11] = { }, b[11] = { };
	if (!q)
	{
		// the columns of the first 24 rows (a row's last word also reads 2 bytes of the next row, unused)
		for (int row = 0; row < ECC_P_COMP; row++)
			for (int l = 0; l < 11; l++)
			{
				uint64_t const x = ecc_load64(&region[ECC_P_NUM_BYTES * row + 8 * l]);
				a[l] = ecc_mul2x8(a[l] ^ x);
				b[l] ^= x;
			}
	}
	else
	{
		uint8_t v[56] = { };
		for (int col = 0; col < ECC_Q_COMP; col++)
		{
			// diagonal d crosses this column at row d + col: the column's words in that order
			int row = col % 26;
			for (int d = 0; d < 26; d++)
			{
				memcpy(&v[2 * d], &region[ECC_P_NUM_BYTES * row + 2 * col], 2);
				if (++row == 26)
					row = 0;
			}
			for (int l = 0; l < 7; l++)
			{
				uint64_t const x = ecc_load64(&v[8 * l]);
				a[l] = ecc_mul2x8(a[l] ^ x);
				b[l] ^= x;
			}
		}
	}
	uint8_t av[sizeof(a)], bv[sizeof(b)];
	memcpy(av, a, sizeof(a));
	memcpy(bv, b, sizeof(b));
#endif
	for (int i = 0; i < count; i++)
	{
		uint8_t const p0 = ecchigh[ecclow[av[i]] ^ bv[i]];
		parity[i] = p0;
		parity[count + i] = p0 ^ bv[i];
	}
}

/**
 * @fn  bool ecc_verify(const uint8_t *sector)
 *
 * @brief   -------------------------------------------------
 *            ecc_verify - verify the P and Q ECC codes in a sector
 *          -------------------------------------------------.
 *
 * @param   sector  The sector.
 *
 * @return  true if it succeeds, false if it fails.
 */

bool cdrom_file::ecc_verify(const uint8_t *sector)
{
	uint8_t region[ECC_REGION_BYTES], parity[2 * ECC_P_NUM_BYTES];
	ecc_region(sector, region);

	// first verify P bytes
	ecc_parity(region, false, parity);
	if (memcmp(parity, &sector[ECC_P_OFFSET], 2 * ECC_P_NUM_BYTES) != 0)
		return false;

	// then verify Q bytes
	ecc_parity(region, true, parity);
	return memcmp(parity, &sector[ECC_Q_OFFSET], 2 * ECC_Q_NUM_BYTES) == 0;
}

/**
 * @fn  void ecc_generate(uint8_t *sector)
 *
 * @brief   -------------------------------------------------
 *            ecc_generate - generate the P and Q ECC codes for a sector, overwriting any
 *            existing codes
 *          -------------------------------------------------.
 *
 * @param [in,out]  sector  If non-null, the sector.
 */

void cdrom_file::ecc_generate(uint8_t *sector)
{
	uint8_t region[ECC_REGION_BYTES];
	ecc_region(sector, region);
	// Discpress: ecc_parity's P loop loads 8 bytes from the end of row 23 (2 bytes into P, unused); zero them
	memset(&region[ECC_P_COMP * ECC_P_NUM_BYTES], 0, 2);

	// first P, then Q, which covers the new P
	ecc_parity(region, false, &sector[ECC_P_OFFSET]);
	memcpy(&region[ECC_REGION_BYTES - 2 * ECC_P_NUM_BYTES], &sector[ECC_P_OFFSET], 2 * ECC_P_NUM_BYTES);
	ecc_parity(region, true, &sector[ECC_Q_OFFSET]);
}

/**
 * @fn  void ecc_clear(uint8_t *sector)
 *
 * @brief   -------------------------------------------------
 *            ecc_clear - erase the ECC P and Q cods to 0 within a sector
 *          -------------------------------------------------.
 *
 * @param [in,out]  sector  If non-null, the sector.
 */

void cdrom_file::ecc_clear(uint8_t *sector)
{
	memset(&sector[ECC_P_OFFSET], 0, 2 * ECC_P_NUM_BYTES);
	memset(&sector[ECC_Q_OFFSET], 0, 2 * ECC_Q_NUM_BYTES);
}

/***************************************************************************

    TOC parser
    Handles CDRDAO .toc, CDRWIN .cue, Nero .nrg, and Sega GDROM .gdi

***************************************************************************/

/***************************************************************************
    CONSTANTS & DEFINES
***************************************************************************/

/**
 * @def TOKENIZE();
 *
 * @brief   A macro that defines tokenize.
 *
 * @param   linebuffer             The linebuffer.
 * @param   i                      Zero-based index of the.
 * @param   std::size(linebuffer)  The std::size(linebuffer)
 * @param   token                  The token.
 * @param   std::size(token)       The std::size(token)
 */

#define TOKENIZE i = tokenize( linebuffer, i, std::size(linebuffer), token, std::size(token) );


/***************************************************************************
    IMPLEMENTATION
***************************************************************************/

/**
 * @fn  std::string get_file_path(std::string &path)
 *
 * @brief   Gets file path.
 *
 * @param [in,out]  path    Full pathname of the file.
 *
 * @return  The file path.
 */

std::string cdrom_file::get_file_path(std::string &path)
{
	int pos = path.find_last_of('\\');
	if (pos!=-1)
	{
		path = path.substr(0,pos+1);
	}
	else
	{
		pos = path.find_last_of('/');
		path = path.substr(0,pos+1);
	}
	return path;
}
/*-------------------------------------------------
    get_file_size - get the size of a file
-------------------------------------------------*/

/**
 * @fn  static uint64_t get_file_size(std::string_view filename)
 *
 * @brief   Gets file size.
 *
 * @param   filename    Filename of the file.
 *
 * @return  The file size.
 */

uint64_t cdrom_file::get_file_size(std::string_view filename)
{
	osd_file::ptr file;
	std::uint64_t filesize = 0;

	osd_file::open(std::string(filename), OPEN_FLAG_READ, file, filesize); // FIXME: allow osd_file to accept std::string_view

	return filesize;
}


/*-------------------------------------------------
    tokenize - get a token from the line buffer
-------------------------------------------------*/

/**
 * @fn  static int tokenize( const char *linebuffer, int i, int linebuffersize, char *token, int tokensize )
 *
 * @brief   Tokenizes.
 *
 * @param   linebuffer      The linebuffer.
 * @param   i               Zero-based index of the.
 * @param   linebuffersize  The linebuffersize.
 * @param [in,out]  token   If non-null, the token.
 * @param   tokensize       The tokensize.
 *
 * @return  An int.
 */

int cdrom_file::tokenize(const char *linebuffer, int i, int linebuffersize, char *token, int tokensize)
{
	int j = 0;
	bool singlequote = false;
	bool doublequote = false;

	while ((i < linebuffersize) && isspace((uint8_t)linebuffer[i]))
	{
		i++;
	}

	while ((i < linebuffersize) && (j < tokensize) && (linebuffer[i] != '\0'))
	{
		if (!singlequote && linebuffer[i] == '"')
		{
			doublequote = !doublequote;
		}
		else if (!doublequote && linebuffer[i] == '\'')
		{
			singlequote = !singlequote;
		}
		else if (!singlequote && !doublequote && isspace((uint8_t)linebuffer[i]))
		{
			break;
		}
		else
		{
			token[j] = linebuffer[i];
			j++;
		}

		i++;
	}

	token[j] = '\0';

	return i;
}


/*-------------------------------------------------
    msf_to_frames - convert m:s:f into a number of frames
-------------------------------------------------*/

/**
 * @fn  static int msf_to_frames( char *token )
 *
 * @brief   Msf to frames.
 *
 * @param [in,out]  token   If non-null, the token.
 *
 * @return  An int.
 */

int cdrom_file::msf_to_frames(const char *token)
{
	// Discpress: as sscanf("%d:%d:%d") read it, but in 64 bits and clamped to an int (0.289 overflowed, which C
	// leaves undefined, on a field or a total past 2^31)
	long long field[3] = { 0, 0, 0 };
	int fields = 0;
	for (const char *p = token; fields < 3; )
	{
		char *end;
		errno = 0;
		long long const v = strtoll(p, &end, 10);
		if (end == p)
			break;
		field[fields++] = std::clamp(v, -(1LL << 40), 1LL << 40); // (strtoll clamps on ERANGE)
		if (*end != ':')
			break;
		p = end + 1;
	}

	long long const f = (fields == 1) ? field[0] : (field[0] * 60 + field[1]) * 75 + field[2];
	return int(std::clamp<long long>(f, INT_MIN, INT_MAX));
}

/*-------------------------------------------------
    parse_wav_sample - takes a .WAV file, verifies
    that the file is 16 bits, and returns the
    length in bytes of the data and the offset in
    bytes to where the data starts in the file.
-------------------------------------------------*/

/**
 * @fn  static uint32_t parse_wav_sample(std::string_view filename, uint32_t *dataoffs, uint64_t start)
 *
 * @brief   Parse WAV sample.
 *
 * @param   filename            Filename of the file.
 * @param [in,out]  dataoffs    If non-null, the dataoffs.
 * @param   start               Discpress: where the WAVE file starts in the file (a cdrdao TOC's #offset).
 *
 * @return  An uint32_t.
 */

uint32_t cdrom_file::parse_wav_sample(std::string_view filename, uint32_t *dataoffs, uint64_t start)
{
	uint64_t offset = 0;
	uint32_t length = 0, rate = 0, filesize = 0;
	uint16_t bits = 0, temp16 = 0;
	char buf[32] = { };
	osd_file::ptr file;
	uint64_t fsize = 0;
	std::uint32_t actual = 0;

	std::string fname = std::string(filename);
	std::error_condition const filerr = osd_file::open(fname, OPEN_FLAG_READ, file, fsize);
	if (filerr)
	{
		osd_printf_error("ERROR: could not open (%s)\n", fname);
		return 0;
	}

	// Discpress: checked 64-bit reads so truncated or crafted .WAV headers cannot wrap or loop forever
	auto const read_exact = [&] (void *dst, uint32_t n) -> bool
	{
		if (start > fsize || offset > fsize - start || n > fsize - start - offset)
			return false;
		std::error_condition const err = file->read(dst, start + offset, n, actual);
		if (err || actual != n)
			return false;
		offset += n;
		return true;
	};

	/* read the core header and make sure it's a WAVE file */
	if (!read_exact(buf, 4))
	{
		osd_printf_error("ERROR: unexpected RIFF offset %llu (%s)\n", (unsigned long long)offset, fname);
		return 0;
	}
	if (memcmp(&buf[0], "RIFF", 4) != 0)
	{
		osd_printf_error("ERROR: could not find RIFF header (%s)\n", fname);
		return 0;
	}

	/* get the total size */
	if (!read_exact(&filesize, 4))
	{
		osd_printf_error("ERROR: unexpected size offset %llu (%s)\n", (unsigned long long)offset, fname);
		return 0;
	}
	filesize = little_endianize_int32(filesize);
	uint64_t const maxoff = std::min<uint64_t>(fsize - start, uint64_t(filesize) + 8);

	/* read the RIFF file type and make sure it's a WAVE file */
	if (!read_exact(buf, 4))
	{
		osd_printf_error("ERROR: unexpected WAVE offset %llu (%s)\n", (unsigned long long)offset, fname);
		return 0;
	}
	if (memcmp(&buf[0], "WAVE", 4) != 0)
	{
		osd_printf_error("ERROR: could not find WAVE header (%s)\n", fname);
		return 0;
	}

	/* seek until we find a format tag */
	while (true)
	{
		if (!read_exact(buf, 4) || !read_exact(&length, 4))
		{
			osd_printf_error("ERROR: could not find fmt tag (%s)\n", fname);
			return 0;
		}
		length = little_endianize_int32(length);
		if (memcmp(&buf[0], "fmt ", 4) == 0)
			break;

		/* seek to the next block */
		if (length > maxoff - offset)
		{
			osd_printf_error("ERROR: could not find fmt tag (%s)\n", fname);
			return 0;
		}
		offset += length;
		if (offset >= maxoff)
		{
			osd_printf_error("ERROR: could not find fmt tag (%s)\n", fname);
			return 0;
		}
	}

	if (length < 16)
	{
		osd_printf_error("ERROR: truncated fmt chunk (%u bytes) (%s)\n", length, fname);
		return 0;
	}

	/* read the format -- make sure it is PCM */
	if (!read_exact(&temp16, 2))
	{
		osd_printf_error("ERROR: truncated fmt chunk (%s)\n", fname);
		return 0;
	}
	temp16 = little_endianize_int16(temp16);
	if (temp16 != 1)
	{
		osd_printf_error("ERROR: unsupported format %u - only PCM is supported (%s)\n", temp16, fname);
		return 0;
	}

	/* number of channels -- only stereo is supported */
	if (!read_exact(&temp16, 2))
	{
		osd_printf_error("ERROR: truncated fmt chunk (%s)\n", fname);
		return 0;
	}
	temp16 = little_endianize_int16(temp16);
	if (temp16 != 2)
	{
		osd_printf_error("ERROR: unsupported number of channels %u - only stereo is supported (%s)\n", temp16, fname);
		return 0;
	}

	/* sample rate */
	if (!read_exact(&rate, 4))
	{
		osd_printf_error("ERROR: truncated fmt chunk (%s)\n", fname);
		return 0;
	}
	rate = little_endianize_int32(rate);
	if (rate != 44100)
	{
		osd_printf_error("ERROR: unsupported samplerate %u - only 44100 is supported (%s)\n", rate, fname);
		return 0;
	}

	/* bytes/second and block alignment are ignored */
	if (!read_exact(buf, 6))
	{
		osd_printf_error("ERROR: truncated fmt chunk (%s)\n", fname);
		return 0;
	}

	/* bits/sample */
	if (!read_exact(&bits, 2))
	{
		osd_printf_error("ERROR: truncated fmt chunk (%s)\n", fname);
		return 0;
	}
	bits = little_endianize_int16(bits);
	if (bits != 16)
	{
		osd_printf_error("ERROR: unsupported bits/sample %u - only 16 is supported (%s)\n", bits, fname);
		return 0;
	}

	/* seek past any extra data */
	uint64_t const extra = uint64_t(length) - 16;
	if (extra > maxoff - offset)
	{
		osd_printf_error("ERROR: could not find data tag (%s)\n", fname);
		return 0;
	}
	offset += extra;

	/* seek until we find a data tag */
	while (true)
	{
		if (!read_exact(buf, 4) || !read_exact(&length, 4))
		{
			osd_printf_error("ERROR: could not find data tag (%s)\n", fname);
			return 0;
		}
		length = little_endianize_int32(length);
		if (memcmp(&buf[0], "data", 4) == 0)
			break;

		/* seek to the next block */
		if (length > maxoff - offset)
		{
			osd_printf_error("ERROR: could not find data tag (%s)\n", fname);
			return 0;
		}
		offset += length;
		if (offset >= maxoff)
		{
			osd_printf_error("ERROR: could not find data tag (%s)\n", fname);
			return 0;
		}
	}

	/* if there was a 0 length data block, we're done */
	if (length == 0)
	{
		osd_printf_error("ERROR: empty data block (%s)\n", fname);
		return 0;
	}

	if (start + offset > UINT32_MAX) // Discpress: dataoffs is 32 bits
	{
		osd_printf_error("ERROR: samples too far into the file (%s)\n", fname);
		return 0;
	}
	*dataoffs = uint32_t(start + offset);

	return length;
}

/**
 * @fn  uint16_t read_uint16(FILE *infile)
 *
 * @brief   Reads uint 16.
 *
 * @param [in,out]  infile  If non-null, the infile.
 *
 * @return  The uint 16.
 */

uint16_t cdrom_file::read_uint16(FILE *infile)
{
	unsigned char buffer[2];

	fread(buffer, 2, 1, infile);

	return get_u16be(buffer);
}

/**
 * @fn  uint32_t read_uint32(FILE *infile)
 *
 * @brief   Reads uint 32.
 *
 * @param [in,out]  infile  If non-null, the infile.
 *
 * @return  The uint 32.
 */

uint32_t cdrom_file::read_uint32(FILE *infile)
{
	unsigned char buffer[4];

	fread(buffer, 4, 1, infile);

	return get_u32be(buffer);
}

/**
 * @fn  uint64_t read_uint64(FILE *infile)
 *
 * @brief   Reads uint 64.
 *
 * @param [in,out]  infile  If non-null, the infile.
 *
 * @return  The uint 64.
 */

uint64_t cdrom_file::read_uint64(FILE *infile)
{
	unsigned char buffer[8];

	fread(buffer, 8, 1, infile);

	return get_u64be(buffer);
}

/*-------------------------------------------------
    parse_nero - parse a Nero .NRG file
-------------------------------------------------*/

/**
 * @fn  std::error_condition parse_nero(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
 *
 * @brief   Chdcd parse nero.
 *
 * @param   tocfname        The tocfname.
 * @param [in,out]  outtoc  The outtoc.
 * @param [in,out]  outinfo The outinfo.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::parse_nero(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
{
	unsigned char buffer[12];
	uint32_t chain_offs, chunk_size;
	int done = 0;

	std::string path = std::string(tocfname);

	FILE *infile = fopen(path.c_str(), "rb");
	if (!infile)
	{
		return std::error_condition(errno, std::generic_category());
	}
	std::unique_ptr<FILE, int(*)(FILE *)> infile_guard(infile, &fclose);

	path = get_file_path(path);

	/* clear structures */
	memset(&outtoc, 0, sizeof(outtoc));
	outinfo.reset();

	outtoc.numsessions = 1;

	// seek to 12 bytes before the end (Discpress: 64-bit fseeko/ftello for >2 GiB images on wasm32)
	if (fseeko(infile, 0, SEEK_END) != 0)
		return chd_file::error::UNSUPPORTED_FORMAT;
	off_t const sz = ftello(infile);
	uint64_t const filesize = (sz >= 0) ? uint64_t(sz) : 0;
	if (filesize < 12 || fseeko(infile, -12, SEEK_END) != 0 || fread(buffer, 12, 1, infile) != 1 || memcmp(buffer, "NER5", 4))
	{
		osd_printf_error("ERROR: Not a Nero 5.5 or later image!\n");
		return chd_file::error::UNSUPPORTED_FORMAT;
	}

	chain_offs = get_u32be(&buffer[8]);

	if ((buffer[7] != 0) || (buffer[6] != 0) || (buffer[5] != 0) || (buffer[4] != 0))
	{
		osd_printf_error("ERROR: File size is > 4GB, this version of CHDMAN cannot handle it.");
		return chd_file::error::UNSUPPORTED_FORMAT;
	}

//  printf("NER5 detected, chain offset: %x\n", chain_offs);

	while (!done)
	{
		// Discpress: a chain of chunks without END!, or one that leaves the file, made 0.289 loop forever
		if (uint64_t(chain_offs) + 8 > filesize || fseeko(infile, off_t(chain_offs), SEEK_SET) != 0 || fread(buffer, 8, 1, infile) != 1)
		{
			osd_printf_error("ERROR: NRG image's chunks end without an END! chunk\n");
			return chd_file::error::INVALID_DATA;
		}

		chunk_size = get_u32be(&buffer[4]);

//      printf("Chunk type: %c%c%c%c, size %x\n", buffer[0], buffer[1], buffer[2], buffer[3], chunk_size);

		// we want the DAOX chunk, which has the TOC information
		if (!memcmp(buffer, "DAOX", 4))
		{
			if (chunk_size < 22 || uint64_t(chain_offs) + 8 + chunk_size > filesize || fseeko(infile, 20, SEEK_CUR) != 0)
			{
				osd_printf_error("ERROR: NRG image has a truncated DAOX chunk\n");
				return chd_file::error::INVALID_DATA;
			}

			uint8_t start = 0, end = 0; // Discpress: 0 (refused below) if the file ends here
			if (fread(&start, 1, 1, infile) != 1 || fread(&end, 1, 1, infile) != 1)
			{
				osd_printf_error("ERROR: NRG image has a truncated DAOX chunk\n");
				return chd_file::error::INVALID_DATA;
			}

//          printf("Start track %d  End track: %d\n", start, end);

			outtoc.numtrks = (end-start) + 1;
			if (start != 1 || end < start || outtoc.numtrks > MAX_TRACKS || end > MAX_TRACKS) // Discpress: start must be 1 and fit in track table
			{
				osd_printf_error("ERROR: NRG image has tracks %d to %d, only 1 to %d are possible\n", start, end, MAX_TRACKS);
				return chd_file::error::INVALID_DATA;
			}
			if (uint64_t(chunk_size) < 22u + uint64_t(outtoc.numtrks) * 42u)
			{
				osd_printf_error("ERROR: NRG image's DAOX chunk is too small for %d tracks\n", outtoc.numtrks);
				return chd_file::error::INVALID_DATA;
			}

			for (int track = start; track <= end; track++)
			{
				unsigned char rec[42];
				if (fread(rec, sizeof(rec), 1, infile) != 1)
				{
					osd_printf_error("ERROR: NRG image's DAOX track %d is truncated\n", track);
					return chd_file::error::INVALID_DATA;
				}
				uint32_t const size = get_u16be(&rec[12]);
				uint32_t const mode = get_u16be(&rec[14]);
				uint64_t const index0 = get_u64be(&rec[18]);
				uint64_t const index1 = get_u64be(&rec[26]);
				uint64_t const track_end = get_u64be(&rec[34]);

//              printf("Track %d: sector size %d mode %x index0 %llx index1 %llx track_end %llx (pregap %d sectors, length %d sectors)\n", track, size, mode, index0, index1, track_end, (uint32_t)(index1-index0)/size, (uint32_t)(track_end-index1)/size);
				outinfo.track[track-1].fname.assign(tocfname);
				// Discpress: the track starts at its INDEX 00, where the image holds it (0.289 added up the
				// lengths of the tracks before it without their pregaps, wrong after a track with one)
				if (index0 > index1 || index1 > track_end || track_end > filesize || index0 > UINT32_MAX)
				{
					osd_printf_error("ERROR: NRG image's track %d isn't in the file\n", track);
					return chd_file::error::INVALID_DATA;
				}
				outinfo.track[track-1].offset = (uint32_t)index0;
				outinfo.track[track-1].idx[0] = outinfo.track[track-1].idx[1] = 0;

				switch (mode)
				{
					case 0x0000:    // 2048 byte data
						outtoc.tracks[track-1].trktype = CD_TRACK_MODE1;
						outinfo.track[track-1].swap = false;
						break;

					case 0x0300:    // Mode 2 Form 1
						osd_printf_error("ERROR: Mode 2 Form 1 tracks not supported\n");
						return chd_file::error::UNSUPPORTED_FORMAT;

					case 0x0500:    // raw data
						osd_printf_error("ERROR: Raw data tracks not supported\n");
						return chd_file::error::UNSUPPORTED_FORMAT;

					case 0x0600:    // 2352 byte mode 2 raw
						outtoc.tracks[track-1].trktype = CD_TRACK_MODE2_RAW;
						outinfo.track[track-1].swap = false;
						break;

					case 0x0700:    // 2352 byte audio
						outtoc.tracks[track-1].trktype = CD_TRACK_AUDIO;
						outinfo.track[track-1].swap = true;
						break;

					case 0x0f00:    // raw data with sub-channel
						osd_printf_error("ERROR: Raw data tracks with sub-channel not supported\n");
						return chd_file::error::UNSUPPORTED_FORMAT;

					case 0x1000:    // audio with sub-channel
						osd_printf_error("ERROR: Audio tracks with sub-channel not supported\n");
						return chd_file::error::UNSUPPORTED_FORMAT;

					case 0x1100:    // raw Mode 2 Form 1 with sub-channel
						osd_printf_error("ERROR: Raw Mode 2 Form 1 tracks with sub-channel not supported\n");
						return chd_file::error::UNSUPPORTED_FORMAT;

					default:
						osd_printf_error("ERROR: Unknown track type %x, contact MAMEDEV!\n", mode);
						return chd_file::error::UNSUPPORTED_FORMAT;
				}

				// Discpress: the sector size the mode has (0.289 divided by a size of 0, and read one larger than a
				// frame into it, a heap overflow)
				if (size != ((mode == 0x0000) ? 2048 : 2352))
				{
					osd_printf_error("ERROR: NRG image's track %d has sectors of %d bytes, which its mode (%x) doesn't have\n", track, size, mode);
					return chd_file::error::INVALID_DATA;
				}
				outtoc.tracks[track-1].datasize = size;

				outtoc.tracks[track-1].subtype = CD_SUB_NONE;
				outtoc.tracks[track-1].subsize = 0;

				outtoc.tracks[track-1].pregap = (uint32_t)((index1 - index0) / size);
				// Discpress: the pregap's frames (INDEX 00 to 01) are the image's, stored with the track as a cue
				// sheet's INDEX 00 in the same file is (0.289 dropped them and made the pregap virtual)
				outtoc.tracks[track-1].frames = (uint32_t)((track_end - index0) / size);
				if (outtoc.tracks[track-1].frames <= outtoc.tracks[track-1].pregap)
				{
					osd_printf_error("ERROR: NRG image's track %d has no data after its pregap\n", track);
					return chd_file::error::INVALID_DATA;
				}
				outtoc.tracks[track-1].postgap = 0;
				outtoc.tracks[track-1].pgtype = outtoc.tracks[track-1].pregap ? outtoc.tracks[track-1].trktype : 0;
				outtoc.tracks[track-1].pgsub = CD_SUB_NONE;
				outtoc.tracks[track-1].pgdatasize = outtoc.tracks[track-1].pregap ? size : 0;
				outtoc.tracks[track-1].pgsubsize = 0;
				outtoc.tracks[track-1].padframes = 0;
			}
		}

		if (!memcmp(buffer, "END!", 4))
		{
			done = 1;
		}
		else
		{
			// Discpress: each chunk must lead further into the file
			uint64_t const next = uint64_t(chain_offs) + chunk_size + 8;
			if (next + 8 > filesize || next > UINT32_MAX)
			{
				osd_printf_error("ERROR: NRG image's chunks end without an END! chunk\n");
				return chd_file::error::INVALID_DATA;
			}
			chain_offs = uint32_t(next);
		}
	}

	return std::error_condition();
}

/*-------------------------------------------------
    parse_iso - parse a .ISO file
-------------------------------------------------*/

/**
 * @fn  std::error_condition parse_iso(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
 *
 * @brief   Parse ISO.
 *
 * @param   tocfname        The tocfname.
 * @param [in,out]  outtoc  The outtoc.
 * @param [in,out]  outinfo The outinfo.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::parse_iso(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
{
	std::string path = std::string(tocfname);

	FILE *infile = fopen(path.c_str(), "rb");
	if (!infile)
	{
		return std::error_condition(errno, std::generic_category());
	}

	path = get_file_path(path);

	/* clear structures */
	memset(&outtoc, 0, sizeof(outtoc));
	outinfo.reset();

	uint64_t size = get_file_size(tocfname);

	// Discpress: an image of 2352-byte sectors opens with a sector's sync pattern and a mode byte of 1 or 2, and so
	// does its second sector. 0.289 typed it by its size alone, so one of 128 sectors times any number (a size
	// that is also a multiple of 2048) came out as 2048-byte sectors, and one of 146 (a multiple of 2336) as
	// 2336-byte sectors.
	bool raw = false;
	if ((size % 2352) == 0 && size >= 2 * 2352)
	{
		static const uint8_t sync[12] = { 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00 };
		uint8_t sector[2 * 2352];
		raw = fread(sector, sizeof(sector), 1, infile) == 1;
		for (int s = 0; raw && s < 2; s++)
			raw = !memcmp(&sector[s * 2352], sync, sizeof(sync)) && (sector[s * 2352 + 15] == 1 || sector[s * 2352 + 15] == 2);
	}
	fclose(infile);


	outtoc.numtrks = 1;
	outtoc.numsessions = 1;

	outinfo.track[0].fname = tocfname;
	outinfo.track[0].offset = 0;
	outinfo.track[0].idx[0] = outinfo.track[0].idx[1] = 0;

	if (raw)
	{
		// 2352 byte mode 2 raw, as 0.289 types every other image of 2352-byte sectors
		outtoc.tracks[0].trktype = CD_TRACK_MODE2_RAW;
		outtoc.tracks[0].frames = size / 2352;
		outtoc.tracks[0].datasize = 2352;
		outinfo.track[0].swap = false;
	}
	else if ((size % 2048) == 0)
	{
		outtoc.tracks[0].trktype = CD_TRACK_MODE1;
		outtoc.tracks[0].frames = size / 2048;
		outtoc.tracks[0].datasize = 2048;
		outinfo.track[0].swap = false;
	}
	else if ((size % 2336) == 0)
	{
		// 2352 byte mode 2
		outtoc.tracks[0].trktype = CD_TRACK_MODE2;
		outtoc.tracks[0].frames = size / 2336;
		outtoc.tracks[0].datasize = 2336;
		outinfo.track[0].swap = false;
	}
	else if ((size % 2352) == 0)
	{
		// 2352 byte mode 2 raw
		outtoc.tracks[0].trktype = CD_TRACK_MODE2_RAW;
		outtoc.tracks[0].frames = size / 2352;
		outtoc.tracks[0].datasize = 2352;
		outinfo.track[0].swap = false;
	}
	else
	{
		osd_printf_error("ERROR: Unrecognized track type\n");
		return chd_file::error::UNSUPPORTED_FORMAT;
	}

	outtoc.tracks[0].subtype = CD_SUB_NONE;
	outtoc.tracks[0].subsize = 0;

	outtoc.tracks[0].pregap = 0;

	outtoc.tracks[0].postgap = 0;
	outtoc.tracks[0].pgtype = 0;
	outtoc.tracks[0].pgsub = CD_SUB_NONE;
	outtoc.tracks[0].pgdatasize = 0;
	outtoc.tracks[0].pgsubsize = 0;
	outtoc.tracks[0].padframes = 0;


	return std::error_condition();
}

/*-------------------------------------------------
    parse_gdi - parse a Sega GD-ROM rip
-------------------------------------------------*/

/**
 * @fn  static std::error_condition parse_gdi(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
 *
 * @brief   Chdcd parse GDI.
 *
 * @param   tocfname        The tocfname.
 * @param [in,out]  outtoc  The outtoc.
 * @param [in,out]  outinfo The outinfo.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::parse_gdi(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
{
	char token[512];
	int i = 0;
	int trackcnt = 0;

	std::string path = std::string(tocfname);

	FILE *infile = fopen(path.c_str(), "rt");
	if (!infile)
	{
		return std::error_condition(errno, std::generic_category());
	}
	std::unique_ptr<FILE, int(*)(FILE *)> infile_guard(infile, &fclose);

	path = get_file_path(path);

	/* clear structures */
	memset(&outtoc, 0, sizeof(outtoc));
	outinfo.reset();

	outtoc.flags = CD_FLAG_GDROM;

	char linebuffer[512];
	memset(linebuffer, 0, sizeof(linebuffer));

	if (!fgets(linebuffer,511,infile))
	{
		osd_printf_error("GDI doesn't have track count (blank file?)\n");
		return chd_file::error::INVALID_DATA;
	}

	i = 0;
	TOKENIZE

	const int numtracks = atoi(token);

	if (numtracks > int(std::size(outinfo.track))) // Discpress: 0.289 let 100 tracks through, then aborted
	{
		osd_printf_error("GDI expects too many tracks. Expected %d tracks but only up to %zu tracks allowed\n", numtracks, std::size(outinfo.track) + 1);
		return chd_file::error::INVALID_DATA;
	}

	if (numtracks <= 0)
	{
		osd_printf_error("GDI header specifies no tracks\n");
		return chd_file::error::INVALID_DATA;
	}

	while (!feof(infile))
	{
		int paramcnt = 0;

		if (!fgets(linebuffer,511,infile))
			break;

		i = 0;
		TOKENIZE

		// Ignore empty lines so they're not countered toward the total track count
		if (!token[0])
			continue;

		paramcnt++;
		const int trknum = atoi(token) - 1;

		if (trknum < 0 || trknum >= int(std::size(outinfo.track)) || trknum + 1 > numtracks)
		{
			osd_printf_error("Track %d is out of expected range of 1 to %d\n", trknum + 1, numtracks);
			return chd_file::error::INVALID_DATA;
		}

		if (outtoc.tracks[trknum].datasize != 0)
			osd_printf_warning("Track %d defined multiple times?\n", trknum + 1);
		else
			trackcnt++;

		outinfo.track[trknum].swap = false;
		outinfo.track[trknum].offset = 0;

		outtoc.tracks[trknum].datasize = 0;
		outtoc.tracks[trknum].subtype = CD_SUB_NONE;
		outtoc.tracks[trknum].subsize = 0;
		outtoc.tracks[trknum].pgsub = CD_SUB_NONE;

		TOKENIZE
		if (token[0])
			paramcnt++;
		int const phys = atoi(token);
		if (phys < 0)
		{
			osd_printf_error("Track %d has a negative start LBA %d\n", trknum + 1, phys);
			return chd_file::error::INVALID_DATA;
		}
		outtoc.tracks[trknum].physframeofs = uint32_t(phys);

		TOKENIZE
		if (token[0])
			paramcnt++;
		const int trktype = atoi(token);

		TOKENIZE
		if (token[0])
			paramcnt++;
		const int trksize = atoi(token);

		if (trktype == 4 && trksize == 2352)
		{
			outtoc.tracks[trknum].trktype = CD_TRACK_MODE1_RAW;
			outtoc.tracks[trknum].datasize = 2352;
		}
		else if (trktype == 4 && trksize == 2048)
		{
			outtoc.tracks[trknum].trktype = CD_TRACK_MODE1;
			outtoc.tracks[trknum].datasize = 2048;
		}
		else if (trktype == 0 && trksize == 2352) // Discpress: audio tracks are always 2352-byte sectors
		{
			outtoc.tracks[trknum].trktype = CD_TRACK_AUDIO;
			outtoc.tracks[trknum].datasize = 2352;
			outinfo.track[trknum].swap = true;
		}
		else
		{
			osd_printf_error("Unknown track type %d and track size %d combination encountered\n", trktype, trksize);
			return chd_file::error::INVALID_DATA;
		}

		// skip to start of next token
		int pi = i;
		while (pi < std::size(linebuffer) && isspace((uint8_t)linebuffer[pi]))
			pi++;

		if (linebuffer[pi] == '"' && strchr(linebuffer + pi + 1, '"') == nullptr)
		{
			osd_printf_error("Track %d filename does not having closing quotation mark: '%s'\n", trknum + 1, linebuffer + pi);
			return chd_file::error::INVALID_DATA;
		}

		TOKENIZE
		if (token[0])
			paramcnt++;

		outinfo.track[trknum].fname.assign(path).append(token);

		const uint64_t sz = get_file_size(outinfo.track[trknum].fname);
		if (sz == 0) // Discpress: as a cue sheet does (0.289 made the track empty and went on)
		{
			osd_printf_error("ERROR: couldn't find bin file [%s]\n", outinfo.track[trknum].fname);
			return std::errc::no_such_file_or_directory;
		}
		uint64_t const frames = sz / trksize;
		if (frames == 0 || frames > INT32_MAX)
		{
			osd_printf_error("ERROR: track %d file [%s] has an invalid length\n", trknum + 1, outinfo.track[trknum].fname);
			return chd_file::error::INVALID_DATA;
		}
		outtoc.tracks[trknum].frames = uint32_t(frames);
		outtoc.tracks[trknum].padframes = 0;

		TOKENIZE
		// offset parameter, not used
		if (token[0])
			paramcnt++;

		// check if there are any extra parameters that shouldn't be there
		while (token[0])
		{
			TOKENIZE
			if (token[0])
				paramcnt++;
		}

		if (paramcnt != 6)
		{
			osd_printf_error("GDI track entry should have 6 parameters, found %d\n", paramcnt);
			return chd_file::error::INVALID_DATA;
		}
	}

	bool missing_tracks = trackcnt != numtracks;
	for (int i = 0; i < numtracks; i++)
	{
		if (outtoc.tracks[i].datasize == 0)
		{
			osd_printf_warning("Could not find track %d\n", i + 1);
			missing_tracks = true;
		}
	}

	if (missing_tracks)
	{
		osd_printf_error("GDI is missing tracks\n");
		return chd_file::error::INVALID_DATA;
	}

	// Discpress: compute inter-track padding after all tracks are read (handles out-of-order lines and rejects overlaps)
	for (int t = 1; t < numtracks; t++)
	{
		int64_t const dif = int64_t(outtoc.tracks[t].physframeofs) - (int64_t(outtoc.tracks[t - 1].frames) + int64_t(outtoc.tracks[t - 1].physframeofs));
		if (dif < 0 || dif > INT32_MAX)
		{
			osd_printf_error("ERROR: GDI track %d overlaps track %d\n", t + 1, t);
			return chd_file::error::INVALID_DATA;
		}
		outtoc.tracks[t - 1].frames += uint32_t(dif);
		outtoc.tracks[t - 1].padframes = uint32_t(dif);
	}

	if (EXTRA_VERBOSE)
		for (int i = 0; i < numtracks; i++)
		{
			osd_printf_verbose("'%s' %d %d %d (true %d)\n", outinfo.track[i].fname, outtoc.tracks[i].frames, outtoc.tracks[i].padframes, outtoc.tracks[i].physframeofs, outtoc.tracks[i].frames - outtoc.tracks[i].padframes);
		}

	/* close the input TOC */
	infile_guard.reset();

	/* store the number of tracks found */
	outtoc.numtrks = numtracks;
	outtoc.numsessions = 1;

	return std::error_condition();
}

/*-------------------------------------------------
    parse_cue - parse a .CUE file
-------------------------------------------------*/

/**
 * @fn  std::error_condition parse_cue(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
 *
 * @brief   Chdcd parse cue.
 *
 * @param   tocfname        The tocfname.
 * @param [in,out]  outtoc  The outtoc.
 * @param [in,out]  outinfo The outinfo.
 *
 * @return  A std::error_condition.
 *
 * Redump multi-CUE for Dreamcast GDI:
 * Dreamcast discs have two images on a single disc. The first image is SINGLE-DENSITY and the second image
 * is HIGH-DENSITY. The SINGLE-DENSITY area starts 0 LBA and HIGH-DENSITY area starts 45000 LBA.
 */

std::error_condition cdrom_file::parse_cue(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
{
	int i, trknum, sessionnum, session_pregap;
	char token[512];
	std::string lastfname;
	uint32_t wavlen, wavoffs;
	std::string path = std::string(tocfname);
	const bool is_gdrom = is_gdicue(tocfname);
	enum gdi_area current_area = SINGLE_DENSITY;
	bool is_multibin = false;
	int leadin = -1;
	// Discpress: per track, whether its FILE is MOTOROLA (big-endian audio), and where the samples of its
	// .WAV file are (offset, length; 0 for other files), for .WAV files that hold several tracks
	bool curmotorola = false;
	uint32_t curwavoffs = 0, curwavlen = 0;
	std::vector<bool> motorola(MAX_TRACKS + 1);
	std::vector<std::pair<uint32_t, uint32_t> > wavdata(MAX_TRACKS + 1);
	// Discpress: for a track whose INDEX 01 is in a later FILE than its TRACK, the FILE it started in: where its
	// INDEX 00 is in it (-1: none), that file's .WAV samples and byte order, and the pregap's frames in it
	struct pregap_file { std::string fname; int32_t idx0 = -1; std::pair<uint32_t, uint32_t> wavdata; bool motorola = false; uint64_t start = 0; uint32_t frames = 0; };
	std::vector<pregap_file> pgfile(MAX_TRACKS + 1);
	// Discpress: per track, its last INDEX: number, frames and FILE
	struct index_seen { int number = -1; int frames = 0; std::string fname; };
	std::vector<index_seen> lastindex(MAX_TRACKS + 1);

	FILE *infile = fopen(path.c_str(), "rt");
	if (!infile)
	{
		return std::error_condition(errno, std::generic_category());
	}
	std::unique_ptr<FILE, int(*)(FILE *)> infile_guard(infile, &fclose);

	path = get_file_path(path);

	/* clear structures */
	memset(&outtoc, 0, sizeof(outtoc));
	outinfo.reset();

	trknum = -1;
	wavoffs = wavlen = 0;
	sessionnum = 0;
	session_pregap = 0;

	if (is_gdrom)
	{
		outtoc.flags = CD_FLAG_GDROM;
	}

	char linebuffer[512];
	memset(linebuffer, 0, sizeof(linebuffer));

	// Discpress: a line that belongs to a track, before the first TRACK, wrote before the track table
	auto const before_track = [] (const char *what)
	{
		osd_printf_error("ERROR: %s before the first TRACK\n", what);
		return std::error_condition(chd_file::error::INVALID_DATA);
	};

	while (!feof(infile))
	{
		/* get the next line */
		if (!fgets(linebuffer, 511, infile))
			break;

		i = 0;

		TOKENIZE

		if (!strcmp(token, "REM"))
		{
			/* skip to actual data of REM command */
			while (i < std::size(linebuffer) && isspace((uint8_t)linebuffer[i]))
				i++;

			if (!strncmp(linebuffer+i, "SESSION", 7))
			{
				/* IsoBuster extension */
				TOKENIZE

				/* get the session number */
				TOKENIZE

				sessionnum = strtoul(token, nullptr, 10) - 1;

				if (sessionnum >= 1) /* don't consider it a multisession CD unless there's actually more than 1 session */
					outtoc.flags |= CD_FLAG_MULTISESSION;
			}
			else if ((outtoc.flags & CD_FLAG_MULTISESSION) && !strncmp(linebuffer+i, "PREGAP", 6))
			{
				/*
				Redump extension? PREGAP associated with the session instead of the track

				DiscImageCreator - Older versions would write a bogus value here (and maybe session lead-in and lead-out).
				These should be considered bad dumps and will not be supported.
				*/
				TOKENIZE

				/* get pregap time */
				TOKENIZE
				session_pregap = msf_to_frames(token);
				if (session_pregap < 0)
				{
					osd_printf_error("ERROR: invalid REM PREGAP %s\n", token);
					return chd_file::error::INVALID_DATA;
				}
			}
			else if (!strncmp(linebuffer+i, "LEAD-OUT", 8))
			{
				/*
				IsoBuster and ImgBurn (single bin file) - Lead-out time is the start of the lead-out
				lead-out time - MSF of last track of session = size of last track

				Redump and DiscImageCreator (multiple bins) - Lead-out time is the duration of just the lead-out
				*/
				TOKENIZE

				/* get lead-out time */
				TOKENIZE
				int leadout_offset = msf_to_frames(token);
				if (trknum < 0)
					return before_track("REM LEAD-OUT");
				outinfo.track[trknum].leadout = leadout_offset;
			}
			else if (!strncmp(linebuffer+i, "LEAD-IN", 7))
			{
				/*
				IsoBuster and ImgBurn (single bin file) - Not used?
				Redump and DiscImageCreator (multiple bins) - Lead-in time is the duration of just the lead-in
				*/
				TOKENIZE

				/* get lead-in time */
				TOKENIZE
				leadin = msf_to_frames(token);
			}
			else if (is_gdrom && !strncmp(linebuffer+i, "SINGLE-DENSITY AREA", 19))
			{
				/* single-density area starts LBA = 0 */
				current_area = SINGLE_DENSITY;
			}
			else if (is_gdrom && !strncmp(linebuffer+i, "HIGH-DENSITY AREA", 17))
			{
				/* high-density area starts LBA = 45000 */
				current_area = HIGH_DENSITY;
			}
		}
		else if (!strcmp(token, "FILE"))
		{
			/* found the data file for a track */
			TOKENIZE

			/* keep the filename */
			if (!is_multibin)
			{
				std::string prevfname(std::move(lastfname));
				lastfname.assign(path).append(token);
				is_multibin = !prevfname.empty() && lastfname != prevfname;
			}
			else
			{
				lastfname.assign(path).append(token);
			}

			/* get the file type */
			TOKENIZE

			curmotorola = false;
			curwavoffs = curwavlen = 0;
			if (!strcmp(token, "BINARY"))
			{
				if (trknum + 1 < int(MAX_TRACKS))
					outinfo.track[trknum+1].swap = false;
			}
			else if (!strcmp(token, "MOTOROLA"))
			{
				if (trknum + 1 < int(MAX_TRACKS))
					outinfo.track[trknum+1].swap = true;
				curmotorola = true;
			}
			else if (!strcmp(token, "WAVE"))
			{
				wavlen = parse_wav_sample(lastfname, &wavoffs);
				if (!wavlen)
				{
					osd_printf_error("ERROR: couldn't read [%s] or not a valid .WAV\n", lastfname);
					return chd_file::error::INVALID_DATA;
				}
				curwavoffs = wavoffs;
				curwavlen = wavlen;
			}
			else
			{
				osd_printf_error("ERROR: Unhandled track type %s\n", token);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}
		}
		else if (!strcmp(token, "TRACK"))
		{
			/* get the track number */
			TOKENIZE
			int const newtrk = int(strtoul(token, nullptr, 10)) - 1;
			if (newtrk < 0 || newtrk >= int(MAX_TRACKS)) // Discpress: TRACK 00 or 100 wrote outside the track table
			{
				osd_printf_error("ERROR: track number %s is not between 1 and %d\n", token, MAX_TRACKS);
				return chd_file::error::INVALID_DATA;
			}
			if (newtrk != trknum + 1) // Discpress: tracks must be sequential from 1
			{
				osd_printf_error("ERROR: track %d is out of order\n", newtrk + 1);
				return chd_file::error::INVALID_DATA;
			}
			trknum = newtrk;

			/* next token on the line is the track type */
			TOKENIZE

			outtoc.tracks[trknum].session = sessionnum;
			outtoc.tracks[trknum].subtype = CD_SUB_NONE;
			outtoc.tracks[trknum].subsize = 0;
			outtoc.tracks[trknum].pgsub = CD_SUB_NONE;
			outtoc.tracks[trknum].pregap = 0;
			outtoc.tracks[trknum].padframes = 0;
			outtoc.tracks[trknum].datasize = 0;
			outtoc.tracks[trknum].multicuearea = is_gdrom ? current_area : 0;
			outinfo.track[trknum].offset = 0;
			std::fill(std::begin(outinfo.track[trknum].idx), std::end(outinfo.track[trknum].idx), -1);

			outinfo.track[trknum].leadout = -1;
			outinfo.track[trknum].leadin = leadin; /* use previously saved lead-in value */
			leadin = -1;

			if (session_pregap != 0)
			{
				/*
				associated the pregap from the session transition with the lead-in to simplify things for now.
				setting it as the proper pregap for the track causes logframeofs of the last dummy entry in the TOC
				to become 2s later than it should. this might be an issue with how pgdatasize = 0 pregaps are handled.
				*/
				if (outinfo.track[trknum].leadin == -1)
					outinfo.track[trknum].leadin = session_pregap;
				else
					outinfo.track[trknum].leadin += session_pregap;
				session_pregap = 0;
			}

			if (wavlen != 0)
			{
				outtoc.tracks[trknum].frames = wavlen/2352;
				outinfo.track[trknum].offset = wavoffs;
				wavoffs = wavlen = 0;
			}
			motorola[trknum] = curmotorola;
			wavdata[trknum] = std::make_pair(curwavoffs, curwavlen);
			pgfile[trknum] = pregap_file();
			lastindex[trknum] = index_seen();

			outinfo.track[trknum].fname.assign(lastfname); /* default filename to the last one */

			if (EXTRA_VERBOSE)
			{
				if (is_gdrom)
				{
					osd_printf_verbose("trk %d: fname %s offset %d area %d\n", trknum, outinfo.track[trknum].fname, outinfo.track[trknum].offset, outtoc.tracks[trknum].multicuearea);
				}
				else
				{
					osd_printf_verbose("trk %d: fname %s offset %d\n", trknum, outinfo.track[trknum].fname, outinfo.track[trknum].offset);
				}
			}

			convert_type_string_to_track_info(token, &outtoc.tracks[trknum]);
			if (outtoc.tracks[trknum].datasize == 0)
			{
				osd_printf_error("ERROR: Unknown track type [%s].  Contact MAMEDEV.\n", token);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}

			/* next (optional) token on the line is the subcode type */
			TOKENIZE

			convert_subtype_string_to_track_info(token, &outtoc.tracks[trknum]);
		}
		else if (!strcmp(token, "INDEX"))
		{
			int idx, frames;

			/* get index number */
			TOKENIZE
			idx = strtoul(token, nullptr, 10);

			/* get index */
			TOKENIZE
			frames = msf_to_frames(token);

			if (idx < 0 || idx > MAX_INDEX)
			{
				osd_printf_error("ERROR: encountered invalid index %d\n", idx);
				return chd_file::error::INVALID_DATA;
			}
			if (trknum < 0)
				return before_track("INDEX");

			// Discpress: a track's INDEX points in order, and not back in the same file (0.289 made a negative
			// pregap or length of them)
			index_seen &seen = lastindex[trknum];
			if (idx <= seen.number || (frames < seen.frames && lastfname == seen.fname) || frames < 0)
			{
				osd_printf_error("ERROR: track %d's INDEX %02d is out of order\n", trknum + 1, idx);
				return chd_file::error::INVALID_DATA;
			}
			seen = index_seen { idx, frames, lastfname };

			// Discpress: INDEX 01 in a later FILE than the track's TRACK: the track is in that file, and its
			// pregap starts at its INDEX 00 in the previous one (EAC's "gaps appended to the previous track").
			// 0.289 read the track from the previous file at the new file's INDEX points.
			if (idx == 0)
			{
				pgfile[trknum].fname.assign(lastfname);
				pgfile[trknum].wavdata = std::make_pair(curwavoffs, curwavlen);
				pgfile[trknum].motorola = curmotorola;
			}
			if (idx == 1 && outinfo.track[trknum].fname != lastfname)
			{
				if (outinfo.track[trknum].idx[0] != -1 && pgfile[trknum].fname != lastfname)
				{
					if (is_gdrom || outtoc.tracks[trknum].pregap != 0)
					{
						osd_printf_error("ERROR: track %d's INDEX 00 and INDEX 01 are in different FILEs, which isn't supported %s\n", trknum + 1, is_gdrom ? "for a GD-ROM" : "with PREGAP");
						return chd_file::error::UNSUPPORTED_FORMAT;
					}
					pgfile[trknum].idx0 = outinfo.track[trknum].idx[0];
					// the rest of the pregap is at the start of the new file
					outinfo.track[trknum].idx[0] = 0;
				}
				outinfo.track[trknum].fname.assign(lastfname);
				motorola[trknum] = curmotorola;
				wavdata[trknum] = std::make_pair(curwavoffs, curwavlen);
				if (wavlen != 0)
				{
					// the new file's samples, as TRACK takes them after a WAVE file
					outtoc.tracks[trknum].frames = wavlen/2352;
					outinfo.track[trknum].offset = wavoffs;
					wavoffs = wavlen = 0;
				}
			}

			outinfo.track[trknum].idx[idx] = frames;

			if (idx == 1)
			{
				if (outtoc.tracks[trknum].pregap == 0 && outinfo.track[trknum].idx[0] != -1)
				{
					outtoc.tracks[trknum].pregap = frames - outinfo.track[trknum].idx[0];
					outtoc.tracks[trknum].pgtype = outtoc.tracks[trknum].trktype;
					outtoc.tracks[trknum].pgdatasize = outtoc.tracks[trknum].datasize;
				}
				else if (outinfo.track[trknum].idx[0] == -1) /* pregap sectors not in file, but we're always using idx 0 for track length calc now */
				{
					outinfo.track[trknum].idx[0] = frames;
				}
			}
		}
		else if (!strcmp(token, "PREGAP"))
		{
			int frames;

			/* get index */
			TOKENIZE
			frames = msf_to_frames(token);
			if (trknum < 0)
				return before_track("PREGAP");
			if (frames < 0)
			{
				osd_printf_error("ERROR: track %d has an invalid PREGAP %s\n", trknum + 1, token);
				return chd_file::error::INVALID_DATA;
			}
			if (pgfile[trknum].idx0 != -1)
			{
				osd_printf_error("ERROR: track %d's INDEX 00 and INDEX 01 are in different FILEs, which isn't supported with PREGAP\n", trknum + 1);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}

			outtoc.tracks[trknum].pregap = frames;
		}
		else if (!strcmp(token, "POSTGAP"))
		{
			int frames;

			/* get index */
			TOKENIZE
			frames = msf_to_frames(token);
			if (trknum < 0)
				return before_track("POSTGAP");
			if (frames < 0)
			{
				osd_printf_error("ERROR: track %d has an invalid POSTGAP %s\n", trknum + 1, token);
				return chd_file::error::INVALID_DATA;
			}

			outtoc.tracks[trknum].postgap = frames;
		}
		else if (!strcmp(token, "FLAGS"))
		{
			if (trknum < 0)
				return before_track("FLAGS");
			outtoc.tracks[trknum].control_flags = 0;

			/* keep looping over remaining tokens in FLAGS line until there's no more to read */
			while (i < std::size(linebuffer))
			{
				int last_idx = i;

				TOKENIZE

				if (i == last_idx)
					break;

				if (!strcmp(token, "DCP"))
					outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_DIGITAL_COPY_PERMITTED;
				else if (!strcmp(token, "4CH"))
					outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_4CH;
				else if (!strcmp(token, "PRE"))
					outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_PREEMPHASIS;
			}
		}
	}

	/* close the input CUE */
	infile_guard.reset();

	/* store the number of tracks found */
	outtoc.numtrks = trknum + 1;
	outtoc.numsessions = sessionnum + 1;
	if (outtoc.numtrks <= 0)
	{
		osd_printf_error("ERROR: cue sheet has no tracks\n");
		return chd_file::error::INVALID_DATA;
	}

	/* now go over the files again and set the lengths */
	for (trknum = 0; trknum < outtoc.numtrks; trknum++)
	{
		uint64_t tlen = 0;

		if (outinfo.track[trknum].idx[1] == -1)
		{
			/* index 1 should always be set */
			osd_printf_error("ERROR: track %d is missing INDEX 01 marker\n", trknum+1);
			return chd_file::error::INVALID_DATA;
		}

		/* this is true for cue/bin and cue/iso, and we need it for cue/wav since .WAV is little-endian */
		/* Discpress: but not for MOTOROLA files, whose audio is big-endian already (0.289 swapped it) */
		if (outtoc.tracks[trknum].trktype == CD_TRACK_AUDIO)
		{
			outinfo.track[trknum].swap = !motorola[trknum];
		}
		else
		{
			/* Discpress: and never data, which isn't samples (0.289 swapped a data track that opens a MOTOROLA file) */
			outinfo.track[trknum].swap = false;
		}

		const bool sameasprev = trknum > 0 && outinfo.track[trknum].fname.compare(outinfo.track[trknum-1].fname) == 0;
		const bool sameasnext = trknum + 1 < outtoc.numtrks && outinfo.track[trknum].fname.compare(outinfo.track[trknum+1].fname) == 0;

		// Discpress: the next track in the same file starts after this one (0.289 made a negative length of it)
		if (sameasnext && outinfo.track[trknum+1].idx[1] != -1 && outinfo.track[trknum+1].idx[0] <= outinfo.track[trknum].idx[0])
		{
			osd_printf_error("ERROR: track %d starts where track %d does, or before\n", trknum + 2, trknum + 1);
			return chd_file::error::INVALID_DATA;
		}

		/* Discpress: a .WAV file with several tracks is split at their INDEX points, like a .bin (0.289 gave
		   the first track all of its samples and read the others from past its end) */
		if (wavdata[trknum].second != 0 && (sameasprev || sameasnext))
		{
			const uint32_t framesize = outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize;
			uint64_t off;
			if (sameasprev)
				off = uint64_t(outinfo.track[trknum-1].offset) + uint64_t(outtoc.tracks[trknum-1].frames) * (outtoc.tracks[trknum-1].datasize + outtoc.tracks[trknum-1].subsize);
			else
				off = uint64_t(wavdata[trknum].first) + uint64_t(outinfo.track[trknum].idx[0]) * framesize;
			uint64_t const wavend = uint64_t(wavdata[trknum].first) + wavdata[trknum].second;
			if (off > UINT32_MAX || off > wavend)
			{
				osd_printf_error("ERROR: track %d starts past the end of its file\n", trknum + 1);
				return chd_file::error::INVALID_DATA;
			}
			outinfo.track[trknum].offset = uint32_t(off);
			if (sameasnext)
				outtoc.tracks[trknum].frames = outinfo.track[trknum+1].idx[0] - outinfo.track[trknum].idx[0];
			else
				outtoc.tracks[trknum].frames = uint32_t((wavend - off) / framesize);
			continue;
		}

		/* don't do this for .WAV tracks, we already have their length and offset filled out */
		if (outinfo.track[trknum].offset != 0)
			continue;

		if (sameasprev && !sameasnext)
		{
			/* if the last track's filename is the same as the previous track */
			/* Discpress: or the last track in a file that another file follows (0.289 gave it the whole file) */
			tlen = get_file_size(outinfo.track[trknum].fname);
			if (tlen == 0)
			{
				osd_printf_error("ERROR: couldn't find bin file [%s]\n", outinfo.track[trknum].fname);
				return std::errc::no_such_file_or_directory;
			}

			uint64_t const off = uint64_t(outinfo.track[trknum-1].offset) + uint64_t(outtoc.tracks[trknum-1].frames) * (outtoc.tracks[trknum-1].datasize + outtoc.tracks[trknum-1].subsize);
			if (off > UINT32_MAX || off > tlen)
			{
				osd_printf_error("ERROR: track %d starts past the end of [%s]\n", trknum + 1, outinfo.track[trknum].fname);
				return chd_file::error::INVALID_DATA;
			}
			outinfo.track[trknum].offset = uint32_t(off);
			outtoc.tracks[trknum].frames = uint32_t((tlen - off) / (outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize));
		}
		else if (trknum+1 < outtoc.numtrks && outinfo.track[trknum].fname.compare(outinfo.track[trknum+1].fname) == 0)
		{
			/* if the current filename is the same as the next track */
			outtoc.tracks[trknum].frames = outinfo.track[trknum+1].idx[0] - outinfo.track[trknum].idx[0];

			if (outtoc.tracks[trknum].frames == 0)
			{
				osd_printf_error("ERROR: unable to determine size of track %d, missing INDEX 01 markers?\n", trknum+1);
				return chd_file::error::INVALID_DATA;
			}

			if (sameasprev)
			{
				uint64_t const off = uint64_t(outinfo.track[trknum-1].offset) + uint64_t(outtoc.tracks[trknum-1].frames) * (outtoc.tracks[trknum-1].datasize + outtoc.tracks[trknum-1].subsize);
				if (off > UINT32_MAX)
				{
					osd_printf_error("ERROR: track %d offset is too large\n", trknum + 1);
					return chd_file::error::INVALID_DATA;
				}
				outinfo.track[trknum].offset = uint32_t(off);
			}
			else if (trknum > 0)
			{
				/* Discpress: the first of several tracks in a file that follows another file starts at its own
				   INDEX point in it (0.289 went on from the previous file's offsets) */
				uint64_t const off = uint64_t(outinfo.track[trknum].idx[0]) * (outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize);
				if (off > UINT32_MAX)
				{
					osd_printf_error("ERROR: track %d offset is too large\n", trknum + 1);
					return chd_file::error::INVALID_DATA;
				}
				outinfo.track[trknum].offset = uint32_t(off);
			}
		}
		else if (outtoc.tracks[trknum].frames == 0)
		{
			/* if the filenames between tracks are different */
			tlen = get_file_size(outinfo.track[trknum].fname);
			if (tlen == 0)
			{
				osd_printf_error("ERROR: couldn't find bin file [%s]\n", outinfo.track[trknum].fname);
				return std::errc::no_such_file_or_directory;
			}

			outtoc.tracks[trknum].frames = tlen / (outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize);
			outinfo.track[trknum].offset = 0;
		}

		if (outtoc.flags & CD_FLAG_MULTISESSION)
		{
			if (is_multibin)
			{
				if (outinfo.track[trknum].leadout == -1 && trknum + 1 < outtoc.numtrks && outtoc.tracks[trknum].session != outtoc.tracks[trknum+1].session)
				{
					/* add a standard lead-out to the last track before changing sessions */
					outinfo.track[trknum].leadout = outtoc.tracks[trknum].session == 0 ? 6750 : 2250; /* first session lead-out (1m30s0f) is longer than the rest (0m30s0f) */
				}

				if (outinfo.track[trknum].leadin == -1 && trknum > 0 && outtoc.tracks[trknum].session != outtoc.tracks[trknum-1].session)
				{
					/* add a standard lead-in to the first track of a new session */
					outinfo.track[trknum].leadin = 4500; /* lead-in (1m0s0f) */
				}
			}
			else
			{
				if (outinfo.track[trknum].leadout != -1)
				{
					/*
					if a lead-out time is specified in a multisession CD then the size of the previous track needs to be trimmed
					to use the lead-out time instead of the idx 0 of the next track
					*/
					const int endframes = outinfo.track[trknum].leadout - outinfo.track[trknum].idx[0];
					if (outtoc.tracks[trknum].frames >= endframes)
					{
						outtoc.tracks[trknum].frames = endframes; /* trim track length */

						if (trknum + 1 < outtoc.numtrks)
						{
							/* lead-out value becomes just the duration between the lead-out to the pre-gap of the next track */
							outinfo.track[trknum].leadout = outinfo.track[trknum+1].idx[0] - outinfo.track[trknum].leadout;
						}
					}
				}

				if (trknum > 0 && outinfo.track[trknum-1].leadout != -1)
				{
					/*
					ImgBurn bin/cue have dummy data to pad between the lead-out and the start of the next track.
					DiscImageCreator img/cue does not have any data between the lead-out and the start of the next track.

					Detecting by extension is an awful way to handle this but there's no other way to determine what format
					the data will be in since we don't know the exact length of the last track just from the cue.
					*/
					if (!core_filename_ends_with(outinfo.track[trknum-1].fname, ".img"))
					{
						outtoc.tracks[trknum-1].padframes += outinfo.track[trknum-1].leadout;
						outtoc.tracks[trknum].frames -= outinfo.track[trknum-1].leadout;
						outinfo.track[trknum].offset += outinfo.track[trknum-1].leadout * (outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize);
					}
				}
			}
		}
	}

	/* Discpress: a track whose INDEX 00 is in the FILE before its INDEX 01's: its pregap runs from there to the end
	   of that file, which the track before it no longer takes; the track is then read in two pieces, as one file of
	   both would give it */
	for (trknum = 0; trknum < outtoc.numtrks; trknum++)
	{
		pregap_file &pg = pgfile[trknum];
		if (pg.idx0 == -1)
			continue;
		const uint32_t framesize = outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize;
		const bool shares_prev = trknum > 0 && outinfo.track[trknum-1].fname == pg.fname;
		uint64_t end;
		if (pg.wavdata.second != 0)
		{
			end = uint64_t(pg.wavdata.first) + pg.wavdata.second;
		}
		else
		{
			end = get_file_size(pg.fname);
			if (end == 0)
			{
				osd_printf_error("ERROR: couldn't find bin file [%s]\n", pg.fname);
				return std::errc::no_such_file_or_directory;
			}
		}
		if (shares_prev)
		{
			// Discpress: compute pg.start using the previous track's sector size (handles MODE1/2048 -> AUDIO/2352 EAC splits)
			track_info &prev = outtoc.tracks[trknum-1];
			const uint32_t prevsize = prev.datasize + prev.subsize;
			if (pg.idx0 < outinfo.track[trknum-1].idx[0])
			{
				osd_printf_error("ERROR: track %d's INDEX 00 is before track %d\n", trknum+1, trknum);
				return chd_file::error::INVALID_DATA;
			}
			pg.start = uint64_t(outinfo.track[trknum-1].offset) + uint64_t(pg.idx0 - outinfo.track[trknum-1].idx[0]) * prevsize;
			if (pg.start > end)
			{
				osd_printf_error("ERROR: track %d's INDEX 00 is past the end of [%s]\n", trknum+1, pg.fname);
				return chd_file::error::INVALID_DATA;
			}
			prev.frames = uint32_t(pg.idx0 - outinfo.track[trknum-1].idx[0]);
		}
		else
		{
			pg.start = (pg.wavdata.second != 0 ? uint64_t(pg.wavdata.first) : 0) + uint64_t(pg.idx0) * framesize;
		}
		pg.frames = end > pg.start ? uint32_t((end - pg.start) / framesize) : 0;
	}
	for (trknum = 0; trknum < outtoc.numtrks; trknum++)
	{
		const pregap_file &pg = pgfile[trknum];
		if (pg.idx0 == -1)
			continue;
		track_info &track = outtoc.tracks[trknum];
		if (track.trktype == CD_TRACK_AUDIO && pg.motorola != motorola[trknum])
		{
			osd_printf_error("ERROR: track %d is in a MOTOROLA file and another that isn't\n", trknum+1);
			return chd_file::error::UNSUPPORTED_FORMAT;
		}
		if (pg.frames == 0)
			continue;
		outinfo.track[trknum].pieces.push_back(track_input_piece { pg.fname, pg.start, pg.frames });
		outinfo.track[trknum].pieces.push_back(track_input_piece { outinfo.track[trknum].fname, outinfo.track[trknum].offset, track.frames });
		track.frames += pg.frames;
		track.pregap += pg.frames;
		track.pgtype = track.trktype;
		track.pgdatasize = track.datasize;
	}

	// Discpress: every track has frames from its INDEX 01 on (0.289 made tracks of none, or of a negative number, and
	// TOCs of them that don't read back)
	for (trknum = 0; trknum < outtoc.numtrks; trknum++)
	{
		const track_info &track = outtoc.tracks[trknum];
		if (int32_t(track.frames) <= 0 || (track.pgdatasize != 0 && track.frames <= track.pregap))
		{
			osd_printf_error("ERROR: track %d has no data from its INDEX 01 on\n", trknum + 1);
			return chd_file::error::INVALID_DATA;
		}
	}

	if (is_gdrom)
	{
		/*
		* Strip pregaps from Redump tracks and adjust the LBA offset to match TOSEC layout
		*/
		for (trknum = 1; trknum < outtoc.numtrks; trknum++)
		{
			uint32_t this_pregap = outtoc.tracks[trknum].pregap;
			uint32_t this_offset = this_pregap * (outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize);

			// Discpress: a PREGAP is in no file: it pads the previous track with zeros, as a GDI's gap before a track
			// does (and as extractcd writes that gap). 0.289 took it from the start of the track's file, which then
			// lacked that many frames at its end: a read error, or the track's data moved by the pregap.
			if (this_pregap != 0 && outtoc.tracks[trknum].pgdatasize == 0)
			{
				outtoc.tracks[trknum-1].frames += this_pregap;
				outtoc.tracks[trknum-1].padframes += this_pregap;
				outtoc.tracks[trknum].pregap = 0;
				outtoc.tracks[trknum].pgtype = 0;
				continue;
			}

			outtoc.tracks[trknum-1].frames += this_pregap;
			outtoc.tracks[trknum-1].splitframes += this_pregap;

			outinfo.track[trknum].offset += this_offset;
			outtoc.tracks[trknum].frames -= this_pregap;
			outinfo.track[trknum].idx[1] -= this_pregap;

			outtoc.tracks[trknum].pregap = 0;
			outtoc.tracks[trknum].pgtype = 0;
		}

		/*
		* TOC now matches TOSEC layout, set LBA for every track with HIGH-DENSITY area @ LBA 45000
		*/
		for (trknum = 1; trknum < outtoc.numtrks; trknum++)
		{
			if (outtoc.tracks[trknum].multicuearea == HIGH_DENSITY && outtoc.tracks[trknum-1].multicuearea == SINGLE_DENSITY)
			{
				outtoc.tracks[trknum].physframeofs = 45000;
				int64_t const dif = int64_t(outtoc.tracks[trknum].physframeofs) - (int64_t(outtoc.tracks[trknum-1].frames) + int64_t(outtoc.tracks[trknum-1].physframeofs));
				if (dif < 0)
				{
					osd_printf_error("ERROR: GD-ROM single-density area extends past LBA 45000\n");
					return chd_file::error::INVALID_DATA;
				}
				outtoc.tracks[trknum-1].frames += uint32_t(dif);
				outtoc.tracks[trknum-1].padframes += uint32_t(dif); // Discpress: after a PREGAP's padding (0.289: =, and had none)
			}
			else
			{
				outtoc.tracks[trknum].physframeofs = outtoc.tracks[trknum-1].physframeofs + outtoc.tracks[trknum-1].frames;
			}
		}
	}

	if (EXTRA_VERBOSE)
	{
		for (trknum = 0; trknum < outtoc.numtrks; trknum++)
		{
			osd_printf_verbose("session %d trk %d: %d frames @ offset %d, pad=%d, split=%d, area=%d, phys=%d, pregap=%d, pgtype=%d, pgdatasize=%d, idx0=%d, idx1=%d, dataframes=%d\n",
					outtoc.tracks[trknum].session + 1,
					trknum + 1,
					outtoc.tracks[trknum].frames,
					outinfo.track[trknum].offset,
					outtoc.tracks[trknum].padframes,
					outtoc.tracks[trknum].splitframes,
					outtoc.tracks[trknum].multicuearea,
					outtoc.tracks[trknum].physframeofs,
					outtoc.tracks[trknum].pregap,
					outtoc.tracks[trknum].pgtype,
					outtoc.tracks[trknum].pgdatasize,
					outinfo.track[trknum].idx[0],
					outinfo.track[trknum].idx[1],
					outtoc.tracks[trknum].frames - outtoc.tracks[trknum].padframes);
		}
	}

	return std::error_condition();
}

/*---------------------------------------------------------------------------------------
    is_gdicue - determine if CUE contains Redump multi-CUE format for Dreamcast GDI
----------------------------------------------------------------------------------------*/

/**
 * Dreamcast GDI has two images on one disc, SINGLE-DENSITY and HIGH-DENSITY.
 *
 * Redump stores both images in a single .cue with a REM comment separating the images.
 * This multi-cue format replaces the old flawed .gdi format.
 *
 *    http://forum.redump.org/topic/19969/done-sega-dreamcast-multicue-gdi/
 *
 * This function looks for strings "REM SINGLE-DENSITY AREA" & "REM HIGH-DENSITY AREA"
 * indicating the Redump multi-cue format and therefore a Dreamcast GDI disc.
 */

bool cdrom_file::is_gdicue(std::string_view tocfname)
{
	char token[512];
	bool has_rem_singledensity = false;
	bool has_rem_highdensity = false;
	std::string path = std::string(tocfname);

	FILE *infile = fopen(path.c_str(), "rt");
	if (!infile)
	{
		return false;
	}

	path = get_file_path(path);

	char linebuffer[512];
	memset(linebuffer, 0, sizeof(linebuffer));

	while (!feof(infile))
	{
		if (!fgets(linebuffer, 511, infile))
			break;

		int i = 0;

		TOKENIZE

		if (!strcmp(token, "REM"))
		{
			/* skip to actual data of REM command */
			while (i < std::size(linebuffer) && isspace((uint8_t)linebuffer[i]))
				i++;

			if (!strncmp(linebuffer+i, "SINGLE-DENSITY AREA", 19))
				has_rem_singledensity = true;
			else if (!strncmp(linebuffer+i, "HIGH-DENSITY AREA", 17))
				has_rem_highdensity = true;
		}
	}

	fclose(infile);

	return has_rem_singledensity && has_rem_highdensity;
}

/*-------------------------------------------------
    parse_toc - parse a CDRDAO format TOC file
-------------------------------------------------*/

/**
 * @fn  std::error_condition parse_toc(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
 *
 * @brief   Chdcd parse TOC.
 *
 * @param   tocfname        The tocfname.
 * @param [in,out]  outtoc  The outtoc.
 * @param [in,out]  outinfo The outinfo.
 *
 * @return  A std::error_condition.
 */

std::error_condition cdrom_file::parse_toc(std::string_view tocfname, toc &outtoc, track_input_info &outinfo)
{
	char token[512];

	auto pos = tocfname.rfind('.');
	std::string tocfext = pos == std::string_view::npos ? std::string() : strmakelower(tocfname.substr(pos + 1));

	if (tocfext == "gdi")
	{
		return parse_gdi(tocfname, outtoc, outinfo);
	}

	if (tocfext == "cue")
	{
		return parse_cue(tocfname, outtoc, outinfo);
	}

	if (tocfext == "nrg")
	{
		return parse_nero(tocfname, outtoc, outinfo);
	}

	if (tocfext == "iso" || tocfext == "cdr" || tocfext == "toast")
	{
		return parse_iso(tocfname, outtoc, outinfo);
	}

	std::string path = std::string(tocfname);

	FILE *infile = fopen(path.c_str(), "rt");
	if (!infile)
	{
		return std::error_condition(errno, std::generic_category());
	}

	path = get_file_path(path);

	/* clear structures */
	memset(&outtoc, 0, sizeof(outtoc));
	outinfo.reset();

	int trknum = -1;

	char linebuffer[512];
	memset(linebuffer, 0, sizeof(linebuffer));

	// Discpress: a line that belongs to a track, before the first TRACK, wrote before the track table
	auto const before_track = [&infile] (const char *what)
	{
		fclose(infile);
		osd_printf_error("ERROR: %s before the first TRACK\n", what);
		return std::error_condition(chd_file::error::INVALID_DATA);
	};

	// Discpress: what each track holds, in order, as cdrdao reads it: runs of a file's bytes (FILE, AUDIOFILE,
	// DATAFILE) and of zeros that no file holds (ZERO, SILENCE, PREGAP), and where START puts INDEX 01. After
	// the last line they become the track's frames, pregap and pieces. 0.289 kept only the last file statement
	// of a track, ignored ZERO, SILENCE and PREGAP, and made START a pregap that isn't in the file.
	// (tail: when not 0, the statement ends this many bytes into its last frame, which zeros fill)
	struct toc_run { std::string fname; uint64_t offset; uint32_t frames; bool swap; uint32_t tail = 0; };
	constexpr uint64_t max_frames = 0x7fffffff / FRAME_SIZE; // 2 GB
	std::vector<std::vector<toc_run> > runs(MAX_TRACKS);
	std::vector<int> startpos(MAX_TRACKS, -1);
	auto const track_length = [&runs] (int trk)
	{
		uint64_t frames = 0;
		for (const toc_run &run : runs[trk])
			frames += run.frames;
		return frames;
	};
	auto const fail = [&infile] (std::error_condition err)
	{
		if (infile)
			fclose(infile);
		return err;
	};
	// a time (MM:SS:FF, frames of framesize bytes) or a number (of unit bytes) in bytes, false past 2^40 bytes, far
	// more than a CD holds (so the arithmetic after it can't wrap, as it could in the engine before)
	auto const toc_bytes = [] (const char *token, uint32_t framesize, uint32_t unit, uint64_t &bytes)
	{
		constexpr uint64_t limit = uint64_t(1) << 40;
		if (strchr(token, ':'))
		{
			int const frames = msf_to_frames(token);
			bytes = uint64_t(std::max(frames, 0)) * framesize;
		}
		else
		{
			errno = 0;
			uint64_t const n = strtoull(token, nullptr, 10);
			if (errno == ERANGE || n > limit)
				return false;
			bytes = n * unit;
		}
		return bytes <= limit;
	};
	auto const too_large = [&fail, &trknum] (const char *token)
	{
		osd_printf_error("ERROR: track %d has a length or offset that is too large (%s)\n", trknum + 1, token);
		return fail(chd_file::error::INVALID_DATA);
	};
	auto const sample_subcode = [&fail, &trknum] (const char *what)
	{
		osd_printf_error("ERROR: track %d has sub-channel data, which a %s of samples can't have\n", trknum + 1, what);
		return fail(chd_file::error::UNSUPPORTED_FORMAT);
	};

	while (!feof(infile))
	{
		/* get the next line */
		if (!fgets(linebuffer, 511, infile))
			break;

		int i = 0;

		TOKENIZE

		/*
		Samples: https://github.com/cdrdao/cdrdao/tree/master/testtocs

		Unimplemented:
		CD_TEXT
		SILENCE
		ZERO
		FIFO
		PREGAP
		CATALOG
		ISRC
		*/
		if (!strcmp(token, "NO"))
		{
			if (trknum < 0)
				return before_track("NO");
			TOKENIZE
			if (!strcmp(token, "COPY"))
				outtoc.tracks[trknum].control_flags &= ~CD_FLAG_CONTROL_DIGITAL_COPY_PERMITTED;
			else if (!strcmp(token, "PRE_EMPHASIS"))
				outtoc.tracks[trknum].control_flags &= ~CD_FLAG_CONTROL_PREEMPHASIS;
		}
		else if (!strcmp(token, "COPY"))
		{
			if (trknum < 0)
				return before_track("COPY");
			outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_DIGITAL_COPY_PERMITTED;
		}
		else if (!strcmp(token, "PRE_EMPHASIS"))
		{
			if (trknum < 0)
				return before_track("PRE_EMPHASIS");
			outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_PREEMPHASIS;
		}
		else if (!strcmp(token, "TWO_CHANNEL_AUDIO"))
		{
			if (trknum < 0)
				return before_track("TWO_CHANNEL_AUDIO");
			outtoc.tracks[trknum].control_flags &= ~CD_FLAG_CONTROL_4CH;
		}
		else if (!strcmp(token, "FOUR_CHANNEL_AUDIO"))
		{
			if (trknum < 0)
				return before_track("FOUR_CHANNEL_AUDIO");
			outtoc.tracks[trknum].control_flags |= CD_FLAG_CONTROL_4CH;
		}
		else if ((!strcmp(token, "DATAFILE")) || (!strcmp(token, "AUDIOFILE")) || (!strcmp(token, "FILE")))
		{
			if (trknum < 0)
				return before_track(token);

			// Discpress: as cdrdao reads them, DATAFILE "file" [#offset] [length] and AUDIOFILE (or FILE) "file"
			// [SWAP] [#offset] start [length], where a time is MM:SS:FF or a number of bytes (DATAFILE) or
			// samples (AUDIOFILE), and without a length the rest of the file is the track's. Also, as 0.289
			// read it, DATAFILE "file" [#offset] start length. 0.289 read a lone time after track 1 as an
			// offset (DATAFILE) or as a length (AUDIOFILE on track 1), a number as frames, and gave a
			// statement without a length no data.
			const bool datafile = !strcmp(token, "DATAFILE");
			const uint32_t framesize = outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize;
			toc_run run { std::string(), 0, 0, false };
			// Discpress: as cdrdao, samples are for audio without sub-channel data (0.289 read them as bytes of
			// frames that have it)
			if (!datafile && outtoc.tracks[trknum].subsize != 0)
				return sample_subcode(token);

			/* found the data file for a track */
			TOKENIZE

			/* keep the filename */
			run.fname.assign(path).append(token);

			// Discpress: as cdrdao, an audio file whose name ends in .wav is a WAVE file, whose samples are
			// little-endian (0.289 read the header as audio, and the samples unswapped)
			const bool wave = !datafile && run.fname.size() >= 4 && core_stricmp(std::string_view(run.fname).substr(run.fname.size() - 4), ".wav") == 0;
			if (wave)
				run.swap = true;

			TOKENIZE
			if (!strcmp(token, "SWAP"))
			{
				run.swap = !run.swap; // Discpress: the other byte order than the file's own (so big-endian in a WAVE file)
				TOKENIZE
			}

			if (token[0] == '#')
			{
				/* it's a decimal byte offset, not an MSF time */
				if (!isdigit((uint8_t)token[1]) || strchr(&token[1], ':') || !toc_bytes(&token[1], 0, 1, run.offset)) // Discpress: within bounds
					return too_large(&token[1]);
				TOKENIZE
			}

			// Discpress: where the file's data ends. As cdrdao, a WAVE file's header is at the offset (the file's
			// start without one), and start and length count from its samples, which end with its data chunk or
			// with the file, whichever comes first.
			uint64_t const filesize = get_file_size(run.fname);
			if (filesize == 0)
			{
				osd_printf_error("ERROR: couldn't find bin file [%s]\n", run.fname);
				return fail(std::errc::no_such_file_or_directory);
			}
			uint64_t fileend = filesize;
			if (wave)
			{
				uint32_t wavoffs = 0;
				uint32_t const wavlen = (run.offset < filesize) ? parse_wav_sample(run.fname, &wavoffs, run.offset) : 0;
				if (!wavlen)
				{
					osd_printf_error("ERROR: couldn't read [%s] or not a valid .WAV\n", run.fname);
					return fail(chd_file::error::INVALID_DATA);
				}
				run.offset = wavoffs;
				fileend = std::min<uint64_t>(filesize, uint64_t(wavoffs) + wavlen);
			}

			uint64_t times[2];
			int ntimes = 0;
			while (ntimes < 2 && isdigit((uint8_t)token[0]))
			{
				if (!toc_bytes(token, framesize, datafile ? 1 : 4, times[ntimes++]))
					return too_large(token);
				TOKENIZE
			}

			uint64_t length;
			if (datafile ? (ntimes == 2) : (ntimes >= 1))
				run.offset += times[0];
			// Discpress: as cdrdao, a length of 0 is the rest of the file, as no length is (TocParser.g: a statement
			// of length 0 gets TrackData::determineLength)
			if ((ntimes == 2 || (datafile && ntimes == 1)) && times[ntimes - 1] != 0)
			{
				length = times[ntimes - 1];
			}
			else
			{
				length = (fileend > run.offset) ? fileend - run.offset : 0;
				if (!datafile)
					length &= ~uint64_t(3); // as cdrdao, whole samples
			}
			// Discpress: as cdrdao, data past the end of the file is an error (here, rather than a read error later)
			if (run.offset > fileend || length > fileend - run.offset)
			{
				osd_printf_error("ERROR: track %d asks for %llu bytes of [%s] from byte %llu, but only %llu are there\n", trknum + 1,
						(unsigned long long)length, run.fname, (unsigned long long)run.offset,
						(unsigned long long)((run.offset < fileend) ? fileend - run.offset : 0));
				return fail(chd_file::error::INVALID_DATA);
			}
			// Discpress: as cdrdao, a last sector that the data only partly fills is padded with zeros (0.289 dropped it)
			run.tail = uint32_t(length % framesize);
			uint64_t const run_frames = length / framesize + (run.tail ? 1 : 0);
			if (run_frames > max_frames || track_length(trknum) + run_frames > max_frames)
			{
				osd_printf_error("ERROR: track %d is too long\n", trknum + 1);
				return fail(chd_file::error::INVALID_DATA);
			}
			run.frames = uint32_t(run_frames);
			runs[trknum].push_back(std::move(run));
		}
		else if (!strcmp(token, "ZERO") || !strcmp(token, "SILENCE") || !strcmp(token, "PREGAP"))
		{
			// Discpress: ZERO [mode] [sub-channel mode] length, SILENCE length: zeros that no file holds;
			// PREGAP length: as much silence, then START (0.289 ignored the three)
			if (trknum < 0)
				return before_track(token);
			const bool pregap = !strcmp(token, "PREGAP"), silence = !strcmp(token, "SILENCE");
			const uint32_t framesize = outtoc.tracks[trknum].datasize + outtoc.tracks[trknum].subsize;
			if (silence && outtoc.tracks[trknum].subsize != 0)
				return sample_subcode(token);
			// ZERO [mode] [sub-channel mode]: cdrdao makes sectors of that mode, sized by it; a CHD's track has one
			// mode, so it must be the track's (0.289 ignored ZERO; the engine before sized it by the track's)
			const bool zero = !pregap && !silence;
			bool modeword = false, subword = false;
			TOKENIZE
			while (token[0] && !isdigit((uint8_t)token[0]))
			{
				const track_info &track = outtoc.tracks[trknum];
				track_info named = track;
				named.datasize = 0;
				named.subtype = CD_SUB_NONE;
				bool same = false;
				if (zero && !modeword && !subword && (convert_type_string_to_track_info(token, &named), named.datasize != 0))
					same = modeword = (named.trktype == track.trktype && named.datasize == track.datasize);
				else if (zero && !subword && (convert_subtype_string_to_track_info(token, &named), named.subtype != CD_SUB_NONE))
					same = subword = (named.subtype == track.subtype);
				if (!same)
				{
					osd_printf_error("ERROR: track %d's %s has %s, which isn't the track's mode\n", trknum + 1, zero ? "ZERO" : silence ? "SILENCE" : "PREGAP", token);
					return fail(chd_file::error::UNSUPPORTED_FORMAT);
				}
				TOKENIZE
			}
			if (!token[0])
			{
				osd_printf_error("ERROR: track %d has a ZERO, SILENCE or PREGAP without a length\n", trknum + 1);
				return fail(chd_file::error::INVALID_DATA);
			}
			uint64_t frames;
			uint32_t tail = 0;
			if (strchr(token, ':') || pregap)
			{
				frames = std::max(msf_to_frames(token), 0);
			}
			else
			{
				// a last sector that the zeros only partly fill is a sector of zeros
				uint64_t bytes;
				if (!toc_bytes(token, framesize, silence ? 4 : 1, bytes))
					return too_large(token);
				tail = uint32_t(bytes % framesize);
				frames = bytes / framesize + (tail ? 1 : 0);
			}
			if (track_length(trknum) + frames > max_frames)
			{
				osd_printf_error("ERROR: track %d is too long\n", trknum + 1);
				return fail(chd_file::error::INVALID_DATA);
			}
			runs[trknum].push_back(toc_run { std::string(), 0, uint32_t(frames), false, tail });
			if (pregap)
				startpos[trknum] = int(track_length(trknum));
		}
		else if (!strcmp(token, "TRACK"))
		{
			trknum++;
			if (trknum >= int(MAX_TRACKS)) // Discpress: 0.289 wrote past its track table
			{
				fclose(infile);
				osd_printf_error("ERROR: more than %d tracks\n", MAX_TRACKS);
				return chd_file::error::INVALID_DATA;
			}

			/* next token on the line is the track type */
			TOKENIZE

			outtoc.tracks[trknum].trktype = CD_TRACK_MODE1;
			outtoc.tracks[trknum].datasize = 0;
			outtoc.tracks[trknum].subtype = CD_SUB_NONE;
			outtoc.tracks[trknum].subsize = 0;
			outtoc.tracks[trknum].pgsub = CD_SUB_NONE;
			outtoc.tracks[trknum].padframes = 0;

			convert_type_string_to_track_info(token, &outtoc.tracks[trknum]);
			if (outtoc.tracks[trknum].datasize == 0)
			{
				fclose(infile);
				osd_printf_error("ERROR: Unknown track type [%s].  Contact MAMEDEV.\n", token);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}

			/* next (optional) token on the line is the subcode type */
			TOKENIZE

			convert_subtype_string_to_track_info(token, &outtoc.tracks[trknum]);
		}
		else if (!strcmp(token, "START"))
		{
			if (trknum < 0)
				return before_track("START");
			/* get index */
			TOKENIZE

			// Discpress: where INDEX 01 is, from the start of the track's data (START alone: where the
			// statements so far end)
			startpos[trknum] = isdigit((uint8_t)token[0]) ? msf_to_frames(token) : int(track_length(trknum));
		}
	}

	/* close the input TOC */
	fclose(infile);
	infile = nullptr;

	/* store the number of tracks found */
	outtoc.numtrks = trknum + 1;
	outtoc.numsessions = 1;

	// Discpress: each track's frames, pregap and where they are
	for (int trk = 0; trk < int(outtoc.numtrks); trk++)
	{
		track_info &info = outtoc.tracks[trk];
		track_input_entry &input = outinfo.track[trk];
		std::vector<toc_run> &trackruns = runs[trk];
		uint64_t const total = track_length(trk);
		if (total == 0)
		{
			osd_printf_error("ERROR: track %d holds no data\n", trk + 1);
			return chd_file::error::INVALID_DATA;
		}
		if (total > max_frames)
		{
			osd_printf_error("ERROR: track %d is too long\n", trk + 1);
			return chd_file::error::INVALID_DATA;
		}

		// cdrdao joins a track's statements byte by byte, so what follows one that ends inside a sector would
		// not start on a sector: only the last may end there
		for (size_t n = 0; n + 1 < trackruns.size(); n++)
			if (trackruns[n].tail != 0)
			{
				osd_printf_error("ERROR: track %d has data after a statement that ends inside a sector\n", trk + 1);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}

		uint32_t const start = std::max(startpos[trk], 0);
		if (start >= total)
		{
			osd_printf_error("ERROR: track %d's START is at or past its end\n", trk + 1);
			return chd_file::error::INVALID_DATA;
		}
		uint64_t zeros = 0;
		for (const toc_run &run : trackruns)
		{
			if (!run.fname.empty())
				break;
			zeros += run.frames;
		}
		if (start > 0 && start <= zeros)
		{
			// zeros before START that no file holds: a pregap that isn't in the file, as a cue sheet's PREGAP
			info.pregap = start;
			for (uint32_t drop = start; drop > 0; )
			{
				uint32_t const n = std::min(drop, trackruns.front().frames);
				trackruns.front().frames -= n;
				drop -= n;
				if (trackruns.front().frames == 0)
					trackruns.erase(trackruns.begin());
			}
		}
		else if (start > 0)
		{
			// frames before START that the track holds: a pregap in the file, as a cue sheet's INDEX 00
			info.pregap = start;
			info.pgtype = info.trktype;
			info.pgdatasize = info.datasize;
		}

		// runs of a file that follow each other are one
		uint32_t const framesize = info.datasize + info.subsize;
		std::vector<toc_run> merged;
		for (toc_run &run : trackruns)
		{
			if (run.frames == 0)
				continue; // (its tail, 0, would cut the last frame of the run before it)
			if (!merged.empty() && run.fname == merged.back().fname && run.swap == merged.back().swap &&
					(run.fname.empty() || run.offset == merged.back().offset + uint64_t(merged.back().frames) * framesize))
			{
				merged.back().frames += run.frames;
				merged.back().tail = run.tail;
			}
			else
				merged.push_back(std::move(run));
		}

		info.frames = uint32_t(total - (info.pgdatasize ? 0 : info.pregap));
		input.fname.clear();
		input.offset = 0;
		input.swap = false;
		bool swapset = false;
		for (const toc_run &run : merged)
		{
			if (run.fname.empty())
				continue;
			if (swapset && run.swap != input.swap)
			{
				osd_printf_error("ERROR: track %d has samples in both byte orders (a .wav file, or SWAP, with a raw file), which isn't supported\n", trk + 1);
				return chd_file::error::UNSUPPORTED_FORMAT;
			}
			if (!swapset)
				input.fname = run.fname;
			input.swap = run.swap;
			swapset = true;
		}
		if (merged.size() == 1 && !merged[0].fname.empty() && merged[0].offset <= UINT32_MAX && merged[0].tail == 0)
			input.offset = uint32_t(merged[0].offset);
		else
			for (const toc_run &run : merged)
				input.pieces.push_back(track_input_piece { run.fname, run.offset, run.frames, run.fname.empty() ? 0 : run.tail });
	}

	return std::error_condition();
}
