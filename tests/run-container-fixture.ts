/** The Redis of the run container's cases and what they ask Docker, shared by the suites and the processes they kill. */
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

/** The same with its data in memory, for `prepared`, which Redis writes as it stops cleanly and never before. */
export const PREPARED_REDIS = { ...REDIS, tmpfs: { "/data": "50m" } } satisfies Omit<
  RunContainerInput,
  "scratch"
>;

/** What the server at a socket answers one command: its text, or null. */
export async function asked(socket: string, ...command: readonly string[]): Promise<string | null> {
  const [verb = "", ...rest] = command;
  const client = new RedisClient(`redis+unix://${socket}`, {
    autoReconnect: false,
    connectionTimeout: 2_000,
  });
  try {
    const answer: unknown = await client.send(verb, rest);
    return typeof answer === "string" ? answer : null;
  } finally {
    client.close();
  }
}

export async function redisAnswers(socket: string): Promise<void> {
  await asked(socket, "PING");
}

/** What a command prints, by line. */
export async function lines(...command: readonly string[]): Promise<string[]> {
  const text = await new Response(Bun.spawn([...command], { stderr: "inherit" }).stdout).text();
  return text.split("\n").filter((line) => line !== "");
}

/** The containers, stopped ones too, whose name, command line or mounted folders hold `mark`. */
export async function containers(mark: string): Promise<string[]> {
  const format = "{{.Names}} {{.Command}} {{.Mounts}}";
  const all = await lines("docker", "container", "ls", "--all", "--no-trunc", "--format", format);
  return all.filter((line) => line.includes(mark));
}

/** Waits until `reached` answers true, bounded by the test runner's own limit alone. */
export async function until(reached: () => Promise<boolean>): Promise<void> {
  while (!(await reached())) await Bun.sleep(100);
}
