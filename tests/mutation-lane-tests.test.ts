import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { containing } from "./matchers.ts";
import {
  BEFORE,
  BROWSER_SPEC,
  FEE_TEST,
  lane,
  messages,
  PRICING,
  repo,
  TOTAL_TEST,
  WITH_FEE,
} from "./mutation-lane-fixture.ts";
import { scratch } from "./tree.ts";
import { matchedBy, testsFrom } from "../.github/actions/mutation-lane/tests.ts";

describe("the tests a repo names in mutation-tests", () => {
  const COVERS_NOTHING = `import { expect, test } from "bun:test";

test("needs no domain file", () => {
  expect([1, 2]).toHaveLength(2);
});
`;
  const SLOWLY = "async () => {\n  await Bun.sleep(300);";

  // The runner matches a mutant to its test files by their paths. Handed names
  // it cannot match, it gives every mutant every named file in the order of
  // their names, which grades alike and takes many times as long. So each file
  // here writes down that it was loaded: once by the lane's own unmutated run,
  // once by Stryker's, and then once per mutant whose run came to it. The
  // neighbour's path holds a named file's, and `bun test` reads a bare relative
  // path as a substring filter, so a name handed over bare loads it too.
  test("a mutant's run loads the files that cover it alone, and stops at the cheapest one that fails", async () => {
    await using kept = await scratch();
    const loads = join(kept.root, "loads");
    const noted = (file: string, suite: string) => ({
      [file]: `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(loads)}, ${JSON.stringify(`${file}\n`)});
${suite}`,
    });

    const verdict = await lane(
      [
        BEFORE,
        repo({
          "src/domain/pricing.ts": PRICING + WITH_FEE,
          ...noted("tests/a-covers-nothing.test.ts", COVERS_NOTHING),
          ...noted("tests/b-slow.test.ts", FEE_TEST.replaceAll("() => {", SLOWLY)),
          ...noted("tests/pricing.test.ts", FEE_TEST),
          ...noted("other/tests/pricing.test.ts", FEE_TEST),
        }),
      ],
      { tests: "tests/*.test.ts" },
    );

    expect(messages(verdict)).toEqual([]);
    const loaded = (await readFile(loads, "utf8")).trim().split("\n");
    const times = (file: string) => loaded.filter((one) => one === file).length;
    expect({
      coversNothing: times("tests/a-covers-nothing.test.ts"),
      slow: times("tests/b-slow.test.ts"),
      cheap: times("tests/pricing.test.ts"),
      neighbour: times("other/tests/pricing.test.ts"),
    }).toEqual({ coversNothing: 2, slow: 2, cheap: 2 + 4, neighbour: 0 });
  });

  test("a dirty baseline among the named files is refused by the file that failed", async () => {
    const verdict = await lane(
      [
        repo({ "src/domain/pricing.ts": PRICING, "tests/pricing.test.ts": TOTAL_TEST }),
        repo({
          "src/domain/pricing.ts": PRICING + WITH_FEE,
          "tests/pricing.test.ts": FEE_TEST,
          "tests/browser.test.ts": BROWSER_SPEC,
        }),
      ],
      { tests: "tests/*.test.ts", installed: false },
    );

    expect(messages(verdict)).toEqual([refusedBy("tests/browser.test.ts")]);
    expect(verdict.note).toBe("the named tests do not pass unmutated");
  });

  // A branch that breaks a named test and touches no domain file used to pass,
  // and the next branch to change a domain file met the red baseline with
  // nothing naming the test or the branch that broke it.
  test.each([
    [
      "a named test that fails a case",
      { "tests/pricing.test.ts": TOTAL_TEST.replace("toBe(300)", "toBe(301)") },
      "tests/pricing.test.ts",
    ],
    [
      "a named test that cannot load",
      { "tests/browser.test.ts": BROWSER_SPEC },
      "tests/browser.test.ts",
    ],
    // bun's JUnit report gives each describe a suite of its own under the
    // file's, with the same file and only its own count.
    [
      "a named test whose failing case sits in a describe block before a passing one",
      {
        "tests/pricing.test.ts": `import { describe, expect, test } from "bun:test";
import { total } from "../src/domain/pricing.ts";
describe("first", () => { test("charges for every unit", () => { expect(total(100, 3)).toBe(301); }); });
describe("second", () => { test("charges for one unit", () => { expect(total(100, 1)).toBe(100); }); });
`,
      },
      "tests/pricing.test.ts",
    ],
  ] as const)(
    "%s, on a branch that changed no domain file, is refused by its file",
    async (_, change, file) => {
      const verdict = await lane([BEFORE, { ...BEFORE, ...change }], {
        tests: "tests/*.test.ts",
        installed: false,
      });

      expect(messages(verdict)).toEqual([refusedBy(file)]);
      expect(verdict.note).toBe("the named tests do not pass unmutated");
    },
  );

  // A case that ends the process leaves bun no report, which names no file:
  // the refusal quotes what bun wrote rather than blaming every named file.
  test("a named run that ends before bun writes its report blames no file", async () => {
    const EXITS = `import { test } from "bun:test";

test("ends the process", () => {
  process.exit(1);
});
`;
    const verdict = await lane([BEFORE, { ...BEFORE, "tests/exits.test.ts": EXITS }], {
      tests: "tests/*.test.ts",
      installed: false,
    });

    expect(messages(verdict)).toEqual([
      containing(
        ": make the named tests pass as a plain `bun test` with every case allowed 60000 ms and no `.env` file read: run unmutated it exited 1 without a report naming a file that failed",
      ),
    ]);
    expect(verdict.note).toBe("the named tests do not pass unmutated");
  });

  // A developer's checkout holds a `.env` with real credentials, and bun loads
  // it, and the files beside it, into every test it runs from there.
  test("the named tests' unmutated run reads no .env file of the checkout's", async () => {
    const ENV_TEST = `import { expect, test } from "bun:test";

test("no name a .env file sets is in reach", () => {
  expect(process.env["FROM_ENV"]).toBeUndefined();
  expect(process.env["FROM_ENV_LOCAL"]).toBeUndefined();
  expect(process.env["FROM_ENV_TEST"]).toBeUndefined();
});
`;
    const verdict = await lane(
      [
        BEFORE,
        {
          ...BEFORE,
          ".env": "FROM_ENV=1\n",
          ".env.local": "FROM_ENV_LOCAL=1\n",
          ".env.test": "FROM_ENV_TEST=1\n",
          "tests/env.test.ts": ENV_TEST,
        },
      ],
      { tests: "tests/*.test.ts", installed: false },
    );

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toEqual(containing("the named tests pass unmutated"));
  });

  // What the lane's own unmutated run in the checkout cannot see is what
  // differs in Stryker's copy, and the refusal names those differences.
  test("named tests that pass in the checkout and fail in Stryker's copy are refused, naming what differs", async () => {
    const NEEDS_THE_EXAMPLE = `import { expect, test } from "bun:test";
import { total, withFee } from "../src/domain/pricing.ts";

if (!(await Bun.file(".env.example").exists())) throw new Error("the example env file is gone");

test("adds the fee", () => {
  expect(total(100, 3)).toBe(300);
  expect(withFee(100)).toBe(150);
});
`;
    const verdict = await lane(
      [
        repo({
          ".env.example": "NAME=\n",
          "src/domain/pricing.ts": PRICING,
          "tests/pricing.test.ts": NEEDS_THE_EXAMPLE,
        }),
        repo({
          ".env.example": "NAME=\n",
          "src/domain/pricing.ts": PRICING + WITH_FEE,
          "tests/pricing.test.ts": NEEDS_THE_EXAMPLE,
        }),
      ],
      { tests: "tests/*.test.ts" },
    );

    expect(messages(verdict)).toEqual([
      containing(
        "passed when the lane ran them unmutated in the checkout, so what failed is what differs in Stryker's copy: the sandbox holds no `.env*` file",
      ),
    ]);
    expect(verdict.note).toBe("the suite this run mutated does not pass unmutated");
  });

  // bun passes a test on any of its retried attempts, so a mutant would be
  // graded on whichever run passed; bun's --retry=0 does not outrank the
  // bunfig, so the lane refuses it, walked or named.
  test.each(["", "tests/*.test.ts"])(
    "a bunfig that retries failing tests is refused by name (mutation-tests %p)",
    async (tests) => {
      const verdict = await lane(
        [
          BEFORE,
          repo({
            "bunfig.toml": "[test]\nretry = 2\n",
            "src/domain/pricing.ts": PRICING + WITH_FEE,
            "tests/pricing.test.ts": FEE_TEST,
          }),
        ],
        { tests, installed: false },
      );

      expect(messages(verdict)).toEqual([
        "bunfig.toml: take `retry = 2` out of [test] in bunfig.toml, or run the retried suite outside the lane: bun retries a failing test that many times and passes it on any attempt, so a mutant would be graded on whichever run passed, and neither the runner nor bun's --retry=0 switches it off",
      ]);
      expect(verdict.note).toBe("the repo's bunfig retries failing tests");
    },
  );

  // Every rule the lane reads off bunfig.toml waits on reading it, so one that
  // cannot be read is refused as that, before any rule is named.
  test.each(["", "tests/*.test.ts"])(
    "a bunfig that cannot be read is refused as unreadable (mutation-tests %p)",
    async (tests) => {
      const verdict = await lane(
        [
          BEFORE,
          repo({
            "bunfig.toml": "[test\nretry = 2\n",
            "src/domain/pricing.ts": PRICING + WITH_FEE,
            "tests/pricing.test.ts": FEE_TEST,
          }),
        ],
        { tests, installed: false },
      );

      expect(messages(verdict)).toEqual([containing("bunfig.toml")]);
      expect(verdict.note).toBe("bunfig.toml cannot be read");
    },
  );

  // A move breaks a relative import and writes no line. Kills a lane that asks
  // which lines the branch wrote and so never runs the test it moved.
  test("a named test the branch only moved is run, and refused where the move broke it", async () => {
    const verdict = await lane(
      [
        repo({ "src/domain/pricing.ts": PRICING, "tests/pricing.test.ts": TOTAL_TEST }),
        repo({ "src/domain/pricing.ts": PRICING, "tests/unit/pricing.test.ts": TOTAL_TEST }),
      ],
      { tests: "tests/unit/pricing.test.ts", installed: false },
    );

    expect(verdict.note).toBe("the named tests do not pass unmutated");
    expect(messages(verdict)).toEqual([containing("tests/unit/pricing.test.ts")]);
  });

  test("a named test the branch changed that passes leaves nothing to mutate", async () => {
    const verdict = await lane(
      [
        BEFORE,
        {
          ...BEFORE,
          "tests/pricing.test.ts": TOTAL_TEST.replace("(100, 3)).toBe(300)", "(100, 4)).toBe(400)"),
        },
      ],
      { tests: "tests/*.test.ts", installed: false },
    );

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toBe(
      "no domain file changed — the named tests pass unmutated, and there is nothing to mutate; mutation-tests names 1 test file",
    );
  });

  test("a branch that changes no domain file still says how many tests are named", async () => {
    const verdict = await lane([BEFORE, { ...BEFORE, "README.md": "# a repo\n" }], {
      tests: "tests/pricing.test.ts",
      installed: false,
    });

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toEqual(containing("nothing to mutate; mutation-tests names 1 test file"));
  });

  // Each of these would leave a test the repo meant to run out of the run,
  // with a score published over the rest.
  test.each<[string, string, Record<string, string[]>, string | undefined, string]>([
    [
      "a pattern that matches no file",
      "tests/a.test.ts\ntests/nowhere/*.test.ts",
      { "tests/a.test.ts": ["tests/a.test.ts"], "tests/nowhere/*.test.ts": [] },
      undefined,
      "fix mutation-tests's `tests/nowhere/*.test.ts` so it names a test file",
    ],
    [
      "a pattern that matches only an installed package's file",
      "**/b.test.ts",
      { "**/b.test.ts": ["node_modules/b/b.test.ts"] },
      undefined,
      "fix mutation-tests's `**/b.test.ts` so it names a test file",
    ],
    [
      "a pattern that climbs out of the working directory",
      "../tests/a.test.ts",
      {},
      undefined,
      "write mutation-tests's `../tests/a.test.ts` relative to the working directory and inside it",
    ],
    [
      "an absolute pattern",
      "/tests/a.test.ts",
      {},
      undefined,
      "write mutation-tests's `/tests/a.test.ts` relative to the working directory and inside it",
    ],
    [
      "a blank line between patterns",
      "tests/a.test.ts\n  \ntests/a.test.ts",
      { "tests/a.test.ts": ["tests/a.test.ts"] },
      undefined,
      "delete the blank line 2 of mutation-tests",
    ],
    [
      "a named file bunfig.toml keeps bun from running, however it is spelled",
      "./tests/*.test.ts",
      { "./tests/*.test.ts": ["./tests/a.test.ts", "./tests/slow.test.ts"] },
      "bunfig.toml",
      "take tests/slow.test.ts out of mutation-tests, or `tests/slow.*` out of [test] pathIgnorePatterns",
    ],
  ])("%s is refused by name", (_, value, matched, file, says) => {
    const answer = testsFrom(value, new Map(Object.entries(matched)), {
      pathIgnorePatterns: ["tests/slow.*"],
    });

    expect<unknown>(answer).toEqual({
      problems: [{ ...(file === undefined ? {} : { file }), message: containing(says) }],
    });
  });

  // A pattern written from `./` scans to paths that keep the prefix, so a
  // file named both ways would be counted, and handed to bun, twice. The
  // newline a YAML block scalar ends with is the scalar's, not a blank line.
  test("the named files are each one path from the working directory, however a pattern spells it", async () => {
    await using dir = await scratch();
    for (const file of ["tests/b.test.ts", "tests/a.test.ts", "lib/c.test.ts"]) {
      await Bun.write(join(dir.root, file), "");
    }
    const value = "tests/b.test.ts\n./tests/*.test.ts\n";

    expect(testsFrom(value, matchedBy(dir.root, value), {})).toEqual({
      value: { kind: "named", files: ["tests/a.test.ts", "tests/b.test.ts"] },
    });
    expect(testsFrom("\n", matchedBy(dir.root, "\n"), {})).toEqual({ value: { kind: "walked" } });
  });

  test("a refused pattern ends the lane before anything runs", async () => {
    const verdict = await lane([BEFORE], { tests: "tests/nowhere.test.ts", installed: false });

    expect(messages(verdict)).toEqual([containing("so it names a test file")]);
    expect(verdict.note).toBe("mutation-tests does not name the tests it was meant to");
  });
});

/** The refusal of a named file that fails unmutated, under the default case limit. */
function refusedBy(file: string): string {
  return `${file}: make ${file} pass as a plain \`bun test\` of the files \`mutation-tests\` names, with every case allowed 60000 ms and no \`.env\` file read, or take it out of the patterns: run unmutated it failed, so no mutant can be graded against it`;
}
