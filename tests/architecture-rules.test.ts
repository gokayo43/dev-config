/**
 * Each rule on its likeliest wrong case and on the nearest right one, over
 * small trees of the lending library.
 */
import { describe, expect, test } from "bun:test";

import { join } from "node:path";

import { mapOf } from "../architecture/load.ts";
import type { Architecture } from "../architecture/map.ts";
import { must } from "../narrowing.ts";
import { judged, linesOf } from "./architecture-library.ts";
import { scratch, type Tree } from "./tree.ts";

const ROOT = join(import.meta.dir, "..");

const OK = "export const ok = 1;";

const LOANS = { title: "Loans", paths: ["src/loans/"], uses: ["books"] } as const;
const MAP: Architecture = {
  base: ["src/base/"],
  wiring: ["src/app.ts", "src/wiring/"],
  pages: ["src/pages/"],
  tests: ["**/*.test.ts"],
  subjects: {
    books: { title: "Books", paths: ["src/books/"], uses: [] },
    loans: LOANS,
    desk: { title: "Desk", paths: ["src/desk/"], uses: ["books"], uncut: true },
    shelf: {
      title: "Shelves",
      paths: ["src/shelf/"],
      uses: ["books"],
      fronts: ["src/shelf/front.ts"],
      uncut: true,
    },
  },
};

/** One file for each pattern of the map, so that a case adds only what it is about. */
const FILES: Tree = {
  "src/base/text.ts": OK,
  "src/app.ts": OK,
  "src/wiring/router.ts": OK,
  "src/pages/home.ts": OK,
  "src/books/index.ts": OK,
  "src/loans/index.ts": OK,
  "src/desk/any.ts": OK,
  "src/shelf/front.ts": OK,
};

const takes = (path: string): string => `import { ok } from "~/${path}"; export const got = ok;`;

function found(tree: Tree, map: Partial<Architecture> = {}): string[] {
  const judgement = judged({ ...MAP, ...map }, { ...FILES, ...tree });
  if (judgement.errors.length > 0) throw new Error(JSON.stringify(judgement.errors));
  return linesOf(judgement);
}

/** What each part of a cut subject may import of its own subject, as the design orders them. */
const MAY: Readonly<Record<string, string>> = {
  doors: "doors steps store client rules tables model",
  steps: "steps store client rules tables model",
  store: "store rules tables model",
  client: "client rules tables model",
  rules: "rules model",
  tables: "tables model",
  model: "model",
  queries: "queries doors rules model",
  screens: "screens queries rules model",
  index: "index steps store client rules tables model",
  server: "server index steps store client rules tables model",
};
const PARTS = Object.keys(MAY);

describe("layer", () => {
  test.each(PARTS.flatMap((from) => PARTS.map((to) => [from, to] as const)))(
    "%s importing %s",
    (from, to) => {
      const allowed = (MAY[from] ?? "").split(" ").includes(to);
      const rule = to === "doors" ? "door" : "layer";
      expect(
        found({
          [`src/books/${from}/one.ts`]: takes(`books/${to}/two`),
          [`src/books/${to}/two.ts`]: OK,
        }),
      ).toEqual(allowed ? [] : [`${rule} src/books/${from}/one.ts -> src/books/${to}/two.ts`]);
    },
  );

  test("rules take a type of tables, and no value", () => {
    const tables = { "src/books/tables.ts": "export type Row = 1; export const ok = 1;" };
    const rule = "src/books/rules.ts";
    expect(
      found({ ...tables, [rule]: 'import type { Row } from "./tables"; export type R = Row;' }),
    ).toEqual([]);
    expect(found({ ...tables, [rule]: takes("books/tables") })).toEqual([
      `layer ${rule} -> src/books/tables.ts`,
    ]);
  });

  test("a type counts, since a layer is what a file knows", () => {
    expect(
      found({
        "src/books/model.ts": 'import type { ok } from "./store"; export type R = typeof ok;',
        "src/books/store.ts": OK,
      }),
    ).toEqual(["layer src/books/model.ts -> src/books/store.ts"]);
  });

  test("a subject that is not cut has no layers", () => {
    expect(found({ "src/desk/model.ts": takes("desk/doors"), "src/desk/doors.ts": OK })).toEqual(
      [],
    );
  });

  // Killed: an open subject held to fronts it cannot name.
  test.each([true, "open"] as const)(
    "a subject without fronts is imported anywhere where uncut is %p",
    (uncut) => {
      const desk = { title: "Desk", paths: ["src/desk/"], uses: [], uncut };
      const subjects = { ...MAP.subjects, desk, loans: { ...LOANS, uses: ["desk"] } };
      expect(found({ "src/loans/index.ts": takes("desk/any") }, { subjects })).toEqual([]);
    },
  );
});

