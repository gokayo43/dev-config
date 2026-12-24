import { must, nth } from "./narrowing.js";
import { join, posix } from "node:path";
import { existsSync, readFileSync } from "node:fs";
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
// architecture/exceptions.ts
/**
* The list of what the check still accepts, and what keeps it from growing:
* it is held against the findings of today and against the list the branch
* started from.
*/
const NONE$1 = {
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
const before = ({ exceptions = NONE$1, renames }) => lines(exceptions).map((line) => renamed(line, renames));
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
	const old = new Set(lines(base.exceptions ?? NONE$1).map(pairOf));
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
// architecture/syntax.ts
/**
* A source file as its syntax tree, walked with the names each place sees: the
* one door to the parser, and the scopes that tell an imported name from a
* parameter that happens to share it.
*/
/** Why the check could not judge at all, as against what it refused. */
var Unable = class extends Error {};
/** The parser the repository installed, or `Unable` with the line that installs it. */
async function loadParser(load = async () => await import("oxc-parser")) {
	let oxc;
	try {
		oxc = await load();
	} catch (error) {
		throw new Unable("the architecture check reads source with oxc-parser, which could not be loaded here: install it with `bun add -d oxc-parser` or `npm install -D oxc-parser`", { cause: error });
	}
	const { parseSync, visitorKeys } = oxc;
	return {
		parse: (file, text) => {
			const parsed = parseSync(file, text, { preserveParens: false });
			return parsed.errors.length > 0 ? void 0 : parsed.program;
		},
		childrenOf: (node) => {
			const children = [];
			for (const key of must(visitorKeys[node.type])) {
				const value = node[key];
				if (value === null || value === void 0) continue;
				if (!Array.isArray(value)) children.push(value);
				else for (const each of value) if (each !== null) children.push(each);
			}
			return children;
		}
	};
}
const isClass = (node) => node.type === "ClassDeclaration" || node.type === "ClassExpression";
var Scope = class {
	names = /* @__PURE__ */ new Map();
	parent;
	/** What `this` is in a method written directly here: the object or the class that holds it. */
	self;
	constructor(parent) {
		this.parent = parent;
	}
	find(name) {
		return this.names.get(name) ?? this.parent?.find(name);
	}
	bind(binding) {
		this.names.set(binding.name, this.names.has(binding.name) && binding.kind !== "function" ? {
			name: binding.name,
			kind: "other",
			scope: this,
			changes: []
		} : {
			...binding,
			scope: this,
			changes: []
		});
	}
};
const PATTERNS = /* @__PURE__ */ new Set([
	"ObjectPattern",
	"ArrayPattern",
	"AssignmentPattern",
	"RestElement"
]);
const isPattern = (node) => PATTERNS.has(node.type);
function annotated(node) {
	return "typeAnnotation" in node && node.typeAnnotation !== null && node.typeAnnotation.type === "TSTypeAnnotation" ? node.typeAnnotation.typeAnnotation : void 0;
}
function bindPattern(scope, node, declared) {
	if (node.type === "Identifier") {
		scope.bind({
			name: node.name,
			type: annotated(node),
			...declared
		});
		return;
	}
	if (node.type === "TSParameterProperty") {
		bindPattern(scope, node.parameter, declared);
		return;
	}
	if (!isPattern(node)) return;
	const lost = {
		kind: declared.kind,
		path: void 0
	};
	const type = annotated(node);
	const within = type === void 0 ? declared : {
		...declared,
		within: type
	};
	switch (node.type) {
		case "ObjectPattern":
			for (const property of node.properties) {
				if (property.type === "RestElement") {
					const isWhole = declared.path?.length === 0;
					bindPattern(scope, property.argument, isWhole ? {
						...within,
						path: void 0,
						isRest: true
					} : lost);
					continue;
				}
				const key = keyOf$1(property.key, property.computed);
				bindPattern(scope, property.value, key === void 0 || declared.path === void 0 ? lost : {
					...within,
					path: [...declared.path, key]
				});
			}
			return;
		case "ArrayPattern":
			for (const element of node.elements) if (element !== null) bindPattern(scope, element, lost);
			return;
		case "AssignmentPattern":
			bindPattern(scope, node.left, declared.kind === "parameter" ? {
				...declared,
				value: node.right
			} : lost);
			return;
		case "RestElement": bindPattern(scope, node.argument, lost);
	}
}
/** The name a property, a member or a key spells, where it spells one; a private one's begins with `#`. */
function keyOf$1(key, computed) {
	if (key.type === "PrivateIdentifier") return `#${key.name}`;
	if (key.type === "Literal" && typeof key.value === "string") return key.value;
	if (key.type === "TemplateLiteral" && key.expressions.length === 0) return key.quasis[0]?.value.cooked ?? void 0;
	return !computed && key.type === "Identifier" ? key.name : void 0;
}
/** What the statements of one block bind, before any of them is walked: a name is seen above the line that declares it. */
function declare(scope, statements) {
	for (const written of statements) {
		const statement = (written.type === "ExportNamedDeclaration" || written.type === "ExportDefaultDeclaration") && written.declaration !== null ? written.declaration : written;
		switch (statement.type) {
			case "ImportDeclaration":
				for (const taken of statement.specifiers) scope.bind({
					name: taken.local.name,
					kind: "import",
					from: {
						specifier: statement.source.value,
						name: takenName(taken)
					}
				});
				break;
			case "VariableDeclaration":
				for (const { id, init } of statement.declarations) bindPattern(scope, id, {
					kind: statement.kind === "const" ? "const" : "variable",
					value: init ?? void 0,
					path: []
				});
				break;
			case "FunctionDeclaration":
				if (statement.id !== null) scope.bind({
					name: statement.id.name,
					kind: "function",
					node: statement
				});
				break;
			case "TSImportEqualsDeclaration":
				scope.bind(statement.moduleReference.type === "TSExternalModuleReference" ? {
					name: statement.id.name,
					kind: "import",
					from: {
						specifier: statement.moduleReference.expression.value,
						name: "*"
					}
				} : {
					name: statement.id.name,
					kind: "other"
				});
				break;
			case "ClassDeclaration":
				if (statement.id !== null) scope.bind({
					name: statement.id.name,
					kind: "class",
					node: statement
				});
				break;
			case "TSEnumDeclaration":
				scope.bind({
					name: statement.id.name,
					kind: "other"
				});
				break;
			case "TSModuleDeclaration": if (statement.id.type === "Identifier") scope.bind({
				name: statement.id.name,
				kind: "other"
			});
		}
	}
}
/** The name an import takes of a module: `*` for the whole of it. */
function takenName(taken) {
	if (taken.type === "ImportNamespaceSpecifier") return "*";
	return taken.type === "ImportDefaultSpecifier" ? "default" : exportName(taken.imported);
}
function exportName(name) {
	return name.type === "Literal" ? name.value : name.name;
}
/** The TypeScript nodes that hold a value; every other one is a type, which the compiler erases. */
const TYPESCRIPT_VALUES = /* @__PURE__ */ new Set([
	"TSAsExpression",
	"TSSatisfiesExpression",
	"TSNonNullExpression",
	"TSTypeAssertion",
	"TSInstantiationExpression",
	"TSEnumDeclaration",
	"TSEnumBody",
	"TSEnumMember",
	"TSModuleDeclaration",
	"TSModuleBlock",
	"TSExportAssignment",
	"TSImportEqualsDeclaration",
	"TSExternalModuleReference",
	"TSParameterProperty"
]);
const isType = (node) => node.type.startsWith("TS") && !TYPESCRIPT_VALUES.has(node.type);
const isFunction = (node) => node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression" || node.type === "FunctionDeclaration";
/** What stands in an expression that hands on the value inside it as it is; nothing in any other. */
function unwrapped(node) {
	switch (node.type) {
		case "TSAsExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
		case "TSTypeAssertion":
		case "TSInstantiationExpression":
		case "ChainExpression": return node.expression;
		case "AwaitExpression": return node.argument;
		default: return;
	}
}
/** The expression inside all that hands it on. */
function bare(node) {
	let at = node;
	for (let inner = unwrapped(at); inner !== void 0; inner = unwrapped(at)) at = inner;
	return at;
}
/** The scope the statements of a file see. */
function topScope(program) {
	const scope = new Scope();
	declare(scope, program.body);
	if (program.body.some(holdsVar)) for (const each of program.body) hoist(scope, each);
	return scope;
}
const holdsVar = (statement) => statement.type !== "VariableDeclaration" && statement.type !== "FunctionDeclaration";
/** Binds the `var`s of nested blocks where the function that holds them sees them. */
function hoist(scope, statement) {
	switch (statement.type) {
		case "BlockStatement":
			for (const each of statement.body) hoistInto(scope, each);
			return;
		case "IfStatement":
			hoistInto(scope, statement.consequent);
			if (statement.alternate !== null) hoistInto(scope, statement.alternate);
			return;
		case "ForStatement":
			if (statement.init !== null) hoistInto(scope, statement.init);
			hoistInto(scope, statement.body);
			return;
		case "ForInStatement":
		case "ForOfStatement":
			hoistInto(scope, statement.left);
			hoistInto(scope, statement.body);
			return;
		case "WhileStatement":
		case "DoWhileStatement":
			hoistInto(scope, statement.body);
			return;
		case "TryStatement":
			hoistInto(scope, statement.block);
			if (statement.handler !== null) hoistInto(scope, statement.handler.body);
			if (statement.finalizer !== null) hoistInto(scope, statement.finalizer);
			return;
	}
}
function hoistInto(scope, statement) {
	if (statement.type === "VariableDeclaration") {
		if (statement.kind === "var") declare(scope, [statement]);
		return;
	}
	hoist(scope, statement);
}
/** The nodes that may open a scope; asked first, since every node a walk meets is asked. */
const OPENS$1 = /* @__PURE__ */ new Set([
	"FunctionDeclaration",
	"FunctionExpression",
	"ArrowFunctionExpression",
	"ObjectExpression",
	"ClassDeclaration",
	"ClassExpression",
	"BlockStatement",
	"StaticBlock",
	"TSModuleBlock",
	"ForStatement",
	"ForInStatement",
	"ForOfStatement",
	"CatchClause",
	"SwitchStatement"
]);
const OPENED = /* @__PURE__ */ new WeakMap();
/**
* The scope `node` opens over its children, where it opens one. One node opens
* one scope, so that a name is the same binding to whoever comes by it.
*/
function scopeWithin(node, outer) {
	if (!OPENS$1.has(node.type)) return outer;
	const known = OPENED.get(node);
	if (known !== void 0) return known;
	const scope = opened$1(node, outer);
	if (scope !== outer) OPENED.set(node, scope);
	return scope;
}
function opened$1(node, outer) {
	switch (node.type) {
		case "FunctionDeclaration":
		case "FunctionExpression":
		case "ArrowFunctionExpression": {
			const scope = new Scope(outer);
			if (node.type === "FunctionExpression" && node.id !== null) scope.bind({
				name: node.id.name,
				kind: "function",
				node
			});
			for (const param of node.params) bindPattern(scope, param, {
				kind: "parameter",
				path: []
			});
			if (node.type !== "ArrowFunctionExpression" && !scope.names.has("this")) scope.names.set("this", outer.self ?? {
				name: "this",
				kind: "other",
				scope,
				changes: []
			});
			if (node.body?.type === "BlockStatement") {
				const body = new Scope(scope);
				declare(body, node.body.body);
				for (const each of node.body.body) hoist(body, each);
				return body;
			}
			return scope;
		}
		case "ObjectExpression": {
			if (!node.properties.some((each) => each.type === "Property" && each.value.type === "FunctionExpression")) return outer;
			const scope = new Scope(outer);
			scope.self = {
				name: "this",
				kind: "const",
				scope: outer,
				value: node,
				path: [],
				changes: []
			};
			return scope;
		}
		case "ClassDeclaration":
		case "ClassExpression": {
			const scope = new Scope(outer);
			scope.self = {
				name: "this",
				kind: "class",
				scope,
				node,
				changes: []
			};
			scope.names.set("this", scope.self);
			return scope;
		}
		case "BlockStatement":
		case "StaticBlock":
		case "TSModuleBlock": {
			if (!node.body.some(declares)) return outer;
			const scope = new Scope(outer);
			declare(scope, node.body);
			return scope;
		}
		case "ForStatement":
		case "ForInStatement":
		case "ForOfStatement": {
			const head = node.type === "ForStatement" ? node.init : node.left;
			if (head?.type !== "VariableDeclaration") return outer;
			const scope = new Scope(outer);
			if (node.type === "ForStatement") {
				declare(scope, [head]);
				return scope;
			}
			for (const { id } of head.declarations) bindPattern(scope, id, {
				kind: "variable",
				path: void 0
			});
			return scope;
		}
		case "CatchClause": {
			if (node.param === null) return outer;
			const scope = new Scope(outer);
			bindPattern(scope, node.param, {
				kind: "variable",
				path: void 0
			});
			return scope;
		}
		case "SwitchStatement": {
			const scope = new Scope(outer);
			for (const each of node.cases) declare(scope, each.consequent);
			return scope;
		}
		default: return outer;
	}
}
const declares = (statement) => statement.type.endsWith("Declaration") && statement.type !== "TSTypeAliasDeclaration";
/** The nodes that hold no other: half of a file's are such or a plain name, so asking spares half of the walk. */
const LEAVES = /* @__PURE__ */ new Set([
	"Literal",
	"JSXIdentifier",
	"JSXText",
	"TemplateElement"
]);
const isLeaf = (node) => node.type === "Identifier" ? !("typeAnnotation" in node && node.typeAnnotation !== null) : LEAVES.has(node.type);
/**
* Visits every node that holds a value, outermost first. A type is visited
* itself and not walked into: what it names is erased.
*/
function walk(parser, program, top, visit) {
	const around = [];
	const at = (node, scope) => {
		visit(node, scope, around);
		if (isLeaf(node) || isType(node)) return;
		const inner = scopeWithin(node, scope);
		around.push(node);
		for (const child of parser.childrenOf(node)) at(child, inner);
		around.pop();
	};
	for (const statement of program.body) at(statement, top);
}
/** Whether an identifier stands for a value the program reads, rather than for a name it gives. */
function isRead(node, parent) {
	switch (parent?.type) {
		case "MemberExpression": return parent.object === node || parent.computed;
		case "Property": return parent.value === node || parent.computed;
		case "ImportSpecifier":
		case "ImportDefaultSpecifier":
		case "ImportNamespaceSpecifier":
		case "LabeledStatement":
		case "BreakStatement":
		case "ContinueStatement":
		case "MetaProperty":
		case "ExportAllDeclaration": return false;
		case "MethodDefinition":
		case "PropertyDefinition":
		case "AccessorProperty": return parent.key !== node || parent.computed;
		case "TSEnumMember": return parent.id !== node;
		default: return true;
	}
}
/** The name a value is written with: its last part, and for an import the name its module gave it. */
function calledName(written, scope) {
	const node = bare(written);
	if (node.type === "MemberExpression") return keyOf$1(node.property, node.computed);
	if (node.type !== "Identifier") return void 0;
	const from = scope.find(node.name)?.from;
	return from === void 0 || from.name === "*" || from.name === "default" ? node.name : from.name;
}
/** The line of an offset, from 1. */
function lineAt(text, offset) {
	let line = 1;
	for (let at = text.indexOf("\n"); at !== -1 && at < offset; at = text.indexOf("\n", at + 1)) line += 1;
	return line;
}
const LONGEST$1 = 100;
/**
* An expression as a finding quotes it: from its tree and not its text, so a
* change of quotes, breaks or spacing never changes a line of the exceptions.
*/
function said(node) {
	const whole = spelled$1(node, 0).replaceAll(/\s+/g, " ").trim();
	return whole.length > LONGEST$1 ? `${whole.slice(0, 99)}…` : whole;
}
const DEEPEST = 4;
function spelled$1(node, depth) {
	const inner = (each) => depth >= DEEPEST ? "…" : spelled$1(each, depth + 1);
	switch (node.type) {
		case "Identifier": return node.name;
		case "ThisExpression": return "this";
		case "Literal": return typeof node.value === "string" ? JSON.stringify(node.value) : String(node.value);
		case "MemberExpression": return node.computed ? `${inner(node.object)}[${inner(node.property)}]` : `${inner(node.object)}.${keyOf$1(node.property, false)}`;
		case "CallExpression":
		case "NewExpression": return `${node.type === "NewExpression" ? "new " : ""}${inner(node.callee)}(${node.arguments.map(inner).join(", ")})`;
		case "ImportExpression": return `import(${inner(node.source)})`;
		case "SpreadElement": return `...${inner(node.argument)}`;
		case "ObjectExpression": return node.properties.length === 0 ? "{}" : `{ ${node.properties.map((each) => each.type === "SpreadElement" ? inner(each) : `${keyOf$1(each.key, each.computed) ?? "[…]"}: ${inner(each.value)}`).join(", ")} }`;
		case "ArrayExpression": return `[${node.elements.map((each) => each === null ? "" : inner(each)).join(", ")}]`;
		case "TemplateLiteral": return `\`${node.quasis.map((quasi, at) => {
			const hole = node.expressions[at];
			return quasi.value.raw + (hole === void 0 ? "" : `\${${inner(hole)}}`);
		}).join("")}\``;
		case "TaggedTemplateExpression": return `${inner(node.tag)}${inner(node.quasi)}`;
		case "ConditionalExpression": return `${inner(node.test)} ? ${inner(node.consequent)} : ${inner(node.alternate)}`;
		case "LogicalExpression":
		case "BinaryExpression": return `${inner(node.left)} ${node.operator} ${inner(node.right)}`;
		case "ArrowFunctionExpression":
		case "FunctionExpression": return "() => …";
		default: {
			const held = bare(node);
			return held === node ? `<${node.type}>` : spelled$1(held, depth);
		}
	}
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
/** The commit the exceptions are held against: where this branch and `rev` part, or it and origin's default branch. */
function baseOf(root, rev) {
	if (told(root, ["rev-parse", "--is-shallow-repository"], "the list of exceptions is held against the commit the branch started from, and git did not say what it holds").trim() === "true") throw new Unable("this clone is too shallow to hold the commit the branch started from, which the list of exceptions is held against: check out with fetch-depth: 0, or run `git fetch --unshallow`");
	const named = rev === void 0 || rev === "" ? DEFAULT_BRANCH : rev;
	const commit = ask(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		"--end-of-options",
		`${named}^{commit}`
	]);
	if ("refused" in commit) throw new Unable(named === DEFAULT_BRANCH ? `${DEFAULT_BRANCH} names no commit in this clone, so there is no default branch to hold the exceptions against: \`git remote set-head origin --auto\` sets it, or name a commit with --base` : `the base ${named} names no commit in this clone`);
	return told(root, [
		"merge-base",
		commit.said.trim(),
		"HEAD"
	], `${named} shares no history with HEAD, so there is nothing to hold the exceptions against`).trim();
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
const PART$1 = "(?:[\\w$]+|\"[^\"]+\")";
const NAME$1 = `${PART$1}(?:\\s*\\.\\s*${PART$1})*`;
const QUOTED = `(?:${PART$1}\\s*\\.\\s*)?"[^"]+"`;
const AS = `\\s+(?:as\\s+)?${PART$1}`;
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
const TRANSACTIONS$1 = [["transaction", 0], ["$transaction", 0]];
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
	handsTo: [...TRANSACTIONS$1, ["getConnection", 1]],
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
		...TRANSACTIONS$1,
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
				names,
				line: line()
			});
		} else if (statement.type === "ExportAllDeclaration") {
			const runtime = statement.exportKind !== "type";
			const names = [{
				name: "*",
				runtime
			}];
			written.push({
				specifier: statement.source.value,
				runtime,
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
// architecture/values.ts
var Values = class {
	parser;
	graph;
	steps;
	#open;
	#returned = /* @__PURE__ */ new Map();
	#each = /* @__PURE__ */ new Map();
	#question;
	constructor(parser, graph, steps, open) {
		this.parser = parser;
		this.graph = graph;
		this.steps = steps;
		this.#open = open;
		this.#question = new Question(steps, {
			place: (on) => {
				if ("of" in on) return `${markOf(placeOf(on.of))}/${on.keys.join("/")}/${markOf(byOf(on.by))}`;
				return "changesOf" in on ? `!${markOf(on.changesOf.binding)}` : placeOf(on);
			},
			same: (answer) => {
				if ("by" in answer) return answer.by.binding;
				if ("at" in answer) return placeOf(answer.at);
				if ("missing" in answer) return `?${markOf(byOf(answer.missing))}`;
				if ("changed" in answer) return `!${markOf(answer.changed.at.node)}`;
				return "binding" in answer ? `=${markOf(answer.binding)}` : placeOf(answer);
			},
			order: (one, other) => Number("by" in other) - Number("by" in one) || inText(one, other),
			work: (on, asked) => {
				if ("of" in on) this.#key(on, asked);
				else if ("changesOf" in on) this.#changed(on.changesOf, asked);
				else if ("binding" in on) this.#name(on, asked);
				else if ("node" in on) this.#expression(on, asked);
				else asked.tell(on);
			}
		});
	}
	module(file) {
		return this.#open(file);
	}
	/** The one thing a place comes to; the expression itself where that is several. */
	follow(at) {
		const [found, ...more] = this.each(at);
		return found !== void 0 && more.length === 0 ? found : hereOf(at);
	}
	/** Everything a place may come to: both sides of a condition, each value a name is given; itself where the text does not say. */
	each(spot) {
		if (!leadsOn(spot)) return [written$1(spot)];
		const once = atOnce(spot);
		if (once !== void 0) return [once.found];
		const place = placeOf(spot);
		const known = this.#each.get(place);
		if (known !== void 0) return known;
		const found = this.#found(spot);
		this.#each.set(place, found);
		return found;
	}
	#found(spot) {
		const answers = this.#question.ask(spot);
		const found = answers.filter(isFound);
		if (found.length > 0) return found;
		const missing = answers.filter((each) => "missing" in each);
		if (missing.length > 0) return missing.map(({ missing: by }) => unknown(by));
		if (!("node" in spot)) return [spot];
		const binding = boundBy(spot);
		return [binding === void 0 ? hereOf(spot) : {
			binding,
			module: spot.module
		}];
	}
	/** What the program does to a value after it is made, by each name that leads to it: here, or in a function it is given to. */
	changes(spot) {
		const once = /* @__PURE__ */ new Map();
		for (const name of this.names(spot)) {
			if (name.binding.changes.length === 0) continue;
			for (const each of this.#question.ask({ changesOf: name })) if ("changed" in each) once.set(each.changed.at.node, each.changed);
		}
		return [...once.values()];
	}
	/** Every name that leads from a place to what it comes to. */
	names(spot) {
		if (!leadsOn(spot)) return [];
		const once = atOnce(spot);
		if (once !== void 0) return [once.named];
		return this.#question.ask(spot).filter((each) => "by" in each).map(({ by }) => by);
	}
	/** Each name a file exports, and where what it stands for is found. */
	exports(file) {
		return this.graph.exported(file).flatMap((name) => {
			const spot = this.#declared(this.graph.declaring(file, name));
			return spot === void 0 ? [] : [{
				name,
				spot
			}];
		});
	}
	#expression(at, asked) {
		const { tell, pass } = asked;
		const node = bare(at.node);
		const inner = (each) => {
			pass({
				...at,
				node: each
			});
		};
		switch (node.type) {
			case "ConditionalExpression":
				inner(node.consequent);
				inner(node.alternate);
				return;
			case "LogicalExpression":
				if (node.operator !== "&&") inner(node.left);
				inner(node.right);
				return;
			case "AssignmentExpression":
				if (node.operator === "=") inner(node.right);
				else tell(hereOf(at));
				return;
			case "Identifier":
			case "ThisExpression": {
				const binding = boundBy(at);
				if (binding !== void 0) this.#name({
					binding,
					module: at.module
				}, asked);
				else tell({ global: node.type === "Identifier" ? node.name : "this" });
				return;
			}
			case "MemberExpression": {
				const key = keyOf$1(node.property, node.computed);
				if (key === void 0) tell(hereOf(at));
				else this.#key({
					of: {
						...at,
						node: node.object
					},
					keys: [key],
					by: at
				}, asked);
				return;
			}
			default: {
				const specifier = moduleOf(node, at.scope);
				if (specifier === void 0) tell(hereOf(at));
				else goOn(this.#taken(at.module.file, specifier, "*"), asked);
			}
		}
	}
	/** Every value a name may have; the name itself where the text does not say. */
	#name(named, asked) {
		asked.tell({ by: named });
		const { places, isUnsaid } = this.#given(named);
		if (isUnsaid) asked.tell(named);
		for (const each of places) if ("of" in each) asked.pass(each);
		else goOn(each, asked);
	}
	/** Where each value a name is given is found, and whether it may have one that the text does not say. */
	#given(named) {
		const { binding, module } = named;
		const { kind, from, value, path, isRest, node, scope, changes } = binding;
		if (from !== void 0) return {
			places: [this.#taken(module.file, from.specifier, from.name)],
			isUnsaid: false
		};
		if (node !== void 0) return {
			places: [{ at: {
				module,
				scope,
				node
			} }],
			isUnsaid: false
		};
		const places = [];
		if (value !== void 0 && path !== void 0) {
			const of = {
				module,
				scope,
				node: value
			};
			const [first, ...more] = path;
			places.push(first === void 0 ? of : {
				of,
				keys: [first, ...more],
				by: named
			});
		}
		for (const each of changes) if (each.does === "set") places.push({
			module,
			scope: each.scope,
			node: each.node
		});
		return {
			places,
			isUnsaid: kind === "parameter" || kind === "other" || path === void 0 || isRest === true || places.length === 0
		};
	}
	#changed({ binding, module }, { tell, pass, hear }) {
		for (const change of binding.changes) {
			if (change.does === "set") continue;
			const { scope } = change;
			if (change.does !== "give") {
				tell({ changed: {
					does: change.does,
					at: {
						module,
						scope,
						node: change.node
					}
				} });
				continue;
			}
			hear({
				module,
				scope,
				node: change.call.callee
			}, (made) => {
				const param = "at" in made ? parameterOf(made.at, change.argument) : void 0;
				if (param !== void 0) pass({ changesOf: param });
			});
		}
	}
	#taken(from, specifier, name) {
		return this.#declared(this.graph.taken(from, specifier, name)) ?? { global: `${specifier} ${name}` };
	}
	#declared(declared) {
		if (declared === void 0 || "package" in declared) return declared;
		const { file, name } = declared;
		if (name === "*") return { whole: file };
		const module = this.module(file);
		if (module === void 0) return void 0;
		const binding = module.top.names.get(name);
		if (binding !== void 0) return {
			binding,
			module
		};
		const byDefault = module.program.body.find((each) => each.type === "ExportDefaultDeclaration");
		return name === "default" && byDefault !== void 0 ? {
			module,
			scope: module.top,
			node: byDefault.declaration
		} : void 0;
	}
	/** Every value the first key of a place may have, and from there on by the others. */
	#key(on, asked) {
		const { of, by } = on;
		if (!leadsOn(of)) {
			this.#keyOf("node" in of ? hereOf(of) : of, on, asked);
			return;
		}
		asked.hear(of, (owner) => {
			if ("by" in owner) {
				if (owner.by.binding.changes.length === 0) return;
				asked.hear({ changesOf: owner.by }, (each) => {
					if ("changed" in each && each.changed.does === "lay") asked.pass({
						...on,
						of: each.changed.at
					});
				});
			} else if (!isFound(owner)) return;
			else if (isShut(owner)) asked.tell(unknown(by));
			else if ("at" in owner) asked.pass({
				...on,
				of: owner
			});
			else this.#keyOf(owner, on, asked);
		});
	}
	#keyOf(owner, { keys, by }, asked) {
		const [key, next, ...more] = keys;
		const go = (to) => {
			if (next === void 0) goOn(to, asked);
			else asked.pass({
				of: to,
				keys: [next, ...more],
				by
			});
		};
		const out = () => {
			asked.tell(unknown(by));
		};
		const missing = () => {
			asked.tell({ missing: by });
		};
		if ("whole" in owner) {
			const spot = this.#declared(this.graph.declaring(owner.whole, key));
			if (spot === void 0) missing();
			else go(spot);
			return;
		}
		if ("package" in owner) {
			const isWhole = owner.name === "*" || owner.name === "default";
			go({
				package: owner.package,
				name: isWhole ? key : `….${key}`
			});
			return;
		}
		if (!("at" in owner)) {
			out();
			return;
		}
		const { at } = owner;
		const { node } = at;
		const ask = (of) => {
			asked.pass({
				of,
				keys,
				by
			});
		};
		if (isClass(node)) this.#ofClass(at, node, key, {
			go,
			out,
			missing,
			ask
		}, asked);
		else if (node.type === "ObjectExpression") {
			for (const part of heldBy(at).toReversed()) if (part.isSpread) ask(part.at);
			else if (part.key === key) {
				go(part.at);
				return;
			}
			missing();
		} else if (node.type === "NewExpression") asked.hear({
			...at,
			node: node.callee
		}, (made) => {
			if (!isFound(made)) return;
			if ("at" in made && isClass(made.at.node)) ask(made);
			else out();
		});
		else if (node.type === "CallExpression") asked.hear({
			...at,
			node: node.callee
		}, (made) => {
			if (!isFound(made)) return;
			const answers = "at" in made ? this.returned(made.at) : [];
			if (answers.length === 0) out();
			for (const each of answers) ask(each);
		});
		else out();
	}
	#ofClass(at, node, key, { go, out, missing, ask }, { hear }) {
		const scope = scopeWithin(node, at.scope);
		const inner = {
			module: at.module,
			scope
		};
		let isOwn = false;
		for (const each of node.body.body) {
			if (each.type === "StaticBlock" || each.type === "TSIndexSignature") continue;
			if (each.type === "MethodDefinition" && each.kind === "constructor") for (const param of each.value.params) {
				if (param.type !== "TSParameterProperty") continue;
				const name = boundName(param.parameter);
				const binding = name === key ? scopeWithin(each.value, scope).find(name) : void 0;
				if (binding !== void 0) go({
					binding,
					module: at.module
				});
				isOwn ||= binding !== void 0;
			}
			else if (keyOf$1(each.key, each.computed) === key && each.value !== null) {
				go({
					...inner,
					node: each.value
				});
				isOwn = true;
			}
		}
		for (const change of scope.self?.changes ?? []) if (change.does === "lay") ask({
			...inner,
			...change
		});
		if (isOwn) return;
		missing();
		if (node.superClass === null) return;
		hear({
			...at,
			node: node.superClass
		}, (above) => {
			if ("at" in above) ask(above);
			else if (isFound(above)) out();
		});
	}
	/** Each value a function answers with. */
	returned(fn) {
		const node = bare(fn.node);
		if (!isFunction(node) || node.body === null) return [];
		const known = this.#returned.get(node);
		if (known !== void 0) return known;
		const inner = scopeWithin(node, fn.scope);
		const answers = [];
		this.#returned.set(node, answers);
		if (node.body.type !== "BlockStatement") {
			answers.push({
				module: fn.module,
				scope: inner,
				node: node.body
			});
			return answers;
		}
		const search = (each, scope) => {
			this.steps.taken += 1;
			if (each.type === "ReturnStatement") {
				if (each.argument !== null) answers.push({
					module: fn.module,
					scope,
					node: each.argument
				});
				return;
			}
			if (isFunction(each) || isClass(each)) return;
			const within = scopeWithin(each, scope);
			for (const child of this.parser.childrenOf(each)) search(child, within);
		};
		for (const statement of node.body.body) search(statement, inner);
		return answers;
	}
};
/** Whether nothing in the text says what a value holds under a key. */
function isShut(found) {
	if (!("at" in found)) return "binding" in found;
	const { node } = found.at;
	return !(node.type === "ObjectExpression" || node.type === "CallExpression" || node.type === "NewExpression" || isClass(node));
}
const hereOf = (at) => {
	const node = bare(at.node);
	return { at: node === at.node ? at : {
		...at,
		node
	} };
};
/** Goes on to a place, or tells at once what it comes to where that is what is written there. */
function goOn(to, { tell, pass }) {
	if (leadsOn(to)) pass(to);
	else tell(written$1(to));
}
/** What a place that leads nowhere comes to: what is written there. */
const written$1 = (spot) => "node" in spot ? hereOf(spot) : spot;
const unknown = (by) => "binding" in by ? by : hereOf(by);
function boundBy({ scope, node: whole }) {
	const node = bare(whole);
	if (node.type === "ThisExpression") return scope.find("this");
	return node.type === "Identifier" ? scope.find(node.name) : void 0;
}
/** What a name comes to where one thing alone may come of it, as of most names: what it was given, or the name itself where nothing in the text gives it a value. */
function atOnce(spot) {
	if (!("module" in spot)) return void 0;
	const { module } = spot;
	const binding = "binding" in spot ? spot.binding : boundBy(spot);
	if (binding === void 0) return void 0;
	const { kind, from, node, value, path, scope, changes } = binding;
	if (from !== void 0 || node !== void 0 || changes.some(({ does }) => does === "set")) return void 0;
	const named = {
		binding,
		module
	};
	if (value === void 0) return {
		named,
		found: named
	};
	const isWhole = path?.length === 0 && kind !== "parameter" && kind !== "other";
	const given = {
		module,
		scope,
		node: value
	};
	return isWhole && !leadsOn(given) ? {
		named,
		found: hereOf(given)
	} : void 0;
}
/** Whether what a place comes to is anything but what is written there. */
function leadsOn(spot) {
	if (!("node" in spot)) return "binding" in spot;
	const node = bare(spot.node);
	switch (node.type) {
		case "ConditionalExpression":
		case "LogicalExpression":
		case "Identifier":
		case "ThisExpression": return true;
		case "AssignmentExpression": return node.operator === "=";
		case "MemberExpression": return keyOf$1(node.property, node.computed) !== void 0;
		default: return moduleOf(node, spot.scope) !== void 0;
	}
}
const MEMBERS = /* @__PURE__ */ new WeakMap();
/**
* What tells a place from every other: a name by its binding and a member by
* its key of that, so that each place that writes `at.next` is one and the same.
*/
function placeOf(spot) {
	if ("at" in spot) return `=${markOf(placeOf(spot.at))}`;
	if ("binding" in spot) return spot.binding;
	if ("whole" in spot) return `${spot.whole} *`;
	if ("package" in spot) return `${spot.package} ${spot.name}`;
	if ("global" in spot) return `global ${spot.global}`;
	const node = bare(spot.node);
	if (node.type !== "MemberExpression") return boundBy(spot) ?? node;
	const known = MEMBERS.get(node);
	if (known !== void 0) return known;
	const key = keyOf$1(node.property, node.computed);
	if (key === void 0) return node;
	const place = `${markOf(placeOf({
		...spot,
		node: node.object
	}))}.${key}`;
	MEMBERS.set(node, place);
	return place;
}
const byOf = (by) => placeOf(by);
const isFound = (answer) => !("missing" in answer) && !("changed" in answer) && !("by" in answer);
/** Orders things by where they are written, so that what comes first never hangs on what was asked before. */
const inOrder = (position) => (one, other) => {
	const [file, start, name] = position(one);
	const [otherFile, otherStart, otherName] = position(other);
	if (file !== otherFile) return file < otherFile ? -1 : 1;
	if (start !== otherStart) return start - otherStart;
	return name < otherName ? -1 : Number(name > otherName);
};
const inText = inOrder(positionOf);
function positionOf(answer) {
	if ("at" in answer) return [
		answer.at.module.file,
		answer.at.node.start,
		""
	];
	if ("changed" in answer) return positionOf(answer.changed);
	if ("by" in answer) return positionOf(answer.by);
	if ("missing" in answer) return positionOf(unknown(answer.missing));
	if (!("binding" in answer)) return [
		Object.values(answer).join(" "),
		0,
		""
	];
	const { binding, module } = answer;
	return [
		module.file,
		(binding.value ?? binding.type ?? binding.node)?.start ?? 0,
		binding.name
	];
}
/** What a literal holds, each part by itself; nothing where a value is no literal. */
function heldBy(at) {
	const { node } = at;
	if (node.type === "ArrayExpression") return node.elements.filter((each) => each !== null).map((each) => each.type === "SpreadElement" ? {
		at: {
			...at,
			node: each.argument
		},
		isSpread: true
	} : {
		at: {
			...at,
			node: each
		},
		isSpread: false
	});
	if (node.type !== "ObjectExpression") return [];
	const inner = {
		...at,
		scope: scopeWithin(node, at.scope)
	};
	return node.properties.map((each) => each.type === "SpreadElement" ? {
		at: {
			...inner,
			node: each.argument
		},
		isSpread: true
	} : {
		at: {
			...inner,
			node: each.value
		},
		isSpread: false,
		key: keyOf$1(each.key, each.computed),
		written: each.key
	});
}
/** The module `import("…")` or `require("…")` loads. */
function moduleOf(node, scope) {
	if (node.type === "ImportExpression") return keyOf$1(node.source, true);
	if (node.type !== "CallExpression" || node.callee.type !== "Identifier") return void 0;
	const [source] = node.arguments;
	return node.callee.name === "require" && scope.find("require") === void 0 && source !== void 0 ? keyOf$1(source, true) : void 0;
}
/** The parameter an argument of a call becomes, where the function gives it one name. */
function parameterOf(fn, argument) {
	if (!isFunction(fn.node)) return void 0;
	const param = fn.node.params[argument];
	const name = param === void 0 ? void 0 : boundName(param);
	const binding = name === void 0 ? void 0 : scopeWithin(fn.node, fn.scope).find(name);
	return binding === void 0 ? void 0 : {
		binding,
		module: fn.module
	};
}
/** The one name a parameter or a declaration binds; none where it takes a value apart. */
function boundName(node) {
	if (node.type === "Identifier") return node.name;
	return node.type === "AssignmentPattern" ? boundName(node.left) : void 0;
}
// architecture/types.ts
/** Types that hold what their first argument holds, or part of it. */
const HOLDS_FIRST = new Set("Partial Required Readonly NonNullable Pick Omit Exclude Extract Array ReadonlyArray Awaited Promise".split(" "));
const LISTS = /* @__PURE__ */ new Set(["Array", "ReadonlyArray"]);
const PLAIN$1 = /* @__PURE__ */ new Set([
	"Date",
	"Buffer",
	"Uint8Array"
]);
/** A row as a query answers with it: `Prisma.LoanGetPayload<{ select: … }>` holds the query it is of, and its value does not. */
const ROW = /GetPayload$/;
/** Types that say nothing of a value, whose own text may say more. */
const SAYS_NOTHING = /* @__PURE__ */ new Set([
	"TSAnyKeyword",
	"TSUnknownKeyword",
	"TSNeverKeyword"
]);
/** Types whose parts are no part of the value: what a function takes, what an object holds under a key. */
const OPAQUE = /* @__PURE__ */ new Set([
	"TSFunctionType",
	"TSConstructorType",
	"TSTypeLiteral",
	"TSMethodSignature",
	"TSTypePredicate"
]);
var Types = class {
	#values;
	#shapes = /* @__PURE__ */ new WeakMap();
	#question;
	constructor(values) {
		this.#values = values;
		this.#question = new Question(values.steps, {
			place: placeOfType,
			same: placeOfType,
			order: inOrder(({ type, module }) => [
				module.file,
				type.start,
				String(type.end)
			]),
			work: (on, asked) => {
				if ("type" in on) this.#type(on, asked);
				else if ("owner" in on) asked.hear(on.owner, (each) => {
					if (isOwn(each)) for (const member of membersOf(each, on.key)) asked.pass(member);
				});
				else if ("binding" in on) this.#name(on, asked);
				else this.#expression(on, asked);
			}
		});
	}
	/** Every type a value, a name or a type is said to be: each of a union, and what an alias, a `typeof` or a wrapper stands for. */
	of(on) {
		return this.#question.ask(on);
	}
	/** The type of one key of a value of these types. */
	member(typings, key) {
		return typings.filter(isOwn).flatMap((each) => membersOf(each, key)).flatMap((each) => this.#question.ask(each));
	}
	/** Every key a value may have; none given back where the text does not say. */
	keys(on) {
		const own = this.of(on).filter(isOwn);
		const known = own.map(keysOf).filter((each) => each !== void 0);
		return own.length > 0 && known.length === own.length ? new Set(known.flatMap((each) => [...each])) : void 0;
	}
	/** How a value may be called, as its types say. */
	signatures(on) {
		return this.of(on).filter(isOwn).flatMap(signaturesOf);
	}
	#expression(at, { hear, pass, tell }) {
		const { node: written } = at;
		if (isCast(written)) {
			const type = written.typeAnnotation;
			if (!(type.type === "TSTypeReference" && type.typeName.type === "Identifier" && type.typeName.name === "const") && !SAYS_NOTHING.has(type.type)) pass({
				...typingOf(at),
				type
			});
		}
		const inner = unwrapped(written);
		if (inner !== void 0) {
			pass({
				...at,
				node: inner
			});
			return;
		}
		const annotated = this.#values.names(at).filter(({ binding }) => isAnnotated(binding));
		for (const each of annotated) pass(each);
		if (annotated.length > 0) return;
		for (const found of this.#values.each(at)) {
			if ("binding" in found) pass(found);
			if (!("at" in found)) continue;
			const { node } = found.at;
			if (isFunction(node) || isClass(node) || node.type === "ObjectExpression") tell({
				...typingOf(found.at),
				type: node
			});
			else if (node.type === "MemberExpression") {
				const key = keyOf$1(node.property, node.computed);
				if (key !== void 0) pass({
					owner: {
						...found.at,
						node: node.object
					},
					key
				});
			} else if (node.type === "CallExpression" || node.type === "NewExpression") hear({
				...found.at,
				node: node.callee
			}, (made) => {
				const answer = node.type === "NewExpression" ? void 0 : answerOf(made);
				if (answer !== void 0) pass(answer);
				else if (node.type === "NewExpression" && isClass(made.type)) pass(made);
			});
		}
	}
	/** The type a name was annotated with, its own or that of the pattern it was taken out of; else what it is taken of. */
	#name({ binding, module }, { pass }) {
		const { type, within, path = [], node, value, scope } = binding;
		const along = (on) => {
			pass(path.reduce((owner, key) => ({
				owner,
				key
			}), on));
		};
		if (type !== void 0) pass({
			type,
			module,
			scope
		});
		else if (node !== void 0) pass({
			type: node,
			module,
			scope
		});
		else if (within !== void 0 && binding.path !== void 0) along({
			type: within,
			module,
			scope
		});
		else if (value !== void 0 && path.length > 0) along({
			module,
			scope,
			node: value
		});
	}
	#type(on, asked) {
		const { type, module, scope } = on;
		const { tell, pass } = asked;
		const again = (each, more = {}) => {
			pass({
				...on,
				type: each,
				...more
			});
		};
		switch (type.type) {
			case "TSParenthesizedType":
				again(type.typeAnnotation);
				return;
			case "TSTypeOperator":
				if (type.operator === "readonly") again(type.typeAnnotation);
				else tell(on);
				return;
			case "TSUnionType":
			case "TSIntersectionType":
				for (const each of type.types) again(each);
				return;
			case "TSArrayType":
				again(type.elementType, { isListed: true });
				return;
			case "TSInterfaceDeclaration":
				tell(on);
				for (const each of type.extends) this.#named(on, each, each.expression, asked);
				return;
			case "ClassDeclaration":
			case "ClassExpression":
				tell(on);
				if (type.superClass === null) return;
				for (const each of this.#values.each({
					module,
					scope,
					node: type.superClass
				})) if ("at" in each && isClass(each.at.node)) pass({
					...typingOf(each.at),
					type: each.at.node
				});
				return;
			case "TSTypeReference":
				this.#named(on, type, type.typeName, asked);
				return;
			case "TSTypeQuery": {
				const node = expressionOf(type.exprName);
				if (node === void 0) {
					tell(on);
					return;
				}
				const value = {
					module,
					scope,
					node
				};
				tell({
					...on,
					value
				});
				this.#said(on, value, asked);
				return;
			}
			case "TSIndexedAccessType":
				this.#indexed(on, type.objectType, type.indexType, asked);
				return;
			default:
				tell(on);
				if (isFunction(type) || type.type === "ObjectExpression" || OPAQUE.has(type.type)) return;
				for (const each of this.#values.parser.childrenOf(type)) again(each, { isHeld: true });
		}
	}
	/** What another place is said to be, standing where `on` stands. */
	#said({ isHeld, isListed }, value, { hear, tell }) {
		hear(value, (each) => {
			tell({
				...each,
				...isHeld && { isHeld },
				...isListed && { isListed }
			});
		});
	}
	/** What a name of a type stands for: its declaration in this file or another, or one of TypeScript's own. */
	#named(on, { typeArguments }, written, asked) {
		const { tell, pass, hear } = asked;
		const { module } = on;
		const name = written.type === "Identifier" ? written.name : "";
		const taken = written.type === "TSQualifiedName" && ROW.test(written.right.name) ? [] : typeArguments?.params ?? [];
		const [first] = taken;
		const declared = this.declared(module, written);
		if (declared !== void 0) {
			tell({
				...on,
				isAlias: true
			});
			pass({
				...on,
				...declared
			});
		} else if (first !== void 0 && HOLDS_FIRST.has(name)) {
			pass({
				...on,
				type: first,
				...LISTS.has(name) && { isListed: true }
			});
			return;
		} else if (first !== void 0 && name === "ReturnType") {
			hear({
				type: first,
				module,
				scope: on.scope
			}, (fn) => {
				const answer = answerOf(fn);
				if (answer !== void 0) pass({
					...on,
					...answer
				});
				else if (isFunction(fn.type)) for (const value of this.#values.returned({
					...typingOf(fn),
					node: fn.type
				})) {
					tell({
						...on,
						value
					});
					this.#said(on, value, asked);
				}
				else if (isOwn(fn)) tell({
					...on,
					of: fn
				});
			});
			return;
		} else tell(on);
		for (const each of taken) pass({
			...on,
			type: each,
			isHeld: true
		});
	}
	/** `Parameters<F>[0]`, `Loan["book"]`, `Loans[number]`. */
	#indexed(on, object, index, asked) {
		const { tell, pass, hear } = asked;
		const { module, scope } = on;
		const literal = index.type === "TSLiteralType" ? index.literal : index;
		const at = literal.type === "Literal" ? literal.value : void 0;
		const [fn] = object.type === "TSTypeReference" && object.typeName.type === "Identifier" && object.typeName.name === "Parameters" ? object.typeArguments?.params ?? [] : [];
		if (fn !== void 0 && typeof at === "number") hear({
			type: fn,
			module,
			scope
		}, (each) => {
			if (!isOwn(each)) return;
			const [signature] = signaturesOf(each);
			const type = signature === void 0 ? void 0 : annotationAt(signature.params, at);
			if (type !== void 0) pass({
				...on,
				type,
				module: each.module,
				scope: each.scope
			});
			else tell({
				...on,
				of: each
			});
		});
		else if (typeof at === "string") hear({
			type: object,
			module,
			scope
		}, (each) => {
			const members = isOwn(each) ? membersOf(each, at) : [];
			for (const member of members) this.#said(on, member, asked);
			if (members.length === 0) tell({
				...on,
				of: each
			});
		});
		else pass({
			...on,
			type: object
		});
	}
	/** The declaration of a type's name: an alias's type, an interface or a class, in this file or the one it is imported from. */
	declared(module, name) {
		const [owner, member] = name.type === "TSQualifiedName" ? [name.left, name.right.name] : [name, void 0];
		if (owner.type !== "Identifier") return void 0;
		const from = module.top.names.get(owner.name)?.from;
		if (from === void 0) {
			const type = member === void 0 ? this.#shapesOf(module).get(owner.name) : void 0;
			return type === void 0 ? void 0 : {
				type,
				module,
				scope: module.top
			};
		}
		if (member !== void 0 && from.name !== "*") return void 0;
		return this.exported(this.#values.graph.taken(module.file, from.specifier, member ?? from.name));
	}
	/** The type an exported name stands for, where it is declared. */
	exported(at) {
		const module = at !== void 0 && "file" in at ? this.#values.module(at.file) : void 0;
		const type = at === void 0 || module === void 0 ? void 0 : this.#shapesOf(module).get(at.name);
		return type === void 0 || module === void 0 ? void 0 : {
			type,
			module,
			scope: module.top
		};
	}
	/** The type each name of a file stands for. */
	#shapesOf(module) {
		const known = this.#shapes.get(module);
		if (known !== void 0) return known;
		const shapes = /* @__PURE__ */ new Map();
		for (const statement of module.program.body) {
			const each = statement.type === "ExportNamedDeclaration" && statement.declaration !== null ? statement.declaration : statement;
			if (each.type === "TSTypeAliasDeclaration") shapes.set(each.id.name, each.typeAnnotation);
			else if (each.type === "TSInterfaceDeclaration") shapes.set(each.id.name, each);
			else if (each.type === "ClassDeclaration" && each.id !== null) shapes.set(each.id.name, each);
		}
		this.#shapes.set(module, shapes);
		return shapes;
	}
};
/** Whether a type is one a value has, and no name of it or part of another. */
const isOwn = ({ isAlias, isHeld }) => isAlias !== true && isHeld !== true;
const typingOf = ({ module, scope }) => ({
	module,
	scope
});
/** What tells an expression apart where its type counts: a cast says of a value what the value alone does not. */
const placeWritten = (at) => unwrapped(at.node) === void 0 ? placeOf(at) : at.node;
function placeOfType(on) {
	if ("owner" in on) return `${markOf(placeOfType(on.owner))}/${on.key}`;
	if ("binding" in on) return `name ${markOf(on.binding)}`;
	if (!("type" in on)) return placeWritten(on);
	const { type, isAlias, isHeld, isListed, of, value } = on;
	if ([
		isAlias,
		isHeld,
		isListed,
		of,
		value
	].every((each) => each === void 0)) return type;
	const flags = [
		isAlias,
		isHeld,
		isListed
	].map((each) => each === true ? 1 : 0).join("");
	const of_ = of === void 0 ? "" : markOf(placeOfType(of));
	return `${markOf(type)}:${flags}:${of_}:${value === void 0 ? "" : markOf(placeOf(value))}`;
}
const isCast = (node) => node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression" || node.type === "TSTypeAssertion";
const isAnnotated = ({ type, within, path }) => type !== void 0 || within !== void 0 && path !== void 0;
const isExpression = (node) => node.type === "Identifier" || node.type === "MemberExpression" || node.type === "ThisExpression";
const EXPRESSIONS = /* @__PURE__ */ new WeakMap();
/** The value `typeof` names, as an expression would spell it. */
function expressionOf(name) {
	if (name.type === "Identifier" || name.type === "ThisExpression") return name;
	if (name.type !== "TSQualifiedName") return void 0;
	const known = EXPRESSIONS.get(name);
	if (known !== void 0) return known;
	const { left, right: property, start, end } = name;
	const object = expressionOf(left);
	if (object === void 0 || !isExpression(object)) return void 0;
	const made = {
		type: "MemberExpression",
		object,
		property,
		computed: false,
		optional: false,
		start,
		end
	};
	EXPRESSIONS.set(name, made);
	return made;
}
/** What a type or a class names the members of a value in. */
function shapeOf(type) {
	if (type.type === "TSTypeLiteral") return type.members;
	return type.type === "TSInterfaceDeclaration" ? type.body.body : [];
}
function keysOf({ type, module }) {
	switch (type.type) {
		case "TSAnyKeyword":
		case "TSUnknownKeyword":
		case "TSObjectKeyword": return;
		case "TSLiteralType":
		case "TSTemplateLiteralType":
		case "TSTypeOperator": return /* @__PURE__ */ new Set();
		case "TSTypeLiteral":
		case "TSInterfaceDeclaration": {
			const keys = shapeOf(type).map((each) => each.type === "TSPropertySignature" || each.type === "TSMethodSignature" ? keyOf$1(each.key, each.computed) : void 0);
			const known = keys.filter((each) => each !== void 0);
			return known.length === keys.length ? new Set(known) : void 0;
		}
		case "TSTypeReference": {
			if (type.typeName.type !== "Identifier") return void 0;
			const { name } = type.typeName;
			const isRow = module.top.names.get(name)?.from?.specifier === "@prisma/client";
			return PLAIN$1.has(name) || isRow ? /* @__PURE__ */ new Set() : void 0;
		}
		default: return /^TS\w+Keyword$/.test(type.type) ? /* @__PURE__ */ new Set() : void 0;
	}
}
function membersOf(typing, key) {
	const { type, module, scope } = typing;
	const at = {
		module,
		scope
	};
	if (isClass(type)) return ofClass(type, at, key);
	if (type.type === "ObjectExpression") return heldBy({
		...at,
		node: type
	}).flatMap((each) => each.key === key ? [each.at] : []);
	return shapeOf(type).flatMap((each) => {
		if (each.type !== "TSMethodSignature" && each.type !== "TSPropertySignature") return [];
		if (keyOf$1(each.key, each.computed) !== key) return [];
		if (each.type === "TSMethodSignature" && each.kind === "method") return [{
			...at,
			type: each
		}];
		const annotation = each.type === "TSPropertySignature" ? each.typeAnnotation : each.returnType;
		return annotation === null ? [] : [{
			...at,
			type: annotation.typeAnnotation
		}];
	});
}
/** What a class says a member of its own is: a property, a method, or a parameter its constructor keeps. */
function ofClass(node, at, key) {
	const inner = {
		...at,
		scope: scopeWithin(node, at.scope)
	};
	return node.body.body.flatMap((each) => {
		if (each.type === "MethodDefinition" && each.kind === "constructor") return each.value.params.flatMap((param) => {
			const type = param.type === "TSParameterProperty" ? annotationOf(param) : void 0;
			const [name] = param.type === "TSParameterProperty" ? boundNames(param.parameter) : [];
			return name === key && type !== void 0 ? [{
				...inner,
				type
			}] : [];
		});
		if (each.type === "StaticBlock" || each.type === "TSIndexSignature") return [];
		if (keyOf$1(each.key, each.computed) !== key) return [];
		if ("kind" in each) {
			const type = each.kind === "get" ? each.value.returnType?.typeAnnotation : each.value;
			return type === void 0 ? [] : [{
				...inner,
				type
			}];
		}
		const type = each.typeAnnotation?.typeAnnotation;
		if (type !== void 0) return [{
			...inner,
			type
		}];
		return each.value === null ? [] : [{
			...inner,
			node: each.value
		}];
	});
}
/** How a value of one type may be called. */
function signaturesOf({ type, module, scope, isListed }) {
	if (isListed === true) return [];
	return [type, ...shapeOf(type)].flatMap((each) => isFunction(each) || each.type === "TSFunctionType" || each.type === "TSCallSignatureDeclaration" || each.type === "TSMethodSignature" && each === type ? [{
		params: each.params,
		module,
		scope
	}] : []);
}
/** What a call of a function is said to answer with. */
function answerOf({ type, module, scope }) {
	const answer = isFunction(type) || type.type === "TSFunctionType" || type.type === "TSMethodSignature" ? type.returnType?.typeAnnotation : void 0;
	return answer === void 0 ? void 0 : {
		type: answer,
		module,
		scope
	};
}
/** The type one parameter of a function is annotated with; of the last of a rest, that of the list. */
function annotationAt(params, index) {
	const last = params.at(-1);
	const param = params[index] ?? (last?.type === "RestElement" ? last : void 0);
	return param === void 0 ? void 0 : annotationOf(param);
}
function annotationOf(param) {
	if (param.type === "TSParameterProperty") return annotationOf(param.parameter);
	const named = param.type === "AssignmentPattern" ? param.left : param;
	const type = "typeAnnotation" in named ? named.typeAnnotation : void 0;
	return type?.type === "TSTypeAnnotation" ? type.typeAnnotation : void 0;
}
// architecture/clients.ts
const NAMES$1 = "prisma|tx|trx|db|database|client|orm";
const CLIENT = new RegExp(`^#?(?:get|use|create|make)?(?:${NAMES$1})$`, "i");
const TRANSACTIONS = /* @__PURE__ */ new Set(["$transaction", "transaction"]);
/** Whether a name is one a client goes by where nothing else tells. */
const isClientName = (name) => CLIENT.test(name);
const CLIENT_TYPE = new RegExp(`(?:Prisma|Transaction|Tx|Db)\\w*Client\\b|\\b(?:${LIBRARIES.map(({ client }) => client).join("|")})\\b`);
const KNOWN_CLIENT = {
	names: CLIENT,
	types: CLIENT_TYPE
};
/** What runs SQL is looked for by the names of the libraries that may be meant alone: `sql` is a client of Postgres's and a word of anyone's. */
const KNOWN_RUNNER = new Map(LIBRARIES.map((library) => [library, {
	names: new RegExp(`^#?(?:get|use|create|make)?(?:${NAMES$1}|${library.runner})$`, "i"),
	types: new RegExp(`${CLIENT_TYPE.source}|\\b(?:${library.runnerType})\\b`)
}]));
var Clients = class {
	#values;
	#types;
	/** What a function binds that a client's method calls with a client, that client or what is taken out of it, and what the method is called on. */
	#handed = /* @__PURE__ */ new Map();
	#question;
	constructor(values, types, modules) {
		this.#values = values;
		this.#types = types;
		this.#question = new Question(values.steps, {
			place: (on) => "at" in on ? `${on.wanted} ${markOf(placeWritten(on.at))}` : `${on.wanted} of ${markOf(placeOf(on.madeBy))}`,
			same: (answer) => {
				if ("name" in answer) return `named ${answer.name}`;
				if ("type" in answer) return `typed ${answer.type}`;
				return "of" in answer ? `of ${LIBRARIES.indexOf(answer.of)}` : "is";
			},
			work: (on, { tell, pass }) => {
				if ("madeBy" in on) {
					this.#class(on.madeBy, on.wanted, {
						tell,
						pass
					});
					return;
				}
				const { at, wanted } = on;
				const unsaid = (...more) => {
					const ways = values.names(at).map(({ binding }) => binding.path?.at(-1) ?? binding.name);
					for (const name of [
						calledName(at.node, at.scope),
						...ways,
						...more
					]) if (name !== void 0) tell({ name });
				};
				if (unwrapped(at.node) !== void 0) this.#said(this.#types.of(at), wanted, {
					tell,
					pass
				});
				for (const found of values.each(at)) this.#value(found, wanted, {
					tell,
					pass,
					unsaid
				});
			}
		});
		for (const module of modules) for (const { method, of, scope, node } of module.handed) {
			const on = {
				method,
				of: {
					module,
					scope,
					node: of
				}
			};
			for (const found of values.each({
				module,
				scope,
				node
			})) this.#hands(found, on);
		}
	}
	#hands(found, { method, of }) {
		if (!("at" in found) || !isFunction(found.at.node)) return;
		const { node, scope } = found.at;
		const client = node.params[HANDS_TO.get(method) ?? 0];
		for (const name of client === void 0 ? [] : boundNames(client)) {
			const binding = scopeWithin(node, scope).find(name);
			if (binding === void 0) continue;
			const known = this.#handed.get(binding);
			const isTransaction = TRANSACTIONS.has(method) || known?.isTransaction === true;
			this.#handed.set(binding, {
				isTransaction,
				of: [...known?.of ?? [], of]
			});
		}
	}
	/** Whether it offers the tables. */
	is(at) {
		return this.#isKnown(at, "client", [KNOWN_CLIENT]);
	}
	/** Whether it runs SQL, as one of these libraries' clients do. */
	runs(at, libraries) {
		return this.#isKnown(at, "runner", libraries.map((each) => must(KNOWN_RUNNER.get(each))));
	}
	/** The libraries whose client it is, as far as the text says what made it. */
	madeBy(at) {
		return this.#question.ask({
			at,
			wanted: "runner"
		}).flatMap((each) => "of" in each ? [each.of] : []);
	}
	#isKnown(at, wanted, known) {
		return this.#question.ask({
			at,
			wanted
		}).some((each) => {
			if ("name" in each) return known.some(({ names }) => names.test(each.name));
			if ("type" in each) return known.some(({ types }) => types.test(each.type));
			return "isClient" in each;
		});
	}
	/** Whether a name was taken out of a client: `const { loan } = prisma`, `async ({ loan }) => …`. */
	holds(named) {
		const { binding, module } = named;
		const { path, scope, value, within } = binding;
		const owner = path?.at(-2);
		if (owner !== void 0 && CLIENT.test(owner)) return true;
		if (path?.length !== 1) return false;
		if (value !== void 0 && this.is({
			module,
			scope,
			node: value
		})) return true;
		if (this.#handed.get(binding)?.isTransaction === true) return true;
		if (within === void 0) return false;
		return this.#types.of({
			type: within,
			module,
			scope
		}).some((each) => CLIENT_TYPE.test(writtenType(each)));
	}
	#value(found, wanted, told) {
		const { tell, pass, unsaid } = told;
		if ("whole" in found) return;
		if ("package" in found) {
			unsaid(found.name.split(".").at(-1));
			tellMaker(found, wanted, tell);
		} else if ("global" in found) unsaid();
		else if ("binding" in found) {
			const { binding, module } = found;
			const { value, scope, isRest, path } = binding;
			const handed = path?.length === 1 ? void 0 : this.#handed.get(binding);
			if (handed !== void 0) {
				if (handed.isTransaction) tell({ isClient: true });
				for (const at of handed.of) pass({
					at,
					wanted
				});
			} else if (isRest === true && value !== void 0) pass({
				at: {
					module,
					scope,
					node: value
				},
				wanted
			});
			else this.#typed(found, wanted, told);
		} else {
			const { at } = found;
			const { node } = at;
			if (isClass(node)) pass({
				madeBy: at,
				wanted
			});
			else if (node.type === "NewExpression") pass({
				madeBy: {
					...at,
					node: node.callee
				},
				wanted
			});
			else if (node.type === "CallExpression") this.#call(at, node, wanted, told);
			else if (node.type === "YieldExpression") unsaid(node.argument === null ? void 0 : calledName(node.argument, at.scope));
			else if (node.type === "MemberExpression") {
				if (keyOf$1(node.property, node.computed) === "$client" && wanted === "runner") pass({
					at: {
						...at,
						node: node.object
					},
					wanted: "client"
				});
				else this.#typed(at, wanted, told);
			}
		}
	}
	/** What a call answers with: a client where the text says so, and what nothing says where it does not. */
	#call(at, call, wanted, told) {
		const { tell, pass } = told;
		const callee = bare(call.callee);
		if (callee.type === "MemberExpression") {
			const method = keyOf$1(callee.property, callee.computed);
			const isPool = method === "promise" && wanted === "runner";
			if (method === "$extends" || isPool) {
				pass({
					at: {
						...at,
						node: callee.object
					},
					wanted: isPool ? wanted : "client"
				});
				return;
			}
			if (HANDS_OUT.has(method ?? "") && wanted === "runner") pass({
				at: {
					...at,
					node: callee.object
				},
				wanted
			});
		}
		for (const made of this.#values.each({
			...at,
			node: callee
		})) {
			const answers = "at" in made ? this.#values.returned(made.at) : [];
			for (const answer of answers) pass({
				at: answer,
				wanted
			});
			if (answers.length > 0) continue;
			if ("package" in made && made.name === "drizzle") {
				tell({ isClient: true });
				tellMaker(made, wanted, tell);
			} else if ("package" in made && tellMaker(made, wanted, tell)) {} else {
				const [first] = call.arguments;
				const asked = first === void 0 ? void 0 : keyOf$1(first, true);
				this.#typed(at, wanted, told, calledName(callee, at.scope), asked);
			}
		}
	}
	#class(at, wanted, { tell, pass }) {
		for (const found of this.#values.each(at)) {
			if ("at" in found) {
				const { node } = found.at;
				const above = isClass(node) ? node.superClass : null;
				if (above !== null) pass({
					madeBy: {
						...found.at,
						node: above
					},
					wanted
				});
				continue;
			}
			if ("whole" in found || "binding" in found) continue;
			const name = "package" in found ? found.name : found.global;
			if (name.endsWith("PrismaClient")) tell({ isClient: true });
			else if ("package" in found && wanted === "runner") {
				tell({ name });
				tellMaker(found, wanted, tell);
			}
		}
	}
	/** What an annotation says; the names tell where it says nothing, or names a type out of sight. */
	#typed(on, wanted, told, ...names) {
		const typings = this.#types.of(on);
		this.#said(typings, wanted, told);
		const isSaid = typings.every(({ type, value, isAlias, isHeld }) => value !== void 0 || isAlias === true || isHeld === true || KNOWN.test(type.type));
		if (typings.length === 0 || !isSaid) told.unsaid(...names);
	}
	/** What types say of a value: that it is a client, or the same as another value. */
	#said(typings, wanted, { tell, pass }) {
		for (const each of typings) {
			const type = writtenType(each);
			if (type !== "") tell({ type });
			const library = libraryOf(importedFrom(each) ?? "");
			if (library !== void 0) tell({ of: library });
		}
		for (const { value } of typings) if (value !== void 0) pass({
			at: value,
			wanted
		});
		const handed = typings.map((each) => each.of?.of?.value).filter((each) => each !== void 0);
		for (const { node, ...at } of handed) if (node.type === "MemberExpression" && TRANSACTIONS.has(keyOf$1(node.property, node.computed) ?? "")) pass({
			at: {
				...at,
				node: node.object
			},
			wanted: "client"
		});
	}
};
/** What a type is written with; nothing for one that says what the value holds instead. */
function writtenType({ type, module }) {
	const hasMembers = type.type === "TSInterfaceDeclaration" || isClass(type);
	const end = hasMembers ? type.body.start : type.end;
	return hasMembers || !KNOWN.test(type.type) ? module.text.slice(type.start, end) : "";
}
/** The module a type is imported from by its name. */
function importedFrom({ type, module }) {
	if (type.type !== "TSTypeReference") return void 0;
	let name = type.typeName;
	while (name.type === "TSQualifiedName") name = name.left;
	return name.type === "Identifier" ? module.top.names.get(name.name)?.from?.specifier : void 0;
}
/** Tells the library a package's name is of, and that it runs SQL where it is a driver's own; whether it told that. */
function tellMaker({ package: from, name }, wanted, tell) {
	const library = libraryOf(from);
	if (library !== void 0) tell({ of: library });
	if (!(library !== void 0 && !from.startsWith("drizzle-orm") || from === "bun" && name === "SQL") || wanted !== "runner") return false;
	tell({ isClient: true });
	return true;
}
/** Types that say what a value holds, so that a value of one is no client by its name. */
const KNOWN = /^(?:TS(?:String|Number|Boolean|Null|Undefined|Void|BigInt|Symbol|Never)Keyword|TSLiteralType|TSTypeLiteral|TSInterfaceDeclaration|TSFunctionType|TSMethodSignature|Class\w+|Function\w+|ArrowFunctionExpression|ObjectExpression)$/;
// architecture/tables.ts
/** What a reader found so far, each at the place in the text that says it. */
var Tally = class {
	uses = [];
	unread = [];
	use({ module, node }, table, does, parts) {
		const line = lineAt(module.text, node.start);
		const use = {
			from: module.file,
			line,
			at: node.start,
			table,
			does
		};
		this.uses.push(parts === void 0 ? use : {
			...use,
			parts
		});
	}
	stop({ module, node }, text = said(node), lacks = "table") {
		this.unread.push({
			from: module.file,
			line: lineAt(module.text, node.start),
			text,
			lacks
		});
	}
};
/** Nodes of which no reader asks a thing: what stands in them is visited by itself. A quarter of a file's are such. */
const HOLDS_ONLY = /* @__PURE__ */ new Set([
	"BlockStatement",
	"ExpressionStatement",
	"IfStatement",
	"ImportDeclaration",
	"ImportSpecifier",
	"JSXAttribute",
	"JSXClosingElement",
	"JSXElement",
	"JSXExpressionContainer",
	"JSXOpeningElement",
	"JSXText",
	"Property",
	"ReturnStatement",
	"TemplateElement",
	"TSTypeAnnotation",
	"VariableDeclaration"
]);
/** Walks each of these files with the names every place in it sees. */
function visitEach(values, modules, visit) {
	for (const module of modules) walk(values.parser, module.program, module.top, (node, scope, around) => {
		if (!HOLDS_ONLY.has(node.type)) visit({
			module,
			scope,
			node
		}, around);
	});
}
/** What stands around a value once everything that hands it on unchanged is passed: `as`, `await`, a condition's side. */
function standing(node, around) {
	let child = node;
	for (let depth = around.length - 1; depth >= 0; depth -= 1) {
		const parent = around[depth];
		if (parent === void 0) break;
		if (!(bare(parent) !== parent || parent.type === "ConditionalExpression" && parent.test !== child || parent.type === "LogicalExpression" && (parent.operator !== "&&" || parent.right === child))) return {
			parent,
			child,
			depth
		};
		child = parent;
	}
	return {
		parent: void 0,
		child,
		depth: -1
	};
}
function givenTo(node, around) {
	const keys = [];
	let { parent, child, depth } = standing(node, around);
	for (;;) {
		switch (parent?.type) {
			case "CallExpression":
			case "NewExpression": {
				const argument = parent.arguments.findIndex((each) => each === child) + 1;
				return argument === 0 ? void 0 : {
					call: parent,
					argument,
					keys: keys.toReversed()
				};
			}
			case "Property":
				if (parent.value !== child) return void 0;
				keys.push(keyOf$1(parent.key, parent.computed) ?? "");
				break;
			case "ObjectExpression":
			case "ArrayExpression":
			case "SpreadElement": break;
			default: return;
		}
		({parent, child, depth} = standing(parent, around.slice(0, depth)));
	}
}
/** What the map says a function does with what it is given in one place; a write where any of its entries says so. */
function helped(helpers, given, at, what = "table") {
	if (given === void 0) return void 0;
	const name = calledName(given.call.callee, at.scope);
	const entries = helpers.filter((helper) => {
		if (helper.name !== name) return false;
		const { table } = helper;
		if ("key" in table) return what === "table" && given.keys.length === 1 && given.keys[0] === table.key;
		const argument = "columnOf" in table ? table.columnOf : table.argument;
		return ("columnOf" in table ? "column" : "table") === what && given.keys.length === 0 && argument === given.argument;
	});
	return entries.some(({ does }) => does === "write") ? "write" : entries[0]?.does;
}
/** `true`, `false`, `null`, `undefined`: the values that stand where a query's part is taken or left. */
function isNothing(found) {
	return "at" in found && found.at.node.type === "Literal" || "global" in found && found.global === "undefined";
}
/** Whether a relation's value takes the relation: `false` and `undefined` leave it. */
const isTaken = (found) => !isNothing(found) || "at" in found && found.at.node.type === "Literal" && found.at.node.value === true;
/** Whether an identifier only names something, or gives a name, and stands for no value here. */
function names(node, around) {
	const parent = around.at(-1);
	switch (parent?.type) {
		case void 0:
		case "ArrayPattern":
		case "RestElement": return true;
		case "VariableDeclarator": return parent.id === node;
		case "AssignmentPattern": return parent.left === node;
		case "FunctionDeclaration":
		case "FunctionExpression":
		case "ArrowFunctionExpression": return parent.body !== node;
		case "ClassDeclaration":
		case "ClassExpression": return parent.id === node;
		case "Property": return around.at(-2)?.type === "ObjectPattern" || !isRead(node, parent);
		default: return !isRead(node, parent);
	}
}
/** Whether a declaration is one a TypeScript namespace hands out, under a name this reader does not follow. */
const isInNamespace = (around) => around.at(-2)?.type === "ExportNamedDeclaration" && around.at(-3)?.type === "TSModuleBlock";
/** Whether a value goes to a plain name and nowhere else, so that each use of the name is met in its turn. */
function isKeptAs(scope, parent, child, around) {
	if (parent?.type === "VariableDeclarator") return parent.init === child && parent.id.type === "Identifier" && !isInNamespace(around);
	return parent?.type === "AssignmentExpression" && parent.right === child && parent.operator === "=" && parent.left.type === "Identifier" && scope.find(parent.left.name) !== void 0 && around.at(-1)?.type === "ExpressionStatement";
}
// architecture/fields.ts
/** What is no object: a text, a number, a comparison, a date. */
const PLAIN = /* @__PURE__ */ new Set([
	"TemplateLiteral",
	"BinaryExpression",
	"UnaryExpression",
	"NewExpression"
]);
/** Methods of a list that hand on what the list holds. */
const KEEPS = /* @__PURE__ */ new Set([
	"filter",
	"slice",
	"concat",
	"reverse",
	"toReversed",
	"toSorted"
]);
const holdsNoField = (found) => isNothing(found) || "package" in found && found.package.startsWith("@prisma/client") || "at" in found && PLAIN.has(found.at.node.type);
var Fields = class {
	#values;
	#types;
	#isReadElsewhere;
	/** `isReadElsewhere` is whether a value's own declaration is read by itself, so that it is not read here again. */
	constructor(values, types, isReadElsewhere = () => false) {
		this.#values = values;
		this.#types = types;
		this.#isReadElsewhere = isReadElsewhere;
	}
	/** The fields of the object `at` comes to, and of each object in the list it comes to. */
	of(at) {
		const answers = new Question(this.#values.steps, {
			place: placeOf,
			same: (answer) => `${"key" in answer} ${markOf(answer.at.node)}`,
			order: inOrder((answer) => [
				answer.at.module.file,
				answer.at.node.start,
				""
			]),
			work: (each, asked) => {
				this.#into(each, asked);
			}
		}).ask(at);
		return {
			fields: answers.flatMap((each) => "key" in each ? [{
				key: each.key,
				value: each.at
			}] : []),
			lost: answers.flatMap((each) => {
				if ("key" in each) return [];
				const { keys, text } = each;
				return [text === void 0 ? {
					text: said(at.node),
					keys
				} : {
					text,
					keys,
					value: each.at
				}];
			})
		};
	}
	#into(at, { tell, pass }) {
		for (const { at: changed } of this.#values.changes(at)) pass(changed);
		for (const found of this.#values.each(at)) {
			if (holdsNoField(found) || this.#isReadElsewhere(found, at)) continue;
			const { node } = "at" in found ? found.at : at;
			const isLiteral = node.type === "ObjectExpression" || node.type === "ArrayExpression";
			if ("at" in found && isLiteral) {
				for (const { at: part, isSpread, key, written } of heldBy(found.at)) if (isSpread || written === void 0) pass(part);
				else if (key !== void 0) tell({
					at: part,
					key
				});
				else {
					const text = `[${said(written)}]: ${said(part.node)}`;
					tell({
						at: part,
						keys: this.#types.keys(at),
						text
					});
				}
				continue;
			}
			const answers = "at" in found && node.type === "CallExpression" ? this.#answers(found.at, node, at) : void 0;
			for (const each of answers ?? []) pass(each);
			if (answers === void 0) tell({
				at,
				keys: this.#types.keys(at)
			});
		}
	}
	/** What a call answers with, as far as the program's own text says. */
	#answers(at, node, asked) {
		const callee = bare(node.callee);
		const method = callee.type === "MemberExpression" ? keyOf$1(callee.property, callee.computed) : void 0;
		const [first] = node.arguments;
		if (callee.type === "MemberExpression" && KEEPS.has(method ?? "")) {
			const more = method === "concat" ? node.arguments : [];
			return [callee.object, ...more].map((each) => ({
				...at,
				node: each
			}));
		}
		const made = method === "map" || method === "flatMap" ? first : node.callee;
		if (made === void 0) return void 0;
		const fn = this.#values.follow({
			...at,
			node: made
		});
		if (!("at" in fn) || !isFunction(fn.at.node)) return void 0;
		return this.#isReadElsewhere(fn, asked) ? [] : this.#values.returned(fn.at);
	}
};
// architecture/spoken.ts
function spokenIn(facts, { edges }) {
	const isNamed = ({ packages, tables, makers }) => [...facts.values()].some(({ written, words }) => written.some(({ specifier }) => packages.test(specifier)) || [...tables, ...makers].some((name) => words.has(name)));
	const named = LIBRARIES.filter(isNamed);
	const all = named.length > 0 ? named : [ON_MYSQL];
	if (all.length === 1) return {
		all,
		within: () => () => all
	};
	const links = grouped(edges.filter(({ runtime }) => runtime), ({ from }) => from, ({ to }) => to);
	/** The files that load each library as they run, by themselves or by another. */
	const loading = LIBRARIES.map((library) => ({
		library,
		files: reaching(links, [...facts].filter(([, { written }]) => written.some(({ specifier, runtime }) => runtime && library.packages.test(specifier))).map(([file]) => file))
	}));
	const loaded = (holds) => new Set(loading.filter(({ files }) => holds(files)).map(({ library }) => library));
	return {
		all,
		within: (tables) => {
			const declaring = (names) => new Set([...names].flatMap((name) => [...tables.by.get(name) ?? []]));
			const ofProgram = [declaring(tables.by.keys()), loaded(({ size }) => size > 0)];
			const known = /* @__PURE__ */ new Map();
			return (file) => {
				const before = known.get(file);
				if (before !== void 0) return before;
				const told = [
					declaring(tables.in.get(file) ?? []),
					loaded((files) => files.has(file)),
					...ofProgram
				].find(({ size }) => size === 1);
				const libraries = told === void 0 ? all : [...told];
				known.set(file, libraries);
				return libraries;
			};
		}
	};
}
// architecture/sql-text.ts
const TEMPLATES = /* @__PURE__ */ new Set([
	"sql",
	"$queryRaw",
	"$executeRaw"
]);
/** Methods whose first argument is SQL and nothing else. */
const UNSAFE = /* @__PURE__ */ new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
/** Runs a statement Prisma keeps in a file of its own, which is in no text of the program. */
const TYPED = "$queryRawTyped";
/** Methods many libraries name so: what the text does not say is SQL there only where a database is asked, or a type says it is a text. */
const RUNS = /* @__PURE__ */ new Set([
	"execute",
	"query",
	"unsafe",
	"$queryRaw",
	"$executeRaw"
]);
const LIBRARY = /^(?:drizzle-orm(?:\/|$)|@prisma\/client(?:\/|$))/;
/** What a builder's own query begins with, which is read where it is built. */
const BUILDS = /* @__PURE__ */ new Set([
	"select",
	"selectDistinct",
	"selectDistinctOn",
	"insert",
	"update",
	"delete"
]);
/** Whether a file may hold SQL at all, so that one without any is not walked again. */
const mayHoldSql = ({ holdsSql, words }, functions, libraries) => holdsSql || [
	...TEMPLATES,
	...UNSAFE,
	...RUNS,
	TYPED,
	"raw",
	...functions
].some((word) => words.has(word)) || libraries.some(({ runs, files }) => [...runs, ...files].some((word) => words.has(word)));
/** How many times over a text may write what it is built from: `b = a + a`, `c = b + b` and on doubles without end. */
const LONGEST = 64;
/** What no function of the library takes for a text or a list; most calls are given one of these, and their function is then not looked up. */
const NO_TEXT = /* @__PURE__ */ new Set([
	"ArrowFunctionExpression",
	"FunctionExpression",
	"ObjectExpression",
	"JSXElement"
]);
var SqlText = class {
	#values;
	#rules;
	#tally;
	#functions;
	/** Every text known to be SQL, by the node that writes it. */
	#sites = /* @__PURE__ */ new Map();
	/** The ways each part of a text may be written, one for each value it may have. */
	#ways = /* @__PURE__ */ new Map();
	/** What a name that leads back to itself is written as there, by all of its ways that do not. */
	#again = /* @__PURE__ */ new Map();
	/** Every text a database is given whole. */
	#run = /* @__PURE__ */ new Set();
	#fragments = /* @__PURE__ */ new Set();
	#strays = [];
	/** What may be a text or a call that runs one, judged once it is known which libraries each file uses. */
	#met = [];
	/** The libraries whose clients each text is given to, where the program says which they are. */
	#askedOf = /* @__PURE__ */ new Map();
	#known = {
		tables: /* @__PURE__ */ new Map(),
		librariesOf: () => []
	};
	constructor(values, tally, rules) {
		this.#values = values;
		this.#tally = tally;
		this.#rules = rules;
		this.#functions = new Set(rules.functions);
	}
	visit(at, parent) {
		const { node } = at;
		const isPart = parent?.type === "BinaryExpression" && parent.operator === "+";
		switch (node.type) {
			case "TaggedTemplateExpression":
			case "NewExpression":
			case "CallExpression":
				this.#met.push(at);
				return;
			case "Literal":
			case "TemplateLiteral":
			case "BinaryExpression":
				if (parent?.type !== "TaggedTemplateExpression" && !isPart && this.#mayBeSql(node)) this.#strays.push(at);
				return;
		}
	}
	#mayBeSql(node, libraries = this.#rules.libraries) {
		return textsOf(node).some((text) => libraries.some(({ dialect }) => readsAsSql(text, dialect)));
	}
	#begins(text) {
		return this.#rules.libraries.some(({ dialect }) => beginsStatement(text, dialect));
	}
	#meet(at) {
		const { node } = at;
		if (node.type !== "TaggedTemplateExpression") {
			if (node.type === "CallExpression" || node.type === "NewExpression") this.#call(at, node);
		} else if (this.#isSql(at, node)) {
			this.#fragments.add(at);
			this.#ask(node, this.#makersOf({
				...at,
				node: node.tag
			}));
		} else if (this.#mayBeSql(node.quasi)) this.#strays.push(at);
	}
	/** The libraries whose client an expression is; where the program uses one alone nobody asks. */
	#makersOf(client) {
		return this.#rules.libraries.length > 1 ? this.#rules.clients.madeBy(client) : [];
	}
	#ask(node, libraries) {
		const known = this.#askedOf.get(node) ?? /* @__PURE__ */ new Set();
		for (const each of libraries) known.add(each);
		this.#askedOf.set(node, known);
	}
	/** Whether a template is SQL: by its tag, a client among them, by the statement it begins, or by a table it holds. */
	#isSql(at, { tag, quasi }) {
		const name = calledName(tag, at.scope);
		return name !== void 0 && (TEMPLATES.has(name) || this.#functions.has(name)) || this.#isLibrary({
			...at,
			node: tag
		}, "sql") || this.#begins(textsOf(quasi)[0] ?? "") || quasi.expressions.some((each) => this.#rules.tablesOf({
			...at,
			node: each
		}).length > 0) || this.#rules.clients.runs({
			...at,
			node: tag
		}, this.#known.librariesOf(at.module.file));
	}
	/** Whether an expression is a member the database library names so: `sql`, `sql.raw`, `Prisma.raw`. */
	#isLibrary(at, ...names) {
		return names.includes(this.#ofLibrary(at) ?? "");
	}
	/** What the database library names what an expression comes to. */
	#ofLibrary(at) {
		const found = this.#values.follow(at);
		return "package" in found && LIBRARY.test(found.package) ? found.name.split(".").at(-1) : void 0;
	}
	#isRaw(callee, at) {
		return this.#isLibrary({
			...at,
			node: callee
		}, "raw");
	}
	#call(at, node) {
		const [text] = node.arguments;
		if (text === void 0) return;
		const libraries = this.#known.librariesOf(at.module.file);
		const callee = bare(node.callee);
		const name = calledName(callee, at.scope) ?? "";
		const own = NO_TEXT.has(bare(text).type) ? void 0 : this.#ofLibrary({
			...at,
			node: callee
		});
		if (own === "join") {
			this.#fragments.add(at);
			return;
		}
		if (name === TYPED) {
			this.#tally.stop(at);
			return;
		}
		const isRaw = own === "raw";
		const isOnlySql = UNSAFE.has(name) || this.#functions.has(name) || isRaw;
		const isFile = libraries.some(({ files }) => files.includes(name));
		const isClients = isFile || libraries.some(({ runs }) => runs.includes(name));
		if (!isOnlySql && !isClients && !RUNS.has(name)) return;
		const client = callee.type === "MemberExpression" ? {
			...at,
			node: callee.object
		} : void 0;
		const isAsked = client !== void 0 && this.#rules.clients.runs(client, libraries);
		if (isClients && !isAsked) return;
		if (isFile) {
			this.#tally.stop(at);
			return;
		}
		const isSql = isOnlySql || isAsked;
		this.#given({
			...at,
			node: text
		}, isSql, {
			isWhole: isSql && !isRaw,
			by: client === void 0 ? [] : this.#makersOf(client)
		});
	}
	/** SQL given to a builder where a table would stand; whether it is SQL at all. */
	table(at) {
		const pieces = this.#compose(at, (writing) => this.#whole(at, "fragments", writing));
		if (pieces === void 0) return false;
		this.#site(at, [{
			text: "FROM ",
			by: at
		}, ...pieces]);
		return true;
	}
	/** An argument that is SQL: a text, an object that holds it, or a fragment; `isWhole` where a database runs it as it is, `by` whose client is given it. */
	#given(at, isSql, { isWhole, by }) {
		new Question(this.#values.steps, {
			place: placeOf,
			work: (on, { pass }) => {
				const held = on === at ? isSql : true;
				this.#take(on, {
					isSql: held,
					isWhole: on === at ? isWhole : true,
					by,
					pass
				});
			}
		}).ask(at);
	}
	#take(at, { isSql, isWhole, by, pass }) {
		const pieces = this.#textAt(at);
		this.#ask(at.node, by);
		if (isWhole) this.#run.add(at.node);
		if (pieces !== void 0) {
			this.#site(at, pieces);
			return;
		}
		const sides = this.#compose(at, (writing) => this.#sides(at, "texts", writing));
		for (const [index, found] of this.#values.each(at).entries()) {
			if ("at" in found) {
				const { node } = found.at;
				if (this.#isFragment(found.at)) {
					const text = (node.type === "CallExpression" && this.#isRaw(node.callee, found.at) ? node.arguments[0] : void 0) ?? node;
					if (isWhole) this.#run.add(text);
					this.#ask(text, by);
					this.#fragments.add(found.at);
					continue;
				}
				if (this.#compose(found.at, (writing) => this.#made(found.at, "fragments", writing)) !== void 0) continue;
				const inner = this.#textsIn(found.at, by);
				for (const each of inner ?? []) pass(each);
				if (inner !== void 0) continue;
			}
			const side = sides[index];
			if (side !== void 0) {
				const text = "at" in found ? found.at : at;
				this.#site(text, side);
				this.#ask(text.node, by);
			} else if (isSql ? this.#isUnsaid(found) : this.#isString(found)) this.#tally.stop(at);
		}
	}
	/** The texts of what a client is given in place of one: `{ text: "…" }`, `new Cursor("…")`. */
	#textsIn({ node, ...at }, by) {
		if (node.type === "ObjectExpression") {
			const libraries = by.length > 0 ? by : this.#known.librariesOf(at.module.file);
			const keys = new Set(libraries.map(({ statement }) => statement));
			return heldBy({
				...at,
				node
			}).flatMap((each) => keys.has(each.key ?? "") ? [each.at] : []);
		}
		if (node.type !== "CallExpression" && node.type !== "NewExpression") return void 0;
		const made = this.#values.follow({
			...at,
			node: node.callee
		});
		const [text] = node.arguments;
		return "package" in made && this.#rules.libraries.some(({ wraps }) => wraps?.test(made.package) === true) && text !== void 0 ? [{
			...at,
			node: text
		}] : void 0;
	}
	#isFragment({ node, ...at }) {
		return node.type === "TaggedTemplateExpression" || node.type === "CallExpression" && this.#isLibrary({
			...at,
			node: node.callee
		}, "raw", "join", "identifier");
	}
	/** Whether a value may be SQL that nothing here says. A fragment is read where it is written. */
	#isUnsaid(found) {
		if (isNoText(found)) return false;
		if ("binding" in found) return !this.#isTyped(found);
		if (!("at" in found)) return true;
		if (this.#isFragment(found.at) || this.#isTyped(found.at)) return false;
		if (found.at.node.type !== "CallExpression") return true;
		const fn = this.#values.follow({
			...found.at,
			node: found.at.node.callee
		});
		if (!("at" in fn) || !isFunction(fn.at.node)) return true;
		return !this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer)).every((answer) => "at" in answer && this.#isFragment(answer.at));
	}
	/** Whether a type says that a value is a fragment of the library's, or nothing at all. */
	#isTyped(on) {
		const own = this.#rules.types.of(on).filter(({ isAlias }) => isAlias !== true).filter(({ type }) => !/^TS(?:Undefined|Null)Keyword$/.test(type.type));
		return own.length > 0 && own.every((each) => this.#isFragmentType(each));
	}
	#isFragmentType({ type, module, of }) {
		if (type.type !== "TSTypeReference") return false;
		if (of?.value !== void 0) return this.#isLibrary(of.value, "sql");
		const { typeName } = type;
		const name = typeName.type === "TSQualifiedName" ? typeName.left : typeName;
		const from = name.type === "Identifier" ? module.top.names.get(name.name)?.from : void 0;
		if (from === void 0 || !LIBRARY.test(from.specifier)) return false;
		return FRAGMENTS.has(typeName.type === "TSQualifiedName" ? typeName.right.name : from.name);
	}
	#isString(found) {
		if (!("binding" in found)) return false;
		const typings = this.#rules.types.of(found);
		return typings.length > 0 && typings.every(({ type }) => type.type === "TSStringKeyword");
	}
	#site(at, pieces) {
		this.#sites.set(at.node, {
			at,
			pieces
		});
	}
	#fragment(at) {
		const { node } = at;
		const pieces = (node.type === "CallExpression" && this.#isRaw(node.callee, at) ? void 0 : this.#compose(at, (writing) => this.#whole(at, "fragments", writing))) ?? [];
		this.#site(at, pieces);
		return pieces;
	}
	/** One text with all it is built from written out in it; unread where that has no end. */
	#compose(at, write) {
		const size = {
			from: /* @__PURE__ */ new Set(),
			written: 0,
			isEndless: false
		};
		const composed = write({
			open: /* @__PURE__ */ new Map(),
			size,
			again: /* @__PURE__ */ new Map()
		});
		if (!size.isEndless) return composed;
		this.#tally.stop(at);
		return [];
	}
	/** The text an expression comes to; none where one of its values is no text. */
	#textAt(at) {
		return this.#compose(at, (writing) => this.#whole(at, "texts", writing));
	}
	/**
	* Each way a part of a text may be written. Where one of them is being
	* written already the text leads back to itself, as in `text = text + more`:
	* there it is written by those of its ways that do not, so that each way
	* stands in the text once with what may come before it.
	*/
	#written(to, { all, opens }, writing) {
		const { open, back, size, again } = writing;
		const { steps } = this.#values;
		steps.taken += 1;
		size.written += 1;
		for (const each of opens) size.from.add(each);
		size.isEndless ||= size.written > LONGEST * (size.from.size + 1);
		const isLeftOut = () => size.isEndless || back?.isMet === true;
		if (isLeftOut()) return [];
		let outermost = open.get(to);
		if (outermost === void 0) {
			const [few, many] = open.size < opens.size ? [open, opens] : [opens, open];
			steps.taken += few.size;
			const inside = [...few.keys()].filter((each) => many.has(each));
			if (inside.length === 0) {
				open.set(to, open.size);
				const sides = all.map((way) => written(way, writing));
				open.delete(to);
				return sides;
			}
			outermost = Math.min(...inside.map((each) => open.get(each) ?? 0));
		}
		for (let each = back; each !== void 0 && outermost < each.depth; each = each.outer) {
			each.isMet = true;
			each.isOther ||= each.to !== to;
		}
		if (isLeftOut()) return [];
		const names = [to, ...open.keys()].filter((each) => this.#ways.has(each));
		const known = this.#again.get(to) ?? again.get(names.join());
		if (known !== void 0) {
			size.written += known.reduce((sum, each) => sum + (each?.length ?? 0), 0);
			return known;
		}
		const tried = all.filter((way) => way.opens === to || !open.has(way.opens)).map((way) => {
			const inner = {
				to,
				depth: open.size,
				outer: back,
				isMet: false,
				isOther: false
			};
			return {
				inner,
				pieces: written(way, {
					...writing,
					back: inner
				})
			};
		});
		const sides = tried.filter(({ inner }) => !inner.isMet).map(({ pieces }) => pieces);
		if (tried.some(({ inner }) => inner.isOther)) again.set(names.join(), sides);
		else if (!size.isEndless) this.#again.set(to, sides);
		return sides;
	}
	#sides(at, of, writing) {
		const to = placeIn(of, placeOf(at));
		const known = this.#ways.get(to);
		if (known !== void 0) return this.#written(to, known, writing);
		const all = this.#values.each(at).map((found) => ({
			opens: markOf(placeOf(found)),
			write: (inner) => of === "texts" ? this.#text(found, inner) : this.#side(found, inner)
		}));
		const ways = {
			all,
			opens: new Set(all.map(({ opens }) => opens))
		};
		this.#ways.set(to, ways);
		return this.#written(to, ways, writing);
	}
	/** What an expression writes, and for a text what is put behind it later; none where one of its values writes nothing the program says. */
	#whole(at, of, writing) {
		const to = placeIn(of, placeOf(at));
		const isInside = writing.open.has(to);
		const sides = this.#sides(at, of, writing);
		if (sides.some((side) => side === void 0)) return void 0;
		const pieces = this.#apart(sides.filter((side) => side !== void 0), at);
		if (of === "fragments" || isInside) return pieces;
		const added = this.#values.changes(at).filter(({ does }) => does === "add");
		return [...pieces, ...added.flatMap((each) => written({
			opens: to,
			write: (inner) => this.#part(each.at, inner)
		}, writing) ?? [])];
	}
	/** Texts of which one is written, each apart from the next; the new line ends a comment. */
	#apart(sides, by) {
		return sides.flatMap((side, index) => {
			if (index === 0) return side;
			const first = side.find((piece) => !("text" in piece) || piece.text.trim() !== "");
			return [{
				text: `\n${first !== void 0 && "text" in first && this.#begins(first.text) ? "" : ""}`,
				by
			}, ...side];
		});
	}
	/** The text of one fragment, the fragments it holds written out in it. */
	#pieces(at, { quasi }, writing) {
		return textsOf(quasi).flatMap((text, index) => {
			const hole = quasi.expressions[index];
			const piece = {
				text,
				by: at
			};
			return hole === void 0 ? [piece] : [piece, ...this.#hole(at, hole, writing)];
		});
	}
	#hole(by, node, writing) {
		const hole = {
			...by,
			node
		};
		const sides = this.#sides(hole, "fragments", writing);
		const known = sides.filter((side) => side !== void 0);
		return this.#apart(known.length < sides.length ? [[{
			hole,
			by
		}], ...known] : known, by);
	}
	/** What one value of a hole writes into the text; none where it is a parameter, a column or a table. */
	#side(found, writing) {
		if ("package" in found) return found.name.endsWith("empty") ? [] : void 0;
		if (isAbsent(found)) return [];
		if (!("at" in found)) return void 0;
		const { at } = found;
		const { node } = at;
		if (!this.#isFragment(at)) return this.#made(at, "fragments", writing);
		if (node.type === "TaggedTemplateExpression") return this.#pieces(at, node, writing);
		const [first] = node.type === "CallExpression" ? node.arguments : [];
		if (node.type !== "CallExpression" || first === void 0) return void 0;
		const text = {
			...at,
			node: first
		};
		if (this.#isRaw(node.callee, at)) return this.#whole(text, "texts", writing);
		if (this.#isLibrary({
			...at,
			node: node.callee
		}, "identifier")) {
			const name = this.#whole(text, "texts", writing);
			const quote = {
				text: "",
				by: at
			};
			return name === void 0 ? void 0 : [
				quote,
				...name,
				quote
			];
		}
		return this.#joined(at, node, writing);
	}
	/** `sql.join([…], …)`, written out where the list is. */
	#joined(at, node, writing) {
		const [first, second] = node.arguments;
		if (first === void 0) return void 0;
		const between = second === void 0 ? [{
			text: ", ",
			by: at
		}] : this.#hole(at, second, writing);
		const listed = this.#listed({
			...at,
			node: first
		}, between, (each) => this.#hole(each, each.node, writing));
		return listed === void 0 ? void 0 : [{
			text: "",
			by: at
		}, ...listed];
	}
	/** The parts of a list with something between them, what is pushed to it later among them. */
	#listed(list, between, part) {
		const found = this.#values.follow(list);
		if (!("at" in found) || found.at.node.type !== "ArrayExpression") return void 0;
		const added = this.#values.changes(list).filter(({ does }) => does === "add");
		return [...heldBy(found.at), ...added].flatMap(({ at }, index) => [...index === 0 ? [] : between, ...part(at)]);
	}
	/** What a function of the program that is called here answers with. */
	#made(at, of, writing) {
		if (at.node.type !== "CallExpression") return void 0;
		const fn = this.#values.follow({
			...at,
			node: at.node.callee
		});
		const answers = "at" in fn ? this.#values.returned(fn.at) : [];
		if (!("at" in fn) || answers.length === 0) return void 0;
		const to = placeIn(of, placeOf(fn));
		const all = answers.map((answer) => ({
			opens: to,
			write: (inner) => this.#whole(answer, of, inner)
		}));
		const sides = this.#written(to, {
			all,
			opens: /* @__PURE__ */ new Set([to])
		}, writing);
		return sides.some((side) => side === void 0) ? void 0 : this.#apart(sides.filter((side) => side !== void 0), at);
	}
	/** A part of a text: what it spells, or a hole. */
	#part(at, writing) {
		return this.#whole(at, "texts", writing) ?? [{
			hole: at,
			by: at
		}];
	}
	/** The text an expression spells, with a hole for each part it does not; none where it is no text at all. */
	#text(found, writing) {
		if (!("at" in found)) return void 0;
		const { at } = found;
		const { node } = at;
		const inner = (each) => this.#part({
			...at,
			node: each
		}, writing);
		switch (node.type) {
			case "Literal": return typeof node.value === "string" ? [{
				text: node.value,
				by: at
			}] : void 0;
			case "TemplateLiteral": return textsOf(node).flatMap((text, index) => {
				const hole = node.expressions[index];
				return hole === void 0 ? [{
					text,
					by: at
				}] : [{
					text,
					by: at
				}, ...inner(hole)];
			});
			case "BinaryExpression": {
				if (node.operator !== "+") return void 0;
				const sides = [...inner(node.left), ...inner(node.right)];
				return sides.some((piece) => "text" in piece) ? [{
					text: "",
					by: at
				}, ...sides] : void 0;
			}
			case "CallExpression": return this.#textCall(at, node, writing);
			default: return;
		}
	}
	#textCall(at, node, writing) {
		const made = this.#made(at, "texts", writing);
		const callee = bare(node.callee);
		if (made !== void 0 || callee.type !== "MemberExpression") return made;
		const method = keyOf$1(callee.property, callee.computed);
		const text = {
			...at,
			node: callee.object
		};
		if (method === "trim") return this.#part(text, writing);
		if (method !== "join") return void 0;
		const [separator] = node.arguments;
		const between = separator === void 0 ? [{
			text: ",",
			by: at
		}] : this.#part({
			...at,
			node: separator
		}, writing);
		return this.#listed(text, between, (each) => this.#part(each, writing));
	}
	/** Reads all the SQL, now that every table is known. */
	finish(known) {
		this.#known = known;
		for (const at of this.#met) this.#meet(at);
		const taken = new Set([...this.#sites.values()].flatMap(({ pieces }) => [...writersOf(pieces)]));
		for (const at of [...this.#fragments].toSorted(inSource).toReversed()) {
			if (taken.has(at.node)) continue;
			for (const node of writersOf(this.#fragment(at))) taken.add(node);
		}
		for (const at of this.#strays.toSorted(inSource).toReversed()) {
			if (taken.has(at.node)) continue;
			const isTemplate = at.node.type === "TaggedTemplateExpression";
			const pieces = isTemplate ? this.#fragment(at) : this.#textAt(at) ?? [];
			for (const node of writersOf(pieces)) taken.add(node);
			const text = isTemplate ? at.node.quasi : at.node;
			const isKnown = this.#librariesOf(at, pieces).filter((library) => this.#mayBeSql(text, [library])).some((library) => this.#readIn(library, pieces, false).uses.length > 0);
			if (isTemplate && !isKnown) this.#sites.delete(at.node);
			else if (!isTemplate && isKnown) this.#tally.stop(at);
		}
		const held = new Set([...this.#sites].flatMap(([node, { pieces }]) => [...writersOf(pieces)].filter((each) => each !== node)));
		const read = /* @__PURE__ */ new Set();
		const sites = [...this.#sites.values()].toSorted((one, other) => inSource(one.at, other.at));
		const cover = (at, pieces) => {
			const { node } = at;
			if (read.has(node)) return;
			read.add(node);
			for (const each of writersOf(pieces)) read.add(each);
			this.#read(at, pieces);
		};
		for (const { at, pieces } of sites) if (!held.has(at.node)) cover(at, pieces);
		for (const { at, pieces } of sites) cover(at, pieces);
	}
	/**
	* Which libraries a text is written for, by the nearest fact that says one:
	* whose client it is given to, the tables it names, then what its file says.
	*/
	#librariesOf({ node, module }, pieces) {
		const { libraries } = this.#rules;
		if (libraries.length === 1) return libraries;
		const asked = this.#askedOf.get(node);
		if (asked !== void 0 && asked.size > 0) return [...asked];
		const named = this.#namedIn(pieces);
		return named.size === 1 ? [...named] : this.#known.librariesOf(module.file);
	}
	/** The libraries that declare the tables whose names stand anywhere in a text, or that it holds. */
	#namedIn(pieces) {
		const tables = [...this.#known.tables];
		const held = new Set(pieces.flatMap((piece) => {
			if ("text" in piece) return [];
			const { hole } = piece;
			const owner = hole.node.type === "MemberExpression" ? hole.node.object : void 0;
			return [hole.node, ...owner === void 0 ? [] : [owner]].flatMap((node) => this.#rules.tablesOf({
				...hole,
				node
			}));
		}));
		const text = pieces.map((piece) => "text" in piece ? piece.text : " ").join("");
		const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_$]+/gu));
		const isNamed = (name) => (name.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? []).every((word) => words.has(word));
		return new Set(tables.filter(([name, { table }]) => held.has(table) || isNamed(name)).flatMap(([, { by }]) => [...by]));
	}
	/** Reads a text in each dialect it may be written in. What one of them stops at another may explain. */
	#read(at, pieces) {
		const isWhole = this.#run.has(at.node);
		const readings = this.#librariesOf(at, pieces).map((library) => this.#readIn(library, pieces, isWhole));
		const isExplained = ({ from, isUnknown }, own) => isUnknown !== true && readings.some((each) => missedIn(each, from) < missedIn(own, from));
		const told = /* @__PURE__ */ new Set();
		const isNew = ({ module, node }, what) => {
			const mark = `${module.file} ${node.start} ${what}`;
			return !told.has(mark) && told.add(mark).has(mark);
		};
		for (const reading of readings) {
			for (const { by, table, does } of reading.uses) if (isNew(by, `${does} ${table}`)) this.#tally.use(by, table, does);
			for (const stop of reading.stops) if (!isExplained(stop, reading) && isNew(stop.by, stop.text)) this.#tally.stop(stop.by, stop.text);
		}
	}
	#readIn({ dialect }, pieces, isWhole) {
		const { uses, unread, loose, foreign } = readSql(pieces, dialect);
		const named = this.#namesIn(dialect);
		const found = uses.map((use) => ({
			...use,
			tables: this.#tables(use, named)
		}));
		const isLost = (hole) => this.#values.each(hole).some((each) => this.#isUnsaid(each));
		return {
			foreign,
			uses: found.flatMap(({ by, does, tables }) => (tables ?? []).map((table) => ({
				by,
				table,
				does
			}))),
			stops: [
				...found.filter(({ tables }) => tables === void 0).map(({ by, from, table }) => ({
					by,
					from,
					text: "name" in table ? table.name : said(table.hole.node),
					isName: true
				})),
				...unread,
				...loose.filter(({ hole, begins }) => {
					const isStatement = begins === "part" || begins === "text" && isWhole;
					return this.#rules.tablesOf(hole).length > 0 || isStatement && isLost(hole);
				}).map(({ by, hole, from }) => ({
					by,
					from,
					text: said(hole.node)
				}))
			]
		};
	}
	/** What the map calls each table, by what a dialect knows it by. */
	#namesIn({ lexis }) {
		return new Map([...this.#known.tables].map(([text, { table }]) => [keyOf({
			is: "name",
			text
		}, lexis), table]));
	}
	/** The tables one use names; none given back where nothing says which they are. */
	#tables({ table, column }, named) {
		if ("name" in table) {
			const known = named.get(table.key);
			return known === void 0 ? void 0 : [known];
		}
		const { hole } = table;
		const found = this.#values.follow(hole);
		const at = "at" in found ? found.at : hole;
		if (column === true) {
			const owner = at.node.type === "MemberExpression" ? at.node.object : void 0;
			const tables = owner === void 0 ? [] : this.#rules.tablesOf({
				...at,
				node: owner
			});
			return tables.length === 0 ? void 0 : tables;
		}
		const tables = this.#rules.tablesOf(hole);
		if (tables.length > 0) return tables;
		if (at.node.type !== "CallExpression") return void 0;
		const { callee, arguments: given } = at.node;
		const name = calledName(callee, at.scope);
		const [first] = given;
		if (name === "as" || this.#isRaw(callee, at)) return [];
		if (name !== "getTableName" || first === void 0) return void 0;
		const owner = this.#rules.tablesOf({
			...at,
			node: first
		});
		return owner.length === 0 ? void 0 : owner;
	}
};
/** How much of a statement a reading missed: the names of so many tables, or how it is put together, which is more than any. */
function missedIn({ foreign, stops }, statement) {
	const own = stops.filter(({ from }) => from === statement);
	return !foreign.has(statement) && own.every(({ isName }) => isName === true) ? own.length : 1e400;
}
/** The fragments' types: Drizzle's own and what all of them are to it, and Prisma's. */
const FRAGMENTS = /* @__PURE__ */ new Set([
	"SQL",
	"SQLWrapper",
	"Sql"
]);
const inSource = inOrder(({ module, node }) => [
	module.file,
	node.start,
	""
]);
const placeIn = (of, place) => `${of} ${markOf(place)}`;
/** Writes one way of a part, which is open until it is written. */
function written({ opens, write }, writing) {
	const { open } = writing;
	if (open.has(opens)) return write(writing);
	open.set(opens, open.size);
	const pieces = write(writing);
	open.delete(opens);
	return pieces;
}
const writersOf = (pieces) => new Set(pieces.map(({ by }) => by.node));
/** `undefined`, `null` and `false`, which stand for a part that is left out. */
function isAbsent(found) {
	if (!("at" in found)) return isNothing(found);
	const { node } = found.at;
	return node.type === "Literal" && (node.value === null || node.value === false);
}
/** The texts an expression is written with, a template's holes and a sum's other parts left out. */
function textsOf(node) {
	switch (node.type) {
		case "Literal": return typeof node.value === "string" ? [node.value] : [];
		case "TemplateLiteral": return node.quasis.map(({ value }) => value.cooked ?? value.raw);
		case "BinaryExpression": return node.operator === "+" ? [...textsOf(node.left), ...textsOf(node.right)] : [];
		default: return [];
	}
}
/** Whether a value can be no text: a number, a literal of another kind, a query a builder makes. */
function isNoText(found) {
	if (isNothing(found) || "whole" in found) return true;
	if (!("at" in found)) return false;
	const { node } = found.at;
	if (node.type === "ArrayExpression" || isFunction(node)) return true;
	let at = node;
	while (at.type === "CallExpression" || at.type === "MemberExpression") if (at.type === "MemberExpression") {
		if (BUILDS.has(keyOf$1(at.property, at.computed) ?? "")) return true;
		at = bare(at.object);
	} else at = bare(at.callee);
	return at.type === "Identifier" && (at.name === "String" || at.name === "Number") && at !== node;
}
// architecture/drizzle.ts
/** Each method that writes, with what may follow it to say that it is a builder's. */
const WRITES$1 = /* @__PURE__ */ new Map([
	["insert", ["values", "select"]],
	["update", ["set"]],
	["delete", ["where"]]
]);
const JOINS = new Set([
	"left",
	"right",
	"inner",
	"full",
	"cross"
].flatMap((side) => [`${side}Join`, `${side}JoinLateral`]));
/** Methods that take a table to name its columns, or the row lock's table, and read none of it. */
const NAMES = /* @__PURE__ */ new Set([
	"select",
	"selectDistinct",
	"selectDistinctOn",
	"returning",
	"for",
	"groupBy",
	"orderBy"
]);
const FINDERS = /* @__PURE__ */ new Set(["findFirst", "findMany"]);
/** What declares a table, in either dialect, and the makers of tables whose names this reader does not follow. */
const TABLES = LIBRARIES.flatMap(({ tables }) => tables);
const MAKERS = LIBRARIES.flatMap(({ makers }) => makers);
function readDrizzle(program) {
	return new Drizzle(program).read();
}
var Drizzle = class {
	#values;
	#types;
	#fields;
	#program;
	#tally = new Tally();
	#spoken;
	/** Every table, by the libraries whose call declares one of its name. */
	#tables = /* @__PURE__ */ new Map();
	/** The tables each file handles. */
	#handled = /* @__PURE__ */ new Map();
	/** The table each name `db.query` offers stands for; more than one where two tables share the name. */
	#queried = /* @__PURE__ */ new Map();
	#relations = /* @__PURE__ */ new Map();
	#finds = [];
	/** Which tables something stands for, one for each value it may have. */
	#isTable;
	/** Those it stands for or holds. */
	#holdsTable;
	/** Whether it is a query built under a name, `(…).as("recent")`, for each value it may have. */
	#isBuilt;
	constructor(program) {
		this.#program = program;
		const { values } = program;
		this.#spoken = spokenIn(program.facts, values.graph);
		this.#values = values;
		this.#types = new Types(values);
		this.#fields = new Fields(values, this.#types);
		this.#isTable = new Question(values.steps, {
			place: placeOf,
			work: (on, { tell, pass }) => {
				for (const found of values.each(on)) {
					if (!("at" in found)) continue;
					const table = this.#declared(found.at);
					if (table !== void 0) tell(table);
					const original = this.#aliased(found.at);
					if (original !== void 0) pass(original);
				}
			}
		});
		this.#holdsTable = new Question(values.steps, {
			place: placeOf,
			work: (on, { tell, pass }) => {
				for (const table of this.#tablesOf(on)) tell(table);
				for (const { at } of values.changes(on)) pass(at);
				for (const found of values.each(on)) if ("whole" in found) for (const { spot } of values.exports(found.whole)) pass(spot);
				else if ("at" in found) for (const { at } of heldBy(found.at)) pass(at);
			}
		});
		this.#isBuilt = new Question(values.steps, {
			place: placeOf,
			work: (on, { tell, pass }) => {
				for (const found of values.each(on)) {
					const { node } = "at" in found ? found.at : on;
					const callee = node.type === "CallExpression" ? bare(node.callee) : void 0;
					if (!("at" in found) || callee === void 0) tell("no");
					else if (callee.type === "MemberExpression" && keyOf$1(callee.property, callee.computed) === "as") tell("yes");
					else {
						const fn = values.follow({
							...found.at,
							node: callee
						});
						const answers = "at" in fn ? values.returned(fn.at) : [];
						for (const each of answers) pass(each);
						if (answers.length === 0) tell("no");
					}
				}
			}
		});
	}
	read() {
		const modules = this.#opened(this.#handing());
		const clients = new Clients(this.#values, this.#types, modules);
		const texts = new SqlText(this.#values, this.#tally, {
			tablesOf: (at) => this.#tablesOf(at),
			libraries: this.#spoken.all,
			clients,
			types: this.#types,
			functions: this.#program.sql
		});
		visitEach(this.#values, modules, (at, around) => {
			this.#visit(at, around, clients, texts);
			texts.visit(at, around.at(-1));
		});
		for (const { at, call } of this.#finds) this.#find(at, call);
		texts.finish({
			tables: new Map([...this.#tables].map(([table, by]) => [table, {
				table,
				by
			}])),
			librariesOf: this.#spoken.within({
				by: this.#tables,
				in: this.#handled
			})
		});
		return {
			tables: new Set(this.#tables.keys()),
			uses: this.#tally.uses,
			unread: this.#tally.unread,
			handsOut: (file) => new Set(this.#values.exports(file).flatMap(({ spot }) => this.#tablesWithin(spot)))
		};
	}
	/** The files that take a table of another, or use a word this reader knows. */
	#opened(handing) {
		const taking = new Set(this.#values.graph.edges.filter(({ to, runtime }) => runtime && handing.has(to)).map(({ from }) => from));
		const opens = (facts) => WORDS.some((word) => facts.words.has(word)) || mayHoldSql(facts, this.#program.sql, this.#spoken.all);
		return [...this.#program.facts].filter(([file, facts]) => taking.has(file) || opens(facts)).map(([file]) => this.#values.module(file)).filter((module) => module !== void 0);
	}
	/**
	* What stands at a client's `query`: the whole of it, or the key one of its
	* queries is taken by. The last two keys say so, those written there or those
	* a name was taken apart by. With `clients`, `query` is that of a known client.
	*/
	#queriesAt(spot, clients) {
		return this.#values.each(spot).flatMap((found) => {
			const { key, of } = takenBy(found) ?? {};
			if (key === void 0 || of === void 0) return [];
			if (key === "query" && this.#isClient(found, of, clients)) return ["whole"];
			return (typeof of === "string" ? of === "query" : this.#values.each(of).some((owner) => takenBy(owner)?.key === "query")) ? [{ one: key }] : [];
		});
	}
	#isClient(found, of, clients) {
		if (clients === void 0) return true;
		if ("binding" in found) return clients.holds(found);
		return typeof of !== "string" && clients.is(of);
	}
	/** Every file that exports a table, its own or one it hands on, or a client's `query`; each table is then a name of `db.query`. */
	#handing() {
		const importers = grouped(this.#values.graph.edges.filter(({ runtime }) => runtime), ({ to }) => to, ({ from }) => from);
		const handing = /* @__PURE__ */ new Set();
		const seen = new Set([...this.#program.facts].filter(([, { words }]) => [...TABLES, "query"].some((word) => words.has(word))).map(([file]) => file));
		for (const file of seen) {
			for (const { name, spot } of this.#values.exports(file)) {
				const tables = this.#tablesOf(spot);
				if (tables.length > 0) this.#queried.set(name, /* @__PURE__ */ new Set([...this.#queried.get(name) ?? [], ...tables]));
				if (this.#tablesWithin(spot).length > 0 || this.#queriesAt(spot).length > 0) handing.add(file);
			}
			if (handing.has(file)) for (const each of importers.get(file) ?? []) seen.add(each);
		}
		return handing;
	}
	/** What Drizzle names what an expression comes to; none where it is not Drizzle's. */
	#ofLibrary(at) {
		const found = this.#values.follow(at);
		return "package" in found && /^drizzle-orm(?:\/|$)/.test(found.package) ? found.name : void 0;
	}
	#isLibrary(at, ...called) {
		return called.includes(this.#ofLibrary(at) ?? "");
	}
	/** The table a `pgTable(…)` or a `mysqlTable(…)` declares. */
	#declared({ node, ...at }) {
		const [name] = node.type === "CallExpression" && this.#isLibrary({
			...at,
			node: node.callee
		}, ...TABLES) ? node.arguments : [];
		return name === void 0 ? void 0 : keyOf$1(name, true);
	}
	/** The table an `alias(…)` gives another name, or `.enableRLS()` hands on. */
	#aliased({ node, ...at }) {
		if (node.type !== "CallExpression") return void 0;
		const callee = bare(node.callee);
		if (callee.type === "MemberExpression" && keyOf$1(callee.property, callee.computed) === "enableRLS") return {
			...at,
			node: callee.object
		};
		const [first] = node.arguments;
		return this.#isLibrary({
			...at,
			node: callee
		}, "alias", "aliasedTable") && first !== void 0 ? {
			...at,
			node: first
		} : void 0;
	}
	#tablesOf(spot) {
		return this.#isTable.ask(spot);
	}
	#tablesWithin(spot) {
		return this.#holdsTable.ask(spot);
	}
	#holds(at) {
		const tables = this.#tablesOf(at);
		if (tables.length > 0) return { tables };
		if (this.#queriesAt(at).some((each) => each !== "whole" && this.#queried.has(each.one))) return "query";
		return this.#tablesWithin(at).length > 0 ? "collection" : void 0;
	}
	#visit(at, around, clients, texts) {
		const { node } = at;
		switch (node.type) {
			case "Identifier":
			case "ThisExpression":
				if (names(node, around)) return;
				this.#handle(at);
				this.#mention(at, this.#holds(at) ?? this.#holdsQueries(at, clients), around);
				return;
			case "ImportExpression":
				this.#mention(at, this.#holds(at), around);
				return;
			case "MemberExpression":
				this.#member(at, node, around, clients);
				return;
			case "CallExpression":
				this.#call(at, node, around, clients, texts);
				return;
		}
	}
	/** Notes which tables a file handles, where they may tell in which of two dialects its SQL is. */
	#handle(at) {
		if (this.#spoken.all.length === 1) return;
		const { file } = at.module;
		const known = this.#handled.get(file) ?? /* @__PURE__ */ new Set();
		for (const table of this.#tablesWithin(at)) known.add(table);
		this.#handled.set(file, known);
	}
	#holdsQueries(at, clients) {
		return this.#queriesAt(at, clients).includes("whole") ? "query" : void 0;
	}
	#member(at, node, around, clients) {
		const object = {
			...at,
			node: node.object
		};
		if (this.#holdsAny(object)) {
			if (this.#holds(object) !== "collection") return;
			const holds = this.#holds(at);
			const key = keyOf$1(node.property, node.computed);
			const isLost = this.#values.each(at).some((each) => "at" in each && placeOf(each.at) === placeOf(at));
			if (holds !== void 0) this.#mention(at, holds, around);
			else if (isLost && key !== "length") this.#tally.stop(at);
			return;
		}
		this.#ofQuery(at, node, around, clients);
	}
	/** A member of a client's `query`, of one of the queries in it, or `query` itself. */
	#ofQuery(at, node, around, clients) {
		const object = {
			...at,
			node: node.object
		};
		const key = keyOf$1(node.property, node.computed);
		const queries = this.#queriesAt(object);
		if (queries.includes("whole")) {
			this.#queries(at, node, key, around, clients);
			return;
		}
		const isFinder = FINDERS.has(key ?? "") && queries.some((each) => each !== "whole" && this.#queried.has(each.one));
		if (!isFinder && (key !== "query" || !clients.is(object))) return;
		const { parent, child, depth } = standing(node, around);
		const isCalled = parent?.type === "CallExpression" && parent.callee === child;
		const isOwner = parent?.type === "MemberExpression" && parent.object === child;
		if (isCalled || !isFinder && (isOwner || this.#rests(at, "query", parent, child, around.slice(0, depth)))) return;
		this.#tally.stop(at);
	}
	/** Whether what a member stands on may hold a table at all, told from the names the whole of it begins with. */
	#holdsAny(at) {
		const root = bare(at.node);
		const holdsAny = (node) => this.#holdsAny({
			...at,
			node
		});
		if (root.type === "MemberExpression") return holdsAny(root.object);
		if (root.type === "ConditionalExpression") return holdsAny(root.consequent) || holdsAny(root.alternate);
		if (root.type === "LogicalExpression") return holdsAny(root.left) || holdsAny(root.right);
		const holds = root.type === "Identifier" || root.type === "ThisExpression" || moduleOf(root, at.scope) !== void 0 ? this.#holds({
			...at,
			node: root
		}) : void 0;
		return holds !== void 0 && holds !== "query";
	}
	/** One of the queries of `db.query`. */
	#queries(at, node, key, around, clients) {
		if (key === void 0) {
			const isFound = chained(node, around).some((each) => FINDERS.has(each));
			const isAsked = this.#queriesAt({
				...at,
				node: node.object
			}, clients).includes("whole");
			if (this.#queried.size > 0 && (isFound || isAsked)) this.#tally.stop(at);
			return;
		}
		const tables = this.#queried.get(key);
		if (tables === void 0) return;
		const [only] = tables;
		if (tables.size > 1 || only === void 0) this.#tally.stop(at);
		else {
			this.#tally.use(at, only, "read");
			this.#mention(at, "query", around);
		}
	}
	/** One place where a table, a collection or a query stands: what is done with it there. */
	#mention(at, holds, around) {
		if (holds === void 0) return;
		const { parent, child, depth } = standing(at.node, around);
		const isOwner = parent?.type === "MemberExpression" && parent.object === child;
		if (holds === "query") {
			const rests = this.#rests(at, holds, parent, child, around.slice(0, depth));
			if (!isOwner && !rests) this.#tally.stop(at);
			return;
		}
		const tables = holds === "collection" ? [] : holds.tables;
		if (isOwner) {
			if (tables.length > 0) this.#column(at, tables, parent, around.slice(0, depth));
			return;
		}
		if (parent?.type === "TemplateLiteral" && around[depth - 1]?.type === "TaggedTemplateExpression" && tables.length > 0 || this.#rests(at, holds, parent, child, around.slice(0, depth))) return;
		const given = givenTo(at.node, around);
		if (given === void 0) {
			if (!this.#isKept(at, around)) this.#tally.stop(at);
			return;
		}
		this.#given(at, tables, given, around);
	}
	/** A table, or with none named a collection, that a call takes. */
	#given(at, tables, given, around) {
		const callee = {
			...at,
			node: given.call.callee
		};
		const isWhole = tables.length === 0;
		const does = isWhole ? void 0 : methodOf(given) ?? helped(this.#program.helpers, given, at);
		if (does !== void 0) {
			for (const table of tables) this.#tally.use(at, table, does);
			return;
		}
		if (!(isWhole ? this.#isLibrary(callee, "drizzle") : this.#isHarmless(given, callee, around))) this.#tally.stop(at, said(given.call));
	}
	/** A column of a table: a foreign key where another table's declaration names it. */
	#column(at, tables, column, around) {
		const own = around.map((each) => this.#declared({
			...at,
			node: each
		})).find((each) => each !== void 0);
		if (own !== void 0) {
			for (const table of tables) if (table !== own) this.#tally.use(at, table, "key");
			return;
		}
		const does = helped(this.#program.helpers, givenTo(column, around), at, "column");
		if (does !== void 0) for (const table of tables) this.#tally.use(at, table, does);
	}
	#isHarmless({ call }, callee, around) {
		const node = bare(call.callee);
		if (node.type === "MemberExpression") {
			if (NAMES.has(keyOf$1(node.property, node.computed) ?? "")) return true;
		}
		if (this.#ofLibrary(callee) !== void 0) return true;
		return ["one", "many"].includes(calledName(node, callee.scope) ?? "") && around.some((each) => this.#isRelations({
			...callee,
			node: each
		}));
	}
	/** Whether a value goes nowhere from here but to a name, each use of which is met in its turn. */
	#rests(at, holds, parent, child, around) {
		switch (parent?.type) {
			case "VariableDeclarator": return parent.init === child && !isInNamespace(around) && this.#isNamed(at, holds, parent);
			case "AssignmentExpression": return isKeptAs(at.scope, parent, child, around);
			case "ConditionalExpression":
			case "IfStatement": return parent.test === child;
			case "LogicalExpression": return parent.operator === "&&" && parent.left === child;
			case "ExportSpecifier":
			case "ExportDefaultDeclaration":
			case "ExpressionStatement":
			case "BinaryExpression":
			case "UnaryExpression": return true;
			default: return false;
		}
	}
	/** Whether a declaration gives what it holds to names this reader follows, taken out by their literal keys. */
	#isNamed(at, holds, parent) {
		if (parent?.type !== "VariableDeclarator") return false;
		if (parent.id.type === "Identifier" || typeof holds === "object") return true;
		return boundNames(parent.id).every((name) => {
			const binding = at.scope.find(name);
			if (binding?.path === void 0) return false;
			const named = {
				binding,
				module: at.module
			};
			if (holds === "query") return this.#queriesAt(named).some((each) => each !== "whole");
			return this.#values.each(named).every((each) => !("binding" in each) || each.binding !== binding);
		});
	}
	/** Whether a value is written into a literal that rests. */
	#isKept(at, around) {
		let { parent, child, depth } = standing(at.node, around);
		let isInside = false;
		while (parent?.type === "ObjectExpression" || parent?.type === "ArrayExpression" || parent?.type === "SpreadElement" || parent?.type === "Property" && parent.value === child) {
			isInside = true;
			({parent, child, depth} = standing(parent, around.slice(0, depth)));
		}
		return isInside && this.#rests(at, "collection", parent, child, around.slice(0, depth));
	}
	#isRelations({ node, ...at }) {
		return node.type === "CallExpression" && this.#isLibrary({
			...at,
			node: node.callee
		}, "relations");
	}
	#call(at, node, around, clients, texts) {
		const callee = {
			...at,
			node: node.callee
		};
		if (this.#ofLibrary(callee) !== void 0) {
			if (this.#isLibrary(callee, ...MAKERS)) this.#tally.stop(at);
			if (this.#isRelations(at)) this.#relate(at, node);
			if (this.#isLibrary(callee, ...TABLES)) {
				const name = this.#declared(at);
				if (name === void 0) this.#tally.stop(at);
				else {
					const by = LIBRARIES.filter(({ tables }) => this.#isLibrary(callee, ...tables));
					this.#tables.set(name, /* @__PURE__ */ new Set([...this.#tables.get(name) ?? [], ...by]));
				}
			}
			const tables = this.#tablesOf(at);
			if (tables.length > 0) this.#mention(at, { tables }, around);
			return;
		}
		if (moduleOf(node, at.scope) !== void 0) {
			this.#mention(at, this.#holds(at), around);
			return;
		}
		const written = bare(node.callee);
		if (written.type !== "MemberExpression") return;
		const name = keyOf$1(written.property, written.computed) ?? "";
		const receiver = {
			...at,
			node: written.object
		};
		if (FINDERS.has(name)) this.#finds.push({
			at,
			call: node
		});
		else if (this.#isBuilder(name, node, receiver, around)) {
			const [table] = node.arguments;
			if (table !== void 0) this.#built(at, name, {
				...at,
				node: table
			}, texts);
		}
	}
	#isBuilder(name, node, receiver, around) {
		if (JOINS.has(name)) return true;
		if (name === "from") return this.#startsQuery(receiver);
		const then = WRITES$1.get(name);
		if (then === void 0) return false;
		const after = chained(node, around);
		return then.some((each) => after.includes(each));
	}
	/** A builder's method given something the text does not say is a table. */
	#built(at, name, table, texts) {
		if (this.#tablesOf(table).length > 0) return;
		if (texts.table(table)) return;
		if (this.#isBuilt.ask(table).includes("no")) this.#tally.stop(at, `${name}(${said(table.node)})`);
	}
	/** Whether a chain of calls begins with `select`, or is `update(…).set(…)`: `Array.from` and its like begin with none. */
	#startsQuery(receiver) {
		const found = this.#values.follow(receiver);
		let node = "at" in found ? found.at.node : receiver.node;
		let isSet = false;
		while (node.type === "CallExpression" || node.type === "MemberExpression") if (node.type === "MemberExpression") {
			const method = keyOf$1(node.property, node.computed) ?? "";
			if (method.startsWith("select") || isSet && method === "update") return true;
			isSet ||= method === "set";
			node = bare(node.object);
		} else node = bare(node.callee);
		return false;
	}
	/** `relations(books, ({ one }) => ({ author: one(authors, …) }))`. */
	#relate(at, node) {
		const [subject, declares] = node.arguments;
		if (subject === void 0 || declares === void 0) return;
		const fn = this.#values.follow({
			...at,
			node: declares
		});
		if (!("at" in fn)) return;
		for (const table of this.#tablesOf({
			...at,
			node: subject
		})) {
			const known = this.#relations.get(table) ?? /* @__PURE__ */ new Map();
			this.#relations.set(table, known);
			for (const { key, value } of this.#values.returned(fn.at).flatMap((answer) => this.#fields.of(answer).fields)) {
				const made = bare(value.node);
				const [other] = made.type === "CallExpression" ? made.arguments : [];
				const [target] = other === void 0 ? [] : this.#tablesOf({
					...value,
					node: other
				});
				if (target !== void 0) known.set(key, target);
			}
		}
	}
	/** The tables one relational query reaches through its `with`. */
	#find(at, call) {
		const callee = bare(call.callee);
		if (callee.type !== "MemberExpression") return;
		const [table] = this.#queriesAt({
			...at,
			node: callee.object
		}).flatMap((each) => each === "whole" ? [] : [...this.#queried.get(each.one) ?? []]);
		if (table === void 0) {
			this.#tally.stop(at, said(callee));
			return;
		}
		this.#tally.use(at, table, "read");
		const [options] = call.arguments;
		if (options === void 0) return;
		new Question(this.#values.steps, {
			place: (on) => `${on.table} ${markOf(placeOf(on.at))}`,
			work: (on, { pass }) => {
				this.#options(at, on, pass);
			}
		}).ask({
			table,
			at: {
				...at,
				node: options
			}
		});
	}
	#options(from, { table, at }, pass) {
		const lacks = { of: table };
		const { fields, lost } = this.#fields.of(at);
		for (const { text, keys } of lost) if (keys === void 0 || keys.has("with")) this.#tally.stop(from, text, lacks);
		for (const { key, value } of fields) {
			if (key !== "with") continue;
			const relations = this.#fields.of(value);
			for (const { text } of relations.lost) this.#tally.stop(from, `with ${text} of ${table}`, lacks);
			for (const each of relations.fields) {
				const target = this.#relations.get(table)?.get(each.key);
				if (target === void 0) this.#tally.stop(from, `with ${each.key} of ${table}`, lacks);
				else {
					this.#tally.use(from, target, "read");
					pass({
						table: target,
						at: each.value
					});
				}
			}
		}
	}
};
/** The key a value is taken by, and what it is taken of: an expression, or the key before it. */
function takenBy(found) {
	if ("at" in found && found.at.node.type === "MemberExpression") {
		const { object, property, computed } = found.at.node;
		return {
			key: keyOf$1(property, computed),
			of: {
				...found.at,
				node: object
			}
		};
	}
	if (!("binding" in found)) return void 0;
	const { path = [], scope, value } = found.binding;
	const isOnly = path.length === 1 && value !== void 0;
	return {
		key: path.at(-1),
		of: isOnly ? {
			module: found.module,
			scope,
			node: value
		} : path.at(-2) ?? ""
	};
}
/** The words a file uses that this reader looks for. */
const WORDS = [
	...WRITES$1.keys(),
	...JOINS,
	...FINDERS,
	...MAKERS,
	...TABLES,
	"from",
	"query",
	"$count"
];
/** What a call of the builder does with the table it is given. */
function methodOf({ call, argument, keys }) {
	const callee = bare(call.callee);
	if (callee.type !== "MemberExpression" || argument !== 1 || keys.length > 0) return void 0;
	const name = keyOf$1(callee.property, callee.computed) ?? "";
	if (WRITES$1.has(name)) return "write";
	return name === "from" || name === "$count" || JOINS.has(name) ? "read" : void 0;
}
/** The names taken one after another of what is written here: `values`, `returning` for `insert(…).values(…).returning()`. */
function chained(node, around) {
	const taken = [];
	let at = standing(node, around);
	for (;;) {
		const { parent, child, depth } = at;
		if (parent?.type === "MemberExpression" && parent.object === child) taken.push(keyOf$1(parent.property, parent.computed) ?? "");
		else if (parent?.type !== "CallExpression" || parent.callee !== child) return taken;
		at = standing(parent, around.slice(0, depth));
	}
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
	if (text === void 0) throw new Unable(`the map reads the aliases from ${tsconfig}, which is not in the repository${through.length === 0 ? "" : `, though ${through.at(-1) ?? ""} extends it`}`);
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
// architecture/map.ts
/**
* The map a repository draws of itself, and the place it gives each file: the
* types `architecture.ts` is written in, the patterns it is written with, and
* the errors a map can hold before any file is read.
*/
/** The parts of a cut subject: its fronts, then its layers from the doors down. */
const PARTS = [
	"index",
	"server",
	"screens",
	"queries",
	"doors",
	"steps",
	"store",
	"client",
	"rules",
	"tables",
	"model"
];
/** A path as the check compares it, whichever separator the machine writes. */
function slashed(path) {
	return path.replaceAll("\\", "/");
}
const WILDCARD = /[*?{]/;
function expression(glob) {
	let source = "";
	let depth = 0;
	for (let at = 0; at < glob.length; at += 1) {
		const char = glob.charAt(at);
		if (glob.startsWith("**/", at)) {
			source += "(?:[^/]+/)*";
			at += 2;
		} else if (glob.startsWith("**", at)) {
			source += ".*";
			at += 1;
		} else if (char === "*") source += "[^/]*";
		else if (char === "?") source += "[^/]";
		else if (char === "{") {
			source += "(?:";
			depth += 1;
		} else if (char === "}" && depth > 0) {
			source += ")";
			depth -= 1;
		} else if (char === "," && depth > 0) source += "|";
		else source += char.replace(/[$()*+.?[\\\]^{|}]/, "\\$&");
	}
	return new RegExp(`^${source}${glob.endsWith("/") ? ".+" : ""}$`);
}
function kindOf(pattern) {
	if (WILDCARD.test(pattern)) return "glob";
	return pattern.endsWith("/") ? "folder" : "file";
}
/** Whether one of `patterns` matches a path. */
function matcher(patterns) {
	const files = /* @__PURE__ */ new Set();
	const folders = [];
	const globs = [];
	for (const written of patterns) {
		const pattern = slashed(written);
		const kind = kindOf(pattern);
		if (kind === "file") files.add(pattern);
		else if (kind === "folder") folders.push(pattern);
		else globs.push(expression(pattern));
	}
	return (path) => files.has(path) || folders.some((folder) => path.startsWith(folder)) || globs.some((glob) => glob.test(path));
}
/**
* How closely a pattern names what it matches, highest first: a file named
* whole, then the longer fixed beginning, then the more fixed characters.
*/
function closeness(pattern) {
	const wild = pattern.search(WILDCARD);
	return [
		wild === -1 && !pattern.endsWith("/") ? 1 : 0,
		wild === -1 ? pattern.length : wild,
		pattern.replaceAll(/[*?{},]/g, "").length
	];
}
function closer(a, b) {
	for (const [at, value] of a.entries()) {
		const other = nth(b, at);
		if (value !== other) return value - other;
	}
	return 0;
}
const ownerName = (owner) => owner.in === "subject" ? `the subject ${owner.subject}` : `\`${owner.in}\``;
function claimsOf(map) {
	const claims = [];
	const add = (owner, patterns) => {
		for (const written of patterns) {
			const pattern = slashed(written);
			claims.push({
				owner,
				pattern,
				closeness: closeness(pattern)
			});
		}
	};
	for (const { paths } of map.outside ?? []) add({ in: "outside" }, paths);
	add({ in: "base" }, map.base ?? []);
	add({ in: "wiring" }, map.wiring ?? []);
	add({ in: "pages" }, map.pages ?? []);
	for (const [subject, { paths }] of Object.entries(map.subjects)) add({
		in: "subject",
		subject
	}, paths);
	return claims;
}
/** The claims that match a path, looked up rather than tried one by one: a repository holds thousands of files and a map hundreds of patterns. */
function claimIndex(claims) {
	const exact = /* @__PURE__ */ new Map();
	const globs = [];
	for (const claim of claims) {
		if (kindOf(claim.pattern) === "glob") {
			globs.push({
				claim,
				glob: expression(claim.pattern)
			});
			continue;
		}
		const same = exact.get(claim.pattern);
		if (same === void 0) exact.set(claim.pattern, [claim]);
		else same.push(claim);
	}
	return (path) => {
		const found = [...exact.get(path) ?? []];
		for (let cut = path.lastIndexOf("/"); cut !== -1; cut = path.lastIndexOf("/", cut - 1)) {
			found.push(...exact.get(path.slice(0, cut + 1)) ?? []);
			if (cut === 0) break;
		}
		for (const { claim, glob } of globs) if (glob.test(path)) found.push(claim);
		return found;
	};
}
const PART = new Map(PARTS.map((part) => [part, part]));
const FRONTS = /* @__PURE__ */ new Set([
	"index",
	"server",
	"screens",
	"queries"
]);
const EXTENSION = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** The part of a cut subject a file is, by its path below the subject's folder. */
function partOf(below) {
	const [first = "", ...rest] = below.split("/");
	const part = PART.get(rest.length === 0 ? first.replace(EXTENSION, "") : first);
	if (part === void 0) return void 0;
	return {
		part,
		open: FRONTS.has(part) && rest.length <= 1
	};
}
/**
* The place of every file of `files`. A test is a test wherever it lies; any
* other file goes to the owner of the closest pattern that matches it.
*/
function placed(map, files) {
	const places = /* @__PURE__ */ new Map();
	const errors = [];
	const isTest = matcher(map.tests ?? []);
	const claimsAt = claimIndex(claimsOf(map));
	const isFront = new Map(Object.entries(map.subjects).map(([name, { fronts }]) => [name, fronts === void 0 ? () => true : matcher(fronts)]));
	for (const file of files) {
		if (isTest(file)) {
			places.set(file, { in: "test" });
			continue;
		}
		const found = claimsAt(file);
		let best;
		let rival;
		for (const claim of found) {
			const order = best === void 0 ? 1 : closer(claim.closeness, best.closeness);
			if (order > 0) {
				best = claim;
				rival = void 0;
			} else if (order === 0 && best !== void 0 && !sameOwner(claim.owner, best.owner)) rival = claim;
		}
		if (best === void 0) errors.push({
			file,
			message: "the map gives this file no place: name it in a subject's `paths`, in `base`, `wiring`, `pages` or `tests`, or in `outside` with the reason"
		});
		else if (rival !== void 0) errors.push({
			file,
			message: `the map gives this file to ${ownerName(best.owner)} by \`${best.pattern}\` and to ${ownerName(rival.owner)} by \`${rival.pattern}\`, which name it equally closely: make one of the two closer`
		});
		else if (best.owner.in !== "subject") places.set(file, { in: best.owner.in });
		else {
			const { subject } = best.owner;
			if (map.subjects[subject]?.uncut) {
				places.set(file, {
					in: "subject",
					subject,
					open: isFront.get(subject)?.(file) ?? true
				});
				continue;
			}
			const part = partOf(file.slice(best.pattern.length));
			if (part !== void 0) places.set(file, {
				in: "subject",
				subject,
				...part
			});
			else errors.push({
				file,
				message: `the subject ${subject} is cut, and this file is in none of its parts: move it into ${PARTS.join(", ")}, each a file or a folder directly in \`${best.pattern}\``
			});
		}
	}
	return {
		places,
		errors
	};
}
function sameOwner(a, b) {
	return a.in === b.in && (a.in !== "subject" || b.in !== "subject" || a.subject === b.subject);
}
/** The errors a map holds on its own, whatever its files import. */
function mapErrors(map, files) {
	return [
		...Object.entries(map.subjects).flatMap(([name, subject]) => subjectErrors(map, name, subject)),
		...usesCircles(map),
		...deadPatterns(map, files)
	];
}
function subjectErrors(map, name, subject) {
	const errors = [];
	for (const used of subject.uses) if (used === name) errors.push({ message: `the subject ${name} names itself in its \`uses\`: take it out` });
	else if (!Object.hasOwn(map.subjects, used)) errors.push({ message: `the subject ${name} uses ${used}, which is no subject of the map` });
	if (subject.uncut) return errors;
	const [folder] = subject.paths;
	if (kindOf(slashed(folder)) !== "folder") errors.push({ message: `the subject ${name} is cut, so its \`paths\` is one folder and no pattern; mark it \`uncut: true\` until it lies in one` });
	return errors;
}
/** One error per circle in `uses`, naming it from its first subject on. */
function usesCircles(map) {
	const errors = [];
	const done = /* @__PURE__ */ new Set();
	const walk = (name, chain) => {
		const at = chain.indexOf(name);
		if (at !== -1) {
			errors.push({ message: `\`uses\` holds a circle: ${[...chain.slice(at), name].join(" -> ")}; take one of these out, since what a subject uses may not use it back` });
			return;
		}
		if (done.has(name)) return;
		for (const used of map.subjects[name]?.uses ?? []) if (used !== name) walk(used, [...chain, name]);
		done.add(name);
	};
	for (const name of Object.keys(map.subjects)) walk(name, []);
	return errors;
}
/** Each pattern of the map that matches no file: a misspelt one would switch its rule off in silence. */
function deadPatterns(map, files) {
	const written = [];
	const add = (where, patterns = []) => {
		for (const pattern of patterns) written.push({
			where,
			pattern
		});
	};
	const target = (where, to) => {
		if ("file" in to) add(where, [to.file]);
	};
	for (const { paths } of map.outside ?? []) add("outside", paths);
	add("base", map.base);
	add("wiring", map.wiring);
	add("pages", map.pages);
	for (const [name, { paths, fronts }] of Object.entries(map.subjects)) {
		add(`${name}'s paths`, paths);
		add(`${name}'s fronts`, fronts);
	}
	for (const joint of map.joints ?? []) add("joints", [joint.file, joint.may]);
	for (const each of map.reserved ?? []) target("reserved", each);
	for (const { from, to, endsAt } of map.unreachable ?? []) {
		for (const each of [from, endsAt]) if (each !== void 0 && "files" in each) add("unreachable", each.files);
		for (const each of to) target("unreachable", each);
	}
	for (const { paths } of map.tables?.handlers ?? []) add("tables.handlers", paths);
	const all = new Set(files);
	return written.flatMap(({ where, pattern }) => {
		const path = slashed(pattern);
		return (kindOf(path) === "file" ? all.has(path) : files.some(matcher([path]))) ? [] : [{ message: `\`${pattern}\` in ${where} matches no file git tracks: correct it or take it out` }];
	});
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
function judgeUnreachable(facts) {
	const { map, graph } = facts;
	if ((map.unreachable ?? []).length === 0) return [];
	const links = linksOf(facts);
	for (const { from, package: name, runtime } of graph.packages) {
		if (!runtime) continue;
		const known = links.get(from);
		if (known === void 0) links.set(from, [name]);
		else known.push(name);
	}
	const packages = [...new Set(graph.packages.map(({ package: name }) => name))];
	const files = [...facts.modules.keys()];
	return (map.unreachable ?? []).flatMap(({ from, to, endsAt, why }) => {
		const targets = new Set(to.flatMap((target) => "file" in target ? files.filter(matcher([target.file])) : packages.filter((name) => isPackage(target.package, name))));
		const open = endingAt(links, endsOf(facts, endsAt));
		const within = reaching(open, targets);
		return filesOf(facts, from).flatMap((start) => chains(open, start, targets, within).map((chain) => {
			const next = nth(chain, 1);
			const first = [...graph.edges, ...graph.packages].find((edge) => edge.from === start && next === ("to" in edge ? edge.to : edge.package));
			return {
				rule: "unreachable",
				from: start,
				to: nth(chain, chain.length - 1),
				line: must(first).line,
				why: `${why}; it is reached by ${chain.join(" -> ")}`,
				fix: "break the chain at the import that does not belong in it, or take its type alone; where a compiler puts a call to the server in an import's place, name the file it imports in `endsAt`"
			};
		}));
	});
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
// architecture/table-rules.ts
/** Who may write and read each table, over what the readers found. Nothing here opens a file. */
function tableRules(facts) {
	const { findings, ...judged } = judgeTables(facts);
	return {
		...judged,
		findings: [...findings, ...judgeDoors(facts)]
	};
}
const BASE = Symbol("base");
function ownersOf(map, tables) {
	const owners = /* @__PURE__ */ new Map();
	const errors = [];
	const spell = (owner) => owner === BASE ? "the base" : `the subject ${owner}`;
	const own = (owner, names = []) => {
		for (const name of names) {
			const known = owners.get(name);
			if (known !== void 0) errors.push({ message: `the table ${name} is owned by ${spell(known)} and by ${spell(owner)}: leave it with one` });
			else if (tables.has(name)) owners.set(name, owner);
			else errors.push({ message: `${spell(owner)} owns the table ${name}, which the program does not declare: correct the name or take it out` });
		}
	};
	for (const { tables: owned } of map.tables?.base ?? []) own(BASE, owned);
	for (const [name, { tables: owned }] of Object.entries(map.subjects)) own(name, owned);
	for (const table of tables) if (!owners.has(table)) errors.push({ message: `the table ${table} has no owner: name it in the \`tables\` of the subject that writes it` });
	return {
		owners,
		errors
	};
}
function judgeTables({ map, places, tables }) {
	if (tables === void 0) return {
		findings: [],
		handedOut: [],
		errors: Object.entries(map.subjects).filter(([, each]) => (each.tables ?? []).length > 0).map(([name]) => ({ message: `the subject ${name} owns tables and the map names no reader for them: add \`tables: { reader: "drizzle" }\` or \`"prisma"\`` }))
	};
	const { owners, errors } = ownersOf(map, tables.tables);
	const fronts = frontsOf(map, places);
	const lent = /* @__PURE__ */ new Map();
	for (const [subject, files] of fronts) lent.set(subject, files.flatMap((front) => [...tables.handsOut(front)].filter((table) => owners.get(table) === subject).map((table) => ({
		front,
		table
	}))));
	const findings = tables.uses.flatMap((use) => {
		const owner = owners.get(use.table);
		if (owner === void 0 || use.does === "key") return [];
		const isOpen = typeof owner === "string" && map.subjects[owner]?.uncut === "open";
		if (use.does === "read" && isOpen) return [];
		const place = places.get(use.from);
		return use.does === "write" ? judgeWrite(map, owner, place, use) : judgeRead(owner, place, use, {
			handsOut: (lent.get(String(owner)) ?? []).some(({ table }) => table === use.table),
			isFront: (file) => typeof owner === "string" && (fronts.get(owner) ?? []).includes(file),
			isByPiece: map.tables?.reader === "prisma"
		});
	});
	const users = /* @__PURE__ */ new Map();
	for (const { from, table, does } of tables.uses) {
		const place = places.get(from);
		const user = place?.in === "subject" ? place.subject : place?.in ?? "";
		if (does === "write" || user === owners.get(table)) continue;
		const known = users.get(table) ?? /* @__PURE__ */ new Set();
		users.set(table, known.add(user));
	}
	const handedOut = [...lent].flatMap(([subject, each]) => [...new Set(each.map(({ table }) => table))].map((table) => ({
		subject,
		table,
		readers: users.get(table)?.size ?? 0
	})));
	for (const each of [...lent.values()].flat()) {
		if (users.has(each.table)) continue;
		findings.push({
			rule: "lent",
			from: each.front,
			to: each.table,
			why: "this front hands the table out, and no other subject reads it or points a foreign key at it",
			fix: "take it out of the front"
		});
	}
	const stopped = judgeHandlers(map, tables.unread);
	return {
		findings: [...findings, ...stopped.findings],
		handedOut,
		errors: [...errors, ...stopped.errors]
	};
}
/** The files each subject hands things out by. An uncut subject that names none hands out no table, though every file of it is open to an import. */
function frontsOf(map, places) {
	return grouped([...places].flatMap(([file, place]) => {
		if (place.in !== "subject" || !place.open) return [];
		return place.part !== void 0 || map.subjects[place.subject]?.fronts !== void 0 ? [{
			file,
			subject: place.subject
		}] : [];
	}), ({ subject }) => subject, ({ file }) => file);
}
const isOwner = (owner, place) => owner === BASE ? place?.in === "base" : place?.in === "subject" && place.subject === owner;
function judgeWrite(map, owner, place, { from, table, line }) {
	const by = owner === BASE ? "the base" : owner;
	if (!isOwner(owner, place)) return [{
		rule: "write",
		from,
		to: table,
		line,
		why: `the table ${table} is ${by}'s, and a table is written by its owner alone`,
		fix: `call a step of ${by} that makes this change, and add the step where there is none`
	}];
	if (!(typeof owner === "string" && !map.subjects[owner]?.uncut) || place?.in === "subject" && place.part === "store") return [];
	return [{
		rule: "write",
		from,
		to: table,
		line,
		why: `the table ${table} is written in the store of ${by} alone, and this file is not in it`,
		fix: "move the statement into the subject's store and call it from here"
	}];
}
/** The names a door takes that its own subject's store writes a table by. */
function judgeDoors({ places, graph, tables, stores }) {
	const storeOf = (file) => {
		const place = places.get(file);
		return place?.in === "subject" && place.part === "store" ? place.subject : void 0;
	};
	const files = grouped(stores, ([file]) => must(storeOf(file)), (each) => each);
	const writers = new Map([...files].map(([subject, declared]) => [subject, writersAmong(new Map(declared), tables?.uses ?? [], graph)]));
	return graph.edges.flatMap((edge) => {
		const by = places.get(edge.from);
		if (by?.in !== "subject" || by.part !== "doors") return [];
		return valuesTaken(graph, edge).flatMap(({ name, file }) => {
			if (storeOf(file) !== by.subject) return [];
			const chain = writers.get(by.subject)?.(file, name);
			if (chain === void 0) return [];
			return [{
				rule: "write",
				from: edge.from,
				to: file,
				line: edge.line,
				why: `a door reads its store and never writes through it, and \`${name}\` writes a table${chain.length > 1 ? `, by ${chain.join(" -> ")}` : ""}`,
				fix: `call a step of ${by.subject} that makes this change, so that every way in takes the same one, and add the step where there is none`
			}];
		});
	});
}
function judgeRead(owner, place, use, { handsOut, isFront, isByPiece }) {
	if (owner === BASE || isOwner(owner, place)) return [];
	const { from, table, line } = use;
	const refuse = (why, fix) => [{
		rule: "read",
		from,
		to: table,
		line,
		why,
		fix
	}];
	const by = owner;
	if (!isByPiece) return handsOut ? [] : refuse(`the table ${table} is ${by}'s, and its front does not hand the table out`, `call a read of ${by}, or have its front export the table where a join needs it`);
	const parts = use.parts ?? [];
	const byHand = parts.flatMap((part) => "byHand" in part ? [part.byHand] : []);
	const foreign = parts.some((part) => "piece" in part && !isFront(part.piece));
	if (parts.length > 0 && byHand.length === 0 && !foreign) return [];
	return refuse(`the table ${table} is ${by}'s, and is read with the pieces its front hands out; ${parts.length === 0 ? "this read takes no named piece of it" : byHand.length > 0 ? `${[...new Set(byHand)].map((each) => `\`${each}\``).join(" and ")} is written here` : "the piece it takes is not imported from that front"}`, `call a read of ${by}, or have its front export the select, include, where or orderBy this needs, typed as Prisma's`);
}
function judgeHandlers(map, stopped) {
	const handlers = (map.tables?.handlers ?? []).flatMap(({ paths }) => paths.map((path) => ({
		path,
		handles: matcher([path])
	})));
	const isHandled = ({ from, lacks }, by = handlers) => lacks === "table" && by.some(({ handles }) => handles(from));
	return {
		findings: stopped.filter((each) => !isHandled(each)).map(unreadOf),
		errors: handlers.filter((handler) => !stopped.some((each) => isHandled(each, [handler]))).map(({ path }) => ({ message: `\`${path}\` in tables.handlers holds nothing the check could not follow: take it out` }))
	};
}
function unreadOf(stopped) {
	const { lacks } = stopped;
	if (lacks === "table") return unread(stopped, "the check cannot tell which table this is about, or what is done to it", "name the table where it is used; a function that is handed a table belongs in the map's `helpers`, a file that works on any table in its `handlers`");
	return unread(stopped, `the check cannot tell which fields this gives a query of ${lacks.of}, and one of them may read or write another table`, "write the fields out by name, or give the object where the check can read it");
}
// architecture/judge.ts
/** The verdict of all the rules over one reading of a repository. */
function judge(facts) {
	const imports = importRules(facts);
	const tables = tableRules(facts);
	const findings = /* @__PURE__ */ new Map();
	for (const finding of [...imports.findings, ...tables.findings]) {
		const line = lineOf(finding);
		if (!findings.has(line)) findings.set(line, finding);
	}
	return {
		findings: [...findings.values()],
		errors: [...imports.errors, ...tables.errors],
		handedOut: tables.handedOut
	};
}
// architecture/schema.ts
/** Prisma's schema as the check needs it: each model, its table and its relations, and what the types Prisma makes of a model are for. */
const BLOCK = /^[ \t]*(\w+)[ \t]+(\w+)[ \t]*\{[ \t]*$([\s\S]*?)^[ \t]*\}/gm;
/** A field with its type; `Unsupported("…")` names a type Prisma has none for. */
const FIELD = /^(\w+)\s+(\w+)(?:\("(?:[^"\\]|\\.)*"\))?(\[\]|\?)?(?:\s*(@.*))?$/;
/** A text in quotes, which may hold what looks like a comment, or a comment. */
const QUOTED_OR_COMMENT = /("(?:[^"\\\n]|\\.)*")|\/\/.*$|\/\*[\s\S]*?\*\//gm;
const plainOf = (text) => text.replaceAll("\r\n", "\n").replaceAll(QUOTED_OR_COMMENT, "$1");
function readSchema(text) {
	const plain = plainOf(text);
	const all = [...plain.matchAll(BLOCK)].map(([, kind = "", name = "", body = ""]) => ({
		kind,
		name,
		body
	}));
	const blocks = all.filter(({ kind }) => kind === "model" || kind === "view");
	const provided = all.filter(({ kind }) => kind === "datasource").map(({ body }) => /^\s*provider\s*=\s*"([^"]*)"/m.exec(body)?.[1] ?? "");
	const library = LIBRARIES.find(({ providers }) => provided.some((each) => providers.includes(each))) ?? ON_MYSQL;
	const [lost] = plain.replaceAll(BLOCK, "").trim().split("\n");
	if (lost !== void 0 && lost !== "") throw new Unable(`Prisma's schema has a line this check does not understand: \`${lost}\``);
	const known = new Set(blocks.map(({ name }) => name));
	return {
		models: new Map(blocks.map(({ name, body }) => {
			const relations = /* @__PURE__ */ new Map();
			for (const line of joined(body)) {
				if (line === "" || line.startsWith("@@")) continue;
				const [, field, model, many, attributes = ""] = FIELD.exec(line) ?? [];
				if (field === void 0 || model === void 0) throw new Unable(`the model ${name} in Prisma's schema has a line this check does not understand: \`${line}\``);
				if (!known.has(model)) continue;
				const holdsKey = /@relation\([^)]*\bfields\s*:/.test(attributes);
				relations.set(field, {
					model,
					isList: many === "[]",
					holdsKey
				});
			}
			return [name, {
				name,
				table: /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(body)?.[1] ?? name,
				relations
			}];
		})),
		library
	};
}
/** The lines of a model, one that is written over several as one. */
function joined(body) {
	const lines = [];
	let open = 0;
	for (const written of body.split("\n")) {
		const line = written.trim();
		if (open > 0) lines.push(`${must(lines.pop())} ${line}`);
		else lines.push(line);
		const bare = line.replaceAll(/"(?:[^"\\]|\\.)*"/g, "");
		open += bare.split(/[([]/).length - bare.split(/[)\]]/).length;
	}
	return lines;
}
/** Each kind of type by what follows the model's name, the closest first. */
const KINDS = [
	[/^Select$/, "select"],
	[/^Include$/, "include"],
	[/^WhereInput$/, "where"],
	[/^OrderBy\w*Input$/, "orderBy"],
	[/^CountOutputTypeSelect$/, "select"],
	[/Args$/, "args"],
	[/RelationFilter$/, "filter"],
	[/^(?:Unchecked)?(?:Create|Update)\w*Nested\w*Input$/, "change"],
	[/^(?:Unchecked)?(?:Upsert\w*|Create(?:OrConnect|Many\w*Envelope)\w*|Update\w*With(?!out)\w*)$/, "args"],
	[/^(?:Unchecked)?(?:CreateMany\w*|UpdateMany(?:Mutation)?)Input$/, "columns"],
	[/^(?:Unchecked)?(?:Create|Update)\w*Input$/, "data"],
	[/^(?:Scalar)?Where\w*Input$/, "where"]
];
const PIECES = /^(?:Select|Include|WhereInput|OrderBy\w*Input)$/;
/** The model and the kind of one of Prisma's types, `LoanWhereInput`; none for a type that says neither. */
function namedType(models, name) {
	for (let end = name.length - 1; end > 0; end -= 1) {
		const model = models.get(name.slice(0, end));
		const rest = name.slice(end);
		if (model === void 0) continue;
		const field = /^\$(\w+)Args$/.exec(rest)?.[1];
		const related = models.get(model.relations.get(field ?? "")?.model ?? "");
		if (related !== void 0) return {
			model: related,
			kind: "args",
			isPiece: false
		};
		const kind = KINDS.find(([pattern]) => pattern.test(rest))?.[1];
		if (kind === void 0) continue;
		const isPiece = PIECES.test(rest);
		if (kind !== "change") return {
			model,
			kind,
			isPiece
		};
		return {
			model,
			kind,
			isPiece,
			holdsKey: otherHoldsKey(models, model, rest)
		};
	}
}
/** Whether the row that `…Without<Relation>…` changes a relation of holds its key, told from the relation's own end. */
function otherHoldsKey(models, model, rest) {
	const written = /Without(\w+?)(?:Nested)?Input$/.exec(rest)?.[1] ?? "";
	const back = model.relations.get(written.charAt(0).toLowerCase() + written.slice(1));
	const other = models.get(back?.model ?? "");
	return back?.holdsKey === false && [...other?.relations.values() ?? []].some((each) => each.model === model.name && each.holdsKey);
}
// architecture/prisma-inputs.ts
/** Whether a member, or a part of a pattern, is taken by a key that is worked out as the program runs. */
const isChosen = (each) => each.type === "Property" && keyOf$1(each.key, each.computed) === void 0 || each.type === "MemberExpression" && keyOf$1(each.property, each.computed) === void 0;
var Inputs = class {
	/** The fields of an object, those of one that is read by its own declaration left out. */
	fields;
	#values;
	#types;
	#models;
	#tally;
	/** The files that name one of Prisma's inputs; none until that is known. */
	#files;
	#typeOf;
	#known = /* @__PURE__ */ new Map();
	#typed = [];
	/** Each object whose own declaration says what it is, and which is read there and nowhere else. */
	#declared = /* @__PURE__ */ new Set();
	/** Whether a type names one of Prisma's inputs anywhere in it, or the type of a value, which may. */
	#mentions;
	/** The inputs a value of a type is, or holds under its keys. */
	#holdsInput;
	constructor(values, types, { facts, models, tally }) {
		this.#values = values;
		this.#types = types;
		this.#models = models;
		this.#tally = tally;
		this.fields = new Fields(values, types, (found, asked) => this.#isReadElsewhere(found, asked));
		const { steps } = values;
		this.#mentions = new Question(steps, {
			place: ({ type }) => type,
			work: ({ type, module }, { tell, pass, hear }) => {
				if (isClass(type) || isFunction(type)) return;
				if (type.type === "TSTypeQuery") {
					tell("value");
					return;
				}
				if (type.type === "TSTypeReference" || type.type === "TSInterfaceHeritage") {
					const name = type.type === "TSTypeReference" ? type.typeName : type.expression;
					if (this.#named(name, module) !== void 0) tell("input");
					const alias = this.#types.declared(module, name);
					if (alias !== void 0) hear(alias, tell);
				}
				for (const each of this.#values.parser.childrenOf(type)) if (!SAYS_ITSELF.has(each.type)) pass({
					type: each,
					module
				});
			}
		});
		this.#holdsInput = new Question(steps, {
			place: ({ type }) => type,
			work: (on, { tell, pass }) => {
				if (!this.#mayBeInput(on)) return;
				const inputs = this.#inputsOf(on);
				for (const each of inputs) if (mayHide(each)) tell(each);
				if (inputs.length > 0) return;
				for (const typing of this.#types.of(on)) for (const type of typing.isAlias === true ? [] : propertiesOf(typing.type)) pass({
					type,
					module: typing.module,
					scope: typing.scope
				});
			}
		});
		this.#typeOf = this.#takingTypes(facts.keys());
		this.#files = this.#typedFiles(facts);
	}
	/** Whether a file is to be read for what it says is one of Prisma's inputs. */
	mayUse(file) {
		return this.#files?.has(file) === true;
	}
	/** Notes what one place in a file says of an object. */
	visit(at) {
		const { node } = at;
		switch (node.type) {
			case "VariableDeclarator":
				if (node.init !== null && "typeAnnotation" in node.id) this.#declareAs({
					...at,
					node: node.init
				}, node.id.typeAnnotation?.typeAnnotation);
				return;
			case "PropertyDefinition":
				if (node.value !== null) this.#declareAs({
					...at,
					node: node.value
				}, node.typeAnnotation?.typeAnnotation);
				return;
			case "TSSatisfiesExpression":
			case "TSAsExpression":
				this.#declareAs({
					...at,
					node: node.expression
				}, node.typeAnnotation);
				return;
			case "ArrowFunctionExpression":
			case "FunctionExpression":
			case "FunctionDeclaration":
				this.#answered(at, node);
				return;
		}
	}
	/** Every object that is one of Prisma's inputs, by its own type or by what it is given to; asked once each file was visited. */
	objects() {
		const importers = this.#importers();
		const leading = new Set(this.#files);
		for (const file of leading) {
			for (const { from } of importers.get(file) ?? []) leading.add(from);
			const module = this.#values.module(file);
			for (const { scope, call } of module?.calls ?? []) if (module !== void 0) this.#parameters({
				module,
				scope,
				node: call
			}, call);
		}
		return this.#typed;
	}
	#importers() {
		return grouped(this.#values.graph.edges, ({ to }) => to, (edge) => edge);
	}
	/** The files that name Prisma's types, themselves or by a type another file makes of them or of a value of its own. */
	#typedFiles(facts) {
		const importers = this.#importers();
		const { graph } = this.#values;
		const typed = /* @__PURE__ */ new Set();
		for (const [file, { written }] of facts) if (written.some(({ names: taken }) => taken.some(({ name }) => name === "Prisma"))) typed.add(file);
		for (const file of typed) {
			for (const from of this.#typeOf.get(file) ?? []) typed.add(from);
			const takes = importers.get(file) ?? [];
			const exported = takes.length === 0 ? [] : graph.exported(file);
			const handed = new Set(exported.filter((name) => {
				const type = this.#types.exported(graph.declaring(file, name));
				return type !== void 0 && this.#leadsToInput(type);
			}));
			for (const { from, names: taken } of handed.size === 0 ? [] : takes) if (taken.some(({ name }) => name === "*" || handed.has(name))) typed.add(from);
		}
		return typed;
	}
	/** The files that write `typeof` before a name they import, by the file that declares it. */
	#takingTypes(files) {
		const taking = /* @__PURE__ */ new Map();
		for (const file of files) {
			const module = this.#values.module(file);
			for (const [, name = ""] of module?.text.matchAll(TYPE_OF) ?? []) {
				const from = module?.top.names.get(name)?.from;
				const at = from && this.#values.graph.taken(file, from.specifier, from.name);
				if (at !== void 0 && "file" in at) taking.set(at.file, [...taking.get(at.file) ?? [], file]);
			}
		}
		return taking;
	}
	#leadsToInput(on) {
		const named = this.#mentions.ask(on);
		if (named.length === 0 || named.includes("input")) return named.length > 0;
		return this.#inputsOf(on).length > 0 || this.#holdsInput.ask(on).length > 0;
	}
	#takes({ params, module, scope }, index) {
		const type = annotationAt(params, index);
		const typing = type === void 0 ? void 0 : {
			type,
			module,
			scope
		};
		return typing === void 0 || !this.#mayBeInput(typing) ? [] : this.#holdsInput.ask(typing);
	}
	#mayBeInput(on) {
		if (SAYS_ITSELF.has(on.type.type) || this.#files?.has(on.module.file) === false) return false;
		return this.#mentions.ask(on).length > 0;
	}
	/** The inputs of Prisma's a value is typed as, itself or in a list, or by a wrapper out of sight. */
	#inputsOf(on) {
		const known = "type" in on ? this.#known.get(on.type) : void 0;
		if (known !== void 0) return known;
		if ("type" in on && !this.#mayBeInput(on)) return [];
		const inputs = /* @__PURE__ */ new Map();
		for (const each of this.#types.of(on)) {
			const typed = this.#exactly(each);
			if (typed === void 0) continue;
			inputs.set(`${typed.model.name} ${typed.kind} ${typed.holdsKey}`, typed);
		}
		const found = [...inputs.values()];
		if ("type" in on) this.#known.set(on.type, found);
		return found;
	}
	/** The Prisma type a type is and nothing beside it. */
	#exactly({ type, module, of }) {
		if (type.type === "TSTypeReference") return this.#named(type.typeName, module);
		if (type.type !== "TSIndexedAccessType" || of === void 0) return void 0;
		const owner = this.#exactly(of);
		const key = type.indexType.type === "TSLiteralType" ? keyOf$1(type.indexType.literal, true) : "";
		const relation = owner?.model.relations.get(key ?? "");
		const model = this.#models.get(relation?.model ?? "");
		const kind = owner === void 0 ? void 0 : BY_RELATION[owner.kind];
		if (relation === void 0 || model === void 0 || kind === void 0) return void 0;
		return {
			model,
			kind,
			isPiece: false,
			holdsKey: relation.holdsKey
		};
	}
	#named(name, module) {
		if (name.type !== "TSQualifiedName" || name.left.type !== "Identifier") return void 0;
		const { left, right } = name;
		return left.name === "Prisma" || module.top.names.get(left.name)?.from?.name === "Prisma" ? namedType(this.#models, right.name) : void 0;
	}
	#declareAs(at, type) {
		if (type === null || type === void 0) return;
		this.#declare(at, this.#inputsOf({
			type,
			module: at.module,
			scope: at.scope
		}));
	}
	/** Reads each value a function answers with by the type it says it does. */
	#answered(at, { returnType }) {
		const type = returnType?.typeAnnotation;
		const inputs = type === void 0 ? [] : this.#inputsOf({
			type,
			module: at.module,
			scope: at.scope
		});
		if (inputs.length === 0) return;
		for (const answer of this.#values.returned(at)) this.#declare(answer, inputs);
	}
	#declare(at, inputs) {
		if (inputs.length > 0) this.#declared.add(bare(at.node));
		for (const typed of inputs) this.#typed.push({
			at,
			typed
		});
	}
	/** A piece another file may be handed: a constant or a function whose type is a part of a query. */
	pieceOf(file, name) {
		const declared = this.#values.graph.declaring(file, name);
		const isFile = declared !== void 0 && "file" in declared;
		const module = isFile ? this.#values.module(declared.file) : void 0;
		const binding = isFile ? module?.top.names.get(declared.name) : void 0;
		if (module === void 0 || binding === void 0) return void 0;
		const value = binding.value ?? binding.node;
		const typed = this.#pieceType(binding.type, {
			module,
			scope: binding.scope
		}) ?? (value === void 0 || binding.type !== void 0 ? void 0 : this.#pieceIn({
			module,
			scope: binding.scope,
			node: value
		}));
		return typed?.isPiece === true ? typed : void 0;
	}
	/** The part of a query a type is; a list of orders is one as well. */
	#pieceType(type, { module, scope }) {
		if (type === null || type === void 0) return void 0;
		const typings = this.#types.of({
			type,
			module,
			scope
		}).filter((each) => each.isAlias !== true);
		const [only] = typings;
		const typed = only === void 0 || typings.length > 1 ? void 0 : this.#exactly(only);
		return only?.isListed === true && typed?.kind !== "orderBy" ? void 0 : typed;
	}
	#pieceIn(at) {
		const { node } = at;
		if (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") return this.#pieceType(node.typeAnnotation, at) ?? this.#pieceIn({
			...at,
			node: node.expression
		});
		if (!isFunction(node)) return void 0;
		if (node.returnType !== null && node.returnType !== void 0) return this.#pieceType(node.returnType.typeAnnotation, at);
		const answers = this.#values.returned(at).map((answer) => this.#pieceIn(answer));
		const [first] = answers;
		return answers.every((each) => each?.model === first?.model && each?.kind === first?.kind) ? first : void 0;
	}
	/** Objects given to a function whose parameter says what they are. */
	#parameters(at, call) {
		if (call.arguments.every((each) => HOLDS_NONE.has(bare(each).type))) return;
		const given = call.arguments.flatMap((node) => {
			const list = node.type === "SpreadElement" ? this.#values.follow({
				...at,
				node: node.argument
			}) : void 0;
			return list !== void 0 && "at" in list && list.at.node.type === "ArrayExpression" ? list.at.node.elements.filter((each) => each !== null) : [node];
		});
		for (const signature of this.#signaturesOf({
			...at,
			node: call.callee
		})) {
			const { params, module, scope } = signature;
			for (const [index, node] of given.entries()) {
				if (node.type === "SpreadElement") {
					const [first] = params.flatMap((_, each) => each < index ? [] : this.#takes(signature, each));
					if (first !== void 0) this.#tally.stop(at, said(node), { of: first.model.name });
					break;
				}
				const type = annotationAt(params, index);
				if (type !== void 0) this.#give({
					...at,
					node
				}, {
					type,
					module,
					scope
				});
			}
		}
	}
	/** How the function a call is of may be called: by what the text leads to, or by a type. */
	#signaturesOf(callee) {
		const found = this.#values.each(callee);
		if (found.every((each) => "package" in each || "global" in each)) return [];
		const functions = found.flatMap((each) => {
			if (!("at" in each)) return [];
			const { node, module, scope } = each.at;
			if (isFunction(node)) return [{
				params: node.params,
				module,
				scope
			}];
			if (!isClass(node)) return [];
			const made = node.body.body.find((member) => member.type === "MethodDefinition" && member.kind === "constructor");
			return made?.type === "MethodDefinition" ? [{
				params: made.value.params,
				module,
				scope
			}] : [];
		});
		return functions.length > 0 ? functions : this.#types.signatures(callee);
	}
	/** Reads a value by the type of what it is given to: as Prisma's, or each member that is one. */
	#give(value, typing) {
		if (!this.#mayBeInput(typing)) return;
		if (this.#inputsOf(typing).length + this.#holdsInput.ask(typing).length === 0) return;
		new Question(this.#values.steps, {
			place: (on) => `${markOf(on.typing.type)} ${markOf(placeOf(on.value))}`,
			work: (on, { pass }) => {
				const inputs = this.#inputsOf(on.typing);
				this.#declare(on.value, inputs);
				const [held] = inputs.length > 0 ? [] : this.#holdsInput.ask(on.typing);
				if (held === void 0) return;
				const types = this.#types.of(on.typing);
				const holds = (key) => this.#types.member(types, key).filter((each) => this.#holdsInput.ask(each).length > 0);
				const { fields, lost } = this.fields.of(on.value);
				for (const field of fields) for (const each of holds(field.key)) pass({
					value: field.value,
					typing: each
				});
				if (this.#types.of(on.value).some((each) => this.#holdsInput.ask(each).length > 0)) return;
				for (const { text, keys } of lost) {
					if (keys !== void 0 && ![...keys].some((key) => holds(key).length > 0)) continue;
					this.#tally.stop(on.value, text, { of: held.model.name });
				}
			}
		}).ask({
			value,
			typing
		});
	}
	/** Whether an object is read by its own declaration: it is given one of Prisma's types where it is written. */
	#isReadElsewhere(found, asked) {
		if ("binding" in found) return this.#inputsOf(found).length > 0;
		if (!("at" in found)) return false;
		const { node, module, scope } = found.at;
		if (isFunction(node)) {
			const type = node.returnType?.typeAnnotation;
			return type !== void 0 && this.#inputsOf({
				type,
				module,
				scope
			}).length > 0;
		}
		if (node.type === "MemberExpression" && this.#inputsOf(found.at).length > 0) return true;
		return this.#declared.has(node) && node !== bare(asked.node);
	}
};
/** What the type of one relation of an input is for, by what the input is for. */
const BY_RELATION = {
	data: "change",
	where: "filter",
	select: "args",
	include: "args",
	orderBy: "orderBy"
};
/** Whether an object of a type may name another model. */
const mayHide = ({ model, kind }) => kind === "change" || kind !== "columns" && model.relations.size > 0;
function propertiesOf(type) {
	return (type.type === "TSTypeLiteral" ? type.members : type.type === "TSInterfaceDeclaration" ? type.body.body : []).flatMap((each) => {
		const held = each.type === "TSPropertySignature" ? each.typeAnnotation : null;
		return held === null ? [] : [held.typeAnnotation];
	});
}
/** Types, and the names in them, that no input can be in; most are such, so they are not asked about. */
const SAYS_ITSELF = /* @__PURE__ */ new Set([
	"Identifier",
	"TSQualifiedName",
	"Literal",
	"TSStringKeyword",
	"TSNumberKeyword",
	"TSBooleanKeyword",
	"TSNullKeyword",
	"TSUndefinedKeyword",
	"TSUnknownKeyword",
	"TSAnyKeyword",
	"TSVoidKeyword"
]);
const TYPE_OF = /\btypeof\s+([\w$]+)/g;
/** What can be no input and hold none, whatever it is given to. */
const HOLDS_NONE = /* @__PURE__ */ new Set([
	"Literal",
	"TemplateLiteral",
	"BinaryExpression",
	"UnaryExpression",
	"ArrowFunctionExpression",
	"FunctionExpression",
	"JSXElement",
	"JSXFragment"
]);
// architecture/prisma.ts
const READS = new Set("findUnique findUniqueOrThrow findFirst findFirstOrThrow findMany count aggregate groupBy".split(" "));
const WRITES = new Set("create createMany createManyAndReturn update updateMany updateManyAndReturn upsert delete deleteMany".split(" "));
/** The methods that change many rows at once. */
const MANY = new Set("createMany createManyAndReturn updateMany updateManyAndReturn".split(" "));
/** Methods no other library names so: on a receiver nothing explains, they still say a table is read or written. */
const TELLING = /^(?:find(?:Unique|First)(?:OrThrow)?|findMany|(?:create|update)Many(?:AndReturn)?|deleteMany|upsert)$/;
const QUERY = [
	"select",
	"include",
	"where",
	"orderBy"
];
const FILTERS = /* @__PURE__ */ new Set([
	"is",
	"isNot",
	"some",
	"none",
	"every"
]);
const TOGETHER = /* @__PURE__ */ new Set([
	"AND",
	"OR",
	"NOT"
]);
/** What Prisma compares or sets a column with. */
const COMPARES = new Set("equals not in notIn lt lte gt gte contains startsWith endsWith search mode increment decrement multiply divide".split(" "));
/** The keys a query holds more of the query under. */
const HOLDS = /* @__PURE__ */ new Set([
	...QUERY,
	"data",
	"create",
	"update"
]);
/** The keys a relation's data holds a change of the related rows under. */
const CHANGES = new Set("create createMany connectOrCreate update updateMany upsert delete deleteMany set connect disconnect".split(" "));
/** The changes that hold which rows they are about and nothing more. */
const PICKS = /* @__PURE__ */ new Set([
	"delete",
	"deleteMany",
	"set"
]);
/** Words of a file that makes a client. */
const MAKES_CLIENT = ["PrismaClient", "$extends"];
function readPrisma(program) {
	return new Prisma(program).read();
}
var Prisma = class {
	#values;
	#types;
	#program;
	#models;
	#library;
	#delegates;
	#tally = new Tally();
	/** Each name a relation of some model has. */
	#relations;
	#inputs;
	#operations = [];
	#held = /* @__PURE__ */ new Map();
	/** The models of the row a call answers with. */
	#rows;
	constructor(program) {
		this.#program = program;
		this.#values = program.values;
		this.#types = new Types(program.values);
		const { models, library } = readSchema(program.schema);
		this.#models = models;
		this.#library = library;
		this.#relations = new Set([...this.#models.values()].flatMap(({ relations }) => [...relations.keys()]));
		this.#inputs = new Inputs(program.values, this.#types, {
			facts: program.facts,
			models: this.#models,
			tally: this.#tally
		});
		this.#delegates = new Map([...this.#models].map(([name, model]) => [name.charAt(0).toLowerCase() + name.slice(1), model]));
		this.#rows = new Question(program.values.steps, {
			place: placeOf,
			work: (on, { tell, hear }) => {
				for (const found of this.#values.each(on)) {
					if (!("at" in found)) continue;
					const asked = askedOf(found.at);
					if (asked === void 0) continue;
					if (READS.has(asked.method) || WRITES.has(asked.method)) for (const model of this.#modelsOf(asked.on)) tell(model);
					else hear(asked.on, (row) => {
						const related = this.#related(row, asked.method);
						if (related !== void 0) tell(related);
					});
				}
			}
		});
	}
	#related(model, key) {
		return this.#models.get(model.relations.get(key)?.model ?? "");
	}
	read() {
		const modules = this.#opened();
		const clients = new Clients(this.#values, this.#types, modules);
		const texts = new SqlText(this.#values, this.#tally, {
			tablesOf: () => [],
			libraries: [this.#library],
			clients,
			types: this.#types,
			functions: this.#program.sql
		});
		visitEach(this.#values, modules, (at, around) => {
			this.#visit(at, around, clients);
			this.#inputs.visit(at);
			texts.visit(at, around.at(-1));
		});
		for (const { at, typed } of this.#inputs.objects()) if (typed.kind !== "columns") this.#read(at, {
			...typed,
			as: typed.kind,
			at
		});
		for (const each of this.#operations) this.#operation(each);
		const by = [this.#library];
		texts.finish({
			tables: new Map([...this.#models.values()].map(({ name, table }) => [table, {
				table: name,
				by
			}])),
			librariesOf: () => by
		});
		return {
			tables: new Set(this.#models.keys()),
			uses: this.#tally.uses,
			unread: this.#tally.unread,
			handsOut: (file) => new Set(this.#values.graph.exported(file).map((name) => this.#inputs.pieceOf(file, name)).filter((piece) => piece !== void 0).map(({ model }) => model.name))
		};
	}
	/** The files that use a word this reader knows, and those that name one of Prisma's inputs. */
	#opened() {
		const words = [
			...READS,
			...WRITES,
			...this.#delegates.keys(),
			"$extends",
			"$transaction"
		];
		const { facts, sql } = this.#program;
		const importsOf = grouped(this.#values.graph.edges, ({ from }) => from, (edge) => edge);
		const makesClient = (file) => MAKES_CLIENT.some((word) => facts.get(file)?.words.has(word));
		/** Whether a key worked out as the program runs may be one of a client's. */
		const chooses = (file, each) => each.words.has("[]") && ([...each.words].some((word) => word.endsWith("[]") && isClientName(word.slice(0, -2))) || makesClient(file) || (importsOf.get(file) ?? []).some(({ to, names: taken }) => taken.some(({ name }) => {
			const declared = this.#values.graph.declaring(to, name);
			return declared !== void 0 && "file" in declared && makesClient(declared.file);
		})));
		const opens = (file, each) => words.some((word) => each.words.has(word)) || mayHoldSql(each, sql, [this.#library]) || this.#inputs.mayUse(file) || chooses(file, each);
		return [...facts].filter(([file, each]) => opens(file, each)).map(([file]) => this.#values.module(file)).filter((module) => module !== void 0);
	}
	#visit(at, around, clients) {
		const { node } = at;
		switch (node.type) {
			case "CallExpression":
				this.#operate(at, node, clients);
				return;
			case "MemberExpression":
				this.#member(at, node, around, clients);
				return;
			case "Identifier":
				if (names(node, around) || rests(at, around)) return;
				for (const model of this.#heldBy(at, node.name, clients)) this.#delegate(at, model, around);
				return;
			case "VariableDeclarator":
				if (node.id.type === "ObjectPattern" && node.id.properties.some(isChosen)) this.#takenApart(at, node.init, clients);
				return;
			case "AssignmentExpression":
				if (node.left.type === "ObjectPattern") this.#takenApart(at, node.right, clients);
				return;
		}
	}
	/** A client that is taken apart in a way no name can be followed by. */
	#takenApart(at, node, clients) {
		if (node !== null && clients.is({
			...at,
			node
		})) this.#tally.stop(at);
	}
	/** The delegate key a value is taken by, and what it is taken of. */
	#delegateOf(found, clients) {
		if ("at" in found && found.at.node.type === "MemberExpression") {
			const { object, property, computed } = found.at.node;
			const key = keyOf$1(property, computed);
			const model = key === void 0 ? void 0 : this.#delegates.get(key);
			return model !== void 0 && (clients === void 0 || clients.is({
				...found.at,
				node: object
			})) ? model : void 0;
		}
		if (!("binding" in found)) return void 0;
		const model = this.#delegates.get(found.binding.path?.at(-1) ?? "");
		return model !== void 0 && (clients === void 0 || clients.holds(found)) ? model : void 0;
	}
	/** The models an expression is the delegate of, one for each value it may have; with `clients`, only those of a known client. */
	#modelsOf(at, clients) {
		return this.#values.each(at).map((found) => this.#delegateOf(found, clients)).filter((model) => model !== void 0);
	}
	/** The models a name is the delegate of, worked out once for every place that writes it. */
	#heldBy(at, name, clients) {
		const binding = at.scope.find(name);
		if (binding === void 0) return [];
		const known = this.#held.get(binding) ?? this.#modelsOf(at, clients);
		this.#held.set(binding, known);
		return known;
	}
	#operate(at, node, clients) {
		const { method = "", on } = askedOf(at) ?? {};
		if (method === "$extends") this.#extends(at, node);
		const operations = on === void 0 ? [] : this.#operationsOf(at, node, {
			method,
			on
		});
		this.#operations.push(...operations);
		if (operations.length > 0) return;
		if (on !== void 0 && (READS.has(method) || WRITES.has(method))) {
			if (this.#values.each(on).some((found) => {
				if (!("at" in found) || found.at.node.type !== "MemberExpression") return false;
				const { object, property, computed } = found.at.node;
				return keyOf$1(property, computed) === void 0 && clients.is({
					...found.at,
					node: object
				});
			}) || TELLING.test(method)) this.#tally.stop(at, said(bare(node.callee)));
		}
	}
	/** What a call does to a model: an operation on its delegate, or `.member()` on the row such a one answers with. */
	#operationsOf(at, node, { method, on }) {
		const [first] = node.arguments;
		const args = first === void 0 ? void 0 : {
			...at,
			node: first
		};
		if (READS.has(method) || WRITES.has(method)) {
			const does = WRITES.has(method) ? "write" : "read";
			const isMany = MANY.has(method);
			return this.#modelsOf(on).map((model) => ({
				at,
				args,
				model,
				does,
				isMany
			}));
		}
		if (!this.#relations.has(method)) return [];
		return this.#rows.ask(on).flatMap((row) => {
			const model = this.#related(row, method);
			return model === void 0 ? [] : [{
				at,
				args,
				model,
				does: "read"
			}];
		});
	}
	/** `$extends` with a `query` or a `model` puts code between a call and the database that no call names. */
	#extends(at, node) {
		const [extension] = node.arguments;
		if (extension === void 0) return;
		const given = {
			...at,
			node: extension
		};
		if (this.#values.each(given).every((found) => {
			if ("package" in found) return true;
			if (!("at" in found) || found.at.node.type !== "CallExpression") return false;
			return "package" in this.#values.follow({
				...found.at,
				node: found.at.node.callee
			});
		})) return;
		const { fields, lost } = this.#inputs.fields.of(given);
		if (fields.some(({ key }) => key === "query" || key === "model") || lost.length > 0) this.#tally.stop(at, `$extends(${said(extension)})`);
	}
	/** A delegate, or a member of the client the text does not name, wherever it is not simply used. */
	#member(at, node, around, clients) {
		const key = keyOf$1(node.property, node.computed);
		const model = key === void 0 ? void 0 : this.#delegates.get(key);
		if (model === void 0 ? key !== void 0 : rests(at, around)) return;
		if (clients.is({
			...at,
			node: node.object
		})) this.#delegate(at, model, around);
	}
	#delegate(at, model, around) {
		const { parent, child, depth } = standing(at.node, around);
		if (parent?.type === "MemberExpression" && parent.object === child) {
			if (!isPlainCall(parent, around.slice(0, depth))) this.#tally.stop(at, said(parent));
			return;
		}
		if (parent?.type === "UnaryExpression" || parent?.type === "ExpressionStatement") return;
		const does = helped(this.#program.helpers, givenTo(at.node, around), at);
		if (does !== void 0 && model !== void 0) this.#tally.use(at, model.name, does);
		else this.#tally.stop(at);
	}
	#operation({ at, args, model, does, isMany }) {
		if (does === "write") this.#tally.use(at, model.name, "write");
		else {
			const parts = args === void 0 ? [] : this.#partsOf(model, args);
			this.#tally.use(at, model.name, "read", parts);
		}
		if (args !== void 0) this.#read(at, {
			as: isMany === true ? "rows" : "args",
			model,
			at: args
		});
	}
	/** The fields of an object that is a part of a query; what may hide one of those that matter is stopped at. */
	#of(from, { at, model }, kind, matters) {
		const { fields, lost } = this.#inputs.fields.of(at);
		for (const { text, keys, value } of lost) if (!(keys !== void 0 && ![...keys].some(matters) || value !== void 0 && this.#isOfColumn(value))) this.#tally.stop(from, `${kind}: ${text}`, { of: model.name });
		return fields;
	}
	/** Reads one object and all it leads to, each place once for each thing it is for. */
	#read(from, start) {
		new Question(this.#values.steps, {
			place: ({ as, model, holdsKey, at }) => `${as} ${model.name} ${holdsKey === true} ${markOf(placeOf(at))}`,
			work: (on, { pass }) => {
				this.#reading(from, on, pass);
			}
		}).ask(start);
	}
	#reading(from, on, pass) {
		const { as, model, at } = on;
		if (model.relations.size === 0 && as !== "change") return;
		switch (as) {
			case "args":
			case "rows":
				for (const { key, value } of this.#of(from, on, "args", (each) => HOLDS.has(each))) {
					if ((key === "data" || key === "create" || key === "update") && as === "args") pass({
						as: "data",
						model,
						at: value
					});
					const query = QUERY.find((each) => each === key);
					if (query !== void 0) this.#part(model, query, value, pass);
				}
				return;
			case "data":
				for (const { key, value } of this.#of(from, on, "data", (each) => model.relations.has(each))) {
					const target = this.#related(model, key);
					const holdsKey = model.relations.get(key)?.holdsKey === true;
					if (target !== void 0) pass({
						as: "change",
						model: target,
						at: value,
						holdsKey
					});
				}
				return;
			case "change":
				this.#change(from, on, pass);
				return;
			case "count":
				this.#counted(from, on, pass);
				return;
			case "filter":
				this.#relation(from, model, "where", at, pass);
				return;
			default: this.#query(from, on, as, pass);
		}
	}
	/** The parts of the query that the arguments of a read hold. */
	#partsOf(model, args) {
		return this.#inputs.fields.of(args).fields.flatMap(({ key, value }) => {
			const query = QUERY.find((each) => each === key);
			return query === void 0 ? [] : this.#part(model, query, value);
		});
	}
	/** One part of a query: a piece the owner's file hands out, or what is written here, which is read. */
	#part(model, key, value, pass) {
		return sidesOf(value.node).flatMap((node) => {
			const at = {
				...value,
				node
			};
			const piece = this.#piece(at);
			if (piece?.typed.model === model && piece.typed.kind === key) return [{ piece: piece.file }];
			if (this.#values.each(at).every(isNothing)) return [];
			if (piece === void 0) pass?.({
				as: key,
				model,
				at
			});
			return [{ byHand: key }];
		});
	}
	#piece({ node: written, ...at }) {
		const node = bare(written);
		const name = node.type === "CallExpression" ? bare(node.callee) : node;
		if (name.type !== "Identifier") return void 0;
		const from = at.scope.find(name.name)?.from;
		if (from === void 0) return void 0;
		const file = this.#values.graph.fileOf(at.module.file, from.specifier);
		const typed = file === void 0 ? void 0 : this.#inputs.pieceOf(file, from.name);
		return file === void 0 || typed === void 0 ? void 0 : {
			file,
			typed
		};
	}
	/** The related models one select, include, where or orderBy reaches. */
	#query(from, on, kind, pass) {
		const { model } = on;
		const isCount = (key) => key === "_count" && (kind === "select" || kind === "include");
		const matters = (key) => model.relations.has(key) || TOGETHER.has(key) || isCount(key);
		for (const { key, value } of this.#of(from, on, kind, matters)) {
			const target = this.#related(model, key);
			if (target !== void 0) {
				if (!this.#values.each(value).some(isTaken)) continue;
				const parts = this.#relation(from, target, kind, value, pass);
				this.#tally.use(nearest(value, from), target.name, "read", parts);
			} else if (TOGETHER.has(key)) pass({
				as: kind,
				model,
				at: value
			});
			else if (isCount(key)) pass({
				as: "count",
				model,
				at: value
			});
		}
	}
	/** `_count: true` counts every list the model holds, and `_count: { select }` the ones it names. */
	#counted(from, on, pass) {
		const { model, at } = on;
		if (this.#values.each(at).every(holdsNoField)) {
			if (!this.#values.each(at).some(isTaken)) return;
			for (const { model: related, isList } of model.relations.values()) if (isList) this.#tally.use(nearest(at, from), related, "read", []);
			return;
		}
		for (const each of this.#of(from, on, "select", (key) => key === "select")) if (each.key === "select") pass({
			as: "select",
			model,
			at: each.value
		});
	}
	/** What a query says of the rows of one relation, with the parts of the query that is. */
	#relation(from, model, kind, at, pass) {
		if (kind === "select" || kind === "include") {
			pass({
				as: "args",
				model,
				at
			});
			return this.#partsOf(model, at);
		}
		const filters = kind === "where" ? this.#inputs.fields.of(at).fields.filter(({ key }) => FILTERS.has(key)) : [];
		if (filters.length === 0) return this.#part(model, kind, at, pass);
		this.#of(from, {
			at,
			model
		}, kind, (key) => FILTERS.has(key));
		return filters.flatMap((each) => this.#part(model, kind, each.value, pass));
	}
	/** What the data of a write does to the rows of one relation. */
	#change(from, on, pass) {
		const { model } = on;
		for (const { key: does, value: at } of this.#of(from, on, "data", (each) => CHANGES.has(each))) {
			if (!CHANGES.has(does)) continue;
			const isLink = does === "connect" || does === "disconnect";
			if (!isLink || on.holdsKey !== true) this.#tally.use(nearest(at, from), model.name, "write");
			if (does === "create" || does === "update") pass({
				as: "data",
				model,
				at
			});
			if (isLink || PICKS.has(does)) pass({
				as: "where",
				model,
				at
			});
			else pass({
				as: MANY.has(does) ? "rows" : "args",
				model,
				at
			});
		}
	}
	/** Whether a value can only be a column's, whichever name it is given: a comparison, or a value that is no object. */
	#isOfColumn(value) {
		if (this.#types.keys(value)?.size === 0) return true;
		return this.#values.each(value).every((found) => {
			if (!("at" in found)) return false;
			const { node } = found.at;
			if (node.type === "ObjectExpression") return node.properties.length > 0 && node.properties.every((each) => each.type !== "SpreadElement" && COMPARES.has(keyOf$1(each.key, each.computed) ?? ""));
			return holdsNoField(found) && !(node.type === "Literal" && node.value === true);
		});
	}
};
function askedOf(at) {
	const { node } = at;
	const callee = node.type === "CallExpression" ? bare(node.callee) : void 0;
	if (callee?.type !== "MemberExpression") return void 0;
	const method = keyOf$1(callee.property, callee.computed);
	return method === void 0 ? void 0 : {
		method,
		on: {
			...at,
			node: callee.object
		}
	};
}
/** The place in the text a use is reported at: the value's own where that is in the file the use is of. */
const nearest = (value, from) => value.module === from.module ? value : from;
/** Whether a member of a delegate is a method called where it stands, or no operation at all. A method worked out as the program runs is neither. */
function isPlainCall(member, around) {
	const method = keyOf$1(member.property, member.computed);
	if (method === void 0) return false;
	const { parent, child } = standing(member, around);
	return parent?.type === "CallExpression" && parent.callee === child || !READS.has(method) && !WRITES.has(method);
}
/** Whether a delegate that stands here is told by another place or reaches no row, whichever it is. Most names stand so, and are then not followed. */
function rests(at, around) {
	const { parent, child, depth } = standing(at.node, around);
	const outer = around.slice(0, depth);
	if (parent?.type === "MemberExpression" && parent.object === child) return isPlainCall(parent, outer);
	return (parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === child || isKeptAs(at.scope, parent, child, outer);
}
/** Both sides of a condition as they are written, before any name is followed. */
function sidesOf(written) {
	const node = bare(written);
	if (node.type === "ConditionalExpression") return [...sidesOf(node.consequent), ...sidesOf(node.alternate)];
	return node.type === "LogicalExpression" ? [...sidesOf(node.left), ...sidesOf(node.right)] : [node];
}
// architecture/inspect.ts
/** One pass over a repository's files: each placed, read and judged. Whoever calls it says what the files are and what they hold. */
/** What the check refuses, and the steps its walks over values took to say so. */
function inspect(parser, map, repository) {
	const files = repository.files.map(slashed);
	const all = new Set(files);
	const sources = files.filter(isSource);
	const { places, errors } = placed(map, sources);
	const judged = sources.filter((file) => {
		const place = places.get(file);
		return place !== void 0 && place.in !== "test" && place.in !== "outside";
	});
	const texts = new Map(judged.map((file) => [file, repository.read(file)]));
	const modules = /* @__PURE__ */ new Map();
	const unparsed = [];
	const held = /* @__PURE__ */ new Map();
	const steps = { taken: 0 };
	for (const [file, text] of texts) {
		const found = opened(parser, file, text, steps);
		if (found === void 0) {
			unparsed.push(file);
			continue;
		}
		modules.set(file, found.facts);
		held.set(file, found.module);
	}
	const read = (path) => all.has(path) ? repository.read(path) : void 0;
	const graph = graphOf(modules, resolver(parser, slashed(map.tsconfig ?? "tsconfig.json"), all, read));
	const tables = readTables(map, files, repository, {
		values: new Values(parser, graph, steps, (file) => held.get(file)),
		facts: modules,
		helpers: map.tables?.helpers ?? [],
		sql: map.tables?.sql ?? []
	});
	const judgement = judge({
		map,
		places,
		modules,
		graph,
		tables,
		stores: new Map(judged.flatMap((file) => {
			const place = places.get(file);
			if (tables === void 0 || place?.in !== "subject" || place.part !== "store") return [];
			const module = held.get(file);
			return module === void 0 ? [] : [[file, declarationsOf(parser, module)]];
		})),
		unparsed
	});
	return {
		...judgement,
		steps: steps.taken,
		errors: [
			...mapErrors(map, files),
			...errors,
			...judgement.errors
		]
	};
}
function readTables({ tables }, files, repository, program) {
	if (tables === void 0) return void 0;
	if (tables.reader === "drizzle") return readDrizzle(program);
	const at = slashed(tables.schema ?? "prisma/schema.prisma");
	const held = files.filter((file) => file === at || file.startsWith(`${at.replace(/\/$/, "")}/`) && file.endsWith(".prisma"));
	if (held.length === 0) throw new Unable(`the map reads Prisma's models from ${at}, and git tracks no such file: name the schema in \`tables.schema\``);
	return readPrisma({
		...program,
		schema: held.map((file) => repository.read(file)).join("\n")
	});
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
	return existsSync(path) ? exceptionsIn(readFileSync(path, "utf8"), EXCEPTIONS) : NONE$1;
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
export { grouped as a, plural as c, asText as i, report as l, examined as n, isObject as o, Unable as r, notice as s, EXCEPTIONS as t };
