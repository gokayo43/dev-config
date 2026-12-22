/**
 * A folder of one run, where a server's socket has a short path whatever the
 * caller's own folders are called.
 *
 * It stands in the system's temporary folder, and the run listens on a socket
 * in it for as long as its process lives. The kernel refuses a connection to
 * that from the moment the process is gone, SIGKILL included and in whatever
 * pid namespace it ran, and takes one for a process whose event loop is
 * blocked. So each start asks at the folders it finds there and removes those
 * where nobody listens.
 *
 * Between the making of a folder and the listening in it, it looks like one
 * whose run is gone. It therefore has a name no start looks for until its run
 * listens; a socket goes on answering once its folder is renamed.
 */
import { once } from "node:events";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { hasCode } from "./errors.ts";

/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;

/** How a folder's name begins, before the six letters and digits of `mkdtemp`: once its run listens, and until then. */
const NAME = "run-container-";
const UNFINISHED = "run-container.";
const FORM = /^run-container-[0-9A-Za-z]{6}$/;

/** The socket a run listens on. Its path is shorter than that of any server's socket, `s/x`, so it fits where those do. */
const LISTENER = "up";

/** A folder only its owner can enter, gone once it is disposed. */
interface RunFolder extends AsyncDisposable {
  readonly path: string;
}

/** Resolves where a server listens on the socket, and rejects with the system's error where none does. */
export async function reached(socket: string): Promise<void> {
  const connection = createConnection(socket);
  try {
    await once(connection, "connect");
  } finally {
    connection.destroy();
  }
}

/** The folder to make a run's folder in: the temporary one, or `/tmp` where the path of a socket would not fit in that. */
async function roomFor(socket: string): Promise<string> {
  const bytesIn = (root: string) => Buffer.byteLength(join(root, `${NAME}XXXXXX`, socket));
  const own = resolve(tmpdir());
  if (bytesIn(own) <= SOCKET_PATH_BYTES) return own;
  if (bytesIn("/tmp") <= SOCKET_PATH_BYTES && (await isOpen("/tmp"))) return "/tmp";
  throw new Error(
    `the path of the socket ${basename(socket)} is ${bytesIn(own)} bytes in ${own}, Linux allows ${SOCKET_PATH_BYTES}, and /tmp has no room for it either: give a shorter \`TMPDIR\` or a shorter name in \`socket\``,
  );
}

async function isOpen(folder: string): Promise<boolean> {
  return await access(folder, constants.R_OK | constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );
}

/**
 * Whether a folder is this user's and nobody listens in it. One without the
 * socket is a removal that was cut short, since a folder has the name only with
 * its listener there. Any other failure to ask is no answer, and the folder
 * stays. Bun reports a full queue as a refusal too, which takes 512 starts while
 * one run's event loop is blocked.
 */
async function isLeft(folder: string): Promise<boolean> {
  const about = await lstat(folder);
  if (!about.isDirectory() || about.uid !== process.geteuid?.()) return false;
  try {
    await reached(join(folder, LISTENER));
    return false;
  } catch (error) {
    return hasCode(error, "ECONNREFUSED") || hasCode(error, "ENOENT");
  }
}

/** Removes the folders of runs that are gone, one at a time: Bun reports a process out of file descriptors as a refusal. */
async function sweep(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    if (!FORM.test(name)) continue;
    const found = join(root, name);
    try {
      if (await isLeft(found)) await rm(found, { recursive: true, force: true });
    } catch {
      // Another start removed it first, or this user may not: neither is this run's to fail on.
    }
  }
}

/**
 * Makes a folder in which `socket`, a path relative to it, is one a client can
 * connect to, and removes what runs that are gone have left. `between` runs
 * where the folder is made and nobody listens in it yet, which is where a race
 * probe holds a start.
 */
export async function runFolder(
  socket: string,
  between: () => Promise<void> = async () => {},
): Promise<RunFolder> {
  const root = await roomFor(socket);
  await sweep(root);
  await using made = new AsyncDisposableStack();
  const server = createServer((asker) => void asker.destroy());
  // Runs after the removal below: other starts remove a folder nobody listens in.
  made.defer(() => void server.close());
  const unfinished = await mkdtemp(join(root, UNFINISHED));
  let path = unfinished;
  made.defer(async () => await rm(path, { recursive: true, force: true }));
  await between();
  server.listen(join(unfinished, LISTENER));
  await once(server, "listening");
  server.unref();
  const finished = join(root, `${NAME}${unfinished.slice(-"XXXXXX".length)}`);
  await rename(unfinished, finished);
  path = finished;
  const kept = made.move();
  return { path, [Symbol.asyncDispose]: async () => await kept.disposeAsync() };
}
