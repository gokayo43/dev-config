import { b as byCodeUnit, c as baseOf, d as renamesSince, f as trackedFiles, g as grouped, l as fileAt, m as loadParser, p as Unable, t as inspect, v as RULES, x as isObject, y as lineOf } from "./inspect-CSAJdZlZ.js";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
// architecture/exceptions.ts
/**
* The list of what the check still accepts, and what keeps it from growing:
* it is held against the findings of today and against the list the branch
* started from.
*/
const NONE = {
	lines: [],
	redrawn: []
};
/** Rules a subject that is marked cut has met once and for all. */
const NEVER = /* @__PURE__ */ new Set([
	"layer",
	"pure",
	"door"
]);
/** Rules whose word is what a line accepts: a read is no write of the same table. */
const BINDS = /* @__PURE__ */ new Set([
	"read",
	"write",
	"lent",
	"unread"
]);
function parsed(line) {
	const [, word, from, to] = /^(\S+) (.+?) -> ([\s\S]+)$/.exec(line) ?? [];
	const rule = RULES.find((each) => each === word);
	return rule === void 0 || from === void 0 || to === void 0 ? void 0 : {
		rule,
		from,
		to
	};
}
const pairOf = ({ from, to }) => `${from}\n${to}`;
function renamed(line, renames) {
	return {
		rule: line.rule,
		from: renames.get(line.from) ?? line.from,
		to: renames.get(line.to) ?? line.to
	};
}
/** The lines of the base's list, each file under the name it has now. */
const before = ({ exceptions = NONE, renames }) => lines(exceptions).map((line) => renamed(line, renames));
/** Whether a line of a list still accepts the same breach once it is worded otherwise. */
function rewords(one, other) {
	if (BINDS.has(one.rule) || BINDS.has(other.rule)) return one.rule === "write" && other.rule === "read";
	return one.rule !== other.rule;
}
/** Those of `wanted` that a list accepts, each by a line of its own: the one that says the same first, then one that rewords to it. */
function accepted(wanted, list) {
	const left = grouped(list, pairOf, (line) => line);
	const found = /* @__PURE__ */ new Set();
	const take = (line, covers) => {
		const here = left.get(pairOf(line)) ?? [];
		const at = found.has(lineOf(line)) ? -1 : here.findIndex(covers);
		if (at === -1) return;
		here.splice(at, 1);
		found.add(lineOf(line));
	};
	for (const line of wanted) take(line, (one) => one.rule === line.rule);
	for (const line of wanted) take(line, (one) => rewords(one, line));
	return found;
}
const lines = ({ lines: written }) => written.map(parsed).filter((line) => line !== void 0);
const sentences = ({ redrawn }) => redrawn.map((each) => each.trim()).filter((each) => each !== "");
/**
* Whether this change records a map drawn finer, by one sentence more than the
* base has, or a first list, and so may add lines. A sentence the base has
* twice counts twice there, so that to reword one of the two is no more.
*/
function mayAdd(listed, base) {
	return base.exceptions === void 0 || new Set(sentences(listed)).size > sentences(base.exceptions).length;
}
const SHRINK = "run `architecture --shrink`";
function compared(listed, findings, base) {
	const problems = [];
	const found = new Set(findings.map(lineOf));
	const on = new Set(listed.lines);
	const old = mayAdd(listed, base) ? void 0 : accepted(lines(listed), before(base));
	const redrawn = sentences(listed);
	for (const written of new Set(redrawn.filter((each, at) => redrawn.indexOf(each) < at))) problems.push(`\`${written}\` stands twice in \`redrawn\`: take one out`);
	let last;
	for (const written of listed.lines) {
		if (last === written) {
			problems.push(`\`${written}\` stands twice in the exceptions: ${SHRINK}, which leaves one`);
			continue;
		}
		if (last !== void 0 && last > written) problems.push(`\`${written}\` stands out of order in the exceptions: ${SHRINK}, which sorts them`);
		last = written;
		const line = parsed(written);
		if (line === void 0) {
			problems.push(`\`${written}\` is no exception: a line is \`<rule> <from> -> <to>\`, with a rule of the check: take it out`);
			continue;
		}
		if (NEVER.has(line.rule)) {
			problems.push(`\`${written}\` cannot be an exception, since a subject is marked cut in the change that leaves it none: correct the code, or mark the subject \`uncut\` until it is`);
			continue;
		}
		if (!found.has(written)) {
			problems.push(`\`${written}\` no longer occurs: ${SHRINK}, which takes it out`);
			continue;
		}
		if (old?.has(written) === false) problems.push(`\`${written}\` is not in the list this branch started from, and the list only shrinks: correct the code and take the line out; a map drawn finer says so with a sentence in \`redrawn\``);
	}
	return {
		refused: findings.filter((finding) => !on.has(lineOf(finding))),
		problems
	};
}
const sorted = (written) => [...new Set(written)].toSorted(byCodeUnit);
/** The list with what no longer holds taken out, files under their new names, and each line under the rule that now names it. */
function shrunk(listed, findings, base) {
	const old = new Set(lines(base.exceptions ?? NONE).map(pairOf));
	const own = lines(listed);
	const moved = own.map((line) => old.has(pairOf(line)) ? renamed(line, base.renames) : line);
	const holds = findings.filter(({ rule }) => !NEVER.has(rule));
	const [current, followed] = [accepted(holds, own), accepted(holds, moved)];
	const mine = followed.size > current.size ? followed : current;
	const kept = mayAdd(listed, base) ? mine : accepted(holds.filter((line) => mine.has(lineOf(line))), before(base));
	return {
		lines: sorted(kept),
		redrawn: listed.redrawn
	};
}
/** The list of every finding that may stand on it. */
function recorded(findings, redrawn) {
	return {
		lines: sorted(findings.filter(({ rule }) => !NEVER.has(rule)).map(lineOf)),
		redrawn
	};
}
/** The exceptions file as text: one line for each exception, so that two branches merge. */
function asText({ lines: each, redrawn }) {
	return `${JSON.stringify({
		lines: each,
		redrawn
	}, null, 2)}\n`;
}
// architecture/examine.ts
/** One check of a repository on disk: its files, its map, its exceptions and the commit they are held against. */
/** The exceptions file, beside the map at the repository's root. */
const EXCEPTIONS = "architecture.exceptions.json";
/** The verdict, and the two lists the command may write in the exceptions' place. */
async function examined({ root = process.cwd(), map, ...given }) {
	const parser = await loadParser();
	const exceptions = given.exceptions ?? exceptionsOnDisk(root);
	const base = baseList(root, given.base);
	const { findings, errors, handedOut } = inspect(parser, map, {
		files: trackedFiles(root).filter((file) => existsSync(join(root, file))),
		read: (path) => readFileSync(join(root, path), "utf8")
	});
	const under = (list) => {
		const { refused, problems } = compared(list, findings, base);
		return {
			passes: refused.length === 0 && errors.length === 0 && problems.length === 0,
			refused,
			errors,
			problems,
			accepted: findings.length - refused.length,
			handedOut
		};
	};
	return {
		verdict: under(exceptions),
		shrunk: shrunk(exceptions, findings, base),
		recorded: mayAdd(exceptions, base) ? recorded(findings, exceptions.redrawn) : void 0,
		under
	};
}
function baseList(root, rev) {
	const commit = baseOf(root, rev);
	const text = fileAt(root, commit, EXCEPTIONS);
	return {
		exceptions: text === void 0 ? void 0 : exceptionsIn(text, `${EXCEPTIONS} at ${commit}`),
		renames: renamesSince(root, commit)
	};
}
function exceptionsOnDisk(root) {
	const path = join(root, EXCEPTIONS);
	return existsSync(path) ? exceptionsIn(readFileSync(path, "utf8"), EXCEPTIONS) : NONE;
}
function exceptionsIn(text, where) {
	let value;
	try {
		value = JSON.parse(text);
	} catch (error) {
		throw new Unable(`${where} is not JSON: ${String(error)}`, { cause: error });
	}
	const { lines, redrawn = [] } = isObject(value) ? value : {};
	if (!isTexts(lines) || !isTexts(redrawn)) throw new Unable(`${where} does not hold \`{ "lines": [], "redrawn": [] }\`, each a list of texts`);
	return {
		lines,
		redrawn
	};
}
const isTexts = (value) => Array.isArray(value) && value.every((each) => typeof each === "string");
export { examined as n, asText as r, EXCEPTIONS as t };
