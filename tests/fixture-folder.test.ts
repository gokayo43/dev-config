/**
 * The folder the fixtures lie in, observed from outside: each case starts a run
 * of its own over a test file it writes, with a folder of that run's own, and
 * reads what is left in it. From inside, the run that would have to report a
 * forgotten fixture is the one that reports it.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { heard } from "./proc-reading.ts";
import { FIXTURES, FOLDER_VARIABLE, materialise, SPAWNED_CASE_MS } from "./tree.ts";

const HERE = join(import.meta.dir, "..");

/** A test file of one case, whose body is `body`. */
function holding(body: string): string {
  return `
import { expect, test } from "bun:test";
import { materialise } from ${JSON.stringify(join(HERE, "tests", "tree.ts"))};

test("a case", async () => {
  ${body}
});
`;
}

/** A run of the test file at `file` whose fixtures lie in `folder`. */
function starts(file: string, folder: string) {
  return Bun.spawn([process.execPath, "test", "--timeout", `${SPAWNED_CASE_MS}`, file], {
    cwd: HERE,
    env: { ...plainly(process.env), [FOLDER_VARIABLE]: folder },
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** The same run to its end: its exit status and what it said. */
async function runs(file: string, folder: string): Promise<{ code: number; said: string }> {
  const proc = starts(file, folder);
  const [out, bad] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, said: `${out}\n${bad}` };
}

describe("the folder a run's fixtures lie in", () => {
  // The likeliest wrong implementation checks nothing at the end, which is how
  // a suite came to leave a folder behind for nearly every case it ran.
  test("a case that forgets `await using` turns the run red, naming what it left", async () => {
    await using repo = await materialise({
      "forgetful.test.ts": holding(`await materialise({ "a.txt": "a" });`),
    });
    const folder = join(repo.root, "fixtures");

    const { code, said } = await runs(join(repo.root, "forgetful.test.ts"), folder);

    expect(said).toContain("1 pass");
    expect(said).toContain(
      `this run left forgetful-0 in ${folder}, each named after the test file that made it: hold a fixture with \`await using\``,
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

    const { code, said } = await runs(join(repo.root, "failing.test.ts"), folder);

    expect(said).toContain("1 fail\n");
    expect(said).not.toContain("this run left");
    expect(code).toBe(1);
    expect(await readdir(folder)).toEqual([]);
  });

  // Killed outright, a run deletes nothing. The wrong implementations clear only
  // the names they derive again, which another file's run never does, or stop at
  // a folder that nobody may write in, as a build leaves one.
  test("what a killed run left is gone after the next one, whatever file that runs", async () => {
    await using repo = await materialise({
      "killed.test.ts": holding(
        `const repo = await materialise({ "a.txt": "a", "cache/b.txt": "b" });
  await Bun.$\`chmod 555 \${repo.root}/cache\`;
  console.log("made");
  await Bun.sleep(${SPAWNED_CASE_MS});`,
      ),
      "next.test.ts": holding(`await using _repo = await materialise({ "a.txt": "a" });`),
    });
    const folder = join(repo.root, "fixtures");
    const killed = starts(join(repo.root, "killed.test.ts"), folder);
    try {
      await heard(killed.stdout, 2);
    } finally {
      killed.kill("SIGKILL");
      await killed.exited;
    }
    expect(await readdir(folder)).toContain("killed-0");

    const { code, said } = await runs(join(repo.root, "next.test.ts"), folder);

    expect(code, said).toBe(0);
    expect(await readdir(folder)).toEqual([]);
  });

  // The wrong implementation clears whatever it finds, and what it finds is what
  // the run beside it is reading.
  test("a run started beside a live one is refused, and the live one keeps its fixtures", async () => {
    await using repo = await materialise({
      "second.test.ts": holding(`await using _repo = await materialise({ "a.txt": "a" });`),
    });

    const { code, said } = await runs(join(repo.root, "second.test.ts"), FIXTURES);

    expect(said).toContain(`process ${process.pid}`);
    expect(code).toBe(1);
    expect(existsSync(join(repo.root, "second.test.ts"))).toBe(true);
  });
});
