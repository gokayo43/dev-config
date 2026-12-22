/**
 * The tables a piece of MySQL names, and whether it reads or writes each. The
 * text may be a whole statement or a fragment another one is built from, and
 * may hold holes, the values a template puts in it.
 */

/** Text, or the value a template puts between two texts. */
export type Piece<H> = string | { readonly hole: H };

/** A table as the text names it. */
export type Named<H> = { readonly name: string } | { readonly hole: H };

export interface SqlUse<H> {
  readonly does: "read" | "write";
  /** The table, or where `column` is set, a value that stands for a column of it. */
  readonly table: Named<H>;
  readonly column?: true;
}

export interface SqlReading<H> {
  readonly uses: readonly SqlUse<H>[];
  /** What of the text fits no form this reader knows. */
  readonly unread: readonly string[];
}

type Token<H> =
  | { readonly is: "word"; readonly text: string; readonly upper: string }
  | { readonly is: "name"; readonly text: string }
  | { readonly is: "hole"; readonly hole: H }
  /** A name glued to a hole: `loans_${year}`. */
  | { readonly is: "glued"; readonly text: string }
  | { readonly is: "value" }
  | { readonly is: "mark"; readonly text: string };

const WORD = /[\p{L}\p{N}_$@]+/uy;
const SPACE = /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)+/y;
const QUOTES = new Set(["'", '"', "`"]);

/** One pass over the pieces as one text, in which a hole is one character no SQL holds. */
function tokens<H>(pieces: readonly Piece<H>[]): Token<H>[] {
  const holes: H[] = [];
  let text = "";
  for (const piece of pieces) {
    if (typeof piece === "string") text += piece.replaceAll("\0", "");
    else {
      holes.push(piece.hole);
      text += "\0";
    }
  }
  const found: Token<H>[] = [];
  let hole = 0;
  let at = 0;
  const take = (): Token<H> => {
    const value = holes[hole];
    hole += 1;
    return value === undefined ? { is: "value" } : { is: "hole", hole: value };
  };
  while (at < text.length) {
    SPACE.lastIndex = at;
    const space = SPACE.exec(text);
    if (space !== null) {
      // A hole inside a comment is still one of the pieces.
      hole += space[0].split("\0").length - 1;
      at += space[0].length;
      continue;
    }
    const char = text.charAt(at);
    if (QUOTES.has(char)) {
      const end = closing(text, at, char);
      const inside = text.slice(at + 1, end);
      at = end + 1;
      if (char === "`" && inside === "\0") found.push(take());
      else {
        const plugged = inside.split("\0").length - 1;
        hole += plugged;
        if (char !== "`") found.push({ is: "value" });
        else if (plugged > 0) found.push({ is: "glued", text: inside.replaceAll("\0", "…") });
        else found.push({ is: "name", text: inside.replaceAll("``", "`") });
      }
      continue;
    }
    if (char === "\0") {
      at += 1;
      WORD.lastIndex = at;
      const after = WORD.exec(text)?.[0];
      const token = take();
      if (after === undefined) found.push(token);
      else {
        found.push({ is: "glued", text: `…${after}` });
        at += after.length;
      }
      continue;
    }
    WORD.lastIndex = at;
    const word = WORD.exec(text)?.[0];
    if (word === undefined) {
      found.push({ is: "mark", text: char });
      at += 1;
      continue;
    }
    at += word.length;
    const upper = word.toUpperCase();
    if (text.charAt(at) === "\0" && !KEYWORDS.has(upper) && !/^\d/.test(word)) {
      at += 1;
      hole += 1;
      found.push({ is: "glued", text: `${word}…` });
    } else found.push(/^\d/.test(word) ? { is: "value" } : { is: "word", text: word, upper });
  }
  return found;
}

