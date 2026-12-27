// The page's side of the engine's browser-only hooks (wasm/par_lib.js and app/worker/), natively: the
// fuzzers build the engine with __EMSCRIPTEN__ defined (scripts/fuzz.sh) and link this instead of the
// JavaScript. Compression stays in the engine (no helper workers: wasm_par_enabled says no). Extract and
// verify hand the hunks they read ahead to "helpers" here, which decompress them with wasm/wasm_helper.cpp's
// functions, as the page's helper workers do, when chdman pauses; verify's are hashed here too.

#include "host.h"

#include "chd.h"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <stdexcept>
#include <sys/stat.h>
#include <unistd.h>

extern "C" {
// the engine's exports (chdman.cpp, chd.cpp, wasm_helper.cpp)
int chdman_begin(int argc, char *argv[]);
int chdman_resume();
uint8_t *wasm_rd_slot(chd_file *chd, uint32_t hunknum);
void wasm_rd_done(chd_file *chd, uint32_t hunknum, int ok);
int wasm_helper_dinit(uint32_t hunkbytes, uint32_t unitbytes, uint32_t c0, uint32_t c1, uint32_t c2, uint32_t c3);
uint8_t *wasm_helper_decompress_batch(uint32_t count, const uint32_t *entries, const uint8_t *data, uint32_t length, uint8_t *ok);
void wasm_hash_begin(const uint8_t *state, const uint32_t *segs, uint32_t count, uint32_t tracks, int whole);
uint8_t *wasm_hash_buffer(uint32_t size);
void wasm_hash_append(double offset, uint32_t length);
void wasm_hash_state(uint8_t *state);
uint32_t wasm_hash_track(uint32_t track, uint32_t *crc, double *bytes);
}

namespace {

struct pending
{
	uint32_t hunk, codec, length, crc;
	double offset; // in the CHD, for a hunk that the helper reads
	std::vector<uint8_t> data;
};

fuzzhost::helpers s_mode = fuzzhost::helpers::all;
std::string s_file; // the CHD that helpers can read themselves
chd_file const *s_chd = nullptr; // the one CHD the helpers decompress for (M.rdSetup: one at a time)
uint32_t s_hunkbytes = 0;
bool s_dead = false; // the helpers' codec setup failed: every hunk comes back failed
bool s_direct = false;
std::vector<pending> s_queue;
unsigned s_count = 0;

// verify's hunks, kept and hashed in order (M.rdHold)
struct
{
	bool on = false, lost = false;
	uint32_t count = 0, next = 0;
	double logical = 0;
	std::map<uint32_t, std::vector<uint8_t>> hunks;
} s_hold;

void hash_held()
{
	for (auto it = s_hold.hunks.find(s_hold.next); it != s_hold.hunks.end(); it = s_hold.hunks.find(s_hold.next))
	{
		double const offset = double(s_hold.next) * s_hunkbytes;
		uint32_t const length = uint32_t(std::min<double>(s_hunkbytes, s_hold.logical - offset));
		std::memcpy(wasm_hash_buffer(length), it->second.data(), length);
		wasm_hash_append(offset, length);
		s_hold.hunks.erase(it);
		s_hold.next++;
	}
}

// answers every hunk handed out so far (app/worker/: rdDispatch, decompressBatch, rdResult)
bool deliver()
{
	if (s_queue.empty())
		return false;
	std::vector<pending> queue = std::move(s_queue);
	s_queue.clear();
	if (s_mode == fuzzhost::helpers::reversed || s_mode == fuzzhost::helpers::reading_reversed)
		std::reverse(queue.begin(), queue.end());
	for (pending &p : queue)
	{
		bool ok = !s_dead;
		if (ok && s_direct)
		{
			std::FILE *f = std::fopen(s_file.c_str(), "rb");
			p.data.resize(p.length);
			ok = f && !fseeko(f, off_t(p.offset), SEEK_SET) && std::fread(p.data.data(), 1, p.length, f) == p.length;
			if (f)
				std::fclose(f);
		}
		uint32_t const entry[4] = { p.codec, 0, uint32_t(p.data.size()), p.crc };
		uint8_t good = 0;
		uint8_t const *const out = ok ? wasm_helper_decompress_batch(1, entry, p.data.data(), uint32_t(p.data.size()), &good) : nullptr;
		if ((s_mode == fuzzhost::helpers::fail_some || s_mode == fuzzhost::helpers::reading_fail_some) && ((s_count++ % 3) == 0))
			good = 0;
		chd_file *const chd = const_cast<chd_file *>(s_chd);
		uint8_t *const slot = (out && good && !s_hold.on) ? wasm_rd_slot(chd, p.hunk) : nullptr;
		if (slot)
			std::memcpy(slot, out, s_hunkbytes);
		if (out && good && s_hold.on)
			s_hold.hunks.emplace(p.hunk, std::vector<uint8_t>(out, out + s_hunkbytes));
		wasm_rd_done(chd, p.hunk, (out && good && s_hold.on) ? 2 : slot ? 1 : 0);
	}
	if (s_hold.on)
		hash_held();
	return true;
}

} // anonymous namespace


