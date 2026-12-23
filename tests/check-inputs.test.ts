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

/**
 * The inputs that step refuses by emptiness, named by the calls themselves,
 * each with what it needs: the database job for a `needs_postgres` call, the
 * mutation lane for a `needs_lane` one. The helpers are what make the set
 * readable from here — a hand-written `if` block per input was a set only a
 * person could enumerate, and enumerating it here is the second copy that goes
 * stale.
 */
const GUARDED = [...VALIDATION.matchAll(/^\s*needs_(postgres|lane) (\S+) /gmu)].map(
  ([, helper, name]) =>
    [name ?? "", helper === "postgres" ? "database: postgres" : "mutation-lane: true"] as const,
);
const REFUSED_WHEN_EMPTY = GUARDED.map(([name]) => name);

/** A repository with a turbo, which is what `affected: true` needs beside it. */
const MONOREPO: Tree = { "turbo.json": '{ "tasks": {} }\n' };

/** Every variable the validation step reads, so `set -u` grades the case and not the harness. */
const NOTHING_SET = {
  DATABASE: "none",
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
  BUILD_CACHE: "",
  AFFECTED: "false",
  STATIC_TIMEOUT_MINUTES: "15",
  RUNNER: "",
  SETUP_COMMAND: "",
  SEAL_SETUP: "false",
  TEST_NETWORK: "",
};

/** The rows of README's input table, by the input each names. */
const DOCUMENTED = ((): Map<string, string> => {
  const rows = new Map<string, string>();
  for (const line of PAGE.split("\n")) {
    const named = /^\| `([a-z-]+)`\s+\|/u.exec(line);
    if (named?.[1] !== undefined) rows.set(named[1], line);
  }
  return rows;
})();

