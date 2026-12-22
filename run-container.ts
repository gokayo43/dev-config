/**
 * A container that lives exactly as long as the process that started it, and
 * is reached through a socket file alone.
 *
 * `docker run -i` gives the container a stdin that is a pipe this process
 * holds, and the container's first process ends when that stdin closes. The
 * kernel closes it whenever this process ends, SIGKILL included, so nothing has
 * to notice a dead run: no other process, no later run, no cleaner. `--rm`
 * then has Docker remove the container and its anonymous volumes.
 *
 * The container has no network, so a run inside a network namespace of its own
 * reaches it like any other. The server puts its socket in a folder of the run
 * that is mounted from this machine.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { release } from "node:os";
import { join, posix, resolve } from "node:path";

import { docker, dockerAnswer, DockerUnreachable, inspectedImage } from "./docker.ts";

const POLL_MS = 200;
const DEADLINE_MS = 120_000;
const REMOVAL_MS = 30_000;
const FAILURE_LINES = 30;
const FAILURE_BYTES = 65_536;
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;

/**
 * The container's first process, in POSIX `sh` because an Alpine image has no
 * bash. Its first argument is the folder of the socket, and the rest is the
 * image's own entrypoint with its arguments, which it runs. When that ends, or
 * stdin closes, it kills every process left in the container, empties the
 * folder, so a starter that was killed leaves no socket behind, and ends. The
 * server is killed rather than asked to stop: its data goes with it. A job `sh`
 * starts in the background reads /dev/null, so fd 3 keeps the container's stdin
 * for the `read`, which only its closing ends, since nothing is ever written to
 * it. It keeps what it knows in `$1` and `$2`, because a variable of its own
 * would overwrite the caller's of the same name in the server's environment.
 */
const UNTIL_STDIN_CLOSES = `
exec 3<&0
(shift; exec "$@") 3<&- &
set -- "$1" "$!"
{ read -r _; kill -9 "$2"; } <&3 &
wait "$2"
set -- "$1" "$?"
kill -9 -1 2>/dev/null
wait
rm -rf "$1"/* "$1"/.[!.]*
exit "$2"
`;

export interface RunContainerInput {
  readonly image: string;
  /**
   * The path inside the container where the server makes its socket, which
   * `command` tells the server: `--socket=/run/sockets/db.sock`. Its folder is
   * mounted from this machine, so it holds nothing the image needs.
   */
  readonly socket: string;
  /** An existing folder on this machine that is the caller's own; a run that is killed leaves empty folders in it. */
  readonly scratch: string;
  /** The arguments after the image's own entrypoint; the image's own where absent. */
  readonly command?: readonly string[];
  /** Reaches the container through docker's own environment, so no value is on a command line. */
  readonly env?: Readonly<Record<string, string>>;
  /** Container path to size, such as `{ "/var/lib/mysql": "1g" }`. */
  readonly tmpfs?: Readonly<Record<string, string>>;
  /** Container path to the path on this machine that is bind-mounted there, read-only. */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * Handed the socket's path on this machine. Resolves once the server answers
   * and rejects while it does not yet. Give each attempt a timeout of its own.
   */
  readonly ready: (socket: string) => Promise<void>;
  /** How long the container may take to be ready, a pull of its image not counted. */
  readonly deadlineMs?: number;
}

export interface RunContainer extends AsyncDisposable {
  /** The container's name, for `docker exec` and its like. */
  readonly name: string;
  /** The path of the server's socket on this machine. */
  readonly socket: string;
}

/** The two fields of an image's config that say what it runs; either is null or absent where the image sets none. */
interface ImageCommand {
  readonly Entrypoint?: readonly string[] | null;
  readonly Cmd?: readonly string[] | null;
}

/**
 * Refuses a Docker this module cannot work with. A socket file is reached only
 * through the kernel its server runs on, so Docker has to run on this
 * machine's own: not in a virtual machine and not on another host.
 */
