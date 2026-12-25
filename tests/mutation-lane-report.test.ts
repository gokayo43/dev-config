import { describe, expect, test } from "bun:test";
import {
  type Arbitrary,
  array,
  boolean,
  constant,
  constantFrom,
  double,
  integer,
  nat,
  oneof,
  option,
  property,
  record,
  subarray,
  uniqueArray,
} from "fast-check";

import type { Directive, Verdict } from "../.github/actions/_lib/gate.ts";
import { verdict } from "../.github/actions/mutation-lane/report.ts";
import type { Tests } from "../.github/actions/mutation-lane/tests.ts";
import { must } from "../narrowing.ts";
import { check } from "../property.ts";
import { containing } from "./matchers.ts";

/**
 * Small pools, so that two mutants differing in exactly one field are common.
 * Two files differ in case alone, where code unit order and a collation
 * disagree, and one line has two digits, where an order by text and an order
 * by number disagree.
 */
const FILES = ["src/b.ts", "src/B.ts", "src/a.ts"];
const MUTATORS = ["ConditionalExpression", "EqualityOperator"];
const REPLACEMENTS = ["true", "false", "a <= 0"];
const STATUSES = [
  "Killed",
  "Survived",
  "NoCoverage",
  "CompileError",
  "RuntimeError",
  "Timeout",
  "Ignored",
  "Pending",
];
/** The two statuses a mutant on a line the branch wrote is listed under. */
const LISTED = ["Survived", "NoCoverage"];
const LINES = Array.from({ length: 12 }, (_, index) => index + 1);

/** A mutant as Stryker's report holds it, with its place in the shuffled report. */
interface Mutant {
  readonly rank: number;
  readonly from: number;
  readonly span: number;
  readonly mutatorName: string;
  readonly replacement: string;
  readonly status: string;
  readonly static: boolean;
}

/** One file of a generated report, with its place in the shuffled one and the lines the branch wrote in it. */
interface ReportFile {
  readonly name: string;
  readonly rank: number;
  readonly mutants: readonly Mutant[];
  readonly wrote: readonly number[];
}

/**
 * Every line a mutant can start on is in `LINES`, and so is every line it can
 * end on, so a file whose branch wrote all of `LINES` owns all its mutants.
 */
function mutantOf(status: Arbitrary<string>): Arbitrary<Mutant> {
  return record({
    rank: nat(),
    from: constantFrom(1, 2, 10),
    span: integer({ min: 0, max: 1 }),
    mutatorName: constantFrom(...MUTATORS),
    replacement: constantFrom(...REPLACEMENTS),
    status,
    static: boolean(),
  });
}

function reportOf(
  mutant: Arbitrary<Mutant>,
  wrote: Arbitrary<readonly number[]>,
): Arbitrary<ReportFile[]> {
  return uniqueArray(
    record({
      name: constantFrom(...FILES),
      rank: nat(),
      mutants: array(mutant, { maxLength: 8 }),
      wrote,
    }),
    { selector: (each) => each.name, maxLength: FILES.length },
  );
}

/**
 * Every status the report schema names, weighted toward the two that list a
 * finding, since a report holding a non-static `RuntimeError` or `Pending` is
 * refused before anything is listed; and lines written as every line or any
 * subset of them, so some mutants are the branch's own and some are not.
 */
const anyReport = reportOf(
  mutantOf(
    oneof(
      { arbitrary: constantFrom(...LISTED), weight: 4 },
      { arbitrary: constantFrom(...STATUSES), weight: 1 },
    ),
  ),
  oneof({ arbitrary: constant(LINES), weight: 3 }, { arbitrary: subarray(LINES), weight: 1 }),
);

/** A report every mutant of which is listed: a listed status, on lines the branch wrote. */
const listedReport = reportOf(mutantOf(constantFrom(...LISTED)), constant(LINES));

const tests = constantFrom<Tests>(
  { kind: "walked" },
  { kind: "named", files: ["tests/a.test.ts"] },
);

