/** The Redis of the run container's cases, shared by the suite and the starter it kills. */
import { RedisClient } from "bun";

import type { RunContainerInput } from "../run-container.ts";

/** Redis listens on its socket alone, which `--unixsocketperm` opens to other users than its own. */
export const REDIS = {
  image: "redis:7.0.15-alpine",
  socket: "/run/sockets/redis.sock",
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

export async function redisAnswers(socket: string): Promise<void> {
  const client = new RedisClient(`redis+unix://${socket}`, {
    autoReconnect: false,
    connectionTimeout: 2_000,
  });
  try {
    await client.send("PING", []);
  } finally {
    client.close();
  }
}

/** Waits until `reached` answers true, bounded by the test runner's own limit alone. */
export async function until(reached: () => Promise<boolean>): Promise<void> {
  while (!(await reached())) await Bun.sleep(100);
}
