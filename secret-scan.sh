#!/bin/sh
# Scans for secrets: what is staged, every commit with `--history`, or with
# `--since <commit>` every commit HEAD has and that one does not. Ends with 0
# only when gitleaks read all of it and found nothing.
#
# gitleaks reads what git prints. It passes what it cannot parse as nothing to
# scan, and once git writes a word to stderr, a warning included, it drops its
# findings and ends with 0 (probed, gitleaks 8.30.1 and git 2.47.3). So the
# settings that change what git prints are held here, and an error gitleaks logs,
# a git that did not end well, which gitleaks passes over too, or a scan that
# read nothing where lines were added fails the command.
#
# Still unread: UTF-16, whose letters stand a NUL apart, whatever is compressed
# or encrypted, and files gitleaks' own rules skip by path, such as images.
set -u
# Either can name a set of rules that finds nothing.
unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML

fail() {
  echo "secret-scan: this was no clean scan, so it does not pass: $1" >&2
  exit 2
}

case ${1-} in
  '') option=--staged && set -- diff --staged ;;
  # gitleaks leaves out by itself a file that took the place of a symlink. By
  # itself git shows nothing for a merge; --remerge-diff shows what a person
  # changed in one beyond what git made of it, such as a resolved conflict.
  --history)
    option="--log-opts='--all --full-history --remerge-diff --diff-filter=d'"
    set -- log --all --full-history --remerge-diff --format=
    ;;
  # The commit as an id, since gitleaks takes the words apart by itself.
  --since)
    since=$(git rev-parse --verify --quiet --end-of-options "${2-}^{commit}") \
      || fail "--since needs a commit of this repository, and got \"${2-}\""
    several=$(git rev-list --min-parents=3 --max-count=1 "$since..HEAD") \
      || fail "git could not list the commits after $since"
    [ -z "$several" ] \
      || fail "$several merges more than one branch at once, and git does not show what was typed in such a merge: merge them one by one"
    option="--log-opts='--full-history --remerge-diff --diff-filter=d $since..HEAD'"
    set -- log --full-history --remerge-diff --format= "$since..HEAD"
    ;;
  *) fail "$1 is not an option of it, only --history and --since are" ;;
esac

# --attr-source, new in git 2.41, is what leaves every .gitattributes unread, and
# it wins over a GIT_ATTR_SOURCE. .git/info/attributes is read all the same.
empty=$(git hash-object -t tree /dev/null)
git --attr-source="$empty" rev-parse --git-dir > /dev/null \
  || fail "it needs a git repository and git 2.41 or newer"
attributes=$(git rev-parse --git-path info/attributes)
if grep -Eqs '^[^#]*[[:space:]][-!]?(diff|binary)([=[:space:]]|$)' "$attributes"; then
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
    -c log.showRoot=true \
    "$@"
}

# The git that gitleaks finds: git itself, which leaves behind how it ended.
SECRET_SCAN_GIT=$(command -v git)
SECRET_SCAN=$(mktemp -d) || fail "it could make no temporary folder"
export SECRET_SCAN_GIT SECRET_SCAN
trap 'rm -rf "$SECRET_SCAN"' EXIT
trap 'exit 2' HUP INT TERM
cat > "$SECRET_SCAN/git" << 'GIT'
#!/bin/sh
"$SECRET_SCAN_GIT" "$@"
status=$?
case " $* " in *' -U0 '*) echo "$status" > "$SECRET_SCAN/ended" ;; esac
exit "$status"
GIT
chmod +x "$SECRET_SCAN/git"

said=$(held -c alias.secret-scan="!PATH=\"\$SECRET_SCAN:\$PATH\" gitleaks git $option --redact --no-banner --no-color ." secret-scan 2>&1)
status=$?
printf '%s\n' "$said" >&2
error=$(printf '%s\n' "$said" | sed -n 's/^[0-9:]*[AP]M ERR //p' | head -n 1)
[ -z "$error" ] || fail "$error"
[ "$status" -eq 0 ] || exit "$status"
ended=$(cat "$SECRET_SCAN/ended" 2> /dev/null)
[ "$ended" = 0 ] || fail "git did not finish (${ended:-no exit status}), so gitleaks read part of it at most"
case $said in
  *'scanned ~0 bytes'*)
    added=$(held "$@" --numstat | awk '$1 > 0 { some = 1; exit } END { print some ? "some" : "none" }')
    [ "$added" = none ] || fail "lines were added and gitleaks read none"
    ;;
esac
