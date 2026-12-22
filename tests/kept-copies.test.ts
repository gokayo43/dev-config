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
import { heard } from "./proc-reading.ts";
import { scratch } from "./tree.ts";

const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const CHILD = join(import.meta.dir, "kept-copies-child.ts");

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const fileOf = (text: string) => `${hashOf(text)}.copy`;
const HOUR_MS = 3_600_000;

async function copiesIn(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((file) => file.endsWith(".copy")).toSorted();
}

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
  // Kills a maker that fills the kept file itself.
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
      expect(await copiesIn(folder)).toEqual([fileOf("x")]);
    },
  );

  // The second build comes while the first maker may still be alive, the third
  // an hour later. Kills a clean-up that looks only at the files of the copy
  // being made, one that takes the file of a run at work, and none at all.
  test("leaves its file to a killed maker for an hour, and no longer", async () => {
    using _ = { [Symbol.dispose]: () => void setSystemTime() };
    const folder = await scratch();
    await using maker = child(folder, "ha", "stop");
    await heard(maker.running.stdout, 1);
    maker.running.kill("SIGKILL");
    await maker.running.exited;
    const left = await readdir(folder);
    expect(left).toHaveLength(1);

    const { copy: soon } = await copyOf(folder, "y");
    await soon[Symbol.asyncDispose]();
    expect((await readdir(folder)).toSorted()).toEqual([...left, fileOf("y")].toSorted());

    setSystemTime(Date.now() + HOUR_MS + 60_000);
    const { copy: later } = await copyOf(folder, "z");
    await later[Symbol.asyncDispose]();
    expect((await readdir(folder)).toSorted()).toEqual([fileOf("y"), fileOf("z")].toSorted());
  });

  // Both have found no copy before either is done. Kills a run that fails or
  // replaces the kept copy where another one was first, and one that waits.
  test("is each run's own where two make it at once, and the first one done keeps it", async () => {
    const folder = await scratch();
    const filled = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const late = heldCopy({ folder, what: "x", name: async () => hashOf("x") }, async (path) => {
      await writeFile(path, "of the late one");
      filled.resolve();
      await go.promise;
    });
    await filled.promise;
    await using early = child(folder, "of the early one");
    expect(await new Response(early.running.stdout).text()).toBe("made\nof the early one\n");
    go.resolve();
    const held = await late;
    expect(await readFile(held.path, "utf8")).toBe("of the late one");
    await held[Symbol.asyncDispose]();
    expect(await readdir(folder)).toEqual([fileOf("x")]);
    expect(await readFile(join(folder, fileOf("x")), "utf8")).toBe("of the early one");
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
// recognised by its ending alone, as a copy or as a run's own.
test("a folder's other files are left alone", async () => {
  using _ = { [Symbol.dispose]: () => void setSystemTime() };
  const folder = await scratch();
  const short = "a".repeat(63);
  const foreign = [
    `${short}.copy`,
    `${hashOf("x")}.copy.bak`,
    ...["1", "2", "3", "4", "5", "6", "7"].map((each) => `${each}.copy`),
    `${short}.${"0".repeat(16)}.run`,
    `${hashOf("x")}.run`,
  ];
  for (const file of foreign) await writeFile(join(folder, file), "of another");
  setSystemTime(Date.now() + 2 * HOUR_MS);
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
          setSystemTime(now - (starts.length - index) * HOUR_MS);
          const got = await copyOf(folder, name);
          setSystemTime();
          made.push(got.made);
          taken.push(staying.use(got.copy).path);
          const rule = kept(starts.slice(0, index + 1));
          expect(await copiesIn(folder)).toEqual(rule.names.map(fileOf).toSorted());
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
