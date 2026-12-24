/**
 * The tables a piece of SQL names, and whether it reads or writes each. The
 * text may be a whole statement or a fragment another one is built from, and
 * may hold holes, the values a template puts in it. What MySQL and Postgres
 * write differently is asked of the dialect. A word only one of them has stands
 * here like any other, and the other names it among those it `lacks`.
 */

import { must } from "../narrowing.ts";
import type { Dialect } from "./dialects.ts";
import {
  ALSO,
  firstWordOf,
  keyOf,
  OTHERWISE,
  type Piece,
  type Token,
  tokens,
} from "./sql-tokens.ts";

/** A table as the text names it. */
type Named<T> =
  /** Its name as it is written, and what the database knows it by. */
  { readonly name: string; readonly key: string } | { readonly hole: T };

/** Where in the text a statement begins that something was found in, which is the same in every dialect. */
interface Within {
  readonly from: number;
}

export interface SqlUse<T> extends Within {
  readonly does: "read" | "write";
  /** The table, or where `column` is set, a value that stands for a column of it. */
  readonly table: Named<T>;
  readonly column?: true;
  /** Where the word is written that says so. */
  readonly by: T;
}

export interface SqlReading<T> {
  readonly uses: readonly SqlUse<T>[];
  /** What of the text fits no form this reader knows; `isUnknown` for a whole statement it cannot follow. */
  readonly unread: readonly (Within & {
    readonly text: string;
    readonly by: T;
    readonly isUnknown?: true;
  })[];
  /** The values that stand where no table does, and are no owner of a column either; `begins` where a statement would begin there, the one the whole text begins with or one within it. */
  readonly loose: readonly (Within & {
    readonly hole: T;
    readonly by: T;
    readonly begins: "text" | "part" | undefined;
  })[];
  /** Where a statement begins with a word the dialect lacks, so that nothing found in it says a thing. */
  readonly foreign: ReadonlySet<number>;
}

/** Whether a text begins with a statement. */
export function beginsStatement(text: string, { statement }: Dialect): boolean {
  statement.lastIndex = firstWordOf(text);
  return statement.test(text);
}

/** Whether a text is a statement or a part of one. */
export const readsAsSql = (text: string, dialect: Dialect): boolean =>
  beginsStatement(text, dialect) || dialect.fragment.test(text);

/** Functions whose arguments hold the word FROM. */
const TAKES_FROM = new Set(["EXTRACT", "TRIM", "SUBSTRING", "SUBSTR", "MID", "OVERLAY"]);
const setOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));
/** The words a whole statement follows, and those it follows in parentheses. */
const BEFORE_STATEMENT = "UNION EXCEPT INTERSECT ALL EXPLAIN";
const STANDS_BEFORE = setOf(BEFORE_STATEMENT);
const HOLDS_STATEMENT = setOf(
  `${BEFORE_STATEMENT} AS FROM JOIN EXISTS MATERIALIZED LATERAL ARRAY COPY`,
);
/** The words that take what stands before their parentheses, where any other word before some is a function. */
const OPENS = setOf("FROM JOIN SET INHERITS VACUUM ANALYZE REINDEX CLUSTER REPACK");

/** A table in a list, with the alias the rest of the statement knows it by. */
interface Listed<T> {
  readonly table: Named<T>;
  readonly alias: string | undefined;
  readonly by: T;
  /** Whether it is written in the place of the one before it. */
  readonly isOther: boolean;
}

/** What one pair of parentheses or brackets, or the text outside them all, is in the middle of. */
interface Frame<T> {
  readonly isBracket?: true;
  readonly inFunction: string | undefined;
  /** Whether a comma here begins another table. */
  listing: boolean;
  /** The names a WITH declared here, which hide a table from its own definition's end on. */
  readonly hidden: Set<string>;
  /** An UPDATE's or a DELETE's tables, held until it is known which of them it writes. */
  changing?: { readonly tables: Listed<T>[]; readonly targets: Target<T>[]; setting: boolean };
  /** For parentheses that stand where a table would: how the one that may be written in their place is taken. */
  readonly other?: () => void;
}

