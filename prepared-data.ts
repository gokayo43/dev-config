/**
 * A server's data that is built once on a machine. One container builds it,
 * stops its server and packs the data folder into a kept copy, and every run
 * starts a container whose data folder is unpacked from that before its server
 * starts.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";

import {
  type Container,
  lastLines,
  PACKED,
  type Ready,
  type RunContainer,
  started,
  timeLimit,
  UNPACKED,
} from "./container.ts";
import { messageOf } from "./errors.ts";
import { CannotKeep, heldCopy } from "./kept-copies.ts";

/** How a copy is packed, for its name: releases that pack otherwise can share a folder. */
const PACKING = "tar, and zstd where the image has it";

/** Runs in the server's place: fills the data folder `$1` and becomes the entrypoint, which finds a server's data there. */
const UNPACK = `
if command -v zstd >/dev/null; then
  zstd -dqc ${PACKED} > "$1/${UNPACKED}" && tar -xpf "$1/${UNPACKED}" -C "$1" && rm "$1/${UNPACKED}"
else
  tar -xpf ${PACKED} -C "$1"
fi && shift && exec "$@"`;

/** A text, or the path of a file or a folder on this machine, whose content and mode count and whose place does not. */
export type Source = { readonly text: string } | { readonly path: string };

/** Data that is built once on a machine and kept for every later run with the same inputs. */
export interface PreparedData {
  /** The container path of the server's data folder, one of the paths of `tmpfs`. */
  readonly data: string;
  /**
   * What `build` reads that the container's own inputs do not say. One that is
   * forgotten here gives a later run a copy of something else.
   */
  readonly from: readonly Source[];
  /** Where the copies are kept on this machine, made where it is missing; the checkouts of one user share it. */
  readonly folder: string;
  /** Handed the socket of a fresh server that is ready; resolves once it holds the state to keep. */
  readonly build: (socket: string) => Promise<void>;
}

/** Everything that decides what a server's data is once it is built. */
export interface Inputs extends Pick<Container, "id" | "command" | "env" | "files"> {
  readonly data: string;
  readonly from: readonly Source[];
}

/** The server did not stop cleanly or its data was not packed, so there is nothing to keep. */
class CannotPack extends Error {}

/** The digest of a file's mode and content, or of a folder's files by their paths in it. */
async function digestOf(path: string): Promise<string> {
  const about = await stat(path);
  const hash = createHash("sha256").update(`${about.mode} `);
  if (about.isDirectory()) {
    const entries = await readdir(path, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => !entry.isDirectory());
    for (const file of files.map((entry) => join(entry.parentPath, entry.name)).toSorted()) {
      hash.update(JSON.stringify([relative(path, file), await digestOf(file)]));
    }
  } else {
    hash.update(await readFile(path));
  }
  return hash.digest("hex");
}

/** A record's entries in one order, whatever order the caller wrote them in. */
function sorted(record: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : 1));
}

/** The name of the copy that belongs to these inputs: another one as soon as any of them differs. */
export async function nameFor({ id, command, env, files, data, from }: Inputs): Promise<string> {
  const mounted: string[][] = [];
  for (const [path, host] of sorted(files)) mounted.push([path, await digestOf(host)]);
  const read: string[][] = [];
  for (const each of from) {
    read.push("text" in each ? ["text", each.text] : ["path", await digestOf(each.path)]);
  }
  const inputs = [PACKING, id, command, sorted(env), data, mounted, read];
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

/** Runs `build` on a server that is ready. Answers why it gave up, or nothing once the state is there. */
export async function built(
  { build }: Pick<PreparedData, "build">,
  { deadlineMs }: Pick<Container, "deadlineMs">,
  { socket, exited }: Pick<Ready, "socket" | "exited">,
): Promise<string | undefined> {
  using limit = timeLimit(deadlineMs);
  return await Promise.race([
    exited.then((code) => `ended with status ${code} during \`build\``),
    limit.passed.then(() => `was not built within ${deadlineMs} ms`),
    build(socket).then(
      () => undefined,
      (error: unknown) => `failed in \`build\` with "${messageOf(error)}"`,
    ),
  ]);
}

/**
 * Has a built server stop and its data packed, after which its container ends.
 * A server that was killed instead would leave data that every start has to
 * recover, so the data of one that does not stop cleanly is not kept.
 */
async function packed(
  { stopSignal, deadlineMs }: Container,
  { stdin, exited, output }: Ready,
): Promise<undefined> {
  using limit = timeLimit(deadlineMs);
  stdin.write(`${stopSignal}\n`);
  const status = await Promise.race([exited, limit.passed]);
  if (status === 0) return;
  const how = status === undefined ? `took over ${deadlineMs} ms` : `ended with status ${status}`;
  const said = lastLines(output).split("\n").slice(-2).join("; ");
  throw new CannotPack(`stopping the server and packing its data ${how}: ${said}`);
}

/** Starts a server on a kept copy, which this run builds first where there is none. */
async function startedOnCopy(container: Container, prepared: PreparedData): Promise<RunContainer> {
  const { data, from, folder } = prepared;
  const what = `the data of ${container.image}`;
  const name = async () => await nameFor({ ...container, data, from });
  await using copy = await heldCopy({ folder, what, name }, async (into) => {
    const pack = async (ready: Ready) =>
      (await built(prepared, container, ready)) ?? (await packed(container, ready));
    await using _ = await started(container, pack, { data, into });
  });
  try {
    return await started({
      ...container,
      command: ["sh", "-c", UNPACK, "sh", data, ...container.command],
      files: { ...container.files, [PACKED]: copy.path },
    });
  } catch (error) {
    if (copy.kept === undefined) throw error;
    throw new Error(
      `${messageOf(error)}\nIt started from the copy ${copy.kept}. Where that is at fault, remove it, and the next run builds it again`,
      { cause: error },
    );
  }
}

/**
 * Starts a server on data that is built once on this machine. The run that
 * builds it starts from the copy like every later one, and a run that cannot
 * have a copy builds the data in its own container.
 */
export async function startedPrepared(
  container: Container,
  prepared: PreparedData,
): Promise<RunContainer> {
  if (!(prepared.data in container.tmpfs)) {
    throw new Error(
      `\`prepared.data\` is ${prepared.data}, which is none of the paths of \`tmpfs\``,
    );
  }
  try {
    return await startedOnCopy(container, prepared);
  } catch (error) {
    if (!(error instanceof CannotKeep || error instanceof CannotPack)) throw error;
    process.stderr.write(
      `Building the data of ${container.image} for this run alone: ${error.message}\n`,
    );
  }
  return await started(container, async (ready) => await built(prepared, container, ready));
}
