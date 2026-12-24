/**
 * What the check sees of a program on Postgres. Each rule is a pair of small
 * programs, one refused and the nearest one passed: the desk owns `stamps` and
 * `Books`, and the library keeps `books`, `loans` and `members` to itself.
 */
import { describe, expect, test } from "bun:test";

import type { Architecture } from "../architecture/map.ts";
import { judged, linesOf } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

const MAP: Architecture = {
  tables: { reader: "drizzle" },
  subjects: {
    library: {
      title: "Library",
      paths: ["src/library/"],
      uses: [],
      tables: ["books", "loans", "members"],
      uncut: true,
    },
    desk: {
      title: "Desk",
      paths: ["src/desk/"],
      uses: ["library"],
      tables: ["stamps", "Books"],
      uncut: true,
    },
  },
};

const PROGRAM: Tree = {
  "src/library/tables.ts": `
import { integer, pgTable, text } from "drizzle-orm/pg-core";
export const books = pgTable("books", { id: integer().primaryKey(), title: text() });
export const members = pgTable("members", { id: integer().primaryKey() }).enableRLS();
export const loans = pgTable.withRLS("loans", { id: integer().primaryKey(), book: integer().references(() => books.id) });
`,
  "src/library/relations.ts": `
import { relations } from "drizzle-orm";
import { books, loans } from "./tables";
export const booksRelations = relations(books, ({ many }) => ({ loans: many(loans) }));
`,
  "src/desk/tables.ts": `
import { integer, pgTable, text } from "drizzle-orm/pg-core";
export const stamps = pgTable("stamps", { id: integer().primaryKey(), at: text() });
export const Books = pgTable("Books", { id: integer().primaryKey() });
`,
};

const IMPORTS = `
import { sql, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { books, loans, members } from "~/library/tables";
import { Books, stamps } from "./tables";
`;

const FILE = "src/desk/sample.ts";

/** What one more file of the desk is refused for doing with a table, as `write books`; that it imports the library's is refused beside it. */
function refused(source: string, more: Tree = {}): string[] {
  const judgement = judged(MAP, { ...PROGRAM, ...more, [FILE]: source });
  if (judgement.errors.length > 0) throw new Error(JSON.stringify(judgement.errors));
  return linesOf(judgement)
    .filter((line) => !line.startsWith("import "))
    .map((line) => line.replace(`${FILE} -> `, ""));
}

const inTemplate = (text: string): string => {
  const written = text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");
  return `import { sql } from "drizzle-orm"; export const run = (db) => db.execute(sql\`${written}\`);`;
};
const inDriver = (text: string): string =>
  `import { Pool } from "pg"; const pool = new Pool(); export const run = () => pool.query(${JSON.stringify(text)});`;

type Pair = [rule: string, refused: string, found: string[], passed: string];

