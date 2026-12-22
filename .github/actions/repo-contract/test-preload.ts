/**
 * Whether each `bun test` run of the repo repairs `toMatchObject`, which Bun's
 * own passes over two different dates (oven-sh/bun#44405). The repair is an
 * export a run has to load before its first test file
 * (docs/exports/to-match-object.md), and a run that does not load it looks no
 * different: every case that should fail on a date passes.
 *
 * Bun reads `[test] preload` from the `bunfig.toml` of the directory it runs
 * in and from no other, not the one above it and not the top-level `preload`
 * (probed, bun 1.4.4). So the question is asked per directory a run starts in.
 */
import { realpath } from "node:fs/promises";
import { dirname, posix } from "node:path";

import {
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

/** Where the package installs the file `REPAIR` names, which is how a bunfig spells it. */
const INSTALLED = `node_modules/${REPAIR}.ts`;

const isRepair = (specifier: string): boolean =>
  specifier === REPAIR || specifier.endsWith(`/${INSTALLED}`);

const isRunner = (specifier: string): boolean => specifier === "bun:test";

const ROOT = ".";

const BUNFIG = "bunfig.toml";

/** The names bun finds a test file by, each with any extension `MODULE` holds (probed, bun 1.4.4). */
const TESTS = ["*.test.*", "*_test.*", "*.spec.*", "*_spec.*"] as const;

const MODULE = /\.[cm]?[jt]sx?$/;

/**
 * A specifier that names a file of the repo: a path, or a tsconfig alias under
 * `@/` or `~/`. Nothing else is resolved, because `Bun.resolveSync` downloads a
 * package it does not find installed (probed, bun 1.4.4), and the gate runs
 * before the install.
 */
const OWN_FILE = /^(?:[./]|[@~]\/)/;

/** The module `specifier` names from `directory`, where it is one the repo at `root` holds. */
function ownModule(root: string, directory: string, specifier: string): string | undefined {
  if (!OWN_FILE.test(specifier)) return undefined;
  try {
    const path = Bun.resolveSync(specifier, directory);
    const own = path.startsWith(`${root}/`) && !path.includes("/node_modules/");
    return own && MODULE.test(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the module at `path` imports, and nothing where bun would stop on it: a
 * file that will not parse, or one that is not there, since Bun's resolver
 * ignores case and beside `Setup.tsx` answers `./setup` with a `setup.tsx` no
 * file is (probed, bun 1.4.4).
 */
async function importsAt(path: string): Promise<readonly string[]> {
  if (!(await Bun.file(path).exists())) return [];
  const imports = await importsOf(path);
  return imports === "unparsed" ? [] : imports;
}

/**
 * Whether loading `specifiers` from `directory` loads what `wanted` knows,
 * itself or through files of the repo that import each other.
 */
async function loads(
  root: string,
  directory: string,
  specifiers: readonly string[],
  wanted: (specifier: string) => boolean,
): Promise<boolean> {
  const reached = new Set<string>();
  const next = (from: string, named: readonly string[]): string[] => {
    const fresh: string[] = [];
    for (const specifier of named) {
      const path = ownModule(root, from, specifier);
      if (path === undefined || reached.has(path)) continue;
      reached.add(path);
      fresh.push(path);
    }
    return fresh;
  };
  if (specifiers.some(wanted)) return true;
  // One step of imports at a time, read together: a repo of page tests alone is
  // walked to its last module.
  let step = next(directory, specifiers);
  while (step.length > 0) {
    const read = await Promise.all(
      step.map(async (path) => ({ from: dirname(path), imports: await importsAt(path) })),
    );
    if (read.some(({ imports }) => imports.some(wanted))) return true;
    step = read.flatMap(({ from, imports }) => next(from, imports));
  }
  return false;
}

/**
 * The directories a `bun test` run starts in: each package with a test file
 * that imports `bun:test`, and the root where its own `test` script, or having
 * none, runs every package's tests from there. A Playwright spec and a Vitest
 * page test import another runner, so a package of those alone starts none.
 */
async function runsFrom(root: string, all: readonly Manifest[]): Promise<string[]> {
  const packages = all.map(({ file }) => posix.dirname(file));
  const tests = new Map<string, string[]>();
  for (const file of await repoFiles(root, TESTS)) {
    if (!MODULE.test(file)) continue;
    const [nearest = ROOT] = packages
      .filter((each) => each !== ROOT && file.startsWith(`${each}/`))
      .toSorted((a, b) => b.length - a.length);
    tests.set(nearest, [...(tests.get(nearest) ?? []), `./${file}`]);
  }
  const running: string[] = [];
  for (const [directory, files] of tests) {
    if (await loads(root, root, files, isRunner)) running.push(directory);
  }
  if (running.length === 0 || running.includes(ROOT)) return running;

  const rootManifest = all.filter(({ file }) => file === "package.json");
  const fromRoot =
    rootManifest.every(({ value }) => record(value["scripts"])["test"] === undefined) ||
    runsProgram("bun run test", { program: "bun", argument: "test", flags: [] }, rootManifest);
  return fromRoot ? [ROOT, ...running] : running;
}

/** What is wrong with the `bunfig.toml` a run in `directory` reads, or nothing where it loads the repair. */
async function checkRun(root: string, directory: string): Promise<readonly Problem[]> {
  const file = posix.join(directory, BUNFIG);
  const exists = await Bun.file(`${root}/${file}`).exists();
  const bunfig = await readConfig(root, file, "TOML");
  // The contract names the root's own unreadable bunfig itself.
  if (exists && bunfig.contents === undefined) return file === BUNFIG ? [] : bunfig.problems;

  const preload = record(bunfig.contents?.["test"])["preload"];
  const named = (isList(preload) ? preload : [preload]).filter((each) => typeof each === "string");
  if (await loads(root, posix.join(root, directory), named, isRepair)) return [];

  const why = !exists
    ? `${file} does not exist`
    : named.length === 0
      ? `${file} names no [test] preload`
      : `no [test] preload in ${file} loads ${REPAIR}`;
  const line = `${posix.relative(directory, ROOT) || ROOT}/${INSTALLED}`;
  return [
    {
      file,
      message: `${why}, so \`bun test\` there passes a toMatchObject over two different dates (oven-sh/bun#44405) — under [test] in ${file}, write preload = ${JSON.stringify([...named, line])}`,
    },
  ];
}

/** One problem per directory a `bun test` run starts in without the repair. */
export async function checkTestPreload(root: string, all: readonly Manifest[]): Promise<Problem[]> {
  // Resolved, because that is the form `Bun.resolveSync` answers a path in.
  const real = await realpath(root);
  const directories = await runsFrom(real, all);
  const found = await Promise.all(
    directories.map(async (directory) => await checkRun(real, directory)),
  );
  return found.flat();
}
