import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import { hasCode } from "../errors.ts";

/** A repository as a map of path to contents. Absent means the file is not there. */
export type Tree = Record<string, string>;

/**
 * The variable that gives a run a folder of its own. Only a run that a case
 * starts in this checkout sets it: that one runs beside the run that started it.
 */
export const FOLDER_VARIABLE = "TEST_SCRATCH_DIR";

/** Inside the checkout, so that whatever is left there goes when the checkout does. */
export const FIXTURES =
  process.env[FOLDER_VARIABLE] ?? join(dirname(import.meta.dir), ".test-scratch");

/**
 * Deletes a fixture, also where the tool a case ran has left a folder in it that
 * its owner may not write in, as a build does in its cache.
 */
export async function remove(root: string): Promise<void> {
  const gone = async () => await rm(root, { recursive: true, force: true });
  await gone().catch(async (error: unknown) => {
    if (!hasCode(error, "EACCES")) throw error;
    await Bun.spawn(["chmod", "-R", "u+rwX", root]).exited;
    await gone();
  });
}

/** The fixture's position in the run, which is the half of its name that varies. */
let made = 0;

/** A folder of one case, held with `await using`, which deletes it when the case ends, failed or not. */
export interface Fixture extends AsyncDisposable {
  readonly root: string;
}

/**
 * What a helper built, with `making`, the stack it built it on, as its
 * disposal. The helper holds the stack with `await using`, so what it made is
 * deleted too when it throws half way.
 */
export function owning<Contents extends object>(
  making: AsyncDisposableStack,
  contents: Contents,
): Contents & AsyncDisposable {
  const kept = making.move();
  return { ...contents, [Symbol.asyncDispose]: async () => await kept.disposeAsync() };
}

/**
 * An empty directory and nothing else in it. What wants this rather than
 * `materialise` is a case whose subject is a directory some tool owns outright —
 * a build's output directory, which the tool empties before it writes: a git
 * repository put there to be empty is one the tool silently deletes, and a case
 * that passes because of that is a case grading its own setup.
 *
 * Its name is deliberately not `mkdtemp`'s. The gates under test name the
 * database they build after the checkout they were pointed at, so that a run
 * killed outright leaves a name the next run derives again and drops before it
 * creates. A fixture root that is new on every run defeats exactly that: every
 * case invents a database name nothing will ever derive a second time, and a
 * suite that dies to a `kill -9` leaves one behind on the server forever.
 * Deriving the root instead, from this checkout, from the test file that runs and
 * from the order the fixtures are made in, puts the next run of this suite on the
 * same names, where `drop database if exists` reclaims them.
 */
export async function scratch(): Promise<Fixture> {
  const root = join(FIXTURES, `${basename(Bun.main, ".test.ts")}-${made++}`);
  await mkdir(root);
  return {
    root,
    [Symbol.asyncDispose]: async () => await remove(root),
  };
}

/**
 * An empty directory outside any checkout, in the system's temporary folder, for
 * a case this checkout's own path or contents would answer: a socket, whose path
 * Linux keeps to 107 bytes, a command run where there is no repository, or a
 * package that no folder above holds. What a killed run leaves here nothing
 * clears, so every other case takes `scratch`.
 */
export async function outside(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "fixture-"));
  return {
    root,
    [Symbol.asyncDispose]: async () => await remove(root),
  };
}

/**
 * Materialises a tree as a real git repository, because the gates ask git what
 * is tracked and what is ignored. Nothing is committed: the answer for an
 * untracked-but-not-ignored file is part of what they read, and a scaffolder
 * has just written exactly those.
 */
export async function materialise(tree: Tree, tracked: readonly string[] = []): Promise<Fixture> {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await scratch());
  for (const [path, contents] of Object.entries(tree)) {
    await Bun.write(join(root, path), contents);
  }
  await git(root, ["init", "--quiet", "--initial-branch=main"]);
  if (tracked.length > 0) await git(root, ["add", "--force", "--", ...tracked]);
  return owning(making, { root });
}

