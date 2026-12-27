#!/usr/bin/env bun
// oxlint-disable no-console -- stdout is this CLI's interface: the URL a caller reads, the table it prints, the log lines it tails
/**
 * One boot of a checkout's app per git worktree, started from the repo's
 * recipe, with a Postgres of its own where the recipe names one.
 *
 * ```sh
 * bun run dev-server up      # stop what this worktree runs, boot it afresh, wait until it answers, print its URL
 * bun run dev-server down    # stop it and remove its database; exit 0 whether or not one was running
 * bun run dev-server status  # every boot this user has, its process, its container, and whether it answers
 * bun run dev-server url     # this worktree's URL, or exit 1 if nothing is up
 * bun run dev-server env     # the path of the file holding this boot's variables
 * bun run dev-server logs    # the tail of this worktree's log; `-f` follows it
 * bun run dev-server sweep   # stop and forget the boots of worktrees that are gone
 * ```
 *
 * **Linux only.** The child is put in a session of its own with util-linux
 * `setsid`, its build lock is util-linux `flock`, and the proof that a recorded
 * pid is still the process this tool started is read out of `/proc`.
 *
 * Nothing here is a daemon: `up` spawns a child into a session of its own and
 * exits, and the record it leaves in the user's registry is how the next command
 * finds it. Stdout is the answer and everything a person reads goes to stderr.
 */
import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, realpath, rm } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

import {
  admission,
  basePort,
  type Boot,
  bootEnvironment,
  type CheckedRecipe,
  containerName,
  DEFAULT_RECIPE,
  DOTENV_FILES,
  FAILURE_LINES,
  freePort,
  type Holding,
  type Identity,
  inBlock,
  leaseExpired,
  LOOPBACK,
  MACHINE_DEFAULTS,
  machineFrom,
  type Machine,
  POLL_MS,
  PROBE_TIMEOUT_MS,
  RECORD_FORMAT,
  recipeFrom,
  switchesEnvOff,
  valuesText,
} from "./dev-server-derive.ts";
import {
  type Container,
  containerOf,
  labelledWorktrees,
  ownContainer,
  removeContainer,
  retire,
  startDatabase,
} from "./dev-server-holdings.ts";
import {
  buildLock,
  type Entry,
  ensureRegistry,
  entries,
  filesOf,
  logFrom,
  logTail,
  readEntry,
  recordHere,
  registryDir,
  registryLock,
  renew,
  startLog,
  writePrivate,
  writeRecord,
} from "./dev-server-registry.ts";
import { DockerUnreachable } from "./docker.ts";
import { alive, bootId, type Holder, lock, LockHeld, procStat, thisProcess } from "./file-lock.ts";

/** How long `up` waits for the database and then the first HTTP response, and the variable that shortens it. */
const READY_TIMEOUT_MS = 120_000;
const READY_TIMEOUT = "DEV_SERVER_READY_TIMEOUT_MS";

/** Where the machine's limits are read, and the variable that moves the file, which this repo's suite sets. */
const MACHINE_FILE = "/etc/dev-server.json";
const MACHINE_FILE_VARIABLE = "DEV_SERVER_MACHINE_FILE";

/** How long a command waits for another in the same worktree, or for the registry. */
const LOCK_TIMEOUT_MS = 30_000;

/**
 * How long `up` waits for an idle boot's worktree before it passes over it: a
 * command running there right now has just renewed its lease, and `up` holds
 * the registry lock meanwhile, which an `up` in that worktree is queued behind.
 */
const IDLE_LOCK_MS = 1_000;

/** How much of its log `logs` shows. */
const TAIL_LINES = 200;

/** A boot's own state directory: nobody but the owner reads it. */
const STATE_MODE = 0o700;

/** The line the child writes to the log when another boot of this user holds the build lock. */
const WAITING = "=== dev-server: waiting for the build lock ===";

/**
 * The child, as one `sh` script: `$1` the build lock, `$2` the serve command,
 * and the prepare commands after them. It waits for `up` to say it has been
 * recorded, so an `up` killed between the spawn and the record leaves a child
 * that exits rather than one nothing names.
 *
 * It stays the leader of its group, and every shell between it and a command
 * takes a signal only once its foreground command has exited, which `sh` does
 * for a trapped signal: a shell that died at SIGTERM while a server below it
 * ignored the signal would leave the leader to be reaped, and nothing would
 * prove the group the server's any more. Each command runs in a shell of its
 * own, so a `cd` or an `exit` in one reaches no other. The prepare commands run
 * with the lock's descriptor closed, so a process one of them leaves behind
 * never holds the lock, and closing the script's own descriptor releases it
 * before `serve` starts.
 */
