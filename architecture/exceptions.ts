/**
 * The list of what the check still accepts, and what keeps it from growing:
 * it is held against the findings of today and against the list the branch
 * started from.
 */
import { byCodeUnit } from "../.github/actions/_lib/gate.ts";
import { type Finding, lineOf, type Rule, RULES } from "./findings.ts";
import { grouped } from "./walks.ts";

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
const NEVER: ReadonlySet<Rule> = new Set(["layer", "pure", "door"]);
/** Rules whose word is what a line accepts: a read is no write of the same table. */
const BINDS: ReadonlySet<Rule> = new Set(["read", "write", "lent", "unread"]);

interface Line {
  readonly rule: Rule;
  readonly from: string;
  readonly to: string;
}

function parsed(line: string): Line | undefined {
  const [, word, from, to] = /^(\S+) (.+?) -> ([\s\S]+)$/.exec(line) ?? [];
  const rule = RULES.find((each) => each === word);
  return rule === undefined || from === undefined || to === undefined
    ? undefined
    : { rule, from, to };
}

const pairOf = ({ from, to }: Pick<Line, "from" | "to">): string => `${from}\n${to}`;

function renamed(line: Line, renames: BaseList["renames"]): Line {
  return {
    rule: line.rule,
    from: renames.get(line.from) ?? line.from,
    to: renames.get(line.to) ?? line.to,
  };
}

/** The lines of the base's list, each file under the name it has now. */
const before = ({ exceptions = NONE, renames }: BaseList): Line[] =>
  lines(exceptions).map((line) => renamed(line, renames));

/** Whether a line of a list still accepts the same breach once it is worded otherwise. */
function rewords(one: Line, other: Line): boolean {
  if (BINDS.has(one.rule) || BINDS.has(other.rule)) {
    return one.rule === "write" && other.rule === "read";
  }
  return one.rule !== other.rule;
}

/** Those of `wanted` that a list accepts, each by a line of its own: the one that says the same first, then one that rewords to it. */
function accepted(wanted: readonly Line[], list: readonly Line[]): Set<string> {
  const left = grouped(list, pairOf, (line) => line);
  const found = new Set<string>();
  const take = (line: Line, covers: (one: Line) => boolean): void => {
    const here = left.get(pairOf(line)) ?? [];
    const at = found.has(lineOf(line)) ? -1 : here.findIndex(covers);
    if (at === -1) return;
    here.splice(at, 1);
    found.add(lineOf(line));
  };
  for (const line of wanted) take(line, (one) => one.rule === line.rule);
  for (const line of wanted) take(line, (one) => rewords(one, line));
  return found;
}

const lines = ({ lines: written }: Exceptions): Line[] =>
  written.map(parsed).filter((line) => line !== undefined);

const sentences = ({ redrawn }: Exceptions): string[] =>
  redrawn.map((each) => each.trim()).filter((each) => each !== "");

/**
 * Whether this change records a map drawn finer, by one sentence more than the
 * base has, or a first list, and so may add lines. A sentence the base has
 * twice counts twice there, so that to reword one of the two is no more.
 */
export function mayAdd(listed: Exceptions, base: BaseList): boolean {
  return (
    base.exceptions === undefined ||
    new Set(sentences(listed)).size > sentences(base.exceptions).length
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
  const old = mayAdd(listed, base) ? undefined : accepted(lines(listed), before(base));
  const redrawn = sentences(listed);
  for (const written of new Set(redrawn.filter((each, at) => redrawn.indexOf(each) < at))) {
    problems.push(`\`${written}\` stands twice in \`redrawn\`: take one out`);
  }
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
    if (old?.has(written) === false) {
      problems.push(
        `\`${written}\` is not in the list this branch started from, and the list only shrinks: correct the code and take the line out; a map drawn finer says so with a sentence in \`redrawn\``,
      );
    }
  }
  return { refused: findings.filter((finding) => !on.has(lineOf(finding))), problems };
}

const sorted = (written: Iterable<string>): string[] => [...new Set(written)].toSorted(byCodeUnit);

/** The list with what no longer holds taken out, files under their new names, and each line under the rule that now names it. */
export function shrunk(
  listed: Exceptions,
  findings: readonly Finding[],
  base: BaseList,
): Exceptions {
  const old = new Set(lines(base.exceptions ?? NONE).map(pairOf));
  const own = lines(listed);
  const moved = own.map((line) => (old.has(pairOf(line)) ? renamed(line, base.renames) : line));
  const holds = findings.filter(({ rule }) => !NEVER.has(rule));
  // A list this command already rewrote names files as they are now, and a
  // name may be both one file's old one and another's new one: the reading
  // under which more of its lines still hold is the list's own.
  const [current, followed] = [accepted(holds, own), accepted(holds, moved)];
  const mine = followed.size > current.size ? followed : current;
  const kept = mayAdd(listed, base)
    ? mine
    : accepted(
        holds.filter((line) => mine.has(lineOf(line))),
        before(base),
      );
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
