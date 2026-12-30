import { describe, expect, test } from "bun:test";

import { GRACE_MS } from "../.github/actions/mutation-lane/child.ts";
import {
  caseLimitFrom,
  endedProblem,
  LONGEST_CASE_LIMIT_MS,
  RUN_DEADLINE_MS,
  strykerConfig,
} from "../.github/actions/mutation-lane/mutation-lane.ts";
import { record } from "../.github/actions/_lib/gate.ts";
import { STATIC, textAt } from "./check-workflow.ts";
import { containing } from "./matchers.ts";
import { BEFORE, lane, messages, repo } from "./mutation-lane-fixture.ts";

/** A domain function whose one branch takes a minute to wait out, which no hit limit of Stryker's counts. */
const PAUSE = `export function pause(waiting: number): number {
  return waiting > 0 ? 60_000 : 0;
}
`;

const PAUSE_TEST = `import { expect, test } from "bun:test";
import { pause } from "../src/domain/pause.ts";

test("nobody waiting is no pause", async () => {
  await Bun.sleep(pause(0));
  expect(pause(0)).toBe(0);
});
`;

/**
 * A loop one of whose mutants never ends. Stryker counts how often a mutant
 * runs and ends that one as a timeout at its hit limit, which the runner
 * honours since 1.6.0, before any clock fires.
 */
const COUNTDOWN = `export function countdown(from: number): number {
  let left = from;
  while (left > 0) left -= 1;
  return left;
}
`;

const COUNTDOWN_TEST = `import { expect, test } from "bun:test";
import { countdown } from "../src/domain/countdown.ts";

test("counts down to nothing", () => {
  expect(countdown(3)).toBe(0);
});
`;

