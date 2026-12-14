/**
 * The registry: one directory per user that holds every boot's record, log,
 * lock, values file and state directory, whatever repository the boot belongs
 * to, so the cap counts every boot the user has. This module is its file
 * store: where each file of a worktree's boot lives, how a record is read and
 * written, and how a boot's log is read from where its run began.
 *
 * Nothing here creates the directory except `ensureRegistry`, and every read
 * answers "nothing" where the directory is absent, so a command run on a
 * machine where nothing has booted leaves nothing behind.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  type Boot,
  type Read,
  RECORD_FORMAT,
  recordFrom,
  recordStem,
} from "./dev-server-derive.ts";
import { hasCode } from "./file-lock.ts";

/** Nobody but the owner reads these: the log and the values file carry the boot's secrets. */
const DIRECTORY_MODE = 0o700;
const FILE_MODE = 0o600;

/** The files of one worktree's boot. */
export interface Files {
  readonly record: string;
  readonly log: string;
  readonly lock: string;
  readonly state: string;
  readonly values: string;
  /** Postgres's password on its way to `docker run`, gone again once the container runs. */
  readonly postgres: string;
}

/**
 * `$XDG_STATE_HOME/dev-server`, or `~/.local/state/dev-server`. A relative
 * `XDG_STATE_HOME` is ignored, as the XDG base directory spec says; setting it
 * is how this repo's suite keeps its boots apart from a real one.
 */
export function registryDir(environment: Readonly<Record<string, string | undefined>>): string {
  const configured = environment["XDG_STATE_HOME"] ?? "";
  return join(
    isAbsolute(configured) ? configured : join(homedir(), ".local", "state"),
    "dev-server",
  );
}

export function filesOf(registry: string, worktree: string): Files {
  const stem = join(registry, recordStem(worktree));
  return {
    record: `${stem}.json`,
    log: `${stem}.log`,
    lock: `${stem}.lock`,
    state: `${stem}.state`,
    values: `${stem}.env`,
    postgres: `${stem}.postgres`,
  };
}

/** The lock across the whole registry, which every count against the cap is taken under. */
export function registryLock(registry: string): string {
  return join(registry, "registry.lock");
}

/** The lock one `prepare` at a time runs under, user-wide. */
export function buildLock(registry: string): string {
  return join(registry, "build.lock");
}

/** Makes the registry, owner-only, for a command about to start or remove something. */
export async function ensureRegistry(registry: string): Promise<void> {
  await mkdir(registry, { recursive: true, mode: DIRECTORY_MODE });
  await chmod(registry, DIRECTORY_MODE);
}

/** A file in the registry, what it is, and when its worktree last ran a command. */
export type Entry = Read & { readonly path: string; readonly lastUse: number };

/**
 * A record and when its worktree last ran a command, read through one handle so
 * the two belong to the same file, or nothing where the file is not there, which
 * a `down` elsewhere makes so at any moment. A file that cannot be read or
 * parsed is junk rather than an error: one unreadable file used to take every
 * command down with it.
 */
