/**
 * The architecture gate as a repository runs it: over git's own files, from
 * its map on disk, against the commit its branch started from. A status and a
 * file written are only a process's, so each case runs one.
 */
import { describe, expect, test } from "bun:test";
import { cp, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { plainly } from "../.github/actions/_lib/gate.ts";
import {
  type Fixture,
  git,
  history,
  IDENTITY,
  outside,
  owning,
  scratch,
  type Tree,
  under,
} from "./tree.ts";

const ROOT = join(import.meta.dir, "..");
const SOURCE = ["bun", "--no-install", join(ROOT, "architecture-command.ts")];
const BUILT = join(ROOT, "dist", "architecture-command.js");
const LIST = "architecture.exceptions.json";

interface Ran {
  /** What it printed: the findings, apart from what a runtime warns of. */
  readonly said: string;
  readonly warned: string;
  readonly status: number;
}

async function spawned(argv: readonly string[], cwd: string): Promise<Ran> {
  const run = Bun.spawn([...argv], { cwd, env: plainly(Bun.env), stdout: "pipe", stderr: "pipe" });
  const [out, err, status] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  return { said: out, warned: err, status };
}

const command = async (root: string, ...args: readonly string[]): Promise<Ran> =>
  await spawned([...SOURCE, ...args], root);

const MAP = `export default {
  base: ["src/base/", "architecture.ts"],
  tables: { reader: "drizzle" },
  subjects: {
    books: { title: "Books", paths: ["src/books/"], uses: [], tables: ["books"] },
    desk: { title: "Desk", paths: ["src/desk/"], uses: ["books"], uncut: true },
  },
};
`;
const CLEAN: Tree = {
  "architecture.ts": MAP,
  "tsconfig.json": '{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }',
  "src/base/text.ts": "export const text = 1;\n",
  "src/books/index.ts": 'export { list } from "./store";\n',
  "src/books/store.ts":
    'import { books } from "./tables";\nexport const list = (db) => db.select().from(books);\n',
  "src/books/tables.ts":
    'import { mysqlTable } from "drizzle-orm/mysql-core";\nexport const books = mysqlTable("books", {});\n',
  "src/desk/a.ts": 'import { list } from "~/books";\nexport const all = list;\n',
};
const WRONG = {
  "src/desk/b.ts":
    'import { books } from "~/books/tables";\n\nexport const drop = (db) => db.delete(books);\n',
};
const WRONG_LINES = ["front src/desk/b.ts -> src/books/tables.ts", "write src/desk/b.ts -> books"];
const listed = (lines: readonly string[], redrawn: readonly string[] = []): string =>
  `${JSON.stringify({ lines, redrawn }, null, 2)}\n`;

/** A branch whose trees follow each other, with origin's default branch at the first. */
async function branch(...trees: readonly Tree[]): Promise<Fixture> {
  await using making = new AsyncDisposableStack();
  const { root, revs } = making.use(await history(...trees));
  await git(root, ["update-ref", "refs/remotes/origin/main", revs[0] ?? ""]);
  await git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  return owning(making, { root });
}

/** A clone two commits deep of the merge GitHub tests a pull request on: `change` merged into `CLEAN`, whose list is empty. */
async function pullRequest(change: Tree): Promise<Fixture> {
  await using from = await history({ ...CLEAN, [LIST]: listed([]) }, change);
  const [base = "", head = ""] = from.revs;
  const merge = await git(from.root, [
    ...IDENTITY,
    "commit-tree",
    `${head}^{tree}`,
    `-p${base}`,
    `-p${head}`,
    "-mMerge",
  ]);
  await git(from.root, ["branch", "merge", merge.trim()]);
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await scratch());
  await rm(root, { recursive: true });
  const url = pathToFileURL(from.root).href;
  await git(from.root, ["clone", "--quiet", "--depth=2", "--branch=merge", url, root]);
  return owning(making, { root });
}

const listOn = async (root: string): Promise<string> => await Bun.file(join(root, LIST)).text();

