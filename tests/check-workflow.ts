/**
 * check.yml as its suites read it: the parsed workflow, its jobs and the
 * inputs it declares, nightly-issue.yml's jobs and inputs beside them, and a
 * way to run one of check.yml's shell steps in a fixture repository.
 */
import { type ConfigObject, record } from "../.github/actions/_lib/gate.ts";
import { materialise, type Tree } from "./tree.ts";

const CHECK = new URL("../.github/workflows/check.yml", import.meta.url).pathname;

const DOCUMENT = record(Bun.YAML.parse(await Bun.file(CHECK).text()));

/** Every job, by its id, for the rules that hold of each of them. */
export const JOBS = record(DOCUMENT["jobs"]);

export const STATIC = record(JOBS["static"]);

/** The database job on the default major. `database-18` runs its steps through an alias. */
export const DATABASE_JOB = record(JOBS["database"]);

/** What a caller may pass, as this workflow declares it. */
export const INPUTS = record(record(record(DOCUMENT["on"])["workflow_call"])["inputs"]);

const NIGHTLY = record(
  Bun.YAML.parse(
    await Bun.file(new URL("../.github/workflows/nightly-issue.yml", import.meta.url)).text(),
  ),
);

/** nightly-issue.yml's jobs, by their ids, which read `runner` as this workflow's do. */
export const NIGHTLY_JOBS = record(NIGHTLY["jobs"]);

/** What a caller may pass to nightly-issue.yml. */
export const NIGHTLY_INPUTS = record(record(record(NIGHTLY["on"])["workflow_call"])["inputs"]);

export function scriptOf(step: unknown): string {
  const run = record(step)["run"];
  return typeof run === "string" ? run : "";
}

/** One string field of a mapping, or the empty string — a key absent reads as unset. */
export function textAt(held: ConfigObject, key: string): string {
  const value = held[key];
  return typeof value === "string" ? value : "";
}

export interface Ran {
  readonly status: number;
  readonly stdout: string;
  readonly output: string;
}

export async function ran(
  script: string,
  tree: Tree,
  environment: Record<string, string>,
): Promise<Ran> {
  await using repo = await materialise(tree);
  const proc = Bun.spawn(["bash", "-c", script], {
    cwd: repo.root,
    env: { ...process.env, ...environment },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { status: await proc.exited, stdout: out, output: out + err };
}
