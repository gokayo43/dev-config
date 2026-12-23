/** The folder the fixtures lie in, observed from outside: `tests/spawned-run.ts`. */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { FIXTURES, FOLDER_VARIABLE } from "./leftovers.ts";
import { fixturesIn, HERE, holding, imported, killed, runs, waiting } from "./spawned-run.ts";
import { materialise } from "./tree.ts";

const MAKES_ONE = holding(`await using _repo = await materialise({ "a.txt": "a" });`);

describe("the folder a run's fixtures lie in", () => {
  // The likeliest wrong implementation checks nothing at the end, which is how
  // a suite came to leave a folder behind for nearly every case it ran.
  test("a case that forgets `await using` turns the run red, naming what it left", async () => {
    await using repo = await materialise({
      "forgetful.test.ts": holding(`await materialise({ "a.txt": "a" });`),
    });
    const folder = join(repo.root, "fixtures");

    const { code, said } = await runs(folder, [join(repo.root, "forgetful.test.ts")]);

    expect(said).toContain("1 pass");
    expect(said).toContain(
      `this run left forgetful-0, each named in ${folder} after the test file that made it: hold a fixture with \`await using\``,
    );
    expect(code).toBe(1);
  });

  // The wrong implementation deletes at the end of the case's own body, which a
  // failed assertion never reaches.
  test("a case that holds its fixture leaves nothing, also when it fails", async () => {
    await using repo = await materialise({
      "failing.test.ts": holding(
        `await using repo = await materialise({ "a.txt": "a" });
  expect(await Bun.file(repo.root + "/a.txt").text()).toBe("b");`,
      ),
    });
    const folder = join(repo.root, "fixtures");

    const { code, said } = await runs(folder, [join(repo.root, "failing.test.ts")]);

    expect(said).toContain("1 fail\n");
    expect(said).not.toContain("this run left");
    expect(code).toBe(1);
    expect(await fixturesIn(folder)).toEqual([]);
  });

  // Killed outright, a run deletes nothing. The wrong implementations clear only
  // the names they derive again, which another file's run never does, or stop at
  // a folder that nobody may write in, as a build leaves one.
  test("what a killed run left is gone after the next one, whatever file that runs", async () => {
    await using repo = await materialise({
      "killed.test.ts": waiting(
        `const repo = await materialise({ "a.txt": "a", "cache/b.txt": "b" });
  await Bun.$\`chmod 555 \${repo.root}/cache\`;`,
        `"made"`,
      ),
      "next.test.ts": MAKES_ONE,
    });
    const folder = join(repo.root, "fixtures");
    await killed(folder, join(repo.root, "killed.test.ts"));
    expect(await fixturesIn(folder)).toEqual(["killed-0"]);

    const { code, said } = await runs(folder, [join(repo.root, "next.test.ts")]);

    expect(code, said).toBe(0);
    expect(await fixturesIn(folder)).toEqual([]);
  });

  // The wrong implementation clears whatever it finds, and what it finds is what
  // the run beside it is reading. The refusal that said to delete the lock had
  // its reader do the same by hand.
  test("a run started beside a live one is refused, and the live one keeps its fixtures", async () => {
    await using repo = await materialise({ "second.test.ts": MAKES_ONE });

    const { code, said } = await runs(FIXTURES, [join(repo.root, "second.test.ts")]);

    expect(said).toContain(
      `is held by process ${process.pid}, which was still running after a wait of 0ms: wait until it has ended, or stop it.`,
    );
    expect(code).toBe(1);
    expect(existsSync(join(repo.root, "second.test.ts"))).toBe(true);
  });

  // The wrong implementation empties whatever folder the variable names, which
  // for a variable set by mistake is somebody's own.
  test("a folder that holds files of somebody else is refused, and they stay", async () => {
    await using repo = await materialise({
      "run.test.ts": MAKES_ONE,
      "theirs/notes/thesis.txt": "a year's work",
      "theirs/todo.txt": "milk",
    });
    const folder = join(repo.root, "theirs");

    const { code, said } = await runs(folder, [join(repo.root, "run.test.ts")]);

    expect(said).toContain(
      `${folder} holds files this suite did not make, notes, todo.txt, and a run deletes everything in its folder: none was deleted. Empty the folder yourself, or name another in ${FOLDER_VARIABLE}.`,
    );
    expect(code).toBe(1);
    expect((await readdir(folder)).toSorted()).toEqual(["notes", "todo.txt"]);
    expect(await Bun.file(join(folder, "notes/thesis.txt")).text()).toBe("a year's work");
  });
});

// Bun reads `bunfig.toml`, and so the preloads, only in the directory it is
// started in.
describe("a run that loaded none of the preloads", () => {
  // The wrong implementation makes the fixture all the same, in a folder nobody
  // cleared or checks, beside a run that may hold it.
  test("makes no fixture, and is told where to start", async () => {
    await using repo = await materialise({ "stray.test.ts": MAKES_ONE });
    const folder = join(repo.root, "fixtures");

    const { code, said } = await runs(folder, [join(repo.root, "stray.test.ts")], {
      cwd: join(HERE, "tests"),
    });

    expect(said).toContain(
      `this run does not hold ${folder}, where its fixtures would lie: start \`bun test\` in ${HERE}`,
    );
    expect(code).toBe(1);
    expect(existsSync(folder)).toBe(false);
  });

  // The wrong implementation leaves the ceiling to the preload, and git in the
  // folder then answers for the checkout around it.
  test("still keeps git in the folder from finding the checkout around it", async () => {
    await using repo = await materialise({
      "fixtures/a/b.txt": "b",
      "stray.test.ts": holding(
        `const git = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
    cwd: FIXTURES + "/a",
    env: process.env,
    stderr: "pipe",
  });
  expect(git.stderr.toString()).toContain("not a git repository");`,
        // For what loading it does: Bun leaves out an import whose names nothing uses.
        `import ${JSON.stringify(join(HERE, "tests", "tree.ts"))};`,
        imported("FIXTURES", "leftovers.ts"),
      ),
    });

    const { code, said } = await runs(
      join(repo.root, "fixtures"),
      [join(repo.root, "stray.test.ts")],
      { cwd: join(HERE, "tests") },
    );

    expect(code, said).toBe(0);
  });
});

// A database a gate builds is named after its fixture's path, and is found again
// only by the run that gives that path again. The wrong implementations count
// over the whole run, where a file's names depend on the files before it, or
// from nothing in every case, where two cases share a folder.
test("a test file's fixtures are counted from 0 whichever files run beside it, no two alike", async () => {
  const twice = `${holding(`await using one = await materialise({});
  await using other = await materialise({});
  console.log("made " + one.root + "\\nmade " + other.root);`)}
test("another case", async () => {
  await using third = await materialise({});
  console.log("made " + third.root);
});
`;
  await using repo = await materialise({ "one.test.ts": twice, "other.test.ts": twice });
  const folder = join(repo.root, "fixtures");

  const { code, said } = await runs(
    folder,
    ["one", "other"].map((name) => join(repo.root, `${name}.test.ts`)),
  );

  expect(code, said).toBe(0);
  const made = [...said.matchAll(/^made (.*)$/gmu)].map(([, root = ""]) => root);
  expect(made.toSorted()).toEqual(
    ["one-0", "one-1", "one-2", "other-0", "other-1", "other-2"].map((name) => join(folder, name)),
  );
});
