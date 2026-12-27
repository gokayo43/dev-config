# The run container

`@gokayo43/dev-config/run-container` exports `startRunContainer`: a database, or
any server that listens on a socket file, in a container that lives exactly as
long as the process that started it.

```ts
import { startRunContainer } from "@gokayo43/dev-config/run-container";
import { createConnection, createPool, type RowDataPacket } from "mysql2/promise";

await using database = await startRunContainer({
  image: "mysql:8.0.42",
  socket: "/run/sockets/db.sock",
  command: ["--socket=/run/sockets/db.sock"],
  scratch,
  env: { MYSQL_ROOT_PASSWORD: password },
  tmpfs: { "/var/lib/mysql": "1g" },
  ready: async (socketPath) => {
    const connection = await createConnection({
      socketPath,
      user: "root",
      password,
      connectTimeout: 2_000,
    });
    try {
      const [[row]] = await connection.query<RowDataPacket[]>(
        "select @@skip_networking as temporary",
      );
      if (Number(row?.temporary) !== 0) throw new Error("the first start's own server");
    } finally {
      await connection.end();
    }
  },
});

const pool = createPool({ socketPath: database.socket, user: "root", password });
```

| Input        | What it is                                                                                                                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `image`      | the image, pulled first where the machine does not have it, and pulled again for some two minutes while its registry refuses for now; an official image of Docker Hub named by its digest is also asked of Amazon's and Google's copies ([below](#where-the-image-comes-from)) |
| `socket`     | the path inside the container where the server makes its socket; its folder is mounted from this machine, so it holds nothing the image needs                                                                                                                                  |
| `scratch`    | an existing folder on this machine that is the caller's own; the disk under it holds the container's output until it ends                                                                                                                                                      |
| `ready`      | handed the socket's path on this machine; resolves once the server answers, rejects while it does not yet                                                                                                                                                                      |
| `command`    | the arguments after the image's own entrypoint; the image's own arguments where absent                                                                                                                                                                                         |
| `env`        | the container's variables, handed over through docker's environment, so no value is on a command line                                                                                                                                                                          |
| `tmpfs`      | container path to size: the data of a test database belongs in memory                                                                                                                                                                                                          |
| `files`      | container path to host path, each bind-mounted read-only with the mode it has, so the image's user must be allowed to read it                                                                                                                                                  |
| `prepared`   | data that is built once on a machine and kept for later runs ([below](#prepared-data))                                                                                                                                                                                         |
| `deadlineMs` | how long the container may take to be ready, two minutes where absent; a pull of the image does not count                                                                                                                                                                      |

It answers `{ name, socket, folder }`, and disposes with `await using`. `name` is
the container's name and `socket` the socket's path on this machine. `folder` is
the run's own folder, which `socket` stands under: a program that is handed the
address of a server can check there that it is one of its own run. Disposal
returns once the container, its volumes and that folder are gone.

## Where the image comes from

Docker Hub and Amazon's registry ration pulls without an account per address,
and hosted machines share theirs with strangers. So an image such as
`mysql@sha256:…`, whether named at Docker Hub, `public.ecr.aws/docker/library`
or `mirror.gcr.io/library`, is pulled from the next of these three where one
refuses it. A digest names the same bytes in each. An image named by a tag
alone, or that is no official one, has the one place it names.

## How it ends

The container's stdin is a pipe the starting process holds. Its first process, a
line of `sh`, runs the image's own entrypoint and ends when that stdin closes,
which the kernel does whenever the starting process ends, SIGKILL included. The
server is killed rather than shut down, because its data goes with it, and Docker
removes the container and its volumes. No other process, later run or shared
cleaner is needed for that, one run's end never touches another's container, and
no container holds Docker's own socket.

That line of `sh` is process 1 of the container, so the image's entrypoint is
not.

A run that is killed, or ends without disposing, leaves nothing in `scratch`, and
its folder `run-container-XXXXXX` in the temporary folder. The next start of the
same user removes that, from whatever checkout, as long as it uses the same
temporary folder. The folder of a run that still lives stays. Each run holds an
exclusive lock on its folder (`flock(2)`) until its process is gone, a process
that is blocked or stopped included, and a start removes only a folder whose lock
it gets. A folder it cannot ask about stays too. It asks one folder after the
other, which takes a start some 35 to 55 ms for each run of this user that lives
at that moment.

`systemd-tmpfiles`, which clears old files from `/tmp` on many systems, skips a
folder that is locked and all that is in it, so a run that lives for weeks keeps
its socket. Another cleaner may not look at locks.

A run that is killed as it makes its folder, before the folder has its last name,
leaves an empty one named `run-container.XXXXXX`, with a dot. No start removes
it, since it looks the same as the folder of a run that is starting at that
moment. It stays until the system clears its temporary folder, and can be removed
by hand whenever no run is starting.

One case leaves a container. `docker run` makes one and then starts it, some
tenths of a second later, or longer on a busy machine. Where the starting process
**and** its `docker` client are both killed between the two, Docker keeps a
container that never ran, and the volume it made for it. This lists them, and
`docker rm --volumes <id>` removes one with its volume:

```sh
docker ps --all --filter status=created --filter name=^run-container-
```

One that another run is starting right then is listed too, for as long as that
takes. Where only the starting process is killed there, the client goes on and
the container ends as above.

## The socket

The container has no network, and a test inside a network namespace of its own
reaches its database like any other.

- **The server has to make it at `socket`.** `command` says so:
  `--socket=/run/sockets/db.sock` for MySQL and MariaDB, and for Redis
  `redis-server --port 0 --unixsocket /run/sockets/redis.sock --unixsocketperm 777`.
  Redis opens its socket to its own user alone without that last option. Postgres
  makes `/var/run/postgresql/.s.PGSQL.5432` without being told.
- **Other users of the machine cannot reach it.** It stands in the run's folder,
  which only its owner can enter.
- **Its path on this machine is short, whatever `scratch` is called.** Linux
  allows 107 bytes. The run's folder is made in the system's temporary folder,
  which `TMPDIR` names and which is `/tmp` otherwise, and the starter adds 24 bytes
  and the socket's name to its path. Where it does not fit in `/tmp` either, or
  this user cannot write there, the start is refused before a container is made,
  and says which.
- **A `TMPDIR` that is too long is passed over for `/tmp`**, without a word. For a
  socket named `db.sock` that is one of more than 76 bytes, and one byte less for
  each more in the name.
- **Docker has to see the same temporary folder**, since it mounts the socket's
  folder from there. One installed by snap has a `/tmp` of its own, and so has a
  job in a container that uses the Docker outside it, and there the mount fails
  or no socket appears. Set `TMPDIR` to a folder that both see at the same path,
  short enough not to be passed over. `folder` in the answer shows which one a run
  took.
- **The temporary folder is on this machine alone.** Whether another machine that
  shares it sees the locks is up to its filesystem.
- **Docker has to run on this machine's own kernel**, since a socket file does
  not cross into a virtual machine. That is Docker Engine on Linux. Docker
  Desktop and a Docker on another host are refused, and so are macOS and
  Windows.

## When it is ready

`ready` is asked again until it resolves, and the caller holds the socket only
after that, while a server listens on it. Give each attempt a timeout of its own:
one that hangs is not retried.

The database images start a temporary server on the same socket while they
initialise, so a `ready` that only connects can catch the wrong one. On MySQL and
MariaDB, `select @@skip_networking` answers 1 on the temporary server and 0 on
the real one, as in the example.

A container that ends before it is ready, or is not ready by the deadline,
rejects with its last lines of output, why the last attempt failed, and leaves
nothing behind. Past the deadline the error also says whether the socket was
there. It rejects once the container is gone, which on a busy machine is later
than `deadlineMs`.

The output is kept until the container ends, in a file without a name under
`scratch`, so a server that logs without end fills that disk.

## Prepared data

A database spends most of its start on its first one, and a test run then builds
the same schema again. With `prepared`, the first run on a machine does both and
keeps the server's data folder. Every later run with the same inputs starts a
server of its own, in memory, on a copy of that, and never runs `build`:

```ts
await using database = await startRunContainer({
  image: "mysql:8.0.42",
  socket: "/run/sockets/db.sock",
  command: ["--socket=/run/sockets/db.sock"],
  scratch,
  env: { MYSQL_ROOT_PASSWORD: "test" },
  tmpfs: { "/var/lib/mysql": "1g" },
  ready,
  prepared: {
    data: "/var/lib/mysql",
    from: [{ path: "migrations" }, { path: "seed.sql" }],
    folder: join(homedir(), ".cache", "app-test-data"),
    build: async (socketPath) => await migrateAndSeed(socketPath),
  },
});
```

| Input    | What it is                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `data`   | the container path of the server's data folder, which must be one of the paths of `tmpfs`                                  |
| `from`   | what `build` depends on: `{ text }`, or `{ path }` of a file or a folder on this machine, whose content and mode count     |
| `folder` | where the copies are kept, made where it is missing; every checkout of one user can share it                               |
| `build`  | handed the socket of a fresh server that `ready` accepted; resolves once the server holds the state to keep, still running |

**Which copy a run gets.** A copy is found by a hash of the image's digest,
`command`, `env`, `files`, `data`, `from` and how this release packs. Any change
to one of them builds a new copy. A file counts by its content and its mode,
since MySQL, for one, skips a config file that everyone can write, so two
checkouts share a copy only where their files have the same modes. Where a
checkout is on the machine does not count, nor does the order of `env`.

**An input that `from` forgets gives a run the wrong data**, without a word: the
run starts on what an older version of that input built. Name everything `build`
reads: the migrations, the seed, the script that applies them, and the lock file
where a package decides what they do. To test the list, change one input at a
time and start a run: one that builds writes
`Building the data of …, to be kept in …`, and an input whose change gives no
such line is missing. To be sure of one run, give it an empty `folder`.

**What a copy holds** is what the server wrote as it stopped, so a table kept in
memory alone, or a `SET GLOBAL`, is not in it. The run that builds also starts
from the copy, so it sees the same as every later one.

**`ready` must refuse the temporary server of a first start**
([above](#when-it-is-ready)), or `build` runs against one that is about to go. On
Postgres `show listen_addresses` is empty on the temporary server alone.

**Give the server a password that is written in the code.** One made per run is
another input per run, so no run would find a copy. No other user reaches the
socket. A copy holds the hashes of its passwords and is readable by its owner
alone (mode 600).

**Several runs at once** build a copy once. The first run that misses it builds it,
and the others say that they wait, and start from that. Where it is killed or its
`build` fails, the next one builds in its place. A run that has waited five
minutes builds the data for itself alone. A run that is killed while it builds leaves
nothing a later run would use: a copy gets its name only once it is whole and on
the disk. What it does leave, a part of a copy,
goes with the first build that comes more than an hour later, so a `build` ends
within the hour.

**Where a copy cannot be kept**, as in a folder that cannot be written or whose
disk has no `flock`, on a full disk, or with a server that does not stop cleanly, the run writes
`Building the data of … for this run alone: …` with the reason, builds it in its
own container and goes on. A `build` that fails is no such case, and rejects.

A run that finds out only once it packs has built by then, and **builds twice**.
Three kinds of image or `command` make that so on every run, and are better off
without `prepared`:

- an image without `tar`;
- a first process that does not run as root;
- a server wrapped in a shell that turns its status. `sh -c "server; exit 3"`
  does, and so does any shell that does not `exec` the server, since the stop
  signal then ends the shell.

**A start from a copy that fails** names the copy's path under the container's
output. Where the copy itself is broken, remove that file, and the next run
builds it again.

**A folder keeps 5 GB of copies**, those that a run took last, and the last one
whatever its size. A build that makes more removes the others, and a run that is
starting from one of those keeps the file until it is ready. Any other file in
the folder is left alone. A copy is the size of the data folder: with 150 small
tables, 219 MB for MySQL 8.0, 173 for MariaDB 11.8 and 51 for Postgres 17, most
of it the server's own log files. A smaller log, as with MySQL's
`--innodb-redo-log-capacity`, therefore makes room for more copies.
Removing the whole folder is safe whenever no run is starting.

**Deadlines.** `deadlineMs` bounds the start, then `build`, then the stop and the
packing, each on its own.

The server is stopped with the signal its image names, `SIGTERM` where it names
none, and has to end with status 0. The official images of MySQL, MariaDB and
Postgres do, and skip their first start where the data folder holds a server.

## Working inside the container

`name` is the container's name, for whatever a client on this machine cannot do:

```ts
const dump = Bun.spawn(
  [
    "docker",
    "exec",
    "-e",
    "MYSQL_PWD",
    database.name,
    "mysqldump",
    "--socket=/run/sockets/db.sock",
    "-uroot",
    "app",
  ],
  { env: { ...process.env, MYSQL_PWD: password } },
);
```

The path is the one inside the container, and `-e MYSQL_PWD` without a value
keeps the password off the command line.

## What the image needs

`sh` and `rm`, which every image built on a distribution has, Alpine included,
and an image with neither rejects with Docker's own error. `prepared` also needs
`tar`, and a first process that runs as root, as it does in the official images:
the copy belongs to this machine's user, and nobody else may read it.

A name in `env` that the `docker` client reads itself, such as `DOCKER_HOST`,
`HOME` or `PATH`, reaches the client too.

## What the machine needs

Docker Engine on Linux, which this user may use ([above](#the-socket)), and
`flock` on `PATH`, which is in util-linux. A start without `flock` is refused
before a container is made.

It runs under Bun, and under Node 24 or later, which is the first with
`await using`. The specifier resolves to `dist/run-container.js`, because node
refuses to strip types under `node_modules`; the source is
`run-container.ts`, `container.ts`, `run-folder.ts` and `prepared-data.ts`.
