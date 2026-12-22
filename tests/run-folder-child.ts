/**
 * A process that makes a run's folder for `run-container.test.ts`, under Bun or
 * Node, says its path, and lives until it is killed or its stdin closes. It
 * disposes of nothing.
 */
import { text } from "node:stream/consumers";

import { runFolder } from "../run-folder.ts";

const { path } = await runFolder("s/db.sock");
process.stdout.write(`${path}\n`);
await text(process.stdin);
