/**
 * The kernel's lock on an open file (`flock(2)`), taken by util-linux's command,
 * since neither Bun nor Node has the call. The kernel lets go of it once the
 * process that has the file open is gone, SIGKILL included, whatever pid
 * namespace that ran in.
 */
import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";

import { ended } from "./docker.ts";
import { hasCode } from "./errors.ts";
import { must } from "./narrowing.ts";

/**
 * Runs `flock` on an open file or folder. The lock belongs to what both processes have
 * open, so it stays once the command has ended, until this one closes `fd`.
 */
export async function flock(fd: number, ...how: readonly string[]) {
  const child = spawn("flock", [...how, "3"], { stdio: ["ignore", "ignore", "pipe", fd] });
  const [status, said] = await Promise.all([ended(child), text(must(child.stderr))]);
  return { status, said: said.trim() };
}

/** Takes the lock of what `fd` has open, and waits for whoever holds it. `what` names that where there is no lock to be had. */
export async function lock(fd: number, what: string): Promise<void> {
  const { status, said } = await flock(fd, "-x").catch((error: unknown) => {
    if (!hasCode(error, "ENOENT")) throw error;
    throw new Error(`\`flock\` is not on PATH, and it is what locks ${what}: install util-linux`, {
      cause: error,
    });
  });
  if (status !== 0) {
    throw new Error(`\`flock\` could not lock ${what}, it ended with ${status}: ${said}`);
  }
}
