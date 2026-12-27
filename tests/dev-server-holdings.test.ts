/**
 * What a boot holds beyond its process, and what bounds how many there are: its
 * Postgres container, the user's registry every repository shares, the cap and
 * the lease, the build lock, and what `up` leaves after a crash at each step.
 * Every case runs the real binary, and every container it starts carries its
 * own registry's label, which is how disposal removes it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { containerName, DATABASE_DATA } from "../dev-server-derive.ts";
import { filesOf } from "../dev-server-registry.ts";
import {
  answers,
  bystander,
  docker,
  holderOf,
  killBehindItsBack,
  POSTGRES,
  type Registry,
  type Run,
  running,
  type Scratch,
  scratchRepo,
  settles,
  testRegistry,
} from "./dev-server-fixture.ts";
import { standIn } from "./docker-stand-in.ts";
import { runningIn } from "./proc-reading.ts";

/** A server that binds what it is told and answers. */
const SERVES = `Bun.serve({ port: Number(process.env["PORT"]), hostname: process.env["HOST"], fetch: () => new Response("ok") });
`;

/** A recipe with a database, whose prepare runs `prepare.sh` when one is given. */
function withDatabase(prepare?: string) {
  return {
    "serve.ts": SERVES,
    ...(prepare === undefined ? {} : { "prepare.sh": prepare }),
    "dev-server.recipe.ts": `export default {
  ${prepare === undefined ? "" : 'prepare: ["sh prepare.sh"],'}
  serve: "bun serve.ts",
  database: { image: ${JSON.stringify(POSTGRES)} },
};
`,
  };
}

/** A recipe with no database. */
const WITHOUT_DATABASE = {
  "serve.ts": SERVES,
  "dev-server.recipe.ts": 'export default { serve: "bun serve.ts" };\n',
};

/** One field of a container, as a `docker inspect` format template prints it. */
async function inspect(id: string, template: string): Promise<string> {
  return await docker("inspect", "--format", template, id);
}

/**
 * A container a case makes itself under the name a worktree's container has,
 * created and never started: it publishes nothing and runs nothing, and its
 * registry label is a test registry's, whose disposal removes it.
 */
async function impostor(
  worktree: string,
  labels: { readonly registry: string; readonly worktree: string },
): Promise<string> {
  return await docker(
    "create",
    "--name",
    containerName(worktree),
    "--label",
    `dev-server.registry=${labels.registry}`,
    "--label",
    `dev-server.worktree=${labels.worktree}`,
    "--memory",
    "64m",
    POSTGRES,
  );
}

/**
 * Has a boot without a database hold a container as one with a database does: a
 * stand-in under its worktree's name, and a record that says it has one. For the
 * cases about which container is removed, which never ask what runs in it.
 */
async function withStandIn(repo: Scratch, branch: Parameters<Scratch["path"]>[0]): Promise<string> {
  const boot = await repo.record(branch);
  await repo.putRecord(branch, JSON.stringify({ ...boot, database: true }));
  return await impostor(boot.worktree, { registry: repo.registry.dir, worktree: boot.worktree });
}

