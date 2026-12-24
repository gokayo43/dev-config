/** What the check refuses, as the rules answer it and the exceptions list it. */
import type { Problem } from "../.github/actions/_lib/gate.ts";
import type { Declaration } from "./declarations.ts";
import type { Graph } from "./imports.ts";
import type { ModuleFacts } from "./facts.ts";
import type { Architecture, MapError, Place } from "./map.ts";
import type { Stopped, TableReading } from "./tables.ts";

export const RULES = [
  "order",
  "front",
  "layer",
  "pure",
  "door",
  "base",
  "wiring",
  "pages",
  "circle",
  "reserved",
  "unreachable",
  "write",
  "read",
  "lent",
  "unread",
] as const;
export type Rule = (typeof RULES)[number];

/** One thing the check refuses. */
export interface Finding {
  readonly rule: Rule;
  readonly from: string;
  /** What `from` imports, reads or writes: a file, a package, a table, or the text a reader stopped at. */
  readonly to: string;
  readonly line?: number;
  readonly why: string;
  /** What to do about it. */
  readonly fix: string;
}

/** A table a subject hands to the others, and how many of them read it. */
export interface HandOut {
  readonly subject: string;
  readonly table: string;
  readonly readers: number;
}

export interface Facts {
  readonly map: Architecture;
  readonly places: ReadonlyMap<string, Place>;
  readonly modules: ReadonlyMap<string, ModuleFacts>;
  readonly graph: Graph;
  readonly tables: TableReading | undefined;
  /** What each file of a cut subject's store declares. */
  readonly stores: ReadonlyMap<string, readonly Declaration[]>;
  /** Each file no syntax tree could be read of. */
  readonly unparsed: readonly string[];
}

export interface Judgement {
  readonly findings: readonly Finding[];
  readonly errors: readonly MapError[];
  readonly handedOut: readonly HandOut[];
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A finding as a command prints it. */
export function problemOf({
  rule,
  file,
  line,
  to,
  why,
  fix,
}: Pick<Finding, "line" | "why" | "fix"> & {
  readonly rule: string;
  readonly file: string;
  readonly to?: string;
}): Problem {
  const target = to === undefined ? "" : ` -> ${to}`;
  return {
    file,
    ...(line === undefined ? {} : { line }),
    message: `${rule}: ${file}${target}. ${capital(why)}. ${capital(fix)}.`,
  };
}

/** A finding as the exceptions list it. */
export const lineOf = ({ rule, from, to }: Pick<Finding, "rule" | "from" | "to">): string =>
  `${rule} ${from} -> ${to}`;

export const unread = (
  { from, line, text }: Pick<Stopped, "from" | "line" | "text">,
  why: string,
  fix: string,
): Finding => ({
  rule: "unread",
  from,
  to: text,
  line,
  why,
  fix,
});
