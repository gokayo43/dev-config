/** The verdict is about what a program says: how it is laid out, and which separator its paths carry, change nothing. */
import { expect, test } from "bun:test";
import {
  constant,
  constantFrom,
  property,
  record,
  shuffledSubarray,
  subarray,
  tuple,
} from "fast-check";

import type { Architecture } from "../architecture/map.ts";
import { check } from "../property.ts";
import { judged, linesOf, SCHEMA } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

/** One way of laying a program out. */
interface Hand {
  readonly quote: '"' | "'";
  readonly gap: string;
  readonly end: ";\n" | "\n" | ";";
  readonly comma: "" | ",";
  readonly note: string;
}

/** A statement with \`'\` where a quote stands, \`~\` where a space may be any space, and \`^\` where a comma may trail. */
const laid = (statement: string, { quote, gap, comma, note }: Hand): string =>
  statement
    .replaceAll("'", quote)
    .replaceAll("~", gap + note)
    .replaceAll("^", comma);

const hand = record<Hand>({
  quote: constantFrom('"', "'"),
  gap: constantFrom(" ", "\n", "\n\t\t", "  "),
  end: constantFrom(";\n", "\n", ";"),
  comma: constantFrom("", ","),
  note: constantFrom("", "/* read 'books' */ ", "// from books\n"),
});

const IMPORTS = [
  "import~{~books^~}~from 'src/books/index'",
  "import~type~{~Book^~}~from 'src/books/tables'",
  "import~*~as all~from 'src/books/store'",
  "import 'node:fs'",
  "import~{~sql~}~from 'drizzle-orm'",
  "import './gone'",
  "import~{~other~}~from './b'",
];
const STATEMENTS = [
  "export const list~= (db) => db.select().from(~books^~)",
  "export const drop~= (db) => db~.delete(~books~)",
  "export const all1~= (db,~name) => db.insert(~all[~name~]~)",
  "export const raw~= (db) => db.execute(~sql`DELETE FROM shelves`^~)",
  "export const late~= () => import(~'../books/' + other~)",
  "export const row:~Book~= {~id:~1^~}",
  "export const now~= () => Date~.now()",
];
const DRIZZLE_MAP: Architecture = {
  subjects: {
    books: {
      title: "Books",
      paths: ["src/books/"],
      uses: [],
      tables: ["books", "shelves"],
      uncut: true,
      fronts: ["src/books/index.ts"],
    },
    desk: { title: "Desk", paths: ["src/desk/"], uses: [] },
  },
  reserved: [{ package: "node:*", by: [], why: "it reads the disk" }],
  tables: { reader: "drizzle" },
};
const AROUND: Tree = {
  "tsconfig.json": '{ "compilerOptions": { "paths": { "src/*": ["./src/*"] } } }',
  "src/books/index.ts": 'export { books } from "./tables";',
  "src/books/tables.ts":
    'import { mysqlTable } from "drizzle-orm/mysql-core"; export type Book = { id: number }; export const books = mysqlTable("books", {}); export const shelves = mysqlTable("shelves", {});',
  "src/books/store.ts": 'export { books, shelves } from "./tables";',
  "src/desk/model/b.ts": 'import "./a"; export const other = "a";',
};

const PLAIN: Hand = { quote: '"', gap: " ", end: ";\n", comma: "", note: "" };

function written(imports: readonly string[], statements: readonly string[], how: Hand): string {
  // Without semicolons a line that opens with a bracket would join the one before it, and none here does.
  return [...imports, ...statements].map((each) => laid(each, how) + how.end).join("");
}

