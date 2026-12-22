/**
 * A process that starts a Redis for `run-container.test.ts`, its scratch folder
 * `argv[2]` and the socket's path in the container `argv[3]`, and says the
 * container's name, its socket and the run's folder, for the cases that kill it.
 * It ends by itself, disposing of nothing, once its stdin closes, ready or not,
 * so it and its container never outlive the suite. The `sh` is a command it
 * started that outlives it, and that must keep neither the container nor the
 * folder's lock. It says the number of that last, and it ends with the suite.
 */
import { startRunContainer } from "../run-container.ts";
import { REDIS } from "./run-container-fixture.ts";

let ready = false;
const closed = Bun.stdin.text().then(() => {
  if (!ready) process.exit(1);
});
const [scratch = "", inside = REDIS.socket] = process.argv.slice(2);
const { name, socket, folder } = await startRunContainer({ ...REDIS, socket: inside, scratch });
ready = true;
const outliving = Bun.spawn(
  ["sh", "-c", 'while kill -0 "$1"; do sleep 0.1; done', "sh", `${process.ppid}`],
  { stdio: ["ignore", "ignore", "ignore"], detached: true },
);
outliving.unref();
process.stdout.write(`${name} ${socket} ${folder} ${outliving.pid}\n`);
await closed;
