import { describe, expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { dirname, join } from "node:path";

import { type ConfigObject, isList, record } from "../.github/actions/_lib/gate.ts";
import { BUNS } from "./buns.ts";
import { materialise, type Tree } from "./tree.ts";

/**
 * The `affected` seam is shipped workflow rather than a module, and it is in two
 * halves: an expression that decides the flag, and shell that consumes it. What
 * it decides — the flag on a pull request, never on a push, and a refusal where
 * there is no turbo to hand it to — is invisible to every other gate here: a
 * seam that quietly stopped setting it is a green build over the packages nobody
 * changed.
 */
const CHECK = new URL("../.github/workflows/check.yml", import.meta.url).pathname;

const PAGE = await Bun.file(new URL("../README.md", import.meta.url)).text();

const DOCUMENT = record(Bun.YAML.parse(await Bun.file(CHECK).text()));

const STATIC = record(record(DOCUMENT["jobs"])["static"]);

const NIGHTLY = record(
  Bun.YAML.parse(
    await Bun.file(new URL("../.github/workflows/nightly-issue.yml", import.meta.url)).text(),
  ),
);

const STEPS = isList(STATIC["steps"]) ? [...STATIC["steps"]] : [];

const SUITE = record(record(DOCUMENT["jobs"])["suite"]);

const SUITE_STEPS = isList(SUITE["steps"]) ? [...SUITE["steps"]] : [];

const DATABASE_JOB = record(record(DOCUMENT["jobs"])["database"]);

/** What a caller may pass, as this workflow declares it. */
const INPUTS = record(record(record(DOCUMENT["on"])["workflow_call"])["inputs"]);

function scriptOf(step: unknown): string {
  const run = record(step)["run"];
  return typeof run === "string" ? run : "";
}

/** One string field of a mapping, or the empty string — a key absent reads as unset. */
function textAt(held: ConfigObject, key: string): string {
  const value = held[key];
  return typeof value === "string" ? value : "";
}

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

/**
 * Every lane that takes the flag, found by the expansion rather than by a list
 * here — so a lane added without one, or one that stops reading it, changes the
 * count these cases run over.
 */
const LANES = STEPS.map(scriptOf).filter((script) => script.includes("${TURBO_AFFECTED"));

/** The one step that refuses the inputs a caller cannot have meant, found by what it reads. */
const VALIDATION = await (async (): Promise<string> => {
  const found = STEPS.map(scriptOf).filter((script) => script.includes("turbo.json"));
  const [script, ...rest] = found;
  if (script === undefined || rest.length > 0) {
    throw new Error(`check.yml has ${found.length} steps refusing affected, not one`);
  }
  return script;
})();

/** A step that runs the caller's setup command, which the guard only reads. */
const isSetup = (step: unknown): boolean =>
  scriptOf(step) !== VALIDATION && scriptOf(step).includes("$SETUP_COMMAND");

/** The step that runs the caller's own setup action, out of the caller's checkout. */
const isSetupAction = (step: unknown): boolean =>
  textAt(record(step), "uses") === "./.github/actions/suite-setup";

/** The step before it, which fetches what an earlier run kept. */
const isSetupFetch = (step: unknown): boolean =>
  textAt(record(step), "uses") === "./.github/actions/suite-fetch";

/** The guard step's own `env:`, found by the script it carries. */
const GUARD_ENV = record(record(STEPS.find((step) => scriptOf(step) === VALIDATION))["env"]);

/**
 * The inputs that step refuses by emptiness, named by the calls themselves. The
 * helper is what makes the set readable from here — a hand-written `if` block
 * per input was a set only a person could enumerate, and enumerating it here is
 * the second copy that goes stale.
 */
const REFUSED_WHEN_EMPTY = [...VALIDATION.matchAll(/^\s*needs_postgres (\S+) /gmu)].map(
  ([, name]) => name ?? "",
);

/**
 * Both lanes pointed at a script that prints its argv back. The argv rather than
 * the output of a real tool, because what a lane is graded on here is exactly
 * what it forwards: an empty argument and no argument are the same to `echo`
 * and different to turbo.
 */
const MONOREPO: Tree = {
  "turbo.json": '{ "tasks": {} }\n',
  "scripts/argv.ts": "console.log(JSON.stringify(Bun.argv.slice(2)));\n",
  "package.json": JSON.stringify({
    name: "fixture",
    scripts: { typecheck: "bun scripts/argv.ts" },
  }),
};

/** Every variable the validation step reads, so `set -u` grades the case and not the harness. */
const NOTHING_SET = {
  DATABASE: "none",
  UPGRADE_GATE: "false",
  CAPACITY_PATH: "",
  CAPACITY_SCRIPT: "",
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
  AFFECTED: "false",
  STATIC_TIMEOUT_MINUTES: "15",
  RUNNER: "",
  SUITE_RUNNER: "",
  SETUP_COMMAND: "",
  SETUP_ACTION: "false",
};

interface Ran {
  readonly status: number;
  readonly stdout: string;
  readonly output: string;
}

async function ran(script: string, tree: Tree, environment: Record<string, string>): Promise<Ran> {
  const root = await materialise(tree);
  const proc = Bun.spawn(["bash", "-c", script], {
    cwd: root,
    env: { ...process.env, ...environment },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { status: await proc.exited, stdout: out, output: out + err };
}

/** The rows of README's input table, by the input each names. */
const DOCUMENTED = ((): Map<string, string> => {
  const rows = new Map<string, string>();
  for (const line of PAGE.split("\n")) {
    const named = /^\| `([a-z-]+)`\s+\|/u.exec(line);
    if (named?.[1] !== undefined) rows.set(named[1], line);
  }
  return rows;
})();

describe("the inputs that need the database job", () => {
  // The paragraph under that table used to enumerate these by hand, and had
  // already gone stale — `fuzz-seed` was refused by the step and absent from the
  // list. The row is where the fact belongs, since that is what a caller reads
  // before passing an input, and this is what keeps the next one from being
  // missing from it.
  test.each(REFUSED_WHEN_EMPTY)("%s says so in its own row of the README", (input) => {
    expect(DOCUMENTED.get(input) ?? `${input}: no row`).toContain("Needs `database: postgres`");
  });
});

describe("which packages a run is held to", () => {
  /**
   * A golden rather than an evaluation: nothing in this suite can evaluate a
   * GitHub expression, so what it pins is the expression's shape — that the flag
   * is gated on the caller's input AND on the event being a pull request, and
   * that anything else yields the empty string the lanes read as "no argument".
   * Dropping either half is what this catches; that GitHub then evaluates it the
   * way the docs say is the first real CI run's to prove.
   */
  test("the flag is decided by the input and the event, and by nothing else", () => {
    expect(record(STATIC["env"])["TURBO_AFFECTED"]).toBe(
      "${{ inputs.affected && github.event_name == 'pull_request' && '--affected' || '' }}",
    );
  });

  // Without a base turbo can resolve, the flag narrows nothing: the checkout is
  // a detached HEAD with no local branch, turbo says so once and runs the whole
  // graph green. The flag without this is a seam that reports success for work
  // it never skipped.
  test("the base the flag narrows against is the commit, not a branch name", () => {
    expect(record(STATIC["env"])["TURBO_SCM_BASE"]).toBe(
      "${{ github.event.pull_request.base.sha }}",
    );
  });

  // Refused rather than passed through: `tsc --noEmit --affected` is an error
  // from a tool that has never heard of the flag, and the run would blame the
  // repo's own script for an argument the workflow added.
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
      CAPACITY_PATH: "/api/things",
      MUTATION_FLOOR: "0.7",
    });
    expect(output).toContain("::error::capacity-path needs database: postgres");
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
  test("the suite found the inputs the guard refuses by emptiness", () => {
    expect(REFUSED_WHEN_EMPTY.length).toBeGreaterThan(0);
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
  test.each(REFUSED_WHEN_EMPTY)("%s is refused where that job is not running", async (name) => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      [name.toUpperCase().replaceAll("-", "_")]: "what the caller meant by it",
    });
    expect(output).toContain(`::error::${name} needs database: postgres`);
    expect(status).not.toBe(0);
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

  // A golden for the reason the two at the top of this block are: nothing here
  // evaluates a GitHub expression, and what an empty input has to keep meaning
  // is the value it meant before. The wrong implementation is the one that took
  // the defaults off the inputs to let the guard see them and stopped there,
  // leaving every repo that never named a start command booting `""`.
  test("the defaults the guard cannot see are applied by the job that reads them", () => {
    expect(DB_GATE["start-command"]).toBe("${{ inputs.start-command || 'bun run start' }}");
    expect(DB_GATE["health-url"]).toBe(
      "${{ inputs.health-url || format('http://localhost:{0}/api/health', env.PORT) }}",
    );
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

  // A golden for the same reason the two above are: nothing here evaluates a
  // GitHub expression, and what this pins is that the job asks for the one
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
      CAPACITY_PATH: "/api/things",
      UPGRADE_GATE: "true",
    });
    expect(output).toContain("::error::capacity-path needs database: postgres");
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
  // A caller that passes nothing is served as before this input existed: the
  // declared default is the fifteen the bound used to state outright.
  test("the input is a number, fifteen by default", () => {
    expect(record(INPUTS["static-timeout-minutes"])).toMatchObject({ type: "number", default: 15 });
    expect(DOCUMENTED.has("static-timeout-minutes")).toBe(true);
  });

  // A golden for the reason the expressions above are: nothing here evaluates
  // one. The wrong implementations are the bound that ignores the input and the
  // one that lets the input beat the nightly's hour.
  test("the nightly gets the hour whatever the input says, every other run the input", () => {
    expect(STATIC["timeout-minutes"]).toBe(
      "${{ inputs.nightly && 60 || inputs['static-timeout-minutes'] }}",
    );
  });

  // The range is stated by the guard alone, so the guard has to be handed the
  // value: a step that never reads it refuses nothing.
  test("the guard reads the input", () => {
    expect(GUARD_ENV["STATIC_TIMEOUT_MINUTES"]).toBe("${{ inputs['static-timeout-minutes'] }}");
  });

  test.each(["15", "30", "60", "045"])("%j minutes passes the guard", async (value) => {
    expect(
      await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, STATIC_TIMEOUT_MINUTES: value }),
    ).toMatchObject({ status: 0 });
  });

  // `timeout-minutes` is fixed before any step runs, so a value outside the
  // range bounds the job until this step refuses it; the refusal is the whole
  // of the range.
  test.each(["14", "61", "0", "-30", "30.5", "1e2", "thirty", ""])(
    "%j minutes is refused",
    async (value) => {
      const { status, output } = await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        STATIC_TIMEOUT_MINUTES: value,
      });
      expect(output).toContain(
        `::error::static-timeout-minutes reads "${value}" — it takes a whole number of minutes from 15 to 60`,
      );
      expect(status).not.toBe(0);
    },
  );
});

