/**
 * The tables a piece of SQL names, and whether it reads or writes each. The
 * text may be a whole statement or a fragment another one is built from, and
 * may hold holes, the values a template puts in it. What MySQL and Postgres
 * write differently is asked of the dialect.
 */

import { must } from "../narrowing.ts";
import type { Dialect, Form } from "./dialects.ts";

/** Text, or the value a template puts between two texts, with where it is written. */
export type Piece<T> = { readonly by: T } & ({ readonly text: string } | { readonly hole: T });

/** Stands between two texts of which the program writes one, where the second begins a statement. */
export const OTHERWISE = "\u0001";
/** Stands between two of the same where the second begins none, and may be another table in the place of the first. */
export const ALSO = "\u0002";

/** A table as the text names it. */
type Named<T> = { readonly name: string } | { readonly hole: T };

export interface SqlUse<T> {
  readonly does: "read" | "write";
  /** The table, or where `column` is set, a value that stands for a column of it. */
  readonly table: Named<T>;
  readonly column?: true;
  /** Where the word is written that says so. */
  readonly by: T;
}

export interface SqlReading<T> {
  readonly uses: readonly SqlUse<T>[];
  /** What of the text fits no form this reader knows. */
  readonly unread: readonly { readonly text: string; readonly by: T }[];
  /** The values that stand where no table does, and are no owner of a column either; `begins` where a statement would begin there, the one the whole text begins with or one within it. */
  readonly loose: readonly {
    readonly hole: T;
    readonly by: T;
    readonly begins: "text" | "part" | undefined;
  }[];
}

/** Whether a text begins with a statement. */
export const beginsStatement = (text: string, { statement }: Dialect): boolean =>
  statement.test(text);

/** Whether a text is a statement or a part of one. */
export const readsAsSql = (text: string, { statement, fragment }: Dialect): boolean =>
  statement.test(text) || fragment.test(text);

type Spelt<T> =
  | { readonly is: "word"; readonly text: string; readonly upper: string }
  | { readonly is: "name"; readonly text: string }
  | { readonly is: "hole"; readonly hole: T }
  /** A name glued to a hole: `loans_${year}`. */
  | { readonly is: "glued"; readonly text: string }
  | { readonly is: "value" }
  | { readonly is: "mark"; readonly text: string };
type Token<T> = Spelt<T> & { readonly by: T };

