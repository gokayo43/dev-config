import { describe, expect, test } from "bun:test";
import { chmod, mkdir, open, readdir, stat } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";

import { isList, record } from "../.github/actions/_lib/gate.ts";
import { actionStep } from "./action-step.ts";
import { scratch } from "./tree.ts";

/**
 * The Bun action's first step, run from action.yml as GitHub runs it, against a
 * server of the case's own in the registry's place. Its home folder is the
 * case's, so the Bun of the machine running the suite is never in reach, and a
 * `uname` first on the PATH says which machine the step is on.
 */

const ACTION = new URL("../.github/actions/bun/action.yml", import.meta.url).pathname;

const ASKED = "1.4.4";
const OLD = "1.4.3";
const OTHER = "1.5.0";
/** What the registry is asked for, for the build with AVX2 and the one without alike. */
const PACKAGE_PATH = /^\/@oven\/(bun-linux-x64(?:-baseline)?)\/-\/\1-1\.4\.4\.tgz$/u;
/** The limit the case hands in for a stall, in seconds, and the time a run may take with it. */
const LIMIT = 1;
const WITHIN = 4000;

type Answer = "package" | "other version" | "503" | "nothing at all" | "half a file" | "a stall";

/** A Bun as npm's package holds it: a script at package/bin/bun that answers `said` for its version. */
async function bunPackage(root: string, said: string): Promise<Buffer> {
  const tree = join(root, `package-${said}`);
  await mkdir(join(tree, "package", "bin"), { recursive: true });
  await Bun.write(join(tree, "package", "bin", "bun"), `#!/bin/sh\necho ${said}\n`);
  await chmod(join(tree, "package", "bin", "bun"), 0o755);
  const file = join(root, `bun-${said}.tgz`);
  const tar = Bun.spawn(["tar", "-czf", file, "-C", tree, "package"]);
  expect(await tar.exited).toBe(0);
  return Buffer.from(await Bun.file(file).arrayBuffer());
}

/** The registry's stand-in, which answers every request as `answer` says and keeps the path of each. */
async function registry(root: string, answer: Answer) {
  const body = await bunPackage(root, answer === "other version" ? OTHER : ASKED);
  const asked: string[] = [];
  const sockets = new Set<Socket>();
  const head = (status: string, length: number): string =>
    `HTTP/1.1 ${status}\r\nContent-Length: ${length}\r\nConnection: close\r\n\r\n`;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("data", (request) => {
      asked.push(request.toString().split(" ")[1] ?? "");
      if (answer === "a stall") return;
      if (answer === "nothing at all") socket.destroy();
      else if (answer === "503") socket.end(head("503 Service Unavailable", 0));
      else if (answer === "half a file") {
        socket.write(head("200 OK", body.length));
        socket.write(body.subarray(0, body.length / 2));
        socket.destroy();
      } else socket.end(Buffer.concat([Buffer.from(head("200 OK", body.length)), body]));
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the stand-in has no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    asked,
    [Symbol.asyncDispose]: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((closed) => server.close(closed));
    },
  };
}

/** A machine with a home folder of its own, a checkout whose package.json names `packageManager`, and a Bun answering `there` in ~/.bun/bin, or no ~/.bun at all. */
async function machine(root: string, packageManager: string, there: string | null, uname: string) {
  const home = join(root, "home");
  const bin = join(home, ".bun", "bin");
  await mkdir(home, { recursive: true });
  if (there !== null) {
    await Bun.write(join(bin, "bun"), `#!/bin/sh\necho ${there}\n`);
    await chmod(join(bin, "bun"), 0o755);
  }
  const checkout = join(root, "checkout");
  await Bun.write(join(checkout, "package.json"), JSON.stringify({ packageManager }));
  const tools = join(root, "tools");
  await Bun.write(join(tools, "uname"), `#!/bin/sh\necho '${uname}'\n`);
  await chmod(join(tools, "uname"), 0o755);
  return { home, bin, checkout, tools, output: join(root, "github-output") };
}

