import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { scratch } from "./tree.ts";

/** A folder of its own with a `docker` in it that is the shell script given, which runs there, and the PATH that finds it first. */
export async function standIn(script: string): Promise<{ folder: string; PATH: string }> {
  const folder = await scratch();
  await writeFile(join(folder, "docker"), `#!/bin/sh\ncd ${folder}\n${script}`);
  await chmod(join(folder, "docker"), 0o755);
  return { folder, PATH: `${folder}:${process.env["PATH"]}` };
}
