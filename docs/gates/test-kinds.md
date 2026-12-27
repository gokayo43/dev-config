# Test kinds

`test-kinds` keeps a repository's new tests in the new way while the old ones
are still there. A new test file is named for what it is, loads nothing its kind
may not load, makes no page without a browser, and takes no longer than its kind
may. The repository lists the places whose tests are still made the old way, and
that list only gets shorter.

```
::error file=tests/parts/price.test.ts,line=2::reach: tests/parts/price.test.ts -> mysql2. It is the database client; it is reached by tests/parts/price.test.ts -> src/client.ts -> mysql2. Break the chain at the import that does not belong in it, or take its type alone.
```

## Running it

The repository runs it itself, as a step of its pull request check. There is no
composite action and no input of the shared check workflow.

```sh
bun run test-kinds                     # npx test-kinds, in a repository without Bun
bun run test-kinds --base origin/main  # against where the branch and that commit part
```

It runs under Node from 22.18 and under Bun, on Linux and on Windows. It needs
`git` on the PATH, a `tsconfig.json` at the root, and `oxc-parser`, an optional
peer that the repository names in its own `package.json`.

| Status | When                                                                                                                                              |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0      | nothing is refused                                                                                                                                |
| 1      | a test file, the list of old places or another entry of the settings is refused                                                                   |
| 2      | it could not judge: an argument, `tsconfig` or settings it cannot read, no parser, a clone too shallow to hold the base, or a base it cannot find |

