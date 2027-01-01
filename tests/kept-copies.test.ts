/**
 * The folder of kept copies, with a line of text for a copy, so no case needs
 * Docker. A maker that is killed is a process of its own.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmod, open, readdir, readFile, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { array, asyncProperty, constantFrom, tuple } from "fast-check";

import { heldCopy, type HeldCopy } from "../kept-copies.ts";
import { check } from "../property.ts";
import { heard } from "./proc-reading.ts";
import { until } from "./run-container-fixture.ts";
import { scratch } from "./tree.ts";

const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];
/** What the copy of a name takes, where a case is about room: five of the others fill it to the byte. */
const bytesOf = (name: string) => (name === "h" ? 6_000_000_000 : 1_000_000_000);
const CHILD = join(import.meta.dir, "kept-copies-child.ts");

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const fileOf = (text: string) => `${hashOf(text)}.copy`;
const HOUR_MS = 3_600_000;

async function copiesIn(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((file) => file.endsWith(".copy")).toSorted();
}

/** The copy of `text`, which it starts with, and whether it had to be made; what it takes beyond that is a hole. */
async function copyOf(folder: string, text: string, bytes = text.length) {
  let made = false;
  const copy = await heldCopy(
    { folder, what: text, name: async () => hashOf(text) },
    async (path) => {
      made = true;
      await writeFile(path, text);
      await truncate(path, bytes);
    },
  );
  return { copy, made };
}

/** The first letter of a file, which may be gigabytes. */
async function letterOf(path: string): Promise<string> {
  await using file = await open(path);
  const { buffer } = await file.read(Buffer.alloc(1), 0, 1, 0);
  return buffer.toString();
}

function child(folder: string, text: string, stop = "", inside: readonly string[] = []) {
  const running = Bun.spawn([...inside, process.execPath, CHILD, folder, hashOf("x"), text, stop], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    running,
    [Symbol.asyncDispose]: async () => {
      running.kill("SIGKILL");
      await running.exited;
    },
  };
}

/** Resolves once a process waits for the lock of `path`: the kernel lists it behind an arrow. */
async function waits(path: string): Promise<void> {
  const { ino } = await stat(path);
  const line = new RegExp(`-> FLOCK .*:${ino} `);
  await until(async () => line.test(await readFile("/proc/locks", "utf8")));
}

