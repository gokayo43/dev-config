#!/usr/bin/env node
import { a as grouped, c as plural, i as asText, l as report, n as examined, o as isObject, r as Unable, s as notice, t as EXCEPTIONS } from "./examine-1PtBXTSN.js";
import { n as messageOf } from "./errors-GgzA-H3D.js";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
// architecture/load.ts
/** The map as a repository keeps it: the file it lies in, and what that file exports. */
/** The map's file, at the repository's root. */
const MAP = "architecture.ts";
const isMap = (value) => isObject(value) && isObject(value["subjects"]);
/** The map of the repository at `root`; none where it keeps no such file. Runs that file, and throws `Unable` where no map comes out of it. */
async function mapOf(root) {
	const path = join(root, MAP);
	if (!existsSync(path)) return void 0;
	let loaded;
	try {
		loaded = await import(pathToFileURL(path).href);
	} catch (error) {
		throw new Unable(`${MAP}, the name the architecture map goes by, could not be loaded: ${messageOf(error)}`, { cause: error });
	}
	const map = isObject(loaded) ? loaded["default"] : void 0;
	if (!isMap(map)) throw new Unable(`${MAP} exports no map, and the name is the map's: write it as \`export default defineArchitecture({ … })\`, or rename the file where it is something else`);
	return map;
}
// architecture-command.ts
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
function asked(args) {
	try {
		const { values } = parseArgs({
			args,
			strict: true,
			allowPositionals: false,
			options: {
				base: { type: "string" },
				shrink: { type: "boolean" },
				record: { type: "boolean" }
			}
		});
		if (values.shrink === true && values.record === true) throw new Error("--shrink takes lines out and --record adds them: ask for one");
		const write = values.shrink === true ? "shrink" : values.record === true ? "record" : void 0;
		return {
			base: values.base,
			write
		};
	} catch (error) {
		throw new Unable(`${messageOf(error)}; usage: architecture [--base <revision>] [--shrink | --record]`, { cause: error });
	}
}
const sentence = ({ rule, from, to, why, fix }) => `${rule}: ${from} -> ${to}. ${capital(why)}. ${capital(fix)}.`;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
function print({ refused, errors, problems, accepted, handedOut }) {
	for (const [subject, tables] of grouped(handedOut, (each) => each.subject, ({ table, readers }) => `${table} (${readers})`)) notice(`${subject} hands out these tables, each with how many others read it: ${tables.join(", ")}`);
	report([
		...errors.map(({ file, message }) => ({
			file: file ?? "architecture.ts",
			message: `map: ${file === void 0 ? "" : `${file}: `}${capital(message)}.`
		})),
		...refused.map((finding) => ({
			file: finding.from,
			...finding.line === void 0 ? {} : { line: finding.line },
			message: sentence(finding)
		})),
		...problems.map((message) => ({
			file: EXCEPTIONS,
			message: `exceptions: ${capital(message)}.`
		}))
	]);
	const wrong = errors.length + refused.length + problems.length;
	notice(`the architecture check ${wrong === 0 ? "passes" : `refuses ${wrong}`}, with ${plural(accepted, "exception")} on the list`);
}
async function run() {
	const { base, write } = asked(process.argv.slice(2));
	const root = process.cwd();
	const map = await mapOf(root);
	if (map === void 0) throw new Unable(`there is no ${MAP} here: run this from the root of a repository whose map it holds, as \`export default defineArchitecture({ … })\``);
	const found = await examined({
		root,
		map,
		...base === void 0 ? {} : { base }
	});
	if (write === void 0) {
		print(found.verdict);
		return;
	}
	if (found.verdict.errors.length > 0) {
		print(found.verdict);
		notice(`${EXCEPTIONS} was not written, since a map that is wrong is no measure of it`);
		return;
	}
	const list = write === "shrink" ? found.shrunk : found.recorded;
	if (list === void 0) throw new Unable(`--record writes a first list, and the base has one already: correct what is refused, or, where the map was drawn finer, say so first with a sentence in \`redrawn\` in ${EXCEPTIONS}`);
	writeFileSync(join(root, EXCEPTIONS), asText(list));
	print(found.under(list));
}
run().catch((error) => {
	report([{ message: `architecture: ${messageOf(error)}` }]);
	process.exitCode = 2;
});
