/** What MySQL and Postgres write differently, each side by side in the one table of its dialect. */

type Words = ReadonlySet<string>;

/** How a dialect writes a word, a name, a value and a comment. */
export interface Lexis {
  /** What a name in quotes stands in. */
  readonly quote: "`" | '"';
  /** What a text in quotes begins with, and whether a backslash in it takes the character after it along. */
  readonly text: RegExp;
  readonly escapes: RegExp;
  /** What stands on both sides of a text that has no quotes. */
  readonly delimiter?: RegExp;
  readonly word: RegExp;
  /** A word that is a value. */
  readonly value: RegExp;
  /** The words a value that follows them at once is no part of the name of. */
  readonly keywords: Words;
  /** What stands between two words, but for a comment that may hold others. */
  readonly space: RegExp;
  readonly nestsComments: boolean;
  /** Whether a name without quotes is written small and one in quotes as it stands; where not, no name has a case. */
  readonly folds: boolean;
}

/**
 * The reader knows every word of either dialect. What stands here is what one
 * of them writes otherwise, or writes for something else.
 */
export interface Dialect {
  readonly lexis: Lexis;
  /** A statement from its first words. */
  readonly statement: RegExp;
  /** A part of a statement, by a keyword in capitals or a name in quotes, which prose has not. */
  readonly fragment: RegExp;

  /** The words the reader knows and this dialect has not: here they are names. */
  readonly lacks: Words;
  /** The statements it has that the reader cannot follow, each by its first word. */
  readonly unknown: Words;
  /** What follows the first word of a statement where that word is a column. */
  readonly afterColumn: RegExp;
  /** The words that end a list of tables. */
  readonly ends: Words;
  /** The words that may follow a table where its alias would stand. */
  readonly noAlias: Words;
  /** What stands before UPDATE or DELETE where it begins no statement: FOR UPDATE, ON CONFLICT DO UPDATE, ON DELETE CASCADE, ON COMMIT DELETE ROWS. */
  readonly noStatement: Words;
  /** What may stand between CREATE, ALTER or DROP and what it makes. */
  readonly kinds: Words;
  /** What may stand between a change and the table it changes. */
  readonly modifiers: Words;
  /** What follows ALTER TABLE before the name of another table, or of none. */
  readonly alters: readonly (readonly [words: readonly string[], names: "table" | "none"])[];
  /** Whether what stands before the USING of a DELETE only names a table after it. */
  readonly namesBeforeUsing: boolean;
  /** Whether a table has heirs, which ONLY before it leaves out and `*` after it takes in. */
  readonly hasHeirs: boolean;
  /** Whether a change of a name that a WITH declares changes the table of that name. */
  readonly changesPastWith: boolean;
  /** Schemas of the server's own, whose names are no table of the program. */
  readonly system: Words;
}

/** Words that both have, then those of one. */
const words = (...lists: readonly string[]): Words =>
  new Set(lists.flatMap((list) => list.split(" ")));
const ENDS =
  "WHERE GROUP ORDER HAVING LIMIT WINDOW UNION EXCEPT INTERSECT SET SELECT VALUES RETURNING INTO FOR";
const NO_ALIAS =
  "ON USING JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL TABLESAMPLE TABLE LIKE TO ADD DROP ALTER RENAME";
const KEYWORDS =
  "FROM UPDATE DELETE INSERT REPLACE TRUNCATE CREATE LOAD WITH AS AND OR NOT IN IS BY";
const NO_STATEMENT = "FOR KEY ON AFTER BEFORE OF NO";

/** A statement in one case: prose begins with a capital alone. */
const statement = (begins: string): RegExp =>
  new RegExp(
    `^(?:[\\s(]|--[^\\n]*\\n|/\\*(?!!)[^]*?\\*/|/\\*!\\d*)*(?:${begins}|${begins.replaceAll(/[a-z_]{2,}/g, (word) => word.toUpperCase())})`,
  );
const fragment = (quote: Lexis["quote"]): RegExp =>
  new RegExp(
    `\\b(?:from|join|into|update|table)\\s+${quote}|\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+[\\w${quote}]`,
  );
const MYSQL_ENDS = "VALUE DUPLICATE PROCEDURE LOCK PARTITION";
const MYSQL_NO_ALIAS =
  "STRAIGHT_JOIN FORCE USE IGNORE MODIFY CHANGE CONVERT COMMENT ENGINE AUTO_INCREMENT";

