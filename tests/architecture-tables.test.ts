/** Who may write and read each table, in both of the ways a program names its tables, and what no map can excuse. */
import { describe, expect, test } from "bun:test";
import {
  array,
  constant,
  constantFrom,
  integer,
  oneof,
  option,
  property,
  record,
} from "fast-check";

import type { Architecture } from "../architecture/map.ts";
import { check } from "../property.ts";
import { judged, linesOf, SCHEMA } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

const OK = "export {};";
const cut = (title: string, tables: readonly string[], uses: readonly string[] = []) => ({
  title,
  paths: [`src/${title.toLowerCase()}/`] as const,
  tables,
  uses,
});

function found(map: Architecture, tree: Tree): string[] {
  const judgement = judged(map, tree);
  if (judgement.errors.length > 0) throw new Error(JSON.stringify(judgement.errors));
  return linesOf(judgement);
}

const NOTES = [{ tables: ["notes"], why: "every subject reads them" }];
const DRIZZLE: Architecture = {
  base: ["src/base/"],
  tables: { reader: "drizzle", base: NOTES },
  subjects: {
    books: cut("Books", ["books", "shelves"]),
    desk: { ...cut("Desk", [], ["books"]), uncut: true },
  },
};
const drizzle: Tree = {
  "src/base/notes.ts":
    'import { mysqlTable } from "drizzle-orm/mysql-core"; export const notes = mysqlTable("notes", {});',
  "src/books/tables.ts":
    'import { mysqlTable, int } from "drizzle-orm/mysql-core"; export const books = mysqlTable("books", { id: int() }); export const shelves = mysqlTable("shelves", { id: int() });',
  "src/books/index.ts": 'export { books } from "./tables";',
  "src/books/store.ts": OK,
  "src/books/steps.ts": OK,
  "src/desk/a.ts":
    'import { books } from "~/books"; export const f = (db) => db.select().from(books);',
};

