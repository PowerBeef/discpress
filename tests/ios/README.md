# Test Discpress on a physical iPhone or iPad

Run from the repository root on a Mac when the device is available for automation.

```sh
npm --prefix tests run test:ios
```

The Codex action **Test physical iPhone or iPad** runs the same command. XCUITest takes over the screen briefly. Keep the phone or tablet unlocked until the command confirms removal of both temporary apps. The regular Playwright suite, CI and worktree setup never launch this test.

## First run

1. Install Xcode with support for the device's OS and install XcodeGen (`brew install xcodegen`). The host uses the iOS 18.4 or later WebKit file selection API.
2. Pair the device in Xcode. A cable or an existing wireless pairing works. Enable **Settings → Privacy & Security → Developer Mode** and **Settings → Developer → Enable UI Automation** if needed. Approve any prompt to allow UI automation. Safari Web Inspector and Remote Automation can stay off.
3. Use an Apple Development identity with an existing development profile covering this device and the temporary bundle IDs. The command uses a different suffix each run, so a wildcard development profile works. It does not request account changes, device registration or provisioning updates.
4. Follow the [test setup](../README.md#setup) for Node, Python, NumPy and both native references. Build them with `./scripts/build-upstream.sh` and `./scripts/build-native.sh`. The device suite needs no browser download, web server or network hosting.
5. Set `IOS_TEAM` to the ten-character Apple development team ID. To use the Codex action without setting a shell variable each time, save that ID in this checkout's ignored cache.

```sh
mkdir -p tests/.cache/ios
printf '%s\n' "$IOS_TEAM" > tests/.cache/ios/team
```

The environment variable takes precedence. Clearing the cache also clears the saved ID. If multiple physical devices are available, specify one by exact name or UDID.

```sh
IOS_DEVICE="My iPhone" npm --prefix tests run test:ios
```

## What runs

The runner checks `dist/discpress.html` against the sources with `scripts/check-dist.sh`. After app changes, [assemble the current page](../../CLAUDE.md#working-in-claude-code) first. It generates private copies of synthetic fixtures, computes reference SHA-256 hashes with the native engine’s balanced preset, verifies the CHDs and checks both disc hashes against stock chdman, then builds a temporary Xcode project. The signed app loads the unchanged HTML locally in WKWebView. The runner checks the HTML hash in the build and on each device launch.

| Case | What must pass |
|---|---|
| CD | Choose the synthetic CUE and BIN, create a CHD, verify and download it. Compare the downloaded bytes with the native reference by SHA-256. |
| DVD recovery | Convert and verify the synthetic 127 MiB DVD, close the app, relaunch it and download the previously unsaved result. Compare its SHA-256 with the native reference. |
| Mixed queue | Confirm two ready jobs and a missing track. Tap the missing-file shortcut and check that **Add missing files** is reachable. |

Each case starts with fresh website data in the temporary host. Only the DVD relaunch keeps the previous session. The host supplies fixture URLs to WebKit, dismisses the viewer tip and uses the test setting `shareMax: 1` to route downloads into its own sandbox. It reports script errors, rejected promises, console errors and content policy violations. A wrong page, a missing result, or a mismatched native hash fails the run.

Use separate checks for Safari, Home Screen web apps, the system file picker, sharing to Files, cloud destinations and recovery from an interrupted conversion. These three cases cover the offline WebKit path and recovery of a **completed** result.

## Evidence and cleanup

The command prints a local directory under `tests/.cache/ios/run-*`. A successful device run includes `summary.json` (model, OS, hashes and conversion times), `trace.jsonl`, `screens/`, `Tests.xcresult` and `xcodebuild.log`. Times run from tapping Create CHD to the completed state. They are single observations and exclude verification and export. Keep raw Xcode results, logs and screenshots local because they can include device details.

The runner attempts to remove only this run's host and XCUITest runner, including after a failed test. If disconnection prevents cleanup, reconnect and check for the exact bundle ID printed after `Starting XCUITest` and its `.tests.xctrunner` companion in Xcode's Devices and Simulators window. Remove only those temporary bundles. For an automation timeout, check the unlock state and **Enable UI Automation** before retrying.

To compile the test targets without connecting a device or signing, use the following command. A successful build alone provides no device test results.

```sh
npm --prefix tests run test:ios -- --build-only
```

Run `node --test tests/ios/validation.test.js` on any development machine to check device selection and result validation with synthetic records. CI runs only these portable checks for the iOS harness.
