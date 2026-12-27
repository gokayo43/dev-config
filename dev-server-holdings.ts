/**
 * What a boot holds on the machine beyond its files: the process group its
 * child leads, and the one container its worktree may have, which is also what
 * the count against the cap goes by. Each is acted on only once it is proven
 * this tool's own — a process by pid, boot id and start tick, a container by
 * the registry's label and the worktree's together.
 *
 * Docker names are unique per daemon, so a container's name is what finds it
 * and its labels are what prove it: a container under the worktree's name with
 * other labels is a database some other boot, user or deployment is using, and
 * is refused.
 */
import { randomBytes } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { connect } from "node:net";

import {
  type Boot,
  containerName,
  containerRun,
  FAILURE_LINES,
  type Holding,
  LOOPBACK,
  POLL_MS,
  PROBE_TIMEOUT_MS,
  REGISTRY_LABEL,
  WORKTREE_LABEL,
} from "./dev-server-derive.ts";
import {
  type Entry,
  entries,
  type Files,
  forget,
  readEntry,
  writePrivate,
} from "./dev-server-registry.ts";
import { docker as runDocker, dockerAnswer, DockerUnreachable } from "./docker.ts";
import { hasCode, messageOf } from "./errors.ts";
import { alive, type Holder, ours, procStat, type ProcStat } from "./file-lock.ts";

/** How long a group is given after SIGKILL before the stop is refused. */
const KILL_TIMEOUT_MS = 2_000;

export interface Container {
  readonly id: string;
  readonly state: string;
  readonly registry: string;
  readonly worktree: string;
}

/** Whose the container under a worktree's name is, as `containerOf` proves it. */
export type Ownership =
  | { readonly kind: "none" }
  | { readonly kind: "ours"; readonly container: Container }
  | { readonly kind: "foreign"; readonly container: Container };

/**
 * The one answer to "can Docker be reached, and how": `docker` where this user
 * may, `sudo -n docker` otherwise, or the reason neither answers. Asked once
 * per invocation, and only by a command that has a container to ask about, so
 * a recipe that names no database never needs Docker at all.
 */
let reached: Promise<readonly string[] | DockerUnreachable> | undefined;

async function reach(): Promise<readonly string[] | DockerUnreachable> {
  const tried: string[] = [];
  for (const command of [["docker"], ["sudo", "-n", "docker"]] as const) {
    try {
      const { code, stderr } = await dockerAnswer(
        ["version", "--format", "{{.Server.Version}}"],
        command,
      );
      if (code === 0) return command;
      const said = stderr.split("\n").at(-1) ?? "";
      tried.push(
        `\`${command.join(" ")} version\` exited ${code}${said === "" ? "" : `: ${said}`}`,
      );
    } catch (error) {
      if (!(error instanceof DockerUnreachable)) throw error;
      tried.push(error.why);
    }
  }
  return new DockerUnreachable(tried.join("; "));
}

async function docker(args: readonly string[]): Promise<string> {
  reached ??= reach();
  const command = await reached;
  if (command instanceof DockerUnreachable) throw command;
  return await runDocker(args, command);
}

/**
 * The container under a worktree's name and whose it is: `ours` where both
 * labels prove it this registry's and this worktree's, `foreign` where a
 * container carries the name and not both labels, `none` where there is none.
 * The one place that decides it: `status` shows the answer, and every command
 * that acts refuses `foreign` through `ownContainer`.
 */
export async function containerOf(registry: string, worktree: string): Promise<Ownership> {
  const format = `{{.ID}}\t{{.State}}\t{{.Label "${REGISTRY_LABEL}"}}\t{{.Label "${WORKTREE_LABEL}"}}`;
  const filter = `name=^${containerName(worktree)}$`;
  const listed = await docker([
    "ps",
    "--all",
    "--no-trunc",
    "--filter",
    filter,
    "--format",
    format,
  ]);
  if (listed === "") return { kind: "none" };
  const [id = "", state = "", labelledRegistry = "", labelledWorktree = ""] = listed.split("\t");
  const container = { id, state, registry: labelledRegistry, worktree: labelledWorktree };
  return labelledRegistry === registry && labelledWorktree === worktree
    ? { kind: "ours", container }
    : { kind: "foreign", container };
}

