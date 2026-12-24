#!/usr/bin/env bash
# Runs several root checks in one CI job. A failure does not keep the later ones
# from running, so one run shows everything that is broken.
# usage: run-checks.sh <name>...   runs `npm run check:<name>` for each
set -uo pipefail

if (($# == 0)); then
  echo "::error::run-checks.sh needs the name of at least one check"
  exit 1
fi

failed=()
for name in "$@"; do
  echo "::group::check:$name"
  start=$SECONDS
  npm run "check:$name" || failed+=("$name")
  echo "::endgroup::"
  echo "check:$name took $((SECONDS - start))s"
done

if ((${#failed[@]})); then
  echo "::error::Failed: ${failed[*]}"
  exit 1
fi
