import { SQL } from "bun";

import { required } from "../.github/actions/_lib/gate.ts";
import { beside } from "../.github/actions/db-gate/database.ts";
import { recorded } from "./leftovers.ts";
import { owning } from "./tree.ts";

/**
 * The Postgres the database suites create and drop their own databases on,
 * refused rather than defaulted — the same refusal `TEST_REDIS_URL` carries,
 * for what turns out to be the same reason.
 *
 * The old default was `localhost:5432`, argued for on the grounds that a suite
 * naming its own databases costs a stranger nothing. That argument held while
 * `localhost` meant a developer's laptop. It does not on a box that runs the
 * fleet's stacks and its CI runners: 5432 there is a host address some stack
 * may be publishing, and what this suite does to whatever answers is `create
 * database` and `drop database`. Free today is not a property to build on, and
 * a suite that guesses is one bind away from dropping databases it does not
 * own.
 *
 * One reader rather than four copies of the same string: four suites drifting
 * apart on which server they mean is how one of them keeps a default nobody
 * remembered to take away.
 */
export const SERVER = required(
  "TEST_DATABASE_URL",
  'the database suites create and drop databases on the server they are given, so they will not guess at one — point them at a throwaway (README\'s "Gating this repo" has the one-liner)',
);

/** Statements run on the server itself, one after the other. */
export async function onServer(statements: readonly string[]): Promise<void> {
  const server = new SQL(SERVER);
  try {
    for (const statement of statements) await server.unsafe(statement);
  } finally {
    await server.close();
  }
}

/**
 * Databases that are gone from the server once this is disposed, whoever makes
 * them and whether or not they are there. Asked for before they are made, so
 * that the next run removes them where this one is killed.
 */
export async function dropped(...names: readonly string[]): Promise<AsyncDisposable> {
  await using making = new AsyncDisposableStack();
  for (const name of names) making.use(await recorded("Postgres database", SERVER, name));
  return making.move();
}

/** How many databases this process has asked for. */
let asked = 0;

/** A database of one case's own, reached at `url`. */
export interface Database extends AsyncDisposable {
  readonly url: string;
}

/**
 * An empty database of this case's own, and of this process's, so that two runs
 * of the suite against one server never name the same database. Dropped before it
 * is created for the reason the gate drops its own first: a run killed mid-case
 * leaves databases behind until the next run in its checkout, and a pid the
 * kernel has since handed out again would otherwise meet them as a name it
 * cannot use.
 */
export async function emptyDatabase(stem: string): Promise<Database> {
  const name = `${stem}_${process.pid}_${asked++}`;
  await using making = new AsyncDisposableStack();
  making.use(await dropped(name));
  await onServer([`drop database if exists "${name}" with (force)`, `create database "${name}"`]);
  return owning(making, { url: beside(SERVER, name) });
}
