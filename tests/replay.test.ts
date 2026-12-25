import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { SQL } from "bun";

import type { Event, Verdict } from "../.github/actions/_lib/gate.ts";
import { rows } from "../.github/actions/db-gate/database.ts";
import { replayGate, unaccountedFor, upgradeDatabase } from "../.github/actions/db-gate/replay.ts";

import { containing } from "./matchers.ts";
import { dropped, emptyDatabase, onServer, SERVER } from "./postgres.ts";
import { lineage, type Migration, migratesFrom, scripted } from "./lineage.ts";
import { git, history, type Repo } from "./tree.ts";

/**
 * A real Postgres, because the property under test is what a database ends up
 * holding: an upgrade that reaches a different schema from a rebuild is a fact
 * about two databases, and nothing short of two of them can report it. PGlite
 * cannot stand in — the gate builds the upgrade path in a second database on
 * the same server, and PGlite has no second database.
 *
 * Every repo in the suite is a real git repository with a real migrator, so
 * what the gate reads is a history and a lineage rather than a description of
 * one. A case drops the database the gate builds for it, for the run that is
 * killed inside the gate. The gate drops it too, and the case about that looks
 * before anything here has: a suite that only tidied up after it would be the
 * reason nobody noticed it had stopped.
 *
 * Every name this suite puts on the server carries the process it came from, and
 * the gate's own carries the checkout it is replaying — so a second run of this
 * suite against the same Postgres, which is what two worktrees under review
 * produce, shares nothing with the first.
 */

const JOURNALLED = new URL("./journalled-migrator.ts", import.meta.url).pathname;
const REPLAYING = new URL("./replaying-migrator.ts", import.meta.url).pathname;

async function exists(database: string): Promise<boolean> {
  const server = new SQL(SERVER);
  const found = await rows(server, `select 1 from pg_database where datname = '${database}'`);
  await server.close();
  return found.length > 0;
}

const THING = { tag: "0000_thing", when: 1_000 } as const;
const SLUG = { tag: "0001_slug", when: 2_000 } as const;
const OTHER = { tag: "0002_other", when: 3_000 } as const;

const CREATES_THING: Migration = {
  ...THING,
  sql: `CREATE TABLE "thing" (\n\t"id" integer PRIMARY KEY NOT NULL,\n\t"name" text NOT NULL\n);\n`,
};

/** The same change as ADDS_SLUG, made by editing the migration that already created the table. */
const CREATES_THING_WITH_SLUG: Migration = {
  ...THING,
  sql: `CREATE TABLE "thing" (\n\t"id" integer PRIMARY KEY NOT NULL,\n\t"name" text NOT NULL,\n\t"slug" text\n);\n`,
};

const ADDS_SLUG: Migration = { ...SLUG, sql: `ALTER TABLE "thing" ADD COLUMN "slug" text;\n` };

const CREATES_OTHER: Migration = {
  ...OTHER,
  sql: `CREATE TABLE "other" (\n\t"id" integer PRIMARY KEY NOT NULL\n);\n`,
};

/** A second lineage's own table, for the cases about more than one of them. */
const CREATES_NOTE: Migration = {
  tag: "0000_note",
  when: 1_500,
  sql: `CREATE TABLE "note" (\n\t"id" integer PRIMARY KEY NOT NULL\n);\n`,
};

/** What a push of this branch tells the gate: the tip it had before. */
function pushedOver(rev: string): Event {
  return { baseRef: "", before: rev };
}

/**
 * No semantic fixtures anywhere in this suite: they are graded in
 * `semantic-fixtures.test.ts`, and what is under test here is the replay they
 * ride on. What the gate reads out of git alone is `base-lineage.test.ts`'s, and
 * one case here of each answer holds that the gate acts on it.
 */
async function replay(repo: Repo, upgrade: Event | undefined): Promise<Verdict> {
  await using _built = await dropped(upgradeDatabase(repo.root));
  return await gated(repo.root, upgrade);
}

/** The gate alone, for the case about the database it builds and whether it drops it. */
async function gated(root: string, upgrade: Event | undefined): Promise<Verdict> {
  await using declared = await emptyDatabase("replay");
  return await replayGate({ root, url: declared.url, upgrade, fixtures: "" });
}

/** What the gate threw, as the text a case can read. A rejection is the diagnostic here. */
async function refusal(replaying: Promise<Verdict>): Promise<string> {
  return await replaying.then(
    () => "the gate returned a verdict instead of refusing",
    (error: unknown) => String(error),
  );
}

function messages({ problems }: Verdict): string[] {
  return problems.map(({ message }) => message);
}

/**
 * A repo whose lineages each keep their own journal — the shape a repo with
 * more than one has to be in, since one journal table for two lineages is one
 * high-water mark for both.
 */
