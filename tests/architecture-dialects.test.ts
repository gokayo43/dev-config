/** What the check takes for a client of a database and for a text it runs, and in which dialect it reads one where a program uses both. */
import { describe, expect, test } from "bun:test";

import type { Architecture } from "../architecture/map.ts";
import { judged, linesOf } from "./architecture-library.ts";
import { FILE, IMPORTS, PROGRAM, q, refused } from "./architecture-postgres-library.ts";
import { tablesIn } from "./postgres-parser.ts";
import type { Tree } from "./tree.ts";

/** Each text of Postgres that a program below is given; the last test hands them all to the parser. */
const given: string[] = [];
const pg = (text: string): string => {
  given.push(text);
  return text;
};

describe("what a driver is given", () => {
  const POOL = 'import { Pool } from "pg"; const pool = new Pool();';
  const OWN = 'import postgres from "postgres"; const own = postgres("");';

  test.each<[rule: string, source: string, found: string[]]>([
    // Knows the object of mysql2 alone, whose statement is under `sql`.
    ["{ text }", `${POOL} pool.query({ text: ${q(pg("DELETE FROM loans"))} });`, ["write loans"]],
    [
      "{ text }, the owner's",
      `${POOL} pool.query({ text: ${q(pg("DELETE FROM stamps WHERE id = $1"))}, values });`,
      [],
    ],
    ["{ text } with a hole", `${POOL} pool.query({ text: \`DELETE FROM \${t}\` });`, ["unread t"]],
    ["{ text } unsaid", `${POOL} pool.query({ name: "late", text });`, ["unread text"]],
    // Knows a client by its name alone, and none that another hands out or hands to a function.
    ["connect", `${POOL} const lease = await pool.connect(); lease.query(text);`, ["unread text"]],
    [
      "connect, called back",
      `${POOL} pool.connect((_, lease) => lease.query(text));`,
      ["unread text"],
    ],
    [
      "getConnection, called back",
      'import { createPool } from "mysql2"; createPool("").getConnection((_, lease) => lease.query(text));',
      ["unread text"],
    ],
    ["reserve", `${OWN} const lease = await own.reserve(); lease.unsafe(text);`, ["unread text"]],
    ["begin", `${OWN} own.begin(async (lease) => lease.unsafe(text));`, ["unread text"]],
    [
      "begin, with its options, and savepoint",
      `${OWN} own.begin("read write", (one) => one.savepoint((two) => two.unsafe(text)));`,
      ["unread text"],
    ],
    ["connect, of no client", "const lease = await socket.connect(); lease.query(text);", []],
    // Reads a tag as SQL by its name alone.
    ["a tag", `${OWN} own\`vacuum books\`;`, ["unread vacuum books"]],
    [
      "a tag, handed to a function",
      `${OWN} own.begin((lease) => [lease\`explain analyze delete from books\`]);`,
      ["write books"],
    ],
    [
      "a tag of Bun's",
      'import { SQL } from "bun"; const own = new SQL(""); own`vacuum books`;',
      ["unread vacuum books"],
    ],
    ["a tag that is no client", "own`vacuum books`;", []],
    // Says nothing of a statement that is in no text of the program.
    ["a file", `${OWN} own.file("./late.sql");`, ['unread own.file("./late.sql")']],
    ["a file of another", 'disk.file("./late.sql");', []],
    // Takes a cursor for a value that nothing says.
    [
      "a cursor",
      `import Cursor from "pg-cursor"; ${POOL} pool.query(new Cursor(${q(pg("SELECT id FROM loans"))}));`,
      ["read loans"],
    ],
    // Knows no method of a driver that others have as well, or takes theirs for it.
    [
      "exec",
      'import { PGlite } from "@electric-sql/pglite"; new PGlite().exec(text);',
      ["unread text"],
    ],
    ["exec, of an expression", "/late/.exec(text);", []],
  ])("%s", (_, source, found) => {
    expect(refused(source)).toEqual(found);
  });

  // Kills a client known by MySQL's names and types alone: what the program does not say is SQL where a database is given it.
  test.each([
    ["its name", "export const run = (sql, text) => sql.unsafe(text);"],
    [
      "the driver's type",
      'import type { PoolClient } from "pg"; declare const own: PoolClient; own.query(text);',
    ],
    [
      "Drizzle's type",
      'import type { PgDatabase } from "drizzle-orm/pg-core"; declare const own: PgDatabase<never>; own.execute(text);',
    ],
  ])("a client by %s", (_, source) => {
    expect(refused(source)).toEqual(["unread text"]);
    const cabinet = source.replaceAll(/\b(?:sql|PoolClient|PgDatabase)\b(?!\/)/g, "Cabinet");
    expect(refused(cabinet)).toEqual([]);
  });

  // Kills a text read in one of its two ways alone, as a template or as the driver's.
  test("a template and a text", () => {
    const text = "UPDATE stamps SET id = 1 FROM loans; DO $$ BEGIN DELETE FROM books; END $$";
    const found = ["read loans", "unread DO"];
    expect(refused(`${IMPORTS} db.execute(sql\`${text}\`);`)).toEqual(found);
    expect(refused(`${POOL} pool.query(${q(pg(text))});`)).toEqual(found);
  });
});

