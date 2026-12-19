#!/usr/bin/env bun
// oxlint-disable no-console -- stderr is this CLI's word on arguments it cannot read; the gate's own lines go to stdout as on GitHub
/**
 * The duplicate-code gate, run in a checkout: HEAD graded against its merge
 * base with a commit, printed and exited as the gate's step on GitHub does.
 *
 * ```sh
 * bun run duplicate-code                # against origin's default branch, as refs/remotes/origin/HEAD holds it
 * bun run duplicate-code --base <rev>   # against the commit named; an empty one is the same as none
 * ```
 *
 * Exits 0 when the gate passes; 1 when it refuses, when the base names no
 * commit, or when the checkout has uncommitted changes to tracked files; and 2
 * on arguments it cannot read. The gate is the action's own module,
 * `.github/actions/duplicate-code/duplicate-code.ts`; this file is the argv,
 * the checkout, the base and the status.
 */
import { parseArgs } from "node:util";

import { entry, git, publish } from "./.github/actions/_lib/gate.ts";
import { duplicateCode } from "./.github/actions/duplicate-code/duplicate-code.ts";

const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";

let base: string | undefined;
try {
  ({
    values: { base },
  } = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    allowPositionals: false,
    options: { base: { type: "string" } },
  }));
} catch (error) {
  console.error(
    `duplicate-code: ${error instanceof Error ? error.message : String(error)}\n\nusage: duplicate-code [--base <revision>]`,
  );
  process.exit(2);
}

await entry(async () => {
  const root = process.cwd();
  await refuseUncommitted(root);
  const commit =
    base === undefined || base === ""
      ? await commitOf(
          root,
          DEFAULT_BRANCH,
          `${DEFAULT_BRANCH} names no commit in this clone, so there is no default branch to compare with — where the clone's remote is origin, \`git remote set-head origin --auto\` sets it; otherwise name a commit with --base`,
        )
      : await commitOf(root, base, `--base ${base} names no commit in this clone`);
  await publish(await duplicateCode({ root, event: { commit } }));
});

/**
 * The gate reads the lines this branch wrote from HEAD and the text it searches
 * from the files on disk, which are one tree only where no tracked file differs
 * from HEAD: in CI, and in a clean checkout. An untracked file is no matter,
 * since the gate reads tracked files alone.
 */
async function refuseUncommitted(root: string): Promise<void> {
  const status = await git(root, [
    "--no-optional-locks",
    "status",
    "--porcelain",
    "--untracked-files=no",
    "--",
    ".",
  ]);
  if (!status.ok) throw new Error(`${root} is not inside a git checkout`);
  const changed = status.stdout.split("\n").filter((line) => line !== "");
  if (changed.length > 0) {
    throw new Error(
      `this checkout has uncommitted changes to tracked files (${changed.map((line) => line.slice(3)).join(", ")}), and the gate would read them in HEAD's place, though the command grades HEAD — commit or stash them and run again`,
    );
  }
}

/** The hash `revision` names, read as a revision even where it is shaped like an option. */
async function commitOf(root: string, revision: string, refusal: string): Promise<string> {
  const resolved = await git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${revision}^{commit}`,
  ]);
  if (!resolved.ok) throw new Error(refusal);
  return resolved.stdout.trim();
}
