/**
 * The map a repository draws of itself, and the place it gives each file: the
 * types `architecture.ts` is written in, the patterns it is written with, and
 * the errors a map can hold before any file is read.
 */
import { nth } from "../narrowing.ts";

/** A folder (ends in `/`), a file, or a glob: `*` inside one name, `**` across folders, `{a,b}`. */
export type PathPattern = string;

/** A module of the repository, or a package by name with all below it: `drizzle-orm` covers `drizzle-orm/mysql2`, and `fs` or `node:fs` covers `node:fs/promises`. `node:*` is every module of Node's. */
export type Target = { readonly file: PathPattern } | { readonly package: string };

/** One subject: its folder, what it may use, and the tables it alone writes. */
export type Subject = {
  readonly title: string;
  /** The subjects it may import. */
  readonly uses: readonly string[];
  /** The tables it owns: a Drizzle table by its name in the database, a Prisma one by its model. */
  readonly tables?: readonly string[];
} & (Cut | Uncut | Open);

/** A subject whose files lie in the parts the check names. */
interface Cut {
  /** One folder, which holds the parts, or none where the subject has tables and no code. */
  readonly paths: readonly [PathPattern] | readonly [];
  // `never` here leaves a program without strict null checks no way to tell this kind from the next.
  readonly uncut?: false;
  readonly fronts?: never;
}

/** A subject whose files are not yet in the parts. */
interface Uncut {
  readonly paths: readonly PathPattern[];
  readonly uncut: true;
  /** The files others may import. Without it every file is open, and no table is handed out. */
  readonly fronts?: readonly PathPattern[];
}

/** A subject that is not in the parts yet and holds nothing back: every file of it may be imported and every table read. Only the writes of its tables are its own. */
interface Open {
  readonly paths: readonly PathPattern[];
  readonly uncut: "open";
  readonly fronts?: never;
}

/** A function that takes a table, and what it does with it. Arguments count from 1. */
export interface Helper<Given = TableGiven | ColumnGiven> {
  readonly name: string;
  readonly table: Given;
  readonly does: "write" | "read";
}

type TableGiven = { readonly argument: number } | { readonly key: string };
type ColumnGiven = { readonly columnOf: number };

/** Files that work on any table handed to them at run time. */
export interface Handler {
  readonly paths: readonly PathPattern[];
  readonly why: string;
}

export type Tables = {
  /** Tables the base owns, in groups that each say why: only the base writes them, and anything may read them. */
  readonly base?: readonly { readonly tables: readonly string[]; readonly why: string }[];
  /** Further functions, by name, whose text is SQL. */
  readonly sql?: readonly string[];
  readonly handlers?: readonly Handler[];
} & (DrizzleTables | PrismaTables);

interface DrizzleTables {
  readonly reader: "drizzle";
  readonly schema?: never;
  readonly helpers?: readonly Helper[];
}

interface PrismaTables {
  readonly reader: "prisma";
  /** The schema, a file or a folder of `.prisma` files; `prisma/schema.prisma` where left out. */
  readonly schema?: string;
  readonly helpers?: readonly Helper<TableGiven>[];
}

/** Files, by pattern or by the directive they open with. */
export type Files = { readonly files: readonly PathPattern[] } | { readonly directive: string };

export interface Architecture {
  /** What the check leaves alone. */
  readonly outside?: readonly { readonly paths: readonly PathPattern[]; readonly why: string }[];
  readonly tests?: readonly PathPattern[];
  /** The file whose `paths` give the aliases; `tsconfig.json` where left out. */
  readonly tsconfig?: string;
  readonly base?: readonly PathPattern[];
  readonly wiring?: readonly PathPattern[];
  readonly pages?: readonly PathPattern[];
  /** A file of the base that must know what the base may not. */
  readonly joints?: readonly {
    readonly file: string;
    readonly may: PathPattern;
    readonly why: string;
  }[];
  readonly subjects: Readonly<Record<string, Subject>>;
  /** What only the files named in `by` may import as a value. */
  readonly reserved?: readonly (Target & {
    readonly by: readonly PathPattern[];
    readonly why: string;
  })[];
  /** What the files `from` names may not reach at run time, through any chain of imports. */
  readonly unreachable?: readonly {
    readonly from: Files;
    readonly to: readonly Target[];
    /** The files whose import a compiler replaces by a call to the server: a chain that arrives at one ends there. */
    readonly endsAt?: Files;
    readonly why: string;
  }[];
  readonly tables?: Tables;
}

