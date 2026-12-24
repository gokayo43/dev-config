/** The domain of a repository that keeps an architecture map: the `rules` and `model` of its cut subjects, and what a `domain` element names beside them. */
import { describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { mutationLane } from "../.github/actions/mutation-lane/mutation-lane.ts";
import { containing } from "./matchers.ts";
import {
  lane,
  laneInput,
  messages,
  NODE_MODULES,
  OXLINTRC,
  PRICING,
  repo,
  WITH_FEE,
} from "./mutation-lane-fixture.ts";
import { git, history, IDENTITY, type Tree, under, without } from "./tree.ts";

const ROOT = join(import.meta.dir, "..");

const DESK = 'desk: { title: "Desk", paths: ["src/desk/"], uses: [] }';
const OFFICE = 'office: { title: "Office", paths: ["src/office/"], uses: [], uncut: true }';
const UNCUT_DESK = DESK.replace(" }", ", uncut: true }");
const mapOf = (first: string, second: string, third = "", base = ""): string => `export default {
  base: ["architecture.ts", ${base}],
  tests: ["tests/", "**/*.test.ts", "**/*.cases.ts"],
  subjects: { ${[first, second, ...(third === "" ? [] : [third])].join(", ")} },
};
`;

/** Lines no test reaches. */
const FEE = WITH_FEE.trimStart();

const BEFORE = repo({
  ".oxlintrc.json": "{}",
  "architecture.ts": mapOf(DESK, OFFICE),
  "src/desk/rules.ts": PRICING,
  "src/office/rules.ts": PRICING,
  "tests/rules.test.ts": `import { expect, test } from "bun:test";
import { total } from "../src/desk/rules.ts";

test("charges for every unit", () => {
  expect(total(100, 3)).toBe(300);
});
`,
});
/** The same on its way to the map: pure code still under the lint config's element, beside a cut subject. */
const elements = (...pattern: readonly string[]): string =>
  JSON.stringify({ settings: { "boundaries/elements": [{ type: "domain", pattern }] } });
const HALF_WAY: Tree = {
  ...BEFORE,
  ".oxlintrc.json": elements("src/domain"),
  "architecture.ts": mapOf(DESK, OFFICE, "", '"src/domain/"'),
  "src/domain/pricing.ts": PRICING,
};
const CHANGED: Tree = { ...BEFORE, "src/desk/rules.ts": PRICING + WITH_FEE };

/** What the lane says once a changed file has reached the run, in a checkout without the runner. */
const REACHED = "the mutation runner is not installed";
/** The verdict short of Stryker, which is where a file is found or lost. */
const asked = async (...trees: readonly Tree[]): Promise<string | undefined> =>
  (await lane(trees, { installed: false })).note;

describe("the mutation lane in a repository with an architecture map", () => {
  // Kills a lane that takes a part for a folder, one that mutates the whole of
  // a cut subject or an uncut one's `rules`, and one that goes by the name of a
  // test where the map says which files are tests.
  test("mutates the rules and the model of a cut subject, each a file or a folder, and nothing else", async () => {
    const verdict = await lane([
      BEFORE,
      {
        ...CHANGED,
        "src/desk/model/[id].ts": FEE,
        "src/desk/model/fee.cases.ts": FEE,
        "src/desk/model/fee.fixture.ts": FEE,
        "src/desk/model/fee.d.ts": "export declare const fee: number;\n",
        "src/desk/store.ts": FEE,
        "src/office/rules.ts": PRICING + WITH_FEE,
      },
    ]);

    expect(messages(verdict)).toEqual([
      containing("src/desk/model/[id].ts: write the test that reaches line 1"),
      containing("src/desk/model/[id].ts: write the test that reaches line 2"),
      containing("src/desk/rules.ts: write the test that reaches line 5"),
      containing("src/desk/rules.ts: write the test that reaches line 6"),
    ]);
    expect(verdict.note).toEqual(containing("over 2 changed domain files"));
  });

  // Kills a lane that reads one of the two declarations and says nothing of the
  // other, on the way from the first map to the last cut subject.
  test.each<[string, Tree, Tree, string]>([
    ["of the element, beside a cut subject", {}, { "src/domain/late.ts": FEE }, REACHED],
    ["of a cut subject, beside the element", {}, { "src/desk/rules.ts": FEE }, REACHED],
    [
      "of the element, while no subject is cut",
      { "architecture.ts": mapOf(OFFICE, UNCUT_DESK, "", '"src/domain/"') },
      { "src/domain/late.ts": FEE },
      REACHED,
    ],
    [
      "that the map calls a test, under the element",
      {},
      { "src/domain/late.cases.ts": FEE },
      "no domain file changed",
    ],
  ])("a changed file %s", async (_, given, change, note) => {
    const before = { ...HALF_WAY, ...given };
    expect(await asked(before, { ...before, ...change })).toEqual(containing(note));
  });

  // Each kills a lane that passes with nothing to mutate, or with less than was
  // declared.
  test.each<[string, Tree, string, string]>([
    [
      "a domain element that reaches a cut subject",
      { ...HALF_WAY, ".oxlintrc.json": elements("src/domain", "src/d*") },
      "the pure domain is declared twice",
      ".oxlintrc.json: keep the `domain` element out of the cut subject desk: `src/d*` reaches src/desk/rules.ts",
    ],
    [
      "a domain element whose folder is gone",
      { ".oxlintrc.json": OXLINTRC },
      "the `domain` element does not name a pure folder",
      ".oxlintrc.json: take the `domain` element out",
    ],
    [
      "one that does not load",
      { "architecture.ts": 'import "./gone.ts";\nexport default {};\n' },
      "the architecture map cannot be read",
      "architecture.ts: architecture.ts, the name the architecture map goes by, could not be loaded: ",
    ],
    [
      "one that is no map",
      { "architecture.ts": "export const map = 1;\n" },
      "the architecture map cannot be read",
      "architecture.ts: architecture.ts exports no map, and the name is the map's: write it as `export default defineArchitecture({ … })`, or rename the file",
    ],
    [
      "a file it gives no place",
      { "src/late.ts": FEE },
      "the architecture map does not place every file",
      "src/late.ts: the map gives this file no place",
    ],
    [
      "a file of a cut subject in none of its parts",
      { "src/desk/late.ts": FEE },
      "the architecture map does not place every file",
      "src/desk/late.ts: the subject desk is cut, and this file is in none of its parts",
    ],
    [
      "no cut subject",
      { "architecture.ts": mapOf(OFFICE, UNCUT_DESK) },
      "the architecture map says of nothing that it is pure",
      "architecture.ts: cut a subject, whose `rules` and `model` the lane mutates, or name the pure folder of an uncut one in a `domain` element",
    ],
    [
      "no file to mutate in either part",
      {
        "architecture.ts": mapOf(
          OFFICE,
          DESK,
          'mail: { title: "Mail", paths: ["src/mail/"], uses: [] }',
        ).replace("tests: [", 'tests: ["src/desk/rules.ts", '),
        "src/mail/model.d.ts": "export declare const fee: number;\n",
        "src/mail/store.ts": FEE,
      },
      "the architecture map says of nothing that it is pure",
      "architecture.ts: put the pure code of a cut subject in its `rules` or `model`",
    ],
  ])("refuses %s", async (_, tree, note, says) => {
    const verdict = await lane([{ ...BEFORE, ...tree }], { installed: false });
    expect(messages(verdict)).toEqual([containing(says)]);
    expect(verdict.note).toBe(note);
  });

  test("a lint config that is gone is what the note says is wrong, and not the map", async () => {
    const verdict = await lane([without(BEFORE, ".oxlintrc.json")], { installed: false });
    expect(verdict.note).toBe(".oxlintrc.json cannot be read");
  });

  // Kills a lane that asks git for the subject's whole folder.
  test("a changed name git cannot write plainly is refused in a part, and no matter outside one", async () => {
    const pure = await lane([BEFORE, { ...BEFORE, "src/desk/rules/o\td.ts": FEE }]);
    expect(messages(pure)).toEqual([containing("so git can name it plainly")]);

    expect(await asked(BEFORE, { ...BEFORE, "src/desk/store/o\td.ts": FEE })).toEqual(
      containing("no domain file changed"),
    );
  });

  // Kills a lane that asks git for the name as decoded, which finds no file.
  test("a name that is no UTF-8 is refused rather than passed over", async () => {
    await using checkout = await history(BEFORE);
    const { root } = checkout;
    await mkdir(join(root, "src/desk/model"));
    const name = Buffer.concat([Buffer.from(join(root, "src/desk/model/f")), Buffer.from([0xe9])]);
    await writeFile(Buffer.concat([name, Buffer.from(".ts")]), FEE);
    await git(root, ["add", "--all"]);
    await git(root, [...IDENTITY, "commit", "--quiet", "--message", "a name in Latin-1"]);

    expect(messages(await mutationLane(laneInput(root)))).toEqual([
      containing("so its name is plain UTF-8"),
    ]);
  });

  // Kills a list of files read from the index, which no longer holds this one.
  test("a file of the commit that is staged for deletion is still one the branch changed", async () => {
    await using checkout = await history(BEFORE, CHANGED);
    await git(checkout.root, ["rm", "--quiet", "--cached", "src/desk/rules.ts"]);

    expect((await mutationLane(laneInput(checkout.root))).note).toBe(REACHED);
  });

  // Kills a list that leaves out what is not on disk, as the architecture gate's
  // own does: the commit holds the file, and nothing would say it went ungraded.
  test("a part that is one file, changed and gone from disk, is named rather than passed over", async () => {
    await using checkout = await history(BEFORE, CHANGED);
    await symlink(NODE_MODULES, join(checkout.root, "node_modules"));
    await rm(join(checkout.root, "src/desk/rules.ts"));

    const verdict = await mutationLane(laneInput(checkout.root));
    expect(verdict.note).toBe("a changed file never reached the run");
    expect(messages(verdict)).toEqual([
      containing("src/desk/rules.ts: put src/desk/rules.ts back on disk"),
    ]);
  });

  // Kills a list of files written from the repository's top, where the map's
  // paths start at the project.
  test("a project below the git root is read by its own map", async () => {
    await using checkout = await history(under("apps/web", BEFORE), under("apps/web", CHANGED));

    expect((await mutationLane(laneInput(join(checkout.root, "apps/web")))).note).toBe(REACHED);
  });

  // Kills a map looked for beside the lane's own code rather than in the
  // project: the action names the project relative to where it is started, and
  // a map imports the project's own install.
  test("a map made with the installed package loads where the action starts the lane", async () => {
    const written = BEFORE["architecture.ts"] ?? "";
    await using checkout = await history({
      ...BEFORE,
      "architecture.ts": `import { defineArchitecture } from "@gokayo43/dev-config/architecture";
${written.replace("export default {", "export default defineArchitecture({").replace(/\};\n$/, "});\n")}`,
    });
    const { root } = checkout;
    await mkdir(join(root, "node_modules/@gokayo43"), { recursive: true });
    await symlink(ROOT, join(root, "node_modules/@gokayo43/dev-config"));

    const run = Bun.spawn(
      ["bun", "--no-env-file", join(ROOT, ".github/actions/mutation-lane/mutation-lane.main.ts")],
      {
        cwd: root,
        env: {
          ...plainly(Bun.env),
          INPUT_WORKING_DIRECTORY: ".",
          INPUT_BASE_REF: "",
          INPUT_BEFORE: "",
          INPUT_MUTATION_FLOOR: "",
          INPUT_MUTATION_TESTS: "",
          INPUT_MUTATION_CASE_TIMEOUT: "",
          INPUT_STEP_SUMMARY: "",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [said, warned] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(said, warned).toBe(
      "::notice::there is no earlier commit to compare against — nothing to mutate\n",
    );
    expect(await run.exited).toBe(0);
  });
});