async function requireDocker(): Promise<void> {
  if (Bun.which("docker") === null) throw new DockerUnreachable("`docker` is not on PATH");
  const endpoint = await asked("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  if (!endpoint.startsWith("unix://")) throw elsewhere(`at ${endpoint}`);
  const kernel = await asked("version", "--format", "{{.Server.KernelVersion}}");
  if (kernel !== release()) {
    throw elsewhere(`on kernel ${kernel} and this machine on ${release()}`);
  }
}

/** The answer to a question about Docker itself, which fails only where Docker cannot be reached. */
async function asked(...question: readonly string[]): Promise<string> {
  const { code, stdout, stderr } = await dockerAnswer(question);
  if (code !== 0) throw new DockerUnreachable(stderr);
  return stdout;
}

function elsewhere(where: string): Error {
  return new Error(
    `Docker runs ${where}, and a container's socket file is reached only on the kernel it was made on: install Docker Engine on Linux, in place of Docker Desktop`,
  );
}

/**
 * What the container runs. Read from the image because `--entrypoint sh` drops
 * the image's entrypoint and its default arguments, and both must still run.
 */
async function commandOf({ image, command }: RunContainerInput): Promise<readonly string[]> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- the two fields are Docker's documented image config, and docker answered 0
  const config: ImageCommand = JSON.parse(await inspectedImage(image, "{{json .Config}}"));
  return [...(config.Entrypoint ?? []), ...(command ?? config.Cmd ?? [])];
}

/** `--mount` reads its value as one CSV record, so a comma or a quote in a path needs the quoting. */
function bindMount(host: string, container: string, ...options: readonly string[]): string {
  const fields = ["type=bind", `source=${resolve(host)}`, `target=${container}`, ...options];
  return `--mount=${fields.map((field) => `"${field.replaceAll('"', '""')}"`).join(",")}`;
}

/** Refuses a path no client on this machine could connect to; the short one inside the container would still work. */
function requireShortPath(socket: string): void {
  const bytes = Buffer.byteLength(socket);
  if (bytes > SOCKET_PATH_BYTES) {
    throw new Error(
      `the socket path ${socket} is ${bytes} bytes and Linux allows ${SOCKET_PATH_BYTES}: give a shorter \`scratch\``,
    );
  }
}

/**
 * A file with no name, for the container's output: it takes the output of a
 * container whose starter blocks its event loop, where a full pipe would stop
 * the server, and it is gone with the last process that holds it.
 */
function unnamedFile(folder: string): number {
  const path = join(folder, "output");
  const fd = openSync(path, "wx+", 0o600);
  unlinkSync(path);
  return fd;
}

/** The last lines of a file still being written; read by position, since its writers share the descriptor's offset. */
function lastLines(fd: number): string {
  const { size } = fstatSync(fd);
  const from = Math.max(0, size - FAILURE_BYTES);
  const tail = Buffer.alloc(size - from);
  readSync(fd, tail, 0, tail.length, from);
  return tail.toString().trim().split("\n").slice(-FAILURE_LINES).join("\n");
}

/**
 * Rejects where no server listens on the socket. The kernel refuses the
 * connection as soon as the server has ended, before Docker has noticed, so a
 * `ready` that resolved without the server never passes for a live one.
 */
async function requireListener(socket: string): Promise<void> {
  try {
    const connection = await Bun.connect({ unix: socket, socket: { data() {} } });
    connection.end();
  } catch (error) {
    throw new Error("`ready` resolved, but no server listens on the socket", { cause: error });
  }
}

/**
 * Asks `ready` until it resolves, with a pause after each refusal, and gives up
 * the moment the container ends or the deadline passes, in an attempt or in a
 * pause. Answers why it gave up, with the last refusal, or nothing once the
 * server is ready.
 */
async function untilReady(
  { ready, deadlineMs = DEADLINE_MS }: RunContainerInput,
  socket: string,
  exited: Promise<number>,
): Promise<string | undefined> {
  const late = Promise.withResolvers<string>();
  const timer = setTimeout(() => {
    const found = existsSync(socket) ? "the socket was there" : "there was no socket";
    late.resolve(`was not ready within ${deadlineMs} ms; ${found} at ${socket}`);
  }, deadlineMs);
  const ended = exited.then((code) => `ended with status ${code} before it was ready`);
  const stopped = Promise.race([late.promise, ended]).then((why) => ({ why }));

  let refusal = "";
  const answered = async (): Promise<boolean> => {
    try {
      await ready(socket);
      await requireListener(socket);
      return true;
    } catch (error) {
      refusal = `; the last attempt failed with "${error instanceof Error ? error.message : String(error)}"`;
      await Bun.sleep(POLL_MS);
      return false;
    }
  };
  let outcome: boolean | { readonly why: string } = false;
  while (outcome === false) outcome = await Promise.race([stopped, answered()]);
  clearTimeout(timer);
  return outcome === true ? undefined : `${outcome.why}${refusal}`;
}

