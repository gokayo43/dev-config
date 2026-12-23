/**
 * Takes the folder this run's fixtures lie in, before the first test file
 * loads, and gives it back after the last case. `bunfig.toml` names this module
 * as a preload, whose own `afterAll` bun runs once, at the end of the whole run
 * (probed, bun 1.4.4).
 */
import { afterAll } from "bun:test";

import { FIXTURES, giveBack, takeFolder } from "./leftovers.ts";

await takeFolder();

afterAll(async () => {
  const left = await giveBack();
  if (left.length === 0) return;
  throw new Error(
    `this run left ${left.join(", ")}, each named in ${FIXTURES} after the test file that made it: hold a fixture with \`await using\`, as in \`await using repo = await materialise(tree)\`, and it is deleted when the case ends, unless the case timed out`,
  );
});