/** Runs the step for `version` on `on`, against `url`, and says how long it took. */
async function ran(on: Awaited<ReturnType<typeof machine>>, version: string, url: string) {
  await Bun.write(on.output, "");
  const started = performance.now();
  const { status, stdout } = await actionStep(
    "bun",
    "bun.sh",
    { "inputs.bun-version": version },
    on.checkout,
    {
      HOME: on.home,
      PATH: `${on.tools}:${Bun.env["PATH"] ?? ""}`,
      GITHUB_OUTPUT: on.output,
      BUN_REGISTRY: url,
      BUN_REGISTRY_SECONDS: String(LIMIT),
    },
  );
  return {
    status,
    stdout,
    took: performance.now() - started,
    output: await Bun.file(on.output).text(),
  };
}

/** What the Bun at `path` answers for its version. */
async function answeredBy(path: string): Promise<string> {
  return (
    await new Response(Bun.spawn([path, "--version"], { stdout: "pipe" }).stdout).text()
  ).trim();
}

describe("Bun from npm's registry", () => {
  /** The step run against a registry that serves the package, and what it must leave: the package's Bun alone, under its name. */
  async function fetchedWell(
    on: Awaited<ReturnType<typeof machine>>,
    url: string,
    asked: string[],
  ) {
    const step = await ran(on, "", url);
    expect(step.status).toBe(0);
    expect(step.stdout).toBe(`Bun ${ASKED} came from npm's registry\n`);
    expect(step.output).toBe(`version=${ASKED}\n`);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(PACKAGE_PATH);
    expect(await readdir(on.bin)).toEqual(["bun"]);
    expect(await answeredBy(join(on.bin, "bun"))).toBe(ASKED);
  }

  // Invariant 1: the job runs the Bun it asked for, on a machine that holds
  // none yet, as GitHub's own runners do. Empty `bun-version` takes
  // packageManager's.
  test("where no Bun stands, the package's Bun is put in its place", async () => {
    await using folder = await scratch();
    const on = await machine(folder.root, `bun@${ASKED}`, null, "Linux x86_64");
    await using server = await registry(folder.root, "package");
    await fetchedWell(on, server.url, server.asked);
  });

  // A job already running the Bun that stands there keeps the file it opened.
  // The likeliest wrong steps write the package's Bun into ~/.bun/bin/bun
  // itself, or copy it there, which keeps the old file's inode and changes what
  // a job holding it open reads.
  test("a Bun of another version is replaced by one rename", async () => {
    await using folder = await scratch();
    const on = await machine(folder.root, `bun@${ASKED}`, OLD, "Linux x86_64");
    await using server = await registry(folder.root, "package");
    await using held = await open(join(on.bin, "bun"), "r");
    const before = await held.stat();

    await fetchedWell(on, server.url, server.asked);

    expect((await stat(join(on.bin, "bun"))).ino).not.toBe(before.ino);
    expect(await held.readFile("utf8")).toBe(`#!/bin/sh\necho ${OLD}\n`);
  });

  // The fleet's own runners keep ~/.bun between jobs. The likeliest wrong step
  // fetches whatever stands there, which costs every job the download and
  // replaces a file other jobs on the machine run.
  test("a Bun that already answers the version is left alone and nothing is fetched", async () => {
    await using folder = await scratch();
    const on = await machine(folder.root, "bun@0.0.1", ASKED, "Linux x86_64");
    await using server = await registry(folder.root, "package");
    const before = await stat(join(on.bin, "bun"));

    const step = await ran(on, ASKED, server.url);

    expect(step).toMatchObject({
      status: 0,
      stdout: `Bun ${ASKED} is in ${on.bin} already\n`,
      output: `version=${ASKED}\n`,
    });
    expect(server.asked).toEqual([]);
    expect((await stat(join(on.bin, "bun"))).ino).toBe(before.ino);
  });

  // Invariants 2 and 1: a registry that refuses, drops the connection, sends
  // half a file, stalls, or serves another Bun fails no job, takes no longer
  // than the limit, leaves the Bun that stood there as it was and no file of its
  // own beside it, and lets setup-bun fetch from GitHub. The likeliest wrong
  // steps end with curl's status, hand curl no limit, write into the Bun's own
  // name, and put the package's Bun in place without asking its version.
  test.each([
    ["503", "(curl: (22) The requested URL returned error: 503)"],
    ["nothing at all", "(curl: (52) Empty reply from server)"],
    ["half a file", "(curl: (18) "],
    ["a stall", `(curl: (28) Operation timed out after `],
    ["other version", `(its package held no Bun that answers ${ASKED})`],
  ] as const)(
    "a registry that answers %s fails nothing and leaves the Bun there as it was",
    async (answer, why) => {
      await using folder = await scratch();
      const on = await machine(folder.root, `bun@${ASKED}`, OLD, "Linux x86_64");
      await using server = await registry(folder.root, answer);
      const before = await stat(join(on.bin, "bun"));

      const step = await ran(on, ASKED, server.url);

      expect(step.status).toBe(0);
      expect(step.took).toBeLessThan(WITHIN);
      expect(step.stdout).toStartWith(`Bun ${ASKED} did not come from npm's registry ${why}`);
      expect(step.stdout).toEndWith(", so setup-bun fetches it from GitHub\n");
      expect(step.stdout.split("\n")).toHaveLength(2);
      expect(step.output).toBe(`version=${ASKED}\n`);
      expect(server.asked).toHaveLength(1);
      expect(await readdir(on.bin)).toEqual(["bun"]);
      expect((await stat(join(on.bin, "bun"))).ino).toBe(before.ino);
      expect(await answeredBy(join(on.bin, "bun"))).toBe(OLD);
    },
    WITHIN * 2,
  );

  // Invariant 5: npm's package is x64 Linux's alone. The likeliest wrong step
  // asks for it on an ARM runner, which costs every job there the download.
  test("on another machine nothing is fetched and the step says so", async () => {
    await using folder = await scratch();
    const on = await machine(folder.root, `bun@${ASKED}`, null, "Linux aarch64");
    await using server = await registry(folder.root, "package");

    const step = await ran(on, "", server.url);

    expect(step).toMatchObject({
      status: 0,
      stdout: `npm's registry is read for Linux on x64 alone, so setup-bun fetches Bun ${ASKED} from GitHub\n`,
      output: `version=${ASKED}\n`,
    });
    expect(server.asked).toEqual([]);
    expect(await readdir(on.home)).toEqual([]);
  });
});

