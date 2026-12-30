/**
 * The lane end to end. A case that starts Stryker is here for what only a real
 * run answers: how Stryker resolves a name, what its report holds, what reaches
 * its copy of the project, and how it ends when it cannot finish. The rules the
 * lane decides by are functions, each graded in the suite of its own module.
 */
import { describe, expect, test } from "bun:test";
import { readdir, symlink } from "node:fs/promises";
import { join } from "node:path";

import { integer, nat, property, uniqueArray } from "fast-check";

import manifest from "../package.json";

import {
  baselineProblem,
  mutateEntries,
  mutationLane,
} from "../.github/actions/mutation-lane/mutation-lane.ts";
import { must } from "../narrowing.ts";
import { check } from "../property.ts";
import { containing } from "./matchers.ts";
import {
  BEFORE,
  BROWSER_SPEC,
  FEE_TEST,
  lane,
  laneIn,
  laneInput,
  messages,
  NODE_MODULES,
  OXLINTRC,
  PRICING,
  repo,
  started,
  TOTAL_TEST,
  WITH_FEE,
} from "./mutation-lane-fixture.ts";
import { history, scratch, type Tree, under, without } from "./tree.ts";

/** The same file with a branch the suite never reaches, so it starts carrying four mutants nothing catches. */
const PRICING_WITH_A_GAP = `export function total(cents: number, quantity: number): number {
  if (quantity > 10) return cents * quantity - 100;
  return cents * quantity;
}
`;

/** A function no test here reaches. */
const DOUBLE = `
export function double(cents: number): number {
  return cents * 2;
}
`;

/** Reaches the new function and asserts almost nothing about it, so its arithmetic mutant lives. */
const WEAK_FEE_TEST = FEE_TEST.replace(
  "expect(withFee(100)).toBe(150);",
  'expect(typeof withFee(100)).toBe("number");',
);

/** Stryker's own way of taking a mutant out of the run, carrying the reason every disable here owes. */
const DISABLED = `
// Stryker disable next-line all -- the fee is a product decision, not arithmetic
export const fee = (cents: number): number => cents + 50;
`;

/** A domain file that is all types, so Stryker finds nothing in it to mutate. */
const KIND = `export interface Kind {
  readonly name: string;
}
`;

/**
 * A module-level guard that ends the process, the shape a script-like domain
 * file gives a constant it cannot work without. The two mutants that make it
 * hold end the run on import, before any test runs and before bun prints a
 * verdict: static, and the one ungraded mutant nothing could have caught. A
 * guard that throws instead is not one: `@hughescr/stryker-bun-runner` reads a
 * test file that fails to load as a failing suite, and scores that mutant
 * caught.
 */
const GUARD = `const RATE = 21;
if (RATE < 0) process.exit(0);
`;

/** The branch the refusals below are asked about: one domain file, changed. */
const CHANGED = repo({ "src/domain/pricing.ts": PRICING + WITH_FEE });

/** What the lane says once a changed file has reached the run, in a checkout without the runner. */
const REACHED = "the mutation runner is not installed";

