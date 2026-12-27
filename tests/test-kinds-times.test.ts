/**
 * What `test-kinds --times` says of the reports a lane left: which new file took
 * longer than its kind may, once by itself too, and which it cannot judge. The
 * last cases take the reports of a real run, whose form is the runner's to change.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { type Lane, timed } from "../test-kinds/check.ts";
import { must } from "../narrowing.ts";
import { reportOf } from "../test-kinds/reports.ts";
import { containing } from "./matchers.ts";
import { history, type Tree } from "./tree.ts";

const ROOT = join(import.meta.dir, "..");

const TREE: Tree = {
  "test-kinds.json": JSON.stringify({
    old: ["tests/unit/"],
    slower: { "tests/year.test.ts": { seconds: 8, why: "it counts a year of stock" } },
  }),
  "tests/unit/cars.test.ts": "export {};\n",
  "tests/price.test.ts": "export {};\n",
  "tests/stock.db.test.ts": "export {};\n",
  "tests/till.browser.test.ts": "export {};\n",
  "tests/deploy.check.test.ts": "export {};\n",
  "tests/year.test.ts": "export {};\n",
};

/** A command that takes as long as it says it did and leaves a report of it: `times` as [file, seconds] pairs. */
const saying = (times: readonly (readonly [string, number])[], status = 0): string[] => [
  "bun",
  "--no-install",
  "-e",
  `await Bun.write(process.argv.at(-1), ${JSON.stringify(reportOf(times))}); process.exit(${status});`,
  "{file}",
  "{report}",
];

type Asked = Partial<Omit<Lane, "reports">>;

async function judged(report: string | readonly string[], asked: Asked = {}) {
  const reports = Object.fromEntries([report].flat().map((each, at) => [`report-${at}.xml`, each]));
  await using repo = await history({ ...TREE, ...reports });
  const lane = { kind: "rule", all: false, command: [], ...asked } as const;
  const { refused, ...rest } = timed(repo.root, { ...lane, reports: Object.keys(reports) });
  return { ...rest, refused: refused.map(({ rule, file, why }) => `${rule} ${file}: ${why}`) };
}

const NOTHING = { refused: [], unjudged: [], near: [], spare: [] };

describe("a new test file is held to the time of its kind", () => {
  test("one within it passes, and an old one is not judged", async () => {
    const report = reportOf([
      ["tests/price.test.ts", 1],
      ["tests/unit/cars.test.ts", 90],
    ]);
    expect(await judged(report)).toEqual({ ...NOTHING, held: 1, fresh: 2 });
  });

  test("one a fifth over it is refused, and without a command its one time stands", async () => {
    const { refused } = await judged(reportOf([["tests/price.test.ts", 1.2]]));
    expect(refused).toEqual([
      "time tests/price.test.ts: it took 1.2 seconds, what it loads and sets up included, and this rule test has 1",
    ]);
  });

  test.each([
    ["database", "tests/stock.db.test.ts", 5],
    ["browser", "tests/till.browser.test.ts", 10],
    ["check", "tests/deploy.check.test.ts", 10],
  ] as const)("a %s test has a time of its own", async (kind, file, limit) => {
    const at = (seconds: number) => reportOf([[file, seconds]]);
    expect(await judged(at(limit), { kind })).toMatchObject(NOTHING);
    expect(await judged(at(limit + 0.1), { kind })).toMatchObject({
      refused: [],
      near: [`${file} took ${limit + 0.1} seconds, and this ${kind} test has ${limit}`],
    });
    expect(await judged(at(limit * 1.2 - 0.1), { kind })).toMatchObject({ refused: [] });
    expect((await judged(at(limit * 1.2), { kind })).refused).toEqual([
      containing(`this ${kind} test has ${limit}`),
    ]);
  });

  // Two of Vitest's projects may run one file, each into a report of its own.
  test("one in two reports is held to its longest time, whichever comes first", async () => {
    const [slow, quick] = [1.2, 0.1].map((seconds) => reportOf([["tests/price.test.ts", seconds]]));
    for (const reports of [
      [slow, quick],
      [quick, slow],
    ]) {
      expect((await judged(reports.map(must))).refused).toEqual([
        containing("it took 1.2 seconds"),
      ]);
    }
  });

  test("a file may have a limit of its own, and one that does not need it is told", async () => {
    const at = async (seconds: number) => await judged(reportOf([["tests/year.test.ts", seconds]]));
    expect(await at(7.9)).toMatchObject(NOTHING);
    expect((await at(9.6)).refused).toHaveLength(1);
    expect(await at(0.4)).toMatchObject({
      refused: [],
      spare: [expect.stringContaining("tests/year.test.ts took 0.4 seconds")],
    });
  });
});

