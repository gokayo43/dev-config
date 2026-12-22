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
 *
 * With `prepared`, the server's data is built once. A container builds it, stops
 * its server and packs the data folder, and every run then starts a container
 * whose data folder is unpacked from that before its server starts.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { release } from "node:os";
import { join, posix, resolve } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { docker, dockerAnswer, DockerUnreachable, ended, inspectedImage } from "./docker.ts";
import { CannotKeep, heldCopy, nameFor, type Source } from "./kept-copies.ts";
import { must } from "./narrowing.ts";

const POLL_MS = 200;
const DEADLINE_MS = 120_000;
const REMOVAL_MS = 30_000;
const FAILURE_LINES = 30;
const FAILURE_BYTES = 65_536;
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;

/**
 * Where a container finds the packed data: a file it fills when it packs, and
 * reads when it unpacks. It is not compressed: with 20 runnable processes a
 * core, a MySQL with 219 MB of data was ready in 6 to 15 seconds, and in 8 to
 * 113 through the pipe that a `zstd` beside `tar` needs.
 */
const PACKED = "/prepared-data";

/**
 * The container's first process, in POSIX `sh` because an Alpine image has no
 * bash. Its arguments are the folder of the socket, the data folder to pack or
 * nothing, and the image's own entrypoint with its arguments, which it runs. A
 * line on stdin names a signal it sends that server, and a server that ends with
 * status 0 where there is a folder to pack has it packed. When all that ends, or
 * stdin closes, it kills every process left in the container, empties the
 * socket's folder, so a starter that was killed leaves no socket behind, and
 * ends. The server is killed rather than asked to stop: its data goes with it.
 * A job `sh` starts in the background reads /dev/null, so fd 3 keeps the
 * container's stdin for the `read`. It keeps what it knows in `$1` to `$3`,
 * because a variable of its own would overwrite the caller's of the same name in
 * the server's environment; the loop's own is set where no server starts.
 */
const FIRST_PROCESS = `
exec 3<&0
(shift 2; exec "$@") 3<&- &
set -- "$1" "$2" "$!"
{ while read -r signal; do kill -"$signal" "$3"; done; kill -9 -1; } <&3 &
wait "$3"
set -- "$1" "$2" "$?"
if [ -n "$2" ] && [ "$3" = 0 ]; then
  tar -cf ${PACKED} -C "$2" .
  set -- "$1" "$2" "$?"
fi
kill -9 -1 2>/dev/null
wait
rm -rf "$1"/* "$1"/.[!.]*
exit "$3"
`;

/** Runs in the server's place: fills the data folder `$1` and becomes the entrypoint, which finds a server's data there. */
const UNPACK = `tar -xpf ${PACKED} -C "$1" && shift && exec "$@"`;

/** Data that is built once on a machine and kept for every later run with the same inputs. */
export interface PreparedData {
  /** The container path of the server's data folder, one of the paths of `tmpfs`. */
  readonly data: string;
  /**
   * What `build` reads that the container's own inputs do not say: a text, or
   * the path on this machine of a file or a folder, whose content counts. One
   * that is forgotten here gives a later run a copy of something else.
   */
  readonly from: readonly Source[];
  /** Where the copies are kept on this machine, made where it is missing; the checkouts of one user share it. */
  readonly folder: string;
  /** Handed the socket of a fresh server that is ready; resolves once it holds the state to keep. */
  readonly build: (socket: string) => Promise<void>;
}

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
  /** The data to start from, built where no earlier run on this machine has. */
  readonly prepared?: PreparedData;
  /**
   * How long the container may take to be ready, a pull of its image not
   * counted. A run that builds `prepared` has as long again for the build, and
   * again for the server to stop and its data to be packed.
   */
  readonly deadlineMs?: number;
}

export interface RunContainer extends AsyncDisposable {
  /** The container's name, for `docker exec` and its like. */
  readonly name: string;
  /** The path of the server's socket on this machine. */
  readonly socket: string;
}

/** What is read of an image's config; each is null or absent where the image sets none. */
interface ImageConfig {
  readonly Entrypoint?: readonly string[] | null;
  readonly Cmd?: readonly string[] | null;
  readonly StopSignal?: string | null;
}

interface Image {
  /** The digest Docker knows it by, which a tag that moves does not change. */
  readonly id: string;
  /** What its container runs. */
  readonly command: readonly string[];
  /** The signal it says its server stops cleanly on, as `kill` reads it. */
  readonly stopSignal: string;
}

