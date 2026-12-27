import { SQL } from "bun";
import { resolve } from "node:path";

import { docker } from "../../../docker.ts";
import { type ConfigObject, isList, isObject, kindOf, notice, record } from "../_lib/gate.ts";

/**
 * Not a gate. What the gates in this directory that build a database of their
 * own share: the database itself — made, handed over and dropped again by
 * `inScratchDatabase` — how they run the repo's own commands against it, how
 * they read one back as text, and the single derivation of "these two came out
 * the same".
 *
 * Three of them do this — the upgrade path, which builds the schema a deployed
 * database reaches; the semantic fixtures, which build the rows a deployed
 * database holds; and the backfill check, which builds the state a backfill is
 * written for. Two derivations of "the same" would be two answers to the
 * question they exist to ask, and the day they disagreed nobody would know
 * which was right.
 */

/**
 * The rows a query answered, as objects a reader can say something true about.
 *
 * `Bun.SQL` answers `any`: a driver cannot know what a string of SQL returns.
 * So a call site that goes straight to a field is asserting the shape, and the
 * assertion is the only thing standing between a renamed column and a
 * `TypeError` three frames from the query. The answer is refused here instead,
 * where the SQL that produced it is still in hand to name.
 *
 * The two refusals below are the narrowing, not guards over it: `unknown` is
 * not something this can map, and its elements are not things it can read a
 * column off. Neither is reachable through today's driver — a `Bun.SQL` query
 * answers a list of objects even for DDL — and both are what makes the answer
 * typed at all, so they stay and say so rather than being asserted away.
 */
export async function rows(db: SQL, query: string): Promise<readonly ConfigObject[]> {
  const answered: unknown = await db.unsafe(query);
  if (!isList(answered)) {
    throw new Error(`the query answered ${kindOf(answered)} rather than rows — ${query}`);
  }
  return answered.map((row, at) => {
    if (!isObject(row)) {
      throw new Error(`row ${at} is ${kindOf(row)} rather than a row — ${query}`);
    }
    return row;
  });
}

/**
 * One column of one row, as the text it has to be. `where` names the row for
 * the diagnostic, because by the time a column is missing the only useful thing
 * left to say is which row and which query.
 */
export function textIn(row: ConfigObject, column: string, where: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(`${where} has ${column} as ${kindOf(value)} rather than text`);
  }
  return value;
}

/**
 * How Postgres writes a number it sent as text, and the only spelling of one
 * this accepts. `Number` is far looser than the wire ever is: it reads `""` as
 * zero, `"0x1f"` as 31 and `" 42 "` as 42, so a column holding an empty string
 * or an identifier would arrive as a plausible number rather than as the fault
 * it is.
 */
const DECIMAL = /^-?\d+(?:\.\d+)?$/u;

/**
 * The same, as the number it holds. Postgres hands a `bigint` back as text and
 * an `int` as a number, so both spellings are one value here — and nothing else
 * is one at all. `Number(undefined)` is `NaN`, which compares equal to nothing
 * and so drops silently out of every set and comparison it reaches.
 */
function numberIn(row: ConfigObject, column: string, where: string): number {
  const value = row[column];
  const held =
    typeof value === "number" || (typeof value === "string" && DECIMAL.test(value))
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(held)) {
    throw new Error(`${where} has ${column} as ${kindOf(value)} rather than a number`);
  }
  return held;
}

/**
 * One named column out of every row. The column is named twice on purpose —
 * once in the SQL and once here — because that is what makes a query and a
 * reader that have drifted apart say so.
 */
export async function textColumn(db: SQL, query: string, column: string): Promise<string[]> {
  return (await rows(db, query)).map((row, at) => textIn(row, column, `row ${at} of ${query}`));
}

/** The same, for a column of numbers. */
export async function numberColumn(db: SQL, query: string, column: string): Promise<number[]> {
  return (await rows(db, query)).map((row, at) => numberIn(row, column, `row ${at} of ${query}`));
}