describe("a file over its limit runs once more by itself", () => {
  const late = reportOf([["tests/price.test.ts", 3]]);

  test("and passes when it only waited for what ran beside it", async () => {
    const command = saying([["tests/price.test.ts", 0.3]]);
    expect(await judged(late, { command })).toMatchObject(NOTHING);
  });

  test("and is told, not refused, when it is less than a fifth over by itself", async () => {
    const command = saying([["tests/price.test.ts", 1.04]]);
    expect(await judged(late, { command })).toMatchObject({
      refused: [],
      near: ["tests/price.test.ts took 1.04 seconds, and this rule test has 1"],
    });
  });

  test("and is refused with both times when it is slow by itself", async () => {
    const command = saying([["tests/price.test.ts", 2.5]]);
    expect((await judged(late, { command })).refused).toEqual([
      "time tests/price.test.ts: it took 3 seconds, and 2.5 alone, what it loads and sets up included, and this rule test has 1",
    ]);
  });

  test.each<[string, string[], string]>([
    ["fails", saying([["tests/price.test.ts", 0.3]], 1), "it ended with 1"],
    ["leaves no report", ["true", "{file}", "{report}"], "no such file"],
    ["leaves another file's", saying([["tests/year.test.ts", 1]]), "does not hold the file"],
    ["does not start", ["no-such-program", "{file}", "{report}"], "says nothing"],
  ])("and is no pass when that run %s", async (_, command, says) => {
    expect(await judged(late, { command })).toMatchObject({
      refused: [],
      unjudged: [expect.stringContaining(says)],
    });
  });
});

test("with all asked for, a new file of the kind that no report holds is refused", async () => {
  const report = reportOf([["tests/price.test.ts", 0.1]]);
  expect((await judged(report, { all: true })).refused).toEqual([
    "time tests/year.test.ts: this rule test is in none of the reports, so nothing says how long it takes",
  ]);
});

describe("a report that says no times is no pass", () => {
  const suite = '<testsuite name="tests/price.test.ts" time="0.1"/>';
  test.each<[string, string, string]>([
    ["empty", "", "it is empty, or cut off"],
    ["cut off", `<testsuites name="bun test">${suite}`, "it is empty, or cut off"],
    ["no XML", '{ "tests": [] }', "it is empty, or cut off"],
    ["Vitest's own", `<testsuites name="vitest tests">${suite}</testsuites>`, "neither Bun nor"],
    [
      "of another checkout",
      '<testsuites name="bun test"><testsuite name="gone.test.ts" time="0.1"/></testsuites>',
      'its file "gone.test.ts" is not here',
    ],
    [
      "without a time",
      '<testsuites name="bun test"><testsuite name="tests/price.test.ts"/></testsuites>',
      'its time for tests/price.test.ts is ""',
    ],
  ])("%s", async (_, report, says) => {
    await expect(judged(report)).rejects.toThrow(says);
  });
});

/** The most seconds `tests/slow.test.ts` may take below: a fifth more is still under the 0.8 it takes. */
const LIMIT = 0.65;

/** Ends no sooner than `ms`, at the top of a file, so loading it is what takes the time. */
const waits = (ms: number): string => `await new Promise((done) => setTimeout(done, ${ms}));\n`;

/** Its cases take nothing, so only a time that counts loading is over the limit. */
const slow = (from: string, ms: number): string =>
  `import { describe, test } from "${from}";\n${waits(ms)}describe("a", () => describe("b", () => test("c", () => {})));\n`;
const quick = (from: string): string => `import { test } from "${from}";\ntest("d", () => {});\n`;

/** Vitest's config: a setup file that takes as long as loading does, each too short to be over the limit without the other. */
const vitestConfig = (reporters: string): string =>
  `export default { test: { include: ["tests/*.test.ts"], setupFiles: ["setup.mjs"], reporters: ${reporters} } };\n`;
const REPORTER = JSON.stringify(join(ROOT, "dist/test-kinds-vitest.js"));
const VITEST = ["node", join(ROOT, "node_modules/vitest/vitest.mjs"), "run"];

describe("the runner's own report counts what a file sets up and loads", () => {
  test.each<[string, string, number, Tree, string[]]>([
    [
      "Bun's",
      "bun:test",
      800,
      {},
      ["bun", "--no-install", "test", "--reporter=junit", "--reporter-outfile=report.xml"],
    ],
    [
      "Vitest's, by the reporter shipped here and the file Vitest is told",
      "vitest",
      400,
      { "vitest.config.mjs": vitestConfig(`[${REPORTER}]`), "setup.mjs": waits(400) },
      [...VITEST, "--outputFile=report.xml"],
    ],
    [
      "Vitest's, by the reporter shipped here and the file it is given itself",
      "vitest",
      400,
      {
        "vitest.config.mjs": vitestConfig(`[[${REPORTER}, { outputFile: "report.xml" }]]`),
        "setup.mjs": waits(400),
      },
      VITEST,
    ],
  ])("%s", async (_, from, ms, more, command) => {
    await using repo = await history({
      "test-kinds.json": JSON.stringify({
        slower: { "tests/slow.test.ts": { seconds: LIMIT, why: "so the case need not wait long" } },
      }),
      ...more,
      "tests/slow.test.ts": slow(from, ms),
      "tests/quick.test.ts": quick(from),
    });
    const run = Bun.spawn(command, {
      cwd: repo.root,
      env: plainly(Bun.env),
      stdout: "pipe",
      stderr: "pipe",
    });
    const said = await Promise.all(
      [run.stdout, run.stderr].map((each) => new Response(each).text()),
    );
    expect(await run.exited, said.join("")).toBe(0);
    const lane = { kind: "rule", all: true, command: [], reports: ["report.xml"] } as const;
    const { refused, held } = timed(repo.root, lane);
    expect(refused.map(({ file }) => file)).toContain("tests/slow.test.ts");
    expect(held).toBe(2);
  });
});
