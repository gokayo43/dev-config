/**
 * The architecture gate: one folder for each subject of a program, imports
 * that run one way, and each table written by its owner alone.
 *
 * `docs/gates/architecture.md` is the reference.
 */
import { join } from "node:path";

import { type CheckOptions, examined, type Verdict } from "./architecture/examine.ts";
import type { Architecture } from "./architecture/map.ts";

export type { CheckOptions, Verdict } from "./architecture/examine.ts";
export type { Exceptions } from "./architecture/exceptions.ts";
export type { Finding, HandOut, Rule } from "./architecture/findings.ts";
export type {
  Architecture,
  Handler,
  Helper,
  MapError,
  PathPattern,
  Subject,
  Tables,
  Target,
} from "./architecture/map.ts";

/** Names a map as one, so that the editor and the type check read it. Throws where the map is run as a program. */
export function defineArchitecture(map: Architecture): Architecture {
  // `bun run architecture` prefers the file at the root to the command where no script has that name, and a map run by itself judges nothing and ends well.
  if (process.argv[1] === join(process.cwd(), "architecture.ts")) {
    throw new Error(
      'this ran the map and not the gate: add `"architecture": "architecture"` to `scripts` in package.json',
    );
  }
  return map;
}

/** The verdict on a repository as data. Throws where it could not be judged at all. */
export async function checkArchitecture(options: CheckOptions): Promise<Verdict> {
  return (await examined(options)).verdict;
}
