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
  /** What stands between two words, but for a comment. */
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
  /** A statement from its first word on. */
  readonly statement: RegExp;
  /** A part of a statement, by what prose has not. */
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
  "ON USING JOIN INNER LEFT RIGHT FULL CROSS NATURAL TABLESAMPLE TABLE LIKE TO ADD DROP ALTER RENAME";
const KEYWORDS = "FROM UPDATE DELETE INSERT REPLACE TRUNCATE WITH AS AND OR NOT IN IS BY";
const NO_STATEMENT = "FOR KEY ON AFTER BEFORE OF";

/** A statement in one case: prose begins with a capital alone. */
const statement = (begins: string): RegExp =>
  new RegExp(`${begins}|${begins.replaceAll(/[a-z_]{2,}/g, (word) => word.toUpperCase())}`, "y");

const MYSQL_ENDS = "VALUE DUPLICATE PROCEDURE LOCK PARTITION";
const MYSQL_NO_ALIAS =
  "STRAIGHT_JOIN FORCE USE IGNORE MODIFY CHANGE CONVERT COMMENT ENGINE AUTO_INCREMENT";

export const MYSQL: Dialect = {
  lexis: {
    quote: "`",
    text: /['"]/y,
    escapes: /./,
    word: /\d+\.\d*(?:e[+-]?\d+)?|[\p{L}\p{N}_$@]+/iuy,
    value: /^\d/,
    keywords: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS, KEYWORDS),
    // MySQL runs what a comment holds that begins with `!`, so its marks alone are passed by.
    space: /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*!\d*|\*\/)+/y,
    nestsComments: false,
    folds: false,
  },
  statement: statement(
    "(?:select|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table)\\s|(?:insert|replace)\\s+(?:(?:low_priority|delayed|high_priority|ignore)\\s+)*(?:into\\s|[\\w`]+\\s*(?:\\(|(?:values?|select|set|table)\\b))",
  ),
  fragment: /\b(?:from|join|into|update|table)\s+`|\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+[\w`]/,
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
// Prose has its own words between double quotes, so a name in them is SQL's only in the shape of a statement or of a clause.
const PART = '(?:[\\w$]+|"[^"]+")';
const NAME = `${PART}(?:\\s*\\.\\s*${PART})*`;
const QUOTED = `(?:${PART}\\s*\\.\\s*)?"[^"]+"`;
const AS = `\\s+(?:as\\s+)?${PART}`;
const ALIASED = `${NAME}(?:${AS})?`;
const WHERE =
  "where\\s+(?:not\\s|exists\\b|\\(|\\S+\\s*(?:[=<>!~]|(?:not\\s+)?(?:in\\s*\\(|i?like\\s|between\\s)|is\\s+(?:not\\s+)?null\\b))";

export const POSTGRES: Dialect = {
  lexis: {
    quote: '"',
    text: /e?'/iy,
    escapes: /e/i,
    delimiter: /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy,
    word: /\$\d+|\d+\.\d*(?:e[+-]?\d+)?|\d[\p{L}\p{N}_]*|[\p{L}_][\p{L}\p{N}_$]*/iuy,
    value: /^[\d$]/,
    keywords: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS, KEYWORDS),
    space: /(?:\s+|--[^\n]*)+/y,
    nestsComments: true,
    folds: true,
  },
  statement: statement(
    [
      "select\\s+(?:$|(?:distinct|all|case|not)\\b|[^\\w\\s]|[\\w.]+\\s*(?:$|[^\\w\\s]|(?:as|from|into)\\b))",
      `insert\\s+into\\s+(?:$|${NAME}\\s*(?:$|\\(|(?:as|default|overriding|select|table|values|with)\\b))`,
      `update\\s+(?:$|(?:only\\s+)?${ALIASED}\\s+set\\b)`,
      "delete\\s+(?:$|from\\s)",
      `merge\\s+into\\s+(?:$|(?:only\\s+)?${ALIASED}\\s+using\\b)`,
      `with\\s+(?:$|recursive\\s|${NAME}\\s*(?:\\([^()]*\\)\\s*)?as\\s*(?:$|(?:not\\s+)?materialized\\b|\\())`,
      `truncate\\s+(?:$|(?:table|only)\\s|${NAME}\\s*(?:$|[,;]|(?:restart|continue|cascade|restrict)\\b))`,
      "(?:create|alter|drop)\\s+(?:(?:global|local|temporary|temp|unlogged|foreign)\\s+)*table\\s",
      "create\\s+(?:unique\\s+)?index\\s",
      `copy\\s*\\(|copy\\s+${NAME}\\s*(?:\\([^()]*\\)\\s*)?(?:from|to)\\s+(?:'|(?:stdin|stdout|program)\\b)`,
      `lock\\s+table\\s|lock\\s+${NAME}\\s+in\\s+(?:access|row|share|exclusive)\\s`,
    ].join("|"),
  ),
  fragment: new RegExp(
    [
      '\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+[\\w"]',
      `\\bfrom\\s+${QUOTED}(?:${AS})?\\s+(?:${WHERE}|(?:(?:left|right|full|inner|cross|natural)\\s+(?:outer\\s+)?)?join\\s|(?:group|order)\\s+by\\s|limit\\s+[\\d$]|for\\s+(?:update|share)\\b)`,
      `\\bjoin\\s+${QUOTED}(?:${AS})?\\s+(?:on|using)\\b`,
      `\\binto\\s+${QUOTED}\\s*(?:\\([^()]*\\)\\s*)?(?:values\\s*\\(|select\\s|default\\s+values\\b)`,
      `\\bupdate\\s+(?:only\\s+)?${QUOTED}(?:${AS})?\\s+set\\s`,
      `\\(\\s*select\\s[^()]*?\\sfrom\\s+${QUOTED}`,
    ].join("|"),
  ),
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
    [["INHERIT", "NOT"], "none"],
    [["INHERIT"], "table"],
  ],
  namesBeforeUsing: false,
  hasHeirs: true,
  changesPastWith: true,
  system: words("information_schema pg_catalog pg_toast"),
};

export const DIALECTS: readonly Dialect[] = [MYSQL, POSTGRES];
