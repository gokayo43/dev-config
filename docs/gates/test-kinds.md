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
is added to git. `--base` and the checkout's `fetch-depth: 0` are as for
[`architecture`](architecture.md#running-it). It reads only the files the new
tests load.

The time of a test is not in its text, so a second call holds the new files of
one kind to it. It belongs at the end of the lane that ran them, in the same job:

```sh
bun test --reporter=junit --reporter-outfile=db.xml tests/parts
bun run test-kinds --times --kind database db.xml --all -- \
  bun test --reporter=junit --reporter-outfile={report} {file}
```

It takes every report the lane wrote. `--all` also refuses a new file of the kind
that is in none of them, so that a file no lane runs is found, and one that threw
while it loaded with it. It ends with the same statuses, and 2 also stands for a
report it cannot read and a run after `--` that fails.

## Which files

A **test file** is a source file whose name holds `.test.` or `.spec.` right
before its extension, outside the places `walks` names. One that `old` does not
name is **new**, and has one of three names:

| Name                                     | Kind                                    | Time |
| ---------------------------------------- | --------------------------------------- | ---- |
| `<capability>.test.ts`                   | rule: a plain function handed its facts | 1 s  |
| `<capability>.db.test.ts`                | database                                | 5 s  |
| `<capability>.browser.test.ts` or `.tsx` | browser                                 | 10 s |

`<capability>` holds no dot. Any other name is refused.

## The settings

`test-kinds.json` at the repository's root:

```json
{
  "walks": ["e2e/"],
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
- `old` is the only list of places. It holds one pattern a line, sorted, since
  many branches take lines out of it at once. Without it every test is new.
- `never` is what no test of a kind may load. An entry names a `file` or a
  `package`, which covers what lies under it, and says `why`. `except` names the
  test files it does not hold for.
- `slower` gives one file a limit of its own. One that stays under its kind's
  limit all the same is told in a notice, and refused by nothing.

## The rules

| Rule       | Refuses                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`     | a new test file with another name than the three                                                                                                                   |
| `reach`    | a chain of run-time imports from a new test file to what `never` names for its kind, printed whole, the shortest one; and a chain to a place it cannot follow      |
| `page`     | in every kind, a new test file that loads `jsdom`, `happy-dom` or a package under `@happy-dom/`, or asks for one by Vitest's `@vitest-environment` comment         |
| `old`      | a pattern in `old` that names a test file the base's `old` did not, one that matches no test file, and a new test file in a place `old` names                      |
| `slower`   | an entry for a file that is no new test, and one without a `why`                                                                                                   |
| `time`     | a new test file that takes longer than its kind may, or than `slower` gives it; and with `--all` one that no report holds                                          |
| `settings` | a pattern in `walks`, a `file` in `never` or an `except` that matches nothing, and a `package` that no `package.json` names and that is no module of the runtime's |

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

`reach` counts what is there as the program runs, `import()` and `require` with
it, through aliases and files that hand names on. A type is erased, and counts
for nothing. A chain ends where the check cannot follow it at a file that does
not parse, an import that lands on no file git tracks, and an `import()` or
`require` whose module is worked out as the program runs. Out of every new test's
reach these are let be.

**`old` only shrinks.** It is held against the list at the merge base of HEAD and
the base. A pattern may be written finer, and a file may move where git sees a
rename. Where the base has no `test-kinds.json`, the list is a first one and
free.

## Not seen

- what a package loads itself: where a package brings in Next.js, `never` names
  that package too
- a package of the same repository, imported by its package name
- what the runner loads beside the test, such as a preload or a setup file, and a
  page environment set in the runner's own settings
- `vi.importActual`, `import.meta.glob`, a module a worker loads by its address,
  and a `createRequire` kept under another name than `require`
- a test the runner finds by another name, such as `price_test.ts` under Bun
- a pattern added to `walks`, which takes what it names out of the check