describe("Drizzle's tables", () => {
  const write = (table: string): string =>
    `import { ${table} } from "./tables"; export const f = (db) => db.insert(${table}).values({});`;

  test("a table is written in its owner's store alone", () => {
    expect(found(DRIZZLE, { ...drizzle, "src/books/store.ts": write("shelves") })).toEqual([]);
    expect(found(DRIZZLE, { ...drizzle, "src/books/steps.ts": write("shelves") })).toEqual([
      "write src/books/steps.ts -> shelves",
    ]);
  });

  test("a table is written by no other subject, handed out or not", () => {
    const source = 'import { books } from "~/books"; export const f = (db) => db.delete(books);';
    expect(found(DRIZZLE, { ...drizzle, "src/desk/b.ts": source })).toEqual([
      "write src/desk/b.ts -> books",
    ]);
  });

  test("an uncut owner writes its table anywhere in its files", () => {
    const map: Architecture = {
      ...DRIZZLE,
      subjects: {
        ...DRIZZLE.subjects,
        books: {
          ...cut("Books", ["books", "shelves"]),
          uncut: true,
          fronts: ["src/books/index.ts"],
        },
      },
    };
    expect(found(map, { ...drizzle, "src/books/steps.ts": write("shelves") })).toEqual([]);
  });

  // Killed: an open subject read as one that is only uncut, one whose writes are open as well, and one held to the parts of a cut one.
  test("an open subject's files are imported and its table read by all, and it alone writes, anywhere in its files", () => {
    const subject = { title: "Books", paths: ["src/book*/"], uses: [], tables: ["books"] };
    const map = (uncut: true | "open"): Architecture => ({
      base: ["src/base/"],
      tables: { reader: "drizzle" },
      subjects: { books: { ...subject, uncut }, desk: cut("Desk", [], ["books"]) },
    });
    const tree = (does: string): Tree => ({
      "src/base/schema.ts":
        'import { mysqlTable } from "drizzle-orm/mysql-core"; export const books = mysqlTable("books", {});',
      "src/books/a.ts":
        'import { books } from "~/base/schema"; export const add = (db) => db.insert(books).values({});',
      "src/desk/store.ts": `import { books } from "~/base/schema"; import { add } from "~/books/a"; export const f = (db) => [add(db), db.${does}];`,
    });
    const read = "select().from(books)";
    expect(found(map("open"), tree(read))).toEqual([]);
    expect(found(map(true), tree(read))).toEqual(["read src/desk/store.ts -> books"]);
    expect(found(map("open"), tree("insert(books).values({})"))).toEqual([
      "write src/desk/store.ts -> books",
    ]);
  });

  // Every way of reading a table another subject keeps to itself, which its front handing it out clears.
  test.each([
    [
      "a join on the table",
      (from: string) =>
        `import { books, shelves } from "${from}"; export const f = (db) => db.select().from(books).innerJoin(shelves, on);`,
    ],
    ["its relational query", () => "export const f = (db) => db.query.shelves.findMany();"],
    [
      "its name in SQL",
      () =>
        'import { sql } from "drizzle-orm"; export const f = (db) => db.execute(sql`SELECT 1 FROM shelves`);',
    ],
  ])("%s", (_, source) => {
    const front = { "src/books/index.ts": 'export { books, shelves } from "./tables";' };
    const lines = found(DRIZZLE, { ...drizzle, "src/desk/b.ts": source("~/books/tables") });
    expect(lines.filter((line) => line.startsWith("read"))).toEqual([
      "read src/desk/b.ts -> shelves",
    ]);
    expect(found(DRIZZLE, { ...drizzle, ...front, "src/desk/b.ts": source("~/books") })).toEqual(
      [],
    );
  });

  test("a table handed out that nobody takes", () => {
    expect(found(DRIZZLE, { ...drizzle, "src/desk/a.ts": OK })).toEqual([
      "lent src/books/index.ts -> books",
    ]);
    const key =
      'import { mysqlTable, int } from "drizzle-orm/mysql-core"; import { books } from "~/books"; export const loans = mysqlTable("loans", { book: int().references(() => books.id) });';
    const map: Architecture = {
      ...DRIZZLE,
      subjects: {
        ...DRIZZLE.subjects,
        desk: { ...cut("Desk", ["loans"], ["books"]), uncut: true },
      },
    };
    expect(found(map, { ...drizzle, "src/desk/a.ts": key })).toEqual([]);
  });

  test("the base's table is read by all and written by the base", () => {
    const take = (does: string): Tree => ({
      ...drizzle,
      "src/desk/b.ts": `import { notes } from "~/base/notes"; export const f = (db) => db.${does}(notes);`,
      "src/base/keep.ts":
        'import { notes } from "./notes"; export const f = (db) => db.insert(notes);',
    });
    expect(found(DRIZZLE, take("select().from"))).toEqual([]);
    expect(found(DRIZZLE, take("update"))).toEqual(["write src/desk/b.ts -> notes"]);
  });

  test("it counts how many others read each table handed out", () => {
    const { handedOut } = judged(DRIZZLE, {
      ...drizzle,
      "src/desk/b.ts": drizzle["src/desk/a.ts"] ?? "",
      "src/base/c.ts": "export const f = (db) => db.query.books.findMany();",
    });
    expect(handedOut).toEqual([{ subject: "books", table: "books", readers: 2 }]);
  });
});