/** The same library on MySQL, the desk's stamps with it. */
const ON_MYSQL: Tree = {
  "src/library/tables.ts": `
import { mysqlTable } from "drizzle-orm/mysql-core";
export const books = mysqlTable("books", {});
export const members = mysqlTable("members", {});
export const loans = mysqlTable("loans", {});
`,
  "src/desk/tables.ts": `
import { mysqlTable } from "drizzle-orm/mysql-core";
export const stamps = mysqlTable("stamps", {});
export const Books = mysqlTable("Books", {});
`,
};
/** The library on Postgres, but for its loans, which are on MySQL. */
const ON_BOTH: Tree = {
  ...PROGRAM,
  "src/library/tables.ts": `
import { pgTable } from "drizzle-orm/pg-core";
export const books = pgTable("books", {});
export const members = pgTable("members", {});
`,
  "src/library/relations.ts": "export {};",
  "src/library/loans.ts": `
import { mysqlTable } from "drizzle-orm/mysql-core";
export const loans = mysqlTable("loans", {});
`,
};

describe("the dialect a text is read in", () => {
  /** What a file is refused for that gives a text to something the program does not say is a client. */
  const run = (text: string, imports = ""): string =>
    `${imports} export const run = (own) => own.query(${q(text)});`;

  // Kills a driver that makes a program of MySQL one of Postgres, wherever it is loaded.
  test.each<[gains: string, imports: string, more: Tree]>([
    ["nothing", "", {}],
    ["a type import", 'import type { AnyPgColumn } from "drizzle-orm/pg-core";', {}],
    [
      "a pool beside its own",
      'import { db } from "./db";',
      {
        "src/desk/db.ts":
          'import { Pool } from "pg"; import { drizzle } from "drizzle-orm/mysql2"; export const other = new Pool(); export const db = drizzle("");',
      },
    ],
    ["a module the file loads", 'import "./other";', { "src/desk/other.ts": 'import "pg";' }],
    ["a module no file loads", "", { "src/desk/other.ts": 'import "pg";' }],
  ])("MySQL's, where the program gains %s", (_, imports, more) => {
    const found = (text: string): string[] => refused(run(text, imports), { ...ON_MYSQL, ...more });
    expect(found("REPLACE `loans` (id) VALUES (1)")).toEqual(["write loans"]);
    expect(found("UPDATE stamps SET at = 'it\\'s'; DELETE FROM loans")).toEqual(["write loans"]);
    expect(found("delete from `loans`")).toEqual(["write loans"]);
    expect(found("UPDATE `stamps` SET `id` = 1")).toEqual([]);
    expect(found("OPTIMIZE TABLE loans")).toEqual(["unread OPTIMIZE TABLE loans"]);
  });

  // Kills names and types of clients that one file on Postgres widens for the whole program.
  test("a client's names where another file loads Postgres's driver", () => {
    const more = { ...ON_MYSQL, "src/desk/other.ts": 'import "pg";' };
    expect(refused("export const run = (sql, text) => sql.query(text);", more)).toEqual([]);
    expect(refused("export const run = (own: Client, text) => own.query(text);", more)).toEqual([]);
  });

  const QUOTED = q(pg('DELETE FROM "books"'));
  // Kills a client that is asked in the program's dialect, where the text says whose it is.
  test.each<[client: string, source: string, found: string[]]>([
    [
      "mysql2's pool",
      'import { createPool } from "mysql2/promise"; const own = createPool("");',
      ["unread FROM"],
    ],
    [
      "mysql2's type",
      'import type { Pool } from "mysql2"; declare const own: Pool;',
      ["unread FROM"],
    ],
    [
      "Drizzle's on MySQL",
      'import { drizzle } from "drizzle-orm/mysql2"; const own = drizzle("");',
      ["unread FROM"],
    ],
    [
      "one that pool hands out",
      'import { createPool } from "mysql2/promise"; const own = await createPool("").getConnection();',
      ["unread FROM"],
    ],
    [
      "pg's pool",
      'import { Pool } from "pg"; import "mysql2"; const own = new Pool();',
      ["write books"],
    ],
  ])("the client's: %s", (_, client, found) => {
    expect(refused(`${client} own.query(${QUOTED});`)).toEqual(found);
  });

  // Kills a reader that asks the drivers before the tables, or the program before the file.
  test.each<[nearest: string, imports: string, text: string, found: string[]]>([
    ["a table the text names", 'import "mysql2";', pg('DELETE FROM "books"'), ["write books"]],
    ["the other's table the text names", 'import "pg";', "DELETE FROM `loans`", ["write loans"]],
    [
      "the tables the file handles",
      'import "pg"; import { loans } from "~/library/loans"; export const one = loans;',
      pg('DELETE FROM "late"'),
      ["unread FROM"],
    ],
    ["the driver the file loads", 'import "pg";', pg('DELETE FROM "late"'), ["unread late"]],
    [
      "the driver the file loads beside the other's type",
      'import "mysql2"; import type { Pool } from "pg";',
      pg('DELETE FROM "late"'),
      ["unread FROM"],
    ],
    [
      "the driver the file loads beside a type of a file that loads the other",
      'import "pg"; import type { late } from "./other";',
      "REPLACE late (id) VALUES (1)",
      [],
    ],
    [
      "the driver another file loads for it",
      'import "./other";',
      pg('DELETE FROM "late"'),
      ["unread FROM"],
    ],
  ])("the nearest fact's: %s", (_, imports, text, found) => {
    const more = { ...ON_BOTH, "src/desk/other.ts": 'import "mysql2";' };
    expect(refused(run(text, imports), more)).toEqual(found);
  });

  // Kills a reader that picks one of two dialects where nothing tells, or adds up what each of them cannot read.
  test.each<[text: string, found: string[]]>([
    [pg('DELETE FROM "late"'), ["unread late"]],
    ["DELETE FROM `late`", ["unread late"]],
    [pg("DELETE FROM late"), ["unread late"]],
    ["UPDATE `late` SET `id` = 1; SELECT 1", ["unread late"]],
    [pg("INSERT INTO late (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 2"), ["unread late"]],
    ["REPLACE late (id) VALUES (1)", ["unread late"]],
    ['REPLACE "late" (id) VALUES (1)', ["unread REPLACE"]],
    // One dialect takes it for nothing and the other cannot follow it.
    [pg("DO $$ BEGIN PERFORM 1; END $$"), ["unread DO"]],
    ["HANDLER late OPEN", ["unread HANDLER late OPEN"]],
    [pg("SELECT 1 FROM stamps, loans"), ["read loans"]],
    ["SELECT 1", []],
  ])("either, where nothing tells: %s", (text, found) => {
    expect(refused(run(text), ON_BOTH)).toEqual(found);
  });

  // Regression, of MySQL: what its reader passed, crashed on or took for a table.
  test.each<[text: string, found: string[]]>([
    // A changed table before the parentheses of its columns was taken for a function.
    ["INSERT INTO city.loans (id) VALUES (1)", ["write loans"]],
    ["CREATE TABLE city.loans (id int)", ["write loans"]],
    ["REPLACE loans (id) VALUES (1)", ["write loans"]],
    ["INSERT INTO city.stamps (id) VALUES (1)", []],
    ["CREATE TABLE stamps (LIKE loans)", ["read loans"]],
    ["TRUNCATE stamps, loans", ["write loans"]],
    ["SELECT sum(id) * 100. FROM loans", ["read loans"]],
    ["CREATE INDEX late", ["unread CREATE INDEX late"]],
    // Words of Postgres's.
    ["SELECT inherits(loans) FROM stamps", []],
    ["MERGE INTO stamps USING loans ON true WHEN MATCHED THEN DELETE", []],
    ["SELECT id INTO @late FROM loans", ["read loans"]],
    ["COPY loans TO '/late'", []],
    ["SELECT mid(id FROM 2), substr(id FROM 2) FROM loans", ["read loans"]],
  ])("MySQL's: %s", (text, found) => {
    expect(refused(run(text), ON_MYSQL)).toEqual(found);
  });

  test.each([
    ["SELECT 1 FROM", "", "read loans"],
    ["REPLACE", " (id) VALUES (1)", "write loans"],
  ])("MySQL's: a table right after %s", (before, after, found) => {
    const source = `import { sql } from "drizzle-orm"; import { loans } from "~/library/tables"; db.execute(sql\`${before}\${loans}${after}\`);`;
    expect(refused(source, ON_MYSQL)).toEqual([found]);
  });

  // Kills a Prisma program read as MySQL whatever its schema says.
  test.each([
    ["postgresql", ["write Book"]],
    ["mysql", ["unread FROM"]],
    ["sqlite", ["unread FROM"]],
  ])("Prisma's provider: %s", (provider, found) => {
    const map: Architecture = {
      tables: { reader: "prisma" },
      subjects: {
        library: {
          title: "Library",
          paths: ["src/library/"],
          uses: [],
          tables: ["Book"],
          uncut: true,
        },
        desk: { title: "Desk", paths: ["src/desk/"], uses: [], uncut: true },
      },
    };
    const judgement = judged(map, {
      "prisma/schema.prisma": `datasource db {\n  provider = "${provider}"\n}\nmodel Book {\n  id Int @id\n  @@map("books")\n}\n`,
      "src/library/a.ts": "export {};",
      [FILE]: `export const run = (prisma) => prisma.$executeRawUnsafe(${QUOTED});`,
    });
    expect(judgement.errors).toEqual([]);
    expect(linesOf(judgement)).toEqual(found.map((line) => line.replace(" ", ` ${FILE} -> `)));
  });
});

test("Postgres's own parser takes every text a program above is given", async () => {
  expect(given).not.toEqual([]);
  for (const text of given) await tablesIn(text);
});