/** The worktree's own container, nothing where there is none, and a refusal where it is not ours. */
export async function ownContainer(registry: string, worktree: string): Promise<Container | null> {
  const found = await containerOf(registry, worktree);
  if (found.kind === "none") return null;
  if (found.kind === "ours") return found.container;
  const { container } = found;
  throw new Error(
    `container ${containerName(worktree)} carries this worktree's name but belongs to ${container.worktree === "" ? "no worktree this tool labelled" : container.worktree} in registry ${container.registry === "" ? "(none)" : container.registry}, not to ${worktree} in ${registry} — refusing to touch it; remove it yourself if you know whose it is`,
  );
}

/** Removes a container `ownContainer` proved, with any volume Docker gave it. */
export async function removeContainer(container: Container): Promise<void> {
  await docker(["rm", "--force", "--volumes", container.id]);
}

/** The worktrees whose containers carry this registry's label. */
export async function labelledWorktrees(registry: string): Promise<string[]> {
  const filter = `label=${REGISTRY_LABEL}=${registry}`;
  const listed = await docker([
    "ps",
    "--all",
    "--filter",
    filter,
    "--format",
    `{{.Label "${WORKTREE_LABEL}"}}`,
  ]);
  return [...new Set(listed.split("\n").filter((line) => line !== ""))];
}

/**
 * Starts a worktree's Postgres and waits until it answers, then answers the URL
 * the child is handed. The password is made here, for this boot, and reaches
 * Docker in a file of the caller's that is gone again once the container runs,
 * so it is on no command line another user can read in `/proc`.
 */
export async function startDatabase(input: {
  readonly registry: string;
  readonly worktree: string;
  readonly image: string;
  readonly envFile: string;
  readonly deadline: number;
}): Promise<string> {
  const password = randomBytes(24).toString("hex");
  await writePrivate(input.envFile, `POSTGRES_PASSWORD=${password}\n`);
  let id: string;
  try {
    id = await docker(containerRun(input));
  } finally {
    await rm(input.envFile, { force: true });
  }
  const published = await docker(["port", id, "5432/tcp"]);
  const port = Number(published.split("\n")[0]?.split(":").at(-1));
  while (!(await postgresAnswers(port))) {
    const now = await containerOf(input.registry, input.worktree);
    const state = now.kind === "none" ? "gone" : now.container.state;
    if (state !== "running" || Date.now() >= input.deadline) {
      const said = await docker(["logs", "--tail", String(FAILURE_LINES), id]).catch(messageOf);
      throw new Error(
        `Postgres in ${containerName(input.worktree)} ${state === "running" ? "did not answer in time" : `is ${state}`}; its last log lines:\n${said}`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
  return `postgres://postgres:${password}@${LOOPBACK}:${port}/postgres`;
}

/**
 * Whether Postgres itself answers on a port. A connection alone proves nothing
 * where Docker's userland proxy holds the published port: the proxy accepts at
 * once and closes when the server behind it is not listening yet. Postgres
 * answers an SSLRequest (protocol code 80877103) with one byte, `S` or `N`, and
 * only the server started after the image's initialisation listens on TCP.
 */
async function postgresAnswers(port: number): Promise<boolean> {
  return await new Promise((settle) => {
    const socket = connect({ host: LOOPBACK, port });
    const done = (answered: boolean): void => {
      socket.destroy();
      settle(answered);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(false));
    socket.once("connect", () => socket.write(Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f])));
    socket.once("data", (data) => done(data[0] === 0x53 || data[0] === 0x4e));
    socket.once("close", () => done(false));
    socket.once("error", () => done(false));
  });
}

/** What of a boot's own processes runs: its child, or before there is one the `up` starting it. */
export async function processOf(
  boot: Boot,
  id: string,
): Promise<"none" | "starting" | "alive" | "dead"> {
  if (boot.child !== null) return (await alive(boot.child, id)) ? "alive" : "dead";
  return boot.starting !== undefined && (await alive(boot.starting, id)) ? "starting" : "none";
}

/** A record that counts toward the cap: this release's boot, or another release's record. */
export type Held = Holding & {
  readonly entry: Entry & { readonly kind: "boot" | "other release" };
};

/**
 * The records of other worktrees that hold something, which is what the cap
 * counts: a boot that is starting, whose child is alive or whose worktree's
 * container exists, and every record of another release, whose holdings this
 * release cannot read. A record that only keeps a port holds nothing.
 *
 * An `up` records its child and ends without the registry lock, so one that is
 * gone may have done so since its record was read, and the record is read again.
 */
export async function holdings(registry: string, worktree: string, id: string): Promise<Held[]> {
  const held = await Promise.all(
    (await entries(registry)).map(async (entry): Promise<Held | null> => {
      if (entry.kind === "junk") return null;
      if (entry.kind === "other release")
        return { entry, lastUse: entry.lastUse, stoppable: false };
      if (entry.boot.worktree === worktree) return null;
      const now =
        (await processOf(entry.boot, id)) === "none" ? await readEntry(entry.path) : entry;
      if (now?.kind !== "boot") return null;
      const { boot } = now;
      const holds =
        ["starting", "alive"].includes(await processOf(boot, id)) ||
        (boot.database && (await containerOf(registry, boot.worktree)).kind === "ours");
      return holds ? { entry: now, lastUse: now.lastUse, stoppable: true } : null;
    }),
  );
  return held.filter((each) => each !== null);
}

/**
 * Retires a boot: ends its child's group, removes its container, and forgets
 * its record. The caller proves the container its own before calling, so a
 * refusal comes before anything is signalled. A child that has not ended
 * `graceMs` after SIGTERM is killed. Answers whether the child was alive.
 */
export async function retire(
  files: Files,
  boot: Boot | null,
  container: Container | null,
  id: string,
  graceMs = 10_000,
): Promise<boolean> {
  const child = boot?.child ?? null;
  const wasAlive = child === null ? false : await endChild(child, files.record, id, graceMs);
  if (container !== null) await removeContainer(container);
  await forget(files);
  return wasAlive;
}

/**
 * Signals the whole process group rather than the pid, because the child is a
 * parent: signalling it alone leaves the server itself holding the port.
 * `setsid` at spawn is what makes the recorded pid that group's leader, and
 * `ours` is what proves it still is before this is ever called.
 */
function signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group went away between the proof and the signal, which is the
    // ordinary case for a server that stopped on its own mid-`down`.
  }
}