/** The store's names, some of which write: straight, or by another of its names. */
const BOOKS_STORE: Tree = {
  "src/books/store/shelves.ts": `
    import { shelves } from "../tables";
    const REMOVAL = "DELETE FROM shelves";
    const drop = (db) => db.delete(shelves);
    export const list = (db) => db.select().from(shelves);
    export const empty = async (db) => { await list(db); await drop(db); };
    export const purge = (db) => db.execute(REMOVAL);
    export { drop as remove };
    export default function reset(db) { return db.update(shelves).set({}); }
    export type Emptied = ReturnType<typeof empty>;
  `,
  "src/books/store/rows.ts": `
    import type { Emptied } from "./shelves";
    import * as all from "./shelves";
    export const rows = (db, empty): Emptied => all.list(db).then(empty);
    export const tidy = (db) => all.empty(db);
    export class Keeper { clear(db) { return tidy(db); } }
    export const sweeps = {};
    sweeps.all = (db) => tidy(db);
  `,
  "src/books/store/every.ts": 'export * from "./shelves"; export * as rowsOf from "./rows";',
};
const SHELVES = "src/books/store/shelves.ts";
const ROWS = "src/books/store/rows.ts";

describe("a door of a cut subject", () => {
  const door = "src/books/doors/shelf.ts";
  const map: Architecture = {
    ...DRIZZLE,
    tables: {
      reader: "drizzle",
      base: NOTES,
      helpers: [{ name: "patch", table: { argument: 1 }, does: "write" }],
    },
  };
  const at = (path: string, source: string): string[] => {
    const { "src/books/store.ts": _, ...rest } = drizzle;
    return found(map, { ...rest, ...BOOKS_STORE, [path]: source });
  };
  const taking = (clause: string, from: string): string => {
    const local = clause.match(/\w+(?= *\}?$)/)?.[0] ?? "";
    return `import ${clause} from "${from}"; export const f = () => ${local};`;
  };

  test.each([
    ["one that writes by another of its file", "{ empty }", "../store/shelves", SHELVES],
    ["one that writes by a text of its file", "{ purge }", "../store/shelves", SHELVES],
    ["one under the name it is handed out by", "{ remove }", "../store/shelves", SHELVES],
    ["one the door renames", "{ empty as list }", "../store/shelves", SHELVES],
    ["the default", "reset", "../store/shelves", SHELVES],
    ["one handed on by another file of the store", "{ empty }", "../store/every", SHELVES],
    ["one that writes by another file's", "{ tidy }", "../store/rows", ROWS],
    ["a class with a method that writes", "{ Keeper }", "../store/rows", ROWS],
    ["an object given a method that writes later", "{ sweeps }", "../store/rows", ROWS],
    ["a whole file under one name", "{ rowsOf }", "../store/every", ROWS],
    ["the whole of a file", "* as store", "../store/rows", ROWS],
  ])("takes no writing name: %s", (_, clause, from, declared) => {
    expect(at(door, taking(clause, from))).toEqual([`write ${door} -> ${declared}`]);
    expect(at("src/books/steps/shelf.ts", taking(clause, from))).toEqual([]);
  });

  test.each([
    ["one that reads, beside one that writes", "{ list }", "../store/shelves"],
    [
      "one that reads by another file, with a parameter called as a writing one",
      "{ rows }",
      "../store/rows",
    ],
    ["one that reads, handed on by another file", "{ list }", "../store/every"],
  ])("takes %s", (_, clause, from) => {
    expect(at(door, taking(clause, from))).toEqual([]);
  });

  test("takes the type of a writing name", () => {
    const source =
      'import type { empty } from "../store/shelves"; import { purge } from "../store/shelves"; export type A = typeof empty | typeof purge;';
    expect(at(door, source)).toEqual([]);
  });

  test("hands no table to a helper that writes it", () => {
    const source = (name: string): string =>
      `import { shelves } from "../tables"; export const f = (db) => ${name};`;
    expect(at(door, source("patch(shelves)"))).toEqual([`write ${door} -> shelves`]);
    expect(at(door, source("db.select().from(shelves)"))).toEqual([]);
  });
});