function closing(text: string, from: number, quote: string): number {
  for (let at = from + 1; at < text.length; at += 1) {
    if (text.charAt(at) === "\\" && quote !== "`") at += 1;
    else if (text.charAt(at) === quote) {
      if (text.charAt(at + 1) !== quote) return at;
      at += 1;
    }
  }
  return text.length;
}

/** The words that end a list of tables. */
const ENDS = new Set(
  "WHERE GROUP ORDER HAVING LIMIT WINDOW UNION EXCEPT INTERSECT SET SELECT VALUES VALUE DUPLICATE RETURNING PROCEDURE INTO FOR LOCK PARTITION".split(
    " ",
  ),
);
/** The words that may follow a table where its alias would stand. */
const NO_ALIAS = new Set([
  ...ENDS,
  ..."ON USING JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL STRAIGHT_JOIN FORCE USE IGNORE LIKE TO ADD DROP MODIFY CHANGE RENAME ALTER CONVERT COMMENT ENGINE AUTO_INCREMENT TABLESAMPLE".split(
    " ",
  ),
]);
const KEYWORDS = new Set([
  ...NO_ALIAS,
  ..."FROM UPDATE DELETE INSERT REPLACE TRUNCATE TABLE CREATE LOAD WITH AS AND OR NOT IN IS BY".split(
    " ",
  ),
]);
/** Functions whose arguments hold the word FROM. */
const TAKES_FROM = new Set(["EXTRACT", "TRIM", "SUBSTRING", "SUBSTR", "MID", "POSITION"]);
/** What stands before UPDATE or DELETE where it begins no statement: FOR UPDATE, ON DUPLICATE KEY UPDATE, ON DELETE CASCADE. */
const NO_STATEMENT = new Set(["FOR", "KEY", "ON", "AFTER", "BEFORE", "OF", "NO"]);
const MODIFIERS = new Set(["LOW_PRIORITY", "HIGH_PRIORITY", "DELAYED", "QUICK", "IGNORE"]);
/** Statements that act on something and are none of the forms this reader knows. */
const UNKNOWN = new Set(
  "CALL GRANT REVOKE LOCK HANDLER IMPORT PREPARE EXECUTE OPTIMIZE REPAIR CHECK CHECKSUM ANALYZE DESCRIBE FLUSH PURGE".split(
    " ",
  ),
);

/** A table in a list, with the alias the rest of the statement knows it by. */
interface Listed<H> {
  readonly table: Named<H>;
  readonly alias: string | undefined;
}

/** What one pair of parentheses, or the text outside them all, is in the middle of. */
interface Frame<H> {
  readonly inFunction: string | undefined;
  /** Whether a comma here begins another table. */
  listing: boolean;
  /** An UPDATE's or a DELETE's tables, held until it is known which of them it writes. */
  changing?: { readonly tables: Listed<H>[]; readonly targets: Target<H>[]; setting: boolean };
}

/** What an assignment or a DELETE's list names: a qualifier, a value that stands for a column or a table, or neither. */
type Target<H> = { readonly qualifier: string } | { readonly hole: H } | { readonly bare: string };

class Reader<H> {
  readonly uses: SqlUse<H>[] = [];
  readonly unread: string[] = [];
  readonly #tokens: readonly Token<H>[];
  readonly #declared: ReadonlySet<string>;
  readonly #frames: Frame<H>[] = [{ inFunction: undefined, listing: false }];
  #at = 0;

  constructor(tokenised: readonly Token<H>[]) {
    this.#tokens = tokenised;
    this.#declared = withNames(tokenised);
  }

  read(): void {
    while (this.#at < this.#tokens.length) {
      const token = this.#tokens[this.#at];
      if (token?.is === "mark") this.#mark(token.text);
      else if (token?.is === "word" && !this.#isMark(this.#at - 1, ".")) this.#word(token.upper);
      else this.#at += 1;
    }
    while (this.#frames.length > 0) this.#close();
  }

  get #frame(): Frame<H> {
    return this.#frames.at(-1) ?? { inFunction: undefined, listing: false };
  }

  #upper(at: number): string | undefined {
    const token = this.#tokens[at];
    return token?.is === "word" ? token.upper : undefined;
  }