/** The same server, pointing at a different database. */
export function beside(url: string, database: string): string {
  const swapped = new URL(url);
  swapped.pathname = `/${database}`;
  return swapped.href;
}

/** The database a URL names, for the diagnostics: the URL itself carries a password. */
export function databaseIn(url: string): string {
  return new URL(url).pathname.replace(/^\//, "");
}

/**
 * A database of this run's own, beside the one the caller declared — named for
 * what it is for and for the checkout it is doing it to, rather than fixed.
 *
 * One Postgres can be answering more than one run of this gate at a time: two
 * worktrees of the same repo under review, this repo's own suite beside a
 * neighbour's. Under a fixed name each of them drops and recreates the database
 * the other is migrating, and both fail over a fault neither tree has — so the
 * name carries what actually distinguishes the runs, which is where each is
 * reading its migrations from.
 *
 * The path rather than a clock or a pid, because the name has to be the same on
 * every run of one checkout: a run killed between the create and the drop
 * leaves a database behind, and reclaiming it is `drop database if exists`
 * finding the name the next run derives. A name nothing derives twice would
 * leave one database per killed run on the server forever.
 */
export function scratchDatabase(root: string, purpose: string): string {
  // Resolved, so that the same project reached as `.` and as an absolute path
  // is one database rather than two.
  const digest = new Bun.CryptoHasher("sha256").update(resolve(root)).digest("hex");
  return `${purpose}_${digest.slice(0, 16)}`;
}

/**
 * The end of a gate that built a database of its own: the database goes, the
 * connection goes, and neither of them takes the reason the gate is ending.
 *
 * This is what a `finally` is for and where a throw is pure loss. The error on
 * its way out is the one the author has to read; an error raised here would
 * replace it, and the replacement is always about cleanup — so the run that
 * failed because the server went away reports `terminating connection due to
 * administrator command` and never mentions the migration that would not
 * apply. Worse, the throw skips the close under it, which is how a gate that
 * already lost its server also leaks the client.
 *
 * So the drop's failure is a notice and the close always runs. Leaving the
 * database behind is the cheap half of that trade: `scratchDatabase` derives
 * the name from the checkout, so the next run of this gate drops it before it
 * creates it, which is the same reclaiming that covers a run killed outright.
 */
export async function discard(server: SQL, database: string): Promise<void> {
  try {
    await server.unsafe(`drop database if exists "${database}" with (force)`);
  } catch (failure) {
    notice(
      `could not drop ${database}, the database this gate built for itself — ${failure instanceof Error ? failure.message : String(failure)}. The next run from this checkout drops it by the same derived name before it creates one, so it is reclaimed rather than leaked.`,
    );
  }
  await server.close();
}

/**
 * A database of this run's own on the caller's service, for the length of
 * `body`, and gone again whichever way `body` went.
 *
 * The three gates that build one all want the same four lines around it, and
 * the two reasons they want them are the whole of why this exists rather than
 * being written out three times.
 *
 * **Its own database, not the declared one.** The app boots against the
 * database the caller declared, and its claim is that it met a database this
 * job's migrations built and nothing else — so a gate that wrote rows into it,
 * or upgraded it from somewhere, would be quietly changing what the boot step
 * proves.
 *
 * **Dropped before it is created, as well as after.** A run killed between the
 * two ends leaves a database behind, and the next run of this gate from this
 * checkout derives the same name — see `scratchDatabase` — so it finds it and
 * reclaims it. Without the leading drop that run would fail instead, over a
 * name its author never chose.
 */
export async function inScratchDatabase<T>(
  url: string,
  root: string,
  purpose: string,
  body: (own: string) => Promise<T>,
): Promise<T> {
  const database = scratchDatabase(root, purpose);
  const server = new SQL(url);
  try {
    await server.unsafe(`drop database if exists "${database}" with (force)`);
    await server.unsafe(`create database "${database}"`);
    return await body(beside(url, database));
  } finally {
    await discard(server, database);
  }
}

/**
 * A command of the repo's own, against the database named. Its output is the
 * developer's — the SQL that would not apply, and the line it was on — so it
 * goes to the log rather than into a diagnostic that would quote a fragment.
 *
 * `failed` is the whole diagnostic rather than a database name, because these
 * run repeatedly over more than one database and a tree that is not always at
 * HEAD: "it failed against the second database" names something the author has
 * never heard of and leaves out the half that would tell them what broke.
 */
async function against(
  root: string,
  url: string,
  argv: readonly string[],
  failed: string,
): Promise<void> {
  const proc = Bun.spawn([...argv], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await proc.exited) !== 0) throw new Error(failed);
}