const PRISMA: Architecture = {
  tables: { reader: "prisma" },
  subjects: {
    loans: cut("Loans", ["Loan", "Member", "Card", "Note"]),
    desk: { ...cut("Desk", ["Book"], ["loans"]), uncut: true },
  },
};
const prisma: Tree = {
  "prisma/schema.prisma": SCHEMA,
  "src/loans/index.ts": `
    import type { Prisma } from "@prisma/client";
    export const card: Prisma.LoanSelect = { id: true };
    export const latest = [{ id: "desc" }] satisfies Prisma.LoanOrderByWithRelationInput[];
    export const of = (id: number): Prisma.LoanWhereInput => ({ memberId: id });
    export const loose = { id: true };
    export const one: Prisma.LoanWhereUniqueInput = { id: 1 };
    export const each: { select: Prisma.LoanSelect } = { select: card };
  `,
  "src/loans/store.ts": "export const f = (db) => db.loan.create({ data: {} });",
  // The one that takes what the front hands out, or the hand-out would be a finding in every case.
  "src/desk/shelf.ts":
    'import { card } from "~/loans"; export const f = (db) => db.loan.findMany({ select: card });',
  "src/desk/a.ts": OK,
};

describe("Prisma's models", () => {
  test("a door takes no name of the store that writes a model", () => {
    const tree = (name: string): Tree => ({
      ...prisma,
      "src/loans/store.ts":
        "export const lend = (db) => db.loan.create({ data: {} }); export const list = (db) => db.loan.findMany();",
      "src/loans/doors.ts": `import { ${name} } from "./store"; export const f = () => ${name};`,
    });
    expect(found(PRISMA, tree("lend"))).toEqual(["write src/loans/doors.ts -> src/loans/store.ts"]);
    expect(found(PRISMA, tree("list"))).toEqual([]);
  });

  test("a model is written in its owner's store alone, a nested write too", () => {
    const nested = "export const f = (db) => db.book.update({ data: { loans: { create: {} } } });";
    expect(found(PRISMA, { ...prisma, "src/desk/a.ts": nested })).toEqual([
      "write src/desk/a.ts -> Loan",
    ]);
    expect(
      found(PRISMA, {
        ...prisma,
        "src/loans/steps.ts": "export const f = (db) => db.loan.delete({});",
      }),
    ).toEqual(["write src/loans/steps.ts -> Loan"]);
  });

  test.each<[string, string, boolean]>([
    ["with a named select", "{ select: card }", true],
    ["with every part named", "{ select: card, where: of(1), orderBy: latest }", true],
    ["with a number of rows beside named parts", "{ select: card, take: 5 }", true],
    ["with no part at all", "{}", false],
    ["with one part named and one by hand", "{ select: card, where: { id: 1 } }", false],
    ["with a select by hand", "{ select: { id: true } }", false],
    ["with a constant of the front that no type names", "{ select: loose }", false],
    ["with a named select and one row by its key", "{ select: card, where: one }", false],
    ["with a constant that holds a piece", "{ select: each.select }", false],
    ["with a named select and more beside it", "{ select: { ...card, book: true } }", false],
  ])("a foreign read %s", (_, args, right) => {
    const source = `import { card, each, latest, loose, of, one } from "~/loans"; export const f = (db) => db.loan.findMany(${args});`;
    expect(found(PRISMA, { ...prisma, "src/desk/a.ts": source })).toEqual(
      right ? [] : ["read src/desk/a.ts -> Loan"],
    );
  });

  test("a piece from a file that is no front clears nothing", () => {
    const source =
      'import { mine } from "./b"; export const f = (db) => db.loan.findMany({ select: mine });';
    const mine =
      'import type { Prisma } from "@prisma/client"; export const mine: Prisma.LoanSelect = { id: true };';
    expect(found(PRISMA, { ...prisma, "src/desk/a.ts": source, "src/desk/b.ts": mine })).toEqual([
      "read src/desk/a.ts -> Loan",
    ]);
  });

  test("a nested read is held to the same pieces", () => {
    const read = (args: string): string =>
      `import { card } from "~/loans"; export const f = (db) => db.book.findMany({ include: { loans: ${args} } });`;
    expect(found(PRISMA, { ...prisma, "src/desk/a.ts": read("{ select: card }") })).toEqual([]);
    expect(found(PRISMA, { ...prisma, "src/desk/a.ts": read("true") })).toEqual([
      "read src/desk/a.ts -> Loan",
    ]);
  });
});

