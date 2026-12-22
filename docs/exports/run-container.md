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

| Input        | What it is                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `image`      | the image, pulled first where the machine does not have it                                                                                    |
| `socket`     | the path inside the container where the server makes its socket; its folder is mounted from this machine, so it holds nothing the image needs |
| `scratch`    | an existing folder on this machine that is the caller's own; keep its path short ([below](#the-socket))                                       |
| `ready`      | handed the socket's path on this machine; resolves once the server answers, rejects while it does not yet                                     |
| `command`    | the arguments after the image's own entrypoint; the image's own arguments where absent                                                        |
| `env`        | the container's variables, handed over through docker's environment, so no value is on a command line                                         |
| `tmpfs`      | container path to size: the data of a test database belongs in memory                                                                         |
| `files`      | container path to host path, each bind-mounted read-only with the mode it has, so the image's user must be allowed to read it                 |
| `deadlineMs` | how long the container may take to be ready, two minutes where absent; a pull of the image does not count                                     |

It answers `{ name, socket }`, the container's name and the socket's path on this
machine, and disposes with `await using`. Disposal returns once the container,
its volumes and its folder are gone.

## How it ends

The container's stdin is a pipe the starting process holds. Its first process, a
line of `sh`, runs the image's own entrypoint and ends when that stdin closes,
which the kernel does whenever the starting process ends, SIGKILL included. The
server is killed rather than shut down, because its data goes with it, and Docker
removes the container and its volumes. No other process, later run or shared
cleaner is involved, one run's end never touches another's container, and no
container holds Docker's own socket.

That line of `sh` is process 1 of the container, so the image's entrypoint is
not.

A run that is killed leaves two empty folders in `scratch`, one in the other, for
the caller to clear by its own rule. The inner one may belong to the image's own
user, and the caller can still remove it.

One case leaves more. `docker run` makes a container and then starts it, some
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
- **Other users of the machine cannot reach it.** The folder is inside one only
  its owner can enter.
- **Its path on this machine has at most 107 bytes**, which is Linux's limit. A
  longer one is refused before anything starts, with its length. The starter adds
  12 bytes and the socket's name to `scratch`.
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
and an image with neither rejects with Docker's own error. A name in `env` that
the `docker` client reads itself, such as `DOCKER_HOST`, `HOME` or `PATH`,
reaches the client too.

It runs under Bun: `bun test`, or a script Bun starts.
