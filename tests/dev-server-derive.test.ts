/**
 * The derivation as plain functions: what a worktree's boot is called, which
 * block of ports it gets, which port in it, and what a record read back is.
 * Nothing here needs a machine.
 */
import { describe, expect, test } from "bun:test";

import {
  basePort,
  type Boot,
  containerName,
  freePort,
  inBlock,
  PORT_CEILING,
  PORT_FLOOR,
  PORTS_PER_WORKTREE,
  recordFrom,
  recordStem,
  worktreeSlug,
} from "../dev-server-derive.ts";

/** A worktree on a branch, as the two derivations take one. */
const named = (worktree: string, branch: string) => ({ worktree, branch, detached: false });

describe("the derivation", () => {
  test("reduces a name to something a filename can carry", () => {
    // The wrong implementation this kills writes a record at
    // `<registry>/feat/add-thing.json` — a directory that does not exist — or
    // one whose name starts with a digit where the block below expects a word.
    expect(worktreeSlug("feat/Add-Thing")).toBe("feat_add_thing");
    expect(worktreeSlug("release/2.0")).toBe("release_2_0");
    expect(worktreeSlug("--wip--")).toBe("wip");
    expect(worktreeSlug("2026-plan")).toBe("w_2026_plan");
    expect(worktreeSlug("///")).toBe("w_");
  });

  test("names a record and a container after the worktree's path, not after what it reduces to", () => {
    // Two wrong implementations. One keys the record on the directory's slug
    // alone: `/a/feat-x` and `/b/feat_x` reduce to one name, so two worktrees
    // share one record, and in a registry every repository of the user shares,
    // two clones' `main` worktrees do too. The other keys it on the branch, so a
    // worktree that switches branch loses the record of the boot it still runs,
    // while its container keeps the name the path gives it.
    expect(worktreeSlug("feat/x")).toBe(worktreeSlug("feat-x"));
    expect(recordStem("/a/feat-x")).not.toBe(recordStem("/b/feat_x"));
    expect(recordStem("/a/feat-x")).toStartWith("feat_x-");
    expect(recordStem("/w/one")).toBe(recordStem("/w/one"));
    expect(recordStem("/w/one/repo")).not.toBe(recordStem("/w/two/repo"));
    expect(containerName("/w/one/repo")).not.toBe(containerName("/w/two/repo"));
    expect(containerName("/w/one/repo")).toBe(containerName("/w/one/repo"));
    expect(
      recordStem("/w/one/repo").endsWith(containerName("/w/one/repo").slice("dev-server-".length)),
    ).toBe(true);
  });

  test("puts every worktree on its own aligned block inside the range", () => {
    // The wrong implementation: a base that is not a multiple of the block size.
    // Blocks then overlap, and the first free port of one branch is the second
    // port of another's — which is how two worktrees end up sharing one.
    for (const branch of ["main", "feat/x", "dev-server", "renovate/oxlint", "w"]) {
      const base = basePort("@gokayo43/dev-config", named("/w", branch));
      expect(base).toBeGreaterThanOrEqual(PORT_FLOOR);
      expect(base).toBeLessThan(PORT_CEILING);
      expect((base - PORT_FLOOR) % PORTS_PER_WORKTREE).toBe(0);
    }
  });

  test("derives a port from the package and from the branch as git spells it", () => {
    // Two wrong implementations. Hashing the branch alone puts every repo's
    // `main` in one block. Hashing the SLUG puts `feat/x` and `feat-x` in one
    // block, which is the same collision one layer down from the record name.
    expect(basePort("shop", named("/w", "main"))).not.toBe(
      basePort("warehouse", named("/w", "main")),
    );
    expect(basePort("shop", named("/w", "main"))).not.toBe(
      basePort("shop", named("/w", "feature")),
    );
    expect(basePort("shop", named("/w1", "feat/x"))).not.toBe(
      basePort("shop", named("/w2", "feat-x")),
    );
  });

  test("derives a detached worktree's port from its path, which is all it has", () => {
    // The wrong implementation hashes the short commit. Two worktrees detached
    // at one commit have the same one, so they land on one block and one of them
    // serves the other's code.
    const commit = "a1b2c3d";
    const one = { worktree: "/w/one", branch: commit, detached: true };
    const two = { worktree: "/w/two", branch: commit, detached: true };
    expect(basePort("shop", one)).not.toBe(basePort("shop", two));
    expect(basePort("shop", one)).toBe(basePort("shop", { ...one }));
  });

  test("keeps every block below the ports the kernel hands outgoing connections", () => {
    // The wrong implementation derives blocks up to 60000. Linux hands an
    // outgoing connection a port from 32768 up by default, so one can take a
    // derived port between the probe at the start of `up` and `serve` binding
    // it, which measured as \`EADDRINUSE\` with an unrelated TIME-WAIT on the port.
    for (let name = 0; name < 5000; name++) {
      for (const who of [
        named("/w", "main"),
        { worktree: `/w/${name}`, branch: "x", detached: true },
      ]) {
        const base = basePort(`package-${name}`, who);
        expect(base).toBeGreaterThanOrEqual(PORT_FLOOR);
        expect(base + PORTS_PER_WORKTREE).toBeLessThanOrEqual(PORT_CEILING);
      }
    }
    expect(PORT_CEILING).toBe(32_768);
  });

  test("is reproducible, which is what lets a README state a port", () => {
    // Pinned so a change to the hash is a failing test rather than every
    // worktree on this fleet silently moving to a new port.
    expect(basePort("scratch-app", named("/w", "main"))).toBe(21_010);
    expect(basePort("scratch-app", named("/w", "feature-x"))).toBe(30_870);
  });

  test("counts a port as this block's only while it is inside it", () => {
    // The wrong implementation is `port <= base + PORTS_PER_WORKTREE`, which
    // adopts the first port of the next block — so a record written by another
    // worktree is reused instead of re-derived.
    expect(inBlock(20_000, 20_000)).toBe(true);
    expect(inBlock(20_000, 20_009)).toBe(true);
    expect(inBlock(20_000, 20_010)).toBe(false);
    expect(inBlock(20_000, 19_999)).toBe(false);
  });

  test("claims the first free port in the block, and refuses when there is none", async () => {
    // Two wrong implementations. One searches from wherever the last port
    // landed, which walks out of the block into the one another branch owns; the
    // other hands back a busy port because it never probed.
    const busy = new Set([20_000, 20_001, 20_003]);
    const free = async (port: number): Promise<boolean> => !busy.has(port);
    expect(await freePort(20_000, free)).toBe(20_002);
    expect(await freePort(20_003, free)).toBe(20_004);
    let refusal = "";
    try {
      await freePort(20_000, async () => false);
    } catch (error) {
      refusal = error instanceof Error ? error.message : String(error);
    }
    expect(refusal).toContain("20000-20009");
  });
});

