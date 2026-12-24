/** Whether each new test file of a kind keeps to its time, by the times its run's reports hold. */
import type { Finding } from "./findings.ts";
import { type Kind, type PerKind } from "./names.ts";
import type { Times } from "./reports.ts";
import { SETTINGS, type Settings } from "./settings.ts";

/** The most seconds one file of each kind may take. */
const LIMITS: PerKind<number> = { rule: 1, database: 5, browser: 10 };

export interface Lane {
  readonly kind: Kind;
  /** The new test files of that kind. */
  readonly files: readonly string[];
  readonly times: Times;
  /** Whether every one of `files` must be in `times`. */
  readonly all: boolean;
}

export interface Judged {
  readonly refused: readonly Finding[];
  /** What it could not judge, and why. */
  readonly unjudged: readonly string[];
  /** Files with a limit of their own that they do not need. */
  readonly spare: readonly string[];
}

/**
 * A file over its limit runs once more, by `alone`, which says how long that
 * took or why it cannot say. The shorter time counts, since the first run may
 * have waited for what ran beside it. Without `alone` the first one stands.
 */
export function judgeTimes(
  { kind, files, times, all }: Lane,
  slower: Settings["slower"],
  alone?: (file: string) => number | string,
): Judged {
  const usual = LIMITS[kind];
  const limits = new Map(slower.map(({ file, seconds }) => [file, seconds]));
  const refused: Finding[] = [];
  const unjudged: string[] = [];
  const spare: string[] = [];
  for (const file of files) {
    const first = times.get(file);
    if (first === undefined) {
      if (all) refused.push(absent(file, kind));
      continue;
    }
    const limit = limits.get(file) ?? usual;
    const again = first > limit ? alone?.(file) : undefined;
    if (typeof again === "string") {
      unjudged.push(`${file} took ${first} seconds, and its run alone says nothing: ${again}`);
      continue;
    }
    const seconds = Math.min(first, again ?? first);
    if (seconds > limit) refused.push(late(file, kind, limit, first, again));
    else if (limits.has(file) && seconds <= usual) {
      spare.push(
        `${file} took ${seconds} seconds, under the ${usual} of every ${kind} test: \`slower\` in ${SETTINGS} need not name it`,
      );
    }
  }
  return { refused, unjudged, spare };
}

const late = (
  file: string,
  kind: Kind,
  limit: number,
  first: number,
  again: number | undefined,
): Finding => ({
  rule: "time",
  file,
  why: `it took ${first} seconds${again === undefined ? "" : `, and ${again} alone`}, what it loads and sets up included, and this ${kind} test has ${limit}`,
  fix: `load less or split it, or give it a limit of its own in \`slower\` in ${SETTINGS}, with why`,
});

const absent = (file: string, kind: Kind): Finding => ({
  rule: "time",
  file,
  why: `this ${kind} test is in none of the reports, so nothing says how long it takes`,
  fix: "run it in this lane, or name every report the lane wrote",
});
