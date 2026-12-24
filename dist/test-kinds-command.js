#!/usr/bin/env node
import { C as plural, S as notice, _ as reaching, a as packageName, c as baseOf, d as renamesSince, f as trackedFiles, h as chains, i as isSource, l as fileAt, m as loadParser, n as matcher, o as resolver, p as Unable, r as slashed, s as opened, t as inspect$1, u as filesAt, w as report, x as isObject } from "./inspect-CSAJdZlZ.js";
import { join, posix } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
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
function judgeLoads(parser, { files, read }, tests, never) {
	if (tests.length === 0) return [];
	const loaded = loadedBy(parser, {
		files,
		read
	}, tests);
	const { findings } = inspect$1(parser, mapOf(tests, never), {
		files,
		read: (path) => loaded.links.has(path) || !isSource(path) ? read(path) : ""
	});
	const isErased = ({ from, to }) => loaded.erased.get(from)?.has(to) === true;
	return [
		...findings.filter(({ rule }) => rule === "unreachable").map(reached),
		...simulated(tests, read),
		...lost(tests, loaded.links, findings.filter((each) => each.rule === "unread" && !isErased(each)))
	];
}
function loadedBy(parser, { files, read }, tests) {
	const all = new Set(files);
	const resolve = resolver(parser, TSCONFIG, all, (path) => all.has(path) ? read(path) : void 0);
	const steps = { taken: 0 };
	const links = /* @__PURE__ */ new Map();
	const erased = /* @__PURE__ */ new Map();
	const found = new Set(tests);
	for (const file of found) {
		const written = opened(parser, file, read(file), steps)?.facts.written ?? [];
		const run = new Set(written.filter(({ runtime }) => runtime).map(({ specifier }) => specifier));
		const next = [...run].flatMap((specifier) => {
			const to = resolve(file, specifier);
			return "file" in to ? [to.file] : [];
		});
		for (const each of next) found.add(each);
		links.set(file, next);
		erased.set(file, new Set(written.map(({ specifier }) => specifier).filter((each) => !run.has(each))));
	}
	return {
		links,
		erased
	};
}
function mapOf(tests, never) {
	const unreachable = tests.length === 0 ? [] : [{
		from: { files: tests },
		to: [
			"jsdom",
			"happy-dom",
			"@happy-dom"
		].map((name) => ({ package: name })),
		why: PAGE
	}, ...Object.entries(never).flatMap(([kind, entries]) => entries.flatMap(({ why, except, ...to }) => {
		const isExcepted = matcher(except);
		const held = tests.filter((test) => kindOf(test) === kind && !isExcepted(test));
		return held.length === 0 ? [] : [{
			from: { files: held },
			to: [to],
			why
		}];
	}))];
	return {
		base: ["**"],
		subjects: {},
		tsconfig: TSCONFIG,
		unreachable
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
// test-kinds/old.ts
/** The list of places whose tests are still made the old way, which only shrinks. */
/** Whatever is wrong with the list. Without a `base` that has one, the list is a first one, and free. */
function judgeOld(old, tests, base) {
	const refused = old.filter((pattern) => !tests.some(matcher([pattern]))).map((pattern) => ({
		rule: "old",
		file: SETTINGS,
		why: `\`${pattern}\` in \`old\` matches no test file git tracks`,
		fix: "take it out"
	}));
	if (base === void 0) return refused;
	const wasListed = matcher(base.old);
	const isGrown = (test) => ![test, base.renamedFrom.get(test)].some((path) => path !== void 0 && base.tests.has(path) && wasListed(path));
	const isKept = matcher(old.filter((pattern) => base.old.includes(pattern)));
	const grown = tests.filter(isGrown);
	return [
		...refused,
		...old.flatMap((pattern) => {
			const brought = base.old.includes(pattern) ? [] : grown.filter(matcher([pattern]));
			if (brought.length === 0) return [];
			return [{
				rule: "old",
				file: SETTINGS,
				why: `\`${pattern}\` is new in \`old\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
				fix: "take it out, and make those tests the new way"
			}];
		}),
		...grown.filter(isKept).map((file) => ({
			rule: "old",
			file,
			why: "this test file is new, and it lies where the tests are still made the old way",
			fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`
		}))
	];
}
// test-kinds/check.ts
/** The static half of the check: the settings, the list of old places, and what each new test file is named and loads. */
async function checked(root, base) {
	const path = join(root, SETTINGS);
	if (!existsSync(path)) throw new Unable(`there is no ${SETTINGS} here: run this from the root of a repository that holds one`);
	const read = (file) => readFileSync(join(root, file), "utf8");
	const settings = settingsIn(read(SETTINGS), SETTINGS);
	const files = trackedFiles(root).filter((file) => existsSync(join(root, file)));
	const tests = testsOf(settings, files);
	const isOld = matcher(settings.old);
	const fresh = tests.filter((test) => !isOld(test));
	const parser = await loadParser("test-kinds");
	return {
		refused: [
			...misfits(settings, files, fresh, read),
			...judgeOld(settings.old, tests, baseList(root, base)),
			...fresh.filter((test) => kindOf(test) === void 0).map(misnamed),
			...judgeLoads(parser, {
				files,
				read
			}, fresh, settings.never)
		],
		fresh: eachKind((kind) => fresh.filter((test) => kindOf(test) === kind).length),
		old: tests.length - fresh.length
	};
}
function testsOf({ walks }, files) {
	const isWalk = matcher(walks);
	return files.filter((file) => isTest(file) && !isWalk(file));
}
function baseList(root, rev) {
	const commit = baseOf(root, rev, "old tests");
	const text = fileAt(root, commit, SETTINGS);
	if (text === void 0) return void 0;
	const settings = settingsIn(text, `${SETTINGS} at ${commit}`);
	return {
		old: settings.old,
		tests: new Set(testsOf(settings, filesAt(root, commit))),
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
function misfits({ walks, never, slower }, files, fresh, read) {
	const sources = files.filter(isSource);
	const installed = packagesOf(files, read);
	return [
		...dead(walks, files).map((each) => misfit(`\`${each}\` in \`walks\` matches no file git tracks`)),
		...Object.entries(never).flatMap(([kind, entries]) => {
			const held = fresh.filter((test) => kindOf(test) === kind);
			return entries.flatMap((entry) => [...absent(entry, sources, installed).map((each) => misfit(`${each} in \`never.${kind}\``)), ...dead(entry.except, held).map((each) => misfit(`\`${each}\` in an \`except\` of \`never.${kind}\` matches no new test of that kind`))]);
		}),
		...slower.flatMap(({ file, why }) => [...fresh.includes(file) ? [] : [misfit(`\`${file}\` in \`slower\` is no new test file`, "slower")], ...why === "" ? [misfit(`\`${file}\` in \`slower\` has no \`why\``, "slower")] : []])
	];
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
* ```
*
* Exits 0 when nothing is refused, 1 when something is, and 2 when it could
* not judge.
*/
const messageOf = (error) => error instanceof Error ? error.message : String(error);
function asked(args) {
	try {
		const { values } = parseArgs({
			args,
			strict: true,
			allowPositionals: false,
			options: { base: { type: "string" } }
		});
		return { base: values.base };
	} catch (error) {
		throw new Unable(`${messageOf(error)}; usage: test-kinds [--base <revision>]`, { cause: error });
	}
}
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const sentence = ({ rule, file, to, why, fix }) => `${rule}: ${file}${to === void 0 ? "" : ` -> ${to}`}. ${capital(why)}. ${capital(fix)}.`;
async function run() {
	const { base } = asked(process.argv.slice(2));
	const { refused, fresh, old } = await checked(process.cwd(), base);
	report(refused.map((finding) => ({
		file: finding.file,
		...finding.line === void 0 ? {} : { line: finding.line },
		message: sentence(finding)
	})));
	const kinds = Object.entries(fresh).map(([kind, many]) => `${many} ${kind}`);
	notice(`test-kinds ${refused.length === 0 ? "passes" : `refuses ${refused.length}`}, over ${kinds.join(", ")} and ${plural(old, "old test file")}`);
}
run().catch((error) => {
	report([{ message: `test-kinds: ${messageOf(error)}` }]);
	process.exitCode = 2;
});
