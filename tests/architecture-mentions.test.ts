/**
 * A form nobody listed: a table, a list of tables, a client's queries or a
 * delegate of another subject, put in a random place of a random expression, is
 * read, written or said to be unread. What may pass in silence is a closed list
 * of uses that reach no row. And over programs nobody wrote: the work ends, in
 * steps the walk itself counts, and the files may come in any order.
 */
import { describe, expect, test } from "bun:test";
import { array, constantFrom, integer, oneof, property, tuple } from "fast-check";

import { check } from "../property.ts";
import { inspected, linesOf, seen } from "./architecture-library.ts";

/** An `input` is a function that takes one of Prisma's inputs, which may write another model. */
type Held = "table" | "tables" | "queries" | "delegate" | "input";

/** What a sample starts from, by what it holds. */
const HELD: readonly (readonly [Held, string])[] = [
  ["table", "books"],
  ["table", "t.loans"],
  ["tables", "all"],
  ["tables", "t"],
  ["tables", "kept"],
  ["queries", "db.query"],
  ["queries", "asked"],
  ["delegate", "prisma.loan"],
  ["delegate", 'prisma["book"]'],
  ["delegate", "prisma[name]"],
  ["delegate", "new PrismaClient().book"],
  ["delegate", 'remember("prisma", () => prisma).loan'],
  ["delegate", "kept.loan"],
  ["input", "save"],
  ["input", "desk.save"],
  ["input", "new Desk().save"],
];

/** Every use that may pass in silence, and what it may be a use of. */
const SILENT: readonly (readonly [string, readonly Held[]])[] = [
  ["typeof □", ["table", "tables", "queries", "delegate"]],
  ["!□", ["table", "tables", "queries", "delegate"]],
  ["void □", ["table", "tables", "queries", "delegate"]],
  ["(□ === none)", ["table", "tables", "queries"]],
  ["(□ ? 1 : 2)", ["table", "tables", "queries"]],
  ["(□ && 1)", ["table", "tables", "queries"]],
  ["□.id", ["table"]],
  ["□[name]", ["table"]],
  ["□.fields", ["delegate"]],
];

/** Places a value may stand in and be what stands there, by the text alone. */
const LED_TO = [
  "(□ as never)",
  "□!",
  "(□ satisfies unknown)",
  "(late ? □ : none)",
  "(late ? none : □)",
  "(□ ?? none)",
  "(none || □)",
  "(late && □)",
  "(held = □)",
  "({ a: □ }).a",
  '({ a: □ })["a"]',
  "({ ...{ a: □ } }).a",
  "({ a: { b: □ } }).a.b",
  "(class { static a = □; }).a",
  "new (class { a = □; })().a",
] as const;

/** Places a value may stand in and be the whole of what stands there. */
const AS_IT_IS = [
  ...LED_TO,
  "(0, □)",
  "[□][0]",
  "[□][name]",
  "[□].at(0)",
  "({ a: □ })[name]",
  "({ get a() { return □; } }).a",
  "({ a: () => □ }).a()",
  "(() => □)()",
  "(async () => { return □; })()",
  "((each = □) => each)()",
  "((each) => each)(□)",
  "((each: Kept) => each)(□)",
  "((each: typeof none) => each)(□)",
  "(({ a }) => a)({ a: □ })",
  "new (class { #a = □; at() { return this.#a; } })().at()",
  "new (class { #a() { return □; } at() { return this.#a(); } })().at()",
  "new Map([[name, □]]).get(name)",
  'remember("kept", () => □)',
  "Object.assign({}, { a: □ }).a",
] as const;

/** Places it may stand in and still be there afterwards, whole or as a part. */
const PLACES = [
  ...AS_IT_IS,
  "(await □)",
  "[□]",
  "[...[□]]",
  "[□].map((each) => each)",
  "({ a: □ })",
  "(function* () { yield □; })()",
  "new Shelf(□)",
  "run(□)",
  "run(...[□])",
  "run({ a: { b: □ } })",
  "box.run(□)",
  "box[name](□)",
  "Object.values({ a: □ })",
  "`${□}`",
  "tag`of ${□}`",
] as const;

