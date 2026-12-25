import { describe, expect, test } from "bun:test";
import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";

import { baseLineages, onTheBaseLineage } from "../.github/actions/db-gate/base-lineage.ts";

import { containing } from "./matchers.ts";
import { lineage, type Migration } from "./lineage.ts";
import { git, history, IDENTITY, type Tree, under } from "./tree.ts";

/**
 * What the base ref carried, read out of real git history, and putting a
 * checkout back onto it. Nothing here needs a migrator or a database: that the
 * replay asks, and refuses with what it is told, is `replay.test.ts`'s.
 */

const CREATES_THING: Migration = { tag: "0000_thing", when: 1_000, sql: "-- thing\n" };
const REWRITES_THING: Migration = { ...CREATES_THING, sql: "-- thing, edited\n" };
const ADDS_SLUG: Migration = { tag: "0001_slug", when: 2_000, sql: "-- slug\n" };
const CREATES_NOTE: Migration = { tag: "0000_note", when: 1_500, sql: "-- note\n" };

/** What the project at `project` is told about the commit before the last. */
async function asked(
  base: Tree,
  head: Tree,
  project = "",
): Promise<{ readonly dirs: string[]; readonly refused: string[] }> {
  await using repo = await history(base, head);
  const { lineages, problems } = await baseLineages(join(repo.root, project), repo.revs[0] ?? "");
  return { dirs: lineages.map(({ dir }) => dir), refused: problems.map(({ message }) => message) };
}

describe("the lineages a base ref carried", () => {
  test("are read from the base ref, with the files they had there", async () => {
    await using repo = await history(
      { ...lineage("db/thing", CREATES_THING), ...lineage("db/note", CREATES_NOTE) },
      { ...lineage("db/thing", REWRITES_THING, ADDS_SLUG), ...lineage("db/note", CREATES_NOTE) },
    );
    const { lineages, problems } = await baseLineages(repo.root, repo.revs[0] ?? "");

    expect(problems).toEqual([]);
    expect(lineages.map(({ dir }) => dir)).toEqual(["db/note", "db/thing"]);
    expect(lineages[1]?.files.map(({ path }) => path)).toEqual([
      "0000_thing.sql",
      "meta/_journal.json",
    ]);
    expect(lineages[1]?.files[0]?.text).toBe(CREATES_THING.sql);
  });

  test("a base ref with none, and a project this branch adds, have none", async () => {
    const drizzle = lineage("drizzle", CREATES_THING);
    expect(await asked({ "index.ts": "" }, { "index.ts": "", ...drizzle })).toEqual({
      dirs: [],
      refused: [],
    });
    // The directory did not exist at the base ref because the project is new
    // here. Nothing moved into it, so nothing is stranded.
    const web = under("apps/web", { "index.ts": "export {};\n" });
    expect(await asked(web, { ...web, ...under("apps/api", drizzle) }, "apps/api")).toEqual({
      dirs: [],
      refused: [],
    });
  });

  test("deleting one of two is refused", async () => {
    const thing = lineage("db/thing", CREATES_THING);
    const { refused } = await asked({ ...thing, ...lineage("db/note", CREATES_NOTE) }, thing);

    expect(refused).toEqual([
      containing("carries the migration lineage db/note and this tree does not"),
    ]);
  });

  // The project itself moved, so the directory the gate was pointed at did not
  // exist at the base ref. Its lineage is one path over, and every database
  // built from it is stranded, the same as by a moved lineage.
  test("a project that moved takes its lineage with it, and is refused", async () => {
    const { refused } = await asked(
      under("apps/api", lineage("drizzle", CREATES_THING)),
      under("apps/backend", lineage("drizzle", REWRITES_THING)),
      "apps/backend",
    );

    expect(refused).toEqual([
      containing("apps/backend/drizzle/meta/_journal.json was apps/api/drizzle/meta/_journal.json"),
    ]);
    expect(refused[0]).toContain("strands every database");
  });

  // A lineage is replayed by replacing its directory, so the project root being
  // one would mean replacing the checkout.
  test("one at the project root is refused", async () => {
    const { refused } = await asked(
      lineage(".", CREATES_THING),
      lineage(".", CREATES_THING, ADDS_SLUG),
    );

    expect(refused).toEqual([containing("the project root is itself a migration lineage")]);
  });

  // The replacing reaches the branch's tree, so a lineage only this branch
  // carries counts as well: it is not in the base ref's set, and replacing `db`
  // would take it with it.
  test.each([
    ["at the base ref too", true],
    ["in this branch alone", false],
  ])("one inside another is refused when it is there %s", async (_where, atBase) => {
    const outer = lineage("db", CREATES_THING);
    const both = { ...outer, ...lineage("db/note", CREATES_NOTE) };
    const { refused } = await asked(atBase ? both : outer, both);

    expect(refused).toEqual([containing("the migration lineage db/note is inside the lineage db")]);
  });

  // A tree entry may be named anything `git mktree` will write — git only warns
  // about `..` — and these paths become files. One that escapes the lineage
  // directory is not part of a lineage, and the restore would not put it back.
  test("a base tree naming a file outside the lineage is refused", async () => {
    await using repo = await history(lineage("drizzle", CREATES_THING));
    const escaped = await gitFed(repo.root, ["hash-object", "-w", "--stdin"], "escaped\n");
    const journal = await gitFed(repo.root, ["hash-object", "-w", "--stdin"], '{"entries":[]}');
    const meta = await gitFed(repo.root, ["mktree"], `100644 blob ${journal}\t_journal.json\n`);
    const drizzle = await gitFed(
      repo.root,
      ["mktree"],
      `040000 tree ${meta}\tmeta\n100644 blob ${escaped}\t..\n`,
    );
    const top = await gitFed(repo.root, ["mktree"], `040000 tree ${drizzle}\tdrizzle\n`);
    const crafted = await git(repo.root, [...IDENTITY, "commit-tree", top, "-m", "crafted"]);

    await expect(baseLineages(repo.root, crafted.trim())).rejects.toThrow(
      "which is outside drizzle",
    );
  });
});

