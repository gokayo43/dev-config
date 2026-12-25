import { describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { asyncProperty, boolean, nat } from "fast-check";

import { pinnedK6, planFrom, ramp, Unmeasured } from "../capacity-ramp-ladder.ts";
import { check } from "../property.ts";
import { owning, scratch } from "./tree.ts";

/**
 * A stop ends the ramp's child at once, whatever moment it comes at, and
 * leaves none behind. The child here is a program that never finishes by
 * itself, in the place of k6 and of the `curl` that fetches it: it opens a
 * connection to the case as it starts and holds it for `ENDLESS_S`, so a child
 * still running is a connection still open, whoever its parent is by then.
 *
 * The likeliest wrong stop is a listener added after something was awaited: a
 * stop that arrived before it is never passed on, and the child runs its whole
 * time.
 */

const ENDLESS_S = 20;

/** Far above what a killed process takes to go on a busy box, and half of what one left alone takes. */
const AT_ONCE_MS = 10_000;

interface Endless extends AsyncDisposable {
  /** The folder the program lies in, for a `PATH` or a cache. */
  readonly root: string;
  readonly program: string;
  /** Answers at once, and is what a plan here checks before its first step. */
  readonly health: string;
  /** Accepts a request and never answers it. */
  readonly silent: string;
  /** Settles once a child runs, or once `silent` was asked. */
  readonly running: Promise<void>;
  /** Settles once no child runs. */
  readonly gone: () => Promise<void>;
}

async function endless(name: string): Promise<Endless> {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await scratch());
  const running = Promise.withResolvers<void>();
  const closed: Promise<void>[] = [];
  const closing = new Map<object, () => void>();
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (socket) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        closed.push(promise);
        closing.set(socket, resolve);
        running.resolve();
      },
      close: (socket) => {
        closing.get(socket)?.();
      },
      data: () => undefined,
    },
  });
  making.defer(() => {
    listener.stop(true);
  });
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request) => {
      if (!request.url.endsWith("/silent")) return new Response("ok");
      running.resolve();
      return await new Promise<Response>(() => undefined);
    },
  });
  making.defer(async () => {
    await target.stop(true);
  });
  const program = join(root, name);
  await writeFile(
    program,
    `#!/bin/bash\nexec 3<>/dev/tcp/127.0.0.1/${listener.port}\nexec sleep ${ENDLESS_S}\n`,
  );
  await chmod(program, 0o755);
  return owning(making, {
    root,
    program,
    health: `${target.url.href}health`,
    silent: `${target.url.href}silent`,
    running: running.promise,
    gone: async () => {
      await Promise.all(closed);
    },
  });
}

/** What a stop gave: the run's own answer to it, and how long after the stop the run and its children were over. */
interface Stopped {
  readonly error: unknown;
  readonly ms: number;
}

/** Starts `run` and stops it when `moment` settles, or in its first await where there is none. */
async function stoppedAt(
  children: Endless,
  run: (signal: AbortSignal) => Promise<unknown>,
  moment: Promise<void> | undefined,
  stop: AbortController = new AbortController(),
): Promise<Stopped> {
  const ended = run(stop.signal).then(
    () => undefined,
    (error: unknown) => error,
  );
  await moment;
  const at = performance.now();
  stop.abort();
  const error = await ended;
  await children.gone();
  return { error, ms: performance.now() - at };
}

/** The event loop's next `count` turns, each of which lets what the run awaits go one step on. */
async function turns(count: number): Promise<void> {
  // oxlint-disable-next-line anti-slop/no-real-timers -- a turn of the loop and no length of time: the run's own file and process calls are what goes on in it
  for (let at = 0; at < count; at++) await new Promise((next) => setImmediate(next));
}

function fetching(children: Endless): (signal: AbortSignal) => Promise<unknown> {
  return async (signal) =>
    await pinnedK6(
      { PATH: `${children.root}:${process.env["PATH"] ?? ""}`, XDG_CACHE_HOME: children.root },
      signal,
    );
}

function ramping(
  children: Endless,
  {
    health = children.health,
    script = false,
    log = () => undefined,
  }: { health?: string; script?: boolean; log?: (line: string) => void } = {},
): (signal: AbortSignal) => Promise<unknown> {
  const args = ["--health", health, ...(script ? ["--script", "own.js"] : [])];
  return async (signal) =>
    await ramp(
      planFrom(args, children.root),
      { k6: children.program, k6Version: "v0.0.0", log, signal },
      children.root,
    );
}

function expectAtOnce({ error, ms }: Stopped, said: string): void {
  expect(error).toBeInstanceOf(Unmeasured);
  expect(String(error)).toContain(`the run was stopped ${said}`);
  expect(ms).toBeLessThan(AT_ONCE_MS);
}

describe("a stop while the pinned k6 is fetched", () => {
  const SAID = "while the pinned k6 was being fetched";

  test("before the loader started", async () => {
    await using children = await endless("curl");
    expectAtOnce(await stoppedAt(children, fetching(children), undefined), SAID);
  });

  // The loader is a shell and the download its child, so a stop that ends the
  // shell alone waits for the whole download.
  test("during the download", async () => {
    await using children = await endless("curl");
    expectAtOnce(await stoppedAt(children, fetching(children), children.running), SAID);
  });
});

describe("a stop of the ramp", () => {
  test("while k6 reads the repo's script", async () => {
    await using children = await endless("k6");
    expectAtOnce(
      await stoppedAt(children, ramping(children, { script: true }), children.running),
      "while the script was read",
    );
  });

  test("while the health address does not answer", async () => {
    await using children = await endless("k6");
    expectAtOnce(
      await stoppedAt(children, ramping(children, { health: children.silent }), children.running),
      "during the health check",
    );
  });

  // The moment the bug was at: the step is announced, and its k6 not started.
  test("as a step begins", async () => {
    await using children = await endless("k6");
    const stop = new AbortController();
    const began = Promise.withResolvers<void>();
    const run = ramping(children, {
      log: (line) => {
        if (!line.includes("step 1 of")) return;
        stop.abort();
        began.resolve();
      },
    });
    expectAtOnce(
      await stoppedAt(children, run, began.promise, stop),
      "during the step of 10 users",
    );
  });

  test("during a step", async () => {
    await using children = await endless("k6");
    expectAtOnce(
      await stoppedAt(children, ramping(children), children.running),
      "during the step of 10 users",
    );
  });
});

// The moments between the named ones, by how many turns of the loop the run has
// had: a listener added after any await of the run is late for a stop that
// comes in that await.
test("a stop at any moment ends the run at once and leaves no child", async () => {
  await check(
    asyncProperty(nat({ max: 60 }), boolean(), async (count, script) => {
      await using children = await endless("k6");
      expectAtOnce(await stoppedAt(children, ramping(children, { script }), turns(count)), "");
    }),
    { numRuns: 60, endOnFailure: true },
  );
});
