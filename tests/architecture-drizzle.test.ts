/**
 * What the check sees of a Drizzle program's tables: one sample for each form
 * a read or a write is written in, with what it holds counted by hand.
 */
import { describe, expect, test } from "bun:test";

import type { Architecture } from "../architecture/map.ts";
import { judged, seen } from "./architecture-library.ts";

const TABLES = ["books", "loans"];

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
    [
      "each of a list, in a call back",
      "const all = [books, loans]; all.map((each) => db.delete(each));",
      ["unread all.map"],
    ],
    [
      "each of a list, with a word between",
      "const all = [books, loans]; all.forEach((each) => db.insert(each).ignore().values(row));",
      ["unread all.forEach", "unread insert(each)"],
    ],
    [
      "one of a list",
      "const all = [books, loans]; db.delete(all.find((each) => each)); db.delete(all.at(0)); db.delete(all[0]);",
      ["unread all.at", "unread all.find", "unread all[0]"],
    ],
    [
      "a list taken apart",
      "const [first] = [books, loans]; db.delete(first);",
      ["unread books", "unread loans"],
    ],
    [
      "each of an object",
      "const all = { books, loans }; Object.values(all).map((each) => db.delete(each));",
      ["unread Object.values(all)"],
    ],
    [
      "what a spread leaves",
      "const { books: one, ...rest } = { books, loans }; run(rest);",
      ["unread books", "unread loans"],
    ],
    [
      "objects that spread each other",
      "const a = { ...b }; const b = { ...a }; db.insert(a.books).values(row);",
      ["unread insert(a.books)"],
    ],
    [
      "a name given another table later",
      "let shelf = loans; shelf = books; db.delete(shelf);",
      ["unread shelf", "write books", "write loans"],
    ],
    [
      "laid over an object",
      "const all = {}; Object.assign(all, { one: books }); db.delete(all.one);",
      ["unread Object.assign(all, { one: books })", "write books"],
    ],
    [
      "a method by name, pulled off or called apart",
      "const f = (db, method) => { db[method](books); const { delete: drop } = db; drop(books); db.delete.call(db, books); };",
      ["unread db.delete.call(db, books)", "unread db[method](books)", "unread drop(books)"],
    ],
    ["how many a list holds", "const all = [books, loans]; const size = all.length;", []],
    [
      "a table given another name out of itself",
      'import { alias } from "drizzle-orm/mysql-core"; let shelf = books; shelf = alias(shelf, "twin"); db.delete(shelf);',
      ["unread shelf", "write books"],
    ],
    [
      "a query built under a name, by a function that calls itself",
      'const recent = (deep) => deep ? recent(false) : db.select().from(books).as("recent"); db.select().from(recent(true));',
      ["read books"],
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
      "require",
      'const { books } = require("~/library/tables"); db.delete(books);',
      {},
      ["write books"],
    ],
    [
      "await import",
      'const f = async () => { const { books } = await import("~/library/tables"); await db.delete(books); };',
      {},
      ["write books"],
    ],
    [
      "import and then",
      'import("~/library/tables").then(({ books }) => db.delete(books));',
      {},
      ['unread import("~/library/tables").then'],
    ],
    [
      "a default that spreads a namespace",
      'import all from "~/library/all"; db.delete(all.books);',
      { "src/library/all.ts": 'import * as t from "./tables"; export default { ...t };' },
      ["write books"],
    ],
    [
      "one of a spread namespace, handed on",
      'import { all } from "~/library/all"; run(db, all.books);',
      { "src/library/all.ts": 'import * as t from "./tables"; export const all = { ...t };' },
      ["unread run(db, all.books)"],
    ],
    [
      "a name handed on through a file and back",
      'import { titles } from "~/library/all"; db.insert(titles).values(row);',
      {
        "src/library/all.ts": 'export { titles } from "./more";',
        "src/library/more.ts": 'export * from "./names"; export * from "./tables";',
        "src/library/names.ts": 'export { books as titles } from "./more";',
      },
      ["write books"],
    ],
    [
      "a table the text does not say, in calls that may be skipped",
      "const f = (db, table) => db?.delete?.(table)?.where(x);",
      {},
      ["unread delete(table)"],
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
      "options given their parts later",
      "const options = {}; options.with = { loans: true }; db.query.books.findMany(options);",
      ["read books", "read loans"],
    ],
    [
      "an option chosen by name",
      "db.query.books.findMany({ [key]: { loans: true } });",
      ["read books", "unread [key]: { loans: true }"],
    ],
    [
      "a relation chosen by name",
      "db.query.books.findMany({ with: { [key]: true } });",
      ["read books", "unread with [key]: true of books"],
    ],
    ["every query handed on", "run(db.query);", ["unread db.query"]],
    [
      "a table chosen by name",
      "const f = (n) => db.query[n].findMany();",
      ["unread db.query[n]", "unread db.query[n].findMany"],
    ],
    ["a query handed on", "run(db.query.books);", ["read books", "unread db.query.books"]],
    ["another query object", "const f = (request) => request.query.page;", []],
    [
      "another query object's part, handed on",
      "const f = (request) => { const page = request.query.page.size; run(page); };",
      [],
    ],
    [
      "with written out of itself",
      "const loan = { with: { book: { with: { loans: null } } } }; loan.with.book.with.loans = loan; db.query.books.findMany({ with: { loans: loan } });",
      ["read books", "read loans"],
    ],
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
    expect(seen("drizzle", source, { tables: { reader: "drizzle", helpers } })).toEqual([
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
    ["replace, without into", "REPLACE books VALUES (1)", ["write books"]],
    ["insert, without into", "INSERT books VALUES (1)", ["write books"]],
    ["insert of a table", "INSERT INTO books TABLE loans", ["read loans", "write books"]],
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
    [
      "alter table, in a comment that runs",
      "/*!40000 ALTER TABLE books DISABLE KEYS */",
      ["write books"],
    ],
    [
      "exchange partition",
      "ALTER TABLE books EXCHANGE PARTITION p WITH TABLE loans",
      ["write books", "write loans"],
    ],
    ["alter table, renamed", "ALTER TABLE books RENAME TO loans", ["write books", "write loans"]],
    ["show create table", "SHOW CREATE TABLE books", []],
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
      "with, under the name of the table it reads",
      "WITH loans AS (SELECT id FROM loans) SELECT id FROM loans",
      ["read loans"],
    ],
    [
      "with, which reads itself",
      "WITH RECURSIVE loans AS (SELECT 1 UNION SELECT id FROM loans) SELECT id FROM loans",
      [],
    ],
    ["from with nothing after it", "SELECT 1 FROM", ["unread FROM"]],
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
    [
      "a text that grows",
      'const f = (table) => { let text = "DELETE FROM " + table; text += " WHERE late"; pool.execute(text); };',
      ["unread table"],
    ],
    [
      "a text that grows to a table",
      'let text = "DELETE FROM "; text += "loans"; pool.execute(text);',
      ["write loans"],
    ],
    [
      "either of two changes",
      'pool.execute(late ? "UPDATE loans SET late = 1" : "UPDATE books SET late = 1");',
      ["write books", "write loans"],
    ],
    [
      "a read or a change",
      'pool.execute(late ? "SELECT 1 FROM loans -- all" : "DELETE FROM books");',
      ["read loans", "write books"],
    ],
    [
      "either of two reads, in a list of tables",
      "db.execute(sql`SELECT 1 FROM (${late ? sql`SELECT 1 FROM loans` : sql`SELECT 1`}) a, books`);",
      ["read books", "read loans"],
    ],
    [
      "a text that goes on from itself",
      'let text = "DELETE FROM"; text = `${text} loans`; pool.execute(text);',
      ["unread FROM", "write loans"],
    ],
    [
      "a text written out of itself",
      'let late = "late"; late = `${late} AND ${late}`; late += late; pool.execute("DELETE FROM loans WHERE " + late);',
      ["write loans"],
    ],
    [
      "a text out of sight",
      "const f = (job) => pool.query(job.statement);",
      ["unread job.statement"],
    ],
    [
      "a text that begins out of sight",
      'const f = (job) => pool.query(job.statement + " LIMIT 1");',
      ["unread job.statement"],
    ],
    [
      "a second statement out of sight",
      'const f = (job) => pool.query("DELETE FROM books; " + job.statement);',
      ["unread job.statement", "write books"],
    ],
    [
      "a statement out of sight within another",
      "const f = (job) => db.select().where(sql`EXISTS (${job.statement})`);",
      ["unread job.statement"],
    ],
    [
      "raw text that begins out of sight",
      'const f = (job) => db.execute(sql.raw(job.statement + " LIMIT 1"));',
      ["unread job.statement"],
    ],
    [
      "a fragment of raw text that begins out of sight",
      "const f = (name) => db.select().where(sql.raw(`${name} = 1`));",
      [],
    ],
    [
      "a statement a function writes",
      "const all = (names): SQL => sql.join(names.map((name) => sql`SELECT ${name}`), sql` UNION `); db.execute(sql`SELECT 1 FROM (${all(names)}) q`);",
      [],
    ],
    [
      "a fragment that begins with a value",
      "const f = (job) => db.select().where(sql`${job.id} = 1`);",
      [],
    ],
    [
      "another library's tag",
      'import SQL from "sql-template-strings"; pool.query(SQL`DELETE FROM loans WHERE id = ${id}`);',
      ["write loans"],
    ],
    ["a client as the tag", "const f = (tx) => tx`DELETE FROM loans`;", ["write loans"]],
    [
      "a client as the tag, and a table out of sight",
      "const f = (tx, name) => tx`DELETE FROM ${tx(name)}`;",
      ["unread tx(name)"],
    ],
    ["another tag that holds a table", "pool.query(q`DELETE FROM ${books}`);", ["write books"]],
    [
      "either of two tables, each a fragment",
      "db.execute(sql`SELECT 1 FROM ${late ? sql`loans` : sql`books`} WHERE id = 1`);",
      ["read books", "read loans"],
    ],
    [
      "either of two tables that are changed",
      "db.execute(sql`UPDATE ${late ? sql`loans` : sql`books`} SET late = 1`);",
      ["write books", "write loans"],
    ],
    [
      "a table beside a fragment that names one",
      "db.execute(sql`DELETE FROM ${late ? sql`loans` : books}`);",
      ["write books", "write loans"],
    ],
    [
      "either of two names in quotes",
      'db.execute(sql`DELETE FROM ${sql.identifier(late ? "loans" : "books")}`);',
      ["write books", "write loans"],
    ],
    [
      "a query in parentheses or a table",
      "db.execute(sql`SELECT 1 FROM ${late ? sql`(SELECT 1 FROM loans) l` : sql`books`}`);",
      ["read books", "read loans"],
    ],
    [
      "a part that is left out",
      "db.execute(sql`SELECT 1 FROM ${books} ${late ? sql`JOIN loans ON 1` : undefined} WHERE id = 1`);",
      ["read books", "read loans"],
    ],
    [
      "a client's own pool",
      "const f = (job) => { db.$client.query(job.statement); pool.promise().query(job.other); };",
      ["unread job.other", "unread job.statement"],
    ],
    [
      "a client out of a container",
      'const db = container.get("db"); const f = (job) => db.execute(job.statement);',
      ["unread job.statement"],
    ],
    [
      "a client that is a service",
      "function* f(job) { const db = yield* Database; db.execute(job.statement); }",
      ["unread job.statement"],
    ],
    [
      "a pool made late",
      "const pool = lazy(() => make()); const f = (job) => pool.query(job.statement);",
      ["unread job.statement"],
    ],
    [
      "a pool only its class knows",
      "class Desk { #pool; constructor(pool) { this.#pool = pool; } run(job) { this.#pool.query(job.statement); } }",
      ["unread job.statement"],
    ],
    [
      "a client of the type of another",
      "const db = connect(); const f = (store: typeof db, job) => store.execute(job.statement);",
      ["unread job.statement"],
    ],
    [
      "a client of the type a transaction hands on",
      "type Work = Parameters<Parameters<typeof db.transaction>[0]>[0]; const f = (work: Work, job) => work.execute(job.statement);",
      ["unread job.statement"],
    ],
    [
      "a fragment out of sight, by its type",
      'import type { SQL as Text, SQLWrapper } from "drizzle-orm"; const f = (where: Text | undefined, by: SQLWrapper) => { db.execute(where); db.execute(by); };',
      [],
    ],
    [
      "a text that holds itself",
      'const ask = { sql: "DELETE FROM loans" }; ask.sql = ask; pool.query(ask);',
      ["write loans"],
    ],
    [
      "a text that doubles",
      `const t0 = "a"; ${Array.from({ length: 40 }, (_, at) => `const t${at + 1} = t${at} + t${at};`).join(" ")} pool.query("SELECT 1 FROM books WHERE " + t40);`,
      ['unread "SELECT 1 FROM books WHERE " + t40'],
    ],
    ["a table in another tag's prose", "const page = html`<p>${books}</p>`;", ["unread books"]],
    ["another language's tag", "const ask = gql`query { loans }`;", []],
    ["a client that takes no text", "const f = (client) => client.query({ queryKey: [1] });", []],
    ["prose", 'const text = "Update the books and take one from loans"; run(text);', []],
  ])("built with %s", (_, source, expected) => {
    expect(seen("drizzle", `${SQL} ${source}`)).toEqual(expected);
  });

  // The desk's own statement holds a fragment of the library's, and each read or write is said of the file that wrote it.
  test.each<[string, string, string, string[]]>([
    [
      "a table neither text says",
      "export const late = (name) => sql`DELETE FROM ${sql.identifier(name)} WHERE late`;",
      "db.execute(sql`${late(name)} LIMIT 10`);",
      ["src/library/all.ts: unread sql.identifier(name)"],
    ],
    [
      "a table no program declares",
      "export const late = sql`JOIN shelves ON 1`;",
      "db.execute(sql`SELECT 1 FROM books ${late}`);",
      ["src/desk/a.ts: read books", "src/library/all.ts: unread shelves"],
    ],
    [
      "the table the other file reads as well",
      "export const late = sql`SELECT 1 FROM loans`;",
      "db.execute(sql`SELECT 1 FROM loans WHERE id IN (${late})`);",
      ["src/desk/a.ts: read loans", "src/library/all.ts: read loans"],
    ],
  ])("a fragment of another file, with %s", (_, theirs, ours, expected) => {
    const map: Architecture = {
      base: ["src/base/"],
      subjects: {
        library: { title: "Library", paths: ["src/library/"], uses: [], uncut: true },
        desk: { title: "Desk", paths: ["src/desk/"], uses: ["library"], uncut: true },
        shelf: { title: "Shelf", paths: ["src/shelf/"], uses: [], tables: TABLES, uncut: true },
      },
      tables: { reader: "drizzle" },
    };
    const { findings } = judged(map, {
      "src/base/a.ts": "export {};",
      "src/shelf/tables.ts": `import { mysqlTable } from "drizzle-orm/mysql-core"; ${TABLES.map((each) => `export const ${each} = mysqlTable("${each}", {});`).join(" ")}`,
      "src/library/all.ts": `import { sql } from "drizzle-orm"; ${theirs}`,
      "src/desk/a.ts": `import { sql } from "drizzle-orm"; import { late } from "~/library/all"; ${ours}`,
    });
    expect(findings.map(({ rule, from, to }) => `${from}: ${rule} ${to}`).toSorted()).toEqual(
      expected,
    );
  });

  test("a function the map says takes SQL is read as one that runs it", () => {
    const source = 'migrate("DELETE FROM loans");';
    expect(seen("drizzle", source)).toEqual(['unread "DELETE FROM loans"']);
    expect(seen("drizzle", source, { tables: { reader: "drizzle", sql: ["migrate"] } })).toEqual([
      "write loans",
    ]);
  });
});

