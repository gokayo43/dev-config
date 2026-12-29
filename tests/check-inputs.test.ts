import { describe, expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";

import { type ConfigObject, isList, record } from "../.github/actions/_lib/gate.ts";
import { LINT_LANE } from "../.github/actions/repo-contract/bun-tools.ts";
import { TYPECHECK_LANE } from "../.github/actions/repo-contract/typecheck.ts";
import { nth, only } from "../narrowing.ts";
import {
  DATABASE_JOB,
  INPUTS,
  JOBS,
  NIGHTLY_INPUTS,
  NIGHTLY_JOBS,
  ran,
  scriptOf,
  STATIC,
  textAt,
} from "./check-workflow.ts";
import { scratch, type Tree } from "./tree.ts";

/**
 * The step of check.yml that refuses the inputs a caller cannot have meant:
 * an input aimed at a job or a step the caller did not ask to run, which would
 * otherwise be read by nothing and said by nobody. Beside it, the goldens for
 * what the jobs do with an input once it passes, since nothing here can
 * evaluate a GitHub expression.
 */
const PAGE = await Bun.file(new URL("../README.md", import.meta.url)).text();

const STEPS = isList(STATIC["steps"]) ? [...STATIC["steps"]] : [];

/** What the database job hands db-gate, found by the action it names rather than by position. */
const DB_GATE = ((): ConfigObject => {
  const steps = isList(DATABASE_JOB["steps"]) ? [...DATABASE_JOB["steps"]] : [];
  const found = steps.filter((step) => textAt(record(step), "uses").includes("/db-gate@"));
  const [step, ...rest] = found;
  if (step === undefined || rest.length > 0) {
    throw new Error(`check.yml's database job calls db-gate ${found.length} times, not once`);
  }
  return record(record(step)["with"]);
})();

/** The one step that refuses the inputs a caller cannot have meant, found by what it reads. */
const VALIDATION = await (async (): Promise<string> => {
  const found = STEPS.map(scriptOf).filter((script) => script.includes("turbo.json"));
  const [script, ...rest] = found;
  if (script === undefined || rest.length > 0) {
    throw new Error(`check.yml has ${found.length} steps refusing affected, not one`);
  }
  return script;
})();

/** A repository with a turbo, which is what `affected: true` needs beside it. */
const MONOREPO: Tree = { "turbo.json": '{ "tasks": {} }\n' };

/** Every variable the validation step reads, so `set -u` grades the case and not the harness. */
const NOTHING_SET = {
  DATABASE: "none",
  POSTGRES_MAJOR: "",
  UPGRADE_GATE: "false",
  DB_GATE_EVIDENCE: "",
  ROUTE_ALLOWLIST: "",
  ROUTE_RETIRE: "",
  FUZZ_SEED: "",
  TIMESTAMP_ALLOWLIST: "",
  BACKFILL_COMMAND: "",
  BACKFILL_SEED: "",
  SEMANTIC_FIXTURES: "",
  START_COMMAND: "",
  HEALTH_URL: "",
  PROBE_COMMAND: "",
  PROBE_TIMEOUT: "",
  MUTATION_LANE: "false",
  MUTATION_FLOOR: "",
  MUTATION_TESTS: "",
  MUTATION_CASE_TIMEOUT: "",
  BUILD: "false",
  BUILD_BOOT: "false",
  BUILD_CACHE: "",
  AFFECTED: "false",
  STATIC_TIMEOUT_MINUTES: "15",
  RUNNER: "",
  SETUP_COMMAND: "",
  SEAL_SETUP: "false",
  SUITE_IMAGES_FROM: "",
  TEST_NETWORK: "",
};

/** The step's variable for an input. */
const variableOf = (input: string): string => input.toUpperCase().replaceAll("-", "_");

/** An input as a caller sets it who means it: a boolean by the word, and any other by a value of its own. */
const asking = (
  input: string,
  value = input === "postgres-major" ? "18" : "what the caller meant by it",
) => ({
  [variableOf(input)]: record(INPUTS[input])["type"] === "boolean" ? "true" : value,
});

/** What meets each need, written as `database: postgres` or `probe-command`. */
const met = (needs: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    needs.flatMap((need) => {
      const [input = "", value] = need.split(": ");
      return Object.entries(asking(input, value));
    }),
  );

/**
 * Every input the README's table says needs another one, each with what its row
 * says it needs. The page is the oracle: a list read off the step would lose an
 * input with the guard that names it.
 */
const NEEDS = PAGE.split("\n")
  .flatMap((line) => {
    const input = /^\| `([a-z-]+)`\s+\|/u.exec(line)?.[1] ?? "";
    return input in INPUTS
      ? Array.from(line.matchAll(/Needs `([^`]+)`/gu), ([, need = ""]) => [input, need] as const)
      : [];
  })
  .filter(([, need]) => need !== "turbo.json");

const needsOf = (input: string): string[] =>
  NEEDS.flatMap(([each, need]) => (each === input ? [need] : []));

describe("the inputs that need another input", () => {
  // Every case here sets the step's variables itself. The wrong implementation
  // is one that reads another input's value, whose guard then never fires.
  test("each reach the step in the variable of their own name", () => {
    const guard = only(STEPS.map(record).filter((step) => scriptOf(step) === VALIDATION));
    const handed = Object.entries(record(guard["env"])).map(([variable, value]) => [
      variable,
      String(value).replace(/inputs\['([a-z-]+)'\]/u, "inputs.$1"),
    ]);
    expect(Object.fromEntries(handed)).toEqual(
      Object.fromEntries(
        Object.keys(INPUTS)
          .filter((input) => variableOf(input) in NOTHING_SET)
          .map((input) => [variableOf(input), `\${{ inputs.${input} }}`]),
      ),
    );
  });

  // The rows below take the page's word for which inputs these are, so an input
  // the step guards and the page is silent on would be graded by none of them.
  test("are the ones the step guards, no more and no fewer", () => {
    const helpers = Array.from(
      VALIDATION.matchAll(/^\s*needs_(postgres|lane) (\S+) /gmu),
      ([, helper, input = ""]) =>
        `${input} ${helper === "postgres" ? "database: postgres" : "mutation-lane: true"}`,
    );
    const written = Array.from(
      VALIDATION.matchAll(/refuse "([a-z-]+)(?:: true)? needs (([a-z-]+)(?:: [a-z]+)?)/gu),
      ([, input = "", need = "", other = ""]) => (other in INPUTS ? [`${input} ${need}`] : []),
    );
    expect([...helpers, ...written.flat()].toSorted()).toEqual(
      NEEDS.map((pair) => pair.join(" ")).toSorted(),
    );
  });

  // The step reads "the caller passed this" as "the value is non-empty", and a
  // workflow cannot tell an unset input from one set to its default, since
  // `github.event.inputs` is not populated for `workflow_call`. So a string here
  // with any other default is one the guard refuses for every caller or none.
  test.each([...new Set(NEEDS.map(([input]) => input))])("%s defaults to unset", (input) => {
    const { type, default: unset } = record(INPUTS[input]);
    expect(unset).toBe(type === "boolean" ? false : "");
  });

  // Every other need is met, so the refusal is this rule's own. The wrong
  // implementations are the guard left out, one that asks only where the
  // database job does not run, and a call that hands the helper its two
  // arguments the other way round, which refuses nothing.
  test.each(NEEDS)("%s is refused without %s", async (input, need) => {
    const others = needsOf(input).filter((each) => each !== need);
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      ...met(others),
      ...asking(input),
    });
    expect(output).toMatch(new RegExp(`^::error::${input}(: true)? needs ${need}\\b`, "mu"));
    expect(status).not.toBe(0);
  });

  // ...and its other half: a guard that refused the input whatever stood beside
  // it would pass the row above and refuse every caller that meant it.
  test.each([...new Set(NEEDS.map(([input]) => input))])(
    "%s beside all it needs passes",
    async (input) => {
      const { status, output } = await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        ...met(needsOf(input)),
        ...asking(input),
      });
      expect(output).toBe("");
      expect(status).toBe(0);
    },
  );
});

describe("what a caller may pass, and what the jobs do with it", () => {
  // Refused rather than passed through: `bun check --no-script --affected` is
  // an error from a tool that has never heard of the flag, and the run would
  // blame the repo's own script for an argument the workflow added.
  test("a repo with no turbo is told so rather than handed the flag", async () => {
    const { status, output } = await ran(
      VALIDATION,
      { "package.json": '{ "name": "fixture" }\n' },
      { ...NOTHING_SET, AFFECTED: "true" },
    );
    expect(output).toContain("::error::affected: true needs a turbo.json");
    expect(status).not.toBe(0);
  });

  test("a repo with a turbo is not refused", async () => {
    expect(await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, AFFECTED: "true" })).toMatchObject({
      status: 0,
    });
  });

  // The step now reports every wrong input and exits on the tally rather than
  // unconditionally, so the case it must not break is the one it was written
  // for: an input aimed at a job the caller did not ask to run.
  test("an input aimed at a job that is not running is still refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      ROUTE_ALLOWLIST: "DELETE /things/:id -- it deletes what it names",
      MUTATION_FLOOR: "0.7",
    });
    expect(output).toContain("::error::route-allowlist needs database: postgres");
    expect(output).toContain("::error::mutation-floor needs mutation-lane: true");
    expect(status).not.toBe(0);
  });

  // A golden, because nothing here evaluates a GitHub expression, and what an
  // empty input has to keep meaning is the value it meant before. The wrong
  // implementation is the one that took the defaults off the inputs to let the
  // guard see them and stopped there, leaving every repo that never named a
  // start command booting `""`.
  test("the defaults the guard cannot see are applied by the job that reads them", () => {
    expect(DB_GATE["start-command"]).toBe("${{ inputs.start-command || 'bun run start' }}");
    expect(DB_GATE["health-url"]).toBe(
      "${{ inputs.health-url || format('http://localhost:{0}/api/health', env.PORT) }}",
    );
  });

  // A golden for the same reason as the defaults above: nothing here evaluates
  // a GitHub expression, and what this pins is that the job asks for the one
  // value that means it. `if: inputs.database` was the condition while the
  // input was a boolean, and left as it stood it is truthy for every string —
  // so `none` and `external` would both start a Postgres nobody asked for, and
  // `external` would run the job the wrapper exists to replace.
  //
  // The wrong implementation for the major is one that leaves the empty value
  // out of `database`: every caller that names none then runs no database job,
  // and a skipped job reads as passed.
  test("a database job runs on the one value that names it, 16 unless the caller names 18", () => {
    expect(DATABASE_JOB["if"]).toBe(
      "inputs.database == 'postgres' && (inputs['postgres-major'] == '' || inputs['postgres-major'] == '16')",
    );
    expect(record(JOBS["database-18"])["if"]).toBe(
      "inputs.database == 'postgres' && inputs['postgres-major'] == '18'",
    );
  });

  // The jobs are two so that each image is a literal. The wrong implementation is
  // a change made to one of them alone, which gates the callers of the other major
  // on something else.
  test("the job on 18 is the job on 16 but for its condition and its server", () => {
    const but = (job: unknown, image: unknown, options: string) => {
      const services = record(record(job)["services"]);
      return {
        ...record(job),
        if: "",
        services: { ...services, postgres: { ...record(services["postgres"]), image, options } },
      };
    };
    const serverOf = (job: unknown) => record(record(record(job)["services"])["postgres"]);
    const on18 = JOBS["database-18"];
    expect(but(on18, "", "")).toEqual(but(DATABASE_JOB, "", ""));
    expect(String(serverOf(DATABASE_JOB)["image"])).toStartWith("postgres:16-");
    expect(String(serverOf(on18)["image"])).toStartWith("postgres:18-");
    expect(String(serverOf(on18)["options"])).toBe(
      String(serverOf(DATABASE_JOB)["options"]).replace("/postgresql/data:", "/postgresql:"),
    );
  });

  // Wrong implementation: a value no job runs for, let through, so neither
  // database job runs and the call passes with its migrations never replayed.
  test.each(["17", "018", "18.6", "latest"])(
    "a postgres-major no job starts (%j) is refused",
    async (value) => {
      const { status, output } = await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        DATABASE: "postgres",
        POSTGRES_MAJOR: value,
      });
      expect(output).toContain(`::error::postgres-major reads "${value}"`);
      expect(status).not.toBe(0);
    },
  );

  // Every address this job hands out is a port the daemon assigned, never a
  // number written here. A fixed one is two failures at once on a self-hosted
  // runner: `5432:5432` binds 0.0.0.0, which Docker's DNAT then answers on the
  // box's public address, and no two overlapping jobs can both hold it. The
  // wrong implementation is the readable one — a service published on its own
  // port and a URL naming it — so the case reads both halves rather than the
  // service alone, which would pass on a job that published ephemerally and
  // then built its URL from 5432 anyway.
  test("the services publish on loopback, on ports nothing else can be holding", () => {
    const services = record(DATABASE_JOB["services"]);
    for (const [name, port] of [
      ["postgres", "5432"],
      ["redis", "6379"],
    ]) {
      const published = record(services[name ?? ""])["ports"];
      expect(isList(published) ? published : []).toEqual([`127.0.0.1::${port}`]);
    }
    // Read off the step that writes them, not the job's `env:` — the `job`
    // context is out of reach there, and a workflow reading it there is
    // refused whole before any job starts (v0.55.1 shipped that way).
    const steps = DATABASE_JOB["steps"];
    const naming = (isList(steps) ? steps : [])
      .map((step) => record(step))
      .find(
        (step) => typeof step["name"] === "string" && step["name"].startsWith("Allocate a port"),
      );
    const environment = record(naming?.["env"]);
    expect(environment["DATABASE_URL"]).toContain("job.services.postgres.ports['5432']");
    expect(environment["REDIS_URL"]).toContain("job.services.redis.ports['6379']");
    expect(String(naming?.["run"])).toContain("DATABASE_URL=%s");
  });

  // The boot gate's app gets a port picked by the kernel, for the second half
  // of the same reason: 3000 is the framework default, so it is exactly the
  // port a shared box has already given to something else — on this one, to a
  // deployed API — and two of these jobs would collide on it as surely as on a
  // fixed 5432. The wrong implementation is the one that shipped: a health-url
  // default that still says 3000. Read through `format(...)` rather than by
  // searching for the absence of "3000", since a case that only asserted the
  // absence would pass on a default that had been deleted rather than moved.
  test("the boot gate polls the port the job allocated, not a default 3000", () => {
    const steps = isList(DATABASE_JOB["steps"]) ? [...DATABASE_JOB["steps"]] : [];
    const allocation = steps.map(scriptOf).filter((script) => script.includes("PORT="));
    expect(allocation).toHaveLength(1);
    expect(allocation[0] ?? "").toContain("$GITHUB_ENV");
    // Bound to port 0 rather than probed for a free one: asking whether a port
    // is free and then binding it is a race the kernel already answers.
    expect(allocation[0] ?? "").toContain("port: 0");

    const health = textAt(DB_GATE, "health-url");
    expect(health).toContain("env.PORT");
    expect(health).not.toContain("3000");
  });

  // `external` says a wrapper workflow runs the database gates in this job's
  // place, so every input aimed at the job here is aimed at nothing — the same
  // state `none` is in, and the wrong implementation is the one that reads the
  // input as a truthy string and lets the whole set through unread.
  test("an input aimed at the job a wrapper took over is refused too", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      DATABASE: "external",
      ROUTE_ALLOWLIST: "DELETE /things/:id -- it deletes what it names",
      UPGRADE_GATE: "true",
    });
    expect(output).toContain("::error::route-allowlist needs database: postgres");
    expect(output).toContain("::error::upgrade-gate: true needs database: postgres");
    expect(status).not.toBe(0);
  });

  // A wrapper's call with nothing else on it is the shape this input exists
  // for, and it has to be as clean a run as `none` is.
  test("and the wrapper's own call, with none of them, passes", async () => {
    expect(await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, DATABASE: "external" })).toMatchObject(
      { status: 0 },
    );
  });

  // `none` is the value that switches every database rule off, here and in the
  // repo contract, so a value nobody defined must not fall through to it: an
  // implementation testing only for `postgres` reads every typo as "no
  // database" and sheds the rules in silence.
  test.each(["true", "false", "Postgres", "mariadb", ""])(
    "a database value nobody defined (%j) is refused rather than read as none",
    async (value) => {
      const { status, output } = await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        DATABASE: value,
      });
      expect(output).toContain(`::error::database reads "${value}"`);
      expect(status).not.toBe(0);
    },
  );
});

describe("the static job's bound", () => {
  // A golden, because nothing here evaluates a GitHub expression. The range is
  // not on this line: on GitHub a job bounded at 0 and at -5 still started, and
  // the guard below refused each in seconds, so the guard is the range's one
  // statement. The wrong implementations are `|| 15`, which never reads the
  // input, and the input read ahead of the nightly, which cuts the long search
  // short on a repo that raised its ordinary bound.
  test("is the hour under nightly, else the caller's number", () => {
    expect(STATIC["timeout-minutes"]).toBe(
      "${{ inputs.nightly && 60 || inputs['static-timeout-minutes'] }}",
    );
  });

  // A caller who passes nothing has to get the fifteen every caller had before.
  test("is declared as a number defaulting to fifteen", () => {
    expect(record(INPUTS["static-timeout-minutes"])).toMatchObject({ type: "number", default: 15 });
  });

  // Wrong implementation: no guard, so a value outside the range bounds the
  // whole job, at nothing or past the nightly's hour.
  test.each(["0", "-5", "14", "61", "20.5"])("a value of %s is refused", async (value) => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      STATIC_TIMEOUT_MINUTES: value,
    });
    expect(output).toContain(`::error::static-timeout-minutes reads "${value}"`);
    expect(status).not.toBe(0);
  });

  // ...and its other half: a guard that refused the edges would refuse the
  // default every caller sends and the hour the range is written to reach.
  test.each(["15", "30", "60"])("a value of %s passes", async (value) => {
    expect(
      await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, STATIC_TIMEOUT_MINUTES: value }),
    ).toMatchObject({ status: 0 });
  });
});

describe("the runner a caller names, and its machine setup", () => {
  const EVERY_JOB = [
    ...Object.entries(JOBS).map(([id, job]) => [`check.yml's ${id}`, record(job)] as const),
    ...Object.entries(NIGHTLY_JOBS).map(
      ([id, job]) => [`nightly-issue.yml's ${id}`, record(job)] as const,
    ),
  ];

  /** Every step of every job of check.yml, with the job it sits in and its place there. */
  const PLACED = Object.entries(JOBS).flatMap(([id, job]) => {
    const steps = record(job)["steps"];
    return (isList(steps) ? [...steps] : []).map((step, at) => ({ id, at, step: record(step) }));
  });
  /**
   * Every step that runs the caller's setup command, found by what it reads
   * rather than by its name, so a copy under another name is counted too. The
   * guard reads the input as well, and is the one step that only refuses it.
   */
  const SETUPS = PLACED.filter(
    ({ step }) => JSON.stringify(step).includes("setup-command") && scriptOf(step) !== VALIDATION,
  );
  const usesAction = (step: ConfigObject, action: string): boolean =>
    textAt(step, "uses").startsWith(`gokayo43/dev-config/.github/actions/${action}@`);

  // A golden, because nothing here evaluates a GitHub expression. The wrong
  // implementation is one job left on the literal labels, which puts that job
  // on the fleet's runners while the rest run on the caller's.
  test.each(EVERY_JOB)("%s runs on the caller's runner, else the fleet's", (_, job) => {
    expect(job["runs-on"]).toBe(`\${{ inputs.runner || fromJSON('["self-hosted","linux"]') }}`);
  });

  // An input that carried a default would put every caller on that label.
  test.each([
    ["check.yml's runner", INPUTS["runner"]],
    ["check.yml's setup-command", INPUTS["setup-command"]],
    ["nightly-issue.yml's runner", NIGHTLY_INPUTS["runner"]],
  ])("%s is a string declared empty", (_, input) => {
    expect(record(input)).toMatchObject({ type: "string", default: "" });
  });

  // Wrong implementations: the step placed after the install, which then finds
  // no system library, or ahead of the gates that read the tree without running
  // it, which would run the caller's command before them; or a copy in the
  // database job, under any name.
  test("the setup step is the static job's alone, just before the install, once the read-only gates have begun", () => {
    expect(SETUPS.map(({ id }) => id)).toEqual(["static"]);
    const { at } = only(SETUPS);
    const statics = PLACED.filter(({ id }) => id === "static");
    expect(usesAction(nth(statics, at + 1).step, "install")).toBe(true);
    for (const gate of [
      "secret-scan",
      "repo-contract",
      "stack-gate",
      "lint-workflows",
      "suppression-hygiene",
      "duplicate-code",
      "shell-scripts",
      "compose-lint",
    ]) {
      const gateAt = statics.findIndex(({ step }) => usesAction(step, gate));
      expect([gate, gateAt >= 0 && gateAt < at]).toEqual([gate, true]);
    }
  });

  // Skipped when unset, so a caller passing nothing runs nothing new; bounded;
  // never allowed to fail quietly; handed the command and nothing else, as
  // data rather than spliced into the script.
  test("the setup step runs only when asked, bounded, failing loudly, with the command as data", () => {
    const { step } = only(SETUPS);
    expect(step["if"]).toBe("inputs['setup-command'] != ''");
    expect(step["timeout-minutes"]).toBe(5);
    expect(step["continue-on-error"]).toBeUndefined();
    expect(record(step["env"])).toEqual({ SETUP_COMMAND: "${{ inputs['setup-command'] }}" });
    expect(scriptOf(step)).not.toContain("${{");
  });

  // Wrong implementation: a multi-line command run without `-e`, whose failing
  // install line is hidden by a later line that passes.
  test("a command that fails on any line fails the step there", async () => {
    const { status, output } = await ran(
      scriptOf(only(SETUPS).step),
      {},
      { SETUP_COMMAND: "echo before\nfalse\necho after" },
    );
    expect(output).toContain("before");
    expect(output).not.toContain("after");
    expect(status).not.toBe(0);
  });

  /**
   * The inputs for a machine the caller provisions, each with the variable
   * the guard reads it from, named by the helper's calls themselves. `true` is a value that says the caller set either: a command
   * for `setup-command`, the word for the boolean `seal-setup`.
   */
  const OWN_RUNNER = [
    ...VALIDATION.matchAll(/^\s*needs_own_runner ("[^"]+"|\S+) "\$\{?([A-Z_]+)/gmu),
  ].map(([, name, variable]) => [(name ?? "").replaceAll('"', ""), variable ?? ""] as const);

  test("the suite found the inputs the runner rule refuses", () => {
    expect(OWN_RUNNER).toEqual([
      ["setup-command", "SETUP_COMMAND"],
      ["seal-setup: true", "SEAL_SETUP"],
    ]);
  });

  // Wrong implementations: no guard, so what is meant for an empty machine
  // runs on the fleet's shared one, where a job has no sudo and the operator
  // owns what is installed; a guard that reads only an empty runner, which a
  // caller naming one of the labels the fleet's runners carry walks past; and
  // a guard that reads one of the inputs alone. GitHub matches labels without
  // regard to case, so the guard does too.
  test.each(
    OWN_RUNNER.flatMap(([name, variable]) =>
      ["", "self-hosted", "Linux", "X64"].map((runner) => [name, runner, variable] as const),
    ),
  )("%s on the fleet's runners (runner %j) is refused", async (name, runner, variable) => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      RUNNER: runner,
      [variable]: "true",
    });
    expect(output).toContain(
      `::error::${name} needs a runner other than the fleet's own — runner reads "${runner}"`,
    );
    expect(status).not.toBe(0);
  });

  // ...and its other half: a guard that refused the input everywhere would
  // refuse the caller it exists for.
  test.each(OWN_RUNNER)("%s on a runner the caller names passes", async (_, variable) => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        RUNNER: "ubicloud-standard-4",
        [variable]: "true",
      }),
    ).toMatchObject({ status: 0 });
  });

  // A runner on its own needs nothing beside it: a guard that read `runner` as
  // needing a setup command would refuse every caller whose machine already
  // holds what its suite needs.
  test("a runner the caller names with no setup command passes", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, RUNNER: "ubicloud-standard-4" }),
    ).toMatchObject({ status: 0 });
  });

  /**
   * Every step that loads the seal's AppArmor profile, found by what it runs
   * rather than by its name, so a copy under another name or in another job is
   * counted too.
   */
  const SEALS = PLACED.filter(({ step }) => scriptOf(step).includes("apparmor_parser"));

  // Off unless asked: a caller passing nothing runs exactly what it ran before.
  test("check.yml's seal-setup is a boolean declared false", () => {
    expect(record(INPUTS["seal-setup"])).toMatchObject({ type: "boolean", default: false });
  });

  /** The step that waits for it. */
  const WAITS = PLACED.filter(({ step }) => scriptOf(step).startsWith("until "));

  // Wrong implementations: the wait after the caller's setup, whose command
  // then finds no bwrap, or after the install; or a copy in the database job,
  // which runs no sealed suite.
  test("the seal's setup is the static job's alone, and over directly before the caller's", () => {
    expect(SEALS.map(({ id }) => id)).toEqual(["static"]);
    expect(WAITS.map(({ id }) => id)).toEqual(["static"]);
    expect(only(WAITS).at).toBe(only(SETUPS).at - 1);
    expect(only(SEALS).at).toBeLessThan(only(WAITS).at);
  });

  // Skipped unless asked; bounded, since a stuck apt would otherwise spend the
  // suite's share of the job; and under bash's -e and pipefail, which a bare
  // `run:` does not set.
  test("the seal's setup runs only when asked, bounded, failing loudly", () => {
    for (const { step } of [only(SEALS), only(WAITS)]) {
      expect(step["if"]).toBe("inputs['seal-setup']");
      expect(step["shell"]).toBe("bash");
      expect(step["continue-on-error"]).toBeUndefined();
    }
    expect(only(WAITS).step["timeout-minutes"]).toBe(5);
  });

  /**
   * Both steps' scripts run as `shell: bash` runs them, on a PATH holding nothing
   * but stand-ins: a `sudo` that logs what it was asked and fails an apt verb
   * as many times as the case says, with apt's words for a held lock, a `sysctl`
   * that answers as the case's kernel, and a `sleep` that only logs. The script is first held to name no program by
   * path, so the real sudo, apt-get and apparmor_parser are out of its reach.
   */
  async function sealRun(
    fails: { update: number; install: number },
    fetches?: "sound" | "other",
    kernel: "restricts" | "has no AppArmor" = "restricts",
  ) {
    const scripts = [scriptOf(only(SEALS).step), scriptOf(only(WAITS).step)];
    expect(scripts.join("\n")).not.toMatch(
      /\/(sudo|apt-get|apparmor_parser|env|sleep|sysctl|tee)\b/u,
    );
    await using bin = await scratch();
    const log = join(bin.root, "calls.log");
    await Bun.write(
      join(bin.root, "sudo"),
      [
        "#!/bin/bash",
        '[ "$1" = -n ] || exit 97',
        "shift",
        'echo "$*" >> "$LOG"',
        'calls=0; [ -f "$LOG.n" ] && read -r calls < "$LOG.n"',
        'calls=$((calls + 1)); echo "$calls" > "$LOG.n"',
        '[ "$calls" -le 40 ] || kill -9 "$PPID"',
        'case " $* " in',
        '  *" update "*) verb=UPDATE ;;',
        '  *" install "*) verb=INSTALL ;;',
        '  *" tee "*) while IFS= read -r _; do :; done; exit 0 ;;',
        "  *) exit 0 ;;",
        "esac",
        'failed=0; [ -f "$LOG.$verb" ] && read -r failed < "$LOG.$verb"',
        "limit=FAIL_$verb",
        'if [ "$failed" -lt "${!limit}" ]; then',
        '  echo $((failed + 1)) > "$LOG.$verb"',
        '  echo "E: Could not get lock /var/lib/apt/lists/lock" >&2',
        "  exit 100",
        "fi",
        "",
      ].join("\n"),
    );
    await Bun.write(
      join(bin.root, "sysctl"),
      kernel === "restricts"
        ? '#!/bin/bash\n[ "$*" = "-n kernel.apparmor_restrict_unprivileged_userns" ] && echo 1\n'
        : '#!/bin/bash\necho "sysctl: cannot stat" >&2\nexit 255\n',
    );
    await chmod(join(bin.root, "sysctl"), 0o755);
    await Bun.write(join(bin.root, "sleep"), '#!/bin/bash\necho "sleep $*" >> "$LOG"\n');
    await chmod(join(bin.root, "sudo"), 0o755);
    // The package that the address serves is a word here, and the stand-in for the
    // checksum passes the sound one alone, where the script hands it a sum to hold it to.
    const fetching =
      fetches === undefined
        ? {}
        : {
            dpkg: "echo arm64",
            curl: `while [ "$1" != --output ]; do shift; done; echo ${fetches} > "$2"`,
            sha256sum:
              'read -r sum file && [[ $sum =~ ^[0-9a-f]{64}$ ]] && read -r held < "$file" && [ "$held" = sound ]',
          };
    for (const [program, body] of Object.entries(fetching)) {
      await Bun.write(join(bin.root, program), `#!/bin/bash\n${body}\n`);
      await chmod(join(bin.root, program), 0o755);
    }
    await chmod(join(bin.root, "sleep"), 0o755);
    let ended = { status: 0, output: "" };
    // A step runs once the one before it has ended well.
    for (const script of scripts) {
      if (ended.status !== 0) break;
      const proc = Bun.spawn(["/bin/bash", "-c", `set -eo pipefail\n${script}`], {
        env: {
          PATH: bin.root,
          LOG: log,
          RUNNER_TEMP: bin.root,
          FAIL_UPDATE: String(fails.update),
          FAIL_INSTALL: String(fails.install),
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [out, err] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      ended = { status: await proc.exited, output: ended.output + out + err };
    }
    const calls = (await Bun.file(log).text())
      .trimEnd()
      .split("\n")
      // The second step's own, for as long as the first one's work takes.
      .filter((call) => call !== "sleep 0.2");
    return { ...ended, calls };
  }

  const count = (calls: readonly string[], word: string): number =>
    calls.filter((call) => call.split(" ").includes(word)).length;

  // Wrong implementation: each apt call tried once, or behind DPkg::Lock::Timeout
  // alone, which a held lists or archives lock fails at once (apt 2.8.4). Five
  // tries ten seconds apart fit the step's five minutes beside the work.
  test("an apt call that fails four times is waited out, and the profile is loaded after", async () => {
    const { status, calls } = await sealRun({ update: 4, install: 5 });
    expect(status).toBe(0);
    expect(count(calls, "update")).toBe(5);
    // The one by the list the machine held, and the five after reading it anew.
    expect(count(calls, "install")).toBe(6);
    expect(calls.filter((call) => call.startsWith("sleep"))).toEqual(
      Array.from({ length: 8 }, () => "sleep 10"),
    );
    expect(calls.slice(-2)).toEqual([
      "tee /etc/apparmor.d/bwrap",
      "apparmor_parser -r /etc/apparmor.d/bwrap",
    ]);
  });

  // Wrong implementation: the list read first whatever the machine holds, which
  // took eight seconds of every run on GitHub's own image.
  test("a machine whose package list serves is not made to read it anew", async () => {
    const { status, calls } = await sealRun({ update: 0, install: 0 });
    expect(status).toBe(0);
    expect(count(calls, "update")).toBe(0);
    expect(count(calls, "install")).toBe(1);
    expect(calls.at(-1)).toBe("apparmor_parser -r /etc/apparmor.d/bwrap");
  });

  test("a package fetched by its address is installed without apt", async () => {
    const { status, calls } = await sealRun({ update: 0, install: 0 }, "sound");
    expect(status).toBe(0);
    expect(calls.map((call) => call.split(" ").slice(0, 2).join(" "))).toEqual([
      "dpkg --install",
      "tee /etc/apparmor.d/bwrap",
      "apparmor_parser -r",
    ]);
  });

  // Wrong implementation: the profile loaded on every machine, which fails the whole
  // run on one whose kernel has no AppArmor.
  test("a machine without AppArmor gets the package and no profile", async () => {
    const { status, calls } = await sealRun({ update: 0, install: 0 }, "sound", "has no AppArmor");
    expect(status).toBe(0);
    expect(calls.map((call) => call.split(" ").slice(0, 2).join(" "))).toEqual(["dpkg --install"]);
  });

  // Wrong implementation: the checksum left out, or on a line of its own, whose
  // failure bash passes over inside an `if`. Whatever the address serves is then
  // installed as root.
  test("a package that is not the one named is never installed, and apt is asked", async () => {
    const { status, calls } = await sealRun({ update: 0, install: 0 }, "other");
    expect(status).toBe(0);
    expect(calls.join("\n")).not.toContain("dpkg");
    expect(count(calls, "install")).toBe(1);
  });

  // Wrong implementations: a retry with no bound, which spends the step's five
  // minutes, and one that swallows the last failure, which runs the rest of
  // the setup on a machine with no bubblewrap and leaves the probe to fail.
  test("an apt call that fails a fifth time fails the step with apt's words, before the profile", async () => {
    const { status, output, calls } = await sealRun({ update: 5, install: 1 });
    expect(status).not.toBe(0);
    expect(output).toContain("E: Could not get lock /var/lib/apt/lists/lock");
    expect(count(calls, "update")).toBe(5);
    expect(count(calls, "install")).toBe(1);
    expect(calls.join("\n")).not.toMatch(/tee|apparmor_parser/u);
  });

  test("an install that goes on failing on a list just read fails the step too, before the profile", async () => {
    const { status, output, calls } = await sealRun({ update: 0, install: 6 });
    expect(status).not.toBe(0);
    expect(output).toContain("E: Could not get lock /var/lib/apt/lists/lock");
    expect(count(calls, "install")).toBe(6);
    expect(calls.join("\n")).not.toMatch(/tee|apparmor_parser/u);
  });

  // Wrong implementation: no guard, so a suite that runs unsealed gets a
  // machine changed for a seal nothing takes.
  test("the seal's setup beside a test-network reason is refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      RUNNER: "ubicloud-standard-2",
      SEAL_SETUP: "true",
      TEST_NETWORK: "calls the vendor's sandbox",
    });
    expect(output).toContain("::error::seal-setup: true needs an empty test-network");
    expect(status).not.toBe(0);
  });

  // Wrong implementation: the guard reading the raw value, where the
  // test-suite action trims it first and seals a suite beside spaces alone.
  test("the seal's setup beside a test-network of spaces alone passes", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        RUNNER: "ubicloud-standard-2",
        SEAL_SETUP: "true",
        TEST_NETWORK: "   ",
      }),
    ).toMatchObject({ status: 0 });
  });

  // ...and the other half of both: a guard that refused the input everywhere,
  // or graded it on emptiness, where `false` is what a caller who asked for
  // nothing sends.
  test("the seal's setup on a runner the caller names, with the suite sealed, passes", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        RUNNER: "ubicloud-standard-2",
        SEAL_SETUP: "true",
      }),
    ).toMatchObject({ status: 0 });
  });

  test("no seal setup passes on the fleet's runners beside a test-network reason", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        TEST_NETWORK: "calls the vendor's sandbox",
      }),
    ).toMatchObject({ status: 0 });
  });
});