// The step after bun.sh. Without the version handed on, setup-bun takes the
// newest Bun in a repository whose package.json names none, so its checks pass on
// another Bun than the one asked for and nothing says so.
test("setup-bun is handed the version bun.sh settled on, and no cache", async () => {
  const document = record(Bun.YAML.parse(await Bun.file(ACTION).text()));
  const steps = record(document["runs"])["steps"];
  const [first, second, ...others] = (isList(steps) ? [...steps] : []).map(record);
  expect(first?.["id"]).toBe("npm");
  expect(second?.["uses"]).toStartWith("oven-sh/setup-bun@");
  expect(second?.["with"]).toEqual({
    "bun-version": "${{ steps.npm.outputs.version }}",
    "no-cache": true,
  });
  expect(others).toEqual([]);
});

describe("a version setup-bun would ask GitHub to resolve", () => {
  // setup-bun resolves anything but three plain numbers through GitHub's API,
  // so the job would run whatever that answers, or wait on it. The likeliest
  // wrong steps take the version as it comes, or test it with a pattern that
  // is not anchored at its end and lets a hash through.
  test.each([
    ["bun-version", `${ASKED}+3f2a1b0`, `bun@${ASKED}`],
    ["bun-version", `v${ASKED}`, `bun@${ASKED}`],
    ["bun-version", "latest", `bun@${ASKED}`],
    ["packageManager in package.json", "", `bun@${ASKED}+3f2a1b0`],
    ["packageManager in package.json", "", "pnpm@9.15.0"],
  ] as const)(
    "%s asking for '%s' (packageManager %s) fails the step with one line",
    async (from, version, packageManager) => {
      await using folder = await scratch();
      const on = await machine(folder.root, packageManager, null, "Linux x86_64");
      await using server = await registry(folder.root, "package");

      const step = await ran(on, version, server.url);

      const asked = version || packageManager.replace(/^bun@/u, "");
      expect(step).toMatchObject({
        status: 1,
        stdout: `::error::${from} asks for Bun '${asked}', which is not three plain numbers such as 1.4.4, and setup-bun would ask GitHub to resolve it\n`,
        output: "",
      });
      expect(server.asked).toEqual([]);
      expect(await readdir(on.home)).toEqual([]);
    },
  );
});
