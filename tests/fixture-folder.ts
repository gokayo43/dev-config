/**
 * The folder this run's fixtures lie in, cleared before the first test file
 * loads and checked after the last case. `bunfig.toml` names this module as a
 * preload, whose own `afterAll` bun runs once, at the end of the whole run
 * (probed, bun 1.4.4); `tests/fixture-folder.test.ts` grades it from outside.
 */
import { afterAll } from "bun:test";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

import { lock } from "../file-lock.ts";
import { FIXTURES, remove } from "./tree.ts";

/** What the names of the lock and of its own files begin with, and no fixture's name does. */
const LOCK = ".lock";

async function fixtures(): Promise<string[]> {
  return (await readdir(FIXTURES)).filter((name) => !name.startsWith(LOCK));
}

// A fixture that is no repository stands in this one, and git looks upwards for
// one: with nothing in its way it would read this checkout, or commit to it.
process.env["GIT_CEILING_DIRECTORIES"] = FIXTURES;

await mkdir(FIXTURES, { recursive: true });
// Held for as long as the run lives, so what lies here now belongs to no run
// that is still going: a second one started beside this one is refused.
const held = await lock(join(FIXTURES, LOCK), 0);
for (const name of await fixtures()) await remove(join(FIXTURES, name));

afterAll(async () => {
  const left = await fixtures();
  await held[Symbol.asyncDispose]();
  if (left.length === 0) return;
  throw new Error(
    `this run left ${left.toSorted().join(", ")} in ${FIXTURES}, each named after the test file that made it: hold a fixture with \`await using\`, as in \`await using repo = await materialise(tree)\`, and it is deleted when the case ends, unless the case timed out`,
  );
});