describe("what the build steps are handed", () => {
  /** The one step of a job that runs the build action, found by what it calls. */
  const buildOf = (job: ConfigObject): ConfigObject =>
    only(
      (isList(job["steps"]) ? [...job["steps"]] : [])
        .map((step) => record(step))
        .filter((step) =>
          textAt(step, "uses").startsWith("gokayo43/dev-config/.github/actions/build@"),
        ),
    );

  // A golden, for the reason the database job's are: what the step passes is an
  // expression nothing here evaluates. The wrong implementations are a job
  // whose build step never names the cache, which builds cold forever with
  // every case of the action green, one that builds when nobody asked, and one
  // that reads `build-boot` in the static job, which that input keeps free.
  test.each([
    ["static", STATIC, "inputs.build"],
    ["database", DATABASE_JOB, "inputs.build || inputs['build-boot']"],
  ])(
    "the %s job builds through the action, when asked, with the caller's paths",
    (_, job, asked) => {
      const step = buildOf(job);
      expect(step["if"]).toBe(asked);
      expect(record(step["with"])).toEqual({ cache: "${{ inputs['build-cache'] }}" });
    },
  );

  // Wrong implementation: no guard, so a caller who adds `build-boot` and leaves
  // `build` standing still waits for the build it meant to take out.
  test("build-boot beside build is refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      DATABASE: "postgres",
      BUILD: "true",
      BUILD_BOOT: "true",
    });
    expect(output).toContain("::error::build-boot: true beside build: true");
    expect(status).not.toBe(0);
  });

  // Wrong implementation: a cache guard that reads `build` alone, which refuses
  // the caller who moves from it to `build-boot`.
  test("the cache's paths go with the boot gate's build alone too", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        DATABASE: "postgres",
        BUILD_BOOT: "true",
        BUILD_CACHE: ".next/cache",
      }),
    ).toMatchObject({ status: 0 });
  });
});

