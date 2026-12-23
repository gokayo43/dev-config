/** The list of exceptions: what it accepts, and that it never grows. */
import { describe, expect, test } from "bun:test";
import {
  boolean,
  constantFrom,
  property,
  record,
  shuffledSubarray,
  tuple,
  uniqueArray,
} from "fast-check";

import {
  type BaseList,
  compared,
  type Exceptions,
  NONE,
  recorded,
  shrunk,
} from "../architecture/exceptions.ts";
import { type Finding, lineOf, type Rule } from "../architecture/findings.ts";
import { check } from "../property.ts";

interface Line {
  readonly rule: Rule;
  readonly from: string;
  readonly to: string;
}

const NEVER: ReadonlySet<Rule> = new Set(["layer", "pure", "door"]);
const FILES = ["a.ts", "b.ts", "c.ts", "d.ts"];

const line = record({
  rule: constantFrom<Rule>("order", "front", "read", "write", "lent", "unread", "layer"),
  from: constantFrom(...FILES),
  to: constantFrom(...FILES, "books"),
});
const lines = uniqueArray(line, { maxLength: 6, selector: lineOf });
// Every way of giving some of the files each other's names, a swap and a chain among them, or a new one.
const renames = tuple(
  shuffledSubarray([...FILES, "new.ts"], { minLength: FILES.length, maxLength: FILES.length }),
  boolean(),
).map(([names, moved]) => new Map(moved ? FILES.map((file, at) => [file, names[at] ?? file]) : []));

const findingOf = (each: Line): Finding => ({ ...each, why: "", fix: "" });
const listOf = (each: readonly Line[], redrawn: readonly string[] = []): Exceptions => ({
  lines: each.map(lineOf).toSorted(),
  redrawn,
});
const moved = (each: Line, names: ReadonlyMap<string, string>): Line => ({
  rule: each.rule,
  from: names.get(each.from) ?? each.from,
  to: names.get(each.to) ?? each.to,
});

const BINDS: ReadonlySet<Rule> = new Set(["read", "write", "lent", "unread"]);

/** Whether a line of the base's list lets one of today's stand: the same two files, and for what is done to a table the same word, or a read where there was a write. */
function lets(base: Line, now: Line): boolean {
  if (base.from !== now.from || base.to !== now.to) return false;
  if (!BINDS.has(base.rule) && !BINDS.has(now.rule)) return true;
  return base.rule === now.rule || (base.rule === "write" && now.rule === "read");
}

/** Whether each line of a list can be given a line of the base's list of its own that lets it stand: tries every way. */
function mapsInto(list: readonly Line[], base: readonly Line[]): boolean {
  const [first, ...rest] = list;
  if (first === undefined) return true;
  return base.some((each, at) => lets(each, first) && mapsInto(rest, base.toSpliced(at, 1)));
}

const accepts = (listed: Exceptions, findings: readonly Finding[], base: BaseList): boolean =>
  compared(listed, findings, base).problems.length === 0;

test("a list is accepted exactly when each of its lines holds and is one of the base's, a file followed to its new name", () => {
  check(
    property(
      lines,
      lines,
      renames,
      lines,
      boolean(),
      boolean(),
      (before, mine, names, now, keeps, grew) => {
        // Half the lists are the base's own moved over, so that most of them are nearly right.
        const listed = keeps ? before.slice(1).map((each) => moved(each, names)) : mine;
        const held = keeps ? [...now, ...listed] : now;
        const findings = held.map(findingOf);
        const base: BaseList = { exceptions: listOf(before), renames: names };
        const holds = listed.every(
          (each) => !NEVER.has(each.rule) && held.some((other) => lineOf(other) === lineOf(each)),
        );
        expect(accepts(listOf(listed, grew ? ["finer"] : []), findings, base)).toBe(
          holds &&
            (grew ||
              mapsInto(
                listed,
                before.map((each) => moved(each, names)),
              )),
        );
      },
    ),
    { numRuns: 1000 },
  );
});

