#!/usr/bin/env node
/**
 * Runs `lint`, `fmt` or `check` of the Bun this package pins, whichever
 * runtime the repo itself is on. The program comes from the `@oven/bun-*`
 * packages in this package's `optionalDependencies`, one per platform, and
 * never from the package named `bun`: that one puts a `bun` in
 * `node_modules/.bin`, which every package script would then run in place of
 * the repo's own.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join } from "node:path";

/**
 * What each command runs with ahead of the caller's own arguments, which win.
 *
 * `--no-script`, or a repo whose own script is named `lint` would run that
 * script again instead of the linter. `--flavor=oxfmt`, because Bun otherwise
 * takes Prettier's 80 columns in a repo with no formatter config, and oxfmt's
 * 100 only while `package.json` lists `oxfmt` (probed, bun 1.5.0). A config
 * file's own values win over it.
 */
const COMMANDS = new Map([
  ["lint", ["--no-script"]],
  ["fmt", ["--no-script", "--flavor=oxfmt"]],
  ["check", ["--no-script"]],
]);

/** The signals that end a process and that a process can take: all but SIGKILL, and those a crash raises. */
const PASSED_ON = [
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
  "SIGQUIT",
  "SIGALRM",
  "SIGUSR1",
  "SIGUSR2",
] as const;

const WRONG_ARGUMENTS = 2;
const CANNOT_RUN = 126;
const NOT_INSTALLED = 127;

/** Says `message` as this command's own and ends with `status`. */
function stop(message: string, status: number): never {
  process.stderr.write(`bun-tools: ${message}\n`);
  process.exit(status);
}

function isObject(held: unknown): held is object {
  return typeof held === "object" && held !== null;
}

/**
 * Whether the runtime this file runs in was built for glibc, which its report
 * names the version of. A file such as glibc's loader answers wrongly: Alpine's
 * `gcompat` puts one there.
 */
function onGlibc(): boolean {
  const report: unknown = process.report.getReport();
  return (
    isObject(report) &&
    "header" in report &&
    isObject(report.header) &&
    "glibcVersionRuntime" in report.header &&
    typeof report.header.glibcVersionRuntime === "string"
  );
}

/** The npm package that holds Bun's program for this machine. */
function packageHere(): string {
  const system = process.platform === "win32" ? "windows" : process.platform;
  const processor = process.arch === "arm64" ? "aarch64" : process.arch;
  const musl = system === "linux" && !onGlibc();
  return `@oven/bun-${system}-${processor}${musl ? "-musl" : ""}`;
}

/** The manifest of the package `name`, as installed for this file, or the end of the run where it is not installed. */
function manifestOf(name: string): string {
  try {
    return createRequire(import.meta.url).resolve(`${name}/package.json`);
  } catch {
    return stop(
      `${name}, which holds Bun for this machine, is not installed. ${cureFor(name)}`,
      NOT_INSTALLED,
    );
  }
}

/** What brings `name`, by whether this package's own manifest lists it. */
function cureFor(name: string): string {
  const own: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const pins =
    isObject(own) && "optionalDependencies" in own && isObject(own.optionalDependencies)
      ? own.optionalDependencies
      : {};
  if (name in pins) {
    return "If the install left the optional dependencies out, install again with them. If it ran while that package was younger than bunfig.toml's minimumReleaseAge, run `bun update @gokayo43/dev-config` once it is older, since a plain `bun install` keeps it out.";
  }
  const version: unknown = Object.values(pins)[0];
  return `Add it to the repository's own devDependencies at ${String(version)}, the version @gokayo43/dev-config is on.`;
}

function versionIn(manifest: string): string {
  const held: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  if (!isObject(held) || !("version" in held) || typeof held.version !== "string") {
    throw new Error(`${manifest} names no version`);
  }
  return held.version;
}

const [command = "", ...args] = process.argv.slice(2);
const flags = COMMANDS.get(command);
if (flags === undefined) {
  const names = [...COMMANDS.keys()];
  stop(
    `runs ${names.join(", ")} and nothing else\n\nusage: bun-tools <${names.join("|")}> [arguments]`,
    WRONG_ARGUMENTS,
  );
}

const manifest = manifestOf(packageHere());
const program = join(dirname(manifest), "bin", process.platform === "win32" ? "bun.exe" : "bun");
process.stderr.write(`bun ${command} ${versionIn(manifest)}\n`);

// Before the program is started, or a signal between the two would end this
// process alone and leave the program running.
for (const signal of PASSED_ON) {
  process.on(signal, () => {
    tool.kill(signal);
  });
}
const tool = spawn(program, [command, ...flags, ...args], { stdio: "inherit" });
tool.on("error", (error) => stop(`${program}: ${error.message}`, CANNOT_RUN));
tool.on("exit", (code, signal) => {
  process.exitCode = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
});