/** What a program does with the whole of an expression. */
const HANDLED = [
  "run(□);",
  "db.delete(□);",
  "db.insert(□).values(row);",
  "db.select().from(□);",
  "db[name](□);",
  "const { delete: drop } = db; drop(□);",
  "const one = □; run(one);",
  "let one; one = □; db.delete(one);",
  "let one; one = one.next(□); run(one);",
  "for (const each of □) db.delete(each);",
  "for (const each in □) db.delete(□[each]);",
  "const list = []; list.push(□); run(list);",
  "const on = {}; on.a = □; run(on);",
  "box.a = □;",
  "box[name] = □;",
  "const f = async () => □;",
  "async function f() { return □; }",
  "class Shelf { shelf = □; }",
  "class Shelf { #shelf = □; run() { run(this.#shelf); } }",
  "class Shelf { #shelf; constructor() { this.#shelf = □; } run() { run(this.#shelf); } }",
  "let gathered = []; gathered = [...gathered, □]; gathered = [...gathered, none]; run(gathered);",
  "let on = {}; on = { ...on, a: □ }; on = { ...on, b: none }; run(on);",
  "let one = □; one = late ? one : one.next; run(one);",
  "throw □;",
] as const;

/** What it does with a part of one. Of a table that is a column, and of the queries one by its name. */
const TAKEN_APART = [
  "□.delete({});",
  "const one = □; one.create({});",
  "const { a } = □; run(a);",
  "const { [name]: a } = □; run(a);",
  "const [one] = □; run(one);",
  "const { a, ...rest } = □; run(rest);",
  "let a; ({ a } = □); run(a);",
] as const;

/** How it calls a function that takes an input, where the text or a type leads from the call to it. */
const CALLED = [
  "□({ loans: { create: {} } });",
  "const one = □; one({ loans: { create: {} } });",
  "let one = none; one = □; one({ loans: { create: {} } });",
  "const { a } = { a: □ }; a({ loans: { create: {} } });",
  "const all = { a: □ }; all.a({ loans: { create: {} } });",
  "const f = (one = □) => one({ loans: { create: {} } });",
  "const f = (): Save => □; f()({ loans: { create: {} } });",
  "const f = (one: Save) => one({ loans: { create: {} } });",
  "const f = ({ one }: { one: typeof save }) => one({ loans: { create: {} } });",
  "class Shelf { #a = □; run() { this.#a({ loans: { create: {} } }); } }",
] as const;

const put = (into: string, what: string): string => into.replaceAll("□", what);

const OPENING = `
  import { books, loans } from "~/library/tables";
  import * as t from "~/library/tables";
  import { all } from "~/library/all";
  const kept = { books, loans };
  const asked = db.query;
`;
const TREE = {
  "src/library/all.ts":
    'import { books, loans } from "./tables"; export const all = [books, loans];',
};

/** No more than this, so that the check opens the sample for what it does with a client. */
const KEPT = `
  const kept = remember("prisma", () => prisma);
`;
const TAKES_INPUT = `
  import { Prisma } from "@prisma/client";
  type Save = (data: Prisma.BookUpdateInput) => void;
  const save = (data: Prisma.BookUpdateInput) => {};
  const desk = { save };
  class Desk { save(data: Prisma.BookUpdateInput) {} }
`;

const found = (held: Held, source: string): string[] => {
  if (held === "input") return seen("prisma", TAKES_INPUT + source);
  return held === "delegate"
    ? seen("prisma", KEPT + source)
    : seen("drizzle", OPENING + source, { tree: TREE });
};

const isPart = ([held]: (typeof HELD)[number]): boolean => held === "tables" || held === "delegate";

describe("a table, a list of tables, a client's queries or a delegate", () => {
  test("is never passed over in silence, wherever it stands", () => {
    check(
      property(
        oneof(
          tuple(
            constantFrom(...HELD.filter(([held]) => held !== "input")),
            constantFrom(...HANDLED),
          ),
          tuple(constantFrom(...HELD.filter(isPart)), constantFrom(...TAKEN_APART)),
        ),
        array(constantFrom(...PLACES), { maxLength: 3 }),
        ([[held, start], statement], places) => {
          const expression = places.reduce((inner, place) => put(place, inner), start);
          const source = put(statement, expression);
          expect({ source, found: found(held, source) }).not.toEqual({ source, found: [] });
        },
      ),
      { numRuns: 1000 },
    );
  });

  test("and what is given to a function that takes an input is not either, wherever the call leads to it", () => {
    check(
      property(
        constantFrom(...HELD.filter(([held]) => held === "input")),
        constantFrom(...CALLED),
        array(constantFrom(...LED_TO), { maxLength: 3 }),
        ([held, start], statement, places) => {
          const expression = places.reduce((inner, place) => put(place, inner), start);
          const source = put(statement, expression);
          expect({ source, found: found(held, source) }).not.toEqual({ source, found: [] });
        },
      ),
      { numRuns: 500 },
    );
  });

  test.each(SILENT.flatMap(([use, of]) => of.map((held) => [use, held] as const)))(
    "is passed over in %s, for %s",
    (use, held) => {
      const starts = HELD.filter(([each]) => each === held).map(([, start]) => start);
      for (const start of starts) expect(found(held, `run(${put(use, start)});`)).toEqual([]);
    },
  );
});

