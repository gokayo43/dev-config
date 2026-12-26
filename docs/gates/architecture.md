# Architecture

`architecture` holds a repository to one folder for each subject of its
program, imports that run one way, and each database table written by its owner
alone. The repository keeps a map of itself and a list of today's exceptions.
The gate refuses everything else, and the list only gets shorter.

```
::error file=src/desk/drop.ts,line=3::write: src/desk/drop.ts -> books. The table books is library's, and a table is written by its owner alone. Call a step of library that makes this change, and add the step where there is none.
```

## Running it

The repository runs it itself, as a step of its pull request check. There is no
composite action and no input of the shared check workflow. Its `package.json`
names the command under `scripts`:

```json
"architecture": "architecture"
```

Without that line `bun run architecture` runs the map file, since Bun takes a
file at the root before a command of a package. A map made with
`defineArchitecture` then says so and the run fails.

```sh
bun run architecture                     # npx architecture, in a repository without Bun
bun run architecture --base origin/main  # against where the branch and that commit part
bun run architecture --shrink            # rewrites the list without what no longer holds
bun run architecture --record            # writes a first list, or one for a map drawn finer
```

It runs under Node from 22.18 and under Bun, on Linux and on Windows. It reads
source with `oxc-parser`, an optional peer that the repository names in its own
`package.json`. `git` must be on the PATH.

| Status | When                                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0      | nothing is refused                                                                                                                                         |
| 1      | a finding is on no list, the map holds an error, or the list holds a line it may not                                                                       |
| 2      | it could not judge: an argument, map, `tsconfig`, schema or list it cannot read, no parser, a clone too shallow to hold the base, or a base it cannot find |

A test may ask for the same verdict as data. It throws where the command would
exit 2:

```ts
import { checkArchitecture } from "@gokayo43/dev-config/architecture";

import map from "../architecture.ts";

const { passes, refused, errors, problems } = await checkArchitecture({ map });
```

`root`, `exceptions` and `base` are its other options. Each left out is what the
command uses: the working directory, `architecture.exceptions.json`, and
origin's default branch.

The gate judges the files git tracks, as they are on disk. A new file counts
once it is added to git.

A run on GitHub checks out with `fetch-depth: 2` and passes `--base HEAD^1`. On a
pull request `actions/checkout` takes GitHub's merge of it, whose first parent is
the branch it targets, and on a push of one merge `HEAD^1` is what the branch was
before. A checkout with a `ref` of its own, such as the pull request's head, has
another first parent, so it needs `fetch-depth: 0` and
`--base "origin/$GITHUB_BASE_REF"`. In a shallow clone the base has to be an
ancestor of HEAD, and any other is refused, since such a clone may name a wrong
place where the two part.

## The map

`architecture.ts` at the repository's root exports it:

```ts
import { defineArchitecture } from "@gokayo43/dev-config/architecture";

export default defineArchitecture({
  outside: [{ paths: ["generated/"], why: "a program writes it" }],
  tests: ["**/*.test.ts"],
  base: ["src/base/", "*.config.ts", "architecture.ts"],
  wiring: ["src/server.ts"],
  pages: ["src/pages/"],
  joints: [
    {
      file: "src/base/database.ts",
      may: "src/*/tables.ts",
      why: "Drizzle's client is made with every table",
    },
  ],
  subjects: {
    library: { title: "Books and shelves", paths: ["src/library/"], uses: [], tables: ["books"] },
    desk: {
      title: "Loans at the desk",
      paths: ["src/desk/", "src/loans.ts"],
      uses: ["library"],
      tables: ["loans"],
      fronts: ["src/desk/index.ts"],
      uncut: true,
    },
  },
  reserved: [
    { file: "src/base/database.ts", by: ["src/*/store.ts"], why: "it opens the database" },
  ],
  unreachable: [
    {
      from: { directive: "use client" },
      to: [{ file: "src/base/database.ts" }, { package: "node:*" }],
      endsAt: { directive: "use server" },
      why: "a browser has neither",
    },
  ],
  tables: { reader: "drizzle" },
});
```

- A **path pattern** is a folder, which ends in `/`, a file, or a glob with `*`,
  `**`, `?` or `{a,b}`. Paths are written with `/` and start at the root.
- **Every TypeScript and JavaScript file has one place.** The pattern that names
  a file most closely places it: the file named whole, then the pattern with the
  longer fixed beginning, then the one with more fixed characters. A file no
  pattern matches is an error of the map, and so is a file two owners name
  equally closely. A file `tests` matches is a test wherever it lies, and is
  judged neither as importer nor as imported.