describe("a restore that cannot run", () => {
  // A migrator that leaves the tree unwritable is one shape of it. The copy of
  // the branch's files has to outlive the run that could not put them back, since
  // it is the only one there is, and the replay's own failure has to survive the
  // restore's: it is what the author reads first, and nothing else reports it.
  test.each([
    ["finished", false],
    ["failed", true],
  ])("keeps the copy and says where, after a replay that %s", async (_how, fails) => {
    await using repo = await history(
      lineage("drizzle", CREATES_THING),
      lineage("drizzle", CREATES_THING, ADDS_SLUG),
    );
    const { lineages } = await baseLineages(repo.root, repo.revs[0] ?? "");

    const refused = await onTheBaseLineage(repo.root, lineages, async () => {
      await chmod(repo.root, 0o500);
      if (fails) throw new Error("the statement that would not apply");
    }).then(
      () => "nothing was refused",
      (error: unknown) => String(error),
    );
    await chmod(repo.root, 0o700);

    expect(refused).toContain("could not be put back");
    expect(refused.includes("already failed: Error: the statement that would not apply")).toBe(
      fails,
    );
    const copy = /the only copy is (\S+?),/u.exec(refused)?.[1] ?? "";
    expect(await Bun.file(join(copy, `drizzle/${ADDS_SLUG.tag}.sql`)).text()).toBe(ADDS_SLUG.sql);

    await rm(copy, { recursive: true });
  });
});

/** git with something on stdin, for the plumbing that builds a tree by hand. */
async function gitFed(cwd: string, args: readonly string[], stdin: string): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) {
    throw new Error(`git ${args.join(" ")}: ${await new Response(proc.stderr).text()}`);
  }
  return stdout.trim();
}