/** Resolves once Docker has no container of that name, which a `docker run` that was itself killed does not wait for. */
async function untilRemoved(name: string): Promise<void> {
  const deadline = Date.now() + REMOVAL_MS;
  const listed = ["container", "ls", "--all", "--quiet", "--filter", `name=^${name}$`];
  while ((await docker(listed)) !== "") {
    if (Date.now() >= deadline) {
      throw new Error(
        `the container ${name} is still there ${REMOVAL_MS} ms after it was ended; \`docker rm --force --volumes ${name}\` removes it`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
}

/** What a container is given on this machine, gone once it is disposed. */
interface Place extends AsyncDisposable {
  /** The folder mounted where the server makes its socket. */
  readonly folder: string;
  readonly socket: string;
  /** The open file that takes the container's output. */
  readonly output: number;
}

async function madePlace(input: RunContainerInput): Promise<Place> {
  await using made = new AsyncDisposableStack();
  // `mkdtemp` makes a folder only its owner can enter, which keeps other users
  // of the machine from the socket in the folder inside it. That one is open
  // to all, because the server runs as the image's own user, and MySQL's
  // entrypoint gives the folder to that user, which this one must still empty.
  const own = await mkdtemp(join(resolve(input.scratch), "r-"));
  made.defer(async () => await rm(own, { recursive: true, force: true }));
  const folder = join(own, "s");
  const socket = join(folder, posix.basename(input.socket));
  requireShortPath(socket);
  const output = unnamedFile(own);
  made.defer(() => closeSync(output));
  await mkdir(folder);
  await chmod(folder, 0o777);
  const kept = made.move();
  return {
    folder,
    socket,
    output,
    [Symbol.asyncDispose]: async () => await kept.disposeAsync(),
  };
}

/** The one `docker run`, whose container lives until the stdin of the client answered here closes. */
function run(
  input: RunContainerInput,
  command: readonly string[],
  name: string,
  { folder, output }: Place,
) {
  const { env = {}, tmpfs = {}, files = {} } = input;
  const inside = posix.dirname(input.socket);
  return Bun.spawn(
    [
      "docker",
      "run",
      "--rm",
      "--interactive",
      "--pull=never",
      `--name=${name}`,
      "--network=none",
      ...Object.keys(env).map((variable) => `--env=${variable}`),
      ...Object.entries(tmpfs).map(([path, size]) => `--tmpfs=${path}:size=${size}`),
      ...Object.entries(files).map(([path, host]) => bindMount(host, path, "readonly")),
      bindMount(folder, inside),
      "--entrypoint=sh",
      input.image,
      "-c",
      UNTIL_STDIN_CLOSES,
      "sh",
      inside,
      ...command,
    ],
    {
      env: { ...process.env, ...env },
      stdin: "pipe",
      stdout: output,
      stderr: output,
      // A process group of its own: a Ctrl-C in the terminal reaches this
      // process alone, which then decides when the container goes.
      detached: true,
    },
  );
}

/**
 * Starts one container and answers its name and its socket once `ready` has
 * resolved. The container ends when it is disposed or when this process ends,
 * however it ends. Rejects, with the container's last output and nothing left
 * behind, where it ends or the deadline passes before it is ready.
 */
export async function startRunContainer(input: RunContainerInput): Promise<RunContainer> {
  await requireDocker();
  const command = await commandOf(input);

  await using started = new AsyncDisposableStack();
  const place = started.use(await madePlace(input));
  const name = `run-container-${randomUUID()}`;
  const client = run(input, command, name, place);
  const end = async () => {
    client.ref();
    await client.stdin.end();
    return await client.exited;
  };
  started.defer(async () => {
    await end();
    await untilRemoved(name);
  });

  const failure = await untilReady(input, place.socket, client.exited);
  if (failure !== undefined) {
    // Its output is whole only once the client has copied the last of it.
    await end();
    throw new Error(`${input.image} ${failure}; its last output:\n${lastLines(place.output)}`);
  }

  // An undisposed container holds no script open: the script ends, and the container with it.
  client.unref();
  const running = started.move();
  return {
    name,
    socket: place.socket,
    [Symbol.asyncDispose]: async () => await running.disposeAsync(),
  };
}
