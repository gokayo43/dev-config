/**
 * What `test-kinds` says of a repository's settings, its test files' names and
 * places, and its lists of old places and of walks, over real histories, since
 * git alone says which file is new and which was renamed.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { checked } from "../test-kinds/check.ts";
import { settingsIn } from "../test-kinds/settings.ts";
import { git, history, type Tree, without } from "./tree.ts";

const SETTINGS = "test-kinds.json";

interface Entry {
  readonly file?: string;
  readonly package?: string;
  readonly why: string;
  readonly except?: readonly string[];
  readonly but?: readonly string[];
}

/** The settings as a person writes them, right or wrong. */
interface Written {
  readonly walks?: readonly string[];
  readonly places?: readonly string[];
  readonly old?: readonly string[];
  readonly never?: { readonly [kind: string]: readonly Entry[] };
  readonly slower?: {
    readonly [file: string]: { readonly seconds: number; readonly why: string };
  };
}

const settings = (value: Written): Tree => ({ [SETTINGS]: JSON.stringify(value) });
const listed = (...old: readonly string[]): Tree => settings({ old });
/** A text of its own for each file, so that git takes no two for one that was renamed. */
const about = (name: string): string =>
  Array.from({ length: 12 }, (_, at) => `export const ${name}${at} = "${name} ${at}";\n`).join("");

const START: Tree = {
  "package.json": '{ "dependencies": { "mysql2": "3.0.0", "@radix-ui/react-tabs": "1.0.0" } }',
  "tsconfig.json": "{}",
  "src/client.ts": 'import mysql from "mysql2";\nexport const db = mysql.createPool({});\n',
  ...listed("tests/integration/", "tests/unit/"),
  "tests/unit/cars.test.ts": about("cars"),
  "tests/unit/stock.test.ts": about("stock"),
  "tests/integration/orders.test.ts": about("orders"),
  "tests/parts/price.test.ts": about("price"),
};

/** What is refused of the last tree, held against the first: the rule, the file and why. */
async function refused(...trees: readonly Tree[]): Promise<string[]> {
  await using repo = await history(...trees);
  const { refused: found } = await checked(repo.root, repo.revs[0]);
  return found.map(({ rule, file, why }) => `${rule} ${file}: ${why}`);
}

test("a new test file has one of the four names, and no other file needs one", async () => {
  const right = [
    "a.test.ts",
    "a.db.test.ts",
    "a.browser.test.ts",
    "a.browser.test.tsx",
    "a.check.test.ts",
  ];
  const wrong = [
    "b.browser.test.jsx",
    "b.check.db.test.ts",
    "b.check.test.tsx",
    "b.db.spec.ts",
    "b.db.test.tsx",
    "b.spec.ts",
    "b.test.mjs",
    "b.test.tsx",
    "b.unit.test.ts",
  ].map((name) => `src/${name}`);
  const none = ["src/a.testing.ts", "src/test.ts", "src/a.test.json", "e2e/a.spec.ts"];
  await using repo = await history({
    ...START,
    ...settings({ walks: ["e2e/"], old: ["tests/integration/", "tests/unit/"] }),
    ...Object.fromEntries(
      [...right.map((name) => `src/${name}`), ...wrong, ...none].map((path) => [path, "{}"]),
    ),
  });
  const { refused: found, fresh, old } = await checked(repo.root, "HEAD");
  expect(found.map(({ rule, file }) => `${rule} ${file}`)).toEqual(
    wrong.map((path) => `name ${path}`),
  );
  expect(fresh).toEqual({ rule: 2, database: 1, browser: 2, check: 1 });
  expect(old).toBe(3);
});

