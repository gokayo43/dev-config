# shellcheck shell=bash
# The shellcheck binary, verified and ready to run, for everything in this house
# that is shell. Sourced, not run: it leaves it at $SHELLCHECK, and the source
# fails when the fetch did.
#
# The line above is a directive and this one is prose. The tool tells them apart
# by the first word of the comment, so no line here may open with its name —
# one that does is read as a directive and refused as unparseable.
#
# The pin lives beside the fetch rather than at each call site. There are two
# callers — the shell-scripts gate over a repo's tracked
# scripts, and this repo's own pass over the scripts inlined in its composite
# actions — and a version written out twice is a version that drifts. Why it is
# pinned at all is docs/gates/shell-scripts.md, under "Which shellcheck".
#
# renovate: datasource=github-release-attachments depName=koalaman/shellcheck
SHELLCHECK_VERSION=v0.12.0
SHELLCHECK_SHA256=11b3672390576d2dc9d7172d52d51a90f917100b07e0f840a1a96bcc6bc9294e
# renovate: datasource=github-release-attachments depName=koalaman/shellcheck
SHELLCHECK_ARM64_VERSION=v0.12.0
SHELLCHECK_ARM64_SHA256=67c620344c90f87fe229844d537bc45499c9e6bb93efeb136d0ccf05b6f51aed

# shellcheck source=.github/actions/_lib/pinned-tool.sh
. "$(dirname "${BASH_SOURCE[0]}")/pinned-tool.sh"

shellcheck_build=x86_64
if [ "$(uname -m)" = aarch64 ]; then
  shellcheck_build=aarch64 SHELLCHECK_VERSION=$SHELLCHECK_ARM64_VERSION SHELLCHECK_SHA256=$SHELLCHECK_ARM64_SHA256
fi
pinned_tool "$RUNNER_TEMP" \
  "https://github.com/koalaman/shellcheck/releases/download/${SHELLCHECK_VERSION}/shellcheck-${SHELLCHECK_VERSION}.linux.${shellcheck_build}.tar.gz" \
  "$SHELLCHECK_SHA256" "shellcheck-${SHELLCHECK_VERSION}/shellcheck" || return

SHELLCHECK="$RUNNER_TEMP/shellcheck"
export SHELLCHECK
