/**
 * What a repo lints with: `bun-tools`, the command this package ships, which
 * runs the one Bun its shared base is written for. The packages it replaced are
 * named one by one, since a repo that keeps one keeps a second linter or
 * formatter at a version of its own.
 */
import { DEPENDENCY_FIELDS, type Manifest, type Problem, record } from "../_lib/gate.ts";
import { runsProgram } from "./package-scripts.ts";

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
