#!/usr/bin/env node
/**
 * The check that keeps a repository's new tests in the new way, run in a
 * repository whose root holds `test-kinds.json`.
 *
 * ```sh
 * test-kinds               # against where the branch and origin's default branch part
 * test-kinds --base <rev>  # against where the branch and that commit part
 *
 * # at the end of a lane, over the reports it wrote
 * test-kinds --times --kind rule <report.xml>... [--all] [-- <command that runs one file>]
 * ```
 *
 * Exits 0 when nothing is refused, 1 when something is, and 2 when it could
 * not judge.
 */
import { parseArgs } from "node:util";

import { notice, plural, report } from "./.github/actions/_lib/gate.ts";
import { problemOf } from "./architecture/findings.ts";
import { Unable } from "./architecture/syntax.ts";
import { messageOf } from "./errors.ts";
import { checked, type Lane, timed } from "./test-kinds/check.ts";
import type { Finding } from "./test-kinds/findings.ts";
import { KINDS } from "./test-kinds/names.ts";

const USAGE =
  "usage: test-kinds [--base <revision>], or test-kinds --times --kind rule|database|browser|check <report.xml>... [--all] [-- <command with {file} and {report}>]";

function wordsOf(args: string[]) {
  try {
    return parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      options: {
        base: { type: "string" },
        times: { type: "boolean", default: false },
        kind: { type: "string" },
        all: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    throw new Unable(`${messageOf(error)}; ${USAGE}`, { cause: error });
  }
}

/** What the words ask for: the times of one kind, or without `--times` the check against a base. */
function asked(argv: readonly string[]): Lane | { readonly base: string | undefined } {
  const end = argv.indexOf("--");
  const command = end === -1 ? [] : argv.slice(end + 1);
  const { values, positionals: reports } = wordsOf(end === -1 ? [...argv] : argv.slice(0, end));
  const { base, times, all } = values;
  if (!times) {
    if (values.kind !== undefined || all || reports.length > 0 || end !== -1) {
      throw new Unable(`a kind, a report, --all and a command go with --times; ${USAGE}`);
    }
    return { base };
  }
  const kind = KINDS.find((each) => each === values.kind);
  if (kind === undefined || reports.length === 0 || base !== undefined) {
    throw new Unable(`--times takes a kind and at least one report, and no base; ${USAGE}`);
  }
  if (end !== -1 && !["{file}", "{report}"].every((hole) => command.join(" ").includes(hole))) {
    throw new Unable(`the command after -- lacks {file} or {report}; ${USAGE}`);
  }
  return { kind, reports, all, command };
}

const conclude = (refused: readonly Finding[], over: string): void =>
  notice(
    `test-kinds ${refused.length === 0 ? "passes" : `refuses ${refused.length}`}, over ${over}`,
  );

async function run(): Promise<void> {
  const words = asked(process.argv.slice(2));
  if ("kind" in words) {
    const { refused, unjudged, near, spare, held, fresh } = timed(process.cwd(), words);
    report(refused.map(problemOf));
    for (const each of near) notice(`test-kinds: near its limit: ${each}`);
    for (const each of spare) notice(`test-kinds: ${each}`);
    if (unjudged.length > 0) throw new Unable(unjudged.join("; "));
    conclude(refused, `the times of ${held} of ${plural(fresh, `new ${words.kind} test`)}`);
    return;
  }
  const { refused, fresh, old } = await checked(process.cwd(), words.base);
  report(refused.map(problemOf));
  const kinds = Object.entries(fresh).map(([kind, many]) => `${many} ${kind}`);
  conclude(refused, `${kinds.join(", ")} and ${plural(old, "old test file")}`);
}

// No `await` at the top of this file: it makes the bundler cut the other entries of `dist` into other chunks.
run().catch((error: unknown) => {
  report([{ message: `test-kinds: ${messageOf(error)}` }]);
  process.exitCode = 2;
});
