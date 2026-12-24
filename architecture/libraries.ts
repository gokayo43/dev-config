/** The libraries that reach each database: which packages they are, and what they call a table, a client and a statement. */
import { type Dialect, MYSQL, POSTGRES } from "./dialects.ts";

export interface Library {
  /** What the database they reach writes. */
  readonly dialect: Dialect;
  /** What a call that declares a table is named, `….` before a member of a maker. */
  readonly tables: readonly string[];
  /** Makers of tables whose names the readers do not follow. */
  readonly makers: readonly string[];
  /** The packages that reach this database and no other. */
  readonly packages: RegExp;
  /** The types of a client that offers the tables. */
  readonly client: string;
  /** What runs SQL and offers no table, by its name and by its type. */
  readonly runner: string;
  readonly runnerType: string;
  /** The key a statement stands under in an object a client is given. */
  readonly statement: string;
  /** Methods of a client that answer with another, and those that call a function with one, by which of its parameters it is. */
  readonly handsOut: readonly string[];
  readonly handsTo: readonly (readonly [method: string, parameter: number])[];
  /** Methods that run a text and that other things than a client have as well. */
  readonly runs: readonly string[];
  /** Methods that run a statement kept in a file of its own. */
  readonly files: readonly string[];
  /** The packages whose calls make what a client runs of the text they are given: `new Cursor("…")`. */
  readonly wraps?: RegExp;
  /** What Prisma names the database in its schema. */
  readonly providers: readonly string[];
}

const TRANSACTIONS = [
  ["transaction", 0],
  ["$transaction", 0],
] as const;

export const ON_MYSQL: Library = {
  dialect: MYSQL,
  tables: ["mysqlTable"],
  makers: ["mysqlTableCreator", "mysqlSchema"],
  packages:
    /^(?:drizzle-orm\/(?:mysql-core|mysql2|mysql-proxy|planetscale-serverless|tidb-serverless|singlestore(?:-\w+)?|(?:bun-sql|prisma)\/mysql)|mysql2?|mariadb|@planetscale\/database|@tidbcloud\/serverless)(?:\/|$)/,
  client: "MySql\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection",
  runnerType: "Pool|Connection|PoolConnection",
  statement: "sql",
  handsOut: ["getConnection"],
  handsTo: [...TRANSACTIONS, ["getConnection", 1]],
  runs: [],
  files: [],
  providers: ["mysql"],
};

const ON_POSTGRES: Library = {
  dialect: POSTGRES,
  tables: ["pgTable", "….withRLS"],
  makers: ["pgTableCreator", "pgSchema"],
  packages:
    /^(?:drizzle-orm\/(?:pg-core|postgres-js|node-postgres|pglite|pg-proxy|neon(?:-\w+)?|netlify-db|supabase|vercel-postgres|xata-http|effect-postgres|aws-data-api\/pg|prisma\/pg|bun-sql(?!\/(?:mysql|sqlite)))|pg|pg-(?:copy-streams|cursor|native|pool|query-stream)|postgres|@electric-sql\/pglite|@neondatabase\/serverless|@vercel\/postgres)(?:\/|$)/,
  client:
    "(?:\\w*Pg|Pglite|PostgresJs|Neon|BunSQL|NetlifyDb|Xata|AwsDataApi)\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection|sql|pg|postgres|pglite|neon",
  runnerType: "Pool|PoolClient|Client|Connection|Sql|ReservedSql|TransactionSql|PGlite",
  statement: "text",
  handsOut: ["connect", "reserve"],
  handsTo: [...TRANSACTIONS, ["begin", 0], ["savepoint", 0], ["connect", 1]],
  runs: ["exec"],
  files: ["file"],
  wraps: /^pg-(?:copy-streams|cursor|query-stream)$/,
  providers: ["postgres", "postgresql", "cockroachdb"],
};

export const LIBRARIES: readonly Library[] = [ON_MYSQL, ON_POSTGRES];

/** Methods that answer with a client, and those that call a function with one, by which of its parameters it is. */
export const HANDS_OUT: ReadonlySet<string> = new Set(LIBRARIES.flatMap((each) => each.handsOut));
export const HANDS_TO: ReadonlyMap<string, number> = new Map(
  LIBRARIES.flatMap((each) => each.handsTo),
);

/** The library a package is one of; none where it reaches both databases or neither. */
export const libraryOf = (specifier: string): Library | undefined =>
  LIBRARIES.find(({ packages }) => packages.test(specifier));
