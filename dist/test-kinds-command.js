#!/usr/bin/env node
import { A as filesAt, F as reaching, G as plural, K as report, M as trackedFiles, N as chains, O as baseOf, U as isObject, V as DEPENDENCY_FIELDS, W as notice, a as linksOf, c as isSource, d as resolver, g as opened, i as judgeReading, j as renamesSince, k as fileAt, l as keepsImports, o as reachOver, r as isPackage, s as graphOf, t as BREAK_THE_CHAIN, u as packageName, z as problemOf } from "./import-rules-C40q09UF.js";
import { a as Unable, h as loadParser, i as slashed, n as matcher } from "./map-BvjYw1GJ.js";
import { n as messageOf } from "./errors-GgzA-H3D.js";
import { r as timesIn, t as longest } from "./reports-DkpLJ2GI.js";
import { must } from "./narrowing.js";
import { join } from "node:path";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
// test-kinds/alone.ts
/** Runs one test file by itself, to tell a slow file from one that waited for what ran beside it. */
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
		if (error !== void 0) return { unknown: error.message };
		if (status !== 0) return { unknown: `it ended with ${status ?? signal}` };
		const seconds = longest(timesIn(report, root)).get(file);
		return seconds === void 0 ? { unknown: "its report does not hold the file" } : { seconds };
	} catch (error) {
		if (error instanceof Unable) return { unknown: error.message };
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
	"browser",
	"check"
];
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const isTest = (path) => TEST.test(path);
const NAMES = {
	rule: /^[^.]+\.test\.ts$/,
	database: /^[^.]+\.db\.test\.ts$/,
	browser: /^[^.]+\.browser\.test\.tsx?$/,
	check: /^[^.]+\.check\.test\.ts$/
};
const eachKind = (of) => ({
	rule: of("rule"),
	database: of("database"),
	browser: of("browser"),
	check: of("check")
});
const isNamed = (kind, path) => NAMES[kind].test(path.slice(path.lastIndexOf("/") + 1));
function byKind(tests) {
	return {
		...eachKind((kind) => tests.filter((test) => isNamed(kind, test))),
		misnamed: tests.filter((test) => !KINDS.some((kind) => isNamed(kind, test))),
		all: tests
	};
}
// test-kinds/settings.ts
/** `test-kinds.json`: what a repository says of its own tests, and how it is read. */
const SETTINGS = "test-kinds.json";
/** What each kind is held to: a check, where the settings do not name it, to what a rule is, so that no test gets out of
a rule's reach by its name alone. */
const heldTo = (never) => eachKind((kind) => never[kind] ?? (kind === "check" ? never.rule : void 0) ?? []);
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
		"places",
		"old",
		"never",
		"slower"
	]);
	const never = fields(whole["never"] ?? {}, `\`never\` in ${where}`, KINDS);
	const slower = whole["slower"] ?? {};
	if (!isObject(slower)) throw new Unable(`\`slower\` in ${where} is no object`);
	return {
		walks: patterns(whole["walks"], `\`walks\` in ${where}`),
		places: patterns(whole["places"], `\`places\` in ${where}`),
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
	if (value === void 0) return void 0;
	if (!Array.isArray(value)) throw new Unable(`${where} is no list`);
	return value.map((each, at) => {
		const entry = `entry ${at + 1} of ${where}`;
		const given = fields(each, entry, [
			"file",
			"package",
			"but",
			"why",
			"except"
		]);
		const { file, package: name, why } = given;
		if (!isText(why)) throw new Unable(`${entry} has no \`why\``);
		const except = patterns(given["except"], `\`except\` of ${entry}`);
		const but = patterns(given["but"], `\`but\` of ${entry}`);
		if (isText(file) && name === void 0) {
			if (but.length > 0) throw new Unable(`${entry} holds \`but\`, which goes with a \`package\``);
			return {
				file: slashed(file),
				why,
				except,
				but
			};
		}
		if (isText(name) && file === void 0) {
			const strange = but.find((path) => path === name || !isPackage(name, path));
			if (strange !== void 0) throw new Unable(`\`but\` of ${entry} names \`${strange}\`, which is not under \`${name}\``);
			return {
				package: name,
				why,
				except,
				but
			};
		}
		throw new Unable(`${entry} names no \`file\` or \`package\`, or it names both`);
	});
}
function slowerOf(file, value, where) {
	const { seconds, why } = fields(value, where, ["seconds", "why"]);
	if (typeof seconds !== "number" || seconds <= 0 || !isText(why)) throw new Unable(`${where} does not hold \`{ "seconds": 8, "why": "…" }\``);
	return {
		file: slashed(file),
		seconds,
		why
	};
}
const isText = (value) => typeof value === "string" && value !== "";
// test-kinds/dead.ts
/** What in the settings names nothing, and so would switch its rule off in silence. */
function deadIn({ walks, places, old, never, slower }, { files, read }, { all, fresh }) {
	const sources = files.filter(isSource);
	const isNamedBefore = matcher([...walks, ...places]);
	const others = all.filter((test) => !isNamedBefore(test));
	let installed;
	const isMissing = (target) => "file" in target ? !sources.some(matcher([target.file])) : !(OF_THE_RUNTIME.test(packageName(target.package)) || (installed ??= packagesOf(files, read)).has(ownerOf(target.package)));
	return [
		...unmatched(walks, all).map((each) => `\`${each}\` in \`walks\` matches no test file`),
		...unmatched(old, others).map((each) => `\`${each}\` in \`old\` matches no test file outside \`walks\` and \`places\``),
		...KINDS.flatMap((kind) => (never[kind] ?? []).flatMap((entry) => [...isMissing(entry) ? ["file" in entry ? `no source file git tracks matches \`${entry.file}\` in \`never.${kind}\`` : `no package.json names \`${entry.package}\` in \`never.${kind}\``] : [], ...unmatched(entry.except, fresh[kind]).map((each) => `\`${each}\` in an \`except\` of \`never.${kind}\` matches no new test of that kind`)])),
		...slower.flatMap(({ file }) => fresh.all.includes(file) ? [] : [`\`${file}\` in \`slower\` is no new test file`])
	].map((why) => ({
		rule: "settings",
		file: SETTINGS,
		why,
		fix: "correct it or take it out"
	}));
}
const unmatched = (patterns, among) => patterns.filter((pattern) => !among.some(matcher([pattern])));
const OF_THE_RUNTIME = /^(?:node|bun)(?::|$)/;
/** The package a name or a path under it belongs to. */
const ownerOf = (name) => name.split("/", name.startsWith("@") ? 2 : 1).join("/");
/** Every package a package.json of the repository names, and every scope one of them is in. */
function packagesOf(files, read) {
	return new Set(files.filter((file) => /(?:^|\/)package\.json$/.test(file)).flatMap((file) => {
		let manifest;
		try {
			manifest = JSON.parse(read(file) ?? "");
		} catch (error) {
			throw new Unable(`${file} is not JSON, and \`never\` in ${SETTINGS} names a package it may hold: ${messageOf(error)}`, { cause: error });
		}
		return DEPENDENCY_FIELDS.flatMap((field) => {
			const named = isObject(manifest) ? manifest[field] : void 0;
			return isObject(named) ? Object.keys(named).flatMap((name) => name.startsWith("@") ? [name, name.slice(0, name.indexOf("/"))] : [name]) : [];
		});
	}));
}
// test-kinds/lists.ts
/** Which tests are new, and the two lists that keep a test from being one, the old places and the walks, which only shrink. */
/** What a test file is by the lists: a walk first, then new by where it stands, then old. Whatever none of them names is new. */
function standing({ walks, places, old }) {
	const isWalk = matcher(walks);
	const isPlace = matcher(places);
	const isOld = matcher(old);
	return (test) => {
		if (isWalk(test)) return "walks";
		return isPlace(test) || !isOld(test) ? "new" : "old";
	};
}
/** The new tests that stand outside the places for them, where a repository names those. */
function misplaced({ places }, fresh) {
	if (places.length === 0) return [];
	const isPlace = matcher(places);
	return fresh.filter((test) => !isPlace(test)).map((file) => ({
		rule: "place",
		file,
		why: `a new test stands in one of the \`places\` of ${SETTINGS}, and this is none of them`,
		fix: `move it to ${places.map((place) => `\`${place}\``).join(" or ")}`
	}));
}
/** Whatever a list took in since the base, over every test file. */
function grown(settings, tests, base) {
	const is = standing(settings);
	const was = standing(base.settings);
	/** What a test file was at the base, under its own path or the one it was renamed from. */
	const had = (test) => [test, base.renamedFrom.get(test)].flatMap((path) => path !== void 0 && base.tests.has(path) ? [was(path)] : []);
	return ["walks", "old"].flatMap((list) => {
		const kept = matcher(settings[list].filter((each) => base.settings[list].includes(each)));
		const news = tests.filter((test) => is(test) === list && !had(test).includes(list) && !(list === "walks" && had(test).length === 0 && was(test) === "walks"));
		return [...settings[list].flatMap((pattern) => base.settings[list].includes(pattern) ? [] : wider(list, pattern, news.filter(matcher([pattern])))), ...news.filter(kept).map((file) => ({
			rule: list,
			file,
			...ENTERED[list]
		}))];
	});
}
const wider = (list, pattern, brought) => brought.length === 0 ? [] : [{
	rule: list,
	file: SETTINGS,
	why: `\`${pattern}\` is new in \`${list}\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
	fix: INSTEAD[list]
}];
const INSTEAD = {
	old: "take it out, and make those tests the new way",
	walks: "take it out: a new walk goes where `walks` names walks already, and any other test is made the new way"
};
/** A file in a place the list has named all along. */
const ENTERED = {
	old: {
		why: "this test file is new, and it lies where the tests are still made the old way",
		fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`
	},
	walks: {
		why: "this file was a test and no walk where the branch started, and it lies where the walks are",
		fix: "put it back among the tests, made the new way"
	}
};
// test-kinds/loads.ts
/** What a new test file loads as it runs, held against what its kind may never load. */
const TSCONFIG = "tsconfig.json";
/** `@happy-dom` covers every package under that name. */
const PAGES = [
	"jsdom",
	"happy-dom",
	"@happy-dom"
].map((name) => ({ package: name }));
const PAGE = "this makes a page without a browser";
const PAGE_FIX = "test it in a real browser, in a file named <capability>.browser.test.tsx, or test the function behind the page";
function judgeLoads(parser, sources, fresh, never) {
	if (fresh.all.length === 0) return [];
	const loads = loadsOf(parser, sources, fresh.all);
	const reach = reachOver(loads);
	const held = heldTo(never);
	return [
		...reach(fresh.all, PAGES).map(reached("page", PAGE, PAGE_FIX)),
		...KINDS.flatMap((kind) => held[kind].flatMap(({ why, except, but, ...target }) => {
			const isExcepted = matcher(except);
			const tests = fresh[kind].filter((test) => !isExcepted(test));
			return reach(tests, [target]).filter(({ to }) => !but.some((path) => isPackage(path, to))).map(reached("reach", why, BREAK_THE_CHAIN));
		})),
		...simulated(fresh.all, sources.read),
		...lost(heldBack(fresh, held), linksOf(loads), judgeReading(loads))
	];
}
const reached = (rule, why, fix) => ({ start, to, line, chain }) => ({
	rule,
	file: start,
	line,
	to,
	why: `${why}; it is reached by ${chain}`,
	fix
});
const SCRIPT = /\.[cm]?jsx?$/;
/** Every file the tests load as they run, and what each of them loads; an import the compiler erases is none. */
function loadsOf(parser, { files, read }, tests) {
	const all = new Set(files);
	const resolve = resolver(parser, TSCONFIG, all, (path) => all.has(path) ? read(path) : void 0);
	const keeps = keepsImports(parser, TSCONFIG, read);
	const steps = { taken: 0 };
	const modules = /* @__PURE__ */ new Map();
	const unparsed = [];
	const found = new Set(tests);
	for (const file of found) {
		const facts = opened(parser, file, must(read(file)), steps)?.facts;
		if (facts === void 0) {
			unparsed.push(file);
			continue;
		}
		const isKept = keeps || SCRIPT.test(file);
		const written = facts.written.filter(({ runtime, typed }) => runtime || isKept && !typed).map((each) => ({
			...each,
			runtime: true
		}));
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
		places: /* @__PURE__ */ new Map(),
		modules,
		graph: graphOf(modules, resolve),
		unparsed
	};
}
/** Vitest takes the environment of a file from the first text of this form in it, wherever that stands. */
const ENVIRONMENT = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;
const simulated = (tests, read) => tests.flatMap((file) => {
	const environment = ENVIRONMENT.exec(must(read(file)))?.[1];
	return environment === "jsdom" || environment === "happy-dom" ? [{
		rule: "page",
		file,
		to: environment,
		why: `${PAGE}, by its environment comment`,
		fix: PAGE_FIX
	}] : [];
});
/** The tests that `never` keeps from anything: only out of their reach can what is not followed hide a refusal. */
const heldBack = (fresh, held) => KINDS.flatMap((kind) => {
	const exceptions = held[kind].map(({ except }) => matcher(except));
	return fresh[kind].filter((test) => exceptions.some((isExcepted) => !isExcepted(test)));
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
// test-kinds/times.ts
/** The most seconds one file of each kind may take. */
const LIMITS = {
	rule: 1,
	database: 5,
	browser: 10,
	check: 10
};
/** A file is refused from this many times its limit: under it, a busy machine alone can take a file over. */
const REFUSED_FROM = 1.2;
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
	const near = [];
	const spare = [];
	for (const file of files) {
		const first = times.get(file);
		if (first === void 0) {
			if (all) refused.push(unreported(file, kind));
			continue;
		}
		const limit = limits.get(file) ?? usual;
		const run = first > limit ? alone?.(file) : void 0;
		if (run !== void 0 && "unknown" in run) {
			unjudged.push(`${file} took ${first} seconds, and its run alone says nothing: ${run.unknown}`);
			continue;
		}
		const again = run?.seconds;
		const seconds = Math.min(first, again ?? first);
		if (seconds >= limit * REFUSED_FROM) refused.push(late(file, kind, limit, first, again));
		else if (seconds > limit) near.push(`${file} took ${seconds} seconds, and this ${kind} test has ${limit}`);
		else if (limits.has(file) && seconds <= usual) spare.push(`${file} took ${seconds} seconds, under the ${usual} of every ${kind} test: \`slower\` in ${SETTINGS} need not name it`);
	}
	return {
		refused,
		unjudged,
		near,
		spare
	};
}
const late = (file, kind, limit, first, again) => ({
	rule: "time",
	file,
	why: `it took ${first} seconds${again === void 0 ? "" : `, and ${again} alone`}, what it loads and sets up included, and this ${kind} test has ${limit}`,
	fix: `load less or split it, or give it a limit of its own in \`slower\` in ${SETTINGS}, with why`
});
const unreported = (file, kind) => ({
	rule: "time",
	file,
	why: `this ${kind} test is in none of the reports, so nothing says how long it takes`,
	fix: "run it in this lane, or name every report the lane wrote"
});
// test-kinds/check.ts
/** The check over a repository: its settings, its files and its base, handed to the rules. */
function testsIn(root) {
	const read = (path) => {
		const whole = join(root, path);
		return statSync(whole, { throwIfNoEntry: false })?.isFile() === true ? readFileSync(whole, "utf8") : void 0;
	};
	const text = read(SETTINGS);
	if (text === void 0) throw new Unable(`there is no ${SETTINGS} here: run this from the root of a repository that holds one`);
	const settings = settingsIn(text, SETTINGS);
	const files = trackedFiles(root).filter((file) => existsSync(join(root, file)));
	const all = files.filter(isTest);
	const is = standing(settings);
	return {
		settings,
		files,
		read,
		all,
		fresh: byKind(all.filter((test) => is(test) === "new")),
		old: all.filter((test) => is(test) === "old")
	};
}
async function checked(root, rev) {
	const tests = testsIn(root);
	const { settings, all, fresh, old } = tests;
	const parser = await loadParser();
	const base = baseAt(root, rev);
	return {
		refused: [
			...deadIn(settings, tests, tests),
			...base === void 0 ? [] : grown(settings, all, base),
			...misplaced(settings, fresh.all),
			...fresh.misnamed.map(misnamed),
			...judgeLoads(parser, tests, fresh, settings.never)
		],
		fresh: eachKind((kind) => fresh[kind].length),
		old: old.length
	};
}
/** Holds the new test files of one kind to their time, by the reports their run left. */
function timed(root, { kind, reports, all, command }) {
	const { settings, fresh } = testsIn(root);
	const files = fresh[kind];
	const times = longest(reports.flatMap((report) => timesIn(report, root)));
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
	const commit = baseOf(root, rev);
	const text = fileAt(root, commit, SETTINGS);
	if (text === void 0) return void 0;
	return {
		settings: settingsIn(text, `${SETTINGS} at ${commit}, the base,`),
		tests: new Set(filesAt(root, commit).filter(isTest)),
		renamedFrom: new Map([...renamesSince(root, commit)].map(([from, to]) => [to, from]))
	};
}
const misnamed = (file) => ({
	rule: "name",
	file,
	why: "a new test file is named for what it is, and this name is none of the four",
	fix: "name it <capability>.test.ts for a plain function, <capability>.db.test.ts for the database, <capability>.browser.test.ts or .tsx for a page, or <capability>.check.test.ts for one that starts another program or reads the whole repository, with no dot in <capability>"
});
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
const USAGE = "usage: test-kinds [--base <revision>], or test-kinds --times --kind rule|database|browser|check <report.xml>... [--all] [-- <command with {file} and {report}>]";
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
const conclude = (refused, over) => notice(`test-kinds ${refused.length === 0 ? "passes" : `refuses ${refused.length}`}, over ${over}`);
async function run() {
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
run().catch((error) => {
	report([{ message: `test-kinds: ${messageOf(error)}` }]);
	process.exitCode = 2;
});