/** The parts of a cut subject: its fronts, then its layers from the doors down. */
const PARTS = [
  "index",
  "server",
  "screens",
  "queries",
  "doors",
  "steps",
  "store",
  "client",
  "rules",
  "tables",
  "model",
] as const;
export type Part = (typeof PARTS)[number];

/** Where a file sits. `open` is whether another subject may import it as a front. */
export type Place =
  | { readonly in: "test" | "outside" | "base" | "wiring" | "pages" }
  | {
      readonly in: "subject";
      readonly subject: string;
      /** The part of a cut subject; none while the subject is uncut. */
      readonly part?: Part;
      readonly open: boolean;
    };

/** A path as the check compares it, whichever separator the machine writes. */
export function slashed(path: string): string {
  return path.replaceAll("\\", "/");
}

const WILDCARD = /[*?{]/;

function expression(glob: string): RegExp {
  let source = "";
  let depth = 0;
  for (let at = 0; at < glob.length; at += 1) {
    const char = glob.charAt(at);
    if (glob.startsWith("**/", at)) {
      source += "(?:[^/]+/)*";
      at += 2;
    } else if (glob.startsWith("**", at)) {
      source += ".*";
      at += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "{") {
      source += "(?:";
      depth += 1;
    } else if (char === "}" && depth > 0) {
      source += ")";
      depth -= 1;
    } else if (char === "," && depth > 0) source += "|";
    else source += char.replace(/[$()*+.?[\\\]^{|}]/, "\\$&");
  }
  // A glob that ends in `/` names folders, as a plain one does.
  return new RegExp(`^${source}${glob.endsWith("/") ? ".+" : ""}$`);
}

type Kind = "file" | "folder" | "glob";

function kindOf(pattern: string): Kind {
  if (WILDCARD.test(pattern)) return "glob";
  return pattern.endsWith("/") ? "folder" : "file";
}

/** Whether one of `patterns` matches a path. */
export function matcher(patterns: readonly PathPattern[]): (path: string) => boolean {
  const files = new Set<string>();
  const folders: string[] = [];
  const globs: RegExp[] = [];
  for (const written of patterns) {
    const pattern = slashed(written);
    const kind = kindOf(pattern);
    if (kind === "file") files.add(pattern);
    else if (kind === "folder") folders.push(pattern);
    else globs.push(expression(pattern));
  }
  return (path) =>
    files.has(path) ||
    folders.some((folder) => path.startsWith(folder)) ||
    globs.some((glob) => glob.test(path));
}

/**
 * How closely a pattern names what it matches, highest first: a file named
 * whole, then the longer fixed beginning, then the more fixed characters.
 */
function closeness(pattern: string): readonly [number, number, number] {
  const wild = pattern.search(WILDCARD);
  return [
    wild === -1 && !pattern.endsWith("/") ? 1 : 0,
    wild === -1 ? pattern.length : wild,
    pattern.replaceAll(/[*?{},]/g, "").length,
  ];
}

function closer(a: Claim["closeness"], b: Claim["closeness"]): number {
  for (const [at, value] of a.entries()) {
    const other = nth(b, at);
    if (value !== other) return value - other;
  }
  return 0;
}

/** Whose a file is, before a cut subject's folder says which part of it. */
type Owner =
  | { readonly in: "outside" | "base" | "wiring" | "pages" }
  | { readonly in: "subject"; readonly subject: string };

interface Claim {
  readonly owner: Owner;
  readonly pattern: string;
  readonly closeness: readonly [number, number, number];
}

const ownerName = (owner: Owner): string =>
  owner.in === "subject" ? `the subject ${owner.subject}` : `\`${owner.in}\``;

function claimsOf(map: Architecture): Claim[] {
  const claims: Claim[] = [];
  const add = (owner: Owner, patterns: readonly PathPattern[]): void => {
    for (const written of patterns) {
      const pattern = slashed(written);
      claims.push({ owner, pattern, closeness: closeness(pattern) });
    }
  };
  for (const { paths } of map.outside ?? []) add({ in: "outside" }, paths);
  add({ in: "base" }, map.base ?? []);
  add({ in: "wiring" }, map.wiring ?? []);
  add({ in: "pages" }, map.pages ?? []);
  for (const [subject, { paths }] of Object.entries(map.subjects)) {
    add({ in: "subject", subject }, paths);
  }
  return claims;
}

/** The claims that match a path, looked up rather than tried one by one: a repository holds thousands of files and a map hundreds of patterns. */
function claimIndex(claims: readonly Claim[]): (path: string) => Claim[] {
  const exact = new Map<string, Claim[]>();
  const globs: { claim: Claim; glob: RegExp }[] = [];
  for (const claim of claims) {
    if (kindOf(claim.pattern) === "glob") {
      globs.push({ claim, glob: expression(claim.pattern) });
      continue;
    }
    const same = exact.get(claim.pattern);
    if (same === undefined) exact.set(claim.pattern, [claim]);
    else same.push(claim);
  }
  return (path) => {
    const found = [...(exact.get(path) ?? [])];
    for (let cut = path.lastIndexOf("/"); cut !== -1; cut = path.lastIndexOf("/", cut - 1)) {
      found.push(...(exact.get(path.slice(0, cut + 1)) ?? []));
      if (cut === 0) break;
    }
    for (const { claim, glob } of globs) if (glob.test(path)) found.push(claim);
    return found;
  };
}

/** What is wrong with a map. Never recordable as an exception. */
export interface MapError {
  /** The file the error is about, where it is about one. */
  readonly file?: string;
  readonly message: string;
}

/** Every file's place, and an error for each file that has none or two. */
export interface Placement {
  readonly places: ReadonlyMap<string, Place>;
  readonly errors: readonly MapError[];
}

const PART = new Map<string, Part>(PARTS.map((part) => [part, part]));
const FRONTS: ReadonlySet<Part> = new Set(["index", "server", "screens", "queries"]);
const EXTENSION = /(?:\.d)?\.[cm]?[jt]sx?$/;

/** The part of a cut subject a file is, by its path below the subject's folder. */
function partOf(below: string): { readonly part: Part; readonly open: boolean } | undefined {
  const [first = "", ...rest] = below.split("/");
  const part = PART.get(rest.length === 0 ? first.replace(EXTENSION, "") : first);
  if (part === undefined) return undefined;
  return { part, open: FRONTS.has(part) && rest.length <= 1 };
}

/**
 * The place of every file of `files`. A test is a test wherever it lies; any
 * other file goes to the owner of the closest pattern that matches it.
 */
export function placed(map: Architecture, files: readonly string[]): Placement {
  const places = new Map<string, Place>();
  const errors: MapError[] = [];
  const isTest = matcher(map.tests ?? []);
  const claimsAt = claimIndex(claimsOf(map));
  const isFront = new Map(
    Object.entries(map.subjects).map(([name, { fronts }]) => [
      name,
      fronts === undefined ? () => true : matcher(fronts),
    ]),
  );
  for (const file of files) {
    if (isTest(file)) {
      places.set(file, { in: "test" });
      continue;
    }
    const found = claimsAt(file);
    let best: Claim | undefined;
    let rival: Claim | undefined;
    for (const claim of found) {
      const order = best === undefined ? 1 : closer(claim.closeness, best.closeness);
      if (order > 0) {
        best = claim;
        rival = undefined;
      } else if (order === 0 && best !== undefined && !sameOwner(claim.owner, best.owner)) {
        rival = claim;
      }
    }
    if (best === undefined) {
      errors.push({
        file,
        message:
          "the map gives this file no place: name it in a subject's `paths`, in `base`, `wiring`, `pages` or `tests`, or in `outside` with the reason",
      });
    } else if (rival !== undefined) {
      errors.push({
        file,
        message: `the map gives this file to ${ownerName(best.owner)} by \`${best.pattern}\` and to ${ownerName(rival.owner)} by \`${rival.pattern}\`, which name it equally closely: make one of the two closer`,
      });
    } else if (best.owner.in !== "subject") places.set(file, { in: best.owner.in });
    else {
      const { subject } = best.owner;
      if (map.subjects[subject]?.uncut) {
        places.set(file, { in: "subject", subject, open: isFront.get(subject)?.(file) ?? true });
        continue;
      }
      const part = partOf(file.slice(best.pattern.length));
      if (part !== undefined) places.set(file, { in: "subject", subject, ...part });
      else {
        errors.push({
          file,
          message: `the subject ${subject} is cut, and this file is in none of its parts: move it into ${PARTS.join(", ")}, each a file or a folder directly in \`${best.pattern}\``,
        });
      }
    }
  }
  return { places, errors };
}

function sameOwner(a: Owner, b: Owner): boolean {
  return a.in === b.in && (a.in !== "subject" || b.in !== "subject" || a.subject === b.subject);
}

/** The errors a map holds on its own, whatever its files import. */
export function mapErrors(map: Architecture, files: readonly string[]): MapError[] {
  return [
    ...Object.entries(map.subjects).flatMap(([name, subject]) => subjectErrors(map, name, subject)),
    ...usesCircles(map),
    ...deadPatterns(map, files),
  ];
}

function subjectErrors(map: Architecture, name: string, subject: Subject): MapError[] {
  const errors: MapError[] = [];
  for (const used of subject.uses) {
    if (used === name)
      errors.push({ message: `the subject ${name} names itself in its \`uses\`: take it out` });
    else if (!Object.hasOwn(map.subjects, used)) {
      errors.push({ message: `the subject ${name} uses ${used}, which is no subject of the map` });
    }
  }
  if (subject.uncut) return errors;
  const [folder] = subject.paths;
  if (folder !== undefined && kindOf(slashed(folder)) !== "folder") {
    errors.push({
      message: `the subject ${name} is cut, so its \`paths\` is one folder and no pattern; mark it \`uncut: true\` until it lies in one`,
    });
  }
  return errors;
}

/** One error per circle in `uses`, naming it from its first subject on. */
function usesCircles(map: Architecture): MapError[] {
  const errors: MapError[] = [];
  const done = new Set<string>();
  const walk = (name: string, chain: readonly string[]): void => {
    const at = chain.indexOf(name);
    if (at !== -1) {
      errors.push({
        message: `\`uses\` holds a circle: ${[...chain.slice(at), name].join(" -> ")}; take one of these out, since what a subject uses may not use it back`,
      });
      return;
    }
    if (done.has(name)) return;
    for (const used of map.subjects[name]?.uses ?? []) {
      if (used !== name) walk(used, [...chain, name]);
    }
    done.add(name);
  };
  for (const name of Object.keys(map.subjects)) walk(name, []);
  return errors;
}

/** Each pattern of the map that matches no file: a misspelt one would switch its rule off in silence. */
function deadPatterns(map: Architecture, files: readonly string[]): MapError[] {
  const written: { where: string; pattern: string }[] = [];
  const add = (where: string, patterns: readonly string[] = []): void => {
    for (const pattern of patterns) written.push({ where, pattern });
  };
  const target = (where: string, to: Target): void => {
    if ("file" in to) add(where, [to.file]);
  };
  for (const { paths } of map.outside ?? []) add("outside", paths);
  add("base", map.base);
  add("wiring", map.wiring);
  add("pages", map.pages);
  for (const [name, { paths, fronts }] of Object.entries(map.subjects)) {
    add(`${name}'s paths`, paths);
    add(`${name}'s fronts`, fronts);
  }
  for (const joint of map.joints ?? []) add("joints", [joint.file, joint.may]);
  for (const each of map.reserved ?? []) target("reserved", each);
  for (const { from, to, endsAt } of map.unreachable ?? []) {
    for (const each of [from, endsAt]) {
      if (each !== undefined && "files" in each) add("unreachable", each.files);
    }
    for (const each of to) target("unreachable", each);
  }
  for (const { paths } of map.tables?.handlers ?? []) add("tables.handlers", paths);

  const all = new Set(files);
  return written.flatMap(({ where, pattern }) => {
    const path = slashed(pattern);
    const found = kindOf(path) === "file" ? all.has(path) : files.some(matcher([path]));
    return found
      ? []
      : [
          {
            message: `\`${pattern}\` in ${where} matches no file git tracks: correct it or take it out`,
          },
        ];
  });
}
