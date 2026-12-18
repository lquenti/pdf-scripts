#!/usr/bin/env bash
# Builds every book: runs "npm run build" in each *-pdf folder.
# Carries on if one fails, and exits 1 at the end in that case.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

build() (
  set -e
  # Fetch only missing sources, so a checked-out revision is never changed.
  git submodule status -- "$1" | while read -r commit path _; do
    if [[ $commit == -* ]]; then git submodule update --init -- "$path"; fi
  done
  cd "$1"
  if [[ ! -e node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
    npm ci
  fi
  npm run build
)

results=()
status=0
for dir in *-pdf/; do
  dir=${dir%/}
  echo "==> $dir"
  # Not "if build": that would switch off "set -e" inside it.
  build "$dir"
  # shellcheck disable=SC2181
  if [[ $? -eq 0 ]]; then
    results+=("ok      $dir")
  else
    results+=("FAILED  $dir")
    status=1
  fi
done

echo
printf '%s\n' "${results[@]}"
exit "$status"