describe("a run of the mutation lane", () => {
  // `@hughescr/stryker-bun-runner` refuses a temp directory with an ancestor
  // other users may write to, and a umask of 002, Ubuntu's default for a login
  // with a group of its own, makes every new directory group-writable.
  test("holds the branch to its own lines, under a umask that leaves directories group-writable", async () => {
    await using checkout = await history(
      repo({ "src/domain/pricing.ts": PRICING_WITH_A_GAP, "tests/pricing.test.ts": TOTAL_TEST }),
      repo({
        "src/domain/pricing.ts": PRICING_WITH_A_GAP + WITH_FEE + DOUBLE,
        "tests/pricing.test.ts": WEAK_FEE_TEST,
      }),
    );
    await symlink(NODE_MODULES, join(checkout.root, "node_modules"));
    await using kept = await scratch();
    const summary = join(kept.root, "summary.md");
    const held = await readdir(checkout.root);

    const { said, status } = await started(checkout.root, { INPUT_STEP_SUMMARY: summary }, "002");

    // The gap above the branch's lines leaves four more undetected: a lane that
    // mutated the file whole would score them, and pay a run of the tests for each.
    const at = "::error file=src/domain/pricing.ts::write the";
    expect(said).toEqual([
      "::notice::mutation score 25.0%25 over the lines this branch wrote in 1 changed domain file",
      `${at} case that fails on \`cents - 50\` (ArithmeticOperator) at line 7: this branch wrote that line and the suite passes either way`,
      `${at} test that reaches line 10: this branch wrote it and nothing runs it, so \`{}\` (BlockStatement) in its place goes unnoticed`,
      `${at} test that reaches line 11: this branch wrote it and nothing runs it, so \`cents / 2\` (ArithmeticOperator) in its place goes unnoticed`,
    ]);
    expect(status).toBe(1);
    expect(await Bun.file(summary).text()).toEqual(containing("| Undetected | 3 |"));
    expect(await Bun.file(summary).text()).toEqual(containing("| Mutants made | 4 |"));
    expect(await readdir(checkout.root)).toEqual(held);
  });

  // Stryker resolves every `mutate` entry as a glob, and `[id]` is the filename
  // every router in this house produces: unescaped it resolves to nothing. A
  // path that opens with `!` it takes for an exclusion, and says nothing of it.
  // Either way the file had no mutants, which reads as nothing wrong.
  test("mutates a file whose name is a glob pattern, and one whose path opens with an exclamation mark", async () => {
    const before = {
      ...BEFORE,
      ".oxlintrc.json": OXLINTRC.replace('"src/domain"', '["src/domain","!domain"]'),
      "!domain/kind.ts": KIND,
    };
    const fee = WITH_FEE.trimStart();
    const verdict = await lane([
      before,
      { ...before, "src/domain/[id].ts": fee, "!domain/fee.ts": fee },
    ]);

    expect(messages(verdict)).toEqual([
      containing("!domain/fee.ts: write the test that reaches line 1"),
      containing("!domain/fee.ts: write the test that reaches line 2"),
      containing("src/domain/[id].ts: write the test that reaches line 1"),
      containing("src/domain/[id].ts: write the test that reaches line 2"),
    ]);
  });

  // The residue of the same crossing: a set in braces has no working escape,
  // so the lane reads Stryker's own report of what it could not resolve rather
  // than trusting the escape to have covered everything.
  test("names a file Stryker cannot resolve rather than passing it over", async () => {
    const verdict = await lane([
      BEFORE,
      { ...BEFORE, "src/domain/{a,b}.ts": WITH_FEE.trimStart() },
    ]);

    expect(messages(verdict)).toEqual([
      containing("rename src/domain/{a,b}.ts so its name carries no glob character"),
    ]);
    expect(verdict.note).toBe("a changed file never reached the run");
  });

  // The words Stryker's own report uses for a disabled mutant and for one that
  // ended the run as the file loaded: the verdict's cases are written in them.
  // The reason stands in no report, since Stryker reads one only after a colon.
  test("reads a disabled mutant and one that ended the run on import out of Stryker's report, and the reason out of the source", async () => {
    const verdict = await lane([
      repo({ "src/domain/pricing.ts": PRICING, "tests/pricing.test.ts": TOTAL_TEST }),
      repo({
        "src/domain/pricing.ts": GUARD + PRICING + WITH_FEE + DISABLED,
        "tests/pricing.test.ts": FEE_TEST,
      }),
    ]);

    // What the guard's other mutants leave alive, and nothing of the disabled line.
    expect(messages(verdict)).toEqual(Array.from({ length: 3 }, () => containing("line 2")));
    expect(verdict.note).toBe(
      "mutation score 40.0% over the lines this branch wrote in 1 changed domain file, 2 mutants taken out by a `Stryker disable`, 2 of them on this branch's own lines",
    );
    expect(verdict.table).toEqual(
      containing("- `src/domain/pricing.ts:11` `the fee is a product decision, not arithmetic`"),
    );
    expect(verdict.table).toEqual(containing("| Not graded | 2 |"));
  });

  // Stryker reads a directive where it enters the statement holding it, and it
  // enters none outside the lines it is asked for. The `restore` here stands
  // inside a function the branch did not touch: unread, the branch's own line
  // stays disabled from the head of the file, and its missing test unsaid.
  test("holds the branch to a line that a directive inside another's function puts back in the run", async () => {
    const disabled = `// Stryker disable all -- the table below is wording
export const NAMES = ["a", "b"];
export function named(at: number): string {
  if (at > 1) {
    // Stryker restore all
    return "none";
  }
  return "one";
}
`;
    const verdict = await lane([
      repo({ "src/domain/pricing.ts": disabled + PRICING, "tests/pricing.test.ts": TOTAL_TEST }),
      repo({
        "src/domain/pricing.ts": disabled + PRICING + WITH_FEE,
        "tests/pricing.test.ts": WEAK_FEE_TEST,
      }),
    ]);

    expect(messages(verdict)).toEqual([containing("`cents - 50` (ArithmeticOperator)")]);
  });

  // What Stryker's copy of a project has to keep and to leave out, on a project
  // below the git root, whose paths `git diff` answers from the root. The suite
  // reaches its domain only through a tsconfig `paths` alias, since the lane
  // names no tsconfig and the copy keeps the repo's own. The checkout's `.env`
  // holds real credentials on a developer's machine, and bun loads one from the
  // directory it runs in. And the bunfig keeps a browser suite out of the walk,
  // as the lane's own diagnostic asks for.
  test("grades a project below the git root by its own tsconfig and bunfig, with no .env in reach", async () => {
    const ENV_TEST = `
test("no credential is in reach", async () => {
  expect(process.env["LANE_SECRET"]).toBeUndefined();
  expect(await Bun.file(".env").exists()).toBe(false);
});
`;
    const project = (source: string, suite: string): Tree => ({
      ".gitignore": "node_modules\n",
      ...under(
        "app",
        repo({
          ".env": "LANE_SECRET=from-the-checkout\n",
          "bunfig.toml": '[test]\npathIgnorePatterns = ["e2e/**"]\n',
          "e2e/pages.spec.ts": BROWSER_SPEC,
          "tsconfig.json": JSON.stringify({
            extends: "./tsconfig.base.json",
            compilerOptions: { types: ["bun"], paths: { "~/*": ["./src/*"] } },
            include: ["src/**/*.ts", "tests/**/*.ts"],
          }),
          "src/domain/pricing.ts": source,
          "tests/pricing.test.ts": suite.replace("../src/domain/", "~/domain/") + ENV_TEST,
        }),
      ),
    });
    await using checkout = await history(
      project(PRICING, TOTAL_TEST),
      project(PRICING + WITH_FEE, FEE_TEST),
    );
    const root = join(checkout.root, "app");
    await symlink(NODE_MODULES, join(root, "node_modules"));

    const verdict = await mutationLane(laneInput(root));

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toBe(
      "mutation score 100.0% over the lines this branch wrote in 1 changed domain file",
    );
  });

  test("passes a changed file that carries no mutants, and says so", async () => {
    const verdict = await lane([BEFORE, { ...BEFORE, "src/domain/kind.ts": KIND }]);

    expect(verdict).toEqual({
      note: "the lines this branch wrote in 1 changed domain file held no mutants",
      problems: [],
    });
  });

  // Stryker's default puts its copy of the project in the checkout and cleans
  // it only after a run that finished. The log is whole here, so it is where
  // an option Stryker does not know, and so ignores, would be named: a clock
  // under a wrong name is a clock at its default.
  test("reports what a run that cannot finish wrote, and leaves nothing in the checkout", async () => {
    await using checkout = await laneIn([
      BEFORE,
      repo({
        "src/domain/pricing.ts": `${PRICING}export function broken(: number {\n`,
        "tests/pricing.test.ts": TOTAL_TEST,
      }),
    ]);
    const { verdict } = checkout;

    expect(messages(verdict)).toEqual([containing("fix what the run reported above")]);
    expect(verdict.log).toEqual(containing("Stryker"));
    expect(verdict.log).not.toEqual(containing("Unknown stryker config option"));
    expect(verdict.table).toBeUndefined();
    const held = await readdir(checkout.root);
    expect(held).not.toContain(".stryker-tmp");
    expect(held).not.toContain("reports");
  });

  // Measured on a consuming repo: two Playwright specs in the tree throw the
  // moment `bun test` loads them, every mutant came back errored, and the lane
  // passed.
  test("refuses a suite that fails unmutated before anything is read off the report", async () => {
    const tree = { "e2e/pages.spec.ts": BROWSER_SPEC, "tests/pricing.test.ts": FEE_TEST };
    const verdict = await lane([
      repo({ ...tree, "src/domain/pricing.ts": PRICING }),
      repo({ ...tree, "src/domain/pricing.ts": PRICING + WITH_FEE }),
    ]);

    // The stderr the runner kept is what names the file that would not load.
    expect(messages(verdict)).toEqual([containing("e2e/pages.spec.ts")]);
    expect(verdict.note).toBe("the suite this run mutated does not pass unmutated");
    expect(verdict.log).toEqual(containing("Something went wrong in the initial test run"));
    expect(verdict.table).toBeUndefined();
  });
});

