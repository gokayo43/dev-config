/**
 * A real git repository, real linked worktrees, real detached processes and
 * real containers for the dev-server suites. Nothing here is stubbed: the
 * subject IS process and container lifecycle, so a fake spawn would grade
 * nothing that can go wrong.
 *
 * That is also why these suites spend real time rather than driving a clock.
 * They spend as little as they can: every case sets `DEV_SERVER_READY_TIMEOUT_MS`,
 * which is the one wait long enough to matter, and the cases about a server that
 * never answers set it to two seconds.
 *
 * A fixture's ports come from its package name, so the name is what keeps two
 * runs of a suite on one machine apart: `claimBlocks` below. Its registry is a
 * directory of its own, named to the CLI by `XDG_STATE_HOME`, and its machine
 * file is one of its own, named by `DEV_SERVER_MACHINE_FILE`, so no case counts
 * or stops a real boot, and every container a case starts carries that
 * registry's label, which is how disposal finds and removes it.
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  basePort,
  type Boot,
  PORT_CEILING,
  PORT_FLOOR,
  PORTS_PER_WORKTREE,
  recordFrom,
  REGISTRY_LABEL,
} from "../dev-server-derive.ts";
import { type Files, filesOf } from "../dev-server-registry.ts";
import { bootId, procStat } from "../file-lock.ts";
import { heard } from "./proc-reading.ts";

/** The CLI under test, reached the way a consuming repo reaches it. */
const CLI = join(dirname(import.meta.dir), "dev-server.ts");

/** The parent that adopts what a command leaves behind and reaps none of it. */
const UNREAPING = join(import.meta.dir, "unreaping-parent.ts");

/** Every branch a fixture runs `up` on. A fixture claims all of their blocks before any case starts a server. */
export const BRANCHES = ["main", "feature", "feat/x", "feat-x"] as const;

export type Branch = (typeof BRANCHES)[number];

/** How many names `claimBlocks` tries before it says the machine has no room. */
const CANDIDATES = 100_000;

export interface Claim extends Disposable {
  /** The package name every block was derived from. */
  readonly name: string;
  /** The base port of each branch's block, in `BRANCHES` order. */
  readonly bases: readonly number[];
}

/**
 * A package name whose port blocks, one per branch in `BRANCHES`, belong to the
 * caller until it disposes of the claim or dies.
 *
 * The claim is a loopback listener on each block's last port, which `up` reaches
 * only when the nine before it are held. The kernel grants a port to one socket
 * on the whole machine and frees it when its process dies, so a second run of
 * this suite, whatever its checkout or temp directory, fails the bind and takes
 * the next name, while one run keeps its names for as long as it holds them. A
 * name that puts two branches in one block fails the same way, on its own second
 * bind of that block's last port, so every block of a claim is its own.
 */
export function claimBlocks(stem: string): Claim {
  for (let candidate = 0; candidate < CANDIDATES; candidate++) {
    const name = `${stem}-${candidate}`;
    const bases = BRANCHES.map((branch) =>
      basePort(name, { worktree: "", branch, detached: false }),
    );
    const held = hold(bases.map((base) => base + PORTS_PER_WORKTREE - 1));
    if (held === null) continue;
    return { name, bases, [Symbol.dispose]: () => held.dispose() };
  }
  throw new Error(
    `no name among ${CANDIDATES} for ${stem} puts every block of ${BRANCHES.join(", ")} free between ${PORT_FLOOR} and ${PORT_CEILING}`,
  );
}

/**
 * The claim on `name`, taken the first turn of the event loop it comes free, as
 * a second run of this suite would take it. Every name the search finds before
 * it is held meanwhile, so the search cannot settle on one of those instead.
 */
export async function reclaim(name: string): Promise<Claim> {
  const stem = name.slice(0, name.lastIndexOf("-"));
  const rank = (candidate: string): number => Number(candidate.slice(stem.length + 1));
  using passed = new DisposableStack();
  for (let turn = 0; turn < CANDIDATES; turn++) {
    const claim = claimBlocks(stem);
    if (claim.name === name) return claim;
    if (rank(claim.name) < rank(name)) passed.use(claim);
    else claim[Symbol.dispose]();
    await new Promise((next) => setImmediate(next));
  }
  throw new Error(`${name} did not come free within ${CANDIDATES} turns of the event loop`);
}