test("`--shrink` answers a list the comparison accepts, adds nothing to the one it was given, and a second one changes nothing", () => {
  check(
    property(
      lines,
      lines,
      renames,
      lines,
      boolean(),
      boolean(),
      (before, mine, names, now, keeps, grew) => {
        const listed = keeps ? before : mine;
        const findings = [...now, ...(keeps ? before.map((each) => moved(each, names)) : [])].map(
          findingOf,
        );
        const base: BaseList = { exceptions: listOf(before), renames: names };
        const once = shrunk(listOf(listed, grew ? ["finer"] : []), findings, base);
        expect(compared(once, findings, base).problems).toEqual([]);
        expect(once.lines.length).toBeLessThanOrEqual(listed.length);
        expect(shrunk(once, findings, base)).toEqual(once);
      },
    ),
    { numRuns: 1000 },
  );
});

test("a branch that only gives files other names passes once shrunk", () => {
  check(
    property(lines, renames, (all, names) => {
      const before = all.filter(({ rule }) => !NEVER.has(rule));
      const findings = before.map((each) => findingOf(moved(each, names)));
      const base: BaseList = { exceptions: listOf(before), renames: names };
      expect(compared(shrunk(listOf(before), findings, base), findings, base)).toEqual({
        refused: [],
        problems: [],
      });
    }),
    { numRuns: 500 },
  );
});

// The lists this grades are nearly always one line apart, so a pair the base
// holds a read of and a branch a write of is met in most runs.
test("a list whose sentences are only reworded accepts no line the base does not let stand, and a read never lets a write in", () => {
  const word = constantFrom("the desk was cut", "The desk was cut.", "the shelves were cut", " ");
  const sentences = uniqueArray(word, { maxLength: 3 });
  const table = record({
    rule: constantFrom<Rule>("read", "write"),
    from: constantFrom("a.ts", "b.ts"),
    to: constantFrom("books", "loans"),
  });
  const tables = uniqueArray(table, { minLength: 1, maxLength: 4, selector: lineOf });
  check(
    property(tables, tables, sentences, sentences, (before, listed, had, has) => {
      const grew =
        has.filter((each) => each.trim() !== "").length >
        had.filter((each) => each.trim() !== "").length;
      const base: BaseList = { exceptions: listOf(before, had), renames: new Map() };
      const findings = listed.map(findingOf);
      expect(accepts(listOf(listed, has), findings, base)).toBe(grew || mapsInto(listed, before));
      const { lines: left } = shrunk(listOf(before, has), findings, base);
      const isNew = (now: Line): boolean => !before.some((each) => lets(each, now));
      const leaked = listed.filter((each) => isNew(each) && left.includes(lineOf(each)));
      expect(grew ? [] : leaked).toEqual([]);
    }),
    { numRuns: 1000 },
  );
});