interface Pair {
  readonly map?: Partial<Architecture>;
  /** What both cases hold. */
  readonly given?: Tree;
  readonly wrong: Tree;
  readonly lines: readonly string[];
  readonly right: Tree;
}

const RESERVED: Partial<Architecture> = {
  reserved: [
    { file: "src/base/database.ts", by: ["src/*/store.ts"], why: "it opens the database" },
    { package: "node:fs", by: ["src/base/"], why: "it reads the disk" },
  ],
};
const CLIENT: Partial<Architecture> = {
  unreachable: [
    {
      from: { directive: "use client" },
      to: [{ file: "src/base/database.ts" }, { package: "node:*" }],
      why: "a browser has none of it",
    },
  ],
};
const DATABASE: Tree = { "src/base/database.ts": OK };

/** What a browser may not load, and a chain through a door to it. */
const BROWSER = {
  to: [{ file: "src/base/database.ts" }],
  why: "a browser has no database",
} as const;
const ASKED: Tree = {
  ...DATABASE,
  "src/books/doors.ts": takes("base/database"),
  "src/books/queries.ts": takes("books/doors"),
};

const PAIRS: readonly (readonly [string, Pair])[] = [
  [
    "order: a subject the other does not use",
    {
      wrong: { "src/books/steps.ts": takes("loans") },
      lines: ["order src/books/steps.ts -> src/loans/index.ts"],
      right: { "src/loans/steps.ts": takes("books") },
    },
  ],
  [
    "order: its type alone",
    {
      wrong: { "src/desk/a.ts": 'import type { ok } from "~/loans"; export type A = typeof ok;' },
      lines: ["order src/desk/a.ts -> src/loans/index.ts"],
      right: { "src/desk/a.ts": 'import type { ok } from "~/books"; export type A = typeof ok;' },
    },
  ],
  [
    "front: a file behind the front of a cut subject",
    {
      given: { "src/books/store.ts": OK },
      wrong: { "src/desk/a.ts": takes("books/store") },
      lines: ["front src/desk/a.ts -> src/books/store.ts"],
      right: {
        "src/desk/a.ts": takes("books"),
        "src/books/index.ts": 'export { ok } from "./store";',
      },
    },
  ],
  [
    "front: a file further down in a folder front",
    {
      given: { "src/books/server/deep/a.ts": OK, "src/books/server/a.ts": OK },
      wrong: { "src/desk/a.ts": takes("books/server/deep/a") },
      lines: ["front src/desk/a.ts -> src/books/server/deep/a.ts"],
      right: { "src/desk/a.ts": takes("books/server/a") },
    },
  ],
  [
    "front: a file no front of an uncut subject names",
    {
      given: { "src/shelf/back.ts": OK },
      wrong: { "src/pages/a.ts": takes("shelf/back") },
      lines: ["front src/pages/a.ts -> src/shelf/back.ts"],
      right: { "src/pages/a.ts": takes("shelf/front") },
    },
  ],
  [
    "front: screens in what is no screen",
    {
      given: { "src/books/screens/cover.tsx": OK },
      wrong: { "src/loans/steps.ts": takes("books/screens/cover") },
      lines: ["front src/loans/steps.ts -> src/books/screens/cover.tsx"],
      right: {
        "src/loans/screens.tsx": takes("books/screens/cover"),
        "src/pages/a.ts": takes("books/screens/cover"),
      },
    },
  ],
  [
    "front: queries in what a browser does not load",
    {
      given: { "src/books/queries.ts": OK },
      wrong: {
        "src/loans/doors.ts": takes("books/queries"),
        "src/loans/index.ts": takes("books/queries"),
        "src/loans/server.ts": takes("books/queries"),
        "src/loans/steps.ts": takes("books/queries"),
      },
      lines: [
        "front src/loans/doors.ts -> src/books/queries.ts",
        "front src/loans/index.ts -> src/books/queries.ts",
        "front src/loans/server.ts -> src/books/queries.ts",
        "front src/loans/steps.ts -> src/books/queries.ts",
      ],
      right: {
        "src/desk/a.ts": takes("books/queries"),
        "src/loans/queries.ts": takes("books/queries"),
        "src/loans/screens.tsx": takes("books/queries"),
        "src/pages/a.ts": takes("books/queries"),
      },
    },
  ],
  [
    "front: screens in queries, which a page loads before it draws",
    {
      given: { "src/books/screens.tsx": OK },
      wrong: { "src/loans/queries.ts": takes("books/screens") },
      lines: ["front src/loans/queries.ts -> src/books/screens.tsx"],
      right: { "src/loans/screens.tsx": takes("books/screens") },
    },
  ],
  [
    "door: a door in another subject's queries",
    {
      given: { "src/books/doors.ts": OK },
      wrong: { "src/loans/queries.ts": takes("books/doors") },
      lines: ["door src/loans/queries.ts -> src/books/doors.ts"],
      right: { "src/books/queries.ts": takes("books/doors") },
    },
  ],
  [
    "door: a door in another subject",
    {
      given: { "src/books/doors/lend.ts": OK },
      wrong: { "src/loans/doors/lend.ts": takes("books/doors/lend") },
      lines: ["door src/loans/doors/lend.ts -> src/books/doors/lend.ts"],
      right: {
        "src/wiring/router.ts": takes("books/doors/lend"),
        "src/books/doors/more.ts": takes("books/doors/lend"),
      },
    },
  ],
  [
    "base: a subject in the base",
    {
      wrong: { "src/base/a.ts": takes("books") },
      lines: ["base src/base/a.ts -> src/books/index.ts"],
      right: { "src/base/a.ts": takes("base/text"), "src/books/steps.ts": takes("base/text") },
    },
  ],
  [
    "wiring: the wiring in a page",
    {
      wrong: { "src/pages/a.ts": takes("wiring/router") },
      lines: ["wiring src/pages/a.ts -> src/wiring/router.ts"],
      right: { "src/app.ts": takes("wiring/router") },
    },
  ],
  [
    "pages: a page in a subject",
    {
      wrong: { "src/desk/a.ts": takes("pages/home") },
      lines: ["pages src/desk/a.ts -> src/pages/home.ts"],
      right: { "src/pages/a.ts": takes("pages/home"), "src/app.ts": takes("pages/home") },
    },
  ],
  [
    "circle: two files that load each other, one as it runs",
    {
      given: { "src/desk/a.ts": 'export const ok = () => import("./b");' },
      wrong: { "src/desk/b.ts": takes("desk/a") },
      lines: ["circle src/desk/a.ts -> src/desk/b.ts", "circle src/desk/b.ts -> src/desk/a.ts"],
      right: { "src/desk/b.ts": 'import type { ok } from "./a"; export type B = typeof ok;' },
    },
  ],
  [
    "reserved: a file of the program",
    {
      map: RESERVED,
      given: { ...DATABASE, "src/base/disk.ts": 'import "node:fs";' },
      wrong: { "src/books/steps.ts": takes("base/database") },
      lines: ["reserved src/books/steps.ts -> src/base/database.ts"],
      right: {
        "src/books/store.ts": takes("base/database"),
        "src/books/steps.ts":
          'import type { ok } from "~/base/database"; export type A = typeof ok;',
      },
    },
  ],
  [
    "reserved: a package, by either of its names and by a part of it",
    {
      map: RESERVED,
      given: DATABASE,
      wrong: { "src/desk/a.ts": 'import "fs";', "src/desk/b.ts": 'import "node:fs/promises";' },
      lines: ["reserved src/desk/a.ts -> node:fs", "reserved src/desk/b.ts -> node:fs/promises"],
      right: { "src/base/a.ts": 'import "fs";', "src/desk/a.ts": 'import "node:fsevents";' },
    },
  ],
  [
    "reserved: a package the map names without `node:`",
    {
      map: { reserved: [{ package: "fs", by: [], why: "it reads the disk" }] },
      wrong: { "src/desk/a.ts": 'import "fs";', "src/desk/b.ts": 'import "node:fs/promises";' },
      lines: ["reserved src/desk/a.ts -> node:fs", "reserved src/desk/b.ts -> node:fs/promises"],
      right: { "src/desk/a.ts": 'import "fs-extra";' },
    },
  ],
  [
    "reserved: a module of Bun's, which is a package under Node as well",
    {
      map: { reserved: [{ package: "bun:sqlite", by: [], why: "it opens a database" }] },
      wrong: { "src/desk/a.ts": 'import { Database } from "bun:sqlite"; new Database();' },
      lines: ["reserved src/desk/a.ts -> bun:sqlite"],
      right: { "src/desk/a.ts": 'import { $ } from "bun"; $;' },
    },
  ],
  [
    "unreachable: through a file between",
    {
      map: CLIENT,
      given: { ...DATABASE, "src/desk/between.ts": takes("base/database") },
      wrong: { "src/desk/a.tsx": `"use client"; import "./between";` },
      lines: ["unreachable src/desk/a.tsx -> src/base/database.ts"],
      right: { "src/desk/a.tsx": `"use client"; import type {} from "./between";` },
    },
  ],
  [
    "unreachable: a module of Node's",
    {
      map: CLIENT,
      given: DATABASE,
      wrong: { "src/desk/a.tsx": `"use client"; import "crypto";` },
      lines: ["unreachable src/desk/a.tsx -> node:crypto"],
      // Bun has modules of these names of its own, which are packages all the same.
      right: {
        "src/desk/a.tsx": `"use client"; import "crypto-js"; import "ws"; import "undici";`,
      },
    },
  ],
  // Kills an end the walk goes past, and one that ends its importer's other chains too.
  [
    "unreachable: past a file a compiler replaces by a call, named by a pattern",
    {
      map: {
        unreachable: [
          { ...BROWSER, from: { files: ["src/pages/"] }, endsAt: { files: ["src/*/doors.ts"] } },
        ],
      },
      given: { ...ASKED, "src/pages/a.ts": 'import "~/books/queries";' },
      wrong: { "src/books/queries.ts": 'import "~/books/doors"; import "~/base/database";' },
      lines: ["unreachable src/pages/a.ts -> src/base/database.ts"],
      right: {},
    },
  ],
  [
    "unreachable: past a file a compiler replaces by a call, named by its directive",
    {
      map: {
        unreachable: [
          { ...BROWSER, from: { directive: "use client" }, endsAt: { directive: "use server" } },
        ],
      },
      given: { ...ASKED, "src/books/doors.ts": `"use server"; ${takes("base/database")}` },
      wrong: {
        "src/pages/a.ts": `"use client"; import "~/books/queries"; import "~/base/database";`,
      },
      lines: ["unreachable src/pages/a.ts -> src/base/database.ts"],
      right: { "src/pages/a.ts": `"use client"; import "~/books/queries";` },
    },
  ],
  [
    "unread: an import that lands on nothing",
    {
      wrong: { "src/desk/a.ts": 'import "./gone"; import "./gone.css";' },
      lines: ["unread src/desk/a.ts -> ./gone", "unread src/desk/a.ts -> ./gone.css"],
      right: { "src/desk/a.ts": 'import "./here.css";', "src/desk/here.css": "" },
    },
  ],
  [
    "unread: a module chosen as the program runs",
    {
      wrong: { "src/desk/a.ts": "export const f = (name) => import(`./${name}`);" },
      lines: ["unread src/desk/a.ts -> import(`./${name}`)"],
      right: { "src/desk/a.ts": "export const f = () => import(`./any`);" },
    },
  ],
  [
    "unread: a file that does not parse",
    {
      wrong: { "src/desk/a.ts": "export const = ;" },
      lines: ["unread src/desk/a.ts -> the whole file"],
      right: { "src/desk/a.ts": "export const a = 1;" },
    },
  ],
  [
    "unread: a file the map leaves outside",
    {
      map: { outside: [{ paths: ["made/"], why: "a program writes it" }] },
      given: { "made/names.ts": OK },
      wrong: { "src/desk/a.ts": 'import { ok } from "../../made/names"; export const a = ok;' },
      lines: ["unread src/desk/a.ts -> made/names.ts"],
      right: { "src/desk/a.ts": OK },
    },
  ],
  [
    "a test is judged by nobody, so a file that is judged may not take from it",
    {
      given: { "src/books/a.test.ts": `${takes("loans")} import "./gone"; Date.now();` },
      wrong: { "src/books/steps.ts": 'import "./a.test";' },
      lines: ["unread src/books/steps.ts -> src/books/a.test.ts"],
      right: { "src/books/b.test.ts": 'import "./a.test";' },
    },
  ],
];

