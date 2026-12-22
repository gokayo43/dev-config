import { describe, expect, test } from "bun:test";

import { containing } from "./matchers.ts";
import { CLEAN, contract, manifestWith, withBunfig } from "./repo-contract-fixture.ts";
import { type Tree, without } from "./tree.ts";

/**
 * Whether each `bun test` run of a repo loads the repair of `toMatchObject`
 * (docs/exports/to-match-object.md). The clean tree's bunfig names it, so a
 * case here is that tree with a suite and one thing about its preload changed.
 */

const NAME = '"@gokayo43/dev-config/to-match-object"';
const LINE = '"./node_modules/@gokayo43/dev-config/to-match-object.ts"';
const FROM_WORKER = '"../../node_modules/@gokayo43/dev-config/to-match-object.ts"';
const FLOOR = "coverageThreshold = 0.5\n";
const ON_BUN = 'import { test } from "bun:test";\ntest("a", () => {});\n';
const ON_GLOBALS = 'test("a", () => {});\n';
const ON_VITEST = 'import { test } from "vitest";\ntest("a", () => {});\n';

/** The clean tree with `preload` in its bunfig, and the files given. */
function preloading(preload: string, files: Tree): Tree {
  return { ...withBunfig({ test: `${FLOOR}${preload}` }), ...files };
}

/** The clean tree's manifest with `script` as its suite. */
function testing(script: string): Tree {
  const tree = manifestWith((contents) => {
    contents.scripts = { ...contents.scripts, test: script };
  });
  return { "package.json": tree["package.json"] ?? "" };
}

const REPAIRS =
  "a `bun test` run repairs toMatchObject, which in Bun's own passes over two different dates (oven-sh/bun#44405)";
const UNNAMED = "bunfig.toml names no [test] preload";

describe("a repo whose suite is bun test", () => {
  const SUITE: Tree = { "src/a.test.ts": ON_BUN };

  test.each([
    ["the line the page asks for", `[${LINE}]`],
    ["that line as one string", LINE],
    ["the export's name", `[${NAME}]`],
    ["the line after a preload of its own", `["./tests/preload.ts", ${LINE}]`],
  ])("passes with %s", async (_what, preload) => {
    expect(await contract(preloading(`preload = ${preload}\n`, SUITE))).toEqual([]);
  });

  test("without a preload is told the line to write", async () => {
    expect(await contract(preloading("", SUITE))).toEqual([
      `${UNNAMED} — ${REPAIRS}: under [test] in bunfig.toml, write preload = [${LINE}]`,
    ]);
  });

  // The line it is told to write keeps the preload it has.
  test("with another preload is told the line that keeps it", async () => {
    expect(await contract(preloading('preload = "./tests/preload.ts"\n', SUITE))).toEqual([
      `no [test] preload in bunfig.toml is @gokayo43/dev-config/to-match-object — ${REPAIRS}: under [test] in bunfig.toml, write preload = ["./tests/preload.ts",${LINE}]`,
    ]);
  });

  // `bun test` reads the key under [test] alone.
  test.each([
    ["outside [test]", `preload = [${LINE}]\n`],
    ["in a comment", `# preload = [${LINE}]\n`],
  ])("with the line %s is refused", async (_where, line) => {
    const tree = preloading("", SUITE);
    expect(await contract({ ...tree, "bunfig.toml": `${line}${tree["bunfig.toml"]}` })).toEqual([
      containing(UNNAMED),
    ]);
  });

  test("without a bunfig.toml is told of that once", async () => {
    expect(await contract({ ...without(CLEAN, "bunfig.toml"), ...SUITE })).toEqual([
      "bunfig.toml is missing",
    ]);
  });
});

test.each([
  ["a test importing bun:test, whatever runs it", { "a_spec.mts": ON_BUN, ...testing("./run") }],
  [
    "tests on bun's globals that its script runs",
    { "src/a.test.ts": ON_GLOBALS, ...testing("CI=1 bun test src") },
  ],
])("a repo with %s owes the preload", async (_what, files: Tree) => {
  expect(await contract(preloading("", files))).toEqual([containing(UNNAMED)]);
});

test.each([
  ["no test at all", testing("bun test")],
  [
    "Playwright specs",
    {
      "e2e/a.spec.ts": ON_BUN.replace("bun:test", "@playwright/test"),
      ...testing("playwright test"),
    },
  ],
  [
    "Vitest page tests, one with bun's import commented out",
    {
      "src/a.test.tsx": `// import { it } from "bun:test";\n${ON_VITEST}`,
      ...testing("vitest run"),
    },
  ],
  ["a source that names the runner", { "src/a.ts": ON_BUN, "src/a.test.txt": ON_BUN }],
])("a repo with %s owes no preload", async (_what, files: Tree) => {
  expect(await contract(preloading("", files))).toEqual([]);
});

describe("a monorepo", () => {
  const OWN = `[test]\npreload = [${FROM_WORKER}]\n`;

  /** A package on Bun's runner inside one on Vitest, under a root that holds no test. */
  const WORKSPACE: Tree = {
    ...testing("./scripts/every-suite"),
    "site/worker/package.json": '{"name":"worker","scripts":{"test":"bun test"}}',
    "site/worker/src/a.test.ts": ON_GLOBALS,
    "site/package.json": '{"name":"site","scripts":{"test":"vitest run"}}',
    "site/src/a.test.ts": ON_VITEST,
  };
  const LOADED = preloading(`preload = [${LINE}]\n`, {
    ...WORKSPACE,
    "site/worker/bunfig.toml": OWN,
  });

  test("passes with the line in the root and in each package on bun's runner", async () => {
    expect(await contract(LOADED)).toEqual([]);
  });

  // Kills a check that reads the root's bunfig for every package, which bun
  // does not do for a run in one.
  test("is told of the package whose own bunfig.toml does not load it", async () => {
    const write = `${REPAIRS}: under [test] in site/worker/bunfig.toml, write preload = [${FROM_WORKER}]`;
    expect(await contract(without(LOADED, "site/worker/bunfig.toml"))).toEqual([
      `site/worker/bunfig.toml is missing — ${write}`,
    ]);
    expect(await contract({ ...LOADED, "site/worker/bunfig.toml": "[test\n" })).toEqual([
      containing(write),
    ]);
  });

  // Kills a check that asks the packages alone: a run from the root reads none
  // of their bunfigs, and here a wrapper script hides whether there is one.
  test("is told of a root that does not load it, whatever its script", async () => {
    const bare = preloading("", {})["bunfig.toml"] ?? "";
    expect(await contract({ ...LOADED, "bunfig.toml": bare })).toEqual([containing(UNNAMED)]);
  });
});