- `outside` is what the gate leaves alone. Importing such a file is an `unread`.
- `base` is what everything stands on and `wiring` puts the subjects together,
  such as a root router. `pages` are the routes of a program that has pages.
- A **joint** lets one file of the base import what `may` matches. It lifts
  `base` for that import and nothing else, and one that lifts nothing is an
  error.
- A **subject** names the subjects it `uses`, which may form no circle, and the
  `tables` it owns: a Drizzle table by its name in the database, a Prisma one by
  its model.
- A **cut** subject is one folder whose files lie in the parts below. One that
  is not there yet says `uncut: true`, may span several paths, and names its
  `fronts`. Without `fronts` every file of it may be imported, and it hands out
  no table. Its files are in no part yet, so any of them may import another
  subject's `screens` and `queries`.
- A subject that has tables and no code says `paths: []`. Nothing else may write
  them.
- A subject with `uncut: "open"` has no `fronts` and holds nothing back: every
  file of it may be imported and every table of its own read, wherever the table
  is declared. A write of such a table from outside is still a `write`. It suits
  a subject that others join in new files every week and that has no front yet
  to hand the tables out. The change that cuts it, or makes it `true`, shows
  every read its front must serve.
- `reserved` is a module or a package only the files in `by` may import as a
  value.
- `unreachable` starts at files, by pattern or by the directive they open with,
  and says what no chain of run-time imports may lead them to. `endsAt` names, in
  either of those two ways, the files whose import a compiler replaces by a call
  to the server: a chain that arrives at one ends there, and every other way to
  the same place is still refused. The gate takes the map's word for it. An
  `endsAt` that names a file no chain from the entry's `from` meets is an error.
- A `package` in `reserved` and `unreachable` covers what lies under it:
  `node:fs` is also `fs` and `node:fs/promises`. `node:*` is every module of
  Node's, and `bun` and `bun:*` belong to the runtime as well, whichever runtime
  the gate itself runs under.
- `tsconfig` names the file whose `paths` give the aliases, where that is not
  `tsconfig.json`. Where two aliases match, the one with the longer beginning
  counts.

A pattern that matches no file is an error, `tests` and `by` excepted, since a
misspelt one would switch its rule off.

### Tables

`tables.reader` is `drizzle` or `prisma`. Of Drizzle's tables it knows those
`mysqlTable`, `pgTable` and `pgTable.withRLS` make. One of `mysqlTableCreator`,
`mysqlSchema`, `pgTableCreator` or `pgSchema` is an `unread` where it is made.

SQL is read as MySQL or as Postgres, and no field of the map says which. In a
Prisma program the `provider` of the schema's `datasource` tells, and one the
gate does not know is read as MySQL. A Drizzle program whose tables and drivers
are all of one database is read as that database's. Where it has both, the first
of these that names one database decides, for each text:

1. the client the text is given to, where the gate can tell which driver made it
2. the tables whose names stand in the text
3. the tables the text's file handles
4. the drivers the file loads as the program runs, itself or through other files
5. the program's tables, then its drivers

An `import type` loads nothing. A text none of them settles is read as both, and
each table either finds counts. What one reading cannot follow is dropped where
the other follows more of the same statement, unless it is a statement the gate
cannot classify, such as `DO $$ … $$`.

The other fields:

- `schema`: Prisma's schema, a file or a folder; `prisma/schema.prisma` where
  left out.
- `base`: tables the base owns, in groups that each say why, such as
  `[{ tables: ["jobs"], why: "the queue runs every subject's work" }]`. The base
  alone writes them, and anything may read them as anything may import the base.
  It says who owns a table, as a subject's `tables` does, and so it is a change
  a reviewer weighs: a table moved here is open to every reader. Every other
  table belongs to one subject, and a table with no owner is an error.
- `helpers`: functions of the program that take a table, and what each does with
  it. `{ name: "patch", table: { argument: 2 }, does: "write" }` counts
  arguments from 1. `{ key: "schema" }` takes the table by a key of an argument
  and `{ columnOf: 1 }` from a column of it. The gate takes `does` at its word,
  though what Drizzle's and Prisma's own methods do outranks it.
- `sql`: further functions whose text is SQL, such as PGlite's `exec`.
- `handlers`: files that work on any table handed to them as the program runs,
  each with its reason. It lifts an `unread` there that could not tell which
  table, or could not read some SQL. It never lifts a `read`, a `write` or
  another `unread`, and one with nothing to lift is an error.

