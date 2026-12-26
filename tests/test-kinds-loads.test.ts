/**
 * What a new test may not load, over small programs that each reach the
 * database, a page, or a place no check can follow, in one way more. Every
 * case names the chain, since a chain that is lost is a test that passes.
 */
import { describe, expect, test } from "bun:test";

import { loadParser } from "../architecture/syntax.ts";
import { judgeLoads } from "../test-kinds/loads.ts";
import { byKind } from "../test-kinds/names.ts";
import type { Settings } from "../test-kinds/settings.ts";
import type { Tree } from "./tree.ts";

const parser = await loadParser();

const RULE = "tests/parts/price.test.ts";
const PROGRAM: Tree = {
  "tsconfig.json": '{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }',
  "src/db/client.ts":
    'import { createPool } from "mysql2/promise";\nexport const db = createPool({});\nexport type Db = typeof db;\n',
  "src/price.ts": "export const price = (cents: number) => cents * 2;\n",
};
const NEVER = {
  rule: [
    { file: "src/db/", why: "it opens the database", except: ["tests/parts/rights/"], but: [] },
    { package: "mysql2", why: "it is the database client", except: [], but: [] },
  ],
  database: [{ file: "src/index.ts", why: "it is the whole server", except: [], but: [] }],
  browser: [],
  check: [],
} satisfies Settings["never"];

/** Each finding as its rule, its two ends and why. */
function judged(tree: Tree, never: Settings["never"] = NEVER): string[] {
  const all: Tree = { ...PROGRAM, ...tree };
  return judgeLoads(
    parser,
    { files: Object.keys(all), read: (path) => all[path] },
    byKind(Object.keys(tree).filter((path) => path.startsWith("tests/parts/"))),
    never,
  ).map(({ rule, file, line, to, why }) => `${rule} ${file}:${line ?? ""} -> ${to}: ${why}`);
}

const CLIENT = `reach ${RULE}:1 -> src/db/client.ts: it opens the database; it is reached by ${RULE}`;
const DRIVER = `reach ${RULE}:1 -> mysql2/promise: it is the database client; it is reached by ${RULE}`;
const throughClient = (between: string): string[] => [
  `${CLIENT}${between} -> src/db/client.ts`,
  `${DRIVER}${between} -> src/db/client.ts -> mysql2/promise`,
];

