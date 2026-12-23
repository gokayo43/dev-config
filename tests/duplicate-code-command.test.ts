import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { duplicateCode } from "../.github/actions/duplicate-code/duplicate-code.ts";
import {
  type Fixture,
  git,
  history,
  IDENTITY,
  outside,
  owning,
  scratch,
  type Tree,
} from "./tree.ts";

const ROOT = join(import.meta.dir, "..");

interface Ran {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number;
}

async function spawned(
  argv: readonly string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<Ran> {
  const run = Bun.spawn([...argv], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  return { stdout, stderr, status };
}

async function command(root: string, args: readonly string[] = [], from = ROOT): Promise<Ran> {
  return await spawned(["bun", "--no-install", join(from, "duplicate-code.ts"), ...args], root);
}

/** The action's step as GitHub runs it on a pull request into `main`: action.yml's three inputs, from the workspace. */
async function action(root: string): Promise<Ran> {
  return await spawned(
    ["bun", "--no-install", join(ROOT, ".github/actions/duplicate-code/duplicate-code.main.ts")],
    root,
    { INPUT_WORKING_DIRECTORY: ".", INPUT_BASE_REF: "main", INPUT_BEFORE: "" },
  );
}

/** `count` distinct lines naming `name`, so two blocks share a line only where they share the name. */
function block(name: string, count: number): string {
  return Array.from({ length: count }, (_, at) => `export const ${name}${at} = ${at};\n`).join("");
}

const BASE: Tree = { "src/prices.ts": block("price", 15) };

/** origin's `main` at `rev`, and `origin/HEAD` naming it, as a clone that fetched it holds them. */
async function tracking(root: string, rev: string): Promise<void> {
  await git(root, ["update-ref", "refs/remotes/origin/main", rev]);
  await git(root, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
}

/**
 * A branch that wrote a block of its own, then merged by its hash a commit of
 * the default branch that copied prices.ts's block whole. Neither ref of
 * origin is set: each case puts them where it needs them.
 */
async function mergedDefault(): Promise<{ fork: string; landed: string } & Fixture> {
  await using making = new AsyncDisposableStack();
  const repo = making.use(await history(BASE, { ...BASE, "src/rates.ts": block("rate", 15) }));
  const {
    root,
    revs: [fork = ""],
  } = repo;
  await git(root, ["switch", "--quiet", "--create", "upstream", fork]);
  await Bun.write(join(root, "src/copied.ts"), block("price", 15));
  await git(root, ["add", "--all"]);
  await git(root, [...IDENTITY, "commit", "--quiet", "--message", "the default branch's copy"]);
  const landed = (await git(root, ["rev-parse", "HEAD"])).trim();
  await git(root, ["switch", "--quiet", "main"]);
  await git(root, [...IDENTITY, "merge", "--quiet", "--no-edit", landed]);
  return owning(making, { root, fork, landed });
}

describe("the duplicate-code command", () => {
  // D1: the command runs the gate's module, so its answer is the step's on the
  // same HEAD and base. The wrong implementation is a second copy of a rule of
  // the gate, its window most likely: an 11-line copy is where a shorter one
  // parts from the step.
  test.each([
    ["a block of its own", { "src/rates.ts": block("rate", 15) }, 0],
    ["a committed copy of a file", { "src/copied.ts": block("price", 15) }, 1],
    ["a copy too short to count", { "src/copied.ts": block("price", 11) }, 0],
  ] as const)("%s: prints and exits as the action's step does", async (_, added, status) => {
    await using repo = await history(BASE, { ...BASE, ...added });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    const step = await action(repo.root);
    expect(step.status).toBe(status);
    expect(step.stdout).toStartWith("::");
    expect(await command(repo.root)).toEqual(step);
  });

  // D2: a merge of the default branch brings that branch's lines into HEAD, and
  // they are not this branch's. The wrong implementation compares with HEAD^,
  // as the gate does on a push that names no earlier tip.
  test("a merge of the default branch is graded without the lines it brought", async () => {
    await using repo = await mergedDefault();
    await tracking(repo.root, repo.landed);
    const againstParent = await duplicateCode({
      root: repo.root,
      event: { baseRef: "", before: "" },
    });
    expect(againstParent.problems).toHaveLength(1);
    const ran = await command(repo.root);
    expect(ran.status).toBe(0);
    expect(ran.stdout).not.toContain("::error");
  });

  // D2: a remote-tracking ref older than a default-branch commit HEAD holds
  // counts that commit's lines as the branch's, and --base names the commit
  // instead. The wrong implementations are a --base that is ignored, and an
  // empty --base read as a revision rather than as none.
  test("a stale origin/HEAD counts the merged commit's lines, and --base with that commit does not", async () => {
    await using repo = await mergedDefault();
    await tracking(repo.root, repo.fork);
    const named = await command(repo.root, ["--base", repo.landed]);
    expect(named.status).toBe(0);
    expect(named.stdout).not.toContain("::error");
    const stale = await command(repo.root);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain("::error file=src/copied.ts,line=1::");
    expect(await command(repo.root, ["--base", ""])).toEqual(stale);
  });

  test("with origin/HEAD unset and no --base, it refuses and says how to set it", async () => {
    await using repo = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    const [fork = ""] = repo.revs;
    await git(repo.root, ["update-ref", "refs/remotes/origin/main", fork]);
    const ran = await command(repo.root);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain("refs/remotes/origin/HEAD names no commit in this clone");
    expect(ran.stdout).toContain(
      "`git remote set-head origin --auto` sets it; otherwise name a commit with --base",
    );
  });

  // A base that names no commit here, a value shaped like an option among them,
  // read as no base or handed to git as a flag, would grade HEAD against a base
  // nobody named. `--base=--octopus` reached `git merge-base` as a flag and
  // graded HEAD against itself.
  test.each([["0".repeat(40)], ["--octopus"], ["--fork-point"]])(
    "refuses --base=%s, which names no commit here",
    async (value) => {
      await using repo = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
      const [fork = ""] = repo.revs;
      await tracking(repo.root, fork);
      const ran = await command(repo.root, [`--base=${value}`]);
      expect(ran.status).toBe(1);
      expect(ran.stdout).toBe(`::error::--base ${value} names no commit in this clone\n`);
    },
  );

  // A commit with no history in common with HEAD resolves, and is the one input
  // that reaches the gate's own refusal on the checkout's path.
  test("refuses a --base that shares no history with HEAD", async () => {
    await using repo = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    await git(repo.root, ["switch", "--quiet", "--orphan", "elsewhere"]);
    await git(repo.root, [
      ...IDENTITY,
      "commit",
      "--quiet",
      "--allow-empty",
      "--message",
      "unrelated",
    ]);
    const unrelated = (await git(repo.root, ["rev-parse", "HEAD"])).trim();
    await git(repo.root, ["switch", "--quiet", "main"]);
    const ran = await command(repo.root, ["--base", unrelated]);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain(`::error::${unrelated} shares no history with HEAD`);
  });

  // The gate reads the lines this branch wrote from HEAD and the text it searches
  // from disk. With a tracked file changed on disk, it grades a tree that is
  // neither: a copy fixed on disk but not in HEAD passes (A), a copy made on disk
  // over a clean HEAD fails (B), and a tracked file deleted from disk is left out.
  test.each([
    ["a committed copy fixed on disk", "src/copied.ts", block("other", 15)],
    ["a clean commit turned into a copy on disk", "src/rates.ts", block("price", 15)],
    ["a committed copy deleted from disk", "src/copied.ts", undefined],
  ] as const)("%s is refused, naming the file", async (_, file, onDisk) => {
    await using repo = await history(BASE, {
      ...BASE,
      "src/copied.ts": block("price", 15),
      "src/rates.ts": block("rate", 15),
    });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    if (onDisk === undefined) await rm(join(repo.root, file));
    else await Bun.write(join(repo.root, file), onDisk);
    const ran = await command(repo.root);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe(
      `::error::this checkout has uncommitted changes to tracked files (${file}), and the gate would read them in HEAD's place, though the command grades HEAD — commit or stash them and run again\n`,
    );
  });

  test("an untracked file refuses nothing", async () => {
    await using repo = await history(BASE, { ...BASE, "src/rates.ts": block("rate", 15) });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    await Bun.write(join(repo.root, "src/scratch.ts"), block("price", 15));
    const ran = await command(repo.root);
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe(
      "::notice::no clone of 12 or more lines this branch wrote in 1 changed source file\n",
    );
  });

  // The gate reads the project in the current directory alone, so a change
  // outside it moves no verdict, and refusing it would refuse a monorepo's
  // project for its neighbour's edit.
  test("a change outside the current directory refuses nothing", async () => {
    await using repo = await history(BASE, { ...BASE, "app/src/rates.ts": block("rate", 15) });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    await Bun.write(join(repo.root, "src/prices.ts"), block("other", 15));
    const ran = await spawned(
      ["bun", "--no-install", join(ROOT, "duplicate-code.ts")],
      join(repo.root, "app"),
    );
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe(
      "::notice::no clone of 12 or more lines this branch wrote in 1 changed source file\n",
    );
  });

  test("outside a git checkout, it says so", async () => {
    await using directory = await scratch();
    const ran = await command(directory.root);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe(`::error::${directory.root} is not inside a git checkout\n`);
  });

  // A mistyped flag read as no flag would grade against the default branch
  // and answer for a base nobody named.
  test("refuses an argument it cannot read with 2, grading nothing", async () => {
    await using repo = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    const ran = await command(repo.root, ["--bsae", fork]);
    expect(ran.status).toBe(2);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toContain("usage: duplicate-code [--base <revision>]");
  });

  // D4: the package's `files` holds every module the command runs. The wrong
  // implementation leaves one out, and the packed copy then cannot start.
  test("is the package's duplicate-code bin, and its packed copy runs", async () => {
    const manifest: unknown = await Bun.file(join(ROOT, "package.json")).json();
    expect(manifest).toMatchObject({ bin: { "duplicate-code": "./duplicate-code.ts" } });
    // Outside this checkout, so that no node_modules above it holds a package the
    // manifest forgot to declare.
    await using packed = await outside();
    const pack = await spawned(
      ["bun", "pm", "pack", "--ignore-scripts", "--quiet", "--destination", packed.root],
      ROOT,
    );
    expect(pack.status).toBe(0);
    expect((await spawned(["tar", "-xzf", pack.stdout.trim()], packed.root)).status).toBe(0);
    await using repo = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    const [fork = ""] = repo.revs;
    await tracking(repo.root, fork);
    const shipped = await command(repo.root, [], join(packed.root, "package"));
    expect(shipped.status).toBe(1);
    expect(shipped).toEqual(await command(repo.root));
  });
});