/** What an assignment or a DELETE's list names: a qualifier, a value that stands for a column or a table, or neither. */
type Target<T> = { readonly by: T } & (
  | { readonly qualifier: string }
  | { readonly hole: T }
  | { readonly bare: string }
);

const frame = <T>(inFunction?: string, other?: () => void): Frame<T> => ({
  inFunction,
  ...(other && { other }),
  listing: false,
  hidden: new Set(),
});

class Reader<T> {
  readonly uses: SqlUse<T>[] = [];
  readonly unread: SqlReading<T>["unread"][number][] = [];
  readonly #foreign = new Set<number>();
  readonly #tokens: readonly Token<T>[];
  readonly #dialect: Dialect;
  readonly #frames: Frame<T>[] = [frame()];
  /** The holes a table, a target or an alias was read from. */
  readonly #placed = new Set<T>();
  #at = 0;
  /** Where the statement begins that is being read. */
  #from = 0;

  constructor(tokenised: readonly Token<T>[], dialect: Dialect) {
    this.#tokens = tokenised;
    this.#dialect = dialect;
  }

  read(): SqlReading<T> {
    this.#until(0);
    while (this.#frames.length > 0) this.#close();
    let from = 0;
    const loose = this.#tokens.flatMap((token, at) => {
      if (this.#isFirst(at)) from = token.start;
      return token.is === "hole" && !this.#placed.has(token.hole) && !this.#isPart(at)
        ? [{ hole: token.hole, by: token.by, begins: this.#begins(at), from }]
        : [];
    });
    return { uses: this.uses, unread: this.unread, loose, foreign: this.#foreign };
  }

  /** Whether a value stands where a table only owns a column, `${books}.id`, or lends its row's type, `null::${books}`. */
  #isPart(at: number): boolean {
    return this.#isMark(at + 1, ".") || (this.#isMark(at - 1, ":") && this.#isMark(at - 2, ":"));
  }

  /** Whether a statement begins at a place: the text's first, or one after another or in parentheses. */
  #begins(at: number): "text" | "part" | undefined {
    if (at === 0) return "text";
    if (this.#isEnd(at - 1) || STANDS_BEFORE.has(this.#upper(at - 1) ?? "")) return "part";
    if (!this.#isMark(at - 1, "(")) return undefined;
    return HOLDS_STATEMENT.has(this.#upper(at - 2) ?? "") ? "part" : this.#begins(at - 1);
  }

  /** Reads on until no more than `depth` pairs of parentheses are open. */
  #until(depth: number): void {
    while (this.#at < this.#tokens.length && this.#frames.length > depth) {
      const token = must(this.#tokens[this.#at]);
      if (this.#isFirst(this.#at)) this.#from = token.start;
      if (token.is === "mark") this.#mark(token.text);
      else if (token.is === "word" && !this.#isMark(this.#at - 1, ".")) this.#word(token.upper);
      else this.#at += 1;
    }
  }

  get #frame(): Frame<T> {
    return must(this.#frames.at(-1));
  }

  /** Where the word before this place is written. */
  get #by(): T {
    return must(this.#tokens[this.#at - 1]).by;
  }

  #upper(at: number): string | undefined {
    const token = this.#tokens[at];
    return token?.is === "word" ? token.upper : undefined;
  }

  #isMark(at: number, mark: string): boolean {
    const token = this.#tokens[at];
    return token?.is === "mark" && token.text === mark;
  }

  /** Whether a statement ends here before the text does. */
  #isEnd(at: number): boolean {
    return this.#isMark(at, ";") || this.#isMark(at, OTHERWISE);
  }

  /** Whether a statement begins here, the text's first or one after another. */
  #isFirst(at: number): boolean {
    return at === 0 || this.#isEnd(at - 1);
  }

  #isOver(at: number): boolean {
    return at >= this.#tokens.length || this.#isEnd(at);
  }

  #mark(mark: string): void {
    this.#at += 1;
    if (mark === "(") {
      this.#frames.push(frame(this.#upper(this.#at - 2)));
    } else if (mark === "[") {
      this.#frames.push({ ...frame(), isBracket: true });
    } else if (mark === "]") {
      if (this.#frame.isBracket === true) this.#frames.pop();
    } else if (mark === ")") {
      while (this.#frame.isBracket === true) this.#frames.pop();
      const { other } = this.#frame;
      if (this.#frames.length > 1) this.#close();
      other?.();
    } else if (mark === ";") {
      while (this.#frames.length > 0) this.#close();
      this.#frames.push(frame());
    } else if (mark === OTHERWISE) {
      const { inFunction } = this.#frame;
      this.#close();
      this.#frames.push(frame(inFunction));
    } else if (mark === ",") {
      const { changing, listing } = this.#frame;
      if (listing) this.#listed("read", this.#by);
      else if (changing?.setting === true) this.#target(changing.targets);
    }
  }

  // oxlint-disable-next-line complexity -- one case for each word that names a table, all in the one place that decides it
  #word(word: string): void {
    const here = this.#frame;
    const { ends, lacks, unknown, noStatement, modifiers, kinds } = this.#dialect;
    const before = this.#upper(this.#at - 1);
    const first = this.#isFirst(this.#at);
    const start = this.#at;
    this.#at += 1;
    if (ends.has(word)) here.listing = false;
    if (first && lacks.has(word)) this.#foreign.add(this.#from);
    if (lacks.has(word) || (this.#isMark(this.#at, "(") && !OPENS.has(word))) return;
    const isStatement = first && !this.#isColumn();
    if (isStatement && unknown.has(word)) {
      this.#giveUp(start);
      return;
    }
    switch (word) {
      case "WITH":
        this.#with();
        return;
      case "FROM":
        if (before === "DISTINCT" || TAKES_FROM.has(here.inFunction ?? "")) return;
        this.#list("read");
        return;
      case "JOIN":
        this.#list("read");
        return;
      case "STRAIGHT_JOIN":
        if (before !== "SELECT") this.#list("read");
        return;
      case "UPDATE":
        if (noStatement.has(before ?? "")) return;
        this.#skip(modifiers);
        here.changing = { tables: [], targets: [], setting: false };
        this.#list("read");
        return;
      case "OF":
        // `FOR UPDATE OF books`: the tables a lock is taken on, which the statement has named already.
        if (before === "UPDATE" || before === "SHARE") this.#locked();
        return;
      case "SET":
        if (here.changing === undefined) return;
        here.changing.setting = true;
        this.#target(here.changing.targets);
        return;
      case "DELETE":
        if (!noStatement.has(before ?? "")) this.#delete();
        return;
      case "INSERT":
      case "REPLACE":
        this.#insert(first);
        return;
      case "MERGE":
        if (this.#upper(this.#at) === "INTO") this.#merge();
        return;
      case "INTO":
        // `SELECT … INTO late`, which makes the table.
        this.#skip(kinds);
        this.#skip(new Set(["TABLE"]));
        this.#one("write");
        return;
      case "TRUNCATE":
        this.#skip(new Set(["TABLE"]));
        this.#every("write");
        return;
      case "TABLE":
        // `INSERT INTO t TABLE other`, which reads the whole of it.
        this.#one("read");
        return;
      case "CREATE":
      case "ALTER":
      case "DROP":
      case "RENAME":
        this.#skip(kinds);
        if (this.#upper(this.#at) === "TABLE" || first) this.#definition(word, start);
        return;
      case "LIKE":
        // `CREATE TABLE late (LIKE loans)`; anywhere else it compares.
        if (this.#isMark(start - 1, "(") || this.#isMark(start - 1, ",")) this.#one("read");
        return;
      case "INHERITS":
        if (!this.#isMark(this.#at, "(")) return;
        this.#mark("(");
        this.#list("read");
        return;
      case "LOAD":
        if (isStatement) this.#load();
        return;
      case "COPY":
        if (isStatement) this.#copy(start);
        return;
      case "LOCK":
        if (!isStatement) return;
        // A lock changes no row, as FOR UPDATE changes none.
        this.#skip(new Set(["TABLE"]));
        this.#every("read");
        return;
      case "SHOW":
      case "FETCH":
      case "MOVE":
        // The FROM of the last two names a cursor.
        if (isStatement) this.#pass();
        return;
      default:
    }
  }

  /** Whether the word before this place is a column, which begins a fragment as a statement's name begins one. */
  #isColumn(): boolean {
    const next = this.#tokens[this.#at];
    const after = next?.is === "word" ? next.upper : next?.is === "mark" ? next.text : "";
    return this.#dialect.afterColumn.test(after);
  }

  #insert(isStatement: boolean): void {
    this.#skip(this.#dialect.modifiers);
    if (this.#upper(this.#at) === "INTO") this.#at += 1;
    // Both words are functions as well.
    else if (!isStatement) return;
    this.#one("write");
  }

  /** `MERGE INTO books USING loans ON … WHEN …`, whose own UPDATE, DELETE and INSERT name no table. */
  #merge(): void {
    this.#at += 1;
    this.#one("write");
    if (this.#upper(this.#at) !== "USING") return;
    this.#at += 1;
    this.#list("read");
  }

  /** `WITH late AS (…), …`: each name hides a table once it is defined, and within its own definition where it is RECURSIVE. */
  #with(): void {
    const { hidden } = this.#frame;
    const isRecursive = this.#upper(this.#at) === "RECURSIVE";
    let at = isRecursive ? this.#at + 1 : this.#at;
    for (;;) {
      const token = this.#tokens[at];
      if (token?.is !== "word" && token?.is !== "name") return;
      at += 1;
      if (this.#isMark(at, "(")) {
        while (at < this.#tokens.length && !this.#isMark(at, ")")) at += 1;
        at += 1;
      }
      if (this.#upper(at) !== "AS") return;
      at += 1;
      while (["NOT", "MATERIALIZED"].includes(this.#upper(at) ?? "")) at += 1;
      if (!this.#isMark(at, "(")) return;
      const name = keyOf(token, this.#dialect.lexis);
      if (isRecursive) hidden.add(name);
      const depth = this.#frames.length;
      this.#at = at;
      this.#mark("(");
      this.#until(depth);
      hidden.add(name);
      this.#order();
      if (!this.#isMark(this.#at, ",")) return;
      at = this.#at + 1;
    }
  }

  #locked(): void {
    this.#table();
    while (this.#isMark(this.#at, ",")) {
      this.#at += 1;
      this.#table();
    }
  }

  /** `LOAD DATA INFILE '…' INTO TABLE loans`. */
  #load(): void {
    while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "INTO") this.#at += 1;
    this.#skip(new Set(["INTO", "TABLE"]));
    this.#one("write");
  }

  /** Goes past `SEARCH DEPTH FIRST BY id SET late` and `CYCLE id SET late USING path`, whose names are columns. */
  #order(): void {
    for (const [word, last] of [
      ["SEARCH", "SET"],
      ["CYCLE", "USING"],
    ] as const) {
      if (this.#upper(this.#at) !== word) continue;
      while (!this.#isOver(this.#at) && this.#upper(this.#at) !== last) this.#at += 1;
      this.#at += 2;
    }
  }

  /** `COPY loans (id) FROM …` writes the table and `COPY loans TO …` reads it; what is copied of a query stands in parentheses. */
  #copy(start: number): void {
    let at = this.#at;
    while (!this.#isOver(at) && !["FROM", "TO"].includes(this.#upper(at) ?? "")) at += 1;
    if (this.#isOver(at)) {
      this.#giveUp(start);
      return;
    }
    this.#one(this.#upper(at) === "FROM" ? "write" : "read", { hasColumns: true });
    this.#pass();
  }

  #definition(word: string, start: number): void {
    const what = this.#upper(this.#at);
    this.#at += 1;
    if (what === "INDEX") {
      while (!this.#isOver(this.#at) && this.#upper(this.#at) !== "ON") this.#at += 1;
      if (this.#isOver(this.#at)) {
        this.#giveUp(start);
        return;
      }
      this.#at += 1;
      this.#one("write");
      return;
    }
    if (what !== "TABLE") {
      this.#giveUp(start);
      return;
    }
    this.#skip(new Set(["IF", "NOT", "EXISTS"]));
    this.#one("write");
    if (word === "CREATE" && this.#upper(this.#at) === "LIKE") {
      this.#at += 1;
      this.#one("read");
    }
    if (this.#isPhrase(["PARTITION", "OF"])) {
      this.#at += 2;
      this.#one("write");
      this.#pass();
    }
    if (word === "ALTER") this.#alteration();
    if (word !== "DROP" && word !== "RENAME") return;
    const goesOn = (): boolean =>
      this.#isMark(this.#at, ",") || (word === "RENAME" && this.#upper(this.#at) === "TO");
    while (goesOn()) {
      this.#at += 1;
      this.#one("write");
    }
  }

  /** The other tables an ALTER names: the one it swaps a partition with, and the name it gives. */
  #alteration(): void {
    while (!this.#isOver(this.#at)) {
      const [phrase, names] = this.#dialect.alters.find(([each]) => this.#isPhrase(each)) ?? [];
      this.#at += phrase?.length ?? 1;
      // `ADD CHECK (…) NO INHERIT` ends there and names none.
      const isNamed = !this.#isOver(this.#at) && !this.#isMark(this.#at, ",");
      if (names === "table" && isNamed) this.#one("write");
    }
  }

  #isPhrase(words: readonly string[]): boolean {
    return words.every((word, index) => this.#upper(this.#at + index) === word);
  }

  /** Quotes the first words of a statement and passes it by. */
  #giveUp(start: number): void {
    const words: string[] = [];
    for (let at = start; at < this.#tokens.length && words.length < 4; at += 1) {
      const token = this.#tokens[at];
      if (token?.is !== "word") break;
      words.push(token.text);
    }
    const { by } = must(this.#tokens[start]);
    this.unread.push({ text: words.join(" "), by, from: this.#from, isUnknown: true });
    this.#pass();
  }

  /** Goes on to the end of the statement. */
  #pass(): void {
    while (!this.#isOver(this.#at)) this.#at += 1;
  }

  /** `DELETE FROM t`, and `DELETE a, b FROM t AS a JOIN …`, which names what it deletes from first. */
  #delete(): void {
    this.#skip(this.#dialect.modifiers);
    if (this.#upper(this.#at) === "FROM") {
      this.#at += 1;
      const before = this.uses.length;
      this.#list("write");
      while (this.#isMark(this.#at, ALSO)) this.#at += 1;
      if (this.#upper(this.#at) !== "USING") return;
      if (this.#dialect.namesBeforeUsing) {
        // What stands before USING names the tables after it, by name or alias.
        this.#frame.changing = {
          tables: [],
          targets: this.uses.splice(before).map(({ table, by }) => ({
            by,
            ...("name" in table ? { qualifier: table.name } : table),
          })),
          setting: false,
        };
      }
      this.#at += 1;
      this.#list("read");
      return;
    }
    const changing = { tables: [], targets: [], setting: false };
    this.#frame.changing = changing;
    for (;;) {
      this.#target(changing.targets, true);
      while (this.#isMark(this.#at, ".") || this.#isMark(this.#at, "*")) this.#at += 1;
      if (!this.#isMark(this.#at, ",")) return;
      this.#at += 1;
    }
  }

  #skip(words: ReadonlySet<string>): void {
    while (words.has(this.#upper(this.#at) ?? "")) this.#at += 1;
  }

  /** What stands here as the target of a change: `b.title`, `b`, or a value. */
  #target(targets: Target<T>[], whole = false): void {
    const token = this.#tokens[this.#at];
    if (token === undefined) return;
    if (token.is === "hole") {
      this.#at += 1;
      this.#placed.add(token.hole);
      targets.push({ by: token.by, hole: token.hole });
    } else if (token.is === "word" || token.is === "name") {
      this.#at += 1;
      const isOwner = whole || this.#isMark(this.#at, ".");
      targets.push({
        by: token.by,
        ...(isOwner ? { qualifier: token.text } : { bare: token.text }),
      });
    }
  }

  #list(does: "read" | "write"): void {
    const by = this.#by;
    this.#frame.listing = true;
    this.#listed(does, by);
    if (does === "write") this.#rest(does, by);
  }

  /** Each table of a list that no query stands in. */
  #every(does: "read" | "write"): void {
    const by = this.#by;
    this.#one(does, { by });
    this.#rest(does, by);
  }

  #rest(does: "read" | "write", by: T): void {
    while (this.#isMark(this.#at, ",")) {
      this.#at += 1;
      this.#listed(does, by);
    }
  }

  /** One table of a list, or the parentheses that stand for one. */
  #listed(does: "read" | "write", by: T, isOther = false): void {
    while (this.#isMark(this.#at, "(")) {
      const next = this.#tokens[this.#at + 1];
      const isQuery =
        (next?.is === "word" && ["SELECT", "WITH", "VALUES", "TABLE"].includes(next.upper)) ||
        (next?.is === "hole" && this.#isMark(this.#at + 2, ")"));
      if (isQuery) {
        this.#at += 1;
        const other = (): void => {
          this.#alias();
          this.#others(does, by);
        };
        this.#frames.push(frame(this.#upper(this.#at - 2), other));
        return;
      }
      this.#mark("(");
      this.#frame.listing = true;
    }
    this.#one(does, { by, isOther });
  }

  /** Each table that may be written in the place of the one that was just read. */
  #others(does: "read" | "write", by: T): void {
    while (
      this.#isMark(this.#at, ALSO) &&
      !this.#dialect.noAlias.has(this.#upper(this.#at + 1) ?? "")
    ) {
      this.#at += 1;
      if (this.#at < this.#tokens.length) this.#listed(does, by, true);
    }
  }

  /** The table a word that takes one stands before; what stands there instead is quoted as unread. */
  #one(
    does: "read" | "write",
    how: {
      readonly by?: T;
      readonly isOther?: boolean;
      /** Whether parentheses after it hold its columns; after a table that is read they are a function's otherwise. */
      readonly hasColumns?: boolean;
    } = {},
  ): void {
    const { by = this.#by } = how;
    while (this.#isMark(this.#at, ALSO)) this.#at += 1;
    // `LATERAL (…)`, `ROWS FROM (…)` and `JSON_TABLE(…)` make their rows, and name no table.
    if (this.#upper(this.#at) === "LATERAL" || this.#isPhrase(["ROWS", "FROM"])) {
      this.#at += 1;
      return;
    }
    const isEnclosed = this.#only();
    const start = this.#at;
    const { parts, glued } = this.#table();
    if (isEnclosed || (this.#dialect.hasHeirs && this.#isMark(this.#at, "*"))) this.#at += 1;
    const last = parts.at(-1);
    if (glued !== undefined || last === undefined) {
      this.#lost(start, glued, by);
      return;
    }
    const isCalled = this.#isMark(this.#at, "(") && "name" in last;
    if (does === "read" && isCalled && how.hasColumns !== true) return;
    this.#note(does, { parts, last, by, isOther: how.isOther === true });
    this.#others(does, by);
  }

  /** Writes down the table that was just read, with the alias after it. */
  #note(
    does: "read" | "write",
    {
      parts,
      last,
      by,
      isOther,
    }: Omit<Listed<T>, "table" | "alias"> & {
      readonly parts: readonly Named<T>[];
      readonly last: Named<T>;
    },
  ): void {
    const isHidden = this.#isHidden(parts, does);
    const table = qualified(parts, this.#dialect) ?? last;
    const alias = this.#alias();
    const { changing } = this.#frame;
    if (isHidden) {
      // It is the statement's own, and no table.
    } else if (changing === undefined || changing.setting) this.#use({ does, table, by });
    else changing.tables.push({ table, alias, by, isOther });
  }

  /** Goes past the ONLY before a table; whether parentheses stand around the table then. */
  #only(): boolean {
    if (!this.#dialect.hasHeirs || this.#upper(this.#at) !== "ONLY") return false;
    this.#at += 1;
    if (!this.#isMark(this.#at, "(")) return false;
    this.#at += 1;
    return true;
  }

  /** Whether a WITH around this place declares the name, which is then no table's. */
  #isHidden([only, ...more]: readonly Named<T>[], does: "read" | "write"): boolean {
    const isChanged = does === "write" || this.#frame.changing?.setting === false;
    if (isChanged && this.#dialect.changesPastWith) return false;
    if (only === undefined || more.length > 0 || !("name" in only)) return false;
    return this.#frames.some(({ hidden }) => hidden.has(only.key));
  }

  #lost(start: number, glued: string | undefined, by: T): void {
    if (this.#upper(start) === "DUAL") return;
    const word = this.#tokens[start - 1];
    this.unread.push({
      text: glued ?? (word !== undefined && "text" in word ? word.text : ""),
      by,
      from: this.#from,
    });
  }

  /** The parts of the name standing here, and the whole of it where a part is glued to a value. */
  #table(): { readonly parts: readonly Named<T>[]; readonly glued: string | undefined } {
    const parts: Named<T>[] = [];
    let glued: string | undefined;
    for (;;) {
      const token = this.#tokens[this.#at];
      if (token?.is === "hole") {
        this.#placed.add(token.hole);
        parts.push({ hole: token.hole });
      } else if (token?.is === "glued") {
        glued = token.text;
        parts.push({ name: token.text, key: token.text });
      } else if (token?.is === "name" || (token?.is === "word" && token.upper !== "DUAL")) {
        parts.push({ name: token.text, key: keyOf(token, this.#dialect.lexis) });
      } else break;
      this.#at += 1;
      if (!this.#isMark(this.#at, ".")) break;
      this.#at += 1;
    }
    return { parts, glued };
  }

  #alias(): string | undefined {
    if (this.#upper(this.#at) === "AS") this.#at += 1;
    const token = this.#tokens[this.#at];
    if (token?.is === "hole") {
      // `FROM t AS ${alias}`; without the AS it may be the rest of the statement, so it is left alone.
      this.#placed.add(token.hole);
      if (this.#upper(this.#at - 1) === "AS") this.#at += 1;
      return undefined;
    }
    if (token?.is !== "name" && (token?.is !== "word" || this.#dialect.noAlias.has(token.upper)))
      return undefined;
    this.#at += 1;
    return token.text;
  }

  #use(use: Omit<SqlUse<T>, "from">): void {
    this.uses.push({ ...use, from: this.#from });
  }

  #close(): void {
    const { changing } = must(this.#frames.pop());
    if (changing === undefined) return;
    const { tables, targets } = changing;
    // A change of one table writes that table, whatever its SET is built from.
    if (tables.filter(({ isOther }) => !isOther).length === 1) {
      for (const { table, by } of tables) this.#use({ does: "write", table, by });
      return;
    }
    const written = new Set<Listed<T>>();
    for (const target of targets) {
      if ("hole" in target) {
        this.#use({
          does: "write",
          table: { hole: target.hole },
          column: true,
          by: target.by,
        });
        continue;
      }
      const named =
        "qualifier" in target
          ? tables.find(
              ({ table, alias }) =>
                (alias ?? ("name" in table ? table.name : undefined)) === target.qualifier,
            )
          : undefined;
      if (named !== undefined) written.add(named);
      else {
        const text =
          "qualifier" in target
            ? `${target.qualifier} in a change of several tables`
            : `${target.bare} in a change of several tables, without the table it is a column of`;
        this.unread.push({ text, by: target.by, from: this.#from });
      }
    }
    for (const each of tables) {
      this.#use({
        does: written.has(each) ? "write" : "read",
        table: each.table,
        by: each.by,
      });
    }
  }
}

/** A table of one of the server's own schemas, by its whole name. */
function qualified<T>(parts: readonly Named<T>[], { system }: Dialect): Named<T> | undefined {
  const [schema, table] = parts;
  if (schema === undefined || table === undefined) return undefined;
  return "name" in schema && "name" in table && system.has(schema.key)
    ? { name: `${schema.name}.${table.name}`, key: `${schema.key}.${table.key}` }
    : undefined;
}

/** Every table the text names, with what the text does to it. */
export function readSql<T>(pieces: readonly Piece<T>[], dialect: Dialect): SqlReading<T> {
  return new Reader(tokens(pieces, dialect.lexis), dialect).read();
}
