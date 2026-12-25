import { describe, expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  array,
  boolean,
  constantFrom,
  dictionary,
  letrec,
  nat,
  oneof,
  property,
  record as fields,
} from "fast-check";

import { plainly, record } from "../.github/actions/_lib/gate.ts";
import { must } from "../narrowing.ts";
import { check } from "../property.ts";
import { scratch, SPAWNED_CASE_MS } from "./tree.ts";

/**
 * `toMatchObject` as this suite's own preload leaves it, and beside it, in a
 * process of their own, Bun's matcher with and without the one line a
 * consuming repo writes.
 */

const DAY = new Date("2026-01-01T09:00:00Z");
const NEXT = new Date("2026-01-02T09:00:00Z");

class Parcel {
  readonly at: Date;
  constructor(at: Date) {
    this.at = at;
  }
}

class Daily extends Parcel {
  static readonly at = DAY;
}

/** A value that holds itself, so a walk without an end is a stack overflow here. */
function cyclic(at: Date) {
  const value: { at: Date; self?: unknown } = { at };
  value.self = { back: value };
  return value;
}

/** A function that carries a field, as a handler or a class with a static one does. */
const carrying = (at: Date) => Object.assign(() => at, { at });

interface Shared {
  readonly at?: Date;
  readonly left?: Shared;
  readonly right?: Shared;
}

/**
 * Forty objects, each holding the next one twice, so a trillion routes lead to
 * the last. Reading a field past `most` times throws, since a walk that takes
 * every route would not end.
 */
function shared(at: Date, most: number): Shared {
  let reads = 0;
  let value: Shared = { at };
  for (let depth = 0; depth < 40; depth += 1) {
    const next = value;
    value = {
      get left() {
        reads += 1;
        if (reads > most) throw new Error(`read ${reads} times`);
        return next;
      },
      right: next,
    };
  }
  return value;
}

const ONE = { n: 1 };
const ITEM = [1];
const IS_TEXT: unknown = expect.any(String);
const TWO = { n: 2 };
const WANT = { n: 1 };
const LATE = new Error("late");
const lateWith = (detail: { readonly n: number }) => Object.assign(new Error("late"), { detail });
const FILE = new File(["a"], "a");
const FOUND = /a/u.exec("a");
const BYTES = new Uint8Array([1, 2, 3]);
const NONE = new Uint8Array();

/* Each pair is one Bun's own `toMatchObject` calls a match. The last column is
   where the failure says they differ. */
