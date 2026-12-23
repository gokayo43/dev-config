/**
 * The dev-server CLI, against real git worktrees and real detached processes:
 * one worktree's boot from the default recipe, its record, and the commands
 * around it. The derivation is `dev-server-derive.test.ts`'s. The recipe, the environment and the values file are
 * `dev-server-recipe.test.ts`'s; the container, the cap, the lease and crashes
 * are `dev-server-holdings.test.ts`'s, and the registry's file store is
 * `dev-server-registry.test.ts`'s.
 *
 * Real time is spent here on purpose: what is being graded is a child process
 * reaching a listening socket, a signal reaching a process group, and two
 * invocations racing each other, none of which any injected clock has a part
 * in. Every wait is bounded by
 * `DEV_SERVER_READY_TIMEOUT_MS`, which the fixture sets on every invocation —
 * twenty seconds where a server is meant to come up, two where the case is about
 * one that never does.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

import { basePort, type Boot, inBlock } from "../dev-server-derive.ts";
import {
  answers,
  BRANCHES,
  bystander,
  claimBlocks,
  EXITS_AT_ONCE,
  holderOf,
  IGNORES_SIGTERM,
  killBehindItsBack,
  killLeaderAlone,
  LETS_GO_OF_ITS_PORT,
  NEVER_BINDS,
  occupy,
  reclaim,
  running,
  scratchRepo,
  SERVES,
  SERVES_EVERYWHERE,
  settled,
  settles,
  stays,
  testRegistry,
  unreaped,
} from "./dev-server-fixture.ts";
import { FOLDER_VARIABLE } from "./leftovers.ts";
import { besideAHiddenProcess, runningIn } from "./proc-reading.ts";
import { materialise, outside } from "./tree.ts";

/** A worktree on a branch, as the two derivations take one. */
const named = (worktree: string, branch: string) => ({ worktree, branch, detached: false });

