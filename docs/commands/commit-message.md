# The commit-message command

`commit-message` is the `commit-msg` hook of a repository whose commits follow
[Conventional Commits](https://www.conventionalcommits.org). Every repository
that installs `@gokayo43/dev-config` has it, and it reads no configuration. The
hook goes in `lefthook.yml`:

```yaml
commit-msg:
  commands:
    message:
      run: bunx --no-install commit-message '{1}'
```

In a linked worktree git hands over a full path, under the main checkout's
`.git`. Without the quotes, a space in that path splits it, and every commit is
refused.

## What it refuses

It reads the first line of the message. The names are commitlint's.

| Rule                | It refuses a first line that                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `type-empty`        | does not read as `type: subject` or `type(scope): subject`, either with a `!` before the colon                       |
| `type-enum`         | has a type other than `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` or `test` |
| `type-case`         | has a type that is not in lower case                                                                                 |
| `subject-empty`     | has nothing after the type, the colon and the space                                                                  |
| `subject-full-stop` | ends with a full stop; three of them pass                                                                            |
| `header-max-length` | is longer than 100 characters, of which most emoji count as two                                                      |
| `header-trim`       | starts or ends with a space                                                                                          |

Two more rules warn and refuse nothing. `body-leading-blank` asks for a blank
line under the first line, and `footer-leading-blank` for one above the first
line that reads as a footer, such as `Refs: #12`. A line of the body that opens
with one word and a colon reads as a footer too.

A first line that a tool writes passes unread:

- `Merge pull request …`, `Merge branch …`, `Merge tag …`,
  `Merge remote-tracking branch …`, and any `Merge … into …`;
- `Merged … in …`, `Merged … into …`, `Merged PR …: …`, `Automatic merge …` and
  `Auto-merged … into …`;
- `Revert …` and `Reapply …`, also in lower case;
- `amend!`, `fixup!` and `squash!`;
- a bare version, such as `1.2.3` or `v1.2.3`.

Two lines git writes are refused: `Merge commit '…'`, for a merge by hash, and
`Merge branches 'a' and 'b'`, for a merge of several, unless either ends in
`into` and a branch, as git writes it outside the default branch. Such a merge
needs a message of its own.

The command judges what git will commit. After an editor, git drops the lines
that start with `#` and everything under the scissors line, so the command
does not read them, whatever `core.commentChar` says. A message that no editor
opened, as with `-m`, `-F` or `--no-edit`, keeps those lines, so
`git commit -m "#12 add a filter"` is refused. git tells the hook which of the
two it is by setting `GIT_EDITOR` to `:` where there was no editor. An explicit
`--cleanup` or `commit.cleanup` does not reach the hook, and neither does an
editor that is itself `:`.

A message with nothing left in it passes. git refuses it itself, unless
`--allow-empty-message` was given.

## What it prints

Each broken rule on a line of stderr. One more line gives the corrected first
line, where it then breaks no rule. The command corrects four things:

- spaces at either end, and before the colon;
- a type in capitals;
- a space left out after the colon of a type with a scope or a `!`. After a bare
  type it offers nothing, since `build:web` may be a name;
- one full stop after a word, a number, a bracket or a quote. After `..` or
  `../..` it offers nothing. It cannot tell an abbreviation, so `etc.` becomes
  `etc`.

```
commit-message: error type-case: the type `Fix` is not in lower case
commit-message: error type-enum: `Fix` is not one of the types build, chore, ci, docs, feat, fix, perf, refactor, revert, style, test
commit-message: write instead: fix: count each season once
```

| Status | When                                                |
| ------ | --------------------------------------------------- |
| 0      | the message passes, with or without a warning       |
| 1      | a rule refuses it                                   |
| 2      | the message file is not named, or it cannot be read |

## Moving a repository from commitlint

1. Move the `@gokayo43/dev-config` pin to a version that has the command.
2. Replace the `commitlint --edit {1}` command of `lefthook.yml` by the hook
   above.
3. Delete `commitlint.config.mjs`, and its name wherever another file lists it.
4. Remove `@commitlint/cli` and `@commitlint/config-conventional` from the
   manifest, then install.

The rules are those of `@commitlint/config-conventional` with `subject-case`,
`body-max-line-length` and `footer-max-line-length` switched off. A repository
whose commitlint configuration says something else would lose that.
