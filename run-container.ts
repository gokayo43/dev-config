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
import { closeSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { release } from "node:os";
import { join, posix, resolve } from "node:path";

const POLL_MS = 200;
const DEADLINE_MS = 120_000;
const REMOVAL_MS = 30_000;
const FAILURE_LINES = 30;
const FAILURE_BYTES = 65_536;
/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;

/**
 * The container's first process, in POSIX `sh` because an Alpine image has no
 * bash. Its first argument is the folder of the sockets, and the rest is the
 * image's own entrypoint with its arguments, which it runs. When that ends, or
 * stdin closes, it kills every process left in the container, empties the
 * folder, so a starter that was killed leaves no socket behind, and ends. The
 * server is killed rather than asked to stop: its data goes with it. A job `sh`
 * starts in the background reads /dev/null, so fd 3 keeps the container's stdin
 * for the `read`, which only its closing ends, since nothing is ever written to
 * it.
 */
const UNTIL_STDIN_CLOSES = `
exec 3<&0
sockets=$1
shift
"$@" 3<&- &
server=$!
{ read -r _; kill -9 "$server"; } <&3 &
wait "$server"
status=$?
kill -9 -1 2>/dev/null
wait
rm -rf "$sockets"/* "$sockets"/.[!.]*
exit "$status"
`;

export interface RunContainerInput {
  readonly image: string;
  /**
   * The folder inside the container where the server puts its socket files.
   * `command` tells the server so: `--socket=/run/sockets/db.sock`.
   */
  readonly sockets: string;
  /** An existing folder on this machine that is the caller's own; a run that is killed leaves empty folders in it. */
  readonly scratch: string;
  /** The arguments after the image's own entrypoint; the image's own where absent. */
  readonly command?: readonly string[];
  /** Reaches the container through docker's own environment, so no value is on a command line. */
  readonly env?: Readonly<Record<string, string>>;
  /** Container path to size, such as `{ "/var/lib/mysql": "1g" }`. */
  readonly tmpfs?: Readonly<Record<string, string>>;
  /** Host path to container path, each bind-mounted read-only. */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * Handed the folder on this machine that holds the socket files. Resolves
   * once the server answers and rejects while it does not yet. Give each
   * attempt a timeout of its own.
   */
  readonly ready: (sockets: string) => Promise<void>;
  /** How long the container may take to be ready, a pull of its image not counted. */
  readonly deadlineMs?: number;
}

export interface RunContainer extends AsyncDisposable {
  /** The container's full id, for `docker exec` and its like. */
  readonly id: string;
  /** The folder on this machine that holds the server's socket files. */
  readonly sockets: string;
}

interface Answer {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** The two fields of an image's config that say what it runs; either is null or absent where the image sets none. */
interface ImageCommand {
  readonly Entrypoint?: readonly string[] | null;
  readonly Cmd?: readonly string[] | null;
}

async function docker(...args: readonly string[]): Promise<Answer> {
  const child = Bun.spawn(["docker", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

/**
 * Refuses a Docker this module cannot work with. A socket file is reached only
 * through the kernel its server runs on, so Docker has to run on this
 * machine's own: not in a virtual machine and not on another host.
 */
async function requireDocker(): Promise<void> {
  if (Bun.which("docker") === null) {
    throw new Error("Docker cannot be reached: `docker` is not on PATH");
  }
  const endpoint = await docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  if (endpoint.code !== 0) throw new Error(`Docker cannot be reached: ${endpoint.stderr}`);
  if (!endpoint.stdout.startsWith("unix://")) throw elsewhere(`at ${endpoint.stdout}`);
  const kernel = await docker("version", "--format", "{{.Server.KernelVersion}}");
  if (kernel.code !== 0) throw new Error(`Docker cannot be reached: ${kernel.stderr}`);
  if (kernel.stdout !== release()) {
    throw elsewhere(`on kernel ${kernel.stdout} and this machine on ${release()}`);
  }
}

function elsewhere(where: string): Error {
  return new Error(
    `Docker runs ${where}, and a container's socket file is reached only on the kernel it was made on: install Docker Engine on Linux, in place of Docker Desktop`,
  );
}

/**
 * What the image runs, pulled first where this machine does not have it. Read
 * because `--entrypoint sh` drops the image's entrypoint and its default
 * arguments, and both must still run.
 */
async function imageCommand(image: string): Promise<ImageCommand> {
  const inspect = async (): Promise<Answer> =>
    await docker("image", "inspect", "--format", "{{json .Config}}", image);
  let found = await inspect();
  if (found.code !== 0) {
    process.stderr.write(`Pulling ${image}, which this machine does not have yet\n`);
    const pull = await docker("pull", "--quiet", image);
    if (pull.code !== 0) throw new Error(`\`docker pull ${image}\` failed: ${pull.stderr}`);
    found = await inspect();
    if (found.code !== 0) throw new Error(`\`docker image inspect ${image}\`: ${found.stderr}`);
  }
  // oxlint-disable-next-line typescript/no-unsafe-assignment -- the two fields are Docker's documented image config, and docker answered 0
  const config: ImageCommand = JSON.parse(found.stdout);
  return config;
}

/** `--mount` reads its value as one CSV record, so a comma or a quote in a path needs the quoting. */
function bindMount(host: string, container: string, ...options: readonly string[]): string {
  const fields = ["type=bind", `source=${resolve(host)}`, `target=${container}`, ...options];
  return `--mount=${fields.map((field) => `"${field.replaceAll('"', '""')}"`).join(",")}`;
}

/**
 * Refuses a socket path no client on this machine could connect to. Inside the
 * container the path is short, so the server itself would start. `command` is
 * where the sockets' names are, and the folder counts even where it names none.
 */
function requireShortPaths(folder: string, inside: string, command: readonly string[]): void {
  const prefix = posix.join(inside, "/");
  const names = command
    .filter((argument) => argument.includes(prefix))
    .map((argument) => argument.slice(argument.indexOf(prefix) + prefix.length));
  for (const name of ["", ...names]) {
    const path = `${folder}/${name}`;
    const bytes = Buffer.byteLength(path);
    if (bytes > SOCKET_PATH_BYTES) {
      throw new Error(
        `the socket path ${path} is ${bytes} bytes and Linux allows ${SOCKET_PATH_BYTES}: give a shorter \`scratch\``,
      );
    }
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

/** Asks `ready` until it resolves, telling `refused` why each time it does not, or until the signal ends the asking. */
async function answered(
  ready: () => Promise<void>,
  signal: AbortSignal,
  refused: (why: string) => void,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    try {
      await ready();
      return;
    } catch (error) {
      refused(error instanceof Error ? error.message : String(error));
    }
    await Bun.sleep(POLL_MS);
  }
}

async function socketFilesIn(folder: string): Promise<string> {
  const entries = await readdir(folder, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isSocket()).map((entry) => entry.name);
  return names.length === 0
    ? `there was no socket file in ${folder}`
    : `the socket file ${names.join(", ")} was in ${folder}`;
}

/** Resolves once Docker has no container of that name, which a `docker run` that was itself killed does not wait for. */
async function untilRemoved(name: string): Promise<void> {
  const deadline = Date.now() + REMOVAL_MS;
  for (;;) {
    const listed = await docker(
      "container",
      "ls",
      "--all",
      "--quiet",
      "--filter",
      `name=^${name}$`,
    );
    if (listed.code !== 0) throw new Error(`\`docker container ls\` failed: ${listed.stderr}`);
    if (listed.stdout === "") return;
    if (Date.now() >= deadline) {
      throw new Error(
        `the container ${name} is still there ${REMOVAL_MS} ms after it was ended; \`docker rm --force --volumes ${name}\` removes it`,
      );
    }
    await Bun.sleep(POLL_MS);
  }
}

/**
 * Starts one container and answers the folder of its sockets once `ready` has resolved. The
 * container ends when it is disposed or when this process ends, however it
 * ends. Rejects, with the container's last output and nothing left behind,
 * where it ends or the deadline passes before it is ready.
 */
export async function startRunContainer(input: RunContainerInput): Promise<RunContainer> {
  await requireDocker();
  const { Entrypoint, Cmd } = await imageCommand(input.image);
  const command = [...(Entrypoint ?? []), ...(input.command ?? Cmd ?? [])];
  const { env = {}, tmpfs = {}, files = {}, deadlineMs = DEADLINE_MS } = input;

  await using started = new AsyncDisposableStack();
  // `mkdtemp` makes a folder only its owner can enter, which keeps other users
  // of the machine from the sockets in the folder inside it. That one is open
  // to all, because the server runs as the image's own user, and MySQL's
  // entrypoint gives the folder to that user, which this one must still empty.
  const run = await mkdtemp(join(resolve(input.scratch), "r-"));
  started.defer(async () => await rm(run, { recursive: true, force: true }));
  const sockets = join(run, "s");
  requireShortPaths(sockets, input.sockets, command);
  const output = unnamedFile(run);
  started.defer(() => closeSync(output));
  await mkdir(sockets);
  await chmod(sockets, 0o777);

  const name = `run-container-${randomUUID()}`;
  const child = Bun.spawn(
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
      ...Object.entries(files).map(([host, path]) => bindMount(host, path, "readonly")),
      bindMount(sockets, input.sockets),
      "--entrypoint=sh",
      input.image,
      "-c",
      UNTIL_STDIN_CLOSES,
      "sh",
      input.sockets,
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
  started.defer(async () => {
    child.ref();
    await child.stdin.end();
    await child.exited;
    await untilRemoved(name);
  });

  const ended = child.exited.then((code) => `ended with status ${code} before it was ready`);
  const late = Promise.withResolvers<string>();
  const timer = setTimeout(late.resolve, deadlineMs, `was not ready within ${deadlineMs} ms`);
  const asking = new AbortController();
  let refusal = "";
  const failure = await Promise.race([
    answered(
      async () => await input.ready(sockets),
      asking.signal,
      (why) => {
        refusal = `; \`ready\` last rejected with "${why}"`;
      },
    ),
    ended,
    late.promise.then(async (why) => `${why}; ${await socketFilesIn(sockets)}`),
  ]);
  clearTimeout(timer);
  asking.abort();
  if (failure !== undefined) {
    throw new Error(`${input.image} ${failure}${refusal}; its last output:\n${lastLines(output)}`);
  }
  const {
    code,
    stdout: id,
    stderr,
  } = await docker("container", "inspect", "--format={{.Id}}", name);
  if (code !== 0) throw new Error(`\`docker container inspect\` failed: ${stderr}`);

  // An undisposed container holds no script open: the script ends, and the container with it.
  child.unref();
  const running = started.move();
  return { id, sockets, [Symbol.asyncDispose]: async () => await running.disposeAsync() };
}