**Nothing said of the reader or the writer excuses a read or a write of a table
that is another subject's.** Its owner alone opens it to reading, by a front or
by `uncut: "open"`.

## The parts of a cut subject

Each is a file or a folder of that name directly in the subject's folder. An
empty one is left out, and a file in none of them is an error of the map.

| Part      | May import, of its own subject                         |
| --------- | ------------------------------------------------------ |
| `doors`   | `steps`, `store`, `client`, `rules`, `tables`, `model` |
| `steps`   | `store`, `client`, `rules`, `tables`, `model`          |
| `store`   | `rules`, `tables`, `model`                             |
| `client`  | `rules`, `tables`, `model`                             |
| `rules`   | `model`, and types of `tables`                         |
| `tables`  | `model`                                                |
| `model`   | nothing                                                |
| `queries` | `doors`, `rules`, `model`                              |
| `screens` | `queries`, `rules`, `model`                            |
| `index`   | `steps`, `store`, `client`, `rules`, `tables`, `model` |
| `server`  | what `index` may, and `index`                          |

[The mutation lane](mutation-lane.md) mutates the `rules` and `model` of every
cut subject, in a repository that turns it on. The pure code of the others it
finds by a `domain` element of the lint config, until the last one is cut.

Every part may import itself. `index`, `server`, `queries` and `screens` are the
**fronts**, the files other subjects may import; of a front that is a folder,
each file directly in it. `index` is for everybody. `server` is for a program
that also ships code to a browser, and holds what only a server may load.
`screens` holds components, for pages and other subjects' `screens`.

`queries` is where a browser asks the subject's doors for something: the query
options, the mutations and the hooks over them. It is for pages, and for other
subjects' `queries` and `screens`. How it reaches a door depends on the program,
and the gate does not know which kind it judges until the map says so in
`unreachable`:

- **A compiler puts the call in the import's place**, as with TanStack Start's
  server functions and Next's server actions. `queries` imports the door itself.
  The entry that says what a browser may not load names the doors in `endsAt`,
  by pattern, as `endsAt: { files: ["src/*/doors/"] }`, or by their directive, as
  in the map above. Without it every screen that asks a question is refused.
- **The browser calls an API over HTTP.** `queries` names the door by its type
  alone, and an `unreachable` entry without `endsAt` holds it to that, from what
  the browser loads to `src/*/doors/`. Without the entry nothing refuses a door
  imported as a value, and the door goes into the browser's bundle.

## The rules

Each finding opens with one of these words.