// Each pair names the likeliest wrong reader its two programs tell from the right one.
describe("Drizzle's builder on Postgres", () => {
  test.each<Pair>([
    // Knows a table of `mysqlTable` alone.
    [
      "insert, with what a conflict updates",
      "db.insert(books).values(row).onConflictDoUpdate({ target: books.id, set: row }).returning();",
      ["write books"],
      "db.insert(stamps).values(row).onConflictDoUpdate({ target: stamps.id, set: row }).returning();",
    ],
    // Follows no `from` but a select's.
    [
      "update from",
      "db.update(stamps).set({ at }).from(loans).where(x);",
      ["read loans"],
      "db.update(stamps).set({ at }).from(stamps).where(x);",
    ],
    [
      "update from what is no table it knows",
      "db.update(stamps).set({ at }).from(tables[name]);",
      ["unread from(tables[name])"],
      "source.rows.set({ at }).from(tables[name]);",
    ],
    [
      "select distinct on",
      "db.selectDistinctOn([stamps.id], { id: stamps.id }).from(books);",
      ["read books"],
      "db.selectDistinctOn([stamps.id], { stamp: stamps }).from(stamps);",
    ],
    // Knows the alias of `drizzle-orm/mysql-core` alone.
    [
      "alias",
      'const late = alias(loans, "late"); db.select().from(late);',
      ["read loans"],
      'const late = alias(stamps, "loans"); db.select().from(late);',
    ],
    [
      "a relational query",
      "db.query.books.findMany({ with: { loans: true } });",
      ["read books", "read loans"],
      "db.query.stamps.findMany();",
    ],
    // Loses a table once `.enableRLS()` hands it on, or where `pgTable.withRLS` declares it.
    [
      "row security",
      "db.select().from(members); db.select().from(loans);",
      ["read loans", "read members"],
      "db.select().from(stamps);",
    ],
    [
      "SQL that holds the table",
      "db.execute(sql`update ${books} set at = 1 where id = ${id}`);",
      ["write books"],
      "db.execute(sql`update ${stamps} set at = 1 where id = ${id}`);",
    ],
    // Takes the type after `::` for a table that stands where none is read.
    [
      "a cast to a table's row",
      "db.execute(sql`select null::${books} from ${books}`);",
      ["read books"],
      "db.execute(sql`select null::${books} from ${stamps}`);",
    ],
    // Quotes a name as MySQL does.
    [
      "a name in quotes",
      'db.execute(sql`delete from ${sql.identifier("books")}`);',
      ["write books"],
      'db.execute(sql`delete from ${sql.identifier("Books")}`);',
    ],
  ])("%s", (_, bad, found, good) => {
    expect(refused(IMPORTS + bad)).toEqual(found);
    expect(refused(IMPORTS + good)).toEqual([]);
  });

  // Kills a reader that passes a table by whose name it cannot tell.
  test.each([
    [
      "pgTableCreator",
      'import { pgTableCreator } from "drizzle-orm/pg-core"; const table = pgTableCreator((name) => `desk_${name}`); export const late = table("late", {});',
    ],
    [
      "pgSchema",
      'import { pgSchema } from "drizzle-orm/pg-core"; const desk = pgSchema("desk"); export const late = desk.table("late", {});',
    ],
  ])("%s is unread where it is made", (maker, source) => {
    expect(refused(source).filter((line) => line.startsWith(`unread ${maker}(`))).toHaveLength(1);
    const table = 'export const table = (name) => name; export const late = table("late", {});';
    expect(refused(table)).toEqual([]);
  });
});