describe("the command", () => {
  test("passes a clean tree", async () => {
    await using repo = await branch(CLEAN);
    const { said, status } = await command(repo.root);
    expect(said).toBe("::notice::the architecture check passes, with 0 exceptions on the list\n");
    expect(status).toBe(0);
  });

  // Killed: a base that is HEAD itself, where a crossing put on the list with the change passes.
  test("holds a pull request's merge against its first parent, in a clone two commits deep", async () => {
    await using clean = await pullRequest({ ...CLEAN, "src/desk/c.ts": "export {};\n" });
    expect((await command(clean.root, "--base", "HEAD^1")).status).toBe(0);
    await using wrong = await pullRequest({ ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES) });
    expect((await command(wrong.root, "--base", "HEAD")).status).toBe(0);
    const { said, status } = await command(wrong.root, "--base", "HEAD^1");
    for (const line of WRONG_LINES) expect(said).toContain(line);
    expect(status).toBe(1);
  });

  // Killed: a map that ends well when `bun run architecture` finds no script of that name and runs the file.
  test("the map run in place of the command fails, and says which script is missing", async () => {
    await using repo = await branch({
      ...CLEAN,
      "architecture.ts": MAP.replace(
        "export default {",
        'import { defineArchitecture } from "@gokayo43/dev-config/architecture";\nexport default defineArchitecture({',
      ).replace(/\};\n$/, "});\n"),
    });
    const { root } = repo;
    await mkdir(join(root, "node_modules/@gokayo43"), { recursive: true });
    await symlink(ROOT, join(root, "node_modules/@gokayo43/dev-config"));
    const { warned, status } = await spawned(["bun", "--no-install", "run", "architecture"], root);
    expect(warned).toContain('add `"architecture": "architecture"` to `scripts`');
    expect(status).toBe(1);
    expect(await command(root)).toMatchObject({ status: 0 });
    // A program of the repository's own that asks for the verdict may have the map's name.
    await cp(join(root, "architecture.ts"), join(root, "tools/architecture.ts"));
    expect((await spawned(["bun", "--no-install", "tools/architecture.ts"], root)).status).toBe(0);
  });

  test("refuses with the file, the rule, why, and what to do", async () => {
    await using repo = await branch(CLEAN, { ...CLEAN, ...WRONG });
    const { said, status } = await command(repo.root);
    expect(said).toContain(
      "::error file=src/desk/b.ts,line=3::write: src/desk/b.ts -> books. The table books is books's, and a table is written by its owner alone. Call a step of books that makes this change, and add the step where there is none.\n",
    );
    expect(said).toContain("::error file=src/desk/b.ts,line=1::front: ");
    expect(status).toBe(1);
  });

  test("a file git does not track is not judged", async () => {
    await using repo = await branch(CLEAN);
    await Bun.write(join(repo.root, "src/desk/b.ts"), WRONG["src/desk/b.ts"]);
    expect((await command(repo.root)).status).toBe(0);
    await git(repo.root, ["add", "src/desk/b.ts"]);
    expect((await command(repo.root)).status).toBe(1);
  });

  test("--record writes a first list, which the check then accepts", async () => {
    await using repo = await branch({ ...CLEAN, ...WRONG });
    const recorded = await command(repo.root, "--record");
    expect(recorded.status).toBe(0);
    expect(JSON.parse(await listOn(repo.root))).toEqual({ lines: WRONG_LINES, redrawn: [] });
    expect((await command(repo.root)).said).toContain("passes, with 2 exceptions");
  });

  test("a line the base lacks is refused, however it came there", async () => {
    await using repo = await branch(
      { ...CLEAN, [LIST]: listed([]) },
      { ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES) },
    );
    const { said, status } = await command(repo.root);
    expect(said).toContain(`::error file=${LIST}::exceptions: `);
    expect(said).toContain("the list only shrinks");
    expect(status).toBe(1);
    expect((await command(repo.root, "--record")).status).toBe(2);
    expect(JSON.parse(await listOn(repo.root))).toEqual({ lines: WRONG_LINES, redrawn: [] });
  });

  test("a map drawn finer records its new lines beside a sentence that says so", async () => {
    await using repo = await branch(
      { ...CLEAN, [LIST]: listed([]) },
      { ...CLEAN, ...WRONG, [LIST]: listed([], ["the desk was cut out of the books"]) },
    );
    expect((await command(repo.root)).status).toBe(1);
    expect((await command(repo.root, "--record")).status).toBe(0);
    expect((await command(repo.root)).status).toBe(0);
  });

  test("--shrink follows a moved file and takes out what is gone, and adds nothing", async () => {
    const before = { ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES) };
    const { "src/desk/b.ts": moved, ...rest } = before;
    await using repo = await branch(before, {
      ...rest,
      "src/desk/c.ts": moved.replace("~/books/tables", "~/books"),
      "src/books/index.ts": 'export { list } from "./store";\nexport { books } from "./tables";\n',
      "src/desk/d.ts":
        'import { books } from "~/books";\nexport const more = (db) => [db.select().from(books), db.insert(books)];\n',
    });
    expect((await command(repo.root)).status).toBe(1);
    const shrunk = await command(repo.root, "--shrink");
    expect(JSON.parse(await listOn(repo.root))).toEqual({
      lines: ["write src/desk/c.ts -> books"],
      redrawn: [],
    });
    expect(shrunk.said).toContain("::error file=src/desk/d.ts,line=2::write: ");
    expect(shrunk.said).not.toContain("src/desk/c.ts");
    expect(shrunk.status).toBe(1);
  });

  // A map that is wrong places files wrongly, so a list measured by it would
  // lose lines that still hold, or gain ones that do not.
  test.each([
    ["--shrink", { [LIST]: listed(WRONG_LINES) }],
    ["--record", {}],
  ])("%s writes nothing by a map that is wrong", async (write, list: Tree) => {
    const map = MAP.replace('uses: ["books"]', 'uses: ["toys"]');
    await using repo = await branch({ ...CLEAN, ...WRONG, ...list, "architecture.ts": map });
    const { said, status } = await command(repo.root, write);
    expect(said).toContain(`${LIST} was not written`);
    expect(status).toBe(1);
    expect(await git(repo.root, ["status", "--porcelain"])).toBe("");
  });

  // Git's paths start at the checkout, and the list's at the map. The wrong
  // implementations read the base's list, or what was renamed, by git's.
  test("a map below the root of the checkout is judged by the paths from it", async () => {
    const before = { ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES) };
    const { "src/desk/b.ts": moved, ...rest } = before;
    await using repo = await branch(
      under("apps/library", before),
      under("apps/library", { ...rest, "src/desk/c.ts": moved }),
    );
    const root = join(repo.root, "apps/library");
    expect((await command(root, "--shrink")).status).toBe(0);
    expect(JSON.parse(await listOn(root))).toEqual({
      lines: WRONG_LINES.map((line) => line.replace("desk/b.ts", "desk/c.ts")),
      redrawn: [],
    });
  });

  test("the base is where the branch left the default branch, not where that is now", async () => {
    await using repo = await branch(
      { ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES) },
      { ...CLEAN, ...WRONG, [LIST]: listed(WRONG_LINES), "src/desk/c.ts": "export {};\n" },
    );
    await git(repo.root, [
      "switch",
      "--quiet",
      "--create",
      "upstream",
      "--no-track",
      "origin/main",
    ]);
    await Bun.write(join(repo.root, LIST), listed([]));
    await git(repo.root, ["add", "--all"]);
    await git(repo.root, [
      ...IDENTITY,
      "commit",
      "--quiet",
      "--message",
      "the default branch corrected it",
    ]);
    await git(repo.root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    await git(repo.root, ["switch", "--quiet", "main"]);
    expect((await command(repo.root)).status).toBe(0);
    expect((await command(repo.root, "--base", "upstream")).status).toBe(0);
    await git(repo.root, [
      ...IDENTITY,
      "merge",
      "--quiet",
      "--no-edit",
      "--strategy-option",
      "ours",
      "upstream",
    ]);
    await Bun.write(join(repo.root, LIST), listed(WRONG_LINES));
    expect((await command(repo.root)).status).toBe(1);
  });
});

