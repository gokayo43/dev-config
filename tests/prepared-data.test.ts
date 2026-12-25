/**
 * Prepared data: the name of a copy, and the servers against a real Docker, at
 * most two containers at a time. The folder of the copies has its own suite in
 * `kept-copies.test.ts`. Redis stands for any of them where the case is not
 * about an image, since it writes its data only as it stops cleanly.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, stat, truncate, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { SQL } from "bun";
import type { RowDataPacket } from "mysql2/promise";
import { createConnection } from "mysql2/promise";

import { must, only, rejectionOf } from "../narrowing.ts";
import { built, type Inputs, nameFor } from "../prepared-data.ts";
import type { RunContainerInput } from "../run-container.ts";
import { startRunContainer } from "../run-container.ts";
import { standIn } from "./docker-stand-in.ts";
import { heard } from "./proc-reading.ts";
import { asked, containers, lines, PREPARED_REDIS, until } from "./run-container-fixture.ts";
import { setting } from "./setting.ts";
import { outside, owning, scratch } from "./tree.ts";

const CHILD = [process.execPath, join(import.meta.dir, "prepared-data-child.ts")];
const NODE_CHILD = ["node", ...CHILD.slice(1)];

/** A scratch folder for the containers and a folder for the copies, the second one not made yet. */
async function folders() {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await outside());
  const mine = join(root, "s");
  await mkdir(mine);
  return owning(making, { root, mine, folder: join(root, "kept") });
}

