import { describe, expect, test } from "bun:test";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";

import { plainly, record } from "../.github/actions/_lib/gate.ts";
import { ran } from "./check-workflow.ts";
import { CI_JOBS, ciStep } from "./ci-workflow.ts";
import { containing } from "./matchers.ts";
import { belowFloor, floorIn, shardsIn, testFiles, unrun } from "./shards.ts";
import { materialise, owning, scratch, SPAWNED_CASE_MS, type Tree } from "./tree.ts";

/**
 * The halves of this repo's own suite. Every report here is written by the step
 * ci.yml runs, in a small repository, so the flags graded are the ones CI
 * passes and the reports are bun's own.
 */
const HALF = ciStep("suite", "Run this half of the suite");

function holds(body: string): string {
  return `import { expect, test } from "bun:test";\n${body}\n`;
}

const PASSES = holds('test("a case", () => { expect(1).toBe(1); });');

/** A source of four functions, whose tests in the two halves call the ones named. */
function sharing(first: readonly string[], second: readonly string[]): Tree {
  const calls = (names: readonly string[]): string =>
    holds(
      `import { ${names.join(", ")} } from "../shared.ts";\ntest("a case", () => { expect([${names.map((name) => `${name}()`).join(", ")}]).toBeDefined(); });`,
    );
  const long = (name: string): string =>
    `export function ${name}() {\n  let sum = 0;\n  sum += 1;\n  sum += 2;\n  sum += 3;\n  return sum;\n}\n`;
  const short = (name: string): string => `export function ${name}() {\n  return 1;\n}\n`;
  return {
    "shared.ts": long("one") + short("two") + short("three") + long("four"),
    "tests/a.test.ts": calls(first),
    "tests/b.test.ts": calls(second),
  };
}

/** What `tests/timings.json` holds when each test file named took the time beside it. */
function timed(files: Record<string, number>): string {
  return JSON.stringify({ version: 1, files });
}

/** A repository of `tree` whose halves have run, each on the times named, as CI runs them. */
async function halves(tree: Tree, ...times: readonly string[]) {
  await using making = new AsyncDisposableStack();
  const repository = {
    "package.json": JSON.stringify({ name: "fixture", scripts: { test: "bun test" } }),
    "bunfig.toml": "[test]\ncoverageThreshold = { lines = 0.75, functions = 0.75 }\n",
    ...tree,
  };
  const { root } = making.use(await materialise(repository, Object.keys(repository)));
  const { root: runners } = making.use(await scratch());
  const downloads = join(runners, "shards");
  await mkdir(downloads);
  const statuses: number[] = [];
  for (const [index, time] of times.entries()) {
    const own = join(runners, `${index + 1}`);
    await mkdir(own);
    await Bun.write(join(root, "tests/timings.json"), time);
    const half = Bun.spawn(["bash", "-c", HALF], {
      cwd: root,
      env: { ...plainly(process.env), RUNNER_TEMP: own, SHARD: `${index + 1}/${times.length}` },
      stdout: "ignore",
      stderr: "ignore",
    });
    statuses.push(await half.exited);
    // What the upload and the download between the two jobs do.
    await rename(join(own, "shard"), join(downloads, `shard-${index + 1}`));
  }
  return owning(making, {
    statuses,
    files: await testFiles(root),
    shards: await shardsIn(downloads),
  });
}

const EVEN = timed({ "tests/a.test.ts": 10, "tests/b.test.ts": 10 });