/** Ways to give one name what another holds, in a knot where that may lead back to the first. */
const GIVEN = [
  "■ = □;",
  "■ = ■ ?? □;",
  "■ = late ? ■ : □;",
  "■ = ({ a: □ }).a;",
  "■ = ({ ...{ a: □, b: ■ } }).a;",
];
const NAMES = 6;

describe("names given out of each other", () => {
  test("hold a table exactly where a chain of them leads to it", () => {
    const name = integer({ min: 0, max: NAMES - 1 });
    check(
      property(
        array(tuple(name, name, constantFrom(...GIVEN)), { maxLength: 30 }),
        name,
        (given, asked) => {
          const reached = new Set([0]);
          for (const _ of given) {
            for (const [to, from] of given) if (reached.has(from)) reached.add(to);
          }
          const source = [
            `let ${Array.from({ length: NAMES }, (_, each) => `n${each}`).join(", ")};`,
            "n0 = books;",
            ...given.map(([to, from, how]) => put(how, `n${from}`).replaceAll("■", `n${to}`)),
            `db.delete(n${asked});`,
          ].join("\n");
          const isWritten = found("table", source).includes("write books");
          expect({ source, isWritten }).toEqual({ source, isWritten: reached.has(asked) });
        },
      ),
      { numRuns: 300 },
    );
  });
});

/** Ways to build a value up from what a name held before, one for each thing that is followed. */
const VALUES = [
  "if (q.a) ■ = [...■, q.a];",
  "if (q.a) ■ = { ...■, a: q.a };",
  "if (q.a) ■ = { a: ■, b: □ };",
  "■.push(□);",
  "■.a = □;",
  "■ = ■.next;",
  "■ = late ? ■ : □;",
  "■ = fold(■);",
  "const f = (n) => late ? f(n.a) : f(n.b);",
];
/** The same for a text, which is written out with all it is built from in it. */
const TEXTS = [
  "if (q.a) ■ = sql`${■} AND ${□}`;",
  'if (q.a) ■ = ■ + " AND a = ?";',
  "if (q.a) ■ = `${■} OR ${□}`;",
  '■ += " LIMIT 1";',
];
const LAST = [
  "db.select().from(n0).where(n1);",
  "db.query.books.findMany(n0);",
  "db.execute(n0);",
  "pool.query(n1);",
  "run(n0, n1);",
];
/** A program of these statements over three names, each written so many times, and the steps the walks take over it. */
function grown(
  statements: readonly (readonly [number, number, string])[],
  last: string,
  times: number,
) {
  const source = [
    'import { sql } from "drizzle-orm"; import { books } from "~/library/tables";',
    "let n0 = [books], n1 = q.b, n2 = {};",
    "const fold = (n) => late ? fold(n.a) : { ...fold(n.b), a: n };",
    ...Array.from({ length: times }, () =>
      statements.map(([to, from, how]) => put(how, `n${from}`).replaceAll("■", `n${to}`)),
    ).flat(),
    last,
  ].join("\n");
  return { source, steps: inspected("drizzle", source).steps };
}