describe("the inputs that need another input", () => {
  // The paragraph under that table used to enumerate these by hand, and had
  // already gone stale — `fuzz-seed` was refused by the step and absent from the
  // list. The row is where the fact belongs, since that is what a caller reads
  // before passing an input, and this is what keeps the next one from being
  // missing from it.
  test.each(GUARDED)("%s says it needs %s in its own row of the README", (input, needs) => {
    expect(DOCUMENTED.get(input) ?? `${input}: no row`).toContain(`Needs \`${needs}\``);
  });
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

  // Two inputs ride on another input rather than on the job, so each is asked a
  // second question here. Both are the same failure the step exists to prevent
  // from the other side: the job is running, the input was passed, and nothing
  // would have read it.
  test("fixtures without the replay they are written into are refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      DATABASE: "postgres",
      SEMANTIC_FIXTURES: "fixtures",
    });
    expect(output).toContain("::error::semantic-fixtures needs upgrade-gate: true");
    expect(status).not.toBe(0);
  });

  // The rule the two goldens below are instances of, held over the whole set
  // rather than over the pair that broke it. Read off the step instead of
  // listed here: a list is a second statement of the set, and the copy that
  // goes stale is the one nobody runs. Another input added to that guard is
  // covered by this the moment it is written.
  test("the suite found the inputs both guards refuse by emptiness", () => {
    expect(GUARDED.map(([, needs]) => needs)).toContain("database: postgres");
    expect(GUARDED.map(([, needs]) => needs)).toContain("mutation-lane: true");
  });

  // `needs_postgres` reads "the caller passed this" as "the value is non-empty",
  // and a workflow cannot tell an unset input from one set to its default —
  // `github.event.inputs` is not populated for `workflow_call`. So an input in
  // that set carrying any other default is one the guard can never see: it
  // would refuse every caller or none, and it refuses none. That is exactly
  // what `start-command` and `health-url` did.
  test.each(REFUSED_WHEN_EMPTY)("%s is declared with an empty default", (name) => {
    expect(INPUTS[name]).toBeDefined();
    expect(record(INPUTS[name])["default"]).toBe("");
  });

  // ...and the refusal itself over that same set, rather than over the pair of
  // goldens below. The helper takes the input's name and its value as separate
  // arguments, so a call that transposes them, or names an input the step does
  // not read, refuses nothing while reading as wired — and the input added last
  // is the one nobody has a golden for.
  test.each(GUARDED)("%s is refused without %s", async (name, needs) => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      [name.toUpperCase().replaceAll("-", "_")]: "what the caller meant by it",
    });
    expect(output).toContain(`::error::${name} needs ${needs}`);
    expect(status).not.toBe(0);
  });

  // ...and its other half: a guard that refused the input whatever stood beside
  // it would pass the row above and refuse every caller that meant it. Two of
  // them ride on a second input as well, which the step checks in a rule of its
  // own after the guards.
  const ALSO_RIDES_ON: Record<string, Record<string, string>> = {
    "semantic-fixtures": { UPGRADE_GATE: "true" },
    "probe-timeout": { PROBE_COMMAND: "bun run scripts/probe.ts" },
  };
  test.each(GUARDED)("%s beside %s passes", async (name, needs) => {
    const { status } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      ...(needs === "database: postgres" ? { DATABASE: "postgres" } : { MUTATION_LANE: "true" }),
      ...ALSO_RIDES_ON[name],
      [name.toUpperCase().replaceAll("-", "_")]: "what the caller meant by it",
    });
    expect(status).toBe(0);
  });

  // The one input in the set graded on its value rather than on its emptiness,
  // because it is the one boolean: `-n` is true of `false`, so an emptiness
  // reading would refuse every caller that names it at all.
  test("the boolean of the set is graded on the word, not on emptiness", () => {
    expect(record(INPUTS["upgrade-gate"])["type"]).toBe("boolean");
    expect(VALIDATION).toContain('[ "$UPGRADE_GATE" = true ]');
    expect(REFUSED_WHEN_EMPTY).not.toContain("upgrade-gate");
  });

  // These two carried YAML defaults, so "the caller passed this" — which every
  // check in that step spells as "the value is non-empty" — was true of every
  // caller and so of none: the step would have refused all of them or none, and
  // it refused none. A repo passing them with `database: none` went green with
  // both read by nothing, which is the class the rest of the step kills.
  test("the two inputs that used to carry a default are refused too", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      START_COMMAND: "bun run serve",
      HEALTH_URL: "http://localhost:8080/health",
    });

    expect(output).toContain("::error::start-command needs database: postgres");
    expect(output).toContain("::error::health-url needs database: postgres");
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

  // Wrong implementation: no guard, so a caller that names a cache and never
  // asked for the build is green with nothing cached and nothing said.
  test("a build cache with no build under it is refused, and passes beside one", async () => {
    const without = await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, BUILD_CACHE: ".next/cache" });
    expect(without.output).toContain("::error::build-cache needs build: true");
    expect(without.status).not.toBe(0);

    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        BUILD: "true",
        BUILD_CACHE: ".next/cache",
      }),
    ).toMatchObject({ status: 0 });
  });

  // Wrong implementation: no guard, so a caller naming the tests that grade its
  // domain and never turning the lane on is green with nothing mutated.
  test("named tests with no mutation lane to run them are refused, and pass beside one", async () => {
    const tests = "src/domain/**/*.test.ts";
    const without = await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, MUTATION_TESTS: tests });
    expect(without.output).toContain(
      "::error::mutation-tests needs mutation-lane: true — the tests it names are run by that step",
    );
    expect(without.status).not.toBe(0);

    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        MUTATION_LANE: "true",
        MUTATION_TESTS: tests,
      }),
    ).toMatchObject({ status: 0 });
  });

  test("a bound with no command under it is refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      DATABASE: "postgres",
      PROBE_TIMEOUT: "300",
    });
    expect(output).toContain("::error::probe-timeout needs probe-command");
    expect(status).not.toBe(0);
  });

  // A golden for the same reason as the defaults above: nothing here evaluates
  // a GitHub expression, and what this pins is that the job asks for the one
  // value that means it. `if: inputs.database` was the condition while the
  // input was a boolean, and left as it stood it is truthy for every string —
  // so `none` and `external` would both start a Postgres nobody asked for, and
  // `external` would run the job the wrapper exists to replace.
  test("the database job runs on the one value that names it", () => {
    expect(DATABASE_JOB["if"]).toBe("inputs.database == 'postgres'");
  });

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

  // The clean tree for both: each input beside the one it rides on, with the
  // job that runs them asked for.
  test("each of them beside the input it rides on passes", async () => {
    expect(
      await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        DATABASE: "postgres",
        UPGRADE_GATE: "true",
        SEMANTIC_FIXTURES: "fixtures",
        START_COMMAND: "bun run serve",
        HEALTH_URL: "http://localhost:8080/health",
        PROBE_COMMAND: "bun run scripts/probe.ts",
        PROBE_TIMEOUT: "300",
      }),
    ).toMatchObject({ status: 0 });
  });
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
  test("the setup step is the static job's alone, just before the install and after the read-only gates", () => {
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
   * the guard reads it from, named by the helper's calls themselves, as
   * `GUARDED` is. `true` is a value that says the caller set either: a command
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

  test("the guard step is handed every input the runner rules read", () => {
    const guard = only(STEPS.map(record).filter((step) => scriptOf(step) === VALIDATION));
    expect(record(guard["env"])).toMatchObject({
      RUNNER: "${{ inputs.runner }}",
      SETUP_COMMAND: "${{ inputs['setup-command'] }}",
      SEAL_SETUP: "${{ inputs['seal-setup'] }}",
      TEST_NETWORK: "${{ inputs['test-network'] }}",
    });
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

  // Wrong implementations: the step after the caller's setup, whose command
  // then finds no bwrap, or after the install; or a copy in the database job,
  // which runs no sealed suite.
  test("the seal's setup is the static job's alone, directly before the caller's setup", () => {
    expect(SEALS.map(({ id }) => id)).toEqual(["static"]);
    expect(only(SEALS).at).toBe(only(SETUPS).at - 1);
  });

  // Skipped unless asked; bounded, since a stuck apt would otherwise spend the
  // suite's share of the job; and under bash's -e and pipefail, which a bare
  // `run:` does not set.
  test("the seal's setup runs only when asked, bounded, failing loudly", () => {
    const { step } = only(SEALS);
    expect(step["if"]).toBe("inputs['seal-setup']");
    expect(step["timeout-minutes"]).toBe(5);
    expect(step["shell"]).toBe("bash");
    expect(step["continue-on-error"]).toBeUndefined();
  });

  /**
   * The step's script run as `shell: bash` runs it, on a PATH holding nothing
   * but stand-ins: a `sudo` that logs what it was asked and fails an apt verb
   * as many times as the case says, with apt's words for a held lock, and a
   * `sleep` that only logs. The script is first held to name no program by
   * path, so the real sudo, apt-get and apparmor_parser are out of its reach.
   */
  async function sealRun(fails: { update: number; install: number }) {
    const script = scriptOf(only(SEALS).step);
    expect(script).not.toMatch(/\/(sudo|apt-get|apparmor_parser|env|sleep|tee)\b/u);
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
    await Bun.write(join(bin.root, "sleep"), '#!/bin/bash\necho "sleep $*" >> "$LOG"\n');
    await chmod(join(bin.root, "sudo"), 0o755);
    await chmod(join(bin.root, "sleep"), 0o755);
    const proc = Bun.spawn(["/bin/bash", "-c", `set -eo pipefail\n${script}`], {
      env: {
        PATH: bin.root,
        LOG: log,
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
    const status = await proc.exited;
    const calls = (await Bun.file(log).text()).trimEnd().split("\n");
    return { status, output: out + err, calls };
  }

  const count = (calls: readonly string[], word: string): number =>
    calls.filter((call) => call.split(" ").includes(word)).length;

  // Wrong implementation: each apt call tried once, or behind DPkg::Lock::Timeout
  // alone, which a held lists or archives lock fails at once (apt 2.8.4). Five
  // tries ten seconds apart fit the step's five minutes beside the work.
  test("an apt call that fails four times is waited out, and the profile is loaded after", async () => {
    const { status, calls } = await sealRun({ update: 4, install: 4 });
    expect(status).toBe(0);
    expect(count(calls, "update")).toBe(5);
    expect(count(calls, "install")).toBe(5);
    expect(calls.filter((call) => call.startsWith("sleep"))).toEqual(
      Array.from({ length: 8 }, () => "sleep 10"),
    );
    expect(calls.slice(-2)).toEqual([
      "tee /etc/apparmor.d/bwrap",
      "apparmor_parser -r /etc/apparmor.d/bwrap",
    ]);
  });

  // Wrong implementations: a retry with no bound, which spends the step's five
  // minutes, and one that swallows the last failure, which runs the rest of
  // the setup on a machine with no bubblewrap and leaves the probe to fail.
  test("an apt call that fails a fifth time fails the step with apt's words, before the profile", async () => {
    const { status, output, calls } = await sealRun({ update: 5, install: 0 });
    expect(status).not.toBe(0);
    expect(output).toContain("E: Could not get lock /var/lib/apt/lists/lock");
    expect(count(calls, "update")).toBe(5);
    expect(calls.join("\n")).not.toMatch(/install|tee|apparmor_parser/u);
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
  /** Every step, in either job, that runs the build action, found by what it calls. */
  const BUILDS = [STATIC, DATABASE_JOB]
    .flatMap((job) => (isList(job["steps"]) ? [...job["steps"]] : []))
    .map((step) => record(step))
    .filter((step) =>
      textAt(step, "uses").startsWith("gokayo43/dev-config/.github/actions/build@"),
    );

  // A golden, for the reason the database job's are: what the step passes is an
  // expression nothing here evaluates. The wrong implementations are a job
  // whose build step never names the cache, which builds cold forever with
  // every case of the action green, and one that builds when nobody asked.
  test("both jobs build through the action, on the caller's word, with the caller's paths", () => {
    expect(BUILDS).toHaveLength(2);
    for (const step of BUILDS) {
      expect(step["if"]).toBe("inputs.build");
      expect(record(step["with"])).toEqual({ cache: "${{ inputs['build-cache'] }}" });
    }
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
