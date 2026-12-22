/**
 * The run container against a real Docker, one container at a time but for the
 * case about two starters, since each case is about what Docker is left with.
 * Every container here ends with the process that started it, which is the
 * contract under test, so a killed run of this suite leaves none.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";

import { rejectionOf } from "../narrowing.ts";
import { type Address, startRunContainer } from "../run-container.ts";
import { heard } from "./proc-reading.ts";
import { millisecondsUntil, REDIS, redisAnswers } from "./run-container-starter.ts";
import { scratch } from "./tree.ts";

const STARTER = join(import.meta.dir, "run-container-starter.ts");

async function lines(...command: readonly string[]): Promise<string[]> {
  const text = await new Response(Bun.spawn([...command], { stderr: "inherit" }).stdout).text();
  return text.split("\n").filter((line) => line !== "");
}

/** The ids of the containers, stopped ones too, whose id or command line holds `mark`. */
async function containers(mark: string): Promise<string[]> {
  const format = "{{.ID}} {{.Command}}";
  const all = await lines("docker", "container", "ls", "--all", "--no-trunc", "--format", format);
  return all.filter((line) => line.includes(mark));
}

/** The names of the volumes Docker made for a container. */
async function volumesOf(id: string): Promise<string[]> {
  const format = '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}';
  return await lines("docker", "container", "inspect", "--format", format, id);
}

async function volumesLeft(names: readonly string[]): Promise<string[]> {
  const all = new Set(await lines("docker", "volume", "ls", "--quiet"));
  return names.filter((name) => all.has(name));
}

/** A process of its own that starts a Redis and lives until it is killed or `end` closes its stdin. */
async function starter() {
  const child = Bun.spawn([process.execPath, STARTER], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const [said = ""] = await heard(child.stdout, 1);
  const [id = "", port = ""] = said.split(" ");
  return {
    id,
    address: { host: "127.0.0.1", port: Number(port) },
    volumes: await volumesOf(id),
    kill: () => child.kill("SIGKILL"),
    end: async () => await child.stdin.end(),
    exited: child.exited,
    [Symbol.asyncDispose]: async () => {
      await child.stdin.end();
      await child.exited;
    },
  };
}

describe("a container ends with the process that started it", () => {
  // Kills a cleaner that is shared or runs in the starter, and a stdin that a
  // command the starter ran still holds open.
  test("when that process is killed or just ends, and no other's does", async () => {
    await using killed = await starter();
    await using other = await starter();
    expect(killed.volumes).toHaveLength(1);

    killed.kill();
    const ms = await millisecondsUntil(async () => (await containers(killed.id)).length === 0);
    process.stdout.write(`gone ${ms} ms after SIGKILL\n`);
    await millisecondsUntil(async () => (await volumesLeft(killed.volumes)).length === 0);

    await redisAnswers(other.address);
    expect(await containers(other.id)).toHaveLength(1);
    await other.end();
    expect(await other.exited).toBe(0);
    await millisecondsUntil(async () => (await containers(other.id)).length === 0);
  });
});

describe("a started container", () => {
  // Redis declares a volume no tmpfs covers here. Kills a disposal that returns
  // before Docker is done, one that leaves the volume, and a port on 0.0.0.0.
  test("is published on loopback alone, and is gone with its volume once disposal returns", async () => {
    const redis = await startRunContainer({ image: REDIS, port: 6379, ready: redisAnswers });
    const volumes = await volumesOf(redis.id);
    expect(volumes).toHaveLength(1);
    expect(await lines("docker", "port", redis.id)).toEqual([
      `6379/tcp -> 127.0.0.1:${redis.port}`,
    ]);

    await redis[Symbol.asyncDispose]();
    expect(await containers(redis.id)).toEqual([]);
    expect(await volumesLeft(volumes)).toEqual([]);
  });

  // Kills a bash-only shell line, an entrypoint or arguments that are dropped,
  // an unquoted mount path, and `--env NAME=value`.
  test.each([
    "mysql:8.0.42@sha256:63823b8e2cbe4ae0c558155e02d00beba56130fbc3d147efccbdb328ae2dbb9e",
    "mariadb:11.4",
  ])("%s takes its arguments, files, tmpfs and a password no command line shows", async (image) => {
    const password = randomUUID();
    const config = join(await scratch(), 'a "quoted", comma.cnf');
    await writeFile(config, "[mysqld]\nmax_connections=17\n");
    const answers = async ({ host, port }: Address) => {
      const connection = await createConnection({
        host,
        port,
        user: "root",
        password,
        connectTimeout: 2_000,
      });
      const [rows] = await connection.query<RowDataPacket[]>(
        "select @@max_connections as fromFile, @@wait_timeout as fromCommand",
      );
      await connection.end();
      return rows;
    };
    await using server = await startRunContainer({
      image,
      port: 3306,
      command: ["--wait-timeout=1234"],
      env: { MYSQL_ROOT_PASSWORD: password },
      tmpfs: { "/var/lib/mysql": "1g" },
      files: { [config]: "/etc/mysql/conf.d/case.cnf" },
      ready: async (address) => void (await answers(address)),
    });

    expect(await answers(server)).toMatchObject([{ fromFile: 17, fromCommand: 1234 }]);
    expect(await volumesOf(server.id)).toEqual([]);
    const commandLines = (await lines("ps", "-axww", "-o", "args")).join("\n");
    expect(commandLines).toContain("--env=MYSQL_ROOT_PASSWORD");
    expect(commandLines).not.toContain(password);
  });
});

describe("a start that fails", () => {
  test("says what a container that ended had written, and leaves nothing", async () => {
    const option = `--no-such-option-${randomUUID()}`;
    const started = startRunContainer({
      image: REDIS,
      port: 6379,
      command: ["redis-server", option, "1"],
      ready: redisAnswers,
    });
    const { message } = await rejectionOf(started, Error);
    expect(message).toContain("ended with status 1 before it was ready");
    expect(message).toContain("Bad directive or wrong number of arguments");
    expect(await containers(option)).toEqual([]);
  });

  // The second attempt never settles. Kills a deadline read only between attempts.
  test("says why it was not ready by the deadline, and leaves nothing", async () => {
    const mark = randomUUID();
    let attempts = 0;
    const started = startRunContainer({
      image: REDIS,
      port: 6379,
      command: ["redis-server", "--requirepass", mark],
      ready: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("no answer yet");
        await new Promise<never>(() => {});
      },
      deadlineMs: 15_000,
    });
    const { message } = await rejectionOf(started, Error);
    expect(message).toContain("was not ready within 15000 ms");
    expect(message).toContain('last rejected with "no answer yet"');
    expect(message).toContain("Ready to accept connections");
    expect(await containers(mark)).toEqual([]);
  });

  test.each([
    ["no docker command", { PATH: "/nowhere" }, "`docker` is not on PATH"],
    ["no Docker behind it", { DOCKER_HOST: "unix:///nowhere/docker.sock" }, "/nowhere/docker.sock"],
  ])("says that Docker cannot be reached: %s", async (_, env, why) => {
    const child = Bun.spawn([process.execPath, STARTER], {
      env: { ...process.env, ...env },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    const said = await new Response(child.stderr).text();
    expect(await child.exited).toBe(1);
    expect(said).toContain("Docker cannot be reached: ");
    expect(said).toContain(why);
  });
});