describe("a copy that is being made", () => {
  // Kills a maker that fills the kept file itself.
  test.each(["ha", "half and the rest"])(
    "is never handed to a later run where its maker was killed having written %p",
    async (written) => {
      await using folder = await scratch();
      await using maker = child(folder.root, written, "stop");
      expect(await heard(maker.running.stdout, 1)).toEqual(["made"]);
      maker.running.kill("SIGKILL");
      await maker.running.exited;

      const { copy, made } = await copyOf(folder.root, "x");
      expect(made).toBe(true);
      expect(await readFile(copy.path, "utf8")).toBe("x");
      await copy[Symbol.asyncDispose]();
      expect(await copiesIn(folder.root)).toEqual([fileOf("x")]);
    },
  );

  // The second build comes while the first maker may still be alive, the third
  // an hour later. Kills a clean-up that looks only at the files of the copy
  // being made, one that takes the file of a run at work, and none at all.
  test("leaves its two files to a killed maker for an hour, and no longer", async () => {
    using _ = { [Symbol.dispose]: () => void setSystemTime() };
    await using folder = await scratch();
    await using maker = child(folder.root, "ha", "stop");
    await heard(maker.running.stdout, 1);
    maker.running.kill("SIGKILL");
    await maker.running.exited;
    const left = await readdir(folder.root);
    expect(left).toHaveLength(2);

    const { copy: soon } = await copyOf(folder.root, "y");
    await soon[Symbol.asyncDispose]();
    expect((await readdir(folder.root)).toSorted()).toEqual([...left, fileOf("y")].toSorted());

    setSystemTime(Date.now() + HOUR_MS + 60_000);
    const { copy: later } = await copyOf(folder.root, "z");
    await later[Symbol.asyncDispose]();
    expect((await readdir(folder.root)).toSorted()).toEqual([fileOf("y"), fileOf("z")].toSorted());
  });

  // Both have found no copy before either is done. Kills a run that makes what
  // another one is making, which is hundreds of megabytes written for nothing.
  test("is made once where two runs want it at once, and the second one waits and takes it", async () => {
    await using folder = await scratch();
    await using maker = child(folder.root, "of the maker", "stop");
    expect(await heard(maker.running.stdout, 1)).toEqual(["made"]);
    await using waiting = child(folder.root, "of the second one");
    await waits(join(folder.root, `${hashOf("x")}.making`));
    await maker.running.stdin.end();
    expect(await new Response(waiting.running.stdout).text()).toBe("of the maker\n");
    expect(await maker.running.exited).toBe(0);
    expect(await readdir(folder.root)).toEqual([fileOf("x")]);
  });

  // Kills a wait for a run that is gone.
  test("is made by the run that waited where its maker was killed", async () => {
    await using folder = await scratch();
    await using maker = child(folder.root, "ha", "stop");
    await heard(maker.running.stdout, 1);
    await using waiting = child(folder.root, "of the second one");
    await waits(join(folder.root, `${hashOf("x")}.making`));
    maker.running.kill("SIGKILL");
    expect(await new Response(waiting.running.stdout).text()).toBe("made\nof the second one\n");
    expect(await readFile(join(folder.root, fileOf("x")), "utf8")).toBe("of the second one");
  });

  // Kills a maker that sweeps away its own lock, an old file of a killed run, and
  // one that holds a file the run before it removed: a third run would build too.
  test.each(["was killed an hour ago", "failed"])(
    "is locked by the run that makes it, where the one before %s",
    async (before) => {
      using _ = { [Symbol.dispose]: () => void setSystemTime() };
      await using folder = await scratch();
      const wanted = { folder: folder.root, what: "x", name: async () => hashOf("x") };
      const lockOfX = join(folder.root, `${hashOf("x")}.making`);
      const next = async () =>
        await heldCopy(wanted, async (path) => {
          const { ino } = await stat(lockOfX);
          expect(await readFile("/proc/locks", "utf8")).toMatch(
            new RegExp(`^\\d+: FLOCK .*:${ino} `, "m"),
          );
          await writeFile(path, "of the next one");
        });
      if (before === "failed") {
        const second = Promise.withResolvers<HeldCopy>();
        const first = heldCopy(wanted, async () => {
          next().then(second.resolve, second.reject);
          await waits(lockOfX);
          throw new Error("no build");
        });
        await expect(first).rejects.toThrow("no build");
        await using copy = await second.promise;
        expect(await readFile(copy.path, "utf8")).toBe("of the next one");
      } else {
        await using maker = child(folder.root, "ha", "stop");
        await heard(maker.running.stdout, 1);
        maker.running.kill("SIGKILL");
        await maker.running.exited;
        setSystemTime(Date.now() + HOUR_MS + 60_000);
        await using copy = await next();
        expect(await readFile(copy.path, "utf8")).toBe("of the next one");
      }
    },
  );

  // 1 is what `flock` ends with once its time is up, 71 where the folder's disk
  // has no locks. Kills a run that builds beside the others all the same, and
  // one that leaves its file where no later run gets as far as removing it.
  test.each([
    [1, "another run is building it for over 5 minutes", 1],
    [71, "`flock` could not lock the making of a kept copy, it ended with 71", 0],
  ])("is not made where `flock` ends with %i", async (status, why, left) => {
    await using folder = await scratch();
    await using bin = await scratch();
    await writeFile(join(bin.root, "flock"), `#!/bin/sh\nexit ${status}\n`);
    await chmod(join(bin.root, "flock"), 0o755);
    await using refused = child(folder.root, "x", "", [
      "env",
      `PATH=${bin.root}:${process.env["PATH"]}`,
    ]);
    const [out, said] = await Promise.all([
      new Response(refused.running.stdout).text(),
      new Response(refused.running.stderr).text(),
    ]);
    expect(await refused.running.exited).toBe(1);
    expect(out).toBe("");
    expect(said).toContain(why);
    expect(await readdir(folder.root)).toHaveLength(left);
  });

  // Kills a copy that is kept under the name of inputs it was not built from.
  test("is this run's alone where its inputs changed meanwhile", async () => {
    await using folder = await scratch();
    let name = hashOf("before");
    const copy = await heldCopy(
      { folder: folder.root, what: "x", name: async () => name },
      async (path) => {
        await writeFile(path, "made");
        name = hashOf("after");
      },
    );
    expect(await readFile(copy.path, "utf8")).toBe("made");
    await copy[Symbol.asyncDispose]();
    expect(await readdir(folder.root)).toEqual([]);
  });
});

// A caller goes on without the copy after `CannotKeep` and after no other error.
// Only a mount is read-only to every user, so the process has one of its own.
// Kills a clean-up of a file that was never made, whose own refusal hides that.
test("a folder on a read-only disk is refused as one that cannot keep a copy", async () => {
  await using folder = await scratch();
  const readOnly = ["bwrap", "--dev-bind", "/", "/", "--ro-bind", folder.root, folder.root, "--"];
  await using refused = child(folder.root, "text", "", readOnly);
  const said = await new Response(refused.running.stderr).text();
  expect(await refused.running.exited).toBe(1);
  expect(said).toMatch(/^CannotKeep: EROFS/m);
});

