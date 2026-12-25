/**
 * The count budget, driven over a real browser against fixture pages: a React
 * list with three regressions planted in it, plain pages whose counts a test
 * can predict, and pages that break each precondition of a steady count.
 *
 * It holds what a browser alone can show, and what the file on disk goes
 * through. The rule that compares counts with ceilings is `count-ceilings.test.ts`.
 *
 * Each group's Playwright runs happen before its cases, because a run costs more
 * than the cases graded on it, and the cases read what the runs reported and
 * what they left in the ceilings files.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";

import { type ConfigObject, plainly, record } from "../.github/actions/_lib/gate.ts";
import { bootId } from "../file-lock.ts";
import { type Count, COUNTS, type Counts, entryJson, lowered } from "../count-ceilings.ts";
import {
  fixture,
  type Outcome,
  playwright,
  ROWS,
  serving,
  SOURCE,
  WORKERS,
} from "./count-budget-fixture.ts";

const WRITE = { COUNT_BUDGET: "write" };

/** How many runs of one page with every core loaded are graded as identical: dev-config#142 measured 20 to 25. */
const LOADED = 20;

/** How many runs of it on a quiet machine those are held to: the first in a browser that just started, the other in the same one. */
const QUIET = 2;

const LIST = `async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/app?plant=" + plant));
  await budget.phase("hover", async () => {
    for (let row = 0; row < 5; row++) await page.locator("li").nth(row).hover();
  });
  await budget.phase("more", () => page.getByRole("button", { name: "more" }).click());
}`;

const PLANTS = ["none", "rerender", "request", "heavy"] as const;

const PLANTED = `import { test } from ${SOURCE};

for (const plant of ${JSON.stringify(PLANTS)}) {
  (plant === "none" ? test : test.fail)("the list, planted " + plant, ${LIST});
}
`;

/** One page many times over, each a test of its own: Playwright starts a browser for every `--repeat-each`. */
const STEADY = `import { test } from ${SOURCE};

for (let run = 0; run < Number(process.env.RUNS); run++) {
  test("run " + run, async ({ page, budget }) => {
    await budget.phase("load", () => page.goto("/app"));
    await budget.phase("more", () => page.getByRole("button", { name: "more" }).click());
  });
}
`;

const PHASES = `import { test } from ${SOURCE};

test("work that runs on past load", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/tail?tail"));
  await budget.phase("add", () => page.click("#late"));
});

test("no work past load", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/tail"));
});

test("a page that moves after one quiet round", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/late?late"));
});

test("a page that stays quiet", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/late"));
});

test("a click that leaves the page", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/leaving"));
  await budget.phase("go", () => page.click("#go"));
});

test("the page it lands on", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
});
`;

/**
 * What a precondition refuses, and what it lets through. A test whose refusal is
 * the point is a `test.fail`, since Playwright ends the worker and its browser
 * after a failure nobody expected.
 */