describe("the clocks a mutation run keeps", () => {
  // What `check.yml` gives the step is what kills the lane without a word, so
  // the lane's own end, its grace included, comes first.
  test("the lane ends its own run inside the time check.yml gives the step", () => {
    const steps = STATIC["steps"];
    const step = (Array.isArray(steps) ? steps : [])
      .map((each) => record(each))
      .find((each) => textAt(each, "uses").includes("/mutation-lane@"));

    expect({ deadline: RUN_DEADLINE_MS, grace: GRACE_MS }).toEqual({
      deadline: 9 * 60_000,
      grace: 5_000,
    });
    expect(RUN_DEADLINE_MS + GRACE_MS).toBeLessThan(Number(step?.["timeout-minutes"]) * 60_000);
  });

  // Each of these clocks, left at its default, ended a mutant that was slow and
  // finished: bun's five seconds failed the case, which reads as a kill, and
  // Stryker's five reported a timeout, which counts as caught, so a survivor
  // on the branch's own line passed. The other two bound the unmutated run,
  // which a suite longer than ten seconds or five minutes would not survive.
  // That Stryker knows every option by these names is asserted where a real run
  // prints its whole log, in `mutation-lane.test.ts`.
  test("every clock of a run follows the case limit or the run's deadline, and none its default", () => {
    const config = strykerConfig(["src/a.ts"], "r.json", "sandbox", { kind: "walked" }, 7, 180_000);

    expect(config).toMatchObject({
      timeoutMS: 7,
      dryRunTimeoutMinutes: 3,
      bun: { timeout: 180_000, bunArgs: ["--timeout=7"] },
    });
  });

  // Stryker waits on its deadline for a mutant, 1.5 times what its tests took
  // plus the case limit, with Node's setTimeout, which fires any delay above
  // 2147483647 ms after 1 ms: at a limit that large every covered mutant came
  // back caught by timing out.
  test("the longest case limit keeps Stryker's deadline for a mutant inside Node's timers", () => {
    expect(caseLimitFrom(String(LONGEST_CASE_LIMIT_MS))).toBe(540_000);
    expect(1.5 * RUN_DEADLINE_MS + LONGEST_CASE_LIMIT_MS).toBeLessThan(2_147_483_647);
  });

  test("a case limit left empty is a minute", () => {
    expect(caseLimitFrom("")).toBe(60_000);
  });

  // A mutant that hangs is caught by timing out, which the score counts as
  // caught and the note says it did: a score that rests on timeouts is one a
  // reader can see resting on them. The case limit given is what Stryker's
  // deadline is built from, so a hang its hit limit missed would cost about a
  // second here rather than the default minute.
  test("a mutant that hangs is caught by timing out, and the note says how many were", async () => {
    const verdict = await lane(
      [
        BEFORE,
        repo({
          ...BEFORE,
          "src/domain/countdown.ts": COUNTDOWN,
          "tests/countdown.test.ts": COUNTDOWN_TEST,
        }),
      ],
      { caseTimeout: "1000" },
    );

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toBe(
      "mutation score 100.0% over the lines this branch wrote in 1 changed domain file, 1 of the 5 caught by timing out",
    );
    expect(verdict.table).toEqual(containing("| Caught by timing out | 1 |"));
  });

  test("the case limit reaches every named test the run makes", async () => {
    const SLOW_TEST = `import { expect, test } from "bun:test";
import { total } from "../src/domain/pricing.ts";

test("charges for every unit, slowly", async () => {
  await Bun.sleep(3_000);
  expect(total(100, 3)).toBe(300);
});
`;
    const verdict = await lane([BEFORE, repo({ ...BEFORE, "tests/slow.test.ts": SLOW_TEST })], {
      tests: "tests/*.test.ts",
      caseTimeout: "1000",
      installed: false,
    });

    expect(messages(verdict)).toEqual([
      "tests/slow.test.ts: make tests/slow.test.ts pass as a plain `bun test` of the files `mutation-tests` names, with every case allowed 1000 ms and no `.env` file read, or take it out of the patterns: run unmutated it failed, so no mutant can be graded against it",
    ]);
  });

  // The cap is the run's deadline: a case allowed longer than the whole run is
  // allowed nothing more, and it keeps Stryker's timers inside Node's.
  test.each([
    "0",
    "-5",
    "1.5",
    "a minute",
    String(LONGEST_CASE_LIMIT_MS + 1),
    "2147483648",
    "0x10",
    "1e3",
    " 60000",
    "60000\n",
  ])("a case limit written as %p is refused rather than guessed at", (caseTimeout) => {
    expect(() => caseLimitFrom(caseTimeout)).toThrow("write it as a whole number of milliseconds");
  });

  // bun's case limit cannot end a case that never yields, so without a clock
  // of the lane's own the step ran until GitHub killed it, with no note.
  test("named tests that never finish unmutated are ended at the run's deadline, and said so", async () => {
    const HANGING_TEST = `import { test } from "bun:test";

test("never yields", () => {
  for (;;) {}
});
`;
    const verdict = await lane([BEFORE, repo({ ...BEFORE, "tests/hangs.test.ts": HANGING_TEST })], {
      tests: "tests/*.test.ts",
      installed: false,
      runDeadline: 1_500,
    });

    expect(messages(verdict)).toEqual([
      containing(
        "make the named tests finish as a plain `bun test` inside the lane's 1500 ms: run unmutated they were still running when the lane ended them",
      ),
    ]);
    expect(verdict.note).toBe("the named tests did not finish unmutated");
  });

  // A slow mutant holds a worker for up to one case limit, so a file of them
  // can outlast the step; the lane ends the run at its own deadline and says
  // what to lower, rather than leaving GitHub to kill the step.
  test("a mutation run that outlasts the run's deadline is ended and refused, naming the case limit", async () => {
    const verdict = await lane(
      [
        BEFORE,
        repo({
          ...BEFORE,
          "src/domain/pause.ts": PAUSE,
          "tests/pause.test.ts": PAUSE_TEST,
        }),
      ],
      { runDeadline: 3_000 },
    );

    expect(messages(verdict)).toEqual([
      containing("the lane ended the mutation run at its deadline of 3000 ms"),
    ]);
    expect(verdict.note).toBe("the mutation run did not finish before the lane's deadline");
  });

  // What the refusal of a run the deadline ended advises turns on Stryker's own
  // count, in the line its progress reporter writes (`render()` in
  // progress-append-only-reporter.js): mutants that timed out held it; none
  // timed out, it was long.
  test.each([
    [
      "with mutants that timed out",
      "Mutation testing 40% (elapsed: ~8m, remaining: ~12m) 40/100 tested (3 survived, 2 timed out)\n",
      ["lower `mutation-case-timeout`", "`40/100 tested (3 survived, 2 timed out)`"],
    ],
    [
      "with none that timed out",
      "Mutation testing 40% (elapsed: ~8m, remaining: ~12m) 40/100 tested (3 survived, 0 timed out)\n",
      ["change fewer domain files in one branch", "the run was long rather than stuck"],
    ],
    [
      "before any progress line",
      "INFO ProjectReader Found 1 of 4 file(s) to be mutated.\n",
      [
        "whether mutants hung cannot be told",
        "lower `mutation-case-timeout`",
        "change fewer domain files",
      ],
    ],
  ])("a run the deadline ended %s is advised by what Stryker counted", (_, wrote, said) => {
    const { message } = endedProblem(wrote, "9 minutes", 60_000);
    for (const part of said) expect(message).toEqual(containing(part));
    expect(message).not.toEqual(containing("%"));
  });
});
