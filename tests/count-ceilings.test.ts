/**
 * The ceiling rule the count budget's write and check share: its invariants as
 * properties over generated entries and measures, and as a table what a run
 * answers for each way a test can differ from its entry. That a page's counts
 * and the file on disk reach the rule is `count-budget.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  array,
  constantFrom,
  integer,
  nat,
  oneof,
  option,
  property,
  record as shaped,
  string,
  tuple,
  uniqueArray,
} from "fast-check";

import {
  always,
  type Ceiling,
  ceilingOf,
  type Ceilings,
  type Count,
  COUNTS,
  type Counts,
  described,
  type Entry,
  entryAt,
  entryIn,
  entryJson,
  isRaised,
  lowered,
  type Measured,
  modeIn,
  type Sealed,
  verdict,
  withEntry,
} from "../count-ceilings.ts";
import { check } from "../property.ts";

const BROWSER = "chromium 151.0.7922.34";

/** Phase names, the ones every object already has among them. */
const phaseName = oneof(
  constantFrom("load", "sort", "constructor", "__proto__", "toString", "ärlig"),
  string({ minLength: 1, maxLength: 6 }),
);

const counts = shaped(
  {
    reactCommits: option(nat(40), { nil: undefined }),
    mutationRecords: nat(400),
    requests: nat(40),
    bodyBytes: nat(5_000),
    scriptBytes: nat(5_000),
  },
  { noNullPrototype: true },
).map((each): Counts => {
  const { reactCommits, ...rest } = each;
  return reactCommits === undefined ? rest : { reactCommits, ...rest };
});

const measuredOf = uniqueArray(tuple(phaseName, counts), {
  minLength: 1,
  maxLength: 4,
  selector: ([phase]) => phase,
}).map((phases): Measured => new Map(phases));

/** A phase's ceilings or counts that are there, in the order `COUNTS` lists them. */
function heldIn<Value>(phase: { readonly [count in Count]?: Value }): [Count, Value][] {
  return COUNTS.flatMap((count): [Count, Value][] => {
    const value = phase[count];
    return value === undefined ? [] : [[count, value]];
  });
}

/** A phase's counts with React commits counted where they were not, and not where they were. */
function reactToggled({ reactCommits, ...rest }: Counts): Counts {
  return reactCommits === undefined ? { reactCommits: 0, ...rest } : rest;
}

/** A phase's ceilings with each one mapped by `by`. */
function mapped(ceilings: Ceilings, by: (count: Count, ceiling: Ceiling) => Ceiling): Ceilings {
  const next = always((count) => by(count, ceilings[count]));
  const react = ceilings.reactCommits;
  return react === undefined ? next : { ...next, reactCommits: by("reactCommits", react) };
}

/** Replaces some of an entry's plain ceilings with raises above them, as a person writes one. */
function raised(entry: Entry, raises: readonly number[]): Entry {
  let index = 0;
  const phases = new Map(
    [...entry.phases].map(([phase, held]) => [
      phase,
      mapped(held, (_, ceiling) => {
        const by = raises[index++ % Math.max(raises.length, 1)] ?? 0;
        if (by === 0 || isRaised(ceiling)) return ceiling;
        return { ceiling: ceiling + by, was: ceiling, reason: "the page now shows more" };
      }),
    ]),
  );
  return { ...entry, phases };
}

/** The measure that meets every ceiling of an entry exactly. */
function meeting(entry: Entry): Measured {
  return new Map(
    [...entry.phases].map(([phase, held]): [string, Counts] => {
      const met = always((count) => ceilingOf(held[count]));
      const react = held.reactCommits;
      return [phase, react === undefined ? met : { ...met, reactCommits: ceilingOf(react) }];
    }),
  );
}

const KEY = "a test";

/** An entry as the file the command writes holds it, read back and judged against its seal. */
function reading(entry: Entry): ReturnType<typeof entryIn> {
  const file: unknown = JSON.parse(JSON.stringify(withEntry({}, KEY, entry)));
  if (typeof file !== "object" || file === null) throw new Error("the file is not an object");
  return entryIn(Object.fromEntries(Object.entries(file)), KEY, KEY);
}