/** The repo's own migrator, which is the only one there is: nothing here writes SQL. */
export async function migrate(root: string, url: string, failed: string): Promise<void> {
  await against(root, url, ["bun", "run", "db:migrate"], failed);
}

/**
 * A command the repo wrote as shell, which is how a caller names one it has not
 * put in a package script. Through bash for the reason the boot step runs
 * `start-command` that way: a pipe, a `&&` or a quoted argument is shell, and a
 * split on whitespace would run something the caller did not write.
 */
export async function shell(
  root: string,
  url: string,
  command: string,
  failed: string,
): Promise<void> {
  await against(root, url, ["bash", "-c", command], failed);
}

/** The major `server_version_num` holds: 160016 is 16.16. */
export function serverMajor(versionNumber: number): number {
  return Math.floor(versionNumber / 10_000);
}

/** The major `pg_dump --version` prints, or undefined where it printed none. */
export function clientMajor(printed: string): number | undefined {
  const major = /\(PostgreSQL\) (\d+)/u.exec(printed)?.[1];
  return major === undefined ? undefined : Number(major);
}

/** Whose pg_dump reads a server, by the majors of both: pg_dump refuses a server of a newer major than its own. */
export function dumpClient(server: number, machine: number | undefined): "machine" | "container" {
  return machine !== undefined && machine >= server ? "machine" : "container";
}

async function serverMajorAt(url: string): Promise<number> {
  const db = new SQL(url, { max: 1 });
  try {
    const query = "select current_setting('server_version_num') as version";
    const [version = Number.NaN] = await numberColumn(db, query, "version");
    return serverMajor(version);
  } finally {
    await db.close();
  }
}

/** Undefined too where pg_dump is Debian's wrapper with no client behind it, which prints no version. */
async function machineMajor(): Promise<number | undefined> {
  if (Bun.which("pg_dump") === null) return undefined;
  const proc = Bun.spawn(["pg_dump", "--version"], { stdout: "pipe", stderr: "inherit" });
  return clientMajor(await new Response(proc.stdout).text());
}

const LOOPBACK = {
  hosts: ["localhost", "127.0.0.1", "[::1]"],
  bindings: ["127.0.0.1", "0.0.0.0", "::1", "::"],
};

/** The container that publishes the server at `url` on this machine, and the server's port inside it. */
async function containerAt(url: string): Promise<{ readonly id: string; readonly port: string }> {
  const { hostname, port } = new URL(url);
  const published = port === "" ? "5432" : port;
  const ids = await docker(["ps", "--quiet", "--filter", `publish=${published}/tcp`]);
  for (const id of ids.split("\n").filter((line) => line !== "")) {
    const format = "{{json .NetworkSettings.Ports}}";
    const ports = record(JSON.parse(await docker(["inspect", "--format", format, id])));
    for (const [inside, bindings] of Object.entries(ports)) {
      // Another container may publish the same port on another of this machine's addresses.
      const here = (isList(bindings) ? bindings : [])
        .map(record)
        .some(
          ({ HostIp, HostPort }) =>
            HostPort === published &&
            (HostIp === hostname ||
              (LOOPBACK.hosts.includes(hostname) && LOOPBACK.bindings.includes(String(HostIp)))),
        );
      if (here && inside.endsWith("/tcp")) return { id, port: inside.slice(0, -"/tcp".length) };
    }
  }
  throw new Error(`no container on this machine publishes ${hostname}:${published}`);
}