describe("SQL of Postgres", () => {
  const pairs: Pair[] = [
    // Takes the UPDATE of ON CONFLICT for one that changes a table named `set`.
    [
      "on conflict do update",
      "INSERT INTO books (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET at = excluded.at, id = 2",
      ["write books"],
      "INSERT INTO stamps (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET at = excluded.at, id = 2",
    ],
    // Takes what follows the comma after RETURNING for another table.
    [
      "returning",
      "DELETE FROM loans RETURNING id, book",
      ["write loans"],
      "DELETE FROM stamps RETURNING id, books",
    ],
    // Takes what follows the second comma for one more column that is set.
    [
      "update from",
      "UPDATE stamps SET id = 1, at = l.at FROM loans l, members m WHERE m.id = l.id",
      ["read loans", "read members"],
      "UPDATE stamps SET id = 1, at = l.at FROM stamps l, stamps members WHERE members.id = l.id",
    ],
    // Takes the tables before USING for names of those after it, as MySQL does.
    [
      "delete using",
      "DELETE FROM stamps USING loans, members WHERE loans.id = stamps.id",
      ["read loans", "read members"],
      "DELETE FROM stamps USING stamps AS loans WHERE loans.id = stamps.id",
    ],
    // Knows a WITH only where its parentheses follow AS.
    [
      "with as materialized",
      "WITH late AS MATERIALIZED (SELECT id FROM loans) SELECT id FROM late",
      ["read loans"],
      "WITH late AS NOT MATERIALIZED (SELECT id FROM stamps) SELECT id FROM late",
    ],
    // Reads no change but the last statement's.
    [
      "a write inside a with",
      "WITH gone AS (DELETE FROM loans RETURNING id) INSERT INTO stamps SELECT id FROM gone",
      ["write loans"],
      "WITH gone AS (DELETE FROM stamps RETURNING id) INSERT INTO stamps SELECT id FROM gone",
    ],
    // Hides a changed table behind a WITH of its name, where Postgres changes the table.
    [
      "a change past a with of the same name",
      "WITH books AS (SELECT id FROM stamps) DELETE FROM books WHERE id IN (SELECT id FROM books)",
      ["write books"],
      "WITH books AS (SELECT id FROM stamps) DELETE FROM stamps WHERE id IN (SELECT id FROM books)",
    ],
    // Takes the UPDATE of a row lock for a change.
    [
      "for update of",
      "SELECT 1 FROM stamps s, books b FOR UPDATE OF b SKIP LOCKED",
      ["read books"],
      "SELECT 1 FROM stamps books FOR NO KEY UPDATE OF books SKIP LOCKED",
    ],
    // Takes a type for a table.
    [
      "::type",
      "SELECT '1'::int, null::books FROM loans",
      ["read loans"],
      "SELECT '1'::int, null::books FROM stamps",
    ],
    [
      "cast",
      "SELECT cast(null AS books) FROM loans",
      ["read loans"],
      "SELECT cast(null AS books) FROM stamps",
    ],
    // Takes `$1 … $` for a text between two delimiters.
    [
      "$1",
      "SELECT 1 FROM stamps WHERE id = $1 OR id IN (SELECT book FROM loans WHERE id = $2)",
      ["read loans"],
      "SELECT 1 FROM stamps WHERE id = $1 OR id IN (SELECT id FROM stamps WHERE id = $2)",
    ],
    // Ends an E'…' at the quote a backslash takes along, or a plain text after it.
    [
      "E'…'",
      "SELECT E'\\'' FROM books WHERE at = ''",
      ["read books"],
      "SELECT E'\\' FROM books --' FROM stamps",
    ],
    [
      "a backslash in a plain text",
      "SELECT '\\' FROM books --'",
      ["read books"],
      "SELECT '\\' FROM stamps --' FROM books",
    ],
    // Reads on inside a text between dollars, or ends it at another tag's.
    [
      "$tag$…$tag$",
      "SELECT $tag$ it's $tag$, $$ ' $$ FROM books",
      ["read books"],
      "SELECT $tag$ $$ FROM books $tag$, $$ FROM books $$ FROM stamps",
    ],
    // Compares names whatever their case, or none without quotes.
    [
      '"quoted" names',
      'DELETE FROM "books"; DELETE FROM LOANS',
      ["write books", "write loans"],
      'DELETE FROM "Books"; DELETE FROM STAMPS',
    ],
    // Takes a name with its schema for a function once parentheses follow it.
    [
      "schema.table",
      'INSERT INTO library.books (id) SELECT id FROM "library"."loans"',
      ["read loans", "write books"],
      'INSERT INTO books.stamps (id) SELECT id FROM "books"."stamps"',
    ],
    // Knows the first table of a TRUNCATE alone.
    [
      "truncate a, b",
      "TRUNCATE stamps, ONLY loans, books RESTART IDENTITY CASCADE",
      ["write books", "write loans"],
      'TRUNCATE stamps, ONLY "Books" RESTART IDENTITY CASCADE',
    ],
    // Takes the UPDATE, DELETE and INSERT of a WHEN for statements of their own.
    [
      "merge into",
      "MERGE INTO books USING loans l ON l.book = books.id WHEN MATCHED THEN UPDATE SET at = 1, id = 2 WHEN NOT MATCHED THEN INSERT (id) VALUES (1)",
      ["read loans", "write books"],
      "MERGE INTO stamps s USING (VALUES (1)) AS books (id) ON books.id = s.id WHEN MATCHED THEN DELETE WHEN NOT MATCHED THEN INSERT (id) VALUES (1)",
    ],
    // Takes every COPY for the same, or the columns for a function's arguments.
    [
      "copy from",
      "COPY books (id, title) FROM STDIN WITH (FORMAT csv)",
      ["write books"],
      "COPY stamps (id, at) FROM STDIN WITH (FORMAT csv)",
    ],
    [
      "copy to",
      "COPY books (id) TO STDOUT; COPY (SELECT id FROM loans) TO STDOUT",
      ["read books", "read loans"],
      "COPY stamps (id) TO STDOUT; COPY (SELECT id FROM stamps) TO STDOUT",
    ],
    // Takes a lock for a change, or the UPDATE of its mode for a statement.
    [
      "lock table",
      "LOCK TABLE stamps, books IN SHARE UPDATE EXCLUSIVE MODE",
      ["read books"],
      "LOCK TABLE stamps IN SHARE UPDATE EXCLUSIVE MODE",
    ],
    // Takes the first name for the table's.
    [
      "create index concurrently",
      "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS late ON books USING btree (id)",
      ["write books"],
      "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS books ON stamps USING btree (id)",
    ],
    // Knows `--` only before a space, as MySQL does, or `#` as a comment.
    [
      "-- to the end of the line",
      "SELECT 1 --FROM stamps\nFROM books",
      ["read books"],
      "SELECT 1 --FROM books\nFROM stamps",
    ],
    ["#>", "SELECT at #> '{a}' FROM books", ["read books"], "SELECT at #> '{a}' FROM stamps"],
    // Ends a comment at the first end it meets.
    [
      "a comment in a comment",
      "SELECT 1 /* a /* b */ FROM stamps */ FROM books",
      ["read books"],
      "SELECT 1 /* a /* b */ FROM books */ FROM stamps",
    ],
    // Takes the function for a table, or ends the list at it.
    [
      "a function that returns rows",
      "SELECT 1 FROM generate_series(1, 2) AS g (n), unnest($1::int[]) WITH ORDINALITY AS u (a, b), loans",
      ["read loans"],
      "SELECT 1 FROM generate_series(1, 2) AS loans (n), unnest($1::int[]) WITH ORDINALITY AS u (a, b), stamps",
    ],
    [
      "rows from",
      "SELECT 1 FROM ROWS FROM (generate_series(1, 2), unnest($1)) AS r (a, b), loans",
      ["read loans"],
      "SELECT 1 FROM ROWS FROM (generate_series(1, 2), unnest($1)) AS loans (a, b), stamps",
    ],
    // Takes LATERAL for a table.
    [
      "lateral",
      "SELECT 1 FROM stamps s, LATERAL (SELECT 1 FROM loans WHERE id = s.id) l, members",
      ["read loans", "read members"],
      "SELECT 1 FROM stamps s, LATERAL unnest(s.at) AS loans (id) JOIN LATERAL (SELECT 1 FROM stamps) l ON true",
    ],
    // Takes a table of the server for one of the program that nobody declared, or says nothing of it.
    [
      "a table of the server",
      "SELECT 1 FROM pg_catalog.pg_class, pg_stat_activity, information_schema.columns",
      [
        "unread information_schema.columns",
        "unread pg_catalog.pg_class",
        "unread pg_stat_activity",
      ],
      "SELECT pg_catalog.now(), pg_stat_get_db_numbackends(1) FROM stamps",
    ],
    // Takes ONLY for the table, or the star after one for its alias.
    [
      "only a table, and one with its heirs",
      "UPDATE ONLY books * SET at = 1; SELECT 1 FROM ONLY (loans), members",
      ["read loans", "read members", "write books"],
      "UPDATE ONLY stamps * SET at = 1; SELECT 1 FROM ONLY (stamps), stamps",
    ],
    // Knows CREATE TABLE's own name alone.
    [
      "a table made of another",
      "CREATE TABLE stamps (LIKE books INCLUDING ALL); CREATE UNLOGGED TABLE stamps () INHERITS (loans, members)",
      ["read books", "read loans", "read members"],
      "CREATE TABLE stamps (at text CHECK (at LIKE 'books')); CREATE UNLOGGED TABLE stamps () INHERITS (stamps)",
    ],
    [
      "a partition",
      "CREATE TABLE stamps PARTITION OF books FOR VALUES IN (1); ALTER TABLE stamps ATTACH PARTITION loans DEFAULT",
      ["write books", "write loans"],
      "CREATE TABLE stamps PARTITION OF stamps FOR VALUES IN (1); ALTER TABLE stamps ATTACH PARTITION stamps DEFAULT",
    ],
    // Takes a renamed column for a renamed table.
    [
      "alter table, renamed",
      "ALTER TABLE IF EXISTS ONLY stamps RENAME TO books",
      ["write books"],
      "ALTER TABLE IF EXISTS ONLY stamps RENAME at TO books",
    ],
    // Reads a SELECT that makes a table as one that only reads.
    [
      "select into",
      "SELECT id INTO TEMP TABLE books FROM loans",
      ["read loans", "write books"],
      "SELECT id INTO TEMP TABLE stamps FROM stamps",
    ],
    // Takes the DELETE of ON COMMIT for a statement.
    [
      "on commit delete rows",
      "CREATE TEMP TABLE books (id int) ON COMMIT DELETE ROWS",
      ["write books"],
      "CREATE TEMP TABLE stamps (id int) ON COMMIT DELETE ROWS",
    ],
    // Says nothing of a statement it cannot follow.
    [
      "what it does not know",
      "DO $$ BEGIN DELETE FROM books; END $$; VACUUM books; COMMENT ON TABLE books IS ''; DROP INDEX late",
      [
        "unread COMMENT ON TABLE books",
        "unread DO",
        "unread DROP INDEX late",
        "unread VACUUM books",
      ],
      "SET lock_timeout = '1s'; BEGIN; SHOW lock_timeout; NOTIFY books; COMMIT",
    ],
    [
      "a function made",
      "CREATE OR REPLACE FUNCTION late() RETURNS int AS $$ SELECT 1 FROM books $$ LANGUAGE sql",
      ["unread CREATE OR REPLACE FUNCTION"],
      "SELECT late() FROM stamps",
    ],
  ];

  test.each(pairs)("%s, in a template", (_, bad, found, good) => {
    expect(refused(inTemplate(bad))).toEqual(found);
    expect(refused(inTemplate(good))).toEqual([]);
  });

  test.each(pairs)("%s, given to the driver", (_, bad, found, good) => {
    expect(refused(inDriver(bad))).toEqual(found);
    expect(refused(inDriver(good))).toEqual([]);
  });

  // Kills a reader that takes a column of the same name for the statement.
  test("a fragment that begins with a column named as a statement is", () => {
    const fragment = (text: string): string =>
      `import { sql } from "drizzle-orm"; export const where = sql\`${text}\`;`;
    expect(refused(fragment("comment IS NOT NULL AND lock = 1"))).toEqual([]);
    expect(refused(fragment("COMMENT ON COLUMN stamps.at IS ''"))).toEqual([
      "unread COMMENT ON COLUMN stamps",
    ]);
  });
});