| Rule          | Refuses                                                                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order`       | an import of a subject that is not in the importer's `uses`                                                                                                                             |
| `front`       | an import into another subject that lands on no front of it, or on its `screens` or `queries` from a part they are not for                                                              |
| `layer`       | an import inside a cut subject that the table above does not hold                                                                                                                       |
| `pure`        | in `rules` and `model`: the clock or chance, a value import of what is `reserved`, or of a name another subject's front takes from its `queries`, `doors`, `steps`, `store` or `client` |
| `door`        | an import of a file in `doors` by anything but the wiring and the subject's own `doors` and `queries`                                                                                   |
| `base`        | an import by the base of a subject, a page or the wiring                                                                                                                                |
| `wiring`      | an import of the wiring by anything else                                                                                                                                                |
| `pages`       | an import of a page by anything but pages and the wiring                                                                                                                                |
| `circle`      | each import inside a circle of files that load each other                                                                                                                               |
| `reserved`    | a value import of what the map reserves, outside the files in `by`                                                                                                                      |
| `unreachable` | a chain of run-time imports the map rules out, printed whole, the shortest one                                                                                                          |
| `write`       | a write of a table outside its owner's `store`, or outside its owner's files where that is uncut; in a cut subject, a name of its own `store` that writes, taken by a door              |
| `read`        | a read of another subject's table that its front does not hand out and that is not `"open"`                                                                                             |
| `lent`        | a table a front hands out that no other subject reads or points a foreign key at                                                                                                        |
| `unread`      | what the gate could not follow, so that it is never silent: see below                                                                                                                   |

`order`, `front`, `layer`, `door`, `base`, `wiring` and `pages` count an import
of a type. `circle`, `reserved`, `unreachable` and `pure` count what is there as
the program runs, `import()` and `require` with it. A value whose every use is
in a type is erased by the compiler, and counts as a type.

`pure` follows a name through the front to the file that declares it, so a front
may hand out steps and rules side by side. A value the front itself makes out of
a step passes. The clock and chance are refused called or handed on, as
`Date.now` is in `stamp(Date.now)`, and so are `randomUUID`, `randomInt`,
`randomBytes` and `getRandomValues` taken from `crypto` by name.

### Handing a table out

With Drizzle, a subject hands a table out by exporting it from its front. A
join on it, `db.query.<table>`, a relation in `with` and its name in SQL are
then all right for another subject, and none of them is without it.

With Prisma, a model is no object to export. The front exports a named piece: a
constant or a function whose declared or `satisfies` type is exactly
`Prisma.<Model>Select`, `Include`, `WhereInput` or an `OrderBy` type. A foreign
read is right when it has at least one of `select`, `include`, `where` and
`orderBy`, and each it has is such a piece imported from the owner's front. A
part written by hand beside a piece is refused, a spread of one with more keys
among them. SQL text has no piece, so another subject's model in SQL is
refused, and so is a `findUnique` by a `where`, since `WhereUniqueInput` is no
piece.

Writing is never handed out. The command prints, for each subject, the tables it
hands out and how many others read each.

### What counts as a write

- Drizzle: `insert`, `update` and `delete` of the table on any receiver. Reads
  are `from`, that of an `update(…).set(…)` among them, the joins, `$count`,
  `db.query.<table>` and each table a `with` reaches by the declared relations.
- Prisma: the nine write methods on the model's delegate, on any receiver, and a
  nested write of a related model inside `data`, `create` or `update`.
  `connect` and `disconnect` on the side that holds the key set that row's own
  key, and are no write of the other model.
- SQL: `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `CREATE INDEX`, and `CREATE`,
  `ALTER` and `DROP TABLE`; in MySQL also `REPLACE`, `LOAD DATA` and
  `RENAME TABLE`, and in Postgres `MERGE INTO`, `COPY … FROM` and
  `SELECT … INTO`. `FROM`, `JOIN` and `USING` read, and so do Postgres's
  `COPY … TO` and `LOCK TABLE`, since a lock changes no row. SQL is a template
  under any tag whose text begins a statement or that holds a table, one under a
  tag that is itself a client, and what is given to `execute`, `query`, the raw
  methods and the map's `sql` functions, by itself or in an object, under `sql`
  for MySQL and `text` for Postgres.
  The name of a `WITH` hides a table only after its own definition, and inside
  it only under `RECURSIVE`; in Postgres it hides none that is changed.
  Postgres's names are compared as it compares them, `Books` as `books` and
  `"Books"` as it stands. A fragment counts for the file its text is written in,
  whichever file's statement holds it.

What a client is, is told by the value or by its type, `typeof prisma` and the
parameter of a `$transaction` callback among them. What a driver's package makes
is one, such as `new Pool()` of `pg` or `postgres(…)`. So is what a client hands
out by `connect`, `reserve` or `getConnection`, and what it hands to the
function that `begin`, `savepoint` or `transaction` is given.

Where neither tells, as with one taken from a container, the usual names do:
`prisma`, `tx`, `db`, `client` and their like, also as the text the container is
asked with.

A door reads its store and never writes through it, since a write is a step
every way in shares. A name of the store writes when its declaration holds a
write, or uses another name of that store that writes; a name handed on or
renamed on the way is followed to its declaration. An object or a class is one
declaration, so one method that writes makes the whole of it a writer, and
`import * as store` takes every name of the file. The line is `write <door> ->
<store file>`, with the file that declares the name.

### Unread

Every place a table or a Prisma delegate stands is a read, a write or an
`unread`. So is every place of a value that holds them: a list, an object, a
spread, `import * as`, and what `require` or `import()` answers. What reaches no
row is passed over, such as a column taken from a table, a comparison and
`typeof`. The gate names as `unread`:

- an import that lands on no file, on one `outside`, or on one of the `tests`
- an `import()` or `require` whose module is worked out as the program runs
- a table, a delegate or a relational query that is chosen as the program runs,
  or handed to a function the map's `helpers` do not name
- a table taken out of a collection by anything but its literal name, and a
  collection handed on, except to Drizzle's own `drizzle(…)`
- part of a Prisma query, or an object given to a parameter typed as one of
  Prisma's inputs, whose fields are out of sight, where the model has a relation
  those fields may name
