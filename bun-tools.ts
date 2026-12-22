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
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join } from "node:path";

const COMMANDS = ["lint", "fmt", "check"];

const WRONG_ARGUMENTS = 2;
const CANNOT_RUN = 126;
const NOT_INSTALLED = 127;

/** The program glibc starts every other one with, by processor. A Linux without it is a musl one, such as Alpine. */
const GLIBC_LOADERS: Partial<Record<string, string>> = {
  arm64: "/lib/ld-linux-aarch64.so.1",
  x64: "/lib64/ld-linux-x86-64.so.2",
};

/** Says `message` as this command's own and ends with `status`. */
function stop(message: string, status: number): never {
  process.stderr.write(`bun-tools: ${message}\n`);
  process.exit(status);
}

/** The npm package that holds Bun's program for this machine. */
function packageHere(): string {
  const system = process.platform === "win32" ? "windows" : process.platform;
  const processor = process.arch === "arm64" ? "aarch64" : process.arch;
  const musl = system === "linux" && !existsSync(GLIBC_LOADERS[process.arch] ?? "");
  return `@oven/bun-${system}-${processor}${musl ? "-musl" : ""}`;
}

/** The manifest of the package `name`, as installed for this file, or the end of the run where it is not installed. */
function manifestOf(name: string): string {
  try {
    return createRequire(import.meta.url).resolve(`${name}/package.json`);
  } catch {
    return stop(
      `${name}, which holds Bun for this machine, is not installed: install the dependencies again with the optional ones included, or add it at the version @gokayo43/dev-config's package.json pins the others to`,
      NOT_INSTALLED,
    );
  }
}

function versionIn(manifest: string): string {
  const held: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  if (
    typeof held !== "object" ||
    held === null ||
    !("version" in held) ||
    typeof held.version !== "string"
  ) {
    throw new Error(`${manifest} names no version`);
  }
  return held.version;
}

const [command = "", ...args] = process.argv.slice(2);
if (!COMMANDS.includes(command)) {
  stop(
    `runs ${COMMANDS.join(", ")} and nothing else\n\nusage: bun-tools <${COMMANDS.join("|")}> [arguments]`,
    WRONG_ARGUMENTS,
  );
}

const manifest = manifestOf(packageHere());
const program = join(dirname(manifest), "bin", process.platform === "win32" ? "bun.exe" : "bun");
process.stderr.write(`bun ${command} ${versionIn(manifest)}\n`);

// Before the program is started, or a signal between the two would end this
// process alone and leave the program running.
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"] as const) {
  process.on(signal, () => {
    tool.kill(signal);
  });
}
// `--no-script`, or a repo whose own script is named `lint` would run that
// script again instead of the linter.
const tool = spawn(program, [command, "--no-script", ...args], { stdio: "inherit" });
tool.on("error", (error) => stop(`${program}: ${error.message}`, CANNOT_RUN));
tool.on("exit", (code, signal) => {
  process.exitCode = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
});
