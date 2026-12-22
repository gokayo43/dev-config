/**
 * A process that starts a Redis for `run-container.test.ts`, its scratch folder
 * `argv[2]`, and says the container's id and the folder of its socket, for the
 * cases that kill it. It ends by itself, disposing of nothing, once its stdin
 * closes, ready or not, so it and its container never outlive the suite. The `cat` is a
 * command it started that outlives it, and that must not keep the container.
 */
import { join } from "node:path";
import { RedisClient } from "bun";

import { type RunContainerInput, startRunContainer } from "../run-container.ts";

/** Redis listens on its socket alone, which `--unixsocketperm` opens to other users than its own. */
export const REDIS = {
  image: "redis:7.0.15-alpine",
  sockets: "/run/sockets",
  command: [
    "redis-server",
    "--port",
    "0",
    "--unixsocket",
    "/run/sockets/redis.sock",
    "--unixsocketperm",
    "777",
  ],
  ready: redisAnswers,
} satisfies Omit<RunContainerInput, "scratch">;

export async function redisAnswers(sockets: string): Promise<void> {
  const client = new RedisClient(`redis+unix://${join(sockets, "redis.sock")}`, {
    autoReconnect: false,
    connectionTimeout: 2_000,
  });
  try {
    await client.send("PING", []);
  } finally {
    client.close();
  }
}

/** Waits until `reached` answers true, refused after ten seconds, which is the starter's contract; answers the milliseconds. */
export async function millisecondsUntil(reached: () => Promise<boolean>): Promise<number> {
  const from = performance.now();
  while (!(await reached())) {
    if (performance.now() - from > 10_000) throw new Error("not reached within 10 s");
    await Bun.sleep(100);
  }
  return Math.round(performance.now() - from);
}

if (import.meta.main) {
  let ready = false;
  const closed = Bun.stdin.text().then(() => {
    if (!ready) process.exit(1);
  });
  const { id, sockets } = await startRunContainer({ ...REDIS, scratch: process.argv[2] ?? "" });
  ready = true;
  Bun.spawn(["cat"], { stdin: "inherit", stdout: "ignore", detached: true }).unref();
  process.stdout.write(`${id} ${sockets}\n`);
  await closed;
}
