/**
 * A process that starts a Redis on prepared data for `prepared-data.test.ts`,
 * its scratch folder `argv[2]` and the folder of the copies `argv[3]`. Under
 * Node it loads the built module, which is the one Node can load for a repo. It
 * says `building` where it builds the data, and stops there for good where
 * `argv[4]` is `stop`. Once it is ready it says what the server holds. It
 * disposes of nothing and ends by itself once its stdin closes, ready or not.
 * The `cat` is a command it started that outlives it, and that must not keep
 * the container.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";

import { asked, PREPARED_REDIS } from "./run-container-fixture.ts";

const { startRunContainer } =
  "Bun" in globalThis
    ? await import("../run-container.ts")
    : await import("../dist/run-container.js");

const [scratch = "", folder = "", stop = ""] = process.argv.slice(2);

let ready = false;
const closed = text(process.stdin).then(() => {
  if (!ready) process.exit(1);
});
const { socket } = await startRunContainer({
  ...PREPARED_REDIS,
  scratch,
  prepared: {
    data: "/data",
    from: [],
    folder,
    build: async (server) => {
      await asked(server, "SET", "built", "by the child");
      process.stdout.write("building\n");
      if (stop === "stop") await new Promise<never>(() => {});
    },
  },
});
process.stdout.write(`${await asked(socket, "GET", "built")}\n`);
ready = true;
const outliving = spawn("cat", { stdio: ["inherit", "ignore", "ignore"], detached: true });
outliving.unref();
await once(outliving, "spawn");
await closed;
