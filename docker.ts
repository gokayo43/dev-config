/** The `docker` command line, as every module here runs it, under Bun and under Node. */
import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:os";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

import { hasCode } from "./errors.ts";

/** Docker could not be reached at all, which a caller may tell apart from a Docker call that failed. */
export class DockerUnreachable extends Error {
  readonly why: string;

  constructor(why: string) {
    super(`Docker cannot be reached: ${why}`);
    this.name = "DockerUnreachable";
    this.why = why;
  }
}

export interface DockerAnswer {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The status a child ends with, 128 and the signal's number where a signal ended it; rejects where it never started. */
export async function ended(child: ChildProcess): Promise<number> {
  return await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve(signal === null ? Number(code) : 128 + constants.signals[signal]);
    });
  });
}

/** Runs one docker command to its end, whatever its status; `program` is what reaches Docker for this user. */
export async function dockerAnswer(
  args: readonly string[],
  program: readonly string[] = ["docker"],
): Promise<DockerAnswer> {
  const [command = "", ...before] = program;
  const child = spawn(command, [...before, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    const [code, stdout, stderr] = await Promise.all([
      ended(child),
      text(child.stdout),
      text(child.stderr),
    ]);
    return { code, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (error) {
    if (hasCode(error, "ENOENT")) throw new DockerUnreachable(`\`${command}\` is not on PATH`);
    throw error;
  }
}

/** What a docker command printed; rejects with what it said where it fails. */
export async function docker(
  args: readonly string[],
  program?: readonly string[],
): Promise<string> {
  const { code, stdout, stderr } = await dockerAnswer(args, program);
  if (code !== 0) {
    throw new Error(
      `\`docker ${args[0]}\` exited ${code}: ${[stderr, stdout].find((said) => said !== "") ?? "(no output)"}`,
    );
  }
  return stdout;
}

/**
 * What is said when a later pull may go well: the registry refuses an address that asks too often, and GitHub's machines
 * share theirs with strangers, or it could not be reached. An image that is not there is said in other words.
 */
const PASSES =
  /toomanyrequests|rate exceeded|too many requests|\b50[0234]\b|timeout|timed out|connection re(?:set|fused)|\bEOF\b/i;
/** Milliseconds before each further pull, some two minutes in all. */
const PAUSES = [3000, 8000, 20_000, 40_000, 60_000];

async function pull(image: string, pauses: readonly number[]): Promise<void> {
  try {
    await docker(["pull", "--quiet", image]);
  } catch (error) {
    const [pause, ...later] = pauses;
    if (pause === undefined || !(error instanceof Error) || !PASSES.test(error.message)) {
      throw error;
    }
    // The jobs of one run start together, and would ask together again.
    const wait = pause * (0.5 + Math.random());
    process.stderr.write(`${error.message}\nPulling it again in ${Math.round(wait / 1000)} s\n`);
    await sleep(wait);
    await pull(image, later);
  }
}

/** What `docker image inspect` answers in `format`, the image pulled first where this machine does not have it. */
export async function inspectedImage(
  image: string,
  format: string,
  pauses: readonly number[] = PAUSES,
): Promise<string> {
  const inspect = ["image", "inspect", "--format", format, image];
  const held = await dockerAnswer(inspect);
  if (held.code === 0) return held.stdout;
  process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
  await pull(image, pauses);
  return await docker(inspect);
}
