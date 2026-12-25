import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { join } from "node:path";
import { integer, nat, property } from "fast-check";

import {
  type Bound,
  climbAfter,
  markdownOf,
  MEASURED,
  type Measurement,
  NO_MEASUREMENT,
  pinnedK6,
  type Plan,
  planFrom,
  ramp,
  type Result,
  RESULTS,
  type StepMeasured,
  stepFrom,
  type Tallied,
  WRONG_ARGUMENTS,
  WrongArguments,
} from "../capacity-ramp-ladder.ts";
import { check } from "../property.ts";
import { setting } from "./setting.ts";
import { materialise, scratch } from "./tree.ts";

/**
 * The capacity ramp. What its rules decide, a step's numbers and the climb, is
 * asked of the rules themselves. The rest runs the pinned k6 against a stub on
 * loopback, on a port the system chose, the only target any case points it at.
 *
 * The stub breaks on how many k6 connections are in use, not on how many
 * requests are in flight: k6 holds one connection per simultaneous user for a
 * whole step, so that count is the step's users exactly whatever share of the
 * processor this box gives the run, where an in-flight count would depend on
 * how fast k6 got round its loop. In use means it has carried a request since
 * the newest k6 connection opened, which is an order and not a time: each step
 * is a k6 process of its own, which opens its connections as it starts and
 * sends nothing on the last step's, so a connection of a step that has ended
 * is never counted in the next. Counting the connections the stub still holds
 * open instead counted them: on a box that starves the stub's process, the
 * end of the last step's connections reaches it after the next step's first
 * requests. Only k6's requests count, so the command's own health check is not
 * a user.
 *
 * Every time k6 measures includes however long the box took to schedule the
 * stub and k6, a hundred milliseconds or more on a request it stalls, so no
 * case with k6 in it lets a fast answer decide a bound: its p95 bound is out of
 * reach. What a stop does is `tests/capacity-ramp-stop.test.ts`.
 */

const ROOT = join(import.meta.dir, "..");
const PINNED = await pinnedK6(process.env, new AbortController().signal);

const FAST_MS = 20;
const SLOW_PATH_MS = 150;

/** Above the 30 seconds a request has to answer and the 35 a cut-off one counts as. */
const UNREACHABLE_P95 = "60s";

interface Stub extends AsyncDisposable {
  readonly health: string;
  readonly origin: string;
  /** Settles when the stub takes its first request from k6. */
  readonly loaded: Promise<void>;
  /** Settles when k6 holds no connection to the stub. */
  readonly unloaded: () => Promise<void>;
  /** The path of every request it took. */
  readonly asked: () => readonly string[];
}

/**
 * A target that answers fast while at most `users` k6 connections are in use,
 * and refuses past that. `slowPath`, where it is given, always answers in
 * `SLOW_PATH_MS`; `hangPath` never answers at all.
 */
