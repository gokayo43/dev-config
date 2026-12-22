/**
 * The `bun-tools` command as a repo runs it, from the built file: over the Bun
 * this checkout installed, and over a stand-in program where a case has to say
 * how the program ends.
 */
import { describe, expect, test } from "bun:test";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readConfig, record } from "../.github/actions/_lib/gate.ts";
import { only } from "../narrowing.ts";
import { materialise, scratch, type Tree } from "./tree.ts";

const REPO = dirname(import.meta.dir);
const COMMAND = join(REPO, "dist/bun-tools.js");
const PINS = record((await readConfig(REPO, "package.json")).contents?.["optionalDependencies"]);

interface Ran {
  readonly status: number;
  readonly out: string;
  readonly said: string;
}

async function run(argv: readonly string[], cwd: string, stdin = ""): Promise<Ran> {
  const ran = Bun.spawn([...argv], {
    cwd,
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, said, status] = await Promise.all([
    new Response(ran.stdout).text(),
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  return { status, out, said };
}

/**
 * The built command in a folder of its own, beside `script` in the place of
 * every Bun it could pick there; with no script, beside no Bun at all.
 */
async function standIn(script?: string): Promise<string> {
  const root = await scratch();
  await Bun.write(join(root, "package.json"), '{ "type": "module" }');
  const command = join(root, "bun-tools.js");
  await Bun.write(command, Bun.file(COMMAND));
  for (const name of script === undefined ? [] : Object.keys(PINS)) {
    const held = join(root, "node_modules", name);
    await mkdir(join(held, "bin"), { recursive: true });
    await Bun.write(join(held, "package.json"), JSON.stringify({ name, version: "9.8.7" }));
    await Bun.write(join(held, "bin/bun"), `#!/bin/sh\n${script}\n`);
    await chmod(join(held, "bin/bun"), 0o755);
  }
  return command;
}

test("every platform's Bun is pinned at one exact version, and npm's `bun` is not among them", () => {
  const versions = [...new Set(Object.values(PINS))];
  expect(only(versions)).toMatch(/^\d+\.\d+\.\d+$/);
  // The package named `bun` puts a `bun` in every package script's path.
  expect(Object.keys(PINS).filter((name) => !name.startsWith("@oven/bun-"))).toEqual([]);
});

// A repo whose own scripts carry the three names, which a bare `bun lint` runs
// in place of its linter.
const OWN = 'echo "the script of the repo"; exit 3';
const APP: Tree = {
  "package.json": JSON.stringify({ scripts: { lint: OWN, fmt: OWN, check: OWN } }),
  ".oxlintrc.json": '{ "rules": { "no-debugger": "error" } }',
  "tsconfig.json": '{ "compilerOptions": { "strict": true, "noEmit": true }, "include": ["src"] }',
  "src/app.ts": 'debugger;\nexport const held: number = "a word";\n',
};

describe.each([
  ["Node", "node"],
  ["the repo's own Bun", process.execPath],
])("under %s", (_, runtime) => {
  const command = async (args: readonly string[], stdin?: string): Promise<Ran> =>
    await run([runtime, COMMAND, ...args], await materialise(APP), stdin);
  const firstLine = (ran: Ran): string | undefined => ran.said.split("\n")[0];
  const pinned = String(only([...new Set(Object.values(PINS))]));

  test("lint names itself on stderr and leaves stdout to the linter", async () => {
    const ran = await command(["lint", "--format=json", "."]);
    expect(firstLine(ran)).toBe(`bun lint ${pinned}`);
    const report = record(JSON.parse(ran.out));
    expect(report["diagnostics"]).toMatchObject([
      { code: "eslint(no-debugger)", filename: "src/app.ts" },
    ]);
    expect(ran.status).toBe(1);
  });

  test("fmt formats what it is given on stdin", async () => {
    const ran = await command(["fmt", "--stdin-filepath", "a.ts"], "const   a = 'x'\n");
    expect(firstLine(ran)).toBe(`bun fmt ${pinned}`);
    expect(ran).toMatchObject({ status: 0, out: 'const a = "x";\n' });
  });

  test("check reports a type error and fails", async () => {
    const ran = await command(["check"]);
    expect(firstLine(ran)).toBe(`bun check ${pinned}`);
    expect(ran.out + ran.said).toContain("TS2322");
    expect(ran.status).not.toBe(0);
  });
});

test.each([["run"], ["install"], ["--version"], [""]])("refuses %p", async (asked) => {
  const command = await standIn("echo ran");
  const ran = await run(["node", command, ...(asked === "" ? [] : [asked])], dirname(command));
  expect(ran).toMatchObject({ status: 2, out: "" });
  expect(ran.said).toContain("bun-tools: runs lint, fmt, check and nothing else");
});

test("says what to install where this machine's Bun is not installed", async () => {
  const command = await standIn();
  const ran = await run(["node", command, "lint"], dirname(command));
  expect(ran).toMatchObject({ status: 127, out: "" });
  expect(ran.said).toMatch(
    /^bun-tools: @oven\/bun-\S+, which holds Bun for this machine, is not installed: install .+\n$/,
  );
});

test("ends with 128 and the signal that ended the program", async () => {
  const command = await standIn("kill -KILL $$");
  expect((await run(["node", command, "lint"], dirname(command))).status).toBe(137);
});

test.each([["SIGTERM"], ["SIGINT"], ["SIGHUP"]] as const)(
  "hands %s to the program and waits for its end",
  async (signal) => {
    const command = await standIn(`trap "exit 5" ${signal.slice(3)}; echo ready; read -r _`);
    const it = Bun.spawn(["node", command, "lint"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    await it.stdout.getReader().read();
    it.kill(signal);
    expect(await it.exited).toBe(5);
  },
);
