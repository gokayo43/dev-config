/** The place a map gives each file, and what is wrong with a map before any rule is judged. */
import { describe, expect, expectTypeOf, test } from "bun:test";
import { array, constantFrom, oneof, property, tuple, uniqueArray } from "fast-check";

import { type Architecture, placed, type Subject, type Tables } from "../architecture/map.ts";
import { check } from "../property.ts";
import { judged } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

const OWNERS = ["outside", "base", "wiring", "pages", "books", "loans"] as const;
type Owner = (typeof OWNERS)[number];
type Claims = readonly (readonly [Owner, string])[];

function mapOf(claims: Claims, tests: readonly string[]): Architecture {
  const by = (owner: Owner): string[] =>
    claims.filter(([each]) => each === owner).map(([, pattern]) => pattern);
  return {
    outside: [{ paths: by("outside"), why: "a sample" }],
    base: by("base"),
    wiring: by("wiring"),
    pages: by("pages"),
    tests,
    subjects: {
      books: { title: "Books", paths: by("books"), uses: [], uncut: true },
      loans: { title: "Loans", paths: by("loans"), uses: [], uncut: true },
    },
  };
}

const isWild = (pattern: string): boolean => /[*?{]/.test(pattern);

// Bun's own reading of a glob, so that the two share no code.
function matches(pattern: string, file: string): boolean {
  if (isWild(pattern)) return new Bun.Glob(pattern).match(file);
  return pattern.endsWith("/") ? file.startsWith(pattern) : file === pattern;
}

/** Whether `a` names what it matches more closely than `b`: whole, then by its fixed beginning, then by all its fixed characters. */
function beats(a: string, b: string): boolean {
  const whole = (each: string): boolean => !isWild(each) && !each.endsWith("/");
  if (whole(a) !== whole(b)) return whole(a);
  const beginning = (each: string): number => (each.split(/[*?{]/)[0] ?? "").length;
  if (beginning(a) !== beginning(b)) return beginning(a) > beginning(b);
  const fixed = (each: string): number =>
    [...each].filter((char) => !"*?{},".includes(char)).length;
  return fixed(a) > fixed(b);
}

/** Tries every pattern on a file, and keeps the owners no other pattern beats. */
function slowly(claims: Claims, tests: readonly string[], file: string): string {
  if (tests.some((pattern) => matches(pattern, file))) return "test";
  const matching = claims.filter(([, pattern]) => matches(pattern, file));
  const closest = matching.filter(([, one]) => !matching.some(([, other]) => beats(other, one)));
  const owners = new Set(closest.map(([owner]) => owner));
  return owners.size === 0 ? "none" : owners.size > 1 ? "two" : [...owners].join("");
}

function quickly(claims: Claims, tests: readonly string[], files: readonly string[]): string[] {
  const { places, errors } = placed(mapOf(claims, tests), files);
  return files.map((file) => {
    const place = places.get(file);
    const wrong = errors.filter((error) => error.file === file);
    if (place !== undefined && wrong.length === 0) {
      return place.in === "subject" ? place.subject : place.in;
    }
    const [error, ...more] = wrong;
    if (place !== undefined || error === undefined || more.length > 0) return "placed and refused";
    return error.message.includes("equally") ? "two" : "none";
  });
}

const name = constantFrom("a", "b", "ab");
const file = tuple(
  array(name, { maxLength: 3 }),
  name,
  constantFrom(".ts", ".test.ts", ".tsx"),
).map(([folders, last, ending]) => [...folders, last].join("/") + ending);
const pattern = oneof(
  file,
  array(name, { minLength: 1, maxLength: 3 }).map((folders) => `${folders.join("/")}/`),
  tuple(
    array(constantFrom("a", "b", "*", "**", "a*", "?", "{a,ab}"), { maxLength: 3 }),
    constantFrom("*.ts", "*.test.ts", "a.*", "?.ts", "{a,b}.ts", "**/a.ts"),
  ).map(([folders, last]) => [...folders, last].join("/")),
);
const claims = array(tuple(constantFrom(...OWNERS), pattern), { maxLength: 8 });

test("a file is placed once, is a test, or is an error, as trying every pattern says", () => {
  check(
    property(
      claims,
      array(pattern, { maxLength: 2 }),
      uniqueArray(file, { maxLength: 12 }),
      (claimed, tests, files) => {
        expect(quickly(claimed, tests, files)).toEqual(
          files.map((each) => slowly(claimed, tests, each)),
        );
      },
    ),
    {
      numRuns: 500,
      reach: {
        enters: (claimed, tests, files) => files.map((each) => slowly(claimed, tests, each)),
        cases: {
          test: [[["base", "a/"]], ["**/*.test.ts"], ["a/b.test.ts"]],
          none: [[["base", "b/"]], [], ["a/b.ts"]],
          two: [
            [
              ["base", "a/*.ts"],
              ["books", "a/*.ts"],
            ],
            [],
            ["a/b.ts"],
          ],
          // A subject inside the base's folder, and one file of it that is the wiring's.
          books: [
            [
              ["base", "a/"],
              ["books", "a/b/"],
            ],
            [],
            ["a/b/a.ts"],
          ],
          wiring: [
            [
              ["books", "a/b/"],
              ["wiring", "a/b/a.ts"],
            ],
            [],
            ["a/b/a.ts"],
          ],
        },
      },
    },
  );
});

describe("a map is wrong", () => {
  const OK = "export {};";
  const books = { title: "Books", paths: ["src/books/"], uses: [] } as const;
  const desk = { title: "Desk", paths: ["src/desk/"], uses: ["books"], uncut: true } as const;
  const right: Architecture = { base: ["src/base/"], subjects: { books, desk } };
  const tree: Tree = { "src/base/a.ts": OK, "src/books/index.ts": OK, "src/desk/a.ts": OK };
  const errorsOf = (map: Partial<Architecture>, more: Tree = {}): string[] =>
    judged({ ...right, ...map }, { ...tree, ...more }).errors.map(({ message }) => message);

  const DESK_TO_BOOKS = {
    from: { files: ["src/desk/a.ts"] },
    to: [{ package: "node:*" }],
    why: "",
  } as const;

  test("and the right one is not", () => {
    expect(errorsOf({})).toEqual([]);
  });

  // Its tables stay, so that no other subject may write them, and it has no file that could lie in a part.
  test("nor is one with a cut subject that has tables and no code", () => {
    const kept = { title: "Kept rows", paths: [], uses: [], tables: ["Shelf"] } as const;
    const schema = { "prisma/schema.prisma": "model Shelf {\n  id Int @id\n}\n" };
    const map = { subjects: { ...right.subjects, kept }, tables: { reader: "prisma" } } as const;
    expect(errorsOf(map, schema)).toEqual([]);
  });

  test.each<[string, Partial<Architecture>, Tree, string]>([
    ["a file it does not place", {}, { "tools/a.mjs": OK }, "gives this file no place"],
    [
      "a file of a cut subject in none of its parts",
      {},
      { "src/books/helpers/a.ts": OK },
      "in none of its parts",
    ],
    [
      "a file in no part of a subject that says it is not uncut",
      { subjects: { ...right.subjects, books: { ...books, uncut: false } } },
      { "src/books/helpers/a.ts": OK },
      "in none of its parts",
    ],
    [
      "a cut subject whose folder is a pattern",
      { subjects: { ...right.subjects, books: { ...books, paths: ["src/book*/"] } } },
      {},
      "one folder and no pattern",
    ],
    [
      "a subject that uses one that is none",
      { subjects: { ...right.subjects, desk: { ...desk, uses: ["toys"] } } },
      {},
      "uses toys",
    ],
    [
      "a subject that uses itself",
      { subjects: { ...right.subjects, desk: { ...desk, uses: ["desk"] } } },
      {},
      "names itself",
    ],
    [
      "a circle in `uses`",
      { subjects: { ...right.subjects, books: { ...books, uses: ["desk"] } } },
      {},
      "books -> desk -> books",
    ],
    [
      "a folder that is gone",
      { base: ["src/base/", "src/gone/"] },
      {},
      "`src/gone/` in base matches no file",
    ],
    [
      "a front that is gone",
      { subjects: { ...right.subjects, desk: { ...desk, fronts: ["src/desk/front.ts"] } } },
      {},
      "`src/desk/front.ts` in desk's fronts",
    ],
    [
      "a reserved file that is gone",
      { reserved: [{ file: "src/gone.ts", by: [], why: "" }] },
      {},
      "in reserved matches no file",
    ],
    [
      "an unreachable file that is gone",
      { unreachable: [{ from: { files: ["src/desk/"] }, to: [{ file: "src/gone.ts" }], why: "" }] },
      {},
      "in unreachable matches no file",
    ],
    [
      "a directive no file has",
      {
        unreachable: [{ from: { directive: "use client" }, to: [{ package: "node:*" }], why: "" }],
      },
      {},
      '"use client"',
    ],
    [
      "an end of a chain that is gone",
      { unreachable: [{ ...DESK_TO_BOOKS, endsAt: { files: ["src/gone.ts"] } }] },
      {},
      "`src/gone.ts` in unreachable matches no file",
    ],
    // Kills a check that asks only whether the file is there.
    [
      "an end no chain meets, beside one that is met",
      { unreachable: [{ ...DESK_TO_BOOKS, endsAt: { files: ["src/desk/b.ts", "src/books/"] } }] },
      { "src/desk/a.ts": 'import "./b";', "src/desk/b.ts": "" },
      "ends a chain at `src/books/`",
    ],
    [
      "a directive that ends no chain",
      { unreachable: [{ ...DESK_TO_BOOKS, endsAt: { directive: "use server" } }] },
      { "src/desk/a.ts": "", "src/books/doors.ts": '"use server";' },
      'the directive "use server"',
    ],
    [
      "tables with no reader",
      { subjects: { ...right.subjects, desk: { ...desk, tables: ["books"] } } },
      {},
      "names no reader",
    ],
  ])("with %s", (_, map, more, says) => {
    const errors = errorsOf(map, more);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(says);
  });

  const table = (each: string): string =>
    `import { mysqlTable } from "drizzle-orm/mysql-core"; export const ${each} = mysqlTable("${each}", {});`;
  test.each<[string, Partial<Architecture>, string]>([
    ["no owner", {}, "books has no owner"],
    [
      "two owners",
      {
        subjects: { books: { ...books, tables: ["books"] }, desk: { ...desk, tables: ["books"] } },
      },
      "owned by the subject books and by the subject desk",
    ],
    [
      "an owner and a name nobody declares",
      { subjects: { books: { ...books, tables: ["books", "boks"] }, desk } },
      "boks, which the program does not declare",
    ],
  ])("with a table that has %s", (_, map, says) => {
    const errors = errorsOf(
      { tables: { reader: "drizzle" }, ...map },
      { "src/books/tables.ts": table("books") },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(says);
  });

  test("with a handler that has nothing left to handle", () => {
    const handlers = [{ paths: ["src/desk/a.ts"], why: "it empties any table" }];
    const tables: Tree = { "src/books/tables.ts": table("books") };
    const owned = { books: { ...books, tables: ["books"] }, desk };
    const map: Partial<Architecture> = { subjects: owned, tables: { reader: "drizzle", handlers } };
    expect(errorsOf(map, tables)).toEqual([
      "`src/desk/a.ts` in tables.handlers holds nothing the check could not follow: take it out",
    ]);
    const empties = `import * as all from "../books/tables"; export const f = (db, name) => db.delete(all[name]);`;
    expect(errorsOf(map, { ...tables, "src/desk/a.ts": empties })).toEqual([]);
  });
});

test("the map's types refuse an entry the check would pass over", () => {
  type Books<More> = { title: "Books"; uses: [] } & More;
  // A cut subject's fronts are parts of its one folder.
  expectTypeOf<Books<{ paths: ["src/books/"] }>>().toExtend<Subject>();
  expectTypeOf<Books<{ paths: [] }>>().toExtend<Subject>();
  expectTypeOf<Books<{ paths: ["src/books/"]; fronts: ["src/a.ts"] }>>().not.toExtend<Subject>();
  expectTypeOf<Books<{ paths: ["src/books/", "src/more/"] }>>().not.toExtend<Subject>();
  // Drizzle declares its tables in source, and Prisma hands no function a column.
  type Count = { name: "count"; table: { columnOf: 1 }; does: "read" };
  expectTypeOf<{ reader: "drizzle"; helpers: [Count] }>().toExtend<Tables>();
  expectTypeOf<{ reader: "drizzle"; schema: "schema.prisma" }>().not.toExtend<Tables>();
  expectTypeOf<{ reader: "prisma"; schema: "schema.prisma" }>().toExtend<Tables>();
  expectTypeOf<{ reader: "prisma"; helpers: [Count] }>().not.toExtend<Tables>();
  // A table of the base says why it is there.
  expectTypeOf<{ reader: "prisma"; base: [{ tables: ["Note"] }] }>().not.toExtend<Tables>();
});
