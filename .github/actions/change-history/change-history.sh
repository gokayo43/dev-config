#!/usr/bin/env bash
# What action.yml says of this, for the merge GitHub makes of a pull request and
# its base branch: its first parent is the base branch, its second the pull
# request's last commit.
set -euo pipefail

if [ "$(git rev-parse HEAD)" != "$GITHUB_SHA" ] || ! git rev-parse --quiet --verify HEAD^2 > /dev/null; then
  echo "::error::HEAD is not the merge GitHub made of this pull request, so what it brings cannot be told: check out the event's own commit, with fetch-depth: 2"
  exit 1
fi

# In the environment and not in a file or an argument, so it ends with this step.
GIT_CONFIG_COUNT=1
GIT_CONFIG_KEY_0=http.$GITHUB_SERVER_URL/.extraheader
GIT_CONFIG_VALUE_0="AUTHORIZATION: basic $(printf 'x-access-token:%s' "$INPUT_GITHUB_TOKEN" | base64 --wrap=0)"
echo "::add-mask::${GIT_CONFIG_VALUE_0##* }"
export GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0

# Neither fetch starts git's maintenance, which goes on in the background with
# this environment after the step has ended.
fetch=(fetch --quiet --no-tags --no-auto-maintenance --no-write-fetch-head)

# Every commit, so that a merge base and a range are what the full history makes
# them. In a repository of its own, whose objects the checkout reads beside its
# own from the end of this step: a checkout that fetched without files itself
# would ask its remote, in every later step and without a token, for whatever it
# does not find.
commits=$(git rev-parse --absolute-git-dir)/change-history
git init --quiet --bare "$commits"
git -C "$commits" remote add origin "$(git remote get-url origin)"
git -C "$commits" "${fetch[@]}" --filter=tree:0 origin "$GITHUB_SHA"

# What git's own merge of these starts from, which the scan makes again to see
# what a person changed in it. Of several bases git merges those first, the last
# with the one before it, and so on.
bases() {
  local found at
  mapfile -t found < <(git -C "$commits" merge-base --all "$@")
  ((${#found[@]})) || return 0
  printf '%s\n' "${found[@]}"
  for ((at = 0; at < ${#found[@]} - 1; at++)); do
    bases "${found[at]}" "${found[@]:at+1}"
  done
}
read_by_the_scan() {
  local brought=$GITHUB_SHA^1..$GITHUB_SHA
  git -C "$commits" rev-list --parents "$brought" | tr ' ' '\n'
  git -C "$commits" rev-list --parents --min-parents=2 --max-parents=2 "$brought" \
    | while read -r _ ours theirs; do bases "$ours" "$theirs"; done
}

# Fetched into the checkout while it is still shallow. It then tells the server of
# the merge and its two parents, which it has with every file, and of nothing
# before them, so the server sends only the files that those do not have. Asked
# for by their root trees, since the checkout does not have the commits.
read_by_the_scan | sort -u \
  | git -C "$commits" log --no-walk --stdin --format=%T | sort -u \
  | git "${fetch[@]}" --negotiation-tip=HEAD --stdin origin

printf '%s\n' "$commits/objects" >> "$(git rev-parse --git-path objects/info/alternates)"
rm "$(git rev-parse --git-path shallow)"

# The base branch as the merge has it. It may have moved since, to a commit
# whose files are not here.
git update-ref "refs/remotes/origin/$GITHUB_BASE_REF" HEAD^1
