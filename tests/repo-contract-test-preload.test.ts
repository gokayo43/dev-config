import { describe, expect, test } from "bun:test";

import { containing } from "./matchers.ts";
import { CLEAN, contract, manifestWith, withBunfig } from "./repo-contract-fixture.ts";
import { type Tree, without } from "./tree.ts";

/**
 * Whether each `bun test` run of a repo loads the repair of `toMatchObject`
 * (docs/exports/to-match-object.md). The clean tree's bunfig names it, so a
 * case here is that tree with a suite and one thing about its preload changed.
 */

const LINE = '"./node_modules/@gokayo43/dev-config/to-match-object.ts"';
const REPAIR = 'import "@gokayo43/dev-config/to-match-object";\n';
const FLOOR = "coverageThreshold = 0.5\n";
const SUITE: Tree = { "src/a.test.ts": 'import { test } from "bun:test";\ntest("a", () => {});\n' };

/** The clean tree with a suite, the preload given, and the files given. */
function preloading(preload: string, files: Tree = {}): Tree {
  return { ...withBunfig({ test: `${FLOOR}${preload}` }), ...SUITE, ...files };
}

/** That tree as a monorepo, whose root holds no test of its own and runs `script` as its suite. */
function monorepo(script: string, files: Tree): Tree {
  const root = manifestWith((contents) => {
    contents.scripts = { ...contents.scripts, test: script };
  });
  return {
    ...without(preloading(""), "src/a.test.ts"),
    ...without(root, "bunfig.toml"),
    "apps/web/package.json": '{"name":"web","scripts":{"test":"bun test"}}',
    "apps/web/src/a.test.ts": 'import { test } from "bun:test";\ntest("a", () => {});\n',
    ...files,
  };
}

describe("a repo whose suite is bun test", () => {
  test.each([
    ["the line the page asks for", {}],
    ["a preload file that imports the export", { "tests/preload.ts": REPAIR }],
    [
      "a preload file that reaches it through others, one by a tsconfig alias",
      {
        "tsconfig.json": JSON.stringify({
          extends: "@gokayo43/dev-config/tsconfig.base.json",
          compilerOptions: { paths: { "@/*": ["./src/*"] } },
        }),
        "tests/preload.ts": 'import "./preload.ts";\nimport { seal } from "@/seal";\nseal();\n',
        "src/seal.ts": 'export * from "./repair";\nexport const seal = () => {};\n',
        "src/repair.ts": REPAIR,
      },
    ],
  ])("passes with %s", async (_what, files: Tree) => {
    const preload = "tests/preload.ts" in files ? '"./tests/preload.ts"' : LINE;
    expect(await contract(preloading(`preload = [${preload}]\n`, files))).toEqual([]);
    expect(await contract(preloading(`preload = ${preload}\n`, files))).toEqual([]);
  });

  test("without a preload is told the line to write", async () => {
    expect(await contract(preloading(""))).toEqual([
      `bunfig.toml names no [test] preload, so \`bun test\` there passes a toMatchObject over two different dates (oven-sh/bun#44405) — under [test] in bunfig.toml, write preload = [${LINE}]`,
    ]);
  });

  test("without a bunfig.toml is told of both", async () => {
    expect(await contract(without(preloading(""), "bunfig.toml"))).toEqual([
      "bunfig.toml is missing",
      containing(`bunfig.toml does not exist`),
    ]);
  });

  // Each loads something, or nothing, and none of it is the repair. The line
  // it is told to write keeps the preload it has.
  test.each([
    ["names it in a comment", `// ${REPAIR}`],
    ["names it in a string", `export const line = ${JSON.stringify(REPAIR)};\n`],
    ["imports a type from it", 'import type { A } from "@gokayo43/dev-config/to-match-object";\n'],
    ["imports a file that is not there", 'import "./gone.ts";\n'],
    ["will not parse", `${REPAIR}const = ;\n`],
  ])("with a preload file that %s is refused", async (_what, preload) => {
    expect(
      await contract(
        preloading('preload = ["./tests/preload.ts"]\n', { "tests/preload.ts": preload }),
      ),
    ).toEqual([
      containing(
        `no [test] preload in bunfig.toml loads @gokayo43/dev-config/to-match-object, so \`bun test\` there passes a toMatchObject over two different dates (oven-sh/bun#44405) — under [test] in bunfig.toml, write preload = ["./tests/preload.ts",${LINE}]`,
      ),
    ]);
  });

  // `bun test` reads the key under [test] alone.
  test("with the line outside [test] is refused", async () => {
    const tree = preloading("");
    expect(
      await contract({ ...tree, "bunfig.toml": `preload = [${LINE}]\n${tree["bunfig.toml"]}` }),
    ).toEqual([containing("bunfig.toml names no [test] preload")]);
  });

  test("whose cases take the runner from a helper is one too", async () => {
    const tree = preloading("", {
      "src/a.test.ts": 'import { it } from "../tests/runner.ts";\nit("a", () => {});\n',
      "tests/runner.ts": 'export { test as it } from "bun:test";\n',
    });
    expect(await contract(tree)).toEqual([containing("bunfig.toml names no [test] preload")]);
  });
});