/** An entry's reading, which the property's construction requires to be sealed. */
function sealed(entry: Entry): Sealed {
  const read = reading(entry);
  if (read?.kind !== "sealed")
    throw new Error(`an entry the construction made reads as ${read?.kind}`);
  return read;
}

/**
 * An entry the command could have left, then raised by hand: from a first
 * measure, with the counts `raises` picks raised and, if `kept`, those raises
 * kept by a run that met them.
 */
function entryFrom(first: Measured, raises: readonly number[], kept: boolean): Entry {
  const written = raised(lowered(undefined, first, BROWSER).entry, raises);
  return kept ? lowered(sealed(written), meeting(written), BROWSER).entry : written;
}

const raisesOf = array(integer({ min: 0, max: 3 }), { maxLength: 8 });

const entryOf = tuple(measuredOf, raisesOf, constantFrom(false, true)).map(
  ([first, raises, kept]) => entryFrom(first, raises, kept),
);

/** An entry like `entryOf`'s whose first ceiling is a plain number, since the raise at index 0 is none. */
const plainFirstOf = tuple(measuredOf, raisesOf, constantFrom(false, true)).map(
  ([first, raises, kept]) => entryFrom(first, [0, ...raises], kept),
);

/**
 * A measure that shares phases with an entry and moves their counts either way:
 * as they are, with fresh phases beside them, without the first of them, or
 * with React commits counted where they were not and not where they were.
 */
const nextMeasure = (entry: Entry) =>
  tuple(
    measuredOf,
    array(integer({ min: -3, max: 3 }), { maxLength: 30 }),
    constantFrom("shifted", "beside fresh", "one dropped", "react toggled"),
  ).map(([fresh, shifts, shape]): Measured => {
    let index = 0;
    const shifted = [...entry.phases].map(([phase, held]): [string, Counts] => {
      const shift = (ceiling: Ceiling): number =>
        Math.max(0, ceilingOf(ceiling) + (shifts[index++] ?? 0));
      const react = held.reactCommits;
      const moved = always((count) => shift(held[count]));
      return [phase, react === undefined ? moved : { reactCommits: shift(react), ...moved }];
    });
    if (shape === "shifted") return new Map(shifted);
    if (shape === "beside fresh") return new Map([...shifted, ...fresh]);
    if (shape === "one dropped") return new Map([...shifted.slice(1), ...fresh]);
    return new Map(shifted.map(([phase, held]) => [phase, reactToggled(held)]));
  });

const entryAndMeasure = entryOf.chain((entry) => tuple(constantFrom(entry), nextMeasure(entry)));

/**
 * A measure one change away from meeting every ceiling of an entry: one count
 * moved to any other whole number up to three above its ceiling, React commits
 * toggled in one phase, one phase dropped where another stays, or one phase
 * added. The added phase is named by every name joined and one character more,
 * so it is longer than each of them and none of them. A check that misses a
 * change only beside another is outside this search; `entryAndMeasure`, which
 * moves many counts at once, is what the case listing every change searches.
 */
const offCeilings = (entry: Entry) => {
  const met = meeting(entry);
  const replaced = (phase: string, moved: Counts): Measured =>
    new Map([...met].map(([each, held]) => [each, each === phase ? moved : held]));
  const phases = constantFrom(...met);
  const moved = phases.chain(([phase, held]) =>
    constantFrom(...heldIn(held)).chain(([count, value]) =>
      integer({ min: 0, max: value + 2 }).map((other) =>
        replaced(phase, { ...held, [count]: other >= value ? other + 1 : other }),
      ),
    ),
  );
  const toggled = phases.map(([phase, held]) => replaced(phase, reactToggled(held)));
  const fresh = `${[...met.keys()].join("")}+`;
  const added = counts.map((held): Measured => new Map([...met, [fresh, held]]));
  const dropped = phases.map(
    ([phase]): Measured => new Map([...met].filter(([each]) => each !== phase)),
  );
  return oneof(moved, toggled, added, ...(met.size > 1 ? [dropped] : []));
};

const entryOffCeilings = entryOf.chain((entry) => tuple(constantFrom(entry), offCeilings(entry)));

function ceilingAt(entry: Entry, phase: string, count: Count): Ceiling | undefined {
  return entry.phases.get(phase)?.[count];
}