describe("the command never passes what it could not judge", () => {
  const changed = (path: string, text: string): Tree => ({ ...CLEAN, [path]: text });
  const lacking = (path: string): Tree =>
    Object.fromEntries(Object.entries(CLEAN).filter(([each]) => each !== path));

  test.each<[string, Tree, number, string]>([
    ["no map", lacking("architecture.ts"), 2, "there is no architecture.ts here"],
    [
      "a map that does not parse",
      changed("architecture.ts", "export default {"),
      2,
      "could not be loaded",
    ],
    ["a map that is none", changed("architecture.ts", "export default 1;"), 2, "exports no map"],
    [
      "a map with a subject that is not there",
      changed("architecture.ts", MAP.replace('uses: ["books"]', 'uses: ["toys"]')),
      1,
      "uses toys",
    ],
    ["no tsconfig", lacking("tsconfig.json"), 2, "tsconfig.json"],
    [
      "a tsconfig that does not parse",
      changed("tsconfig.json", "{"),
      2,
      "tsconfig.json is not JSON",
    ],
    [
      "no Prisma schema",
      changed("architecture.ts", MAP.replace("drizzle", "prisma")),
      2,
      "prisma/schema.prisma",
    ],
    [
      "a source that does not parse",
      changed("src/desk/a.ts", "export const = 1;"),
      1,
      "does not parse",
    ],
    ["a list that is no JSON", changed(LIST, "<<<<<<< ours"), 2, "is not JSON"],
    ["a list of another shape", changed(LIST, "[]"), 2, "does not hold"],
  ])("%s", async (_, tree, status, says) => {
    await using repo = await branch(tree);
    const ran = await command(repo.root);
    expect(ran.said).toContain(says);
    expect(ran.said).toContain("::error");
    expect(ran.status).toBe(status);
  });

  test.each([
    { args: ["--bose", "main"] },
    { args: ["--shrink", "--record"] },
    { args: ["here"] },
    { args: ["--base"] },
    { args: ["--base", "gone"] },
    { args: ["--base", "--shrink"] },
  ])("the arguments $args", async ({ args }) => {
    await using repo = await branch(CLEAN);
    const { said, status } = await command(repo.root, ...args);
    expect(said).toContain("::error::architecture: ");
    expect(status).toBe(2);
  });

  test("a clone with no default branch to compare with", async () => {
    await using repo = await history(CLEAN);
    const { said, status } = await command(repo.root);
    expect(said).toContain("git remote set-head origin --auto");
    expect(status).toBe(2);
  });

  test("a clone too shallow to hold the base", async () => {
    await using from = await branch(CLEAN, { ...CLEAN, "src/desk/c.ts": "export {};\n" });
    await using clone = await scratch();
    await rm(clone.root, { recursive: true });
    // Two branches as they stand, each without its parent.
    await git(from.root, ["branch", "base", "refs/remotes/origin/main"]);
    const url = pathToFileURL(from.root).href;
    await git(from.root, ["clone", "--quiet", "--depth=1", "--no-single-branch", url, clone.root]);
    const { said, status } = await command(clone.root, "--base", "origin/base");
    expect(said).toContain("too shallow");
    expect(status).toBe(2);
  });

  test("a folder that is no checkout", async () => {
    await using folder = await scratch();
    for (const [path, text] of Object.entries(CLEAN))
      await Bun.write(join(folder.root, path), text);
    expect((await command(folder.root)).status).toBe(2);
  });
});

