/**
 * The folder of kept copies, with a line of text for a copy, so no case needs
 * Docker. A maker that is killed is a process of its own.
 */
import { describe, expect, setSystemTime, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { array, asyncProperty, boolean, constantFrom, record } from "fast-check";

import { heldCopy, type Inputs, nameFor } from "../kept-copies.ts";
import { check } from "../property.ts";
import { heard } from "./proc-reading.ts";
import { scratch } from "./tree.ts";

const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const CHILD = join(import.meta.dir, "kept-copies-child.ts");

/** The copy `name`, whose text is its name, and whether it had to be made. */
async function copyOf(folder: string, name: string) {
  let made = false;
  const copy = await heldCopy({ folder, what: name, name: async () => name }, async (path) => {
    made = true;
    await writeFile(path, name);
  });
  return { copy, made };
}

function child(folder: string, text: string, stop = "", inside: readonly string[] = []) {
  const running = Bun.spawn([...inside, process.execPath, CHILD, folder, text, stop], {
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

describe("the name of a copy", () => {
  /** Two checkouts with the same files, and what a run in the first one names. */
  async function inputs(): Promise<{ one: string; two: string; given: Inputs }> {
    const root = await scratch();
    const [one, two] = [join(root, "one"), join(root, "two")];
    for (const checkout of [one, two]) {
      await mkdir(join(checkout, "migrations", "a"), { recursive: true });
      await writeFile(join(checkout, "server.cnf"), "[mysqld]\n");
      await writeFile(join(checkout, "seed.sql"), "insert\n");
      await writeFile(join(checkout, "migrations", "a", "1.sql"), "create\n");
    }
    const given: Inputs = {
      image: "sha256:aa",
      command: ["server", "--mode=a"],
      env: { PASSWORD: "x", USER: "y" },
      files: { "/etc/server.cnf": join(one, "server.cnf") },
      data: "/data",
      from: ["seed 1", { path: join(one, "seed.sql") }, { path: join(one, "migrations") }],
    };
    return { one, two, given };
  }

  // Kills an input left out of the name, one per row, and a file that counts by its path.
  test.each<[string, (one: string) => Partial<Inputs>, Readonly<Record<string, string>>]>([
    ["the image", () => ({ image: "sha256:ab" }), {}],
    ["the command", () => ({ command: ["server", "--mode=b"] }), {}],
    ["where one argument ends", () => ({ command: ["server --mode=a"] }), {}],
    ["a variable", () => ({ env: { PASSWORD: "z", USER: "y" } }), {}],
    ["the data folder", () => ({ data: "/other" }), {}],
    ["a text", () => ({ from: ["seed 2"] }), {}],
    ["where a file is mounted", (one) => ({ files: { "/b": join(one, "server.cnf") } }), {}],
    ["a mounted file's content", () => ({}), { "server.cnf": "[mysqld]\nport=1\n" }],
    ["a file's content", () => ({}), { "seed.sql": "insert more\n" }],
    ["the content of a file in a folder", () => ({}), { "migrations/a/1.sql": "drop\n" }],
    ["a new file in a folder", () => ({}), { "migrations/a/2.sql": "" }],
  ])("is another one once %s differs", async (_, change, written) => {
    const { one, given } = await inputs();
    const before = await nameFor(given);
    for (const [path, text] of Object.entries(written)) await writeFile(join(one, path), text);
    expect(await nameFor({ ...given, ...change(one) })).not.toBe(before);
  });

  test("is the same for another checkout with the same files, in whatever order its variables are", async () => {
    const { two, given } = await inputs();
    const other: Inputs = {
      ...given,
      env: { USER: "y", PASSWORD: "x" },
      files: { "/etc/server.cnf": join(two, "server.cnf") },
      from: ["seed 1", { path: join(two, "seed.sql") }, { path: join(two, "migrations") }],
    };
    expect(await nameFor(other)).toBe(await nameFor(given));
  });
});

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
      expect(await readdir(folder)).toEqual(["x.copy"]);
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
    expect(await readdir(folder)).toEqual(["y.copy"]);
  });

  // The second process says that it waits only once it has met the lock of the
  // first, which is held until then. Kills two makers at once, and a wait
  // nobody is told about.
  test("is made once by processes that start together, and the other one says that it waits", async () => {
    const folder = await scratch();
    const filled = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const first = heldCopy({ folder, what: "x", name: async () => "x" }, async (path) => {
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
    expect(await readdir(folder)).toEqual(["x.copy"]);
  });

  // Kills a copy that is kept under the name of inputs it was not built from.
  test("is this run's alone where its inputs changed meanwhile", async () => {
    const folder = await scratch();
    let name = "before";
    const copy = await heldCopy({ folder, what: "x", name: async () => name }, async (path) => {
      await writeFile(path, "made");
      name = "after";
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

describe("the copies a folder keeps", () => {
  interface Start {
    readonly name: string;
    /** Whether this start goes on until the end of the sequence. */
    readonly stays: boolean;
  }
  const start = (name: string, stays = false): Start => ({ name, stays });

  /** What the folder holds by the rule: the five of last use, and any that a run is starting from. */
  function kept(starts: readonly Start[]) {
    let names: string[] = [];
    const held = new Set<string>();
    const made: boolean[] = [];
    const spared: boolean[] = [];
    for (const { name, stays } of starts) {
      made.push(!names.includes(name));
      const others = names.filter((each) => each !== name);
      const surplus = names.includes(name) ? [] : others.slice(4);
      spared.push(surplus.some((each) => held.has(each)));
      names = [name, ...others.filter((each) => !surplus.includes(each) || held.has(each))];
      if (stays) held.add(name);
    }
    return { names: names.toSorted(), made, spared };
  }

  // Against a model that keeps the names in order of use. A run's clock is an
  // hour further at every start, all in the past, since the files' own times are
  // the kernel's. The generator decides the order of whole starts and which of
  // them overlap; the steps inside one are the cases above. Kills an order of
  // making rather than of use, a limit off by one, and a held copy removed.
  test("are the five of last use, and any that a run is starting from", async () => {
    using _ = { [Symbol.dispose]: () => void setSystemTime() };
    await check(
      asyncProperty(
        array(record({ name: constantFrom(...NAMES), stays: boolean() }), { maxLength: 16 }),
        async (starts) => {
          const folder = await scratch();
          const now = Date.now();
          await using staying = new AsyncDisposableStack();
          const made: boolean[] = [];
          for (const [index, { name, stays }] of starts.entries()) {
            const got = await copyOf(folder, name);
            made.push(got.made);
            expect(await readFile(got.copy.path, "utf8")).toBe(name);
            setSystemTime(now - (starts.length - index) * 3_600_000);
            await got.copy.used();
            setSystemTime();
            if (stays) staying.use(got.copy);
            else await got.copy[Symbol.asyncDispose]();
            const files = await readdir(folder);
            const copies = files.filter((file) => file.endsWith(".copy"));
            const rule = kept(starts.slice(0, index + 1));
            expect(copies.toSorted()).toEqual(rule.names.map((each) => `${each}.copy`));
            expect(made).toEqual(rule.made);
          }
        },
      ),
      {
        numRuns: 10,
        reach: {
          enters: (starts) => {
            const { made, spared } = kept(starts);
            const again = starts.some(
              ({ name }, index) =>
                made[index] === true && starts.slice(0, index).some((each) => each.name === name),
            );
            return [
              ...(again ? ["a copy that was removed is wanted again"] : []),
              ...(spared.includes(true) ? ["a copy past the limit is being started from"] : []),
            ];
          },
          cases: {
            "a copy that was removed is wanted again": [
              ["a", "b", "a", "c", "d", "e", "f", "b"].map((name) => start(name)),
            ],
            "a copy past the limit is being started from": [
              [start("a", true), ...NAMES.slice(1, 7).map((name) => start(name))],
            ],
          },
        },
      },
    );
  });
});
