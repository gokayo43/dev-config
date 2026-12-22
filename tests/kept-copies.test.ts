/**
 * The folder of kept copies, with a line of text for a copy, so no case needs
 * Docker. A maker that is killed is a process of its own.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { array, asyncProperty, constantFrom } from "fast-check";

import { heldCopy } from "../kept-copies.ts";
import { check } from "../property.ts";
import { heard, reaches } from "./proc-reading.ts";
import { scratch } from "./tree.ts";

const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const CHILD = join(import.meta.dir, "kept-copies-child.ts");

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const fileOf = (text: string) => `${hashOf(text)}.copy`;

/** The copy of `text`, which it holds, and whether it had to be made. */
async function copyOf(folder: string, text: string) {
  let made = false;
  const copy = await heldCopy(
    { folder, what: text, name: async () => hashOf(text) },
    async (path) => {
      made = true;
      await writeFile(path, text);
    },
  );
  return { copy, made };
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

describe("a copy that is being made", () => {
  // Kills a maker that fills the kept file itself, a lock that outlives its
  // holder, and a dead maker's file that nothing removes.
  test.each(["ha", "half and the rest"])(
    "is never handed to a later run where its maker was killed having written %p",
    async (written) => {
      const folder = await scratch();
      await using maker = child(folder, written, "stop");
      expect(await heard(maker.running.stdout, 1)).toEqual(["made"]);
      maker.running.kill("SIGKILL");
      await maker.running.exited;

      const { copy, made } = await copyOf(folder, "x");
      expect(made).toBe(true);
      expect(await readFile(copy.path, "utf8")).toBe("x");
      await copy[Symbol.asyncDispose]();
      expect(await readdir(folder)).toEqual([fileOf("x")]);
    },
  );

  // A dead maker of a copy that nobody asks for again. Kills a clean-up that
  // looks only at the files of the copy being made.
  test("leaves nothing of a killed maker once a run makes another copy", async () => {
    const folder = await scratch();
    await using maker = child(folder, "ha", "stop");
    await heard(maker.running.stdout, 1);
    maker.running.kill("SIGKILL");
    await maker.running.exited;
    const { copy } = await copyOf(folder, "y");
    await copy[Symbol.asyncDispose]();
    expect(await readdir(folder)).toEqual([fileOf("y")]);
  });

  // The second process says that it waits only once it has met the lock of the
  // first, which is held until then. Kills two makers at once, and a wait
  // nobody is told about.
  test("is made once by processes that start together, and the other one says that it waits", async () => {
    const folder = await scratch();
    const filled = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const first = heldCopy({ folder, what: "x", name: async () => hashOf("x") }, async (path) => {
      await writeFile(path, "of the first");
      filled.resolve();
      await go.promise;
    });
    await filled.promise;
    await using second = child(folder, "of the second");
    expect(await heard(second.running.stderr, 1)).toEqual([
      "Waiting for another run, which is building x",
    ]);
    go.resolve();
    await (await first)[Symbol.asyncDispose]();
    expect(await new Response(second.running.stdout).text()).toBe("of the first\n");
    expect(await readdir(folder)).toEqual([fileOf("x")]);
  });

  // The first maker keeps nothing, and a second one, of the same process, is at
  // work before the waiter looks again. Kills a waiter that queues for its own
  // turn, one that takes the second turn for the first, and one that then builds
  // under the lock while others wait for it.
  test("costs a run one wait at most, whatever comes of the maker it waited for", async () => {
    const folder = await scratch();
    const maker = (name: () => Promise<string>) => {
      const filled = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      const done = heldCopy({ folder, what: "x", name }, async (path) => {
        await writeFile(path, "of a maker");
        filled.resolve();
        await go.promise;
      });
      return { filled: filled.promise, go: go.resolve, done };
    };
    let name = hashOf("x");
    const first = maker(async () => name);
    await first.filled;
    await using waiter = child(folder, "of the waiter");
    const [waits, refused] = waiter.running.stderr.tee();
    await heard(waits, 1);
    waiter.running.kill("SIGSTOP");
    await reaches(waiter.running.pid, "T");
    name = hashOf("changed");
    first.go();
    await (await first.done)[Symbol.asyncDispose]();
    const second = maker(async () => hashOf("x"));
    await second.filled;

    waiter.running.kill("SIGCONT");
    expect(await waiter.running.exited).toBe(1);
    expect(await new Response(waiter.running.stdout).text()).toBe("");
    expect(await new Response(refused).text()).toMatch(
      /^CannotKeep: the run it waited for kept nothing/m,
    );
    second.go();
    await (await second.done)[Symbol.asyncDispose]();
    expect(await readdir(folder)).toEqual([fileOf("x")]);
  });

  // Kills a copy that is kept under the name of inputs it was not built from.
  test("is this run's alone where its inputs changed meanwhile", async () => {
    const folder = await scratch();
    let name = hashOf("before");
    const copy = await heldCopy({ folder, what: "x", name: async () => name }, async (path) => {
      await writeFile(path, "made");
      name = hashOf("after");
    });
    expect(await readFile(copy.path, "utf8")).toBe("made");
    await copy[Symbol.asyncDispose]();
    expect(await readdir(folder)).toEqual([]);
  });
});

// A caller goes on without the copy after `CannotKeep` and after no other error.
// Only a mount is read-only to every user, so the process has one of its own.
// Kills a clean-up of a file that was never made, whose own refusal hides that.
test("a folder on a read-only disk is refused as one that cannot keep a copy", async () => {
  const folder = await scratch();
  const readOnly = ["bwrap", "--dev-bind", "/", "/", "--ro-bind", folder, folder, "--"];
  await using refused = child(folder, "text", "", readOnly);
  const said = await new Response(refused.running.stderr).text();
  expect(await refused.running.exited).toBe(1);
  expect(said).toMatch(/^CannotKeep: EROFS/m);
});

// Names of others, some one letter short of this module's own. Kills a file
// recognised by its ending alone, as a copy, a lock or a run's own.
test("a folder's other files are left alone", async () => {
  const folder = await scratch();
  const short = "a".repeat(63);
  const foreign = [
    "bun.lock",
    "Cargo.lock",
    `${short}.lock`,
    `${short}.copy`,
    `${hashOf("x")}.copy.bak`,
    ...["1", "2", "3", "4", "5", "6", "7"].map((each) => `${each}.copy`),
    `${short}.${crypto.randomUUID()}.1.1.00000000.run`,
  ];
  for (const file of foreign) await writeFile(join(folder, file), "of another");
  const { copy } = await copyOf(folder, "x");
  await copy[Symbol.asyncDispose]();
  expect((await readdir(folder)).toSorted()).toEqual([...foreign, fileOf("x")].toSorted());
});

describe("the copies a folder keeps", () => {
  /** What the folder holds by the rule, newest use first, and which starts had to make their copy. */
  function kept(starts: readonly string[]) {
    let names: string[] = [];
    const made: boolean[] = [];
    for (const name of starts) {
      made.push(!names.includes(name));
      names = [name, ...names.filter((each) => each !== name)].slice(0, 5);
    }
    return { names, made };
  }

  // Against a model that keeps the names in order of use. The clock is an hour
  // further at every start, all in the past, since the files' own times are the
  // kernel's. The generator decides the order of the starts, each of which goes
  // on until the last one; the steps inside one are the cases above. Kills an
  // order of making rather than of use, a use that nothing marks, a limit off by
  // one, and a run that loses its copy once the kept one is removed.
  test("are the five that a run took last, and a removed one stays with the runs that took it", async () => {
    using _ = { [Symbol.dispose]: () => void setSystemTime() };
    await check(
      asyncProperty(array(constantFrom(...NAMES), { maxLength: 16 }), async (starts) => {
        const folder = await scratch();
        const now = Date.now();
        await using staying = new AsyncDisposableStack();
        const made: boolean[] = [];
        const taken: string[] = [];
        for (const [index, name] of starts.entries()) {
          setSystemTime(now - (starts.length - index) * 3_600_000);
          const got = await copyOf(folder, name);
          setSystemTime();
          made.push(got.made);
          taken.push(staying.use(got.copy).path);
          const copies = (await readdir(folder)).filter((file) => file.endsWith(".copy"));
          const rule = kept(starts.slice(0, index + 1));
          expect(copies.toSorted()).toEqual(rule.names.map(fileOf).toSorted());
          expect(made).toEqual(rule.made);
        }
        const held = await Promise.all(taken.map(async (path) => await readFile(path, "utf8")));
        expect(held).toEqual(starts);
      }),
      {
        numRuns: 10,
        reach: {
          enters: (starts) => {
            const { made } = kept(starts);
            const again = starts.some(
              (name, index) => made[index] === true && starts.indexOf(name) < index,
            );
            return again ? ["a copy that was removed is wanted again"] : [];
          },
          cases: {
            "a copy that was removed is wanted again": [["a", "b", "a", "c", "d", "e", "f", "b"]],
          },
        },
      },
    );
  });
});
