/**
 * A process that starts a Redis for `run-container.test.ts`, its scratch folder
 * `argv[2]` and the socket's path in the container `argv[3]`, and says the
 * container's name, its socket and the run's folder, for the cases that kill it.
 * It ends by itself, disposing of nothing, once its stdin closes, ready or not,
 * so it and its container never outlive the suite. The `cat` is a command it
 * started that outlives it, and that must not keep the container.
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
Bun.spawn(["cat"], { stdin: "inherit", stdout: "ignore", detached: true }).unref();
process.stdout.write(`${name} ${socket} ${folder}\n`);
await closed;