/**
 * Ends what of a boot's child still runs, and answers whether the child itself
 * was alive. A live child is asked to stop first. Whatever of its group is left
 * after that, or after a child that had already exited, is killed and waited
 * for: until the leader is reaped its `/proc` entry pins the group, so no new
 * group can be given its id and whatever is in it is provably the child's. A
 * dead child's leftovers get no grace. Once the leader is reaped nothing proves
 * that any more, and what outlived it is left alone.
 */
async function endChild(
  child: Holder,
  record: string,
  boot: string,
  graceMs: number,
): Promise<boolean> {
  const found = await ours(child, boot);
  if (found?.alive === true) {
    // Every child this tool starts is a session leader, because `setsid` made
    // it one. A pid that is alive and ours and yet leads no group is a
    // contradiction rather than a case, and the answer to it is not to signal a
    // group somebody else owns.
    if (found.group !== child.pid) {
      throw new Error(
        `pid ${child.pid} does not lead its own process group, so it is not a child this tool started — refusing to signal it, and keeping ${record}`,
      );
    }
    signalGroup(child.pid, "SIGTERM");
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && (await alive(child, boot))) await Bun.sleep(POLL_MS);
  }
  if ((await ours(child, boot))?.group === child.pid) await endGroup(child.pid);
  return found?.alive === true;
}

/** Kills what is left in a group, its leader included, and waits until none of it runs. */
async function endGroup(group: number): Promise<void> {
  signalGroup(group, "SIGKILL");
  const deadline = Date.now() + KILL_TIMEOUT_MS;
  for (;;) {
    const left = await runningIn(group);
    if (left.length === 0) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `process group ${group} still has ${left.join(", ")} running after SIGKILL — its record is being kept, because it is the only thing that names it`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
}

/**
 * The processes of a group that still run. Linux keeps no list of a group's
 * members, so this reads every process's.
 *
 * Where `/proc` is mounted `hidepid=1`, every other user's process is listed
 * and its read refused with EPERM, the one code the kernel refuses a listed
 * entry with (`proc_pid_permission`). Every member of a boot's group runs as
 * this user, so a process this user may not read is no member, and is skipped.
 */
async function runningIn(group: number): Promise<number[]> {
  const found: number[] = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    let read: ProcStat | null;
    try {
      read = await procStat(Number(name));
    } catch (error) {
      if (hasCode(error, "EPERM")) continue;
      throw error;
    }
    if (read?.alive === true && read.group === group) found.push(Number(name));
  }
  return found;
}