It judges the files git tracks, as they are on disk, so a new file counts once it
is added to git. `--base` and the checkout's `fetch-depth` are as for
[`architecture`](architecture.md#running-it). It reads only the files the new
tests load.

The time of a test is not in its text, so a second call holds the new files of
one kind to it. It belongs at the end of the lane that ran them, in the same job:

```sh
bun test --reporter=junit --reporter-outfile=db.xml tests/parts
bun run test-kinds --times --kind database db.xml --all -- \
  bun test --reporter=junit --reporter-outfile={report} ./{file}
```

It takes every report the lane wrote. `--all` also refuses a new file of the kind
that is in none of them, so that a file no lane runs is found, and one that threw
while it loaded with it. It ends with the same statuses, and 2 also stands for a
report it cannot read and a run after `--` that fails. That run starts without a
shell, so on Windows it names a program and no `.cmd` file such as `npx`. The
`./` before `{file}` is for Bun, which takes a bare path for a piece of text and
runs every file whose path holds it.

## Which files

A **test file** is a source file whose name holds `.test.` or `.spec.` right
before its extension, outside the places `walks` names. One that `old` does not
name is **new**, and has one of four names:

| Name                                     | Kind                                                         | Time |
| ---------------------------------------- | ------------------------------------------------------------ | ---- |
| `<capability>.test.ts`                   | rule: a plain function handed its facts                      | 1 s  |
| `<capability>.db.test.ts`                | database                                                     | 5 s  |
| `<capability>.browser.test.ts` or `.tsx` | browser                                                      | 10 s |
| `<capability>.check.test.ts`             | check: starts another program, or reads the whole repository | 10 s |

`<capability>` holds no dot. Any other name is refused.

A check is about the repository and its machine, such as a deploy script, the
compiler or a rule over every file. It waits for programs, so its times say nothing
about those of the rules. The lane that runs a repository's first check file therefore
gets a step of its own, `--times --kind check`: without it nothing holds a check to its
time. One that needs the database is a database test.

## The settings

`test-kinds.json` at the repository's root:

```json
{
  "walks": ["e2e/"],
  "places": ["tests/parts/"],
  "old": ["tests/integration/orders/", "tests/unit/"],
  "never": {
    "rule": [
      { "file": "src/db/client.ts", "why": "it opens the database" },
      { "package": "mysql2", "why": "it is the database client" }
    ],
    "database": [
      { "file": "src/index.ts", "why": "it is the whole server", "except": ["tests/parts/rights/"] }
    ]
  },
  "slower": {
    "tests/parts/stock/year-count.db.test.ts": { "seconds": 8, "why": "it counts a year of stock" }
  }
}
```

A path takes the [patterns of the architecture gate](architecture.md#the-map): a
folder, which ends in `/`, a file, or a glob. A key the check does not know ends
it with 2.

- `walks` are the walks through the running program, which are of no kind.
- `places` are where new tests stand. A test there is new whatever `old` says, so
  `old` may name the whole folder around it, and a new test anywhere else is
  refused. Without it a new test may stand anywhere `old` does not name.
- `old` is where the tests are still made the old way. It holds one pattern a
  line, sorted, since many branches take lines out of it at once. Without it
  every test is new.
- `never` is what no test of a kind may load. A check is held to what is written for
  `rule`, until `check` has a list of its own. An entry names a `file` or a
  `package`, and says `why`. `except` names the test files it does not hold for.
  A `package` covers what lies under it: `@radix-ui` is every package of that
  scope, `node:fs` is also `fs`, and `node:*` is every module of Node's by either
  name. `but` names what lies under it and may be loaded all the same:
  `{ "package": "@prisma/client", "but": ["@prisma/client/runtime/library.js"], "why": "…" }`.
- `slower` gives one file a limit of its own, and says `why`. One that stays
  under its kind's limit all the same is told in a notice, and refused by
  nothing.

## The rules

| Rule       | Refuses                                                                                                                                                                                                                |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | a new test file with another name than the four                                                                                                                                                                        |
| `place`    | a new test file outside `places`, where the settings name those                                                                                                                                                        |
| `reach`    | a chain of run-time imports from a new test file to what `never` names for its kind, printed whole, the shortest one; and a chain to a place it cannot follow, from a test that an entry of `never` holds for          |
| `page`     | in every kind, a new test file that loads `jsdom`, `happy-dom` or a package under `@happy-dom/`, or asks for one by Vitest's `@vitest-environment` comment                                                             |
| `old`      | a test file that the base's `old` did not name: one a new pattern brings in, a new one written there, and a new-made test moved there                                                                                  |
| `walks`    | a test file that was no walk at the base: one a new pattern brings in, and one moved in among the walks                                                                                                                |
| `time`     | a new test file that takes a fifth longer than its kind may, or than `slower` gives it; and with `--all` one that no report holds                                                                                      |
| `settings` | a pattern in `walks` or `old`, a `file` in `never` or an `except` that matches nothing, a `package` that no `package.json` names and that is no module of the runtime's, and a `slower` for a file that is no new test |

**Time** counts what a file sets up, loads and runs together, for the whole file.
Bun's JUnit report holds that. Vitest's leaves out setup and loading, so a Vitest
lane writes its report with the reporter shipped here, and any other is refused:

```ts
reporters: ["default", ["@gokayo43/dev-config/test-kinds/vitest", { outputFile: "rules.xml" }]];
```

On a command line that is `--reporter=@gokayo43/dev-config/test-kinds/vitest` with
`--outputFile={report}`. How long Vitest takes to start a file's environment is
not counted.

A file over its limit runs once more by itself, with the command after `--`, where
`{file}` and `{report}` stand for the file and the report to write. The shorter
time counts, since beside others a file waits for the processor, and in a process
files share the first one pays for what all of them load. Without a command the
one time stands.

A file is refused from a fifth over its limit. One between the two passes, and the
run names it in a notice, `near its limit: <file> took 1.04 seconds, and this rule
test has 1`, for whoever makes such files faster.

`reach` counts what is there as the program runs, `import()` and `require` with
it, through aliases and files that hand names on. A type is erased, and counts
for nothing. An import with nothing used of it, or with `type` before each name,
counts where the compiler leaves it standing: in a JavaScript file, and in every
file where `tsconfig.json`, or a config it extends, sets `verbatimModuleSyntax`.
There `import type` is what takes a type alone. A chain ends where the check
cannot follow it at a file that does not parse, an import that lands on no file
git tracks, and an `import()` or `require` whose module is worked out as the
program runs. These are let be out of every new test's reach, and in the reach of
one that no entry of `never` holds for, since they hide nothing there but a page
made without a browser.

**`old` and `walks` only shrink.** Both are held against the lists at the merge
base of HEAD and the base. A pattern may be written finer, and a file may move
where git sees a rename. A new walk is let in where `walks` named walks already,
and no other folder can be added, so the first settings name every folder the
walks are in. Where the base has no `test-kinds.json`, the lists are first ones
and free. Where the base's own file cannot be read, name an earlier commit with
`--base`.

## Not seen

- what a package loads itself: where a package brings in Next.js, `never` names
  that package too
- a package of the same repository, imported by its package name
- what the runner loads beside the test, such as a preload or a setup file, and a
  page environment set in the runner's own settings
- `vi.importActual`, `import.meta.glob`, a module a worker loads by its address,
  and a `createRequire` kept under another name than `require`
- a test the runner finds by another name, such as `price_test.ts` under Bun
- a new file written straight into a place `walks` names, which may be a test and
  no walk