describe("a rule's test that loads the database", () => {
  test.each<[string, Tree, string[]]>([
    [
      "itself",
      { [RULE]: 'import { db } from "../../src/db/client";\ndb.end();' },
      throughClient(""),
    ],
    [
      "through three files",
      {
        [RULE]: 'import { one } from "../../src/one";\none();',
        "src/one.ts": 'export { two as one } from "./two";',
        "src/two.ts": 'import { three } from "./three";\nexport const two = () => three();',
        "src/three.ts": 'import { db } from "./db/client";\nexport const three = () => db.end();',
      },
      throughClient(" -> src/one.ts -> src/two.ts -> src/three.ts"),
    ],
    [
      "through an alias",
      { [RULE]: 'import { db } from "~/db/client";\ndb.end();' },
      throughClient(""),
    ],
    [
      "through a barrel, though it takes a name from beside it",
      {
        [RULE]: 'import { price } from "~/barrel";\nprice(1);',
        "src/barrel.ts": 'export { price } from "./price";\nexport * from "./db/client";',
      },
      throughClient(" -> src/barrel.ts"),
    ],
    [
      "by import()",
      { [RULE]: 'const { db } = await import("~/db/client");\ndb.end();' },
      throughClient(""),
    ],
    [
      "by a package's own name",
      { [RULE]: 'import mysql from "mysql2";\nmysql.createPool({});' },
      [`reach ${RULE}:1 -> mysql2: it is the database client; it is reached by ${RULE} -> mysql2`],
    ],
    [
      "by a path under a package",
      { [RULE]: 'import { createPool } from "mysql2/promise";\ncreatePool({});' },
      [`${DRIVER} -> mysql2/promise`],
    ],
    [
      "in its types alone",
      {
        [RULE]:
          'import type { Db } from "~/db/client";\nimport { price } from "~/price";\nprice(1 as unknown as Db);',
      },
      [],
    ],
    ["not at all", { [RULE]: 'import { price } from "~/price";\nprice(1);' }, []],
  ])("%s", (_, tree, found) => {
    expect(judged(tree)).toEqual(found);
  });

  test("in a folder whose name reads as a pattern", () => {
    const path = "tests/parts/{-$locale}/[id]/price.test.ts";
    expect(judged({ [path]: 'import mysql from "mysql2";\nmysql.createPool({});' })).toEqual([
      `reach ${path}:1 -> mysql2: it is the database client; it is reached by ${path} -> mysql2`,
    ]);
  });

  test("is refused by its own rule, whatever the entry gives as its reason", () => {
    const why = "this makes a page without a browser";
    const never = { ...NEVER, rule: [{ package: "mysql2", why, except: [], but: [] }] };
    expect(judged({ [RULE]: 'import mysql from "mysql2";\nmysql.createPool({});' }, never)).toEqual(
      [`reach ${RULE}:1 -> mysql2: ${why}; it is reached by ${RULE} -> mysql2`],
    );
  });

  test("a test in `except` is let through by that entry alone", () => {
    const path = "tests/parts/rights/doors.test.ts";
    expect(judged({ [path]: 'import { db } from "~/db/client";\ndb.end();' })).toEqual([
      `reach ${path}:1 -> mysql2/promise: it is the database client; it is reached by ${path} -> src/db/client.ts -> mysql2/promise`,
    ]);
  });

  test("a path in `but` is let in as it is written there, and nothing beside it", () => {
    const entry = { package: "@db/client", why: "it is the client", except: [] };
    const never = { ...NEVER, rule: [{ ...entry, but: ["@db/client/money.js"] }] };
    const loads = (name: string): string[] =>
      judged({ [RULE]: `import { a } from "${name}";\na();` }, never);
    expect(loads("@db/client/money.js")).toEqual([]);
    for (const name of [
      "@db/client",
      "@db/client/money",
      "@db/client/money.jsx",
      "@db/client/pool",
    ]) {
      expect(loads(name)).toEqual([
        `reach ${RULE}:1 -> ${name}: it is the client; it is reached by ${RULE} -> ${name}`,
      ]);
    }
  });

  test("a file that loads what `but` lets in is still refused for the rest it loads", () => {
    const entry = { package: "@db/client", why: "it is the client", except: [] };
    const never = { ...NEVER, rule: [{ ...entry, but: ["@db/client/money.js"] }] };
    const tree = {
      [RULE]: 'import { a } from "~/a";\na();',
      "src/a.ts":
        'import { round } from "@db/client/money.js";\nimport { pool } from "@db/client";\nexport const a = () => round(pool);',
    };
    expect(judged(tree, never)).toEqual([
      `reach ${RULE}:1 -> @db/client: it is the client; it is reached by ${RULE} -> src/a.ts -> @db/client`,
    ]);
  });

  test("a scope is every package in it, and `node:*` every module of Node's by either name", () => {
    const rule = ["@radix-ui", "node:*"].map((name) => ({
      package: name,
      why: "never",
      except: [],
      but: [],
    }));
    const text = ["@radix-ui/react-tabs", "path", "node:fs/promises", "@radix-uix/a", "paths"]
      .map((name, at) => `import a${at} from "${name}";\na${at}();`)
      .join("\n");
    const met = (line: number, name: string): string =>
      `reach ${RULE}:${line} -> ${name}: never; it is reached by ${RULE} -> ${name}`;
    expect(judged({ [RULE]: text }, { ...NEVER, rule })).toEqual([
      met(1, "@radix-ui/react-tabs"),
      met(3, "node:path"),
      met(5, "node:fs/promises"),
    ]);
  });

  test("each kind is held to its own list", () => {
    const path = "tests/parts/stock.db.test.ts";
    const server = { "src/index.ts": 'import "./db/client";' };
    expect(judged({ [path]: 'import "~/db/client";', ...server })).toEqual([]);
    expect(judged({ [path]: 'import "~/index";', ...server })).toEqual([
      `reach ${path}:1 -> src/index.ts: it is the whole server; it is reached by ${path} -> src/index.ts`,
    ]);
  });

  test("a check is held to a rule's list, until it has one of its own", () => {
    const path = "tests/parts/deploy.check.test.ts";
    const opens = { [path]: 'import { db } from "../../src/db/client";\ndb.end();' };
    const asARule = throughClient("").map((said) => said.replaceAll(RULE, path));
    expect(judged(opens, { ...NEVER, check: undefined })).toEqual(asARule);
    expect(judged(opens, { ...NEVER, check: [] })).toEqual([]);
  });
});

