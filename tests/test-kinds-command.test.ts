/**
 * `test-kinds` as a repository runs it: what it prints and the status it ends
 * with, from its source and as built. What it refuses is graded beside its rules.
 */
import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { git, history, scratch, type Tree, without } from "./tree.ts";

const ROOT = join(import.meta.dir, "..");
const SOURCE = ["bun", "--no-install", join(ROOT, "test-kinds-command.ts")];
const BUILT = join(ROOT, "dist", "test-kinds-command.js");

interface Ran {
  readonly said: string;
  readonly status: number;
}

async function ran(argv: readonly string[], cwd: string): Promise<Ran> {
  const run = Bun.spawn([...argv], { cwd, env: plainly(Bun.env), stdout: "pipe", stderr: "pipe" });
  const [said, status] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  return { said, status };
}

const CLEAN: Tree = {
  "package.json": '{ "dependencies": { "mysql2": "3.0.0" } }',
  "tsconfig.json": "{}",
  "test-kinds.json": JSON.stringify({
    old: ["tests/unit/"],
    never: { rule: [{ package: "mysql2", why: "it is the database client" }] },
  }),
  "src/client.ts": 'import mysql from "mysql2";\nexport const db = mysql.createPool({});\n',
  "tests/unit/cars.test.ts": "export {};\n",
  "tests/parts/price.test.ts": "export {};\n",
};
const WRONG: Tree = {
  ...CLEAN,
  "tests/parts/price.test.ts": '\nimport { db } from "../../src/client.ts";\ndb.end();\n',
};

test("passes a clean tree, and says how much it judged", async () => {
  await using repo = await history(CLEAN);
  expect(await ran([...SOURCE, "--base", "HEAD"], repo.root)).toEqual({
    said: "::notice::test-kinds passes, over 1 rule, 0 database, 0 browser and 1 old test file\n",
    status: 0,
  });
});

test("refuses alike from its source and as built, under Node and under Bun", async () => {
  await using repo = await history(WRONG);
  const refusal: Ran = {
    said: `::error file=tests/parts/price.test.ts,line=2::reach: tests/parts/price.test.ts -> mysql2. It is the database client; it is reached by tests/parts/price.test.ts -> src/client.ts -> mysql2. Break the chain at the import that does not belong in it, or take its type alone.
::notice::test-kinds refuses 1, over 1 rule, 0 database, 0 browser and 1 old test file
`,
    status: 1,
  };
  for (const runs of [SOURCE, ["node", BUILT], ["bun", "--no-install", BUILT]]) {
    expect(await ran([...runs, "--base", "HEAD"], repo.root)).toEqual(refusal);
  }
});

describe("never passes what it could not judge", () => {
  test.each<[string, Tree, string[], string]>([
    [
      "no settings",
      without(CLEAN, "test-kinds.json"),
      ["--base", "HEAD"],
      "there is no test-kinds.json here",
    ],
    ["no tsconfig", without(CLEAN, "tsconfig.json"), ["--base", "HEAD"], "tsconfig.json"],
    ["a base there is not", CLEAN, ["--base", "gone"], "the base gone names no commit"],
    ["no default branch", CLEAN, [], "no default branch to hold the old tests against"],
    ["an option there is not", CLEAN, ["--bose", "HEAD"], "usage: test-kinds"],
  ])("%s", async (_, tree, args, says) => {
    await using repo = await history(tree);
    const { said, status } = await ran([...SOURCE, ...args], repo.root);
    expect(said).toStartWith("::error::test-kinds: ");
    expect(said).toContain(says);
    expect(status).toBe(2);
  });

  test("a clone too shallow to hold the base", async () => {
    await using from = await history(CLEAN, WRONG);
    await using clone = await scratch();
    await rm(clone.root, { recursive: true });
    const url = pathToFileURL(from.root).href;
    await git(from.root, ["clone", "--quiet", "--depth", "1", url, clone.root]);
    const { said, status } = await ran(SOURCE, clone.root);
    expect(said).toContain("which the list of old tests is held against");
    expect(status).toBe(2);
  });
});
