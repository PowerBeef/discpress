# Sourced from the workflow branch, including when the release targets an older commit.
release_commit() {
  local tag=$1 draft=$2
  if git rev-parse -q --verify "refs/tags/$tag^{commit}" >/dev/null; then
    git rev-parse "refs/tags/$tag^{commit}"
  elif [ -n "$draft" ]; then
    git rev-parse "$draft^{commit}"
  else
    echo "$GITHUB_SHA"
  fi
}

check_release_version() {
  if [ ! -f VERSION ] || [ "v$(cat VERSION)" != "$1" ]; then
    echo "::error::Expected $1 to match v plus VERSION at the selected commit" >&2
    return 1
  fi
}

check_release_ci() {
  local event ok
  for event in push workflow_dispatch; do
    ok=$(gh api --method GET "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs" \
      -f head_sha="$SHA" -f branch="$DEFAULT_BRANCH" -f event="$event" -f status=success \
      -f per_page=1 --jq '.total_count') || return 1
    if [ "$ok" -gt 0 ]; then return 0; fi
  done
  echo "::error::Run CI on $DEFAULT_BRANCH at $SHA before releasing" >&2
  return 1
}

# Print yes or no. A failed API call must abort the step before a replacement.
release_download_current() {
  local names checksum html
  names=$(gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name') || return 1
  if ! grep -Fxq discpress.html <<< "$names" || ! grep -Fxq discpress.html.sha256 <<< "$names"; then
    echo no
    return
  fi
  checksum=$(gh release download "$TAG" --repo "$GITHUB_REPOSITORY" -p discpress.html.sha256 -O -) || return 1
  html=$(set -o pipefail; gh release download "$TAG" --repo "$GITHUB_REPOSITORY" -p discpress.html -O - | sha256sum) || return 1
  if [ "$checksum" = "$DIGEST  discpress.html" ] && [ "${html%% *}" = "$DIGEST" ]; then echo yes; else echo no; fi
}
