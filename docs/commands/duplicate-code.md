# The duplicate-code command

`duplicate-code` runs [the duplicate-code gate](../gates/duplicate-code.md) in
a checkout, so a branch learns before it pushes what the gate's step in the
check workflow would say. It runs the gate's own module, the one the action
runs, and prints and exits as that step does. Every repository that installs
`@gokayo43/dev-config` has it:

```sh
bun run duplicate-code
bun run duplicate-code --base "$REVISION"
```

A repository that does not install the package runs the same file from a
checkout of dev-config, from inside the repository it grades:

```sh
bun --no-install <dev-config checkout>/duplicate-code.ts
```

It grades the project in the current directory, as the action grades the one
its `working-directory` names.

## What it compares with

It grades HEAD, the commit, against the merge base of HEAD with a base
revision. Uncommitted edits are not graded, as on GitHub, where the gate grades
the commit checked out.

- With `--base <revision>`, the base is that revision: anything git reads as a
  commit, a hash included.
- With no `--base`, or an empty one, the base is origin's default branch as
  this clone holds it, read through `refs/remotes/origin/HEAD`. A clone where
  that ref is unset is refused, and `git remote set-head origin --auto` sets it.

It never compares with `HEAD^`. After a merge of the default branch, `HEAD^`
would count everything that merge brought in as this branch's own lines.

The remote-tracking ref is as new as this clone's last fetch. Where HEAD holds a
default-branch commit that the ref does not, such as one merged by its hash, the
command counts that commit's lines as this branch's, and a clone they brought
in is refused here and not on GitHub. `git fetch origin` cures it, and so does
`--base` naming that commit.

## What it prints

The gate's own lines, as GitHub reads them off the step: a `::notice::` saying
what it did, and an `::error file=…,line=…::` naming both places of each clone
it refuses. A clone kept by a directive is listed with its reason.

| Status | When                                                                   |
| ------ | ---------------------------------------------------------------------- |
| 0      | the gate passes                                                        |
| 1      | the gate refuses a clone, or no base could be read                     |
| 2      | an argument it cannot read, such as an unknown flag or a bare `--base` |

## Beside the check workflow

The gate that decides what lands stays the check workflow's step. The command
runs the gate's code at the version of this package the repository installed,
and the workflow runs it at the commit the workflow pins, so the two answer
alike where the two pins name one version.
