#!/usr/bin/env node
/**
 * The architecture gate, run in a repository whose root holds `architecture.ts`.
 *
 * ```sh
 * architecture                 # against where the branch and origin's default branch part
 * architecture --base <rev>    # against where the branch and that commit part
 * architecture --shrink        # rewrites the exceptions without what no longer holds, and adds none
 * architecture --record        # writes a first list of exceptions, or one for a map drawn finer
 * ```
 *
 * Exits 0 when nothing is refused, 1 when something is, and 2 when it could
 * not judge: an argument or a map it cannot read, no parser, or a clone that
 * does not hold the base.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { isObject, notice, plural, report } from "./.github/actions/_lib/gate.ts";
import { EXCEPTIONS, examined, type Verdict } from "./architecture/examine.ts";
import type { Finding } from "./architecture/findings.ts";
import type { Architecture } from "./architecture/map.ts";
import { asText } from "./architecture/exceptions.ts";
import { Unable } from "./architecture/syntax.ts";
import { grouped } from "./architecture/walks.ts";

const MAP = "architecture.ts";

const isMap = (value: unknown): value is Architecture =>
  isObject(value) && isObject(value["subjects"]);

async function mapOf(root: string): Promise<Architecture> {
  const path = join(root, MAP);
  if (!existsSync(path)) {
    throw new Unable(
      `there is no ${MAP} here: run this from the root of a repository whose map it holds, as \`export default defineArchitecture({ … })\``,
    );
  }
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(path).href);
  } catch (error) {
    throw new Unable(`${MAP} could not be loaded: ${messageOf(error)}`, { cause: error });
  }
  const map = isObject(loaded) ? loaded["default"] : undefined;
  if (!isMap(map)) {
    throw new Unable(
      `${MAP} exports no map: write it as \`export default defineArchitecture({ … })\``,
    );
  }
  return map;
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Asked {
  readonly base: string | undefined;
  readonly write: "shrink" | "record" | undefined;
}

function asked(args: string[]): Asked {
  try {
    const { values } = parseArgs({
      args,
      strict: true,
      allowPositionals: false,
      options: {
        base: { type: "string" },
        shrink: { type: "boolean" },
        record: { type: "boolean" },
      },
    });
    if (values.shrink === true && values.record === true) {
      throw new Error("--shrink takes lines out and --record adds them: ask for one");
    }
    const write = values.shrink === true ? "shrink" : values.record === true ? "record" : undefined;
    return { base: values.base, write };
  } catch (error) {
    throw new Unable(
      `${messageOf(error)}; usage: architecture [--base <revision>] [--shrink | --record]`,
      { cause: error },
    );
  }
}

const sentence = ({ rule, from, to, why, fix }: Finding): string =>
  `${rule}: ${from} -> ${to}. ${capital(why)}. ${capital(fix)}.`;

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function print({ refused, errors, problems, accepted, handedOut }: Verdict): void {
  for (const [subject, tables] of grouped(
    handedOut,
    (each) => each.subject,
    ({ table, readers }) => `${table} (${readers})`,
  )) {
    notice(
      `${subject} hands out these tables, each with how many others read it: ${tables.join(", ")}`,
    );
  }
  report([
    ...errors.map(({ file, message }) => ({
      file: file ?? MAP,
      message: `map: ${file === undefined ? "" : `${file}: `}${capital(message)}.`,
    })),
    ...refused.map((finding) => ({
      file: finding.from,
      ...(finding.line === undefined ? {} : { line: finding.line }),
      message: sentence(finding),
    })),
    ...problems.map((message) => ({
      file: EXCEPTIONS,
      message: `exceptions: ${capital(message)}.`,
    })),
  ]);
  const wrong = errors.length + refused.length + problems.length;
  notice(
    `the architecture check ${wrong === 0 ? "passes" : `refuses ${wrong}`}, with ${plural(accepted, "exception")} on the list`,
  );
}

async function run(): Promise<void> {
  const { base, write } = asked(process.argv.slice(2));
  const root = process.cwd();
  const map = await mapOf(root);
  const found = await examined({ root, map, ...(base === undefined ? {} : { base }) });
  if (write === undefined) {
    print(found.verdict);
    return;
  }
  if (found.verdict.errors.length > 0) {
    print(found.verdict);
    notice(`${EXCEPTIONS} was not written, since a map that is wrong is no measure of it`);
    return;
  }
  const list = write === "shrink" ? found.shrunk : found.recorded;
  if (list === undefined) {
    throw new Unable(
      `--record writes a first list, and the base has one already: correct what is refused, or, where the map was drawn finer, say so first with a sentence in \`redrawn\` in ${EXCEPTIONS}`,
    );
  }
  writeFileSync(join(root, EXCEPTIONS), asText(list));
  print(found.under(list));
}

// No `await` at the top of this file: it makes the bundler cut the other entries of `dist` into other chunks.
run().catch((error: unknown) => {
  report([{ message: `architecture: ${messageOf(error)}` }]);
  process.exitCode = 2;
});
