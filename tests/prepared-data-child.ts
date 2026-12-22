/**
 * A process that starts a Redis on prepared data for `prepared-data.test.ts`,
 * its scratch folder `argv[2]` and the folder of the copies `argv[3]`. It says
 * `building` where it has to build the data, and stops there for good where
 * `argv[4]` is `stop`. Once it is ready it says what the server holds. It ends,
 * and its container with it, once its stdin closes.
 */
import { startRunContainer } from "../run-container.ts";
import { asked, PREPARED_REDIS } from "./run-container-fixture.ts";

const [scratch = "", folder = "", stop = ""] = process.argv.slice(2);

void Bun.stdin.text().then(() => process.exit());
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
