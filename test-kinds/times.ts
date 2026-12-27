/** Whether each new test file of a kind keeps to its time, by the times its run's reports hold. */
import type { Alone } from "./alone.ts";
import type { Finding } from "./findings.ts";
import { type Kind, type PerKind } from "./names.ts";
import { SETTINGS, type Settings } from "./settings.ts";

/** The most seconds one file of each kind may take. */
const LIMITS: PerKind<number> = { rule: 1, database: 5, browser: 10, check: 10 };

/** A file is refused from this many times its limit: under it, a busy machine alone can take a file over. */
const REFUSED_FROM = 1.2;

interface Run {
  readonly kind: Kind;
  /** The new test files of that kind. */
  readonly files: readonly string[];
  /** The seconds each file took that a report holds. */
  readonly times: ReadonlyMap<string, number>;
  /** Whether every one of `files` must be in `times`. */
  readonly all: boolean;
}

export interface Timing {
  readonly refused: readonly Finding[];
  /** What it could not judge, and why. */
  readonly unjudged: readonly string[];
  /** Files over their limit and not refused, for whoever works that list off. */
  readonly near: readonly string[];
  /** Files with a limit of their own that they do not need. */
  readonly spare: readonly string[];
}

/**
 * A file over its limit runs once more, by `alone`, which says how long that
 * took or why it cannot say. The shorter time counts, since the first run may
 * have waited for what ran beside it. Without `alone` the first one stands.
 */
export function judgeTimes(
  { kind, files, times, all }: Run,
  slower: Settings["slower"],
  alone?: (file: string) => Alone,
): Timing {
  const usual = LIMITS[kind];
  const limits = new Map(slower.map(({ file, seconds }) => [file, seconds]));
  const refused: Finding[] = [];
  const unjudged: string[] = [];
  const near: string[] = [];
  const spare: string[] = [];
  for (const file of files) {
    const first = times.get(file);
    if (first === undefined) {
      if (all) refused.push(unreported(file, kind));
      continue;
    }
    const limit = limits.get(file) ?? usual;
    const run = first > limit ? alone?.(file) : undefined;
    if (run !== undefined && "unknown" in run) {
      unjudged.push(
        `${file} took ${first} seconds, and its run alone says nothing: ${run.unknown}`,
      );
      continue;
    }
    const again = run?.seconds;
    const seconds = Math.min(first, again ?? first);
    if (seconds >= limit * REFUSED_FROM) refused.push(late(file, kind, limit, first, again));
    else if (seconds > limit)
      near.push(`${file} took ${seconds} seconds, and this ${kind} test has ${limit}`);
    else if (limits.has(file) && seconds <= usual) {
      spare.push(
        `${file} took ${seconds} seconds, under the ${usual} of every ${kind} test: \`slower\` in ${SETTINGS} need not name it`,
      );
    }
  }
  return { refused, unjudged, near, spare };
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

const unreported = (file: string, kind: Kind): Finding => ({
  rule: "time",
  file,
  why: `this ${kind} test is in none of the reports, so nothing says how long it takes`,
  fix: "run it in this lane, or name every report the lane wrote",
});