describe("the runner a caller names, and the machine setup it hands the static job", () => {
  const RUNS_ON = '${{ inputs.runner || fromJSON(\'["self-hosted","linux"]\') }}';

  /** Every job of both files, by `<file>: <job>`, so a job added later is in the set. */
  const JOBS = [
    ...Object.entries(record(DOCUMENT["jobs"])).map(([name, job]) => [`check.yml: ${name}`, job]),
    ...Object.entries(record(NIGHTLY["jobs"])).map(([name, job]) => [
      `nightly-issue.yml: ${name}`,
      job,
    ]),
  ] as const;

  /** Where a step of the static job sits, found by the action it names. */
  const indexOfAction = (name: string): number =>
    STEPS.findIndex((step) => textAt(record(step), "uses").includes(`/actions/${name}@`));

  // Both empty by default: a caller that passes neither gets the two labels
  // and no new step, as before the inputs existed.
  test("the inputs are strings, empty by default, each with a row in the README", () => {
    for (const name of ["runner", "suite-runner", "setup-command"]) {
      expect(record(INPUTS[name])).toMatchObject({ type: "string", default: "" });
      expect(DOCUMENTED.has(name)).toBe(true);
    }
    expect(
      record(record(record(record(NIGHTLY["on"])["workflow_call"])["inputs"])["runner"]),
    ).toMatchObject({ type: "string", default: "" });
  });

  test("the setup action is asked for with a boolean, off by default, with a row in the README", () => {
    expect(record(INPUTS["setup-action"])).toMatchObject({ type: "boolean", default: false });
    expect(DOCUMENTED.has("setup-action")).toBe(true);
  });

  // The wrong implementation is the job left with its literal labels, which
  // splits one run between the caller's runner and the fleet's.
  test.each(JOBS)("%s runs on the one input", (where, job) => {
    expect(record(job)["runs-on"]).toBe(
      where === "check.yml: suite" ? "${{ inputs['suite-runner'] }}" : RUNS_ON,
    );
  });

  test("the setup step is in the two jobs that can run the suite, once each", () => {
    expect(STEPS.filter(isSetup)).toHaveLength(1);
    expect(SUITE_STEPS.filter(isSetup)).toHaveLength(1);
    for (const [where, job] of JOBS) {
      if (where === "check.yml: static" || where === "check.yml: suite") continue;
      const steps = record(job)["steps"];
      const held = (isList(steps) ? steps : []).filter(
        (step) => isSetup(step) || isSetupFetch(step) || isSetupAction(step),
      );
      expect([where, held.length]).toEqual([where, 0]);
    }
  });

  // What the action restores is named by code that imports the repo's packages, so
  // ahead of the install it fails, and a build or a suite ahead of it finds a
  // machine without its programs. A store that hangs is given up only after
  // minutes, so the fetch without a bound of its own, or one that fails the job,
  // turns a good landing red.
  test.each([
    ["static", STEPS, "inputs['setup-action'] && inputs['suite-runner'] == ''"],
    ["suite", SUITE_STEPS, "inputs['setup-action']"],
  ] as const)(
    "%s fetches for the caller's setup action, bounded and free to fail, and then runs it",
    (_, steps, asked) => {
      const install = steps.findIndex((step) =>
        textAt(record(step), "uses").includes("/actions/install@"),
      );
      expect(steps.filter(isSetupFetch)).toHaveLength(1);
      expect(steps.filter(isSetupAction)).toHaveLength(1);
      expect(steps.slice(install + 1, install + 3)).toEqual([
        {
          name: "What an earlier run kept for the caller's setup action",
          if: asked,
          "timeout-minutes": 1,
          "continue-on-error": true,
          uses: "./.github/actions/suite-fetch",
        },
        {
          name: "The caller's own setup action",
          if: asked,
          "timeout-minutes": 5,
          uses: "./.github/actions/suite-setup",
        },
      ]);
    },
  );

  // Skipped unless asked for, bounded, failing the job when it fails, and
  // handed the command alone, as data rather than spliced into the script.
  test.each([
    ["static", STEPS, "inputs['setup-command'] != '' && inputs['suite-runner'] == ''"],
    ["suite", SUITE_STEPS, "inputs['setup-command'] != ''"],
  ] as const)("%s runs the setup as data, bounded, and only when asked", (_, steps, asked) => {
    const step = record(steps.find(isSetup));
    expect(step["if"]).toBe(asked);
    expect(step["timeout-minutes"]).toBe(5);
    expect(step["continue-on-error"]).toBeUndefined();
    expect(record(step["env"])).toEqual({ SETUP_COMMAND: "${{ inputs['setup-command'] }}" });
    expect(step["run"]).toBe('bash -eo pipefail -c "$SETUP_COMMAND"');
  });

  // The two wrong placements: after the install, where a system library it
  // needed was missing, and ahead of a gate that reads the tree without running
  // the caller's code, which then runs after a command the caller wrote.
  test("the setup step sits right before the install, after every read-only gate", () => {
    const setup = STEPS.findIndex(isSetup);
    expect(indexOfAction("install")).toBe(setup + 1);
    for (const gate of [
      "secret-scan",
      "repo-contract",
      "stack-gate",
      "lint-workflows",
      "suppression-hygiene",
      "shell-scripts",
      "compose-lint",
    ]) {
      const at = indexOfAction(gate);
      expect([gate, at >= 0 && at < setup]).toEqual([gate, true]);
    }
  });

  test("the guard reads the four inputs", () => {
    expect(GUARD_ENV["RUNNER"]).toBe("${{ inputs.runner }}");
    expect(GUARD_ENV["SUITE_RUNNER"]).toBe("${{ inputs['suite-runner'] }}");
    expect(GUARD_ENV["SETUP_COMMAND"]).toBe("${{ inputs['setup-command'] }}");
    expect(GUARD_ENV["SETUP_ACTION"]).toBe("${{ inputs['setup-action'] }}");
  });

  // The fleet's runners carry `self-hosted`, `Linux` and `X64`, and GitHub
  // matches a label without regard to case, so each of them, spelled any way,
  // names those runners as surely as an empty input does.
  const SETUPS = [
    ["setup-command", { SETUP_COMMAND: "sudo apt-get install -y libvips" }],
    ["setup-action", { SETUP_ACTION: "true" }],
  ] as const;
  const FLEET = ["", "self-hosted", "Linux", "X64"];
  test.each(
    SETUPS.flatMap(([setup, asked]) => FLEET.map((runner) => [setup, runner, asked] as const)),
  )("%s beside runner %j, the fleet's own runners, is refused", async (setup, runner, asked) => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      RUNNER: runner,
      ...asked,
    });
    expect(output).toContain(
      `::error::${setup} needs a runner of the caller's own — the suite's job reads "${runner}", and empty, self-hosted, linux or x64, in any case, names the fleet's own runners, which are shared and persistent, provisioned by their operator, and give a job no sudo`,
    );
    expect(status).not.toBe(0);
  });

  test.each([
    { RUNNER: "ubicloud-standard-4", SETUP_COMMAND: "sudo apt-get install -y libvips" },
    { RUNNER: "ubicloud-standard-4", SETUP_COMMAND: "" },
    { RUNNER: "", SUITE_RUNNER: "ubicloud-standard-8", SETUP_COMMAND: "true" },
    { RUNNER: "", SUITE_RUNNER: "ubicloud-standard-8", SETUP_ACTION: "true" },
  ])("a named runner passes the guard, with a setup or without", async (inputs) => {
    expect(await ran(VALIDATION, MONOREPO, { ...NOTHING_SET, ...inputs })).toMatchObject({
      status: 0,
    });
  });
});