const DIFFERENT = [
  ["dates", { at: DAY }, { at: NEXT }, "At at:"],
  ["dates, compared whole", DAY, NEXT, "Expected: 2026-01-02T09:00:00.000Z"],
  ["dates in a list", { lines: [1, { at: DAY }] }, { lines: [1, { at: NEXT }] }, "At lines[1].at:"],
  ["dates in a nested object", { a: { b: { at: DAY } } }, { a: { b: { at: NEXT } } }, "At a.b.at:"],
  ["dates in a class's object", new Parcel(DAY), new Parcel(NEXT), "At at:"],
  ["dates under a symbol", { [Symbol.for("at")]: DAY }, { [Symbol.for("at")]: NEXT }, "(at)]"],
  ["dates a function carries", { f: carrying(DAY) }, { f: { at: NEXT } }, "At f.at:"],
  ["dates two functions carry", { f: carrying(DAY) }, { f: carrying(NEXT) }, "At f.at:"],
  ["dates a class holds", { of: Daily }, { of: { at: NEXT } }, "At of.at:"],
  ["kinds, an uncalled getter and a date", { at: () => DAY }, { at: DAY }, "At at:"],
  ["dates beside a cycle", { a: 1, b: cyclic(DAY) }, { a: 1, b: cyclic(NEXT) }, "At b.at:"],
  ["dates, the second beside an equal", { a: NEXT, b: DAY }, { a: NEXT, b: NEXT }, "At b:"],
  ["dates, one received twice", { a: DAY, b: DAY }, { a: DAY, b: NEXT }, "At b:"],
  ["errors", { cause: new Error("a") }, { cause: new Error("b") }, "Expected: [Error: b]"],
  ["maps", { units: new Map([["A", 1]]) }, { units: new Map([["A", 2]]) }, "units"],
  ["maps of dates", { seen: new Map([["A", DAY]]) }, { seen: new Map([["A", NEXT]]) }, "seen"],
  ["sets", { skus: new Set(["A"]) }, { skus: new Set(["B"]) }, "skus"],
  ["sets of dates", { days: new Set([DAY]) }, { days: new Set([NEXT]) }, "days"],
  ["kinds, an object and a date", { at: {} }, { at: DAY }, "At at:"],
  ["lengths of a byte array", { label: BYTES }, { label: BYTES.slice(0, 2) }, "At label:"],
  ["byte arrays, one empty", { label: BYTES }, { label: new Uint8Array() }, "At label:"],
  ["buffers of text", { label: Buffer.from("abc") }, { label: Buffer.from("ab") }, "At label:"],
  ["kinds, a list and a byte array", { label: [1, 2, 3] }, { label: BYTES }, "At label:"],
  ["byte arrays, one received twice", { a: BYTES, b: BYTES }, { a: BYTES, b: NONE }, "At b:"],
  ["kinds of byte array", { of: new Uint8Array([1]) }, { of: new Uint16Array([1]) }, "At of:"],
  ["`ArrayBuffer`s", { of: BYTES.buffer }, { of: new Uint8Array([1, 2, 4]).buffer }, "At of:"],
  [
    "`SharedArrayBuffer`s",
    { of: new SharedArrayBuffer(2) },
    { of: new SharedArrayBuffer(1) },
    "of:",
  ],
  [
    "views of a buffer",
    { of: new DataView(BYTES.buffer) },
    { of: new DataView(BYTES.buffer, 1) },
    "At of:",
  ],
  ["regular expressions", { by: /a/u }, { by: /b/u }, "At by:"],
  ["flags of a regular expression", { by: /a/u }, { by: /a/iu }, "At by:"],
  ["objects, one received twice", { a: ONE, b: ONE }, { a: { n: 1 }, b: { n: 2 } }, "At b.n:"],
  ["objects, one expected twice", { a: { n: 1 }, b: { n: 2 } }, { a: ONE, b: ONE }, "At b.n:"],
  [
    "objects of a list",
    [{ a: { n: 1 } }, { a: { n: 2 } }],
    [{ a: ONE }, { a: ONE }],
    "At [1].a.n:",
  ],
  ["lists, one expected twice", { a: [1], b: [2] }, { a: ITEM, b: ITEM }, "At b[0]:"],
  ["lengths of a list expected twice", { a: [1], b: [1, 2] }, { a: ITEM, b: ITEM }, "At b:"],
  ["fields of an object received twice", { a: ONE, b: ONE }, { a: ONE, b: { m: 1 } }, "At b.m:"],
  [
    "kinds under an object received twice",
    { a: ONE, b: ONE },
    { a: ONE, b: { n: ONE } },
    "At b.n:",
  ],
  ["texts by a matcher", { a: ONE, b: ONE }, { a: { n: 1 }, b: { n: IS_TEXT } }, "At b.n:"],
  [
    "files, one received twice",
    { a: FILE, b: FILE },
    { a: FILE, b: new File(["b"], "b") },
    "At b:",
  ],
  [
    "files, one expected twice",
    { a: FILE, b: new File(["b"], "b") },
    { a: FILE, b: FILE },
    "At b:",
  ],
  ["objects after a place passed over", [ONE, ONE, TWO], [{ n: 1 }, WANT, WANT], "At [2].n:"],
  [
    "errors met before",
    { a: LATE, b: LATE },
    { a: new Error("late"), b: { message: "x" } },
    "At b.message:",
  ],
  [
    "fields of an error met before",
    { a: lateWith(ONE), b: ONE },
    { a: lateWith({ n: 1 }), b: { n: 2 } },
    "At b.n:",
  ],
  [
    "fields met by inheritance",
    { a: { p: ONE }, b: ONE },
    { a: Object.create({ p: { n: 1 } }) as unknown, b: { n: 2 } },
    "At b.n:",
  ],
  [
    "inherited fields",
    { a: ONE, b: ONE },
    { a: ONE, b: Object.create({ n: 2 }) as unknown },
    "At b.n:",
  ],
  [
    "lists, one with a hole",
    { a: ITEM, b: ITEM },
    { a: ITEM, b: Object.assign([], { length: 1 }) },
    "At b:",
  ],
  ["lists, one with a field", { a: FOUND, b: FOUND }, { a: FOUND, b: ["a"] }, "At b:"],
] as const;