// wasm/par_lib.js's functions, as the page answers them
extern "C" {

int wasm_par_enabled(uint32_t, uint32_t, const uint32_t *, uint32_t) { return 0; }

void wasm_par_submit(void *, const uint8_t *, uint32_t, uint32_t, uint32_t)
{
	std::fprintf(stderr, "wasm_par_submit without helpers\n");
	std::abort();
}

void wasm_par_source_run(const char *, double, double, double, uint32_t, uint32_t, int) { }
int wasm_par_source_ready(double) { return 0; }
int wasm_par_hash_begin(const uint8_t *, uint32_t, uint32_t, double, int) { return 0; }
int wasm_par_hash_state(uint32_t, uint8_t *) { return 0; }

int wasm_par_active(void) { return 0; }

int wasm_out_full(void) { return 0; }

uint32_t wasm_ckpt_enabled(uint32_t, uint32_t) { return 0; }
int wasm_ckpt_requested() { return 0; }
int wasm_ckpt_save(uint32_t, uint32_t, double, double, const uint8_t *, const uint8_t *, uint32_t) { return 0; }
int wasm_ckpt_try_resume(void *, uint32_t, uint32_t, uint32_t, const uint32_t *, double, double, uint8_t *) { return 0; }
int wasm_7z_write(uint32_t, const uint8_t *, uint32_t) { return -1; }

int wasm_rd_enabled(const void *chd, uint32_t hunkbytes, uint32_t unitbytes, const uint32_t *compression)
{
	if ((s_mode == fuzzhost::helpers::none) || s_chd)
		return 0;
	for (int i = 0; i < 4; i++)
		if (compression[i] == CHD_MAKE_TAG('a','v','h','u')) // the LaserDisc codec stays with chdman
			return 0;
	s_chd = static_cast<chd_file const *>(chd);
	s_hunkbytes = hunkbytes;
	s_direct = false;
	s_queue.clear();
	// a helper whose setup fails is dropped, and the job worker gets every hunk back failed
	s_dead = wasm_helper_dinit(hunkbytes, unitbytes, compression[0], compression[1], compression[2], compression[3]) != 0;
	return 1;
}

int wasm_rd_direct(const void *chd, const uint8_t *, uint32_t)
{
	s_direct = (chd == s_chd) && !s_file.empty() && s_mode >= fuzzhost::helpers::reading;
	return s_direct;
}

void wasm_rd_submit(const void *chd, uint32_t hunknum, uint32_t codec, const uint8_t *data, uint32_t length, uint32_t crc16)
{
	if (chd == s_chd)
		s_queue.push_back(pending{ hunknum, codec, length, crc16, 0, std::vector<uint8_t>(data, data + length) });
}

void wasm_rd_submit_at(const void *chd, uint32_t hunknum, uint32_t codec, double offset, uint32_t length, uint32_t crc16)
{
	if (chd == s_chd)
		s_queue.push_back(pending{ hunknum, codec, length, crc16, offset, {} });
}

int wasm_rd_hold(const void *chd, uint32_t hunk_count, double logical_bytes, const uint32_t *tracks, uint32_t segments, uint32_t trackcount, int crc)
{
	if (chd != s_chd)
		return 0;
	s_hold = {};
	s_hold.on = true;
	s_hold.count = hunk_count;
	s_hold.logical = logical_bytes;
	wasm_hash_begin(nullptr, tracks, segments, trackcount, crc);
	return 1;
}

void wasm_rd_hold_add(uint32_t hunknum, const uint8_t *data, uint32_t length)
{
	if (!s_hold.on)
		return;
	s_hold.hunks.emplace(hunknum, std::vector<uint8_t>(data, data + length));
	hash_held();
}

int wasm_rd_hold_result(uint8_t *sha1_state92, uint32_t *crcs, double *sizes)
{
	// a hash worker that stops: chdman verifies by itself
	if (s_mode == fuzzhost::helpers::reading_fail_some && s_hold.next > s_hold.count / 2)
		s_hold.on = false, s_hold.lost = true;
	if (s_hold.lost)
		return -1;
	if (!sha1_state92 || s_hold.next < s_hold.count)
		return 0;
	wasm_hash_state(sha1_state92);
	uint32_t crc;
	double size;
	for (uint32_t t = 0, n = wasm_hash_track(0, &crc, &size); t < n; t++)
		wasm_hash_track(t, &crcs[t], &sizes[t]);
	s_hold.on = false;
	return 1;
}

void wasm_rd_close(const void *chd)
{
	if (chd != s_chd)
		return;
	s_queue.clear();
	s_chd = nullptr;
	s_hold = {};
}

} // extern "C"


namespace fuzzhost {

void set_helpers(helpers mode, std::string const &file)
{
	s_mode = mode;
	s_file = file;
}

int run(std::vector<std::string> const &args)
{
	std::vector<std::string> words{ "chdman" };
	words.insert(words.end(), args.begin(), args.end());
	std::vector<char *> argv;
	for (std::string &w : words)
		argv.push_back(w.data());
	argv.push_back(nullptr);
	int code = chdman_begin(int(words.size()), argv.data());
	unsigned idle = 0;
	while (code == -1)
	{
		if (deliver())
			idle = 0;
		else if (++idle > 1000)
		{
			std::fprintf(stderr, "chdman %s keeps pausing with no hunk to wait for\n", args.empty() ? "" : args[0].c_str());
			std::abort();
		}
		code = chdman_resume();
	}
	s_queue.clear();
	s_hold = {};
	return code;
}

std::string make_dir(char const *name)
{
	char const *base = std::getenv("TMPDIR");
	struct stat st;
	if (!base || !*base)
		base = (stat("/dev/shm", &st) == 0) ? "/dev/shm" : "/tmp";
	std::string templ = std::string(base) + "/discpress-" + name + "-XXXXXX";
	if (!mkdtemp(templ.data()))
	{
		std::perror("mkdtemp");
		std::abort();
	}
	return templ;
}

void write_file(std::string const &path, uint8_t const *data, size_t size)
{
	std::FILE *f = std::fopen(path.c_str(), "wb");
	if (!f || (size && std::fwrite(data, 1, size, f) != size) || std::fclose(f))
	{
		std::perror(path.c_str());
		std::abort();
	}
}

void write_file(std::string const &path, std::vector<uint8_t> const &data)
{
	write_file(path, data.data(), data.size());
}

} // namespace fuzzhost
