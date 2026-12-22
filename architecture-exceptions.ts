/**
 * The list of what the check still accepts, and what keeps it from growing:
 * it is held against the findings of today and against the list the branch
 * started from.
 */
import { type Finding, type Rule, RULES } from "./architecture-judge.ts";
import { grouped } from "./architecture-walks.ts";

/** The exceptions file. */
export interface Exceptions {
  /** `<rule> <from> -> <to>`, sorted. */
  readonly lines: readonly string[];
  /** One sentence for each time the map was drawn finer. */
  readonly redrawn: readonly string[];
}

export const NONE: Exceptions = { lines: [], redrawn: [] };

/** The list as the base of the branch holds it, and what git sees as renamed since. */
export interface BaseList {
  /** `undefined` where the base has no exceptions file. */
  readonly exceptions: Exceptions | undefined;
  /** New path by old one. */
  readonly renames: ReadonlyMap<string, string>;
}

/** Rules a subject that is marked cut has met once and for all. */
const NEVER: ReadonlySet<string> = new Set<Rule>(["layer", "pure", "door"]);
const KNOWN: ReadonlySet<string> = new Set(RULES);

export const lineOf = ({ rule, from, to }: Pick<Finding, "rule" | "from" | "to">): string =>
  `${rule} ${from} -> ${to}`;

interface Line {
  readonly rule: string;
  readonly from: string;
  readonly to: string;
}

function parsed(line: string): Line | undefined {
  const [, rule, from, to] = /^(\S+) (.+?) -> ([\s\S]+)$/.exec(line) ?? [];
  return rule !== undefined && from !== undefined && to !== undefined && KNOWN.has(rule)
    ? { rule, from, to }
    : undefined;
}

const pairOf = ({ from, to }: Pick<Line, "from" | "to">): string => `${from}\n${to}`;

function renamed(line: Line, renames: BaseList["renames"]): Line {
  return {
    rule: line.rule,
    from: renames.get(line.from) ?? line.from,
    to: renames.get(line.to) ?? line.to,
  };
}

function counted(lines: readonly Line[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(pairOf(line), (counts.get(pairOf(line)) ?? 0) + 1);
  return counts;
}

const lines = ({ lines: written }: Exceptions): Line[] =>
  written.map(parsed).filter((line) => line !== undefined);

/** Whether this change records a map drawn finer, or a first list, and so may add lines. */
export function mayAdd(listed: Exceptions, base: BaseList): boolean {
  const { exceptions } = base;
  return (
    exceptions === undefined || listed.redrawn.some((each) => !exceptions.redrawn.includes(each))
  );
}

/** What is wrong with the list, and the findings it does not cover. */
export interface Comparison {
  readonly refused: readonly Finding[];
  readonly problems: readonly string[];
}

const SHRINK = "run `architecture --shrink`";

export function compared(
  listed: Exceptions,
  findings: readonly Finding[],
  base: BaseList,
): Comparison {
  const problems: string[] = [];
  const found = new Set(findings.map(lineOf));
  const on = new Set(listed.lines);
  const room =
    base.exceptions === undefined || mayAdd(listed, base)
      ? undefined
      : counted(lines(base.exceptions).map((line) => renamed(line, base.renames)));
  let last: string | undefined;
  for (const written of listed.lines) {
    if (last === written) {
      problems.push(`\`${written}\` stands twice in the exceptions: ${SHRINK}, which leaves one`);
      continue;
    }
    if (last !== undefined && last > written) {
      problems.push(
        `\`${written}\` stands out of order in the exceptions: ${SHRINK}, which sorts them`,
      );
    }
    last = written;
    const line = parsed(written);
    if (line === undefined) {
      problems.push(
        `\`${written}\` is no exception: a line is \`<rule> <from> -> <to>\`, with a rule of the check: take it out`,
      );
      continue;
    }
    if (NEVER.has(line.rule)) {
      problems.push(
        `\`${written}\` cannot be an exception, since a subject is marked cut in the change that leaves it none: correct the code, or mark the subject \`uncut\` until it is`,
      );
      continue;
    }
    if (!found.has(written)) {
      problems.push(`\`${written}\` no longer occurs: ${SHRINK}, which takes it out`);
      continue;
    }
    if (room === undefined) continue;
    const left = room.get(pairOf(line)) ?? 0;
    room.set(pairOf(line), left - 1);
    if (left <= 0) {
      problems.push(
        `\`${written}\` is not in the list this branch started from, and the list only shrinks: correct the code and take the line out; a map drawn finer says so with a sentence in \`redrawn\``,
      );
    }
  }
  return { refused: findings.filter((finding) => !on.has(lineOf(finding))), problems };
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (written: Iterable<string>): string[] => [...new Set(written)].toSorted(byText);

/** The list with what no longer holds taken out, files under their new names, and each line under the rule that now names it. */
export function shrunk(
  listed: Exceptions,
  findings: readonly Finding[],
  base: BaseList,
): Exceptions {
  const before = base.exceptions === undefined ? [] : lines(base.exceptions);
  const old = new Set(before.map(pairOf));
  const now = counted(before.map((line) => renamed(line, base.renames)));
  const own = lines(listed);
  // A list this command already rewrote names files as they are now, and a
  // name may be both one file's old one and another's new one.
  const isCurrent = own.every((line) => now.has(pairOf(line)) || !old.has(pairOf(line)));
  const moved = isCurrent
    ? own
    : own.map((line) => (old.has(pairOf(line)) ? renamed(line, base.renames) : line));
  const was = new Set(moved.map(({ rule, from, to }) => `${rule} ${from} -> ${to}`));
  const byPair = grouped(
    findings.filter(({ rule }) => !NEVER.has(rule)),
    pairOf,
    lineOf,
  );
  const kept: string[] = [];
  for (const [pair, many] of counted(moved)) {
    const room = mayAdd(listed, base) ? many : Math.min(many, now.get(pair) ?? 0);
    const here = byPair.get(pair) ?? [];
    const same = here.filter((line) => was.has(line));
    const reworded = here.filter((line) => !was.has(line));
    kept.push(...[...same, ...reworded].slice(0, room));
  }
  return { lines: sorted(kept), redrawn: listed.redrawn };
}

/** The list of every finding that may stand on it. */
export function recorded(findings: readonly Finding[], redrawn: readonly string[]): Exceptions {
  return {
    lines: sorted(findings.filter(({ rule }) => !NEVER.has(rule)).map(lineOf)),
    redrawn,
  };
}

/** The exceptions file as text: one line for each exception, so that two branches merge. */
export function asText({ lines: each, redrawn }: Exceptions): string {
  return `${JSON.stringify({ lines: each, redrawn }, null, 2)}\n`;
}
