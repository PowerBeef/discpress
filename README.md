<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/brand/hero-mobile-dark.png">
    <source media="(max-width: 600px)" srcset="docs/brand/hero-mobile-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/hero-dark.png">
    <img src="docs/brand/hero-light.png" width="100%" alt="Discpress converts and verifies disc images in your browser. One offline HTML file supports CHD, CSO, ZSO and XISO.">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/PowerBeef/discpress/releases/latest/download/discpress.html"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/download-dark.png">
    <img src="docs/brand/download-light.png" width="332" alt="Download Discpress for offline use">
  </picture></a>
  <a href="https://powerbeef.github.io/discpress/"><picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/open-dark.png">
    <img src="docs/brand/open-light.png" width="354" alt="Open Discpress online">
  </picture></a>
</p>

<p align="center">
  <a href="#get-started"><b>Quick start</b></a> &nbsp;·&nbsp;
  <a href="#conversion-queue">Queue</a> &nbsp;·&nbsp;
  <a href="#automatic-settings">Auto</a> &nbsp;·&nbsp;
  <a href="#target-profiles">Targets</a> &nbsp;·&nbsp;
  <a href="#formats-and-hardware-outputs">Formats</a> &nbsp;·&nbsp;
  <a href="#supported-systems">Systems</a> &nbsp;·&nbsp;
  <a href="#audit-and-repair-your-library">Verify &amp; repair</a> &nbsp;·&nbsp;
  <a href="#faq">FAQ</a> &nbsp;·&nbsp;
  <a href="#under-the-hood">Developers</a>
</p>

**Discpress packs a disc image and its audio tracks into one compressed CHD file.** You can also extract and verify CHDs or prepare CSO, ZSO and Xbox XISO files. Your games stay on your device. Discpress is free and [open source](LICENSE).

