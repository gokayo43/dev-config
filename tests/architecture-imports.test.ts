/**
 * What the check sees of an import: whether it is one, whether it is there as
 * the program runs, and the file it lands on.
 */
import { describe, expect, test } from "bun:test";

import type { Architecture } from "../architecture/map.ts";
import { judged, TSCONFIG } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

// `desk` may not use `books` at all, and nobody may hold it as the program
// runs: so an import is an `order`, and one that is not erased `reserved` too.
const MAP: Architecture = {
  subjects: {
    books: { title: "Books", paths: ["src/books**"], uses: [], uncut: true },
    desk: { title: "Desk", paths: ["src/desk/", "root.ts"], uses: [], uncut: true },
  },
  reserved: [{ file: "src/books**", by: [], why: "it is the books'" }],
};

const FRONT = "src/books/index.ts";
const BOOKS: Tree = {
  [FRONT]: "export type Book = 1; export class Shelf {} export const ok = 1; export default ok;",
  "root.ts": "",
};

/** How one file imports each file of `books`: by that file, \`run-time\`, \`erased\`, or not at all. */
function taken(source: string, tree: Tree = {}, tsconfig = TSCONFIG): Record<string, string> {
  const { findings, errors } = judged(MAP, {
    ...BOOKS,
    ...tree,
    "tsconfig.json": tsconfig,
    "src/desk/a.tsx": source,
  });
  if (errors.length > 0) throw new Error(JSON.stringify(errors));
  const held = findings.filter(({ from }) => from === "src/desk/a.tsx");
  return Object.fromEntries(
    held
      .filter(({ rule }) => rule !== "reserved")
      .map(({ rule, to }) => [
        to,
        rule === "unread"
          ? "unread"
          : held.some((each) => each.rule === "reserved" && each.to === to)
            ? "run-time"
            : "erased",
      ]),
  );
}

test("the aliases are read from the tsconfig the map names, and from its folder", () => {
  const at = "config/tsconfig.app.json";
  const { findings, errors } = judged(
    { ...MAP, tsconfig: at },
    {
      ...BOOKS,
      "tsconfig.json": "{}",
      [at]: '{ "compilerOptions": { "paths": { "~/*": ["../src/*"] } } }',
      "src/desk/a.tsx": 'import { ok } from "~/books"; ok;',
    },
  );
  expect(errors).toEqual([]);
  expect(findings.map(({ rule, to }) => `${rule} ${to}`).toSorted()).toEqual([
    `order ${FRONT}`,
    `reserved ${FRONT}`,
  ]);
});

describe("an import", () => {
  test.each([
    ["a value that is read", 'import { ok } from "~/books"; ok;'],
    ["a value under another name", 'import { ok as fine } from "~/books"; f(fine);'],
    ["a value in quotes", 'import { "ok" as fine } from "~/books"; f(fine);'],
    ["a default", 'import ok from "~/books"; f(ok);'],
    ["a namespace", 'import * as books from "~/books"; books.ok;'],
    ["nothing, for what loading it does", 'import "~/books";'],
    ["no name of it", 'import {} from "~/books";'],
    ["a value beside a type", 'import { type Book, ok } from "~/books"; f(ok);'],
    ["a component", 'import { Shelf } from "~/books"; export const a = <Shelf />;'],
    [
      "a component off a namespace",
      'import * as books from "~/books"; export const a = <books.Shelf />;',
    ],
    ["a class another extends", 'import { Shelf } from "~/books"; class Mine extends Shelf {}'],
    ["a value a shorthand names", 'import { ok } from "~/books"; f({ ok });'],
    ["a value handed on", 'import { ok } from "~/books"; export { ok };'],
    ["a value handed on straight", 'export { ok } from "~/books";'],
    ["everything handed on", 'export * from "~/books";'],
    ["everything handed on under a name", 'export * as books from "~/books";'],
    ["a module as it runs", 'const f = async () => await import("~/books");'],
    ["a module as it runs, in a plain template", "const f = async () => await import(`~/books`);"],
    ["a module required", 'const books = require("~/books");'],
    ["a module required as TypeScript writes it", 'import books = require("~/books"); f(books);'],
  ])("of %s is there as the program runs", (_, source) => {
    expect(taken(source)).toEqual({ [FRONT]: "run-time" });
  });

  test.each([
    ["a type", 'import type { Book } from "~/books"; export type A = Book;'],
    [
      "types alone, one by one",
      'import { type Book, type Shelf } from "~/books"; export type A = Book | Shelf;',
    ],
    [
      "a value used as a type alone",
      'import { Shelf } from "~/books"; export const f = (shelf: Shelf) => shelf;',
    ],
    ["a value used in `typeof` alone", 'import { ok } from "~/books"; export type A = typeof ok;'],
    ["a value never used", 'import { ok } from "~/books";'],
    ["a type handed on", 'export type { Book } from "~/books";'],
    ["a type handed on, marked by itself", 'export { type Book } from "~/books";'],
    ["everything, as types", 'export type * from "~/books";'],
    ["a module in a type", 'export type A = import("~/books").Book;'],
    ["a module in a type, after a space", 'export type A = import ("~/books").Book;'],
    ["a module in a type of a type", 'export type A = Array<typeof import("~/books")>;'],
    ["a name another shadows", 'import { ok } from "~/books"; export const f = (ok) => ok;'],
    [
      "a class another implements",
      'import { Shelf } from "~/books"; class Mine implements Shelf {}',
    ],
  ])("of %s is erased", (_, source) => {
    expect(taken(source)).toEqual({ [FRONT]: "erased" });
  });

  test("written twice is there as the program runs when one of the two is", () => {
    const source =
      'import type { Book } from "~/books"; import { ok } from "../books"; export const a: Book = ok;';
    expect(taken(source)).toEqual({ [FRONT]: "run-time" });
  });

  test("in a comment or a text is none", () => {
    expect(taken('// import "~/books"\nexport const a = \'import "~/books"\';')).toEqual({});
  });
});