/**
 * Refuses a Docker this module cannot work with. A socket file is reached only
 * through the kernel its server runs on, so Docker has to run on this
 * machine's own: not in a virtual machine and not on another host.
 */
async function requireDocker(): Promise<void> {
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
 * The entrypoint and its arguments are read from the image because
 * `--entrypoint sh` drops both, and both must still run.
 */
async function imageOf({ image, command }: RunContainerInput): Promise<Image> {
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- the fields are Docker's documented answer about an image, and docker answered 0
  const { Id, Config }: { readonly Id: string; readonly Config: ImageConfig } = JSON.parse(
    await inspectedImage(image, "{{json .}}"),
  );
  return {
    id: Id,
    command: [...(Config.Entrypoint ?? []), ...(command ?? Config.Cmd ?? [])],
    stopSignal: (Config.StopSignal ?? "TERM").replace(/^SIG/, ""),
  };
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
  const connection = createConnection(socket);
  try {
    await once(connection, "connect");
  } catch (error) {
    throw new Error("`ready` resolved, but no server listens on the socket", { cause: error });
  } finally {
    connection.destroy();
  }
}

/** Resolves once `ms` have passed, and holds no script open once it is disposed. */
function timeLimit(ms: number): Disposable & { readonly passed: Promise<void> } {
  const { promise, resolve: pass } = Promise.withResolvers<void>();
  const timer = setTimeout(pass, ms);
  return { passed: promise, [Symbol.dispose]: () => clearTimeout(timer) };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  using limit = timeLimit(deadlineMs);
  const late = limit.passed.then(() => {
    const found = existsSync(socket) ? "the socket was there" : "there was no socket";
    return `was not ready within ${deadlineMs} ms; ${found} at ${socket}`;
  });
  const over = exited.then((code) => `ended with status ${code} before it was ready`);
  const stopped = Promise.race([late, over]).then((why) => ({ why }));

  let refusal = "";
  const answered = async (): Promise<boolean> => {
    try {
      await ready(socket);
      await requireListener(socket);
      return true;
    } catch (error) {
      refusal = `; the last attempt failed with "${messageOf(error)}"`;
      await sleep(POLL_MS);
      return false;
    }
  };
  let outcome: boolean | { readonly why: string } = false;
  while (outcome === false) outcome = await Promise.race([stopped, answered()]);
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
    await sleep(POLL_MS);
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

/** How one container is run: what the first process is told beside `input`, and what is mounted for it. */
interface Launch {
  readonly image: string;
  readonly command: readonly string[];
  /** The data folder to pack once its server has stopped cleanly. */
  readonly packs?: string;
  readonly mounts?: readonly string[];
}

/** The one `docker run`, whose container lives until the stdin of the client answered here closes. */
function run(
  input: RunContainerInput,
  { image, command, packs = "", mounts = [] }: Launch,
  name: string,
  { folder, output }: Place,
) {
  const { env = {}, tmpfs = {}, files = {} } = input;
  const inside = posix.dirname(input.socket);
  const client = spawn(
    "docker",
    [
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
      ...mounts,
      "--entrypoint=sh",
      image,
      "-c",
      FIRST_PROCESS,
      "sh",
      inside,
      packs,
      ...command,
    ],
    {
      env: { ...process.env, ...env },
      stdio: ["pipe", output, output],
      // A process group of its own: a Ctrl-C in the terminal reaches this
      // process alone, which then decides when the container goes.
      detached: true,
    },
  );
  // A container that has ended takes no more input, which its status tells.
  const stdin = must(client.stdin);
  stdin.on("error", () => {});
  return { client, stdin, exited: ended(client) };
}

/** A container that is ready, as the code that finishes its start sees it. */
interface Ready {
  readonly socket: string;
  readonly stdin: Writable;
  readonly exited: Promise<number>;
  readonly output: number;
}

/**
 * Runs one container, and hands it over once it is ready and `finish` has
 * resolved. `finish` answers why the container is given up, or nothing.
 */
async function started(
  input: RunContainerInput,
  launch: Launch,
  finish: (ready: Ready) => Promise<string | undefined> = async () => undefined,
): Promise<RunContainer> {
  await using made = new AsyncDisposableStack();
  const place = made.use(await madePlace(input));
  const name = `run-container-${randomUUID()}`;
  const { client, stdin, exited } = run(input, launch, name, place);
  const end = async () => {
    client.ref();
    stdin.end();
    await exited;
  };
  made.defer(async () => {
    await end();
    await untilRemoved(name);
  });

  const { socket, output } = place;
  const failure =
    (await untilReady(input, socket, exited)) ?? (await finish({ socket, stdin, exited, output }));
  if (failure !== undefined) {
    // Its output is whole only once the client has copied the last of it.
    await end();
    throw new Error(`${input.image} ${failure}; its last output:\n${lastLines(output)}`);
  }

  // An undisposed container holds no script open: the script ends, and the container with it.
  client.unref();
  const running = made.move();
  return { name, socket, [Symbol.asyncDispose]: async () => await running.disposeAsync() };
}

/** Runs `build` on a server that is ready. Answers why it gave up, or nothing once the state is there. */
async function built(
  { build }: PreparedData,
  { deadlineMs = DEADLINE_MS }: RunContainerInput,
  { socket, exited }: Ready,
): Promise<string | undefined> {
  using limit = timeLimit(deadlineMs);
  return await Promise.race([
    exited.then((code) => `ended with status ${code} during \`build\``),
    limit.passed.then(() => `was not built within ${deadlineMs} ms`),
    build(socket).then(
      () => undefined,
      (error: unknown) => `failed in \`build\` with "${messageOf(error)}"`,
    ),
  ]);
}

/**
 * Has a built server stop and its data packed, after which its container ends.
 * A server that was killed instead would leave data that every start has to
 * recover, so the data of one that does not stop cleanly is not kept.
 */
async function packed(
  { stopSignal }: Image,
  { deadlineMs = DEADLINE_MS }: RunContainerInput,
  { stdin, exited, output }: Ready,
): Promise<undefined> {
  using limit = timeLimit(deadlineMs);
  stdin.write(`${stopSignal}\n`);
  const status = await Promise.race([exited, limit.passed]);
  if (status === 0) return;
  const how = status === undefined ? `took over ${deadlineMs} ms` : `ended with status ${status}`;
  const said = lastLines(output).split("\n").slice(-2).join("; ");
  throw new CannotKeep(`stopping the server and packing its data ${how}: ${said}`);
}

/** Starts a server on data that is built once on this machine; the run that builds it starts from the copy like every later one. */
async function startedPrepared(
  input: RunContainerInput,
  prepared: PreparedData,
  image: Image,
): Promise<RunContainer> {
  const { env = {}, files = {} } = input;
  const { data, from, folder } = prepared;
  const what = `the data of ${input.image}`;
  // By its digest: a copy named for one image is never built by, or handed to, the next one of its tag.
  const launch = { image: image.id, command: image.command };
  const name = async () => await nameFor({ ...launch, env, files, data, from });
  try {
    await using copy = await heldCopy({ folder, what, name }, async (path) => {
      const packing = { ...launch, packs: data, mounts: [bindMount(path, PACKED)] };
      await using _ = await started(
        input,
        packing,
        async (ready) =>
          (await built(prepared, input, ready)) ?? (await packed(image, input, ready)),
      );
    });
    const unpacking = {
      ...launch,
      command: ["sh", "-c", UNPACK, "sh", data, ...image.command],
      mounts: [bindMount(copy.path, PACKED, "readonly")],
    };
    return await started(input, unpacking, async () => {
      await copy.used();
      return undefined;
    });
  } catch (error) {
    if (!(error instanceof CannotKeep)) throw error;
    process.stderr.write(`Building ${what} for this run alone: ${error.message}\n`);
  }
  return await started(input, launch, async (ready) => await built(prepared, input, ready));
}

/**
 * Starts one container and answers its name and its socket once `ready` has
 * resolved. The container ends when it is disposed or when this process ends,
 * however it ends. Rejects, with the container's last output and nothing left
 * behind, where it ends or the deadline passes before it is ready.
 */
export async function startRunContainer(input: RunContainerInput): Promise<RunContainer> {
  const { prepared, tmpfs = {} } = input;
  if (prepared !== undefined && !(prepared.data in tmpfs)) {
    throw new Error(
      `\`prepared.data\` is ${prepared.data}, which is none of the paths of \`tmpfs\``,
    );
  }
  await requireDocker();
  const image = await imageOf(input);
  return prepared === undefined
    ? await started(input, { image: input.image, command: image.command })
    : await startedPrepared(input, prepared, image);
}