/** Tracks a file and then deletes it, which is what a scaffolder that removes itself leaves behind. */
export async function trackThenDelete(root: string, path: string): Promise<void> {
  await git(root, ["add", "--force", "--", path]);
  await rm(join(root, path), { recursive: true, force: true });
}

/** A copy of `tree` with one file removed — one defect per case. */
export function without(tree: Tree, path: string): Tree {
  return Object.fromEntries(Object.entries(tree).filter(([each]) => each !== path));
}

/** A tree written under a directory, the way a monorepo holds a project. */
export function under(prefix: string, tree: Tree): Tree {
  return Object.fromEntries(
    Object.entries(tree).map(([path, contents]) => [`${prefix}/${path}`, contents]),
  );
}

export interface Repo extends Fixture {
  /** Every commit in order, so a case can name the one it expects to be compared against. */
  readonly revs: string[];
}

/** Committer identity, so a fixture does not depend on whatever the machine running it has configured. */
export const IDENTITY = ["-c", "user.email=gate@example.com", "-c", "user.name=gate"];

/**
 * One instant for every fixture commit. A commit's hash covers its dates, so
 * two fixtures built from the same trees hash the same only when they are
 * dated the same — and a case that reads a revision off one fixture and
 * grades another against it was passing whenever both landed inside one
 * second, and failing on the tick.
 */
const DATED = {
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
};

/**
 * A repository whose history is the trees given, one commit each. A tree
 * replaces the one before it, so a commit that moves or drops a file is written
 * the way it reads: by not mentioning it.
 *
 * `git add --all` stages what .gitignore does not describe, which is the same
 * set the gates read — so a fixture's ignored files stay ignored across the
 * history instead of being committed by the setup.
 *
 * `--allow-empty` because a commit that changes nothing is a real thing to grade
 * against: a case about a field that did not move wants two commits that agree,
 * and making them differ somewhere irrelevant would be the fixture inventing a
 * second variable to get past its own setup.
 */
export async function history(...trees: readonly Tree[]): Promise<Repo> {
  const [first = {}, ...rest] = trees;
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await materialise(first));
  const revs: string[] = [];
  let previous: Tree = first;
  // By position, not by identity. `materialise` has already written the first
  // tree, and only the first — so asking "is this the first tree?" with `!==`
  // makes a later commit that repeats an earlier tree silently commit whatever
  // was on disk instead, which is the shape a revert is written in.
  for (const [index, tree] of [first, ...rest].entries()) {
    if (index > 0) {
      for (const path of Object.keys(previous)) {
        if (!(path in tree)) await rm(join(root, path), { force: true });
      }
      for (const [path, contents] of Object.entries(tree)) {
        await Bun.write(join(root, path), contents);
      }
      previous = tree;
    }
    await git(root, ["add", "--all"]);
    await git(root, [
      ...IDENTITY,
      "commit",
      "--quiet",
      "--allow-empty",
      "--message",
      `commit ${revs.length}`,
    ]);
    revs.push((await git(root, ["rev-parse", "HEAD"])).trim());
  }
  return owning(making, { root, revs });
}

/**
 * git against one of these repositories, refusing rather than reporting: a
 * fixture whose setup half-failed grades the gate against a tree nobody wrote.
 * Exported because a gate that reads history needs fixtures that have one.
 */
export async function git(cwd: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    env: { ...process.env, ...DATED },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`git ${args.join(" ")}: ${await new Response(proc.stderr).text()}`);
  }
  return stdout;
}

/**
 * The limit each case of a suite this one spawns over a fixture is given, in
 * ms, where a bare `bun test` would give it bun's 5s: a spawned case of
 * `git-free-environment.test.ts` took 4.5s at a 1% CPU quota (measured
 * 2026-11-19, bun 1.4.4). Half this suite's own 120s, so a case the child
 * times out is reported by name inside the case that spawned it.
 */
export const SPAWNED_CASE_MS = 60_000;
