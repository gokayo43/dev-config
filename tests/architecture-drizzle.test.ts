/**
 * What the check sees of a Drizzle program's tables: one sample for each form
 * a read or a write is written in, with what it holds counted by hand.
 */
import { describe, expect, test } from "bun:test";

import { seen } from "./architecture-library.ts";

const IMPORTS = `import { books, loans, members } from "~/library/tables";\n`;

// Each row is one written form; the wrong implementation it kills is a reader
// that does not know the form and says nothing.
describe("a Drizzle sample", () => {
  test.each<[string, string, string[]]>([
    ["insert", "await db.insert(books).values({ id: 1 });", ["write books"]],
    ["update", "await tx.update(books).set({ title });", ["write books"]],
    ["delete", "await db.delete(loans).where(eq(loans.id, 1));", ["write loans"]],
    ["from", "db.select().from(books);", ["read books"]],
    [
      "each join",
      "db.select().from(loans).innerJoin(books, on).leftJoin(members, on);",
      ["read books", "read loans", "read members"],
    ],
    ["$count", "db.$count(books);", ["read books"]],
    [
      "either side of a condition",
      "db.select().from(late ? loans : books);",
      ["read books", "read loans"],
    ],
    ["a constant", "const shelf = books; db.insert(shelf).values(row);", ["write books"]],
    ["an optional call", "db?.insert?.(books)?.values(row);", ["write books"]],
    ["a cast", "db.insert(books as never).values(row);", ["write books"]],
    ["a column alone", "const by = eq(books.id, loans.bookId);", []],
    ["the row's type", "type Row = typeof books.$inferSelect;", []],
    ["a parameter of the same name", "const f = (books) => run(books);", []],
    ["a member of the same name", "const f = (box) => run(box.books);", []],
    ["columns selected", "db.select({ book: books, by: loans.id }).from(loans);", ["read loans"]],
    [
      "a row lock of one table",
      'db.select().from(loans).for("update", { of: loans });',
      ["read loans"],
    ],
    ["handed on", "run(books);", ["unread run(books)"]],
    ["handed on in an object", "run({ table: books });", ["unread run({ table: books })"]],
    [
      "chosen by name",
      "const all = { books, loans }; db.delete(all[name]).where(x);",
      ["unread all[name]", "unread delete(all[name])"],
    ],
    [
      "a constant of tables, by a key",
      "const all = { books, loans }; db.delete(all.books).where(x);",
      ["write books"],
    ],
    [
      "in a loop",
      "for (const each of [books, loans]) db.delete(each).where(x);",
      ["unread books", "unread delete(each)", "unread loans"],
    ],
    ["returned", "const f = () => books;", ["unread books"]],
    [
      "a table the text does not say",
      "const f = (table) => db.select().from(table);",
      ["unread from(table)"],
    ],
    ["another library's from", "Array.from(rows);", []],
    ["another library's delete", "cache.delete(key);", []],
  ])("%s", (_, source, expected) => {
    expect(seen("drizzle", IMPORTS + source)).toEqual(expected);
  });

  test.each<[string, string, Record<string, string>, string[]]>([
    [
      "alias()",
      `import { alias } from "drizzle-orm/mysql-core"; import { books } from "~/library/tables";
       const twin = alias(books, "twin"); db.select().from(twin);`,
      {},
      ["read books"],
    ],
    [
      "a rename on import",
      `import { books as titles } from "~/library/tables"; db.insert(titles).values(row);`,
      {},
      ["write books"],
    ],
    [
      "a namespace",
      `import * as t from "~/library/tables"; db.insert(t.books).values(row);`,
      {},
      ["write books"],
    ],
    [
      "a namespace handed on",
      `import * as t from "~/library/tables"; run(t);`,
      {},
      ["unread run(t)"],
    ],
    [
      "a re-export under another name",
      `import { titles } from "~/library/all"; db.insert(titles).values(row);`,
      { "src/library/all.ts": `export { books as titles } from "./tables";` },
      ["write books"],
    ],
    [
      "export *",
      `import { books } from "~/library/all"; db.insert(books).values(row);`,
      { "src/library/all.ts": `export * from "./tables";` },
      ["write books"],
    ],
    [
      "a constant of another file",
      `import { titles } from "~/library/all"; run(titles);`,
      { "src/library/all.ts": `import { books } from "./tables"; export const titles = books;` },
      ["unread run(titles)"],
    ],
    [
      "the client that is handed every table",
      `import { drizzle } from "drizzle-orm/mysql2"; import * as schema from "~/library/tables";
       export const db = drizzle(pool, { schema });`,
      {},
      [],
    ],
  ])("%s", (_, source, tree, expected) => {
    expect(seen("drizzle", source, { tree })).toEqual(expected);
  });

  test.each<[string, string, string[]]>([
    ["findMany", "db.query.books.findMany();", ["read books"]],
    ["a key in quotes", 'db.query["books"].findFirst({});', ["read books"]],
    ["taken apart", "const { books } = db.query; books.findMany();", ["read books"]],
    [
      "with, two deep",
      "db.query.books.findMany({ with: { loans: { with: { member: true } } } });",
      ["read books", "read loans", "read members"],
    ],
    [
      "with switched off",
      "db.query.books.findMany({ with: { loans: undefined } });",
      ["read books", "read loans"],
    ],
    [
      "with from a constant",
      "const loan = { with: { member: true } } as const; db.query.books.findMany({ with: { loans: loan } });",
      ["read books", "read loans", "read members"],
    ],
    [
      "with through a spread",
      "const all = { loans: true }; db.query.books.findMany({ with: { ...all } });",
      ["read books", "read loans"],
    ],
    [
      "a relation nobody declared",
      "db.query.books.findMany({ with: { shelf: true } });",
      ["read books", "unread with shelf of books"],
    ],
    [
      "options the text does not say",
      "const f = (o) => db.query.books.findMany(o);",
      ["read books", "unread o"],
    ],
    [
      "a table chosen by name",
      "const f = (n) => db.query[n].findMany();",
      ["unread db.query[n]", "unread db.query[n].findMany"],
    ],
    ["a query handed on", "run(db.query.books);", ["read books", "unread db.query.books"]],
    ["another query object", "const f = (request) => request.query.page;", []],
  ])("a relational query: %s", (_, source, expected) => {
    expect(seen("drizzle", source)).toEqual(expected);
  });

  test("helpers say what a function does with its table", () => {
    const source = `${IMPORTS} patch(tx, books, row); crud({ table: loans }); count(members.id);`;
    const helpers = [
      { name: "patch", table: { argument: 2 }, does: "write" },
      { name: "crud", table: { key: "table" }, does: "write" },
      { name: "count", table: { columnOf: 1 }, does: "read" },
    ] as const;
    expect(seen("drizzle", source, { tables: { helpers } })).toEqual([
      "read members",
      "write books",
      "write loans",
    ]);
  });
});

