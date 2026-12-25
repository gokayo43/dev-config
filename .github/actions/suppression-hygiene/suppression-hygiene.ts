import { basename } from "node:path";

import {
  directivesIn,
  DISABLE_MUTANTS,
  KEEP_CLONE,
  type Problem,
  REASON,
  repoFiles,
  SOURCE,
} from "../_lib/gate.ts";

/**
 * Every directive that silences a check, whoever reads it. Both lint spellings,
 * because Bun's linter honours both and has no spelling of its own — an
 * `eslint-disable-next-line` silences a rule exactly as an
 * `oxlint-disable-next-line` does, so a gate that knew only the oxlint
 * spelling left the other one unreasoned and unreported — Stryker's
 * `Stryker disable` comment, which takes a mutant out of the mutation lane's
 * run and out of its score, and `duplicate-code-allow`, which keeps a clone the
 * duplicate-code gate would refuse. Four spellings, one rule: a suppression
 * says why.
 *
 * `Stryker restore` is not here. It ends a disabled region rather than opening
 * one, and the reason it is asking for was owed at the `disable` above it.
 */
const DIRECTIVE = new RegExp(
  String.raw`(?:\/\/|\/\*)\s*(?:(?:oxlint|eslint)-disable(?:-next-line|-line)?|${DISABLE_MUTANTS}|${KEEP_CLONE})\b`,
);

/**
 * Files that park work in the tree. The queue is GitHub issues, in the repo the
 * work belongs to: a list nobody can label, assign or close is deletion that
 * feels responsible.
 */
const REGISTERS = new Set(["TODO.md", "BACKLOG.md", "TASKS.md", "ISSUES.md", "ROADMAP.md"]);

export async function suppressionHygiene(root: string): Promise<Problem[]> {
  const problems: Problem[] = [];

  for (const file of await repoFiles(root, SOURCE)) {
    for (const { line, reason } of directivesIn(
      await Bun.file(`${root}/${file}`).text(),
      DIRECTIVE,
    )) {
      if (reason !== "") continue;
      problems.push({
        file,
        message: `line ${line}: a directive without a '${REASON.trim()} reason' is a suppressed bug — say what the check cannot know`,
      });
    }
  }

  for (const file of await repoFiles(root, ["*.md"])) {
    if (!REGISTERS.has(basename(file))) continue;
    problems.push({
      file,
      message: `${basename(file)} is a second register — file the work as a needs-triage issue in this repo instead`,
    });
  }

  return problems;
}