describe("an import of which nothing is used as the program runs", () => {
  const keeps = (tsconfig: string, more: Tree = {}): Tree => ({
    "tsconfig.json": tsconfig,
    ...more,
  });
  const KEPT = '{ "compilerOptions": { "verbatimModuleSyntax": true } }';
  const SHARED = "node_modules/@shared/config/tsconfig.base.json";
  const UNUSED = 'import { db } from "../../src/db/client";';
  const INLINE =
    'import { type Db } from "../../src/db/client";\nexport const a = 1 as unknown as Db;';

  test.each<[string, string, Tree]>([
    ["unused, where the compiler keeps it", UNUSED, keeps(KEPT)],
    ["its types alone, where the compiler keeps it", INLINE, keeps(KEPT)],
    [
      "handed on as a type, where the compiler keeps it",
      'export { type Db } from "../../src/db/client";',
      keeps(KEPT),
    ],
    [
      "where a shared config from a package says so",
      UNUSED,
      keeps('{ "extends": "@shared/config/tsconfig.base" }', { [SHARED]: KEPT }),
    ],
    [
      "where the last config it extends says so",
      UNUSED,
      keeps('{ "extends": ["@shared/config/tsconfig.base.json", "./kept.json"] }', {
        [SHARED]: '{ "compilerOptions": { "verbatimModuleSyntax": false } }',
        "kept.json": KEPT,
      }),
    ],
  ])("loads the module: %s", (_, text, tree) => {
    expect(judged({ ...tree, [RULE]: text })).toEqual(throughClient(""));
  });

  test("loads the module from a script, which no compiler reads", () => {
    const tree = { [RULE]: 'import { a } from "~/a.js";\na();' };
    const script = 'import { db } from "./db/client";\nexport const a = () => 1;';
    expect(judged({ ...tree, "src/a.js": script })).toEqual(throughClient(" -> src/a.js"));
    expect(judged({ ...tree, "src/a.ts": script })).toEqual([]);
  });

  test.each<[string, string, Tree]>([
    ["unused, where the compiler erases it", UNUSED, {}],
    ["its types alone, where the compiler erases it", INLINE, {}],
    [
      "where the repository overrules the shared config",
      UNUSED,
      keeps(
        '{ "extends": "@shared/config/tsconfig.base", "compilerOptions": { "verbatimModuleSyntax": false } }',
        { [SHARED]: KEPT },
      ),
    ],
    [
      "`import type`, which is erased everywhere",
      'import type { Db } from "../../src/db/client";\nexport const a = 1 as unknown as Db;',
      keeps(KEPT),
    ],
  ])("loads nothing: %s", (_, text, tree) => {
    expect(judged({ ...tree, [RULE]: text })).toEqual([]);
  });

  test("is no verdict where the shared config is not installed", () => {
    const tree = keeps('{ "extends": "@shared/config/tsconfig.base" }');
    expect(() => judged({ ...tree, [RULE]: UNUSED })).toThrow("@shared/config/tsconfig.base");
  });
});

