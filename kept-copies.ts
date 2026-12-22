/**
 * A folder of files that are expensive to make and are kept for later runs,
 * each found by a name that says what it was made from.
 *
 * A run works on a file of its own, never on the kept one. It fills that file
 * and links it at the kept name once it is whole and on the disk, so a copy is
 * never seen half written, whatever moment its maker is killed at. A run that
 * finds a copy links it at a name of its own, so removing the copy takes
 * nothing from a run that is reading it. A run's own file names the process it
 * belongs to, and the next run that makes a copy removes those whose process is
 * gone.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { alive, bootId, hasCode, lock, LockHeld, thisProcess } from "./file-lock.ts";

/** How many copies a folder keeps, those of last use first. */
const COPIES = 5;
const POLL_MS = 200;

const COPY = ".copy";
const LOCK = ".lock";
/** A lock, and whatever file its waiters put beside it. */
const LOCKS = /^([^.]+)\.lock/;
/** `<name>.<boot id>.<pid>.<start tick>.<random>.run`, a run's own file. */
const OWN = /^([^.]+)\.([^.]+)\.(\d+)\.(\d+)\.[^.]+\.run$/;

/** A text, or the path of a file or a folder on this machine whose content counts and whose place does not. */
export type Source = string | { readonly path: string };

/** Everything that decides what a server's data is once it is built. */
export interface Inputs {
  /** The digest of the image, never its tag. */
  readonly image: string;
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Container path to the path on this machine that is mounted there. */
  readonly files: Readonly<Record<string, string>>;
  readonly data: string;
  readonly from: readonly Source[];
}

/** The digest of a file's content, or of a folder's files by their paths in it. */
async function contentOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  if ((await stat(path)).isDirectory()) {
    const entries = await readdir(path, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => !entry.isDirectory());
    for (const file of files.map((entry) => join(entry.parentPath, entry.name)).toSorted()) {
      hash.update(JSON.stringify([relative(path, file), await contentOf(file)]));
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
export async function nameFor({ image, command, env, files, data, from }: Inputs): Promise<string> {
  const mounted: string[][] = [];
  for (const [path, host] of sorted(files)) mounted.push([path, await contentOf(host)]);
  const read: string[][] = [];
  for (const each of from) {
    read.push(typeof each === "string" ? ["text", each] : ["path", await contentOf(each.path)]);
  }
  const inputs = [image, command, sorted(env), data, mounted, read];
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

/** The folder cannot take or give a copy, so a caller does without one. */
export class CannotKeep extends Error {
  constructor(why: string, cause?: unknown) {
    super(why, { cause });
    this.name = "CannotKeep";
  }
}

export interface HeldCopy extends AsyncDisposable {
  /** This run's own name for the copy, there until it is disposed whatever becomes of the kept one. */
  readonly path: string;
  /** Marks the copy as used now, which is what decides how long it is kept. */
  readonly used: () => Promise<void>;
}

export interface Wanted {
  readonly folder: string;
  /** What the copy is of, for the line a run that waits writes. */
  readonly what: string;
  /** The copy's name, asked again once it is made: a copy whose inputs moved meanwhile is not kept. */
  readonly name: () => Promise<string>;
}

/** Every failure of the folder itself, as the one refusal a caller goes on after. */
async function keeping<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new CannotKeep(error instanceof Error ? error.message : String(error), error);
  }
}

/** Whether the copy was there to be linked at `own`. */
async function taken(copy: string, own: string): Promise<boolean> {
  try {
    await link(copy, own);
    return true;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function ownPath(folder: string, name: string): Promise<string> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const me = await thisProcess();
  const random = randomBytes(4).toString("hex");
  return join(folder, [name, me.bootId, me.pid, me.startTicks, random, "run"].join("."));
}

/** Puts a filled file at the kept name; one that another run put there first serves as well. */
async function keep(own: string, copy: string): Promise<void> {
  const file = await open(own, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await link(own, copy);
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
  }
}

/** Removes what runs that are gone left, and answers the names that a live run has a file of. */
async function swept(folder: string): Promise<Set<string>> {
  const boot = await bootId();
  const files = await readdir(folder);
  const names = new Set<string>();
  for (const file of files) {
    const [, name, from = "", pid, startTicks] = OWN.exec(file) ?? [];
    if (name === undefined) continue;
    const holder = { pid: Number(pid), bootId: from, startTicks: Number(startTicks) };
    if (await alive(holder, boot)) names.add(name);
    else await rm(join(folder, file), { force: true });
  }
  for (const name of new Set(files.map((file) => LOCKS.exec(file)?.[1]))) {
    if (name !== undefined) await clearDead(join(folder, `${name}${LOCK}`));
  }
  return names;
}

/** Takes a lock and lets it go, which clears it and what is beside it where their processes are gone. */
async function clearDead(path: string): Promise<void> {
  try {
    await using _ = await lock(path, 0);
  } catch (error) {
    if (!(error instanceof LockHeld)) throw error;
  }
}

/** When a copy was last used, or nothing where another run has just removed it. */
async function lastUse(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).mtimeMs;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

async function removeOldest(folder: string): Promise<void> {
  const busy = await swept(folder);
  const copies: { readonly file: string; readonly at: number }[] = [];
  for (const file of await readdir(folder)) {
    const at = file.endsWith(COPY) ? await lastUse(join(folder, file)) : undefined;
    if (at !== undefined) copies.push({ file, at });
  }
  for (const { file } of copies.toSorted((a, b) => b.at - a.at).slice(COPIES)) {
    if (!busy.has(file.slice(0, -COPY.length))) await rm(join(folder, file), { force: true });
  }
}

/**
 * Answers the copy `name` names, made by `make` where the folder has none: one
 * run makes it while the others wait. `make` fills the empty file it is handed.
 * Rejects with `CannotKeep` where the folder is at fault, and with `make`'s own
 * error where that fails.
 */
export async function heldCopy(
  { folder: given, what, name: named }: Wanted,
  make: (path: string) => Promise<void>,
): Promise<HeldCopy> {
  const folder = resolve(given);
  const name = await named();
  const copy = join(folder, `${name}${COPY}`);
  const own = await keeping(async () => await ownPath(folder, name));
  await using held = new AsyncDisposableStack();
  // Only once the file is there: a read-only disk refuses the removal of one that is not.
  const owned = () => held.defer(async () => await rm(own, { force: true }));
  const start = async (): Promise<boolean> => {
    const found = await keeping(async () => await taken(copy, own));
    if (found) owned();
    return found;
  };

  if (!(await start())) {
    let said = false;
    await using _ = await keeping(
      async () =>
        // Without end, since a live maker is bounded by its own deadlines.
        await lock(join(folder, `${name}${LOCK}`), Infinity, async (next) => {
          if (next !== "wait") return;
          if (!said) process.stderr.write(`Waiting for another run, which is building ${what}\n`);
          said = true;
          await sleep(POLL_MS);
        }),
    );
    if (!(await start())) {
      process.stderr.write(`Building ${what}, to be kept in ${folder}\n`);
      await keeping(async () => {
        await swept(folder);
        await writeFile(own, "", { flag: "wx", mode: 0o600 });
      });
      owned();
      await make(own);
      if ((await named()) !== name) {
        process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
      } else {
        await keeping(async () => {
          await keep(own, copy);
          await removeOldest(folder);
        });
      }
    }
  }

  const kept = held.move();
  return {
    path: own,
    used: async () => {
      const now = new Date();
      await utimes(own, now, now);
    },
    [Symbol.asyncDispose]: async () => await kept.disposeAsync(),
  };
}