describe("no entry of the map excuses a foreign write", () => {
  test("a helper called as Drizzle's own `delete` is, and said to read", () => {
    const helpers = [{ name: "delete", table: { argument: 1 }, does: "read" }] as const;
    const source =
      'import { books } from "~/books"; export const f = (db) => [db.select().from(books), db.delete(books)];';
    expect(
      found(
        { ...DRIZZLE, tables: { reader: "drizzle", base: NOTES, helpers } },
        { ...drizzle, "src/desk/a.ts": source },
      ),
    ).toEqual(["write src/desk/a.ts -> books"]);
  });

  // Each source writes `books` from the desk, whatever the desk's file is called.
  const WRITES = [
    'import { books } from "~/books"; export const f = (db) => db.delete(books);',
    'import * as all from "~/books"; export const f = (db) => db.update(all.books).set({});',
    'import { sql } from "drizzle-orm"; export const f = (db) => db.execute(sql`DELETE FROM books`);',
    'import { sql } from "drizzle-orm"; import { books } from "~/books"; export const f = (db) => db.execute(sql`DELETE FROM ${books}`);',
    'import { books } from "~/books"; const mine = books; export const f = (db) => sweep(db, mine);',
  ];
  const SWEEP = { name: "sweep", table: { argument: 2 }, does: "write" } as const;
  const name = constantFrom("a", "b", "c");
  const path = constantFrom(
    "src/desk/a.ts",
    "src/desk/",
    "src/**/a.ts",
    "src/*/*.ts",
    "src/books/",
    "**",
  );
  const entries = record({
    joints: array(
      record({
        file: constantFrom("src/desk/a.ts", "src/base/notes.ts"),
        may: path,
        why: constant(""),
      }),
      { maxLength: 3 },
    ),
    handlers: array(record({ paths: array(path, { maxLength: 2 }), why: constant("") }), {
      maxLength: 3,
    }),
    helpers: array(
      record({
        name: constantFrom("delete", "update", "execute", "insert", "set", "f", "sweep"),
        table: oneof(
          record({ argument: integer({ min: 1, max: 3 }) }),
          record({ key: constantFrom("schema", "table") }),
          record({ columnOf: integer({ min: 1, max: 3 }) }),
        ),
        does: constantFrom("read", "write"),
      }),
      { maxLength: 3 },
    ),
    outside: array(
      record({
        paths: array(constantFrom("src/desk/other/", "tools/", "src/desk/b*.ts"), {
          maxLength: 2,
        }),
        why: constant(""),
      }),
      { maxLength: 2 },
    ),
    sql: array(name, { maxLength: 2 }),
    fronts: option(constant(["src/desk/a.ts"]), { nil: undefined }),
  });

  test("whatever is written in `joints`, `handlers`, `helpers`, `sql`, `outside` or `fronts`", () => {
    check(
      property(
        constantFrom(...WRITES),
        entries,
        (source, { joints, handlers, helpers, outside, sql, fronts }) => {
          const { findings } = judged(
            {
              ...DRIZZLE,
              joints,
              outside,
              tables: {
                reader: "drizzle",
                base: NOTES,
                handlers,
                helpers: [SWEEP, ...helpers],
                sql,
              },
              subjects: {
                ...DRIZZLE.subjects,
                desk: {
                  ...cut("Desk", [], ["books"]),
                  uncut: true,
                  ...(fronts === undefined ? {} : { fronts }),
                },
              },
            },
            { ...drizzle, "src/desk/a.ts": source },
          );
          const isRefused = findings.some(
            ({ rule, from, to }) => rule === "write" && from === "src/desk/a.ts" && to === "books",
          );
          expect(isRefused).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });
});