test.each([
  ["no test at all", {}],
  ["Playwright specs", { "e2e/a.spec.ts": 'import { test } from "@playwright/test";\ntest;\n' }],
  ["Vitest page tests", { "src/a.test.tsx": 'import { test } from "vitest";\ntest;\n' }],
  // Bun's resolver ignores case, so from "./setup" it answers setup.tsx, which
  // is no file here and cannot be read.
  [
    "a page test beside two files whose names differ in case",
    {
      "src/a.test.tsx": 'import { test } from "vitest";\nimport "./setup";\ntest;\n',
      "src/Setup.tsx": "export {};\n",
      "src/setup.ts": "export {};\n",
    },
  ],
  ["a source that names the runner", { "src/a.ts": 'import "bun:test";\n' }],
])("a repo with %s owes no preload", async (_what, files: Tree) => {
  expect(await contract({ ...withBunfig({ test: FLOOR }), ...files })).toEqual([]);
});

describe("a monorepo", () => {
  const OWN = `[test]\npreload = ["../../node_modules/@gokayo43/dev-config/to-match-object.ts"]\n`;

  // Kills a check that reads the root's bunfig for every package, which bun
  // does not do for a run in one.
  test("is told of the package whose own bunfig.toml does not load it", async () => {
    const tree = monorepo("turbo run test", { "bunfig.toml": CLEAN["bunfig.toml"] ?? "" });
    expect(await contract(tree)).toEqual([
      containing(
        `apps/web/bunfig.toml does not exist, so \`bun test\` there passes a toMatchObject over two different dates (oven-sh/bun#44405) — under [test] in apps/web/bunfig.toml, write preload = ["../../node_modules/@gokayo43/dev-config/to-match-object.ts"]`,
      ),
    ]);
    expect(await contract({ ...tree, "apps/web/bunfig.toml": OWN })).toEqual([]);
    expect(await contract({ ...tree, "apps/web/bunfig.toml": "[test\n" })).toEqual([
      containing("is not valid TOML"),
    ]);
  });

  // Kills a check that reads the packages alone: the suite below runs at the
  // root, where bun reads none of their bunfigs.
  test.each([
    ["bun test --timeout 60000", [containing("bunfig.toml names no [test] preload")]],
    ["turbo run test", []],
  ])("whose suite is `%s`", async (script, expected) => {
    const tree = monorepo(script, {
      "bunfig.toml": withBunfig({ test: FLOOR })["bunfig.toml"] ?? "",
      "apps/web/bunfig.toml": OWN,
    });
    expect(await contract(tree)).toEqual([...expected]);
  });
});
