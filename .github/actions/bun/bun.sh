#!/usr/bin/env bash
# What action.yml says of this. It fails only on a version it cannot hand on;
# whatever goes wrong with the registry ends with 0 and one line, and leaves
# setup-bun to fetch from GitHub.
#
# BUN_REGISTRY and BUN_REGISTRY_SECONDS are this script's alone, and action.yml
# sets neither: the suite points them at a server of its own with a short limit,
# and a run on a throwaway branch can set BUN_REGISTRY to an address that refuses
# to see the second road taken.
set -euo pipefail

if [ -n "$INPUT_BUN_VERSION" ]; then
  version=$INPUT_BUN_VERSION from="bun-version"
else
  # jq, as nightly-issue.yml uses on the same runners; no Bun is here yet.
  version=$(jq -r '.packageManager // "" | ltrimstr("bun@")' package.json) from="packageManager in package.json"
fi
if ! [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::$from asks for Bun '$version', which is not three plain numbers such as 1.4.4, and setup-bun would ask GitHub to resolve it"
  exit 1
fi
echo "version=$version" >> "$GITHUB_OUTPUT"

bin=$HOME/.bun/bin
answers() { [ "$("$1" --version 2> /dev/null)" = "$version" ]; }

if answers "$bin/bun"; then
  echo "Bun $version is in $bin already"
  exit 0
fi
if [ "$(uname -sm)" != "Linux x86_64" ]; then
  echo "npm's registry is read for Linux on x64 alone, so setup-bun fetches Bun $version from GitHub"
  exit 0
fi

# The build setup-bun picks from GitHub on the same machine.
package=bun-linux-x64
grep -qw avx2 /proc/cpuinfo || package=bun-linux-x64-baseline

# Into a file of this run's own in the same folder, and to its name by rename, so
# a job that runs the Bun there now keeps it whole and none ever meets half a file.
# In a subshell, whose trap removes that file and nothing else whatever fails.
fetched() (
  partial=
  trap '[ -z "$partial" ] || rm -f "$partial"' EXIT
  mkdir -p "$bin" \
    && partial=$(mktemp "$bin/.bun.XXXXXX") \
    && curl --fail --silent --show-error --connect-timeout 5 --max-time "${BUN_REGISTRY_SECONDS:-20}" \
      "${BUN_REGISTRY:-https://registry.npmjs.org}/@oven/$package/-/$package-$version.tgz" \
    | tar -xzO package/bin/bun 2> /dev/null > "$partial" \
    && chmod 755 "$partial" \
    && answers "$partial" \
    && mv -f "$partial" "$bin/bun"
)
if why=$(fetched 2>&1); then
  echo "Bun $version came from npm's registry"
else
  why=${why%%$'\n'*}
  echo "Bun $version did not come from npm's registry (${why:-its package held no Bun that answers $version}), so setup-bun fetches it from GitHub"
fi