describe("what the runner logs of a suite that fails unmutated", () => {
  // The two forms `@hughescr/stryker-bun-runner` 1.6.0's source writes. The
  // first is a warning on a run that goes on to a report, so a lane that reads
  // only the second publishes a score over a suite that was already failing.
  const WARNED = `12:00:00 (1) WARN BunTestRunner Bun exited with code 1 and its console output reported 1 failed test(s), but no failing test could be identified from inspector or console data. An unhandled error firing between tests (e.g. a rejected fire-and-forget promise) is a likely cause. Last 500 chars of stderr:
error: late rejection in tests/late.test.ts`;
  const ENDED = `12:00:00 (1) ERROR BunTestRunner stryker-bun-runner: dry run data-completeness check failed — bun's console summary reported 1 failing test(s), but none of them could be attributed to an individual test — a spec file failed to load. Last 500 chars of stderr:
error: tests/late.test.ts would not load. Completing this dry run would drop it.`;

  test.each([
    ["the warning of a run that went on", WARNED, "`error: late rejection in tests/late.test.ts`"],
    ["the error of a run that ended", ENDED, "`error: tests/late.test.ts would not load`"],
  ])("%s is quoted, and no more of the log", (_, wrote, kept) => {
    const walked = baselineProblem(wrote, { kind: "walked" })?.message;
    expect(walked).toEqual(
      containing(`What the runner kept of that run's stderr: ${kept}. The run`),
    );
    expect(walked).toEqual(containing("so the usual cause is"));
    expect(walked).toEqual(containing("`[test] pathIgnorePatterns`"));

    const named = baselineProblem(wrote, { kind: "named", files: ["tests/a.test.ts"] })?.message;
    expect(named).toEqual(
      containing(`${kept}. The 1 test file \`mutation-tests\` names passed when the lane ran them`),
    );
  });

  test("a clean run's log says nothing of the suite", () => {
    const wrote = "12:00:00 (1) INFO DryRunExecutor Initial test run succeeded. Ran 1 tests.\n";
    expect(baselineProblem(wrote, { kind: "walked" })).toBeUndefined();
  });
});