const PER_SCHEMA = new URL("./schema-migrator.ts", import.meta.url).pathname;

describe("a lineage this branch stops migrating", () => {
  // `extra`'s one clock is a clock `drizzle` has too. A set of clocks read from
  // every journal at once would account for `extra` by it, on a branch that has
  // stopped migrating `extra` and so strands every deployed database carrying it.
  test("is refused, though the other lineage has its clock", async () => {
    const extra = lineage("extra", { ...CREATES_NOTE, when: THING.when });
    const drizzle = lineage("drizzle", CREATES_THING, ADDS_SLUG);
    await using repo = await history(
      { ...scripted(`bun run ${PER_SCHEMA} ./drizzle ./extra`), ...drizzle, ...extra },
      // db:migrate stops naming ./extra. The directory is still here, and a
      // database deployed from the base ref still holds what it built.
      { ...scripted(`bun run ${PER_SCHEMA} ./drizzle`), ...drizzle, ...extra },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([containing("extra is in")]);
    expect(messages(verdict)[0]).toContain("never applied it");
  });

  /** What no journal accounts for, of lineages and journals given as their clocks. */
  const unaccounted = (asked: Record<string, number[]>, ...journals: number[][]): string[] =>
    unaccountedFor(
      Object.entries(asked).map(([dir, clocks]) => ({ dir, clocks })),
      journals.map((clocks) => new Set(clocks)),
    );

  // The first row kills one pass that takes any journal holding a lineage's
  // clocks: it spends `extra`'s on `drizzle`, and refuses `extra`, which the
  // branch migrates. The second kills a match on equal clocks alone, and the
  // third one that lets a journal vouch twice.
  test.each<[string, Record<string, number[]>, number[][], string[]]>([
    ["its own, met after a longer one", { drizzle: [1], extra: [1, 2] }, [[1, 2], [1]], []],
    ["one with clocks the base ref never had", { drizzle: [1] }, [[1, 2]], []],
    [
      "only one another lineage is matched to",
      { drizzle: [1, 2], extra: [1] },
      [[1, 2]],
      ["extra"],
    ],
    ["none, having no migrations to strand", { drizzle: [] }, [], []],
  ])("a lineage whose journal is %s", (_which, asked, journals, stranded) => {
    expect(unaccounted(asked, ...journals)).toEqual(stranded);
  });

  // The other side of the same rule: both lineages still named, each with its
  // own journal, is the repo that is fine — and a matcher that refused whenever
  // two clocks collided would have broken it.
  test("two lineages a branch still migrates are both accounted for", async () => {
    const tree = {
      ...scripted(`bun run ${PER_SCHEMA} ./drizzle ./extra`),
      ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      ...lineage("extra", { ...CREATES_NOTE, when: 1_000 }),
    };
    await using repo = await history(tree, tree);

    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));
    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toContain("reaches the same schema");
  });
});

