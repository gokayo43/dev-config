/** The static half of the check: the settings, the list of old places, and what each new test file is named and loads. */
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { isObject } from "../.github/actions/_lib/gate.ts";
import { baseOf, fileAt, filesAt, renamesSince, trackedFiles } from "../architecture/git.ts";
import { isSource, packageName } from "../architecture/imports.ts";
import { matcher, type PathPattern, type Target } from "../architecture/map.ts";
import { loadParser, Unable } from "../architecture/syntax.ts";
import type { Finding } from "./findings.ts";
import { judgeLoads } from "./loads.ts";
import { type Base, judgeLists } from "./lists.ts";
import { eachKind, isTest, kindOf, type PerKind } from "./names.ts";
import { SETTINGS, type Settings, settingsIn } from "./settings.ts";

export interface Checked {
  readonly refused: readonly Finding[];
  /** The new test files of each kind. */
  readonly fresh: PerKind<number>;
  /** The test files still made the old way. */
  readonly old: number;
}

export async function checked(root: string, base?: string): Promise<Checked> {
  const path = join(root, SETTINGS);
  if (!existsSync(path)) {
    throw new Unable(
      `there is no ${SETTINGS} here: run this from the root of a repository that holds one`,
    );
  }
  const read = (file: string): string => readFileSync(join(root, file), "utf8");
  const settings = settingsIn(read(SETTINGS), SETTINGS);
  // A file deleted and not yet staged is tracked still.
  const files = trackedFiles(root).filter((file) => existsSync(join(root, file)));
  const all = files.filter(isTest);
  const isWalk = matcher(settings.walks);
  const tests = all.filter((test) => !isWalk(test));
  const isOld = matcher(settings.old);
  const fresh = tests.filter((test) => !isOld(test));
  const parser = await loadParser("test-kinds");
  return {
    refused: [
      ...misfits(settings, files, fresh, read),
      ...judgeLists(settings, all, baseAt(root, base)),
      ...fresh.filter((test) => kindOf(test) === undefined).map(misnamed),
      ...judgeLoads(parser, { files, read }, fresh, settings.never),
    ],
    fresh: eachKind((kind) => fresh.filter((test) => kindOf(test) === kind).length),
    old: tests.length - fresh.length,
  };
}

function baseAt(root: string, rev: string | undefined): Base | undefined {
  const commit = baseOf(root, rev, "old tests");
  const text = fileAt(root, commit, SETTINGS);
  if (text === undefined) return undefined;
  return {
    settings: settingsIn(text, `${SETTINGS} at ${commit}`),
    tests: new Set(filesAt(root, commit).filter(isTest)),
    renamedFrom: new Map([...renamesSince(root, commit)].map(([from, to]) => [to, from])),
  };
}

const misnamed = (file: string): Finding => ({
  rule: "name",
  file,
  why: "a new test file is named for what it is, and this name is none of the three",
  fix: "name it <capability>.test.ts for a plain function, <capability>.db.test.ts for the database, or <capability>.browser.test.ts or .tsx for a page, with no dot in <capability>",
});

/** What is wrong with the settings: a pattern or a package that names nothing would switch its rule off in silence. */
const misfit = (why: string, rule: "settings" | "slower" = "settings"): Finding => ({
  rule,
  file: SETTINGS,
  why,
  fix: "correct it or take it out",
});

const dead = (patterns: readonly PathPattern[], among: readonly string[]): PathPattern[] =>
  patterns.filter((pattern) => !among.some(matcher([pattern])));

function misfits(
  { never, slower }: Settings,
  files: readonly string[],
  fresh: readonly string[],
  read: (path: string) => string,
): Finding[] {
  const sources = files.filter(isSource);
  const installed = packagesOf(files, read);
  return [
    ...Object.entries(never).flatMap(([kind, entries]) => {
      const held = fresh.filter((test) => kindOf(test) === kind);
      return entries.flatMap((entry) => [
        ...absent(entry, sources, installed).map((each) => misfit(`${each} in \`never.${kind}\``)),
        ...dead(entry.except, held).map((each) =>
          misfit(
            `\`${each}\` in an \`except\` of \`never.${kind}\` matches no new test of that kind`,
          ),
        ),
      ]);
    }),
    ...slower.flatMap(({ file, why }) => [
      ...(fresh.includes(file)
        ? []
        : [misfit(`\`${file}\` in \`slower\` is no new test file`, "slower")]),
      ...(why === "" ? [misfit(`\`${file}\` in \`slower\` has no \`why\``, "slower")] : []),
    ]),
  ];
}

function absent(
  target: Target,
  sources: readonly string[],
  installed: ReadonlySet<string>,
): string[] {
  if ("file" in target) {
    return dead([target.file], sources).map(
      (each) => `no source file git tracks matches \`${each}\``,
    );
  }
  return isKnown(target.package, installed) ? [] : [`no package.json names \`${target.package}\``];
}

const FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** Every package a package.json of the repository names. */
function packagesOf(files: readonly string[], read: (path: string) => string): Set<string> {
  return new Set(
    files
      .filter((file) => posix.basename(file) === "package.json")
      .flatMap((file) => {
        const manifest: unknown = JSON.parse(read(file));
        return FIELDS.flatMap((field) => {
          const named = isObject(manifest) ? manifest[field] : undefined;
          return isObject(named) ? Object.keys(named) : [];
        });
      }),
  );
}

/** Whether a package a rule names is there to be loaded: one that is installed, or one of the runtime's own. */
const isKnown = (name: string, installed: ReadonlySet<string>): boolean =>
  /^(?:node|bun)(?::|$)/.test(packageName(name)) ||
  installed.has(name.split("/", name.startsWith("@") ? 2 : 1).join("/"));