describe("a record read back", () => {
  const CHILD = { pid: 2, bootId: "b", startTicks: 1 };
  const RECORD: Boot = {
    format: 1,
    worktree: "/w/one",
    branch: "main",
    port: PORT_FLOOR,
    startedAt: "2026-01-01T00:00:00.000Z",
    database: false,
    child: CHILD,
  };

  test("is a boot, with a child or without one, at the first port and at the last", () => {
    for (const boot of [
      RECORD,
      { ...RECORD, child: null },
      { ...RECORD, child: null, starting: CHILD },
      { ...RECORD, port: PORT_CEILING - 1 },
    ]) {
      expect(recordFrom(boot)).toEqual({ kind: "boot", boot });
    }
  });

  // A record is the input to a `kill`: `0` is the caller's own process group and
  // `1` is every process the user may signal. Kills a decoder that only asks
  // "is it a number", and one that takes a port this tool never derives.
  test.each([
    ["a child that is the caller's own group", { child: { ...CHILD, pid: 0 } }],
    ["a child that is every process", { child: { ...CHILD, pid: 1 } }],
    ["a negative pid", { child: { ...CHILD, pid: -1 } }],
    ["a pid that is no whole number", { child: { ...CHILD, pid: 1.5 } }],
    ["a port below the range", { port: PORT_FLOOR - 1 }],
    ["a port past the range", { port: PORT_CEILING }],
    ["a database that is no yes or no", { database: "yes" }],
  ])("is junk with %s", (_what, broken) => {
    expect(recordFrom({ ...RECORD, ...broken })).toEqual({
      kind: "junk",
      why: "not the shape a dev-server record has",
    });
  });
});