export async function readEntry(path: string): Promise<Entry | null> {
  let text: string;
  let lastUse: number;
  try {
    const handle = await open(path, "r");
    try {
      text = await handle.readFile("utf8");
      lastUse = (await handle.stat()).mtimeMs;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    return { kind: "junk", path, lastUse: 0, why: messageOf(error) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { kind: "junk", path, lastUse, why: messageOf(error) };
  }
  return { ...recordFrom(parsed), path, lastUse };
}

/** Every record in the registry, in a stable order so `status` reads the same twice. */
export async function entries(registry: string): Promise<Entry[]> {
  if (!existsSync(registry)) return [];
  const names = (await readdir(registry)).filter((name) => name.endsWith(".json")).toSorted();
  const read = await Promise.all(names.map(async (name) => await readEntry(join(registry, name))));
  return read.filter((entry) => entry !== null);
}

/** What a worktree's record says, as every command that acts on one worktree reads it. */
export type Here =
  | { readonly kind: "none" }
  | { readonly kind: "junk"; readonly path: string; readonly why: string }
  | { readonly kind: "boot"; readonly boot: Boot; readonly lastUse: number };

/**
 * The record this worktree owns, and the one choke point that decides what a
 * command may act on. Another release's record is refused, naming its format,
 * because this release cannot tell what it holds. One naming another worktree
 * is refused, since a record here naming a different path is a tag collision
 * and not this worktree's boot.
 */
export async function recordHere(registry: string, worktree: string): Promise<Here> {
  const entry = await readEntry(filesOf(registry, worktree).record);
  if (entry === null) return { kind: "none" };
  if (entry.kind === "junk") return { kind: "junk", path: entry.path, why: entry.why };
  if (entry.kind === "other release") {
    throw new Error(
      `${entry.path} was written by another release of dev-server (record format ${entry.format}, and this one reads ${RECORD_FORMAT}) — run that release's \`dev-server down\` here, or move this repo's dev-config to the same release`,
    );
  }
  if (entry.boot.worktree !== worktree) {
    throw new Error(
      `${entry.path} belongs to ${entry.boot.worktree}, not to this checkout (${worktree}) — run \`dev-server sweep\` if that worktree is gone, and otherwise say so: two checkouts have landed on one record name`,
    );
  }
  return { kind: "boot", boot: entry.boot, lastUse: entry.lastUse };
}

/** Owner-only, whether the file is new or not: `writeFile` applies a mode only when it creates. */
export async function writePrivate(path: string, text: string): Promise<void> {
  await writeFile(path, text, { mode: FILE_MODE });
  await chmod(path, FILE_MODE);
}

/** Written whole and moved into place: a reader never sees half of one. */
export async function writeRecord(files: Files, boot: Boot): Promise<void> {
  const temporary = `${files.record}.${process.pid}.tmp`;
  await writePrivate(temporary, `${JSON.stringify(boot, null, 2)}\n`);
  await rename(temporary, files.record);
}

/**
 * A command run in a worktree renews its boot's lease. The time is the record's
 * own modification time, so renewing rewrites nothing and needs no lock: a
 * record replaced meanwhile is newer still. A worktree with no record has no
 * lease, which most commands meet.
 */
export async function renew(registry: string, worktree: string): Promise<void> {
  const now = new Date();
  try {
    await utimes(filesOf(registry, worktree).record, now, now);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) throw error;
  }
}

/** Forgets a boot: its record, its state and its values. The log stays for whoever reads why it stopped. */
export async function forget(files: Files): Promise<void> {
  await rm(files.record, { force: true });
  await rm(files.values, { force: true });
  await rm(files.state, { recursive: true, force: true });
}

/**
 * Appends a run's header to a worktree's log, owner-only, and answers the byte
 * offset this run's own lines start at. Appended, not truncated: a boot that
 * fails on its first line would otherwise destroy the log of the run somebody
 * came here to read.
 */
export async function startLog(log: string, header: string): Promise<number> {
  const handle = await open(log, "a", FILE_MODE);
  try {
    await handle.chmod(FILE_MODE);
    await handle.writeFile(header);
    return (await handle.stat()).size;
  } finally {
    await handle.close();
  }
}

/**
 * The bytes of a log from a byte offset on. An offset, never a character index:
 * the log is whatever the app printed, and one multi-byte character before the
 * offset moves every character index after it.
 */
export async function logFrom(log: string, from: number): Promise<Buffer> {
  const handle = await open(log, "r");
  try {
    const { size } = await handle.stat();
    const bytes = Buffer.alloc(Math.max(0, size - from));
    if (bytes.length > 0) await handle.read(bytes, 0, bytes.length, from);
    return bytes;
  } finally {
    await handle.close();
  }
}

/** The last `lines` lines a run wrote, from the offset `startLog` answered. */
export async function logTail(log: string, from: number, lines: number): Promise<string> {
  return (await logFrom(log, from)).toString("utf8").split("\n").slice(-lines).join("\n");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