describe("a specifier", () => {
  test.each<[string, string, Tree, string]>([
    ["a folder's index", "~/books", { [FRONT]: "" }, FRONT],
    [
      "a file beside a folder of its name",
      "~/books",
      { [FRONT]: "", "src/books.ts": "" },
      "src/books.ts",
    ],
    [
      "a path from the file",
      "../books/shelf",
      { "src/books/shelf.tsx": "" },
      "src/books/shelf.tsx",
    ],
    [
      "a file by its ending",
      "~/books/shelf.ts",
      { "src/books/shelf.ts": "" },
      "src/books/shelf.ts",
    ],
    [
      "the file the compiler would write",
      "~/books/shelf.js",
      { "src/books/shelf.ts": "" },
      "src/books/shelf.ts",
    ],
    [
      "a script beside a source of its name",
      "~/books/shelf.js",
      { "src/books/shelf.js": "", "src/books/shelf.ts": "" },
      "src/books/shelf.js",
    ],
    ["a declaration", "~/books/shelf", { "src/books/shelf.d.ts": "" }, "src/books/shelf.d.ts"],
    [
      "a file with a query",
      "~/books/shelf?worker",
      { "src/books/shelf.ts": "" },
      "src/books/shelf.ts",
    ],
    [
      "a name with a dot in it",
      "~/books/shelf.front",
      { "src/books/shelf.front.ts": "" },
      "src/books/shelf.front.ts",
    ],
  ])("of %s", (_, specifier, tree, lands) => {
    expect(taken(`import "${specifier}";`, tree)).toEqual({ [lands]: "run-time" });
  });

  test.each([
    ["a file git does not track", "~/books/gone"],
    ["a file above the repository", "../../../gone"],
  ])("of %s is unread", (_, specifier) => {
    expect(taken(`import "${specifier}";`)).toEqual({ [specifier]: "unread" });
  });

  test.each([
    [
      "comments and a trailing comma",
      '{ /* a */ "compilerOptions": { "paths": { "~/*": ["./src/*"], }, }, } // b',
      {},
    ],
    ["a `baseUrl`", '{ "compilerOptions": { "baseUrl": "src", "paths": { "~/*": ["*"] } } }', {}],
    [
      "a second place to look",
      '{ "compilerOptions": { "paths": { "~/*": ["./gone/*", "./src/*"] } } }',
      {},
    ],
    [
      "a name with no star",
      '{ "compilerOptions": { "paths": { "~/books": ["./src/books/index.ts"] } } }',
      {},
    ],
    [
      "a shorter alias before a longer one",
      '{ "compilerOptions": { "paths": { "~/*": ["./gone/*"], "~/boo*": ["./src/boo*"] } } }',
      {},
    ],
    [
      "the config it extends",
      '{ "extends": "./config/base.json" }',
      { "config/base.json": '{ "compilerOptions": { "paths": { "~/*": ["../src/*"] } } }' },
    ],
  ])("is read by the aliases of a tsconfig with %s", (_, tsconfig, tree) => {
    expect(taken('import "~/books";', tree, tsconfig)).toEqual({ [FRONT]: "run-time" });
  });
});

test("the names a front hands on are followed to where they are declared", () => {
  const map: Architecture = {
    subjects: {
      books: { title: "Books", paths: ["src/books/"], uses: [] },
      desk: { title: "Desk", paths: ["src/desk/"], uses: ["books"] },
    },
  };
  const { findings } = judged(map, {
    "src/books/index.ts": 'export * from "./server/all"; export { price } from "./rules";',
    "src/books/server/all.ts":
      'import { lend as give } from "../steps/lend"; export { give as lend };',
    "src/books/steps/lend.ts": 'export { default as lend } from "./deeper";',
    "src/books/steps/deeper.ts": "export default function deeper() {}",
    "src/books/rules.ts": "export const price = () => 1;",
    "src/desk/rules.ts": 'import { lend, price } from "~/books"; export const a = [lend, price];',
  });
  expect(findings.map(({ rule, why }) => ({ rule, why }))).toEqual([
    {
      rule: "layer",
      why: "index may use steps, store, client, rules, tables, model of its own subject, and this is server",
    },
    {
      rule: "pure",
      why: "a rule reads nothing, and `lend` is declared in src/books/steps/deeper.ts, in steps of books",
    },
  ]);
});