  #isMark(at: number, mark: string): boolean {
    const token = this.#tokens[at];
    return token?.is === "mark" && token.text === mark;
  }

  #mark(mark: string): void {
    this.#at += 1;
    if (mark === "(") {
      this.#frames.push({ inFunction: this.#upper(this.#at - 2), listing: false });
    } else if (mark === ")") {
      if (this.#frames.length > 1) this.#close();
    } else if (mark === ";") {
      this.#close();
      this.#frames.push({ inFunction: undefined, listing: false });
    } else if (mark === ",") {
      const { changing, listing } = this.#frame;
      if (changing?.setting === true) this.#target(changing.targets);
      else if (listing) this.#listed("read");
    }
  }

  #word(word: string): void {
    const frame = this.#frame;
    const before = this.#upper(this.#at - 1);
    const first = this.#at === 0 || this.#isMark(this.#at - 1, ";");
    const start = this.#at;
    this.#at += 1;
    if (ENDS.has(word)) frame.listing = false;
    if (this.#isMark(this.#at, "(") && word !== "FROM" && word !== "JOIN") return;
    switch (word) {
      case "FROM":
        if (before === "DISTINCT" || TAKES_FROM.has(frame.inFunction ?? "")) return;
        this.#list("read");
        return;
      case "JOIN":
        this.#list("read");
        return;
      case "STRAIGHT_JOIN":
        if (before !== "SELECT") this.#list("read");
        return;
      case "UPDATE":
        if (NO_STATEMENT.has(before ?? "")) return;
        this.#skip(MODIFIERS);
        frame.changing = { tables: [], targets: [], setting: false };
        this.#list("read");
        return;
      case "SET":
        if (frame.changing === undefined) return;
        frame.changing.setting = true;
        this.#target(frame.changing.targets);
        return;
      case "DELETE":
        if (!NO_STATEMENT.has(before ?? "")) this.#delete();
        return;
      case "INSERT":
      case "REPLACE":
        this.#skip(MODIFIERS);
        if (this.#upper(this.#at) === "INTO") this.#at += 1;
        else if (word === "REPLACE" || !first) return;
        this.#one("write");
        return;
      case "TRUNCATE":
        this.#skip(new Set(["TABLE"]));
        this.#one("write");
        return;
      default:
        if (first) this.#statement(word, start);
    }
  }

  /** The statements only the beginning of a text tells apart from a column of the same name. */
  #statement(word: string, start: number): void {
    if (word === "LOAD") {
      while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "INTO") this.#at += 1;
      this.#skip(new Set(["INTO", "TABLE"]));
      this.#one("write");
    } else if (word === "CREATE" || word === "ALTER" || word === "DROP" || word === "RENAME") {
      this.#definition(word, start);
    } else if (UNKNOWN.has(word) && this.#upper(this.#at) !== "IN") this.#giveUp(start);
  }

  #definition(word: string, start: number): void {
    this.#skip(new Set(["TEMPORARY", "UNIQUE", "FULLTEXT", "SPATIAL", "ONLINE", "OFFLINE"]));
    const what = this.#upper(this.#at);
    this.#at += 1;
    if (what === "INDEX") {
      while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "ON") this.#at += 1;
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
    if (word !== "DROP" && word !== "RENAME") return;
    const goesOn = (): boolean =>
      this.#isMark(this.#at, ",") || (word === "RENAME" && this.#upper(this.#at) === "TO");
    while (goesOn()) {
      this.#at += 1;
      this.#one("write");
    }
  }

  /** Quotes the first words of a statement and passes it by. */
  #giveUp(start: number): void {
    const words: string[] = [];
    for (let at = start; at < this.#tokens.length && words.length < 4; at += 1) {
      const token = this.#tokens[at];
      if (token?.is !== "word") break;
      words.push(token.text);
    }
    this.unread.push(words.join(" "));
    while (this.#at < this.#tokens.length && !this.#isMark(this.#at, ";")) this.#at += 1;
  }

  /** `DELETE FROM t`, and `DELETE a, b FROM t AS a JOIN …`, which names what it deletes from first. */
  #delete(): void {
    this.#skip(MODIFIERS);
    if (this.#upper(this.#at) === "FROM") {
      this.#at += 1;
      const before = this.uses.length;
      this.#list("write");
      if (this.#upper(this.#at) !== "USING") return;
      // What stands before USING names the tables after it, by name or alias.
      this.#frame.changing = {
        tables: [],
        targets: this.uses
          .splice(before)
          .map(({ table }) => ("name" in table ? { qualifier: table.name } : table)),
        setting: false,
      };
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
  #target(targets: Target<H>[], whole = false): void {
    const token = this.#tokens[this.#at];
    if (token?.is === "hole") {
      this.#at += 1;
      targets.push({ hole: token.hole });
    } else if (token?.is === "word" || token?.is === "name") {
      this.#at += 1;
      const qualified = this.#isMark(this.#at, ".");
      targets.push(qualified || whole ? { qualifier: token.text } : { bare: token.text });
    }
  }

  #list(does: "read" | "write"): void {
    this.#frame.listing = true;
    this.#listed(does);
    if (does === "read") return;
    while (this.#isMark(this.#at, ",")) {
      this.#at += 1;
      this.#listed(does);
    }
  }

  /** One table of a list, or the parentheses that stand for one. */
  #listed(does: "read" | "write"): void {
    while (this.#isMark(this.#at, "(")) {
      const next = this.#tokens[this.#at + 1];
      const holdsTables =
        next?.is === "name" ||
        (next?.is === "word" &&
          next.upper !== "SELECT" &&
          next.upper !== "WITH" &&
          next.upper !== "VALUES");
      this.#mark("(");
      if (!holdsTables) return;
      this.#frame.listing = true;
    }
    this.#one(does);
  }

  #one(does: "read" | "write"): void {
    if (this.#upper(this.#at) === "LATERAL") {
      this.#at += 1;
      return;
    }
    const table = this.#table();
    if (table === undefined) return;
    if ("name" in table && this.#declared.has(table.name.toLowerCase())) return;
    const alias = this.#alias();
    const { changing } = this.#frame;
    if (changing === undefined || changing.setting) this.uses.push({ does, table });
    else changing.tables.push({ table, alias });
  }

  /** The name standing here, its last part where it is qualified. */
  #table(): Named<H> | undefined {
    const parts: Named<H>[] = [];
    let glued: string | undefined;
    for (;;) {
      const token = this.#tokens[this.#at];
      if (token?.is === "hole") parts.push({ hole: token.hole });
      else if (token?.is === "glued") {
        glued = token.text;
        parts.push({ name: token.text });
      } else if (token?.is === "name" || (token?.is === "word" && token.upper !== "DUAL")) {
        parts.push({ name: token.text });
      } else return undefined;
      this.#at += 1;
      if (!this.#isMark(this.#at, ".")) break;
      this.#at += 1;
    }
    // `JSON_TABLE(…)` makes its rows, and names no table.
    if (this.#isMark(this.#at, "(") && this.#tokens[this.#at - 1]?.is === "word") {
      if (!this.#isInsert()) return undefined;
    }
    if (glued !== undefined) {
      this.unread.push(glued);
      return undefined;
    }
    return unqualified(parts);
  }

  /** Whether the parentheses after the table that was just read hold an INSERT's or a CREATE's columns. */
  #isInsert(): boolean {
    for (let at = this.#at - 2; at >= 0; at -= 1) {
      const word = this.#upper(at);
      if (
        word === "INTO" ||
        word === "TABLE" ||
        word === "INSERT" ||
        word === "ON" ||
        word === "EXISTS"
      )
        return true;
      if (word === "FROM" || word === "JOIN" || !this.#isMark(at, ".")) return false;
    }
    return false;
  }

  #alias(): string | undefined {
    if (this.#upper(this.#at) === "AS") this.#at += 1;
    const token = this.#tokens[this.#at];
    if (token?.is === "hole") {
      // `FROM t AS ${alias}`; without the AS it may be the rest of the statement, so it is left alone.
      if (this.#upper(this.#at - 1) === "AS") this.#at += 1;
      return undefined;
    }
    if (token?.is !== "name" && (token?.is !== "word" || NO_ALIAS.has(token.upper)))
      return undefined;
    this.#at += 1;
    return token.text;
  }

  #close(): void {
    const { changing } = this.#frames.pop() ?? {};
    if (changing === undefined) return;
    const { tables, targets } = changing;
    const [only] = tables;
    // A change of one table writes that table, whatever its SET is built from.
    if (tables.length === 1 && only !== undefined) {
      this.uses.push({ does: "write", table: only.table });
      return;
    }
    const written = new Set<Listed<H>>();
    for (const target of targets) {
      if ("hole" in target) {
        this.uses.push({ does: "write", table: target, column: true });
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
        this.unread.push(
          "qualifier" in target
            ? `${target.qualifier} in a change of several tables`
            : `${target.bare} in a change of several tables, without the table it is a column of`,
        );
      }
    }
    for (const each of tables) {
      this.uses.push({ does: written.has(each) ? "write" : "read", table: each.table });
    }
  }
}