function foundAt(pattern: RegExp, text: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

function afterSpace(text: string, from: number, { space, nestsComments }: Dialect): number {
  let at = from;
  for (;;) {
    const start = at;
    at += foundAt(space, text, at)?.length ?? 0;
    if (nestsComments && text.startsWith("/*", at)) at = afterComment(text, at);
    if (at === start) return at;
  }
}

/** Where a comment ends that may hold others. */
function afterComment(text: string, from: number): number {
  let depth = 0;
  for (const { 0: mark, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
    depth += mark === "/*" ? 1 : -1;
    if (depth === 0) return from + index + mark.length;
  }
  return text.length;
}

/** Where a value that stands in quotes, or between delimiters, ends; none where none begins here. */
function afterText(text: string, at: number, dialect: Dialect): number | undefined {
  const opening = foundAt(dialect.text, text, at);
  if (opening !== undefined) {
    const last = at + opening.length - 1;
    return closing(text, last, dialect.escapes.test(opening)) + 1;
  }
  const delimiter = dialect.delimiter && foundAt(dialect.delimiter, text, at);
  if (delimiter === undefined) return undefined;
  const end = text.indexOf(delimiter, at + delimiter.length);
  return end === -1 ? text.length : end + delimiter.length;
}

const holesIn = (text: string): number => text.split("\0").length - 1;

/** One pass over the pieces as one text, in which a hole is one character no SQL holds. */
function tokens<T>(pieces: readonly Piece<T>[], dialect: Dialect): Token<T>[] {
  const holes: T[] = [];
  const ends: { readonly end: number; readonly by: T }[] = [];
  let text = "";
  for (const piece of pieces) {
    if ("text" in piece) text += piece.text.replaceAll("\0", "");
    else {
      holes.push(piece.hole);
      text += "\0";
    }
    ends.push({ end: text.length, by: piece.by });
  }
  const tokenised: Token<T>[] = [];
  let hole = 0;
  let at = 0;
  let piece = 0;
  let start = 0;
  const found = {
    push: (token: Spelt<T>): void => {
      while (must(ends[piece]).end <= start) piece += 1;
      tokenised.push({ ...token, by: must(ends[piece]).by });
    },
  };
  const take = (): Spelt<T> => {
    hole += 1;
    return { is: "hole", hole: must(holes[hole - 1]) };
  };
  while (at < text.length) {
    const next = afterSpace(text, at, dialect);
    if (next > at) {
      // A hole inside a comment is still one of the pieces.
      hole += holesIn(text.slice(at, next));
      at = next;
      continue;
    }
    start = at;
    const end = afterText(text, at, dialect);
    if (end !== undefined) {
      hole += holesIn(text.slice(at, end));
      at = end;
      found.push({ is: "value" });
      continue;
    }
    const char = text.charAt(at);
    if (char === dialect.quote) {
      const last = closing(text, at, false);
      const inside = text.slice(at + 1, last);
      at = last + 1;
      if (inside === "\0") found.push(take());
      else {
        hole += holesIn(inside);
        for (const each of quoted<T>(inside, char)) found.push(each);
      }
      continue;
    }
    if (char === "\0") {
      at += 1;
      const after = foundAt(dialect.word, text, at);
      const token = take();
      if (after === undefined) found.push(token);
      else {
        found.push({ is: "glued", text: `…${after}` });
        at += after.length;
      }
      continue;
    }
    const word = foundAt(dialect.word, text, at);
    if (word === undefined) {
      found.push({ is: "mark", text: char });
      at += 1;
      continue;
    }
    at += word.length;
    const upper = word.toUpperCase();
    const isValue = dialect.value.test(word);
    if (text.charAt(at) === "\0" && !dialect.keywords.has(upper) && !isValue) {
      at += 1;
      hole += 1;
      found.push({ is: "glued", text: `${word}…` });
    } else found.push(isValue ? { is: "value" } : { is: "word", text: word, upper });
  }
  return tokenised;
}

/** A name in quotes, for each way it may be written. */
function quoted<T>(inside: string, quote: string): Spelt<T>[] {
  return inside
    .split(`\n${ALSO}`)
    .flatMap((name, index): Spelt<T>[] => [
      ...(index > 0 ? [{ is: "mark", text: ALSO } as const] : []),
      name.includes("\0")
        ? { is: "glued", text: name.replaceAll("\0", "…") }
        : { is: "name", text: name.replaceAll(quote + quote, quote) },
    ]);
}

function closing(text: string, from: number, hasEscapes: boolean): number {
  const quote = text.charAt(from);
  for (let at = from + 1; at < text.length; at += 1) {
    if (hasEscapes && text.charAt(at) === "\\") at += 1;
    else if (text.charAt(at) === quote) {
      if (text.charAt(at + 1) !== quote) return at;
      at += 1;
    }
  }
  return text.length;
}

/** Functions whose arguments hold the word FROM. */
const TAKES_FROM = new Set([
  "EXTRACT",
  "TRIM",
  "SUBSTRING",
  "SUBSTR",
  "MID",
  "POSITION",
  "OVERLAY",
]);
/** The words a whole statement follows. */
const BEFORE_STATEMENT = new Set(["UNION", "EXCEPT", "INTERSECT", "ALL", "EXPLAIN"]);

/** A table in a list, with the alias the rest of the statement knows it by. */
interface Listed<T> {
  readonly table: Named<T>;
  readonly alias: string | undefined;
  readonly by: T;
  /** Whether it is written in the place of the one before it. */
  readonly isOther: boolean;
}

/** What one pair of parentheses, or the text outside them all, is in the middle of. */
interface Frame<T> {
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
  readonly unread: { readonly text: string; readonly by: T }[] = [];
  readonly #tokens: readonly Token<T>[];
  readonly #dialect: Dialect;
  readonly #frames: Frame<T>[] = [frame()];
  /** The holes a table, a target or an alias was read from. */
  readonly #placed = new Set<T>();
  #at = 0;

  constructor(tokenised: readonly Token<T>[], dialect: Dialect) {
    this.#tokens = tokenised;
    this.#dialect = dialect;
  }

  read(): SqlReading<T> {
    this.#until(0);
    while (this.#frames.length > 0) this.#close();
    const loose = this.#tokens.flatMap((token, at) =>
      token.is === "hole" && !this.#placed.has(token.hole) && !this.#isPart(at)
        ? [{ hole: token.hole, by: token.by, begins: this.#begins(at) }]
        : [],
    );
    return { uses: this.uses, unread: this.unread, loose };
  }

  /** Whether a value stands where a table only owns a column, `${books}.id`, or lends its row's type, `null::${books}`. */
  #isPart(at: number): boolean {
    return this.#isMark(at + 1, ".") || (this.#isMark(at - 1, ":") && this.#isMark(at - 2, ":"));
  }

  /** Whether a statement begins at a place: the text's first, or one after another or in parentheses. */
  #begins(at: number): "text" | "part" | undefined {
    if (at === 0) return "text";
    if (this.#isEnd(at - 1) || BEFORE_STATEMENT.has(this.#upper(at - 1) ?? "")) return "part";
    if (!this.#isMark(at - 1, "(")) return undefined;
    return this.#dialect.holdsStatement.has(this.#upper(at - 2) ?? "")
      ? "part"
      : this.#begins(at - 1);
  }

  /** Reads on until no more than `depth` pairs of parentheses are open. */
  #until(depth: number): void {
    while (this.#at < this.#tokens.length && this.#frames.length > depth) {
      const token = must(this.#tokens[this.#at]);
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
    } else if (mark === ")") {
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

  #word(word: string): void {
    const here = this.#frame;
    const { ends, opens, forms, noStatement, modifiers, kinds } = this.#dialect;
    const before = this.#upper(this.#at - 1);
    const first = this.#isFirst(this.#at);
    const start = this.#at;
    this.#at += 1;
    if (ends.has(word)) here.listing = false;
    if (this.#isMark(this.#at, "(") && !opens.has(word)) return;
    const form = forms.get(word);
    if (form !== undefined) {
      this.#own(form, start);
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
      case "UPDATE":
        if (noStatement.has(before ?? "")) return;
        this.#skip(modifiers);
        here.changing = { tables: [], targets: [], setting: false };
        this.#list("read");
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
        this.#insert(first);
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
      default:
        if (first) this.#statement(word, start);
    }
  }

  /** A word that only one of the dialects has. */
  #own(form: Form, start: number): void {
    switch (form) {
      case "join":
        if (this.#upper(start - 1) !== "SELECT") this.#list("read");
        return;
      case "insert":
        this.#insert(this.#isFirst(start));
        return;
      case "merge":
        if (this.#upper(this.#at) === "INTO") this.#merge();
        return;
      case "into":
        // `SELECT … INTO late`, which makes the table.
        this.#skip(this.#dialect.kinds);
        this.#skip(new Set(["TABLE"]));
        this.#one("write");
        return;
      case "like":
        // `CREATE TABLE late (LIKE loans)`; anywhere else it compares.
        if (this.#isMark(start - 1, "(") || this.#isMark(start - 1, ",")) this.#one("read");
        return;
      case "inherits":
        if (!this.#isMark(this.#at, "(")) return;
        this.#mark("(");
        this.#list("read");
    }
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
      const name = named(this.#nameOf(token), this.#dialect);
      if (isRecursive) hidden.add(name);
      const depth = this.#frames.length;
      this.#at = at;
      this.#mark("(");
      this.#until(depth);
      hidden.add(name);
      if (!this.#isMark(this.#at, ",")) return;
      at = this.#at + 1;
    }
  }

  /** The statements only the beginning of a text tells apart from a column of the same name. */
  #statement(word: string, start: number): void {
    const does = this.#dialect.first.get(word);
    const next = this.#tokens[this.#at];
    const after = next?.is === "word" ? next.upper : next?.is === "mark" ? next.text : "";
    if (does === undefined || this.#dialect.afterColumn.test(after)) return;
    switch (does) {
      case "load":
        while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "INTO") this.#at += 1;
        this.#skip(new Set(["INTO", "TABLE"]));
        this.#one("write");
        return;
      case "copy":
        this.#copy(start);
        return;
      case "lock":
        // A lock changes no row, as FOR UPDATE changes none.
        this.#skip(new Set(["TABLE"]));
        this.#every("read");
        return;
      case "passed":
        this.#pass();
        return;
      case "unknown":
        this.#giveUp(start);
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
    this.#one(this.#upper(at) === "FROM" ? "write" : "read");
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
      if (names === "table") this.#one("write");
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
    this.unread.push({ text: words.join(" "), by: must(this.#tokens[start]).by });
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
    this.#one(does, by);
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
    this.#one(does, by, isOther);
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
  #one(does: "read" | "write", by = this.#by, isOther = false): void {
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
    if (does === "read" && this.#isMade(start)) return;
    const isHidden = this.#isHidden(parts, does);
    const table = qualified(parts, this.#dialect) ?? last;
    const alias = this.#alias();
    const { changing } = this.#frame;
    if (isHidden) {
      // It is the statement's own, and no table.
    } else if (changing === undefined || changing.setting) this.uses.push({ does, table, by });
    else changing.tables.push({ table, alias, by, isOther });
    this.#others(does, by);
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
    const name = named(only.name, this.#dialect);
    return this.#frames.some(({ hidden }) => hidden.has(name));
  }

  #lost(start: number, glued: string | undefined, by: T): void {
    if (this.#upper(start) === "DUAL") return;
    const word = this.#tokens[start - 1];
    this.unread.push({
      text: glued ?? (word !== undefined && "text" in word ? word.text : ""),
      by,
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
        parts.push({ name: token.text });
      } else if (token?.is === "name" || (token?.is === "word" && token.upper !== "DUAL")) {
        parts.push({ name: this.#nameOf(token) });
      } else break;
      this.#at += 1;
      if (!this.#isMark(this.#at, ".")) break;
      this.#at += 1;
    }
    return { parts, glued };
  }

  /** What the database knows a name by that is written so. */
  #nameOf({ is, text }: { readonly is: "word" | "name"; readonly text: string }): string {
    return is === "word" && this.#dialect.folds ? text.toLowerCase() : text;
  }

  /** Whether the name that was just read from `start` on is a function's, which makes the rows; a COPY's table has its columns there. */
  #isMade(start: number): boolean {
    if (!this.#isMark(this.#at, "(") || this.#tokens[this.#at - 1]?.is !== "word") return false;
    let at = start - 1;
    while (this.#isMark(at, ALSO) || this.#isMark(at, ".")) at -= 2;
    return this.#upper(at) !== "COPY";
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

  #close(): void {
    const { changing } = must(this.#frames.pop());
    if (changing === undefined) return;
    const { tables, targets } = changing;
    // A change of one table writes that table, whatever its SET is built from.
    if (tables.filter(({ isOther }) => !isOther).length === 1) {
      for (const { table, by } of tables) this.uses.push({ does: "write", table, by });
      return;
    }
    const written = new Set<Listed<T>>();
    for (const target of targets) {
      if ("hole" in target) {
        this.uses.push({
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
        this.unread.push({ text, by: target.by });
      }
    }
    for (const each of tables) {
      this.uses.push({
        does: written.has(each) ? "write" : "read",
        table: each.table,
        by: each.by,
      });
    }
  }
}

/** A name as it is compared with another. */
export const named = (name: string, { folds }: Dialect): string =>
  folds ? name : name.toLowerCase();

/** A table of one of the server's own schemas, by its whole name. */
function qualified<T>(parts: readonly Named<T>[], { system }: Dialect): Named<T> | undefined {
  const [schema, table] = parts;
  if (schema === undefined || table === undefined) return undefined;
  return "name" in schema && "name" in table && system.has(schema.name.toLowerCase())
    ? { name: `${schema.name}.${table.name}` }
    : undefined;
}

/** Every table the text names, with what the text does to it. */
export function readSql<T>(pieces: readonly Piece<T>[], dialect: Dialect): SqlReading<T> {
  return new Reader(tokens(pieces, dialect), dialect).read();
}
