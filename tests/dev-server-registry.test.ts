/**
 * The registry's file store, called in-process: where a worktree's files live,
 * what a file in the registry is read as, how a record is written, and how a
 * run's log is read from where it began. The CLI suites grade what the commands
 * do with these; this one grades the store's own rules, against a directory of
 * the case's own.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { type Boot, RECORD_FORMAT } from "../dev-server-derive.ts";
import {
  ensureRegistry,
  entries,
  type Files,
  filesOf,
  forget,
  logTail,
  readEntry,
  recordHere,
  registryDir,
  renew,
  startLog,
  writeRecord,
} from "../dev-server-registry.ts";

/** A directory of the case's own, with the registry inside it not yet made. */
async function scratch(): Promise<{ readonly registry: string } & AsyncDisposable> {
  const home = await mkdtemp(join(tmpdir(), "dev-server-store-"));
  return {
    registry: join(home, "dev-server"),
    async [Symbol.asyncDispose](): Promise<void> {
      await rm(home, { recursive: true, force: true });
    },
  };
}

function boot(worktree: string): Boot {
  return {
    format: RECORD_FORMAT,
    worktree,
    branch: "main",
    port: 20_000,
    startedAt: "2026-12-13T00:00:00.000Z",
    database: false,
    child: null,
  };
}

describe("the registry's place", () => {
  test("is XDG_STATE_HOME's when it is absolute, and ~/.local/state's otherwise", () => {
    // The wrong implementation takes a relative XDG_STATE_HOME, which the XDG
    // spec says to ignore, and puts the registry under whatever directory a
    // command happens to run in: one user, as many registries as directories.
    expect(registryDir({ XDG_STATE_HOME: "/state" })).toBe("/state/dev-server");
    for (const ignored of [{}, { XDG_STATE_HOME: "" }, { XDG_STATE_HOME: "relative/state" }]) {
      expect(registryDir(ignored)).toBe(join(homedir(), ".local", "state", "dev-server"));
    }
  });

  test("gives each worktree its own files, every one inside the registry", () => {
    // The wrong implementation names one of the files after something two
    // worktrees share, so a `down` in one forgets the other's values.
    const every = (files: Files): string[] => [
      files.record,
      files.log,
      files.lock,
      files.state,
      files.values,
      files.postgres,
    ];
    const one = every(filesOf("/r", "/w/one/repo"));
    const two = every(filesOf("/r", "/w/two/repo"));
    expect(new Set([...one, ...two]).size).toBe(one.length + two.length);
    for (const path of [...one, ...two]) expect(path).toStartWith("/r/");
  });

  test("is made owner-only, also where it already exists more open", async () => {
    // `mkdir` applies a mode only when it creates: a registry made 0755 by
    // hand would otherwise keep every log and values file readable by others.
    await using made = await scratch();
    await mkdir(made.registry, { mode: 0o755 });
    await chmod(made.registry, 0o755);

    await ensureRegistry(made.registry);

    expect((await stat(made.registry)).mode & 0o777).toBe(0o700);
  });
});