const REFUSALS = `import { test } from ${SOURCE};

const other = process.env.OTHER;

test.fail("an unstubbed origin", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/external"));
});

test("a stubbed origin", async ({ page, budget }) => {
  await page.route(other + "/data", (route) =>
    route.fulfill({ body: "stubbed", headers: { "access-control-allow-origin": "*" } }),
  );
  await budget.phase("load", () => page.goto("/external"));
});

test.fail("an aborted origin", async ({ page, budget }) => {
  await page.route(other + "/data", (route) => route.abort());
  await budget.phase("load", () => page.goto("/external"));
});

test.describe(() => {
  test.use({ servedOrigins: [other] });
  test("an origin the test serves", async ({ page, budget }) => {
    await budget.phase("load", () => page.goto("/external"));
  });
});

test.fail("motion that ignores reduced motion", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/restless"));
});

test("motion that honours reduced motion", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/motion"));
});

test("a blob the page made itself", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/blob"));
});

test.fail("a request that never finishes", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/hanging"));
});

test.fail("a phase name used twice", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
  await budget.phase("load", () => page.goto("/landing"));
});

test.fail("no phase marked", async ({ page, budget }) => {
  await page.goto("/landing");
});

test.fail("an unstubbed WebSocket", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/socket"));
});

test("a stubbed WebSocket", async ({ page, budget }) => {
  await page.routeWebSocket(other.replace(/^http/, "ws") + "/", (socket) => socket.send("stubbed"));
  await budget.phase("load", () => page.goto("/socket"));
});

test.fail("a service worker that reaches out", async ({ page, budget }) => {
  await budget.phase("load", async () => {
    await page.goto("/worker");
    await page.getByText("reached out").waitFor();
  });
});

test.fail("a page that turns React's hook off", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/hardened"));
});

test.fail("a page that overwrites React's hook", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/neutered"));
});

test.fail("a service worker's fetch that outlives the load", async ({ page, budget }) => {
  await budget.phase("load", async () => {
    await page.goto("/slow-worker");
    await page.getByText("reached out").waitFor();
  });
});

test.fail("a stub the page gave up on", async ({ page, budget }) => {
  await page.route(other + "/data", async (route) => {
    await new Promise((done) => setTimeout(done, 100));
    await route.fulfill({ body: "stubbed", headers: { "access-control-allow-origin": "*" } });
  });
  await budget.phase("load", () => page.goto("/impatient"));
});

test("frames the page did not start with", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/framed"));
});

test("a click that sends a beacon as it leaves", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/beacon"));
  await budget.phase("go", () => page.click("#go"));
});

test.describe(() => {
  test.use({ servedOrigins: [other + "/"] });
  test("an origin the test serves, written as a URL", async ({ page, budget }) => {
    await budget.phase("load", () => page.goto("/external"));
  });
});

test.fail("a phase whose failure the test caught", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
  await budget.phase("boom", async () => { throw new Error("boom"); }).catch(() => {});
});

test.fail("a refusal the test caught", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/restless")).catch(() => {});
});

test("phases named after what every object has", async ({ page, budget }) => {
  for (const phase of ["constructor", "__proto__", "toString"]) {
    await budget.phase(phase, () => page.goto("/landing"));
  }
});

test.describe(() => {
  test.describe.configure({ retries: 1 });
  test("a retried test", async ({ page, budget }, testInfo) => {
    if (testInfo.retry === 0) throw new Error("the first attempt fails");
    await budget.phase("load", () => page.goto("/landing"));
  });
});
`;

/** Tests of a file that holds an entry for each before the command runs, which `HELD` puts there. */
const ENTRIES = `import { test } from ${SOURCE};

test.fail("a page above its ceilings", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
});

test.fail("a number changed in place", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
});

test("a test skipped after a phase", async ({ page, budget }) => {
  await budget.phase("load", () => page.goto("/landing"));
  test.skip(true, "skipped at run time");
});
`;

/** Sixteen tests of one file, which a fully parallel config spreads over four workers writing one ceilings file. */
const PARALLEL = `import { test } from ${SOURCE};

for (let each = 0; each < 16; each++) {
  test("writer " + each, async ({ page, budget }) => {
    await budget.phase("load", () => page.goto("/landing"));
  });
}
`;

/** A spec exactly as a consumer writes one, by the package's own specifier, under the runner Playwright brings. */
const INSTALLED = `import { expect } from "@playwright/test";
import { test } from "@gokayo43/dev-config/count-budget";

test("a consumer's spec runs", async ({ page, budget }) => {
  expect(process.versions.bun).toBeUndefined();
  await budget.phase("load", () => page.goto("/tail?tail"));
  await budget.phase("add", () => page.click("#late"));
});
`;

type Runs = Map<string, Outcome[]>;

/** The build the entries in `HELD` say they were measured on, which no browser here is. */
const OTHER_BUILD = "chromium 1.0.0.0";
const NOTHING = { mutationRecords: 0, requests: 0, bodyBytes: 0, scriptBytes: 0 };

/** An entry the command wrote for phases in which nothing happened. */
function empty(...phases: string[]): ConfigObject {
  const measured = new Map(phases.map((phase) => [phase, NOTHING]));
  return record(entryJson(lowered(undefined, measured, OTHER_BUILD).entry));
}

