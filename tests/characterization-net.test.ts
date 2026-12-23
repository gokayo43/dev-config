/**
 * The characterization-net harness, driven over a fixture net whose app the
 * case controls.
 *
 * Every discipline the module claims is attacked here by the run that would
 * pass if it were absent: a re-baseline that wrote the raw capture, a
 * comparison against committed bytes, a rewrite that touched an unchanged file,
 * an overwrite nobody blessed, a golden that pinned a body without its status,
 * a fixture whose case was deleted, and a shard split that is not a function of
 * the case list.
 */
import { describe, expect, test } from "bun:test";
import { readFile, stat, writeFile } from "node:fs/promises";

import { assertNet, type Net, type Rebaseline, rebaselineNet } from "../characterization-net.ts";
import { containing } from "./matchers.ts";
import { type Fixture, owning, scratch } from "./tree.ts";

/** What the fixture app is doing right now — the half a case changes to make behaviour move. */
interface World {
  readonly status: number;
  readonly greeting: string;
}

const CASES = ["alpha", "beta", "gamma", "delta", "epsilon"];

/** The volatile field every capture carries and every golden must not. */
const VOLATILE = "at";

const SETTLED = "<when>";

/**
 * A net over five cases, whose app answers out of `world` and whose normaliser
 * replaces the one field that would differ between two runs a millisecond apart.
 */
/** What the fixture app answers with, including the one field two runs disagree about. */
interface Answer {
  readonly greeting: string;
  readonly name: string;
  readonly [VOLATILE]: number | string;
}

function netOver(
  dir: string,
  world: () => World,
  cases: readonly string[] = CASES,
): Net<string, Answer> {
  return {
    cases,
    dir,
    nameOf: (subject) => subject,
    capture: async (subject) => {
      const { status, greeting } = world();
      return await Promise.resolve({
        status,
        body: { greeting, name: subject, [VOLATILE]: Date.now() },
      });
    },
    // Typed all the way through, which is the point of the body being a type
    // parameter: a consuming repo's normaliser narrows nothing and casts nothing.
    normalize: ({ status, body }) => ({ status, body: { ...body, [VOLATILE]: SETTLED } }),
  };
}

const CALM: World = { status: 200, greeting: "hello" };

async function golden(dir: string, name: string): Promise<string> {
  return await readFile(`${dir}/${name}.json`, "utf8");
}

/** A net recorded once, which is where every case below starts. */
async function recorded(world: World = CALM): Promise<{ report: Rebaseline } & Fixture> {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await scratch());
  const report = await rebaselineNet(netOver(root, () => world));
  return owning(making, { root, report });
}

describe("recording a net", () => {
  test("a first run creates every golden and needs no blessing", async () => {
    await using held = await recorded();
    expect(held.report.failures).toEqual([]);
    expect(held.report.wrote).toEqual(CASES);
  });

  // The one build path, seen from outside: what a re-baseline puts on disk is
  // what the asserting path would compare, normaliser and all. A re-baseline
  // that wrote the raw capture would leave a real timestamp here.
  test("what it writes is what the assert path compares", async () => {
    await using held = await recorded();
    expect(await golden(held.root, "alpha")).toContain(`"${VOLATILE}": "${SETTLED}"`);
  });

  test("and the run it recorded then passes", async () => {
    await using held = await recorded();
    const report = await assertNet(netOver(held.root, () => CALM));
    expect(report.failures).toEqual([]);
    expect(report.ran).toEqual(CASES);
  });
});