/** The report's text, as Stryker would write it with its files and mutants in this order. */
function text(files: readonly ReportFile[]): string {
  return JSON.stringify({
    files: Object.fromEntries(
      files.map(({ name, mutants }) => [
        name,
        {
          mutants: mutants.map(
            ({ from, span, mutatorName, replacement, status, static: atLoad }) => ({
              location: {
                start: { line: from, column: 1 },
                end: { line: from + span, column: 2 },
              },
              mutatorName,
              replacement,
              status,
              static: atLoad,
            }),
          ),
        },
      ]),
    ),
  });
}

/** The same files and mutants in the order their ranks give, which is any order. */
function shuffled(files: readonly ReportFile[]): ReportFile[] {
  return files
    .toSorted((a, b) => a.rank - b.rank)
    .map((file) => ({
      ...file,
      mutants: file.mutants.toSorted((a, b) => a.rank - b.rank),
    }));
}

/** No changed file holds a `Stryker disable`. */
const NO_DISABLES: ReadonlyMap<string, readonly Directive[]> = new Map();

function changedIn(files: readonly ReportFile[]): Map<string, Set<number>> {
  return new Map(files.map(({ name, wrote }) => [name, new Set(wrote)]));
}

/**
 * Code unit order, as the gate's page states it. The model's own rather than
 * the gate's `byCodeUnit`, so a wrong order there cannot pass both.
 */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * What a reader can see of one listed finding: file, first line, mutator,
 * replacement and status, the fields its summary line prints. The last line is
 * printed nowhere, so it decides only where a finding sits.
 */
type Seen = readonly [
  file: string,
  line: number,
  mutator: string,
  replacement: string,
  status: string,
];