describe("the work the check does", () => {
  const name = integer({ min: 0, max: 2 });

  test("grows no faster than what is written", () => {
    check(
      property(
        array(tuple(name, name, constantFrom(...VALUES)), { minLength: 1, maxLength: 4 }),
        constantFrom(...LAST),
        integer({ min: 1, max: 40 }),
        (statements, last, times) => {
          const { source, steps } = grown(statements, last, times);
          const isBound = steps <= 2 * (source.length + 1000);
          expect({ source, steps, isBound }).toEqual({ source, steps, isBound: true });
        },
      ),
      { numRuns: 300 },
    );
  });

  test.each(TEXTS)("grows no faster for a text built out of itself, by %s", (how) => {
    const { source, steps } = grown([[0, 0, how]], "db.execute(n0);", 40);
    expect(steps).toBeLessThanOrEqual(2 * (source.length + 1000));
  });

  /* Of `n` statements each may be a text, and each text may write what it is
   * built from 64 times over before it is said to have no end. */
  test("grows with the square of what is written where texts are built out of each other", () => {
    check(
      property(
        array(tuple(name, name, constantFrom(...TEXTS, ...VALUES)), { minLength: 1, maxLength: 4 }),
        constantFrom(...LAST),
        integer({ min: 1, max: 20 }),
        (statements, last, times) => {
          const { source, steps } = grown(statements, last, times);
          const isBound = steps <= 64 * (statements.length * times + 5) ** 2;
          expect({ source, steps, isBound }).toEqual({ source, steps, isBound: true });
        },
      ),
      { numRuns: 300 },
    );
  });
});

const FILES = ["a", "b", "c"];
const ORDERS = FILES.flatMap((first) =>
  FILES.filter((each) => each !== first).map((second) => [
    first,
    second,
    ...FILES.filter((each) => each !== first && each !== second),
  ]),
);

describe("the files of a program", () => {
  test("give the same findings in every order", () => {
    const name = tuple(constantFrom(...FILES), constantFrom("0", "1")).map((each) => each.join(""));
    const given = constantFrom(
      "□",
      "{ k: books }",
      "{ ...□, k: ◇ }",
      "□.k",
      "{ k: □ }",
      "[...□, ◇]",
      "late ? □ : ◇",
      "(() => □)()",
      '"DELETE FROM " + □',
      "`${□} loans`",
      "sql`DELETE FROM ${□} ${◇}`",
    );
    check(
      property(
        tuple(...FILES.flatMap(() => [tuple(given, name, name), tuple(given, name, name)])),
        array(tuple(constantFrom(...FILES), name), { minLength: 1, maxLength: 4 }),
        (values, uses) => {
          const written = new Map(
            FILES.map((file, at) => {
              const others = FILES.filter((each) => each !== file);
              const own = [0, 1].map((each) => {
                const [how, one, other] = values[at * 2 + each] ?? ["□", "a0", "a0"];
                const value = how.replaceAll("□", one).replaceAll("◇", other);
                return `export const ${file}${each} = ${value};`;
              });
              const asked = uses
                .filter(([from]) => from === file)
                .map(([, use]) => `db.delete(${use}); pool.query(${use}); run(${use});`);
              const text = [
                'import { sql } from "drizzle-orm"; import { books } from "~/library/tables";',
                ...others.map((each) => `import { ${each}0, ${each}1 } from "./${each}";`),
                ...own,
                ...asked,
              ].join("\n");
              return [`src/desk/${file}.ts`, text] as const;
            }),
          );
          const read = ORDERS.map((order) => {
            const tree = Object.fromEntries(
              order.map((file) => [
                `src/desk/${file}.ts`,
                written.get(`src/desk/${file}.ts`) ?? "",
              ]),
            );
            return linesOf(inspected("drizzle", "export {};", { tree }));
          });
          expect({ written, read }).toEqual({ written, read: ORDERS.map(() => read[0] ?? []) });
        },
      ),
      {
        numRuns: 150,
        // What one place is found to be is handed on while more of it is still to be found.
        examples: [
          [
            [
              ["□", "a0", "a0"],
              ["□", "a0", "a0"],
              ["□.k", "c1", "a0"],
              ["{ k: books }", "a0", "a0"],
              ["late ? □ : ◇", "a0", "c1"],
              ["late ? □ : ◇", "b1", "b0"],
            ],
            [
              ["b", "c1"],
              ["c", "a0"],
            ],
          ],
          // Of a table and a text, each found by its own way, neither is the first.
          [
            [
              ["□", "c0", "a0"],
              ["(() => □)()", "a1", "a0"],
              ["□", "a0", "a0"],
              ["□", "a0", "a0"],
              ['"DELETE FROM " + □', "a0", "a0"],
              ["late ? □ : ◇", "a0", "a1"],
            ],
            [["b", "c1"]],
          ],
        ],
      },
    );
  });
});
