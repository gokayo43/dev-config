#!/usr/bin/env bun
// oxlint-disable no-console -- stderr is this CLI's word on arguments it cannot read; the gate's own lines go to stdout as on GitHub
/**
 * The duplicate-code gate, run in a checkout: HEAD graded against its merge
 * base with a revision, printed and exited as the gate's step on GitHub does.
 *
 * ```sh
 * bun run duplicate-code                # against origin's default branch, as refs/remotes/origin/HEAD holds it
 * bun run duplicate-code --base <rev>   # against the revision named; an empty one is the same as none
 * ```
 *
 * Exits 0 when the gate passes, 1 when it refuses or cannot read the base, and
 * 2 on arguments it cannot read. The gate is the action's own module,
 * `.github/actions/duplicate-code/duplicate-code.ts`; this file is the argv,
 * the base and the status.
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
  const revision = base === undefined || base === "" ? await defaultBranch(root) : base;
  await publish(await duplicateCode({ root, event: { revision } }));
});

async function defaultBranch(root: string): Promise<string> {
  if (!(await git(root, ["rev-parse", "--verify", "--quiet", `${DEFAULT_BRANCH}^{commit}`])).ok) {
    throw new Error(
      `${DEFAULT_BRANCH} names no commit in ${root}, so there is no default branch to compare with — set it with \`git remote set-head origin --auto\`, or name a revision with --base`,
    );
  }
  return DEFAULT_BRANCH;
}