describe("the mutation lane short of a run", () => {
  // The commit's files, asked of git by the pattern the layer rule means: a
  // single wildcard stops at a slash, where a bare pathspec would cross it.
  test.each([
    ["in a project the pattern names", "apps/api/src/domain/fee.ts", REACHED],
    ["beside a project's domain", "apps/api/src/lib/fee.ts", "no domain file changed"],
    [
      "in a project nested deeper than the pattern",
      "apps/group/api/src/domain/fee.ts",
      "no domain file changed",
    ],
    [
      "that is a fixture in the domain",
      "apps/api/src/domain/fee.fixture.ts",
      "no domain file changed",
    ],
  ])("a file changed %s", async (_, file, note) => {
    // README asks a repo to write the reason for an override beside it, so the
    // declaration arrives in a dialect JSON.parse refuses.
    const elements = OXLINTRC.replace("src/domain", "apps/*/src/domain");
    const before = {
      ...repo({ "apps/api/src/domain/pricing.ts": PRICING }),
      ".oxlintrc.json": `{\n  // the domain core is pure\n${elements.slice(1)}`,
    };
    const verdict = await lane([before, { ...before, [file]: WITH_FEE.trimStart() }], {
      installed: false,
    });

    expect(verdict.note).toEqual(containing(note));
  });

  // The crossing out of git: a path holding a control character is C-quoted in
  // the diff header, so the `+++ b/` line never matches and the file left the
  // change set without a word.
  test("a changed file git could not name plainly is refused", async () => {
    const quoted = "src/domain/o\td.ts";
    const verdict = await lane([BEFORE, { ...BEFORE, [quoted]: WITH_FEE.trimStart() }], {
      installed: false,
    });

    expect(messages(verdict)).toEqual([containing("so git can name it plainly")]);
    expect(verdict.note).toBe("a changed file could not be named");
  });

  test("a repo whose config names no domain is told which element to write", async () => {
    const verdict = await lane([BEFORE, { ...CHANGED, ".oxlintrc.json": "{}" }], {
      installed: false,
    });
    expect(messages(verdict)).toEqual([
      containing(".oxlintrc.json: declare the pure domain as a boundaries element"),
    ]);
    expect(verdict.note).toBe("the pure domain is not declared");
  });

  // Not this gate's diagnostic to write: the repo contract already grades that
  // file, and a second gate paraphrasing it is a second thing to keep true.
  test("a repo with no oxlint config at all gets the answer that file's reader gives", async () => {
    const verdict = await lane([BEFORE, without(CHANGED, ".oxlintrc.json")], { installed: false });
    expect(messages(verdict)).toEqual([".oxlintrc.json: .oxlintrc.json is missing"]);
  });

  // Read back out of this repo's manifest rather than written out here, because
  // the versions the diagnostic names are a claim about an install: the one the
  // suite symlinks in, and so the only pair the lane is ever run against. A
  // diagnostic that states its own copy of a version sends every consuming repo
  // to a version this lane never ran once the manifest moves, and fails here.
  test("a repo without the runner installed is told which packages to declare", async () => {
    const pins = manifest.devDependencies;
    const verdict = await lane([BEFORE, CHANGED], { installed: false });

    expect(messages(verdict)).toEqual([
      `package.json: add @stryker-mutator/core@${pins["@stryker-mutator/core"]} and @hughescr/stryker-bun-runner@${pins["@hughescr/stryker-bun-runner"]} to devDependencies — the lane runs the repo's own install, so those are the versions it runs`,
    ]);
  });

  test("a base ref this checkout does not carry is refused, not read as nothing to mutate", async () => {
    await using checkout = await history(BEFORE);
    const verdict = await mutationLane(
      laneInput(checkout.root, { event: { baseRef: "release", before: "" } }),
    );

    expect(messages(verdict)).toEqual([containing("is not in this checkout")]);
  });

  test("a domain file this branch deleted is not a file to mutate", async () => {
    const verdict = await lane([BEFORE, repo({ "README.md": "# a repo\n" })], {
      installed: false,
    });

    expect(verdict).toEqual({ note: containing("no domain file changed"), problems: [] });
  });

  // Stryker has nothing to be asked for, and asked for nothing it mutates what
  // its own default names.
  test("a branch that only took lines out of a domain file is told there is nothing to mutate", async () => {
    const verdict = await lane(
      [
        repo({ "src/domain/pricing.ts": PRICING + WITH_FEE }),
        repo({ "src/domain/pricing.ts": PRICING }),
      ],
      { installed: false },
    );

    expect(verdict).toEqual({
      note: "this branch wrote no line in 1 changed domain file, so there is nothing to mutate",
      problems: [],
    });
  });
});