const CHILD = `trap 'exit 143' TERM INT HUP
read -r go || exit 1
lock=$1; serve=$2; shift 2
run='trap "exit 143" TERM INT HUP; eval "$1"'
if [ "$#" -gt 0 ]; then
  exec 9>>"$lock"
  if ! flock -n 9; then echo "${WAITING}"; flock 9; fi
  for step in "$@"; do
    echo "=== dev-server prepare: $step ==="
    sh -c "$run" dev-server "$step" 9>&- || exit $?
  done
  exec 9>&-
fi
echo "=== dev-server serve: $serve ==="
sh -c "$run" dev-server "$serve" </dev/null`;

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`git ${args.join(" ")}: ${(await new Response(proc.stderr).text()).trim()}`);
  }
  return stdout.trim();
}

async function checkout(cwd: string): Promise<Identity> {
  const [top = "", head = ""] = (
    await git(cwd, ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"])
  ).split("\n");
  const detached = head === "HEAD";
  return {
    worktree: await realpath(top),
    branch: detached ? await git(cwd, ["rev-parse", "--short", "HEAD"]) : head,
    detached,
  };
}

async function machineLimits(): Promise<{ readonly machine: Machine; readonly from: string }> {
  const path = process.env[MACHINE_FILE_VARIABLE] ?? MACHINE_FILE;
  if (!existsSync(path))
    return { machine: MACHINE_DEFAULTS, from: `the default, since ${path} is absent` };
  return { machine: machineFrom(await readFile(path, "utf8"), path), from: path };
}

async function declaredName(worktree: string): Promise<string> {
  const path = join(worktree, "package.json");
  if (!existsSync(path)) {
    throw new Error(
      `${path} is not there, and \`up\` derives this worktree's port from its \`name\``,
    );
  }
  const parsed: unknown = await Bun.file(path).json();
  if (typeof parsed !== "object" || parsed === null || !("name" in parsed)) {
    throw new Error(`${path} declares no \`name\`, which is half of what a port is derived from`);
  }
  if (typeof parsed.name !== "string") throw new Error(`${path}'s \`name\` is not a string`);
  return parsed.name;
}

async function bunfigSwitchesEnvOff(directory: string): Promise<boolean> {
  const path = join(directory, "bunfig.toml");
  return existsSync(path) && switchesEnvOff(await readFile(path, "utf8"));
}

/**
 * Measured on Bun 1.4.4: without `env = false`, Bun fills every variable the
 * caller did not pass from the dotenv files of the directory it starts in, in
 * this process and in every `bun` below the child, and no flag given from
 * outside reaches the inner process. It reads `bunfig.toml` from that directory
 * too, so the root's `env = false` does not reach a `bun` a script starts in a
 * workspace below it. So the root's `bunfig.toml` switches the loading off
 * whether or not it has a dotenv file, and every other directory that holds
 * one, `node_modules` and `.git` excepted, needs a `bunfig.toml` of its own
 * that does.
 */
async function requireNoEnvFile(worktree: string): Promise<void> {
  if (!(await bunfigSwitchesEnvOff(worktree))) {
    throw new Error(
      `${join(worktree, "bunfig.toml")} does not set \`env = false\`: without it Bun loads a \`.env\` file into every process the boot starts, so its environment would not be the one \`up\` hands it. Add \`env = false\` at the top of bunfig.toml.`,
    );
  }
  const below = async (directory: string): Promise<void> => {
    const found = await readdir(directory, { withFileTypes: true });
    const dotenv = found.find((entry) => DOTENV_FILES.has(entry.name));
    if (
      dotenv !== undefined &&
      directory !== worktree &&
      !(await bunfigSwitchesEnvOff(directory))
    ) {
      throw new Error(
        `${join(directory, dotenv.name)} is a file Bun loads into any \`bun\` started in ${directory}, and that directory has no bunfig.toml that sets \`env = false\`. Add one there with \`env = false\`, or remove the file.`,
      );
    }
    for (const entry of found) {
      if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git") {
        await below(join(directory, entry.name));
      }
    }
  };
  await below(worktree);
}

