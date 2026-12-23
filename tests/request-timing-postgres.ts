/**
 * A Postgres database of a request-timing suite's own, on the server
 * `tests/postgres.ts` reads, holding the `presets` table the Bun.sql and
 * TanStack Start suites run against.
 */
import { SQL } from "bun";

import { type Database, emptyDatabase } from "./postgres.ts";
import { owning } from "./tree.ts";

/** A database of its own with `presets` holding `first` and `second`. */
export async function scratchPostgres(): Promise<Database> {
  await using making = new AsyncDisposableStack();
  const { url } = making.use(await emptyDatabase("request_timing"));
  const setup = new SQL(url);
  await setup.unsafe(
    "create table presets (id serial primary key, label varchar(64) not null unique)",
  );
  await setup.unsafe("insert into presets (label) values ('first'), ('second')");
  await setup.close();
  return owning(making, { url });
}
