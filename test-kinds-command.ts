#!/usr/bin/env node
/**
 * The check that keeps a repository's new tests in the new way, run in a
 * repository whose root holds `test-kinds.json`.
 *
 * ```sh
 * test-kinds               # against where the branch and origin's default branch part
 * test-kinds --base <rev>  # against where the branch and that commit part
 * ```
 *
 * Exits 0 when nothing is refused, 1 when something is, and 2 when it could
 * not judge.
 */
import { parseArgs } from "node:util";

import { notice, plural, report } from "./.github/actions/_lib/gate.ts";
import { Unable } from "./architecture/syntax.ts";
import { checked } from "./test-kinds/check.ts";
import type { Finding } from "./test-kinds/findings.ts";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function asked(args: string[]): { readonly base: string | undefined } {
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: { base: { type: "string" } },
    });
    return { base: values.base };
  } catch (error) {
    throw new Unable(`${messageOf(error)}; usage: test-kinds [--base <revision>]`, {
      cause: error,
    });
  }
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

const sentence = ({ rule, file, to, why, fix }: Finding): string =>
  `${rule}: ${file}${to === undefined ? "" : ` -> ${to}`}. ${capital(why)}. ${capital(fix)}.`;

async function run(): Promise<void> {
  const { base } = asked(process.argv.slice(2));
  const { refused, fresh, old } = await checked(process.cwd(), base);
  report(
    refused.map((finding) => ({
      file: finding.file,
      ...(finding.line === undefined ? {} : { line: finding.line }),
      message: sentence(finding),
    })),
  );
  const kinds = Object.entries(fresh).map(([kind, many]) => `${many} ${kind}`);
  notice(
    `test-kinds ${refused.length === 0 ? "passes" : `refuses ${refused.length}`}, over ${kinds.join(", ")} and ${plural(old, "old test file")}`,
  );
}

// No `await` at the top of this file: it makes the bundler cut the other entries of `dist` into other chunks.
run().catch((error: unknown) => {
  report([{ message: `test-kinds: ${messageOf(error)}` }]);
  process.exitCode = 2;
});
