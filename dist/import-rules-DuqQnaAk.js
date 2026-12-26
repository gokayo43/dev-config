import { must, nth } from "./narrowing.js";
import { a as Unable, c as exportName, d as isRead, f as isType, g as said, i as slashed, m as lineAt, n as matcher, o as bare, p as keyOf$1, s as calledName, v as takenName, x as walk, y as topScope } from "./map-C6tfgFlk.js";
import { posix } from "node:path";
import "node:fs/promises";
import { spawnSync } from "node:child_process";
// .github/actions/_lib/gate.ts
/**
* A message as a workflow command carries it.
*
* GitHub reads one command per line, so a newline inside a message ends the
* annotation and offers whatever follows to the parser as a command in its own
* right. The messages here quote what the gates read — a row out of a dump, a
* line of a config, a path — so the text is not the gate author's to trust, and
* a value holding `\n::add-mask::` would be obeyed rather than shown.
*
* Percent first, or the escapes the other two introduce would be escaped again
* and arrive as `%250A`. Only the three characters GitHub decodes: this is its
* encoding, and anything else escaped here arrives visibly wrong.
*/
function commanded(message) {
	return message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}
/**
* The same for a property's value, which needs two escapes the message does not:
* a property list is comma-separated and each entry is `key=value`, so a comma
* or a colon inside one ends it and the rest is read as further properties.
*
* `file=` is the only property written here, and its value is a path a gate read
* off the repository being graded — so it is no more the gate author's to trust
* than a message is. A tracked path holding a newline otherwise ends the
* annotation and offers what follows to the parser: `::add-mask::` in a filename
* is a command the runner obeys.
*/
function property(value) {
	return commanded(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}
/**
* Annotates every problem and fails the step once. A gate that exits at the
* first violation costs a full CI round-trip per fix, and a bare non-zero exit
* points at the workflow rather than at the line that has to change.
*/
function report(problems) {
	for (const problem of problems) {
		const where = [...problem.file === void 0 ? [] : [`file=${property(problem.file)}`], ...problem.line === void 0 ? [] : [`line=${problem.line}`]].join(",");
		console.log(`::error${where === "" ? "" : ` ${where}`}::${commanded(problem.message)}`);
	}
	if (problems.length > 0) process.exitCode = 1;
}
/** Says something the log should carry but no build should fail over. */
function notice(message) {
	console.log(`::notice::${commanded(message)}`);
}
/** Where a manifest may declare a package. */
const DEPENDENCY_FIELDS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
	"peerDependencies"
];
/**
* Whether there is an object here at all. `record` reads a field off whatever
* it is handed; this is for the boundary that has to refuse the value instead,
* because nothing below it can say anything true about a config that is `null`.
*/
function isObject(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** A count and the noun it counts, which takes an `s` for any count but one. */
function plural(many, noun) {
	return `${many} ${noun}${many === 1 ? "" : "s"}`;
}
/**
* Code unit order, which no runtime's collation data can change, where
* `localeCompare` orders by whatever ICU data the runtime was built with.
*/
function byCodeUnit(a, b) {
	if (a < b) return -1;
	return a > b ? 1 : 0;
}
// architecture/findings.ts
const RULES = [
	"order",
	"front",
	"layer",
	"pure",
	"door",
	"base",
	"wiring",
	"pages",
	"circle",
	"reserved",
	"unreachable",
	"write",
	"read",
	"lent",
	"unread"
];
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
/** A finding as a command prints it. */
function problemOf({ rule, file, line, to, why, fix }) {
	const target = to === void 0 ? "" : ` -> ${to}`;
	return {
		file,
		...line === void 0 ? {} : { line },
		message: `${rule}: ${file}${target}. ${capital(why)}. ${capital(fix)}.`
	};
}
/** A finding as the exceptions list it. */
const lineOf = ({ rule, from, to }) => `${rule} ${from} -> ${to}`;
const unread = ({ from, line, text }, why, fix) => ({
	rule: "unread",
	from,
	to: text,
	line,
	why,
	fix
});
// architecture/walks.ts
/** The two walks over run-time imports: which files stand in a circle, and what a file reaches. */
/** The items under the key each gives itself. */
function grouped(items, key, value) {
	const groups = /* @__PURE__ */ new Map();
	for (const item of items) {
		const known = groups.get(key(item));
		if (known === void 0) groups.set(key(item), [value(item)]);
		else known.push(value(item));
	}
	return groups;
}
/** The circle each node stands in, by a number two nodes share when each reaches the other. A node in no circle has none. */
function circles(links) {
	const order = /* @__PURE__ */ new Map();
	const lowest = /* @__PURE__ */ new Map();
	const open = [];
	const isOpen = /* @__PURE__ */ new Set();
	const found = /* @__PURE__ */ new Map();
	let circle = 0;
	const enter = (node) => {
		order.set(node, order.size);
		lowest.set(node, order.size - 1);
		open.push(node);
		isOpen.add(node);
		return {
			node,
			next: 0
		};
	};
	const lower = (node, to) => {
		lowest.set(node, Math.min(must(lowest.get(node)), must(to)));
	};
	for (const start of links.keys()) {
		if (order.has(start)) continue;
		const path = [enter(start)];
		for (let at = path.at(-1); at !== void 0; at = path.at(-1)) {
			const to = links.get(at.node)?.[at.next];
			at.next += 1;
			if (to !== void 0) {
				if (!order.has(to)) path.push(enter(to));
				else if (isOpen.has(to)) lower(at.node, order.get(to));
				continue;
			}
			path.pop();
			const above = path.at(-1);
			if (above !== void 0) lower(above.node, lowest.get(at.node));
			if (lowest.get(at.node) !== order.get(at.node)) continue;
			const members = open.splice(open.lastIndexOf(at.node));
			for (const member of members) {
				isOpen.delete(member);
				if (members.length > 1 || links.get(member)?.includes(member) === true) found.set(member, circle);
			}
			circle += 1;
		}
	}
	return found;
}
/** The nodes from which one of `targets` can be reached, the targets themselves among them. */
function reaching(links, targets) {
	const back = grouped([...links].flatMap(([from, tos]) => tos.map((to) => ({
		from,
		to
	}))), ({ to }) => to, ({ from }) => from);
	const found = new Set(targets);
	for (const node of found) for (const from of back.get(node) ?? []) found.add(from);
	return found;
}
/** The shortest chain from `start` to each node of `targets` it reaches, both ends included; `within` holds every node that reaches one. */
function chains(links, start, targets, within) {
	if (!within.has(start)) return [];
	const from = /* @__PURE__ */ new Map([[start, void 0]]);
	const found = [];
	for (const node of from.keys()) {
		if (node !== start && targets.has(node)) {
			const chain = [];
			for (let at = node; at !== void 0; at = from.get(at)) chain.push(at);
			found.push(chain.toReversed());
		}
		for (const to of links.get(node) ?? []) if (within.has(to) && !from.has(to)) from.set(to, node);
	}
	return found;
}
// architecture/git.ts
/**
* What the check asks git: which files it tracks, and what the branch started
* from. The other gates ask through `gate.ts`, which runs git by Bun's own
* `spawn`, and this check runs under Node as well.
*/
const DEFAULT_BRANCH = "refs/remotes/origin/HEAD";
function ask(root, args) {
	const run = spawnSync("git", args, {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 2 ** 30
	});
	if (run.error !== void 0) return { refused: run.error.message };
	return run.status === 0 ? { said: run.stdout } : { refused: run.stderr.trim() };
}
function told(root, args, why) {
	const answer = ask(root, args);
	if ("refused" in answer) throw new Unable(`${why}: ${answer.refused}`);
	return answer.said;
}
const listed = (said) => said.split("\0").filter((each) => each !== "");
/** Every file git tracks below `root`, as a path from it. */
function trackedFiles(root) {
	return listed(told(root, ["ls-files", "-z"], "the check judges the files git tracks, and git did not list them"));
}
/** The commit a list that only shrinks is held against: where this branch and `rev` part, or it and origin's default branch. */
function baseOf(root, rev) {
	const named = rev === void 0 || rev === "" ? DEFAULT_BRANCH : rev;
	const commit = ask(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		"--end-of-options",
		`${named}^{commit}`
	]);
	if ("refused" in commit) throw new Unable(named === DEFAULT_BRANCH ? `${DEFAULT_BRANCH} names no commit in this clone, so there is no default branch to hold what is listed against: \`git remote set-head origin --auto\` sets it, or name a commit with --base` : `the base ${named} names no commit in this clone`);
	const base = commit.said.trim();
	if (!("refused" in ask(root, [
		"merge-base",
		"--is-ancestor",
		base,
		"HEAD"
	]))) return base;
	if (told(root, ["rev-parse", "--is-shallow-repository"], "what is listed is held against the commit the branch started from, and git did not say what this clone holds").trim() === "true") throw new Unable(`this clone is too shallow to hold the commit the branch and ${named} part at, which what is listed is held against: check out with fetch-depth: 0, or the merge of a pull request with fetch-depth: 2 and --base HEAD^1, or run \`git fetch --unshallow\``);
	return told(root, [
		"merge-base",
		base,
		"HEAD"
	], `${named} shares no history with HEAD, so there is nothing to hold what is listed against`).trim();
}
/** Every file a commit holds below `root`, as a path from it. */
function filesAt(root, commit) {
	return listed(told(root, [
		"ls-tree",
		"-r",
		"-z",
		"--name-only",
		commit
	], `git did not list the files of ${commit}`));
}
/** A file as a commit holds it, by its path from `root`; none where the commit has no such file. */
function fileAt(root, commit, path) {
	const why = `git did not read ${path} at ${commit}`;
	const entry = told(root, [
		"ls-tree",
		"-z",
		"--name-only",
		commit,
		"--",
		path
	], why);
	return listed(entry).length === 0 ? void 0 : told(root, ["show", `${commit}:./${path}`], why);
}
/** Each file git sees as renamed between a commit and the files on disk: the new path by the old one. */
function renamesSince(root, commit) {
	const said = listed(told(root, [
		"diff",
		"--name-status",
		"-z",
		"-M",
		"-l0",
		"--diff-filter=R",
		"--relative",
		"--no-ext-diff",
		commit,
		"--"
	], `git did not say which files were renamed since ${commit}`));
	const renames = /* @__PURE__ */ new Map();
	for (let at = 0; at + 2 < said.length; at += 3) {
		const [from, to] = [said[at + 1], said[at + 2]];
		if (from !== void 0 && to !== void 0) renames.set(from, to);
	}
	return renames;
}
// architecture/dialects.ts
/** Words that both have, then those of one. */
const words = (...lists) => new Set(lists.flatMap((list) => list.split(" ")));
const ENDS = "WHERE GROUP ORDER HAVING LIMIT WINDOW UNION EXCEPT INTERSECT SET SELECT VALUES RETURNING INTO FOR";
const NO_ALIAS = "ON USING JOIN INNER LEFT RIGHT FULL CROSS NATURAL TABLESAMPLE TABLE LIKE TO ADD DROP ALTER RENAME";
const KEYWORDS = "FROM UPDATE DELETE INSERT REPLACE TRUNCATE WITH AS AND OR NOT IN IS BY";
const NO_STATEMENT = "FOR KEY ON AFTER BEFORE OF";
/** A statement in one case: prose begins with a capital alone. */
const statement = (begins) => new RegExp(`${begins}|${begins.replaceAll(/[a-z_]{2,}/g, (word) => word.toUpperCase())}`, "y");
const MYSQL_ENDS = "VALUE DUPLICATE PROCEDURE LOCK PARTITION";
const MYSQL_NO_ALIAS = "STRAIGHT_JOIN FORCE USE IGNORE MODIFY CHANGE CONVERT COMMENT ENGINE AUTO_INCREMENT";
const MYSQL = {
	lexis: {
		quote: "`",
		text: /['"]/y,
		escapes: /./,
		word: /\d+\.\d*(?:e[+-]?\d+)?|[\p{L}\p{N}_$@]+/iuy,
		value: /^\d/,
		keywords: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS, KEYWORDS),
		space: /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*!\d*|\*\/)+/y,
		nestsComments: false,
		folds: false
	},
	statement: statement("(?:select|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table)\\s|(?:insert|replace)\\s+(?:(?:low_priority|delayed|high_priority|ignore)\\s+)*(?:into\\s|[\\w`]+\\s*(?:\\(|(?:values?|select|set|table)\\b))"),
	fragment: /\b(?:from|join|into|update|table)\s+`|\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+[\w`]/,
	lacks: words("MERGE INTO INHERITS COPY"),
	unknown: words("CALL GRANT REVOKE LOCK HANDLER IMPORT PREPARE EXECUTE OPTIMIZE REPAIR CHECK CHECKSUM ANALYZE DESCRIBE FLUSH PURGE"),
	afterColumn: /^IN$/,
	ends: words(ENDS, MYSQL_ENDS),
	noAlias: words(ENDS, MYSQL_ENDS, NO_ALIAS, MYSQL_NO_ALIAS),
	noStatement: words(NO_STATEMENT),
	kinds: words("TEMPORARY UNIQUE FULLTEXT SPATIAL ONLINE OFFLINE"),
	modifiers: words("LOW_PRIORITY HIGH_PRIORITY DELAYED QUICK IGNORE"),
	alters: [
		[["WITH", "TABLE"], "table"],
		[["RENAME", "COLUMN"], "none"],
		[["RENAME", "INDEX"], "none"],
		[["RENAME", "KEY"], "none"],
		[["RENAME", "TO"], "table"],
		[["RENAME", "AS"], "table"],
		[["RENAME"], "table"]
	],
	namesBeforeUsing: true,
	hasHeirs: false,
	changesPastWith: false,
	system: words("information_schema performance_schema mysql sys")
};
const POSTGRES_NO_ALIAS = "FROM ATTACH DETACH INHERIT PARTITION";
const PART = "(?:[\\w$]+|\"[^\"]+\")";
const NAME$1 = `${PART}(?:\\s*\\.\\s*${PART})*`;
const QUOTED = `(?:${PART}\\s*\\.\\s*)?"[^"]+"`;
const AS = `\\s+(?:as\\s+)?${PART}`;
const ALIASED = `${NAME$1}(?:${AS})?`;
const POSTGRES = {
	lexis: {
		quote: "\"",
		text: /e?'/iy,
		escapes: /e/i,
		delimiter: /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy,
		word: /\$\d+|\d+\.\d*(?:e[+-]?\d+)?|\d[\p{L}\p{N}_]*|[\p{L}_][\p{L}\p{N}_$]*/iuy,
		value: /^[\d$]/,
		keywords: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS, KEYWORDS),
		space: /(?:\s+|--[^\n]*)+/y,
		nestsComments: true,
		folds: true
	},
	statement: statement([
		"select\\s+(?:$|(?:distinct|all|case|not)\\b|[^\\w\\s]|[\\w.]+\\s*(?:$|[^\\w\\s]|(?:as|from|into)\\b))",
		`insert\\s+into\\s+(?:$|${NAME$1}\\s*(?:$|\\(|(?:as|default|overriding|select|table|values|with)\\b))`,
		`update\\s+(?:$|(?:only\\s+)?${ALIASED}\\s+set\\b)`,
		"delete\\s+(?:$|from\\s)",
		`merge\\s+into\\s+(?:$|(?:only\\s+)?${ALIASED}\\s+using\\b)`,
		`with\\s+(?:$|recursive\\s|${NAME$1}\\s*(?:\\([^()]*\\)\\s*)?as\\s*(?:$|(?:not\\s+)?materialized\\b|\\())`,
		`truncate\\s+(?:$|(?:table|only)\\s|${NAME$1}\\s*(?:$|[,;]|(?:restart|continue|cascade|restrict)\\b))`,
		"(?:create|alter|drop)\\s+(?:(?:global|local|temporary|temp|unlogged|foreign)\\s+)*table\\s",
		"create\\s+(?:unique\\s+)?index\\s",
		`copy\\s*\\(|copy\\s+${NAME$1}\\s*(?:\\([^()]*\\)\\s*)?(?:from|to)\\s+(?:'|(?:stdin|stdout|program)\\b)`,
		`lock\\s+table\\s|lock\\s+${NAME$1}\\s+in\\s+(?:access|row|share|exclusive)\\s`
	].join("|")),
	fragment: new RegExp([
		"\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+[\\w\"]",
		`\\bfrom\\s+${QUOTED}(?:${AS})?\\s+(?:where\\s+(?:not\\s|exists\\b|\\(|\\S+\\s*(?:[=<>!~]|(?:not\\s+)?(?:in\\s*\\(|i?like\\s|between\\s)|is\\s+(?:not\\s+)?null\\b))|(?:(?:left|right|full|inner|cross|natural)\\s+(?:outer\\s+)?)?join\\s|(?:group|order)\\s+by\\s|limit\\s+[\\d$]|for\\s+(?:update|share)\\b)`,
		`\\bjoin\\s+${QUOTED}(?:${AS})?\\s+(?:on|using)\\b`,
		`\\binto\\s+${QUOTED}\\s*(?:\\([^()]*\\)\\s*)?(?:values\\s*\\(|select\\s|default\\s+values\\b)`,
		`\\bupdate\\s+(?:only\\s+)?${QUOTED}(?:${AS})?\\s+set\\s`,
		`\\(\\s*select\\s[^()]*?\\sfrom\\s+${QUOTED}`
	].join("|")),
	lacks: words("STRAIGHT_JOIN REPLACE LOAD"),
	unknown: words("CALL GRANT REVOKE DO EXECUTE ANALYZE VACUUM CLUSTER REINDEX REFRESH COMMENT SECURITY IMPORT REASSIGN REPACK"),
	afterColumn: /^(?:IS|IN|NOT|LIKE|ILIKE|SIMILAR|BETWEEN|AND|OR|ASC|DESC|AS|[^\w(;])$/,
	ends: words(ENDS),
	noAlias: words(ENDS, NO_ALIAS, POSTGRES_NO_ALIAS),
	noStatement: words(NO_STATEMENT, "DO THEN OR SHARE COMMIT"),
	kinds: words("GLOBAL LOCAL TEMPORARY TEMP UNLOGGED FOREIGN UNIQUE"),
	modifiers: /* @__PURE__ */ new Set(),
	alters: [
		[["RENAME", "TO"], "table"],
		[["ATTACH", "PARTITION"], "table"],
		[["DETACH", "PARTITION"], "table"],
		[["INHERIT", "NOT"], "none"],
		[["INHERIT"], "table"]
	],
	namesBeforeUsing: false,
	hasHeirs: true,
	changesPastWith: true,
	system: words("information_schema pg_catalog pg_toast")
};
const DIALECTS = [MYSQL, POSTGRES];
// architecture/libraries.ts
/** The libraries that reach each database: which packages they are, and what they call a table, a client and a statement. */
const TRANSACTIONS = [["transaction", 0], ["$transaction", 0]];
const ON_MYSQL = {
	dialect: MYSQL,
	tables: ["mysqlTable"],
	makers: ["mysqlTableCreator", "mysqlSchema"],
	packages: /^(?:drizzle-orm\/(?:mysql-core|mysql2|mysql-proxy|planetscale-serverless|tidb-serverless|singlestore(?:-\w+)?|(?:bun-sql|prisma)\/mysql)|mysql2?|mariadb|@planetscale\/database|@tidbcloud\/serverless)(?:\/|$)/,
	client: "MySql\\w*(?:Database|Transaction)",
	runner: "pool|conn|connection",
	runnerType: "Pool|Connection|PoolConnection",
	statement: "sql",
	handsOut: ["getConnection"],
	handsTo: [...TRANSACTIONS, ["getConnection", 1]],
	runs: [],
	files: [],
	providers: ["mysql"]
};
const LIBRARIES = [ON_MYSQL, {
	dialect: POSTGRES,
	tables: ["pgTable", "….withRLS"],
	makers: ["pgTableCreator", "pgSchema"],
	packages: /^(?:drizzle-orm\/(?:pg-core|postgres-js|node-postgres|pglite|pg-proxy|neon(?:-\w+)?|netlify-db|supabase|vercel-postgres|xata-http|effect-postgres|aws-data-api\/pg|prisma\/pg|bun-sql(?!\/(?:mysql|sqlite)))|pg|pg-(?:copy-streams|cursor|native|pool|query-stream)|postgres|@electric-sql\/pglite|@neondatabase\/serverless|@vercel\/postgres)(?:\/|$)/,
	client: "(?:\\w*Pg|Pglite|PostgresJs|Neon|BunSQL|NetlifyDb|Xata|AwsDataApi)\\w*(?:Database|Transaction)",
	runner: "pool|conn|connection|sql|pg|postgres|pglite|neon",
	runnerType: "Pool|PoolClient|Client|Connection|Sql|ReservedSql|TransactionSql|PGlite",
	statement: "text",
	handsOut: ["connect", "reserve"],
	handsTo: [
		...TRANSACTIONS,
		["begin", 0],
		["savepoint", 0],
		["connect", 1]
	],
	runs: ["exec"],
	files: ["file"],
	wraps: /^pg-(?:copy-streams|cursor|query-stream)$/,
	providers: [
		"postgres",
		"postgresql",
		"cockroachdb"
	]
}];
/** Methods that answer with a client, and those that call a function with one, by which of its parameters it is. */
const HANDS_OUT = new Set(LIBRARIES.flatMap((each) => each.handsOut));
const HANDS_TO = new Map(LIBRARIES.flatMap((each) => each.handsTo));
/** The library a package is one of; none where it reaches both databases or neither. */
const libraryOf = (specifier) => LIBRARIES.find(({ packages }) => packages.test(specifier));
function foundAt(pattern, text, at) {
	pattern.lastIndex = at;
	return pattern.exec(text)?.[0];
}
/** Where the first word of a text stands, whatever its dialect, past what may stand before a statement. */
function firstWordOf(text) {
	let at = 0;
	for (;;) {
		const start = at;
		at += foundAt(/(?:[\s(]|--[^\n]*\n|\/\*!\d*)+/y, text, at)?.length ?? 0;
		const end = text.startsWith("/*", at) ? text.indexOf("*/", at + 2) : -1;
		if (end !== -1) at = end + 2;
		if (at === start) return at;
	}
}
/** `lastEnd` is where the last comment of the text ends, before which every one that is opened has an end. */
function afterSpace(text, from, { space, nestsComments }, lastEnd) {
	let at = from;
	for (;;) {
		const start = at;
		at += foundAt(space, text, at)?.length ?? 0;
		if (text.startsWith("/*", at)) {
			if (nestsComments) at = afterNested(text, at);
			else if (at + 2 <= lastEnd) at = text.indexOf("*/", at + 2) + 2;
		}
		if (at === start) return at;
	}
}
/** Where a comment ends that may hold others. */
function afterNested(text, from) {
	let depth = 0;
	for (const { 0: mark, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
		depth += mark === "/*" ? 1 : -1;
		if (depth === 0) return from + index + mark.length;
	}
	return text.length;
}
/** Where a value that stands in quotes, or between delimiters, ends; none where none begins here. */
function afterText(text, at, lexis) {
	const opening = foundAt(lexis.text, text, at);
	if (opening !== void 0) return closing(text, at + opening.length - 1, lexis.escapes.test(opening)) + 1;
	const delimiter = lexis.delimiter && foundAt(lexis.delimiter, text, at);
	if (delimiter === void 0) return void 0;
	const end = text.indexOf(delimiter, at + delimiter.length);
	return end === -1 ? text.length : end + delimiter.length;
}
const holesIn = (text) => text.split("\0").length - 1;
/** One pass over the pieces as one text, in which a hole is one character no SQL holds. */
function tokens(pieces, lexis) {
	const holes = [];
	const ends = [];
	let text = "";
	for (const piece of pieces) {
		if ("text" in piece) text += piece.text.replaceAll("\0", "");
		else {
			holes.push(piece.hole);
			text += "\0";
		}
		ends.push({
			end: text.length,
			by: piece.by
		});
	}
	const lastEnd = text.lastIndexOf("*/");
	const tokenised = [];
	let hole = 0;
	let at = 0;
	let piece = 0;
	let start = 0;
	const found = { push: (token) => {
		while (must(ends[piece]).end <= start) piece += 1;
		tokenised.push({
			...token,
			by: must(ends[piece]).by,
			start
		});
	} };
	const take = () => {
		hole += 1;
		return {
			is: "hole",
			hole: must(holes[hole - 1])
		};
	};
	while (at < text.length) {
		const next = afterSpace(text, at, lexis, lastEnd);
		if (next > at) {
			hole += holesIn(text.slice(at, next));
			at = next;
			continue;
		}
		start = at;
		const end = afterText(text, at, lexis);
		if (end !== void 0) {
			hole += holesIn(text.slice(at, end));
			at = end;
			found.push({ is: "value" });
			continue;
		}
		const char = text.charAt(at);
		if (char === lexis.quote || char === "") {
			const last = closing(text, at, false);
			const inside = text.slice(at + 1, last);
			at = last + 1;
			if (inside === "\0") found.push(take());
			else {
				hole += holesIn(inside);
				for (const each of quoted(inside, char)) found.push(each);
			}
			continue;
		}
		if (char === "\0") {
			at += 1;
			const after = foundAt(lexis.word, text, at);
			const token = take();
			if (after === void 0) found.push(token);
			else {
				found.push({
					is: "glued",
					text: `…${after}`
				});
				at += after.length;
			}
			continue;
		}
		const word = foundAt(lexis.word, text, at);
		if (word === void 0) {
			found.push({
				is: "mark",
				text: char
			});
			at += 1;
			continue;
		}
		at += word.length;
		const upper = word.toUpperCase();
		const isValue = lexis.value.test(word);
		if (text.charAt(at) === "\0" && !lexis.keywords.has(upper) && !isValue) {
			at += 1;
			hole += 1;
			found.push({
				is: "glued",
				text: `${word}…`
			});
		} else found.push(isValue ? { is: "value" } : {
			is: "word",
			text: word,
			upper
		});
	}
	return tokenised;
}
/** A name in quotes, for each way it may be written. */
function quoted(inside, quote) {
	return inside.split(`\n`).flatMap((name, index) => [...index > 0 ? [{
		is: "mark",
		text: ""
	}] : [], name.includes("\0") ? {
		is: "glued",
		text: name.replaceAll("\0", "…")
	} : {
		is: "name",
		text: name.replaceAll(quote + quote, quote)
	}]);
}
function closing(text, from, hasEscapes) {
	const quote = text.charAt(from);
	for (let at = from + 1; at < text.length; at += 1) if (hasEscapes && text.charAt(at) === "\\") at += 1;
	else if (text.charAt(at) === quote) {
		if (text.charAt(at + 1) !== quote) return at;
		at += 1;
	}
	return text.length;
}
/** What the database knows a name by that is written so. */
const keyOf = ({ is, text }, { folds }) => folds && is === "name" ? text : text.toLowerCase();
// architecture/sql.ts
/**
* The tables a piece of SQL names, and whether it reads or writes each. The
* text may be a whole statement or a fragment another one is built from, and
* may hold holes, the values a template puts in it. What MySQL and Postgres
* write differently is asked of the dialect. A word only one of them has stands
* here like any other, and the other names it among those it `lacks`.
*/
/** Whether a text begins with a statement. */
function beginsStatement(text, { statement }) {
	statement.lastIndex = firstWordOf(text);
	return statement.test(text);
}
/** Whether a text is a statement or a part of one. */
const readsAsSql = (text, dialect) => beginsStatement(text, dialect) || dialect.fragment.test(text);
/** Functions whose arguments hold the word FROM. */
const TAKES_FROM = /* @__PURE__ */ new Set([
	"EXTRACT",
	"TRIM",
	"SUBSTRING",
	"SUBSTR",
	"MID",
	"OVERLAY"
]);
const setOf = (words) => new Set(words.split(" "));
/** The words a whole statement follows, and those it follows in parentheses. */
const BEFORE_STATEMENT = "UNION EXCEPT INTERSECT ALL EXPLAIN";
const STANDS_BEFORE = setOf(BEFORE_STATEMENT);
const HOLDS_STATEMENT = setOf(`${BEFORE_STATEMENT} AS FROM JOIN EXISTS MATERIALIZED LATERAL ARRAY COPY`);
/** The words that take what stands before their parentheses, where any other word before some is a function. */
const OPENS = setOf("FROM JOIN SET INHERITS VACUUM ANALYZE REINDEX CLUSTER REPACK");
const frame = (inFunction, other) => ({
	inFunction,
	...other && { other },
	listing: false,
	hidden: /* @__PURE__ */ new Set()
});
var Reader = class {
	uses = [];
	unread = [];
	#foreign = /* @__PURE__ */ new Set();
	#tokens;
	#dialect;
	#frames = [frame()];
	/** The holes a table, a target or an alias was read from. */
	#placed = /* @__PURE__ */ new Set();
	#at = 0;
	/** Where the statement begins that is being read. */
	#from = 0;
	constructor(tokenised, dialect) {
		this.#tokens = tokenised;
		this.#dialect = dialect;
	}
	read() {
		this.#until(0);
		while (this.#frames.length > 0) this.#close();
		let from = 0;
		const loose = this.#tokens.flatMap((token, at) => {
			if (this.#isFirst(at)) from = token.start;
			return token.is === "hole" && !this.#placed.has(token.hole) && !this.#isPart(at) ? [{
				hole: token.hole,
				by: token.by,
				begins: this.#begins(at),
				from
			}] : [];
		});
		return {
			uses: this.uses,
			unread: this.unread,
			loose,
			foreign: this.#foreign
		};
	}
	/** Whether a value stands where a table only owns a column, `${books}.id`, or lends its row's type, `null::${books}`. */
	#isPart(at) {
		return this.#isMark(at + 1, ".") || this.#isMark(at - 1, ":") && this.#isMark(at - 2, ":");
	}
	/** Whether a statement begins at a place: the text's first, or one after another or in parentheses. */
	#begins(at) {
		if (at === 0) return "text";
		if (this.#isEnd(at - 1) || STANDS_BEFORE.has(this.#upper(at - 1) ?? "")) return "part";
		if (!this.#isMark(at - 1, "(")) return void 0;
		return HOLDS_STATEMENT.has(this.#upper(at - 2) ?? "") ? "part" : this.#begins(at - 1);
	}
	/** Reads on until no more than `depth` pairs of parentheses are open. */
	#until(depth) {
		while (this.#at < this.#tokens.length && this.#frames.length > depth) {
			const token = must(this.#tokens[this.#at]);
			if (this.#isFirst(this.#at)) this.#from = token.start;
			if (token.is === "mark") this.#mark(token.text);
			else if (token.is === "word" && !this.#isMark(this.#at - 1, ".")) this.#word(token.upper);
			else this.#at += 1;
		}
	}
	get #frame() {
		return must(this.#frames.at(-1));
	}
	/** Where the word before this place is written. */
	get #by() {
		return must(this.#tokens[this.#at - 1]).by;
	}
	#upper(at) {
		const token = this.#tokens[at];
		return token?.is === "word" ? token.upper : void 0;
	}
	#isMark(at, mark) {
		const token = this.#tokens[at];
		return token?.is === "mark" && token.text === mark;
	}
	/** Whether a statement ends here before the text does. */
	#isEnd(at) {
		return this.#isMark(at, ";") || this.#isMark(at, "");
	}
	/** Whether a statement begins here, the text's first or one after another. */
	#isFirst(at) {
		return at === 0 || this.#isEnd(at - 1);
	}
	#isOver(at) {
		return at >= this.#tokens.length || this.#isEnd(at);
	}
	#mark(mark) {
		this.#at += 1;
		if (mark === "(") this.#frames.push(frame(this.#upper(this.#at - 2)));
		else if (mark === "[") this.#frames.push({
			...frame(),
			isBracket: true
		});
		else if (mark === "]") {
			if (this.#frame.isBracket === true) this.#frames.pop();
		} else if (mark === ")") {
			while (this.#frame.isBracket === true) this.#frames.pop();
			const { other } = this.#frame;
			if (this.#frames.length > 1) this.#close();
			other?.();
		} else if (mark === ";") {
			while (this.#frames.length > 0) this.#close();
			this.#frames.push(frame());
		} else if (mark === "") {
			const { inFunction } = this.#frame;
			this.#close();
			this.#frames.push(frame(inFunction));
		} else if (mark === ",") {
			const { changing, listing } = this.#frame;
			if (listing) this.#listed("read", this.#by);
			else if (changing?.setting === true) this.#target(changing.targets);
		}
	}
	#word(word) {
		const here = this.#frame;
		const { ends, lacks, unknown, noStatement, modifiers, kinds } = this.#dialect;
		const before = this.#upper(this.#at - 1);
		const first = this.#isFirst(this.#at);
		const start = this.#at;
		this.#at += 1;
		if (ends.has(word)) here.listing = false;
		if (first && lacks.has(word)) this.#foreign.add(this.#from);
		if (lacks.has(word) || this.#isMark(this.#at, "(") && !OPENS.has(word)) return;
		const isStatement = first && !this.#isColumn();
		if (isStatement && unknown.has(word)) {
			this.#giveUp(start);
			return;
		}
		switch (word) {
			case "WITH":
				this.#with();
				return;
			case "FROM":
				if (before === "DISTINCT" || TAKES_FROM.has(here.inFunction ?? "")) return;
				this.#list("read");
				return;
			case "JOIN":
				this.#list("read");
				return;
			case "STRAIGHT_JOIN":
				if (before !== "SELECT") this.#list("read");
				return;
			case "UPDATE":
				if (noStatement.has(before ?? "")) return;
				this.#skip(modifiers);
				here.changing = {
					tables: [],
					targets: [],
					setting: false
				};
				this.#list("read");
				return;
			case "OF":
				if (before === "UPDATE" || before === "SHARE") this.#locked();
				return;
			case "SET":
				if (here.changing === void 0) return;
				here.changing.setting = true;
				this.#target(here.changing.targets);
				return;
			case "DELETE":
				if (!noStatement.has(before ?? "")) this.#delete();
				return;
			case "INSERT":
			case "REPLACE":
				this.#insert(first);
				return;
			case "MERGE":
				if (this.#upper(this.#at) === "INTO") this.#merge();
				return;
			case "INTO":
				this.#skip(kinds);
				this.#skip(/* @__PURE__ */ new Set(["TABLE"]));
				this.#one("write");
				return;
			case "TRUNCATE":
				this.#skip(/* @__PURE__ */ new Set(["TABLE"]));
				this.#every("write");
				return;
			case "TABLE":
				this.#one("read");
				return;
			case "CREATE":
			case "ALTER":
			case "DROP":
			case "RENAME":
				this.#skip(kinds);
				if (this.#upper(this.#at) === "TABLE" || first) this.#definition(word, start);
				return;
			case "LIKE":
				if (this.#isMark(start - 1, "(") || this.#isMark(start - 1, ",")) this.#one("read");
				return;
			case "INHERITS":
				if (!this.#isMark(this.#at, "(")) return;
				this.#mark("(");
				this.#list("read");
				return;
			case "LOAD":
				if (isStatement) this.#load();
				return;
			case "COPY":
				if (isStatement) this.#copy(start);
				return;
			case "LOCK":
				if (!isStatement) return;
				this.#skip(/* @__PURE__ */ new Set(["TABLE"]));
				this.#every("read");
				return;
			case "SHOW":
			case "FETCH":
			case "MOVE":
				if (isStatement) this.#pass();
				return;
		}
	}
	/** Whether the word before this place is a column, which begins a fragment as a statement's name begins one. */
	#isColumn() {
		const next = this.#tokens[this.#at];
		const after = next?.is === "word" ? next.upper : next?.is === "mark" ? next.text : "";
		return this.#dialect.afterColumn.test(after);
	}
	#insert(isStatement) {
		this.#skip(this.#dialect.modifiers);
		if (this.#upper(this.#at) === "INTO") this.#at += 1;
		else if (!isStatement) return;
		this.#one("write");
	}
	/** `MERGE INTO books USING loans ON … WHEN …`, whose own UPDATE, DELETE and INSERT name no table. */
	#merge() {
		this.#at += 1;
		this.#one("write");
		if (this.#upper(this.#at) !== "USING") return;
		this.#at += 1;
		this.#list("read");
	}
	/** `WITH late AS (…), …`: each name hides a table once it is defined, and within its own definition where it is RECURSIVE. */
	#with() {
		const { hidden } = this.#frame;
		const isRecursive = this.#upper(this.#at) === "RECURSIVE";
		let at = isRecursive ? this.#at + 1 : this.#at;
		for (;;) {
			const token = this.#tokens[at];
			if (token?.is !== "word" && token?.is !== "name") return;
			at += 1;
			if (this.#isMark(at, "(")) {
				while (at < this.#tokens.length && !this.#isMark(at, ")")) at += 1;
				at += 1;
			}
			if (this.#upper(at) !== "AS") return;
			at += 1;
			while (["NOT", "MATERIALIZED"].includes(this.#upper(at) ?? "")) at += 1;
			if (!this.#isMark(at, "(")) return;
			const name = keyOf(token, this.#dialect.lexis);
			if (isRecursive) hidden.add(name);
			const depth = this.#frames.length;
			this.#at = at;
			this.#mark("(");
			this.#until(depth);
			hidden.add(name);
			this.#order();
			if (!this.#isMark(this.#at, ",")) return;
			at = this.#at + 1;
		}
	}
	#locked() {
		this.#table();
		while (this.#isMark(this.#at, ",")) {
			this.#at += 1;
			this.#table();
		}
	}
	/** `LOAD DATA INFILE '…' INTO TABLE loans`. */
	#load() {
		while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "INTO") this.#at += 1;
		this.#skip(/* @__PURE__ */ new Set(["INTO", "TABLE"]));
		this.#one("write");
	}
	/** Goes past `SEARCH DEPTH FIRST BY id SET late` and `CYCLE id SET late USING path`, whose names are columns. */
	#order() {
		for (const [word, last] of [["SEARCH", "SET"], ["CYCLE", "USING"]]) {
			if (this.#upper(this.#at) !== word) continue;
			while (!this.#isOver(this.#at) && this.#upper(this.#at) !== last) this.#at += 1;
			this.#at += 2;
		}
	}
	/** `COPY loans (id) FROM …` writes the table and `COPY loans TO …` reads it; what is copied of a query stands in parentheses. */
	#copy(start) {
		let at = this.#at;
		while (!this.#isOver(at) && !["FROM", "TO"].includes(this.#upper(at) ?? "")) at += 1;
		if (this.#isOver(at)) {
			this.#giveUp(start);
			return;
		}
		this.#one(this.#upper(at) === "FROM" ? "write" : "read", { hasColumns: true });
		this.#pass();
	}
	#definition(word, start) {
		const what = this.#upper(this.#at);
		this.#at += 1;
		if (what === "INDEX") {
			while (!this.#isOver(this.#at) && this.#upper(this.#at) !== "ON") this.#at += 1;
			if (this.#isOver(this.#at)) {
				this.#giveUp(start);
				return;
			}
			this.#at += 1;
			this.#one("write");
			return;
		}
		if (what !== "TABLE") {
			this.#giveUp(start);
			return;
		}
		this.#skip(/* @__PURE__ */ new Set([
			"IF",
			"NOT",
			"EXISTS"
		]));
		this.#one("write");
		if (word === "CREATE" && this.#upper(this.#at) === "LIKE") {
			this.#at += 1;
			this.#one("read");
		}
		if (this.#isPhrase(["PARTITION", "OF"])) {
			this.#at += 2;
			this.#one("write");
			this.#pass();
		}
		if (word === "ALTER") this.#alteration();
		if (word !== "DROP" && word !== "RENAME") return;
		const goesOn = () => this.#isMark(this.#at, ",") || word === "RENAME" && this.#upper(this.#at) === "TO";
		while (goesOn()) {
			this.#at += 1;
			this.#one("write");
		}
	}
	/** The other tables an ALTER names: the one it swaps a partition with, and the name it gives. */
	#alteration() {
		while (!this.#isOver(this.#at)) {
			const [phrase, names] = this.#dialect.alters.find(([each]) => this.#isPhrase(each)) ?? [];
			this.#at += phrase?.length ?? 1;
			const isNamed = !this.#isOver(this.#at) && !this.#isMark(this.#at, ",");
			if (names === "table" && isNamed) this.#one("write");
		}
	}
	#isPhrase(words) {
		return words.every((word, index) => this.#upper(this.#at + index) === word);
	}
	/** Quotes the first words of a statement and passes it by. */
	#giveUp(start) {
		const words = [];
		for (let at = start; at < this.#tokens.length && words.length < 4; at += 1) {
			const token = this.#tokens[at];
			if (token?.is !== "word") break;
			words.push(token.text);
		}
		const { by } = must(this.#tokens[start]);
		this.unread.push({
			text: words.join(" "),
			by,
			from: this.#from,
			isUnknown: true
		});
		this.#pass();
	}
	/** Goes on to the end of the statement. */
	#pass() {
		while (!this.#isOver(this.#at)) this.#at += 1;
	}
	/** `DELETE FROM t`, and `DELETE a, b FROM t AS a JOIN …`, which names what it deletes from first. */
	#delete() {
		this.#skip(this.#dialect.modifiers);
		if (this.#upper(this.#at) === "FROM") {
			this.#at += 1;
			const before = this.uses.length;
			this.#list("write");
			while (this.#isMark(this.#at, "")) this.#at += 1;
			if (this.#upper(this.#at) !== "USING") return;
			if (this.#dialect.namesBeforeUsing) this.#frame.changing = {
				tables: [],
				targets: this.uses.splice(before).map(({ table, by }) => ({
					by,
					..."name" in table ? { qualifier: table.name } : table
				})),
				setting: false
			};
			this.#at += 1;
			this.#list("read");
			return;
		}
		const changing = {
			tables: [],
			targets: [],
			setting: false
		};
		this.#frame.changing = changing;
		for (;;) {
			this.#target(changing.targets, true);
			while (this.#isMark(this.#at, ".") || this.#isMark(this.#at, "*")) this.#at += 1;
			if (!this.#isMark(this.#at, ",")) return;
			this.#at += 1;
		}
	}
	#skip(words) {
		while (words.has(this.#upper(this.#at) ?? "")) this.#at += 1;
	}
	/** What stands here as the target of a change: `b.title`, `b`, or a value. */
	#target(targets, whole = false) {
		const token = this.#tokens[this.#at];
		if (token === void 0) return;
		if (token.is === "hole") {
			this.#at += 1;
			this.#placed.add(token.hole);
			targets.push({
				by: token.by,
				hole: token.hole
			});
		} else if (token.is === "word" || token.is === "name") {
			this.#at += 1;
			const isOwner = whole || this.#isMark(this.#at, ".");
			targets.push({
				by: token.by,
				...isOwner ? { qualifier: token.text } : { bare: token.text }
			});
		}
	}
	#list(does) {
		const by = this.#by;
		this.#frame.listing = true;
		this.#listed(does, by);
		if (does === "write") this.#rest(does, by);
	}
	/** Each table of a list that no query stands in. */
	#every(does) {
		const by = this.#by;
		this.#one(does, { by });
		this.#rest(does, by);
	}
	#rest(does, by) {
		while (this.#isMark(this.#at, ",")) {
			this.#at += 1;
			this.#listed(does, by);
		}
	}
	/** One table of a list, or the parentheses that stand for one. */
	#listed(does, by, isOther = false) {
		while (this.#isMark(this.#at, "(")) {
			const next = this.#tokens[this.#at + 1];
			if (next?.is === "word" && [
				"SELECT",
				"WITH",
				"VALUES",
				"TABLE"
			].includes(next.upper) || next?.is === "hole" && this.#isMark(this.#at + 2, ")")) {
				this.#at += 1;
				const other = () => {
					this.#alias();
					this.#others(does, by);
				};
				this.#frames.push(frame(this.#upper(this.#at - 2), other));
				return;
			}
			this.#mark("(");
			this.#frame.listing = true;
		}
		this.#one(does, {
			by,
			isOther
		});
	}
	/** Each table that may be written in the place of the one that was just read. */
	#others(does, by) {
		while (this.#isMark(this.#at, "") && !this.#dialect.noAlias.has(this.#upper(this.#at + 1) ?? "")) {
			this.#at += 1;
			if (this.#at < this.#tokens.length) this.#listed(does, by, true);
		}
	}
	/** The table a word that takes one stands before; what stands there instead is quoted as unread. */
	#one(does, how = {}) {
		const { by = this.#by } = how;
		while (this.#isMark(this.#at, "")) this.#at += 1;
		if (this.#upper(this.#at) === "LATERAL" || this.#isPhrase(["ROWS", "FROM"])) {
			this.#at += 1;
			return;
		}
		const isEnclosed = this.#only();
		const start = this.#at;
		const { parts, glued } = this.#table();
		if (isEnclosed || this.#dialect.hasHeirs && this.#isMark(this.#at, "*")) this.#at += 1;
		const last = parts.at(-1);
		if (glued !== void 0 || last === void 0) {
			this.#lost(start, glued, by);
			return;
		}
		const isCalled = this.#isMark(this.#at, "(") && "name" in last;
		if (does === "read" && isCalled && how.hasColumns !== true) return;
		this.#note(does, {
			parts,
			last,
			by,
			isOther: how.isOther === true
		});
		this.#others(does, by);
	}
	/** Writes down the table that was just read, with the alias after it. */
	#note(does, { parts, last, by, isOther }) {
		const isHidden = this.#isHidden(parts, does);
		const table = qualified(parts, this.#dialect) ?? last;
		const alias = this.#alias();
		const { changing } = this.#frame;
		if (isHidden) {} else if (changing === void 0 || changing.setting) this.#use({
			does,
			table,
			by
		});
		else changing.tables.push({
			table,
			alias,
			by,
			isOther
		});
	}
	/** Goes past the ONLY before a table; whether parentheses stand around the table then. */
	#only() {
		if (!this.#dialect.hasHeirs || this.#upper(this.#at) !== "ONLY") return false;
		this.#at += 1;
		if (!this.#isMark(this.#at, "(")) return false;
		this.#at += 1;
		return true;
	}
	/** Whether a WITH around this place declares the name, which is then no table's. */
	#isHidden([only, ...more], does) {
		if ((does === "write" || this.#frame.changing?.setting === false) && this.#dialect.changesPastWith) return false;
		if (only === void 0 || more.length > 0 || !("name" in only)) return false;
		return this.#frames.some(({ hidden }) => hidden.has(only.key));
	}
	#lost(start, glued, by) {
		if (this.#upper(start) === "DUAL") return;
		const word = this.#tokens[start - 1];
		this.unread.push({
			text: glued ?? (word !== void 0 && "text" in word ? word.text : ""),
			by,
			from: this.#from
		});
	}
	/** The parts of the name standing here, and the whole of it where a part is glued to a value. */
	#table() {
		const parts = [];
		let glued;
		for (;;) {
			const token = this.#tokens[this.#at];
			if (token?.is === "hole") {
				this.#placed.add(token.hole);
				parts.push({ hole: token.hole });
			} else if (token?.is === "glued") {
				glued = token.text;
				parts.push({
					name: token.text,
					key: token.text
				});
			} else if (token?.is === "name" || token?.is === "word" && token.upper !== "DUAL") parts.push({
				name: token.text,
				key: keyOf(token, this.#dialect.lexis)
			});
			else break;
			this.#at += 1;
			if (!this.#isMark(this.#at, ".")) break;
			this.#at += 1;
		}
		return {
			parts,
			glued
		};
	}
	#alias() {
		if (this.#upper(this.#at) === "AS") this.#at += 1;
		const token = this.#tokens[this.#at];
		if (token?.is === "hole") {
			this.#placed.add(token.hole);
			if (this.#upper(this.#at - 1) === "AS") this.#at += 1;
			return;
		}
		if (token?.is !== "name" && (token?.is !== "word" || this.#dialect.noAlias.has(token.upper))) return void 0;
		this.#at += 1;
		return token.text;
	}
	#use(use) {
		this.uses.push({
			...use,
			from: this.#from
		});
	}
	#close() {
		const { changing } = must(this.#frames.pop());
		if (changing === void 0) return;
		const { tables, targets } = changing;
		if (tables.filter(({ isOther }) => !isOther).length === 1) {
			for (const { table, by } of tables) this.#use({
				does: "write",
				table,
				by
			});
			return;
		}
		const written = /* @__PURE__ */ new Set();
		for (const target of targets) {
			if ("hole" in target) {
				this.#use({
					does: "write",
					table: { hole: target.hole },
					column: true,
					by: target.by
				});
				continue;
			}
			const named = "qualifier" in target ? tables.find(({ table, alias }) => (alias ?? ("name" in table ? table.name : void 0)) === target.qualifier) : void 0;
			if (named !== void 0) written.add(named);
			else {
				const text = "qualifier" in target ? `${target.qualifier} in a change of several tables` : `${target.bare} in a change of several tables, without the table it is a column of`;
				this.unread.push({
					text,
					by: target.by,
					from: this.#from
				});
			}
		}
		for (const each of tables) this.#use({
			does: written.has(each) ? "write" : "read",
			table: each.table,
			by: each.by
		});
	}
};
/** A table of one of the server's own schemas, by its whole name. */
function qualified(parts, { system }) {
	const [schema, table] = parts;
	if (schema === void 0 || table === void 0) return void 0;
	return "name" in schema && "name" in table && system.has(schema.key) ? {
		name: `${schema.name}.${table.name}`,
		key: `${schema.key}.${table.key}`
	} : void 0;
}
/** Every table the text names, with what the text does to it. */
function readSql(pieces, dialect) {
	return new Reader(tokens(pieces, dialect.lexis), dialect).read();
}
// architecture/walk.ts
var Open = class {
	place;
	answers = [];
	/** What tells each answer apart, and each place that was visited; made at the second of them, since most have one. */
	told;
	visited;
	heard;
	/** Whether the place itself was visited, the first of all. */
	isStarted = false;
	constructor(place) {
		this.place = place;
	}
};
var Question = class {
	#steps;
	#asking;
	/** Each place that was asked: its answers, or what is found of them so far. */
	#known = /* @__PURE__ */ new Map();
	#left = [];
	#open = [];
	#asked;
	/** The place the work at hand is for; none while nothing is asked. */
	#now;
	constructor(steps, asking) {
		this.#steps = steps;
		this.#asking = asking;
		this.#asked = {
			tell: (answer) => {
				this.#tell(must(this.#now), answer);
			},
			pass: (on) => {
				this.#left.push({
					open: must(this.#now),
					on,
					place: asking.place(on)
				});
			},
			hear: (on, heard) => {
				const open = must(this.#now);
				const hears = (answer) => {
					this.#left.push({
						open,
						heard,
						answer
					});
				};
				const from = this.#from(on);
				if (!(from instanceof Open)) {
					for (const answer of from) hears(answer);
					return;
				}
				for (const answer of from.answers) hears(answer);
				from.heard ??= [];
				from.heard.push(hears);
			}
		};
	}
	/** Every answer there is. Work of the question itself hears another place, and never asks it: what it was given would not be all. */
	ask(on) {
		const known = this.#from(on);
		if (!(known instanceof Open)) return known;
		if (this.#now !== void 0) throw new Error("a question was asked again by its own work");
		for (const each of this.#left) {
			this.#now = each.open;
			if ("on" in each) this.#visit(each.open, each.on, each.place);
			else each.heard(each.answer);
		}
		this.#now = void 0;
		this.#left.length = 0;
		const { order } = this.#asking;
		for (const { place, answers } of this.#open) {
			if (order !== void 0 && answers.length > 1) answers.sort(order);
			this.#known.set(place, answers.length === 0 ? NONE : answers);
		}
		this.#open.length = 0;
		return known.answers;
	}
	#from(on) {
		const place = this.#asking.place(on);
		const known = this.#known.get(place);
		if (known !== void 0) return known;
		const open = new Open(place);
		this.#known.set(place, open);
		this.#open.push(open);
		this.#left.push({
			open,
			on,
			place
		});
		return open;
	}
	#tell(open, answer) {
		this.#steps.taken += 1;
		const { answers } = open;
		if (answers.length > 0) {
			const same = this.#asking.same ?? ((each) => each);
			if (open.told === void 0) {
				open.told = /* @__PURE__ */ new Set();
				for (const each of answers) open.told.add(same(each));
			}
			const told = same(answer);
			if (open.told.has(told)) return;
			open.told.add(told);
		}
		answers.push(answer);
		for (const heard of open.heard ?? []) heard(answer);
	}
	#visit(open, on, place) {
		if (open.isStarted) {
			open.visited ??= /* @__PURE__ */ new Set([open.place]);
			if (open.visited.has(place)) return;
			open.visited.add(place);
		}
		open.isStarted = true;
		this.#steps.taken += 1;
		const known = this.#known.get(place);
		if (known === void 0 || known instanceof Open) this.#asking.work(on, this.#asked);
		else for (const answer of known) this.#tell(open, answer);
	}
};
/** The answers of every place that has none. */
const NONE = [];
const NUMBERS = /* @__PURE__ */ new WeakMap();
let numbered = 0;
/** What tells a node or a name apart in a text, so that a place made of several things is one text. */
function markOf(it) {
	if (typeof it === "string") return it;
	const known = NUMBERS.get(it);
	if (known !== void 0) return known;
	numbered += 1;
	NUMBERS.set(it, `#${numbered}`);
	return must(NUMBERS.get(it));
}
/** What a file exports, by name. */
function exportsOf(program, scope) {
	const names = /* @__PURE__ */ new Map();
	const stars = [];
	const own = (name, local) => {
		const from = scope.names.get(local)?.from;
		names.set(name, from === void 0 ? { local } : {
			from: from.specifier,
			name: from.name
		});
	};
	for (const statement of program.body) if (statement.type === "ExportAllDeclaration") {
		const { source, exported } = statement;
		if (exported === null) stars.push(source.value);
		else names.set(exportName(exported), {
			from: source.value,
			name: "*"
		});
	} else if (statement.type === "ExportDefaultDeclaration") {
		const { declaration } = statement;
		if (declaration.type === "Identifier") own("default", declaration.name);
		else names.set("default", { local: "default" });
	} else if (statement.type === "ExportNamedDeclaration") {
		const { source, specifiers, declaration } = statement;
		for (const { local, exported } of specifiers) if (source === null) own(exportName(exported), exportName(local));
		else names.set(exportName(exported), {
			from: source.value,
			name: exportName(local)
		});
		for (const name of declaration === null ? [] : declaredNames(declaration)) own(name, name);
	}
	return {
		names,
		stars
	};
}
/** The names a statement, or one part of a `const`, declares. */
function declaredNames(declaration) {
	if (declaration.type === "VariableDeclarator") return boundNames(declaration.id);
	if (declaration.type === "VariableDeclaration") return declaration.declarations.flatMap(declaredNames);
	return "id" in declaration && declaration.id?.type === "Identifier" ? [declaration.id.name] : [];
}
/** The names a pattern binds. */
function boundNames(pattern) {
	switch (pattern.type) {
		case "Identifier": return [pattern.name];
		case "ObjectPattern": return pattern.properties.flatMap((each) => boundNames(each.type === "RestElement" ? each.argument : each.value));
		case "ArrayPattern": return pattern.elements.flatMap((each) => each === null ? [] : boundNames(each));
		case "AssignmentPattern": return boundNames(pattern.left);
		case "RestElement": return boundNames(pattern.argument);
		default: return [];
	}
}
const CLOCKS = /* @__PURE__ */ new Map([
	["Date", /* @__PURE__ */ new Set(["now"])],
	["Math", /* @__PURE__ */ new Set(["random"])],
	["performance", /* @__PURE__ */ new Set(["now"])],
	["crypto", /* @__PURE__ */ new Set([
		"randomUUID",
		"randomInt",
		"randomBytes",
		"getRandomValues"
	])]
]);
const TICKS = new Set([...CLOCKS.values()].flatMap((names) => [...names]));
const GLOBALS = /* @__PURE__ */ new Set([
	"globalThis",
	"window",
	"self"
]);
/** What a name of one of Node's modules is called where it is a global. */
function nodesOwn(specifier, name) {
	const isWhole = name === "*" || name === "default";
	switch (specifier.replace(/^node:/, "")) {
		case "crypto": return isWhole || name === "webcrypto" ? "crypto" : `crypto.${name}`;
		case "perf_hooks": return isWhole ? "globalThis" : name;
		default: return;
	}
}
const memberOf = (owner, key) => {
	if (GLOBALS.has(owner)) return key;
	return owner === "crypto.webcrypto" ? `crypto.${key}` : `${owner}.${key}`;
};
const globalsOf = (steps) => new Question(steps, {
	place: ({ node, scope }) => (node.type === "Identifier" ? scope.find(node.name) : void 0) ?? node,
	work: ({ node: written, scope }, { tell, hear }) => {
		const node = bare(written);
		if (node.type === "MemberExpression") {
			const key = keyOf$1(node.property, node.computed);
			if (key === void 0) return;
			hear({
				node: node.object,
				scope
			}, (owner) => {
				tell(memberOf(owner, key));
			});
			return;
		}
		if (node.type !== "Identifier") return;
		const bound = scope.find(node.name);
		if (bound === void 0) {
			tell(node.name);
			return;
		}
		const { kind, value, path, from } = bound;
		const own = from === void 0 ? void 0 : nodesOwn(from.specifier, from.name);
		if (own !== void 0) tell(own);
		if (kind !== "const" || value === void 0 || path === void 0) return;
		hear({
			node: value,
			scope: bound.scope
		}, (owner) => {
			tell(path.reduce(memberOf, owner));
		});
	}
});
const isClock = (name) => {
	const [owner = "", member = "", ...more] = name.split(".");
	return more.length === 0 && CLOCKS.get(owner)?.has(member) === true;
};
const isTick = (on, globals) => globals.ask(on).some(isClock);
function readsClock(node, scope, parent, globals) {
	if (node.type === "MemberExpression") return TICKS.has(keyOf$1(node.property, node.computed)) && isTick({
		node,
		scope
	}, globals);
	if (node.type === "Identifier") {
		const { from, path } = scope.find(node.name) ?? {};
		return (TICKS.has(from?.name) || TICKS.has(path?.at(-1))) && isRead(node, parent) && isTick({
			node,
			scope
		}, globals);
	}
	return (node.type === "NewExpression" || node.type === "CallExpression") && node.arguments.length === 0 && (node.callee.type !== "MemberExpression" || keyOf$1(node.callee.property, node.callee.computed) === "Date") && globals.ask({
		node: node.callee,
		scope
	}).includes("Date");
}
/** The name a member stands on, and the keys that lead from it, each with whether it is worked out as the program runs. */
function targetOf(written) {
	const keys = [];
	let root = bare(written);
	while (root.type === "MemberExpression") {
		keys.unshift(root);
		root = bare(root.object);
	}
	return {
		root,
		keys
	};
}
/** `value` under the keys that lead to it: `{ where: { title: value } }`. */
function under(keys, value) {
	const { start, end } = value;
	return keys.reduceRight((inner, { property, computed }) => ({
		type: "ObjectExpression",
		start,
		end,
		properties: [{
			type: "Property",
			kind: "init",
			key: property,
			value: inner,
			method: false,
			shorthand: false,
			computed,
			start,
			end
		}]
	}), value);
}
const ADDS = /* @__PURE__ */ new Set(["push", "unshift"]);
/** Writes down, at each name an assignment or a call may change, what that does to it. */
function noteChanges(node, scope, globals) {
	const note = (to, does, value) => {
		const { root, keys } = targetOf(to);
		const change = {
			does: keys.length > 0 ? "lay" : does,
			scope,
			node: under(keys, value)
		};
		nameAt(root, scope)?.changes.push(change);
	};
	if (node.type === "AssignmentExpression") {
		const { left, operator, right } = node;
		if (left.type !== "ObjectPattern" && left.type !== "ArrayPattern") {
			note(left, operator === "+=" ? "add" : "set", right);
			return;
		}
		for (const name of boundNames(left)) scope.find(name)?.changes.push({
			does: "set",
			scope,
			node: left
		});
		return;
	}
	if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
	const callee = bare(node.callee);
	const method = callee.type === "MemberExpression" ? keyOf$1(callee.property, callee.computed) : "";
	if (callee.type === "MemberExpression" && ADDS.has(method ?? "")) for (const each of node.arguments) note(callee.object, "add", each.type === "SpreadElement" ? each.argument : each);
	if (method === "assign" && globals.ask({
		node: callee,
		scope
	}).includes("Object.assign")) noteLaid(node, scope);
	for (const [argument, each] of node.arguments.entries()) {
		const given = bare(each);
		if (given.type !== "Identifier") continue;
		nameAt(given, scope)?.changes.push({
			does: "give",
			scope,
			call: node,
			argument
		});
	}
}
/** `Object.assign(target, …)`: each argument after the first lies over it. */
function noteLaid(call, scope) {
	const [target, ...laid] = call.arguments;
	if (target === void 0) return;
	const { root, keys } = targetOf(target);
	for (const each of laid) {
		const value = under(keys, each.type === "SpreadElement" ? each.argument : each);
		nameAt(root, scope)?.changes.push({
			does: "lay",
			scope,
			node: value
		});
	}
}
function nameAt(node, scope) {
	if (node.type === "ThisExpression") return scope.find("this");
	return node.type === "Identifier" ? scope.find(node.name) : void 0;
}
const mayBeSql = (text) => DIALECTS.some((each) => readsAsSql(text, each));
/** Opens one file; none where it does not parse. */
function opened(parser, file, text, steps) {
	const program = parser.parse(file, text);
	if (program === void 0) return void 0;
	const top = topScope(program);
	const written = [];
	const clock = [];
	const computed = [];
	const globals = globalsOf(steps);
	const read = /* @__PURE__ */ new Set();
	const typesImport = /\bimport\s*[(/]/.test(text);
	const words = /* @__PURE__ */ new Set();
	const choose = (of) => {
		words.add("[]").add(`${of ?? ""}[]`);
	};
	const handed = [];
	const calls = [];
	let holdsSql = false;
	const typeImports = (node) => {
		if (node.type === "TSImportType") written.push({
			specifier: node.source.value,
			runtime: false,
			typed: true,
			names: [],
			line: lineAt(text, node.start)
		});
		for (const child of parser.childrenOf(node)) typeImports(child);
	};
	const loaded = (node, source) => {
		const specifier = source === void 0 ? void 0 : keyOf$1(source, true);
		const line = lineAt(text, node.start);
		if (specifier === void 0) computed.push({
			text: said(node),
			line
		});
		else written.push({
			specifier,
			runtime: true,
			typed: false,
			names: [{
				name: "*",
				runtime: true
			}],
			line
		});
	};
	const called = (node, scope) => {
		if (node.arguments.length > 0) calls.push({
			scope,
			call: node
		});
		if (node.type === "NewExpression") return;
		const callee = bare(node.callee);
		const [first] = node.arguments;
		if (callee.type === "Identifier") {
			words.add(callee.name);
			if (callee.name === "require") loaded(node, first);
		} else if (callee.type === "MemberExpression") {
			const method = keyOf$1(callee.property, callee.computed) ?? "";
			if (!HANDS_TO.has(method)) return;
			for (const each of node.arguments) handed.push({
				scope,
				node: each,
				method,
				of: callee.object
			});
		}
	};
	walk(parser, program, top, (node, scope, around) => {
		if (isType(node)) {
			if (typesImport) typeImports(node);
			return;
		}
		noteChanges(node, scope, globals);
		switch (node.type) {
			case "MemberExpression": {
				const key = keyOf$1(node.property, node.computed);
				if (key === void 0) choose(calledName(node.object, scope));
				else words.add(key);
				break;
			}
			case "Property":
				if (around.at(-1)?.type === "ObjectPattern") {
					const key = keyOf$1(node.key, node.computed);
					if (key === void 0) choose(void 0);
					else words.add(key);
				}
				return;
			case "Literal":
				holdsSql ||= typeof node.value === "string" && mayBeSql(node.value);
				return;
			case "TemplateElement":
				holdsSql ||= mayBeSql(node.value.cooked ?? node.value.raw);
				return;
			case "TaggedTemplateExpression":
				holdsSql = true;
				if (node.tag.type === "Identifier") words.add(node.tag.name);
				return;
			case "Identifier":
			case "JSXIdentifier": {
				const parent = around.at(-1);
				const found = scope.find(node.name);
				if (found?.kind === "import" && isRead(node, parent) && !isErasedExport(parent, around)) read.add(found);
				break;
			}
			case "ImportExpression":
				loaded(node, node.source);
				return;
			case "CallExpression":
			case "NewExpression":
				called(node, scope);
				break;
			case "TSExternalModuleReference":
				loaded(node, node.expression);
				return;
		}
		if (readsClock(node, scope, around.at(-1), globals)) clock.push({
			text: said(node),
			line: lineAt(text, node.start)
		});
	});
	for (const statement of program.body) {
		const line = () => lineAt(text, statement.start);
		if (statement.type === "ImportDeclaration") {
			const whole = statement.importKind === "type";
			const names = statement.specifiers.map((taken) => {
				const bound = top.names.get(taken.local.name);
				const typed = taken.type === "ImportSpecifier" && taken.importKind === "type";
				return {
					name: takenName(taken),
					runtime: !whole && !typed && bound !== void 0 && read.has(bound)
				};
			});
			written.push({
				specifier: statement.source.value,
				runtime: !whole && (names.length === 0 || names.some(({ runtime }) => runtime)),
				typed: whole,
				names,
				line: line()
			});
		} else if (statement.type === "ExportAllDeclaration") {
			const runtime = statement.exportKind !== "type";
			const names = [{
				name: "*",
				runtime
			}];
			const { value: specifier } = statement.source;
			written.push({
				specifier,
				runtime,
				typed: !runtime,
				names,
				line: line()
			});
		} else if (statement.type === "ExportNamedDeclaration" && statement.source !== null) {
			const names = statement.specifiers.map(({ local, exportKind }) => ({
				name: exportName(local),
				runtime: statement.exportKind !== "type" && exportKind !== "type"
			}));
			const { value: specifier } = statement.source;
			written.push({
				specifier,
				runtime: names.some(({ runtime }) => runtime),
				typed: statement.exportKind === "type",
				names,
				line: line()
			});
			for (const { name, runtime } of names) if (runtime && isClock(nodesOwn(specifier, name) ?? "")) clock.push({
				text: name,
				line: line()
			});
		}
	}
	for (const { names } of written) for (const { name } of names) words.add(name);
	return {
		module: {
			file,
			text,
			program,
			top,
			handed,
			calls
		},
		facts: {
			written,
			exports: exportsOf(program, top),
			directives: program.body.flatMap((each) => each.type === "ExpressionStatement" && "directive" in each && each.directive !== null ? [each.directive] : []),
			clock,
			computed,
			words,
			holdsSql
		}
	};
}
/** `export type { X }`, `export { type X }`, and a name taken straight from another module. */
function isErasedExport(parent, around) {
	if (parent?.type !== "ExportSpecifier") return false;
	const statement = around.at(-2);
	return parent.exportKind === "type" || statement?.type === "ExportNamedDeclaration" && (statement.exportKind === "type" || statement.source !== null);
}
// architecture/declarations.ts
const spanOf = (names, { start, end }) => ({
	names,
	start,
	end,
	uses: new Array()
});
function declarationsOf(parser, { program, top }) {
	const declarations = program.body.flatMap((statement) => {
		const isDefault = statement.type === "ExportDefaultDeclaration";
		const declared = (isDefault || statement.type === "ExportNamedDeclaration") && statement.declaration !== null ? statement.declaration : statement;
		return (declared.type === "VariableDeclaration" ? declared.declarations : [declared]).map((part) => spanOf([...isDefault ? ["default"] : [], ...declaredNames(part)], part));
	});
	for (const { name, changes } of top.names.values()) for (const each of changes) if (each.does !== "give") declarations.push(spanOf([name], each.node));
	walk(parser, program, top, (node, scope, around) => {
		if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
		const parent = around.at(-1);
		const binding = scope.find(node.name);
		if (binding?.scope !== top || !isRead(node, parent)) return;
		const member = binding.from?.name === "*" && parent?.type === "MemberExpression" ? keyOf$1(parent.property, parent.computed) : void 0;
		const used = binding.from === void 0 ? { local: node.name } : {
			specifier: binding.from.specifier,
			name: member ?? binding.from.name
		};
		for (const { start, end, uses } of declarations) if (start <= node.start && node.start < end) uses.push(used);
	});
	return declarations;
}
/** A name of a file of the repository; each of its names where the whole file is taken. */
function declaredAs(graph, declared) {
	if (declared === void 0 || "package" in declared) return [];
	const { file, name } = declared;
	return name === "*" ? graph.exported(file).flatMap((each) => declaredAs(graph, graph.declaring(file, each))) : [declared];
}
function valuesTaken(graph, edge) {
	return edge.names.filter(({ runtime }) => runtime).flatMap(({ name: taken }) => declaredAs(graph, taken === "*" ? {
		file: edge.to,
		name: taken
	} : graph.declaring(edge.to, taken)).map((declared) => ({
		...declared,
		taken: taken === "*" ? declared.name : taken
	})));
}
/**
* Answers, for a name declared in one of these files, with the names that lead
* from it to the one that holds the write, itself first; none where it leads to none.
*/
function writersAmong(declarations, uses, graph) {
	const writes = grouped(uses.filter(({ does }) => does === "write"), ({ from }) => from, ({ at }) => at);
	const labels = /* @__PURE__ */ new Map();
	const id = (file, name) => {
		const key = `${file}\n${name}`;
		labels.set(key, name);
		return key;
	};
	const links = /* @__PURE__ */ new Map();
	const writers = /* @__PURE__ */ new Set();
	for (const [file, declared] of declarations) for (const { names, start, end, uses: used } of declared) {
		const to = used.flatMap((each) => "local" in each ? [id(file, each.local)] : declaredAs(graph, graph.taken(file, each.specifier, each.name)).map((found) => id(found.file, found.name)));
		const isWriter = writes.get(file)?.some((at) => start <= at && at < end) === true;
		for (const name of names) {
			const key = id(file, name);
			links.set(key, [...links.get(key) ?? [], ...to]);
			if (isWriter) writers.add(key);
		}
	}
	const within = reaching(links, writers);
	return (file, name) => {
		const start = `${file}\n${name}`;
		if (writers.has(start)) return [name];
		const [chain] = chains(links, start, writers, within);
		return chain?.map((key) => must(labels.get(key)));
	};
}
// architecture/imports.ts
/** The file each import lands on: the graph every rule but the ones on tables is judged over. */
const SOURCES = [
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".d.ts"
];
const SOURCE = /\.[cm]?[jt]sx?$/;
const CANDIDATES = [
	"",
	...SOURCES,
	...SOURCES.map((each) => `/index${each}`)
];
/** What TypeScript reads for a specifier that names the file the compiler would write. */
const WRITTEN_AS = [
	[/\.js$/, [
		".ts",
		".tsx",
		".d.ts"
	]],
	[/\.jsx$/, [".tsx"]],
	[/\.mjs$/, [".mts", ".d.mts"]],
	[/\.cjs$/, [".cts", ".d.cts"]]
];
const PACKAGE = /^(?:@[a-z0-9-][a-z0-9._~-]*\/)?[a-z0-9-][a-z0-9._~-]*(?:\/.*)?$/i;
/** Node's modules that may be named without `node:`. A list of our own, since Bun's holds more than Node's does. */
const NODE_MODULES = new Set("assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl stream stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 vm wasi worker_threads zlib".split(" "));
/** The one name of a module of Node's that may be named with `node:` or without; any other package's own. */
const packageName = (written) => NODE_MODULES.has(written) ? `node:${written}` : written;
const isSource = (path) => SOURCE.test(path);
/** How the repository's specifiers are read, from its `tsconfig`. */
function resolver(parser, tsconfig, files, read) {
	const { aliases, baseUrl } = aliasesOf(parser, tsconfig, read, []);
	const found = /* @__PURE__ */ new Map();
	const fileAt = (path) => {
		if (found.has(path)) return found.get(path);
		const answer = lookUp(path, files);
		found.set(path, answer);
		return answer;
	};
	return (from, written) => {
		const specifier = written.replace(/[?#].*$/, "") || written;
		if (specifier.startsWith(".")) return fileAt(posix.join(posix.dirname(from), specifier)) ?? { missing: written };
		const known = packageName(specifier);
		if (/^(?:node|bun):/.test(known)) return { package: known };
		for (const { before, after, to } of aliases) {
			if (!(after === void 0 ? specifier === before : specifier.startsWith(before) && specifier.endsWith(after) && specifier.length >= before.length + after.length)) continue;
			const star = specifier.slice(before.length, specifier.length - (after ?? "").length);
			for (const each of to) {
				const answer = fileAt(posix.normalize(each.replace("*", star)));
				if (answer !== void 0) return answer;
			}
			if (before !== "" || after === void 0) return { missing: written };
		}
		const based = baseUrl === void 0 ? void 0 : fileAt(posix.join(baseUrl, specifier));
		if (based !== void 0) return based;
		return PACKAGE.test(specifier) ? { package: specifier } : { missing: written };
	};
}
function lookUp(path, files) {
	for (const [written, sources] of WRITTEN_AS) {
		if (!written.test(path) || files.has(path)) continue;
		const source = sources.find((each) => files.has(path.replace(written, each)));
		if (source !== void 0) return { file: path.replace(written, source) };
	}
	for (const candidate of CANDIDATES) {
		const at = path === "." ? candidate.slice(1) : path + candidate;
		if (files.has(at)) return isSource(at) ? { file: at } : { asset: at };
	}
}
/** A JSON file with comments and trailing commas, which are both legal in a `tsconfig`, read as the literal it is. */
function readJson(parser, path, text) {
	const statement = parser.parse("json.ts", `(${text}\n)`)?.body[0];
	const value = statement?.type === "ExpressionStatement" ? literal(statement.expression) : void 0;
	if (value === void 0) throw new Unable(`${path} is not JSON this check can read`);
	return value;
}
function literal(node) {
	if (node.type === "Literal") return typeof node.value === "object" || typeof node.value === "bigint" ? null : node.value;
	if (node.type === "UnaryExpression" && node.operator === "-") {
		const value = literal(node.argument);
		return typeof value === "number" ? -value : void 0;
	}
	if (node.type === "ArrayExpression") {
		const values = node.elements.map((each) => each === null ? void 0 : literal(each));
		return values.every((each) => each !== void 0) ? values : void 0;
	}
	if (node.type !== "ObjectExpression") return void 0;
	const read = {};
	for (const property of node.properties) {
		if (property.type === "SpreadElement") return void 0;
		const key = keyOf$1(property.key, property.computed);
		const value = literal(property.value);
		if (key === void 0 || value === void 0) return void 0;
		read[key] = value;
	}
	return read;
}
function field(value, key) {
	return typeof value === "object" && value !== null && !Array.isArray(value) && key in value ? Object.entries(value).find(([name]) => name === key)?.[1] : void 0;
}
function strings(value) {
	return (Array.isArray(value) ? value : [value]).filter((each) => typeof each === "string");
}
/** The `paths` of a config, or of the configs it extends where it names none itself. */
function aliasesOf(parser, tsconfig, read, through) {
	const text = read(tsconfig);
	if (text === void 0) throw new Unable(`the aliases are read from ${tsconfig}, which is not in the repository${through.length === 0 ? "" : `, though ${through.at(-1) ?? ""} extends it`}`);
	const config = readJson(parser, tsconfig, text);
	const options = field(config, "compilerOptions");
	const folder = posix.dirname(tsconfig);
	const base = field(options, "baseUrl");
	const baseUrl = typeof base === "string" ? posix.join(folder, base) : void 0;
	const paths = field(options, "paths");
	if (typeof paths === "object" && paths !== null) {
		const from = baseUrl ?? folder;
		return {
			baseUrl,
			aliases: Object.entries(paths).map(([pattern, to]) => {
				const star = pattern.indexOf("*");
				return {
					before: star === -1 ? pattern : pattern.slice(0, star),
					after: star === -1 ? void 0 : pattern.slice(star + 1),
					to: strings(to).map((each) => posix.join(from, each))
				};
			}).toSorted((a, b) => Number(a.after !== void 0) - Number(b.after !== void 0) || b.before.length - a.before.length)
		};
	}
	const inherited = strings(field(config, "extends")).filter((each) => each.startsWith(".")).map((each) => posix.join(folder, each.endsWith(".json") ? each : `${each}.json`)).filter((each) => each !== tsconfig && !through.includes(each)).map((each) => aliasesOf(parser, each, read, [...through, tsconfig])).findLast(({ aliases }) => aliases.length > 0);
	return {
		aliases: inherited?.aliases ?? [],
		baseUrl: baseUrl ?? inherited?.baseUrl
	};
}
/**
* Whether the compiler leaves an import standing when nothing of it is used, or
* its types alone: `verbatimModuleSyntax`, from the config or the last of those
* it extends that says so. `read` answers for the installed packages too, since
* a shared config is where a repository often has it from.
*/
function keepsImports(parser, tsconfig, read) {
	const saidBy = (path, through) => {
		const text = read(path);
		if (text === void 0 || through.includes(path)) return void 0;
		const config = readJson(parser, path, text);
		const said = field(field(config, "compilerOptions"), "verbatimModuleSyntax");
		if (typeof said === "boolean") return said;
		return strings(field(config, "extends")).map((each) => {
			const base = each.startsWith(".") ? posix.join(posix.dirname(path), each) : posix.join("node_modules", each);
			const at = [
				base,
				`${base}.json`,
				`${base}/tsconfig.json`
			].find((candidate) => read(candidate) !== void 0);
			if (at === void 0) throw new Unable(`${path} extends ${each}, which is not here: install the packages first`);
			return saidBy(at, [...through, path]);
		}).findLast((each) => each !== void 0);
	};
	return saidBy(tsconfig, []) ?? false;
}
/** Two statements that name one module, as one import: there at run time when either is, at the line of the first that is. */
function together(known, next) {
	if (known === void 0 || next.runtime && !known.runtime) return next;
	return known;
}
/** Lands every import on its file. */
function graphOf(facts, resolve) {
	const edges = /* @__PURE__ */ new Map();
	const packages = /* @__PURE__ */ new Map();
	const missing = [];
	for (const [from, { written }] of facts) for (const { specifier, runtime, names, line } of written) {
		const to = resolve(from, specifier);
		if ("asset" in to) continue;
		if ("missing" in to) {
			missing.push({
				from,
				text: to.missing,
				line
			});
			continue;
		}
		const target = "file" in to ? to.file : to.package;
		const key = `${from}\n${target}`;
		if ("package" in to) {
			packages.set(key, together(packages.get(key), {
				from,
				package: target,
				runtime,
				line
			}));
			continue;
		}
		const known = edges.get(key);
		edges.set(key, {
			...together(known, {
				from,
				to: target,
				runtime,
				names,
				line
			}),
			names: [...known?.names ?? [], ...names]
		});
	}
	return {
		edges: [...edges.values()],
		packages: [...packages.values()],
		missing,
		...follower(facts, resolve)
	};
}
function follower(facts, resolve) {
	const taken = (from, specifier, name, seen = /* @__PURE__ */ new Set()) => {
		const to = resolve(from, specifier);
		if ("package" in to) return {
			package: to.package,
			name
		};
		if (!("file" in to)) return void 0;
		return name === "*" ? {
			file: to.file,
			name
		} : declaring(to.file, name, seen);
	};
	const declaring = (file, name, seen) => {
		const exports = facts.get(file)?.exports;
		const key = `${file}\n${name}`;
		if (exports === void 0 || seen.has(key)) return void 0;
		seen.add(key);
		const known = exports.names.get(name);
		if (known !== void 0 && "local" in known) return {
			file,
			name: known.local
		};
		if (known !== void 0) return taken(file, known.from, known.name, seen);
		if (name === "default") return void 0;
		const found = exports.stars.map((star) => taken(file, star, name, seen)).filter((each) => each !== void 0);
		return found.find((each) => "file" in each) ?? found[0];
	};
	const exported = (file, seen = /* @__PURE__ */ new Set()) => {
		const exports = facts.get(file)?.exports;
		if (exports === void 0 || seen.has(file)) return [];
		seen.add(file);
		const starred = exports.stars.flatMap((star) => {
			const to = resolve(file, star);
			return "file" in to ? exported(to.file, seen).filter((name) => name !== "default") : [];
		});
		return [.../* @__PURE__ */ new Set([...exports.names.keys(), ...starred])];
	};
	return {
		declaring: (file, name) => declaring(file, name, /* @__PURE__ */ new Set()),
		taken: (from, specifier, name) => taken(from, specifier, name),
		fileOf: (from, specifier) => {
			const to = resolve(from, specifier);
			return "file" in to ? to.file : void 0;
		},
		exported: (file) => exported(file)
	};
}
// architecture/import-rules.ts
/**
* Which file may import which, and what a chain of imports may reach at run
* time. Nothing here opens a file.
*/
function importRules(facts) {
	const { findings, errors } = judgeImports(facts);
	return {
		findings: [
			...findings,
			...judgePure(facts),
			...judgeCircles(facts),
			...judgeReserved(facts),
			...judgeUnreachable(facts),
			...judgeReading(facts)
		],
		errors: [
			...errors,
			...deadStarts(facts),
			...deadEnds(facts)
		]
	};
}
const LAYERS_BELOW = {
	doors: [
		"doors",
		"steps",
		"store",
		"client",
		"rules",
		"tables",
		"model"
	],
	steps: [
		"steps",
		"store",
		"client",
		"rules",
		"tables",
		"model"
	],
	store: [
		"store",
		"rules",
		"tables",
		"model"
	],
	client: [
		"client",
		"rules",
		"tables",
		"model"
	],
	rules: [
		"rules",
		"tables",
		"model"
	],
	tables: ["tables", "model"],
	model: ["model"],
	queries: [
		"queries",
		"doors",
		"rules",
		"model"
	],
	screens: [
		"screens",
		"queries",
		"rules",
		"model"
	],
	index: [
		"index",
		"steps",
		"store",
		"client",
		"rules",
		"tables",
		"model"
	],
	server: [
		"server",
		"index",
		"steps",
		"store",
		"client",
		"rules",
		"tables",
		"model"
	]
};
function judgeImports({ map, places, graph }) {
	const findings = [];
	const joints = (map.joints ?? []).map(({ file, may }) => ({
		file: slashed(file),
		may,
		lifts: matcher([may]),
		used: false
	}));
	for (const edge of graph.edges) {
		const from = places.get(edge.from);
		const to = places.get(edge.to);
		if (from === void 0 || to === void 0 || to.in === "test" || to.in === "outside") continue;
		for (const refusal of refusalsOf(map, from, to, edge)) {
			const lifting = refusal.rule === "base" ? joints.filter(({ file, lifts }) => file === edge.from && lifts(edge.to)) : [];
			for (const joint of lifting) joint.used = true;
			if (lifting.length > 0) continue;
			findings.push({
				...refusal,
				from: edge.from,
				to: edge.to,
				line: edge.line
			});
		}
	}
	return {
		findings,
		errors: joints.filter(({ used }) => !used).map(({ file, may }) => ({
			file,
			message: `the joint of \`${file}\` with \`${may}\` lifts nothing: a joint is a file of the base with an import the base may not have, so take it out of \`joints\``
		}))
	};
}
function refusalsOf(map, from, to, edge) {
	if (from.in === "base") {
		if (to.in === "base") return [];
		return [{
			rule: "base",
			why: `the base imports ${named(to)}, and the base is what everything else stands on`,
			fix: "hand the base what it needs as an argument, or move the file that needs it out of the base"
		}];
	}
	if (from.in === "wiring") return [];
	if (to.in === "wiring") return [{
		rule: "wiring",
		why: "only the wiring imports the wiring, which puts the subjects together and is known to none of them",
		fix: "take what is needed from the file the wiring takes it from, or have the wiring hand it over"
	}];
	if (to.in === "pages") return from.in === "pages" ? [] : [{
		rule: "pages",
		why: "a page is imported by pages and the wiring alone",
		fix: "move what both need out of the page, into the subject it belongs to"
	}];
	if (to.in !== "subject") return [];
	if (from.in === "subject" && from.subject === to.subject) return inside(from, to, edge);
	return across(map, from, to);
}
const named = (place) => place.in === "subject" ? `the subject ${place.subject}` : `the ${place.in}`;
/** An import between two files of one subject. */
function inside(from, to, edge) {
	if (from.part === void 0 || to.part === void 0) return [];
	if (to.part === "doors" && !LAYERS_BELOW[from.part].includes("doors")) return [door(from, to)];
	if (from.part === "rules" && to.part === "tables" && edge.runtime) return [{
		rule: "layer",
		why: "rules take only types of tables, so that a rule is called without a database",
		fix: "write the import as `import type`, or hand the rule the value it needs"
	}];
	if (LAYERS_BELOW[from.part].includes(to.part)) return [];
	const below = LAYERS_BELOW[from.part].filter((part) => part !== from.part);
	return [{
		rule: "layer",
		why: `${from.part} may use ${below.length === 0 ? "nothing but itself" : below.join(", ")} of its own subject, and this is ${to.part}`,
		fix: "move the code to the layer that may use it, or have the layer above fetch the value and hand it down"
	}];
}
/** The parts a browser loads. */
const IN_BROWSER = /* @__PURE__ */ new Set(["screens", "queries"]);
function door(from, to) {
	const asks = from.in === "pages" || from.in === "subject" && from.part !== void 0 && IN_BROWSER.has(from.part);
	return {
		rule: "door",
		why: `a door of ${to.subject} is imported by the wiring, its other doors and its queries alone`,
		fix: asks ? `ask through the queries of ${to.subject}, and have them call this door where they do not yet` : "call the step the door calls, through the subject's front where the caller is another subject"
	};
}
/** The fronts a browser loads, each with the parts of another subject that may import it. */
const BROWSER_FRONTS = /* @__PURE__ */ new Map([["screens", /* @__PURE__ */ new Set(["screens"])], ["queries", /* @__PURE__ */ new Set(["queries", "screens"])]]);
/** An import that lands in another subject. */
function across(map, from, to) {
	const refusals = [];
	if (from.in === "subject" && map.subjects[from.subject]?.uses.includes(to.subject) !== true) refusals.push({
		rule: "order",
		why: `the subject ${from.subject} does not name ${to.subject} in its \`uses\``,
		fix: `leave ${to.subject} out of ${from.subject}, or add it to \`uses\` where that is the direction the two were meant to have`
	});
	if (to.part === "doors") return [...refusals, door(from, to)];
	if (!to.open) refusals.push({
		rule: "front",
		why: `this file is no front of ${to.subject}`,
		fix: `import it from ${to.subject}'s front, and have the front hand it out where it does not yet`
	});
	else if (from.in === "subject" && from.part !== void 0 && to.part !== void 0) {
		const { part } = to;
		const readers = BROWSER_FRONTS.get(part);
		if (readers !== void 0 && !readers.has(from.part)) refusals.push({
			rule: "front",
			why: `the ${part} of ${to.subject} are for pages and for other subjects' ${[...readers].join(" and ")}, and this is ${from.part}`,
			fix: `import it there, or take what is ${part === "screens" ? "no component" : "no question to the server"} from the subject's index or server`
		});
	}
	return refusals;
}
const REACHES_OUT = /* @__PURE__ */ new Set([
	"queries",
	"doors",
	"steps",
	"store",
	"client"
]);
function judgePure(facts) {
	const isPure = (file) => {
		const place = facts.places.get(file);
		return place?.in === "subject" && (place.part === "rules" || place.part === "model");
	};
	return [
		...[...facts.modules].flatMap(([from, { clock }]) => (isPure(from) ? clock : []).map(({ text, line }) => ({
			rule: "pure",
			from,
			to: text,
			line,
			why: "a rule answers the same for the same facts, and this reads the clock or chance",
			fix: "take the time or the drawn value as an argument"
		}))),
		...[...reservedImports(facts.map, facts.graph)].filter(({ from }) => isPure(from)).map(({ target, from, to, line }) => ({
			rule: "pure",
			from,
			to,
			line,
			why: `a rule reads nothing, and \`${spelled(target)}\` is reserved: ${target.why}`,
			fix: "have a step fetch the value and hand it to the rule"
		})),
		...facts.graph.edges.filter(({ from, runtime }) => runtime && isPure(from)).flatMap((edge) => namesReachingOut(facts, edge))
	];
}
/** The names a rule takes from another subject's front that are declared where that subject reaches out. */
function namesReachingOut({ places, graph }, edge) {
	const from = places.get(edge.from);
	const to = places.get(edge.to);
	if (from?.in !== "subject" || to?.in !== "subject" || to.subject === from.subject) return [];
	return valuesTaken(graph, edge).flatMap(({ taken, file }) => {
		const place = places.get(file);
		if (place?.in !== "subject" || place.part === void 0) return [];
		if (!REACHES_OUT.has(place.part)) return [];
		return [{
			rule: "pure",
			from: edge.from,
			to: edge.to,
			line: edge.line,
			why: `a rule reads nothing, and \`${taken}\` is declared in ${file}, in ${place.part} of ${place.subject}`,
			fix: "have a step call it and hand the rule the answer"
		}];
	});
}
const spelled = (target) => slashed("file" in target ? target.file : target.package);
/** Whether a package as it is imported is the one a target names, or a part of it. */
function isPackage(target, imported) {
	if (target === "node:*") return imported.startsWith("node:");
	const name = packageName(target);
	return imported === name || imported.startsWith(`${name}/`);
}
function* reservedImports(map, graph) {
	for (const target of map.reserved ?? []) {
		const edges = "file" in target ? graph.edges : graph.packages;
		const isTarget = matcher("file" in target ? [target.file] : []);
		for (const edge of edges) {
			if (!edge.runtime) continue;
			const to = "to" in edge ? edge.to : edge.package;
			if ("file" in target ? isTarget(to) : isPackage(target.package, to)) yield {
				target,
				from: edge.from,
				to,
				line: edge.line
			};
		}
	}
}
function judgeReserved({ map, places, graph }) {
	const allowed = new Map((map.reserved ?? []).map((target) => [target, matcher(target.by)]));
	const findings = [];
	for (const { target, from, to, line } of reservedImports(map, graph)) {
		if (allowed.get(target)?.(from) === true || isJudgedNeitherWay(places.get(to))) continue;
		findings.push({
			rule: "reserved",
			from,
			to,
			line,
			why: `only ${target.by.map((each) => `\`${each}\``).join(", ")} may import this as a value: ${target.why}`,
			fix: "take what is needed from one of those files, or import the type alone"
		});
	}
	return findings;
}
const isJudgedNeitherWay = (place) => place?.in === "test" || place?.in === "outside";
/** Each file with those it loads as the program runs. */
function linksOf({ graph, places }) {
	return grouped(graph.edges.filter(({ to, runtime }) => runtime && !isJudgedNeitherWay(places.get(to))), ({ from }) => from, ({ to }) => to);
}
function judgeCircles(facts) {
	const circle = circles(linksOf(facts));
	return facts.graph.edges.filter(({ from, to, runtime }) => runtime && circle.has(from) && circle.get(from) === circle.get(to)).map(({ from, to, line }) => ({
		rule: "circle",
		from,
		to,
		line,
		why: "each of these two files loads the other, straight or through others",
		fix: "move what both need into a file neither imports back, or hand it over as an argument"
	}));
}
function filesOf({ modules }, which) {
	const files = [...modules.keys()];
	return "files" in which ? files.filter(matcher(which.files)) : files.filter((file) => modules.get(file)?.directives.includes(which.directive));
}
/** The links with none that arrives at one of `ends`. */
function endingAt(links, ends) {
	if (ends.size === 0) return links;
	return new Map([...links].map(([from, tos]) => [from, tos.filter((to) => !ends.has(to))]));
}
const endsOf = (facts, endsAt) => new Set(endsAt === void 0 ? [] : filesOf(facts, endsAt));
/** Answers the chains from some files to some targets that pass none of `ends`, over links that are made once. */
function reachOver(loads) {
	const { graph, modules } = loads;
	const links = linksOf(loads);
	for (const { from, package: name, runtime } of graph.packages) {
		if (!runtime) continue;
		const known = links.get(from);
		if (known === void 0) links.set(from, [name]);
		else known.push(name);
	}
	const packages = [...new Set(graph.packages.map(({ package: name }) => name))];
	const files = [...modules.keys()];
	return (starts, to, ends = /* @__PURE__ */ new Set()) => {
		const targets = new Set(to.flatMap((target) => "file" in target ? files.filter(matcher([target.file])) : packages.filter((name) => isPackage(target.package, name))));
		const open = endingAt(links, ends);
		const within = reaching(open, targets);
		return starts.flatMap((start) => chains(open, start, targets, within).map((chain) => {
			const next = nth(chain, 1);
			const first = [...graph.edges, ...graph.packages].find((edge) => edge.from === start && next === ("to" in edge ? edge.to : edge.package));
			return {
				start,
				to: nth(chain, chain.length - 1),
				line: must(first).line,
				chain: chain.join(" -> ")
			};
		}));
	};
}
const BREAK_THE_CHAIN = "break the chain at the import that does not belong in it, or take its type alone";
function judgeUnreachable(facts) {
	const { unreachable = [] } = facts.map;
	if (unreachable.length === 0) return [];
	const reach = reachOver(facts);
	return unreachable.flatMap(({ from, to, endsAt, why }) => reach(filesOf(facts, from), to, endsOf(facts, endsAt)).map(({ start, chain, ...end }) => ({
		rule: "unreachable",
		from: start,
		...end,
		why: `${why}; it is reached by ${chain}`,
		fix: `${BREAK_THE_CHAIN}; where a compiler puts a call to the server in an import's place, name the file it imports in \`endsAt\``
	})));
}
function deadStarts(facts) {
	return (facts.map.unreachable ?? []).flatMap(({ from }) => "directive" in from && filesOf(facts, from).length === 0 ? [{ message: `\`unreachable\` starts at the files with the directive "${from.directive}", and no file has it: correct it or take it out` }] : []);
}
/** Each end of a chain that no chain meets. A pattern that matches no file, and a start that is no file, are errors of their own. */
function deadEnds(facts) {
	return (facts.map.unreachable ?? []).flatMap(({ from, endsAt }) => {
		const starts = filesOf(facts, from);
		if (endsAt === void 0 || starts.length === 0) return [];
		const links = linksOf(facts);
		const ends = endsOf(facts, endsAt);
		const open = endingAt(links, ends);
		const walked = new Set(starts);
		for (const file of walked) for (const to of open.get(file) ?? []) walked.add(to);
		const met = new Set([...walked].flatMap((file) => links.get(file) ?? []));
		const unmet = (files) => [...files].every((file) => !met.has(file));
		if ("directive" in endsAt) return unmet(ends) ? [deadEnd(`the files with the directive "${endsAt.directive}"`)] : [];
		return endsAt.files.flatMap((pattern) => {
			const files = [...ends].filter(matcher([pattern]));
			return files.length > 0 && unmet(files) ? [deadEnd(`\`${pattern}\``)] : [];
		});
	});
}
const deadEnd = (where) => ({ message: `\`unreachable\` ends a chain at ${where}, and no chain from its \`from\` meets one: correct it or take it out` });
function judgeReading({ places, modules, graph, unparsed }) {
	return [
		...unparsed.map((from) => unread({
			from,
			line: 1,
			text: "the whole file"
		}, "this file does not parse, so nothing in it was judged", "correct its syntax")),
		...graph.missing.map((each) => unread(each, "this import lands on no file git tracks, so what it brings in was not judged", "correct the path, or add the file to git")),
		...[...modules].flatMap(([from, { computed }]) => computed.map((each) => unread({
			from,
			...each
		}, "the module this loads is worked out as the program runs, so it was not judged", "write the module's path as plain text, one import for each"))),
		...graph.edges.filter(({ to }) => isJudgedNeitherWay(places.get(to))).map(({ from, to, line }) => unread({
			from,
			line,
			text: to
		}, `this file is ${places.get(to)?.in === "test" ? "one of the `tests`" : "`outside`"} in the map, so what it brings in was not judged`, "give the file a place in the map, or do without the import"))
	];
}
export { filesAt as A, unread as B, HANDS_OUT as C, libraryOf as D, ON_MYSQL as E, reaching as F, plural as G, byCodeUnit as H, RULES as I, report as K, capital as L, trackedFiles as M, chains as N, baseOf as O, grouped as P, lineOf as R, keyOf as S, LIBRARIES as T, isObject as U, DEPENDENCY_FIELDS as V, notice as W, Question as _, linksOf as a, readSql as b, isSource as c, resolver as d, declarationsOf as f, opened as g, boundNames as h, judgeReading as i, renamesSince as j, fileAt as k, keepsImports as l, writersAmong as m, importRules as n, reachOver as o, valuesTaken as p, isPackage as r, graphOf as s, BREAK_THE_CHAIN as t, packageName as u, markOf as v, HANDS_TO as w, readsAsSql as x, beginsStatement as y, problemOf as z };
