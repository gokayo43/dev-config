import { describe, expect, test } from "bun:test";
import { symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import { asyncProperty, integer, property } from "fast-check";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { check, type Checked, type Reach, RUNS_FACTOR, TIME_LIMIT } from "../property.ts";
import { setting } from "./setting.ts";
import { materialise, SPAWNED_CASE_MS } from "./tree.ts";

/**
 * The call every property test goes through. A case about what a budget does is
 * a `bun test` of its own, over a suite of its own, under the environment that
 * case is about: the only thing that says whether a larger `numRuns` reached
 * fast-check is how many times the predicate ran, so the case is a whole run of a
 * whole test file and the number it prints is the answer. A budget nothing can
 * read is refused before the predicate runs, so those cases call it here.
 *
 * A case about `reach` grades which inputs the law saw, which a body can record
 * in-process, so those run here, except the one under a factor.
 *
 * The default is graded against `fc.assert` rather than against the number 100:
 * "unset means fast-check's own default" is a claim about fast-check, and a
 * case asserting a literal would keep passing on the day the library changed
 * it — which is the day the claim stopped being true.
 */

const REPO = dirname(import.meta.dir);

/**
 * This repo's own install, linked into each fixture: `bun test` resolves
 * `fast-check` out of the tree it is pointed at, and what a consumer has is
 * exactly this — the version this lockfile pins. `property.ts` itself is
 * reached by path, since a fixture is not an install of this package.
 */
const NODE_MODULES = join(REPO, "node_modules");

/** What a driven suite prints, and the whole of what a case reads back off it. */
const COUNTED = "counted=";

interface Ran {
  /** How many times the predicate ran, which is the number every case here is about. */
  readonly counted: number;
  readonly status: number;
  readonly output: string;
}

async function run(body: string, environment: Record<string, string> = {}): Promise<Ran> {
  await using repo = await materialise({ "budget.test.ts": body });
  await symlink(NODE_MODULES, join(repo.root, "node_modules"));
  const proc = Bun.spawn(["bun", "test", "--timeout", `${SPAWNED_CASE_MS}`], {
    cwd: repo.root,
    env: { ...plainly(process.env), ...environment },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const output = `${out}${err}`;
  return { counted: Number(/counted=(\d+)/u.exec(output)?.[1] ?? "-1"), status, output };
}

/**
 * A suite that counts how many times its predicate ran and prints the number.
 * Through `check`, which is the subject — or through the call it wraps, which
 * is the oracle the default is compared against. `params` are the caller's own,
 * and `global` is what the repo configured fast-check with.
 */
function counting(
  through: "budgeted" | "bare",
  { params = "", global = "{}" }: { readonly params?: string; readonly global?: string } = {},
): string {
  const call =
    through === "budgeted"
      ? `import { check } from "${REPO}/property.ts";`
      : `import { assert as check } from "fast-check";`;
  return `import { expect, test } from "bun:test";
import { configureGlobal, integer, property } from "fast-check";
${call}

configureGlobal(${global});

test("counts", () => {
  let counted = 0;
  check(
    property(integer(), (value) => {
      counted++;
      expect(typeof value).toBe("number");
    })${params === "" ? "" : `, ${params}`},
  );
  console.log(\`${COUNTED}\${counted}\`);
});
`;
}

/**
 * A property whose single run costs more than any budget the run will give it.
 * Async, because that is where fast-check can interrupt inside a run at all: a
 * sync property is only ever interrupted between them, which leaves a success
 * behind and is the case the flag already covers.
 */
const SLOWER_THAN_ITS_BUDGET = `import { expect, test } from "bun:test";
import { asyncProperty, integer } from "fast-check";
import { check } from "${REPO}/property.ts";

test("outlasts the budget", async () => {
  await check(
    asyncProperty(integer(), async () => {
      await Bun.sleep(400);
      expect(1).toBe(1);
    }),
  );
  console.log("${COUNTED}1");
});
`;

/** A property that fails, so a case can read what fast-check says about a failure. */
function failing(kind: "sync" | "async"): string {
  const built =
    kind === "sync"
      ? `check(property(integer({ min: 0, max: 10 }), (value) => {
    expect(value).toBeLessThan(3);
  }));`
      : `await check(asyncProperty(integer({ min: 0, max: 10 }), async (value) => {
    await Promise.resolve();
    expect(value).toBeLessThan(3);
  }));`;
  return `import { expect, test } from "bun:test";
import { asyncProperty, integer, property } from "fast-check";
import { check } from "${REPO}/property.ts";

test("fails", async () => {
  ${built}
});
`;
}

describe("the house property budget", () => {
  // The claim is "unset is fast-check's default", and the only thing that knows
  // that number is fast-check. Graded as a difference against the library's own
  // `assert`, so the case still holds the day upstream changes it.
  test("with nothing set, a property runs exactly as many times as fast-check runs it", async () => {
    // Sequential, and every pair below is: two `bun test` children of this one,
    // started together, wedged on a machine that had just run the mutation
    // lane — and what a case here is about is a number, never a schedule.
    const budgeted = await run(counting("budgeted"));
    const bare = await run(counting("bare"));
    expect(budgeted.status).toBe(0);
    expect(bare.counted).toBeGreaterThan(0);
    expect(budgeted.counted).toBe(bare.counted);
  });

  // The whole point: the same test file searches further because the run said
  // so. A wrapper that dropped the factor passes every other case here.
  test("a factor multiplies the runs the caller asked for", async () => {
    const ran = await run(counting("budgeted", { params: "{ numRuns: 7 }" }), {
      [RUNS_FACTOR]: "9",
    });
    expect(ran.status).toBe(0);
    expect(ran.counted).toBe(63);
  });

  test("and multiplies fast-check's own default where the caller asked for nothing", async () => {
    const scaled = await run(counting("budgeted"), { [RUNS_FACTOR]: "3" });
    const bare = await run(counting("bare"));
    expect(scaled.counted).toBe(bare.counted * 3);
  });

  // A repo sets one count for all of its properties with `configureGlobal`. Kills
  // a budget that multiplies fast-check's default over it.
  test("and the repo's own global count where there is one", async () => {
    const ran = await run(counting("budgeted", { global: "{ numRuns: 4 }" }), {
      [RUNS_FACTOR]: "3",
    });
    expect(ran.status).toBe(0);
    expect(ran.counted).toBe(12);
  });

  // A budget nothing can read is a budget nobody applied, and a nightly running
  // the developer's search all night while reporting the long one is the
  // failure this module exists to make visible.
  test.each([
    [RUNS_FACTOR, "0"],
    [RUNS_FACTOR, "-1"],
    [RUNS_FACTOR, "fifty"],
    [RUNS_FACTOR, "1.5"],
    [RUNS_FACTOR, "1e3"],
    [TIME_LIMIT, "0"],
    [TIME_LIMIT, "-1"],
    [TIME_LIMIT, "soon"],
  ])("%s written %p fails the property before it runs", (name, value) => {
    using _budget = setting(name, value);
    let counted = 0;
    expect(() =>
      check(
        property(integer(), () => {
          counted++;
        }),
      ),
    ).toThrow(`${name} is "${value}"`);
    expect(counted).toBe(0);
  });

  // The pair is what makes a large factor safe to set fleet-wide: without the
  // limit, one slow property times fifty is a job that never ends.
  // The caller here names a limit of its own and calls an interruption a failure.
  // Kills a budget the caller's parameters are spread over: that run goes on for
  // the caller's ten minutes, and then fails.
  test("a time limit stops a property early, whatever its caller set, and it still passes", async () => {
    const own = "{ interruptAfterTimeLimit: 600_000, markInterruptAsFailure: true }";
    const ran = await run(counting("budgeted", { params: own }), {
      [RUNS_FACTOR]: "100000",
      [TIME_LIMIT]: "1000",
    });
    expect(ran.status).toBe(0);
    expect(ran.counted).toBeGreaterThan(0);
    expect(ran.counted).toBeLessThan(100_000 * 100);
  });

  // Everything that is not the budget is fast-check's, and a failing property
  // arrives with what reproduces it. A wrapper that caught and reworded the
  // failure would stand between a red suite and the line that replays it.
  test("a failing property fails the suite with the seed and the counterexample", async () => {
    const ran = await run(failing("sync"), { [RUNS_FACTOR]: "5" });
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain("seed:");
    expect(ran.output).toContain("Counterexample:");
  });

  // An async property's `assert` answers a promise, and a wrapper typed `void`
  // would let the case finish before the property had run. What that costs is
  // read here as the report rather than as the status: bun still catches the
  // stray assertion, so a dropped promise is a red suite too — but it is a red
  // suite carrying a bare expect error, with no counterexample and no seed,
  // which is a failure nobody can replay (probed, bun 1.4.0).
  test("an async property is awaited, so its failure is the suite's", async () => {
    const ran = await run(failing("async"));
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain("Counterexample:");
  });
});

describe("a property the budget could not search at all", () => {
  // The budget is a bound on spending, never a bar to clear — and holding that
  // takes more than `markInterruptAsFailure: false`, which only covers a run
  // interrupted after at least one success. fast-check reads an interruption
  // with no completed run as a failure whatever that flag says, so one async
  // property slower than the nightly's two minutes would have filed "Nightly is
  // red" every night: the exact outcome the budget exists to prevent.
  //
  // And it is said out loud rather than swallowed: a silent pass is
  // indistinguishable from a property that held.
  test("is a pass that says so, with the limit and the seed that would replay it", async () => {
    const ran = await run(SLOWER_THAN_ITS_BUDGET, { [TIME_LIMIT]: "100" });
    expect(ran.status).toBe(0);
    expect(ran.output).toContain("property skipped");
    expect(ran.output).toContain(`${TIME_LIMIT} is 100ms`);
    expect(ran.output).toContain("no run of this property finished inside it");
    expect(ran.output).toContain("seed ");
  });

  // The other half: an interruption is only the budget's to forgive where the
  // budget is this module's. A property that failed on its own is a failure
  // however long it took.
  test("while a property that actually failed still fails under the same limit", async () => {
    const ran = await run(failing("sync"), { [TIME_LIMIT]: "60000" });
    expect(ran.status).not.toBe(0);
    expect(ran.output).toContain("Counterexample:");
  });
});

describe("the two names the budget travels under", () => {
  // The variables are a protocol between `property.ts` and the step that sets
  // them, and that step is bash: it cannot import the names. So the one written
  // copy is held to the module's own here, which is the only place the two can
  // be compared at all.
  test("the test-suite action sets exactly the variables property.ts reads", async () => {
    const action = await Bun.file(join(REPO, ".github/actions/test-suite/action.yml")).text();
    expect(action).toContain(`${RUNS_FACTOR}=`);
    expect(action).toContain(`${TIME_LIMIT}=`);
  });
});

/** Three states no input the generator below makes can enter, each with the one case that does. */
const BELOW_ZERO: Reach<[number]> = {
  enters: (value) => (value < 0 ? [`below zero by ${-value}`] : ["in range"]),
  cases: { "below zero by 1": [-1], "below zero by 2": [-2], "below zero by 3": [-3] },
};

function seenUnder(params: Checked<[number]>): number[] {
  const seen: number[] = [];
  check(
    property(integer({ min: 0, max: 10 }), (value) => {
      seen.push(value);
    }),
    params,
  );
  return seen;
}

function belowZero(seen: readonly number[]): number[] {
  return seen.filter((value) => value < 0).toSorted((a, b) => b - a);
}

function reaching(withReach: boolean): string {
  return `import { test } from "bun:test";
import { integer, property } from "fast-check";
import { check } from "${REPO}/property.ts";

test("reaches", () => {
  const seen: number[] = [];
  check(
    property(integer({ min: 0, max: 10 }), (value) => {
      seen.push(value);
    }),
    {
      numRuns: 5,
      ${withReach ? `reach: { enters: (value) => [String(value)], cases: { "-1": [-1], "-2": [-2] } },` : ""}
    },
  );
  console.log(\`${COUNTED}\${seen.filter((value) => value >= 0).length} cases=\${seen.filter((value) => value < 0).toSorted().join(",")}\`);
});
`;
}

describe("a property's reach", () => {
  test("runs every case through the law, which cases only put to `enters` would not", () => {
    expect(belowZero(seenUnder({ reach: BELOW_ZERO }))).toEqual([-1, -2, -3]);
  });

  test("leaves the caller's own examples and the generated inputs as the same call makes them without reach", () => {
    const own = { numRuns: 1, examples: [[-4], [-5]] satisfies [number][] };
    const without = seenUnder(own);
    const reached = seenUnder({ ...own, reach: BELOW_ZERO });
    const examples = (seen: number[]) => seen.filter((value) => value < -3);
    const generated = (seen: number[]) => seen.filter((value) => value >= 0).length;
    expect(examples(reached)).toEqual(examples(without));
    expect(generated(reached)).toBe(generated(without));
  });

  test("adds the cases to the run count rather than eating it", () => {
    const seen = seenUnder({ numRuns: 1, reach: BELOW_ZERO });
    expect(belowZero(seen)).toEqual([-1, -2, -3]);
    expect(seen.filter((value) => value >= 0).length).toBeGreaterThanOrEqual(1);
  });

  test("refuses a case that does not enter its state, before the law has run once", () => {
    const seen: number[] = [];
    expect(() =>
      check(
        property(integer(), (value) => {
          seen.push(value);
        }),
        { reach: { ...BELOW_ZERO, cases: { "below zero by 1": [-2] } } },
      ),
    ).toThrow(
      'the case filed under "below zero by 1" does not enter it: `enters` answers "below zero by 2" for it.',
    );
    expect(seen).toEqual([]);
  });

  test('refuses a state keyed `__proto__`, which an object literal reads as its prototype, and runs one keyed `["__proto__"]`', () => {
    const seen: number[] = [];
    expect(() =>
      check(
        property(integer({ min: 0, max: 3 }), (value) => {
          seen.push(value);
        }),
        {
          numRuns: 1,
          reach: {
            enters: (value) => (value === -7 ? ["__proto__"] : BELOW_ZERO.enters(value)),
            cases: { __proto__: [-7], "below zero by 1": [-1] },
          },
        },
      ),
    ).toThrow("__proto__");
    expect(seen).toEqual([]);
    check(
      property(integer({ min: 0, max: 3 }), (value) => {
        seen.push(value);
      }),
      {
        numRuns: 1,
        reach: {
          enters: (value) => (value === -7 ? ["__proto__"] : BELOW_ZERO.enters(value)),
          cases: { ["__proto__"]: [-7], "below zero by 1": [-1] },
        },
      },
    );
    expect(belowZero(seen)).toEqual([-1, -7]);
  });

  test("refuses a reach with no case", () => {
    expect(() => seenUnder({ reach: { ...BELOW_ZERO, cases: {} } })).toThrow("`reach` has no case");
  });

  test("holds a case and `enters` to the property's own arguments", () => {
    const law = property(integer(), (value) => {
      expect(Number.isInteger(value)).toBe(true);
    });
    expect(() =>
      check(law, {
        // @ts-expect-error -- a case is the property's own argument tuple, and this one is a string
        reach: { enters: () => ["a word"], cases: { "a word": ["a word"] } },
      }),
    ).toThrow("Counterexample");
    expect(() =>
      check(law, {
        // @ts-expect-error -- `enters` takes the property's own arguments, and this one takes a string
        reach: { enters: (value: string) => [value], cases: { one: [1] } },
      }),
    ).toThrow('the case filed under "one" does not enter it');
  });

  // The factor is read from the environment, so this is the one reach case
  // driven in a process of its own, as the budget's cases above are.
  test("runs every case under a factor, and generates no fewer inputs than without reach", async () => {
    const reached = await run(reaching(true), { [RUNS_FACTOR]: "3" });
    const bare = await run(reaching(false), { [RUNS_FACTOR]: "3" });
    expect(reached.output).toContain("cases=-1,-2");
    expect(bare.counted).toBe(15);
    expect(reached.counted).toBeGreaterThanOrEqual(bare.counted);
  });

  test("hands an async property's failing case back as a rejected promise with fast-check's report", async () => {
    const failed = check(
      asyncProperty(integer({ min: 0, max: 10 }), async (value) => {
        await Promise.resolve();
        expect(value).toBeGreaterThanOrEqual(0);
      }),
      { reach: BELOW_ZERO },
    );
    await expect(failed).rejects.toThrow("Counterexample: [-1]");
  });
});