async function loadRecipe(worktree: string): Promise<CheckedRecipe> {
  const path = join(worktree, "dev-server.recipe.ts");
  if (!existsSync(path)) return DEFAULT_RECIPE;
  const module: unknown = await import(path);
  const exported =
    typeof module === "object" && module !== null && "default" in module
      ? module.default
      : undefined;
  return recipeFrom(exported, path);
}

/** This worktree's record, with an unreadable one said out loud and treated as absent. */
async function bootHere(registry: string, worktree: string): Promise<Boot | null> {
  const here = await recordHere(registry, worktree);
  if (here.kind === "junk") {
    console.error(
      `${here.path} is not a dev-server record (${here.why}) — it is being ignored; delete it, or let \`dev-server sweep\` collect it`,
    );
  }
  return here.kind === "boot" ? here.boot : null;
}

async function isFree(port: number): Promise<boolean> {
  try {
    const server = Bun.listen({ hostname: LOOPBACK, port, socket: { data() {} } });
    server.stop(true);
    return true;
  } catch {
    // Held by something on this box, which is the answer being asked for.
    return false;
  }
}

async function answers(host: string, port: number): Promise<boolean> {
  try {
    // Any response at all is ready — a 404 or a 500 is a server that is up, and
    // a redirect is not followed because where it points is not this question.
    await fetch(`http://${host}:${port}/`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: "manual",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Read before anything is spawned, so a value nobody can parse costs a message
 * rather than a running boot nothing waited for.
 */
function readyTimeout(): number {
  const configured = (process.env[READY_TIMEOUT] ?? "").trim();
  if (configured === "") return READY_TIMEOUT_MS;
  const ms = Number(configured);
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new Error(`${READY_TIMEOUT} is \`${configured}\`, which is not a number of milliseconds`);
  }
  return ms;
}

function origin(port: number): string {
  return `http://${LOOPBACK}:${port}`;
}

/**
 * `HOST=127.0.0.1` is a request a serve command may ignore, and a server on a
 * LAN is somebody else's code running on this machine's ports. So `up` asks the
 * machine rather than trusting the request. `127.0.0.2` always exists — Linux
 * gives `lo` the whole `127.0.0.0/8`, so a server on `0.0.0.0` answers there and
 * one on `127.0.0.1` does not — and the real addresses are asked as well, for
 * the server that binds one of them by name.
 */
async function refuseOffLoopback(port: number): Promise<void> {
  const elsewhere = ["127.0.0.2"];
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) elsewhere.push(address.address);
    }
  }
  for (const address of elsewhere) {
    if (await answers(address, port)) {
      throw new Error(
        `the boot answered on ${address}:${port} as well as on ${LOOPBACK} — its serve command is binding every interface instead of $HOST, and has been stopped`,
      );
    }
  }
}

/**
 * The port this worktree already claimed, or the refusal. A claimed port is
 * never stepped over: moving to the next one would keep `up` working and quietly
 * break the property the whole derivation exists for — that a worktree's URL is
 * the same one tomorrow.
 */
