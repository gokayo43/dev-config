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
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { closeSync, existsSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { createConnection } from "node:net";
import { release } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import type { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import { docker, dockerAnswer, DockerUnreachable, ended, inspectedImage } from "./docker.ts";
import { messageOf } from "./errors.ts";
import { must } from "./narrowing.ts";
import { runFolder } from "./run-folder.ts";

const POLL_MS = 200;
const DEADLINE_MS = 120_000;
const REMOVAL_MS = 30_000;
const FAILURE_LINES = 30;
const FAILURE_BYTES = 65_536;

/**
 * Where a container has the packed data: a file it fills when it packs, and
 * reads when it unpacks. Compressed where the image has `zstd`: a MySQL's 365 MB
 * of data make 40 then, and every build writes a copy to the machine's drive.
 */
export const PACKED = "/prepared-data";

/**
 * The same data uncompressed, in the data folder and so in memory, while it is
 * packed or unpacked. A pipe between `tar` and `zstd` would need no room, but with
 * 20 runnable processes a core a server was ready through one in up to 113
 * seconds, and 1.6 seconds later than without compression through this file.
 */
export const UNPACKED = ".prepared-data";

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
  if command -v zstd >/dev/null; then
    tar -cf "$2/${UNPACKED}" --exclude="./${UNPACKED}" -C "$2" . && zstd -1 -qc "$2/${UNPACKED}" > ${PACKED}
  else
    tar -cf ${PACKED} -C "$2" .
  fi
  set -- "$1" "$2" "$?"
fi
kill -9 -1 2>/dev/null
wait
rm -rf "$1"/* "$1"/.[!.]*
exit "$3"
`;

export interface ContainerInput {
  readonly image: string;
  /**
   * The path inside the container where the server makes its socket, which
   * `command` tells the server: `--socket=/run/sockets/db.sock`. Its folder is
   * mounted from this machine, so it holds nothing the image needs.
   */
  readonly socket: string;
  /**
   * An existing folder on this machine that is the caller's own. The disk under
   * it holds the container's output, in a file without a name, so a run that is
   * killed leaves nothing in it.
   */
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
  /**
   * How long the container may take to be ready, a pull of its image not
   * counted. A run that builds prepared data has as long again for the build,
   * and again for the server to stop and its data to be packed.
   */
  readonly deadlineMs?: number;
}

export interface RunContainer extends AsyncDisposable {
  /** The container's name, for `docker exec` and its like. */
  readonly name: string;
  /** The path of the server's socket on this machine. */
  readonly socket: string;
  /** This run's own folder on this machine, which `socket` stands under and no other run's does. */
  readonly folder: string;
}

/** What is read of an image's config; each is null or absent where the image sets none. */
interface ImageConfig {
  readonly Entrypoint?: readonly string[] | null;
  readonly Cmd?: readonly string[] | null;
  readonly StopSignal?: string | null;
}

/** One container to run, with nothing left to look up or to fill in. */
export interface Container extends Required<ContainerInput> {
  /** The digest Docker knows the image by, which a tag that moves does not change. */
  readonly id: string;
  /** All that it runs, the image's own entrypoint included. */
  readonly command: readonly string[];
  /** The signal the image says its server stops cleanly on, as `kill` reads it. */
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
 * What the input and its image say together, once Docker is one this module can
 * work with. The entrypoint and its arguments are read from the image because
 * `--entrypoint sh` drops both, and both must still run.
 */
export async function resolved(input: ContainerInput): Promise<Container> {
  await requireDocker();
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- the fields are Docker's documented answer about an image, and docker answered 0
  const { Id, Config }: { readonly Id: string; readonly Config: ImageConfig } = JSON.parse(
    await inspectedImage(input.image, "{{json .}}"),
  );
  return {
    ...input,
    env: input.env ?? {},
    tmpfs: input.tmpfs ?? {},
    files: input.files ?? {},
    deadlineMs: input.deadlineMs ?? DEADLINE_MS,
    id: Id,
    command: [...(Config.Entrypoint ?? []), ...(input.command ?? Config.Cmd ?? [])],
    stopSignal: (Config.StopSignal ?? "TERM").replace(/^SIG/, ""),
  };
}

/** `--mount` reads its value as one CSV record, so a comma or a quote in a path needs the quoting. */
function bindMount(host: string, container: string, ...options: readonly string[]): string {
  const fields = ["type=bind", `source=${resolve(host)}`, `target=${container}`, ...options];
  return `--mount=${fields.map((field) => `"${field.replaceAll('"', '""')}"`).join(",")}`;
}

/**
 * A file with no name, for the container's output: it takes the output of a
 * container whose starter blocks its event loop, where a full pipe would stop
 * the server, and it is gone with the last process that holds it.
 */
function unnamedFile(folder: string): number {
  const path = join(folder, `run-container-${randomUUID()}`);
  const fd = openSync(path, "wx+", 0o600);
  unlinkSync(path);
  return fd;
}

/** The last lines of a file still being written; read by position, since its writers share the descriptor's offset. */
export function lastLines(fd: number): string {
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
export function timeLimit(ms: number): Disposable & { readonly passed: Promise<void> } {
  const { promise, resolve: pass } = Promise.withResolvers<void>();
  const timer = setTimeout(pass, ms);
  return { passed: promise, [Symbol.dispose]: () => clearTimeout(timer) };
}

/**
 * Asks `ready` until it resolves, with a pause after each refusal, and gives up
 * the moment the container ends or the deadline passes, in an attempt or in a
 * pause. Answers why it gave up, with the last refusal, or nothing once the
 * server is ready.
 */
async function untilReady(
  { ready, deadlineMs }: Container,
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
  /** This run's own folder. */
  readonly folder: string;
  /** The folder in it that is mounted where the server makes its socket. */
  readonly mounted: string;
  readonly socket: string;
  /** The open file that takes the container's output. */
  readonly output: number;
}

async function madePlace(input: Container): Promise<Place> {
  await using made = new AsyncDisposableStack();
  const beneath = join("s", posix.basename(input.socket));
  const own = made.use(await runFolder(beneath));
  const socket = join(own.path, beneath);
  // Other users of the machine cannot enter the run's own folder, which keeps
  // them from the socket in the one inside it. That one is open to all, because
  // the server runs as the image's own user, and MySQL's entrypoint gives the
  // folder to that user, which this one must still empty.
  const mounted = dirname(socket);
  await mkdir(mounted);
  await chmod(mounted, 0o777);
  const output = unnamedFile(resolve(input.scratch));
  made.defer(() => closeSync(output));
  const kept = made.move();
  return {
    folder: own.path,
    mounted,
    socket,
    output,
    [Symbol.asyncDispose]: async () => await kept.disposeAsync(),
  };
}

/** A data folder to pack once its server has stopped cleanly, and the file on this machine it is packed into. */
interface Packs {
  readonly data: string;
  readonly into: string;
}

/** The one `docker run`, whose container lives until the stdin of the client answered here closes. */
function run(
  { id, command, socket, env, tmpfs, files }: Container,
  packs: Packs | undefined,
  name: string,
  { mounted, output }: Place,
) {
  const inside = posix.dirname(socket);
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
      bindMount(mounted, inside),
      ...(packs === undefined ? [] : [bindMount(packs.into, PACKED)]),
      "--entrypoint=sh",
      id,
      "-c",
      FIRST_PROCESS,
      "sh",
      inside,
      packs?.data ?? "",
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
export interface Ready {
  readonly socket: string;
  readonly stdin: Writable;
  readonly exited: Promise<number>;
  readonly output: number;
}

/**
 * Runs one container, and hands it over once it is ready and `finish` has
 * resolved. `finish` answers why the container is given up, or nothing.
 */
export async function started(
  container: Container,
  finish: (ready: Ready) => Promise<string | undefined> = async () => undefined,
  packs?: Packs,
): Promise<RunContainer> {
  await using made = new AsyncDisposableStack();
  const place = made.use(await madePlace(container));
  const name = `run-container-${randomUUID()}`;
  const { client, stdin, exited } = run(container, packs, name, place);
  const end = async () => {
    client.ref();
    stdin.end();
    await exited;
  };
  made.defer(async () => {
    await end();
    await untilRemoved(name);
  });

  const { folder, socket, output } = place;
  const failure =
    (await untilReady(container, socket, exited)) ??
    (await finish({ socket, stdin, exited, output }));
  if (failure !== undefined) {
    // Its output is whole only once the client has copied the last of it.
    await end();
    throw new Error(`${container.image} ${failure}; its last output:\n${lastLines(output)}`);
  }

  // An undisposed container holds no script open: the script ends, and the container with it.
  client.unref();
  const running = made.move();
  return { name, socket, folder, [Symbol.asyncDispose]: async () => await running.disposeAsync() };
}