/** Schemas of the server's own, whose names are no table of the program. */
const SYSTEM = new Set(["information_schema", "performance_schema", "mysql", "sys"]);

/** The table a qualified name ends in, with its schema where that is one of the server's own. */
function unqualified<H>(parts: readonly Named<H>[]): Named<H> | undefined {
  const [schema] = parts;
  const last = parts.at(-1);
  if (parts.length < 2 || schema === undefined || last === undefined) return last;
  return "name" in schema && "name" in last && SYSTEM.has(schema.name.toLowerCase())
    ? { name: `${schema.name}.${last.name}` }
    : last;
}

/** The names the text's WITH clauses declare. */
function withNames<H>(tokenised: readonly Token<H>[]): Set<string> {
  const names = new Set<string>();
  const word = (at: number): string | undefined => {
    const token = tokenised[at];
    return token?.is === "word" ? token.upper : undefined;
  };
  const mark = (at: number, text: string): boolean => {
    const token = tokenised[at];
    return token?.is === "mark" && token.text === text;
  };
  const past = (from: number): number => {
    let depth = 0;
    for (let at = from; at < tokenised.length; at += 1) {
      if (mark(at, "(")) depth += 1;
      else if (mark(at, ")")) {
        depth -= 1;
        if (depth === 0) return at + 1;
      }
    }
    return tokenised.length;
  };
  for (const start of tokenised.keys()) {
    if (word(start) !== "WITH") continue;
    let at = word(start + 1) === "RECURSIVE" ? start + 2 : start + 1;
    for (;;) {
      const token = tokenised[at];
      if (token?.is !== "word" && token?.is !== "name") break;
      at = mark(at + 1, "(") ? past(at + 1) : at + 1;
      if (word(at) !== "AS" || !mark(at + 1, "(")) break;
      names.add(token.text.toLowerCase());
      at = past(at + 1);
      if (!mark(at, ",")) break;
      at += 1;
    }
  }
  return names;
}

/** Every table the text names, with what the text does to it. */
export function readSql<H>(pieces: readonly Piece<H>[]): SqlReading<H> {
  const reader = new Reader(tokens(pieces));
  reader.read();
  return { uses: reader.uses, unread: reader.unread };
}