async function keptPort(port: number): Promise<number> {
  if (await isFree(port)) return port;
  throw new Error(
    `port ${port} is claimed by this worktree and something else is listening on it — stop that process (\`lsof -iTCP:${port} -sTCP:LISTEN\`), or run \`dev-server down\` here to give the claim up so the next \`up\` derives another`,
  );
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60
    ? `${minutes}m`
    : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** A record that counts toward the cap: this release's boot, or another release's record. */
type Held = Holding & { readonly entry: Entry & { readonly kind: "boot" | "other release" } };

/**
 * The records of other worktrees that hold something, which is what the cap
 * counts: a boot whose child is alive, whose `up` still is before there is a
 * child, or whose worktree's container exists, and every record of another
 * release, whose holdings this release cannot read. A record that only keeps a
 * port holds nothing.
 */
async function holdings(registry: string, worktree: string, id: string): Promise<Held[]> {
  const held = await Promise.all(
    (await entries(registry)).map(async (entry): Promise<Held | null> => {
      if (entry.kind === "junk") return null;
      if (entry.kind === "other release")
        return { entry, lastUse: entry.lastUse, stoppable: false };
      const { boot } = entry;
      if (boot.worktree === worktree) return null;
      const holds =
        (boot.child !== null && (await alive(boot.child, id))) ||
        (boot.starting !== undefined && (await alive(boot.starting, id))) ||
        (boot.database && (await containerOf(registry, boot.worktree)).kind === "ours");
      return holds ? { entry, lastUse: entry.lastUse, stoppable: true } : null;
    }),
  );
  return held.filter((each) => each !== null);
}

/**
 * Makes room for this worktree's boot under the cap, or refuses. Holds the
 * registry lock, so two `up`s anywhere on the machine count one after the other.
 * A boot is stopped to make room only when the cap is full and its lease has run
 * out, and only under its own worktree's lock with its lease read again there.
 */
async function makeRoom(
  registry: string,
  worktree: string,
  limits: { readonly machine: Machine; readonly from: string },
  id: string,
): Promise<void> {
  const passed = new Map<string, string>();
  for (;;) {
    const others = await holdings(registry, worktree, id);
    const decision = admission(others, Date.now(), limits.machine);
    if (decision.kind === "room") return;
    const idle = decision.expired
      .map((held) => held.entry)
      .find((entry) => entry.kind === "boot" && !passed.has(entry.boot.worktree));
    if (idle?.kind !== "boot") throw new Error(await refusal(others, passed, limits));
    const files = filesOf(registry, idle.boot.worktree);
    let taken: AsyncDisposable;
    try {
      taken = await lock(files.lock, IDLE_LOCK_MS);
    } catch (error) {
      if (!(error instanceof LockHeld)) throw error;
      // A command is running in that worktree right now, so its lease is about
      // to be current again: it is passed over, and the refusal names why.
      passed.set(idle.boot.worktree, error.message);
      continue;
    }
    await using held = taken;
    void held;
    const now = await readEntry(files.record);
    if (now?.kind !== "boot" || !leaseExpired(now.lastUse, Date.now(), limits.machine)) continue;
    const container = now.boot.database ? await ownContainer(registry, now.boot.worktree) : null;
    await retire(files, now.boot, container, id);
    console.error(
      `stopped the boot of ${now.boot.worktree}, idle for ${ago(Date.now() - now.lastUse)}, past its ${limits.machine.leaseMinutes}-minute lease, to make room`,
    );
  }
}

async function refusal(
  others: readonly Held[],
  passed: ReadonlyMap<string, string>,
  limits: { readonly machine: Machine; readonly from: string },
): Promise<string> {
  const lines = await Promise.all(
    others.map(async ({ entry }) => {
      if (entry.kind === "other release") {
        return `  ${entry.path}  written by another release (record format ${entry.format}), idle ${ago(Date.now() - entry.lastUse)}`;
      }
      const { boot } = entry;
      const answering = await answers(LOOPBACK, boot.port);
      const note = passed.get(boot.worktree);
      return `  ${boot.worktree}  up ${ago(Date.now() - Date.parse(boot.startedAt))}, idle ${ago(Date.now() - entry.lastUse)}, ${answering ? "answering" : "not answering"}${note === undefined ? "" : ` (busy: ${note})`}`;
    }),
  );
  return [
    `refused: this user already runs ${others.length} boot${others.length === 1 ? "" : "s"}, and the machine allows ${limits.machine.maxBoots} (${limits.from}), with none idle past its ${limits.machine.leaseMinutes}-minute lease:`,
    ...lines,
    "Run `dev-server sweep` to collect the boots of worktrees that are gone. If `up` is still refused, report that and stop: never stop another worktree's boot yourself.",
  ].join("\n");
}

/**
 * Waits for the first HTTP response and prints the URL. Readiness is this
 * child answering, never merely something answering: the port is asked only
 * while the recorded child is proven to be ours, so an `up` whose own child died
 * reports the failure rather than a sibling's server. The log is read from where
 * it was last read, so a long build is never read twice.
 */
async function awaitReady(
  child: Holder,
  port: number,
  log: { readonly path: string; readonly from: number },
  deadline: number,
  id: string,
): Promise<void> {
  let told = false;
  let read = log.from;
  while (Date.now() < deadline) {
    if (!(await alive(child, id)))
      throw new Error(`the boot exited before it answered on port ${port}`);
    if (await answers(LOOPBACK, port)) {
      await refuseOffLoopback(port);
      console.log(origin(port));
      return;
    }
    if (!told) {
      // From a little before where the last read ended, so a line split across two reads is still found.
      const start = Math.max(log.from, read - WAITING.length);
      const fresh = await logFrom(log.path, start);
      read = start + fresh.length;
      if (fresh.includes(WAITING)) {
        console.error(
          "waiting for the build lock: another boot of this user is running its prepare",
        );
        told = true;
      }
    }
    await Bun.sleep(POLL_MS);
  }
  throw new Error(`the boot did not answer on port ${port} within ${READY_TIMEOUT}`);
}

async function up(here: Identity, registry: string): Promise<void> {
  const budgetMs = readyTimeout();
  await requireNoEnvFile(here.worktree);
  const recipe = await loadRecipe(here.worktree);
  const packageName = await declaredName(here.worktree);
  const limits = await machineLimits();
  const files = filesOf(registry, here.worktree);
  const secrets = new Map<string, string>();
  const secret = (name: string): string => {
    const made = secrets.get(name) ?? randomBytes(32).toString("hex");
    secrets.set(name, made);
    return made;
  };
  const variables = recipe.env({ stateDir: files.state, secret });
  const id = await bootId();
  await ensureRegistry(registry);
  await using held = await lock(files.lock, LOCK_TIMEOUT_MS);
  void held;
  const existing = await bootHere(registry, here.worktree);
  const stale =
    recipe.database !== null || existing?.database === true
      ? await ownContainer(registry, here.worktree)
      : null;
  await retire(files, existing, stale, id);
  // What is left of an earlier boot is its port claim alone: a refusal below
  // keeps it, and the next `up` here comes back to the same port.
  if (existing !== null) {
    const { starting: _gone, ...left } = existing;
    await writeRecord(files, { ...left, database: false, child: null });
  }
  const base = basePort(packageName, here);
  const port =
    existing !== null && inBlock(base, existing.port)
      ? await keptPort(existing.port)
      : await freePort(base, isFree);
  let boot: Boot = {
    format: RECORD_FORMAT,
    worktree: here.worktree,
    branch: here.branch,
    port,
    startedAt: new Date().toISOString(),
    database: recipe.database !== null,
    child: null,
  };
  const from = await admit(registry, here.worktree, limits, id, async () => {
    await writeRecord(files, { ...boot, starting: await thisProcess() });
    return await startLog(files.log, `\n=== dev-server up ${boot.startedAt} on port ${port} ===\n`);
  });
  try {
    await rm(files.state, { recursive: true, force: true });
    await mkdir(files.state, { mode: STATE_MODE });
    const deadline = Date.now() + budgetMs;
    const databaseUrl =
      recipe.database === null
        ? null
        : await startDatabase({
            registry,
            worktree: here.worktree,
            image: recipe.database.image,
            envFile: files.postgres,
            deadline,
          });
    const environment = bootEnvironment({
      caller: process.env,
      origin: origin(port),
      port,
      databaseUrl,
      variables,
    });
    await writePrivate(files.values, valuesText(environment.file));
    const output = await open(files.log, "a");
    const child = Bun.spawn(
      [
        "setsid",
        "sh",
        "-c",
        CHILD,
        "dev-server",
        buildLock(registry),
        recipe.serve,
        ...recipe.prepare,
      ],
      {
        cwd: here.worktree,
        env: environment.child,
        stdin: "pipe",
        stdout: output.fd,
        stderr: output.fd,
      },
    );
    child.unref();
    await output.close();
    const started = await procStat(child.pid);
    if (started === null) throw new Error("the boot exited before it started");
    const holder = { pid: child.pid, bootId: id, startTicks: started.startTicks };
    boot = { ...boot, child: holder };
    await writeRecord(files, boot);
    await child.stdin.write("go\n");
    await child.stdin.end();
    await awaitReady(holder, port, { path: files.log, from }, deadline, id);
  } catch (error) {
    const container = boot.database ? await ownContainer(registry, here.worktree) : null;
    await retire(files, boot, container, id);
    const lines = await logTail(files.log, from, FAILURE_LINES);
    if (lines.trim() !== "") console.error(lines);
    const said = error instanceof Error ? error.message : String(error);
    const where = lines.trim() === "" ? "" : ` — the log lines above are from ${files.log}`;
    throw new Error(`${said}${where}; nothing of this boot is left running`, { cause: error });
  }
}

/**
 * Counts this boot in under the registry lock: makes room or refuses, then
 * runs `claim`, which writes the record with this `up` in it, so the next `up`
 * anywhere on the machine counts this boot before anything of it runs.
 */
async function admit<T>(
  registry: string,
  worktree: string,
  limits: { readonly machine: Machine; readonly from: string },
  id: string,
  claim: () => Promise<T>,
): Promise<T> {
  await using counted = await lock(registryLock(registry), LOCK_TIMEOUT_MS);
  void counted;
  await makeRoom(registry, worktree, limits, id);
  return await claim();
}

/**
 * The worktree's own container where no readable record says whether there is
 * one. Where Docker cannot be reached there is none this command can remove,
 * and it says so rather than failing a `down` that has nothing else to do.
 */
async function strayContainer(registry: string, worktree: string): Promise<Container | null> {
  try {
    return await ownContainer(registry, worktree);
  } catch (error) {
    if (!(error instanceof DockerUnreachable)) throw error;
    console.error(`${error.message} — no container of ${worktree} was looked for`);
    return null;
  }
}

async function down(here: Identity, registry: string): Promise<void> {
  const files = filesOf(registry, here.worktree);
  const nothing = `no boot recorded for ${here.worktree}`;
  // The worktree's lock lives in the registry. Where nothing ever made the
  // registry there is no record, and it is made only for a container to remove.
  if (!existsSync(registry) && (await strayContainer(registry, here.worktree)) === null) {
    console.error(nothing);
    return;
  }
  await ensureRegistry(registry);
  await using held = await lock(files.lock, LOCK_TIMEOUT_MS);
  void held;
  const boot = await bootHere(registry, here.worktree);
  const container =
    boot === null
      ? await strayContainer(registry, here.worktree)
      : boot.database
        ? await ownContainer(registry, here.worktree)
        : null;
  if (boot === null && container === null) {
    console.error(nothing);
    return;
  }
  const wasAlive = await retire(files, boot, container, await bootId());
  if (boot === null) {
    console.error(`removed ${containerName(here.worktree)}, which no readable record named`);
    return;
  }
  console.error(
    wasAlive
      ? `stopped ${here.worktree} on port ${boot.port}`
      : `${here.worktree} on port ${boot.port} was already gone — forgot its record`,
  );
}

const COLUMNS = [
  "worktree",
  "branch",
  "port",
  "pid",
  "process",
  "http",
  "container",
  "idle",
] as const;
type Column = (typeof COLUMNS)[number];
type Row = Readonly<Record<Column, string>>;

/** A container's state as `status` shows it, which never refuses: it only reports. */
async function containerColumn(registry: string, boot: Boot): Promise<string> {
  if (!boot.database) return "none";
  try {
    const found = await containerOf(registry, boot.worktree);
    if (found.kind === "none") return "missing";
    return found.kind === "ours" ? found.container.state : "not ours";
  } catch (error) {
    if (error instanceof DockerUnreachable) return "unreachable";
    throw error;
  }
}

async function row(registry: string, boot: Boot, lastUse: number, id: string): Promise<Row> {
  const [processState, http, container] = await Promise.all([
    boot.child === null ? "none" : alive(boot.child, id).then((is) => (is ? "alive" : "dead")),
    answers(LOOPBACK, boot.port).then((is) => (is ? "answering" : "silent")),
    containerColumn(registry, boot),
  ]);
  return {
    worktree: boot.worktree,
    branch: boot.branch,
    port: String(boot.port),
    pid: boot.child === null ? "-" : String(boot.child.pid),
    process: processState,
    http,
    container,
    idle: ago(Date.now() - lastUse),
  };
}

async function status(registry: string): Promise<void> {
  const found = await entries(registry);
  if (found.length === 0) {
    console.error(`no boot is recorded in ${registry}`);
    return;
  }
  const id = await bootId();
  const rows = await Promise.all(
    found.flatMap((entry) =>
      entry.kind === "boot" ? [row(registry, entry.boot, entry.lastUse, id)] : [],
    ),
  );
  if (rows.length > 0) {
    const table = [[...COLUMNS], ...rows.map((each) => COLUMNS.map((column) => each[column]))];
    const widths = COLUMNS.map((_, at) =>
      Math.max(...table.map((cells) => cells[at]?.length ?? 0)),
    );
    for (const cells of table) {
      console.log(
        cells
          .map((cell, at) => cell.padEnd(widths[at] ?? 0))
          .join("  ")
          .trimEnd(),
      );
    }
  }
  for (const entry of found) {
    if (entry.kind === "other release")
      console.log(`other release  ${entry.path}  record format ${entry.format}`);
    if (entry.kind === "junk") console.log(`junk  ${entry.path}  ${entry.why}`);
  }
}

async function url(here: Identity, registry: string): Promise<void> {
  const boot = await bootHere(registry, here.worktree);
  const child = boot?.child ?? null;
  if (
    boot === null ||
    child === null ||
    !(await alive(child, await bootId())) ||
    !(await answers(LOOPBACK, boot.port))
  ) {
    console.error(`nothing is up for ${here.worktree} — \`dev-server up\` starts it`);
    process.exitCode = 1;
    return;
  }
  console.log(origin(boot.port));
}

async function env(here: Identity, registry: string): Promise<void> {
  const boot = await bootHere(registry, here.worktree);
  const { values } = filesOf(registry, here.worktree);
  if (boot === null || !existsSync(values)) {
    console.error(
      `no boot is recorded for ${here.worktree}, so there are no values — \`dev-server up\` starts one`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(values);
}

async function logs(here: Identity, registry: string, flags: ReadonlySet<string>): Promise<void> {
  const { log } = filesOf(registry, here.worktree);
  if (!existsSync(log)) {
    console.error(`nothing has been booted for ${here.worktree}, so there is no log yet`);
    process.exitCode = 1;
    return;
  }
  const follow = flags.has("-f") || flags.has("--follow") ? ["-f"] : [];
  const proc = Bun.spawn(["tail", "-n", String(TAIL_LINES), ...follow, log], {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  await proc.exited;
}

/**
 * Stops and forgets every boot whose worktree path is gone, in any repository,
 * then removes every container labelled with this registry that no record
 * claims. The rule is "the path is not there", which a worktree on an unmounted
 * volume also satisfies: `sweep` would stop its boot too. Each removal happens
 * under that worktree's lock with the record read again there, so a boot
 * mid-`up` is never swept from under it, and a worktree whose lock is held is
 * mid-command, so it is skipped and named rather than waited on. Another
 * release's record, and its container, are never touched.
 */
async function sweep(registry: string): Promise<void> {
  const sweeping: Sweeping = { registry, id: await bootId(), busy: [], unchecked: [] };
  const collected = (await sweepRecords(sweeping)) + (await sweepContainers(sweeping));
  for (const worktree of sweeping.busy) {
    console.error(`skipped ${worktree}: a command is running there now, so it was left alone`);
  }
  const [why] = sweeping.unchecked;
  if (why !== undefined) console.error(`${why} — containers were not checked`);
  if (collected === 0 && sweeping.busy.length === 0)
    console.error("every boot belongs to a worktree that is still here");
}

/** One `sweep`, and the two things it skips rather than fails on: a busy worktree, and Docker out of reach. */
interface Sweeping {
  readonly registry: string;
  readonly id: string;
  readonly busy: string[];
  readonly unchecked: string[];
}

/** A worktree's lock, or nothing where a command holds it now, which is named in the report. */
async function idleLock(sweeping: Sweeping, worktree: string): Promise<AsyncDisposable | null> {
  try {
    return await lock(filesOf(sweeping.registry, worktree).lock, 0);
  } catch (error) {
    if (!(error instanceof LockHeld)) throw error;
    sweeping.busy.push(worktree);
    return null;
  }
}

/** Collects junk and the boots of gone worktrees; answers how many. */
async function sweepRecords(sweeping: Sweeping): Promise<number> {
  const { registry, id } = sweeping;
  let collected = 0;
  for (const entry of await entries(registry)) {
    if (entry.kind === "junk") {
      await rm(entry.path, { force: true });
      console.error(`removed ${entry.path} — it is not a dev-server record`);
      collected += 1;
      continue;
    }
    if (entry.kind === "other release" || existsSync(entry.boot.worktree)) continue;
    const files = filesOf(registry, entry.boot.worktree);
    await using held = await idleLock(sweeping, entry.boot.worktree);
    const now = held === null ? null : await readEntry(files.record);
    if (now?.kind !== "boot") continue;
    let container: Container | null = null;
    try {
      container = now.boot.database ? await ownContainer(registry, now.boot.worktree) : null;
    } catch (error) {
      if (!(error instanceof DockerUnreachable)) throw error;
      sweeping.unchecked.push(error.message);
    }
    await retire(files, now.boot, container, id);
    // The log goes too, and only here: `down` keeps it because someone is about
    // to read why the boot stopped, while a worktree that is gone has nobody
    // left who can ask for it.
    await rm(files.log, { force: true });
    console.error(`stopped ${now.boot.worktree} on port ${now.boot.port} — the worktree is gone`);
    collected += 1;
  }
  return collected;
}

/**
 * Removes the containers of this registry that no record claims: none at the
 * worktree's record, or a record of this release that names no database.
 * Answers how many.
 */
async function sweepContainers(sweeping: Sweeping): Promise<number> {
  const { registry } = sweeping;
  let labelled: string[];
  try {
    labelled = await labelledWorktrees(registry);
  } catch (error) {
    if (!(error instanceof DockerUnreachable)) throw error;
    sweeping.unchecked.push(error.message);
    return 0;
  }
  if (labelled.length > 0) await ensureRegistry(registry);
  let collected = 0;
  for (const worktree of labelled) {
    await using held = await idleLock(sweeping, worktree);
    const claimed = held === null ? null : await readEntry(filesOf(registry, worktree).record);
    const kept =
      held === null ||
      claimed?.kind === "other release" ||
      (claimed?.kind === "boot" && claimed.boot.database);
    const container = kept ? null : await ownContainer(registry, worktree);
    if (container === null) continue;
    await removeContainer(container);
    console.error(`removed ${containerName(worktree)} — no record claims it for ${worktree}`);
    collected += 1;
  }
  return collected;
}

/** A command about one worktree, which needs a checkout and renews that worktree's lease. */
interface WorktreeCommand {
  readonly summary: string;
  /** What this command takes besides its name. Anything else is a typo, and says so. */
  readonly flags: readonly string[];
  readonly scope: "worktree";
  run(here: Identity, registry: string, flags: ReadonlySet<string>): Promise<void>;
}

/** A command about every boot of the user, which runs from any directory. */
interface UserCommand {
  readonly summary: string;
  readonly flags: readonly string[];
  readonly scope: "user";
  run(registry: string): Promise<void>;
}

const COMMANDS = new Map<string, WorktreeCommand | UserCommand>([
  [
    "up",
    {
      summary: "boot this worktree afresh, and print its URL",
      flags: [],
      scope: "worktree",
      run: up,
    },
  ],
  ["down", { summary: "stop it and remove its database", flags: [], scope: "worktree", run: down }],
  [
    "status",
    { summary: "every boot this user has, and its state", flags: [], scope: "user", run: status },
  ],
  [
    "url",
    {
      summary: "this worktree's URL, or exit 1 if nothing is up",
      flags: [],
      scope: "worktree",
      run: url,
    },
  ],
  [
    "env",
    {
      summary: "the path of the file holding this boot's variables",
      flags: [],
      scope: "worktree",
      run: env,
    },
  ],
  [
    "logs",
    {
      summary: "the tail of this worktree's log",
      flags: ["-f", "--follow"],
      scope: "worktree",
      run: logs,
    },
  ],
  [
    "sweep",
    { summary: "stop the boots of worktrees that are gone", flags: [], scope: "user", run: sweep },
  ],
]);

function usage(): string {
  const names = [...COMMANDS.keys()];
  const width = Math.max(...names.map((name) => name.length));
  const lines = [...COMMANDS].map(
    ([name, command]) =>
      `  ${name.padEnd(width)}  ${command.summary}${command.flags.length === 0 ? "" : ` (${command.flags.join(", ")})`}`,
  );
  return [`dev-server <${names.join("|")}>`, "", ...lines].join("\n");
}

/**
 * The command word and its arguments are settled before anything is read off the
 * machine, so `dev-server restart` outside a repository prints the usage rather
 * than git's complaint, and leaves no directory behind. A command about one
 * worktree renews that worktree's lease before it does anything else; `status`
 * and `sweep` are about every boot of the user and need no checkout.
 */
async function main(argv: readonly string[]): Promise<void> {
  const [name = "", ...rest] = argv;
  const command = COMMANDS.get(name);
  if (command === undefined) {
    throw new Error(name === "" ? usage() : `no such command \`${name}\`\n\n${usage()}`);
  }
  const unknown = rest.filter((argument) => !command.flags.includes(argument));
  if (unknown.length > 0) {
    throw new Error(`\`${name}\` does not take \`${unknown.join(" ")}\`\n\n${usage()}`);
  }
  const registry = registryDir(process.env);
  if (command.scope === "user") {
    await command.run(registry);
    return;
  }
  const here = await checkout(process.cwd());
  await renew(registry, here.worktree);
  await command.run(here, registry, new Set(rest));
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