/**
 * The database as pg_dump wrote it, whole. What counts as noise in it, and what
 * a unit of it even is, are the caller's to decide — see `Dump` below, which is
 * where that decision is recorded.
 *
 * Two dumps of one server come from one client, since the server and the
 * machine are all that picks it.
 */
export async function dumpOf(url: string, args: readonly string[]): Promise<string> {
  const [server, machine] = await Promise.all([serverMajorAt(url), machineMajor()]);
  let argv = ["pg_dump", ...args, url];
  let env = process.env;
  if (dumpClient(server, machine) === "container") {
    const { username, password } = new URL(url);
    const { id, port } = await containerAt(url).catch((error: unknown) => {
      throw new Error(
        `${databaseIn(url)} is on Postgres ${server}, which only a pg_dump of ${server} or newer reads, and this machine has ${machine === undefined ? "none" : `pg_dump ${machine}`}: install postgresql-client-${server} and put its folder first on PATH, since Debian's own pg_dump follows the cluster on the machine (a server in a container here is read by the container's own pg_dump, and none was found: ${error instanceof Error ? error.message : String(error)})`,
      );
    });
    const user = `--username=${decodeURIComponent(username)}`;
    const at = [
      "--host=127.0.0.1",
      `--port=${port}`,
      user,
      `--dbname=${decodeURIComponent(databaseIn(url))}`,
    ];
    // `--env` with a name alone hands the value over without a process list showing it.
    argv = ["docker", "exec", "--env", "PGPASSWORD", id, "pg_dump", ...args, ...at];
    env = { ...env, PGPASSWORD: decodeURIComponent(password) };
  }
  const proc = Bun.spawn(argv, { env, stdout: "pipe", stderr: "inherit" });
  const stdout = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`pg_dump could not read ${databaseIn(url)} — its own error is above`);
  }
  return stdout;
}

/**
 * A dump, named the way a diagnostic has to name it, and already cut into the
 * units it is compared in.
 *
 * The cutting belongs to whoever produced it, because the two halves of a
 * database do not agree on what a unit is. A schema dump compares as lines: it
 * is deterministic, so two schemas holding the same statements in a different
 * order really are two schemas. Data does not — heap order is a fact about when
 * autovacuum last woke — so it compares as an unordered multiset, and a *line*
 * is then the wrong unit at exactly the wrong moment: `--inserts` puts raw
 * newlines inside string literals, so two databases holding `(1, 'A⏎B')` and
 * `(1, 'A⏎D')` share the fragment `INSERT INTO t VALUES (1, 'A` and differ only
 * in fragments that the sort is free to rearrange into each other. Whole
 * statements have no such fragments to trade.
 */
export interface Dump {
  readonly of: string;
  /** What one of `units` is, for a diagnostic that has to count them. */
  readonly each: string;
  /** Every unit, in the order the comparison should read them. */
  readonly units: readonly string[];
}

/**
 * The text two dumps are equal by, which is their units and their order.
 *
 * Joining on a separator a unit may itself contain looks like it could equate
 * two different partitions, and cannot. Both sides are cut by one scanner from
 * one grammar, so the boundaries are a function of the text: two unit lists
 * that join to the same string were cut from the same string, and are the same
 * list. Reading the units back out of the join — a length prefix, a separator
 * no unit can hold — would be machinery against an ambiguity that needs two
 * different cutters to exist.
 */
function joined({ units }: Dump): string {
  return units.join("\n");
}

/** How many times each unit occurs, since a dump repeats its `SET`s and its blank lines. */
function tally(units: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const unit of units) counts.set(unit, (counts.get(unit) ?? 0) + 1);
  return counts;
}

