import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { duplicateCode } from "../.github/actions/duplicate-code/duplicate-code.ts";
import { git, history, IDENTITY, scratch, type Tree } from "./tree.ts";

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
async function mergedDefault(): Promise<{ root: string; fork: string; landed: string }> {
  const {
    root,
    revs: [fork = ""],
  } = await history(BASE, { ...BASE, "src/rates.ts": block("rate", 15) });
  await git(root, ["switch", "--quiet", "--create", "upstream", fork]);
  await Bun.write(join(root, "src/copied.ts"), block("price", 15));
  await git(root, ["add", "--all"]);
  await git(root, [...IDENTITY, "commit", "--quiet", "--message", "the default branch's copy"]);
  const landed = (await git(root, ["rev-parse", "HEAD"])).trim();
  await git(root, ["switch", "--quiet", "main"]);
  await git(root, [...IDENTITY, "merge", "--quiet", "--no-edit", landed]);
  return { root, fork, landed };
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
    const {
      root,
      revs: [fork = ""],
    } = await history(BASE, { ...BASE, ...added });
    await tracking(root, fork);
    const step = await action(root);
    expect(step.status).toBe(status);
    expect(step.stdout).toStartWith("::");
    expect(await command(root)).toEqual(step);
  });

  // D2: a merge of the default branch brings that branch's lines into HEAD, and
  // they are not this branch's. The wrong implementation compares with HEAD^,
  // as the gate does on a push that names no earlier tip.
  test("a merge of the default branch is graded without the lines it brought", async () => {
    const { root, landed } = await mergedDefault();
    await tracking(root, landed);
    const againstParent = await duplicateCode({ root, event: { baseRef: "", before: "" } });
    expect(againstParent.problems).toHaveLength(1);
    const ran = await command(root);
    expect(ran.status).toBe(0);
    expect(ran.stdout).not.toContain("::error");
  });

  // D2: a remote-tracking ref older than a default-branch commit HEAD holds
  // counts that commit's lines as the branch's, and --base names the commit
  // instead. The wrong implementations are a --base that is ignored, and an
  // empty --base read as a revision rather than as none.
  test("a stale origin/HEAD counts the merged commit's lines, and --base with that commit does not", async () => {
    const { root, fork, landed } = await mergedDefault();
    await tracking(root, fork);
    const named = await command(root, ["--base", landed]);
    expect(named.status).toBe(0);
    expect(named.stdout).not.toContain("::error");
    const stale = await command(root);
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain("::error file=src/copied.ts,line=1::");
    expect(await command(root, ["--base", ""])).toEqual(stale);
  });

  test("with origin/HEAD unset and no --base, it refuses and says how to set it", async () => {
    const {
      root,
      revs: [fork = ""],
    } = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    await git(root, ["update-ref", "refs/remotes/origin/main", fork]);
    const ran = await command(root);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain("refs/remotes/origin/HEAD names no commit");
    expect(ran.stdout).toContain("`git remote set-head origin --auto`");
  });

  // A base the checkout lacks read as no base would grade against HEAD^ or the
  // default branch, and answer for a base nobody named.
  test("refuses a --base this checkout does not have", async () => {
    const {
      root,
      revs: [fork = ""],
    } = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    await tracking(root, fork);
    const ran = await command(root, ["--base", "0".repeat(40)]);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toContain(`::error::${"0".repeat(40)} is not in this checkout`);
    expect(ran.stdout).toContain("fetch it, or name a commit this clone has");
  });

  // A mistyped flag read as no flag would grade against the default branch
  // and answer for a base nobody named.
  test("refuses an argument it cannot read with 2, grading nothing", async () => {
    const {
      root,
      revs: [fork = ""],
    } = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    await tracking(root, fork);
    const ran = await command(root, ["--bsae", fork]);
    expect(ran.status).toBe(2);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toContain("usage: duplicate-code [--base <revision>]");
  });

  // D4: the package's `files` holds every module the command runs. The wrong
  // implementation leaves one out, and the packed copy then cannot start.
  test("is the package's duplicate-code bin, and its packed copy runs", async () => {
    const manifest: unknown = await Bun.file(join(ROOT, "package.json")).json();
    expect(manifest).toMatchObject({ bin: { "duplicate-code": "./duplicate-code.ts" } });
    const packed = await scratch();
    const pack = await spawned(
      ["bun", "pm", "pack", "--ignore-scripts", "--quiet", "--destination", packed],
      ROOT,
    );
    expect(pack.status).toBe(0);
    expect((await spawned(["tar", "-xzf", pack.stdout.trim()], packed)).status).toBe(0);
    const {
      root,
      revs: [fork = ""],
    } = await history(BASE, { ...BASE, "src/copied.ts": block("price", 15) });
    await tracking(root, fork);
    const shipped = await command(root, [], join(packed, "package"));
    expect(shipped.status).toBe(1);
    expect(shipped).toEqual(await command(root));
  });
});
