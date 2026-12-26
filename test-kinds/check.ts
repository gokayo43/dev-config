/** The check over a repository: its settings, its files and its base, handed to the rules. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { baseOf, fileAt, filesAt, renamesSince, trackedFiles } from "../architecture/git.ts";
import { loadParser, Unable } from "../architecture/syntax.ts";
import { alone } from "./alone.ts";
import { deadIn, type Sources } from "./dead.ts";
import type { Finding } from "./findings.ts";
import { type Base, grown, misplaced, standing } from "./lists.ts";
import { judgeLoads } from "./loads.ts";
import { byKind, eachKind, type Fresh, isTest, type Kind, type PerKind } from "./names.ts";
import { longest, timesIn } from "./reports.ts";
import { SETTINGS, type Settings, settingsIn } from "./settings.ts";
import { judgeTimes, type Timing } from "./times.ts";

export interface Checked {
  readonly refused: readonly Finding[];
  /** The new test files of each kind. */
  readonly fresh: PerKind<number>;
  /** The test files still made the old way. */
  readonly old: number;
}

interface Tests extends Sources {
  readonly settings: Settings;
  /** Every test file, a walk with them. */
  readonly all: readonly string[];
  readonly fresh: Fresh;
  readonly old: readonly string[];
}

function testsIn(root: string): Tests {
  const read = (path: string): string | undefined => {
    const whole = join(root, path);
    return statSync(whole, { throwIfNoEntry: false })?.isFile() === true
      ? readFileSync(whole, "utf8")
      : undefined;
  };
  const text = read(SETTINGS);
  if (text === undefined) {
    throw new Unable(
      `there is no ${SETTINGS} here: run this from the root of a repository that holds one`,
    );
  }
  const settings = settingsIn(text, SETTINGS);
  // A file deleted and not yet staged is tracked still.
  const files = trackedFiles(root).filter((file) => existsSync(join(root, file)));
  const all = files.filter(isTest);
  const is = standing(settings);
  return {
    settings,
    files,
    read,
    all,
    fresh: byKind(all.filter((test) => is(test) === "new")),
    old: all.filter((test) => is(test) === "old"),
  };
}

export async function checked(root: string, rev?: string): Promise<Checked> {
  const tests = testsIn(root);
  const { settings, all, fresh, old } = tests;
  const parser = await loadParser();
  const base = baseAt(root, rev);
  return {
    refused: [
      ...deadIn(settings, tests, tests),
      ...(base === undefined ? [] : grown(settings, all, base)),
      ...misplaced(settings, fresh.all),
      ...fresh.misnamed.map(misnamed),
      ...judgeLoads(parser, tests, fresh, settings.never),
    ],
    fresh: eachKind((kind) => fresh[kind].length),
    old: old.length,
  };
}

/** What `--times` is asked. */
export interface Lane {
  readonly kind: Kind;
  readonly reports: readonly string[];
  /** Whether every new test file of that kind must be in the reports. */
  readonly all: boolean;
  /** The command that runs one file by itself, with `{file}` and `{report}` in it; empty for none. */
  readonly command: readonly string[];
}

export interface Timed extends Timing {
  /** How many of the kind's new test files the reports hold. */
  readonly held: number;
  readonly fresh: number;
}

/** Holds the new test files of one kind to their time, by the reports their run left. */
export function timed(root: string, { kind, reports, all, command }: Lane): Timed {
  const { settings, fresh } = testsIn(root);
  const files = fresh[kind];
  const times = longest(reports.flatMap((report) => timesIn(report, root)));
  return {
    ...judgeTimes(
      { kind, files, times, all },
      settings.slower,
      command.length === 0 ? undefined : (file) => alone(root, command, file),
    ),
    held: files.filter((file) => times.has(file)).length,
    fresh: files.length,
  };
}

function baseAt(root: string, rev: string | undefined): Base | undefined {
  const commit = baseOf(root, rev);
  const text = fileAt(root, commit, SETTINGS);
  if (text === undefined) return undefined;
  return {
    settings: settingsIn(text, `${SETTINGS} at ${commit}, the base,`),
    tests: new Set(filesAt(root, commit).filter(isTest)),
    renamedFrom: new Map([...renamesSince(root, commit)].map(([from, to]) => [to, from])),
  };
}

const misnamed = (file: string): Finding => ({
  rule: "name",
  file,
  why: "a new test file is named for what it is, and this name is none of the four",
  fix: "name it <capability>.test.ts for a plain function, <capability>.db.test.ts for the database, <capability>.browser.test.ts or .tsx for a page, or <capability>.check.test.ts for one that starts another program or reads the whole repository, with no dot in <capability>",
});
