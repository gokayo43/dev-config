import "oxc-parser";
/** A folder (ends in `/`), a file, or a glob: `*` inside one name, `**` across folders, `{a,b}`. */
type PathPattern = string;
/** A module of the repository, or a package by name with all below it: `drizzle-orm` covers `drizzle-orm/mysql2`, and `fs` or `node:fs` covers `node:fs/promises`. `node:*` is every module of Node's. */
type Target = {
  readonly file: PathPattern;
} | {
  readonly package: string;
};
/** One subject: its folder, what it may use, and the tables it alone writes. */
type Subject = {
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
interface Helper<Given = TableGiven | ColumnGiven> {
  readonly name: string;
  readonly table: Given;
  readonly does: "write" | "read";
}
type TableGiven = {
  readonly argument: number;
} | {
  readonly key: string;
};
type ColumnGiven = {
  readonly columnOf: number;
};
/** Files that work on any table handed to them at run time. */
interface Handler {
  readonly paths: readonly PathPattern[];
  readonly why: string;
}
type Tables = {
  /** Tables the base owns, in groups that each say why: only the base writes them, and anything may read them. */
  readonly base?: readonly {
    readonly tables: readonly string[];
    readonly why: string;
  }[];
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
type Files = {
  readonly files: readonly PathPattern[];
} | {
  readonly directive: string;
};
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
    readonly from: Files;
    readonly to: readonly Target[];
    /** The files whose import a compiler replaces by a call to the server: a chain that arrives at one ends there. */
    readonly endsAt?: Files;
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
/** Names a map as one, so that the editor and the type check read it. Throws where the map is run as a program. */
export declare function defineArchitecture(map: Architecture): Architecture;
/** The verdict on a repository as data. Throws where it could not be judged at all. */
export declare function checkArchitecture(options: CheckOptions): Promise<Verdict>;
export type { Architecture, CheckOptions, Exceptions, Finding, HandOut, Handler, Helper, MapError, PathPattern, Rule, Subject, Tables, Target, Verdict };