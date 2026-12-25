#!/bin/sh
# Scans for secrets: what is staged, or every commit with `--history`. Ends with
# 0 only when gitleaks read all of it and found nothing.
#
# gitleaks reads what git prints. It passes what it cannot parse as nothing to
# scan, and once git writes a word to stderr, a warning included, it drops its
# findings and ends with 0 (probed, gitleaks 8.30.1 and git 2.47.3). So the
# settings that change what git prints are held here, and an error gitleaks logs
# or a scan that read nothing where lines were added fails the command.
#
# Still unread: UTF-16, whose letters stand a NUL apart, whatever is compressed
# or encrypted, and files gitleaks' own rules skip by path, such as images.
set -u

fail() {
  echo "secret-scan: this was no clean scan, so it does not pass: $1" >&2
  exit 2
}

case ${1-} in
  '') option=--staged && set -- diff --staged ;;
  --history) option='' && set -- log --all --full-history --format= ;;
  *) fail "$1 is not an option of it, only --history is" ;;
esac

# --attr-source, new in git 2.41, is what leaves every .gitattributes unread, and
# it wins over a GIT_ATTR_SOURCE. .git/info/attributes is read all the same.
empty=$(git hash-object -t tree /dev/null)
git --attr-source="$empty" rev-parse --git-dir > /dev/null \
  || fail "it needs a git repository and git 2.41 or newer"
attributes=$(git rev-parse --git-path info/attributes)
if grep -Eqs '[[:space:]][-!]?(diff|binary)([=[:space:]]|$)' "$attributes"; then
  fail "$attributes sets how git diffs a file, which can hide its lines"
fi

# git starts a textconv twice for each file, so it gets one that changes nothing
# only where a machine has set another. `-c` wins over every file and variable,
# and an alias hands it on to the git that gitleaks starts.
textconv=$(git config diff.default.textconv) && textconv=diff.default.textconv=cat
held() {
  GIT_ATTR_NOSYSTEM=1 git --attr-source="$empty" \
    -c color.diff=false \
    -c core.attributesFile=/dev/null \
    -c diff.default.binary=false \
    ${textconv:+-c "$textconv"} \
    -c diff.noprefix=false \
    -c diff.mnemonicPrefix=false \
    -c diff.srcPrefix=a/ \
    -c diff.dstPrefix=b/ \
    -c diff.submodule=short \
    "$@"
}

said=$(held -c alias.secret-scan="!gitleaks git $option --redact --no-banner --no-color ." secret-scan 2>&1)
status=$?
printf '%s\n' "$said" >&2
error=$(printf '%s\n' "$said" | sed -n 's/^[0-9:]*[AP]M ERR //p' | head -n 1)
[ -z "$error" ] || fail "$error"
[ "$status" -eq 0 ] || exit "$status"
case $said in
  *'scanned ~0 bytes'*)
    added=$(held "$@" --numstat | awk '$1 > 0 { some = 1; exit } END { print some ? "some" : "none" }')
    [ "$added" = none ] || fail "lines were added and gitleaks read none"
    ;;
esac