describe("the command", () => {
  test("never raises a ceiling", () => {
    check(
      property(entryAndMeasure, ([entry, measured]) => {
        const next = lowered(sealed(entry), measured, BROWSER).entry;
        const higher = [...next.phases].flatMap(([phase, held]) =>
          [...heldIn(held)].flatMap(([count, ceiling]) => {
            const before = ceilingAt(entry, phase, count);
            return before !== undefined && ceilingOf(ceiling) > ceilingOf(before)
              ? [{ phase, count, before: ceilingOf(before), after: ceilingOf(ceiling) }]
              : [];
          }),
        );
        expect(higher).toEqual([]);
      }),
    );
  });

  test("writes the lower of each ceiling and its measure, and the measure where there was no ceiling", () => {
    check(
      property(entryAndMeasure, ([entry, measured]) => {
        const next = lowered(sealed(entry), measured, BROWSER).entry;
        expect([...next.phases.keys()]).toEqual([...measured.keys()]);
        for (const [phase, held] of measured) {
          for (const count of COUNTS) {
            const value = held[count];
            const before = ceilingAt(entry, phase, count);
            const after = ceilingAt(next, phase, count);
            if (value === undefined) {
              expect(after).toBeUndefined();
            } else {
              expect(ceilingOf(after ?? Number.NaN)).toBe(
                before === undefined ? value : Math.min(value, ceilingOf(before)),
              );
            }
          }
        }
      }),
    );
  });

  test("leaves what it writes intact under its seal", () => {
    check(
      property(entryAndMeasure, ([entry, measured]) => {
        expect(reading(lowered(sealed(entry), measured, BROWSER).entry)?.kind).toBe("sealed");
      }),
    );
  });
});

describe("the check", () => {
  // A check fails on every change the command lists. Each one but a count above
  // its ceiling is a difference in what the command writes; that one is a
  // ceiling the command keeps and fails on.
  test("lists a change for exactly the ways the written entry differs, beside counts above their ceilings", () => {
    check(
      property(entryAndMeasure, ([entry, measured]) => {
        const { entry: next, changes } = lowered(sealed(entry), measured, BROWSER);
        const differences = changes.filter(({ kind }) => kind !== "above");
        expect(differences.length === 0).toBe(Bun.deepEquals(entryJson(next), entryJson(entry)));
        for (const change of changes) {
          if (change.kind !== "above") continue;
          expect(ceilingAt(next, change.phase, change.count)).toEqual(change.ceiling);
          expect(change.measured).toBeGreaterThan(ceilingOf(change.ceiling));
        }
      }),
    );
  });

  test("passes only when every count equals its ceiling", () => {
    check(
      property(entryOffCeilings, ([entry, measured]) => {
        const { changes } = lowered(sealed(entry), measured, BROWSER);
        expect(changes.filter(({ kind }) => kind !== "raise kept")).not.toEqual([]);
      }),
    );
  });

  test("fails a raise the command has not kept, and passes once it has", () => {
    check(
      property(measuredOf, integer({ min: 1, max: 5 }), (first, by) => {
        const fresh = raised(lowered(undefined, first, BROWSER).entry, [by]);
        const measure = meeting(fresh);
        const { entry: kept, changes } = lowered(sealed(fresh), measure, BROWSER);
        expect(changes.map(({ kind }) => kind)).toContain("raise kept");
        expect(lowered(sealed(kept), measure, BROWSER).changes).toEqual([]);
      }),
    );
  });
});