export const MYSQL: Dialect = {
  lexis: {
    quote: "`",
    text: /['"]/y,
    escapes: /./,
    word: /[\p{L}\p{N}_$@]+/uy,
    value: /^\d/,
    keywords: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS, KEYWORDS),
    // MySQL runs what a comment holds that begins with `!`, so its marks alone are passed by.
    space: /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*!\d*|\*\/|\/\*[\s\S]*?\*\/)+/y,
    nestsComments: false,
    folds: false,
  },
  statement: statement(
    "(?:select|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table)\\s|(?:insert|replace)\\s+(?:(?:low_priority|delayed|high_priority|ignore)\\s+)*(?:into\\s|[\\w`]+\\s*(?:\\(|(?:values?|select|set|table)\\b))",
  ),
  fragment: fragment("`"),
  lacks: words("MERGE INTO INHERITS COPY"),
  unknown: words(
    "CALL GRANT REVOKE LOCK HANDLER IMPORT PREPARE EXECUTE OPTIMIZE REPAIR CHECK CHECKSUM ANALYZE DESCRIBE FLUSH PURGE",
  ),
  afterColumn: /^IN$/,
  ends: words(ENDS, MYSQL_ENDS),
  noAlias: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS),
  noStatement: words(NO_STATEMENT),
  kinds: words("TEMPORARY UNIQUE FULLTEXT SPATIAL ONLINE OFFLINE"),
  modifiers: words("LOW_PRIORITY HIGH_PRIORITY DELAYED QUICK IGNORE"),
  alters: [
    [["WITH", "TABLE"], "table"],
    [["RENAME", "COLUMN"], "none"],
    [["RENAME", "INDEX"], "none"],
    [["RENAME", "KEY"], "none"],
    [["RENAME", "TO"], "table"],
    [["RENAME", "AS"], "table"],
    [["RENAME"], "table"],
  ],
  namesBeforeUsing: true,
  hasHeirs: false,
  changesPastWith: false,
  system: words("information_schema performance_schema mysql sys"),
};

const POSTGRES_NO_ALIAS = "FROM ATTACH DETACH INHERIT PARTITION";

export const POSTGRES: Dialect = {
  lexis: {
    quote: '"',
    text: /e?'/iy,
    escapes: /e/i,
    delimiter: /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy,
    word: /\$\d+|\d[\p{L}\p{N}_]*|[\p{L}_][\p{L}\p{N}_$]*/uy,
    value: /^[\d$]/,
    keywords: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS, KEYWORDS),
    space: /(?:\s+|--[^\n]*)+/y,
    nestsComments: true,
    folds: true,
  },
  statement: statement(
    '(?:select|update|delete|truncate|with|insert\\s+into|merge\\s+into|lock\\s+table|(?:create|alter|drop)\\s+(?:(?:global|local|temporary|temp|unlogged|foreign)\\s+)*table|create\\s+(?:unique\\s+)?index)\\s|copy\\s*\\(|copy\\s+[\\w".]+\\s*(?:\\([^)]*\\)\\s*)?(?:from|to)\\s+(?:\'|(?:stdin|stdout|program)\\b)|lock\\s+[\\w".]+\\s+in\\s+(?:access|row|share|exclusive)\\s',
  ),
  fragment: fragment('"'),
  lacks: words("STRAIGHT_JOIN REPLACE LOAD"),
  unknown: words(
    "CALL GRANT REVOKE DO EXECUTE ANALYZE VACUUM CLUSTER REINDEX REFRESH COMMENT SECURITY IMPORT REASSIGN REPACK",
  ),
  afterColumn: /^(?:IS|IN|NOT|LIKE|ILIKE|SIMILAR|BETWEEN|AND|OR|ASC|DESC|AS|[^\w(;])$/,
  ends: words(ENDS),
  noAlias: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS),
  noStatement: words(NO_STATEMENT, "DO THEN OR SHARE COMMIT"),
  kinds: words("GLOBAL LOCAL TEMPORARY TEMP UNLOGGED FOREIGN UNIQUE"),
  modifiers: new Set(),
  alters: [
    [["RENAME", "TO"], "table"],
    [["ATTACH", "PARTITION"], "table"],
    [["DETACH", "PARTITION"], "table"],
    [["INHERIT"], "table"],
  ],
  namesBeforeUsing: false,
  hasHeirs: true,
  changesPastWith: true,
  system: words("information_schema pg_catalog pg_toast"),
};

export const DIALECTS: readonly Dialect[] = [MYSQL, POSTGRES];