/** One statement for each of many, as a screen with a filter for each of its columns has. */
const each = (statement: (at: number) => string): string =>
  Array.from({ length: 30 }, (_, at) => `if (q.f${at}) ${statement(at)};`).join("\n");

// Followed one way at a time, each of these takes longer with every line than the age of the world.
describe("a value built up a step at a time, thirty times over", () => {
  test.each<[string, string, string[]]>([
    [
      "a name that goes on to its own next",
      'import { head } from "some-list"; let at = head; while (at) at = at.next; db.select().from(books);',
      ["read books"],
    ],
    [
      "a list",
      `let by = []; ${each((at) => `by = [...by, eq(books.id, q.f${at})]`)} db.select().from(books).where(and(...by));`,
      ["read books"],
    ],
    [
      "a list with a table in it",
      `let by = [loans]; ${each((at) => `by = [...by, q.f${at}]`)} run(by);`,
      ["unread by", "unread run(by)"],
    ],
    [
      "an object",
      `let row = {}; ${each((at) => `row = { ...row, f${at}: q.f${at} }`)} db.update(books).set(row);`,
      ["write books"],
    ],
    [
      "a fragment",
      `let where = sql\`SELECT 1 FROM loans WHERE 1\`; ${each((at) => `where = sql\`\${where} AND f${at} = \${q.f${at}}\``)} db.execute(where);`,
      ["read loans"],
    ],
    [
      "a text",
      `let text = "DELETE FROM loans WHERE 1"; ${each((at) => `text = text + " AND f${at} = ?"`)} pool.query(text);`,
      ["write loans"],
    ],
    [
      "a printer of a tree",
      `const print = (n) => { ${each((at) => `return late ? \`\${print(n.a${at})} AND 1\` : \`\${print(n.b${at})} OR 1\``)} return "SELECT 1 FROM loans"; }; pool.query(print(tree));`,
      ["read loans"],
    ],
  ])("%s", (_, source, expected) => {
    expect(seen("drizzle", SQL + source)).toEqual(expected);
  });
});