/** Every port bound on loopback, or none of them. */
function hold(ports: readonly number[]): DisposableStack | null {
  using held = new DisposableStack();
  for (const port of ports) {
    try {
      const listener = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
      held.defer(() => listener.stop(true));
    } catch {
      // Claimed by another run, or by anything else on this machine: either way
      // not this name's to use.
      return null;
    }
  }
  return held.move();
}

/**
 * A `dev` script that binds what it was told to bind, and echoes every name the
 * CLI promises to hand it — so dropping one from the spawn fails a case rather
 * than nothing.
 */
export const SERVES = `const port = Number(process.env["PORT"]);
const hostname = process.env["HOST"];
console.log("fixture PORT=" + process.env["PORT"]);
console.log("fixture DEV_PORT=" + process.env["DEV_PORT"]);
console.log("fixture HOST=" + process.env["HOST"]);
console.log("fixture SITE_URL=" + process.env["SITE_URL"]);
console.log("fixture serving on " + hostname + ":" + port);
Bun.serve({ port, hostname, fetch: () => new Response("ok") });
`;

/** A `dev` script that ignores `$HOST` and binds every interface, which is what `up` must catch. */
export const SERVES_EVERYWHERE = `const port = Number(process.env["PORT"]);
console.log("fixture binding 0.0.0.0:" + port);
Bun.serve({ port, hostname: "0.0.0.0", fetch: () => new Response("ok") });
`;

/** A `dev` script that fails on its first line, which is what a broken config looks like. */
export const EXITS_AT_ONCE = `console.error("boom: the dev script could not start");
process.exit(3);
`;

/**
 * A `dev` script that serves and asks SIGTERM to be ignored. `bun run dev`
 * above it passes SIGTERM on and waits for it, so the whole server outlives
 * the signal.
 */
export const IGNORES_SIGTERM = `${SERVES}process.on("SIGTERM", () => console.log("fixture ignored SIGTERM"));
`;

/** A `dev` script that serves until `/unbind` is asked for, then runs on binding nothing, as a watcher does. */
export const LETS_GO_OF_ITS_PORT = `const server = Bun.serve({
  port: Number(process.env["PORT"]),
  hostname: process.env["HOST"],
  fetch: (request) => {
    if (new URL(request.url).pathname !== "/unbind") return new Response("ok");
    setTimeout(() => server.stop(true), 0);
    return new Response("unbinding");
  },
});
setInterval(() => {}, 60_000);
`;

/** A `dev` script that starts, says so, and never listens. */
export const NEVER_BINDS = `console.log("started, binding nothing");
await Bun.sleep(60000);
`;

export interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Postgres 16 on Alpine, pinned by digest: the image every database case boots. */
export const POSTGRES =
  "postgres:16-alpine@sha256:20edbde7749f822887a1a022ad526fde0a47d6b2be9a8364433605cf65099416";

/** The command a case reaches Docker with, chosen the way the CLI chooses its own. */
const DOCKER: readonly string[] =
  Bun.spawnSync(["docker", "version", "--format", "{{.Server.Version}}"], {
    stdout: "ignore",
    stderr: "ignore",
  }).exitCode === 0
    ? ["docker"]
    : ["sudo", "-n", "docker"];

