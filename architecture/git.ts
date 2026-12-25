/**
 * What the check asks git: which files it tracks, and what the branch started
 * from. The other gates ask through `gate.ts`, which runs git by Bun's own
 * `spawn`, and this check runs under Node as well.
 */
import { spawnSync } from "node:child_process";

import { Unable } from "./syntax.ts";

const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";

type Answer = { readonly said: string } | { readonly refused: string };

function ask(root: string, args: readonly string[]): Answer {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 2 ** 30 });
  if (run.error !== undefined) return { refused: run.error.message };
  return run.status === 0 ? { said: run.stdout } : { refused: run.stderr.trim() };
}

function told(root: string, args: readonly string[], why: string): string {
  const answer = ask(root, args);
  if ("refused" in answer) throw new Unable(`${why}: ${answer.refused}`);
  return answer.said;
}

const listed = (said: string): string[] => said.split("\0").filter((each) => each !== "");

/** Every file git tracks below `root`, as a path from it. */
export function trackedFiles(root: string): string[] {
  return listed(
    told(
      root,
      ["ls-files", "-z"],
      "the check judges the files git tracks, and git did not list them",
    ),
  );
}

/** The commit a list that only shrinks is held against: where this branch and `rev` part, or it and origin's default branch. */
export function baseOf(root: string, rev?: string): string {
  const named = rev === undefined || rev === "" ? DEFAULT_BRANCH : rev;
  const commit = ask(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${named}^{commit}`,
  ]);
  if ("refused" in commit) {
    throw new Unable(
      named === DEFAULT_BRANCH
        ? `${DEFAULT_BRANCH} names no commit in this clone, so there is no default branch to hold what is listed against: \`git remote set-head origin --auto\` sets it, or name a commit with --base`
        : `the base ${named} names no commit in this clone`,
    );
  }
  const base = commit.said.trim();
  // A shallow clone leaves parents out and makes none up, so an ancestor it
  // shows is one, and is itself where the two part. Any other answer it gives
  // about that place may be a wrong one.
  if (!("refused" in ask(root, ["merge-base", "--is-ancestor", base, "HEAD"]))) return base;
  const shallow = told(
    root,
    ["rev-parse", "--is-shallow-repository"],
    "what is listed is held against the commit the branch started from, and git did not say what this clone holds",
  );
  if (shallow.trim() === "true") {
    throw new Unable(
      `this clone is too shallow to hold the commit the branch and ${named} part at, which what is listed is held against: check out with fetch-depth: 0, or the merge of a pull request with fetch-depth: 2 and --base HEAD^1, or run \`git fetch --unshallow\``,
    );
  }
  return told(
    root,
    ["merge-base", base, "HEAD"],
    `${named} shares no history with HEAD, so there is nothing to hold what is listed against`,
  ).trim();
}

/** Every file a commit holds below `root`, as a path from it. */
export function filesAt(root: string, commit: string): string[] {
  return listed(
    told(
      root,
      ["ls-tree", "-r", "-z", "--name-only", commit],
      `git did not list the files of ${commit}`,
    ),
  );
}

/** A file as a commit holds it, by its path from `root`; none where the commit has no such file. */
export function fileAt(root: string, commit: string, path: string): string | undefined {
  const why = `git did not read ${path} at ${commit}`;
  const entry = told(root, ["ls-tree", "-z", "--name-only", commit, "--", path], why);
  return listed(entry).length === 0 ? undefined : told(root, ["show", `${commit}:./${path}`], why);
}

/** Each file git sees as renamed between a commit and the files on disk: the new path by the old one. */
export function renamesSince(root: string, commit: string): Map<string, string> {
  const said = listed(
    told(
      root,
      [
        "diff",
        "--name-status",
        "-z",
        "-M",
        "-l0",
        "--diff-filter=R",
        "--relative",
        "--no-ext-diff",
        commit,
        "--",
      ],
      `git did not say which files were renamed since ${commit}`,
    ),
  );
  const renames = new Map<string, string>();
  for (let at = 0; at + 2 < said.length; at += 3) {
    const [from, to] = [said[at + 1], said[at + 2]];
    if (from !== undefined && to !== undefined) renames.set(from, to);
  }
  return renames;
}
