/** The map as a repository keeps it: the file it lies in, and what that file exports. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { isObject } from "../.github/actions/_lib/gate.ts";
import { messageOf } from "../errors.ts";
import type { Architecture } from "./map.ts";
import { Unable } from "./syntax.ts";

/** The map's file, at the repository's root. */
export const MAP = "architecture.ts";

const isMap = (value: unknown): value is Architecture =>
  isObject(value) && isObject(value["subjects"]);

/** The map of the repository at `root`; none where it keeps no such file. Runs that file, and throws `Unable` where no map comes out of it. */
export async function mapOf(root: string): Promise<Architecture | undefined> {
  const path = join(root, MAP);
  if (!existsSync(path)) return undefined;
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Unable(
      `${MAP}, the name the architecture map goes by, could not be loaded: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const map = isObject(loaded) ? loaded["default"] : undefined;
  if (!isMap(map)) {
    throw new Unable(
      `${MAP} exports no map, and the name is the map's: write it as \`export default defineArchitecture({ … })\`, or rename the file where it is something else`,
    );
  }
  return map;
}
