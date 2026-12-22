/**
 * A process that starts a Redis for `run-container.test.ts` and says its id and
 * port, for the case that kills it. It ends by itself, disposing of nothing,
 * once its stdin closes, so it and its container never outlive the suite. The
 * `cat` is a command it started that outlives it, and that must not keep the
 * container.
 */
import { RedisClient } from "bun";

import { type Address, startRunContainer } from "../run-container.ts";

export const REDIS = "redis:7.0.15-alpine";

export async function redisAnswers({ host, port }: Address): Promise<void> {
  const client = new RedisClient(`redis://${host}:${port}`, {
    autoReconnect: false,
    connectionTimeout: 2_000,
  });
  try {
    await client.send("PING", []);
  } finally {
    client.close();
  }
}

/** The milliseconds until `gone` answers true, refused after ten seconds, which is the starter's contract. */
export async function millisecondsUntil(gone: () => Promise<boolean>): Promise<number> {
  const from = performance.now();
  while (!(await gone())) {
    if (performance.now() - from > 10_000) throw new Error("still there after 10 s");
    await Bun.sleep(100);
  }
  return Math.round(performance.now() - from);
}

if (import.meta.main) {
  const { id, port } = await startRunContainer({ image: REDIS, port: 6379, ready: redisAnswers });
  Bun.spawn(["cat"], { stdin: "inherit", stdout: "ignore", detached: true }).unref();
  process.stdout.write(`${id} ${port}\n`);
  await Bun.stdin.text();
}
