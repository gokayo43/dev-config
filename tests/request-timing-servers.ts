/**
 * The real MySQL and Redis the request-timing connector suites run against.
 *
 * `TEST_MYSQL_URL` and `TEST_REDIS_URL` are refused rather than defaulted, for
 * the reason `tests/postgres.ts` gives: `localhost` on a box that runs other
 * programs' stacks is an address their MySQL and their Redis may answer on.
 * A suite here creates and drops a database of its own on the MySQL it is
 * given, and writes only keys under a prefix of its own on the Redis.
 */
import { createPool, type Pool } from "mysql2/promise";

import { required } from "../.github/actions/_lib/gate.ts";
import { recorded } from "./leftovers.ts";
import { owning } from "./tree.ts";

export const MYSQL_URL = required(
  "TEST_MYSQL_URL",
  'the request-timing connector suites create and drop a database on the MySQL they are given, so they will not guess at one — point them at a throwaway (README\'s "Gating this repo" has the one-liner)',
);

export const REDIS_URL = required(
  "TEST_REDIS_URL",
  'the request-timing connector suites write keys on the Redis they are given, so they will not guess at one — point them at a throwaway (README\'s "Gating this repo" has the one-liner)',
);

let made = 0;

/**
 * A database of this run's own on `TEST_MYSQL_URL`, named for the process that
 * made it so two runs on one server never meet, with a `presets` table, and
 * dropped on disposal. `pool` reaches it with `connectionLimit` connections.
 */
export async function scratchDatabase(connectionLimit = 4) {
  made += 1;
  const name = `request_timing_${process.pid}_${made}`;
  await using making = new AsyncDisposableStack();
  making.use(await recorded("MySQL database", MYSQL_URL, name));
  const server = createPool({ uri: MYSQL_URL, connectionLimit: 1 });
  try {
    await server.query(`create database ${name}`);
  } finally {
    await server.end();
  }
  const url = new URL(MYSQL_URL);
  url.pathname = `/${name}`;
  const pool: Pool = createPool({ uri: url.href, connectionLimit });
  making.defer(async () => await pool.end());
  await pool.query(
    "create table presets (id int primary key auto_increment, label varchar(64) not null unique)",
  );
  await pool.query("insert into presets (label) values ('first'), ('second')");
  return owning(making, { pool, url: url.href });
}

let prefixes = 0;

/** A key prefix no other run and no other case writes under. */
export function keyPrefix(): string {
  prefixes += 1;
  return `request-timing:${process.pid}:${prefixes}:`;
}
