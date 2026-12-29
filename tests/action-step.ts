/**
 * An entry point as GitHub starts it: the shell step of an action.yml that runs
 * it, with the environment that step hands it.
 */
import { join } from "node:path";

import { isList, plainly, record } from "../.github/actions/_lib/gate.ts";
import { only } from "../narrowing.ts";
import { textAt } from "./check-workflow.ts";

const ACTIONS = new URL("../.github/actions/", import.meta.url).pathname;

/** `${{ inputs['a-b'] }}` and `${{ inputs.a-b }}` alike, as `inputs.a-b`, and what follows it. */
const EXPRESSION = /\$\{\{ (\w+)(?:\.([\w.-]+)|\['([\w-]+)'\]) \}\}/gu;

/**
 * Runs the step of `<action>/action.yml` that starts `main`, in `cwd`. Each
 * expression in its `env` is what `context` says, by the name the expression
 * has: `inputs.database`, `github.base_ref`. One it does not hold throws.
 * `environment` is what the job's machine holds beside it, such as `HOME`.
 */
export async function actionStep(
  action: string,
  main: string,
  context: Readonly<Record<string, string>>,
  cwd: string,
  environment: Readonly<Record<string, string>> = {},
): Promise<{ readonly status: number; readonly stdout: string }> {
  const document = record(
    Bun.YAML.parse(await Bun.file(join(ACTIONS, action, "action.yml")).text()),
  );
  const steps = record(document["runs"])["steps"];
  const step = only(
    (isList(steps) ? [...steps] : [])
      .map(record)
      .filter((each) => textAt(each, "run").includes(main)),
  );
  const handed = Object.entries(record(step["env"])).map(
    ([variable, written]) =>
      [
        variable,
        String(written).replaceAll(
          EXPRESSION,
          (_, from: string, dotted?: string, quoted?: string) => {
            const name = `${from}.${dotted ?? quoted ?? ""}`;
            const value = context[name];
            if (value === undefined)
              throw new Error(`the step reads ${name}, and the case says nothing of it`);
            return value;
          },
        ),
      ] as const,
  );
  const run = Bun.spawn(["bash", "-c", textAt(step, "run")], {
    cwd,
    env: {
      ...plainly(Bun.env),
      ...environment,
      GITHUB_ACTION_PATH: join(ACTIONS, action),
      ...Object.fromEntries(handed),
    },
    stdout: "pipe",
    stderr: "inherit",
  });
  const stdout = await new Response(run.stdout).text();
  return { status: await run.exited, stdout };
}
