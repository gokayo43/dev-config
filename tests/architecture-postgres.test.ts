/**
 * What the check sees of a program on Postgres, and what its reader finds in a
 * text of Postgres, which Postgres's own parser reads beside it.
 */
import { describe, expect, test } from "bun:test";

import { DIALECTS, POSTGRES } from "../architecture/dialects.ts";
import { readsAsSql, readSql } from "../architecture/sql.ts";
import type { Piece } from "../architecture/sql-tokens.ts";
import { IMPORTS, q, refused } from "./architecture-postgres-library.ts";
import { tablesIn } from "./postgres-parser.ts";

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
    // Takes the table a row is locked in for one that stands where none is read.
    [
      "a row lock",
      "db.execute(sql`select 1 from ${loans} for update of ${loans} skip locked`);",
      ["read loans"],
      "db.execute(sql`select 1 from ${stamps} for update of ${stamps} skip locked`);",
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

/** What the reader finds in a text, as Postgres's parser would say it. */
function read(...pieces: readonly string[]): string[] {
  const written = pieces.flatMap((text, index): Piece<string>[] =>
    index === 0
      ? [{ text, by: "" }]
      : [
          { hole: "value", by: "" },
          { text, by: "" },
        ],
  );
  const { uses, unread, loose } = readSql(written, POSTGRES);
  const found = [
    ...uses.map(({ does, table }) => `${does} ${"key" in table ? table.key : table.hole}`),
    ...unread.map(({ text }) => `unread ${text}`),
    ...loose.map(({ hole, begins }) => `${begins} ${hole}`),
  ];
  return [...new Set(found)].toSorted();
}

// Each comment names the wrong reader that the rows under it tell from the right one.
describe("SQL of Postgres, as its own parser reads it", () => {
  test.each<[text: string, found: string[]]>([
    // Takes the UPDATE of ON CONFLICT for one that changes a table named `set`.
    [
      "INSERT INTO books (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET at = excluded.at, id = 2",
      ["write books"],
    ],
    // Takes what follows the comma after RETURNING for another table.
    ["DELETE FROM loans RETURNING id, book", ["write loans"]],
    // Takes what follows the second comma for one more column that is set.
    [
      "UPDATE stamps SET id = 1, at = l.at FROM loans l, members m WHERE m.id = l.id",
      ["read loans", "read members", "write stamps"],
    ],
    // Takes the parentheses after SET for a function's, and what follows for its.
    [
      "UPDATE stamps SET (id, at) = (SELECT id, at FROM loans) FROM members",
      ["read loans", "read members", "write stamps"],
    ],
    // Takes the tables before USING for names of those after it, as MySQL does.
    [
      "DELETE FROM stamps USING loans, members WHERE loans.id = stamps.id",
      ["read loans", "read members", "write stamps"],
    ],
    // Knows a WITH only where its parentheses follow AS.
    [
      "WITH late AS MATERIALIZED (SELECT id FROM loans), b AS NOT MATERIALIZED (SELECT id FROM books) SELECT late.id FROM late, b",
      ["read books", "read loans"],
    ],
    // Takes the columns SEARCH and CYCLE name for the end of the WITH.
    [
      "WITH RECURSIVE t (n) AS (SELECT id FROM loans) SEARCH DEPTH FIRST BY n SET o, u AS (SELECT 1) SELECT 1 FROM t, u",
      ["read loans"],
    ],
    [
      "WITH RECURSIVE t (n) AS (SELECT id FROM loans) CYCLE n SET y TO true DEFAULT false USING path, u AS (SELECT 1) SELECT 1 FROM t, u",
      ["read loans"],
    ],
    // Reads no change but the last statement's.
    [
      "WITH gone AS (DELETE FROM loans RETURNING id) INSERT INTO stamps SELECT id FROM gone",
      ["write loans", "write stamps"],
    ],
    // Hides a changed table behind a WITH of its name, where Postgres changes the table.
    [
      "WITH books AS (SELECT id FROM stamps) DELETE FROM books WHERE id IN (SELECT id FROM books)",
      ["read stamps", "write books"],
    ],
    // Takes the UPDATE of a row lock for a change, or an alias it names for a table.
    [
      "SELECT 1 FROM stamps s, books b FOR UPDATE OF s, b SKIP LOCKED",
      ["read books", "read stamps"],
    ],
    ["SELECT 1 FROM stamps loans FOR NO KEY UPDATE OF loans", ["read stamps"]],
    ["SELECT 1 FROM stamps loans FOR SHARE OF loans", ["read stamps"]],
    // Takes a type for a table.
    ["SELECT '1'::int, null::books, cast(null AS members) FROM loans", ["read loans"]],
    // Takes `$1 … $` for a text between two delimiters.
    [
      "SELECT 1 FROM stamps WHERE id = $1 OR id IN (SELECT book FROM loans WHERE id = $2)",
      ["read loans", "read stamps"],
    ],
    // Ends an E'…' at the quote a backslash takes along, or a plain text after it.
    ["SELECT E'\\'' FROM books WHERE at = ''", ["read books"]],
    ["SELECT '\\' FROM books --' FROM stamps", ["read books"]],
    // Reads on inside a text between dollars, or ends it at another tag's.
    ["SELECT $tag$ it's $tag$, $$ ' $$ FROM books", ["read books"]],
    ["SELECT $tag$ $$ FROM books $tag$, $$ FROM books $$ FROM stamps", ["read stamps"]],
    // Compares names whatever their case, or none without quotes.
    [
      'DELETE FROM "books"; DELETE FROM "Books"; DELETE FROM LOANS',
      ["write Books", "write books", "write loans"],
    ],
    // Takes a name with its schema for a function once parentheses follow it.
    [
      'INSERT INTO library.books (id) SELECT id FROM "library"."loans"',
      ["read loans", "write books"],
    ],
    // Knows the first table of a TRUNCATE alone.
    [
      'TRUNCATE stamps, ONLY loans, "Books" RESTART IDENTITY CASCADE',
      ["write Books", "write loans", "write stamps"],
    ],
    // Takes the UPDATE, DELETE and INSERT of a WHEN for statements of their own.
    [
      "MERGE INTO books USING loans l ON l.book = books.id WHEN MATCHED THEN UPDATE SET at = 1, id = 2 WHEN NOT MATCHED THEN INSERT (id) VALUES (1)",
      ["read loans", "write books"],
    ],
    [
      "MERGE INTO stamps s USING (VALUES (1)) AS books (id) ON books.id = s.id WHEN MATCHED THEN DELETE",
      ["write stamps"],
    ],
    // Takes every COPY for the same, or the columns for a function's arguments.
    ["COPY books (id, title) FROM STDIN WITH (FORMAT csv)", ["write books"]],
    [
      "COPY books (id) TO STDOUT; COPY (SELECT id FROM loans) TO STDOUT",
      ["read books", "read loans"],
    ],
    // Takes a lock for a change, or the UPDATE of its mode for a statement.
    ["LOCK TABLE stamps, books IN SHARE UPDATE EXCLUSIVE MODE", ["read books", "read stamps"]],
    // Takes the first name for the table's.
    [
      "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS late ON books USING btree (id)",
      ["write books"],
    ],
    // Knows `--` only before a space, as MySQL does, or `#` as a comment.
    ["SELECT 1 --FROM stamps\nFROM books", ["read books"]],
    ["SELECT at #> '{a}' FROM books", ["read books"]],
    // Ends a comment at the first end it meets.
    ["SELECT 1 /* a /* b */ FROM stamps */ FROM books", ["read books"]],
    // Takes the function for a table, or ends the list at it.
    [
      "SELECT 1 FROM generate_series(1, 2) AS g (n), unnest($1::int[]) WITH ORDINALITY AS u (a, b), loans",
      ["read loans"],
    ],
    ['SELECT 1 FROM "public"."search_all"(1), "myFunc"(1) f, loans', ["read loans"]],
    [
      "SELECT 1 FROM ROWS FROM (generate_series(1, 2), unnest($1)) AS r (a, b), loans",
      ["read loans"],
    ],
    // Takes the word before a list in parentheses for a function.
    [
      "SELECT 1 FROM stamps JOIN (loans CROSS JOIN members) ON true",
      ["read loans", "read members", "read stamps"],
    ],
    // Takes LATERAL for a table.
    [
      "SELECT 1 FROM stamps s, LATERAL (SELECT 1 FROM loans WHERE id = s.id) l, members",
      ["read loans", "read members", "read stamps"],
    ],
    // Takes a comma between brackets for the next table's.
    [
      "SELECT 1 FROM stamps s JOIN loans l ON l.id = s.id AND s.tags = ARRAY['a', 'b'] WHERE true",
      ["read loans", "read stamps"],
    ],
    [
      "SELECT 1 FROM stamps JOIN loans ON loans.tags && ARRAY[1, members.id], members",
      ["read loans", "read members", "read stamps"],
    ],
    ["UPDATE stamps SET tags[1] = ARRAY[1, 2], at = x FROM loans", ["read loans", "write stamps"]],
    // Takes the word after a number's point for a column.
    ["SELECT sum(id) * 100. FROM books", ["read books"]],
    // Takes the FROM of a function's arguments for the statement's.
    ["SELECT substring(at from 2), overlay(at placing 'a' from 3) FROM books", ["read books"]],
    // Takes a table of the server for one of the program that nobody declared.
    [
      "SELECT 1 FROM pg_catalog.pg_class, pg_toast.pg_toast_1, information_schema.columns",
      ["read information_schema.columns", "read pg_catalog.pg_class", "read pg_toast.pg_toast_1"],
    ],
    // Takes ONLY for the table, or the star after one for its alias.
    [
      "UPDATE books * SET at = 1; SELECT 1 FROM ONLY (loans), members",
      ["read loans", "read members", "write books"],
    ],
    // Knows CREATE TABLE's own name alone.
    [
      "CREATE TABLE stamps (LIKE books INCLUDING ALL); CREATE UNLOGGED TABLE stamps () INHERITS (loans, members)",
      ["read books", "read loans", "read members", "write stamps"],
    ],
    ["CREATE TABLE stamps (at text CHECK (at LIKE 'books'))", ["write stamps"]],
    [
      "CREATE TABLE stamps (id int REFERENCES members (id) ON DELETE CASCADE ON UPDATE SET NULL)",
      ["write stamps"],
    ],
    [
      "CREATE TABLE stamps PARTITION OF books FOR VALUES IN (1); ALTER TABLE stamps ATTACH PARTITION loans DEFAULT",
      ["write books", "write loans", "write stamps"],
    ],
    ["ALTER TABLE stamps DETACH PARTITION loans", ["write loans", "write stamps"]],
    ["ALTER TABLE stamps INHERIT loans", ["write loans", "write stamps"]],
    [
      "ALTER TABLE stamps ADD CHECK (id > 0) NO INHERIT, ADD CHECK (id > 1) NO INHERIT NOT VALID, NO INHERIT loans; ALTER TABLE stamps ADD CHECK (id > 0) NO INHERIT",
      ["write loans", "write stamps"],
    ],
    // Takes a renamed column for a renamed table.
    ["ALTER TABLE IF EXISTS ONLY stamps RENAME TO books", ["write books", "write stamps"]],
    ["ALTER TABLE IF EXISTS ONLY stamps RENAME at TO books", ["write stamps"]],
    // Reads a SELECT that makes a table as one that only reads, or a word before the table for it.
    ["SELECT id INTO TEMP TABLE books FROM loans", ["read loans", "write books"]],
    ["SELECT 1 INTO UNLOGGED books", ["write books"]],
    ["CREATE GLOBAL TEMPORARY TABLE books (id int) ON COMMIT DELETE ROWS", ["write books"]],
    ["CREATE LOCAL TEMP TABLE books (id int)", ["write books"]],
    ["DROP FOREIGN TABLE IF EXISTS books, loans CASCADE", ["write books", "write loans"]],
    // Knows a word of MySQL's where Postgres has a name or a statement of its own.
    ["SELECT id, straight_join FROM loans; LOAD 'late'", ["read loans"]],
    // Stops at a statement that names no table.
    ["SET lock_timeout = '1s'; BEGIN; SHOW lock_timeout; NOTIFY books; COMMIT", []],
    [
      "DECLARE late CURSOR FOR SELECT id FROM loans; FETCH 9 FROM late; MOVE NEXT FROM late",
      ["read loans"],
    ],
  ])("%s", async (text, found) => {
    expect(await tablesIn(text)).toEqual(found);
    expect(read(text)).toEqual(found);
  });

  // Kills a reader that says nothing of a statement it cannot follow, one row for each such word.
  test.each<[text: string, unread: string]>([
    ["ANALYZE books", "ANALYZE books"],
    ["ANALYZE (VERBOSE) books", "ANALYZE"],
    ["CALL late()", "CALL late"],
    ["CLUSTER books", "CLUSTER books"],
    ["CLUSTER (VERBOSE) books", "CLUSTER"],
    ["COMMENT ON TABLE books IS ''", "COMMENT ON TABLE books"],
    ["CREATE VIEW late AS SELECT id FROM books", "CREATE VIEW late AS"],
    [
      "CREATE OR REPLACE FUNCTION late() RETURNS int AS $$ SELECT 1 FROM books $$ LANGUAGE sql",
      "CREATE OR REPLACE FUNCTION",
    ],
    ["DO $$ BEGIN DELETE FROM books; END $$", "DO"],
    // It changes a table whose name it does not say.
    ["DROP INDEX late", "DROP INDEX late"],
    ["EXECUTE late (1)", "EXECUTE late"],
    ["GRANT SELECT ON books TO desk", "GRANT SELECT ON books"],
    ["IMPORT FOREIGN SCHEMA late FROM SERVER far INTO desk", "IMPORT FOREIGN SCHEMA late"],
    ["REASSIGN OWNED BY desk TO library", "REASSIGN OWNED BY desk"],
    ["REFRESH MATERIALIZED VIEW late", "REFRESH MATERIALIZED VIEW late"],
    ["REINDEX TABLE books", "REINDEX TABLE books"],
    ["REINDEX (VERBOSE) TABLE books", "REINDEX"],
    ["REVOKE SELECT ON books FROM desk", "REVOKE SELECT ON books"],
    ["SECURITY LABEL ON TABLE books IS 'late'", "SECURITY LABEL ON TABLE"],
    ["VACUUM books", "VACUUM books"],
    ["VACUUM (FULL) books", "VACUUM"],
  ])("unread: %s", async (text, unread) => {
    await tablesIn(text);
    expect(read(text)).toEqual([`unread ${unread}`]);
  });

  // Postgres 19 has the statement, and its parser here is 18's.
  test("unread: REPACK", () => {
    expect(read("REPACK books")).toEqual(["unread REPACK books"]);
    expect(read("REPACK (VERBOSE) books")).toEqual(["unread REPACK"]);
  });

  // Kills a reader that takes a column of the same name for the statement.
  test.each([
    "IS NULL",
    "IN (1)",
    "NOT IN (1)",
    "LIKE 'a'",
    "ILIKE 'a'",
    "SIMILAR TO 'a'",
    "BETWEEN 1 AND 2",
    "AND true",
    "OR true",
    "= 1",
    ", id",
    "ASC",
    "DESC",
    "AS late",
  ])("a fragment that begins with a column: comment %s", async (rest) => {
    const place = /^(?:ASC|DESC)/.test(rest) ? "SELECT 1 ORDER BY" : "SELECT";
    await tablesIn(`${place} comment ${rest}`);
    expect(read(`comment ${rest}`)).toEqual([]);
  });

  // Kills a reader that takes the word before a value for a part of the value's name, and says nothing of the value.
  test.each([
    ...["AS", "WITH", "WHERE", "AND", "OR", "NOT", "IN", "IS", "BY", "VALUES", "LIKE"].map(
      (word) => [`SELECT 1 ${word}`, "undefined value"] as const,
    ),
    ["SELECT", "undefined value"],
    ["SELECT 1 FROM", "read value"],
    ["SELECT 1 FROM stamps JOIN", "read value"],
    ["UPDATE", "write value"],
    ["DELETE", "write value"],
    ["TRUNCATE", "write value"],
    ["INSERT", "write value"],
    ["INSERT INTO", "write value"],
  ] as const)("a value right after %s", (before, found) => {
    expect(read(before, "").filter((each) => each !== "read stamps")).toEqual([found]);
  });

  // Kills a reader that takes the table a lock is taken on for a parameter.
  test.each(["UPDATE", "NO KEY UPDATE", "SHARE", "KEY SHARE"])(
    "a value after FOR %s OF",
    (lock) => {
      expect(read(`SELECT 1 FROM stamps, books FOR ${lock} OF books, `, "")).toEqual([
        "read books",
        "read stamps",
      ]);
    },
  );

  // Kills a reader that takes what a trigger fires on for a change.
  test.each([
    "AFTER UPDATE OR DELETE ON books",
    "BEFORE DELETE OR UPDATE OF id ON books",
    "INSTEAD OF DELETE ON books",
  ])("a part of a trigger: %s", async (part) => {
    await tablesIn(`CREATE TRIGGER late ${part} FOR EACH ROW EXECUTE FUNCTION late()`);
    expect(read(part)).toEqual([]);
  });

  // Kills a reader that takes a word after a table, where it is written or left out, for another table in its place.
  test.each([
    ["SELECT 1 FROM loans", "WHERE id = 1"],
    ["SELECT 1 FROM loans", "GROUP BY id"],
    ["SELECT 1 FROM loans", "HAVING true"],
    ["SELECT 1 FROM loans", "ORDER BY id"],
    ["SELECT 1 FROM loans", "LIMIT 1"],
    ["SELECT 1 FROM loans", "WINDOW w AS ()"],
    ["SELECT 1 FROM loans", "UNION SELECT 1"],
    ["SELECT 1 FROM loans", "EXCEPT SELECT 1"],
    ["SELECT 1 FROM loans", "INTERSECT SELECT 1"],
    ["SELECT 1 FROM loans", "FOR UPDATE"],
    ["SELECT 1 FROM loans", "TABLESAMPLE system (1)"],
    ["SELECT 1 FROM loans", "JOIN members ON true"],
    ["SELECT 1 FROM loans", "INNER JOIN members ON true"],
    ["SELECT 1 FROM loans", "LEFT JOIN members ON true"],
    ["SELECT 1 FROM loans", "RIGHT JOIN members ON true"],
    ["SELECT 1 FROM loans", "FULL JOIN members ON true"],
    ["SELECT 1 FROM loans", "CROSS JOIN members"],
    ["SELECT 1 FROM members JOIN loans", "ON true"],
    ["SELECT 1 FROM loans", "NATURAL JOIN members"],
    ["DELETE FROM loans", "USING members"],
    ["DELETE FROM loans", "RETURNING id"],
    ["INSERT INTO loans", "VALUES (1)"],
    ["INSERT INTO loans", "SELECT 1"],
    ["ALTER TABLE loans", "ADD COLUMN at int"],
    ["ALTER TABLE loans", "ALTER COLUMN at DROP NOT NULL"],
    ["ALTER TABLE loans", "DROP COLUMN at"],
  ])("%s, and then or not: %s", async (before, after) => {
    const found = await tablesIn(`${before} ${after}`);
    for (const ways of [`sql\`\` : sql\`${after}\``, `sql\`${after}\` : sql\`\``]) {
      const source = `${IMPORTS} db.execute(sql\`${before} \${late ? ${ways}}\`);`;
      expect(refused(source)).toEqual(found);
    }
  });

  // Kills a reader that takes a value where a whole statement may stand for a parameter.
  test.each([
    ["WITH late AS (", ") SELECT 1"],
    ["WITH late AS MATERIALIZED (", ") SELECT 1"],
    ["SELECT 1 FROM (", ") late"],
    ["SELECT 1 FROM stamps JOIN (", ") late ON true"],
    ["SELECT 1 FROM stamps, LATERAL (", ") late"],
    ["SELECT 1 WHERE EXISTS (", ")"],
    ["SELECT 1 WHERE 1 = ALL (", ")"],
    ["SELECT ARRAY(", ")"],
    ["COPY (", ") TO STDOUT"],
    ["SELECT 1 UNION ", ""],
    ["SELECT 1 UNION ALL ", ""],
    ["SELECT 1 EXCEPT (", ")"],
    ["SELECT 1 INTERSECT ", ""],
    ["EXPLAIN ", ""],
    ["SELECT 1; ", ""],
  ])("a statement in a value: %s…%s", async (before, after) => {
    const tables = await tablesIn(`${before}SELECT 1${after}`);
    expect(read(before, after)).toEqual(["part value", ...tables].toSorted());
  });
  test("a value that is a function's", () => {
    expect(read("SELECT upper(", ")")).toEqual(["undefined value"]);
  });
});

describe("a text that nothing says is SQL", () => {
  // Kills a reader that takes a name in quotes after `from`, `into` or `table` for SQL.
  test.each([
    'cannot read row from "books" today',
    'import { books } from "books"',
    'the table "books" is empty',
    'moved from "loans" to the archive',
    'copied into "books" (3 rows)',
    'update "books" first, then join "loans" to it',
    'with a card from "books" you may borrow',
    'select every row from "books" you want to keep',
    'truncate names from "books" after 9 letters',
    'merge into "books" by hand',
    'from "books" where nobody looks',
    "Removed from books",
  ])("prose: %s", (text) => {
    expect(refused(`say(${q(text)});`)).toEqual([]);
  });

  // Kills a reader that takes none of them for SQL.
  test.each([
    "select id from books",
    "select at.id, title from books",
    "select at as late from books",
    "select at into late from books",
    "select distinct id from books",
    "select all id from books",
    "select not at from books",
    "select exists (select 1 from books)",
    "select case when true then 1 end from books",
    "SELECT count(*) FROM books",
    "insert into books values (1)",
    "insert into books (id) values (1)",
    "insert into books as b default values",
    "insert into books default values",
    "insert into books overriding user value select 1",
    "insert into books select 1",
    "insert into books table stamps",
    "insert into books with late as (select 1) select 1",
    'update "books" set id = 1',
    "update only books b set id = 1",
    "update books as b set id = 1",
    "delete from books",
    "merge into stamps using books on true when matched then delete",
    "merge into only books b using stamps on true when matched then delete",
    'with late as (select 1) select 1 from "books"',
    "with late (id) as not materialized (select 1) select 1 from books",
    "with late as materialized (select 1) select 1 from books",
    "with recursive late as (select 1) select 1 from books",
    "truncate books",
    "truncate table books",
    "truncate only books",
    "truncate books, stamps",
    "truncate books restart identity",
    "truncate books continue identity",
    "truncate books cascade",
    "truncate books restrict",
    "create table books (id int)",
    "create global temporary table books (id int)",
    "create local temp table books (id int)",
    "create unlogged table books (id int)",
    "alter table books add at int",
    "drop table books",
    "drop foreign table books",
    "create index late on books (id)",
    "create unique index late on books (id)",
    "copy books from stdin",
    "copy books (id) to stdout",
    "copy books from program 'late'",
    "copy books to '/late'",
    "copy (select id from books) to stdout",
    "lock table books",
    "lock books in access share mode",
    "lock books in row share mode",
    "lock books in share mode",
    "lock books in exclusive mode",
    "-- late\n/* and */ (select id from books)",
  ])("SQL: %s", async (text) => {
    await tablesIn(text);
    expect(refused(`say(${q(text)});`)).toEqual([`unread ${q(text)}`]);
  });

  // The same of a part of a statement, which stands after the first of the two texts.
  test.each([
    ["SELECT 1 ", "FROM books"],
    ["INSERT ", "INTO books VALUES (1)"],
    ["TRUNCATE ", "TABLE books"],
    ["", "BEGIN; UPDATE books SET id = 1"],
    ["", 'begin; update "books" set id = 1'],
    ["select 1 ", 'from "books" where id = 1'],
    ["select 1 ", 'from "books" b where not true'],
    ["select 1 ", 'from "books" as b where exists (select 1)'],
    ["select 1 ", 'from "books" where (id = 1)'],
    ["select 1 ", 'from "books" where at like late'],
    ["select 1 ", 'from "books" where at ilike late'],
    ["select 1 ", 'from "books" where at not in (1)'],
    ["select 1 ", 'from "books" where at between 1 and 2'],
    ["select 1 ", 'from "books" where at is not null'],
    ["select 1 ", 'from "library"."books" where at is null'],
    ["select 1 ", 'from "books" b join stamps on true'],
    ["select 1 ", 'from "books" b left join stamps on true'],
    ["select 1 ", 'from "books" b right outer join stamps on true'],
    ["select 1 ", 'from "books" b full join stamps on true'],
    ["select 1 ", 'from "books" b inner join stamps on true'],
    ["select 1 ", 'from "books" b cross join stamps'],
    ["select 1 ", 'from "books" b natural join stamps'],
    ["select 1 ", 'from "books" group by id'],
    ["select 1 ", 'from "books" order by id'],
    ["select 1 ", 'from "books" limit 1'],
    ["select 1 ", 'from "books" for update'],
    ["select 1 ", 'from "books" for share'],
    ["select 1 from stamps ", 'left join "books" on true'],
    ["select 1 from stamps ", 'left join "books" b using (id)'],
    ["insert ", 'into "books" (id) values (1)'],
    ["insert ", 'into "books" select 1'],
    ["insert ", 'into "books" default values'],
    ["with late as (select 1) ", 'update "books" b set id = 1'],
    ["with late as (select 1) ", 'update only "books" set id = 1'],
    ["select ", 'id in (select id from "books")'],
  ])("a part of SQL: %s … %s", async (before, text) => {
    await tablesIn(`${before}${text}`);
    expect(refused(`say(${q(text)});`)).toEqual([`unread ${q(text)}`]);
  });

  // Kills a reader that asks the same of a text a client or `sql` is given.
  test("a part of one that is handed to a client or to `sql`", () => {
    const part = 'from "books"';
    expect(refused(`${IMPORTS} db.execute(sql\`select 1 \${sql.raw(${q(part)})}\`);`)).toEqual([
      "read books",
    ]);
    expect(refused(`${IMPORTS} export const late = sql\`from "books"\`;`)).toEqual(["read books"]);
    expect(refused(`export const run = (pool) => pool.query(${q(part)});`)).toEqual(["read books"]);
  });
});

// Kills an expression that backtracks over a comment, which doubles its time with each one more.
test.each([
  "/* a */",
  "/* ",
  "/*! ",
  "-- a\n",
  "(",
  "/* a */ -- b\n",
  'into "a" (',
  "(select ",
  'from "',
])("the time to read a text of many %p grows as its length does", (part) => {
  // Where a part more adds a third to the time the shorter takes 20 s, and where the time grows as its square the longer takes as much.
  for (const length of [38, 150_000]) {
    const text = `${part.repeat(length)}late`;
    const start = performance.now();
    for (const dialect of DIALECTS) {
      readsAsSql(text, dialect);
      readSql([{ text, by: "" }], dialect);
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  }
});
