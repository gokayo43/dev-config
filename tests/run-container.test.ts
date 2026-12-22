/**
 * The run container against a real Docker, one container at a time but for the
 * case about two starters, since each case is about what Docker is left with.
 * Every container here ends with the process that started it, which is the
 * contract under test, so a killed run of this suite leaves none.
 */
import { describe, expect, jest, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Socket } from "bun";
import type { RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";

import { must, rejectionOf } from "../narrowing.ts";
import { startRunContainer } from "../run-container.ts";
import { standIn } from "./docker-stand-in.ts";
import { heard } from "./proc-reading.ts";
import { until, REDIS, redisAnswers } from "./run-container-fixture.ts";
import { scratch } from "./tree.ts";

const STARTER = join(import.meta.dir, "run-container-starter.ts");

async function lines(...command: readonly string[]): Promise<string[]> {
  const text = await new Response(Bun.spawn([...command], { stderr: "inherit" }).stdout).text();
  return text.split("\n").filter((line) => line !== "");
}

/** The containers, stopped ones too, whose name, command line or mounted folders hold `mark`. */
async function containers(mark: string): Promise<string[]> {
  const format = "{{.Names}} {{.Command}} {{.Mounts}}";
  const all = await lines("docker", "container", "ls", "--all", "--no-trunc", "--format", format);
  return all.filter((line) => line.includes(mark));
}

async function inspected(name: string, format: string): Promise<string[]> {
  return await lines("docker", "container", "inspect", "--format", format, name);
}

/** The names of the volumes Docker made for a container. */
async function volumesOf(name: string): Promise<string[]> {
  return await inspected(
    name,
    '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}',
  );
}

async function volumesLeft(names: readonly string[]): Promise<string[]> {
  const all = new Set(await lines("docker", "volume", "ls", "--quiet"));
  return names.filter((name) => all.has(name));
}

/** Everything under a folder that is not itself a folder, sockets included. */
async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name);
}

