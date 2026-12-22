/**
 * Whether each `bun test` run of the repo repairs `toMatchObject`, which Bun's
 * own passes over two different dates (oven-sh/bun#44405). The repair is an
 * export a run has to preload (docs/exports/to-match-object.md), and a run
 * without it looks no different: every case that should fail on a date passes.
 *
 * Bun reads `[test] preload` from the `bunfig.toml` of the directory it runs in
 * and from no other (probed, bun 1.4.4), so the question is asked per directory.
 */
import { posix } from "node:path";

import {
  type ConfigFile,
  isList,
  type Manifest,
  type Problem,
  readConfig,
  record,
  repoFiles,
} from "../_lib/gate.ts";
import { importsOf } from "./imports.ts";
import { runsProgram } from "./package-scripts.ts";

const REPAIR = "@gokayo43/dev-config/to-match-object";

const INSTALLED = `node_modules/${REPAIR}.ts`;

const ROOT = ".";

/** The names bun finds a test file by (probed, bun 1.4.4). */
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * Each package on Bun's runner, and before them the root wherever there is one,
 * since a root run behind a wrapper script is one no manifest shows. A package
 * is on it when a test file of its own imports `bun:test`, or when it has one
 * and its `test` script runs `bun test`, which covers a suite on bun's globals.
 */
async function runsFrom(root: string, all: readonly Manifest[]): Promise<string[]> {
  const nested = all
    .map(({ file }) => posix.dirname(file))
    .filter((directory) => directory !== ROOT)
    .toSorted((a, b) => b.length - a.length);
  const files = await repoFiles(root, ["*test.*", "*spec.*"]);
  const tests = files
    .filter((file) => TEST_FILE.test(file))
    .map((file) => ({
      file,
      owner: nested.find((directory) => file.startsWith(`${directory}/`)) ?? ROOT,
    }));
  const running = await Promise.all(
    [...new Set(tests.map(({ owner }) => owner))].map(async (directory) => {
      const own = tests.filter(({ owner }) => owner === directory);
      const imports = await Promise.all(own.map(({ file }) => importsOf(`${root}/${file}`)));
      const onBun =
        imports.some((each) => each?.includes("bun:test")) ||
        runsProgram(
          `bun run --cwd ${directory} test`,
          { program: "bun", argument: "test", flags: [] },
          all,
        );
      return onBun ? [ROOT, directory] : [];
    }),
  );
  return [...new Set(running.flat())];
}

/** One problem per directory a `bun test` run starts in without the repair. */
export async function checkTestPreload(
  root: string,
  all: readonly Manifest[],
  rootBunfig: ConfigFile,
): Promise<Problem[]> {
  const directories = await runsFrom(root, all);
  const found = await Promise.all(
    directories.map(async (directory): Promise<Problem[]> => {
      const file = posix.join(directory, "bunfig.toml");
      const bunfig = directory === ROOT ? rootBunfig : await readConfig(root, file, "TOML");
      // The contract reports a root bunfig nobody can read itself.
      if (directory === ROOT && bunfig.contents === undefined) return [];

      const preload = record(bunfig.contents?.["test"])["preload"];
      const named = (isList(preload) ? preload : [preload]).filter(
        (each) => typeof each === "string",
      );
      if (named.some((each) => each === REPAIR || each.endsWith(`/${INSTALLED}`))) return [];

      const why =
        bunfig.problems[0]?.message ??
        (named.length === 0
          ? `${file} names no [test] preload`
          : `no [test] preload in ${file} is ${REPAIR}`);
      const line = `${posix.relative(directory, ROOT) || ROOT}/${INSTALLED}`;
      return [
        {
          file,
          message: `${why} — a \`bun test\` run repairs toMatchObject, which in Bun's own passes over two different dates (oven-sh/bun#44405): under [test] in ${file}, write preload = ${JSON.stringify([...named, line])}`,
        },
      ];
    }),
  );
  return found.flat();
}