describe("the database container", () => {
  test("carries both labels and the worktree's name, binds loopback only, and is capped", async () => {
    // Invariant 2. The wrong implementations each drop one of these: a
    // container without the registry label is one `sweep` never finds, one on
    // `0.0.0.0` is a database reachable from the internet (Docker's NAT
    // bypasses ufw), and one without a cap can take the memory the live sites
    // run in.
    await using scratch = await scratchRepo({ files: withDatabase() });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const [id = "no container"] = await scratch.registry.containers();

    expect(await inspect(id, "{{.Name}}")).toBe(`/${containerName(scratch.root)}`);
    expect(await inspect(id, '{{index .Config.Labels "dev-server.registry"}}')).toBe(
      scratch.registry.dir,
    );
    expect(await inspect(id, '{{index .Config.Labels "dev-server.worktree"}}')).toBe(scratch.root);
    // A cap with swap beside it is twice the cap: Docker's default for
    // `--memory` alone lets the container swap as much again.
    expect(await inspect(id, "{{.HostConfig.Memory}} {{.HostConfig.MemorySwap}}")).toBe(
      `${1024 ** 3} ${1024 ** 3}`,
    );
    expect(await inspect(id, "{{json .HostConfig.Tmpfs}}")).toBe(
      JSON.stringify({ [DATABASE_DATA]: "rw,size=512m" }),
    );
    expect(await inspect(id, "{{range .Config.Env}}{{println .}}{{end}}")).toContain(
      `PGDATA=${DATABASE_DATA}\n`,
    );
    // Every address the container publishes on, one per line: loopback, and nothing else.
    const published = await inspect(
      id,
      "{{range $port, $bindings := .NetworkSettings.Ports}}{{range $bindings}}{{.HostIp}}\n{{end}}{{end}}",
    );
    expect(new Set(published.split("\n").filter((line) => line !== ""))).toEqual(
      new Set(["127.0.0.1"]),
    );
    expect(await scratch.registry.containers()).toEqual([id]);
  });

  test("hands the boot its database only once Postgres answers, not once the port accepts", async () => {
    // The wrong implementation waits for a TCP connect. Docker's userland
    // proxy accepts on the published port before Postgres listens behind it,
    // so a prepare that connects once, as a migration tool may, meets a
    // database that is not there. Bun's own SQL client retries for a second
    // and more, which would hide it, so the prepare here sends one startup
    // message and requires the server's answer, an authentication request.
    const once = `import { connect } from "node:net";
const { hostname, port, username } = new URL(process.env["DATABASE_URL"] ?? "");
const text = (value) => Buffer.from(value + "\\0");
const body = Buffer.concat([Buffer.from([0, 3, 0, 0]), text("user"), text(username), text("database"), text("postgres"), Buffer.from([0])]);
const length = Buffer.alloc(4);
length.writeUInt32BE(body.length + 4);
const socket = connect({ host: hostname, port: Number(port) }, () => socket.write(Buffer.concat([length, body])));
socket.once("data", (data) => { console.log(data[0] === 0x52 ? "postgres answered" : "something else answered"); process.exit(data[0] === 0x52 ? 0 : 1); });
socket.once("close", () => { console.log("closed without an answer"); process.exit(1); });
`;
    await using scratch = await scratchRepo({
      files: { ...withDatabase("bun once.mjs\n"), "once.mjs": once },
    });

    const started = await scratch.devServer(scratch.root, "up");

    expect(started.code).toBe(0);
    expect(await readFile(scratch.paths("main").log, "utf8")).toContain("postgres answered");
  });

  test("reaches Docker through `sudo -n` where this user cannot reach it directly", async () => {
    // The CI runner's user is in the docker group and an agent's may not be.
    // `PATH` here holds a `docker` that fails and a `sudo` that records what it
    // was asked and runs the real Docker, so the case runs wherever the suite
    // does, sudoers or not. The wrong implementation calls `docker` only.
    await using scratch = await scratchRepo({ files: withDatabase() });
    const bin = join(scratch.registry.home, "bin");
    const asked = join(scratch.registry.home, "sudo.log");
    await mkdir(bin);
    await Bun.write(join(bin, "docker"), "#!/bin/sh\nexit 1\n");
    await Bun.write(
      join(bin, "sudo"),
      `#!/bin/sh\necho "$*" >> ${asked}\n[ "$1" = -n ] && [ "$2" = docker ] || exit 64\nshift 2\nexec ${Bun.which("docker") ?? "docker"} "$@"\n`,
    );
    await chmod(join(bin, "docker"), 0o755);
    await chmod(join(bin, "sudo"), 0o755);

    const started = await scratch.devServerWith(
      { PATH: `${bin}:${process.env["PATH"] ?? ""}` },
      scratch.root,
      "up",
    );

    expect(started.code).toBe(0);
    expect(await readFile(asked, "utf8")).toContain("-n docker run");
    expect(await scratch.registry.containers()).toHaveLength(1);
  });
});