describe("the list", () => {
  const read = findingOf({ rule: "read", from: "a.ts", to: "books" });
  const order = findingOf({ rule: "order", from: "a.ts", to: "b.ts" });
  const base = (listed: Exceptions): BaseList => ({ exceptions: listed, renames: new Map() });

  test("a line under another rule for the same two files is the same exception", () => {
    const front = findingOf({ rule: "front", from: "a.ts", to: "b.ts" });
    const list = shrunk(listOf([order]), [front], base(listOf([order])));
    expect(list.lines).toEqual(["front a.ts -> b.ts"]);
    expect(compared(list, [front], base(listOf([order])))).toEqual({ refused: [], problems: [] });
  });

  test("a write that became a read is the same exception, and a read that became a write is none", () => {
    const write = findingOf({ rule: "write", from: "a.ts", to: "books" });
    const list = shrunk(listOf([write]), [read], base(listOf([write])));
    expect(list.lines).toEqual(["read a.ts -> books"]);
    expect(compared(list, [read], base(listOf([write])))).toEqual({ refused: [], problems: [] });
    expect(shrunk(listOf([read]), [write], base(listOf([read]))).lines).toEqual([]);
    expect(accepts(listOf([write]), [write], base(listOf([read])))).toBe(false);
  });

  test("two files that swap names keep their lines, though each new name is an old one", () => {
    const write = findingOf({ rule: "write", from: "b.ts", to: "books" });
    const swapped: BaseList = {
      exceptions: listOf([read, write]),
      renames: new Map([
        ["a.ts", "b.ts"],
        ["b.ts", "a.ts"],
      ]),
    };
    const now = [
      { ...read, from: "b.ts" },
      { ...write, from: "a.ts" },
    ];
    const list = shrunk(listOf([read, write]), now, swapped);
    expect(list.lines).toEqual(["read b.ts -> books", "write a.ts -> books"]);
    expect(shrunk(list, now, swapped)).toEqual(list);
  });

  test("one line does not cover a second finding between the same two files", () => {
    const front = findingOf({ rule: "front", from: "a.ts", to: "b.ts" });
    const { refused } = compared(listOf([order]), [order, front], base(listOf([order])));
    expect(refused).toEqual([front]);
    expect(accepts(listOf([order, front]), [order, front], base(listOf([order])))).toBe(false);
  });

  test("a first list holds every finding but those a cut subject may never have", () => {
    const layer = findingOf({ rule: "layer", from: "a.ts", to: "c.ts" });
    const first = recorded([read, order, layer], []);
    expect(first.lines).toEqual(["order a.ts -> b.ts", "read a.ts -> books"]);
    const nothing: BaseList = { exceptions: undefined, renames: new Map() };
    expect(compared(first, [read, order, layer], nothing)).toEqual({
      refused: [layer],
      problems: [],
    });
  });

  test("a sentence the base already has lets nothing in", () => {
    const had = listOf([], ["the desk was cut from the books"]);
    expect(accepts({ ...had, lines: [lineOf(read)] }, [read], base(had))).toBe(false);
    expect(
      accepts(
        { lines: [lineOf(read)], redrawn: [...had.redrawn, "and the shelves"] },
        [read],
        base(had),
      ),
    ).toBe(true);
    const reworded = { lines: [lineOf(read)], redrawn: ["The desk was cut from the books."] };
    expect(accepts(reworded, [read], base(had))).toBe(false);
  });

  test("a sentence that stands twice is an error of the list, and to reword one of the two lets nothing in", () => {
    const twice = listOf([], ["the desk was cut", "the desk was cut"]);
    expect(compared(twice, [], base(twice)).problems).toEqual([
      "`the desk was cut` stands twice in `redrawn`: take one out",
    ]);
    const reworded = { lines: [lineOf(read)], redrawn: ["the desk was cut", "The desk was cut."] };
    expect(accepts(reworded, [read], base(twice))).toBe(false);
    const grown = { ...reworded, redrawn: [...reworded.redrawn, "and the shelves"] };
    expect(accepts(grown, [read], base(twice))).toBe(true);
  });

  test.each([
    ["out of order", ["read a.ts -> books", "order a.ts -> b.ts"]],
    ["twice", ["order a.ts -> b.ts", "order a.ts -> b.ts", "read a.ts -> books"]],
    ["that names no rule", ["odd a.ts -> b.ts", "order a.ts -> b.ts", "read a.ts -> books"]],
    ["that is none", ["", "order a.ts -> b.ts", "read a.ts -> books"]],
  ])("refuses a line %s, and `--shrink` puts it right", (_, written) => {
    const right = listOf([order, read]);
    const wrong: Exceptions = { lines: written, redrawn: [] };
    expect(compared(wrong, [order, read], base(right)).problems).toHaveLength(1);
    expect(shrunk(wrong, [order, read], base(right))).toEqual(right);
  });

  test("a text that spans lines and holds an arrow is followed whole", () => {
    const unread = findingOf({ rule: "unread", from: "a.ts", to: "run((x) =>\n  y -> z)" });
    const list = recorded([unread], []);
    const names: BaseList = { exceptions: list, renames: new Map([["a.ts", "b.ts"]]) };
    const now = { ...unread, from: "b.ts" };
    expect(shrunk(list, [now], names).lines).toEqual([lineOf(now)]);
  });

  test("no list is an empty one", () => {
    expect(compared(NONE, [read], base(listOf([read]))).refused).toEqual([read]);
  });
});