// Names of others, some one letter short of this module's own. Kills a file
// recognised by its ending alone, as a copy or as a run's own.
test("a folder's other files are left alone", async () => {
  using _ = { [Symbol.dispose]: () => void setSystemTime() };
  await using folder = await scratch();
  const short = "a".repeat(63);
  const foreign = [
    `${short}.copy`,
    `${hashOf("x")}.copy.bak`,
    ...["1", "2", "3", "4", "5", "6", "7"].map((each) => `${each}.copy`),
    `${short}.${"0".repeat(16)}.run`,
    `${hashOf("x")}.run`,
  ];
  for (const file of foreign) await writeFile(join(folder.root, file), "of another");
  setSystemTime(Date.now() + 2 * HOUR_MS);
  const { copy } = await copyOf(folder.root, "x");
  await copy[Symbol.asyncDispose]();
  expect((await readdir(folder.root)).toSorted()).toEqual([...foreign, fileOf("x")].toSorted());
});

describe("the copies a folder keeps", () => {
  /** The name of the copy a start takes, and the hours since the start before it. */
  type Start = [name: string, hours: 1 | 23.5];
  const hoursOf = (starts: readonly Start[]) => starts.reduce((sum, [, hours]) => sum + hours, 0);

  /** What the folder holds by the rule, newest use first, and which starts had to make their copy. */
  function kept(starts: readonly Start[]) {
    let copies: { name: string; unused: number }[] = [];
    const made: boolean[] = [];
    for (const [name, hours] of starts) {
      const others = copies
        .filter((each) => each.name !== name)
        .map((each) => ({ name: each.name, unused: each.unused + hours }));
      const makes = others.length === copies.length;
      made.push(makes);
      let bytes = bytesOf(name);
      const stay = others.filter(
        (each) => (bytes += bytesOf(each.name)) <= 5_000_000_000 && each.unused <= 24,
      );
      copies = [{ name, unused: 0 }, ...(makes ? stay : others)];
    }
    return { names: copies.map((each) => each.name), made };
  }

  // Against a model that keeps the names in order of use. The clock moves on at
  // every start, all in the past, since the files' own times are the kernel's.
  // The generator decides the order of the starts and the hours between them,
  // and each start goes on until the last one; the steps inside one are the
  // cases above. Kills an order of making rather than of use, a use that nothing
  // marks, a limit a byte too low, a copy too large for the folder that every
  // run builds again, no limit of a day, one counted from the making, and a run
  // that loses its copy once the kept one is removed.
  test("are those a run took within a day that fit in 5 GB, and a removed one stays with the runs that took it", async () => {
    using _ = { [Symbol.dispose]: () => void setSystemTime() };
    const start = tuple(constantFrom(...NAMES), constantFrom(1, 23.5));
    await check(
      asyncProperty(array(start, { maxLength: 16 }), async (starts) => {
        await using folder = await scratch();
        const now = Date.now();
        await using staying = new AsyncDisposableStack();
        const made: boolean[] = [];
        const taken: string[] = [];
        for (const [index, [name]] of starts.entries()) {
          setSystemTime(now - (1 + hoursOf(starts.slice(index + 1))) * HOUR_MS);
          const got = await copyOf(folder.root, name, bytesOf(name));
          setSystemTime();
          made.push(got.made);
          taken.push(staying.use(got.copy).path);
          const rule = kept(starts.slice(0, index + 1));
          expect(await copiesIn(folder.root)).toEqual(rule.names.map(fileOf).toSorted());
          expect(made).toEqual(rule.made);
        }
        const held = await Promise.all(taken.map(letterOf));
        expect(held).toEqual(starts.map(([name]) => name));
      }),
      {
        numRuns: 10,
        reach: {
          enters: (starts) => {
            const names = starts.map(([name]) => name);
            const { made } = kept(starts);
            /** For each start that made a copy again, the hours nobody had taken that one. */
            const again = names.flatMap((name, index) => {
              const before = names.lastIndexOf(name, index - 1);
              const removed = index > 0 && before !== -1 && made[index] === true;
              return removed ? [hoursOf(starts.slice(before + 1, index + 1))] : [];
            });
            const large = names.some((name, index) => name === "h" && names[index + 1] === "h");
            return [
              ...(again.some((hours) => hours <= 24)
                ? ["a copy removed for room is wanted again"]
                : []),
              ...(again.some((hours) => hours > 24)
                ? ["a copy unused for a day is wanted again"]
                : []),
              ...(large ? ["a copy larger than the room is wanted twice"] : []),
            ];
          },
          cases: {
            "a copy removed for room is wanted again": [
              ["a", "b", "a", "c", "d", "e", "f", "b"].map((name): Start => [name, 1]),
            ],
            "a copy unused for a day is wanted again": [
              [
                ["a", 1],
                ["b", 1],
                ["a", 23.5],
                ["c", 1],
                ["a", 1],
                ["b", 1],
              ],
            ],
            "a copy larger than the room is wanted twice": [
              ["a", "h", "h", "b"].map((name): Start => [name, 1]),
            ],
          },
        },
      },
    );
  });
});
