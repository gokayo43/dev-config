/** The Redis of the run container's cases and what they ask Docker, shared by the suites and the processes they kill. */
import { createConnection } from "node:net";
import { text } from "node:stream/consumers";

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

/**
 * What Redis at a socket answers one command: its text, or null. Its protocol by
 * hand, because the processes that ask run under Node too. `QUIT` has the server
 * close the connection, so the answer is all there is before that.
 */
export async function asked(socket: string, ...command: readonly string[]): Promise<string | null> {
  const connection = createConnection(socket);
  connection.setTimeout(2_000, () => connection.destroy(new Error("Redis did not answer")));
  const words = command.map((word) => `$${Buffer.byteLength(word)}\r\n${word}\r\n`);
  connection.write(`*${command.length}\r\n${words.join("")}QUIT\r\n`);
  const answer = (await text(connection)).replace(/\r\n\+OK\r\n$/, "");
  if (answer.startsWith("-")) throw new Error(answer.slice(1));
  if (answer === "" || answer === "$-1") return null;
  return answer.replace(/^\+|^\$\d+\r\n/, "");
}

export async function redisAnswers(socket: string): Promise<void> {
  if ((await asked(socket, "PING")) !== "PONG") throw new Error("Redis closed the connection");
}

/** What a command prints, by line. */
export async function lines(...command: readonly string[]): Promise<string[]> {
  const printed = await new Response(Bun.spawn([...command], { stderr: "inherit" }).stdout).text();
  return printed.split("\n").filter((line) => line !== "");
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