describe("what the net refuses", () => {
  test("a case with no golden fails rather than passing quietly", async () => {
    await using held = await recorded();
    const report = await assertNet(netOver(held.root, () => CALM, [...CASES, "zeta"]));
    expect(report.failures).toEqual([containing("zeta has no golden")]);
  });

  test("a body that changed fails, and the diagnostic shows both", async () => {
    await using held = await recorded();
    const [failure = ""] = (
      await assertNet(netOver(held.root, () => ({ ...CALM, greeting: "goodbye" })))
    ).failures;
    expect(failure).toContain("alpha does not match its golden");
    expect(failure).toContain("goodbye");
    expect(failure).toContain("hello");
  });

  // Status is in the golden by construction. A net whose fixture held only the
  // body would call this run identical.
  test("a status that changed fails on a body that did not", async () => {
    await using held = await recorded();
    const report = await assertNet(netOver(held.root, () => ({ ...CALM, status: 500 })));
    expect(report.failures).toHaveLength(CASES.length);
    expect(report.failures[0]).toContain("does not match its golden");
  });

  // A case that was deleted and a fixture that was not. Nothing else in the run
  // ever looks at that file again.
  test("a golden no case claims fails", async () => {
    await using held = await recorded();
    await writeFile(`${held.root}/omega.json`, `{ "status": 200, "body": null }\n`, "utf8");
    const report = await assertNet(netOver(held.root, () => CALM));
    expect(report.failures).toEqual([containing("omega.json is a golden no case claims")]);
  });

  test.each(["", "nested/name", "back\\slash", "cut\u0000short", "x".repeat(252)])(
    "a golden name that cannot be a file in one directory (%p) fails",
    async (name) => {
      await using folder = await scratch();
      const report = await assertNet(netOver(folder.root, () => CALM, [name]));
      expect(report.failures).toHaveLength(1);
      expect(report.ran).toEqual([]);
    },
  );

  // A capture is a request against the app. A case whose golden could never be
  // found is not one to send a request for, so the name is checked first.
  test("a case with an unusable name is never captured", async () => {
    await using folder = await scratch();
    const asked: string[] = [];
    const net = netOver(folder.root, () => CALM, ["nested/name", "alpha"]);
    await assertNet({
      ...net,
      capture: async (subject) => {
        asked.push(subject);
        return await net.capture(subject);
      },
    });
    expect(asked).toEqual(["alpha"]);
  });

  test.each([
    ['{ "body": { "greeting": "hello" } }', "an object with no status"],
    ['[{ "status": 200 }]', "a list"],
    ['"just a string"', "a scalar"],
    ["{ not json", "not JSON at all"],
  ])("a golden that is %p (%s) is refused rather than parsed around", async (written) => {
    await using held = await recorded();
    await writeFile(`${held.root}/alpha.json`, `${written}\n`, "utf8");
    const report = await assertNet(netOver(held.root, () => CALM));
    expect(report.failures).toEqual([containing("alpha's golden is not a capture")]);
  });

  // A net nobody has recorded yet: every case is missing its golden, and the
  // directory that would hold them is not there either.
  test("a net with no directory reports every case rather than throwing", async () => {
    await using folder = await scratch();
    const report = await assertNet(netOver(`${folder.root}/never-recorded`, () => CALM));
    expect(report.failures).toHaveLength(CASES.length);
    expect(report.failures[0]).toContain("has no golden");
  });
});

// Two cases sharing a name is one golden file. Where their captures happen to
// agree — the common case, since a name collision usually means the two cases
// differ in something the name drops — the net reports both as covered, and one
// of them is graded against a capture that is not its own.
describe("two cases cannot share one golden", () => {
  test("a name collision is refused, naming every case that claims it", async () => {
    await using folder = await scratch();
    const collided = {
      ...netOver(folder.root, () => CALM, ["alpha", "beta", "gamma"]),
      nameOf: () => "one",
    };
    expect((await assertNet(collided)).failures[0]).toContain(
      'cases 0, 1, 2 all name the golden "one"',
    );
  });

  // A shard holding one half of a colliding pair sees nothing wrong, so the
  // question is asked of every case rather than of the slice.
  test("a shard is told about a collision it cannot see", async () => {
    await using folder = await scratch();
    const collided = {
      ...netOver(folder.root, () => CALM, ["alpha", "beta"]),
      nameOf: () => "one",
    };
    expect((await assertNet(collided, { index: 0, count: 2 })).failures[0]).toContain(
      "all name the golden",
    );
  });

  test("and a re-baseline refuses it too, rather than writing one file for three", async () => {
    await using folder = await scratch();
    const collided = {
      ...netOver(folder.root, () => CALM, ["alpha", "beta"]),
      nameOf: () => "one",
    };
    expect((await rebaselineNet(collided)).failures[0]).toContain("all name the golden");
  });
});