/** SQL that is one table's in Postgres and a text's in MySQL. */
const QUOTED = 'DELETE FROM "books"';

describe("the dialect of a file", () => {
  const MYSQL_TABLES: Tree = {
    "src/library/more.ts":
      'import { mysqlTable } from "drizzle-orm/mysql-core"; export const loans = mysqlTable("loans", {});',
  };

  // Kills one dialect for a whole program, and a file's told by its own imports alone.
  test.each([
    ["the driver it loads, Postgres's", 'import { Pool } from "pg";', ["write books"]],
    ["the driver it loads, MySQL's", 'import { Pool } from "mysql2/promise";', ["unread FROM"]],
    ["the driver a file it loads does", 'import "./pg";', ["write books"]],
    ["the other driver a file it loads does", 'import "./mysql";', ["unread FROM"]],
    ["the tables declared, where it loads neither", "", ["write books"]],
  ])("%s", (_, imports, found) => {
    const more: Tree = {
      "src/desk/pg.ts": 'import "pg";',
      "src/desk/mysql.ts": 'import "mysql2";',
    };
    const source = `${imports} export const run = (pool: Pool) => pool.query('${QUOTED}');`;
    expect(refused(source, more)).toEqual(found);
  });

  // Kills a reader that picks one of two dialects where nothing says which.
  test("in a program of both, a file that loads neither is read as either", () => {
    const run = (text: string): string => `export const run = (db) => db.execute('${text}');`;
    expect(refused(run("DELETE FROM `loans`"), MYSQL_TABLES)).toContain("write loans");
    expect(refused(run('DELETE FROM "loans"'), MYSQL_TABLES)).toContain("write loans");
    expect(refused(run("DELETE FROM stamps"), MYSQL_TABLES)).toEqual([]);
  });

  // Regression, of either dialect: a changed table before the parentheses of its columns was taken for a function, and passed.
  test.each([
    ["with its database", "INSERT INTO city.loans (id) VALUES (1)", "city.stamps"],
    ["after REPLACE alone", "REPLACE loans (id) VALUES (1)", "stamps"],
  ])("MySQL's table %s", (_, text, own) => {
    const run = (sql: string): string =>
      `import "mysql2"; export const run = (pool) => pool.query('${sql}');`;
    expect(refused(run(text))).toEqual(["write loans"]);
    expect(refused(run(text.replace(/\S*loans/, own)))).toEqual([]);
  });

  // Kills a client known by MySQL's names and types alone: what the program does not say is SQL where a database is given it.
  test.each([
    ["its name", "export const run = (sql, text) => sql.unsafe(text);"],
    [
      "the driver's class",
      'import { PGlite } from "@electric-sql/pglite"; const own = new PGlite(); own.query(text);',
    ],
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
    const cabinet = source.replaceAll(/\b(?:sql|PGlite|PoolClient|PgDatabase)\b(?!\/)/g, "Cabinet");
    expect(refused(cabinet)).toEqual([]);
  });

  // Kills a Prisma program read as MySQL whatever its schema says.
  test.each([
    ["postgresql", ["write Book"]],
    ["mysql", ["unread FROM"]],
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
      [FILE]: `export const run = (prisma) => prisma.$executeRawUnsafe('${QUOTED}');`,
    });
    expect(judgement.errors).toEqual([]);
    expect(linesOf(judgement)).toEqual(found.map((line) => line.replace(" ", ` ${FILE} -> `)));
  });
});
