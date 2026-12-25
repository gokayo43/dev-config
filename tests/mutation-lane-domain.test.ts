/** Which files are a repo's pure domain, decided on what the repo declares and holds. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { type ConfigObject, readConfig } from "../.github/actions/_lib/gate.ts";
import {
  type DomainFacts,
  patternsIn,
  pureDomain,
  type Reach,
  testCodeNames,
} from "../.github/actions/mutation-lane/domain.ts";
import type { Architecture } from "../architecture/map.ts";
import { must } from "../narrowing.ts";
import { containing } from "./matchers.ts";

/** A lint config whose `domain` elements carry these patterns, one element each. */
const lintConfig = (...patterns: readonly (string | readonly string[])[]): ConfigObject => ({
  settings: { "boundaries/elements": patterns.map((pattern) => ({ type: "domain", pattern })) },
});

/** The names the base this repo ships gives test code. */
const SHIPPED = testCodeNames(
  must((await readConfig(join(import.meta.dir, ".."), "oxlint.base.json")).contents),
);
const TEST_CODE = "value" in SHIPPED ? SHIPPED.value : [];

type Subject = Architecture["subjects"][string];
const DESK: Subject = { title: "Desk", paths: ["src/desk/"], uses: [] };
const OFFICE: Subject = { title: "Office", paths: ["src/office/"], uses: [], uncut: true };

const map = (subjects: Architecture["subjects"], tests: readonly string[] = []): Architecture => ({
  base: ["architecture.ts", "src/domain/"],
  tests: [...tests, "tests/", "**/*.test.ts", "**/*.cases.ts"],
  subjects,
});

/** The files of a repo with a cut subject, an uncut one and a folder an element may name. */
const FILES = [
  "architecture.ts",
  "src/desk/model/[id].ts",
  "src/desk/model/fee.cases.ts",
  "src/desk/model/fee.d.ts",
  "src/desk/model/fee.fixture.ts",
  "src/desk/rules.ts",
  "src/desk/store.ts",
  "src/domain/pricing.ts",
  "src/office/rules.ts",
  "tests/rules.test.ts",
  "README.md",
];

/** The domain of a repo every pattern of which reaches a folder, but where `reach` says otherwise. */
function domain(
  declared: ConfigObject,
  { reach = {}, mapped }: { reach?: Record<string, Reach>; mapped?: DomainFacts["mapped"] } = {},
) {
  return pureDomain({
    lintConfig: declared,
    reach: new Map(patternsIn(declared).map((glob) => [glob, reach[glob] ?? "a folder"])),
    testCode: TEST_CODE,
    ...(mapped === undefined ? {} : { mapped }),
  });
}

/** What git is asked for, or nothing where the domain was refused. */
function asked(answer: ReturnType<typeof domain>): readonly string[] | undefined {
  return "value" in answer ? answer.value.pathspecs : undefined;
}

describe("the pure domain a lint config names", () => {
  // Kills a lane that takes only the string form of a pattern, one that takes
  // the first element alone, and one that leaves on the slash a folder is often
  // written with, where git finds nothing under `apps/web/src/domain//**`.
  test("is every folder of every domain element, a string or a list of them", () => {
    const elements = [
      { type: "domain", pattern: "apps/*/src/domain" },
      { type: "app", pattern: "src/app" },
      { type: "domain", pattern: "apps/web/src/domain/" },
      { type: "domain", pattern: ["lib/a", "lib/b/"] },
    ];

    expect(asked(domain({ settings: { "boundaries/elements": elements } }))).toEqual([
      ":(glob)apps/*/src/domain/**",
      ":(glob)apps/web/src/domain/**",
      ":(glob)lib/a/**",
      ":(glob)lib/b/**",
    ]);
  });

  test("may name a folder not there yet beside one that is", () => {
    const declared = lintConfig("src/domain", "src/later");
    expect(asked(domain(declared, { reach: { "src/later": "nothing" } }))).toHaveLength(2);
  });

  // Each would leave the lane a domain of no files, and a clean pass.
  test.each<[string, ConfigObject, Record<string, Reach>, string]>([
    ["no config settings at all", {}, {}, "declare the pure domain as a boundaries element"],
    [
      "elements none of which is the domain",
      { settings: { "boundaries/elements": [{ type: "app", pattern: "src/app" }] } },
      {},
      "declare the pure domain as a boundaries element",
    ],
    [
      "a file among the folders",
      lintConfig("src/domain", "src/domain/pricing.ts"),
      { "src/domain/pricing.ts": "a file" },
      "point the domain element at a folder: `src/domain/pricing.ts` names a file",
    ],
    [
      "nothing that is there",
      lintConfig("src/nowhere", "src/gone"),
      { "src/nowhere": "nothing", "src/gone": "nothing" },
      "nothing here is under `src/nowhere` or `src/gone`",
    ],
  ])("is refused where it names %s", (_, declared, reach, says) => {
    expect<unknown>(domain(declared, { reach })).toEqual({
      problems: [{ file: ".oxlintrc.json", message: containing(says) }],
    });
  });

  // The harnesses and fixtures beside a suite are test code to the lint base,
  // and so to the lane: a mutant in one grades the test helper, not the domain.
  test.each([
    ["pricing.ts", true],
    ["pricing.tsx", true],
    ["pricing.mts", true],
    ["pricing.d.ts", false],
    ["pricing.test.ts", false],
    ["pricing.spec.ts", false],
    ["pricing.md", false],
    ["pricing.test-harness.ts", false],
    ["pricing.test-harness.tsx", false],
    ["pricing.fixture.ts", false],
  ])("holds %s to mutate: %p", (name, held) => {
    const answer = domain(lintConfig("src/domain"));
    expect("value" in answer && answer.value.holds(`src/domain/${name}`)).toBe(held);
  });

  // The lane matches the override's names against a basename, so a name with
  // a folder in it would match nothing and the test code under it would be
  // mutated with nothing said.
  test("a test-code glob the lane cannot read as a file-name pattern is named, not passed over", () => {
    const base = {
      overrides: [
        {
          files: ["**/*.test.ts", "e2e/**/*.ts"],
          rules: { "anti-slop/no-unfailable-assertions": "error" },
        },
      ],
    };

    expect<unknown>(testCodeNames(base)).toEqual({
      problems: [{ message: containing("`e2e/**/*.ts`") }],
    });
  });
});