describe("a shard has to be one", () => {
  test.each([
    [{ index: 0, count: 0 }, "shard count 0 is not a positive whole number"],
    [{ index: 0, count: -1 }, "shard count -1 is not a positive whole number"],
    [{ index: 2, count: 2 }, "shard index 2 is not one of the 2 shards"],
    [{ index: -1, count: 3 }, "shard index -1 is not one of the 3 shards"],
    [{ index: 0.5, count: 3 }, "shard index 0.5 is not one of the 3 shards"],
  ])("%p is refused rather than covering nothing and passing", async (shard, said) => {
    await using held = await recorded();
    const report = await assertNet(
      netOver(held.root, () => CALM),
      shard,
    );
    expect(report.failures).toEqual([containing(said)]);
    expect(report.ran).toEqual([]);
  });
});

describe("the committed golden is re-normalised, not trusted", () => {
  // Hand-written with the volatile field still in it, as a golden recorded
  // before the normaliser learned about that field would be. Comparing bytes
  // fails here; comparing what today's normaliser makes of it does not.
  test("a golden the normaliser would still change compares equal", async () => {
    await using held = await recorded();
    await writeFile(
      `${held.root}/alpha.json`,
      `${JSON.stringify({
        status: CALM.status,
        body: { greeting: CALM.greeting, name: "alpha", [VOLATILE]: 1712345678901 },
      })}\n`,
      "utf8",
    );
    expect((await assertNet(netOver(held.root, () => CALM))).failures).toEqual([]);
  });
});

describe("re-baselining an existing net", () => {
  // The assert path re-normalises the committed golden; the re-baseline has to
  // compare the same way. Byte comparison makes a golden today's normaliser
  // agrees with — minified, CRLF, written before the serialiser's spacing
  // changed — read as a behaviour change, so a green net could not take a new
  // case without inventing a blessing for every old one.
  test("a golden the assert path calls equal is not rewritten either", async () => {
    await using folder = await scratch();
    const minified = `${JSON.stringify({
      status: CALM.status,
      body: { greeting: CALM.greeting, name: "alpha", [VOLATILE]: SETTLED },
    })}\n`;
    await writeFile(`${folder.root}/alpha.json`, minified, "utf8");

    const net = netOver(folder.root, () => CALM, ["alpha"]);
    expect((await assertNet(net)).failures).toEqual([]);

    const report = await rebaselineNet(netOver(folder.root, () => CALM, ["alpha", "zeta"]));
    expect(report.failures).toEqual([]);
    expect(report.wrote).toEqual(["zeta"]);
    expect(await golden(folder.root, "alpha")).toBe(minified);
  });

  // The diff of a re-baseline has to be exactly the behaviour delta, and a file
  // rewritten byte-for-byte is a line of noise in it.
  test("a golden that would not change is not written", async () => {
    await using held = await recorded();
    const before = await stat(`${held.root}/alpha.json`);
    const report = await rebaselineNet(netOver(held.root, () => CALM));
    expect(report.wrote).toEqual([]);
    expect((await stat(`${held.root}/alpha.json`)).mtimeMs).toBe(before.mtimeMs);
  });

  test("a golden that would change is refused when nothing blessed it", async () => {
    await using held = await recorded();
    const was = await golden(held.root, "alpha");
    const report = await rebaselineNet(
      netOver(held.root, () => ({ ...CALM, greeting: "goodbye" })),
    );
    expect(report.wrote).toEqual([]);
    expect(report.failures).toHaveLength(CASES.length);
    expect(report.failures[0]).toContain("blessed nothing");
    expect(await golden(held.root, "alpha")).toBe(was);
  });

  test.each(["", "   "])("a blessing that says nothing (%p) blesses nothing", async (blessing) => {
    await using held = await recorded();
    const report = await rebaselineNet(
      netOver(held.root, () => ({ ...CALM, greeting: "goodbye" })),
      blessing,
    );
    expect(report.wrote).toEqual([]);
  });

  test("a blessed change is written", async () => {
    await using held = await recorded();
    const report = await rebaselineNet(
      netOver(held.root, () => ({ ...CALM, greeting: "goodbye" })),
      "the greeting copy changed in #412",
    );
    expect(report.failures).toEqual([]);
    expect(report.wrote).toEqual(CASES);
    expect(await golden(held.root, "alpha")).toContain("goodbye");
  });

  // The two refusals a re-baseline shares with an assert, since a re-baseline is
  // the run that would otherwise entrench either of them.
  test("a golden no case claims fails a re-baseline too", async () => {
    await using held = await recorded();
    await writeFile(`${held.root}/omega.json`, `{ "status": 200, "body": null }\n`, "utf8");
    const report = await rebaselineNet(netOver(held.root, () => CALM));
    expect(report.failures).toEqual([containing("omega.json is a golden no case claims")]);
  });

  test("a golden name that cannot be a file fails a re-baseline too", async () => {
    await using folder = await scratch();
    const report = await rebaselineNet(netOver(folder.root, () => CALM, ["nested/name"]));
    expect(report.failures).toEqual([containing("path separator")]);
    expect(report.wrote).toEqual([]);
  });

  // A new case has no behaviour to regress, so recording it is not a blessing.
  test("a case added to a recorded net is created without one", async () => {
    await using held = await recorded();
    const report = await rebaselineNet(netOver(held.root, () => CALM, [...CASES, "zeta"]));
    expect(report.failures).toEqual([]);
    expect(report.wrote).toEqual(["zeta"]);
  });
});

