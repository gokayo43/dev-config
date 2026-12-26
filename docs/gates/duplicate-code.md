# Duplicate code

A pull request that pastes a block already in the repo, or pastes its own block
twice, passes every other gate here: the copy typechecks, lints and is covered
by the same tests as the original. Until this gate, a reviewer's eye was the
only thing that caught it. `duplicate-code` fails the run instead, and is
switched on with the `duplicate-code` input. The
[`duplicate-code` command](../commands/duplicate-code.md) runs the same gate
in a checkout, before a push.

```
::error file=src/discounts.ts,line=2::move the 15 normalised lines src/discounts.ts:2-16 shares with src/prices.ts:3-17 into one place both call, or keep the copy with `// duplicate-code-allow -- <reason>` on line 2 or the line above it
```

## What a clone is

A run of at least **twelve normalised lines** in a file this branch changed, at
least one of which this branch wrote, that also appears anywhere else in the
repo's source: in another file, or elsewhere in the same file. Elsewhere means
the two ranges do not overlap. A stretch whose lines repeat themselves, such as
rows of a table, is one self-repeating block: reported once, however many rows
it has, as two neighbouring periods, one of them holding the first line in the
stretch this branch wrote.

A **normalised** line is a line with its comments removed and every run of
whitespace collapsed to one space, and a line left blank by that is dropped.
Re-indenting, reformatting or re-commenting a copy therefore does not hide it.
Renaming its identifiers does, and that is deliberate: two implementations of
one decision that share no lines are a judgement about intent, which stays with
review.

Each clone is reported once, extended both ways to the longest run the two
places share, with both places as `file:first-last` and the run's length. Each
line of a changed file takes part in at most one reported clone with any one
other file, and in at most one with its own file. A new copy of a block that
already sits in two other files is therefore two refusals, one per file, and
four copies of one block pasted into one file are two, each pairing two of
them.

A block whose directive this branch wrote starts where the directive puts it,
so no run grows across that line in either direction. A directive already in
the tree marks nothing, so an old directive inside a block does not split a new
copy of it into halves too short to count.

## Which files

Source is every file git tracks ending `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` or
`.cjs`. Never a `.d.ts`, never anything under a `dist/` folder at any depth and
never anything under `node_modules`. A declaration file and a committed build
each hold a second copy of the code by design, and this repo commits its
`dist/`. Lockfiles and snapshots are outside by their extension.

Tracked, rather than every file git would keep as the other gates read: the
branch's side of a clone comes out of `git diff`, which never shows an
untracked file, so both sides are read from one population and a scratch copy
nobody committed is neither.

A symlink is not read. Its target is either another tracked file, read as
itself, or somewhere outside the checkout, which is not this repo's code. A
tracked `node_modules` path is never source, on the branch's side of a clone
either.

## Generated files

A file git marks `linguist-generated` is neither graded nor indexed: a branch
that regenerates one changed no source, and a hand-written copy of a block in
one is not refused for it. It is the attribute GitHub reads to fold a generated
file away in a pull request, so one marking serves both. A generator's output
repeats itself by design and is rewritten wholesale, so a directive written
into it would not survive the next run.

A repo marks its generated files in a committed `.gitattributes`, and the pin
move that turns this gate on is where the line goes:

```gitattributes
*.gen.ts linguist-generated=true
```

The marking that counts is the committed one. The gate asks git about the
committed tree from an empty git directory borrowing the repo's objects, with
the reader's config files and own attributes file (`core.attributesFile`) set
aside, so neither
the checkout's `.git/info/attributes` nor the reader's config can mark a file
CI would grade. (`check-attr --source=HEAD` alone still reads
`info/attributes`.)

## What "this branch" means

The same thing it means to [the mutation lane](mutation-lane.md), because both
read one diff, `.github/actions/_lib/change-set.ts`: the files the branch
changed against the base ref, which is the merge base with the branch a pull
request targets or the tip a push had before, and in each the lines it wrote.
Run as the command, the base ref is the merge base with the commit the
command is given.
The base ref has to be in the checkout, which `fetch-depth: 0` or
`change-history` gives it, and a shallow checkout is refused rather than read as
having no history.

A clone that was already in the tree before the branch is not the branch's,
and passes. A pull request that changed no source file is a pass that says so.

The diff is the base ref's tree against the commit checked out, never against
the working tree. The text a clone is searched in is read from the files on
disk, which in CI are that commit, so the command refuses a checkout with
uncommitted changes to tracked files rather than grade a tree that is neither.
The diff is asked from the same kind of empty git directory the generated
marking is, with every config file of the reader's set aside, the checkout's,
the global and the system one alike, so no clean filter, `info/attributes` line
or setting anybody made for themselves reaches it. A moved file's
lines are not the branch's, wherever in the repository the file came from and
however many files moved, so a file renamed from a name this gate does not read
brings its clones along unreported. Copies are not looked for, since a copied
file would arrive with no line written, the one change this gate exists to see.
The indent heuristic
is off, since it can slide a change onto lines the branch never wrote. And
`--text`, `--no-ext-diff`, `--no-textconv` and no reader's attributes file keep
a `-diff` marking, a NUL byte, an external diff driver or a text converter from
turning a file the branch wrote into "Binary files differ" with no lines at
all.

## Why twelve, and why it is not an input

A per-repo number is the first thing a red run asks for, and a floor every repo
can lower is a floor no repo has. Below twelve lines the matches are mostly what
any two files of a repo share by construction: measured on 2026-11-01 across
three consuming repos with every line counted as new, a six-line window found
951 clone pairs and a twelve-line one 152, most of those test setup blocks and
form fields copied whole. dev-config itself held none at twelve.

## Keeping a copy

A directive on the clone's first line, or on the line directly above it where
that line is a comment of its own. Above it is the shape every other directive
here takes:

```ts
// duplicate-code-allow -- the fixture mirrors the wire format
export const price0 = measure(0, "price");
```

A line between the directive and the block takes it out of reach, and so does a
directive anywhere further up. The failure names the line, and the hint in it
says "on line N or the line above it".

The directive is a comment. Spelled inside a string, it is data: it keeps
nothing, and suppression-hygiene does not ask it for a reason.

The directive keeps that clone for the run, and the gate's log names each clone
it kept with its reason. It counts only where this branch wrote the directive's
own line, so a directive somebody wrote on an older block licenses nothing new,
even once the branch edits that block.

The reason is owed, as for every other directive here.
[suppression-hygiene](suppression-hygiene.md) refuses a `duplicate-code-allow`
with no ` -- reason`, and this gate keeps the clone regardless, so one mistake
draws one diagnostic.
