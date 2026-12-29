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

**[New in v2.6.0](https://github.com/PowerBeef/discpress/releases/tag/v2.6.0)** · Games in ZIP and 7z files show up almost at once, and a hundred of them no longer fill your storage. Resumed a CSO or ZSO conversion in 2.4? [See which files to check](https://github.com/PowerBeef/discpress/releases/tag/v2.5.0). Older versions could also make a wrong CHD [after repairing a Dreamcast CHD](https://github.com/PowerBeef/discpress/releases/tag/v2.4.2) (2.0.0 to 2.4.1), [in Firefox](https://github.com/PowerBeef/discpress/releases/tag/v2.4.1) (before 2.4.1) and [from some discs](https://github.com/PowerBeef/discpress/releases/tag/v2.3.1) (2.0.0 to 2.3.0).

> **Upgrading from a version before 2.3.0?** Discpress can now pick compression for each disc, but it keeps your saved target. Choose **Settings → Target environment → Automatic** once to enable per-disc selection. Open **Options → Compression** to override a single disc.

## Get started

[Download the offline app](https://github.com/PowerBeef/discpress/releases/latest/download/discpress.html) (one HTML file, 3.5 MiB) and open it in your browser, or [use the same app online](https://powerbeef.github.io/discpress/). **On iPhone and iPad, open the online version in Safari**, especially for large games.

1. Drop files on the page or use **Choose files**. Add the `.cue` or `.gdi` with **every** track it references. For a DVD, start with the `.iso`. A ZIP or 7z archive works too.
2. **Check the title and target.** Leave **Automatic** selected for per-disc compression. Review any warnings. Use **Options** to change compression, output name or format.
3. Choose **Create CHD** for one disc or **Start all** for the ready games in a batch.
4. Use **Verify** to check the CHD against its stored checksums. Save it with **Download** or **Save to Files**. If you chose an output folder, look there. Keep your originals until you’ve checked the saved copy.

> **Before updating**, finish interrupted jobs in the version that created them and save your results. Checkpoints don’t transfer between versions. Download a fresh copy for offline use. The online app checks for updates on connected visits.

## Conversion queue

For one game, start the conversion on its card. The progress bar shows how much work is complete. The percentage **of the original** compares the compressed size with the source size. Open **Details** to see the command and log.

For a batch, the summary and actions sit above the games. Tap **Convert** again to return to the top. With three or more games, simple conversions can appear as compact rows. Tap **Options** to expand a row and see its settings, including the compression menu. Rows you edit stay expanded.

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
- **To save** counts games with results still marked unsaved. **Verified** confirms the data check. Save the files and check the destination before clearing the queue. On iOS, **Download started** can still count as unsaved because Discpress can’t confirm that the download finished.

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

Leave **CPU threads for compression** and **Where to keep results** on **Automatic**. Discpress measures compression speed locally and uses private browser storage when available. The [Automatic target](#target-profiles) picks compression from the console and disc type. You can change these settings independently.

Open **Settings** and expand the browser and operating system name. The summary shows the selected thread count, the CPU and RAM estimates your browser shares, and whether the engine uses WebAssembly SIMD.

- **Auto limit** caps the speed test at **4 threads on iPhone**, **8 on iPad and other mobile devices** or **16 on desktop**. A low RAM estimate can lower the limit.
- **Memory budget** is the amount Discpress uses to plan conversions. If the browser hides RAM, Discpress uses platform defaults.
- **Use Auto for threads and storage** appears after a manual change. It restores both defaults without changing your target.

<details>
<summary><b>See the PSP controls and device settings on a phone</b></summary>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-psp-dark.png">
    <img src="docs/screenshots/phone-psp-light.png" width="300" alt="PSP disc with Options open and Automatic · Balanced selected for compression.">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/phone-auto-dark.png">
    <img src="docs/screenshots/phone-auto-light.png" width="300" alt="Expanded device summary showing the detected browser, hardware, automatic thread limit and memory budget.">
  </picture>
</p>

<p align="center"><sub>Captured in Chromium emulating an eight-core Android phone, with a synthetic PSP disc. Your device may report different values.</sub></p>

</details>

### Automatic compression on iPhone

On an iPhone 17 Pro running iOS 27.3, Discpress chose four threads and balanced compression for a synthetic 97.1 MiB PSP image. Both runs produced the same **67.7 MiB CHD**.

| Run | Time from Create CHD to completion | Time in the compression worker |
| --- | ---: | ---: |
| First run, including the speed test | 4.29 s | 2.17 s |
| After relaunch, reusing the measurement | 2.34 s | 2.13 s |

These runs are from version 2.3, which measured before it converted. Discpress now measures during the first conversion. These are single observations in an iOS web view, excluding verification and download. [See the device checks and the separate comparison of Balanced and Universal](docs/performance/psp-optimization.md#automatic-compression-on-iphone).

## Target profiles

Discpress identifies the console and disc type locally. **Automatic** uses balanced compression for the following games, keeping the standard codecs and disc checksums while trying fewer encoders.

- **PSP** games use DVD CHDs with 2,048-byte hunks for PPSSPP. **PS2** games keep their detected CD or DVD type.
- **PlayStation, Saturn, Sega CD, PC Engine CD, PC-FX, Neo Geo CD, 3DO, CD-i and Amiga** game CDs use the balanced CD preset.

Other images, including unidentified discs, audio and video discs, Dreamcast, arcade and PC images, keep **Universal** compression. Automatic does not enable layout repairs or guess your emulator.

Change **Target** above the queue to update ready games. Queued and running jobs keep the target chosen at start. A preset you picked manually stays in effect as long as the disc type supports it.

| Target | When to use it |
| --- | --- |
| **Automatic** | Let Discpress choose balanced or Universal compression for each disc. This is the default for new users. |
| **Universal** | Match standard MAME compression. PS2 DVDs stay DVD CHDs. |
| **Fast Universal** | Speed up a batch with the same standard codecs. Compressed file sizes can differ. |
| **ES-DE / PC** | Keep cue sheets where compatible and group multi-disc sets in `Game.m3u/` when saving to a folder. |
| **Handheld** | Use CD CHDs for PS2 DVDs on older Android emulators. When saving to a folder, put playlist discs in `_discs/`. |
| **MiSTer FPGA** | Use four-sector Zstd/FLAC compression for supported CD cores. Other systems fall back to Fast Universal. |
| **Legacy** | Write PS2 DVDs as CD CHDs for older emulators such as AetherSX2. Use uncompressed PC CDs for DOSBox Pure. |

ES-DE / PC, Handheld, MiSTer FPGA and Legacy also enable applicable layout repairs by default. Review the suggested changes on each card before starting.

<details>
<summary><b>Choose a compression preset for one disc</b></summary>

Open **Options → Compression** on any disc being converted to CHD. The **Automatic** entry shows the current selection. Pick a preset to override it for that disc, or choose **Automatic** again to follow the target. Available presets depend on the disc type.

| Preset | When to use it |
| --- | --- |
| **Universal (MAME default)** | Keep the standard MAME settings. |
| **Nearly as small, faster** | Use the balanced preset that Automatic picks for supported game discs. |
| **Faster to create** | Prioritize speed. On PSP, this uses Deflate and can produce a larger file. |

For the smallest possible file, use **Advanced** with `--ultra --libdeflate`. In our tests it took 13 to 24 times longer than the standard settings to save at most 1.5%.

Choose **Faster to load (Zstd)** only if your emulator supports it. **No compression** is useful for some older players, but uncompressed CHDs lack a stored data checksum for Verify.

</details>

<details>
<summary><b>Organize a multi-disc game</b></summary>

Give the **output files** matching names such as `Game (Disc 1).chd` and `Game (Disc 2).chd`. Keep the cards in the same queue until all discs finish. For supported systems, open the resulting `.m3u` in your emulator to switch discs.

- **Downloading individual files** — Select **Playlist (.m3u)** on the first disc’s card and keep the downloaded playlist beside the CHDs.
- **Saving to a folder** — Use **Straight into a folder** or **Save all to folder** for automatic subfolders. **Settings → Multi-disc playlist (.m3u) layout** follows the target by default. You can override it with Flat, ES-DE, Handheld or MinUI.

Discpress gives disc-switching advice for PS2, PSP, 3DO and Neo Geo CD instead of generating playlists for them. Declining a playlist replacement leaves the completed disc files in place.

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
| DVD or PSP image (`.iso`, `.cso`, `.zso`) | Create a DVD CHD, or choose **Options → Output format** for CSO v1, CSO v2 or ZSO. |
| Original Xbox ISO | A recognized Xbox ISO defaults to a scrubbed `.xiso.iso` for xemu. Keep the original full image. |
| Existing CHD | Select **Extract**, choose a format under **Save as**, then press **Extract**. For a child CHD, add its parent CHD too. |
| ZIP or 7z archive | Add the archive directly. Include the descriptor and all tracks inside it. Discpress unpacks each disc when you convert it. |

If an identified **PS2 DVD** is set to CD for compatibility, choose **Options → Create as → DVD CHD** to see the compressed ISO choices.

<details>
<summary><b>More inputs, audio tracks and archive limits</b></summary>

- **Disc images** include Nero `.nrg`, CloneCD `.ccd` with `.img` and optional `.sub`, Alcohol v1 `.mds` with `.mdf`, and DiscJuggler `.cdi`. Multi-session Dreamcast CDI images default to CUE/BIN extraction.
- **Audio tracks** can use FLAC, WAV/RF64, AIFF, Ogg Vorbis or MP3 with a cue sheet. Discpress also reads cue-style GOG `.ins` files. Converting lossy audio to CHD cannot restore discarded samples.
- **Packed images** include `.bin.ecm`, CSO, ZSO and unencrypted Popstation `EBOOT.PBP`. Multi-disc PBPs get one card per disc.
- **ZIP and 7z archives** need free browser storage for up to two unpacked discs. Discpress deletes each one when its result is ready. A 7z file with a cue sheet often has to be unpacked before its game appears, and a card shows the progress. CHD, PBP, ECM, CSO, NRG, CDI, MDF and audio files in archives are unpacked when you add them.
- **Unpack first** for RAR or encrypted archives. Convert MDX, MDS v2 and ISZ to a supported disc image first. Encrypted PlayStation Store PBPs are unsupported.
- **Other media** include raw hard disk images and compatible LaserDisc AVI files. Use **Advanced** for explicit `createhd` or `createld` parameters.

</details>

<details>
<summary><b>Extract a CHD or prepare a file for a hardware loader</b></summary>

- **CD** offers Redump-style CUE/BIN, one combined BIN, separate track files, GDI or TOC/BIN. **GD-ROM** offers GDI with tracks or Redump-style CUE/BIN.
- **DVD** offers ISO, CSO v1, CSO v2 or ZSO. Discpress uses 2,048-byte blocks for CSO and ZSO, and unpacks each block again to check it. Check which variant your PSP, Vita or PS2 loader accepts.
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

Drop existing CHDs to inspect their headers, metadata and track layouts against your target. Once Discpress can read two or more CHD headers, filter by **Healthy**, **Warnings** or **Broken**. A healthy layout can still contain damaged data.

| Check | What it tells you |
| --- | --- |
| **Verify** | Reads the CHD and checks its data against stored SHA-1 checksums. **Verification unavailable** means no comparison completed. |
| **Redump** | Compares size and CRC-32 with the built-in catalog. On a multi-track disc, this release can confirm only the listed track. |
| **Your DAT** | Compares track sizes and CRC-32 values with your catalog. A partial match doesn’t change the game title. |

The bundled Redump catalog contains **34,456 entries** in 18 system groups (2026.11.14). A serial number can suggest a title even when the disc’s checksums differ.

**To check every track**, add a matching Redump or No-Intro catalog (`.dat`, `.xml` or a ZIP containing either) under **Settings → Your DAT files**. Discpress compares supported source images before or during conversion and checks existing optical CHDs when you run **Verify**.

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

During the first long conversion, while it is already converting. For a few seconds Discpress tries more and fewer threads, then keeps the best count for the rest and for later conversions. Keep the page visible meanwhile, or it measures the next time. On desktop, jobs of at most **128 MiB** skip the test. **Start all** counts eligible games together. A manual thread count, a valid saved measurement or a one-thread Auto limit skips the test.

For PSP CHDs with 2,048-byte hunks, Discpress saves separate measurements for **Universal (MAME default)**, **Nearly as small, faster** and **Faster to create**. A measurement expires after 45 days or when the reported CPU count, RAM, browser identifier or SIMD support changes. In Settings, choose **Measure now** to run a test or **Measure again** to refresh a saved result.

The saved measurement applies to the same workload, so switching PSP presets can trigger a new test.

When a browser reports high CPU load, Discpress can temporarily reduce active compression work without changing the saved thread count.

</details>

<details>
<summary><b>How should I save a large game?</b></summary>

Check the storage indicator before starting. With **Automatic** storage, Discpress falls back to memory if private browser storage is unavailable. If you see **Results in memory**, save each result before closing or reloading the page.

- **Desktop** browsers with a folder picker offer **Settings → Where to keep results → Straight into a folder**. This writes directly to disk. When you use **Download** for a result of 1 GiB or more, browsers with a file save picker can open a save dialog.
- **iPhone and iPad** users should open the hosted version directly in Safari and keep the page in the foreground. Where file sharing is available, **Save to Files** opens the share sheet for up to **512 MiB** in Safari or **256 MiB** in a Home Screen app. These limits apply to the total selected for sharing. Larger results use **Download**. Check the destination in Files before closing the page. See [iOS storage and saving](docs/ios/README.md).
- **Browser storage** can keep unsaved results between visits when available. Look for **From your last visit**. Save a permanent copy before clearing site data.

</details>

<details>
<summary><b>Can I resume an interrupted conversion?</b></summary>

**Already finished?** Look under **From your last visit** for unsaved results in private browser storage. You can save them without converting again.

**Stopped during compression?** Compressed CHD creation can resume after the first checkpoint when the browser provides private storage (OPFS). Discpress keeps the last checkpoint until it confirms the finished result is stored.

1. Reopen the same version of Discpress in the same browser and location.
2. Under **Resume interrupted conversion**, select **Choose files to resume** and add all the original files, or the same archive.
3. Restore the original conversion settings and select **Resume CHD**. Discpress checks the source files before reusing saved progress. Changed files or settings can cause a fresh start.

Direct folder writes, memory-only jobs, uncompressed creation, extraction, repairs and other output formats require a fresh start after a reload.

</details>

<details>
<summary><b>Will my CHD match desktop chdman?</b></summary>

Choose **Universal** to match Linux MAME 0.289 `chdman` byte for byte. This assumes the same input, equivalent options, MAME’s bundled codecs and the glibc math library. The result is consistent across thread counts and both WebAssembly builds. When comparing a recognized PSP ISO, use `chdman createdvd` with `-hs 2048` to match Discpress’s hunk size.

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

For engine changes, use the pinned **Emscripten 6.0.10** toolchain, Python 3 and Make. Follow the [setup guide](.claude/skills/discpress-env-setup/SKILL.md), then run `./build.sh` and `./scripts/check-dist.sh`.

Follow the [test setup](tests/README.md) to install Playwright, generate synthetic fixtures and build both native references. Run `npm --prefix tests run smoke` for the dev page or `npm --prefix tests run verify` for the assembled file.

Use the [interaction benchmark](tests/README.md#interaction-benchmark) to measure queue responsiveness, DAT imports and first conversions. The [screenshot guide](.claude/skills/discpress-db-and-brand/SKILL.md#part-c-regenerating-readme-screenshots--brand-graphics) explains how to recapture the assembled app with synthetic discs.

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
