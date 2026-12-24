/** What MySQL and Postgres write differently, each side by side in the one table of its dialect, and which of them a file writes. */
import type { ModuleFacts } from "./facts.ts";
import type { Graph } from "./imports.ts";
import { grouped, reaching } from "./walks.ts";

/** What a word that only one of them has does where it stands. */
export type Form = "join" | "insert" | "merge" | "into" | "like" | "inherits";
/** What a statement does that begins with such a word. */
type First = "load" | "copy" | "lock" | "passed" | "unknown";

type Words = ReadonlySet<string>;

export interface Dialect {
  /** What a call that declares a table is named, `….` before a member of a maker. */
  readonly tables: readonly string[];
  /** Makers of tables whose names the readers do not follow. */
  readonly makers: readonly string[];
  /** The packages that write this dialect and no other. */
  readonly packages: RegExp;
  /** The types of a client that offers the tables. */
  readonly client: string;
  /** What runs SQL and offers no table, by its name and by its type. */
  readonly runner: string;
  readonly runnerType: string;

  /** A statement from its first words. */
  readonly statement: RegExp;
  /** A part of a statement, by a keyword in capitals or a name in quotes, which prose has not. */
  readonly fragment: RegExp;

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
  /** What stands between two words, but for a comment that may hold others. */
  readonly space: RegExp;
  readonly nestsComments: boolean;
  /** Whether a name without quotes is written small and one in quotes as it stands; where not, no name has a case. */
  readonly folds: boolean;