const SUMMARY_LINE = /^- `([^`]+):(\d+)` (\S+) → `([^`]*)` \((\w+)\)$/u;

/** A report holding no mutant has no score, and so no table. */
function summaryLines({ table = "" }: Verdict): Seen[] {
  return table.split("\n").flatMap((line) => {
    const found = SUMMARY_LINE.exec(line);
    return found === null
      ? []
      : [
          [
            must(found[1]),
            Number(found[2]),
            must(found[3]),
            must(found[4]),
            must(found[5]),
          ] as const,
        ];
  });
}

/** The file, line, replacement and mutator of every problem naming a mutant, in the order the step prints them. */
function problemsSeen({ problems }: Verdict): (readonly [string, number, string, string])[] {
  return problems.flatMap(({ file, message }) => {
    if (file === undefined) return [];
    const line = must(/line (\d+)/u.exec(message));
    const swap = must(/`([^`]*)` \((\w+)\)/u.exec(message));
    return [[file, Number(line[1]), must(swap[1]), must(swap[2])] as const];
  });
}

// The listing is a function of the set of findings: the same report with its
// files and each file's mutants in another order gives the same verdict,
// problems, table and note alike. Kills a listing in the report's order, which
// Stryker sets by when each mutant finished, and a sort by a key that leaves
// out a field the output shows, which ties two mutants differing only in that
// field and lists them in the report's order. The last assertion, that the
// floor's problem comes after every finding, kills one put anywhere else.
test("the findings are listed in one order whatever order the report holds them in", () => {
  check(
    property(
      anyReport,
      option(double({ min: 0, max: 1, noNaN: true }), { nil: undefined }),
      tests,
      (files, bound, run) => {
        const changed = changedIn(files);
        const listed = verdict(text(files), changed, NO_DISABLES, bound, run, "log");

        expect(verdict(text(shuffled(files)), changed, NO_DISABLES, bound, run, "log")).toEqual(
          listed,
        );
        expect(listed.problems.slice(0, -1).filter(({ file }) => file === undefined)).toEqual([]);
      },
    ),
  );
});

// The order the gate's page states: by file, first line, last line, mutator,
// replacement and status, text by code unit. The model sorts the generated
// mutants by that key, and the step's summary lines and its problems must both
// follow it. Kills an order that leaves out the last line, which no output
// shows and so the property above cannot see; one that compares the fields in
// another priority; one that collates text where code units decide (`src/B.ts`
// before `src/a.ts`); and one that compares lines as text (`10` before `2`).
test("the findings are listed by file, first line, last line, mutator, replacement and status", () => {
  check(
    property(listedReport, tests, (files, run) => {
      const listed = verdict(text(files), changedIn(files), NO_DISABLES, undefined, run, "log");

      const expected = files
        .flatMap(({ name, mutants }) => mutants.map((mutant) => ({ name, ...mutant })))
        .toSorted(
          (a, b) =>
            byCodeUnit(a.name, b.name) ||
            a.from - b.from ||
            a.span - b.span ||
            byCodeUnit(a.mutatorName, b.mutatorName) ||
            byCodeUnit(a.replacement, b.replacement) ||
            byCodeUnit(a.status, b.status),
        );
      expect(summaryLines(listed)).toEqual(
        expected.map(({ name, from, mutatorName, replacement, status }) => [
          name,
          from,
          mutatorName,
          replacement,
          status,
        ]),
      );
      expect(problemsSeen(listed)).toEqual(
        expected.map(({ name, from, mutatorName, replacement }) => [
          name,
          from,
          replacement,
          mutatorName,
        ]),
      );
    }),
  );
});

/** One file the branch changed, which wrote its lines 5 and 6 and no other. */
const FILE = "src/domain/pricing.ts";
const CHANGED = new Map([[FILE, new Set([5, 6])]]);

/** A mutant on one line, unless its span says two. */
function on(from: number, status: string, more: Partial<Mutant> = {}): Mutant {
  const mutatorName = "ArithmeticOperator";
  return {
    rank: 0,
    from,
    span: 0,
    mutatorName,
    replacement: "a - b",
    status,
    static: false,
    ...more,
  };
}

const AT_LOAD = { static: true };

/** The verdict on a walked run's report of `FILE`. */
function judged(
  mutants: readonly Mutant[],
  { bound, changed = CHANGED }: { bound?: number; changed?: typeof CHANGED } = {},
): Verdict {
  const report = text([{ name: FILE, rank: 0, mutants, wrote: [] }]);
  return verdict(report, changed, NO_DISABLES, bound, { kind: "walked" }, "what Stryker wrote");
}

/** The value of each row of the summary's table, by the row's name. */
function measured({ table = "" }: Verdict): Record<string, string> {
  return Object.fromEntries(
    [...table.matchAll(/^\| ([^|]+) \| ([^|]+) \|$/gmu)].map((row) => [must(row[1]), must(row[2])]),
  );
}

const SAID = "`a - b` (ArithmeticOperator)";
const SURVIVED = `write the case that fails on ${SAID} at line 5: this branch wrote that line and the suite passes either way`;
const UNREACHED = `write the test that reaches line 6: this branch wrote it and nothing runs it, so ${SAID} in its place goes unnoticed`;

describe("the verdict on a report", () => {
  test.each<[string, Mutant[], string, string[], Record<string, string>]>([
    [
      "holds the branch to what its own lines left undetected",
      [on(5, "Killed"), on(5, "Survived"), on(6, "NoCoverage")],
      "mutation score 33.3%",
      [SURVIVED, UNREACHED],
      { Caught: "1", Undetected: "2", "Undetected on this branch's own lines": "2" },
    ],
    [
      "counts what another's lines left undetected, and does not fail the branch for it",
      [on(5, "Killed"), on(1, "Survived"), on(9, "NoCoverage")],
      "mutation score 33.3%",
      [],
      { Undetected: "2", "Undetected on this branch's own lines": "0" },
    ],
    // A block around a changed line belongs to whoever wrote the block. Kills
    // reading "own" as any line in common.
    [
      "leaves a mutant that spans a line the branch did not write to its author",
      [on(4, "NoCoverage", { span: 1 }), on(5, "Killed", { span: 1 })],
      "mutation score 50.0%",
      [],
      { Undetected: "1", "Undetected on this branch's own lines": "0" },
    ],
    [
      "leaves out what would not compile",
      [on(1, "Killed"), on(5, "CompileError")],
      "mutation score 100.0%",
      [],
      { Caught: "1", Undetected: "0", "Not graded": "0" },
    ],
    // The exemption, and the whole of it: a mutant that ends the run as a file
    // loads leaves no test anyone could write.
    [
      "leaves out and counts a mutant that ended the run on import",
      [on(5, "Killed"), on(5, "RuntimeError", AT_LOAD), on(6, "Pending", AT_LOAD)],
      "mutation score 100.0%",
      [],
      { "Not graded": "2" },
    ],
    [
      "holds the branch to a survivor that runs on import",
      [on(5, "Survived", AT_LOAD)],
      "mutation score 0.0%",
      [SURVIVED],
      { "Not graded": "0" },
    ],
    [
      "says how much of what was caught a clock caught",
      [on(5, "Killed"), on(5, "Timeout")],
      "mutation score 100.0%",
      [],
      { Caught: "2", "Caught by timing out": "1" },
    ],
  ])("%s", (_, mutants, score, messages, rows) => {
    const said = judged(mutants);

    expect(said.problems).toEqual(messages.map((message) => ({ file: FILE, message })));
    expect(said.note).toBe(
      `${score} over 1 changed domain file${mutants.some(({ status }) => status === "Timeout") ? ", 1 of the 2 caught by timing out" : ""}`,
    );
    expect(measured(said)).toMatchObject(rows);
  });

  test.each<[string, number, string[]]>([
    [
      "under the floor is refused with the score",
      0.51,
      [
        "kill the mutants listed in the run summary: 50.0% of the mutants in 1 changed domain file were caught, under the 51.0% floor this repo declares",
      ],
    ],
    ["at the floor passes", 0.5, []],
  ])("a score %s", (_, bound, messages) => {
    const said = judged([on(1, "Killed"), on(1, "Survived")], { bound });

    expect(said.problems).toEqual(messages.map((message) => ({ message })));
    expect(measured(said)["Floor"]).toBe(`${(bound * 100).toFixed(1)}%`);
  });

  // A mistake that harms nobody owes no test, so a branch may take lines out of
  // the run, and only its review can say whether a reason holds. Kills a lane that
  // fails the branch for it, and one that leaves a directive unsaid: a rule about
  // money left untested would then reach nobody who could refuse it.
  test.each<[string, Mutant[], string]>([
    [
      "beside a score",
      [on(1, "Killed"), on(5, "Ignored"), on(9, "Ignored")],
      "mutation score 100.0% over 2 changed domain files",
    ],
    [
      "with no score to publish",
      [on(5, "Ignored"), on(9, "Ignored")],
      "no mutant in 2 changed domain files counted toward a score: 0 not graded, 3 outside the ratio",
    ],
  ])("passes what was disabled, and shows every reason, %s", (_, mutants, note) => {
    const [other, clean] = ["src/domain/other.ts", "src/domain/clean.ts"];
    const said = verdict(
      text([
        { name: other, rank: 0, mutants: [on(1, "Ignored")], wrote: [] },
        { name: FILE, rank: 1, mutants, wrote: [] },
      ]),
      new Map([...CHANGED, [other, new Set<number>()]]),
      new Map([
        [
          FILE,
          [
            { line: 4, reason: "nobody loses by a wrong `label`" },
            { line: 8, reason: "nor by this one" },
          ],
        ],
        [other, [{ line: 1, reason: "all of it is wording" }]],
        [clean, [{ line: 1, reason: "took nothing out" }]],
      ]),
      1,
      { kind: "walked" },
      "what Stryker wrote",
    );

    expect({ note: said.note, problems: said.problems }).toEqual({
      note: `${note}, 3 mutants taken out by a \`Stryker disable\`, 1 of them on this branch's own lines`,
      problems: [],
    });
    expect(said.table?.match(/^- .*$/gmu)).toEqual([
      "- `src/domain/other.ts:1` `all of it is wording`",
      "- `src/domain/pricing.ts:4` `` nobody loses by a wrong `label` ``",
      "- `src/domain/pricing.ts:8` `nor by this one`",
    ]);
  });

  // The count is the change, not the report: Stryker lists only files it found
  // something to mutate in.
  test("counts a changed file the run found nothing to mutate in", () => {
    const changed = new Map([...CHANGED, ["src/domain/kind.ts", new Set([1])]]);
    expect(judged([on(5, "Killed")], { changed }).note).toBe(
      "mutation score 100.0% over 2 changed domain files",
    );
  });

  // A report that scored nothing says which of two facts it is: said "no
  // mutants" of a file whose mutants are all disabled, the reader goes to write
  // tests for it.
  test.each<[string, Mutant[], string]>([
    ["no mutants", [], "1 changed domain file held no mutants"],
    [
      "none that counts",
      [on(1, "CompileError"), on(5, "RuntimeError", AT_LOAD)],
      "no mutant in 1 changed domain file counted toward a score: 1 not graded, 2 outside the ratio",
    ],
  ])("passes a report that holds %s, and publishes no score", (_, mutants, note) => {
    expect(judged(mutants, { bound: 1 })).toEqual({ note, problems: [] });
  });

  // The summary is markdown, and a replacement is repo source: every template
  // literal in the tree carries the backticks a code span is delimited by.
  test("a replacement carrying backticks cannot end the span it is shown in", () => {
    const { table } = judged([on(5, "Survived", { replacement: "cents - `x`.length" })]);
    expect(table).toEqual(containing("→ ``cents - `x`.length`` (Survived)"));
  });

  // A score over the mutants that did get a verdict is a claim about a run that
  // did not happen. Kills a lane that publishes it and passes, wherever the
  // ungraded mutant sits and however good the rest looks.
  test.each<[string, Mutant[], string]>([
    ["one errored on the branch's own line", [on(5, "RuntimeError")], "1 mutant in 1 file"],
    ["one errored on another's line", [on(1, "RuntimeError")], "1 mutant in 1 file"],
    ["one was never run", [on(5, "Pending")], "1 mutant in 1 file"],
    [
      "one sits among those that end a run on import",
      [on(5, "RuntimeError", AT_LOAD), on(6, "RuntimeError"), on(6, "Pending")],
      "2 mutants in 1 file",
    ],
  ])("a run that graded only part of its mutants never passes: %s", (_, ungraded, count) => {
    expect(judged([on(5, "Killed"), ...ungraded])).toEqual({
      note: "part of the run over 1 changed domain file was never graded",
      log: "what Stryker wrote",
      problems: [
        { message: containing(`read the run output above: ${count} came back with no verdict`) },
      ],
    });
  });

  // Each is a hole the score would otherwise be computed around.
  test.each<[string, unknown, string]>([
    ["with no files", { schemaVersion: "2" }, "the mutation report has no files object"],
    [
      "with a file that lists no mutants",
      { files: { [FILE]: {} } },
      `the mutation report's ${FILE} has no mutants array`,
    ],
    [
      "with a mutant that is no object",
      { files: { [FILE]: { mutants: [null] } } },
      `the mutation report's ${FILE} lists null among its mutants`,
    ],
    [
      "with a status its schema does not name",
      JSON.parse(text([{ name: FILE, rank: 0, mutants: [on(5, "Skipped")], wrote: [] }])),
      `a mutant in ${FILE} carries`,
    ],
    [
      "with a mutant that has no last line",
      {
        files: {
          [FILE]: { mutants: [{ status: "Killed", location: { start: { line: 5, column: 1 } } }] },
        },
      },
      `a mutant in ${FILE} has no location.end.line`,
    ],
    [
      "naming a file the lane never asked for",
      JSON.parse(text([{ name: "src/other.ts", rank: 0, mutants: [on(5, "Killed")], wrote: [] }])),
      "the mutation report names src/other.ts, which is not a file the lane asked it to mutate",
    ],
  ])("a report %s is refused rather than scored", (_, report, says) => {
    expect(() =>
      verdict(JSON.stringify(report), CHANGED, NO_DISABLES, undefined, { kind: "walked" }, "log"),
    ).toThrow(says);
  });
});