type Tree = number | readonly Tree[] | { readonly [key: string]: Tree };

const isList = (value: Tree): value is readonly Tree[] => Array.isArray(value);

const { tree } = letrec<{ tree: Tree }>((tie) => ({
  tree: oneof(
    { maxDepth: 4 },
    nat(1),
    array(tie("tree"), { maxLength: 3 }),
    dictionary(constantFrom("a", "b", "c"), tie("tree"), { noNullPrototype: true }),
  ),
}));

/** `value` built anew, its number at `wrong` counted from the left made another. */
function copyOf(value: Tree, wrong = -1): Tree {
  let met = 0;
  const copy = (part: Tree): Tree => {
    if (typeof part === "number") return met++ === wrong ? part + 2 : part;
    if (isList(part)) return part.map(copy);
    return Object.fromEntries(Object.entries(part).map(([key, held]) => [key, copy(held)]));
  };
  return copy(value);
}

/** `value` with one object standing at every place that holds the same. */
function sharing(value: Tree): Tree {
  const known = new Map<string, Tree>();
  const share = (part: Tree): Tree => {
    if (typeof part === "number") return part;
    const text = JSON.stringify(part);
    const held =
      known.get(text) ??
      (isList(part)
        ? part.map(share)
        : Object.fromEntries(Object.entries(part).map(([key, inner]) => [key, share(inner)])));
    known.set(text, held);
    return held;
  };
  return share(value);
}

const numbersIn = (value: Tree): number =>
  typeof value === "number"
    ? 1
    : Object.values(value).reduce<number>((n, v) => n + numbersIn(v), 0);

