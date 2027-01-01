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
 * One run makes a copy at a time. A run that misses it takes the lock of that
 * copy, waits while another run makes it, and then looks again. The kernel lets
 * go of the lock once its holder is gone, in another pid namespace too, where a
 * test suite may run, so nobody waits for a run that was killed. One that hangs
 * is waited for no longer than `WAIT_MS`.
 *
 * The folder can hold files of others. Only one whose whole name is of the form
 * this module gives is ever read or removed.
 */
import { randomBytes } from "node:crypto";
import { mkdir, open, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { hasCode, messageOf } from "./errors.ts";
import { linked } from "./file-lock.ts";
import { lock } from "./flock.ts";

/**
 * How much the copies of a folder may take together, those of last use first.
 * A number of copies would bound neither the disk nor how often one is built
 * again: branches with different schemas each want their own.
 */
const MOST_BYTES = 5_000_000_000;
/** How long a copy stays that no run takes. Most are of one branch's schema, which nobody asks for once that has landed. */
const UNUSED_MS = 86_400_000;
/** No run has a file of its own for longer: it lets go once its server is up, which its deadlines bound. */
const LEFT_MS = 3_600_000;
/** How long a run waits for others that make the copy it wants, before it does without one. */
const WAIT_MS = 300_000;

const NAME = "[0-9a-f]{64}";
const COPY = new RegExp(`^${NAME}\\.copy$`);
/** A run's own file, and the empty one whose lock the maker of a copy holds. */
const LEFT = new RegExp(`^${NAME}\\.([0-9a-f]{16}\\.run|making)$`);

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
  /** What the copy is of, for the line a run that makes it writes. */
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

interface Kept {
  readonly path: string;
  readonly bytes: number;
  readonly usedMs: number;
  readonly touchedMs: number;
}

/** A folder's files whose names have the form; one that goes meanwhile is left out. */
async function filesOf(folder: string, form: RegExp): Promise<Kept[]> {
  const files: Kept[] = [];
  for (const file of await readdir(folder)) {
    if (!form.test(file)) continue;
    const path = join(folder, file);
    const about = await unlessGone(async () => await stat(path), undefined);
    if (about === undefined) continue;
    files.push({
      path,
      bytes: about.size,
      usedMs: about.mtimeMs,
      touchedMs: Math.max(about.mtimeMs, about.ctimeMs),
    });
  }
  return files;
}

/** Removes what runs that were killed left. */
async function sweep(folder: string): Promise<void> {
  for (const { path, touchedMs } of await filesOf(folder, LEFT)) {
    if (Date.now() - touchedMs > LEFT_MS) await rm(path, { force: true });
  }
}

/** Marks a copy as used now, under any of its names. */
async function mark(path: string): Promise<void> {
  const now = new Date();
  await utimes(path, now, now);
}

/** Resolves once this run alone may make the copy, and rejects where another one is at it for longer than `WAIT_MS`. */
async function making(path: string, what: string): Promise<AsyncDisposable> {
  const end = performance.now() + WAIT_MS;
  let told = false;
  for (;;) {
    await using held = new AsyncDisposableStack();
    const file = await open(path, "a", 0o600);
    held.defer(async () => await file.close());
    const mine = async (withinMs: number) =>
      await lock(file.fd, "the making of a kept copy", withinMs).catch(async (error: unknown) => {
        await rm(path, { force: true });
        throw error;
      });
    if (!(await mine(0))) {
      if (!told) process.stderr.write(`Waiting for another run that builds ${what}\n`);
      told = true;
      if (!(await mine(Math.max(0, end - performance.now())))) {
        throw new Error(`another run is building it for over ${WAIT_MS / 60_000} minutes`);
      }
    }
    // The run that had the lock removed this file, and one that came later may hold the next one.
    const there = await unlessGone(async () => await stat(path), undefined);
    if (there?.ino !== (await file.stat()).ino) continue;
    held.defer(async () => await rm(path, { force: true }));
    // A killed run may have left the file, and a sweep goes by its time.
    await mark(path);
    const taken = held.move();
    return { [Symbol.asyncDispose]: async () => await taken.disposeAsync() };
  }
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

/**
 * Removes every copy no run took for `UNUSED_MS`, and every one from the first
 * that no longer fits, counted from the last used. That one stays whatever its
 * size, or it would be built at every run.
 */
async function removeOldest(folder: string): Promise<void> {
  const copies = await filesOf(folder, COPY);
  const [last, ...others] = copies.toSorted((a, b) => b.usedMs - a.usedMs);
  let bytes = last?.bytes ?? 0;
  for (const copy of others) {
    bytes += copy.bytes;
    const unused = Date.now() - copy.usedMs > UNUSED_MS;
    if (unused || bytes > MOST_BYTES) await rm(copy.path, { force: true });
  }
}

/**
 * Answers the copy `name` names, made by `make` where the folder has none.
 * `make` fills the empty file it is handed. Rejects with `CannotKeep` where the
 * folder is at fault, and with `make`'s own error where that fails.
 */
export async function heldCopy(
  { folder: given, what, name: named }: Wanted,
  make: (path: string) => Promise<void>,
): Promise<HeldCopy> {
  const folder = resolve(given);
  const name = await named();
  const copy = join(folder, `${name}.copy`);
  const own = join(folder, `${name}.${randomBytes(8).toString("hex")}.run`);
  await keeping(async () => await mkdir(folder, { recursive: true, mode: 0o700 }));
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
    await using _ = await keeping(async () => await making(join(folder, `${name}.making`), what));
    if (!(await keeping(take))) {
      process.stderr.write(`Building ${what}, to be kept in ${folder}\n`);
      await keeping(async () => {
        await sweep(folder);
        await writeFile(own, "", { flag: "wx", mode: 0o600 });
      });
      owned();
      await make(own);
      if ((await named()) === name) {
        await keeping(async () => {
          await keep(own, copy);
          await removeOldest(folder);
        });
      } else {
        process.stderr.write(`Not keeping ${what}: what it is built from changed meanwhile\n`);
        kept = undefined;
      }
    }
  }

  const done = held.move();
  return { path: own, kept, [Symbol.asyncDispose]: async () => await done.disposeAsync() };
}