describe("what the halves ran", () => {
  test(
    "two halves that ran every file between them pass",
    async () => {
      await using suite = await halves(
        { "tests/a.test.ts": PASSES, "tests/b.test.ts": PASSES },
        EVEN,
        EVEN,
      );
      expect(suite.statuses).toEqual([0, 0]);
      expect(suite.files).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
      expect(unrun(suite.files, suite.shards)).toEqual([]);
    },
    SPAWNED_CASE_MS,
  );

  // The wrong implementation is one that trusts the statuses, which are 0.
  test(
    "a half that was dealt no file is refused, though bun passes it",
    async () => {
      await using suite = await halves({ "tests/a.test.ts": PASSES }, timed({}), timed({}));
      expect(suite.statuses).toEqual([0, 0]);
      expect(unrun(suite.files, suite.shards)).toEqual([{ message: containing("ran no test") }]);
    },
    SPAWNED_CASE_MS,
  );

  // Two halves cutting by different times, as a cache that moved between them
  // gives: each passes, and each believes the other ran the file.
  test(
    "a test file in neither half is named, though both halves pass",
    async () => {
      const names = ["a", "b", "c", "d"].map((name) => `tests/${name}.test.ts`);
      const slowest = (file: string): string =>
        timed(Object.fromEntries(names.map((name) => [name, name === file ? 100 : 1])));
      await using suite = await halves(
        Object.fromEntries(names.map((name) => [name, PASSES])),
        slowest("tests/a.test.ts"),
        slowest("tests/d.test.ts"),
      );
      expect(suite.statuses).toEqual([0, 0]);
      expect(unrun(suite.files, suite.shards)).toEqual([
        { file: "tests/b.test.ts", message: "tests/b.test.ts ran in no half of the suite" },
        { file: "tests/c.test.ts", message: "tests/c.test.ts ran in no half of the suite" },
      ]);
    },
    SPAWNED_CASE_MS,
  );

  test("a half whose reports never arrived leaves its files unrun", () => {
    expect(unrun(["tests/a.test.ts"], [])).toEqual([
      { file: "tests/a.test.ts", message: "tests/a.test.ts ran in no half of the suite" },
    ]);
  });

  test(
    "a half that skipped a test is refused",
    async () => {
      const skips = holds('test.skip("a case", () => { expect(1).toBe(1); });');
      await using suite = await halves(
        { "tests/a.test.ts": PASSES, "tests/b.test.ts": skips },
        EVEN,
        EVEN,
      );
      expect(suite.statuses).toEqual([0, 0]);
      expect(unrun(suite.files, suite.shards)).toEqual([
        { message: containing("shard-2 skipped a test") },
      ]);
    },
    SPAWNED_CASE_MS,
  );
});

describe("the coverage floor over both halves", () => {
  const FLOOR = { lines: 0.75, functions: 0.75 };

  // The wrong implementation is one that holds each half to the floor alone.
  test(
    "a file the two cover together passes, where neither covers enough of its lines",
    async () => {
      const tree = sharing(["one", "two", "three"], ["two", "three", "four"]);
      await using suite = await halves(tree, EVEN, EVEN);
      expect(suite.statuses).toEqual([0, 0]);
      for (const shard of suite.shards) {
        expect(belowFloor([shard], FLOOR)).toEqual([
          { file: "shared.ts", message: containing("of its lines are covered, below the floor") },
        ]);
      }
      expect(belowFloor(suite.shards, FLOOR)).toEqual([]);
    },
    SPAWNED_CASE_MS,
  );

  // Both halves run the same two functions of four. The wrong implementation is
  // one that adds the halves up, and counts four.
  test(
    "a file no half covers enough of is refused for its lines and its functions",
    async () => {
      const same = ["two", "three"];
      await using suite = await halves(sharing(same, same), EVEN, EVEN);
      expect(suite.statuses).toEqual([0, 0]);
      expect(belowFloor(suite.shards, FLOOR)).toEqual([
        { file: "shared.ts", message: containing("uncovered: ") },
        { file: "shared.ts", message: containing("50.00% of its functions ran") },
      ]);
    },
    SPAWNED_CASE_MS,
  );

  test("a half that left no coverage report is refused, since nothing it ran was held to the floor", () => {
    expect(belowFloor([{ name: "shard-1", junit: "", lcov: "" }], FLOOR)).toEqual([
      { message: containing("shard-1 left no coverage report") },
    ]);
  });

  test("the floor is the one bunfig.toml declares, and a bunfig without one is refused", () => {
    expect(floorIn("[test]\ncoverageThreshold = { lines = 0.8, functions = 0.7 }\n")).toEqual({
      lines: 0.8,
      functions: 0.7,
    });
    expect(() => floorIn("[test]\n")).toThrow("must name lines and functions");
  });
});

describe("the status a merge waits for", () => {
  const check = record(CI_JOBS["check"]);

  // GitHub counts a skipped job as a passed status. The wrong implementation is
  // a `check` that a failed half skips.
  test("check runs whatever became of the halves", () => {
    expect(check["needs"]).toBe("suite");
    expect(check["if"]).toBe("${{ always() }}");
  });

  test.each([
    ["success", 0],
    ["failure", 1],
    ["cancelled", 1],
    ["skipped", 1],
    ["", 1],
  ])("halves that came to '%s' end it with %d", async (result, status) => {
    const verdict = await ran(ciStep("check", "Both halves passed"), {}, { RESULT: result });
    expect(verdict.status).toBe(status);
  });
});