describe("reading a file in the registry", () => {
  test("tells this release's record, another release's, junk and nothing apart", async () => {
    // Two wrong implementations. One reads another release's record as junk,
    // which `sweep` then deletes while its boot runs on; the other reads a
    // record with no `format` as this release's.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const at = (name: string): string => join(made.registry, `${name}.json`);
    await writeFile(at("mine"), JSON.stringify(boot("/w/mine")));
    await writeFile(at("other"), JSON.stringify({ format: 2, anything: true }));
    await writeFile(at("unformatted"), JSON.stringify({ ...boot("/w/x"), format: undefined }));
    await writeFile(at("shapeless"), JSON.stringify({ ...boot("/w/x"), port: 32_768 }));
    await writeFile(at("half"), '{"format":1,');
    await mkdir(at("directory"));

    expect(await readEntry(at("absent"))).toBeNull();
    expect(await readEntry(at("mine"))).toMatchObject({ kind: "boot", boot: boot("/w/mine") });
    expect(await readEntry(at("other"))).toMatchObject({ kind: "other release", format: "2" });
    for (const junk of ["unformatted", "shapeless", "half", "directory"]) {
      expect(await readEntry(at(junk))).toMatchObject({ kind: "junk", path: at(junk) });
    }
  });

  test("lists every record in a stable order, and nothing where the registry was never made", async () => {
    // The wrong implementation makes the registry to list it, which a command
    // on a machine where nothing has booted must not do.
    await using made = await scratch();
    expect(await entries(made.registry)).toEqual([]);
    expect(existsSync(made.registry)).toBe(false);
    await ensureRegistry(made.registry);
    for (const name of ["b", "a"]) {
      await writeRecord(filesOf(made.registry, `/w/${name}`), boot(`/w/${name}`));
    }
    await writeFile(join(made.registry, "a.log"), "not a record");

    const listed = await entries(made.registry);

    expect(
      listed.map((entry) => (entry.kind === "boot" ? entry.boot.worktree : entry.kind)),
    ).toEqual(["/w/a", "/w/b"]);
  });

  test("hands a worktree its own record, and refuses another release's or another worktree's", async () => {
    // The wrong implementations act on a record that is not this release's or
    // not this worktree's: the first stops a boot it cannot read, the second
    // stops a boot in a checkout it is not standing in.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const files = filesOf(made.registry, "/w/here");
    expect(await recordHere(made.registry, "/w/here")).toEqual({ kind: "none" });

    await writeFile(files.record, "{");
    expect(await recordHere(made.registry, "/w/here")).toMatchObject({ kind: "junk" });

    await writeRecord(files, boot("/w/here"));
    expect(await recordHere(made.registry, "/w/here")).toMatchObject({
      kind: "boot",
      boot: boot("/w/here"),
    });

    await writeFile(files.record, JSON.stringify({ format: 7 }));
    await expect(recordHere(made.registry, "/w/here")).rejects.toThrow("record format 7");

    await writeRecord(files, boot("/w/elsewhere"));
    await expect(recordHere(made.registry, "/w/here")).rejects.toThrow("/w/elsewhere");
  });
});

describe("writing", () => {
  test("a record lands whole and owner-only, with nothing left beside it", async () => {
    // The wrong implementation writes in place, so a reader can see half a
    // record, or leaves its temporary file for `entries` to misread.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const files = filesOf(made.registry, "/w/here");

    await writeRecord(files, boot("/w/here"));

    expect((await stat(files.record)).mode & 0o777).toBe(0o600);
    expect(await readdir(made.registry)).toEqual([files.record.slice(made.registry.length + 1)]);
  });

  test("renewing moves the lease to now, and a worktree with no record has none to move", async () => {
    // The wrong implementation creates a record to renew, which then counts as
    // a boot nobody started.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const files = filesOf(made.registry, "/w/here");
    await writeRecord(files, boot("/w/here"));
    const then = new Date(Date.now() - 3_600_000);
    await utimes(files.record, then, then);

    await renew(made.registry, "/w/here");
    await renew(made.registry, "/w/nothing");

    expect(Date.now() - (await stat(files.record)).mtimeMs).toBeLessThan(60_000);
    expect(existsSync(filesOf(made.registry, "/w/nothing").record)).toBe(false);
  });

  test("forgetting a boot removes its record, values and state, and keeps its log", async () => {
    // The wrong implementation removes the log too, which is what somebody
    // came to read about why the boot stopped.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const files = filesOf(made.registry, "/w/here");
    await writeRecord(files, boot("/w/here"));
    await writeFile(files.values, "A=b\n");
    await mkdir(join(files.state, "inside"), { recursive: true });
    await writeFile(files.log, "why it stopped\n");

    await forget(files);

    for (const gone of [files.record, files.values, files.state])
      expect(existsSync(gone)).toBe(false);
    expect(existsSync(files.log)).toBe(true);
  });
});

describe("a boot's log", () => {
  test("a run is read from the byte its header ends at, whatever the runs before it printed", async () => {
    // The wrong implementation takes the byte offset as a character index into
    // the decoded text: after 5,000 two-byte characters it lands past the end,
    // and a failed run shows nothing of what it printed.
    await using made = await scratch();
    await ensureRegistry(made.registry);
    const { log } = filesOf(made.registry, "/w/here");
    await writeFile(log, `${"é".repeat(5000)}\n`, { mode: 0o644 });

    const from = await startLog(log, "=== second run ===\n");
    await writeFile(log, "boom second run\nlast line\n", { flag: "a" });

    expect(from).toBe(Buffer.byteLength(`${"é".repeat(5000)}\n=== second run ===\n`));
    expect(await logTail(log, from, 40)).toBe("boom second run\nlast line\n");
    expect(await logTail(log, from, 2)).toBe("last line\n");
    expect((await stat(log)).mode & 0o777).toBe(0o600);
  });
});
