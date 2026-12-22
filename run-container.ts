/**
 * A container that lives exactly as long as the process that started it.
 *
 * `docker run -i` gives the container a stdin that is a pipe this process
 * holds, and the container's first process ends when that stdin closes. The
 * kernel closes it whenever this process ends, SIGKILL included, so nothing has
 * to notice a dead run: no other process, no later run, no cleaner. `--rm`
 * then has Docker remove the container and its anonymous volumes.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const LOOPBACK = "127.0.0.1";
const POLL_MS = 200;
const DEADLINE_MS = 120_000;
const REMOVAL_MS = 30_000;
const FAILURE_LINES = 30;
const FAILURE_BYTES = 65_536;

/**
 * The container's first process, in POSIX `sh` because an Alpine image has no
 * bash. It runs the image's own entrypoint, its arguments here, and ends when
 * that ends or when stdin closes, and the kernel then kills every process left
 * in the container. The server is killed rather than asked to stop: its data
 * goes with it. A job `sh` starts in the background reads /dev/null, so fd 3
 * keeps the container's stdin for the `read`, which only its closing ends,
 * since nothing is ever written to it.
 */
const UNTIL_STDIN_CLOSES =
  'exec 3<&0; "$@" 3<&- & server=$!; { read -r _; kill -9 "$server"; } <&3 & wait "$server"';

export interface Address {
  readonly host: string;
  readonly port: number;
}

export interface RunContainerInput {
  readonly image: string;
  /** The TCP port the server listens on inside the container. */
  readonly port: number;
  /** The arguments after the image's own entrypoint; the image's own where absent. */
  readonly command?: readonly string[];
  /** Reaches the container through docker's own environment, so no value is on a command line. */
  readonly env?: Readonly<Record<string, string>>;
  /** Container path to size, such as `{ "/var/lib/mysql": "1g" }`. */
  readonly tmpfs?: Readonly<Record<string, string>>;
  /** Host path to container path, each bind-mounted read-only. */
  readonly files?: Readonly<Record<string, string>>;
  /**
   * Resolves once the server answers and rejects while it does not yet. A
   * connection alone is no answer: Docker's proxy accepts one before the
   * server listens. Give each attempt a timeout of its own.
   */
  readonly ready: (address: Address) => Promise<void>;
  /** How long the container may take to be ready, a pull of its image not counted. */
  readonly deadlineMs?: number;
}

export interface RunContainer extends Address, AsyncDisposable {
  /** The container's full id, for `docker exec` and its like. */
  readonly id: string;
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

async function requireDocker(): Promise<void> {
  if (Bun.which("docker") === null) {
    throw new Error("Docker cannot be reached: `docker` is not on PATH");
  }
  const { code, stderr } = await docker("version", "--format", "{{.Server.Version}}");
  if (code !== 0) throw new Error(`Docker cannot be reached: ${stderr}`);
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
function readOnlyMount(host: string, container: string): string {
  return ["type=bind", `source=${resolve(host)}`, `target=${container}`, "readonly"]
    .map((field) => `"${field.replaceAll('"', '""')}"`)
    .join(",");
}

/**
 * A file with no name, for the container's output: it takes the output of a
 * container whose starter blocks its event loop, where a full pipe would stop
 * the server, and it is gone with the last process that holds it.
 */
function unnamedFile(name: string): number {
  const path = join(tmpdir(), name);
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

/** The container's id and its published port, or nothing while Docker has not published it yet. */
async function published(name: string, port: number): Promise<Reached | null> {
  const format = `{{.Id}} {{with index .NetworkSettings.Ports "${port}/tcp"}}{{(index . 0).HostPort}}{{end}}`;
  const { code, stdout } = await docker("container", "inspect", "--format", format, name);
  const [id, hostPort] = stdout.split(" ");
  if (code !== 0 || id === undefined || hostPort === undefined) return null;
  return { id, host: LOOPBACK, port: Number(hostPort) };
}

type Reached = Address & Pick<RunContainer, "id">;

/** Asks `ready` until it resolves, telling `refused` why each time it does not, or until the signal ends the asking. */
async function answered(
  name: string,
  { port, ready }: RunContainerInput,
  signal: AbortSignal,
  refused: (why: string) => void,
): Promise<Reached> {
  let container: Reached | null = null;
  for (;;) {
    signal.throwIfAborted();
    container ??= await published(name, port);
    if (container !== null) {
      try {
        await ready({ host: container.host, port: container.port });
        return container;
      } catch (error) {
        refused(error instanceof Error ? error.message : String(error));
      }
    }
    await Bun.sleep(POLL_MS);
  }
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
 * Starts one container and answers its address once `ready` has resolved. The
 * container ends when it is disposed or when this process ends, however it
 * ends. Rejects, with the container's last output and nothing left behind,
 * where it ends or the deadline passes before it is ready.
 */
export async function startRunContainer(input: RunContainerInput): Promise<RunContainer> {
  await requireDocker();
  const { Entrypoint, Cmd } = await imageCommand(input.image);
  const command = [...(Entrypoint ?? []), ...(input.command ?? Cmd ?? [])];
  const { env = {}, tmpfs = {}, files = {}, deadlineMs = DEADLINE_MS } = input;

  const name = `run-container-${randomUUID()}`;
  await using started = new AsyncDisposableStack();
  const output = unnamedFile(name);
  started.defer(() => closeSync(output));
  const child = Bun.spawn(
    [
      "docker",
      "run",
      "--rm",
      "--interactive",
      "--pull=never",
      `--name=${name}`,
      `--publish=${LOOPBACK}::${input.port}`,
      ...Object.keys(env).map((variable) => `--env=${variable}`),
      ...Object.entries(tmpfs).map(([path, size]) => `--tmpfs=${path}:size=${size}`),
      ...Object.entries(files).map(([host, path]) => `--mount=${readOnlyMount(host, path)}`),
      "--entrypoint=sh",
      input.image,
      "-c",
      UNTIL_STDIN_CLOSES,
      "sh",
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
  const outcome = await Promise.race([
    answered(name, input, asking.signal, (why) => {
      refusal = `, and \`ready\` last rejected with "${why}"`;
    }),
    ended,
    late.promise,
  ]);
  clearTimeout(timer);
  asking.abort();
  if (typeof outcome === "string") {
    throw new Error(`${input.image} ${outcome}${refusal}; its last output:\n${lastLines(output)}`);
  }

  // An undisposed container holds no script open: the script ends, and the container with it.
  child.unref();
  const running = started.move();
  return { ...outcome, [Symbol.asyncDispose]: async () => await running.disposeAsync() };
}
