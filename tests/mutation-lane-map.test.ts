/** The lane in a repository that keeps an architecture map, where git, the disk and the map's own file are what is asked. Which files the map makes pure is `mutation-lane-domain.test.ts`'s. */
import { describe, expect, test } from "bun:test";
import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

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
  started,
  WITH_FEE,
} from "./mutation-lane-fixture.ts";
import { git, history, IDENTITY, type Tree, under, without } from "./tree.ts";

const ROOT = join(import.meta.dir, "..");

const DESK = 'desk: { title: "Desk", paths: ["src/desk/"], uses: [] }';
const OFFICE = 'office: { title: "Office", paths: ["src/office/"], uses: [], uncut: true }';
const mapOf = (first: string, second: string, base = ""): string => `export default {
  base: ["architecture.ts", ${base}],
  tests: ["tests/", "**/*.test.ts", "**/*.cases.ts"],
  subjects: { ${first}, ${second} },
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
const CHANGED: Tree = { ...BEFORE, "src/desk/rules.ts": PRICING + WITH_FEE };

/** What the lane says once a changed file has reached the run, in a checkout without the runner. */
const REACHED = "the mutation runner is not installed";
/** The verdict short of Stryker, which is where a file is found or lost. */
const asked = async (...trees: readonly Tree[]): Promise<string | undefined> =>
  (await lane(trees, { installed: false })).note;

describe("the mutation lane in a repository with an architecture map", () => {
  test("a map that does not load is refused as that, before anything is read off it", async () => {
    const verdict = await lane(
      [{ ...BEFORE, "architecture.ts": 'import "./gone.ts";\nexport default {};\n' }],
      { installed: false },
    );
    expect(messages(verdict)).toEqual([
      containing("architecture.ts: architecture.ts, the name the architecture map goes by, could"),
    ]);
    expect(verdict.note).toBe("the architecture map cannot be read");
  });

  // Kills a lane that never asks what a domain element reaches on disk, and one
  // that reads it as what the element is.
  test.each<[string, string, string]>([
    ["a folder", "src/domain", REACHED],
    ["a file", "src/domain/pricing.ts", "the `domain` element does not name a pure folder"],
    ["nothing", "src/gone", "the `domain` element does not name a pure folder"],
  ])(
    "a domain element beside the map is read by whether it reaches %s",
    async (_, pattern, note) => {
      const before = {
        ...BEFORE,
        ".oxlintrc.json": OXLINTRC.replace("src/domain", pattern),
        "architecture.ts": mapOf(DESK, OFFICE, '"src/domain/"'),
        "src/domain/pricing.ts": PRICING,
      };
      expect(await asked(before, { ...before, "src/domain/late.ts": FEE })).toBe(note);
    },
  );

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

    const { said, warned, status } = await started(root);
    expect(said, warned).toEqual([
      "::notice::there is no earlier commit to compare against — nothing to mutate",
    ]);
    expect(status).toBe(0);
  });
});