const HELD: ConfigObject = {
  "a page above its ceilings": empty("load"),
  "a number changed in place": {
    ...empty("load"),
    phases: { load: { ...NOTHING, requests: 1_000 } },
  },
  "a test skipped after a phase": empty("load", "again"),
};

const server = await serving();
afterAll(server.stop);

/** What a group's runs left, made once before its cases, so that a run that fails fails its own group alone. */
function upFront<Ran>(make: () => Promise<Ran>): () => Ran {
  let ran: Ran | undefined;
  beforeAll(async () => {
    ran = await make();
  }, 300_000);
  return () => {
    if (ran === undefined) throw new Error("the runs up front did not finish");
    return ran;
  };
}

async function json(path: string): Promise<ConfigObject> {
  const parsed: unknown = await Bun.file(path).json();
  return record(parsed);
}

function phasesIn(file: ConfigObject, title: string): ConfigObject {
  return record(record(file[title])["phases"]);
}

/** How many cores' worth of CPU a process has taken so far, over `seconds` of wall time. */
async function coresTaken(pid: number, seconds: number): Promise<number> {
  const fields = (await Bun.file(`/proc/${pid}/stat`).text()).split(") ")[1]?.split(" ") ?? [];
  const ticks = Number(fields[11]) + Number(fields[12]);
  return ticks / 100 / seconds;
}

/**
 * One process per core spinning for as long as `during` runs, stopped by the
 * PIDs it was started with, and refused where they did not load the machine.
 *
 * The bar is half a core, not every core: a CI runner's cgroup caps the whole
 * job at two cores, where the spinners compete with the browser and the runner
 * for the same quota, and half a core is what they can be relied on to take
 * there. Under the three-core cap of a session on this box they took 2.46.
 */
async function underLoad<Answer>(during: () => Promise<Answer>): Promise<Answer> {
  const spinners = Array.from({ length: availableParallelism() }, () =>
    Bun.spawn([process.execPath, "-e", "for (;;) {}"], { stdout: "ignore", stderr: "ignore" }),
  );
  const began = performance.now();
  try {
    const answer = await during();
    const seconds = (performance.now() - began) / 1000;
    const taken = await Promise.all(
      spinners.map(async (spinner) => await coresTaken(spinner.pid, seconds)),
    );
    const cores = taken.reduce((sum, each) => sum + each, 0);
    if (cores <= 0.5) throw new Error(`the loaded runs ran beside ${cores} cores of load`);
    return answer;
  } finally {
    for (const spinner of spinners) spinner.kill();
    await Promise.all(spinners.map(async (spinner) => await spinner.exited));
  }
}

/** A test's last result, which is the retry where there was one. */
function only(runs: Runs, title: string): Outcome {
  const outcome = runs.get(title)?.at(-1);
  if (outcome === undefined) {
    throw new Error(
      `the Playwright run has no result for ${title}; it reported ${[...runs.keys()].join(", ")}`,
    );
  }
  return outcome;
}

function phaseOf(runs: Runs, title: string, phase: string): Counts {
  const { counts, said } = only(runs, title);
  const found = counts?.[phase];
  if (found === undefined)
    throw new Error(`${title} measured no ${phase} phase; it said:\n${said}`);
  return found;
}

function countOf(counts: Counts, count: Count): number {
  const found = counts[count];
  if (found === undefined) throw new Error(`no ${count} in ${JSON.stringify(counts)}`);
  return found;
}

