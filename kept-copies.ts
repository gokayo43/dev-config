/**
 * A folder of files that are expensive to make and are kept for later runs,
 * each found by a name that says what it was made from.
 *
 * A run works on a file of its own, never on the kept one. It fills that file
 * and links it at the kept name once it is whole and on the disk, so a copy is
 * never seen half written, whatever moment its maker is killed at. A run that
 * finds a copy links it at a name of its own, so removing the copy takes
 * nothing from a run that is reading it.
 *
 * The folder can hold files of others. Only one whose whole name is of the form
 * this module gives is ever read or removed.
 */
import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { hasCode, messageOf } from "./errors.ts";
import { alive, bootId, linked, lock, LockHeld, thisProcess } from "./file-lock.ts";

/** How many copies a folder keeps, those of last use first. */
const COPIES = 5;
const POLL_MS = 200;

const NAME = "[0-9a-f]{64}";
const COPY = new RegExp(`^${NAME}\\.copy$`);

/** The folder gives this run no copy, so a caller does without one. */
export class CannotKeep extends Error {
  constructor(why: string, cause?: unknown) {
    super(why, { cause });
    this.name = "CannotKeep";
  }
}

export interface HeldCopy extends AsyncDisposable {
  /** This run's own name for the copy, there until it is disposed whatever becomes of the kept one. */
  readonly path: string;
  /** The kept copy that later runs find, or nothing where this one was not kept. */
  readonly kept: string | undefined;
}

export interface Wanted {
  readonly folder: string;
  /** What the copy is of, for the line a run that waits writes. */
  readonly what: string;
  /** The copy's name, a SHA-256 in hex, asked again once it is made: a copy whose name moved meanwhile is not kept. */
  readonly name: () => Promise<string>;
}

/** Every failure of the folder itself, as the one refusal a caller goes on after. */
async function keeping<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new CannotKeep(messageOf(error), error);
  }
}

/** What `work` answers about a file, or `gone` where another run has just removed that. */
async function unlessGone<T, G>(work: () => Promise<T>, gone: G): Promise<T | G> {
  try {
    return await work();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return gone;
    throw error;
  }
}

// Who makes a copy, and which runs are alive.

/** `<name>.<boot id>.<pid>.<start tick>.<random>.run`, a run's own file, which names the process it belongs to. */
const OWN = new RegExp(`^${NAME}\\.([0-9a-f-]{36})\\.(\\d+)\\.(\\d+)\\.[0-9a-f]{8}\\.run$`);
/** A lock, or a file that its waiters put beside it. */
const LOCK = new RegExp(`^(${NAME}\\.lock)(?:\\.(?:[0-9a-f-]+|claim|moved))*$`);

async function ownPath(folder: string, name: string): Promise<string> {
  const me = await thisProcess();
  const random = randomBytes(4).toString("hex");
  return join(folder, [name, me.bootId, me.pid, me.startTicks, random, "run"].join("."));
}

/**
 * The lock at `path` where it is free, or which turn of a live process has it:
 * every turn links a file of its own there, so two of one process differ too.
 */
async function lockOrTurn(path: string): Promise<AsyncDisposable | string> {
  try {
    return await lock(path, 0);
  } catch (error) {
    if (!(error instanceof LockHeld)) throw error;
  }
  return await unlessGone(async () => {
    const { ino, mtimeMs } = await stat(path);
    return `${ino} ${mtimeMs}`;
  }, "over");
}

/**
 * This run's turn to make the copy, or nothing once the run that had it before
 * is done. A run waits for one other at most, whatever comes of that one.
 */
async function turn(path: string, what: string): Promise<AsyncDisposable | undefined> {
  const first = await lockOrTurn(path);
  if (typeof first !== "string") return first;
  process.stderr.write(`Waiting for another run, which is building ${what}\n`);
  for (;;) {
    await sleep(POLL_MS);
    const now = await lockOrTurn(path);
    if (now === first) continue;
    if (typeof now !== "string") await now[Symbol.asyncDispose]();
    return undefined;
  }
}

/** Removes what runs that are gone left, their locks included. */
async function sweep(folder: string): Promise<void> {
  const boot = await bootId();
  const locks = new Set<string>();
  for (const file of await readdir(folder)) {
    const [, from = "", pid, startTicks] = OWN.exec(file) ?? [];
    const holder = { pid: Number(pid), bootId: from, startTicks: Number(startTicks) };
    if (from !== "" && !(await alive(holder, boot))) await rm(join(folder, file), { force: true });
    const beside = LOCK.exec(file)?.[1];
    if (beside !== undefined) locks.add(beside);
  }
  for (const each of locks) {
    // Taking a lock clears it, and what is beside it, where their processes are gone.
    const taken = await lockOrTurn(join(folder, each));
    if (typeof taken !== "string") await taken[Symbol.asyncDispose]();
  }
}

/** Marks a copy as used now, under any of its names. */
async function mark(path: string): Promise<void> {
  const now = new Date();
  await utimes(path, now, now);
}

/** Puts a filled file at the kept name; one that another run put there first serves as well. */
async function keep(own: string, copy: string): Promise<void> {
  const file = await open(own, "r");
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  await mark(own);
  await linked(own, copy);
}

async function removeOldest(folder: string): Promise<void> {
  const copies: { readonly path: string; readonly at: number }[] = [];
  for (const file of await readdir(folder)) {
    if (!COPY.test(file)) continue;
    const path = join(folder, file);
    const at = await unlessGone(async () => (await stat(path)).mtimeMs, undefined);
    if (at !== undefined) copies.push({ path, at });
  }
  for (const { path } of copies.toSorted((a, b) => b.at - a.at).slice(COPIES)) {
    await rm(path, { force: true });
  }
}

/**
 * Answers the copy `name` names, made by `make` where the folder has none and
 * no other run is making it. `make` fills the empty file it is handed. Rejects
 * with `CannotKeep` where the folder is at fault or the run this one waited for
 * kept nothing, and with `make`'s own error where that fails.
 */
export async function heldCopy(
  { folder: given, what, name: named }: Wanted,
  make: (path: string) => Promise<void>,
): Promise<HeldCopy> {
  const folder = resolve(given);
  const name = await named();
  const copy = join(folder, `${name}.copy`);
  const own = await keeping(async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return await ownPath(folder, name);
  });
  await using held = new AsyncDisposableStack();
  // Only once the file is there: a read-only disk refuses the removal of one that is not.
  const owned = () => held.defer(async () => await rm(own, { force: true }));
  const take = async (): Promise<boolean> => {
    if (!(await unlessGone(async () => await linked(copy, own), false))) return false;
    owned();
    await mark(own);
    return true;
  };

  let kept: string | undefined = copy;
  if (!(await keeping(take))) {
    await using mine = await keeping(async () => await turn(join(folder, `${name}.lock`), what));
    if (!(await keeping(take))) {
      if (mine === undefined) throw new CannotKeep("the run it waited for kept nothing");
      process.stderr.write(`Building ${what}, to be kept in ${folder}\n`);
      await keeping(async () => {
        await sweep(folder);
        await writeFile(own, "", { flag: "wx", mode: 0o600 });
      });
      owned();
      await make(own);
      if ((await named()) !== name) {
        process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
        kept = undefined;
      } else {
        await keeping(async () => {
          await keep(own, copy);
          await removeOldest(folder);
        });
      }
    }
  }

  const done = held.move();
  return { path: own, kept, [Symbol.asyncDispose]: async () => await done.disposeAsync() };
}
