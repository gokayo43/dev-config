/**
 * The `bun-tools` command as a repo runs it, from the built file: over the Bun
 * this checkout installed, and over a stand-in program where a case has to say
 * how the program ends.
 */
import { describe, expect, test } from "bun:test";
import { chmod, link, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readConfig, record } from "../.github/actions/_lib/gate.ts";
import { only } from "../narrowing.ts";
import { type Fixture, materialise, outside, owning, type Tree } from "./tree.ts";

const REPO = dirname(import.meta.dir);
const COMMAND = join(REPO, "dist/bun-tools.js");
const BUN = process.execPath;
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
 * The built command in a package of its own, laid out as an install lays this
 * one out, beside `script` in the place of every Bun it could pick there; with
 * no script, beside no Bun at all, nor below this checkout's.
 */
async function standIn(script?: string): Promise<{ readonly command: string } & Fixture> {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(await outside());
  await Bun.write(join(root, "package.json"), Bun.file(join(REPO, "package.json")));
  const command = join(root, "dist/bun-tools.js");
  await Bun.write(command, Bun.file(COMMAND));
  // Where there is none, Bun installs what a file asks for as it runs.
  await mkdir(join(root, "node_modules"));
  for (const name of script === undefined ? [] : Object.keys(PINS)) {
    const held = join(root, "node_modules", name);
    await mkdir(join(held, "bin"), { recursive: true });
    await Bun.write(join(held, "package.json"), JSON.stringify({ name, version: "9.8.7" }));
    await Bun.write(join(held, "bin/bun"), `#!/bin/sh\n${script}\n`);
    await chmod(join(held, "bin/bun"), 0o755);
  }
  return owning(making, { root, command });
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
  ["the repo's own Bun", BUN],
])("under %s", (_, runtime) => {
  const command = async (args: readonly string[], stdin?: string): Promise<Ran> => {
    await using repo = await materialise(APP);
    return await run([runtime, COMMAND, ...args], repo.root, stdin);
  };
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

// 92 columns, between Prettier's 80, which Bun takes by default, and oxfmt's 100.
const WIDE =
  "export const aaaaaaaaaaaaaaaaaaaaaaaaa = { bbbbbbbbbbbbbbbbbbb: 1, ccccccccccccccccccc: 2 };\n";

test.each([
  ["at oxfmt's width where the repo has no formatter config", {}, 1],
  ["at the width a config file states", { ".oxfmtrc.json": '{ "printWidth": 60 }' }, 4],
])("fmt formats %s", async (_, config, lines) => {
  // Outside this checkout, whose own formatter config the formatter would find above it.
  await using repo = await outside();
  for (const [path, contents] of Object.entries({ ...APP, ...config })) {
    await Bun.write(join(repo.root, path), contents);
  }
  const ran = await run([BUN, COMMAND, "fmt", "--stdin-filepath", "a.ts"], repo.root, WIDE);
  expect(ran.out.trimEnd().split("\n")).toHaveLength(lines);
});

/* On 25 December 2026 a format run went into an install set aside as
   `node_modules.old` and rewrote 43,121 files of bun's store, and with them
   every other install on the machine. */
describe("a package linked to an installer's store", () => {
  const UGLY = "var   a = 'x'\nexport { a }\n";
  const TIDY = 'var a = "x";\nexport { a };\n';
  const REFUSED = 125;

  /** A repository whose own source is ugly, with one package linked below `folder`, and `ignored` in its `.gitignore`. */
  async function holding(folder: string, ignored: string) {
    await using making = new AsyncDisposableStack();
    const store = making.use(await outside()).root;
    const { root } = making.use(
      await materialise({
        ".gitignore": `${ignored}\n`,
        ".oxlintrc.json": '{ "rules": { "no-var": "error" } }\n',
        "src/own.js": UGLY,
      }),
    );
    await mkdir(join(root, folder, "held"), { recursive: true });
    for (const [name, contents] of [
      ["package.json", '{ "name":   "held" }'],
      ["index.js", UGLY],
    ] as const) {
      await Bun.write(join(store, name), contents);
      await link(join(store, name), join(root, folder, "held", name));
    }
    const read = async (path: string) => await Bun.file(path).text();
    return owning(making, {
      root,
      own: async () => await read(join(root, "src/own.js")),
      stored: async () => await read(join(store, "index.js")),
    });
  }

  test.each([
    ["the whole repository", ["fmt"], ""],
    ["the whole repository", ["lint", "--fix"], ""],
    ["a file named outright, ignored or not", ["fmt", "node_modules.old/held/index.js"], "/src"],
    ["the repository from below", ["fmt", "--cwd=.."], ""],
    ["everything, past a `--`", ["fmt", "--", "."], ""],
  ])("over %s, %j writes nothing", async (_, asked, ignored) => {
    await using repo = await holding("node_modules.old", ignored);
    const below = asked.includes("--cwd=..") ? join(repo.root, "src") : repo.root;
    const ran = await run([BUN, COMMAND, ...asked], below);
    expect(ran).toMatchObject({ status: REFUSED, out: "" });
    expect(ran.said).toContain("nothing was written: ");
    expect([await repo.own(), await repo.stored()]).toEqual([UGLY, UGLY]);
  });

  // git lists nothing of a repository inside this one, and the tools go in.
  test("in a repository inside this one is found too", async () => {
    await using repo = await holding("inner/node_modules.old", "");
    await run(["git", "init", "--quiet"], join(repo.root, "inner"));
    const ran = await run([BUN, COMMAND, "fmt"], repo.root);
    expect(ran.status).toBe(REFUSED);
    expect(ran.said).toContain("inner/node_modules.old/held/");
    expect(await repo.stored()).toBe(UGLY);
  });

  test.each([
    ["in node_modules, ignored or not", "node_modules", "", ["fmt"]],
    ["set aside and ignored", "node_modules.old", "/node_modules.old", ["fmt"]],
    ["outside the folder that was asked for", "node_modules.old", "", ["fmt", "src"]],
  ])("%s does not keep fmt from the rest", async (_, folder, ignored, asked) => {
    await using repo = await holding(folder, ignored);
    expect((await run([BUN, COMMAND, ...asked], repo.root)).status).toBe(0);
    expect([await repo.own(), await repo.stored()]).toEqual([TIDY, UGLY]);
  });

  test.each([
    [["fmt", "--check"], 1],
    [["fmt", "-lu"], 1],
    [["fmt", "--list-files"], 0],
    [["fmt", "--help"], 0],
    [["fmt", "--stdin-filepath", "a.js"], 0],
    [["lint"], 1],
    [["lint", "--fix", "--help"], 0],
  ])("%j, which writes nothing, is not refused", async (asked, status) => {
    await using repo = await holding("node_modules.old", "");
    expect((await run([BUN, COMMAND, ...asked], repo.root, UGLY)).status).toBe(status);
    expect(await repo.stored()).toBe(UGLY);
  });
});

test("a run that cannot list its files writes nothing", async () => {
  await using held = await standIn('case "$*" in *--list-files*) exit 3;; esac; echo wrote');
  const ran = await run([BUN, held.command, "fmt"], dirname(held.command));
  expect(ran).toMatchObject({ status: 125, out: "" });
  expect(ran.said).toContain("it could not list its files");
});

test.each([["run"], ["install"], ["--version"], [""]])("refuses %p", async (asked) => {
  await using held = await standIn("echo ran");
  const ran = await run(
    [BUN, held.command, ...(asked === "" ? [] : [asked])],
    dirname(held.command),
  );
  expect(ran).toMatchObject({ status: 2, out: "" });
  expect(ran.said).toContain("bun-tools: runs lint, fmt, check and nothing else");
});

test("says what brings this machine's Bun where it is not installed", async () => {
  await using held = await standIn();
  const ran = await run([BUN, held.command, "lint"], dirname(held.command));
  expect(ran).toMatchObject({ status: 127, out: "" });
  expect(ran.said).toMatch(
    /^bun-tools: @oven\/bun-\S+, which holds Bun for this machine, is not installed\. /,
  );
  expect(ran.said).toContain("left the optional dependencies out, install again with them");
  expect(ran.said).toContain("run `bun update @gokayo43/dev-config` once it is older");
});

test("ends with 128 and the signal that ended the program", async () => {
  await using held = await standIn("kill -KILL $$");
  expect((await run([BUN, held.command, "lint"], dirname(held.command))).status).toBe(137);
});

test.each([
  ["SIGTERM"],
  ["SIGINT"],
  ["SIGHUP"],
  ["SIGQUIT"],
  ["SIGALRM"],
  ["SIGUSR1"],
  ["SIGUSR2"],
] as const)("hands %s to the program and waits for its end", async (signal) => {
  await using held = await standIn(`trap "exit 5" ${signal.slice(3)}; echo ready; read -r _`);
  for (const runtime of ["node", BUN]) {
    const it = Bun.spawn([runtime, held.command, "lint"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    await it.stdout.getReader().read();
    it.kill(signal);
    expect([runtime, await it.exited]).toEqual([runtime, 5]);
  }
});
