#!/usr/bin/env node
import { dirname, join } from "node:path";
import { lstatSync, readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { constants as constants$1 } from "node:os";
// bun-tools.ts
/**
* Runs `lint`, `fmt` or `check` of the Bun this package pins, whichever
* runtime the repo itself is on. The program comes from the `@oven/bun-*`
* packages in this package's `optionalDependencies`, one per platform, and
* never from the package named `bun`: that one puts a `bun` in
* `node_modules/.bin`, which every package script would then run in place of
* the repo's own.
*/
/**
* What each command runs with ahead of the caller's own arguments, which win.
*
* `--no-script`, or a repo whose own script is named `lint` would run that
* script again instead of the linter. `--flavor=oxfmt`, because Bun otherwise
* takes Prettier's 80 columns in a repo with no formatter config, and oxfmt's
* 100 only while `package.json` lists `oxfmt` (probed, bun 1.5.0). A config
* file's own values win over it.
*/
const COMMANDS = /* @__PURE__ */ new Map([
	["lint", ["--no-script"]],
	["fmt", ["--no-script", "--flavor=oxfmt"]],
	["check", ["--no-script"]]
]);
/** The signals that end a process and that a process can take: all but SIGKILL, and those a crash raises. */
const PASSED_ON = [
	"SIGTERM",
	"SIGINT",
	"SIGHUP",
	"SIGQUIT",
	"SIGALRM",
	"SIGUSR1",
	"SIGUSR2"
];
const WRONG_ARGUMENTS = 2;
const SHARED_PACKAGE = 125;
const CANNOT_RUN = 126;
const NOT_INSTALLED = 127;
/** Says `message` as this command's own and ends with `status`. */
function stop(message, status) {
	process.stderr.write(`bun-tools: ${message}\n`);
	process.exit(status);
}
function isObject(held) {
	return typeof held === "object" && held !== null;
}
/**
* Whether the runtime this file runs in was built for glibc, which its report
* names the version of. A file such as glibc's loader answers wrongly: Alpine's
* `gcompat` puts one there.
*/
function onGlibc() {
	const report = process.report.getReport();
	return isObject(report) && "header" in report && isObject(report.header) && "glibcVersionRuntime" in report.header && typeof report.header.glibcVersionRuntime === "string";
}
/** The npm package that holds Bun's program for this machine. */
function packageHere() {
	const system = process.platform === "win32" ? "windows" : process.platform;
	return `@oven/bun-${system}-${process.arch === "arm64" ? "aarch64" : process.arch}${system === "linux" && !onGlibc() ? "-musl" : ""}`;
}
/** The manifest of the package `name`, as installed for this file, or the end of the run where it is not installed. */
function manifestOf(name) {
	try {
		return createRequire(import.meta.url).resolve(`${name}/package.json`);
	} catch {
		return stop(`${name}, which holds Bun for this machine, is not installed. ${cureFor(name)}`, NOT_INSTALLED);
	}
}
/** What brings `name`, by whether this package's own manifest lists it. */
function cureFor(name) {
	const own = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	const pins = isObject(own) && "optionalDependencies" in own && isObject(own.optionalDependencies) ? own.optionalDependencies : {};
	if (name in pins) return "If the install left the optional dependencies out, install again with them. If it ran while that package was younger than bunfig.toml's minimumReleaseAge, run `bun update @gokayo43/dev-config` once it is older, since a plain `bun install` keeps it out.";
	const version = Object.values(pins)[0];
	return `Add it to the repository's own devDependencies at ${String(version)}, the version @gokayo43/dev-config is on.`;
}
function versionIn(manifest) {
	const held = JSON.parse(readFileSync(manifest, "utf8"));
	if (!isObject(held) || !("version" in held) || typeof held.version !== "string") throw new Error(`${manifest} names no version`);
	return held.version;
}
/** What keeps `fmt` from writing. */
const READS = /* @__PURE__ */ new Set([
	"-c",
	"--check",
	"-l",
	"--list-different"
]);
/** Whether the command was asked to change files, which `fmt` does unless told otherwise. */
function writes(command, args) {
	if (command === "lint") return args.some((arg) => arg.startsWith("--fix"));
	return command === "fmt" && !args.some((arg) => READS.has(arg) || arg.startsWith("--stdin-filepath"));
}
/**
* The manifests below the working directory that git does not ignore, which are
* those the tools go into, and that have a second name on the disk. An installer
* hard-links a package to its store and so to every other install of it, and a
* tool that writes one writes them all. The tools skip a folder of packages by
* the name `node_modules` alone. Outside a repository none is known.
*/
function sharedManifests() {
	const asked = spawnSync("git", [
		"ls-files",
		"-z",
		"--cached",
		"--others",
		"--exclude-standard",
		"--",
		":(glob)**/package.json"
	], {
		encoding: "utf8",
		maxBuffer: 1e400
	});
	if (asked.status !== 0) return [];
	return asked.stdout.split("\0").filter((path) => {
		const held = path === "" ? void 0 : lstatSync(path, { throwIfNoEntry: false });
		return held?.isFile() === true && held.nlink > 1;
	});
}
const [command = "", ...args] = process.argv.slice(2);
const flags = COMMANDS.get(command);
if (flags === void 0) {
	const names = [...COMMANDS.keys()];
	stop(`runs ${names.join(", ")} and nothing else\n\nusage: bun-tools <${names.join("|")}> [arguments]`, WRONG_ARGUMENTS);
}
if (writes(command, args)) {
	const shared = sharedManifests();
	if (shared.length > 0) stop(`nothing was written: ${String(shared.length)} installed package(s) here share their files with other installs, which a write would change too, the first at ${String(shared[0])}. Move that folder out of the repository, or have git ignore it.`, SHARED_PACKAGE);
}
const manifest = manifestOf(packageHere());
const program = join(dirname(manifest), "bin", process.platform === "win32" ? "bun.exe" : "bun");
process.stderr.write(`bun ${command} ${versionIn(manifest)}\n`);
for (const signal of PASSED_ON) process.on(signal, () => {
	tool.kill(signal);
});
const tool = spawn(program, [
	command,
	...flags,
	...args
], { stdio: "inherit" });
tool.on("error", (error) => stop(`${program}: ${error.message}`, CANNOT_RUN));
tool.on("exit", (code, signal) => {
	process.exitCode = code ?? 128 + (signal === null ? 0 : constants$1.signals[signal]);
});