- SQL that cannot be followed to its text, that the gate cannot classify, or
  that names a table the program does not declare, such as one of
  `information_schema` or `pg_catalog`. A `DO` block, a `CREATE FUNCTION` and a
  `VACUUM` are among what it cannot classify, and so are Postgres's `DROP INDEX`
  and `ALTER INDEX`, which change a table without naming it
- a statement a client is given in a file, `sql.file("./late.sql")`
- `$queryRawTyped`, whose text is in a `.sql` file
- a file that does not parse

Two kinds of `unread` ask for different things, and the finding says which.
Where the gate cannot tell which table, write the table out or name the function
in `helpers`. Where it cannot tell which fields, write the fields out, or give
the parameter one of Prisma's input types so that they are read where the object
is made.

It errs on naming too much. A `createInsertSchema(books)`, a `Map` with tables
for keys, a loop over a list of tables and a sentence that reads as SQL are each
an `unread` too. A text that no client and no tag is given counts as SQL by its
shape alone. Prose puts names in double quotes as Postgres does, so `from
"books"` by itself does not make a sentence one, and `delete from "books"` does.

A client is no table. One handed to a function is no finding, since what the
function does with it is found where it does it.

The finding names the text the gate stopped at, laid out the same however the
source is formatted. A model line of Prisma's schema that the gate cannot read
is no `unread`: it exits 2.

### Not seen

- a client handed on under a name that is not a usual one, to a parameter
  without a type; `Reflect.get(prisma, name)` and `Object.values(prisma)`
- an object given to a function that takes one of Prisma's inputs, where neither
  the text nor a type leads from the call to that function: one that is handed on
  (`rows.map(save)`, `save.bind(null)`, a `mutationFn`, `onSave={save}`) or
  handed back, one kept in a list or taken by a key worked out as the program
  runs, a method of something out of sight, and one whose own type is a
  package's (`SubmitHandler<Prisma.BookUpdateInput>`). Write the call out, as in
  `rows.map((row) => save(row))`, and it is read
- a table taken back out of a column or a client, as `books.id.table` or
  `db._.fullSchema.loans`
- a table named in a value, as in `'books'::regclass`, and what a function, a
  trigger or a view of the database does with a table
- SQL that shows and changes nothing (`SHOW …`); a fragment in small letters
  handed on by itself (`join loans on …`); an `UPDATE` of a join in brackets
- a text in a variable that a client is given by a method the gate does not
  know, such as `one` and `any` of `pg-promise`
- a module a worker loads by its address, `import.meta.glob`, and a
  `createRequire` kept under another name than `require`
- for `pure`, a clock or chance of the runtime's own beside those named above,
  such as `Temporal.Now`, `process.hrtime.bigint` and `Bun.nanoseconds`

## Exceptions

`architecture.exceptions.json`, beside the map, holds what the repository still
accepts:

```json
{
  "lines": ["read src/desk/late.ts -> books"],
  "redrawn": []
}
```

A line is `<rule> <from> -> <to>`, and `lines` is sorted. A finding on no line is
refused, and so is a line whose finding is gone.

**The list only gets shorter.** It is compared with the list at the merge base
of HEAD and the base, by default origin's default branch. A line passes only
where the base's list has it. For `read`, `write`, `lent` and `unread` that is
the same rule and the same two ends, except that a `write` may have become a
`read`, never the other way round. For the other rules it is a line with the
same two files, whichever of those rules it names. Files git sees as renamed
since are followed to their new names. Two files that swap names are no rename
to git, so their lines take a `redrawn`. Any other line is refused, however it
got there.

- `--shrink` takes out the lines that no longer hold, follows renames, and puts
  a line under the rule that now names it. It adds none.
- `--record` writes the list of every finding. The comparison accepts that only
  where the base has no such file. Keep the file once it is empty: with it gone,
  a later branch could record a first list again.
- A map drawn finer finds what a coarser one could not see. For that alone,
  `redrawn` holds one sentence for each redrawing, and new lines pass only in a
  change that makes that list longer. A sentence reworded allows nothing, and
  one that stands there twice is refused. Whose word one needs is the
  repository's own rule.
- An `import()` worked out as the program runs is named by its text. Moving its
  file changes a relative path in that text, and so its line, which takes a
  `redrawn`.
- `layer`, `pure` and `door` are never on the list. A subject is marked cut in
  the change that leaves it none.
- An error of the map is never on it either, and neither command writes a list
  while the map has one.
