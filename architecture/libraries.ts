/** The libraries that reach each database, by what they call a table, a client and the packages they are, and which of them a file uses. */
import { type Dialect, MYSQL, POSTGRES } from "./dialects.ts";
import type { ModuleFacts } from "./facts.ts";
import type { Graph } from "./imports.ts";
import { grouped, reaching } from "./walks.ts";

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
  /** What Prisma names the database in its schema. */
  readonly providers: readonly string[];
}

export const ON_MYSQL: Library = {
  dialect: MYSQL,
  tables: ["mysqlTable"],
  makers: ["mysqlTableCreator", "mysqlSchema"],
  packages:
    /^(?:drizzle-orm\/(?:mysql-core|mysql2|mysql-proxy|planetscale-serverless|tidb-serverless|singlestore(?:-\w+)?|(?:bun-sql|prisma)\/mysql)|mysql2?|mariadb|@planetscale\/database|@tidbcloud\/serverless)(?:\/|$)/,
  client: "MySql\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection",
  runnerType: "Pool|Connection|PoolConnection",
  providers: ["mysql"],
};

export const ON_POSTGRES: Library = {
  dialect: POSTGRES,
  tables: ["pgTable", "….withRLS"],
  makers: ["pgTableCreator", "pgSchema"],
  packages:
    /^(?:drizzle-orm\/(?:pg-core|postgres-js|node-postgres|pglite|pg-proxy|neon(?:-\w+)?|netlify-db|supabase|vercel-postgres|xata-http|effect-postgres|aws-data-api\/pg|prisma\/pg|bun-sql(?!\/(?:mysql|sqlite)))|pg|pg-(?:copy-streams|cursor|native|pool|promise|query-stream)|postgres|@electric-sql\/pglite|@neondatabase\/serverless|@vercel\/postgres)(?:\/|$)/,
  client:
    "(?:\\w*Pg|Pglite|PostgresJs|Neon|BunSQL|NetlifyDb|Xata|AwsDataApi)\\w*(?:Database|Transaction)",
  runner: "pool|conn|connection|sql|pg|postgres|pglite|neon",
  runnerType: "Pool|PoolClient|Client|Connection|Sql|ReservedSql|TransactionSql|PGlite",
  providers: ["postgres", "postgresql", "cockroachdb"],
};

export const LIBRARIES: readonly Library[] = [ON_MYSQL, ON_POSTGRES];

/** The dialects of a program, and those the SQL of one file may be in. */
export interface Spoken {
  readonly all: readonly Library[];
  readonly of: (file: string) => readonly Library[];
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
    edges.filter(({ runtime }) => runtime),
    ({ from }) => from,
    ({ to }) => to,
  );
  const filesWhere = (holds: (each: ModuleFacts) => boolean): string[] =>
    [...facts].filter(([, each]) => holds(each)).map(([file]) => file);
  const loading = LIBRARIES.map((library) => ({
    library,
    files: reaching(
      links,
      filesWhere(({ written }) =>
        written.some(({ specifier }) => library.packages.test(specifier)),
      ),
    ),
  })).filter(({ files }) => files.size > 0);
  const declaring = LIBRARIES.filter(
    ({ tables, makers }) =>
      filesWhere(({ words: used }) => [...tables, ...makers].some((name) => used.has(name)))
        .length > 0,
  );
  const spoken = loading.map(({ library }) => library);
  const loaded = spoken.length > 0 ? spoken : [ON_MYSQL];
  const others = declaring.length > 0 ? declaring : loaded;
  return {
    all: spoken.length > 0 ? spoken : others,
    of: (file) => {
      const own = loading.filter(({ files }) => files.has(file));
      return own.length === 0 ? others : own.map(({ library }) => library);
    },
  };
}