describe("what is built", () => {
  const tree: Tree = { ...CLEAN, ...WRONG };
  // The verdict by whichever runtime runs it, and by a suite that calls it rather than the command.
  const call = `
    const { checkArchitecture } = await import(${JSON.stringify(pathToFileURL(join(ROOT, "dist", "architecture.js")).href)});
    const { default: map } = await import(${JSON.stringify("./architecture.ts")});
    const { refused, passes } = await checkArchitecture({ map });
    console.log(JSON.stringify({ passes, lines: refused.map(({ rule, from, to }) => rule + " " + from + " -> " + to) }));
  `;

  test("says under Node and under Bun what the source says", async () => {
    await using repo = await branch(CLEAN, tree);
    const source = await command(repo.root);
    expect(source.status).toBe(1);
    for (const runtime of [["node"], ["bun", "--no-install"]]) {
      const { said, status } = await spawned([...runtime, BUILT], repo.root);
      expect(said).toBe(source.said);
      expect(status).toBe(source.status);
    }
  });

  test("answers a call with the same findings as data", async () => {
    await using repo = await branch(CLEAN, tree);
    await Bun.write(join(repo.root, "call.mjs"), call);
    for (const runtime of ["node", "bun"]) {
      const { said, warned, status } = await spawned([runtime, "call.mjs"], repo.root);
      expect(status, warned).toBe(0);
      expect(JSON.parse(said)).toEqual({ passes: false, lines: WRONG_LINES });
    }
  });

  test("a checkout without the parser ends with the line that installs it", async () => {
    await using repo = await branch(CLEAN);
    // Outside this repository's folder, so that no node_modules above it holds the parser.
    await using alone = await outside();
    await Bun.write(join(alone.root, "package.json"), '{ "type": "module" }');
    await cp(join(ROOT, "dist"), join(alone.root, "dist"), { recursive: true });
    const { said, status } = await spawned(
      ["node", join(alone.root, "dist/architecture-command.js")],
      repo.root,
    );
    expect(said).toContain("npm install -D oxc-parser");
    expect(status).toBe(2);
  });
});
