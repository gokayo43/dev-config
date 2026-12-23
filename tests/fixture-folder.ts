/**
 * Takes the folder this run's fixtures lie in, before the first test file
 * loads, and gives it back after the last case. `bunfig.toml` names this module
 * as a preload, whose own `afterAll` bun runs once, at the end of the whole run
 * (probed, bun 1.4.4).
 */
import { afterAll } from "bun:test";

import { giveBack, takeFolder } from "./leftovers.ts";

await takeFolder();

afterAll(giveBack);