async function stub(
  users: number,
  { slowPath, hangPath }: { slowPath?: string; hangPath?: string } = {},
): Promise<Stub> {
  /** Each k6 connection's latest request, by its place in the order the stub took requests. */
  const latest = new Map<Socket, number>();
  let taken = 0;
  /** The place of the first request on the newest k6 connection. */
  let newest = 0;
  const loaded = Promise.withResolvers<void>();
  const closed: Promise<void>[] = [];
  const asked: string[] = [];
  const answer = (request: IncomingMessage, response: ServerResponse): void => {
    asked.push(request.url ?? "");
    if (request.url === hangPath) return;
    const { socket } = request;
    const place = ++taken;
    if ((request.headers["user-agent"] ?? "").startsWith("Grafana k6")) {
      if (!latest.has(socket)) {
        newest = place;
        closed.push(
          new Promise((resolve) => {
            socket.once("close", () => {
              latest.delete(socket);
              resolve();
            });
          }),
        );
        loaded.resolve();
      }
      latest.set(socket, place);
    }
    const past = [...latest.values()].filter((at) => at >= newest).length > users;
    if (past) {
      response.writeHead(503).end("over capacity");
      return;
    }
    // oxlint-disable-next-line anti-slop/no-real-timers -- the subject is k6 timing real responses; there is no virtual clock k6 reads
    setTimeout(
      () => {
        response.end("ok");
      },
      request.url === slowPath ? SLOW_PATH_MS : FAST_MS,
    );
  };
  const server = createServer(answer);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the stub has no port");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    health: `${origin}/health`,
    loaded: loaded.promise,
    asked: () => asked,
    unloaded: async () => {
      await Promise.all(closed);
    },
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const SMALL = ["--start-users", "1", "--max-users", "4", "--hold", "1s"];

const ONE_STEP = ["--start-users", "1", "--max-users", "1", "--hold", "1s"];

/** The plan of a run in `root`: `more` comes after `SMALL`, so it can narrow the ladder. */
function planOf(health: string, root: string, ...more: string[]): Plan {
  return planFrom(["--health", health, ...SMALL, "--max-p95", UNREACHABLE_P95, ...more], root);
}

/** A run of `plan` in `root`, with what it said on the way. */
async function rampOf(
  plan: Plan,
  root: string,
  stop: { readonly signal: AbortSignal; readonly heard?: (line: string) => void } = {
    signal: new AbortController().signal,
  },
): Promise<{ result: Result; said: string }> {
  const said: string[] = [];
  const result = await ramp(
    plan,
    {
      k6: PINNED.k6,
      k6Version: PINNED.version,
      log: (line) => {
        said.push(line);
        stop.heard?.(line);
      },
      signal: stop.signal,
    },
    root,
  );
  return { result, said: said.join("\n") };
}

describe("what the command reads off its command line", () => {
  test("doubles from the first step and ends on the maximum itself", () => {
    expect(planFrom(["--health", "http://127.0.0.1:1/h"], ROOT).steps).toEqual([
      10, 20, 40, 80, 160, 320,
    ]);
    expect(
      planFrom(["--health", "http://127.0.0.1:1/h", "--max-users", "100"], ROOT).steps,
    ).toEqual([10, 20, 40, 80, 100]);
    expect(
      planFrom(["--health", "http://127.0.0.1:1/h", "--start-users", "5", "--max-users", "5"], ROOT)
        .steps,
    ).toEqual([5]);
  });

  test("the defaults are the page's: 30s a step, 1% failed, a p95 of a second, 30s to answer", () => {
    expect(planFrom(["--health", "http://127.0.0.1:1/h"], ROOT)).toMatchObject({
      holdMs: 30_000,
      bounds: { failed: 0.01, p95Ms: 1000 },
      paths: [],
      script: null,
      waits: { requestTimeoutMs: 30_000, graceMs: 35_000 },
    });
  });

  // The target is always stated: nothing here reads a workflow for it.
  test.each([
    [[], "--health is required"],
    [["--health", "localhost:3000"], "it takes an http or https address"],
    [["--health", "http://x/h", "--path", "api/things"], "does not start with /"],
    [
      ["--health", "http://x/h", "--start-users", "40", "--max-users", "20"],
      "is above --max-users",
    ],
    [["--health", "http://x/h", "--max-users", "0"], "a whole number of users"],
    [["--health", "http://x/h", "--hold", "30"], "write a duration"],
    // Logic 3: k6 refuses a step under a second, which used to surface as no
    // measurement once the health check had passed.
    [["--health", "http://x/h", "--hold", "500ms"], "k6 holds a step for 1s at the least"],
    [["--health", "http://x/h", "--max-failed", "0.01"], "write a percentage"],
    [["--health", "http://x/h", "--users", "5"], "Unknown option"],
  ])("refuses %j", (args, said) => {
    expect(() => planFrom(args, ROOT)).toThrow(WrongArguments);
    expect(() => planFrom(args, ROOT)).toThrow(said);
  });
});

/** A step's tallies: per path its durations and how many of them failed, and the iterations k6 cut off. */
function tallied(
  paths: Readonly<Record<string, { readonly ms: readonly number[]; readonly failed?: number }>>,
  cutOff = 0,
): Tallied {
  const rows = Object.entries(paths);
  const ended = rows.reduce((sum, [, { ms }]) => sum + ms.length, 0);
  const failed = rows.reduce((sum, [, row]) => sum + (row.failed ?? 0), 0);
  return {
    paths: new Map(
      rows.map(([name, row]) => [
        `GET ${name}`,
        { method: "GET", name, ms: [...row.ms], failed: row.failed ?? 0 },
      ]),
    ),
    failures: failed === 0 ? {} : { "503": failed },
    started: ended + cutOff,
    ended,
  };
}

/** The whole numbers from `count` down to 1, so no case is handed its durations in order. */
function downFrom(count: number): number[] {
  return Array.from({ length: count }, (_, at) => count - at);
}

function times(count: number, ms: number): number[] {
  return Array<number>(count).fill(ms);
}

describe("what a step's requests come to", () => {
  const BOUNDS = { failed: 0.01, p95Ms: 1000 };
  const GRACE_MS = 5000;

  // The nearest rank by its definition: the smallest duration that at least 95
  // in 100 of them do not exceed. A median, a maximum and a rank rounded down
  // each miss a row.
  test.each([
    [100, 95],
    [20, 19],
    [21, 20],
    [1, 1],
  ])("the 95th percentile of 1 to %d ms is %d ms, for the step and for a path", (count, p95Ms) => {
    const step = stepFrom(1, tallied({ "/a": { ms: downFrom(count) } }), BOUNDS, GRACE_MS);
    expect(step?.p95Ms).toBe(p95Ms);
    expect(step?.paths[0]?.p95Ms).toBe(p95Ms);
  });

  // A bound is what a step may reach: the page's "more than this" and "above
  // this". A step judged with `>=` breaks on the first and the third row.
  test.each<[string, Tallied, Bound[]]>([
    ["1 failed in 100", tallied({ "/a": { ms: times(100, 5), failed: 1 } }), []],
    ["2 failed in 100", tallied({ "/a": { ms: times(100, 5), failed: 2 } }), ["failed"]],
    ["a p95 of 1000 ms", tallied({ "/a": { ms: times(100, 1000) } }), []],
    ["a p95 of 1001 ms", tallied({ "/a": { ms: times(100, 1001) } }), ["p95"]],
    ["both", tallied({ "/a": { ms: times(100, 1001), failed: 2 } }), ["failed", "p95"]],
  ])("bounds of 1%% and 1000 ms, given %s", (_, given, broke) => {
    expect(stepFrom(1, given, BOUNDS, GRACE_MS)?.broke).toEqual(broke);
  });

  test("an iteration cut off is one failed request as long as the grace, and in no path's row", () => {
    const step = stepFrom(4, tallied({ "/a": { ms: times(3, 5) } }, 1), BOUNDS, GRACE_MS);
    expect(step).toMatchObject({
      users: 4,
      requests: 4,
      failed: 0.25,
      p95Ms: GRACE_MS,
      cutOff: 1,
      broke: ["failed", "p95"],
      paths: [{ name: "/a", requests: 3, failed: 0 }],
    });
  });

  // The likeliest wrong report keeps the order the paths were first requested in.
  test("lists its paths slowest first, each with its own share of failed requests", () => {
    const step = stepFrom(
      1,
      tallied({ "/fast": { ms: [5, 5], failed: 1 }, "/slow": { ms: [90] }, "/mid": { ms: [40] } }),
      BOUNDS,
      GRACE_MS,
    );
    expect(step?.paths.map(({ name, failed }) => [name, failed])).toEqual([
      ["/slow", 0],
      ["/mid", 0],
      ["/fast", 0.5],
    ]);
  });

  test("without a request is no step", () => {
    expect(stepFrom(1, tallied({}), BOUNDS, GRACE_MS)).toBeNull();
  });
});

describe("the ceiling it finds", () => {
  // Invariant 3: a held step at or below where the target breaks, a broken
  // step above it, and the bound named. Breaking at 0 is the first step
  // breaking, and past the maximum is every step held. The likeliest wrong
  // climbs are an off-by-one in which step counts as held, carrying on past a
  // broken step, and naming the wrong bound; each fails one of the
  // expectations here.
  test("held at or below the breaking point, broken above it, and the bound that broke named", () => {
    const BROKEN: readonly (readonly [Bound, ...Bound[]])[] = [
      ["failed"],
      ["p95"],
      ["failed", "p95"],
    ];
    check(
      property(
        integer({ min: 1, max: 40 }),
        nat({ max: 400 }),
        nat({ max: 450 }),
        nat({ max: 2 }),
        (start, above, users, which) => {
          const { steps } = planFrom(
            [
              "--health",
              "http://x/h",
              "--start-users",
              `${start}`,
              "--max-users",
              `${start + above}`,
            ],
            ROOT,
          );
          const bounds = BROKEN[which] ?? [];
          const run: Pick<StepMeasured, "users" | "broke">[] = [];
          let climb = climbAfter(steps, run);
          while (climb.next !== null) {
            run.push({ users: climb.next, broke: climb.next > users ? bounds : [] });
            climb = climbAfter(steps, run);
          }
          const held = steps.findLast((step) => step <= users) ?? null;
          const broke = steps.find((step) => step > users) ?? null;
          expect(climb.held).toBe(held);
          expect(climb.broke).toEqual(broke === null ? null : { users: broke, bounds });
          expect(run.map((step) => step.users)).toEqual(
            steps.filter((step) => step <= (broke ?? Infinity)),
          );
        },
      ),
      {
        // The first step breaking, a later one breaking, and none breaking.
        examples: [
          [1, 3, 0, 0],
          [1, 3, 1, 1],
          [1, 3, 5, 2],
        ],
      },
    );
  });

  // The one climb with k6 in it: what the rules above are handed is what k6
  // measured, step after step, and the run ends with them.
  test("through k6, the step that broke ends the run", async () => {
    await using target = await stub(1);
    await using folder = await scratch();
    const { result, said } = await rampOf(planOf(target.health, folder.root), folder.root);
    expect(result).toMatchObject({ held: 1, broke: { users: 2, bounds: ["failed"] } });
    expect(result.steps.map((step) => step.users)).toEqual([1, 2]);
    expect(result.steps[1]?.failures["503"]).toBeGreaterThan(0);
    // Three steps, each its second and the 35 more a request may take.
    expect(said).toContain("up to 108s of load");
    expect(markdownOf(result)).toContain("## Slowest paths at 2 users");
  });

  // Where to start looking: every path it was given, by the name it was given,
  // each with its own time.
  test("reports each path at the deciding step", async () => {
    await using target = await stub(4, { slowPath: "/things" });
    await using folder = await scratch();
    const { result } = await rampOf(
      planOf(
        target.health,
        folder.root,
        "--start-users",
        "4",
        "--path",
        "/things",
        "--path",
        "/other",
      ),
      folder.root,
    );
    const paths = result.steps[0].paths;
    expect(paths.map((path) => path.name).toSorted((a, b) => a.localeCompare(b))).toEqual([
      "/health",
      "/other",
      "/things",
    ]);
    expect(paths.find((path) => path.name === "/things")?.p95Ms).toBeGreaterThanOrEqual(
      SLOW_PATH_MS,
    );
    const table = markdownOf(result).split("## Slowest paths at 4 users")[1] ?? "";
    expect(
      table
        .split("\n")
        .filter((line) => line.startsWith("| GET "))
        .map((line) => line.split(" | ")[0]),
    ).toEqual(paths.map((path) => `| GET ${path.name}`));
  });
});

describe("a request that never answers", () => {
  // Logic 1: k6 records nothing of a request still running when it ends a
  // step, so a path that never answered vanished from the result and its step
  // read as held. The likeliest wrong ramps are that one and one that lets k6
  // cut the request off with the step; either leaves the path out of the
  // deciding step's rows and the step held. The path is `//hang` so that the
  // address announced is checked against the one hit (logic 8), and the run's
  // length against the bound announced (logic 6).
  test("is a failed request in its path's row, and breaks the step", async () => {
    await using target = await stub(4, { hangPath: "//hang" });
    await using folder = await scratch();
    const begun = performance.now();
    const { result, said } = await rampOf(
      {
        ...planOf(target.health, folder.root, ...ONE_STEP, "--path", "//hang"),
        waits: { requestTimeoutMs: 500, graceMs: 10_000 },
      },
      folder.root,
    );
    const tookS = (performance.now() - begun) / 1000;
    expect(result.held).toBeNull();
    expect(result.broke).toEqual({ users: 1, bounds: ["failed"] });
    expect(result.steps[0].paths.find((path) => path.name === "//hang")?.failed).toBe(1);
    expect(result.steps[0].failures["0"]).toBeGreaterThan(0);
    expect(said).toContain(`about to hit ${target.health}, ${target.origin}//hang`);
    expect(said).toContain("up to 11s of load");
    expect(tookS).toBeLessThan(11);
  });

  // Logic 1, second half: a repo's script whose requests carry k6's own
  // 60-second timeout outlives the step's grace, and every request it sent is
  // cut off. That was "no measurement", the held steps thrown away; it is the
  // ceiling, and a step broken on failed requests. A k6 not told of the grace
  // keeps its own of 30 seconds.
  test("cut off with the step, every request of a script is a broken step, not no measurement", async () => {
    await using target = await stub(4, { hangPath: "/never" });
    await using repo = await materialise({
      "never.js":
        'import http from "k6/http";\nexport default function () { http.get(__ENV.HEALTH_URL.replace(/\\/health$/, "/never")); }\n',
    });
    const begun = performance.now();
    const { result } = await rampOf(
      {
        ...planOf(target.health, repo.root, ...ONE_STEP, "--script", "never.js"),
        waits: { requestTimeoutMs: 500, graceMs: 1000 },
      },
      repo.root,
    );
    expect(performance.now() - begun).toBeLessThan(20_000);
    expect(result.held).toBeNull();
    expect(result.broke).toEqual({ users: 1, bounds: ["failed"] });
    expect(result.steps[0]).toMatchObject({ requests: 1, failed: 1, cutOff: 1, p95Ms: 1000 });
  });
});

/**
 * Runs the bin as an agent at a terminal does, in `root` or in the directory
 * of it named by `from`, and answers what it said and left behind. `stop`
 * is when it is stopped, by each of `signals` right after the other: a promise,
 * or what its progress says by then. `stoppedAt` is when that was.
 */
async function command(
  root: string,
  args: readonly string[],
  {
    stop,
    signals = ["SIGINT", "SIGTERM"],
    from = "",
  }: { stop?: Promise<void> | string; signals?: readonly NodeJS.Signals[]; from?: string } = {},
) {
  const run = Bun.spawn(["bun", join(ROOT, "capacity-ramp.ts"), ...args], {
    cwd: join(root, from),
    stdout: "pipe",
    stderr: "pipe",
  });
  let stoppedAt = 0;
  const stopped = (): void => {
    if (stoppedAt !== 0) return;
    stoppedAt = performance.now();
    for (const signal of signals) run.kill(signal);
  };
  if (stop instanceof Promise) void stop.then(stopped);
  let stderr = "";
  const reading = (async () => {
    for await (const chunk of run.stderr.pipeThrough(new TextDecoderStream())) {
      stderr += chunk;
      if (typeof stop === "string" && stderr.includes(stop)) stopped();
    }
  })();
  const [stdout, status] = await Promise.all([
    new Response(run.stdout).text(),
    run.exited,
    reading,
  ]);
  const written = await readdir(join(root, RESULTS)).catch(() => []);
  return {
    stdout,
    stderr,
    status,
    stoppedAt,
    written: written.toSorted((a, b) => a.localeCompare(b)),
  };
}

/**
 * A result's fields, nested, without its values: an object as its keys, a list
 * as its first element's shape. `previous` is a value here, since a first run
 * has none and a second one does.
 */
type Shape = string | Shape[] | { readonly [key: string]: Shape };

function shapeOf(value: unknown): Shape {
  if (Array.isArray(value)) return [shapeOf(value[0])];
  if (typeof value !== "object" || value === null) return typeof value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]): [string, Shape] => [
      key,
      key === "previous" ? "previous" : shapeOf(field),
    ]),
  );
}