**[v2.2.0](https://github.com/PowerBeef/discpress/releases/tag/v2.2.0)** speeds up PSP compression and [tunes the app for your device](#automatic-settings). Choose a compression preset right on the PSP card. Discpress also keeps recovery checkpoints until it can confirm your finished CHD is stored.

## Get started

[Download the offline app](https://github.com/PowerBeef/discpress/releases/latest/download/discpress.html) (one HTML file, 3.2 MiB) and open it in your browser, or [use the same app online](https://powerbeef.github.io/discpress/). **On iPhone and iPad, open the online version in Safari**, especially for large games.

1. Drop files on the page or use **Choose files**. Add the `.cue` or `.gdi` with **every** track it references. For a DVD, start with the `.iso`.
2. **Check the title and target.** Leave **Universal** selected for a standard CHD. Review any warnings. Use **Options** to change the output name or format.
3. Choose **Create CHD** for one disc or **Start all** for the ready games in a batch.
4. Use **Verify** to check the CHD against its stored checksums. Save it with **Download** or **Save to Files**. If you chose an output folder, look there. Keep your originals until you’ve checked the saved copy.

> **Upgrading?** Finish conversions and save your results first. Download a fresh copy for offline use. The online app updates on your next connected visit. If a conversion was interrupted in an older version, add the original files and start over.

## Conversion queue

For one game, start the conversion on its card. The progress bar shows how much work is complete. The percentage **of the original** compares the compressed size with the source size. Open **Details** to see the command and log.

For a batch, the summary and actions sit above the games. Tap **Convert** again to return to the top. With three or more games, simple conversions use compact rows. Choose **Options** before starting a game to review its settings. Rows you edit stay expanded.

<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/screenshots/phone-queue-dark.png">
    <source media="(max-width: 600px)" srcset="docs/screenshots/phone-queue-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/showcase-dark.png">
    <img src="docs/brand/showcase-light.png" width="100%" alt="Discpress queue with AeroWings ready to convert, an Options button for the disc and a batch summary showing one result to save.">
  </picture>
</p>

<p align="center">
  <sub>Captured with synthetic test discs &nbsp;·&nbsp; <a href="docs/screenshots/">All screenshots</a></sub>
</p>

- **Ready** counts games you can start now. If only one game in a batch is ready, **Start 1 game** runs it while the others wait.
- **Needs files** means a track or companion file is missing. Select the missing filename above the queue to jump to the game, then choose **Add missing files**.
- **To save** counts finished games with unsaved results. Even after **Verified** appears, choose **Download** or **Save to Files** before clearing the queue.

<details>
<summary><b>Phone screenshots</b> · Choose files, identify a disc and follow a conversion</summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-start-dark.png">
    <img src="docs/screenshots/phone-start-light.png" width="260" alt="Choose files on the phone start screen.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-ident-dark.png">
    <img src="docs/screenshots/phone-ident-light.png" width="260" alt="A PlayStation disc matched by serial number, with a picker to choose the correct release.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-progress-dark.png">
    <img src="docs/screenshots/phone-progress-light.png" width="260" alt="A PSP image being compressed with one progress bar and the Details and Cancel controls below it.">
  </picture>
</p>

</details>

## Automatic settings

Leave **CPU threads for compression** and **Where to keep results** on **Automatic**. Discpress measures compression speed locally and uses private browser storage when available. If the browser hides hardware details, Discpress uses conservative limits for the platform. Your emulator target and compression preset stay under your control.

Open **Settings** and expand the browser and operating system name to see the reported CPU count, estimated RAM when available, WebAssembly mode and memory budget. After a manual change, choose **Use Auto for threads and storage** to restore both defaults.

<details>
<summary><b>See the PSP controls and device settings on a phone</b></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-psp-dark.png">
    <img src="docs/screenshots/phone-psp-light.png" width="300" alt="PSP disc ready to convert with Universal selected in the Compression menu.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-auto-dark.png">
    <img src="docs/screenshots/phone-auto-light.png" width="300" alt="Expanded device summary showing the detected browser, hardware, automatic thread limit and memory budget.">
  </picture>
</p>

<p align="center"><sub>Captured in Chromium with Android emulation and a synthetic PSP disc. Your device may report different values.</sub></p>

</details>

**How much faster is PSP conversion?** On an iPhone 17 Pro, a synthetic 97 MiB ISO took a median **4.51 seconds** with Universal, down from **4.95 seconds** in v2.1.1. Fast Universal took **2.39 seconds**, down from **2.81 seconds**. These [paired tests](docs/performance/psp-optimization.md#psp-measurements-on-the-phone) used four threads in an iOS web view. Your results will depend on the disc, device and browser.

## Target profiles

Use **Target** at the top of the page to set defaults for the batch. On narrow screens, tap the current target above the queue, such as **Target · Universal**, or open **Settings → Target environment**.

| Target | When to use it |
| --- | --- |
| **Universal** | Start here for standard MAME compression. PS2 DVDs stay DVD CHDs. |
| **Fast Universal** | Speed up a batch with the same standard codecs. Compressed file sizes can differ. |
| **ES-DE / PC** | Group discs in `Game.m3u/` folders for ES-DE or RetroDECK and keep cue sheets where compatible. |
| **Handheld** | Put discs in `_discs/` and use CD CHDs for PS2 DVDs on older Android emulators. |
| **MiSTer FPGA** | Use four-sector Zstd/FLAC compression for supported CD cores. Other systems fall back to Fast Universal. |
| **Legacy** | Write PS2 DVDs as CD CHDs for older emulators such as AetherSX2. Use uncompressed PC CDs for DOSBox Pure. |

<details>
<summary><b>Choose a compression preset for one disc</b></summary>

For an identified PSP image, use **Compression** on the ready card. For other discs, open **Options → Compression**.

| Preset | When to use it |
| --- | --- |
| **Universal (MAME default)** on PSP or **Smallest (default)** on other discs | Keep the standard MAME settings. |
| **Nearly as small, faster** | Try fewer codecs to save time. This is the Fast Universal choice on PSP. |
| **Faster to create** | Prioritize speed. On PSP, this uses Deflate and can produce a larger file. |
| **Smaller still** | Spend more time looking for size savings. |

Choose **Faster to load (Zstd)** only if your emulator supports it. **No compression** is useful for some older players, but uncompressed CHDs lack a stored data checksum for Verify.

</details>

<details>
<summary><b>Organize a multi-disc game</b></summary>

Give the discs matching names such as `Game (Disc 1)` and `Game (Disc 2)`. For systems that use playlists, open the resulting `.m3u` in your emulator to switch discs. Keep the playlist and its referenced files together.

**Settings → Multi-disc playlist (.m3u) layout** offers flat, ES-DE, Handheld and MinUI layouts. Folder organization can also group games by console or keep the original subfolders. Discpress gives disc-switching advice for PS2, PSP, 3DO and Neo Geo CD instead of generating playlists for them.

When writing to a folder, Discpress checks existing files, including correction files and playlists. Declining a playlist replacement leaves the completed disc files in place.

</details>

## Formats and hardware outputs

<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/brand/formats-mobile-dark.png">
    <source media="(max-width: 600px)" srcset="docs/brand/formats-mobile-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/formats-dark.png">
    <img src="docs/brand/formats-light.png" width="100%" alt="Disc images, packed images and audio files accepted by Discpress, with unsupported formats marked separately">
  </picture>
</p>

| What you have | What to do |
| --- | --- |
| CD or GD-ROM | Add the cue sheet, GDI or TOC with its tracks. Select **Create CHD**. |
| DVD or PSP ISO | Create a DVD CHD, or choose **Options → Output format** for CSO v1, CSO v2 or ZSO. |
| Original Xbox ISO | A recognized Xbox ISO defaults to a scrubbed `.xiso.iso` for xemu. Keep the original full image. |
| Existing CHD | Choose **Extract** and check **Save as**. For a child CHD, add its parent CHD too. |
| ZIP or 7z archive | Add the archive directly. Include the descriptor and all tracks inside it. |

<details>
<summary><b>More inputs, audio tracks and archive limits</b></summary>

- **Disc images** include Nero `.nrg`, CloneCD `.ccd` with `.img` and optional `.sub`, Alcohol v1 `.mds` with `.mdf`, and DiscJuggler `.cdi`. Multi-session Dreamcast CDI images default to CUE/BIN extraction.
- **Audio tracks** can use FLAC, WAV/RF64, AIFF, Ogg Vorbis or MP3 with a cue sheet. Discpress also reads cue-style GOG `.ins` files. Converting lossy audio to CHD cannot restore discarded samples.
- **Packed images** include `.bin.ecm`, CSO, ZSO and unencrypted Popstation `EBOOT.PBP`. Multi-disc PBPs get one card per disc.
- **Unpack first** for RAR or encrypted archives. Convert MDX, MDS v2 and ISZ to a supported disc image first. Encrypted PlayStation Store PBPs are unsupported.
- **Other media** include raw hard disk images and compatible LaserDisc AVI files. Use **Advanced** for explicit `createhd` or `createld` parameters.

</details>

<details>
<summary><b>Extract a CHD or prepare a file for a hardware loader</b></summary>

- **CD** offers Redump-style CUE/BIN, one combined BIN, separate track files, GDI or TOC/BIN. **GD-ROM** offers GDI with tracks or Redump-style CUE/BIN.
- **DVD** offers ISO, CSO v1, CSO v2 or ZSO. Discpress uses 2,048-byte blocks for CSO and ZSO. Check which variant your PSP, Vita or PS2 loader accepts. If a PS2 job is set to CD, switch to a DVD target to see the compressed ISO choices.
- **Hard disk**, **LaserDisc** and **raw** CHDs extract to IMG, AVI and RAW respectively.

Extraction can only reproduce what the CHD contains. For extra cue metadata, enable **Settings → Keep the cue sheet in CD CHDs** before creating the CHD. Discpress omits this tag for some systems, including Saturn, Sega CD and PC Engine CD, for emulator compatibility.

</details>

## Supported systems

<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/brand/systems-mobile-dark.png">
    <source media="(max-width: 600px)" srcset="docs/brand/systems-mobile-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/systems-dark.png">
    <img src="docs/brand/systems-light.png" width="100%" alt="PlayStation, PS2, PSP, Saturn, Sega CD, Dreamcast, Xbox, NAOMI, Triforce, Chihiro, PC Engine CD, PC-FX, Neo Geo CD, 3DO, CD-i, CD32, CDTV, Amiga CD, Jaguar CD, PC-98, FM Towns, X68000, Pippin, Playdia, Nuon, System 573, System 246, arcade hard drives and LaserDisc">
  </picture>
</p>

Discpress uses disc headers and an offline database to suggest a system and title. **Check the suggested release** when multiple editions share a serial number. The app can also recognize formats that need another tool, such as GameCube and Wii discs, and point you to Dolphin’s RVZ converter.

<details>
<summary><b>Console-specific checks and companion files</b></summary>

- **PlayStation** games with LibCrypt may need an `.sbi` or `.lsd` alongside the CHD. Add the correction file with the disc. Discpress can also derive SBI data from supported subchannel dumps.
- **PSP** games use DVD CHDs with 2,048-byte hunks by default. **PS2** detection distinguishes CD and DVD media and applies your target’s compatibility settings.
- **Saturn** cards can flag required expansion cartridges. **Sega CD**, **PC Engine CD** and **Dreamcast** cards warn about track layouts that can affect playback.
- **Arcade GD-ROMs** include NAOMI, NAOMI 2, Triforce and Chihiro. Keep the filename your emulator expects for its ROM set.

See the [system and emulator notes](docs/chd/README.md) and [sources for per-game rules](db/facts/README.md).

</details>

## Audit and repair your library

Drop existing CHDs to inspect their headers, metadata and track layouts against your target. With two or more CHDs, filter the library by **Healthy**, **Warnings** or **Broken**. A healthy layout can still contain damaged data.

| Check | What it tells you |
| --- | --- |
| **Verify** | Reads the CHD and checks its data against stored SHA-1 checksums. **Verification unavailable** means no comparison completed. |
| **Redump** | Compares size and CRC-32 with the built-in catalog. On a multi-track disc, this release can confirm only the listed track. |
| **Your DAT** | Compares track sizes and CRC-32 values with your catalog. A partial match doesn’t change the game title. |

The bundled Redump catalog contains **33,312 entries** in 17 system groups (2026.08.01). A serial number can suggest a title even when the disc’s checksums differ.

**To check every track**, add a matching Redump or No-Intro catalog (`.dat`, `.xml` or a ZIP containing either) under **Settings → Your DAT files**. Discpress compares supported source images before conversion and checks existing optical CHDs when you run **Verify**.

While a large catalog loads, you can choose **Cancel import** to keep the existing catalog. If the browser can’t store your catalog, add it again on your next visit.

**To repair a CHD**, review its warning and select the offered fix. Some fixes copy or recompress the image. Others need temporary space to extract and rebuild it. Save to a separate location and verify the new file before replacing your original. For automatic checks, enable **Settings → Verify each new CHD after creating it**.

## FAQ

<details>
<summary><b>Where are my files processed? Can I work offline?</b></summary>

Discpress processes your files on your device. It includes no analytics or upload service. The downloaded HTML contains the app, conversion engine and game database. It works without an internet connection.

The [online edition](https://powerbeef.github.io/discpress/) loads static files from GitHub Pages. Its service worker checks for an updated page on connected visits and can reopen a cached copy offline if the browser retains it. For offline use on a computer, keep the [downloaded file](https://github.com/PowerBeef/discpress/releases/latest/download/discpress.html).

Discpress includes no games or BIOS files. Supply your own disc images.

</details>

<details>
<summary><b>Which browser should I use?</b></summary>

Use a current browser with WebAssembly enabled. Chrome and Edge on desktop offer direct folder saves where the file picker is available. Firefox and Safari can use browser storage. On Android, try Chrome. On iPhone or iPad, use Safari for the [online edition](https://powerbeef.github.io/discpress/).

Storage availability depends on the browser, device and privacy settings. A downloaded file opened directly from disk may only have access to memory.

</details>

<details>
<summary><b>When does Auto run a speed test?</b></summary>

On mobile, keep the page visible while Discpress measures compression speed before the first conversion. On desktop, known batches up to **128 MiB** can start immediately. **Start all** counts eligible games together. A manual thread count, a valid saved measurement or a one-thread limit skips the test.

For standard PSP images with 2,048-byte hunks, Discpress saves separate measurements for **Universal**, **Nearly as small, faster** and **Faster to create**. It rechecks after 45 days or when the reported CPU count, RAM, browser identifier or SIMD support changes. You can also select **Measure again** in Settings.

In [two runs of the same 97 MiB PSP image](docs/performance/psp-optimization.md#automatic-settings-validation) on an iPhone 17 Pro, the first conversion took **6.51 seconds** including the speed test. After relaunch, the saved result brought the total to **4.66 seconds**. Compression itself took about **4.4 seconds** both times.

Auto can reduce the thread limit and buffer sizes on devices reporting less RAM. Where the browser reports high CPU load, Discpress temporarily reduces active compression work. If private storage is unavailable, Discpress warns you and keeps results in memory.

</details>

<details>
<summary><b>How should I save a large game?</b></summary>

Check the storage indicator before starting. If it says **Results in memory**, save each result before closing or reloading the page.

- **Desktop** users with a folder picker can select **Settings → Where to keep results → Straight into a folder**. This writes directly to disk and avoids keeping the whole result in memory.
- **iPhone and iPad** users should open the hosted version directly in Safari. Keep the page in the foreground. Use **Save to Files** for smaller results or check Downloads in Files for larger ones. See [iOS storage and saving](docs/ios/README.md).
- **Browser storage** can keep unsaved results between visits when available. Look for **From your last visit**. Save a permanent copy before clearing site data.

</details>

<details>
<summary><b>Can I resume an interrupted conversion?</b></summary>

Compressed CHD creation can resume after the first checkpoint when the browser provides private storage (OPFS). **Checking source files for recovery** shows how much of the input Discpress has read. This can take time on large discs. Discpress keeps the last checkpoint until it confirms that the completed result is stored. If the page closed before you saved a finished CHD, look under **From your last visit** before starting over.

Reopen the same version of Discpress in the same browser and location. Under **Resume interrupted conversion**, select **Choose files to resume** and add the original files again. Matching inputs and settings enable **Resume CHD**. If they differ, the conversion starts over.

Direct folder writes, memory-only jobs, uncompressed creation, extraction, repairs and other output formats require a fresh start after a reload.

</details>

<details>
<summary><b>Will my CHD match desktop chdman?</b></summary>

For the same input and equivalent default options, the **Universal** target with its default preset aims for byte-for-byte output from Linux MAME 0.289 `chdman` with MAME’s bundled codecs and glibc math library. This applies across thread counts and both WebAssembly builds.

Faster compression can produce different file bytes while preserving the data checksums. Layout repairs, Zstd, parent CHDs and other optional features have their own [compatibility rules](docs/chd/fork-plan.md).

</details>

## Under the hood

The [browser app](app/) runs a [fork of MAME 0.289’s `chdman`](engine/) compiled to [WebAssembly](wasm/). Workers handle conversion and compression. The [assembler](scripts/assemble.py) embeds the engine, UI and database in [one HTML file](dist/discpress.html). **Advanced** exposes `chdman` commands through a form or a command line, including metadata operations and parent CHDs.

**Preview a checkout** with Python 3, Node.js and npm. Run this command from the repository root, then open `http://127.0.0.1:4174/`.

```sh
npm --prefix tests run preview
```

<details>
<summary><b>Build, test and verify a release</b></summary>

For UI, database or version changes, reuse the WebAssembly embedded in the committed page.

```sh
python3 scripts/extract-build.py --if-stale
python3 scripts/assemble.py
./scripts/check-dist.sh
```

For engine changes, use the pinned **Emscripten 6.0.10** toolchain, Python 3 and Make. Follow the [setup guide](.agents/skills/discpress-env-setup/SKILL.md), then run `./build.sh` and `./scripts/check-dist.sh`.

Follow the [test setup](tests/README.md) to install Playwright, generate synthetic fixtures and build both native references. Run `npm --prefix tests run smoke` for the dev page or `npm --prefix tests run verify` for the assembled file.

Use the [interaction benchmark](tests/README.md#interaction-benchmark) to measure queue responsiveness, DAT imports and first conversions. The [screenshot guide](.agents/skills/discpress-db-and-brand/SKILL.md#part-c-regenerating-readme-screenshots--brand-graphics) explains how to recapture the assembled app with synthetic discs.

On a Mac, use [XCUITest on a physical iPhone or iPad](tests/ios/README.md) with `npm --prefix tests run test:ios`. A temporary app loads the same offline HTML and checks synthetic conversions against native chdman.

The [release workflow](.github/workflows/release.yml) publishes the same HTML as the offline download and the [Pages site](web/README.md). To compare the live files and their published checksums, run `./scripts/check-release.sh latest`.

</details>

[PSP performance and recovery](docs/performance/psp-optimization.md) · [Engine changes](engine/mame-0.289.diff) · [CHD research](docs/chd/README.md) · [Codec measurements](docs/chd/measurements.md) · [CI results](https://github.com/PowerBeef/discpress/actions/workflows/ci.yml)

## Credits and license

Discpress is free and open source under the [BSD 3-Clause license](LICENSE). It builds on MAME’s `chdman` and `lib/util`. The game catalog comes from the [Redump DATs in libretro-database](https://github.com/libretro/libretro-database/tree/master/metadat/redump). See [third-party notices](THIRD_PARTY_NOTICES.md) for contributors, codecs and licenses.

Discpress is independent of the MAME team, Redump and libretro.

<p align="center">
  <img src="docs/brand/divider.png" width="100%" alt="">
  <br><br>
  <img src="docs/brand/logo.png" width="56" alt="">
  <br>
  <sub><b>Discpress</b> · made for everyone with a shelf full of old discs</sub>
</p>