describe("a trail that cannot be followed", () => {
  const LOST: readonly [string, string, string, string][] = [
    [
      "an import() worked out as the program runs",
      "export const load = (name: string) => import(name);",
      "import(name)",
      "the module this loads is worked out as the program runs, so it was not judged",
    ],
    [
      "an import that lands nowhere",
      'export * from "./gone";',
      "./gone",
      "this import lands on no file git tracks, so what it brings in was not judged",
    ],
    [
      "a file that does not parse",
      "export const = 1;",
      "the whole file",
      "this file does not parse, so nothing in it was judged",
    ],
  ];

  test.each(LOST)("%s is refused within reach", (_, text, to, why) => {
    expect(
      judged({
        [RULE]: 'import { through } from "~/through";\nthrough();',
        "src/through.ts": 'export * as through from "./odd";',
        "src/odd.ts": text,
      }),
    ).toEqual([
      `reach ${RULE}: -> ${to}: ${why}; it stands in line 1 of ${RULE} -> src/through.ts -> src/odd.ts`,
    ]);
  });

  test.each(LOST)("%s is let be out of reach", (_, text) => {
    expect(judged({ [RULE]: 'import "~/price";', "src/odd.ts": text })).toEqual([]);
  });

  test.each(LOST)("%s is let be where nothing is kept from the test", (_, text) => {
    const trail = { "src/odd.ts": text };
    const load = 'import "~/odd";';
    expect(judged({ ...trail, "tests/parts/a.browser.test.ts": load })).toEqual([]);

    const excepted = { ...NEVER, rule: NEVER.rule.slice(0, 1) };
    expect(judged({ ...trail, "tests/parts/rights/a.test.ts": load }, excepted)).toEqual([]);
    expect(judged({ ...trail, "tests/parts/rights/a.test.ts": load })).toHaveLength(1);
    expect(judged({ ...trail, "tests/parts/a.db.test.ts": load })).toHaveLength(1);
  });

  test("the test file itself may be where it ends", () => {
    expect(judged({ [RULE]: '\nimport "./gone";' })).toEqual([
      `reach ${RULE}:2 -> ./gone: this import lands on no file git tracks, so what it brings in was not judged; it stands in line 2 of ${RULE}`,
    ]);
  });

  test("a type that lands nowhere is erased, and hides nothing", () => {
    expect(judged({ [RULE]: 'import type { Made } from "./made-by-the-build";' })).toEqual([]);
  });
});

describe("a page without a browser", () => {
  test.each<[string, string, string]>([
    ["jsdom", 'import { JSDOM } from "jsdom";\nnew JSDOM();', "jsdom"],
    ["happy-dom", 'import { Window } from "happy-dom";\nnew Window();', "happy-dom"],
    [
      "a package of happy-dom's",
      'import { GlobalRegistrator } from "@happy-dom/global-registrator";\nGlobalRegistrator.register();',
      "@happy-dom/global-registrator",
    ],
  ])("%s, through a helper, is refused in every kind", (_, text, to) => {
    const kinds = ["a.test.ts", "a.db.test.ts", "a.browser.test.tsx", "a.check.test.ts"];
    for (const name of kinds) {
      const path = `tests/parts/${name}`;
      const [found, ...more] = judged({ [path]: 'import "~/dom";', "src/dom.ts": text });
      expect(found).toStartWith(`page ${path}:1 -> ${to}: `);
      expect(found).toEndWith(`${path} -> src/dom.ts -> ${to}`);
      expect(more).toEqual([]);
    }
  });

  const byComment = (environment: string): string =>
    `page ${RULE}: -> ${environment}: this makes a page without a browser, by its environment comment`;

  test.each<[string, string[]]>([
    ["// @vitest-environment jsdom", [byComment("jsdom")]],
    ["/**\n * @vitest-environment happy-dom\n */", [byComment("happy-dom")]],
    ["// @vitest-environment node", []],
  ])("the comment %j", (comment, found) => {
    expect(judged({ [RULE]: `${comment}\nimport "~/price";` })).toEqual(found);
  });
});
