import { afterAll, describe, expect, test } from "bun:test";

import { SQL } from "bun";

import {
  beside,
  clientMajor,
  compare,
  databaseIn,
  discard,
  type Dump,
  dumpClient,
  dumpOf,
  numberColumn,
  rows,
  scratchDatabase,
  serverMajor,
  textColumn,
} from "../.github/actions/db-gate/database.ts";

import { capturedLog } from "./captured-log.ts";
import { SERVER } from "./postgres.ts";

describe("a database beside the one the caller declared", () => {
  const declared = "postgres://postgres:hunter2@localhost:5432/app";

  test("the same server, the other database", () => {
    expect(beside(declared, "other")).toBe("postgres://postgres:hunter2@localhost:5432/other");
    expect(databaseIn(beside(declared, "other"))).toBe("other");
  });

  // The whole reason the name is derived: two checkouts under review on one
  // server are two runs of a gate, and a fixed name means each drops the
  // database the other is midway through building.
  test("two checkouts name two databases", () => {
    expect(scratchDatabase("/work/one", "upgrade_path")).not.toBe(
      scratchDatabase("/work/two", "upgrade_path"),
    );
  });

  // And the reason it is derived from the path rather than from a clock: a run
  // killed between the create and the drop leaves a database behind, and the
  // next run of that checkout reclaims it by arriving at the same name.
  test("one checkout names one database, however it was spelled", () => {
    expect(scratchDatabase("/work/one/.", "upgrade_path")).toBe(
      scratchDatabase("/work/one", "upgrade_path"),
    );
  });

  test("two purposes on one checkout are two databases", () => {
    expect(scratchDatabase("/work/one", "upgrade_path")).not.toBe(
      scratchDatabase("/work/one", "backfill"),
    );
    expect(scratchDatabase("/work/one", "backfill")).toStartWith("backfill_");
  });
});

describe("whose pg_dump reads a server", () => {
  // Read off what each side says of itself, since the likeliest mistakes sit on
  // both sides of that reading: whole versions compared, where a server one minor
  // ahead of the machine changes the client of every repo that asked for nothing,
  // and majors compared as text, where 9 is above 16.
  test.each([
    [160016, "pg_dump (PostgreSQL) 16.16", "machine"],
    [160016, "pg_dump (PostgreSQL) 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1)", "machine"],
    [160016, "pg_dump (PostgreSQL) 17.12 (Debian 17.12-0+deb13u1)", "machine"],
    [180006, "pg_dump (PostgreSQL) 16.15", "container"],
    [180000, "pg_dump (PostgreSQL) 18beta1", "machine"],
    [160016, "pg_dump (PostgreSQL) 9.6.24", "container"],
    [160016, "", "container"],
  ] as const)("a server at %i beside a machine with %j: the %s's", (server, printed, client) => {
    expect(dumpClient(serverMajor(server), clientMajor(printed))).toBe(client);
  });

  // A dump that failed says so on its exit status alone: taken for an answer, two
  // failed dumps are equal, and a gate passes a database it never read.
  test("a dump that failed is an error, whoever's pg_dump ran", async () => {
    await expect(dumpOf(SERVER, ["--table=no_such_table"])).rejects.toThrow(
      `pg_dump could not read ${databaseIn(SERVER)}`,
    );
  });
});

/**
 * The comparison itself, driven where a database cannot put it: pg_dump is
 * deterministic, so two dumps holding the same statements in a different order
 * are not something a fixture repo can produce. What has to hold is that no
 * answer of "these differ" comes with nothing to say about how.
 */