describe("stopping and sweeping", () => {
  test("down leaves no process of the boot's group, no container of the worktree, and no values", async () => {
    // Invariant 3. The wrong implementation removes the container and forgets
    // the record while `bun serve.ts` runs on, or stops the process and leaves
    // the container holding its memory, or leaves the values file naming a
    // database that is gone.
    await using scratch = await scratchRepo({ files: withDatabase() });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const pid = await scratch.pid("main");
    expect((await scratch.devServer(scratch.root, "status")).stdout).toContain("running");
    expect(await scratch.registry.containers()).toHaveLength(1);

    const stopped = await scratch.devServer(scratch.root, "down");
    const values = await scratch.devServer(scratch.root, "env");

    expect(stopped.code).toBe(0);
    expect(await runningIn(pid)).toEqual([]);
    expect(await scratch.registry.containers()).toEqual([]);
    expect(await scratch.recordOrNull("main")).toBeNull();
    expect(values.code).toBe(1);
    expect(existsSync(scratch.paths("main").values)).toBe(false);
  });

  test("down removes the worktree's container when its record is missing or unreadable", async () => {
    // Invariant 3 without a record. The wrong implementation reads "no record"
    // as "nothing to stop", returns 0, and leaves the container holding its
    // gigabyte until somebody runs `sweep`.
    await using scratch = await scratchRepo({ files: withDatabase() });
    await mkdir(scratch.registry.dir, { recursive: true });
    for (const record of [null, '{"worktree":"/half']) {
      await impostor(scratch.root, { registry: scratch.registry.dir, worktree: scratch.root });
      if (record !== null) await scratch.putRecord("main", record);

      const stopped = await scratch.devServer(scratch.root, "down");

      expect(stopped.code).toBe(0);
      expect(stopped.stderr).toContain(`removed ${containerName(scratch.root)}`);
      expect(await scratch.registry.containers()).toEqual([]);
    }
  });

  test("sweep collects every gone worktree's boot in every repository, and leaves the rest", async () => {
    // Invariant 3's other half. Two wrong implementations: one sweeps only the
    // repository it is run in, as this tool did when its records lived in each
    // repository's git directory, so a deleted clone's boot runs on and counts
    // against the cap forever; the other stops every boot but its own.
    await using registry = await testRegistry();
    await using here = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using gone = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    const feature = await here.worktree("feature");
    for (const [repo, cwd] of [
      [here, here.root],
      [here, feature],
      [gone, gone.root],
    ] as const) {
      expect((await repo.devServer(cwd, "up")).code).toBe(0);
    }
    const keptContainer = await withStandIn(here, "main");
    await withStandIn(here, "feature");
    await withStandIn(gone, "main");
    const kept = await here.pid("main");
    const doomed = [await here.pid("feature"), await gone.pid("main")];
    const doomedLog = here.paths("feature").log;

    expect(
      Bun.spawnSync(["git", "worktree", "remove", "--force", feature], { cwd: here.root }).exitCode,
    ).toBe(0);
    await rm(gone.root, { recursive: true, force: true });
    const swept = await here.devServer(here.root, "sweep");

    expect(swept.code).toBe(0);
    expect(swept.stderr).toContain(feature);
    expect(swept.stderr).toContain(gone.root);
    for (const pid of doomed) expect(await runningIn(pid)).toEqual([]);
    expect(await registry.containers()).toEqual([keptContainer]);
    expect(await running(kept)).toBe(true);
    expect(await here.recordOrNull("feature")).toBeNull();
    expect(await Bun.file(doomedLog).exists()).toBe(false);
    expect(await answers((await here.record("main")).port)).toBe(true);
  });

  test("sweep removes a container of this registry that no record names, and no other", async () => {
    // The state a lost record leaves: a database nothing will ever stop. The
    // wrong implementation sweeps by record alone and never sees it; the other
    // wrong one removes every container with the label key, whatever registry.
    await using other = await testRegistry();
    await using scratch = await scratchRepo({ files: withDatabase() });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    killBehindItsBack(await scratch.pid("main"));
    await rm(scratch.paths("main").record);
    const foreign = await impostor("/elsewhere/repo", {
      registry: other.dir,
      worktree: "/elsewhere/repo",
    });

    const swept = await scratch.devServer(scratch.root, "sweep");

    expect(swept.code).toBe(0);
    expect(swept.stderr).toContain(containerName(scratch.root));
    expect(await scratch.registry.containers()).toEqual([]);
    expect(await other.containers()).toEqual([foreign]);
  });
});