describe("the suite on a machine of its own", () => {
  const suiteOf = (steps: readonly unknown[]): ConfigObject[] =>
    steps
      .map((step) => record(step))
      .filter((step) => textAt(step, "uses").includes("/actions/test-suite@"));

  // The two wrong implementations are a run with the suite in both jobs, which
  // pays for it twice, and one with it in neither, which is green over nothing.
  // The job and the step read the one input, each the other's opposite.
  test("a run has the suite once, in the job the input picks", () => {
    const [inStatic, ...moreInStatic] = suiteOf(STEPS);
    const [inSuite, ...moreInSuite] = suiteOf(SUITE_STEPS);
    expect([moreInStatic, moreInSuite]).toEqual([[], []]);
    expect(inStatic?.["if"]).toBe("inputs['suite-runner'] == ''");
    expect(SUITE["if"]).toBe(
      `inputs['suite-runner'] != '' && !contains(fromJSON('["self-hosted","linux","x64"]'), inputs['suite-runner'])`,
    );
    expect(inSuite?.["if"]).toBeUndefined();
    expect(inSuite?.["with"]).toEqual(inStatic?.["with"]);
    expect(inSuite?.["uses"]).toBe(inStatic?.["uses"]);
    expect(SUITE["continue-on-error"]).toBeUndefined();
    expect(SUITE["timeout-minutes"]).toBe(STATIC["timeout-minutes"]);
  });

  // Out of order, or without one of these, a caller's suite fails for want of a
  // package or a generated file, and a checkout that keeps the job's token hands it
  // to every dependency the install runs.
  test("the job makes the machine ready in the order the static job does, and keeps no token", () => {
    const inStatic = STEPS.map((step) => record(step));
    const like = (match: (step: ConfigObject) => boolean, over: ConfigObject) => ({
      ...inStatic.find(match),
      ...over,
    });
    const uses = (action: string) => (step: ConfigObject) => textAt(step, "uses").includes(action);
    const [checkout, bun, ...ready] = SUITE_STEPS.map((step) => record(step));
    expect(checkout).toEqual({
      uses: expect.stringMatching(/^actions\/checkout@/),
      with: { "persist-credentials": false },
    });
    expect(bun).toEqual(like(uses("oven-sh/setup-bun@"), {}));
    expect(ready).toEqual([
      like(isSetup, { if: "inputs['setup-command'] != ''" }),
      like(uses("/actions/install@"), {}),
      like(isSetupFetch, { if: "inputs['setup-action']" }),
      like(isSetupAction, { if: "inputs['setup-action']" }),
      { if: "inputs.build", run: "bun run build" },
      ...suiteOf(SUITE_STEPS),
    ]);
  });

  // A suite that passed is what the lane's score stands on, and a job sees no
  // other job's verdict.
  test("the mutation lane beside it is refused", async () => {
    const { status, output } = await ran(VALIDATION, MONOREPO, {
      ...NOTHING_SET,
      RUNNER: "ubicloud-standard-2",
      SUITE_RUNNER: "ubicloud-standard-8",
      MUTATION_LANE: "true",
    });
    expect(output).toContain("::error::suite-runner needs mutation-lane: false");
    expect(status).not.toBe(0);
  });

  // The job's own condition keeps these labels off the shared machine, and
  // without this refusal the run would then be green with the suite in no job.
  test.each(["self-hosted", "Linux", "X64"])(
    "the fleet's own runners, as %j, are refused for it",
    async (label) => {
      const { status, output } = await ran(VALIDATION, MONOREPO, {
        ...NOTHING_SET,
        RUNNER: "ubicloud-standard-2",
        SUITE_RUNNER: label,
      });
      expect(output).toContain(`::error::suite-runner reads "${label}"`);
      expect(status).not.toBe(0);
    },
  );
});

