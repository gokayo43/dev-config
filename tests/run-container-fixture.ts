/** The Redis of the run container's cases, shared by the suite and the starter it kills. */
import { join } from "node:path";
import { RedisClient } from "bun";

import type { RunContainerInput } from "../run-container.ts";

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

/** Waits until `reached` answers true, for as long as the case may take, and answers the milliseconds. */
export async function millisecondsUntil(reached: () => Promise<boolean>): Promise<number> {
  const from = performance.now();
  while (!(await reached())) await Bun.sleep(100);
  return Math.round(performance.now() - from);
}
