#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join } from "node:path";
// bun-tools.ts
/**
* Runs `lint`, `fmt` or `check` of the Bun this package pins, whichever
* runtime the repo itself is on. The program comes from the `@oven/bun-*`
* packages in this package's `optionalDependencies`, one per platform, and
* never from the package named `bun`: that one puts a `bun` in
* `node_modules/.bin`, which every package script would then run in place of
* the repo's own.
*/
const COMMANDS = [
	"lint",
	"fmt",
	"check"
];
const WRONG_ARGUMENTS = 2;
const CANNOT_RUN = 126;
const NOT_INSTALLED = 127;
/** The program glibc starts every other one with, by processor. A Linux without it is a musl one, such as Alpine. */
const GLIBC_LOADERS = {
	arm64: "/lib/ld-linux-aarch64.so.1",
	x64: "/lib64/ld-linux-x86-64.so.2"
};
/** Says `message` as this command's own and ends with `status`. */
function stop(message, status) {
	process.stderr.write(`bun-tools: ${message}\n`);
	process.exit(status);
}
/** The npm package that holds Bun's program for this machine. */
function packageHere() {
	const system = process.platform === "win32" ? "windows" : process.platform;
	return `@oven/bun-${system}-${process.arch === "arm64" ? "aarch64" : process.arch}${system === "linux" && !existsSync(GLIBC_LOADERS[process.arch] ?? "") ? "-musl" : ""}`;
}
/** The manifest of the package `name`, as installed for this file, or the end of the run where it is not installed. */
function manifestOf(name) {
	try {
		return createRequire(import.meta.url).resolve(`${name}/package.json`);
	} catch {
		return stop(`${name}, which holds Bun for this machine, is not installed: install the dependencies again with the optional ones included, or add it at the version @gokayo43/dev-config's package.json pins the others to`, NOT_INSTALLED);
	}
}
function versionIn(manifest) {
	const held = JSON.parse(readFileSync(manifest, "utf8"));
	if (typeof held !== "object" || held === null || !("version" in held) || typeof held.version !== "string") throw new Error(`${manifest} names no version`);
	return held.version;
}
const [command = "", ...args] = process.argv.slice(2);
if (!COMMANDS.includes(command)) stop(`runs ${COMMANDS.join(", ")} and nothing else\n\nusage: bun-tools <${COMMANDS.join("|")}> [arguments]`, WRONG_ARGUMENTS);
const manifest = manifestOf(packageHere());
const program = join(dirname(manifest), "bin", process.platform === "win32" ? "bun.exe" : "bun");
process.stderr.write(`bun ${command} ${versionIn(manifest)}\n`);
for (const signal of [
	"SIGTERM",
	"SIGHUP",
	"SIGINT"
]) process.on(signal, () => {
	tool.kill(signal);
});
const tool = spawn(program, [
	command,
	"--no-script",
	...args
], { stdio: "inherit" });
tool.on("error", (error) => stop(`${program}: ${error.message}`, CANNOT_RUN));
tool.on("exit", (code, signal) => {
	process.exitCode = code ?? 128 + (signal === null ? 0 : constants.signals[signal]);
});
