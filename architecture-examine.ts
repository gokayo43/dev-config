/** One check of a repository on disk: its files, its map, its exceptions and the commit they are held against. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  type BaseList,
  compared,
  type Exceptions,
  mayAdd,
  NONE,
  recorded,
  shrunk,
} from "./architecture-exceptions.ts";
import { baseOf, fileAt, renamesSince, trackedFiles } from "./architecture-git.ts";
import { inspect } from "./architecture-inspect.ts";
import type { Finding, HandOut } from "./architecture-judge.ts";
import type { Architecture, MapError } from "./architecture-map.ts";
import { loadParser, Unable } from "./architecture-syntax.ts";
import { isObject } from "./.github/actions/_lib/gate.ts";

/** The exceptions file, beside the map at the repository's root. */
export const EXCEPTIONS = "architecture.exceptions.json";

export interface CheckOptions {
  /** The repository's root, where the map lies; the working directory where left out. */
  readonly root?: string;
  readonly map: Architecture;
  /** `architecture.exceptions.json` as it is on disk where left out. */
  readonly exceptions?: Exceptions;
  /** The commit or branch the exceptions are held against; origin's default branch where left out. */
  readonly base?: string;
}

export interface Verdict {
  /** Whether nothing is refused. */
  readonly passes: boolean;
  /** Each finding that is no accepted exception. */
  readonly refused: readonly Finding[];
  /** What is wrong with the map, which no exception covers. */
  readonly errors: readonly MapError[];
  /** What is wrong with the list of exceptions. */
  readonly problems: readonly string[];
  /** How many findings the list still accepts. */
  readonly accepted: number;
  /** Each table a subject hands out, with how many others read it. */
  readonly handedOut: readonly HandOut[];
}

export interface Examined {
  readonly verdict: Verdict;
  /** The list with nothing in it that no longer holds. */
  readonly shrunk: Exceptions;
  /** The list of every finding, where this change may record one. */
  readonly recorded: Exceptions | undefined;
  /** The verdict with another list in the exceptions' place. */
  readonly under: (exceptions: Exceptions) => Verdict;
}

/** The verdict, and the two lists the command may write in the exceptions' place. */
export async function examined({
  root = process.cwd(),
  map,
  ...given
}: CheckOptions): Promise<Examined> {
  const parser = await loadParser();
  const exceptions = given.exceptions ?? exceptionsOnDisk(root);
  const base = baseList(root, given.base);
  const { findings, errors, handedOut } = inspect(parser, map, {
    // A file deleted and not yet staged is tracked still.
    files: trackedFiles(root).filter((file) => existsSync(join(root, file))),
    read: (path) => readFileSync(join(root, path), "utf8"),
  });
  const under = (list: Exceptions): Verdict => {
    const { refused, problems } = compared(list, findings, base);
    return {
      passes: refused.length === 0 && errors.length === 0 && problems.length === 0,
      refused,
      errors,
      problems,
      accepted: findings.length - refused.length,
      handedOut,
    };
  };
  return {
    verdict: under(exceptions),
    shrunk: shrunk(exceptions, findings, base),
    recorded: mayAdd(exceptions, base) ? recorded(findings, exceptions.redrawn) : undefined,
    under,
  };
}

function baseList(root: string, rev: string | undefined): BaseList {
  const commit = baseOf(root, rev);
  const text = fileAt(root, commit, EXCEPTIONS);
  return {
    exceptions: text === undefined ? undefined : exceptionsIn(text, `${EXCEPTIONS} at ${commit}`),
    renames: renamesSince(root, commit),
  };
}

function exceptionsOnDisk(root: string): Exceptions {
  const path = join(root, EXCEPTIONS);
  return existsSync(path) ? exceptionsIn(readFileSync(path, "utf8"), EXCEPTIONS) : NONE;
}

function exceptionsIn(text: string, where: string): Exceptions {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Unable(`${where} is not JSON: ${String(error)}`, { cause: error });
  }
  const { lines, redrawn = [] } = isObject(value) ? value : {};
  if (!isTexts(lines) || !isTexts(redrawn)) {
    throw new Unable(
      `${where} does not hold \`{ "lines": [], "redrawn": [] }\`, each a list of texts`,
    );
  }
  return { lines, redrawn };
}

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((each) => typeof each === "string");