describe("what a run answers", () => {
  /** A phase whose mutation records are the count that moves. */
  const load = <Value>(mutationRecords: Value) => ({
    mutationRecords,
    requests: 2,
    bodyBytes: 200,
    scriptBytes: 20,
  });
  const again = { mutationRecords: 1, requests: 0, bodyBytes: 0, scriptBytes: 0 };
  const raise = { ceiling: 5, was: 3, reason: "the list now shows two more rows" };
  const where = { key: KEY, spec: "a.spec.ts", ceilings: "a.spec.counts.json" };
  const lower = "The page does less than its ceiling, so the ceiling comes down to match";
  const higher = "The page does more of this work than its ceiling allows";
  const rose = `«load» mutationRecords: measured 5, ceiling 3. ${higher}: find the change that added it. If the extra work is meant, raise the ceiling by hand in a.spec.counts.json to { "ceiling": 5, "was": 3, "reason": "<why the page does more>" }, then run COUNT_BUDGET=write bunx playwright test a.spec.ts so the command keeps it.`;
  const byHand = `«${KEY}»: its ceilings in a.spec.counts.json were edited by hand`;

  interface Case {
    /** The phases the command wrote on an earlier run; none where the file has no entry. */
    readonly wrote?: Readonly<Record<string, Counts>>;
    /** What was changed in that entry since. */
    readonly edited?: {
      readonly browser?: string;
      readonly phases?: Readonly<Record<string, Ceilings>>;
    };
    readonly measured: Readonly<Record<string, Counts>>;
    /** What each problem the check fails with says, in order; none where it passes. */
    readonly check: readonly string[];
    readonly write: readonly string[];
    /** The phases the command keeps for the test; none where it leaves the file as it was. */
    readonly kept?: Readonly<Record<string, Ceilings>>;
  }

  const cases = {
    "nothing moved": {
      wrote: { load: load(3) },
      measured: { load: load(3) },
      check: [],
      write: [],
      kept: { load: load(3) },
    },
    "a count rose": {
      wrote: { load: load(3) },
      measured: { load: load(5) },
      check: [rose],
      write: [rose],
      kept: { load: load(3) },
    },
    "a count dropped": {
      wrote: { load: load(5) },
      measured: { load: load(3) },
      check: [`«load» mutationRecords: measured 3, ceiling 5. ${lower}`],
      write: [],
      kept: { load: load(3) },
    },
    "a count raised by hand, with its reason": {
      wrote: { load: load(3) },
      edited: { phases: { load: load(raise) } },
      measured: { load: load(5) },
      check: ["«load» mutationRecords was raised by hand to 5, and the command has not kept"],
      write: [],
      kept: { load: load(raise) },
    },
    "a count raised above what the page does": {
      wrote: { load: load(3) },
      edited: { phases: { load: load({ ...raise, ceiling: 7 }) } },
      measured: { load: load(3) },
      check: [`«load» mutationRecords: measured 3, ceiling 7. ${lower}`],
      write: [],
      kept: { load: load(3) },
    },
    "a number changed in place": {
      wrote: { load: load(3) },
      edited: { phases: { load: load(5) } },
      measured: { load: load(5) },
      check: [byHand],
      write: [byHand],
    },
    "a number changed in place, and the page below it": {
      wrote: { load: load(3) },
      edited: { phases: { load: load(5) } },
      measured: { load: load(4) },
      check: [byHand],
      write: [byHand],
    },
    "a phase added": {
      wrote: { load: load(3) },
      measured: { load: load(3), again },
      check: ["«again» has no ceilings"],
      write: [],
      kept: { load: load(3), again },
    },
    "a phase no longer marked": {
      wrote: { load: load(3), again },
      measured: { load: load(3) },
      check: ["«again» has ceilings, and this test no longer marks a phase of that name"],
      write: [],
      kept: { load: load(3) },
    },
    // Counts measured on another build compare with nothing, so the check says
    // that alone, and the command still raises no ceiling.
    "another browser build, and a count that rose": {
      wrote: { load: load(3) },
      edited: { browser: "chromium 1.0.0.0" },
      measured: { load: load(4) },
      check: [`the ceilings were measured on chromium 1.0.0.0, and this run is ${BROWSER}`],
      write: [`«load» mutationRecords: measured 4, ceiling 3. ${higher}`],
      kept: { load: load(3) },
    },
    "a page that stopped being React": {
      wrote: { load: { reactCommits: 2, ...load(3) } },
      measured: { load: load(3) },
      check: ["«load» reactCommits: the ceiling is 2, and no React renderer ran in this phase"],
      write: [],
      kept: { load: load(3) },
    },
    "a test the file has no entry for": {
      measured: { load: load(3) },
      check: ["no ceilings for this test in a.spec.counts.json"],
      write: [],
      kept: { load: load(3) },
    },
  } satisfies Record<string, Case>;

  test.each(Object.entries<Case>(cases))("%s", (_, { wrote, edited, measured, ...answers }) => {
    const now = new Map(Object.entries(measured));
    const written =
      wrote === undefined
        ? {}
        : withEntry({}, KEY, lowered(undefined, new Map(Object.entries(wrote)), BROWSER).entry);
    const file = Object.fromEntries(
      Object.entries(written).map(([key, entry]) => [key, Object.assign({}, entry, edited)]),
    );
    const stored = entryIn(file, KEY, KEY);
    for (const mode of ["check", "write"] as const) {
      const { problems, kept } = verdict(stored, now, BROWSER, mode);
      const said = problems.map((problem) => described(problem, where));
      expect(said).toHaveLength(answers[mode].length);
      for (const [index, part] of answers[mode].entries()) expect(said[index]).toContain(part);
      const entry = kept === undefined ? undefined : entryJson(kept);
      expect(entry?.["phases"]).toEqual(mode === "write" ? answers.kept : undefined);
      expect(entry?.["browser"]).toBe(entry === undefined ? undefined : BROWSER);
    }
  });
});