describe("a worktree that is busy, or that another release booted", () => {
  test("sweep skips a worktree whose lock is held, and names it, rather than waiting", async () => {
    // An `up` holds its worktree's lock for up to two minutes. The wrong
    // implementation waits on each lock as a command in that worktree would,
    // gives up after 30 seconds, exits 1, and never checks what comes after.
    await using scratch = await scratchRepo({ files: withDatabase() });
    using holder = await bystander();
    const gone = "/nowhere/gone-worktree";
    const busy = "/nowhere/busy-worktree";
    await mkdir(scratch.registry.dir, { recursive: true });
    await Bun.write(
      filesOf(scratch.registry.dir, gone).record,
      JSON.stringify({
        format: 1,
        worktree: gone,
        branch: "x",
        port: 20_000,
        startedAt: new Date().toISOString(),
        database: false,
        child: null,
      }),
    );
    for (const worktree of [gone, busy]) {
      await Bun.write(
        filesOf(scratch.registry.dir, worktree).lock,
        JSON.stringify(await holderOf(holder.pid)),
      );
    }
    const left = await impostor(busy, { registry: scratch.registry.dir, worktree: busy });
    const started = Date.now();

    const swept = await scratch.devServer(scratch.root, "sweep");

    expect(swept.code).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(swept.stderr).toContain(`skipped ${gone}`);
    expect(swept.stderr).toContain(`skipped ${busy}`);
    expect(existsSync(filesOf(scratch.registry.dir, gone).record)).toBe(true);
    expect(await scratch.registry.containers()).toEqual([left]);
  });

  test("another release's record counts toward the cap, shows in status, and is never touched", async () => {
    // The registry is shared by repos pinned to different releases. The wrong
    // implementations: reading the record as junk, so `sweep` deletes it and
    // its container, a running boot nothing can stop any more; counting it as
    // nothing; or acting on it in its worktree.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 1 });
    await using older = await scratchRepo({ files: withDatabase(), registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    const recordPath = older.paths("main").record;
    await older.putRecord(
      "main",
      JSON.stringify({ format: 2, worktree: older.root, written: "elsewhere" }),
    );
    await older.idle("main", 600);
    const left = await impostor(older.root, { registry: registry.dir, worktree: older.root });

    const listed = await next.devServer(next.root, "status");
    const swept = await next.devServer(next.root, "sweep");
    const refused = await next.devServer(next.root, "up");
    const actedOn = await older.devServer(older.root, "down");

    expect(listed.stdout).toContain(`other release  ${recordPath}  record format 2`);
    expect(swept.code).toBe(0);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("written by another release (record format 2)");
    expect(actedOn.code).toBe(1);
    expect(actedOn.stderr).toContain("record format 2");
    expect(existsSync(recordPath)).toBe(true);
    expect(await registry.containers()).toEqual([left]);
  });

  test("a record that keeps only a port does not count toward the cap", async () => {
    // The wrong implementation counts every record: a boot whose child died
    // and that has no container holds nothing but its port, and the user's
    // next `up` elsewhere is refused for it until its lease runs out.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 60 });
    await using dead = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    expect((await dead.devServer(dead.root, "up")).code).toBe(0);
    const pid = await dead.pid("main");
    killBehindItsBack(pid);
    expect(await settles(async () => !(await running(pid)))).toBe(true);

    const started = await next.devServer(next.root, "up");

    expect(started.code).toBe(0);
    expect(started.stderr).not.toContain("stopped the boot");
    expect((await dead.record("main")).child?.pid).toBe(pid);
  });
});

describe("a crash at any step", () => {
  // Invariant 4: `up` after a crash ends in a clean boot, or in a refusal that
  // leaves nothing of the worktree behind. Each case crashes one step and runs
  // `up` again, or reads what the failed `up` left.

  test("up killed once its container has started, then up again", async () => {
    // The wrong implementation trusts the record, which names no container yet,
    // and starts a second one: Docker refuses the name, or, under another name,
    // the first runs on with nothing that will ever remove it.
    await using scratch = await scratchRepo({ files: withDatabase() });
    await scratch.devServerKilledWhen(
      scratch.root,
      async () => (await scratch.registry.containers()).length > 0,
    );
    const [first = ""] = await scratch.registry.containers();

    const again = await scratch.devServer(scratch.root, "up");

    expect(again.code).toBe(0);
    const now = await scratch.registry.containers();
    expect(now).toHaveLength(1);
    expect(now).not.toContain(first);
    expect(await answers((await scratch.record("main")).port)).toBe(true);
  });

  test("up killed during prepare, then up again", async () => {
    // `up` is gone, and its child runs on: the prepare finishes and the old
    // build would serve. The wrong implementation starts a second child beside
    // it, which waits on the build lock the first still holds.
    await using scratch = await scratchRepo({
      files: withDatabase("if [ -f hang ]; then touch preparing; sleep 60; fi\n"),
    });
    await Bun.write(join(scratch.root, "hang"), "");
    await scratch.devServerKilledWhen(scratch.root, async () =>
      existsSync(join(scratch.root, "preparing")),
    );
    const orphan = await scratch.pid("main");
    expect(await running(orphan)).toBe(true);
    await rm(join(scratch.root, "hang"));

    const again = await scratch.devServer(scratch.root, "up");

    expect(again.code).toBe(0);
    expect(await runningIn(orphan)).toEqual([]);
    expect(await scratch.registry.containers()).toHaveLength(1);
    expect(await answers((await scratch.record("main")).port)).toBe(true);
  });

  test("a Postgres that dies while `up` waits for it ends the wait there, with its last words", async () => {
    // The wrong implementation asks only whether Postgres answers, and waits out
    // the readiness timeout for a container that has ended. The Docker here is a
    // stand-in whose container has ended by the time it is looked at, since no
    // real one can be made to end between the two.
    await using scratch = await scratchRepo({ files: withDatabase(), ready: 60_000 });
    const labels = `${scratch.registry.dir}\\t${scratch.root}`;
    await using fake = await standIn(`
      case "$1" in
        run) touch started; echo an-id ;;
        port) echo 127.0.0.1:1 ;;
        ps) [ ! -e started ] || printf 'an-id\\texited\\t${labels}\\n' ;;
        logs) echo 'FATAL: could not write to the data folder' ;;
        rm) rm started ;;
      esac
    `);
    const began = Date.now();

    const failed = await scratch.devServerWith({ PATH: fake.PATH }, scratch.root, "up");

    expect(failed.code).toBe(1);
    expect(Date.now() - began).toBeLessThan(30_000);
    expect(failed.stderr).toContain(`Postgres in ${containerName(scratch.root)} is exited`);
    expect(failed.stderr).toContain("FATAL: could not write to the data folder");
    expect(await scratch.recordOrNull("main")).toBeNull();
    expect(existsSync(join(fake.folder, "started"))).toBe(false);
  });

  test("a failing prepare leaves nothing of the boot behind, and says why", async () => {
    // The wrong implementation reports the failure and leaves the container,
    // or the record, which then counts against the cap.
    await using scratch = await scratchRepo({
      files: withDatabase("echo migration 7 failed\nexit 3\n"),
    });

    const failed = await scratch.devServer(scratch.root, "up");

    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("migration 7 failed");
    expect(failed.stderr).toContain("nothing of this boot is left running");
    expect(await scratch.recordOrNull("main")).toBeNull();
    expect(await scratch.registry.containers()).toEqual([]);
  });
});

describe("the cap and the build lock", () => {
  /** Three worktrees in two repositories, on one registry. */
  async function three(registry: Registry, files: Readonly<Record<string, string>>) {
    const one = await scratchRepo({ files, registry });
    const two = await scratchRepo({ files, registry });
    const feature = await one.worktree("feature");
    return {
      one,
      two,
      feature,
      async [Symbol.asyncDispose]() {
        await two[Symbol.asyncDispose]();
        await one[Symbol.asyncDispose]();
      },
    };
  }

  test("refuses the boot past the cap, naming each holder, and stops none of them", async () => {
    // Invariant 7, one `up` at a time. The wrong implementation counts this
    // repository's boots only, or none: the user then holds as many boots as
    // agents ask for, and the box swaps beside the live sites.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 2, leaseMinutes: 60 });
    await using repos = await three(registry, WITHOUT_DATABASE);
    const { one, two, feature } = repos;
    expect((await one.devServer(one.root, "up")).code).toBe(0);
    expect((await one.devServer(feature, "up")).code).toBe(0);

    const refused = await two.devServer(two.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("refused");
    expect(refused.stderr).toContain(one.root);
    expect(refused.stderr).toContain(feature);
    expect(refused.stderr).toContain("answering");
    expect(refused.stderr).toContain("dev-server sweep");
    expect(await two.recordOrNull("main")).toBeNull();
    expect(await running(await one.pid("main"))).toBe(true);
    expect(await running(await one.pid("feature"))).toBe(true);

    expect((await one.devServer(feature, "down")).code).toBe(0);
    expect((await two.devServer(two.root, "up")).code).toBe(0);
  });

  test("allows one boot where the machine file is absent", async () => {
    // The defaults are the design's, 1 and 60. The wrong implementation reads
    // an absent file as no cap at all.
    await using registry = await testRegistry();
    await registry.machine(null);
    await using repos = await three(registry, WITHOUT_DATABASE);
    expect((await repos.one.devServer(repos.one.root, "up")).code).toBe(0);

    const refused = await repos.two.devServer(repos.two.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(`the default, since ${registry.machineFile} is absent`);
  });

  test("counts a boot whose `up` still waits for its container, until that `up` is gone", async () => {
    // The wrong implementation counts a boot once its child or its container
    // exists: every `up` that counts while another is in `docker run` starts
    // too. The other wrong one counts the record a killed `up` left behind, and
    // no `up` of the user starts again until somebody removes it by hand.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 60 });
    await using slow = await scratchRepo({ files: withDatabase(), registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using stuck = await standIn('[ "$1" != run ] || { touch waiting; exec sleep 60; }\n');
    const refusals: Run[] = [];
    const listed: Run[] = [];

    await slow.devServerKilledWhen(
      slow.root,
      async () => {
        if (!existsSync(join(stuck.folder, "waiting"))) return false;
        refusals.push(await next.devServer(next.root, "up"));
        listed.push(await next.devServer(next.root, "status"));
        return true;
      },
      { PATH: stuck.PATH },
    );

    expect(refusals.map((run) => run.code)).toEqual([1]);
    expect(refusals[0]?.stderr).toContain(`  ${slow.root}  up `);
    expect(listed[0]?.stdout).toContain("  starting  ");
    expect((await next.devServer(next.root, "up")).code).toBe(0);
  });

  test("`up`s racing in several repositories never pass the cap or run two prepares at once", async () => {
    // Invariant 7 under concurrency. Each prepare takes a directory as its
    // token for a second and leaves a mark if the token is already taken. The
    // wrong implementations: counting outside the registry lock, which lets
    // every racer count the same boots and start; and no build lock, which
    // runs two builds side by side, 1.7 GB each, measured.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 2, leaseMinutes: 60 });
    const token = join(registry.home, "building");
    const overlap = join(registry.home, "overlap");
    const prepare = `if mkdir ${token} 2>/dev/null; then sleep 1; rmdir ${token}; else touch ${overlap}; fi\n`;
    const files = {
      ...WITHOUT_DATABASE,
      "prepare.sh": prepare,
      "dev-server.recipe.ts":
        'export default { prepare: ["sh prepare.sh"], serve: "bun serve.ts" };\n',
    };
    await using repos = await three(registry, files);
    const fourth = await repos.two.worktree("feature");

    const runs = await Promise.all([
      repos.one.devServer(repos.one.root, "up"),
      repos.one.devServer(repos.feature, "up"),
      repos.two.devServer(repos.two.root, "up"),
      repos.two.devServer(fourth, "up"),
    ]);

    expect(runs.map((run) => run.code).toSorted((a, b) => a - b)).toEqual([0, 0, 1, 1]);
    for (const run of runs.filter((each) => each.code === 1))
      expect(run.stderr).toContain("refused");
    expect(existsSync(overlap)).toBe(false);
    const records = (
      await Promise.all([
        repos.one.recordOrNull("main"),
        repos.one.recordOrNull("feature"),
        repos.two.recordOrNull("main"),
        repos.two.recordOrNull("feature"),
      ])
    ).filter((record) => record !== null);
    expect(records).toHaveLength(2);
  });
});

describe("the lease", () => {
  // Invariant 8: a boot is stopped by another worktree's `up` only when the cap
  // is full and its lease has run out. Each side of both conditions is a case.

  test("a full cap takes the place of a boot idle past its lease, container and all", async () => {
    // The wrong implementation refuses regardless: two forgotten boots then
    // refuse every later `up` of the user, and the only way out is an agent
    // stopping another agent's work by hand.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 60 });
    await using idle = await scratchRepo({ files: withDatabase(), registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    expect((await idle.devServer(idle.root, "up")).code).toBe(0);
    const stale = await idle.pid("main");
    await idle.idle("main", 61);

    const started = await next.devServer(next.root, "up");

    expect(started.code).toBe(0);
    expect(started.stderr).toContain(`stopped the boot of ${idle.root}`);
    expect(await runningIn(stale)).toEqual([]);
    expect(await idle.recordOrNull("main")).toBeNull();
    expect(await registry.containers()).toEqual([]);
  });

  test("a full cap stops no boot whose lease is current, and any command in its worktree renews it", async () => {
    // The wrong implementations: stopping the oldest boot whatever its lease,
    // which is one agent killing another's drive mid-run; and renewing the
    // lease on `up` alone, so a boot an agent is reading with `url` and `logs`
    // runs out under it.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 60 });
    await using busy = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    expect((await busy.devServer(busy.root, "up")).code).toBe(0);
    await busy.idle("main", 61);
    expect((await busy.devServer(busy.root, "url")).code).toBe(0);

    const refused = await next.devServer(next.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(busy.root);
    expect(await running(await busy.pid("main"))).toBe(true);
  });

  test("passes over an idle boot whose worktree a command is running in, and says it is busy", async () => {
    // That command has just renewed the lease, or is about to stop the boot
    // itself. The wrong implementation fails on the lock it could not take, so
    // the user reads of a lock in another worktree and not of a full cap.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 1, leaseMinutes: 60 });
    await using busy = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    using command = await bystander();
    expect((await busy.devServer(busy.root, "up")).code).toBe(0);
    await busy.idle("main", 61);
    await busy.putLock("main", JSON.stringify(await holderOf(command.pid)));

    const refused = await next.devServer(next.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("refused: this user already runs 1 boot");
    expect(refused.stderr).toMatch(new RegExp(`${busy.root} .*\\(busy: `, "u"));
    expect(await running(await busy.pid("main"))).toBe(true);
  });

  test("a cap with room stops no boot, however long it has been idle", async () => {
    // The wrong implementation collects expired boots on every `up`: the lease
    // is a way to make room, and nothing else stops a boot by time.
    await using registry = await testRegistry();
    await registry.machine({ maxBoots: 2, leaseMinutes: 60 });
    await using idle = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    await using next = await scratchRepo({ files: WITHOUT_DATABASE, registry });
    expect((await idle.devServer(idle.root, "up")).code).toBe(0);
    await idle.idle("main", 600);

    expect((await next.devServer(next.root, "up")).code).toBe(0);

    expect(await running(await idle.pid("main"))).toBe(true);
  });
});

describe("what the tool may touch", () => {
  test("refuses a container under this worktree's name that names another worktree", async () => {
    // Invariant 9 for containers. The wrong implementation removes whatever
    // carries the name: a tag collision, or a container somebody made by hand,
    // is then a database deleted that this tool never started.
    await using scratch = await scratchRepo({ files: withDatabase() });
    const foreign = await impostor(scratch.root, {
      registry: scratch.registry.dir,
      worktree: "/somewhere/else",
    });

    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("refusing to touch it");
    expect(refused.stderr).toContain("/somewhere/else");
    expect(await scratch.registry.containers()).toEqual([foreign]);
    expect(await scratch.recordOrNull("main")).toBeNull();
  });

  test("refuses a container under this worktree's name that another registry labelled", async () => {
    // The same worktree path booted by another user, or by this suite's own
    // registry beside a real one: the worktree label alone matches, and the
    // wrong implementation that checks only it removes the other's database.
    await using other = await testRegistry();
    await using scratch = await scratchRepo({ files: withDatabase() });
    const foreign = await impostor(scratch.root, { registry: other.dir, worktree: scratch.root });

    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(other.dir);
    expect(await other.containers()).toEqual([foreign]);
  });

  test("status says what became of a boot's container, and refuses nothing", async () => {
    // The wrong implementations show the record's word for it, read a container
    // under the name as the boot's own, or fail where the others would refuse.
    await using scratch = await scratchRepo({ files: withDatabase() });
    await scratch.putRecord(
      "main",
      JSON.stringify({
        format: 1,
        worktree: scratch.root,
        branch: "main",
        port: 20_000,
        startedAt: new Date().toISOString(),
        database: true,
        child: null,
      }),
    );
    /** The container column of the one boot listed, whose cells stand two spaces apart. */
    const shown = async (extra: Readonly<Record<string, string>> = {}) => {
      const listed = await scratch.devServerWith(extra, scratch.root, "status");
      expect(listed.code).toBe(0);
      return listed.stdout.split("\n")[1]?.split(/ {2,}/u)[6];
    };

    expect(await shown()).toBe("missing");

    await impostor(scratch.root, { registry: scratch.registry.dir, worktree: "/somewhere/else" });
    expect(await shown()).toBe("not ours");

    await using none = await standIn("exit 1");
    await using neither = await standIn("exit 1", "sudo");
    expect(await shown({ PATH: `${none.folder}:${neither.PATH}` })).toBe("unreachable");
  });
});
