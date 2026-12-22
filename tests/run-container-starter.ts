/**
 * A process that starts a Redis for `run-container.test.ts`, its scratch folder
 * `argv[2]`, and says the container's id and the folder of its socket, for the
 * cases that kill it. It ends by itself, disposing of nothing, once its stdin
 * closes, ready or not, so it and its container never outlive the suite. The
 * `cat` is a command it started that outlives it, and that must not keep the
 * container.
 */
import { startRunContainer } from "../run-container.ts";
import { REDIS } from "./run-container-fixture.ts";

let ready = false;
const closed = Bun.stdin.text().then(() => {
  if (!ready) process.exit(1);
});
const { id, sockets } = await startRunContainer({ ...REDIS, scratch: process.argv[2] ?? "" });
ready = true;
Bun.spawn(["cat"], { stdin: "inherit", stdout: "ignore", detached: true }).unref();
process.stdout.write(`${id} ${sockets}\n`);
await closed;