describe("the mode an environment asks for", () => {
  test.each([
    ["nothing", {}, "check"],
    ["a blank COUNT_BUDGET", { COUNT_BUDGET: " " }, "check"],
    ["a check in CI", { CI: "true" }, "check"],
    ["the command", { COUNT_BUDGET: "write" }, "write"],
    ["the command where CI is blank", { COUNT_BUDGET: "write", CI: "" }, "write"],
  ] as const)("%s", (_, env, mode) => {
    expect(modeIn(env)).toBe(mode);
  });

  test("refuses the command in CI", () => {
    expect(() => modeIn({ COUNT_BUDGET: "write", CI: "true" })).toThrow(
      "COUNT_BUDGET=write is refused under CI",
    );
  });

  test("refuses a value it does not know", () => {
    expect(() => modeIn({ COUNT_BUDGET: "yes" })).toThrow(
      'COUNT_BUDGET is "yes", and the one value it takes is "write"',
    );
  });
});

describe("the seal", () => {
  /** The entry with its first plain count, or its first raise's ceiling, moved up by `by`. */
  const editedInPlace = (entry: Entry, by: number, raise: boolean): Entry => {
    for (const [phase, held] of entry.phases) {
      for (const [count, ceiling] of heldIn(held)) {
        if (isRaised(ceiling) !== raise) continue;
        const moved: Ceiling = isRaised(ceiling)
          ? { ...ceiling, ceiling: ceiling.ceiling + by }
          : ceiling + by;
        const phases = new Map(entry.phases);
        phases.set(
          phase,
          mapped(held, (each, kept) => (each === count ? moved : kept)),
        );
        return { ...entry, phases };
      }
    }
    throw new Error(`the generated entry has no ${raise ? "raised" : "plain"} ceiling to edit`);
  };

  test("survives a raise a person writes in the form", () => {
    check(
      property(measuredOf, integer({ min: 1, max: 5 }), (first, by) => {
        expect(reading(raised(lowered(undefined, first, BROWSER).entry, [by]))?.kind).toBe(
          "sealed",
        );
      }),
    );
  });

  test("breaks on a plain ceiling edited in place", () => {
    check(
      property(plainFirstOf, integer({ min: 1, max: 9 }), (entry, by) => {
        expect(reading(editedInPlace(entry, by, false))?.kind).toBe("hand edited");
      }),
    );
  });

  test("breaks on a kept raise raised again in place", () => {
    check(
      property(
        measuredOf,
        integer({ min: 1, max: 5 }),
        integer({ min: 1, max: 9 }),
        (first, by, again) => {
          const fresh = raised(lowered(undefined, first, BROWSER).entry, [by]);
          const kept = lowered(sealed(fresh), meeting(fresh), BROWSER).entry;
          expect(reading(editedInPlace(kept, again, true))?.kind).toBe("hand edited");
        },
      ),
    );
  });
});