describe("one run of the command over the pages, and a check of the planted ones after it", () => {
  const ran = upFront(async () => {
    const env = { OTHER: server.other };
    await using list = await fixture(server.origin, {
      "planted.spec.ts": PLANTED,
      "phases.spec.ts": PHASES,
      "refusals.spec.ts": REFUSALS,
      "entries.spec.ts": ENTRIES,
      "entries.spec.counts.json": JSON.stringify(HELD),
    });
    const at = (name: string): string => join(list.root, `${name}.spec.counts.json`);
    // The planted lists are left out: the unplanted one writes the ceilings
    // every one of them is checked against.
    const written = await playwright(list.root, { ...WRITE, ...env }, [
      "--grep-invert",
      "planted (rerender|request|heavy)",
    ]);
    const planted = await json(at("planted"));
    const none = record(planted["the list, planted none"]);
    for (const plant of PLANTS) planted[`the list, planted ${plant}`] = none;
    const ceilings = JSON.stringify(planted);
    await Bun.write(at("planted"), ceilings);
    const checked = await playwright(list.root, env, ["planted.spec.ts"]);
    return {
      written,
      checked,
      ceilings,
      ceilingsChecked: await Bun.file(at("planted")).text(),
      browser: none["browser"],
      refusals: await json(at("refusals")),
      entries: await json(at("entries")),
    };
  });

  describe("the counts a phase reports", () => {
    // The tail lands after `load` and after Playwright's network idle, in tasks
    // that never leave the page idle; a phase that ended at either misses it.
    test("a phase is charged with the work that finished after its action returned", () => {
      const tail = phaseOf(ran().written, "work that runs on past load", "load");
      const none = phaseOf(ran().written, "no work past load", "load");
      expect(countOf(tail, "mutationRecords") - countOf(none, "mutationRecords")).toBe(5);
    });

    test("one quiet round is not still: a page that moves in the round after is waited for", () => {
      const late = phaseOf(ran().written, "a page that moves after one quiet round", "load");
      const none = phaseOf(ran().written, "a page that stays quiet", "load");
      expect(countOf(late, "mutationRecords") - countOf(none, "mutationRecords")).toBe(1);
    });

    // The click waits for the tail's button, so a boundary that did not wait for
    // the tail charges its five elements here.
    test("a phase is charged with nothing the phase before it did", () => {
      expect(phaseOf(ran().written, "work that runs on past load", "add")).toEqual({
        mutationRecords: 1,
        requests: 0,
        bodyBytes: 0,
        scriptBytes: 0,
      });
    });

    test("a phase that leaves the page is charged with what the page it left did", () => {
      const go = phaseOf(ran().written, "a click that leaves the page", "go");
      const landing = phaseOf(ran().written, "the page it lands on", "load");
      expect(go).toEqual({ ...landing, mutationRecords: countOf(landing, "mutationRecords") + 1 });
    });

    test("a page with no React renderer reports no commit count", () => {
      for (const title of [
        "work that runs on past load",
        "no work past load",
        "the page it lands on",
      ]) {
        for (const counts of Object.values(only(ran().written, title).counts ?? {})) {
          expect(counts).not.toHaveProperty("reactCommits");
        }
      }
    });

    test("a React phase in which nothing committed reports zero commits", () => {
      expect(phaseOf(ran().written, "the list, planted none", "hover")).toHaveProperty(
        "reactCommits",
        0,
      );
    });

    test("every count of the list's load and of its interaction is above zero", () => {
      for (const phase of ["load", "more"]) {
        const counts = phaseOf(ran().written, "the list, planted none", phase);
        for (const count of COUNTS) {
          expect(countOf(counts, count), `${phase} ${count}`).toBeGreaterThan(0);
        }
      }
    });
  });

  describe("a precondition that does not hold refuses the test and records nothing", () => {
    test.each([
      ["an unstubbed origin", "the page reached an origin the test neither serves nor stubs"],
      ["an aborted origin", "ended before any answer reached the page:\n  http"],
      ["an aborted origin", "(net::ERR_FAILED)"],
      ["motion that ignores reduced motion", "the page did not go still in 100 idle rounds"],
      ["a request that never finishes", "Still in flight: GET "],
      ["a phase name used twice", "already marked a phase named «load»"],
      ["no phase marked", "marked no phase"],
      ["a retried test", "on retry 1"],
      ["an unstubbed WebSocket", "(WebSocket)"],
      ["a service worker that reaches out", "/data"],
      ["a page that turns React's hook off", "turned React's DevTools hook off"],
      ["a page that overwrites React's hook", "React's DevTools hook"],
      ["a service worker's fetch that outlives the load", "/slow"],
      ["a stub the page gave up on", "before any answer reached the page"],
      ["a phase whose failure the test caught", "«boom» did not finish"],
      ["a refusal the test caught", "«load» did not finish"],
    ])("%s", (title, said) => {
      const outcome = only(ran().written, title);
      expect(outcome.ok).toBe(false);
      expect(outcome.said).toContain(said);
      expect(ran().refusals).not.toHaveProperty([title]);
    });

    test.each([
      ["a stubbed origin"],
      ["an origin the test serves"],
      ["motion that honours reduced motion"],
      ["a blob the page made itself"],
      ["a stubbed WebSocket"],
      ["a click that sends a beacon as it leaves"],
      ["frames the page did not start with"],
      ["an origin the test serves, written as a URL"],
      ["phases named after what every object has"],
    ])("%s is counted", (title) => {
      expect(only(ran().written, title)).toMatchObject({ ok: true, said: "" });
      expect(ran().refusals).toHaveProperty([title]);
    });

    test("the refused origin is named", () => {
      expect(only(ran().written, "an unstubbed origin").said).toMatch(
        /http:\/\/127\.0\.0\.1:\d+\/data/,
      );
    });

    test("a page that never goes still says what kept moving", () => {
      expect(only(ran().written, "motion that ignores reduced motion").said).toContain(
        "mutationRecords",
      );
    });
  });

  describe("the command", () => {
    test("writes what the browser measured, under the names the test gave its phases", () => {
      const title = "phases named after what every object has";
      expect(Object.entries(phasesIn(ran().refusals, title))).toEqual(
        Object.entries(only(ran().written, title).counts ?? {}),
      );
      expect(Object.keys(phasesIn(ran().refusals, title))).toEqual([
        "constructor",
        "__proto__",
        "toString",
      ]);
    });

    test("fails a page above the ceilings the file holds, and leaves them there", () => {
      const { ok, said } = only(ran().written, "a page above its ceilings");
      expect(ok).toBe(false);
      expect(said).toContain("«load» requests: measured 1, ceiling 0");
      expect(said).toContain("raise the ceiling by hand in entries.spec.counts.json to {");
      expect(said).toContain("run COUNT_BUDGET=write bunx playwright test entries.spec.ts so");
      expect(phasesIn(ran().entries, "a page above its ceilings")).toEqual({ load: NOTHING });
    });

    test("records the browser it ran on", () => {
      expect(ran().browser).toMatch(/^chromium \d+(\.\d+){3}$/);
      expect(record(ran().entries["a page above its ceilings"])["browser"]).toBe(ran().browser);
    });

    test("refuses an entry edited by hand, and leaves it", () => {
      const title = "a number changed in place";
      expect(only(ran().written, title).ok).toBe(false);
      expect(only(ran().written, title).said).toContain("were edited by hand");
      expect(ran().entries[title]).toEqual(HELD[title]);
    });

    test("leaves a test skipped after a phase as it was, and reports it skipped", () => {
      const title = "a test skipped after a phase";
      expect(only(ran().written, title).status).toBe("skipped");
      expect(ran().entries[title]).toEqual(HELD[title]);
    });
  });

  describe("a planted regression fails the ceiling the unplanted list wrote", () => {
    const none = (phase: string, count: Count): number =>
      countOf(phaseOf(ran().checked, "the list, planted none", phase), count);

    test("the unplanted list passes its own ceilings", () => {
      expect(only(ran().checked, "the list, planted none")).toMatchObject({ ok: true, said: "" });
    });

    test("a hover that re-renders every row raises commits and mutation records", () => {
      const { ok, said } = only(ran().checked, "the list, planted rerender");
      const hover = phaseOf(ran().checked, "the list, planted rerender", "hover");
      expect(ok).toBe(false);
      expect(countOf(hover, "reactCommits")).toBeGreaterThan(none("hover", "reactCommits"));
      expect(said).toContain("«the list, planted rerender»");
      for (const count of ["reactCommits", "mutationRecords"] as const) {
        expect(said).toContain(
          `«hover» ${count}: measured ${countOf(hover, count)}, ceiling ${none("hover", count)}`,
        );
      }
    });

    test("a request per row raises the request count", () => {
      const { ok, said } = only(ran().checked, "the list, planted request");
      expect(ok).toBe(false);
      for (const phase of ["load", "more"]) {
        const ceiling = none(phase, "requests");
        expect(said).toContain(
          `«${phase}» requests: measured ${ceiling + ROWS}, ceiling ${ceiling}`,
        );
      }
    });

    test("a heavier payload raises body bytes", () => {
      const { ok, said } = only(ran().checked, "the list, planted heavy");
      const heavy = countOf(phaseOf(ran().checked, "the list, planted heavy", "load"), "bodyBytes");
      expect(ok).toBe(false);
      expect(heavy).toBeGreaterThan(none("load", "bodyBytes"));
      expect(said).toContain(
        `«load» bodyBytes: measured ${heavy}, ceiling ${none("load", "bodyBytes")}`,
      );
    });

    test("the check writes nothing", () => {
      expect(ran().ceilingsChecked).toBe(ran().ceilings);
    });
  });
});

