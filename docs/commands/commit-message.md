# The commit-message command

`commit-message` is the `commit-msg` hook of a repository whose commits follow
[Conventional Commits](https://www.conventionalcommits.org). Every repository
that installs `@gokayo43/dev-config` has it, and it reads no configuration. The
hook goes in `lefthook.yml`:

```yaml
commit-msg:
  commands:
    message:
      run: bunx --no-install commit-message {1}
```

## What it refuses

It reads the first line of the message. The names are commitlint's.

| Rule                | It refuses a first line that                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `type-empty`        | does not read as `type: subject` or `type(scope): subject`, either with a `!` before the colon                       |
| `type-enum`         | has a type other than `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` or `test` |
| `type-case`         | has a type that is not in lower case                                                                                 |
| `subject-empty`     | has nothing after the type, the colon and the space                                                                  |
| `subject-full-stop` | ends with a full stop; three of them pass                                                                            |
| `header-max-length` | is longer than 100 characters                                                                                        |
| `header-trim`       | starts or ends with a space                                                                                          |

Two more rules warn and refuse nothing. `body-leading-blank` asks for a blank
line under the first line, and `footer-leading-blank` for one above the first
line that reads as a footer, such as `Refs: #12`. A line of the body that opens
with one word and a colon reads as a footer too.

A first line that git, GitHub or `npm version` writes passes unread: a merge of
a branch, a tag or a pull request, a `Revert "…"` or `Reapply "…"`, an `amend!`,
`fixup!` or `squash!`, and a bare version such as `v1.2.3`. `Merge commit '…'`,
which git writes for a merge by hash, is refused, so such a merge needs a
message of its own. A message with nothing in it passes, since git refuses it
itself. Lines that start with `#` are comments, whatever `core.commentChar`
says.

## What it prints

Each broken rule on a line of stderr. Where the cure is certain, one more line
gives the first line as it should read: a space too many or too few, a full
stop, or a type in capitals.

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