describe("the file", () => {
  test("lists its tests in code-point order, whatever the writer's locale", () => {
    const { entry } = lowered(undefined, new Map(), BROWSER);
    const file = ["zeal", "ärlig", "a test"].reduce((held, key) => withEntry(held, key, entry), {});
    expect(Object.keys(file)).toEqual(["a test", "zeal", "ärlig"]);
  });

  test("holds an entry under a key every object already has, and reads it back", () => {
    check(
      property(
        measuredOf,
        constantFrom("__proto__", "constructor", "toString"),
        (measured, key) => {
          const entry = lowered(undefined, measured, BROWSER).entry;
          const file: unknown = JSON.parse(JSON.stringify(withEntry({}, key, entry)));
          if (typeof file !== "object" || file === null)
            throw new Error("the file is not an object");
          expect(Object.keys(file)).toEqual([key]);
          expect(entryIn(Object.fromEntries(Object.entries(file)), key, key)).toEqual({
            kind: "sealed",
            entry,
            raises: new Set(),
          });
          expect(entryIn({}, key, key)).toBeUndefined();
        },
      ),
    );
  });
});

describe("reading an entry", () => {
  test("reads back every entry the command writes, raises included", () => {
    check(
      property(entryOf, (entry) => {
        expect(sealed(entry).entry).toEqual(entry);
      }),
    );
  });

  const written = (phases: unknown) => ({ browser: BROWSER, phases, seal: "" });
  const plain = { mutationRecords: 1, requests: 1, bodyBytes: 1, scriptBytes: 1 };

  test.each([
    [
      "a fraction",
      written({ load: { ...plain, requests: 1.5 } }),
      "is 1.5, and a ceiling is a whole number",
    ],
    [
      "a negative number",
      written({ load: { ...plain, requests: -1 } }),
      "is -1, and a ceiling is a whole number",
    ],
    [
      "a raise with no reason",
      written({ load: { ...plain, requests: { ceiling: 5, was: 3, reason: " " } } }),
      "is raised from 3 to 5 with no reason",
    ],
    [
      "a raise that is not above what it was",
      written({ load: { ...plain, requests: { ceiling: 3, was: 3, reason: "why" } } }),
      "its ceiling 3 is not above the 3 the command accepted",
    ],
    [
      "a raise with no number in it",
      written({ load: { ...plain, requests: { ceiling: "5", was: 3, reason: "why" } } }),
      "is neither a whole number nor a raised ceiling",
    ],
    [
      "a count that is not one",
      written({ load: { paints: 1, ...plain } }),
      "load.paints is not a count",
    ],
    [
      "a phase without a count every phase measures",
      written({ load: { mutationRecords: 1, requests: 1, bodyBytes: 1 } }),
      "load has no scriptBytes",
    ],
    ["phases that are not an object", written([]), ".phases is not a JSON object"],
    ["no browser", { phases: {}, seal: "" }, ".browser is not a string"],
    ["no seal", { browser: BROWSER, phases: {} }, ".seal is not a string"],
  ])("refuses %s, naming where it is", (_, value, said) => {
    expect(() => entryAt(value, "the file › a test")).toThrow(said);
  });
});

describe("what a change says", () => {
  const where = { key: "a test", spec: "e2e/a.spec.ts", ceilings: "e2e/a.spec.counts.json" };

  test("names the file, and the command wherever the command is the remedy", () => {
    check(
      property(
        entryAndMeasure,
        constantFrom(BROWSER, "chromium 1.0.0.0"),
        ([entry, measured], browser) => {
          const changes = [
            ...lowered(undefined, measured, BROWSER).changes,
            ...lowered(sealed(entry), measured, browser).changes,
          ];
          for (const change of changes) {
            const said = described(change, where);
            // What each kind of change owes its reader, stated as data so the
            // one assertion below runs for every change, whatever its kind.
            const owed = [
              where.ceilings,
              ...(change.kind === "above"
                ? [
                    `measured ${change.measured}, ceiling ${ceilingOf(change.ceiling)}`,
                    `{ "ceiling": ${change.measured}, "was": `,
                  ]
                : ["COUNT_BUDGET=write bunx playwright test e2e/a.spec.ts"]),
              ...("phase" in change ? [`«${change.phase}»`] : []),
              ...(change.kind === "browser"
                ? [`measured on ${change.from}, and this run is ${change.to}`]
                : []),
            ];
            expect(owed.filter((fragment) => !said.includes(fragment))).toEqual([]);
          }
        },
      ),
    );
  });
});