/** The starter as a process of its own, which lives until it is killed or `end` closes its stdin. */
function starter(folder: string, env: Readonly<Record<string, string>> = {}) {
  const child = Bun.spawn([process.execPath, STARTER, folder], {
    env: { ...process.env, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    child,
    /** Its container, once it is ready. */
    started: async () => {
      const [said = ""] = await heard(child.stdout, 1);
      const [name = "", socket = ""] = said.split(" ");
      return { name, socket, volumes: await volumesOf(name) };
    },
    end: async () => await child.stdin.end(),
    [Symbol.asyncDispose]: async () => {
      await child.stdin.end();
      await child.exited;
    },
  };
}

/** A scratch folder deep enough that Redis's socket path is `bytes` long. */
async function deepFor(bytes: number): Promise<string> {
  const root = await scratch();
  const folder = join(root, "x".repeat(bytes - `${root}//r-XXXXXX/s/redis.sock`.length));
  await mkdir(folder);
  return folder;
}

/** A mount of `script` in place of the container's `rm`, which its first process runs last of all, once it is told to end. */
async function atItsEnd(script: string): Promise<{ readonly "/usr/local/bin/rm": string }> {
  const file = join(await scratch(), "rm");
  await writeFile(file, `#!/bin/sh\n${script}\nexec /bin/rm "$@"\n`);
  await chmod(file, 0o755);
  return { "/usr/local/bin/rm": file };
}

/** The clock of this process, still until `advance` moves it; what other processes and Docker do goes on. */
function heldClock() {
  jest.useFakeTimers();
  return {
    advance: (ms: number) => void jest.advanceTimersByTime(ms),
    [Symbol.dispose]: () => void jest.useRealTimers(),
  };
}

describe("a container ends with the process that started it", () => {
  // Kills a cleaner that is shared or runs in the starter, a stdin that a
  // command the starter ran still holds open, and a socket left behind.
  test("when that process is killed or just ends, and no other's does", async () => {
    const folder = await scratch();
    await using first = starter(folder);
    const killed = await first.started();
    await using second = starter(folder);
    const other = await second.started();
    expect(killed.volumes).toHaveLength(1);
    expect(await filesUnder(dirname(killed.socket))).toEqual(["redis.sock"]);

    first.child.kill("SIGKILL");
    await until(async () => (await containers(killed.name)).length === 0);
    expect(existsSync(killed.socket)).toBe(false);
    await until(async () => (await volumesLeft(killed.volumes)).length === 0);

    await until(
      async () =>
        await redisAnswers(other.socket).then(
          () => true,
          () => false,
        ),
    );
    await second.end();
    expect(await second.child.exited).toBe(0);
    await until(async () => (await containers(other.name)).length === 0);
    expect(await filesUnder(folder)).toEqual([]);
  });

  // The stand-in holds `docker run` before it reaches Docker until the starter
  // is dead. 137 is the server killed because stdin had closed: the container
  // was made, ran and ended. Kills a watch that starts only once it is ready.
  // The stand-in ends by itself where this process has ended before it says go.
  test("when that process is killed before Docker has made the container", async () => {
    const real = must(Bun.which("docker"));
    const { folder, PATH } = await standIn(`
      if [ "$1" != run ]; then exec ${real} "$@"; fi
      touch held
      until [ -e go ]; do
        kill -0 ${process.pid} || exit 1
        sleep 0.05
      done
      ${real} "$@"
      echo $? > ended
    `);
    const mine = await scratch();
    await using killed = starter(mine, { PATH });
    await until(async () => existsSync(join(folder, "held")));
    killed.child.kill("SIGKILL");
    await killed.child.exited;
    await writeFile(join(folder, "go"), "");
    await until(async () => existsSync(join(folder, "ended")));
    expect(await Bun.file(join(folder, "ended")).text()).toBe("137\n");
    expect(await containers(mine)).toEqual([]);
    expect(await filesUnder(mine)).toEqual([]);
  });
});

describe("a started container", () => {
  // Redis declares a volume no tmpfs covers here, and its shell line has text
  // after the socket's path. Kills a network, a folder others can enter, a
  // disposal that returns before Docker is done or leaves the volume or the
  // folder, a limit of one byte less, and a path read out of the command. The
  // container cannot end before this process answers its PING, and ends by
  // itself where this process has ended: nothing listens then.
  test("has a socket at the longest path and no network, and leaves nothing once disposal returns", async () => {
    const folder = await deepFor(107);
    const redis = await startRunContainer({
      ...REDIS,
      scratch: folder,
      command: ["sh", "-c", `${REDIS.command.join(" ")} --appendonly no`],
      files: await atItsEnd("redis-cli -s /run/sockets/hold.sock ping"),
    });
    expect(Buffer.byteLength(redis.socket)).toBe(107);
    expect(await inspected(redis.name, "{{.HostConfig.NetworkMode}}")).toEqual(["none"]);
    const { mode } = await stat(dirname(dirname(redis.socket)));
    expect(mode & 0o777).toBe(0o700);
    const volumes = await volumesOf(redis.name);
    expect(volumes).toHaveLength(1);

    const ending = Promise.withResolvers<Socket>();
    using _ = Bun.listen({
      unix: join(dirname(redis.socket), "hold.sock"),
      socket: { data: ending.resolve },
    });
    const left = redis[Symbol.asyncDispose]().then(async () => await containers(redis.name));
    const early = left.then((there) => {
      throw new Error(`disposal returned with ${there.length} container still ending`);
    });
    const held = await Promise.race([ending.promise, early]);
    expect(await containers(redis.name)).toHaveLength(1);
    held.end("+PONG\r\n");
    expect(await left).toEqual([]);
    expect(await volumesLeft(volumes)).toEqual([]);
    expect(await readdir(folder)).toEqual([]);
  });

  // The recipe the export's page gives for these images, whose first start runs
  // a temporary server on the same socket. The mounted script keeps that server
  // up until the recipe has met it. Kills a bash-only shell line, an entrypoint
  // or arguments that are dropped, an unquoted mount path, `--env NAME=value`,
  // and a socket folder the image's own user cannot write.
  test.each([
    "mysql:8.0.42@sha256:63823b8e2cbe4ae0c558155e02d00beba56130fbc3d147efccbdb328ae2dbb9e",
    "mariadb:11.8.10@sha256:f9c8e1499321d4fef75cd16828bfa6e64a108710ab50c27a27e27812f22afc24",
  ])(
    "%s is ready once @@skip_networking is 0, with its files, tmpfs and a password no command line shows",
    async (image) => {
      const password = randomUUID();
      const mine = await scratch();
      const config = join(mine, 'a "quoted", comma.cnf');
      const held = join(mine, "held.sh");
      await writeFile(config, "[mysqld]\nmax_connections=17\n");
      await writeFile(held, "until [ -e /run/sockets/met ]; do sleep 0.1; done\n");
      const asked = async (socketPath: string) => {
        const connection = await createConnection({
          socketPath,
          user: "root",
          password,
          connectTimeout: 2_000,
        });
        try {
          const [rows] = await connection.query<RowDataPacket[]>(
            "select @@skip_networking as temporary, @@max_connections as fromFile, @@wait_timeout as fromCommand",
          );
          return must(rows[0]);
        } finally {
          await connection.end();
        }
      };
      let met = 0;
      let answer: unknown;
      await using server = await startRunContainer({
        image,
        socket: "/run/sockets/db.sock",
        scratch: mine,
        command: ["--socket=/run/sockets/db.sock", "--wait-timeout=1234"],
        env: { MYSQL_ROOT_PASSWORD: password },
        tmpfs: { "/var/lib/mysql": "1g" },
        files: {
          "/etc/mysql/conf.d/case.cnf": config,
          "/docker-entrypoint-initdb.d/held.sh": held,
        },
        ready: async (socket) => {
          const row = await asked(socket);
          answer = row;
          if (Number(row["temporary"]) === 0) return;
          met += 1;
          await writeFile(join(dirname(socket), "met"), "");
          throw new Error("this is the server of the first start");
        },
      });

      expect(met).toBeGreaterThan(0);
      expect(answer).toMatchObject({ temporary: 0, fromFile: 17, fromCommand: 1234 });
      expect(await volumesOf(server.name)).toEqual([]);
      const commandLines = await lines("ps", "-axww", "-o", "args");
      const own = commandLines.filter((line) => line.includes(`--name=${server.name}`));
      expect(own).toHaveLength(1);
      expect(own[0]).toContain("--env=MYSQL_ROOT_PASSWORD");
      expect(commandLines.some((line) => line.includes(password))).toBe(false);
    },
  );
});

describe("a start that fails", () => {
  // The second row's `ready` never looks at the server. Kills a start that
  // hands over the socket of a container that has ended, or answers without its
  // output, and a variable of the first process that overwrites the caller's.
  test.each([
    [
      "before it answered",
      ["redis-server", "--no-such-option", "1"],
      redisAnswers,
      1,
      "Bad directive or wrong number of arguments",
    ],
    [
      "though `ready` resolved",
      ["sh", "-c", 'echo "$sockets $server $status"'],
      async () => {},
      0,
      "mine mine mine",
    ],
  ])(
    "says what a container that ended %s had written, and leaves nothing",
    async (_, command, ready, status, written) => {
      const mine = await scratch();
      const started = startRunContainer({
        ...REDIS,
        scratch: mine,
        command,
        env: { sockets: "mine", server: "mine", status: "mine" },
        ready,
      });
      const { message } = await rejectionOf(started, Error);
      expect(message).toContain(`ended with status ${status} before it was ready`);
      expect(message).toContain(written);
      expect(await containers(mine)).toEqual([]);
      expect(await readdir(mine)).toEqual([]);
    },
  );

  // The clock passes the deadline while the second attempt, which has reached
  // Redis, never settles. The container writes a line only once it is told to
  // end. Kills a deadline read only between attempts, and output that is read
  // while the container still runs.
  test("says why it was not ready by the deadline and that the socket was there, and leaves nothing", async () => {
    const mine = await scratch();
    const refused = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    let attempts = 0;
    let started: Promise<unknown>;
    {
      using clock = heldClock();
      started = startRunContainer({
        ...REDIS,
        scratch: mine,
        files: await atItsEnd("echo the last of its output"),
        ready: async (socket) => {
          attempts += 1;
          if (attempts === 1) {
            refused.resolve();
            throw new Error("not the answer wanted");
          }
          while (
            !(await redisAnswers(socket).then(
              () => true,
              () => false,
            ))
          ) {
            await Bun.spawn(["sleep", "0.1"]).exited;
          }
          reached.resolve();
          await new Promise<never>(() => {});
        },
        deadlineMs: 15_000,
      });
      await Promise.race([refused.promise, started]);
      // A process run to its end: by then the module has begun its pause before the next attempt.
      await lines("true");
      clock.advance(1_000);
      await Promise.race([reached.promise, started]);
      clock.advance(14_000);
    }
    const { message } = await rejectionOf(started, Error);
    expect(message).toContain("was not ready within 15000 ms; the socket was there at ");
    expect(message).toContain('the last attempt failed with "not the answer wanted"');
    expect(message).toContain("ready to accept connections at /run/sockets/redis.sock");
    expect(message).toEndWith("the last of its output");
    expect(await containers(mine)).toEqual([]);
    expect(await readdir(mine)).toEqual([]);
  });

  test("says that there was no socket by the deadline, and leaves nothing", async () => {
    const mark = randomUUID();
    const mine = await scratch();
    const started = startRunContainer({
      ...REDIS,
      scratch: mine,
      command: ["redis-server", "--requirepass", mark],
      deadlineMs: 1_000,
    });
    const { message } = await rejectionOf(started, Error);
    expect(message).toContain("was not ready within 1000 ms; there was no socket at ");
    expect(await containers(mark)).toEqual([]);
    expect(await readdir(mine)).toEqual([]);
  });

  test("refuses a socket path one byte over the limit before Docker is asked to run", async () => {
    const mine = await deepFor(108);
    const { folder, PATH } = await standIn(`
      if [ "$1" = run ]; then touch ran; fi
      exec ${must(Bun.which("docker"))} "$@"
    `);
    await using refused = starter(mine, { PATH });
    const said = await new Response(refused.child.stderr).text();
    expect(await refused.child.exited).toBe(1);
    expect(said).toContain("redis.sock is 108 bytes and Linux allows 107");
    expect(existsSync(join(folder, "ran"))).toBe(false);
    expect(await readdir(mine)).toEqual([]);
  });

  test.each([
    ["no docker command", { PATH: "/nowhere" }, "`docker` is not on PATH"],
    ["no Docker behind it", { DOCKER_HOST: "unix:///nowhere/docker.sock" }, "/nowhere/docker.sock"],
    ["another host", { DOCKER_HOST: "tcp://192.0.2.1:2375" }, "install Docker Engine on Linux"],
  ])("refuses a Docker it cannot work with: %s", async (_, env, why) => {
    const mine = await scratch();
    await using refused = starter(mine, env);
    const said = await new Response(refused.child.stderr).text();
    expect(await refused.child.exited).toBe(1);
    expect(said).toContain(why);
    expect(await readdir(mine)).toEqual([]);
  });

  test("refuses a Docker on another kernel, and asks it for nothing more", async () => {
    const { folder, PATH } = await standIn(`
      case "$1" in
        context) echo unix:///var/run/docker.sock ;;
        version) echo 6.10.14-linuxkit ;;
        *) echo "$*" >> asked ;;
      esac
    `);
    await using refused = starter(await scratch(), { PATH });
    const said = await new Response(refused.child.stderr).text();
    expect(await refused.child.exited).toBe(1);
    expect(said).toMatch(
      /Docker runs on kernel 6\.10\.14-linuxkit .* install Docker Engine on Linux/,
    );
    expect(existsSync(join(folder, "asked"))).toBe(false);
  });
});
