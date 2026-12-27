---
name: discpress-release
description: >-
  Guides preparing, executing, and verifying a Discpress release so the offline GitHub Release download and online
  GitHub Pages site ship byte-identically together via .github/workflows/release.yml. Use when preparing release
  notes, running pre-release checks, triggering a release, or verifying a published release.
---

# Discpress Release & Verification Workflow

Every Discpress release ships `dist/discpress.html` twice, **byte for byte**:
1. **Offline build:** `discpress.html` (plus `discpress.html.sha256`) attached to the GitHub Release (`releases/latest/download/discpress.html`).
2. **Online build:** `index.html` (plus `discpress.html.sha256` and `web/sw.js`, `web/manifest.webmanifest`, `web/*.png` copied flat into `_site/`) deployed to GitHub Pages (`https://powerbeef.github.io/discpress/`).

**Hard rules:**
- **Never** upload release assets by hand or deploy Pages outside `.github/workflows/release.yml`.
- **Always** get explicit user approval before merging to `main`, tagging, or triggering the release workflow.
- Tags must strictly match `vX.Y.Z` (no prereleases such as `v1.4.0-rc1`; `prepare` refuses them because every release becomes latest and goes online).

## Step 1: Pre-flight checks on `main`

1. Verify root `VERSION` matches `X.Y.Z` (without leading `v`). If bumping `VERSION`, re-assemble `dist/discpress.html` (`python3 scripts/extract-build.py --if-stale && python3 scripts/assemble.py`) and include both files in the same commit. Verify the approved change has reached `main` before releasing.
2. Verify local artifacts and repo hygiene:
   ```sh
   ./scripts/check-dist.sh
   ./scripts/check-licenses.sh
   ./scripts/engine-diff.sh --check
   ```
3. Optional release notes: if `.github/release-notes/<tag>.md` exists on `main`, `release.yml` uses it (and overwrites existing notes on re-run); otherwise GitHub auto-generates notes. Remind offline users to download `discpress.html` again (the offline file's CSP forbids update checks, while the online build's network-first service worker updates automatically on the next visit).
4. Resolve the release commit using the tag, draft or main precedence below. Confirm it belongs to `main`. Use `gh` or the GitHub connector to check **CI** on that exact SHA with the `push` event. If necessary, check for a successful `workflow_dispatch` run of `ci.yml` on that SHA. Inspect failed jobs and logs before proceeding. A green run on a different commit cannot satisfy this check.

## Step 2: Confirm & trigger `.github/workflows/release.yml`

After explicit approval for this release, dispatch the workflow once on `main`. Use **Actions → Release → Run workflow** or the following command with the approved tag.

```sh
gh workflow run release.yml --ref main -f tag=vX.Y.Z
```

*(Note: a pushed `v*` tag or manually published release forwards itself to `workflow_dispatch` on `main`, the only branch allowed to deploy to `github-pages`.)*

### How the 5-job atomic pipeline works

1. **`prepare`:** Validates `vX.Y.Z` format, picks the tag's commit (or existing draft's commit, or `main` HEAD), verifies it is an ancestor of `main` with a green `ci.yml` run, runs `scripts/check-dist.sh`, and packs `download` (`discpress.html` + `.sha256`) and `_site` (`index.html` + `.sha256` + flat `web/sw.js`, `web/manifest.webmanifest`, `web/*.png`).
2. **`release`:** Creates a **draft** release (or updates an existing release's notes/asset, replacing the assets if one is missing or the listed SHA-256 differs).
3. **`pages`** checks tags, releases and drafts with `scripts/newest-release.sh` immediately before deployment. Only the newest version updates GitHub Pages. Report a blocking newer draft to the user.
4. **`publish`:** Makes the draft public **only** after `pages` succeeds (or is skipped for an older tag), and marks it `latest` only if `pages` deployed it and it is still newest. Re-running recovers a draft at its original commit even if `main` moved on.
5. **`verify`:** Runs `scripts/check-release.sh latest --expect <sha256> --wait 900` when `latest=true` (waiting out Pages' 10-minute cache), or `scripts/check-release.sh <tag> --expect <sha256> --wait 900 --no-site` for an older tag.

## Step 3: Post-release verification

Follow the dispatched run through the verify job. Use `gh` or the GitHub connector for job status and logs.
For an independent check, use the SHA-256 digest reported by the prepare job for the selected release commit.
For the latest release, run `./scripts/check-release.sh latest --expect "$digest"`.
For an older release, run `./scripts/check-release.sh "$tag" --expect "$digest" --no-site`.
The daily `release-check.yml` compares the latest download, site and checksums.