describe("toMatchObject under the preload", () => {
  test.each(DIFFERENT)("tells apart two %s", (_what, received, expected, where) => {
    expect(() => {
      expect(received).toMatchObject(expected);
    }).toThrow(where);
    expect(received).not.toMatchObject(expected);
  });

  // The number changed is the oracle. Kills a walk that passes over a place
  // because its object, on either side, stood at a place before it.
  test("one wrong number is found wherever it stands and whatever is shared", () => {
    const whole = fields({ held: tree, by: nat(), one: boolean(), other: boolean() });
    check(
      property(whole, ({ held, by, one, other }) => {
        const said: Tree = { x: held, y: [held, 0] };
        const expected = { all: one ? sharing(said) : copyOf(said) };
        const as = (value: Tree) => ({ all: other ? sharing(value) : value });
        expect(as(copyOf(said))).toMatchObject(expected);
        expect(as(copyOf(said, by % numbersIn(said)))).not.toMatchObject(expected);
      }),
    );
  });

  // Kills a repair that compares by identity.
  test("matches equal values that are not the same object", () => {
    const held = (at: Date) => ({
      at: new Date(at),
      cause: new Error("late", { cause: new Date(at) }),
      lines: [{ at: new Date(at) }],
      seen: new Map([["A", new Date(at)]]),
      days: new Set([new Date(at)]),
      parcel: new Parcel(new Date(at)),
      loop: cyclic(new Date(at)),
      handler: carrying(new Date(at)),
      label: new Uint8Array([1, 2]),
      stored: new Uint8Array([1, 2]).buffer,
      by: /a/gu,
    });
    expect({ ...held(DAY), units: 3 }).toMatchObject(held(DAY));
    expect({ of: Daily, f: carrying(DAY) }).toMatchObject({ of: { at: DAY }, f: { at: DAY } });
  });

  // `toEqual` refuses the first two. Kills a repair that hands it bytes or an expression.
  test("matches bytes and expressions that hold the same", () => {
    expect({ by: new RegExp("^/a") }).toMatchObject({ by: /^\/a/ });
    expect({ of: new Float64Array([Number.NaN]) }).toMatchObject({ of: new Float64Array([NaN]) });
    expect({ label: Buffer.from("a") }).toMatchObject({ label: new Uint8Array([97]) });
    expect({ label: BYTES.subarray(1) }).toMatchObject({ label: new Uint8Array([2, 3]) });
    const sent = new ArrayBuffer(1);
    const view = new DataView(sent);
    structuredClone(sent, { transfer: [sent] });
    expect({ sent, view }).toMatchObject({ sent, view });
  });

  // Listing the keys of 3 MB takes ten seconds. `.not` leaves Bun's own out, which does it too.
  test("expected bytes are read and their keys are not listed", () => {
    let walked = 0;
    const content = Object.defineProperty(new Uint8Array([1]), "field", {
      enumerable: true,
      get: () => (walked += 1),
    });
    expect({ content, at: DAY }).not.toMatchObject({ content, at: NEXT });
    expect(walked).toBe(0);
  });

  // Kills a walk that remembers only the values around the one it is at.
  test("compares a shared object once, however many routes lead to it", () => {
    expect(shared(DAY, 200)).toMatchObject(shared(new Date(DAY), 200));
    expect(() => {
      expect(shared(DAY, 200)).toMatchObject(shared(NEXT, 200));
    }).toThrow("left.at:");
  });

  // The counts the page gives for `expect.assertions(n)`, which a case holds a
  // call to by failing on any other number.
  test("a call counts as two", () => {
    expect.assertions(2);
    expect({ units: 3 }).toMatchObject({ units: 3 });
  });

  test("and one more for each date, error, map and set it compares", () => {
    expect.assertions(2 + 4);
    const held = () => ({ at: [new Date(DAY)], e: new Error("a"), m: new Map(), s: new Set() });
    expect(held()).toMatchObject(held());
  });

  test("a `.not` that a difference settles counts one less", () => {
    expect.assertions(1 + 1);
    expect({ at: DAY }).not.toMatchObject({ at: NEXT });
  });

  // Kills a walk that compares a matcher as it does a value, and, by the last
  // case, one that runs after Bun's own has written the matcher into what it
  // was handed, where `sent` and `seen` are one object.
  test("a matcher stands where a date does", () => {
    const aDate: unknown = expect.any(Date);
    const withDay: unknown = expect.objectContaining({ at: new Date(DAY) });
    const withNext: unknown = expect.objectContaining({ at: NEXT });
    const parcel = { at: DAY, units: 3 };
    expect({ at: DAY }).toMatchObject({ at: aDate });
    expect({ at: 1 }).not.toMatchObject({ at: aDate });
    expect({ parcel }).toMatchObject({ parcel: withDay });
    expect({ parcel }).not.toMatchObject({ parcel: withNext });
    expect({ seen: new Map([["A", DAY]]) }).toMatchObject({ seen: new Map([["A", aDate]]) });
    expect({ sent: parcel, seen: parcel }).toMatchObject({
      sent: { at: aDate },
      seen: { at: new Date(DAY) },
    });
  });

  // Bun 1.4.4 writes the matcher into `body` (oven-sh/bun#3521), and takes it
  // for a match there. Kills a walk that holds it against the text.
  test("a value stands a second call after a matcher", () => {
    const body = { id: "a1", line: { sku: "x" } };
    expect([body, body]).toMatchObject([{ id: IS_TEXT }, { line: { sku: IS_TEXT } }]);
    expect(body).toMatchObject({ id: "a1", line: { sku: "x" } });
    expect([body, body]).toMatchObject([{ id: "a1" }, { id: "a1", line: { sku: "x" } }]);
  });

  // Kills a walk that lists the keys of whatever it meets: 3 MB took 8 seconds.
  test("a large value under a matcher costs nothing", () => {
    const content = Buffer.alloc(3_000_000);
    const started = performance.now();
    expect({ content }).toMatchObject({ content: expect.any(Buffer) as unknown });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  // Kills a walk that asks a stand-in for more than the expected fields.
  test("a stand-in that refuses every other question still matches", () => {
    const strict = new Proxy(
      { n: 1 },
      {
        get: (of, key) => {
          if (key !== "n") throw new Error(`unexpected ${String(key)}`);
          return of.n;
        },
        ownKeys: () => {
          throw new Error("unexpected keys");
        },
      },
    );
    expect({ api: strict }).toMatchObject({ api: { n: 1 } });
  });

  // Kills a walk that hands Bun's own an inherited matcher, which it writes into the value.
  test("the received value stays as it was at a place passed over", () => {
    const line = { n: 1 };
    const inherits = Object.create({ n: expect.any(Number) as unknown }) as unknown;
    expect([line, line]).toMatchObject([{}, inherits]);
    expect(typeof line.n).toBe("number");
  });

  // `g` keeps in the matcher where it found the text. Kills a walk that asks a matcher Bun's own asks too.
  test("a matcher is asked once", () => {
    const hasO = () => expect.stringMatching(/o/gu) as unknown;
    const once = { n: "o" };
    expect({ a: "o" }).toMatchObject({ a: hasO() });
    expect({ a: once, b: { c: once } }).toMatchObject({ a: { n: "o" }, b: { c: { n: hasO() } } });
    const user = () => {
      const same = { id: "o" };
      return { user: same, owner: same };
    };
    const owned: unknown = expect.objectContaining({ id: hasO() });
    expect(user()).toMatchObject({ user: expect.any(Object) as unknown, owner: { id: hasO() } });
    expect(user()).toMatchObject({ user: { id: "o" }, owner: owned });
    const wanted = { id: hasO() };
    expect(user()).toMatchObject({ user: wanted, owner: wanted });
    const parent: { id: string; kids: unknown[] } = { id: "o", kids: [] };
    parent.kids.push({ parent });
    expect(parent).toMatchObject({ kids: [{ parent: { id: hasO() } }] });
  });

  // Kills a repair blind to `.not`, whose match under `.not` passes.
  test("`.not` fails on a match, in Bun's own words", () => {
    expect(() => {
      expect({ at: DAY }).not.toMatchObject({ at: new Date(DAY) });
    }).toThrow("Expected: not {");
    expect(() => {
      expect({ f: carrying(DAY) }).not.toMatchObject({ f: { at: new Date(DAY) } });
    }).toThrow("Expected: not {");
  });

  test("`.resolves` and `.rejects` read the settled value", async () => {
    const late = () => Promise.reject(Object.assign(new Error("late"), { at: DAY }));
    await expect(Promise.resolve({ at: DAY })).resolves.toMatchObject({ at: new Date(DAY) });
    await expect(Promise.resolve({ at: DAY })).resolves.not.toMatchObject({ at: NEXT });
    await expect(late()).rejects.toMatchObject({ message: "late", at: new Date(DAY) });
    await expect(late()).rejects.not.toMatchObject({ at: NEXT });
  });
});

/** What a suite of a consuming repo prints: per case, `match` or what the failure said. */
const SUITE = `
import { expect, test } from "bun:test";

const failed = (code) => Object.assign(new Error("a"), { code });
const plain = { a: 1, list: [1, { b: "x" }], at: new Date(1) };
const cases = {
  "two dates": () => expect({ at: new Date(1) }).toMatchObject({ at: new Date(2) }),
  "one object at two places": () => {
    const one = { n: 1 };
    expect([one, one]).toMatchObject([{ n: 1 }, { n: 2 }]);
  },
  "a subset": () => expect(plain).toMatchObject({ list: [1, { b: "x" }] }),
  "a different field": () => expect(plain).toMatchObject({ a: 2, at: new Date(1) }),
  "a longer list": () => expect(plain).toMatchObject({ list: [1] }),
  "a missing field": () => expect(plain).toMatchObject({ c: undefined }),
  "a missing date": () => expect({}).toMatchObject({ at: new Date(1) }),
  "text for a date": () => expect({ at: "x" }).toMatchObject({ at: new Date(1) }),
  "null for a map": () => expect({ at: null }).toMatchObject({ at: new Map() }),
  "a date for an object": () => expect(plain).toMatchObject({ at: {} }),
  "a matcher refused": () => expect(plain).toMatchObject({ a: expect.any(String) }),
  "a match under not": () => expect(plain).not.toMatchObject({ a: 1 }),
  "a difference under not": () => expect(plain).not.toMatchObject({ a: 2 }),
  "a number": () => expect(1).toMatchObject({}),
  "a number under not": () => expect(1).not.toMatchObject({}),
  "null for bytes under not": () => expect(null).not.toMatchObject(new Uint8Array([1])),
  "text for a pattern under not": () => expect("x").not.toMatchObject(/x/),
  "null under not": () => expect(null).not.toMatchObject({ at: new Date(1) }),
  "null for a pattern under not": () => expect({}).not.toMatchObject(null),
  "an error's other field": () => expect({ e: failed(1) }).toMatchObject({ e: failed(2) }),
  "a number for a pattern": () => expect({}).toMatchObject(1),
  "a number for a pattern under not": () => expect({}).not.toMatchObject(1),
  "an inherited field": () => expect({ a: Object.create({ n: 1 }) }).toMatchObject({ a: { n: 1 } }),
  "a hidden field": () =>
    expect({ a: Object.defineProperty({}, "n", { value: 1 }) }).toMatchObject({ a: { n: 1 } }),
  "a list for an object": () => expect({ a: [1, 2] }).toMatchObject({ a: { 0: 1, length: 2 } }),
  "an object for a list": () => expect({ a: { 0: 1, length: 1 } }).toMatchObject({ a: [1] }),
  "bytes for a list": () => expect({ a: new Uint8Array([1]) }).toMatchObject({ a: [1] }),
  "more bytes": () => expect({ a: Buffer.from([1, 2]) }).toMatchObject({ a: new Uint8Array([1]) }),
  "a function for an object": () => expect({ a: () => 1 }).toMatchObject({ a: {} }),
  "an object for a function": () => expect({ a: {} }).toMatchObject({ a: () => 1 }),
  "an object for a pattern of text": () => expect({ a: {} }).toMatchObject({ a: /x/ }),
  "a class for its plain fields": () => expect({ a: { n: 1 } }).toMatchObject({ a: new (class { n = 1; })() }),
  "not a number": () => expect({ a: NaN }).toMatchObject({ a: NaN }),
  "minus zero": () => expect({ a: 0 }).toMatchObject({ a: -0 }),
  "a hole in a list": () => expect({ a: [undefined] }).toMatchObject({ a: [,] }),
  "text of a list's length": () => expect({ a: "x" }).toMatchObject({ a: ["x"] }),
  "matchers": () =>
    expect({ a: 1, b: "x", c: [1, 2], d: { n: 1, m: 2 }, e: 0.1 + 0.2 }).toMatchObject({
      a: expect.anything(),
      b: expect.stringMatching(/x/),
      c: expect.arrayContaining([2]),
      d: expect.not.objectContaining({ n: 2 }),
      e: expect.closeTo(0.3),
    }),
  "an address": () => expect({ a: new URL("https://a.test") }).toMatchObject({ a: new URL("https://a.test") }),
};

test("cases", () => {
  const said = {};
  for (const [name, run] of Object.entries(cases)) {
    try {
      run();
      said[name] = "match";
    } catch (error) {
      said[name] = error.message;
    }
  }
  console.log("said=" + JSON.stringify(said));
});
`;

/** The cases Bun's own gets wrong, each with where the repaired one says they differ. */
const MISSED = [
  ["two dates", "At at:"],
  ["one object at two places", "At [1].n:"],
  ["more bytes", "At a:"],
  ["an object for a pattern of text", "At a:"],
] as const;

/** The cases as a consuming repo's own `bun test` answers them, under the bunfig given. */
async function consumerSays(bunfig: string): Promise<Map<string, string>> {
  await using repo = await scratch();
  const scope = join(repo.root, "node_modules", "@gokayo43");
  await mkdir(scope, { recursive: true });
  await symlink(dirname(import.meta.dir), join(scope, "dev-config"));
  await Bun.write(join(repo.root, "package.json"), "{}");
  await Bun.write(join(repo.root, "bunfig.toml"), bunfig);
  await Bun.write(join(repo.root, "consumer.test.ts"), SUITE);
  const proc = Bun.spawn([process.execPath, "test"], {
    cwd: repo.root,
    env: plainly(process.env),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(status, `${out}${err}`).toBe(0);
  const said = Object.entries(record(JSON.parse(must(/^said=(.*)$/mu.exec(out)?.[1]))));
  return new Map(said.map(([name, answer]) => [name, String(answer)]));
}

const BUNS_OWN = "[test]\n";
const REPAIRED = '[test]\npreload = ["./node_modules/@gokayo43/dev-config/to-match-object.ts"]\n';

describe("a consuming repo's suite", () => {
  // Bun's defects, held here so that their repair is noticed. RED MEANS BUN HAS
  // REPAIRED ONE: the dates of oven-sh/bun#44405, the object at two places, the
  // byte array that matches a longer one, or the regular expression that matches
  // any object. Its row goes, and what
  // to-match-object.ts does for it alone. With the last of them these go
  // together, in one change:
  // - to-match-object.ts, its `exports` and `files` entries in package.json, its
  //   line in bunfig.toml, its page, and this file;
  // - the repo contract's test-preload.ts, its wiring in repo-contract.ts, its
  //   words in action.yml, its suite, and PRELOAD in repo-contract-fixture.ts;
  // - what docs/gates/repo-contract.md, CONTEXT.md and README.md say of either,
  //   README's exception for a specifier with an extension included.
  // Each consumer takes the line out of every bunfig.toml in the change that
  // moves its pin: `bun test` does not start on a preload that is gone.
  test.each(MISSED)(
    "Bun's own toMatchObject passes %s; red means Bun repaired it",
    async (missed) => {
      expect((await consumerSays(BUNS_OWN)).get(missed)).toBe("match");
    },
    SPAWNED_CASE_MS,
  );

  // Bun's own is the oracle for every case but the repaired ones, and the line
  // the page asks for is the only thing between the two runs. Each answer ends
  // in Bun's own rather than being it, because bun 1.4.4 puts a line of its own
  // above what a replaced matcher says. Kills a repair that takes Bun's refusal
  // of a number for a difference, which `.not` passes.
  test(
    "the one line in bunfig.toml changes those answers and no other",
    async () => {
      const [own, repaired] = await Promise.all([consumerSays(BUNS_OWN), consumerSays(REPAIRED)]);
      for (const [missed, where] of MISSED) {
        expect(repaired.get(missed)).toContain(where);
        own.delete(missed);
      }
      expect(own.size).toBe(34);
      for (const [name, said] of own) expect(repaired.get(name), name).toEndWith(said);
    },
    SPAWNED_CASE_MS,
  );
});