describe("the lanes that take the flag", () => {
  // One: the build lane is deliberately not narrowed, because it writes the
  // generated sources the whole-repo lanes then read.
  test("the suite found the lane", () => {
    expect(LANES).toHaveLength(1);
  });

  /**
   * The words the lane's shell produces, read off a `bun` that records its argv
   * instead of running. This is the version-independent half: what the lane
   * controls is the argument vector it builds, and grading that catches a
   * re-quoted expansion on any machine — where grading what bun then does with
   * it catches nothing on a bun that drops the empty word.
   */
  async function words(script: string, affected: string): Promise<string[]> {
    const root = await materialise(MONOREPO);
    const bin = join(root, "bin");
    const recorded = join(root, "argv.json");
    // NUL-delimited, because the word this has to see is the empty one: a
    // newline-delimited record cannot tell "no arguments" from "one empty
    // argument", which is exactly the pair being graded.
    await Bun.write(
      join(bin, "bun"),
      `#!/usr/bin/env bash\nprintf '%s\\0' "$@" > ${JSON.stringify(recorded)}\n`,
    );
    await chmod(join(bin, "bun"), 0o755);
    const proc = Bun.spawn(["bash", "-c", script], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env["PATH"] ?? ""}`,
        TURBO_AFFECTED: affected,
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    await proc.exited;
    const written = await Bun.file(recorded).text();
    return written === "" ? [] : written.split("\0").slice(0, -1);
  }

  test.each(LANES)("lane %# builds the argument vector with the flag", async (script) => {
    expect(await words(script, "--affected")).toEqual(["run", "typecheck", "--affected"]);
  });

  // The bug this pair exists for. Empty, the lane has to invoke the script
  // exactly as it would without this seam at all: `run typecheck`, three words
  // becoming two — never a fourth empty one, which `turbo run typecheck ""`
  // refuses as a task with no name and every non-turbo script takes as a stray
  // argument. It fires on `affected: false`, which is every repo's default.
  test.each(LANES)("lane %# builds it with nothing at all when empty", async (script) => {
    expect(await words(script, "")).toEqual(["run", "typecheck"]);
  });

  test("the suite found a bun to run the lane with", () => {
    expect(BUNS.length).toBeGreaterThan(0);
  });

  // And end to end, under every bun this machine has: what the script finally
  // receives is the same argv under each.
  test.each(BUNS)("under %s the script is handed the flag", async (bun) => {
    const { stdout } = await ran(LANES[0] ?? "", MONOREPO, {
      TURBO_AFFECTED: "--affected",
      PATH: `${dirname(bun)}:${process.env["PATH"] ?? ""}`,
    });
    expect(JSON.parse(stdout)).toEqual(["--affected"]);
  });

  test.each(BUNS)("under %s an empty flag reaches the script as no argument", async (bun) => {
    const { stdout } = await ran(LANES[0] ?? "", MONOREPO, {
      TURBO_AFFECTED: "",
      PATH: `${dirname(bun)}:${process.env["PATH"] ?? ""}`,
    });
    expect(JSON.parse(stdout)).toEqual([]);
  });
});