describe("a rule", () => {
  test.each(PAIRS)("%s", (_, { map, given, wrong, lines, right }) => {
    expect(found({ ...given, ...wrong }, map)).toEqual([...lines]);
    expect(found({ ...given, ...right }, map)).toEqual([]);
  });
});

test.each([
  ["a file", 'import "~/base/database";'],
  ["a package", 'import "node:crypto";'],
])("the line of a chain that starts with %s is the import's", (_, written) => {
  const source = `"use client";\n\n${written}`;
  const { findings } = judged(
    { ...MAP, ...CLIENT },
    { ...FILES, ...DATABASE, "src/desk/a.tsx": source },
  );
  expect(findings.map(({ rule, line }) => [rule, line])).toEqual([["unreachable", 3]]);
});

// Kills one answer for every caller: a screen that is sent to the step is refused there too.
test.each([
  ["src/books/screens.tsx", "through the queries of books"],
  ["src/loans/screens.tsx", "through the queries of books"],
  ["src/loans/queries.ts", "through the queries of books"],
  ["src/pages/a.ts", "through the queries of books"],
  ["src/books/index.ts", "call the step"],
  ["src/loans/steps.ts", "call the step"],
  ["src/desk/a.ts", "call the step"],
])("the refusal of a door names the way for %s", (from, says) => {
  const { findings } = judged(MAP, {
    ...FILES,
    "src/books/doors.ts": OK,
    [from]: takes("books/doors"),
  });
  expect(findings.map(({ rule, fix }) => [rule, fix.includes(says)])).toEqual([["door", true]]);
});

