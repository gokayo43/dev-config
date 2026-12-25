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
 * share theirs with strangers, or it could not be reached. Docker 29 leaves the code `toomanyrequests` out and repeats
 * the registry's own words. An image that is not there is said in other words.
 */
const PASSES =
  /toomanyrequests|(?:rate|limit) exceeded|pull rate limit|too many requests|no such host|network is unreachable|\b50[0234]\b|timeout|timed out|connection re(?:set|fused)|\bEOF\b/i;
/** Milliseconds before each further pull, some two minutes in all. */
const PAUSES = [3000, 8000, 20_000, 40_000, 60_000];

/** An official image of Docker Hub by its digest, under any of the names {@link placesOf} answers. */
const OFFICIAL =
  /^(?:(?:docker\.io|public\.ecr\.aws\/docker|mirror\.gcr\.io)\/library\/)?([a-z0-9._-]+(?::[\w.-]+)?@sha256:[0-9a-f]{64})$/;

/**
 * The names `image` may be pulled by, the caller's own first. Amazon and Google keep copies of Docker Hub's official
 * images, and a digest names the same bytes at each. By a tag alone a copy may be behind, so such an image has one name.
 */
function placesOf(image: string): string[] {
  const name = OFFICIAL.exec(image)?.[1];
  if (name === undefined) return [image];
  const all = ["docker.io", "public.ecr.aws/docker", "mirror.gcr.io"].map(
    (place) => `${place}/library/${name}`,
  );
  const own = image === name ? all[0] : image;
  return [image, ...all.filter((place) => place !== own)];
}

/** Pulls an image from the first of `places` that gives it, and answers which; only the first can say that there is none. */
async function pull(places: readonly string[], pauses: readonly number[]): Promise<string> {
  let refusal: unknown;
  for (const [index, place] of places.entries()) {
    try {
      await docker(["pull", "--quiet", place]);
      return place;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (index === 0) {
        if (!PASSES.test(error.message)) throw error;
        refusal = error;
      }
      const next = places[index + 1];
      process.stderr.write(
        `${place}: ${error.message}\n${next === undefined ? "" : `Pulling ${next}\n`}`,
      );
    }
  }
  const [pause, ...later] = pauses;
  if (pause === undefined) throw refusal;
  // The jobs of one run start together, and would ask together again.
  const wait = pause * (0.5 + Math.random());
  process.stderr.write(`Pulling it again in ${Math.round(wait / 1000)} s\n`);
  await sleep(wait);
  return await pull(places, later);
}

/** What `docker image inspect` answers in `format`, the image pulled first where this machine does not have it. */
export async function inspectedImage(
  image: string,
  format: string,
  pauses: readonly number[] = PAUSES,
): Promise<string> {
  const inspect = (name: string) => ["image", "inspect", "--format", format, name];
  const places = placesOf(image);
  for (const place of places) {
    const held = await dockerAnswer(inspect(place));
    if (held.code === 0) return held.stdout;
  }
  process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
  return await docker(inspect(await pull(places, pauses)));
}
