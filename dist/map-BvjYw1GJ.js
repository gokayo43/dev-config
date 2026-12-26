import { must, nth } from "./narrowing.js";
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
		throw new Unable("this check reads source with oxc-parser, which could not be loaded here: install it with `bun add -d oxc-parser` or `npm install -D oxc-parser`", { cause: error });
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
				const key = keyOf(property.key, property.computed);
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
function keyOf(key, computed) {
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
const OPENS = /* @__PURE__ */ new Set([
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
	if (!OPENS.has(node.type)) return outer;
	const known = OPENED.get(node);
	if (known !== void 0) return known;
	const scope = opened(node, outer);
	if (scope !== outer) OPENED.set(node, scope);
	return scope;
}
function opened(node, outer) {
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
	if (node.type === "MemberExpression") return keyOf(node.property, node.computed);
	if (node.type !== "Identifier") return void 0;
	const from = scope.find(node.name)?.from;
	return from === void 0 || from.name === "*" || from.name === "default" ? node.name : from.name;
}
/** Where each line of a text ends. A file is asked about at each of its calls. */
const endsOf = /* @__PURE__ */ new Map();
function lineEnds(text) {
	const known = endsOf.get(text);
	if (known !== void 0) return known;
	const ends = [];
	for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) ends.push(at);
	endsOf.set(text, ends);
	return ends;
}
/** The line of an offset, from 1. */
function lineAt(text, offset) {
	const ends = lineEnds(text);
	let before = 0;
	let above = ends.length;
	while (before < above) {
		const middle = before + above >> 1;
		if (must(ends[middle]) < offset) before = middle + 1;
		else above = middle;
	}
	return before + 1;
}
const LONGEST = 100;
/**
* An expression as a finding quotes it: from its tree and not its text, so a
* change of quotes, breaks or spacing never changes a line of the exceptions.
*/
function said(node) {
	const whole = spelled(node, 0).replaceAll(/\s+/g, " ").trim();
	return whole.length > LONGEST ? `${whole.slice(0, 99)}…` : whole;
}
const DEEPEST = 4;
function spelled(node, depth) {
	const inner = (each) => depth >= DEEPEST ? "…" : spelled(each, depth + 1);
	switch (node.type) {
		case "Identifier": return node.name;
		case "ThisExpression": return "this";
		case "Literal": return typeof node.value === "string" ? JSON.stringify(node.value) : String(node.value);
		case "MemberExpression": return node.computed ? `${inner(node.object)}[${inner(node.property)}]` : `${inner(node.object)}.${keyOf(node.property, false)}`;
		case "CallExpression":
		case "NewExpression": return `${node.type === "NewExpression" ? "new " : ""}${inner(node.callee)}(${node.arguments.map(inner).join(", ")})`;
		case "ImportExpression": return `import(${inner(node.source)})`;
		case "SpreadElement": return `...${inner(node.argument)}`;
		case "ObjectExpression": return node.properties.length === 0 ? "{}" : `{ ${node.properties.map((each) => each.type === "SpreadElement" ? inner(each) : `${keyOf(each.key, each.computed) ?? "[…]"}: ${inner(each.value)}`).join(", ")} }`;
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
			return held === node ? `<${node.type}>` : spelled(held, depth);
		}
	}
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
	if (folder !== void 0 && kindOf(slashed(folder)) !== "folder") errors.push({ message: `the subject ${name} is cut, so its \`paths\` is one folder and no pattern; mark it \`uncut: true\` until it lies in one` });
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
export { scopeWithin as _, Unable as a, unwrapped as b, exportName as c, isRead as d, isType as f, said as g, loadParser as h, slashed as i, isClass as l, lineAt as m, matcher as n, bare as o, keyOf as p, placed as r, calledName as s, mapErrors as t, isFunction as u, takenName as v, walk as x, topScope as y };