/** The library as the page's example map has it, with a screen that asks its door through `queries`. */
const EXAMPLE: Tree = {
  "generated/names.ts": OK,
  "architecture.ts": OK,
  "vite.config.ts": OK,
  "src/base/database.ts": 'import * as library from "~/library/tables"; export const db = library;',
  "src/server.ts": OK,
  "src/pages/home.tsx": OK,
  "src/library/tables.ts":
    'import { mysqlTable } from "drizzle-orm/mysql-core"; export const books = mysqlTable("books", {});',
  "src/library/store.ts": 'import { db } from "~/base/database"; export const open = () => db;',
  "src/library/doors.ts": '"use server"; import { open } from "./store"; export const list = open;',
  "src/library/queries.ts": 'import { list } from "./doors"; export const asked = () => list();',
  "src/library/screens.tsx":
    '"use client"; import { asked } from "./queries"; export const a = asked;',
  "src/desk/index.ts":
    'import { mysqlTable } from "drizzle-orm/mysql-core"; export const loans = mysqlTable("loans", {});',
  "src/loans.ts": OK,
};

// Kills an example whose `unreachable` refuses the chain the page tells a reader to build.
test("the page's example map takes a screen that asks through queries", async () => {
  const page = await Bun.file(join(ROOT, "docs/gates/architecture.md")).text();
  const [, example = ""] =
    /```ts\nimport \{ defineArchitecture \}.*\n([\s\S]*?)```/.exec(page) ?? [];
  await using folder = await scratch();
  // The package itself would bring the whole gate into this process, half of it never called.
  await Bun.write(
    join(folder.root, "architecture.ts"),
    `const defineArchitecture = <T>(map: T): T => map;\n${example}`,
  );
  const { errors, findings } = judged(must(await mapOf(folder.root)), EXAMPLE);

  expect(errors).toEqual([]);
  expect(findings.filter(({ rule }) => rule === "unreachable")).toEqual([]);
});

