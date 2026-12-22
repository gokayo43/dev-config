/**
 * What `up` boots a worktree from: the recipe, checked before anything starts,
 * and exactly the environment the child is handed, with the values file that
 * hands the same values to an agent. The derivations are graded here as plain
 * functions; the CLI cases run the real binary against real worktrees, and the
 * ones whose recipe names a database start a real Postgres container.
 */
import { describe, expect, test } from "bun:test";
import { asyncProperty, array, constantFrom, string } from "fast-check";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  admission,
  bootEnvironment,
  containerName,
  containerRun,
  DATABASE_DATA,
  leaseExpired,
  machineFrom,
  PASSED_THROUGH,
  readsBack,
  recipeFrom,
  SET_BY_TOOL,
  valuesText,
} from "../dev-server-derive.ts";
import type { RecipeContext } from "../dev-server-recipe.ts";
import { check } from "../property.ts";
import { answers, docker, POSTGRES, scratchRepo } from "./dev-server-fixture.ts";

/**
 * What a shell between the tool and the app adds to the environment by itself:
 * `sh` exports `PWD`, and a `bun` that is a bash script, as this box's queueing
 * shim is, exports `SHLVL`. Neither is a variable anyone handed the app.
 */
const SHELLS_OWN = new Set(["PWD", "SHLVL", "OLDPWD", "_"]);

/** A recipe module's text, the way a repo writes `dev-server.recipe.ts`. */
const recipe = (body: string): string => `export default ${body};\n`;

/** A server that prints the environment it was handed, as one line the log keeps, and answers. */
const PRINTS_ENVIRONMENT = `console.log("ENV " + JSON.stringify(process.env));
Bun.serve({ port: Number(process.env["PORT"]), hostname: process.env["HOST"], fetch: () => new Response("ok") });
`;

/** A server that answers with what its prepare built, which is how a stale boot shows itself. */
const SERVES_BUILD = `const page = await Bun.file("build.txt").text();
Bun.serve({ port: Number(process.env["PORT"]), hostname: process.env["HOST"], fetch: () => new Response(page) });
`;

const context: RecipeContext = { stateDir: "/state", secret: (name) => `secret-of-${name}` };