describe("up", () => {
  test("gives each worktree its own port, and each answers on it", async () => {
    // The wrong implementation is the one every repo has today: one hardcoded
    // port, so the second worktree either fails to bind or serves the first
    // one's code. This also kills an `up` that prints a URL before the server
    // answers — the fetch below is made the moment `up` returns.
    await using scratch = await scratchRepo({ dev: SERVES });
    const feature = await scratch.worktree("feature");

    const first = await scratch.devServer(scratch.root, "up");
    const second = await scratch.devServer(feature, "up");

    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    const main = await scratch.record("main");
    const other = await scratch.record("feature");
    expect(first.stdout.trim()).toBe(`http://127.0.0.1:${main.port}`);
    expect(second.stdout.trim()).toBe(`http://127.0.0.1:${other.port}`);
    expect(main.port).not.toBe(other.port);
    expect(await answers(main.port)).toBe(true);
    expect(await answers(other.port)).toBe(true);
  });

  test("keeps two worktrees apart when their branches reduce to one name", async () => {
    // The whole of the identity collision, end to end. Before the record was
    // keyed on the worktree, `feat/x` and `feat-x` shared one record and one
    // port: `up` in the second printed the first's URL, `status` showed one
    // server, and `down` in the second killed the first's.
    await using scratch = await scratchRepo({ dev: SERVES });
    const one = await scratch.worktree("feat/x");
    const two = await scratch.worktree("feat-x");

    const first = await scratch.devServer(one, "up");
    const second = await scratch.devServer(two, "up");

    expect(first.stdout.trim()).not.toBe(second.stdout.trim());
    const kept = await scratch.record("feat/x");
    const doomed = await scratch.record("feat-x");
    expect(kept.worktree).toBe(one);
    expect(doomed.worktree).toBe(two);
    const listed = await scratch.devServer(scratch.root, "status");
    expect(listed.stdout).toContain(one);
    expect(listed.stdout).toContain(two);

    await scratch.devServer(two, "down");

    expect(await running(await scratch.pid("feat/x"))).toBe(true);
    expect(await answers(kept.port)).toBe(true);
    expect(await settles(async () => !(await answers(doomed.port)))).toBe(true);
  });

  test("refuses a record that names another worktree", async () => {
    // A 32-bit tag is short enough to owe this check. Without it a collision is
    // silent, and the command acts on a server in a checkout it is not standing
    // in — which is the failure the tag exists to make unlikely, not impossible.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");
    const server = await scratch.record("main");
    await scratch.putRecord(
      "main",
      JSON.stringify({ ...server, worktree: "/somewhere/else" }, null, 2),
    );

    const refusedUp = await scratch.devServer(scratch.root, "up");
    const refusedDown = await scratch.devServer(scratch.root, "down");

    for (const refused of [refusedUp, refusedDown]) {
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("/somewhere/else");
    }
    expect(await running(await scratch.pid("main"))).toBe(true);
  });

  test("waits while another `up` holds this worktree, and takes a lock nobody holds", async () => {
    // The deterministic half of the exclusion. Without a lock consulted at all,
    // `up` starts a server while another one is mid-flight in the same
    // worktree; with a lock nobody can release, a worktree can never be started
    // again — so a holder that is gone has to be stepped over rather than
    // waited on, and both halves are asserted here rather than raced for.
    await using scratch = await scratchRepo({ dev: SERVES });
    using holder = await bystander();
    await scratch.putLock("main", JSON.stringify(await holderOf(holder.pid)));

    const pending = scratch.devServer(scratch.root, "up");
    const waited = await stays(async () => (await scratch.recordOrNull("main")) === null);
    await rm(scratch.paths("main").lock, { force: true });
    const started = await pending;

    expect(waited).toBe(true);
    expect(started.code).toBe(0);

    await scratch.devServer(scratch.root, "down");
    const gone = await bystander();
    const stale = await holderOf(gone.pid);
    killBehindItsBack(gone.pid);
    expect(await settles(async () => !(await running(stale.pid)))).toBe(true);
    await scratch.putLock("main", JSON.stringify(stale));

    const stolen = await scratch.devServer(scratch.root, "up");

    expect(stolen.code).toBe(0);
    expect(stolen.stdout.trim()).toBe(started.stdout.trim());
  });

  test("says a dev script exited rather than waiting out the clock for it", async () => {
    // Readiness that only watches the port and the deadline reports "did not
    // answer" after the full timeout for a script that died on its first line —
    // the timeout being the only thing that ever ends the wait. Watching the
    // child ends it at the moment there is something to say.
    await using scratch = await scratchRepo({ dev: EXITS_AT_ONCE });

    const failed = await scratch.devServer(scratch.root, "up");

    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("exited before it");
    expect(failed.stderr).not.toContain("did not answer");
    expect(failed.stderr).toContain("nothing of this boot is left running");
    expect(failed.stderr).toContain("boom: the dev script could not start");
    expect(await scratch.recordOrNull("main")).toBeNull();
  });

  test("two `up`s racing in one worktree run one after the other and leave one server", async () => {
    // The end-to-end shape of it: two people, or an agent and a person, running
    // `up` at once. Measured before the lock, five concurrent pairs each left
    // two servers on two ports with one record between them. The window is
    // narrow enough now that this case cannot be relied on to open it — the
    // case above is the deterministic one — so what this pins is the outcome.
    // Every `up` boots afresh, so the second stops the first's server and
    // starts its own on the same port: had the first still held the port, the
    // second would have refused it as claimed by somebody else.
    await using scratch = await scratchRepo({ dev: SERVES });

    const [first, second] = await scratch.devServerRace(scratch.root, "up");

    expect(first.code).toBe(0);
    expect(second.code).toBe(0);
    expect(first.stdout.trim()).toBe(second.stdout.trim());
    const server = await scratch.record("main");
    const log = await readFile(scratch.paths("main").log, "utf8");
    expect(log.match(/=== dev-server up /g)).toHaveLength(2);
    expect(await running(await scratch.pid("main"))).toBe(true);
    expect(await answers(server.port)).toBe(true);
  });

  test("writes down everything another command needs to find the process again", async () => {
    // The record is the whole of this tool's memory: a field missing from it is
    // a server nothing can stop, and a wrong `worktree` is a record `sweep`
    // either never collects or collects while its worktree is still there.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");

    const record = await scratch.record("main");
    expect(record.format).toBe(1);
    expect(record.worktree).toBe(scratch.root);
    expect(record.branch).toBe("main");
    expect(record.database).toBe(false);
    expect(Object.keys(record).toSorted()).toEqual(
      ["branch", "child", "database", "format", "port", "startedAt", "worktree"].toSorted(),
    );
    // The port written down is the one the server answers on, somewhere in
    // the block the worktree's name picks. The base of that block is not the
    // answer: `up` takes the next port of the block when the base is held, and
    // on a shared box another suite's server can be holding it.
    expect(inBlock(basePort(scratch.name, named(scratch.root, "main")), record.port)).toBe(true);
    expect(await answers(record.port)).toBe(true);
    expect(record.child?.bootId).toBe(
      (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
    );
    expect(record.child?.startTicks).toBeGreaterThan(0);
    expect(await running(await scratch.pid("main"))).toBe(true);
    expect(Date.parse(record.startedAt)).toBeGreaterThan(0);
    // The log holds whatever the app printed, and the values file the boot's
    // secrets: neither is anyone's to read but the user's.
    expect((await stat(scratch.paths("main").log)).mode & 0o777).toBe(0o600);
    expect((await stat(scratch.registry.dir)).mode & 0o777).toBe(0o700);
    expect((await stat(scratch.paths("main").record)).mode & 0o777).toBe(0o600);
    expect((await stat(scratch.paths("main").values)).mode & 0o777).toBe(0o600);
  });

  test("hands the dev script every name it promises, and only loopback", async () => {
    // The wrong implementation drops one of the four. Nothing in the repo's own
    // `dev` script would fail — it would simply run on a port or an origin the
    // CLI never told it about, which is a URL that is right by luck.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");

    const server = await scratch.record("main");
    const log = await readFile(scratch.paths("main").log, "utf8");
    expect(log).toContain(`fixture PORT=${server.port}`);
    expect(log).toContain(`fixture DEV_PORT=${server.port}`);
    expect(log).toContain("fixture HOST=127.0.0.1");
    expect(log).toContain(`fixture SITE_URL=http://127.0.0.1:${server.port}`);
  });

  test("stops a dev script that binds every interface instead of $HOST", async () => {
    // `HOST` is a request. A dev script that binds 0.0.0.0 answers on every
    // address this machine has — a colleague's laptop on the same LAN, a
    // WireGuard peer — while `status` calls it healthy. Proven before this
    // check existed: reachable on the tunnel address.
    await using scratch = await scratchRepo({ dev: SERVES_EVERYWHERE });

    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("binding every interface");
    expect(await scratch.recordOrNull("main")).toBeNull();
  });

  test("comes back to the same port after a stop", async () => {
    // The wrong implementation probes for a free port every time. It works, and
    // it silently breaks the one property the derivation exists for: a
    // bookmark, or a printed URL, is still this worktree's tomorrow.
    await using scratch = await scratchRepo({ dev: SERVES });
    const first = await scratch.devServer(scratch.root, "up");
    await scratch.devServer(scratch.root, "down");

    const second = await scratch.devServer(scratch.root, "up");

    expect(second.stdout.trim()).toBe(first.stdout.trim());
  });

  test("restarts cleanly after the server is killed behind its back", async () => {
    // The wrong implementation trusts the record: it reads a pid, believes the
    // server is up, and prints a URL nothing answers on. `status` has the same
    // bug from the other side if it reports a record's existence as liveness.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");
    const before = await scratch.record("main");
    const pid = await scratch.pid("main");
    killBehindItsBack(pid);
    expect(await settles(async () => !(await running(pid)))).toBe(true);

    const dead = await scratch.devServer(scratch.root, "status");
    const restarted = await scratch.devServer(scratch.root, "up");

    expect(dead.stdout).toContain("dead");
    expect(dead.stdout).toContain("silent");
    expect(restarted.code).toBe(0);
    const after = await scratch.record("main");
    expect(after.port).toBe(before.port);
    expect(await scratch.pid("main")).not.toBe(pid);
    expect(await answers(after.port)).toBe(true);
  });

  test("refuses a claimed port somebody else is listening on, rather than moving", async () => {
    // The wrong implementation falls forward to the next free port. `up` keeps
    // working, and the worktree's URL has quietly changed — which is the
    // property the case above is about, broken by the recovery path instead.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");
    const before = await scratch.record("main");
    killBehindItsBack(await scratch.pid("main"));
    expect(await settles(async () => !(await answers(before.port)))).toBe(true);

    using foreign = occupy(before.port);
    expect(foreign).toBeDefined();
    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain(String(before.port));
    expect(refused.stderr).toContain("lsof");
    expect((await scratch.record("main")).port).toBe(before.port);
  });

  test("gives up on a dev script that never answers, and leaves nothing running", async () => {
    // The wrong implementation waits forever, or gives up and walks away from
    // the child — which then holds the port, so every later `up` in this
    // worktree refuses a port nothing will ever answer on.
    await using scratch = await scratchRepo({ dev: NEVER_BINDS, ready: 2000 });
    const pending = scratch.devServer(scratch.root, "up");
    const started = await settled(async () => (await scratch.recordOrNull("main"))?.child ?? null);

    const timedOut = await pending;

    expect(timedOut.code).toBe(1);
    expect(timedOut.stderr).toContain("did not answer");
    expect(timedOut.stderr).toContain("binding nothing");
    expect(await scratch.recordOrNull("main")).toBeNull();
    // And the child is gone, not merely unrecorded. Reading the log before
    // stopping it — the order this once had — leaves a server running whenever
    // that read fails, with nothing left that names it.
    expect(await settles(async () => !(await running(started.pid)))).toBe(true);
  });

  test("reads the readiness timeout before it starts anything", async () => {
    // Parsed inside the wait, it was parsed after the spawn: an unreadable
    // value exited 1 having left a server running and recorded, which is the
    // one end state this tool exists to prevent. Run against the fixture's own
    // registry, so a record that wrong implementation writes is one this case
    // reads.
    await using scratch = await scratchRepo({ dev: SERVES });

    const refused = await scratch.devServerWith(
      { DEV_SERVER_READY_TIMEOUT_MS: "abc" },
      scratch.root,
      "up",
    );

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("DEV_SERVER_READY_TIMEOUT_MS");
    expect(existsSync(scratch.registry.dir)).toBe(false);
  });
});

describe("what a record is allowed to make this tool do", () => {
  test("never signals a pid that is not the process it started", async () => {
    // The record is the input to a `kill` on a process GROUP. A pid is reused,
    // and a reboot recycles every one of them at once — so a record carried
    // across either names somebody else's processes, and `down` reported
    // success having killed them. The boot id and the start tick are what make
    // that answerable.
    await using scratch = await scratchRepo({ dev: SERVES });
    using innocent = await bystander();
    await scratch.devServer(scratch.root, "up");
    const server = await scratch.record("main");
    const real = await scratch.pid("main");
    const forged = { ...(await holderOf(innocent.pid)), startTicks: 1 };
    await scratch.putRecord("main", JSON.stringify({ ...server, child: forged }, null, 2));

    const listed = await scratch.devServer(scratch.root, "status");
    const stopped = await scratch.devServer(scratch.root, "down");

    expect(listed.stdout).toContain("dead");
    expect(stopped.code).toBe(0);
    expect(stopped.stderr).toContain("already gone");
    expect(await running(innocent.pid)).toBe(true);
    expect(await scratch.recordOrNull("main")).toBeNull();
    killBehindItsBack(real);
  });

  test("treats a record from another boot as naming nobody", async () => {
    // Every record on a machine survives its reboot, and every pid in one is
    // then somebody else's. Nothing about the file says so; the boot id does.
    await using scratch = await scratchRepo({ dev: SERVES });
    using innocent = await bystander();
    await scratch.devServer(scratch.root, "up");
    const server = await scratch.record("main");
    const real = await scratch.pid("main");
    const forged = {
      ...(await holderOf(innocent.pid)),
      bootId: "00000000-0000-0000-0000-000000000000",
    };
    await scratch.putRecord("main", JSON.stringify({ ...server, child: forged }, null, 2));

    const stopped = await scratch.devServer(scratch.root, "down");

    expect(stopped.stderr).toContain("already gone");
    expect(await running(innocent.pid)).toBe(true);
    killBehindItsBack(real);
  });

  test("refuses a pid or a port no derivation of this tool could have produced", async () => {
    // `0` is the caller's own process group and `1` is every process the user
    // may signal; a decoder that only asked "is it a number" would hand either
    // to `kill`. A port outside the derived range did not come from here at all.
    await using scratch = await scratchRepo({ dev: SERVES });
    const template = {
      format: 1,
      worktree: scratch.root,
      branch: "main",
      port: 30_000,
      startedAt: new Date().toISOString(),
      database: false,
      child: { pid: 2, bootId: "b", startTicks: 1 },
    };
    for (const broken of [
      { child: { pid: 0, bootId: "b", startTicks: 1 } },
      { child: { pid: 1, bootId: "b", startTicks: 1 } },
      { child: { pid: -1, bootId: "b", startTicks: 1 } },
      { child: { pid: 1.5, bootId: "b", startTicks: 1 } },
      { port: 80 },
      { port: 32_768 },
      { database: "yes" },
    ]) {
      await scratch.putRecord("main", JSON.stringify({ ...template, ...broken }, null, 2));

      const listed = await scratch.devServer(scratch.root, "status");

      expect(listed.stdout).toContain("junk");
      expect(listed.stdout).toContain("not the shape");
    }
    expect(await running(process.pid)).toBe(true);
  });

  test("does not let one unreadable record take every command down", async () => {
    // A record truncated by a crash made `status`, `up`, `down`, `url` and
    // `sweep` all exit 1 with "Failed to parse JSON" and no filename: the
    // repository's whole tool, wedged by one file, with no hint which.
    await using scratch = await scratchRepo({ dev: SERVES });
    const feature = await scratch.worktree("feature");
    await scratch.devServer(feature, "up");
    const alive = await scratch.record("feature");
    await scratch.putRecord("main", '{"worktree":"/half');

    const listed = await scratch.devServer(scratch.root, "status");
    const stopped = await scratch.devServer(scratch.root, "down");
    const missing = await scratch.devServer(scratch.root, "url");

    expect(listed.stdout).toContain(scratch.paths("main").record);
    expect(listed.stdout).toContain(String(alive.port));
    expect(stopped.code).toBe(0);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(scratch.paths("main").record);

    const swept = await scratch.devServer(scratch.root, "sweep");

    expect(swept.code).toBe(0);
    expect(await Bun.file(scratch.paths("main").record).exists()).toBe(false);
    expect(await answers(alive.port)).toBe(true);
  });
});

describe("the other commands", () => {
  test("url answers for this worktree, and exits 1 once nothing is up", async () => {
    // The wrong implementation prints whatever the record says. After `down`
    // there is nothing to print, and a script piping this into a browser would
    // open a port that is now somebody else's.
    await using scratch = await scratchRepo({ dev: SERVES });
    const started = await scratch.devServer(scratch.root, "up");

    const up = await scratch.devServer(scratch.root, "url");
    await scratch.devServer(scratch.root, "down");
    const gone = await scratch.devServer(scratch.root, "url");

    expect(up.code).toBe(0);
    expect(up.stdout.trim()).toBe(started.stdout.trim());
    expect(gone.code).toBe(1);
    expect(gone.stdout).toBe("");
  });

  test("status reports every boot the user has, in every repository, not just this worktree's", async () => {
    // The wrong implementation reads the current worktree's record only, or the
    // current repository's — which is exactly the state nobody can act on,
    // because the boot you have forgotten about is the one in the checkout you
    // are not standing in, and it counts against the cap all the same.
    await using registry = await testRegistry();
    await using scratch = await scratchRepo({ dev: SERVES, registry });
    await using elsewhere = await scratchRepo({ dev: SERVES, registry });
    await scratch.devServer(scratch.root, "up");
    await elsewhere.devServer(elsewhere.root, "up");

    const listed = await scratch.devServer(scratch.root, "status");

    expect(listed.stdout).toContain(scratch.root);
    expect(listed.stdout).toContain(elsewhere.root);
    for (const repo of [scratch, elsewhere]) {
      expect(listed.stdout).toContain(String((await repo.record("main")).port));
      expect(listed.stdout).toContain(String(await repo.pid("main")));
    }
    expect(listed.stdout.match(/alive/g)).toHaveLength(2);
    expect(listed.stdout.match(/answering/g)).toHaveLength(2);
  });

  test("logs prints this worktree's log and no other's", async () => {
    // The wrong implementation prints every log the repository has, the way
    // `status` prints every record — so the one thing a person came here to
    // read is buried under another worktree's. That the log is keyed by
    // worktree at all is held by the record case above.
    await using scratch = await scratchRepo({ dev: SERVES });
    const feature = await scratch.worktree("feature");
    await scratch.devServer(scratch.root, "up");
    await scratch.devServer(feature, "up");

    const mine = await scratch.devServer(feature, "logs");

    const other = await scratch.record("feature");
    expect(mine.code).toBe(0);
    expect(mine.stdout).toContain(`fixture serving on 127.0.0.1:${other.port}`);
    expect(mine.stdout).not.toContain(`:${(await scratch.record("main")).port}`);
  });

  test("on a machine where nothing has booted, every command answers as it would with no boot, and makes nothing", async () => {
    // The wrong implementation takes the worktree's lock before anything made
    // the registry the lock lives in, so `down` exits 1 with an ENOENT where
    // README promises 0 — and the other wrong one makes the registry to take it.
    await using scratch = await scratchRepo({ dev: SERVES });

    const codes: Record<string, number> = {};
    for (const command of ["down", "status", "url", "logs", "env", "sweep"]) {
      codes[command] = (await scratch.devServer(scratch.root, command)).code;
    }

    expect(codes).toEqual({ down: 0, status: 0, url: 1, logs: 1, env: 1, sweep: 0 });
    expect(existsSync(scratch.registry.dir)).toBe(false);
  });

  test("status and sweep run from a directory that is no checkout", async () => {
    // Both are about every boot of the user. The wrong implementation resolves
    // a checkout it never uses, and refuses with git's complaint outside one.
    await using scratch = await scratchRepo({ dev: SERVES });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    await using nowhere = await outside();
    const run = async (command: string) => {
      const proc = Bun.spawn(
        [process.execPath, join(import.meta.dir, "..", "dev-server.ts"), command],
        {
          cwd: nowhere.root,
          env: scratch.environment,
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      return { stdout, code };
    };

    const listed = await run("status");
    const swept = await run("sweep");

    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain(scratch.root);
    expect(swept.code).toBe(0);
    expect(await answers((await scratch.record("main")).port)).toBe(true);
  });

  test("a failed `up` shows its own run's log, whatever the runs before it printed", async () => {
    // The wrong implementation reads the log's byte size as a character index
    // into the decoded text: after a run that printed 5,000 two-byte
    // characters, the index lands past the end, and the next failed `up`
    // shows none of what its own run printed.
    await using scratch = await scratchRepo({
      dev: `if (await Bun.file("again").exists()) { console.error("boom second run"); process.exit(3); }
console.log("é".repeat(5000)); process.exit(3);
`,
    });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(1);
    await Bun.write(join(scratch.root, "again"), "");

    const second = await scratch.devServer(scratch.root, "up");

    expect(second.code).toBe(1);
    expect(second.stderr).toContain("boom second run");
    expect(second.stderr).not.toContain("é");
  });

  test("keeps the log of a run that failed on its first line", async () => {
    // The wrong implementation truncates the log at `up`, before the child is
    // known to have started — so the run a person came to read about is
    // destroyed by the next attempt to reproduce it.
    await using scratch = await scratchRepo({ dev: NEVER_BINDS, ready: 2000 });
    await scratch.devServer(scratch.root, "up");

    await scratch.devServer(scratch.root, "up");
    const kept = await scratch.devServer(scratch.root, "logs");

    expect(kept.stdout.match(/started, binding nothing/g)).toHaveLength(2);
    expect(kept.stdout.match(/=== dev-server up /g)).toHaveLength(2);
  });

  test("down stops the process, and says which of the two things it did", async () => {
    // The wrong implementation deletes the record and reports success while the
    // server goes on serving: the caller is told a thing happened that did not,
    // and the port stays held by a process nothing can find any more.
    await using scratch = await scratchRepo({ dev: SERVES });
    await scratch.devServer(scratch.root, "up");
    const server = await scratch.record("main");
    const pid = await scratch.pid("main");

    const stopped = await scratch.devServer(scratch.root, "down");
    const again = await scratch.devServer(scratch.root, "down");

    expect(stopped.code).toBe(0);
    expect(stopped.stderr).toContain("stopped");
    expect(again.code).toBe(0);
    expect(await settles(async () => !(await running(pid)))).toBe(true);
    expect(await answers(server.port)).toBe(false);
    expect(await scratch.recordOrNull("main")).toBeNull();
  });

  test("down kills a server that outlives SIGTERM, and forgets it only once it is gone", async () => {
    // The wrong implementation stops at SIGTERM and forgets the record while
    // the server goes on serving on the port.
    await using scratch = await scratchRepo({ dev: IGNORES_SIGTERM });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const server = await scratch.record("main");
    const pid = await scratch.pid("main");

    const stopped = await scratch.devServer(scratch.root, "down");

    expect(stopped.code).toBe(0);
    expect(stopped.stderr).toContain("stopped");
    expect(await runningIn(pid)).toEqual([]);
    expect(await answers(server.port)).toBe(false);
    expect(await scratch.recordOrNull("main")).toBeNull();
  });
});

describe("a server that has died and is not yet reaped", () => {
  // Whatever adopted a dead server reaps it on its own time, and on a busy box
  // that is late: until then `/proc` still lists it, as a zombie. The wrong
  // implementation reads any listed process with the recorded start tick as the
  // server alive. Each case starts the server under a parent that never reaps,
  // kills it there, and runs one command against it.

  /** A server started under a parent that never reaps it, and killed whole: a dead leader and nothing else. */
  async function deadServer(
    scratch: Awaited<ReturnType<typeof scratchRepo>>,
  ): Promise<{ readonly server: Boot; readonly pid: number } & AsyncDisposable> {
    const started = await scratch.devServerUnreaped(scratch.root, "up");
    expect(started.code).toBe(0);
    const server = await scratch.record("main");
    const pid = await scratch.pid("main");
    killBehindItsBack(pid);
    expect(await settles(() => unreaped(pid))).toBe(true);
    return { server, pid, [Symbol.asyncDispose]: started[Symbol.asyncDispose] };
  }

  test("down forgets it and succeeds, as it does a server that was reaped", async () => {
    await using scratch = await scratchRepo({ dev: SERVES });
    await using dead = await deadServer(scratch);

    const stopped = await scratch.devServer(scratch.root, "down");

    expect(stopped.code).toBe(0);
    expect(stopped.stderr).toContain("already gone");
    expect(await scratch.recordOrNull("main")).toBeNull();
    expect(await unreaped(dead.pid)).toBe(true);
  });

  test("down forgets it and succeeds where /proc hides other users' processes", async () => {
    // `down` reads every process to find what is left of the dead server's
    // group, and where `/proc` is mounted `hidepid=1` another user's entry is
    // listed and its read refused. The wrong implementation fails on that
    // refusal and keeps the record of a server that is gone. The whole case
    // runs in the namespace, since a server started outside it is not listed
    // by the `/proc` it mounts, and so in a process that takes a fixture folder
    // of its own, beside this run's.
    await using own = await materialise({});
    const probe = `process.env[${JSON.stringify(FOLDER_VARIABLE)}] = ${JSON.stringify(join(own.root, "fixtures"))};
const { takeFolder } = await import(${JSON.stringify(join(import.meta.dir, "leftovers.ts"))});
await takeFolder();
const fixture = await import(${JSON.stringify(join(import.meta.dir, "dev-server-fixture.ts"))});
await using scratch = await fixture.scratchRepo({ dev: fixture.SERVES });
await using started = await scratch.devServerUnreaped(scratch.root, "up");
if (started.code !== 0) throw new Error("up exited " + started.code + ": " + started.stderr);
const pid = await scratch.pid("main");
fixture.killBehindItsBack(pid);
const dead = await fixture.settles(() => fixture.unreaped(pid));
const stopped = await scratch.devServer(scratch.root, "down");
const forgotten = (await scratch.recordOrNull("main")) === null;
console.log(JSON.stringify({ up: started.code, dead, down: stopped.code, forgotten }));
console.log(stopped.stderr);`;

    const ended = await besideAHiddenProcess(probe);

    expect({ code: ended.code, stderr: ended.stderr }).toEqual({ code: 0, stderr: "" });
    const [first = "", ...said] = ended.stdout.split("\n");
    const outcome: unknown = JSON.parse(first);
    expect(outcome).toEqual({ up: 0, dead: true, down: 0, forgotten: true });
    expect(said.join("\n")).toContain("already gone");
  });

  test("status shows it dead", async () => {
    await using scratch = await scratchRepo({ dev: SERVES });
    await using dead = await deadServer(scratch);

    const listed = await scratch.devServer(scratch.root, "status");

    expect(listed.stdout).toContain(String(dead.pid));
    expect(listed.stdout).toContain("dead");
    expect(listed.stdout).not.toContain("alive");
  });

  test("up starts a fresh one on the same port rather than waiting for it", async () => {
    // The wrong implementation waits out the readiness timeout for a server that
    // will never answer, then fails to stop it.
    await using scratch = await scratchRepo({ dev: SERVES });
    await using dead = await deadServer(scratch);

    const restarted = await scratch.devServer(scratch.root, "up");

    expect(restarted.code).toBe(0);
    const fresh = await scratch.record("main");
    expect(await scratch.pid("main")).not.toBe(dead.pid);
    expect(fresh.port).toBe(dead.server.port);
    expect(await answers(fresh.port)).toBe(true);
  });

  test("up ends what is left in its group serving the port, and starts afresh there", async () => {
    // Here `bun dev.ts` still serves after `bun run dev` above it was killed.
    // The wrong implementation reads the dead leader as no server at all, finds
    // the claimed port held and refuses it as somebody else's.
    await using scratch = await scratchRepo({ dev: SERVES });
    await using started = await scratch.devServerUnreaped(scratch.root, "up");
    expect(started.code).toBe(0);
    const old = await scratch.record("main");
    const oldPid = await scratch.pid("main");
    killLeaderAlone(oldPid);
    expect(await settles(() => unreaped(oldPid))).toBe(true);
    expect(await answers(old.port)).toBe(true);

    const restarted = await scratch.devServer(scratch.root, "up");

    expect(restarted.code).toBe(0);
    const fresh = await scratch.record("main");
    expect(await scratch.pid("main")).not.toBe(oldPid);
    expect(fresh.port).toBe(old.port);
    expect(await runningIn(oldPid)).toEqual([]);
    expect(await answers(fresh.port)).toBe(true);
  });

  test("up ends what is left in its group binding nothing before it writes a new record", async () => {
    // The member here holds no port, as a watcher would. The wrong
    // implementation writes the new record over the old one, and the member
    // runs on with nothing naming it.
    await using scratch = await scratchRepo({ dev: LETS_GO_OF_ITS_PORT });
    await using started = await scratch.devServerUnreaped(scratch.root, "up");
    expect(started.code).toBe(0);
    const old = await scratch.record("main");
    const oldPid = await scratch.pid("main");
    await fetch(`http://127.0.0.1:${old.port}/unbind`);
    expect(await settles(async () => !(await answers(old.port)))).toBe(true);
    killLeaderAlone(oldPid);
    expect(await settles(() => unreaped(oldPid))).toBe(true);
    expect(await runningIn(oldPid)).not.toEqual([]);

    const restarted = await scratch.devServer(scratch.root, "up");

    expect(restarted.code).toBe(0);
    expect(await scratch.pid("main")).not.toBe(oldPid);
    expect(await runningIn(oldPid)).toEqual([]);
  });

  test("down kills what is left in its group before it forgets it", async () => {
    // While the dead leader is unreaped it pins its process group, so what
    // runs in it is provably the server's: here `bun dev.ts`, still serving
    // after `bun run dev` above it was killed. The wrong implementation
    // forgets the record without a signal, and the port stays held by a
    // process nothing names any more.
    await using scratch = await scratchRepo({ dev: SERVES });
    await using started = await scratch.devServerUnreaped(scratch.root, "up");
    expect(started.code).toBe(0);
    const server = await scratch.record("main");
    const pid = await scratch.pid("main");
    killLeaderAlone(pid);
    expect(await settles(() => unreaped(pid))).toBe(true);
    expect(await runningIn(pid)).not.toEqual([]);
    expect(await answers(server.port)).toBe(true);

    const stopped = await scratch.devServer(scratch.root, "down");

    expect(stopped.code).toBe(0);
    expect(await runningIn(pid)).toEqual([]);
    expect(await answers(server.port)).toBe(false);
    expect(await scratch.recordOrNull("main")).toBeNull();
  });
});

describe("the argument list", () => {
  test("refuses what a command does not take, rather than ignoring it", async () => {
    // The wrong implementation reads the flags it knows and drops the rest — so
    // `logs --folow` prints one tail and exits, and the person watching an empty
    // terminal concludes the follow is broken rather than misspelt.
    await using scratch = await scratchRepo({ dev: SERVES });

    const misspelt = await scratch.devServer(scratch.root, "logs", "--folow");
    const surplus = await scratch.devServer(scratch.root, "status", "--all");
    const unknown = await scratch.devServer(scratch.root, "restart");

    expect(misspelt.code).toBe(1);
    expect(misspelt.stderr).toContain("--folow");
    expect(surplus.code).toBe(1);
    expect(surplus.stderr).toContain("--all");
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("no such command");
  });

  test("settles the arguments before it reads anything off the machine", async () => {
    // The wrong implementation asks git, reads a manifest and makes a directory
    // before it has looked at the command word — so outside a repository the
    // usage never prints, and a typo leaves a state directory behind.
    await using nowhere = await outside();
    const proc = Bun.spawn(
      [process.execPath, "run", join(import.meta.dir, "..", "dev-server.ts"), "restart"],
      {
        cwd: nowhere.root,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const stderr = await new Response(proc.stderr).text();

    expect(await proc.exited).toBe(1);
    expect(stderr).toContain("no such command");
    expect(stderr).not.toContain("git ");
  });
});

describe("the fixture's own guards", () => {
  test("gives a fixture's name back only once its directory is gone", async () => {
    // The wrong implementation releases the claim and then removes the
    // directory. A second run one case behind takes the name in that gap, so
    // the same directory, and the first run's removal deletes the fixture the
    // second is building.
    const scratch = await scratchRepo({ dev: SERVES });
    const home = dirname(scratch.root);

    const disposed = scratch[Symbol.asyncDispose]();
    using reclaimed = await reclaim(scratch.name);
    const homeWhenFree = existsSync(home);
    await disposed;

    expect(reclaimed.name).toBe(scratch.name);
    expect(homeWhenFree).toBe(false);
  });

  test("hands two runs at once different blocks", () => {
    // The wrong implementation names fixtures alike in every run, or forgets
    // the claim it took, and two runs on one machine bind each other's ports.
    using first = claimBlocks("guard");
    using second = claimBlocks("guard");

    expect(second.name).not.toBe(first.name);
    const all = [...first.bases, ...second.bases];
    expect(new Set(all).size).toBe(BRANCHES.length * 2);
  });

  test("refuses to signal a pid that is not one", async () => {
    // `killBehindItsBack(record?.pid ?? 0)` sent SIGKILL to the caller's own
    // process group: against an implementation that writes no record, this suite
    // killed `bun test` and reported nothing. A case reads a pid off a record
    // that has to be there, and these refuse the two numbers that are not pids.
    expect(() => killBehindItsBack(0)).toThrow("not a pid");
    expect(() => killBehindItsBack(1)).toThrow("not a pid");
    await expect(running(0)).rejects.toThrow("not a pid");
  });
});

describe("the package", () => {
  test("ships the CLI and its modules, names the CLI as a binary, and exports the recipe's types alone", async () => {
    // Three wrong implementations. A file omitted from `files` is not published
    // and one omitted from `bin` has no name for `bun run` to find. A bin listed
    // in `exports` is a module this package tells consumers to import, which is
    // what README says it is not. And the export a recipe types itself with
    // points at a module that holds types and nothing else, so a value import
    // of it fails to type-check rather than failing at run time.
    const parsed: unknown = JSON.parse(
      await readFile(join(import.meta.dir, "..", "package.json"), "utf8"),
    );
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("files" in parsed && "exports" in parsed && "bin" in parsed)
    ) {
      throw new Error("package.json declares no files, exports or bin");
    }
    for (const file of [
      "dev-server.ts",
      "dev-server-derive.ts",
      "dev-server-holdings.ts",
      "dev-server-recipe.ts",
      "dev-server-registry.ts",
      "docker.ts",
      "file-lock.ts",
    ]) {
      expect(parsed.files).toContain(file);
    }
    // Other bins of this package are their own suites' to name.
    expect(parsed.bin).toHaveProperty(["dev-server"], "./dev-server.ts");
    expect(JSON.stringify(parsed.bin)).not.toContain("dev-server-");
    expect(JSON.stringify(parsed.bin)).not.toContain("file-lock.ts");
    expect(parsed.exports).toHaveProperty(["./dev-server"], { types: "./dev-server-recipe.ts" });
    for (const file of [
      "dev-server.ts",
      "dev-server-derive.ts",
      "dev-server-holdings.ts",
      "dev-server-registry.ts",
      "docker.ts",
      "file-lock.ts",
    ]) {
      expect(JSON.stringify(parsed.exports)).not.toContain(file);
    }
    const recipeTypes = await readFile(join(import.meta.dir, "..", "dev-server-recipe.ts"), "utf8");
    expect(recipeTypes).not.toMatch(/^export (const|function|class|let|default)/m);
  });
});