describe("pure", () => {
  const rule = "src/loans/rules.ts";

  // Its own index hands no queries out, so a front that is not cut yet is the way they come.
  test("a rule that takes a question to the server from a front that is not cut", () => {
    const map: Partial<Architecture> = {
      subjects: { ...MAP.subjects, loans: { ...LOANS, uses: ["shelf"] } },
    };
    const tree: Tree = {
      "src/books/queries.ts": OK,
      "src/shelf/front.ts": 'export { ok } from "~/books/queries";',
    };
    expect(found({ ...tree, [rule]: takes("shelf/front") }, map)).toEqual([
      `pure ${rule} -> src/shelf/front.ts`,
    ]);
    expect(found({ ...tree, "src/loans/screens.tsx": takes("shelf/front") }, map)).toEqual([]);
  });

  test.each([
    ["Date.now()", "Date.now"],
    ["new Date()", "new Date()"],
    ["Date()", "Date()"],
    ["Math.random()", "Math.random"],
    ["performance.now()", "performance.now"],
    ["crypto.randomUUID()", "crypto.randomUUID"],
    ["globalThis.crypto.randomUUID()", "globalThis.crypto.randomUUID"],
  ])("a rule that calls %s", (written, line) => {
    const source = `export const late = () => ${written};`;
    expect(found({ [rule]: source })).toEqual([`pure ${rule} -> ${line}`]);
    expect(found({ "src/loans/steps.ts": source })).toEqual([]);
  });

  test.each([
    [
      "by name",
      'import { randomUUID } from "node:crypto"; export const id = () => randomUUID();',
      "randomUUID",
    ],
    [
      "by another name",
      'import { randomInt as pick } from "crypto"; export const id = () => pick(9);',
      "pick",
    ],
    [
      "off its module",
      'import * as all from "node:crypto"; export const id = () => all.randomBytes(9);',
      "all.randomBytes",
    ],
    [
      "from a constant",
      "const { getRandomValues } = crypto; export const id = () => getRandomValues(row);",
      "getRandomValues",
    ],
    ["to hand it on", "export const clock = { now: Date.now };", "Date.now"],
  ])("a rule that takes the clock or chance %s", (_, source, line) => {
    expect(found({ [rule]: source })).toEqual([`pure ${rule} -> ${line}`]);
    expect(found({ "src/loans/steps.ts": source })).toEqual([]);
  });

  test("a rule that takes a digest of the same module", () => {
    const source =
      'import { createHash } from "node:crypto"; export const hash = (text) => createHash(text);';
    expect(found({ [rule]: source })).toEqual([]);
  });

  test("a rule handed the time", () => {
    const source =
      "export const late = (now: Date) => new Date(now.getTime() + 1) > new Date(0); export const now = { now: () => 1 }.now();";
    expect(found({ [rule]: source })).toEqual([]);
  });

  test("a name of the rule's own called Date", () => {
    expect(found({ [rule]: "export const late = (Date) => Date.now();" })).toEqual([]);
  });

  test("a rule that imports what is reserved, even where it is allowed to", () => {
    const map: Partial<Architecture> = {
      reserved: [
        { file: "src/base/database.ts", by: ["src/loans/"], why: "it opens the database" },
      ],
    };
    expect(found({ ...DATABASE, [rule]: takes("base/database") }, map)).toEqual([
      `pure ${rule} -> src/base/database.ts`,
    ]);
    expect(
      found(
        {
          ...DATABASE,
          [rule]: 'import type { ok } from "~/base/database"; export type A = typeof ok;',
        },
        map,
      ),
    ).toEqual([]);
  });

  // One front hands out a step, a rule and a rule's file whole: the name decides, not the front.
  const books: Tree = {
    "src/books/index.ts":
      'export { lend as give } from "./steps"; export { price } from "./rules"; export * from "./store"; import { ask } from "./client"; export { ask };',
    "src/books/steps.ts": "export const lend = () => 1;",
    "src/books/rules.ts": "export const price = () => 1;",
    "src/books/store.ts": "export const save = () => 1;",
    "src/books/client.ts": "export const ask = () => 1;",
  };
  test.each([
    ["give", true],
    ["save", true],
    ["ask", true],
    ["price", false],
    ["* as all", true],
  ])("a rule that takes %s from another subject's front", (name, refused) => {
    const clause = name.startsWith("*") ? name : `{ ${name} }`;
    const local = name.split(" ").at(-1) ?? "";
    expect(
      found({ ...books, [rule]: `import ${clause} from "~/books"; export const a = ${local};` }),
    ).toEqual(refused ? [`pure ${rule} -> src/books/index.ts`] : []);
    expect(
      found({
        ...books,
        "src/loans/steps.ts": `import ${clause} from "~/books"; export const a = ${local};`,
      }),
    ).toEqual([]);
  });
});