/** `docker <args>`, refusing a failure, with its trimmed stdout. */
export async function docker(...args: readonly string[]): Promise<string> {
  const proc = Bun.spawn([...DOCKER, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`docker ${args.join(" ")}: ${stderr.trim()}`);
  return stdout.trim();
}

/** One registry and its machine file: the user's whole world, as the CLI sees it. */
export interface Registry extends AsyncDisposable {
  /** What `XDG_STATE_HOME` is set to. */
  readonly home: string;
  /** The registry itself, `<home>/dev-server`. */
  readonly dir: string;
  readonly machineFile: string;
  /** Writes the machine file, or removes it so the CLI's defaults apply. */
  machine(
    limits: { readonly maxBoots: number; readonly leaseMinutes: number } | null,
  ): Promise<void>;
  /** The ids of every container carrying this registry's label, stopped or not. */
  containers(): Promise<string[]>;
}

/**
 * A registry of a case's own. Its machine file allows eight boots, so a case is
 * capped only where it says so. Disposal removes every container labelled with
 * it and nothing else, then the directory.
 */
export async function testRegistry(): Promise<Registry> {
  const home = join(tmpdir(), `dev-server-registry-${process.pid}-${crypto.randomUUID()}`);
  const dir = join(home, "dev-server");
  const machineFile = join(home, "machine.json");
  await mkdir(home, { recursive: true });
  const registry: Registry = {
    home,
    dir,
    machineFile,
    async machine(limits): Promise<void> {
      if (limits === null) await rm(machineFile, { force: true });
      else await Bun.write(machineFile, JSON.stringify(limits));
    },
    async containers(): Promise<string[]> {
      const listed = await docker(
        "ps",
        "--all",
        "--quiet",
        "--no-trunc",
        "--filter",
        `label=${REGISTRY_LABEL}=${dir}`,
      );
      return listed === "" ? [] : listed.split("\n");
    },
    async [Symbol.asyncDispose](): Promise<void> {
      const left = await registry.containers();
      if (left.length > 0) await docker("rm", "--force", "--volumes", ...left);
      await rm(home, { recursive: true, force: true });
    },
  };
  await registry.machine({ maxBoots: 8, leaseMinutes: 60 });
  return registry;
}

/** What a fixture repository holds besides its package manifest, and how its CLI is run. */
export interface Shape {
  /** `dev.ts`, which the repo's `dev` script runs: the default recipe's server. */
  readonly dev?: string;
  /** `dev-server.recipe.ts`, where the case is about a recipe. */
  readonly recipe?: string;
  /** Any other file, by its path in the repository. */
  readonly files?: Readonly<Record<string, string>>;
  /** `bunfig.toml`; `env = false` unless the case is about its absence. */
  readonly bunfig?: string | null;
  /** The CLI's readiness timeout. */
  readonly ready?: number;
  /** A registry several repositories share, where the case is about that; otherwise one of its own. */
  readonly registry?: Registry;
}

export interface Scratch extends AsyncDisposable {
  /** The package name its claim gave it. */
  readonly name: string;
  /** The primary checkout. */
  readonly root: string;
  /** The registry its CLI runs against. */
  readonly registry: Registry;
  /** The environment every invocation of its CLI is given. */
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** A linked worktree on a branch of its own, ready to run the CLI. */
  worktree(branch: Exclude<Branch, "main">): Promise<string>;
  /** `bun run dev-server <args>` in a worktree, exactly as a person would type it. */
  devServer(cwd: string, ...args: readonly string[]): Promise<Run>;
  /** The same, with these variables added to what the caller's shell holds. */
  devServerWith(
    extra: Readonly<Record<string, string>>,
    cwd: string,
    ...args: readonly string[]
  ): Promise<Run>;
  /** Two of them at once, started as close together as this can arrange. */
  devServerRace(cwd: string, ...args: readonly string[]): Promise<[Run, Run]>;
  /**
   * The same, run under a parent that adopts the server it leaves running and
   * reaps nothing it adopted until disposed of: a server that dies meanwhile
   * stays a zombie, dead and still listed in `/proc`.
   */
  devServerUnreaped(cwd: string, ...args: readonly string[]): Promise<Run & AsyncDisposable>;
  /** `up` run in its own process group, which is killed outright the moment `when` holds. */
  devServerKilledWhen(cwd: string, when: () => Promise<boolean>): Promise<void>;
  /** The checkout a branch's worktree is. */
  path(branch: Branch): string;
  /** Where a branch's record, log, lock and values live, as the CLI's own store names them. */
  paths(branch: Branch): Files;
  /** The record for a branch. Refuses to invent one: an absent record is a failing case, not a zero. */
  record(branch: Branch): Promise<Boot>;
  /** The record for a branch, or null — for the cases whose whole claim is that there is none. */
  recordOrNull(branch: Branch): Promise<Boot | null>;
  /** The pid of the child a branch's record names, refusing a record that names none. */
  pid(branch: Branch): Promise<number>;
  /** Moves a branch's lease back, as if no command had run in its worktree for `minutes`. */
  idle(branch: Branch, minutes: number): Promise<void>;
  /** Puts exactly these bytes where a branch's record goes, for the cases about a record nothing wrote. */
  putRecord(branch: Branch, contents: string): Promise<void>;
  /** The same, for the lock one `up` holds against another. */
  putLock(branch: Branch, contents: string): Promise<void>;
}

/**
 * A record, refusing anything that is not one. The shipped decoder does the
 * narrowing rather than a copy of it: what it accepts is itself under test — a
 * case plants a record with pid 0, pid 1 and an impossible port and requires
 * each to be reported as junk — and every field the writer puts in is asserted
 * by value in the record-shape case, so neither half is graded by itself.
 */
function read(value: unknown): Boot {
  const found = recordFrom(value);
  if (found.kind !== "boot") throw new Error(`not a dev-server record: ${JSON.stringify(value)}`);
  return found.boot;
}

async function git(cwd: string, args: readonly string[]): Promise<void> {
  const proc = Bun.spawn(["git", "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if ((await proc.exited) !== 0) {
    throw new Error(`git ${args.join(" ")}: ${await new Response(proc.stderr).text()}`);
  }
}

/**
 * The bin shim bun writes when a package declaring `bin` is installed, written by
 * hand because installing this package into a fixture would resolve its whole
 * dependency tree. What it proves is the invocation — `bun run dev-server` finds
 * a binary of that name in the worktree it is run from; `dev-server.test.ts`
 * holds the manifest that earns the name separately.
 */
async function shim(worktree: string): Promise<void> {
  const path = join(worktree, "node_modules", ".bin", "dev-server");
  await Bun.write(path, `#!/bin/sh\nexec ${process.execPath} ${CLI} "$@"\n`);
  await chmod(path, 0o755);
}

/**
 * A pid this fixture may signal. `0` is the caller's own process group and `1`
 * is everything it may signal at all, so a case reading a pid out of a record
 * that is not there would otherwise SIGKILL the test runner — which is what the
 * `?? 0` these guards replaced actually did.
 */
function signalable(pid: unknown): pid is number {
  return typeof pid === "number" && Number.isInteger(pid) && pid > 1;
}

function real(pid: number): number {
  if (signalable(pid)) return pid;
  throw new Error(
    `${String(pid)} is not a pid this fixture will signal — 0 is my own group and 1 is everything`,
  );
}

function slay(pid: number): void {
  // Checked outside the catch, or the guard is swallowed by the same `catch`
  // that tolerates a process being gone — which is the guard not existing.
  const target = real(pid);
  try {
    process.kill(-target, "SIGKILL");
  } catch {
    // Already gone, which is what every well-behaved case leaves behind.
  }
}

export async function scratchRepo(shape: Shape): Promise<Scratch> {
  const claim = claimBlocks("dev-server-fixture");
  const { name } = claim;
  const home = join(tmpdir(), name);
  // Whatever a killed run left at this exact path, rather than a sweep of the
  // directory: a sweep is how two runs sharing a machine delete each other's
  // work. The claim makes the path this run's alone.
  await rm(home, { recursive: true, force: true });
  const root = join(home, "repo");
  await mkdir(root, { recursive: true });
  await Bun.write(
    join(root, "package.json"),
    `${JSON.stringify({ name, version: "1.0.0", scripts: { dev: "bun dev.ts" } }, null, 2)}\n`,
  );
  await Bun.write(join(root, "dev.ts"), shape.dev ?? SERVES);
  if (shape.recipe !== undefined) await Bun.write(join(root, "dev-server.recipe.ts"), shape.recipe);
  if (shape.bunfig !== null)
    await Bun.write(join(root, "bunfig.toml"), shape.bunfig ?? "env = false\n");
  for (const [file, text] of Object.entries(shape.files ?? {})) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await Bun.write(join(root, file), text);
  }
  await Bun.write(join(root, ".gitignore"), "node_modules/\n");
  await shim(root);
  await git(root, ["init", "--quiet", "--initial-branch=main"]);
  await git(root, ["add", "--all"]);
  await git(root, ["commit", "--quiet", "--message", "fixture"]);

  const owned = shape.registry === undefined;
  const registry = shape.registry ?? (await testRegistry());
  const seen = new Set<number>();
  const worktrees = new Map<Branch, string>([["main", root]]);

  function path(branch: Branch): string {
    const found = worktrees.get(branch);
    if (found === undefined) throw new Error(`this fixture has no worktree on ${branch}`);
    return found;
  }

  function paths(branch: Branch): Files {
    return filesOf(registry.dir, path(branch));
  }

  async function remember(): Promise<void> {
    if (!existsSync(registry.dir)) return;
    for (const entry of await readdir(registry.dir)) {
      if (!entry.endsWith(".json")) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(join(registry.dir, entry), "utf8"));
      } catch {
        // A case that planted an unreadable record on purpose, or one removed
        // while it was read; there is no pid in it to remember either way.
        continue;
      }
      // The same rule the guards below apply, and not a looser one: a case that
      // plants an impossible pid on purpose would otherwise have it handed
      // straight back to `kill` by this suite's own disposal.
      if (typeof parsed === "object" && parsed !== null && "child" in parsed) {
        const { child } = parsed;
        if (
          typeof child === "object" &&
          child !== null &&
          "pid" in child &&
          signalable(child.pid)
        ) {
          seen.add(child.pid);
        }
      }
    }
  }

  const environment = {
    ...process.env,
    DEV_SERVER_READY_TIMEOUT_MS: String(shape.ready ?? 20_000),
    XDG_STATE_HOME: registry.home,
    DEV_SERVER_MACHINE_FILE: registry.machineFile,
  };

  async function invoke(
    cwd: string,
    args: readonly string[],
    extra: Readonly<Record<string, string>> = {},
  ): Promise<Run> {
    const proc = Bun.spawn([process.execPath, "run", "dev-server", ...args], {
      cwd,
      env: { ...environment, ...extra },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  }

  async function record(branch: Branch): Promise<Boot> {
    const { record: file } = paths(branch);
    if (!existsSync(file)) throw new Error(`no record at ${file}`);
    return read(JSON.parse(await readFile(file, "utf8")));
  }

  return {
    name,
    root,
    registry,
    environment,
    path,
    paths,
    record,
    async worktree(branch: Exclude<Branch, "main">): Promise<string> {
      // Numbered, because the point of several of these cases is two branches
      // whose readable form is the same one.
      const at = join(home, `wt-${worktrees.size}-${branch.replaceAll(/[^A-Za-z0-9]+/g, "-")}`);
      await git(root, ["worktree", "add", "--quiet", "-b", branch, at]);
      await shim(at);
      worktrees.set(branch, at);
      return at;
    },
    async devServer(cwd: string, ...args: readonly string[]): Promise<Run> {
      const run = await invoke(cwd, args);
      await remember();
      return run;
    },
    async devServerWith(
      extra: Readonly<Record<string, string>>,
      cwd: string,
      ...args: readonly string[]
    ): Promise<Run> {
      const run = await invoke(cwd, args, extra);
      await remember();
      return run;
    },
    async devServerRace(cwd: string, ...args: readonly string[]): Promise<[Run, Run]> {
      const both = await Promise.all([invoke(cwd, args), invoke(cwd, args)]);
      await remember();
      return both;
    },
    async devServerUnreaped(
      cwd: string,
      ...args: readonly string[]
    ): Promise<Run & AsyncDisposable> {
      const parent = Bun.spawn(
        [process.execPath, UNREAPING, process.execPath, "run", "dev-server", ...args],
        { cwd, env: environment, stdin: "pipe", stdout: "pipe", stderr: "inherit" },
      );
      const [said = ""] = await heard(parent.stdout, 1);
      await remember();
      const run: unknown = JSON.parse(said);
      if (!isRun(run)) throw new Error(`the unreaping parent said ${said}`);
      return {
        ...run,
        async [Symbol.asyncDispose](): Promise<void> {
          await parent.stdin.end();
          await parent.exited;
        },
      };
    },
    async devServerKilledWhen(cwd: string, when: () => Promise<boolean>): Promise<void> {
      // `setsid` makes the command the leader of a group of its own, so one
      // signal reaches `bun run` and the CLI under it, and nothing the CLI put
      // in a session of its own.
      const proc = Bun.spawn(["setsid", process.execPath, "run", "dev-server", "up"], {
        cwd,
        env: environment,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      try {
        await settled(async () => ((await when()) ? true : null));
      } finally {
        process.kill(-real(proc.pid), "SIGKILL");
        await proc.exited;
        await remember();
      }
    },
    async recordOrNull(branch: Branch): Promise<Boot | null> {
      const { record: file } = paths(branch);
      return existsSync(file) ? read(JSON.parse(await readFile(file, "utf8"))) : null;
    },
    async pid(branch: Branch): Promise<number> {
      const { child } = await record(branch);
      if (child === null) throw new Error(`the record of ${branch} names no child`);
      return child.pid;
    },
    async idle(branch: Branch, minutes: number): Promise<void> {
      const then = new Date(Date.now() - minutes * 60_000);
      await utimes(paths(branch).record, then, then);
    },
    async putRecord(branch: Branch, contents: string): Promise<void> {
      await mkdir(registry.dir, { recursive: true });
      await Bun.write(paths(branch).record, contents);
    },
    async putLock(branch: Branch, contents: string): Promise<void> {
      await mkdir(registry.dir, { recursive: true });
      await Bun.write(paths(branch).lock, contents);
    },
    async [Symbol.asyncDispose](): Promise<void> {
      await remember();
      for (const pid of seen) slay(pid);
      // The name goes back last. The next run to claim it reuses its ports and
      // its directory, so nothing of this fixture may still hold either.
      for (const pid of seen) {
        if (!(await settles(() => !exists(-real(pid))))) {
          throw new Error(`process group ${pid} outlived SIGKILL, so its blocks stay claimed`);
        }
      }
      if (owned) await registry[Symbol.asyncDispose]();
      await rm(home, { recursive: true, force: true });
      claim[Symbol.dispose]();
    },
  };
}

/** A listener this suite owns on a port the CLI is about to claim, which is what "foreign" means here. */
export function occupy(port: number): Disposable {
  const server = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
  return {
    [Symbol.dispose](): void {
      server.stop(true);
    },
  };
}

/** A process group of this suite's own, for the cases about signalling one that is not the CLI's. */
export async function bystander(): Promise<{ readonly pid: number } & Disposable> {
  const proc = Bun.spawn(["setsid", "sleep", "60"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  proc.unref();
  // `setsid` execs in place, but not before it has run: a case that signalled
  // `-pid` in that gap reached nothing, the process lived on, and the case
  // failed on whichever assertion came next.
  const led = await settles(async () => (await procStat(proc.pid))?.group === proc.pid);
  if (!led) throw new Error(`${proc.pid} never became the leader of its own process group`);
  return {
    pid: proc.pid,
    [Symbol.dispose](): void {
      slay(proc.pid);
    },
  };
}

/**
 * What a file has to say about a process for this tool to act on it: which boot,
 * and which tick within it. Read through the CLI's own reader, because a case
 * that planted a different spelling would be grading its own arithmetic.
 */
export async function holderOf(
  pid: number,
): Promise<{ pid: number; bootId: string; startTicks: number }> {
  const stat = await procStat(real(pid));
  if (stat === null) throw new Error(`process ${pid} is not there to hold anything`);
  return { pid, bootId: await bootId(), startTicks: stat.startTicks };
}

/** Waits for something to exist, and hands it over — for the cases that need it while the command still runs. */
export async function settled<T>(appears: () => Promise<T | null>): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = await appears();
    if (found !== null) return found;
    await Bun.sleep(25);
  }
  throw new Error("nothing appeared");
}

/** Whether something is STILL not so after a while, which is the shape of "nothing has happened". */
export async function stays(
  unchanged: () => boolean | Promise<boolean>,
  ms = 1500,
): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 50) {
    if (!(await unchanged())) return false;
    await Bun.sleep(50);
  }
  return await unchanged();
}

function isRun(value: unknown): value is Run {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "number" &&
    "stdout" in value &&
    typeof value.stdout === "string" &&
    "stderr" in value &&
    typeof value.stderr === "string"
  );
}