describe("the list of old places only shrinks", () => {
  const { "tests/unit/cars.test.ts": cars = "", ...others } = START;

  test.each<[string, Tree]>([
    [
      "a place taken out",
      { ...without(START, "tests/integration/orders.test.ts"), ...listed("tests/unit/") },
    ],
    [
      "a pattern written finer",
      {
        ...START,
        ...listed(
          "tests/integration/orders.test.ts",
          "tests/unit/cars.test.ts",
          "tests/unit/stock*",
        ),
      },
    ],
    ["a file renamed inside it", { ...others, "tests/unit/vehicles.test.ts": cars }],
    [
      "a renamed file, named by itself where it went",
      {
        ...others,
        ...listed("tests/integration/", "tests/moved.test.ts", "tests/unit/"),
        "tests/moved.test.ts": cars,
      },
    ],
  ])("%s passes", async (_, tree) => {
    expect(await refused(START, tree)).toEqual([]);
  });

  const isNewPattern = (pattern: string, file: string): string =>
    `old test-kinds.json: \`${pattern}\` is new in \`old\`, the list only shrinks, and the list this branch started from did not name ${file}`;
  const isNewFile = (file: string): string =>
    `old ${file}: this test file is new, and it lies where the tests are still made the old way`;

  test.each<[string, Tree, string[]]>([
    [
      "a place added",
      { ...START, ...listed("tests/integration/", "tests/parts/", "tests/unit/") },
      [isNewPattern("tests/parts/", "tests/parts/price.test.ts")],
    ],
    [
      "a pattern written wider",
      { ...START, ...listed("tests/") },
      [isNewPattern("tests/", "tests/parts/price.test.ts")],
    ],
    [
      "a new file inside it",
      { ...START, "tests/unit/fresh.test.ts": about("fresh") },
      [isNewFile("tests/unit/fresh.test.ts")],
    ],
    [
      "a new file named by a finer pattern",
      {
        ...START,
        ...listed("tests/integration/", "tests/unit/*.test.ts"),
        "tests/unit/fresh.test.ts": about("fresh"),
      },
      [isNewPattern("tests/unit/*.test.ts", "tests/unit/fresh.test.ts")],
    ],
    [
      "a new test moved back into it",
      {
        ...without(START, "tests/parts/price.test.ts"),
        "tests/unit/price.test.ts": about("price"),
      },
      [isNewFile("tests/unit/price.test.ts")],
    ],
    [
      "a helper beside the old tests made into one",
      { ...START, "tests/unit/make.test.ts": about("make") },
      [isNewFile("tests/unit/make.test.ts")],
    ],
    [
      "a pattern that matches no test",
      { ...START, ...listed("tests/gone/", "tests/integration/", "tests/unit/") },
      [
        "settings test-kinds.json: `tests/gone/` in `old` matches no test file outside `walks` and `places`",
      ],
    ],
  ])("%s is refused", async (_, tree, found) => {
    expect(await refused({ ...START, "tests/unit/make.ts": about("make") }, tree)).toEqual(found);
  });

  test("the first list is free, and held to from the next branch on", async () => {
    await using repo = await history(without(START, SETTINGS), START);
    const [before, first] = repo.revs;
    await Bun.write(join(repo.root, SETTINGS), JSON.stringify({ old: ["tests/"] }));
    expect((await checked(repo.root, before)).refused).toEqual([]);
    expect((await checked(repo.root, first)).refused).toHaveLength(1);
  });

  test("it is held against where the branch parted, not against what others took out since", async () => {
    await using repo = await history(START, { ...START, "src/more.ts": about("more") });
    await git(repo.root, ["switch", "--quiet", "--create", "upstream", repo.revs[0] ?? ""]);
    await Bun.write(join(repo.root, SETTINGS), JSON.stringify({ old: ["tests/unit/"] }));
    await git(repo.root, ["-c", "user.name=a", "-c", "user.email=a@b", "commit", "-qam", "less"]);
    await git(repo.root, ["switch", "--quiet", "main"]);
    expect((await checked(repo.root, "upstream")).refused).toEqual([]);
  });
});