const SQL = `import { sql } from "drizzle-orm"; ${IMPORTS}`;

describe("SQL as text", () => {
  test.each<[string, string, string[]]>([
    ["insert into", "INSERT INTO books (id) VALUES (1)", ["write books"]],
    ["insert ignore", "insert ignore into `books` (id) values (1)", ["write books"]],
    [
      "insert from a select",
      "INSERT INTO books SELECT * FROM loans",
      ["read loans", "write books"],
    ],
    [
      "on duplicate key update",
      "INSERT INTO books VALUES (1) ON DUPLICATE KEY UPDATE id = 1",
      ["write books"],
    ],
    ["replace into", "REPLACE INTO books VALUES (1)", ["write books"]],
    ["update", "UPDATE books SET title = 'from loans'", ["write books"]],
    [
      "update by a join",
      "UPDATE books b JOIN loans l ON l.bookId = b.id SET b.title = ''",
      ["read loans", "write books"],
    ],
    ["delete from", "DELETE FROM loans WHERE id = 1", ["write loans"]],
    [
      "delete by a join",
      "DELETE l FROM loans l JOIN books b ON b.id = l.bookId",
      ["read books", "write loans"],
    ],
    ["delete using", "DELETE FROM l USING loans AS l JOIN books", ["read books", "write loans"]],
    ["truncate", "TRUNCATE TABLE loans", ["write loans"]],
    ["load data", "LOAD DATA LOCAL INFILE 'x' INTO TABLE books", ["write books"]],
    ["create table", "CREATE TABLE IF NOT EXISTS books (id int)", ["write books"]],
    ["alter table", "ALTER TABLE books ADD COLUMN x int", ["write books"]],
    ["drop table", "DROP TABLE books, loans", ["write books", "write loans"]],
    ["rename table", "RENAME TABLE books TO loans", ["write books", "write loans"]],
    [
      "from and join",
      "SELECT 1 FROM books b LEFT JOIN loans USING (id)",
      ["read books", "read loans"],
    ],
    ["from with a comma", "SELECT 1 FROM books b, loans", ["read books", "read loans"]],
    ["a subselect", "SELECT (SELECT 1 FROM loans) FROM books", ["read books", "read loans"]],
    ["a name with its database", "SELECT 1 FROM city.books", ["read books"]],
    ["for update", "SELECT 1 FROM books FOR UPDATE", ["read books"]],
    [
      "with",
      "WITH late AS (SELECT 1 FROM loans) SELECT 1 FROM late JOIN books",
      ["read books", "read loans"],
    ],
    [
      "a comment and a text",
      "SELECT 'FROM loans' /* FROM loans */ FROM books -- FROM loans",
      ["read books"],
    ],
    [
      "extract and trim",
      "SELECT EXTRACT(YEAR FROM day), TRIM(' ' FROM name) FROM books",
      ["read books"],
    ],
    ["no table at all", "SELECT RELEASE_LOCK('x')", []],
    ["a name that is no table", "SELECT 1 FROM shelves", ["unread shelves"]],
    [
      "a table of the server",
      "SELECT 1 FROM information_schema.tables",
      ["unread information_schema.tables"],
    ],
    ["a statement it does not know", "CALL tidy_up()", ["unread CALL tidy_up"]],
  ])("%s", (_, text, expected) => {
    expect(seen("drizzle", `${SQL} db.execute(sql\`${text.replaceAll("`", "\\`")}\`);`)).toEqual(
      expected,
    );
    // The same text as a string, which another reader of it must not see otherwise.
    expect(seen("drizzle", `pool.query(${JSON.stringify(text)});`)).toEqual(expected);
  });

  test.each<[string, string, string[]]>([
    [
      "a table object",
      "db.execute(sql`UPDATE ${books} SET ${books.title} = ${title}`);",
      ["write books"],
    ],
    [
      "a fragment in another",
      "const late = sql`JOIN ${loans} ON 1`; db.execute(sql`SELECT 1 FROM ${books} ${late}`);",
      ["read books", "read loans"],
    ],
    [
      "a name a fragment takes from the text around it",
      "const rest = sql`SELECT 1 FROM late`; db.execute(sql`WITH late AS (SELECT 1 FROM ${loans}) ${rest}`);",
      ["read loans"],
    ],
    ["sql.identifier", 'db.execute(sql`DELETE FROM ${sql.identifier("loans")}`);', ["write loans"]],
    ["sql.raw", 'db.execute(sql.raw("DELETE FROM " + "loans"));', ["write loans"]],
    [
      "sql.raw of what the text does not say",
      "const f = (text) => sql.raw(text);",
      ["unread text"],
    ],
    [
      "sql.join",
      "db.execute(sql.join([sql`DELETE FROM`, sql`${loans}`], sql` `));",
      ["write loans"],
    ],
    [
      "a name put together",
      "const f = (y) => db.execute(sql.raw(`DELETE FROM loans_${y}`));",
      ["unread loans_…"],
    ],
    [
      "a table the text does not say",
      "const f = (t) => db.execute(sql`DELETE FROM ${t}`);",
      ["unread t"],
    ],
    ["a value", "db.execute(sql`SELECT ${from} FROM ${books} WHERE id = ${id}`);", ["read books"]],
    ["where a table would stand", "db.select().from(sql`loans l`);", ["read loans"]],
    [
      "a statement given to nothing that runs it",
      'const text = "DELETE FROM loans"; run(text);',
      ['unread "DELETE FROM loans"'],
    ],
    ["prose", 'const text = "Update the books and take one from loans"; run(text);', []],
  ])("built with %s", (_, source, expected) => {
    expect(seen("drizzle", `${SQL} ${source}`)).toEqual(expected);
  });

  test("a function the map says takes SQL is read as one that runs it", () => {
    const source = 'migrate("DELETE FROM loans");';
    expect(seen("drizzle", source)).toEqual(['unread "DELETE FROM loans"']);
    expect(seen("drizzle", source, { tables: { sql: ["migrate"] } })).toEqual(["write loans"]);
  });
});