describe("what Stryker is asked to mutate of a file", () => {
  // The rule stated twice: a mutant is made where one range holds all of it, and
  // it is the branch's where the branch wrote every line it spans. Kills a run
  // split or joined at the wrong line, which leaves a mutant of the branch's own
  // out of the run, where nobody reads that its test is missing.
  test("a range holds exactly the mutants whose every line the branch wrote", () => {
    const line = integer({ min: 1, max: 12 });
    check(
      property(uniqueArray(line), line, nat(4), (wrote, from, more) => {
        const to = from + more;
        const ranges = mutateEntries("src/domain/fee.ts", new Set(wrote), false).map((entry) => {
          const [, first, last] = must(/^src\/domain\/fee\.ts:(\d+)-(\d+)$/u.exec(entry));
          return { first: Number(first), last: Number(last) };
        });
        const spans = Array.from({ length: more + 1 }, (_, at) => from + at);

        expect(ranges.some(({ first, last }) => first <= from && to <= last)).toBe(
          spans.every((each) => wrote.includes(each)),
        );
      }),
    );
  });

  test.each([
    ["a name that is a glob", "src/domain/[id].ts", [3], false, "src/domain/[[]id[]].ts"],
    ["a name no escape can express", "src/domain/{a,b}.ts", [3], false, "src/domain/{a,b}.ts"],
    ["a path that opens as an exclusion", "!domain/fee.ts", [3], false, "./!domain/fee.ts"],
    ["a directive in the file", "src/domain/fee.ts", [3], true, "src/domain/fee.ts"],
    ["a directive's end taken out", "src/domain/fee.ts", [], true, "src/domain/fee.ts"],
  ])("a file is asked for whole for %s", (_, file, lines, disables, entry) => {
    expect(mutateEntries(file, new Set(lines), disables)).toEqual([entry]);
  });
});