describe("the list of walks takes no test out of the check", () => {
  const WALKED: Tree = {
    ...START,
    ...settings({ walks: ["e2e/"], old: ["tests/unit/"] }),
    "e2e/order.spec.ts": about("order"),
  };
  const { "e2e/order.spec.ts": order = "", ...others } = WALKED;
  const walks = (...patterns: readonly string[]): Tree =>
    settings({ walks: patterns, old: ["tests/unit/"] });

  test.each<[string, Tree]>([
    ["a new walk", { ...WALKED, "e2e/invoice.spec.ts": about("invoice") }],
    [
      "a new walk, under a pattern written finer",
      { ...WALKED, ...walks("e2e/*.spec.ts"), "e2e/invoice.spec.ts": about("invoice") },
    ],
    [
      "the walks moved to another folder",
      { ...others, ...walks("walks/"), "walks/order.spec.ts": order },
    ],
  ])("%s passes", async (_, tree) => {
    expect(await refused(WALKED, tree)).toEqual([]);
  });

  const isNewPattern = (pattern: string, files: string): string =>
    `walks test-kinds.json: \`${pattern}\` is new in \`walks\`, the list only shrinks, and the list this branch started from did not name ${files}`;

  const wasATest = (file: string): string =>
    `walks ${file}: this file was a test and no walk where the branch started, and it lies where the walks are`;

  test.each<[string, Tree, string[]]>([
    [
      "a new test's folder added",
      { ...WALKED, ...walks("e2e/", "tests/parts/") },
      [isNewPattern("tests/parts/", "tests/parts/price.test.ts")],
    ],
    [
      "an old test's folder added",
      { ...WALKED, ...settings({ walks: ["e2e/", "tests/unit/"] }) },
      [isNewPattern("tests/unit/", "tests/unit/cars.test.ts, tests/unit/stock.test.ts")],
    ],
    [
      "a folder added for a test no branch held before",
      { ...WALKED, ...walks("e2e/", "slow/"), "slow/year.test.ts": about("year") },
      [isNewPattern("slow/", "slow/year.test.ts")],
    ],
    [
      "a pattern that matches no test yet",
      { ...WALKED, ...walks("e2e/", "later/"), "later/make.ts": about("make") },
      ["settings test-kinds.json: `later/` in `walks` matches no test file"],
    ],
    [
      "a new test moved in among the walks",
      {
        ...without(WALKED, "tests/parts/price.test.ts"),
        "e2e/price.test.ts": about("price"),
      },
      [wasATest("e2e/price.test.ts")],
    ],
    [
      "an old test moved in among the walks",
      { ...without(WALKED, "tests/unit/cars.test.ts"), "e2e/cars.test.ts": about("cars") },
      [wasATest("e2e/cars.test.ts")],
    ],
    [
      "a walk made an old test",
      { ...WALKED, ...settings({ old: ["e2e/", "tests/unit/"] }) },
      [
        "old test-kinds.json: `e2e/` is new in `old`, the list only shrinks, and the list this branch started from did not name e2e/order.spec.ts",
      ],
    ],
  ])("%s is refused", async (_, tree, found) => {
    expect(await refused(WALKED, tree)).toEqual(found);
  });

  test("the first list is free", async () => {
    expect(await refused(without(WALKED, SETTINGS), WALKED)).toEqual([]);
  });
});

describe("the places for new tests", () => {
  const lists = {
    places: ["modules/*/tests/", "tests/program/"],
    old: ["modules/", "tests/unit/"],
  };
  const PLACED: Tree = {
    ...without(without(START, "tests/integration/orders.test.ts"), "tests/parts/price.test.ts"),
    ...settings(lists),
    "modules/stock/reads.test.ts": about("reads"),
    "modules/stock/tests/count.test.ts": about("count"),
  };

  test("a test in one of them is new, though `old` names the folder around it", async () => {
    const tree = { ...PLACED, "modules/orders/tests/a-return.test.ts": about("areturn") };
    await using repo = await history(PLACED, tree);
    const { refused: found, fresh, old } = await checked(repo.root, repo.revs[0]);
    expect(found).toEqual([]);
    expect(fresh.rule).toBe(2);
    expect(old).toBe(3);
  });

  test.each<[string, Tree, string[]]>([
    [
      "a new test outside them, where nothing is old",
      { ...PLACED, "src/price.test.ts": about("price") },
      [
        "place src/price.test.ts: a new test stands in one of the `places` of test-kinds.json, and this is none of them",
      ],
    ],
    [
      "a new test outside them, among the old ones",
      { ...PLACED, "modules/stock/writes.test.ts": about("writes") },
      [
        "old modules/stock/writes.test.ts: this test file is new, and it lies where the tests are still made the old way",
      ],
    ],
    [
      "a place taken out, which would make its tests old ones",
      { ...PLACED, ...settings({ ...lists, places: ["tests/program/"] }) },
      [
        "old modules/stock/tests/count.test.ts: this test file is new, and it lies where the tests are still made the old way",
      ],
    ],
  ])("%s is refused", async (_, tree, found) => {
    expect(await refused(PLACED, tree)).toEqual(found);
  });
});