// `Bun.SQL` answers `any`, so nothing about a row is checked by the compiler.
// The wrong implementation is the one that trusts the query and reads the field
// anyway: it gets a `TypeError` three frames later, about a value whose origin
// the stack no longer names.
describe("reading rows off a query", () => {
  const db = new SQL(SERVER);

  afterAll(async () => {
    await db.close();
  });

  test("a row is handed over as an object with the columns it answered", async () => {
    expect(await rows(db, "select 1 as n, 'a' as t")).toEqual([{ n: 1, t: "a" }]);
  });

  test("a named column arrives as the text it has to be", async () => {
    expect(await textColumn(db, "select 'public' as s union all select 'app'", "s")).toEqual([
      "public",
      "app",
    ]);
  });

  /** What a read was refused with, or the fact that it was not refused at all. */
  async function refusal(read: Promise<unknown>): Promise<string> {
    return await read.then(
      () => "the query was accepted",
      (thrown: unknown) => (thrown instanceof Error ? thrown.message : String(thrown)),
    );
  }

  test("a column that is not text is refused, naming the column and the query", async () => {
    expect(await refusal(textColumn(db, "select 1 as n", "n"))).toContain(
      "has n as a number rather than text",
    );
  });

  test("a column the query never answered is refused too", async () => {
    expect(await refusal(textColumn(db, "select 1 as n", "missing"))).toContain(
      "has missing as absent rather than text",
    );
  });

  // A `bigint` arrives as text and an `int` as a number, and the replay gate
  // turns on this one value: the migrations a database has already applied.
  test("a column of numbers arrives as numbers, whichever way Postgres spelled it", async () => {
    expect(
      await numberColumn(db, "select 1756000000000::bigint as at union all select 2::int", "at"),
    ).toEqual([1756000000000, 2]);
  });

  // The wrong implementation is `Number(row[column])`, which answers `NaN` for
  // a column that is not there — and a `NaN` compares equal to nothing, so the
  // migration it stands for is silently one this gate has never seen applied.
  test("a number column the query never answered is refused, not read as NaN", async () => {
    expect(await refusal(numberColumn(db, "select 1 as n", "created_at"))).toContain(
      "has created_at as absent rather than a number",
    );
  });

  // `Number` reads all of these as numbers, and the wire writes none of them
  // that way: an empty column would arrive as zero, and a hex-looking
  // identifier as whatever it parses to.
  test.each(["", "0x1f", " 42 ", "1e3", "0b101", "later", "Infinity"])(
    "and neither is a column holding %p, whatever Number would make of it",
    async (held) => {
      expect(await refusal(numberColumn(db, `select '${held}'::text as at`, "at"))).toContain(
        "has at as a string rather than a number",
      );
    },
  );

  test("a number written the way Postgres writes one is read", async () => {
    expect(await numberColumn(db, "select '-17'::text as at union all select '1.5'", "at")).toEqual(
      [-17, 1.5],
    );
  });
});