// The repo contract grades what `bun run typecheck` and `bun run lint` reach
// because those are the commands this job runs. Renaming a step's command
// without the contract would leave it grading a lane CI no longer runs.
describe("a lane the repo contract reads", () => {
  test.each([TYPECHECK_LANE, LINT_LANE])("%s is a command the static job runs", (lane) => {
    const commands = STEPS.flatMap((step) =>
      scriptOf(step)
        .split("\n")
        .map((line) => line.trim()),
    );
    expect(commands.some((line) => line === lane || line.startsWith(`${lane} `))).toBe(true);
  });
});

// A release tags the commit that ships an action's new input, then points
// check.yml's pin at it. Between the two, check.yml can hand a pinned action an
// input that commit does not declare, which GitHub passes over with a warning
// and the action never reads. Every key a step hands one of this repo's
// actions is read against the action.yml at the commit its pin names.
//
// It proves only that each input is declared at the pin, by name, and nothing
// about what the action does with it.
describe("what check.yml hands this repo's actions", () => {
  const PINNED = /^gokayo43\/dev-config\/(\.github\/actions\/[^@]+)@([0-9a-f]{40})$/u;
  const steps = [STATIC, DATABASE_JOB].flatMap((job) =>
    isList(job["steps"]) ? job["steps"].map((step) => record(step)) : [],
  );
  const handed = steps.flatMap((step) => {
    const pin = PINNED.exec(textAt(step, "uses"));
    const given = step["with"];
    return pin === null || given === undefined
      ? []
      : [{ action: pin[1] ?? "", commit: pin[2] ?? "", keys: Object.keys(record(given)) }];
  });

  test("names a step of each job, so the check below reads something", () => {
    const actions = handed.map(({ action }) => action);
    expect(actions).toContain(".github/actions/mutation-lane");
    expect(actions).toContain(".github/actions/db-gate");
  });

  test.each(handed.map((step) => [`${step.action}@${step.commit.slice(0, 7)}`, step] as const))(
    "every input %s is handed is one that commit declares",
    (_, { action, commit, keys }) => {
      const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: import.meta.dir });
      if (git("cat-file", "-e", `${commit}^{commit}`).exitCode !== 0) {
        throw new Error(
          `${commit} is not in this clone's object store, so ${action}/action.yml at the pin cannot be read: fetch it (\`git fetch origin ${commit}\`, or clone with fetch-depth: 0)`,
        );
      }
      const shown = git("show", `${commit}:${action}/action.yml`);
      if (shown.exitCode !== 0) {
        throw new Error(
          `${commit} holds no ${action}/action.yml: the pin names a commit from before that action, or a path the action never had`,
        );
      }
      const declared = Object.keys(
        record(record(Bun.YAML.parse(shown.stdout.toString()))["inputs"]),
      );
      expect(keys.filter((key) => !declared.includes(key))).toEqual([]);
    },
  );
});