describe("the settings", () => {
  const why = "it is the database client";

  test("name nothing that is not there", async () => {
    const tree = {
      ...START,
      ...settings({
        old: ["tests/integration/", "tests/unit/"],
        never: {
          rule: [
            { file: "src/clients.ts", why },
            { file: "src/client.ts", why, except: ["tests/parts/rights/"] },
            { package: "mysql2/promise", why },
            ...["fs", "node:*", "bun:sqlite", "@radix-ui"].map((name) => ({ package: name, why })),
          ],
          database: [{ file: "package.json", why }],
          browser: ["mysql", "@radix"].map((name) => ({ package: name, why })),
        },
        slower: {
          "tests/parts/gone.test.ts": { seconds: 3, why },
          "tests/unit/cars.test.ts": { seconds: 3, why },
        },
      }),
    };
    expect(await refused(tree)).toEqual([
      "settings test-kinds.json: no source file git tracks matches `src/clients.ts` in `never.rule`",
      "settings test-kinds.json: `tests/parts/rights/` in an `except` of `never.rule` matches no new test of that kind",
      "settings test-kinds.json: no source file git tracks matches `package.json` in `never.database`",
      "settings test-kinds.json: no package.json names `mysql` in `never.browser`",
      "settings test-kinds.json: no package.json names `@radix` in `never.browser`",
      "settings test-kinds.json: `tests/parts/gone.test.ts` in `slower` is no new test file",
      "settings test-kinds.json: `tests/unit/cars.test.ts` in `slower` is no new test file",
    ]);
  });

  test.each<[string, string, string]>([
    ["no JSON", "<<<<<<< ours", "is not JSON"],
    ["another shape", "[]", "is no object"],
    ["a misspelt key", '{ "nevre": {} }', "holds `nevre`"],
    ["a kind there is not", '{ "never": { "rules": [] } }', "holds `rules`"],
    ["a list that is none", '{ "old": "tests/" }', "is no list of paths"],
    ["no reason", '{ "never": { "rule": [{ "package": "a" }] } }', "has no `why`"],
    ["no end", '{ "never": { "rule": [{ "why": "c" }] } }', "names no `file` or `package`"],
    [
      "a `but` that is not under its package",
      '{ "never": { "rule": [{ "package": "@a/b", "but": ["@a/bc"], "why": "c" }] } }',
      "names `@a/bc`, which is not under `@a/b`",
    ],
    [
      "a `but` that is the package itself",
      '{ "never": { "rule": [{ "package": "@a/b", "but": ["@a/b"], "why": "c" }] } }',
      "names `@a/b`, which is not under `@a/b`",
    ],
    [
      "a `but` beside a file",
      '{ "never": { "rule": [{ "file": "a.ts", "but": ["b"], "why": "c" }] } }',
      "goes with a `package`",
    ],
    [
      "two ends",
      '{ "never": { "rule": [{ "package": "a", "file": "b", "why": "c" }] } }',
      "or it names both",
    ],
    [
      "a limit that is no number",
      '{ "slower": { "a.test.ts": { "seconds": "8", "why": "c" } } }',
      '`{ "seconds": 8, "why": "…" }`',
    ],
    [
      "a limit with no reason",
      '{ "slower": { "a.test.ts": { "seconds": 8 } } }',
      '`{ "seconds": 8, "why": "…" }`',
    ],
  ])("that hold %s are refused whole", (_, text, says) => {
    expect(() => settingsIn(text, SETTINGS)).toThrow(says);
  });
});
