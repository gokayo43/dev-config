/**
 * What a case makes outside the folder its fixtures lie in, observed from
 * outside: `tests/spawned-run.ts`. The servers and the Docker daemon are the
 * ones the suites make these things on, since what is graded is what is left
 * there.
 */
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { SQL } from "bun";

import { record } from "../.github/actions/_lib/gate.ts";
import { docker } from "./dev-server-fixture.ts";
import { SERVER } from "./postgres.ts";
import { MYSQL_URL } from "./request-timing-servers.ts";
import { fixturesIn, holding, imported, killed, runs, waiting } from "./spawned-run.ts";
import { materialise } from "./tree.ts";

/** Whether the server at `url` holds a database called `name`. */
async function holds(url: string, name: string): Promise<boolean> {
  await using server = new SQL(url, { max: 1, allowPublicKeyRetrieval: true });
  const found: unknown[] = await server.unsafe(
    url.startsWith("mysql")
      ? `select 1 from information_schema.schemata where schema_name = '${name}'`
      : `select 1 from pg_database where datname = '${name}'`,
  );
  return found.length > 0;
}

/** Everything a killed run said it made, by whether it is still there. */
async function there(line: string): Promise<Record<string, boolean>> {
  const { folder, postgres, mysql, label } = record(JSON.parse(line));
  const labelled = await docker("ps", "--all", "--quiet", "--filter", `label=${String(label)}`);
  return {
    folder: existsSync(String(folder)),
    postgres: await holds(SERVER, String(postgres)),
    mysql: await holds(MYSQL_URL, String(mysql)),
    container: labelled !== "",
  };
}

const NEXT = holding(`await using _repo = await materialise({ "a.txt": "a" });`);

describe("what a run makes outside the folder", () => {
  // The likeliest wrong implementation removes it on disposal alone, which a
  // killed run never reaches. The run that clears is given no server's address,
  // as a run of a file that needs no server may have none.
  test("is gone after the next run where the run is killed, whatever file the next one runs", async () => {
    await using repo = await materialise({
      "killed.test.ts": waiting(
        `const { root: folder } = await outside();
  await Bun.write(folder + "/a.txt", "a");
  const database = await emptyDatabase("killed");
  const other = await scratchDatabase();
  const label = REGISTRY_LABEL + "=" + (await testRegistry()).dir;
  await docker("create", "--label", label, POSTGRES);
  const named = (url) => new URL(url).pathname.slice(1);`,
        "JSON.stringify({ folder, postgres: named(database.url), mysql: named(other.url), label })",
        imported("outside", "tree.ts"),
        imported("emptyDatabase", "postgres.ts"),
        imported("scratchDatabase", "request-timing-servers.ts"),
        imported("docker, POSTGRES, testRegistry", "dev-server-fixture.ts"),
        imported("REGISTRY_LABEL", "../dev-server-derive.ts"),
      ),
      "next.test.ts": NEXT,
    });
    const folder = join(repo.root, "fixtures");

    const made = await killed(folder, join(repo.root, "killed.test.ts"));
    expect(await there(made)).toEqual({
      folder: true,
      postgres: true,
      mysql: true,
      container: true,
    });

    const { code, said } = await runs(folder, [join(repo.root, "next.test.ts")], {
      env: { TEST_DATABASE_URL: undefined, TEST_MYSQL_URL: undefined, TEST_REDIS_URL: undefined },
    });

    expect(code, said).toBe(0);
    expect(await there(made)).toEqual({
      folder: false,
      postgres: false,
      mysql: false,
      container: false,
    });
    expect(await fixturesIn(folder)).toEqual([]);
  });

  // The wrong implementation reads the folder alone at the end, where neither
  // of these lies.
  test("turns the run red where a case forgets it, by the name it has there", async () => {
    await using repo = await materialise({
      "forgetful.test.ts": holding(
        `const { root } = await outside();
  await emptyDatabase("forgotten");
  console.log("folder " + root);`,
        imported("outside", "tree.ts"),
        imported("emptyDatabase", "postgres.ts"),
      ),
      "next.test.ts": NEXT,
    });
    const folder = join(repo.root, "fixtures");

    const { code, said } = await runs(folder, [join(repo.root, "forgetful.test.ts")]);

    const root = /^folder (.*)$/mu.exec(said)?.[1] ?? "";
    expect(said).toContain("1 pass");
    expect(said).toMatch(
      new RegExp(
        `this run left forgetful-0 \\(the folder ${basename(root)}\\), forgetful-1 \\(the Postgres database forgotten_\\d+_0\\),`,
        "u",
      ),
    );
    expect(code).toBe(1);

    expect((await runs(folder, [join(repo.root, "next.test.ts")])).code).toBe(0);
    expect(existsSync(root)).toBe(false);
  });

  /** A run after one that was killed with a database on record at `url`. */
  async function after(url: string): Promise<{ code: number; said: string; left: string }> {
    await using repo = await materialise({
      "killed.test.ts": waiting(
        `await recorded("Postgres database", ${JSON.stringify(url)}, "killed_1");`,
        `"made"`,
        imported("recorded", "leftovers.ts"),
      ),
      "next.test.ts": NEXT,
    });
    const folder = join(repo.root, "fixtures");
    await killed(folder, join(repo.root, "killed.test.ts"));
    const ran = await runs(folder, [join(repo.root, "next.test.ts")]);
    const left = await runs(folder, [join(repo.root, "next.test.ts")]);
    return { ...ran, left: left.said };
  }

  // A throwaway server that was stopped took its databases with it. The wrong
  // implementation refuses every later run in the checkout over one of them.
  test("on a server that is there no more costs the next run a line, and a later one nothing", async () => {
    const { code, said, left } = await after("postgres://nobody:secret@127.0.0.1:1/none");

    expect(code, said).toBe(0);
    expect(said).toContain(
      "an earlier run left the Postgres database killed_1 on 127.0.0.1:1, where no server answers now",
    );
    expect(left).not.toContain("killed_1");
  });

  // The wrong implementation takes every failure for that one, and forgets a
  // database that is still there.
  test("on a server that will not remove it stays on record, and refuses the run", async () => {
    const url = new URL(SERVER);
    url.password = "not the password";
    const { code, said, left } = await after(url.href);

    expect(code).toBe(1);
    expect(said).toContain(
      "an earlier run left the Postgres database killed_1, and it could not be removed: remove it by hand, and then ",
    );
    expect(left).toContain("killed_1");
  });
});