describe("sharding is a function of the case list", () => {
  async function ranAt(dir: string, count: number): Promise<string[][]> {
    const net = netOver(dir, () => CALM);
    return await Promise.all(
      Array.from(
        { length: count },
        async (_, index) => (await assertNet(net, { index, count })).ran,
      ),
    );
  }

  test.each([1, 2, 3, 5, 8])("%i shards cover every case exactly once", async (count) => {
    await using held = await recorded();
    const shards = await ranAt(held.root, count);
    expect(shards.flat().toSorted()).toEqual(CASES.toSorted());
  });

  test.each([2, 3])("each shard keeps the order the case list had (%i shards)", async (count) => {
    await using held = await recorded();
    for (const shard of await ranAt(held.root, count)) {
      expect(shard).toEqual(CASES.filter((name) => shard.includes(name)));
    }
  });

  test("the same split comes out of two runs at the same parallelism", async () => {
    await using held = await recorded();
    expect(await ranAt(held.root, 3)).toEqual(await ranAt(held.root, 3));
  });

  // A shard sees a fraction of the cases, so every golden the other shards own
  // would look like an orphan to it.
  test("a shard reconciles nothing, because it cannot", async () => {
    await using held = await recorded();
    const report = await assertNet(
      netOver(held.root, () => CALM),
      { index: 0, count: 2 },
    );
    expect(report.failures).toEqual([]);
    expect(report.ran.length).toBeLessThan(CASES.length);
  });
});

describe("every run answers with a summary", () => {
  test.each([
    ["a passing run", CALM],
    ["a failing one", { status: 500, greeting: "goodbye" } satisfies World],
  ])("%s says how many cases and how many failures", async (_, world) => {
    await using held = await recorded();
    const { summary, failures } = await assertNet(netOver(held.root, () => world));
    expect(summary).toBe(
      `characterization net: ${CASES.length} cases, ${failures.length} failures`,
    );
  });

  // The blessing is what justified overwriting a golden, and a re-baseline is
  // reviewed as the delta it wrote — so the sentence lands beside the count
  // rather than only in whoever typed it.
  test("a blessed re-baseline says what blessed it", async () => {
    await using held = await recorded();
    const { summary } = await rebaselineNet(
      netOver(held.root, () => ({ ...CALM, greeting: "goodbye" })),
      "the greeting copy changed in #412",
    );
    expect(summary).toContain(
      `wrote ${CASES.length}, blessed: "the greeting copy changed in #412"`,
    );
  });

  // Creating goldens is not blessing anything, and the summary has to say which
  // of the two happened.
  test("a first run says it needed no blessing", async () => {
    await using held = await recorded();
    expect(held.report.summary).toContain(
      `wrote ${CASES.length} new, none of which needed blessing`,
    );
  });

  test("a run that changed nothing says so", async () => {
    await using held = await recorded();
    expect((await rebaselineNet(netOver(held.root, () => CALM))).summary).toContain(
      "no golden changed",
    );
  });

  test("a shard says which shard it was", async () => {
    await using held = await recorded();
    const { summary } = await assertNet(
      netOver(held.root, () => CALM),
      { index: 1, count: 4 },
    );
    expect(summary).toContain("shard 2 of 4");
  });

  // A net with nothing in it still reports, because the sentence a driver reads
  // has to exist whether or not there was anything to run.
  test("a net with no cases still reports", async () => {
    await using folder = await scratch();
    const { summary, failures } = await assertNet(netOver(folder.root, () => CALM, []));
    expect(summary).toBe("characterization net: 0 cases, 0 failures");
    expect(failures).toEqual([]);
  });
});