/** A process that starts a Redis on prepared data, `mine` its temporary folder too; its stdin's end is its own. */
function child(
  mine: string,
  folder: string,
  stop = "",
  env: Record<string, string> = {},
  command = CHILD,
) {
  const running = Bun.spawn([...command, mine, folder, stop], {
    env: { ...process.env, TMPDIR: mine, ...env },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    running,
    [Symbol.asyncDispose]: async () => {
      await running.stdin.end();
      await running.exited;
      await until(async () => (await containers(mine)).length === 0);
    },
  };
}

describe("the name of a copy", () => {
  const listed = (checkout: string) => [
    { path: join(checkout, "seed.sql") },
    { path: join(checkout, "migrations") },
  ];

  /** Two checkouts with the same files, and what a run in the first one names. */
  async function inputs(): Promise<{ one: string; two: string; given: Inputs } & AsyncDisposable> {
    await using making = new AsyncDisposableStack();
    const { root } = making.use(await scratch());
    const [one, two] = [join(root, "one"), join(root, "two")];
    for (const checkout of [one, two]) {
      await mkdir(join(checkout, "migrations", "a"), { recursive: true });
      await writeFile(join(checkout, "server.cnf"), "[mysqld]\n");
      await writeFile(join(checkout, "seed.sql"), "insert\n");
      await writeFile(join(checkout, "migrations", "a", "1.sql"), "create\n");
    }
    const given: Inputs = {
      id: "sha256:aa",
      command: ["server", "--mode=a"],
      env: { PASSWORD: "x", USER: "y" },
      files: { "/etc/server.cnf": join(one, "server.cnf") },
      data: "/data",
      from: [{ text: "seed 1" }, ...listed(one)],
    };
    return owning(making, { one, two, given });
  }

  const asIs = async () => {};

  // Kills an input left out of the name, one per row, the mode of a file among them, and a file that counts by its path.
  test.each<[string, (one: string) => Partial<Inputs>, (one: string) => Promise<void>]>([
    ["the image", () => ({ id: "sha256:ab" }), asIs],
    ["the command", () => ({ command: ["server", "--mode=b"] }), asIs],
    ["where one argument ends", () => ({ command: ["server --mode=a"] }), asIs],
    ["a variable", () => ({ env: { PASSWORD: "z", USER: "y" } }), asIs],
    ["the data folder", () => ({ data: "/other" }), asIs],
    ["a text", (one) => ({ from: [{ text: "seed 2" }, ...listed(one)] }), asIs],
    ["where a file is mounted", (one) => ({ files: { "/b": join(one, "server.cnf") } }), asIs],
    [
      "a mounted file's content",
      () => ({}),
      async (one) => await writeFile(join(one, "server.cnf"), "[mysqld]\nport=1\n"),
    ],
    [
      "a file's content",
      () => ({}),
      async (one) => await writeFile(join(one, "seed.sql"), "insert more\n"),
    ],
    [
      "the content of a file in a folder",
      () => ({}),
      async (one) => await writeFile(join(one, "migrations/a/1.sql"), "drop\n"),
    ],
    [
      "a new file in a folder",
      () => ({}),
      async (one) => await writeFile(join(one, "migrations/a/2.sql"), ""),
    ],
    [
      "what a file in a folder is called",
      () => ({}),
      async (one) => await rename(join(one, "migrations/a/1.sql"), join(one, "migrations/a/2.sql")),
    ],
    // Some servers skip a config file that everyone can write.
    [
      "a mounted file's mode",
      () => ({}),
      async (one) => await chmod(join(one, "server.cnf"), 0o666),
    ],
    ["a listed file's mode", () => ({}), async (one) => await chmod(join(one, "seed.sql"), 0o666)],
    [
      "the mode of a file in a folder",
      () => ({}),
      async (one) => await chmod(join(one, "migrations/a/1.sql"), 0o666),
    ],
  ])("is another one once %s differs", async (_, change, altered) => {
    await using named = await inputs();
    const before = await nameFor(named.given);
    await altered(named.one);
    expect(await nameFor({ ...named.given, ...change(named.one) })).not.toBe(before);
  });

  test("is the same for another checkout with the same files, in whatever order its variables are", async () => {
    await using named = await inputs();
    const other: Inputs = {
      ...named.given,
      env: { USER: "y", PASSWORD: "x" },
      files: { "/etc/server.cnf": join(named.two, "server.cnf") },
      from: [{ text: "seed 1" }, ...listed(named.two)],
    };
    expect(await nameFor(other)).toBe(await nameFor(named.given));
  });
});

describe("a run on prepared data", () => {
  // `build` keeps what a file holds. Kills a build that every run repeats, data
  // that two runs share, a copy others can read, and an old copy for new inputs.
  test("starts from what the first one built, on data of its own, until an input changes", async () => {
    await using my = await folders();
    const seed = join(my.root, "seed");
    await writeFile(seed, "one");
    let builds = 0;
    const start = async () =>
      await startRunContainer({
        ...PREPARED_REDIS,
        scratch: my.mine,
        prepared: {
          data: "/data",
          from: [{ path: seed }],
          folder: my.folder,
          build: async (socket) => {
            builds += 1;
            await asked(socket, "SET", "built", await Bun.file(seed).text());
          },
        },
      });
    {
      await using first = await start();
      await asked(first.socket, "SET", "own", "of the first");
      await using second = await start();
      expect(await asked(second.socket, "GET", "built")).toBe("one");
      expect(await asked(second.socket, "GET", "own")).toBeNull();
      expect(builds).toBe(1);
      const copy = only(await readdir(my.folder));
      expect((await stat(join(my.folder, copy))).mode & 0o777).toBe(0o600);
    }
    await writeFile(seed, "two");
    await using third = await start();
    expect(await asked(third.socket, "GET", "built")).toBe("two");
    expect(builds).toBe(2);
  });

  // Drives a builder killed inside `build`, its server running; the suite of the
  // copies drives one killed while and after it filled its file. Kills a
  // container that goes on for its build once its starter is gone.
  test("builds it again where the first one was killed while it built", async () => {
    await using my = await folders();
    await using killed = child(my.mine, my.folder, "stop");
    expect(await heard(killed.running.stdout, 1)).toEqual(["building"]);
    killed.running.kill("SIGKILL");
    await killed.running.exited;
    await until(async () => (await containers(my.mine)).length === 0);

    await using next = child(my.mine, my.folder);
    expect(await heard(next.running.stdout, 2)).toEqual(["building", "by the child"]);
    expect((await readdir(my.folder)).filter((file) => file.endsWith(".copy"))).toHaveLength(1);
  });

  // The stand-in holds `docker run` until the copy is gone from the folder, as
  // it is once another run's build has gone past the limit. Kills a container
  // that is handed the kept file itself.
  test("starts from its copy though that is removed before Docker has opened it", async () => {
    await using my = await folders();
    {
      await using first = child(my.mine, my.folder);
      await heard(first.running.stdout, 2);
    }
    await using fake = await standIn(`
      if [ "$1" = run ]; then
        touch held
        until [ -e go ]; do
          kill -0 ${process.pid} || exit 1
          sleep 0.05
        done
      fi
      exec ${must(Bun.which("docker"))} "$@"
    `);
    await using second = child(my.mine, my.folder, "", { PATH: fake.PATH });
    await until(async () => existsSync(join(fake.folder, "held")));
    for (const file of await readdir(my.folder)) {
      if (file.endsWith(".copy")) await rm(join(my.folder, file));
    }
    await writeFile(join(fake.folder, "go"), "");
    expect(await heard(second.running.stdout, 1)).toEqual(["by the child"]);
  });

  // A copy cut short, as by a failing disk. Kills a start that hides which file
  // it could not use, and a removed copy that is not built again.
  test("fails with its copy's path where that is broken, and builds again once it is removed", async () => {
    await using my = await folders();
    let builds = 0;
    const start = async () =>
      await startRunContainer({
        ...PREPARED_REDIS,
        scratch: my.mine,
        prepared: {
          data: "/data",
          from: [],
          folder: my.folder,
          build: async (socket) => {
            builds += 1;
            await asked(socket, "SET", "built", "whole");
          },
        },
      });
    await (await start())[Symbol.asyncDispose]();
    const copy = join(my.folder, only(await readdir(my.folder)));
    await truncate(copy, 1000);
    const { message } = await rejectionOf(start(), Error);
    expect(message).toContain("ended with status 1 before it was ready");
    expect(message).toContain(`${copy}. Where that is at fault, remove it`);
    expect(builds).toBe(1);
    await rm(copy);
    await using again = await start();
    expect(await asked(again.socket, "GET", "built")).toBe("whole");
    expect(builds).toBe(2);
  });

  // The second row's container has a `tar` that fails as one on a full disk
  // does. Kills a run that ends where its data cannot be kept, one that says
  // nothing of it, and a file left behind.
  test.each([
    ["cannot be made", "ENOTDIR", false, ["s", "tar"]],
    ["has no room", "No space left on device", true, ["kept", "s", "tar"]],
  ])("builds for itself, and says so, where the folder %s", async (_, why, full, left) => {
    await using my = await folders();
    const tar = join(my.root, "tar");
    await writeFile(tar, "#!/bin/sh\necho tar: write error: No space left on device\nexit 1\n");
    await chmod(tar, 0o755);
    await using fake = await standIn(`
      if [ "$1" = run ]; then shift; set -- run --mount=type=bind,source=${tar},target=/usr/local/bin/tar "$@"; fi
      exec ${must(Bun.which("docker"))} "$@"
    `);
    const place = full ? my.folder : join(tar, "kept");
    await using run = child(my.mine, place, "", full ? { PATH: fake.PATH } : {});
    const builds = full ? ["building", "building"] : ["building"];
    expect(await heard(run.running.stdout, builds.length + 1)).toEqual([...builds, "by the child"]);
    const said = await heard(run.running.stderr, full ? 2 : 1);
    expect(said.at(-1)).toStartWith(
      "Building the data of redis:7.0.15-alpine for this run alone: ",
    );
    expect(said.at(-1)).toContain(why);
    const files = await readdir(my.root, { recursive: true });
    expect(files.filter((file) => !file.startsWith("s/")).toSorted()).toEqual(left);
  });

  // Kills a failed build whose data is kept or built a second time, and one
  // that waits for a `build` whose server has gone.
  test.each<[string, (socket: string) => Promise<unknown>, string]>([
    ["rejects", async (socket) => await asked(socket, "NO-SUCH"), 'failed in `build` with "ERR'],
    [
      "never settles, its server gone",
      async (socket) => {
        await asked(socket, "SHUTDOWN", "NOSAVE").catch(() => {});
        await new Promise<never>(() => {});
      },
      "ended with status 0 during `build`",
    ],
  ])(
    "fails with the server's output where `build` %s, and keeps nothing",
    async (_, build, why) => {
      await using my = await folders();
      using _temp = setting("TMPDIR", my.mine);
      let builds = 0;
      const started = startRunContainer({
        ...PREPARED_REDIS,
        scratch: my.mine,
        prepared: {
          data: "/data",
          from: [],
          folder: my.folder,
          build: async (socket) => {
            builds += 1;
            await build(socket);
          },
        },
      });
      const { message } = await rejectionOf(started, Error);
      expect(message).toContain(why);
      expect(message).toContain("ready to accept connections at /run/sockets/redis.sock");
      expect(builds).toBe(1);
      expect(await readdir(my.folder)).toEqual([]);
      expect(await readdir(my.mine)).toEqual([]);
      expect(await containers(my.mine)).toEqual([]);
    },
  );

  // Without a container, whose start would share the short deadline. Kills a wait
  // for `build` that only the server's end cuts short.
  test("gives up on a `build` that never settles once its deadline has passed", async () => {
    const never = new Promise<never>(() => {});
    const why = await built(
      { build: async () => await never },
      { deadlineMs: 20 },
      { socket: "", exited: never },
    );
    expect(why).toBe("was not built within 20 ms");
  });

  // The built module, which is what Node loads. The first process is only told
  // that its stdin has closed, and the second one is killed. Kills a call only Bun
  // has, a `dist/` without this, and a container that holds a Node script open or
  // outlives it.
  test("works under Node, and its container ends with the Node process that is done or killed", async () => {
    await using my = await folders();
    const node = () => child(my.mine, my.folder, "", {}, NODE_CHILD);
    await using first = node();
    expect(await heard(first.running.stdout, 2)).toEqual(["building", "by the child"]);
    await first.running.stdin.end();
    expect(await first.running.exited).toBe(0);
    await until(async () => (await containers(my.mine)).length === 0);

    await using second = node();
    expect(await heard(second.running.stdout, 1)).toEqual(["by the child"]);
    expect(await containers(my.mine)).toHaveLength(1);
    second.running.kill("SIGKILL");
    await until(async () => (await containers(my.mine)).length === 0);
  });

  test("is refused where its data folder is not in memory", async () => {
    await using my = await folders();
    const prepared = { data: "/date", from: [], folder: my.folder, build: async () => {} };
    const started = startRunContainer({ ...PREPARED_REDIS, scratch: my.mine, prepared });
    expect((await rejectionOf(started, Error)).message).toContain("`prepared.data` is /date");
  });
});

/** One image with what its clients are told, and a state that holds a schema, data, a user and its rights. */
interface Engine {
  readonly input: Omit<RunContainerInput, "scratch">;
  readonly data: string;
  readonly build: (socket: string) => Promise<void>;
  readonly dump: readonly string[];
}

const PASSWORD = "a password";

function mysqlLike(image: string, smallLog: string, dump: readonly string[]): Engine {
  const connected = async <T>(
    socketPath: string,
    work: (ask: (sql: string) => Promise<RowDataPacket[]>) => Promise<T>,
  ): Promise<T> => {
    const connection = await createConnection({
      socketPath,
      user: "root",
      password: PASSWORD,
      connectTimeout: 2_000,
    });
    try {
      return await work(async (sql) => (await connection.query<RowDataPacket[]>(sql))[0]);
    } finally {
      await connection.end();
    }
  };
  return {
    input: {
      image,
      socket: "/run/sockets/db.sock",
      command: ["--socket=/run/sockets/db.sock", smallLog],
      env: { MYSQL_ROOT_PASSWORD: PASSWORD },
      tmpfs: { "/var/lib/mysql": "1g" },
      ready: async (socket) => {
        const [row] = await connected(
          socket,
          async (ask) => await ask("select @@skip_networking as temporary"),
        );
        if (Number(row?.["temporary"]) !== 0) throw new Error("the server of the first start");
      },
    },
    data: "/var/lib/mysql",
    build: async (socket) => {
      await connected(socket, async (ask) => {
        await ask("create database app");
        await ask("create table app.parent (id int primary key auto_increment, name varchar(20))");
        await ask("create table app.child (id int, foreign key (id) references app.parent (id))");
        await ask("insert into app.parent (name) values ('a'), ('b')");
        await ask("create user reader identified by 'reads'");
        await ask("grant select on app.child to reader");
      });
    },
    dump: [
      ...dump,
      "--socket=/run/sockets/db.sock",
      "--user=root",
      `--password=${PASSWORD}`,
      "--all-databases",
      "--skip-dump-date",
      // What InnoDB counts for its planner, by itself and on its own time.
      "--ignore-table=mysql.innodb_index_stats",
      "--ignore-table=mysql.innodb_table_stats",
    ],
  };
}

/** Its build leaves a client connected, whom Postgres waits for unless it is stopped as its image says. */
function postgres(image: string, clients: AsyncDisposableStack): Engine {
  const client = (path: string) =>
    new SQL({ path, username: "postgres", database: "postgres", max: 1, connectionTimeout: 5 });
  return {
    input: {
      image,
      socket: "/var/run/postgresql/.s.PGSQL.5432",
      env: { POSTGRES_PASSWORD: PASSWORD },
      tmpfs: { "/var/lib/postgresql/data": "1g" },
      ready: async (socket) => {
        await using sql = client(socket);
        const [row] = await sql<{ listen_addresses: string }[]>`show listen_addresses`;
        if (row?.listen_addresses === "") throw new Error("the server of the first start");
      },
    },
    data: "/var/lib/postgresql/data",
    build: async (socket) => {
      const sql = clients.use(client(socket));
      await sql`create table parent (id serial primary key, name text)`;
      await sql`create table child (id int references parent (id))`;
      await sql`insert into parent (name) values ('a'), ('b')`;
      await sql`create role reader login password 'reads'`;
      await sql`grant select on child to reader`;
    },
    dump: ["pg_dumpall", "--username=postgres", "--restrict-key=x"],
  };
}

describe("a server on prepared data", () => {
  // The dump is taken once from the server that was built, before it stops, and
  // once from a later run's. What a server that was killed has to recover shows
  // in its log. Kills a server that is killed before its data is packed, one
  // that is only ever sent SIGTERM, owners and modes that are lost, and an
  // image that starts its first start over.
  test.each<[string, (clients: AsyncDisposableStack) => Engine]>([
    [
      "MySQL",
      () =>
        mysqlLike(
          "mysql:8.0.42@sha256:63823b8e2cbe4ae0c558155e02d00beba56130fbc3d147efccbdb328ae2dbb9e",
          "--innodb-redo-log-capacity=8M",
          ["mysqldump"],
        ),
    ],
    [
      "MariaDB",
      () =>
        mysqlLike(
          "mariadb:11.8.10@sha256:f9c8e1499321d4fef75cd16828bfa6e64a108710ab50c27a27e27812f22afc24",
          "--innodb-log-file-size=4M",
          ["mariadb-dump", "--system=users"],
        ),
    ],
    [
      "Postgres",
      (clients) =>
        postgres(
          "postgres:17.12-bookworm@sha256:40865bc877a289da75963d97d72b59633f639fc5af7a4e856bfa3714cae5b536",
          clients,
        ),
    ],
  ])(
    "%s has the schema, data, users and rights that were built, and nothing to recover",
    async (_, engineOf) => {
      await using my = await folders();
      await using clients = new AsyncDisposableStack();
      const { input, data, build, dump } = engineOf(clients);
      const dumped = async (name: string) => await lines("docker", "exec", name, ...dump);
      const before: string[][] = [];
      const start = async () =>
        await startRunContainer({
          ...input,
          scratch: my.mine,
          prepared: {
            data,
            from: [],
            folder: my.folder,
            build: async (socket) => {
              await build(socket);
              const [name = ""] = only(await containers(dirname(socket))).split(" ");
              before.push(await dumped(name));
            },
          },
        });
      await (await start())[Symbol.asyncDispose]();
      await using later = await start();
      const after = await dumped(later.name);
      expect(before).toEqual([after]);
      expect(after.filter((line) => /reader/.test(line)).length).toBeGreaterThan(0);
      const log = await new Response(
        Bun.spawn(["sh", "-c", 'docker logs "$1" 2>&1', "sh", later.name]).stdout,
      ).text();
      expect(log).toContain("ready");
      expect(log).not.toMatch(/recover|not properly shut down|not shut ?down/i);
    },
    // Three starts and a build, each of which the module itself gives two minutes.
    480_000,
  );
});