test("quotes, spaces, comments, semicolons, trailing commas and the order of imports change no verdict", () => {
  const some = shuffledSubarray(IMPORTS);
  check(
    property(
      some.chain((picked) =>
        tuple(
          constant(picked),
          shuffledSubarray(picked, { minLength: picked.length, maxLength: picked.length }),
        ),
      ),
      subarray(STATEMENTS),
      hand,
      ([one, other], statements, how) => {
        const verdict = (source: string): string[] =>
          linesOf(judged(DRIZZLE_MAP, { ...AROUND, "src/desk/model/a.ts": source }));
        expect(verdict(written(other, statements, how))).toEqual(
          verdict(written(one, statements, PLAIN)),
        );
      },
    ),
    { numRuns: 500 },
  );
});

test("the program laid out both ways above is one the check has something to say of", () => {
  expect(
    linesOf(
      judged(DRIZZLE_MAP, {
        ...AROUND,
        "src/desk/model/a.ts": written(IMPORTS, STATEMENTS, PLAIN),
      }),
    ),
  ).toEqual([
    "circle src/desk/model/a.ts -> src/desk/model/b.ts",
    "circle src/desk/model/b.ts -> src/desk/model/a.ts",
    "front src/desk/model/a.ts -> src/books/store.ts",
    "front src/desk/model/a.ts -> src/books/tables.ts",
    "order src/desk/model/a.ts -> src/books/index.ts",
    "order src/desk/model/a.ts -> src/books/store.ts",
    "order src/desk/model/a.ts -> src/books/tables.ts",
    "pure src/desk/model/a.ts -> Date.now",
    "pure src/desk/model/a.ts -> node:fs",
    "reserved src/desk/model/a.ts -> node:fs",
    "unread src/desk/model/a.ts -> ./gone",
    "unread src/desk/model/a.ts -> all[name]",
    'unread src/desk/model/a.ts -> import("../books/" + other)',
    "write src/desk/model/a.ts -> books",
    "write src/desk/model/a.ts -> shelves",
  ]);
});

test("a map and a file list written with Windows' separators give the same verdict", () => {
  const verdict = (path: (written: string) => string): string[] => {
    const map: Architecture = {
      base: [path("src/base/")],
      joints: [
        {
          file: path("src/base/client.ts"),
          may: path("src/*/tables.ts"),
          why: "it hands out every table",
        },
      ],
      reserved: [
        {
          file: path("src/base/client.ts"),
          by: [path("src/loans/store.ts")],
          why: "it opens the database",
        },
      ],
      unreachable: [
        {
          from: { files: [path("src/desk/")] },
          to: [{ file: path("src/base/client.ts") }],
          why: "a browser has none",
        },
      ],
      tables: { reader: "prisma", schema: path("prisma/schema.prisma") },
      subjects: {
        loans: {
          title: "Loans",
          paths: [path("src/loans/")],
          uses: [],
          tables: ["Loan", "Member", "Card", "Book", "Note"],
        },
        desk: {
          title: "Desk",
          paths: [path("src/desk/")],
          uses: ["loans"],
          uncut: true,
          fronts: [path("src/desk/a.ts")],
        },
      },
    };
    const tree: Tree = {
      "prisma/schema.prisma": SCHEMA,
      "src/base/client.ts": 'import "~/loans/tables";',
      "src/loans/store.ts": 'import "../base/client"; import "./doors/lend";',
      "src/loans/doors/lend.ts": "export {};",
      "src/loans/tables.ts": "export {};",
      "src/desk/a.ts":
        'import "~/loans/store"; export const f = (db) => db.loan.create({ data: {} });',
    };
    const judgement = judged(
      map,
      Object.fromEntries(Object.entries(tree).map(([name, text]) => [path(name), text])),
    );
    return [...linesOf(judgement), ...judgement.errors.map(({ message }) => message)];
  };
  const plain = verdict((path) => path);
  expect(plain).toEqual([
    "door src/loans/store.ts -> src/loans/doors/lend.ts",
    "front src/desk/a.ts -> src/loans/store.ts",
    "unreachable src/desk/a.ts -> src/base/client.ts",
    "write src/desk/a.ts -> Loan",
  ]);
  expect(verdict((path) => path.replaceAll("/", "\\"))).toEqual(plain);
});