/**
 * A unit as a diagnostic shows it. A blank one printed raw is a sentence with a
 * hole where its subject should be, and blank is a unit these dumps really
 * carry: pg_dump writes a table `COMMENT` and a dollar-quoted routine body as
 * source text, so an empty line inside one is the object's own, and the schema
 * half's unit is a line.
 *
 * Quoted rather than named for whitespace that is not empty, so that a line of
 * spaces and an empty line do not both read as the same word.
 */
function shown(unit: string | undefined, ended: string): string {
  if (unit === undefined) return `nothing — ${ended} ends here`;
  return unit === "" ? "(blank line)" : `\`${unit}\``;
}

/**
 * Where the two parted: the first position they do not hold the same unit at,
 * as the number a reader counts from 1 and both sides' text there.
 *
 * Only called once the joins have already differed, so such a position exists —
 * either within both, or at the end of the shorter, which `shown` says was the
 * end. It is what the answer for two dumps holding one multiset in two orders
 * used to lack: that case reported "the same lines are arranged differently"
 * and listed nothing, which named no line and left a red run with no evidence
 * on it.
 */
function parted(left: Dump, right: Dump): string {
  const shared = Math.min(left.units.length, right.units.length);
  let at = 0;
  while (at < shared && left.units[at] === right.units[at]) at += 1;
  return `they part at ${left.each} ${at + 1}: ${left.of} has ${shown(left.units[at], left.of)}, ${right.of} has ${shown(right.units[at], right.of)}`;
}

/**
 * The units `dump` carries that `other` does not, grouped and ordered by where
 * each first appeared. A unit carried twice on one side and once on the other
 * is listed once, for the copy that has no partner.
 */
function only(dump: readonly string[], other: readonly string[]): string[] {
  const theirs = tally(other);
  const units: string[] = [];
  for (const [unit, count] of tally(dump)) {
    for (let extra = count - (theirs.get(unit) ?? 0); extra > 0; extra--) units.push(unit);
  }
  return units;
}

/** How two dumps differ. There is no such thing as an empty one. */
export interface Difference {
  /** What the log gets: where the two parted, then every unit the other does not hold. */
  readonly lines: string[];
  /** What the annotation gets: the shortest true sentence about it. */
  readonly headline: string;
}

/**
 * The single derivation of "these two came out the same". `undefined` is the
 * only way two dumps are equal, and every other answer opens with the position
 * they parted at — so a refusal that names no line cannot be built.
 *
 * Order matters here because a schema dump's does: pg_dump is deterministic, so
 * two schemas that differ only in arrangement differ. A caller for which order
 * is not a fact about the database — rows in a table have none — sorts its
 * units before handing them over.
 *
 * Nothing is dropped on the way in. Every unit counts, blank ones included: the
 * schema half's unit is a line and pg_dump writes a `COMMENT` and a routine
 * body verbatim, so a filter for "lines that carry no schema" cannot be written
 * here — it would take the blank line out of a comment body with the ones
 * between statements, and two databases whose comment really differs would
 * compare equal.
 */
export function compare(left: Dump, right: Dump): Difference | undefined {
  if (joined(left) === joined(right)) return undefined;

  const where = parted(left, right);
  const sides = [
    { dump: left, lines: only(left.units, right.units) },
    { dump: right, lines: only(right.units, left.units) },
  ].filter(({ lines }) => lines.length > 0);

  // Every unit one holds, the other holds as often — so the whole of what is
  // left to differ is the order they are in, and the position above is the
  // entire answer rather than the opening of one.
  if (sides.length === 0) return { lines: [where], headline: where };

  return {
    lines: [
      where,
      ...sides.flatMap(({ dump, lines }) => lines.map((line) => `only in ${dump.of}: ${line}`)),
    ],
    headline: sides
      .map(
        ({ dump, lines }) =>
          `${dump.of} alone has ${lines.length} ${dump.each}${lines.length === 1 ? "" : "s"}, first ${shown(lines[0], dump.of)}`,
      )
      .join(", "),
  };
}
