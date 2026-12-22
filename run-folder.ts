/**
 * A folder of one run, where a server's socket has a short path whatever the
 * caller's own folders are called.
 *
 * It stands in the system's temporary folder, and the run holds an exclusive
 * lock on it (`flock(2)`) for as long as its process lives. The kernel lets go of
 * that when the process is gone, SIGKILL included, and never while the process
 * lives, its event loop blocked or not. So each start tries the lock of the
 * folders it finds there, and removes those it gets. systemd's cleaner of
 * temporary files skips a locked folder and all that is in it as well.
 *
 * Between the making of a folder and the lock on it, it looks like one whose run
 * is gone. It therefore has a name no start looks for until it is locked. The
 * lock is on the open folder, so it outlasts the change of name.
 */
import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
import { access, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { text } from "node:stream/consumers";

import { ended } from "./docker.ts";
import { hasCode } from "./errors.ts";
import { must } from "./narrowing.ts";

/** What Linux holds of a socket's path: `sun_path` is 108 bytes, its closing zero included. */
const SOCKET_PATH_BYTES = 107;

/** How a folder's name begins, before the six letters and digits of `mkdtemp`: once its run holds the lock, and until then. */
const NAME = "run-container-";
const UNFINISHED = "run-container.";
const FORM = /^run-container-[0-9A-Za-z]{6}$/;

/** A folder only its owner can enter, gone once it is disposed. */
interface RunFolder extends AsyncDisposable {
  readonly path: string;
}

/** The folder to make a run's folder in: the temporary one, or `/tmp` where the path of a socket would not fit in that. */
async function roomFor(socket: string): Promise<string> {
  const bytesIn = (root: string) => Buffer.byteLength(join(root, `${NAME}XXXXXX`, socket));
  const own = resolve(tmpdir());
  if (bytesIn(own) <= SOCKET_PATH_BYTES) return own;
  const name = basename(socket);
  if (bytesIn("/tmp") > SOCKET_PATH_BYTES) {
    throw new Error(
      `the path of the socket ${name} is ${bytesIn("/tmp")} bytes even in /tmp, and Linux allows ${SOCKET_PATH_BYTES}: give a shorter name in \`socket\``,
    );
  }
  if (!(await canMakeIn("/tmp"))) {
    throw new Error(
      `the path of the socket ${name} is ${bytesIn(own)} bytes in ${own}, Linux allows ${SOCKET_PATH_BYTES}, and this user cannot write in /tmp, which is used in its place: give a shorter \`TMPDIR\` or a shorter name in \`socket\``,
    );
  }
  return "/tmp";
}

async function canMakeIn(folder: string): Promise<boolean> {
  return await access(folder, constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );
}

/** Opens a folder, and neither a file nor a link to a folder. A number, since a `FileHandle` that is collected closes. */
function opened(folder: string): number {
  return openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}

/**
 * Runs `flock` on an open folder. The lock belongs to what both processes have
 * open, so it stays once the command has ended, until this one closes `fd`.
 */
async function flock(fd: number, ...how: readonly string[]) {
  const child = spawn("flock", [...how, "3"], { stdio: ["ignore", "ignore", "pipe", fd] });
  const [status, said] = await Promise.all([ended(child), text(must(child.stderr))]);
  return { status, said: said.trim() };
}

/** Takes the lock of this run's own folder. */
async function lock(fd: number): Promise<void> {
  const { status, said } = await flock(fd, "-x").catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
    throw new Error(
      "`flock` is not on PATH, and a run locks its folder with it: install util-linux",
      { cause: error },
    );
  });
  if (status !== 0) {
    throw new Error(`\`flock\` could not lock the run's folder, it ended with ${status}: ${said}`);
  }
}

/** Removes a folder of this user whose lock is free, and holds that lock meanwhile. Rejects where it cannot ask. */
async function removeLeft(folder: string): Promise<void> {
  const fd = opened(folder);
  try {
    if (fstatSync(fd).uid !== process.geteuid?.()) return;
    const { status } = await flock(fd, "-n", "-x");
    if (status === 0) await rm(folder, { recursive: true, force: true });
  } finally {
    closeSync(fd);
  }
}

/** Removes what runs that are gone have left. What it cannot list, ask or remove stays, and fails no start. */
async function sweep(root: string): Promise<void> {
  for (const name of await readdir(root).catch(() => [])) {
    if (FORM.test(name)) await removeLeft(join(root, name)).catch(() => {});
  }
}

/**
 * Makes a folder in which `socket`, a path relative to it, is one a client can
 * connect to, and removes what runs that are gone have left. `between` runs
 * where the folder is made and not locked yet, which is where a race probe holds
 * a start.
 */
export async function runFolder(
  socket: string,
  between: () => Promise<void> = async () => {},
): Promise<RunFolder> {
  const root = await roomFor(socket);
  await sweep(root);
  await using made = new AsyncDisposableStack();
  // Let go of last, so no other start removes the folder beside this one.
  const held = made.use(new DisposableStack());
  const unfinished = await mkdtemp(join(root, UNFINISHED));
  let path = unfinished;
  made.defer(async () => await rm(path, { recursive: true, force: true }));
  const fd = opened(unfinished);
  held.defer(() => closeSync(fd));
  await between();
  await lock(fd);
  const finished = join(root, `${NAME}${unfinished.slice(-"XXXXXX".length)}`);
  await rename(unfinished, finished);
  path = finished;
  const kept = made.move();
  return { path, [Symbol.asyncDispose]: async () => await kept.disposeAsync() };
}
