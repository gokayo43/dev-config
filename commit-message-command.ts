#!/usr/bin/env bun
/**
 * The `commit-msg` hook's check of a message, by the rules of Conventional
 * Commits.
 *
 * ```sh
 * commit-message <file>  # the file git hands the hook, which holds the message
 * ```
 *
 * Exits 0 when the message passes, 1 when a rule refuses it, and 2 when there
 * is no message to read.
 */
import { readFileSync } from "node:fs";

import { type Fault, judge } from "./commit-message.ts";
import { messageOf } from "./errors.ts";

function stop(message: string): never {
  process.stderr.write(`commit-message: ${message}\n`);
  process.exit(2);
}

function textOf(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    return stop(messageOf(error));
  }
}

const [path, ...more] = process.argv.slice(2);
if (path === undefined || more.length > 0) {
  stop("takes the message file and nothing else\n\nusage: commit-message <file>");
}

// git sets GIT_EDITOR to `:` for the hook of a commit whose message no editor opened (githooks(5)).
const edited = process.env["GIT_EDITOR"] !== ":";
const { errors, warnings, corrected } = judge(textOf(path), edited);
const say = (kind: string, faults: readonly Fault[]): string[] =>
  faults.map(({ rule, message }) => `commit-message: ${kind} ${rule}: ${message}\n`);
process.stderr.write(
  [
    ...say("error", errors),
    ...say("warning", warnings),
    ...(corrected === undefined ? [] : [`commit-message: write instead: ${corrected}\n`]),
  ].join(""),
);
process.exitCode = errors.length > 0 ? 1 : 0;