describe("comparing two dumps", () => {
  /** A schema dump's units, which is how the replay gate cuts one: its lines. */
  const lines = (of: string, text: string): Dump => ({ of, each: "line", units: text.split("\n") });

  const left = lines("the left schema", 'CREATE TABLE "a" ();\nCREATE TABLE "b" ();\n');

  test("the same statements in the same order are equal", () => {
    expect(
      compare(left, lines("the right schema", 'CREATE TABLE "a" ();\nCREATE TABLE "b" ();\n')),
    ).toBeUndefined();
  });

  // The one shape a multiset has nothing to say about: every unit is on both
  // sides, so the only-in listing is empty and the position they parted at is
  // the whole answer. Reported as "the same lines are arranged differently" it
  // named no line at all, which is a red run with no evidence on it.
  test("the same statements arranged differently are not equal, and say where", () => {
    const difference = compare(
      left,
      lines("the right schema", 'CREATE TABLE "b" ();\nCREATE TABLE "a" ();\n'),
    );

    const parting =
      'they part at line 1: the left schema has `CREATE TABLE "a" ();`, the right schema has `CREATE TABLE "b" ();`';
    expect(difference?.headline).toBe(parting);
    expect(difference?.lines).toEqual([parting]);
  });

  // pg_dump writes a table COMMENT and a dollar-quoted routine body as source
  // text, and the schema half's unit is a LINE — so a blank line inside one of
  // those is the object's own, and two databases whose comment really differs
  // differ by exactly one blank line. A filter for "lines that carry no schema"
  // takes this one out with the formatting and turns a true red green.
  test("a blank line inside a quoted body is a difference", () => {
    expect(
      compare(
        lines("the schema built from empty", "COMMENT ON TABLE public.t IS 'first\n\nsecond';\n"),
        lines(
          "the schema the upgrade path reached",
          "COMMENT ON TABLE public.t IS 'first\nsecond';\n",
        ),
      ),
    ).toBeDefined();
  });

  // And it is shown rather than printed, since a blank line put raw into a
  // sentence leaves a hole where its subject should be.
  test("the blank line one dump has is named in words", () => {
    const difference = compare(
      lines("the left schema", 'CREATE TABLE "a" ();\n\nCREATE TABLE "b" ();\n'),
      lines("the right schema", 'CREATE TABLE "a" ();\nCREATE TABLE "b" ();\n'),
    );

    expect(difference?.headline).toContain("first (blank line)");
    expect(difference?.lines[0]).toBe(
      'they part at line 2: the left schema has (blank line), the right schema has `CREATE TABLE "b" ();`',
    );
  });

  // A comparison reading each unit as its trimmed text would call these two
  // equal, and the indentation pg_dump writes is where a column definition
  // lives.
  test("whitespace inside a statement is still part of it", () => {
    const difference = compare(
      lines("the left schema", 'CREATE TABLE "a" (\n  id int\n);\n'),
      lines("the right schema", 'CREATE TABLE "a" (\nid int\n);\n'),
    );

    expect(difference?.lines).toEqual([
      "they part at line 2: the left schema has `  id int`, the right schema has `id int`",
      "only in the left schema:   id int",
      "only in the right schema: id int",
    ]);
  });

  test("a line one schema does not have is named, on the side that has it", () => {
    const difference = compare(left, lines("the right schema", 'CREATE TABLE "a" ();\n'));

    expect(difference?.lines).toEqual([
      'they part at line 2: the left schema has `CREATE TABLE "b" ();`, the right schema has (blank line)',
      'only in the left schema: CREATE TABLE "b" ();',
    ]);
    expect(difference?.headline).toContain("the left schema alone has 1 line");
  });

  // The producer says what a unit is called, because the two halves of a
  // database are not compared in the same thing. A count of "lines" over rows
  // that each span several would be the diagnostic repeating the mistake the
  // unit exists to prevent.
  test("the count is of whatever the producer cut the dump into", () => {
    /** A data dump's units, which the replay gate cuts per row rather than per line. */
    const perRow = (of: string, ...units: string[]): Dump => ({ of, each: "row", units });
    const difference = compare(
      perRow("the data before", "INSERT INTO t VALUES (1, 'A\nB');"),
      perRow("the data after"),
    );

    expect(difference?.headline).toContain("the data before alone has 1 row");
    expect(difference?.lines).toEqual([
      "they part at row 1: the data before has `INSERT INTO t VALUES (1, 'A\nB');`, the data after has nothing — the data after ends here",
      "only in the data before: INSERT INTO t VALUES (1, 'A\nB');",
    ]);
  });
});

/**
 * The cleanup a gate does on its way out, driven against a connection that
 * cannot carry it. A closed client is the deterministic form of the thing that
 * happens for real — the server going away mid-run, the backend terminated,
 * the container stopped — because a killed connection is reconnected under us
 * often enough that a test built on one grades the reconnect instead.
 */
describe("giving up the database a gate built", () => {
  async function unusable(): Promise<SQL> {
    const server = new SQL(SERVER);
    await server.unsafe("select 1");
    await server.close();
    return server;
  }

  test("a drop that cannot run does not become the error the run reports", async () => {
    const server = await unusable();
    using log = capturedLog();

    // The shape the gates use it in. `boom` is the failure the author has to
    // read; a `finally` that throws would replace it with one about cleanup.
    const surfaced = await (async () => {
      try {
        throw new Error("boom: the migration that would not apply");
      } finally {
        await discard(server, "backfill_0123456789abcdef");
      }
    })().then(
      () => "no error at all",
      (thrown: unknown) => (thrown instanceof Error ? thrown.message : String(thrown)),
    );

    expect(surfaced).toBe("boom: the migration that would not apply");
    expect(log.lines.length).toBe(1);
    expect(log.lines[0]).toContain("::notice::could not drop backfill_0123456789abcdef");
  });

  test("the database it could not drop is named as reclaimed, not lost", async () => {
    const server = await unusable();
    using log = capturedLog();

    await discard(server, "upgrade_path_fedcba9876543210");

    expect(log.lines.join("\n")).toContain(
      "drops it by the same derived name before it creates one",
    );
  });
});