/** The refusal a call throws, or a failing case where it throws none. */
function refusalOf(call: () => void): string {
  try {
    call();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected a refusal, and the call returned");
}

/** The environment a `PRINTS_ENVIRONMENT` boot printed, from its log. */
async function printedEnvironment(log: string): Promise<Record<string, string>> {
  const lines = (await readFile(log, "utf8")).split("\n").filter((line) => line.startsWith("ENV "));
  const last = lines.at(-1);
  if (last === undefined) throw new Error(`${log} holds no printed environment`);
  const parsed: unknown = JSON.parse(last.slice("ENV ".length));
  if (typeof parsed !== "object" || parsed === null) throw new Error(`not an environment: ${last}`);
  return Object.fromEntries(Object.entries(parsed).map(([name, value]) => [name, String(value)]));
}

/** A values file, read back into its variables. */
async function valuesIn(path: string): Promise<Record<string, string>> {
  const text = await readFile(path, "utf8");
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

describe("the recipe", () => {
  test("takes a serve command alone, and every field it has", () => {
    // The wrong implementation demands every field, or drops one it was given:
    // a recipe with no prepare is the default recipe's own shape.
    const alone = recipeFrom({ serve: "bun run dev" }, "r.ts");
    expect(alone.serve).toBe("bun run dev");
    expect(alone.prepare).toEqual([]);
    expect(alone.database).toBeNull();
    expect(alone.env(context)).toEqual({});
    const full = recipeFrom(
      {
        serve: "bun .output/server/index.mjs",
        prepare: ["bun run db:migrate", "bun run build"],
        database: { image: POSTGRES },
        env: ({ secret }: RecipeContext) => ({ AUTH_SECRET: secret("auth") }),
      },
      "r.ts",
    );
    expect(full.prepare).toEqual(["bun run db:migrate", "bun run build"]);
    expect(full.database).toEqual({ image: POSTGRES });
    expect(full.env(context)).toEqual({ AUTH_SECRET: "secret-of-auth" });
  });

  test("refuses a default export that is not a recipe, naming the file and the field", () => {
    // The wrong implementation reads the fields it knows and ignores the rest:
    // `prepar` would boot an app on an unmigrated database without a word, and
    // an image by tag is a different Postgres whenever the tag is repushed.
    const rows: readonly [unknown, string][] = [
      [undefined, "not an object"],
      ["bun run dev", "not an object"],
      [{}, "`serve`"],
      [{ serve: "" }, "`serve`"],
      [{ serve: 3 }, "`serve`"],
      [{ serve: "x", prepar: ["y"] }, "`prepar`"],
      [{ serve: "x", prepare: "y" }, "`prepare`"],
      [{ serve: "x", prepare: ["y", " "] }, "`prepare`"],
      [{ serve: "x", database: { image: "postgres:16-alpine" } }, "digest"],
      [{ serve: "x", database: { image: POSTGRES, port: 5432 } }, "`database`"],
      [{ serve: "x", env: { A: "b" } }, "`env`"],
    ];
    for (const [value, named] of rows) {
      const refused = refusalOf(() => recipeFrom(value, "/repo/dev-server.recipe.ts"));
      expect(refused).toContain("/repo/dev-server.recipe.ts");
      expect(refused).toContain(named);
    }
  });

  test("refuses every variable the tool sets or passes through, whatever the recipe says", () => {
    // The wrong implementation merges the recipe's variables over the tool's —
    // so a recipe that returns `DATABASE_URL` points the app at a database this
    // `up` did not start, which can be a deployment's.
    const names: readonly string[] = [...SET_BY_TOOL, ...PASSED_THROUGH];
    expect(names.toSorted()).toEqual(
      [
        "DATABASE_URL",
        "DEV_PORT",
        "HOME",
        "HOST",
        "PATH",
        "PORT",
        "RUNNER_TRACKING_ID",
        "SITE_URL",
        "TMPDIR",
      ].toSorted(),
    );
    for (const name of names) {
      const given = recipeFrom({ serve: "x", env: () => ({ [name]: "elsewhere" }) }, "r.ts");
      expect(refusalOf(() => given.env(context))).toContain(`\`${name}\``);
    }
  });

  test("refuses anything but a plain object of strings a values file can hand back", () => {
    // Two wrong implementations. One reads whatever `Object.entries` finds, so
    // an `async env` or a Map yields no variables and no refusal, and the app
    // boots without the secret it needed. The other writes any string into the
    // values file, which a dotenv reader then reads back as something else.
    class Variables {
      readonly A = "b";
    }
    const rows: readonly [unknown, string][] = [
      [{ "NOT-A-NAME": "x" }, "not a variable name"],
      [{ COUNT: 3 }, "not a string"],
      [{ TEXT: "two\nlines" }, "`TEXT`"],
      [{ COMMENT: "a #b" }, "`COMMENT`"],
      [{ QUOTED: '"a"' }, "`QUOTED`"],
      [{ PADDED: " a" }, "`PADDED`"],
      [{ EXPANDED: "a$HOME" }, "`EXPANDED`"],
      [["A"], "plain object"],
      [null, "plain object"],
      [new Map([["A", "b"]]), "plain object"],
      [new Variables(), "plain object"],
      [Promise.resolve({ A: "b" }), "promise"],
    ];
    for (const [returned, named] of rows) {
      const given = recipeFrom({ serve: "x", env: () => returned }, "r.ts");
      const refused = refusalOf(() => given.env(context));
      expect(refused).toContain("r.ts");
      expect(refused).toContain(named);
    }
    const plain = recipeFrom({ serve: "x", env: () => ({ A: "b" }) }, "r.ts");
    expect(plain.env(context)).toEqual({ A: "b" });
  });

  test("a value the values file takes is the value Bun's dotenv reader reads back", async () => {
    // Round trip, against the reader itself rather than a copy of its rules:
    // every value `readsBack` lets through is written as the values file
    // writes it and read back with `bun --env-file`. The wrong implementation
    // lets through a character the reader changes. The fixed rows below kill
    // the other wrong one, a rule that refuses what a recipe needs.
    for (const value of [
      "production",
      "postgres://postgres:0a1b@127.0.0.1:5432/postgres",
      "/home/u/.local/state/dev-server/x.state/backups",
      "a b",
      "it's",
      'say "hi"',
      "a=b",
      "50%",
      "",
    ]) {
      expect(readsBack(value)).toBe(true);
    }
    const scratch = await mkdtemp(join(tmpdir(), "dev-server-values-"));
    try {
      const reader = join(scratch, "read.ts");
      await Bun.write(reader, "console.log(JSON.stringify(process.env));\n");
      const alphabet = constantFrom(..."ab 1=#$\"'`\\{}%!;:/\t-_.@".split(""));
      await check(
        asyncProperty(
          array(string({ unit: alphabet, maxLength: 8 }), { maxLength: 30 }),
          async (values) => {
            const kept = values.filter(readsBack);
            const variables = Object.fromEntries(kept.map((value, at) => [`V${at}`, value]));
            await Bun.write(join(scratch, "values.env"), valuesText(variables));
            const proc = Bun.spawn(
              [process.execPath, "--env-file", join(scratch, "values.env"), reader],
              {
                cwd: scratch,
                env: { PATH: process.env["PATH"] ?? "" },
                stdout: "pipe",
                stderr: "pipe",
              },
            );
            const read: unknown = JSON.parse(await new Response(proc.stdout).text());
            expect(await proc.exited).toBe(0);
            expect(read).toMatchObject(variables);
          },
        ),
        { numRuns: 40 },
      );
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
});

describe("the environment and the values", () => {
  test("hands the child the tool's names, the caller's four, and the recipe's, and the file the rest", () => {
    // Two wrong implementations. One spreads the caller's whole environment
    // into the child, as this tool once did; the other writes the caller's
    // `PATH` into the values file, which a CI job that appends the file to its
    // own environment would then run every later step with.
    const { child, file } = bootEnvironment({
      caller: { PATH: "/bin", HOME: "/home/u", TMPDIR: "/t", SECRET_KEY: "leak", SHELL: "/bin/sh" },
      origin: "http://127.0.0.1:20000",
      port: 20_000,
      databaseUrl: "postgres://postgres:p@127.0.0.1:5000/postgres",
      variables: { APP: "1" },
    });
    expect(child).toEqual({
      PATH: "/bin",
      HOME: "/home/u",
      TMPDIR: "/t",
      PORT: "20000",
      DEV_PORT: "20000",
      HOST: "127.0.0.1",
      SITE_URL: "http://127.0.0.1:20000",
      DATABASE_URL: "postgres://postgres:p@127.0.0.1:5000/postgres",
      APP: "1",
    });
    expect(Object.keys(file).toSorted()).toEqual(
      ["APP", "DATABASE_URL", "DEV_PORT", "HOST", "PORT", "SITE_URL"].toSorted(),
    );
    const plain = bootEnvironment({
      caller: {},
      origin: "o",
      port: 20_000,
      databaseUrl: null,
      variables: {},
    });
    expect(Object.keys(plain.child)).not.toContain("DATABASE_URL");
    expect(valuesText({ A: "1", B: "x=y" })).toBe("A=1\nB=x=y\n");
  });

  test("the child's environment is exactly that set, whatever the caller's shell and the repo's .env hold", async () => {
    // Invariant 5. The wrong implementations: the child inherits the caller's
    // environment, or a repo's `.env` reaches it through Bun. Either way the
    // boot reads a variable nobody handed it — on this box, a `.env` copied
    // from `.env.example` names the live database server.
    await using scratch = await scratchRepo({
      recipe: recipe(`{
        serve: "bun serve.ts",
        database: { image: ${JSON.stringify(POSTGRES)} },
        env: ({ secret, stateDir }) => ({ APP_SECRET: secret("app"), SAME_SECRET: secret("app"), OTHER_SECRET: secret("other"), STATE_DIR: stateDir }),
      }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT, ".env": "DOTENV_CANARY=leak\nPORT=1\n" },
    });

    const started = await scratch.devServerWith(
      { CALLER_CANARY: "leak", TMPDIR: scratch.registry.home, RUNNER_TRACKING_ID: "track-1" },
      scratch.root,
      "up",
    );

    expect(started.code).toBe(0);
    const record = await scratch.record("main");
    const printed = await printedEnvironment(scratch.paths("main").log);
    expect(
      Object.keys(printed)
        .filter((name) => !SHELLS_OWN.has(name))
        .toSorted(),
    ).toEqual(
      [
        "PATH",
        "HOME",
        "TMPDIR",
        "RUNNER_TRACKING_ID",
        "PORT",
        "DEV_PORT",
        "HOST",
        "SITE_URL",
        "DATABASE_URL",
        "APP_SECRET",
        "SAME_SECRET",
        "OTHER_SECRET",
        "STATE_DIR",
      ].toSorted(),
    );
    expect(printed["PORT"]).toBe(String(record.port));
    expect(printed["RUNNER_TRACKING_ID"]).toBe("track-1");
    expect(printed["APP_SECRET"]).toMatch(/^[0-9a-f]{64}$/);
    expect(printed["SAME_SECRET"]).toBe(printed["APP_SECRET"]);
    expect(printed["OTHER_SECRET"]).not.toBe(printed["APP_SECRET"]);
    expect(printed["PWD"]).toBe(scratch.root);
  });

  test("DATABASE_URL names the container this `up` started, and the values file holds what the child got", async () => {
    // Invariant 6, and the file `env` prints. The wrong implementations: a URL
    // built from a fixed port, or from the previous boot's container, which
    // answers until it is removed; and a values file written from anything but
    // the environment the child was actually handed.
    await using scratch = await scratchRepo({
      recipe: recipe(`{
        serve: "bun serve.ts",
        database: { image: ${JSON.stringify(POSTGRES)} },
        env: ({ secret, stateDir }) => ({ APP_SECRET: secret("app"), STATE_DIR: stateDir }),
      }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT },
    });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const name = containerName(scratch.root);
    const first = await docker("inspect", "--format", "{{.Id}}", name);
    const firstValues = await valuesIn(scratch.paths("main").values);
    await Bun.write(join(firstValues["STATE_DIR"] ?? "", "left-behind"), "x");

    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const shown = await scratch.devServer(scratch.root, "env");

    expect(shown.code).toBe(0);
    expect(shown.stdout.trim()).toBe(scratch.paths("main").values);
    const values = await valuesIn(shown.stdout.trim());
    const printed = await printedEnvironment(scratch.paths("main").log);
    expect(Object.keys(values).toSorted()).toEqual(
      [
        "PORT",
        "DEV_PORT",
        "HOST",
        "SITE_URL",
        "DATABASE_URL",
        "APP_SECRET",
        "STATE_DIR",
      ].toSorted(),
    );
    for (const [variable, value] of Object.entries(values)) expect(printed[variable]).toBe(value);
    const second = await docker("inspect", "--format", "{{.Id}}", name);
    expect(second).not.toBe(first);
    expect(await scratch.registry.containers()).toEqual([second]);
    const published = await docker("port", second, "5432/tcp");
    const port = published.split("\n")[0]?.split(":").at(-1);
    expect(new URL(values["DATABASE_URL"] ?? "").port).toBe(port ?? "no port");
    expect(values["DATABASE_URL"]).not.toBe(firstValues["DATABASE_URL"]);
    expect(values["APP_SECRET"]).not.toBe(firstValues["APP_SECRET"]);
    const stateDir = values["STATE_DIR"] ?? "";
    expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
    expect(existsSync(join(stateDir, "left-behind"))).toBe(false);
  });

  test("up refuses a recipe whose variable collides with the tool's, before anything starts", async () => {
    // Invariant 6 through the binary: the wrong implementation checks the
    // collision after the container is up, or after the old boot is stopped,
    // and a refused `up` has already cost the worktree what it was running.
    // So the worktree runs a boot first, and the refused `up` must leave that
    // boot serving with its one container.
    const database = `database: { image: ${JSON.stringify(POSTGRES)} }`;
    await using scratch = await scratchRepo({
      recipe: recipe(`{ serve: "bun serve.ts", ${database} }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT },
    });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const running = await scratch.record("main");
    const [container] = await scratch.registry.containers();
    await Bun.write(
      join(scratch.root, "dev-server.recipe.ts"),
      recipe(
        `{ serve: "bun serve.ts", ${database}, env: () => ({ DATABASE_URL: "postgres://somewhere/else" }) }`,
      ),
    );

    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("`DATABASE_URL`");
    expect(await scratch.record("main")).toEqual(running);
    expect(await answers(running.port)).toBe(true);
    expect(await scratch.registry.containers()).toEqual([container ?? "no container"]);
  });

  test("up refuses a recipe that fails the run-time check, before anything starts", async () => {
    // The type is erased when the recipe runs, so a recipe that compiles
    // nowhere still reaches the tool. The wrong implementation trusts it.
    await using scratch = await scratchRepo({
      recipe: recipe(`{ serve: "bun serve.ts", prepar: ["bun run build"] }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT },
    });

    const refused = await scratch.devServer(scratch.root, "up");

    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(join(scratch.root, "dev-server.recipe.ts"));
    expect(refused.stderr).toContain("`prepar`");
    expect(await scratch.recordOrNull("main")).toBeNull();
  });

  test("up refuses a dotenv file below the root in a directory whose bunfig.toml does not switch it off", async () => {
    // Bun reads `bunfig.toml` and its dotenv files from the directory it starts
    // in (measured, Bun 1.4.4): a `bun run --filter web start` or a `cd
    // apps/web` in a serve command loads `apps/web/.env` whatever the root's
    // bunfig says. The wrong implementation checks the root alone and boots an
    // app that reads a variable nobody handed it.
    for (const name of [".env", ".env.local", ".env.production", ".env.test.local"]) {
      await using scratch = await scratchRepo({
        files: { [`apps/web/${name}`]: "SUB_CANARY=sub\n" },
      });

      const refused = await scratch.devServer(scratch.root, "up");

      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain(join(scratch.root, "apps", "web", name));
      expect(await scratch.recordOrNull("main")).toBeNull();
    }
    await using allowed = await scratchRepo({
      files: {
        "apps/web/.env": "SUB_CANARY=sub\n",
        "apps/web/bunfig.toml": "env = false\n",
        "apps/api/.env.example": "EXAMPLE=1\n",
        "node_modules/some-package/.env": "IGNORED=1\n",
      },
    });
    expect((await allowed.devServer(allowed.root, "up")).code).toBe(0);
  });

  test("up refuses a repo whose bunfig.toml does not set env = false", async () => {
    // Invariant 5's other half. Measured on Bun 1.4.4: without it every `bun`
    // below the child fills each variable it was not handed from `.env`, and no
    // flag from outside reaches the inner one. The wrong implementation starts
    // the boot anyway, and its environment is no longer the one `up` built.
    for (const bunfig of [null, "[test]\npreload = []\n", "env = true\n"]) {
      await using scratch = await scratchRepo({ bunfig });

      const refused = await scratch.devServer(scratch.root, "up");

      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("env = false");
      expect(await scratch.recordOrNull("main")).toBeNull();
    }
  });
});

describe("a boot from a recipe", () => {
  test("serves what its files are at its `up`, not at an earlier one", async () => {
    // Invariant 1. The wrong implementation is this tool's old rule: `up` is a
    // no-op while the server answers, so a change to a served file is never
    // seen until somebody remembers to run `down` first.
    await using scratch = await scratchRepo({
      recipe: recipe(`{ prepare: ["cp page.txt build.txt"], serve: "bun serve.ts" }`),
      files: { "serve.ts": SERVES_BUILD, "page.txt": "first" },
    });
    const url = (await scratch.devServer(scratch.root, "up")).stdout.trim();
    expect(await (await fetch(url)).text()).toBe("first");

    await Bun.write(join(scratch.root, "page.txt"), "second");
    const again = await scratch.devServer(scratch.root, "up");

    expect(again.code).toBe(0);
    expect(again.stdout.trim()).toBe(url);
    expect(await (await fetch(url)).text()).toBe("second");
  });

  test("with no database, every command works where Docker cannot be reached, and only sweep asks it", async () => {
    // Two wrong implementations. One asks Docker for a recipe that names no
    // database, so a repo on a machine without it cannot boot at all. The other
    // fails `sweep` there, though it has records to collect. `PATH` holds a
    // `docker` and a `sudo` that both fail and write down that they were asked.
    const asked = "asked-docker.log";
    await using scratch = await scratchRepo({
      recipe: recipe(`{ serve: "bun serve.ts" }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT },
    });
    const bin = join(scratch.registry.home, "no-docker");
    await mkdir(bin);
    for (const name of ["docker", "sudo"]) {
      await Bun.write(
        join(bin, name),
        `#!/bin/sh\necho "${name} $*" >> ${join(scratch.registry.home, asked)}\nexit 97\n`,
      );
      await chmod(join(bin, name), 0o755);
    }
    const path = { PATH: `${bin}:${process.env["PATH"] ?? ""}` };

    const started = await scratch.devServerWith(path, scratch.root, "up");
    const url = await scratch.devServerWith(path, scratch.root, "url");
    const values = await scratch.devServerWith(path, scratch.root, "env");
    const written = await valuesIn(values.stdout.trim());
    const listed = await scratch.devServerWith(path, scratch.root, "status");
    const log = await scratch.devServerWith(path, scratch.root, "logs");
    const stopped = await scratch.devServerWith(path, scratch.root, "down");

    expect([started, url, values, listed, log, stopped].map((run) => run.code)).toEqual([
      0, 0, 0, 0, 0, 0,
    ]);
    expect(existsSync(join(scratch.registry.home, asked))).toBe(false);
    expect(url.stdout.trim()).toBe(started.stdout.trim());
    expect(Object.keys(written)).not.toContain("DATABASE_URL");
    expect(listed.stdout).toContain("none");
    expect(log.stdout).toContain("=== dev-server serve: bun serve.ts ===");
    expect(await answers(Number(new URL(started.stdout.trim()).port))).toBe(false);
    expect((await scratch.devServer(scratch.root, "env")).code).toBe(1);

    const swept = await scratch.devServerWith(path, scratch.root, "sweep");

    expect(swept.code).toBe(0);
    expect(swept.stderr).toContain("Docker cannot be reached");
    expect(swept.stderr).toContain("exited 97");
    expect(swept.stderr).toContain("containers were not checked");
    expect(await readFile(join(scratch.registry.home, asked), "utf8")).toContain("docker version");

    // Where there is no `docker` at all, `sudo` is still tried.
    await rm(join(bin, "docker"));
    const without = await scratch.devServerWith({ PATH: bin }, scratch.root, "sweep");
    expect(without.code).toBe(0);
    expect(without.stderr).toContain("`docker` is not on PATH; `sudo -n docker version` exited 97");
  });

  test("with a database, `down` removes it and the values with it", async () => {
    // The wrong implementation stops the process and forgets the container,
    // which then holds a gigabyte of the machine's memory until somebody finds
    // it; or it leaves the values file naming a database that is gone.
    await using scratch = await scratchRepo({
      recipe: recipe(`{ serve: "bun serve.ts", database: { image: ${JSON.stringify(POSTGRES)} } }`),
      files: { "serve.ts": PRINTS_ENVIRONMENT },
    });
    expect((await scratch.devServer(scratch.root, "up")).code).toBe(0);
    const listed = await scratch.devServer(scratch.root, "status");
    expect(listed.stdout).toContain("running");
    expect(await scratch.registry.containers()).toHaveLength(1);

    const stopped = await scratch.devServer(scratch.root, "down");
    const values = await scratch.devServer(scratch.root, "env");

    expect(stopped.code).toBe(0);
    expect(await scratch.registry.containers()).toEqual([]);
    expect(values.code).toBe(1);
    expect(existsSync(scratch.paths("main").values)).toBe(false);
  });

  test("with no recipe file, boots `bun run dev` and writes its values", async () => {
    // The default recipe is the one every repo without a file gets. The wrong
    // implementation requires the file, or writes no values for a boot without
    // one, so `env` fails in exactly the repos that never needed a recipe.
    await using scratch = await scratchRepo({ dev: PRINTS_ENVIRONMENT });

    const started = await scratch.devServer(scratch.root, "up");
    const shown = await scratch.devServer(scratch.root, "env");

    expect(started.code).toBe(0);
    expect(shown.code).toBe(0);
    const values = await valuesIn(shown.stdout.trim());
    expect(Object.keys(values).toSorted()).toEqual(["DEV_PORT", "HOST", "PORT", "SITE_URL"]);
    expect(values["SITE_URL"]).toBe(started.stdout.trim());
  });
});

describe("the machine's limits and the cap's decision", () => {
  test("reads the machine file, and refuses one that does not state both limits", () => {
    // The wrong implementation fills a missing or misspelt limit with its
    // default, so a machine whose owner wrote `maxboots` runs at the cap of 1
    // with nobody told why.
    expect(machineFrom('{"maxBoots":2,"leaseMinutes":60}', "m")).toEqual({
      maxBoots: 2,
      leaseMinutes: 60,
    });
    for (const text of [
      "{",
      "{}",
      '{"maxBoots":2}',
      '{"maxboots":2,"leaseMinutes":60}',
      '{"maxBoots":0,"leaseMinutes":60}',
      '{"maxBoots":2,"leaseMinutes":1.5}',
      '{"maxBoots":2,"leaseMinutes":60,"extra":1}',
    ]) {
      expect(refusalOf(() => machineFrom(text, "/etc/dev-server.json"))).toContain(
        "/etc/dev-server.json",
      );
    }
  });

  test("makes room below the cap, and offers only boots past their lease, the longest idle first", () => {
    // The wrong implementations: counting this worktree's own boot against
    // itself, offering a boot whose lease is current, offering the most
    // recently used first, or offering another release's record, which this
    // release cannot tell how to stop.
    const now = 10 * 60 * 60_000;
    const machine = { maxBoots: 2, leaseMinutes: 60 };
    const fresh = { worktree: "/fresh", lastUse: now - 59 * 60_000, stoppable: true };
    const stale = { worktree: "/stale", lastUse: now - 61 * 60_000, stoppable: true };
    const staler = { worktree: "/staler", lastUse: now - 120 * 60_000, stoppable: true };
    const foreign = { worktree: "/foreign", lastUse: now - 600 * 60_000, stoppable: false };
    expect(admission([fresh], now, machine)).toEqual({ kind: "room" });
    expect(admission([fresh, fresh], now, machine)).toEqual({ kind: "full", expired: [] });
    expect(admission([stale, fresh, staler, foreign], now, machine)).toEqual({
      kind: "full",
      expired: [staler, stale],
    });
    expect(leaseExpired(now - 60 * 60_000, now, machine)).toBe(false);
    expect(leaseExpired(now - 60 * 60_000 - 1, now, machine)).toBe(true);
  });

  test("starts a database with both labels, on loopback, with its memory and its data capped", () => {
    // The arguments as written; invariant 2's own test inspects what Docker made of them.
    const run = containerRun({
      registry: "/r",
      worktree: "/w/repo",
      image: POSTGRES,
      envFile: "/r/x.postgres",
    });
    expect(run).toContain("dev-server.registry=/r");
    expect(run).toContain("dev-server.worktree=/w/repo");
    expect(run).toContain("127.0.0.1::5432");
    expect(run.join(" ")).toContain(
      `--memory 1g --memory-swap 1g --tmpfs ${DATABASE_DATA}:rw,size=512m --env PGDATA=${DATABASE_DATA}`,
    );
    expect(run.join(" ")).not.toContain("POSTGRES_PASSWORD");
    expect(run.at(-1)).toBe(POSTGRES);
  });
});