describe("a joint", () => {
  const joint = (file: string, may: string): Partial<Architecture> => ({
    joints: [{ file, may, why: "it hands the database every table" }],
  });
  const client = { "src/base/client.ts": takes("books/tables"), "src/books/tables.ts": OK };

  test("lifts `base` for its file and its target, and nothing else", () => {
    const map = joint("src/base/client.ts", "src/*/tables.ts");
    expect(found(client, map)).toEqual([]);
    expect(
      found(
        {
          ...client,
          "src/base/client.ts": `${takes("books/tables")} import "~/books/store";`,
          "src/books/store.ts": OK,
        },
        map,
      ),
    ).toEqual(["base src/base/client.ts -> src/books/store.ts"]);
    expect(found({ ...client, "src/base/other.ts": takes("books/tables") }, map)).toEqual([
      "base src/base/other.ts -> src/books/tables.ts",
    ]);
  });

  test.each([
    ["whose import is gone", "src/base/client.ts", { ...client, "src/base/client.ts": OK }],
    [
      "that needs none",
      "src/base/client.ts",
      { ...client, "src/base/client.ts": takes("base/text"), "src/base/tables.ts": OK },
    ],
    [
      "that is no file of the base",
      "src/desk/any.ts",
      { ...client, "src/desk/any.ts": takes("books/tables") },
    ],
  ])("%s is an error", (_, file, tree) => {
    const { errors } = judged({ ...MAP, ...joint(file, "src/*/tables.ts") }, { ...FILES, ...tree });
    expect(errors.map((error) => error.file)).toEqual([file]);
  });
});