describe("replay gate", () => {
  test("a history that rebuilds the schema from empty, twice, passes", async () => {
    await using repo = await history({
      ...migratesFrom(JOURNALLED, "drizzle"),
      ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
    });
    const verdict = await replay(repo, undefined);

    expect(messages(verdict)).toEqual([]);
    expect(verdict.log).toBeUndefined();
    expect(verdict.note).toContain("a second replay leaves it identical");
  });

  // The shape the whole gate leads with: a migration that only applies to a
  // database that has already been migrated. It succeeded where it was written,
  // against a table an earlier migration has since dropped, and aborts the
  // first time the history runs onto nothing.
  test("a history that cannot rebuild from empty says which replay failed", async () => {
    await using repo = await history({
      ...migratesFrom(JOURNALLED, "drizzle"),
      ...lineage(
        "drizzle",
        CREATES_THING,
        { ...SLUG, sql: `DROP TABLE "thing" CASCADE;\n` },
        { ...OTHER, sql: `ALTER TABLE "thing" DROP CONSTRAINT "thing_pkey";\n` },
      ),
    });

    const refused = await refusal(replay(repo, undefined));

    expect(refused).toContain("failed replaying the history from empty");
    expect(refused).toContain("aborts here and nowhere else");
  });

  // A runner with no journal applies every file on every run, and an unnamed
  // ADD CHECK is the shape that neither errors nor lands twice in the same
  // place: the second replay leaves a second constraint. An exit code says
  // nothing about it, which is the whole reason the dump is what is compared.
  test("a second replay that changes the schema is refused", async () => {
    await using repo = await history({
      ...migratesFrom(REPLAYING, "drizzle"),
      ...lineage("drizzle", {
        ...THING,
        sql: `CREATE TABLE IF NOT EXISTS "thing" ("id" integer);\nALTER TABLE "thing" ADD CHECK ("id" > 0);\n`,
      }),
    });
    const verdict = await replay(repo, undefined);

    expect(messages(verdict)).toEqual([
      containing("replaying the migrations a second time changed the schema"),
    ]);
    expect(verdict.note).toBeUndefined();
    expect(verdict.log).toContain("thing_id_check1");
  });

  // Green on a tree whose rewritten migration the upgrade path would refuse, so
  // what this asserts is that the upgrade path did not run — which no query
  // could tell afterwards, since the gate drops the database it builds.
  test("the upgrade path is not replayed unless it is asked for", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING_WITH_SLUG) },
    );
    const verdict = await replay(repo, undefined);

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toBe(
      "replay: the migrations rebuild the schema from empty, and a second replay leaves it identical",
    );
  });

  test("a forward migration reaches the schema a fresh database gets", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([]);
    expect(verdict.log).toBeUndefined();
    expect(verdict.note).toContain("reaches the same schema");
    expect(verdict.note).toContain("drizzle");
  });

  // The same column, added by editing the migration that had already been
  // applied. The migrator recognises an applied migration by the journal's
  // clock alone, so a deployed database never sees the edit.
  test("rewriting an applied migration is refused", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING_WITH_SLUG) },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([
      containing("does not reach the schema this branch builds from empty"),
    ]);
    expect(messages(verdict)[0]).toContain("put the change in a new migration");
    expect(verdict.note).toBeUndefined();
    expect(verdict.log).toContain("slug");
  });

  // A migration whose journal clock sits behind one the base ref had already
  // applied — what rebasing a branch's generated migration under another's
  // produces. Nothing errors: it is simply never applied anywhere but on a
  // fresh database.
  test("a migration inserted behind an applied one is refused", async () => {
    await using repo = await history(
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, CREATES_OTHER),
      },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG, CREATES_OTHER),
      },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([
      containing("does not reach the schema this branch builds from empty"),
    ]);
    expect(verdict.log).toContain("slug");
  });

  // The lineage the base ref names is the one that has to be replayed. Reading
  // the branch's directories instead would find `migrations`, fail to match it
  // against anything at the base ref, and pass on the strength of a lineage
  // nobody looked for — with the rewritten migration inside it.
  test("relocating a lineage is refused, rewrite and all", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "migrations"),
        ...lineage("migrations", CREATES_THING_WITH_SLUG),
      },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([
      containing("carries the migration lineage drizzle and this tree does not"),
    ]);
    expect(messages(verdict)[0]).toContain("strands every database");
  });

  // The other half of that rule: a lineage the base ref never had is this
  // branch's own, and replaying it from empty is exactly what a deploy does
  // with it. Nothing is swapped, and the gate still holds the pair.
  test("a lineage the base ref never had is replayed from empty", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "db/thing"), ...lineage("db/thing", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "db/thing", "db/note"),
        ...lineage("db/thing", CREATES_THING),
        ...lineage("db/note", CREATES_NOTE),
      },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toContain("reaches the same schema");
  });

  test("the database the gate builds is gone whichever way it went", async () => {
    await using converges = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );
    await using _converges = await dropped(upgradeDatabase(converges.root));
    await gated(converges.root, pushedOver(converges.revs[0] ?? ""));
    expect(await exists(upgradeDatabase(converges.root))).toBe(false);

    await using diverges = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING_WITH_SLUG) },
    );
    await using _diverges = await dropped(upgradeDatabase(diverges.root));
    await gated(diverges.root, pushedOver(diverges.revs[0] ?? ""));
    expect(await exists(upgradeDatabase(diverges.root))).toBe(false);
  });

  // Two worktrees of one repo under review is two runs of this gate against one
  // Postgres, which is what a review pipeline produces. Driven at once rather
  // than in sequence, because the collision is one run's `drop ... with (force)`
  // landing while the other is migrating into that database: a sequential pair
  // shares the name and never notices.
  test("two checkouts replaying at once do not drop each other's database", async () => {
    const tree = [
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING, ADDS_SLUG) },
    ];
    await using one = await history(...tree);
    await using other = await history(...tree);

    const verdicts = await Promise.all(
      [one, other].map(async (repo) => await replay(repo, pushedOver(repo.revs[0] ?? ""))),
    );

    expect(verdicts.map(messages)).toEqual([[], []]);
    for (const verdict of verdicts) expect(verdict.note).toContain("reaches the same schema");
    expect(upgradeDatabase(one.root)).not.toBe(upgradeDatabase(other.root));
  });

  // What a run killed between the create and the drop leaves behind. The next
  // run makes its own room rather than failing with a 42P04 about a database
  // whose name the author never chose — which is also what the name being
  // derived from the checkout rather than from a clock is for: this is the same
  // checkout, so this is the same name.
  test("a database left by a killed run does not fail the next one", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );
    await using _left = await dropped(upgradeDatabase(repo.root));
    await onServer([`create database "${upgradeDatabase(repo.root)}"`]);

    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toContain("reaches the same schema");
  });

  test("a pull request upgrades from where the branch left the base", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );
    await git(repo.root, ["update-ref", "refs/remotes/origin/main", repo.revs[0] ?? ""]);

    const verdict = await replay(repo, { baseRef: "main", before: "" });

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toContain((repo.revs[0] ?? "").slice(0, 7));
  });

  // No `before` and no base ref is a merge queue or a workflow_dispatch: the
  // parent commit is the same statement about what is deployed.
  test("with no event to read, the parent commit is the base", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING_WITH_SLUG) },
    );
    const verdict = await replay(repo, { baseRef: "", before: "" });

    expect(messages(verdict)).toEqual([
      containing("does not reach the schema this branch builds from empty"),
    ]);
  });

  test("a first commit has nothing to upgrade from", async () => {
    await using repo = await history({
      ...migratesFrom(JOURNALLED, "drizzle"),
      ...lineage("drizzle", CREATES_THING),
    });
    const verdict = await replay(repo, { baseRef: "", before: "" });

    expect(messages(verdict)).toEqual([]);
    expect(verdict.note).toContain("no earlier commit to upgrade from");
  });

  // A lineage the base ref carried, still on disk, and no longer named by the
  // script that migrates. Both halves skip it, so the schemas match — while a
  // database deployed from the base ref keeps everything it built.
  test("a base lineage this branch stopped migrating is refused", async () => {
    await using repo = await history(
      {
        ...migratesFrom(JOURNALLED, "db/thing", "db/note"),
        ...lineage("db/thing", CREATES_THING),
        ...lineage("db/note", CREATES_NOTE),
      },
      {
        ...migratesFrom(JOURNALLED, "db/thing"),
        ...lineage("db/thing", CREATES_THING),
        ...lineage("db/note", CREATES_NOTE),
      },
    );
    const verdict = await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(messages(verdict)).toEqual([containing("db/note is in")]);
    expect(messages(verdict)[0]).toContain("never applied it");
  });

  // The first replay succeeded, so blaming a migration that "only applies to an
  // already-migrated database" would be the exact inverse of what happened.
  test("the second replay's failure is not the first replay's diagnosis", async () => {
    await using repo = await history({
      ...migratesFrom(REPLAYING, "drizzle"),
      ...lineage("drizzle", { ...THING, sql: `CREATE TABLE "thing" ("id" integer);\n` }),
    });

    const refused = await refusal(replay(repo, undefined));

    expect(refused).toContain("failed on its second run");
    expect(refused).toContain("having just succeeded on the first");
    expect(refused).not.toContain("aborts here and nowhere else");
  });

  // The base replay runs the base ref's files, so a statement that fails there
  // is that commit's. Saying "which statement did not apply" and leaving it
  // there would send the author looking through migrations they just wrote.
  test("a failure in the base replay says whose migration it was", async () => {
    const broken = { ...SLUG, sql: `ALTER TABLE "missing" ADD COLUMN "x" text;\n` };
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING, broken) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );

    const refused = await refusal(replay(repo, pushedOver(repo.revs[0] ?? "")));

    expect(refused).toContain("failed replaying");
    expect(refused).toContain("rather than this branch's");
    expect(await git(repo.root, ["status", "--porcelain"])).toBe("");
  });

  // The one way this gate could pass by having been given nothing: a checkout
  // with no history reads as a repo with no base ref.
  test("a shallow checkout is refused rather than skipped", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      {
        ...migratesFrom(JOURNALLED, "drizzle"),
        ...lineage("drizzle", CREATES_THING, ADDS_SLUG),
      },
    );
    const shallow = join(repo.root, "shallow");
    await git(repo.root, ["clone", "--quiet", "--depth", "1", `file://${repo.root}`, shallow]);

    await using declared = await emptyDatabase("replay");
    const refused = await refusal(
      replayGate({
        root: shallow,
        url: declared.url,
        upgrade: { baseRef: "", before: "" },
        fixtures: "",
      }),
    );

    expect(refused).toContain("the checkout is shallow");
  });

  // The tree the later steps of the gate — the boot, the fuzzer — run against has
  // to be the one the branch committed, whichever way the comparison went.
  test("the working tree is the branch's own again afterwards", async () => {
    await using repo = await history(
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING) },
      { ...migratesFrom(JOURNALLED, "drizzle"), ...lineage("drizzle", CREATES_THING_WITH_SLUG) },
    );

    await replay(repo, pushedOver(repo.revs[0] ?? ""));

    expect(await git(repo.root, ["status", "--porcelain"])).toBe("");
    expect(await Bun.file(join(repo.root, `drizzle/${THING.tag}.sql`)).text()).toBe(
      CREATES_THING_WITH_SLUG.sql,
    );
  });
});
