import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { owning, scratch } from "./tree.ts";

/** A folder of its own with a `command` in it that is the shell script given, which runs there, and the PATH that finds it first. */
export async function standIn(
  script: string,
  command = "docker",
): Promise<{ readonly folder: string; readonly PATH: string } & AsyncDisposable> {
  await using making = new AsyncDisposableStack();
  const { root: folder } = making.use(await scratch());
  await writeFile(join(folder, command), `#!/bin/sh\ncd ${folder}\n${script}`);
  await chmod(join(folder, command), 0o755);
  return owning(making, { folder, PATH: `${folder}:${process.env["PATH"]}` });
}