/**
 * Whether a process is there and still runs — the question `status` answers in
 * its own column. A process that has exited is not running, whether or not
 * whatever adopted it has reaped it yet.
 */
export async function running(pid: number): Promise<boolean> {
  return (await procStat(real(pid)))?.alive === true;
}

/** Whether a process has exited and is still listed, because nobody has reaped it. */
export async function unreaped(pid: number): Promise<boolean> {
  return (await procStat(real(pid)))?.alive === false;
}

/** Whether a signal reaches anything at a pid, or at a whole process group as `-pid`. */
function exists(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

/** Kills a server without telling the CLI, which is what a `pkill` or a reboot does to one. */
export function killBehindItsBack(pid: number): void {
  slay(pid);
}

/** Kills a group's leader and nothing else in its group, as an OOM kill or a crash of `bun run` does. */
export function killLeaderAlone(pid: number): void {
  process.kill(real(pid), "SIGKILL");
}

/** Waits for a condition the operating system reaches on its own time — a process dying, a port closing. */
export async function settles(reached: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await reached()) return true;
    await Bun.sleep(50);
  }
  return await reached();
}

/** Whether anything answers on a port, which is the only definition of "up" this suite uses. */
export async function answers(port: number, host = "127.0.0.1"): Promise<boolean> {
  try {
    await fetch(`http://${host}:${port}/`, {
      signal: AbortSignal.timeout(2000),
      redirect: "manual",
    });
    return true;
  } catch {
    return false;
  }
}
