/**
 * What a repo lints with: `bun-tools`, the command this package ships, which
 * runs the one Bun its shared base is written for. The packages it replaced are
 * named one by one, since a repo that keeps one keeps a second linter or
 * formatter at a version of its own.
 */
import {
  type ConfigFile,
  DEPENDENCY_FIELDS,
  type Manifest,
  type Problem,
  readConfig,
  record,
  repoFiles,
} from "../_lib/gate.ts";
import { names, runsProgram } from "./package-scripts.ts";

/** check.yml's lint lane; `tests/check-inputs.test.ts` holds the workflow to it. */
export const LINT_LANE = "bun run lint";

/** What does the work of each package now. */
const REPLACED = {
  oxlint: "`bun-tools lint`",
  "oxlint-tsgolint": "`bun-tools lint`, which reads types itself",
  oxfmt: "`bun-tools fmt`",
} as const;

/**
 * The command by its name and by its file, which is how the repo that ships it
 * runs it: no install links a package's own command into its `node_modules/.bin`.
 */
const SPELLINGS = ["bun-tools", "bun-tools.js"];

/** Whether `command` ends up running `bun-tools <tool>`, directly or through package scripts. */
export function runsBunTool(command: string, tool: string, all: readonly Manifest[]): boolean {
  return SPELLINGS.some((program) =>
    runsProgram(command, { program, argument: tool, flags: [] }, all),
  );
}

export function checkLint(all: readonly Manifest[]): Problem[] {
  if (runsBunTool(LINT_LANE, "lint", all)) return [];
  return [
    {
      file: "package.json",
      message: `the lint script must run \`bun-tools lint\` (directly or through a package script) — check.yml lints through \`${LINT_LANE}\`, and @gokayo43/dev-config ships that command at the one version its shared base is written for`,
    },
  ];
}

export function checkReplaced(all: readonly Manifest[]): Problem[] {
  return all.flatMap(({ file, value }) =>
    DEPENDENCY_FIELDS.flatMap((field) =>
      Object.entries(REPLACED)
        .filter(([name]) => name in record(value[field]))
        .map(([name, by]) => ({
          file,
          message: `${field}.${name} is replaced by ${by}, which @gokayo43/dev-config brings — remove it`,
        })),
    ),
  );
}

/** What a hook that calls a replaced program writes in its place. */
const HOOK_CALLS = {
  oxlint: "bunx --no-install bun-tools lint",
  oxfmt: "bunx --no-install bun-tools fmt",
} as const;

/**
 * A hook of `lefthook.yml` that still calls a program `checkReplaced` orders
 * out. `bunx` fetches a program no manifest lists, at whatever version is the
 * newest, so the commit is graded by another formatter than the lane without a
 * word.
 */
export function checkHookCalls(runs: readonly string[]): Problem[] {
  return runs.flatMap((run) =>
    Object.entries(HOOK_CALLS)
      .filter(([program]) => names(run, program))
      .map(([program, by]) => ({
        file: "lefthook.yml",
        message: `a pre-commit command calls ${program}, which bun-tools replaced and no manifest may list — write \`${by}\` in its place and keep its arguments`,
      })),
  );
}

/**
 * Lint settings in a `bunfig.toml`. Bun reads the one of the directory it lints
 * from beside `.oxlintrc.json`: a rule set there wins, and an ignore pattern
 * adds to the config's own (probed, bun 1.5.0), so either switches rules off
 * unread. A repo that lints per workspace lints from each package's directory,
 * so every `bunfig.toml` is asked.
 */
export async function checkLintSettings(root: string, rootBunfig: ConfigFile): Promise<Problem[]> {
  const nested = await repoFiles(root, ["*/bunfig.toml"]);
  const read = await Promise.all(
    nested.map(async (file) => ({ file, ...(await readConfig(root, file, "TOML")) })),
  );
  // The contract reports a root bunfig nobody can read itself.
  return [{ file: "bunfig.toml", contents: rootBunfig.contents, problems: [] }, ...read].flatMap(
    ({ file, contents, problems }) =>
      contents?.["lint"] === undefined
        ? problems
        : [
            {
              file,
              message:
                "[lint] is read beside .oxlintrc.json and wins over it — the gate reads .oxlintrc.json alone, so state it there",
            },
          ],
  );
}
