#!/usr/bin/env node
import { A as chains, B as report, D as filesAt, E as fileAt, L as isObject, M as reaching, O as renamesSince, R as notice, T as baseOf, a as graphOf, c as resolver, i as linksOf, k as trackedFiles, n as judgeReading, o as isSource, p as opened, r as judgeUnreachable, s as packageName, z as plural } from "./import-rules-15HNay6K.js";
import { a as Unable, h as loadParser, i as slashed, n as matcher } from "./map-EN7KPYoc.js";
import { r as timesIn, t as longest } from "./reports-C6UMPQeV.js";
import { join, posix } from "node:path";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
// test-kinds/alone.ts
/** Runs one test file by itself, to tell a slow file from one that waited for what ran beside it. */
/** The seconds `file` took by itself, or why nothing can be said of it. */
function alone(root, command, file) {
	const folder = mkdtempSync(join(tmpdir(), "test-kinds-"));
	try {
		const report = join(folder, "report.xml");
		const [program = "", ...args] = command.map((word) => word.replaceAll("{file}", () => file).replaceAll("{report}", () => report));
		const { status, signal, error } = spawnSync(program, args, {
			cwd: root,
			stdio: [
				"ignore",
				2,
				2
			]
		});
		if (error !== void 0) return error.message;
		if (status !== 0) return `it ended with ${status ?? signal}`;
		return timesIn(report, root).get(file) ?? "its report does not hold the file";
	} catch (error) {
		if (error instanceof Unable) return error.message;
		throw error;
	} finally {
		rmSync(folder, {
			recursive: true,
			force: true
		});
	}
}
// test-kinds/names.ts
/** Which file is a test, and what its name says of it. */
const KINDS = [
	"rule",
	"database",
	"browser"
];
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const isTest = (path) => TEST.test(path);
const NAMES = {
	rule: /^[^.]+\.test\.ts$/,
	database: /^[^.]+\.db\.test\.ts$/,
	browser: /^[^.]+\.browser\.test\.tsx?$/
};
/** The kind a test file's name says it is; none where it has none of the three names. */
function kindOf(path) {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return KINDS.find((kind) => NAMES[kind].test(name));
}
const eachKind = (of) => ({
	rule: of("rule"),
	database: of("database"),
	browser: of("browser")
});
// test-kinds/loads.ts
/** What a new test file loads as it runs, held against what its kind may never load. */
const TSCONFIG = "tsconfig.json";
const PAGE = "this makes a page without a browser";
const PAGE_FIX = "test it in a real browser, in a file named <capability>.browser.test.tsx, or test the function behind the page";
function judgeLoads(parser, sources, tests, never) {
	if (tests.length === 0) return [];
	const loads = loadsOf(parser, sources, tests, mapOf(tests, never));
	return [
		...judgeUnreachable(loads).map(reached),
		...simulated(tests, sources.read),
		...lost(tests, linksOf(loads), judgeReading(loads))
	];
}
/** Every file the tests load as they run, and what each of them loads; an import of types alone is erased. */
function loadsOf(parser, { files, read }, tests, map) {
	const all = new Set(files);
	const resolve = resolver(parser, TSCONFIG, all, (path) => all.has(path) ? read(path) : void 0);
	const steps = { taken: 0 };
	const modules = /* @__PURE__ */ new Map();
	const unparsed = [];
	const found = new Set(tests);
	for (const file of found) {
		const facts = opened(parser, file, read(file), steps)?.facts;
		if (facts === void 0) {
			unparsed.push(file);
			continue;
		}
		const written = facts.written.filter(({ runtime }) => runtime);
		modules.set(file, {
			...facts,
			written
		});
		for (const { specifier } of written) {
			const to = resolve(file, specifier);
			if ("file" in to) found.add(to.file);
		}
	}
	return {
		map,
		places: /* @__PURE__ */ new Map(),
		modules,
		graph: graphOf(modules, resolve),
		unparsed
	};
}
function mapOf(tests, never) {
	return {
		subjects: {},
		unreachable: [{
			from: { files: tests },
			to: [
				"jsdom",
				"happy-dom",
				"@happy-dom"
			].map((name) => ({ package: name })),
			why: PAGE
		}, ...Object.entries(never).flatMap(([kind, entries]) => entries.map(({ why, except, ...to }) => {
			const isExcepted = matcher(except);
			return {
				from: { files: tests.filter((test) => kindOf(test) === kind && !isExcepted(test)) },
				to: [to],
				why
			};
		}))]
	};
}
function reached({ from, to, line, why, fix }) {
	const isPage = why.startsWith(PAGE);
	return {
		rule: isPage ? "page" : "reach",
		file: from,
		...line === void 0 ? {} : { line },
		to,
		why,
		fix: isPage ? PAGE_FIX : fix
	};
}
/** Vitest takes the environment of a file from the first text of this form in it, wherever that stands. */
const ENVIRONMENT = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;
const simulated = (tests, read) => tests.flatMap((file) => {
	const environment = ENVIRONMENT.exec(read(file))?.[1];
	return environment === "jsdom" || environment === "happy-dom" ? [{
		rule: "page",
		file,
		to: environment,
		why: `${PAGE}, by its environment comment`,
		fix: PAGE_FIX
	}] : [];
});
/** Each place the trail of a test ends because what stands there cannot be followed. */
function lost(tests, links, unread) {
	const ends = new Set(unread.map(({ from }) => from));
	const within = reaching(links, ends);
	return tests.flatMap((file) => [...ends.has(file) ? [[file]] : [], ...chains(links, file, ends, within)].flatMap((chain) => unread.filter(({ from }) => from === chain.at(-1)).map(({ from, line, to, why, fix }) => ({
		rule: "reach",
		file,
		...from === file && line !== void 0 ? { line } : {},
		to,
		why: `${why}; it stands in line ${line} of ${chain.join(" -> ")}`,
		fix
	}))));
}
// test-kinds/settings.ts
/** `test-kinds.json`: what a repository says of its own tests, and how it is read. */
const SETTINGS = "test-kinds.json";
/** The settings a text holds. A key it does not know is refused, since a misspelt one would switch its rule off. */
function settingsIn(text, where) {
	let value;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Unable(`${where} is not JSON: ${String(error)}`, { cause: error });
	}
	const whole = fields(value, where, [
		"walks",
		"old",
		"never",
		"slower"
	]);
	const never = fields(whole["never"] ?? {}, `\`never\` in ${where}`, [
		"rule",
		"database",
		"browser"
	]);
	const slower = whole["slower"] ?? {};
	if (!isObject(slower)) throw new Unable(`\`slower\` in ${where} is no object`);
	return {
		walks: patterns(whole["walks"], `\`walks\` in ${where}`),
		old: patterns(whole["old"], `\`old\` in ${where}`),
		never: eachKind((kind) => neverOf(never[kind], `\`never.${kind}\` in ${where}`)),
		slower: Object.entries(slower).map(([file, limit]) => slowerOf(file, limit, `\`slower\` for ${file} in ${where}`))
	};
}
function fields(value, where, known) {
	if (!isObject(value)) throw new Unable(`${where} is no object`);
	const strange = Object.keys(value).find((key) => !known.includes(key));
	if (strange !== void 0) throw new Unable(`${where} holds \`${strange}\`, and all it may hold is ${known.join(", ")}`);
	return value;
}
function patterns(value, where) {
	if (value === void 0) return [];
	if (!Array.isArray(value) || !value.every((each) => typeof each === "string" && each !== "")) throw new Unable(`${where} is no list of paths`);
	return value.map(slashed);
}
function neverOf(value, where) {
	if (value === void 0) return [];
	if (!Array.isArray(value)) throw new Unable(`${where} is no list`);
	return value.map((each, at) => {
		const entry = `entry ${at + 1} of ${where}`;
		const given = fields(each, entry, [
			"file",
			"package",
			"why",
			"except"
		]);
		const { file, package: name, why } = given;
		if (!isText(why)) throw new Unable(`${entry} has no \`why\``);
		const except = patterns(given["except"], `\`except\` of ${entry}`);
		if (isText(file) && name === void 0) return {
			file: slashed(file),
			why,
			except
		};
		if (isText(name) && file === void 0) return {
			package: name,
			why,
			except
		};
		throw new Unable(`${entry} names no \`file\` or \`package\`, or it names both`);
	});
}
function slowerOf(file, value, where) {
	const { seconds, why = "" } = fields(value, where, ["seconds", "why"]);
	if (typeof seconds !== "number" || seconds <= 0 || typeof why !== "string") throw new Unable(`${where} does not hold \`{ "seconds": 8, "why": "…" }\``);
	return {
		file: slashed(file),
		seconds,
		why
	};
}
const isText = (value) => typeof value === "string" && value !== "";
// test-kinds/lists.ts
/** The two lists that keep a test out of the check, the places still old and the walks, which only shrink. */
/** Whatever is wrong with the lists, over every test file, a walk included. Without a `base` they are first lists, and free. */
function judgeLists({ old, walks }, tests, base) {
	const isWalk = matcher(walks);
	const kinds = tests.filter((test) => !isWalk(test));
	const dead = [...deadIn("walks", walks, tests), ...deadIn("old", old, kinds)];
	if (base === void 0) return dead;
	const wasWalk = matcher(base.settings.walks);
	const wasOld = matcher(base.settings.old);
	/** The paths a test file had at the base: its own, and the one it was renamed from. */
	const had = (test) => [test, base.renamedFrom.get(test)].flatMap((path) => path !== void 0 && base.tests.has(path) ? [path] : []);
	const newWalks = tests.filter((test) => !wasWalk(test) && !had(test).some(wasWalk));
	const newOld = kinds.filter((test) => !had(test).some(wasOld));
	const isKept = matcher(old.filter((pattern) => base.settings.old.includes(pattern)));
	return [
		...dead,
		...grownBy("walks", walks, base.settings.walks, newWalks),
		...grownBy("old", old, base.settings.old, newOld),
		...newOld.filter(isKept).map((file) => ({
			rule: "old",
			file,
			why: "this test file is new, and it lies where the tests are still made the old way",
			fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`
		}))
	];
}
const deadIn = (list, patterns, tests) => patterns.filter((pattern) => !tests.some(matcher([pattern]))).map((pattern) => ({
	rule: list,
	file: SETTINGS,
	why: `\`${pattern}\` in \`${list}\` matches no test file git tracks`,
	fix: "take it out"
}));
/** Each pattern the base's list did not have that names one of `news`, the tests that list did not name. */
const grownBy = (list, patterns, before, news) => patterns.flatMap((pattern) => {
	const brought = before.includes(pattern) ? [] : news.filter(matcher([pattern]));
	if (brought.length === 0) return [];
	return [{
		rule: list,
		file: SETTINGS,
		why: `\`${pattern}\` is new in \`${list}\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
		fix: "take it out, and make those tests the new way"
	}];
});
// test-kinds/times.ts
/** The most seconds one file of each kind may take. */
const LIMITS = {
	rule: 1,
	database: 5,
	browser: 10
};
/**
* A file over its limit runs once more, by `alone`, which says how long that
* took or why it cannot say. The shorter time counts, since the first run may
* have waited for what ran beside it. Without `alone` the first one stands.
*/
function judgeTimes({ kind, files, times, all }, slower, alone) {
	const usual = LIMITS[kind];
	const limits = new Map(slower.map(({ file, seconds }) => [file, seconds]));
	const refused = [];
	const unjudged = [];
	const spare = [];
	for (const file of files) {
		const first = times.get(file);
		if (first === void 0) {
			if (all) refused.push(absent$1(file, kind));
			continue;
		}
		const limit = limits.get(file) ?? usual;
		const again = first > limit ? alone?.(file) : void 0;
		if (typeof again === "string") {
			unjudged.push(`${file} took ${first} seconds, and its run alone says nothing: ${again}`);
			continue;
		}
		const seconds = Math.min(first, again ?? first);
		if (seconds > limit) refused.push(late(file, kind, limit, first, again));
		else if (limits.has(file) && seconds <= usual) spare.push(`${file} took ${seconds} seconds, under the ${usual} of every ${kind} test: \`slower\` in ${SETTINGS} need not name it`);
	}
	return {
		refused,
		unjudged,
		spare
	};
}
const late = (file, kind, limit, first, again) => ({
	rule: "time",
	file,
	why: `it took ${first} seconds${again === void 0 ? "" : `, and ${again} alone`}, what it loads and sets up included, and this ${kind} test has ${limit}`,
	fix: `load less or split it, or give it a limit of its own in \`slower\` in ${SETTINGS}, with why`
});
const absent$1 = (file, kind) => ({
	rule: "time",
	file,
	why: `this ${kind} test is in none of the reports, so nothing says how long it takes`,
	fix: "run it in this lane, or name every report the lane wrote"
});
// test-kinds/check.ts
/** The check over a repository: its settings and which of its test files are new, handed to the rules. */
const readAt = (root) => (file) => readFileSync(join(root, file), "utf8");
function testsIn(root) {
	if (!existsSync(join(root, "test-kinds.json"))) throw new Unable(`there is no ${SETTINGS} here: run this from the root of a repository that holds one`);
	const settings = settingsIn(readAt(root)(SETTINGS), SETTINGS);
	const files = trackedFiles(root).filter((file) => existsSync(join(root, file)));
	const all = files.filter(isTest);
	const isWalk = matcher(settings.walks);
	const isOld = matcher(settings.old);
	const tests = all.filter((test) => !isWalk(test));
	return {
		settings,
		files,
		all,
		fresh: tests.filter((test) => !isOld(test)),
		old: tests.filter(isOld)
	};
}
async function checked(root, base) {
	const { settings, files, all, fresh, old } = testsIn(root);
	const read = readAt(root);
	const parser = await loadParser("test-kinds");
	return {
		refused: [
			...misfits(settings, files, fresh, read),
			...judgeLists(settings, all, baseAt(root, base)),
			...fresh.filter((test) => kindOf(test) === void 0).map(misnamed),
			...judgeLoads(parser, {
				files,
				read
			}, fresh, settings.never)
		],
		fresh: eachKind((kind) => fresh.filter((test) => kindOf(test) === kind).length),
		old: old.length
	};
}
/** Holds the new test files of one kind to their time, by the reports their run left. */
function timed(root, { kind, reports, all, command }) {
	const { settings, fresh } = testsIn(root);
	const files = fresh.filter((test) => kindOf(test) === kind);
	const times = longest(reports.map((report) => timesIn(report, root)));
	return {
		...judgeTimes({
			kind,
			files,
			times,
			all
		}, settings.slower, command.length === 0 ? void 0 : (file) => alone(root, command, file)),
		held: files.filter((file) => times.has(file)).length,
		fresh: files.length
	};
}
function baseAt(root, rev) {
	const commit = baseOf(root, rev, "old tests");
	const text = fileAt(root, commit, SETTINGS);
	if (text === void 0) return void 0;
	return {
		settings: settingsIn(text, `${SETTINGS} at ${commit}`),
		tests: new Set(filesAt(root, commit).filter(isTest)),
		renamedFrom: new Map([...renamesSince(root, commit)].map(([from, to]) => [to, from]))
	};
}
const misnamed = (file) => ({
	rule: "name",
	file,
	why: "a new test file is named for what it is, and this name is none of the three",
	fix: "name it <capability>.test.ts for a plain function, <capability>.db.test.ts for the database, or <capability>.browser.test.ts or .tsx for a page, with no dot in <capability>"
});
/** What is wrong with the settings: a pattern or a package that names nothing would switch its rule off in silence. */
const misfit = (why, rule = "settings") => ({
	rule,
	file: SETTINGS,
	why,
	fix: "correct it or take it out"
});
const dead = (patterns, among) => patterns.filter((pattern) => !among.some(matcher([pattern])));
function misfits({ never, slower }, files, fresh, read) {
	const sources = files.filter(isSource);
	const installed = packagesOf(files, read);
	return [...Object.entries(never).flatMap(([kind, entries]) => {
		const held = fresh.filter((test) => kindOf(test) === kind);
		return entries.flatMap((entry) => [...absent(entry, sources, installed).map((each) => misfit(`${each} in \`never.${kind}\``)), ...dead(entry.except, held).map((each) => misfit(`\`${each}\` in an \`except\` of \`never.${kind}\` matches no new test of that kind`))]);
	}), ...slower.flatMap(({ file, why }) => [...fresh.includes(file) ? [] : [misfit(`\`${file}\` in \`slower\` is no new test file`, "slower")], ...why === "" ? [misfit(`\`${file}\` in \`slower\` has no \`why\``, "slower")] : []])];
}
function absent(target, sources, installed) {
	if ("file" in target) return dead([target.file], sources).map((each) => `no source file git tracks matches \`${each}\``);
	return isKnown(target.package, installed) ? [] : [`no package.json names \`${target.package}\``];
}
const FIELDS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies"
];
/** Every package a package.json of the repository names. */
function packagesOf(files, read) {
	return new Set(files.filter((file) => posix.basename(file) === "package.json").flatMap((file) => {
		const manifest = JSON.parse(read(file));
		return FIELDS.flatMap((field) => {
			const named = isObject(manifest) ? manifest[field] : void 0;
			return isObject(named) ? Object.keys(named) : [];
		});
	}));
}
/** Whether a package a rule names is there to be loaded: one that is installed, or one of the runtime's own. */
const isKnown = (name, installed) => /^(?:node|bun)(?::|$)/.test(packageName(name)) || installed.has(name.split("/", name.startsWith("@") ? 2 : 1).join("/"));
// test-kinds-command.ts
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
const messageOf = (error) => error instanceof Error ? error.message : String(error);
const USAGE = "usage: test-kinds [--base <revision>], or test-kinds --times --kind rule|database|browser <report.xml>... [--all] [-- <command with {file} and {report}>]";
function wordsOf(args) {
	try {
		return parseArgs({
			args,
			strict: true,
			allowPositionals: true,
			options: {
				base: { type: "string" },
				times: {
					type: "boolean",
					default: false
				},
				kind: { type: "string" },
				all: {
					type: "boolean",
					default: false
				}
			}
		});
	} catch (error) {
		throw new Unable(`${messageOf(error)}; ${USAGE}`, { cause: error });
	}
}
/** What the words ask for: the times of one kind, or without `--times` the check against a base. */
function asked(argv) {
	const end = argv.indexOf("--");
	const command = end === -1 ? [] : argv.slice(end + 1);
	const { values, positionals: reports } = wordsOf(end === -1 ? [...argv] : argv.slice(0, end));
	const { base, times, all } = values;
	if (!times) {
		if (values.kind !== void 0 || all || reports.length > 0 || end !== -1) throw new Unable(`a kind, a report, --all and a command go with --times; ${USAGE}`);
		return { base };
	}
	const kind = KINDS.find((each) => each === values.kind);
	if (kind === void 0 || reports.length === 0 || base !== void 0) throw new Unable(`--times takes a kind and at least one report, and no base; ${USAGE}`);
	if (end !== -1 && !["{file}", "{report}"].every((hole) => command.join(" ").includes(hole))) throw new Unable(`the command after -- lacks {file} or {report}; ${USAGE}`);
	return {
		kind,
		reports,
		all,
		command
	};
}
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const sentence = ({ rule, file, to, why, fix }) => `${rule}: ${file}${to === void 0 ? "" : ` -> ${to}`}. ${capital(why)}. ${capital(fix)}.`;
function print(refused) {
	report(refused.map((finding) => ({
		file: finding.file,
		...finding.line === void 0 ? {} : { line: finding.line },
		message: sentence(finding)
	})));
}
const conclude = (refused, over) => notice(`test-kinds ${refused.length === 0 ? "passes" : `refuses ${refused.length}`}, over ${over}`);
async function run() {
	const words = asked(process.argv.slice(2));
	if ("kind" in words) {
		const { refused, unjudged, spare, held, fresh } = timed(process.cwd(), words);
		print(refused);
		for (const each of spare) notice(`test-kinds: ${each}`);
		if (unjudged.length > 0) throw new Unable(unjudged.join("; "));
		conclude(refused, `the times of ${held} of ${plural(fresh, `new ${words.kind} test`)}`);
		return;
	}
	const { refused, fresh, old } = await checked(process.cwd(), words.base);
	print(refused);
	const kinds = Object.entries(fresh).map(([kind, many]) => `${many} ${kind}`);
	conclude(refused, `${kinds.join(", ")} and ${plural(old, "old test file")}`);
}
run().catch((error) => {
	report([{ message: `test-kinds: ${messageOf(error)}` }]);
	process.exitCode = 2;
});
