/**
 * The architecture gate: one folder for each subject of a program, imports
 * that run one way, and each table written by its owner alone.
 *
 * `docs/gates/architecture.md` is the reference.
 */
import "oxc-parser";
/**
 * The map a repository draws of itself, and the place it gives each file: the
 * types `architecture.ts` is written in, the patterns it is written with, and
 * the errors a map can hold before any file is read.
 */
/** A folder (ends in `/`), a file, or a glob: `*` inside one name, `**` across folders, `{a,b}`. */
type PathPattern = string;
/** A module of the repository, or a package by name: `drizzle-orm` covers `drizzle-orm/mysql2`, `node:*` every module of Node's. */
type Target = {
  readonly file: PathPattern;
} | {
  readonly package: string;
};
/** One subject: its folder, what it may use, and the tables it alone writes. */
interface Subject {
  readonly title: string;
  readonly paths: readonly PathPattern[];
  /** The subjects it may import. */
  readonly uses: readonly string[];
  /** The tables it owns: a Drizzle table by its name in the database, a Prisma one by its model. */
  readonly tables?: readonly string[];
  /** While `uncut` alone: the files others may import. Without it every file is open, and no table is handed out. */
  readonly fronts?: readonly PathPattern[];
  /** Its files are not yet in the layer folders. */
  readonly uncut?: true;
}
/** A function that takes a table, and what it does with it. Arguments count from 1. */
interface Helper {
  readonly name: string;
  readonly table: {
    readonly argument: number;
  } | {
    readonly key: string;
  } | {
    readonly columnOf: number;
  };
  readonly does: "write" | "read";
}
/** Files that work on any table handed to them at run time. */
interface Handler {
  readonly paths: readonly PathPattern[];
  readonly why: string;
}
interface Tables {
  readonly reader: "drizzle" | "prisma";
  /** Prisma's schema, a file or a folder of `.prisma` files; `prisma/schema.prisma` where left out. */
  readonly schema?: string;
  /** Tables the base owns: only the base writes them, and anything may read them. */
  readonly base?: readonly string[];
  readonly helpers?: readonly Helper[];
  /** Further functions, by name, whose text is SQL. */
  readonly sql?: readonly string[];
  readonly handlers?: readonly Handler[];
}
interface Architecture {
  /** What the check leaves alone. */
  readonly outside?: readonly {
    readonly paths: readonly PathPattern[];
    readonly why: string;
  }[];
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
    readonly from: {
      readonly files: readonly PathPattern[];
    } | {
      readonly directive: string;
    };
    readonly to: readonly Target[];
    readonly why: string;
  }[];
  readonly tables?: Tables;
}
/** What is wrong with a map. Never recordable as an exception. */
interface MapError {
  /** The file the error is about, where it is about one. */
  readonly file?: string;
  readonly message: string;
}
declare const RULES: readonly ["order", "front", "layer", "pure", "door", "base", "wiring", "pages", "circle", "reserved", "unreachable", "write", "read", "lent", "unread"];
type Rule = (typeof RULES)[number];
/** One thing the check refuses. */
interface Finding {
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
interface HandOut {
  readonly subject: string;
  readonly table: string;
  readonly readers: number;
}
/** The exceptions file. */
interface Exceptions {
  /** `<rule> <from> -> <to>`, sorted. */
  readonly lines: readonly string[];
  /** One sentence for each time the map was drawn finer. */
  readonly redrawn: readonly string[];
}
interface CheckOptions {
  /** The repository's root, where the map lies; the working directory where left out. */
  readonly root?: string;
  readonly map: Architecture;
  /** `architecture.exceptions.json` as it is on disk where left out. */
  readonly exceptions?: Exceptions;
  /** The commit or branch the exceptions are held against; origin's default branch where left out. */
  readonly base?: string;
}
interface Verdict {
  /** Whether nothing is refused. */
  readonly passes: boolean;
  /** Each finding that is no accepted exception. */
  readonly refused: readonly Finding[];
  /** What is wrong with the map, which no exception covers. */
  readonly errors: readonly MapError[];
  /** What is wrong with the list of exceptions. */
  readonly problems: readonly string[];
  /** How many findings the list still accepts. */
  readonly accepted: number;
  /** Each table a subject hands out, with how many others read it. */
  readonly handedOut: readonly HandOut[];
}
/** Names a map as one, so that the editor and the type check read it. */
export declare function defineArchitecture(map: Architecture): Architecture;
/** The verdict on a repository as data. Throws where it could not be judged at all. */
export declare function checkArchitecture(options: CheckOptions): Promise<Verdict>;
export type { Architecture, CheckOptions, Exceptions, Finding, HandOut, Handler, Helper, MapError, PathPattern, Rule, Subject, Tables, Target, Verdict };