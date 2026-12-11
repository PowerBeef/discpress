#!/usr/bin/env bash
# Offline decision tests only. Both git and gh below are local stubs.
set -euo pipefail
source "$(dirname "$0")/release-guards.sh"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$temp"
GITHUB_SHA=newest GITHUB_REPOSITORY=example/project TAG=v2.0.1 DEFAULT_BRANCH=main SHA=approved
git() {
  case "$*" in
    *refs/tags/v2.0.0*) echo old ;;
    *draft-target*) echo approved ;;
    *) return 1 ;;
  esac
}
[[ $(release_commit v2.0.0 draft-target) == old ]]
[[ $(release_commit "$TAG" draft-target) == approved ]]
[[ $(release_commit "$TAG" "") == newest ]]
if check_release_version v1.9.0 2>/dev/null; then exit 1; fi
echo 2.0.1 >VERSION
check_release_version "$TAG"
if check_release_version v2.0.2 2>/dev/null; then exit 1; fi

gh() {
  case "$1 $2" in
    "api --method")
      if [[ "$*" == *"head_sha=approved "* && "$*" == *"branch=main "* &&
            "$*" == *"event=$event_on_server "* && "$*" == *"status=success "* ]]; then
        echo 1
      else echo 0; fi ;;
    "release view") printf '%s\n' "$server_names" ;;
    "release download")
      if [[ "$*" == *"discpress.html.sha256 "* ]]; then echo "$server_checksum"; else printf %s "$body"; fi ;;
    *) return 1 ;;
  esac
}
for event_on_server in push workflow_dispatch; do check_release_ci; done
event_on_server=pull_request
if check_release_ci 2>/dev/null; then exit 1; fi
event_on_server=push
if DEFAULT_BRANCH=other check_release_ci 2>/dev/null; then exit 1; fi
if SHA=other check_release_ci 2>/dev/null; then exit 1; fi

body=page
DIGEST=$(printf %s "$body" | sha256sum | cut -d' ' -f1)
server_names=$'discpress.html\ndiscpress.html.sha256'
server_checksum="$DIGEST  discpress.html"
[[ $(release_download_current) == yes ]]
[[ $(body=wrong release_download_current) == no ]]
[[ $(server_checksum=wrong release_download_current) == no ]]
[[ $(server_names=discpress.html release_download_current) == no ]]
gh() { return 1; }
if release_download_current; then exit 1; fi
echo 'Release guard checks passed'