  /** The words that end a list of tables. */
  readonly ends: Words;
  /** The words that may follow a table where its alias would stand. */
  readonly noAlias: Words;
  /** The words a value that follows them at once is no part of the name of. */
  readonly keywords: Words;
  /** The words a whole statement follows in parentheses. */
  readonly holdsStatement: Words;
  /** What stands before UPDATE or DELETE where it begins no statement: FOR UPDATE, ON CONFLICT DO UPDATE, ON DELETE CASCADE, ON COMMIT DELETE ROWS. */
  readonly noStatement: Words;
  /** What may stand between CREATE, ALTER or DROP and what it makes. */
  readonly kinds: Words;
  /** What may stand between a change and the table it changes. */
  readonly modifiers: Words;
  /** The words that take what stands before their parentheses, where any other word before some is a function. */
  readonly opens: Words;
  readonly forms: ReadonlyMap<string, Form>;
  readonly first: ReadonlyMap<string, First>;
  /** What follows a word of `first` where that is a column. */
  readonly afterColumn: RegExp;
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
const HOLDS_STATEMENT = "AS FROM JOIN EXISTS UNION EXCEPT INTERSECT ALL EXPLAIN";
const NO_STATEMENT = "FOR KEY ON AFTER BEFORE OF NO";
const OPENS = "FROM JOIN";

/** A statement in one case: prose begins with a capital alone. */
const statement = (begins: string): RegExp =>
  new RegExp(
    `^(?:[\\s(]|--[^\\n]*\\n|/\\*(?!!)[^]*?\\*/|/\\*!\\d*)*(?:${begins}|${begins.replaceAll(/[a-z_]{2,}/g, (word) => word.toUpperCase())})`,
  );
const fragment = (quote: Dialect["quote"]): RegExp =>
  new RegExp(
    `\\b(?:from|join|into|update|table)\\s+${quote}|\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+[\\w${quote}]`,
  );
const all = <const T>(does: T, list: string): (readonly [string, T])[] =>
  list.split(" ").map((word) => [word, does]);

const MYSQL_ENDS = "VALUE DUPLICATE PROCEDURE LOCK PARTITION";
const MYSQL_NO_ALIAS =
  "STRAIGHT_JOIN FORCE USE IGNORE MODIFY CHANGE CONVERT COMMENT ENGINE AUTO_INCREMENT";

export const MYSQL: Dialect = {
  tables: ["mysqlTable"],
  makers: ["mysqlTableCreator", "mysqlSchema"],
  packages:
    /^(?:drizzle-orm\/(?:mysql-core|mysql2|mysql-proxy|planetscale-serverless|tidb-serverless|singlestore(?:-\w+)?|(?:bun-sql|prisma)\/mysql)|mysql2?|mariadb|@planetscale\/database|@tidbcloud\/serverless)(?:\/|$)/,
  client: "MySql\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection",
  runnerType: "Pool|Connection|PoolConnection",
  statement: statement(
    "(?:select|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table)\\s|(?:insert|replace)\\s+(?:(?:low_priority|delayed|high_priority|ignore)\\s+)*(?:into\\s|[\\w`]+\\s*(?:\\(|(?:values?|select|set|table)\\b))",
  ),
  fragment: fragment("`"),
  quote: "`",
  text: /['"]/y,
  escapes: /./,
  word: /[\p{L}\p{N}_$@]+/uy,
  value: /^\d/,
  // MySQL runs what a comment holds that begins with `!`, so its marks alone are passed by.
  space: /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*!\d*|\*\/|\/\*[\s\S]*?\*\/)+/y,
  nestsComments: false,
  folds: false,
  ends: words(ENDS, MYSQL_ENDS),
  noAlias: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS),
  keywords: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS, KEYWORDS),
  holdsStatement: words(HOLDS_STATEMENT),
  noStatement: words(NO_STATEMENT),
  kinds: words("TEMPORARY UNIQUE FULLTEXT SPATIAL ONLINE OFFLINE"),
  modifiers: words("LOW_PRIORITY HIGH_PRIORITY DELAYED QUICK IGNORE"),
  forms: new Map<string, Form>([...all("join", "STRAIGHT_JOIN"), ...all("insert", "REPLACE")]),
  first: new Map<string, First>([
    ...all("load", "LOAD"),
    ...all("passed", "SHOW"),
    ...all(
      "unknown",
      "CALL GRANT REVOKE LOCK HANDLER IMPORT PREPARE EXECUTE OPTIMIZE REPAIR CHECK CHECKSUM ANALYZE DESCRIBE FLUSH PURGE",
    ),
  ]),
  afterColumn: /^IN$/,
  opens: words(OPENS),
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
  tables: ["pgTable", "….withRLS"],
  makers: ["pgTableCreator", "pgSchema"],
  packages:
    /^(?:drizzle-orm\/(?:pg-core|postgres-js|node-postgres|pglite|pg-proxy|neon(?:-\w+)?|netlify-db|supabase|vercel-postgres|xata-http|effect-postgres|aws-data-api\/pg|prisma\/pg|bun-sql(?!\/(?:mysql|sqlite)))|pg|pg-(?:copy-streams|cursor|native|pool|promise|query-stream)|postgres|@electric-sql\/pglite|@neondatabase\/serverless|@vercel\/postgres)(?:\/|$)/,
  client:
    "(?:\\w*Pg|Pglite|PostgresJs|Neon|BunSQL|NetlifyDb|Xata|AwsDataApi)\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection|sql|pg|postgres|pglite|neon",
  runnerType: "Pool|PoolClient|Client|Connection|Sql|ReservedSql|TransactionSql|PGlite",
  statement: statement(
    '(?:select|update|delete|truncate|with|insert\\s+into|merge\\s+into|lock\\s+table|(?:create|alter|drop)\\s+(?:(?:global|local|temporary|temp|unlogged|foreign)\\s+)*table|create\\s+(?:unique\\s+)?index)\\s|copy\\s*\\(|copy\\s+[\\w".]+\\s*(?:\\([^)]*\\)\\s*)?(?:from|to)\\s+(?:\'|(?:stdin|stdout|program)\\b)|lock\\s+[\\w".]+\\s+in\\s+(?:access|row|share|exclusive)\\s',
  ),
  fragment: fragment('"'),
  quote: '"',
  text: /e?'/iy,
  escapes: /e/i,
  delimiter: /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy,
  word: /\$\d+|\d[\p{L}\p{N}_]*|[\p{L}_][\p{L}\p{N}_$]*/uy,
  value: /^[\d$]/,
  space: /(?:\s+|--[^\n]*)+/y,
  nestsComments: true,
  folds: true,
  ends: words(ENDS),
  noAlias: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS),
  keywords: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS, KEYWORDS),
  holdsStatement: words(HOLDS_STATEMENT, "MATERIALIZED LATERAL ARRAY COPY"),
  noStatement: words(NO_STATEMENT, "DO THEN OR SHARE COMMIT"),
  kinds: words("GLOBAL LOCAL TEMPORARY TEMP UNLOGGED FOREIGN UNIQUE"),
  modifiers: new Set(),
  forms: new Map<string, Form>([
    ...all("merge", "MERGE"),
    ...all("into", "INTO"),
    ...all("like", "LIKE"),
    ...all("inherits", "INHERITS"),
  ]),
  first: new Map<string, First>([
    ...all("copy", "COPY"),
    ...all("lock", "LOCK"),
    ...all(
      "unknown",
      "CALL GRANT REVOKE DO EXECUTE ANALYZE VACUUM CLUSTER REINDEX REFRESH COMMENT SECURITY IMPORT REASSIGN REPACK",
    ),
  ]),
  afterColumn: /^(?:IS|IN|NOT|LIKE|ILIKE|SIMILAR|BETWEEN|AND|OR|ASC|DESC|AS|[^\w(;])$/,
  opens: words(OPENS, "SET INHERITS VACUUM ANALYZE REINDEX CLUSTER REPACK"),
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

/** The dialects of a program, and those the SQL of one file may be in. */
export interface Spoken {
  readonly all: readonly Dialect[];
  readonly of: (file: string) => readonly Dialect[];
}

/**
 * Tells the dialects of a file by the packages it loads, itself or by another
 * file. Where it loads none they are those the program's tables are declared in.
 */
export function spokenIn(
  facts: ReadonlyMap<string, ModuleFacts>,
  { edges }: Pick<Graph, "edges">,
): Spoken {
  const links = grouped(
    edges,
    ({ from }) => from,
    ({ to }) => to,
  );
  const filesWhere = (holds: (each: ModuleFacts) => boolean): string[] =>
    [...facts].filter(([, each]) => holds(each)).map(([file]) => file);
  const loading = DIALECTS.map((dialect) => ({
    dialect,
    files: reaching(
      links,
      filesWhere(({ written }) =>
        written.some(({ specifier }) => dialect.packages.test(specifier)),
      ),
    ),
  })).filter(({ files }) => files.size > 0);
  const declaring = DIALECTS.filter(
    ({ tables, makers }) =>
      filesWhere(({ words: used }) => [...tables, ...makers].some((name) => used.has(name)))
        .length > 0,
  );
  const spoken = loading.map(({ dialect }) => dialect);
  const others = [declaring, spoken, [MYSQL]].find((some) => some.length > 0) ?? [];
  return {
    all: spoken.length > 0 ? spoken : others,
    of: (file) => {
      const own = loading.filter(({ files }) => files.has(file));
      return own.length === 0 ? others : own.map(({ dialect }) => dialect);
    },
  };
}