describe("one page, the same counts on every run", () => {
  const ran = upFront(async () => {
    await using steady = await fixture(server.origin, { "steady.spec.ts": STEADY });
    const running = async (runs: number, workers: number): Promise<Runs> => {
      const env = { ...WRITE, RUNS: String(runs) };
      return await playwright(steady.root, env, [`--workers=${workers}`]);
    };
    const quiet = await running(QUIET, 1);
    return { quiet, loaded: await underLoad(async () => await running(LOADED, WORKERS)) };
  });

  test("quiet, and with every core loaded", () => {
    const { quiet, loaded } = ran();
    const measured = only(quiet, "run 0");
    expect(measured).toMatchObject({ ok: true, said: "" });
    const all = [...quiet.values(), ...loaded.values()].flat();
    expect(all).toEqual(Array.from({ length: QUIET + LOADED }, () => measured));
  });
});

describe("sixteen writers of one ceilings file, and a consumer's spec beside them", () => {
  const ran = upFront(async () => {
    await using app = await fixture(server.origin, {
      "parallel.spec.ts": PARALLEL,
      "consumer.spec.ts": INSTALLED,
    });
    const ceilings = join(app.root, "parallel.spec.counts.json");
    const dead = Bun.spawn(["true"]);
    await dead.exited;
    const gone = JSON.stringify({ pid: dead.pid, bootId: await bootId(), startTicks: 0 });
    // A worker killed while writing: its lock, the file it was staging, and the
    // file another worker killed while waiting for that lock wrote its holder to.
    await Bun.write(`${ceilings}.lock`, gone);
    await Bun.write(`${ceilings}.${dead.pid}.writing`, "what a writer killed mid-write left");
    await Bun.write(`${ceilings}.lock.${dead.pid}-0a0a0a0a`, gone);
    const outcomes = await playwright(app.root, WRITE);
    return {
      outcomes,
      written: await json(ceilings),
      beside: (await readdir(app.root)).filter((name) => name.startsWith("parallel.spec.counts")),
      consumer: await json(join(app.root, "consumer.spec.counts.json")),
    };
  });

  test("four workers lose no writer's entry", () => {
    expect([...ran().outcomes.values()].flat().map(({ said }) => said)).toEqual(
      Array.from({ length: 17 }, () => ""),
    );
    expect(Object.keys(ran().written)).toHaveLength(16);
  });

  test("a lock a dead worker left is taken over, and the files dead workers left beside it cleared", () => {
    expect(ran().beside).toEqual(["parallel.spec.counts.json"]);
  });

  test("runs from the package as a consumer installs it", () => {
    expect(only(ran().outcomes, "a consumer's spec runs")).toMatchObject({ ok: true, said: "" });
    expect(record(phasesIn(ran().consumer, "a consumer's spec runs")["add"])).toEqual({
      mutationRecords: 1,
      requests: 0,
      bodyBytes: 0,
      scriptBytes: 0,
    });
  });
});

test("a run that asks for a mode it may not have is refused as its spec loads", async () => {
  const run = Bun.spawn([process.execPath, "--eval", `import ${SOURCE};`], {
    env: { ...plainly(Bun.env), ...WRITE, CI: "true" },
    stdout: "ignore",
    stderr: "pipe",
  });
  const said = await new Response(run.stderr).text();
  expect(await run.exited).not.toBe(0);
  expect(said).toContain("COUNT_BUDGET=write is refused under CI");
});
