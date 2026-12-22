/**
 * A form nobody listed: a table, a list of tables, a client's queries or a
 * delegate of another subject, put in a random place of a random expression, is
 * read, written or said to be unread. What may pass in silence is a closed list
 * of uses that reach no row.
 */
import { describe, expect, test } from "bun:test";
import { array, constantFrom, integer, oneof, property, tuple } from "fast-check";

import { check } from "../property.ts";
import { seen } from "./architecture-library.ts";

type Held = "table" | "tables" | "queries" | "delegate";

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

/** Places a value may stand in and still be there afterwards, whole or as a part. */
const PLACES = [
  "(□ as never)",
  "□!",
  "(□ satisfies unknown)",
  "(late ? □ : none)",
  "(late ? none : □)",
  "(□ ?? none)",
  "(none || □)",
  "(late && □)",
  "(0, □)",
  "(held = □)",
  "(await □)",
  "[□]",
  "[□][0]",
  "[□][name]",
  "[□].at(0)",
  "[...[□]]",
  "[□].map((each) => each)",
  "({ a: □ })",
  "({ a: □ }).a",
  '({ a: □ })["a"]',
  "({ a: □ })[name]",
  "({ ...{ a: □ } }).a",
  "({ a: { b: □ } }).a.b",
  "({ get a() { return □; } }).a",
  "({ a: () => □ }).a()",
  "(() => □)()",
  "(async () => { return □; })()",
  "((each = □) => each)()",
  "((each) => each)(□)",
  "(({ a }) => a)({ a: □ })",
  "(function* () { yield □; })()",
  "(class { static a = □; }).a",
  "new (class { a = □; })().a",
  "new Shelf(□)",
  "new Map([[name, □]]).get(name)",
  "run(□)",
  "run(...[□])",
  "run({ a: { b: □ } })",
  "box.run(□)",
  "box[name](□)",
  "Object.values({ a: □ })",
  "Object.assign({}, { a: □ }).a",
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
  "class Desk { shelf = □; }",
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

const found = (held: Held, source: string): string[] =>
  held === "delegate" ? seen("prisma", source) : seen("drizzle", OPENING + source, { tree: TREE });

const isPart = ([held]: (typeof HELD)[number]): boolean => held === "tables" || held === "delegate";

describe("a table, a list of tables, a client's queries or a delegate", () => {
  test("is never passed over in silence, wherever it stands", () => {
    check(
      property(
        oneof(
          tuple(constantFrom(...HELD), constantFrom(...HANDLED)),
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
