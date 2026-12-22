/**
 * What `prepared-data-child.ts` is, as a Node process on the built module. It
 * disposes of nothing and calls no exit, so it ends by itself once its stdin
 * closes. The `cat` is a command it started that outlives it, and that must not
 * keep the container.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createConnection } from "node:net";
import { text } from "node:stream/consumers";

import { startRunContainer } from "../dist/run-container.js";

const [scratch = "", folder = ""] = process.argv.slice(2);

/** Redis's answer to one command, the last line of it. */
async function asked(socket: string, command: string): Promise<string> {
  const connection = createConnection(socket).setEncoding("utf8");
  connection.write(`${command}\r\nQUIT\r\n`);
  const lines = (await text(connection)).trim().split("\r\n");
  return lines.at(-2) ?? "";
}

const closed = text(process.stdin);
const { socket } = await startRunContainer({
  image: "redis:7.0.15-alpine",
  socket: "/run/sockets/redis.sock",
  command: "redis-server --port 0 --unixsocket /run/sockets/redis.sock --unixsocketperm 777".split(
    " ",
  ),
  scratch,
  tmpfs: { "/data": "50m" },
  ready: async (server) => {
    if ((await asked(server, "PING")) !== "+PONG") throw new Error("Redis is not up yet");
  },
  prepared: {
    data: "/data",
    from: [],
    folder,
    build: async (server) => {
      await asked(server, 'SET built "by Node"');
      process.stdout.write("building\n");
    },
  },
});
process.stdout.write(`${await asked(socket, "GET built")}\n`);
const outliving = spawn("cat", { stdio: ["inherit", "ignore", "ignore"], detached: true });
outliving.unref();
await once(outliving, "spawn");
await closed;