describe("the pure domain an architecture map names", () => {
  const CUT = { map: map({ desk: DESK, office: OFFICE }), files: FILES };

  // Kills a lane that takes a part for a folder, one that mutates the whole of
  // a cut subject or an uncut one's `rules`, and one that goes by the name of a
  // test where the map says which files are tests.
  test("is the rules and the model of a cut subject, each a file or a folder, and nothing else", () => {
    const answer = domain({}, { mapped: CUT });

    expect(asked(answer)).toEqual([
      ":(literal)src/desk/model/[id].ts",
      ":(literal)src/desk/rules.ts",
    ]);
    expect("value" in answer && FILES.filter(answer.value.holds)).toEqual([
      "architecture.ts",
      "src/desk/model/[id].ts",
      "src/desk/rules.ts",
      "src/desk/store.ts",
      "src/domain/pricing.ts",
      "src/office/rules.ts",
    ]);
  });

  // Kills a lane that reads one of the two declarations and says nothing of the
  // other, on the way from the first map to the last cut subject.
  test.each<[string, Architecture["subjects"], string[]]>([
    [
      "beside a cut subject",
      { desk: DESK, office: OFFICE },
      [":(literal)src/desk/model/[id].ts", ":(literal)src/desk/rules.ts", ":(glob)src/domain/**"],
    ],
    [
      "while no subject is cut",
      { desk: { ...DESK, uncut: true }, office: OFFICE },
      [":(glob)src/domain/**"],
    ],
  ])("takes in what a domain element names, %s", (_, subjects, pathspecs) => {
    const mapped = { map: map(subjects), files: FILES };
    expect(asked(domain(lintConfig("src/domain"), { mapped }))).toEqual(pathspecs);
  });

  // Each kills a lane that passes with nothing to mutate, or with less than was
  // declared.
  test.each<
    [string, Parameters<typeof domain>[0], Parameters<typeof domain>[1], string, string, string]
  >([
    [
      "a domain element that reaches a cut subject",
      lintConfig("src/domain", "src/d*"),
      { mapped: CUT },
      "the pure domain is declared twice",
      ".oxlintrc.json",
      "keep the `domain` element out of the cut subject desk: `src/d*` reaches src/desk/",
    ],
    [
      "a domain element whose folder is gone",
      lintConfig("src/gone"),
      { mapped: CUT, reach: { "src/gone": "nothing" } },
      "the `domain` element does not name a pure folder",
      ".oxlintrc.json",
      "take the `domain` element out",
    ],
    [
      "a file it gives no place",
      {},
      { mapped: { ...CUT, files: [...FILES, "src/late.ts"] } },
      "the architecture map does not place every file",
      "src/late.ts",
      "the map gives this file no place",
    ],
    [
      "a file of a cut subject in none of its parts",
      {},
      { mapped: { ...CUT, files: [...FILES, "src/desk/late.ts"] } },
      "the architecture map does not place every file",
      "src/desk/late.ts",
      "the subject desk is cut, and this file is in none of its parts",
    ],
    [
      "no cut subject",
      {},
      { mapped: { map: map({ office: OFFICE }), files: ["src/office/rules.ts"] } },
      "the architecture map says of nothing that it is pure",
      "architecture.ts",
      "cut a subject, whose `rules` and `model` the lane mutates, or name the pure folder of an uncut one in a `domain` element",
    ],
    [
      "no file to mutate in either part",
      {},
      {
        mapped: {
          map: map({ desk: DESK }, ["src/desk/rules.ts"]),
          files: ["src/desk/rules.ts", "src/desk/model.d.ts", "src/desk/store.ts"],
        },
      },
      "the architecture map says of nothing that it is pure",
      "architecture.ts",
      "put the pure code of a cut subject in its `rules` or `model`",
    ],
  ])("is refused for %s", (_, declared, facts, note, file, says) => {
    expect<unknown>(domain(declared, facts)).toEqual({
      note,
      problems: [{ file, message: containing(says) }],
    });
  });
});