describe("what the command leaves behind", () => {
  test("is the package's capacity-ramp bin, and ships with what it runs", async () => {
    const manifest: unknown = await Bun.file(join(ROOT, "package.json")).json();
    expect(manifest).toMatchObject({ bin: { "capacity-ramp": "./capacity-ramp.ts" } });
    expect(manifest).toHaveProperty(
      "files",
      expect.arrayContaining([
        "capacity-ramp.ts",
        "capacity-ramp-ladder.ts",
        "capacity-ramp.js",
        ".github/actions/_lib/k6.sh",
        ".github/actions/_lib/pinned-tool.sh",
      ]),
    );
  });

  // Invariant 5: the same fields and the same table every run, and a second
  // run of the same measurement names the first one's held step. The wrong
  // implementations are a lookup that never finds its predecessor and a file
  // whose shape depends on the run. The second is stopped once its last step
  // is measured, while its result is written: nothing loads the target by then,
  // and the measurement was made, so it is written whole.
  test("two runs of one measurement: the same shape, and the second names the first", async () => {
    await using target = await stub(4);
    await using repo = await materialise({});
    const args = ["--health", target.health, ...ONE_STEP, "--max-p95", UNREACHABLE_P95];
    const first = await command(repo.root, args);
    expect(first.status).toBe(MEASURED);
    expect(first.stdout).toContain("- Previous run: none of this measurement");
    const second = await command(repo.root, args, { stop: "held:" });
    expect(second.status).toBe(MEASURED);

    expect(second.written).toHaveLength(4);
    const [firstJson = "", secondJson = ""] = second.written.filter((name) =>
      name.endsWith(".json"),
    );
    expect(second.stdout).toContain(`- Previous run: 1 users held, in ${RESULTS}/${firstJson}`);
    expect(second.stdout).toContain(`Written: ${join(repo.root, RESULTS, secondJson)}`);

    const a: unknown = await Bun.file(join(repo.root, RESULTS, firstJson)).json();
    const b: unknown = await Bun.file(join(repo.root, RESULTS, secondJson)).json();
    expect(a).toMatchObject({ held: 1, previous: null });
    expect(b).toMatchObject({ held: 1, previous: { file: `${RESULTS}/${firstJson}`, held: 1 } });
    expect(shapeOf(b)).toEqual(shapeOf(a));

    // Every line but the values: the headings, the list's labels and the
    // tables' heads.
    const form = async (name: string): Promise<string[]> =>
      (await Bun.file(join(repo.root, RESULTS, name.replace(".json", ".md"))).text())
        .split("\n")
        .filter((line) => /^(## |- |\| (Users|Path|---) )/u.test(line))
        .map((line) =>
          line.replace(/:.*$/u, "").replace(/^## Slowest paths at .*/u, "## Slowest paths"),
        );
    expect(await form(secondJson)).toEqual(await form(firstJson));
  });

  // Invariant 4: no measurement is never reported as one. Each exits 1 with
  // its reason and leaves no result; the wrong implementation writes what it
  // had, or reports the steps it finished as a held step.
  test("a health address that does not answer is no measurement", async () => {
    const target = await stub(1);
    const health = target.health;
    await target[Symbol.asyncDispose]();
    await using repo = await materialise({});
    const { status, stderr, written } = await command(repo.root, ["--health", health, ...SMALL]);
    expect(status).toBe(NO_MEASUREMENT);
    expect(stderr).toContain(`no measurement, so no result was written. ${health} did not answer`);
    expect(written).toEqual([]);
  });

  test("a script that sends no request is no measurement", async () => {
    await using target = await stub(4);
    await using repo = await materialise({
      "idle.js": 'import { sleep } from "k6";\nexport default function () { sleep(0.2); }\n',
    });
    const { status, stderr, written } = await command(repo.root, [
      "--health",
      target.health,
      "--script",
      "idle.js",
      ...SMALL,
    ]);
    expect(status).toBe(NO_MEASUREMENT);
    expect(stderr).toContain("k6 recorded no request in the step of 1 users");
    expect(written).toEqual([]);
  });

  // With the k6 itself, and the signals: a run that lets k6 finish its step is
  // over in twenty seconds, and one that leaves the k6 it was running behind
  // has connections open at the target when it has ended.
  test.each<[string, NodeJS.Signals[]]>([
    ["twice, by Ctrl-C and a SIGTERM,", ["SIGINT", "SIGTERM"]],
    ["by its terminal closing", ["SIGHUP"]],
  ])("a run stopped %s during a step ends at once, and is no measurement", async (_, signals) => {
    await using target = await stub(4);
    await using repo = await materialise({});
    const { status, stderr, written, stoppedAt } = await command(
      repo.root,
      ["--health", target.health, "--start-users", "1", "--max-users", "4", "--hold", "20s"],
      { stop: target.loaded, signals },
    );
    await target.unloaded();
    expect(performance.now() - stoppedAt).toBeLessThan(10_000);
    expect(status).toBe(NO_MEASUREMENT);
    expect(stderr).toContain("the run was stopped during the step of 1 users");
    expect(written).toEqual([]);
  });

  test("a run stopped once its last step is measured is a measurement", async () => {
    await using target = await stub(4);
    await using folder = await scratch();
    const stop = new AbortController();
    const { result } = await rampOf(planOf(target.health, folder.root, ...ONE_STEP), folder.root, {
      signal: stop.signal,
      heard: (line) => {
        if (line.includes("held:")) stop.abort();
      },
    });
    expect(stop.signal.aborted).toBe(true);
    expect(result.held).toBe(1);
  });

  // One owner of the steps: a script that sets its own would make the ladder
  // mean nothing, so it is refused by name before a request is sent. Run from
  // a package's directory, as in a monorepo, the script is the one beside the
  // agent: a path read from the repository root instead is a script k6 cannot
  // find, refused for a reason that is not this one.
  test("a script that sets steps of its own is refused by name", async () => {
    await using target = await stub(4);
    await using repo = await materialise({
      "api/staged.js":
        'import http from "k6/http";\nexport const options = { stages: [{ duration: "1s", target: 2 }] };\nexport default function () { http.get(__ENV.HEALTH_URL); }\n',
    });
    const { status, stderr, written } = await command(
      repo.root,
      ["--health", target.health, "--script", "staged.js", ...SMALL],
      { from: "api" },
    );
    expect(status).toBe(WRONG_ARGUMENTS);
    expect(stderr).toContain("--script api/staged.js sets stages");
    expect(stderr).not.toContain("about to hit");
    expect(written).toEqual([]);
  });

  // k6 meets an import of an extension by asking a build service for another k6
  // and running that one as its child: a k6 nobody pinned, which a stop that
  // kills the k6 it started leaves loading the target.
  test("a script that needs another k6 is refused, and no other k6 is asked for", async () => {
    await using target = await stub(4);
    using _ = setting("K6_BUILD_SERVICE_URL", target.origin);
    await using repo = await materialise({
      "extended.js":
        'import redis from "k6/x/redis";\nexport default function () { redis.anything(); }\n',
    });
    const { status, stderr } = await command(repo.root, [
      "--health",
      target.health,
      "--script",
      "extended.js",
      ...ONE_STEP,
    ]);
    expect(status).toBe(WRONG_ARGUMENTS);
    expect(stderr).toContain("k6 cannot read --script extended.js");
    expect(target.asked()).toEqual([]);
  });

  // Coherence 1 and failure 2: a held step is compared only with one of the
  // same measurement, and nothing in `capacity/` that cannot be read as one
  // stops the run. Each decoy is later than the run it must name and differs
  // from it in one field, so a lookup leaving that field out of the identity
  // names the decoy; the paths are given in another order than the earlier run
  // recorded, which a lookup comparing them as given does not find; the file that does not parse, the marked file of an older
  // shape and the file cut short each threw once the whole ramp had run.
  test("the previous run is the latest of the same measurement, and nothing else there stops the run", async () => {
    await using target = await stub(4);
    const same: Measurement = {
      k6: PINNED.version,
      health: target.health,
      paths: ["/other", "/things"],
      script: null,
      steps: [1],
      holdMs: 1000,
      bounds: { failed: 0.01, p95Ms: 60_000 },
    };
    const resultOf = (held: number, measurement: Measurement): string =>
      JSON.stringify({ tool: "capacity-ramp", startedAt: "", measurement, held });
    const decoys = [
      { ...same, k6: "v0.0.1" },
      { ...same, health: `${target.origin}/other` },
      { ...same, paths: ["/things"] },
      { ...same, script: "ramp.js" },
      { ...same, steps: [1, 2] },
      { ...same, holdMs: 2000 },
      { ...same, bounds: { failed: 0.02, p95Ms: 60_000 } },
    ];
    await using repo = await materialise({
      [`${RESULTS}/20260101T000000.000Z.json`]: resultOf(1, same),
      ...Object.fromEntries(
        decoys.map((decoy, at) => [`${RESULTS}/20260102T00000${at}.000Z.json`, resultOf(7, decoy)]),
      ),
      [`${RESULTS}/20260201T000000.000Z.json`]: "// another tool's\n{}\n",
      [`${RESULTS}/20260202T000000.000Z.json`]: JSON.stringify({ tool: "capacity-ramp", held: 10 }),
      [`${RESULTS}/20260203T000000.000Z.json`]: '{"tool":"capacity-ramp","measurement":',
    });
    const { result } = await rampOf(
      planOf(target.health, repo.root, ...ONE_STEP, "--path", "/things", "--path", "/other"),
      repo.root,
    );
    expect(result.previous).toEqual({ file: `${RESULTS}/20260101T000000.000Z.json`, held: 1 });
  });

  test("arguments it cannot read exit 2 with the usage", async () => {
    await using repo = await materialise({});
    const { status, stderr } = await command(repo.root, ["--health", "localhost"]);
    expect(status).toBe(WRONG_ARGUMENTS);
    expect(stderr).toContain("capacity-ramp --health <url>");
  });
});

describe("CI runs no ramp", () => {
  // Invariant 1: the ramp left CI. The reusable workflow and every action it
  // calls are read for the k6 loader; the loader itself is the command's.
  test("no job of check.yml, and no action it calls, loads k6", async () => {
    const workflow = await Bun.file(join(ROOT, ".github/workflows/check.yml")).text();
    const called = [...workflow.matchAll(/dev-config\/\.github\/actions\/([\w-]+)@/gu)].map(
      ([, name]) => name ?? "",
    );
    expect(called).toContain("db-gate");
    expect(workflow).not.toMatch(/k6/iu);
    for (const action of new Set(called)) {
      const directory = join(ROOT, ".github/actions", action);
      for (const file of await readdir(directory)) {
        expect(`${action}/${file}: ${await Bun.file(join(directory, file)).text()}`).not.toMatch(
          /k6\.sh|\$K6\b/u,
        );
      }
    }
  });
});
