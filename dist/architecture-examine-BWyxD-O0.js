import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { builtinModules } from "node:module";
import { spawnSync } from "node:child_process";
import "node:fs/promises";
// architecture-syntax.ts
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
			for (const key of visitorKeys[node.type] ?? []) {
				const value = node[key];
				if (Array.isArray(value)) {
					for (const each of value) if (isNode(each)) children.push(each);
				} else if (isNode(value)) children.push(value);
			}
			return children;
		}
	};
}
function isNode(value) {
	return typeof value === "object" && value !== null && "type" in value;
}
var Scope = class {
	names = /* @__PURE__ */ new Map();
	parent;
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
			scope: this
		} : {
			...binding,
			scope: this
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
	switch (node.type) {
		case "ObjectPattern":
			for (const property of node.properties) {
				if (property.type === "RestElement") {
					bindPattern(scope, property.argument, lost);
					continue;
				}
				const key = keyOf(property.key, property.computed);
				bindPattern(scope, property.value, key === void 0 || declared.path === void 0 ? lost : {
					...declared,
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
/** The name a property, a member or a key spells, where it spells one. */
function keyOf(key, computed) {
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
			case "ClassDeclaration":
			case "TSEnumDeclaration":
				if (statement.id !== null) scope.bind({
					name: statement.id.name,
					kind: "other"
				});
				break;
			case "TSModuleDeclaration":
			case "TSImportEqualsDeclaration": if (statement.id.type === "Identifier") scope.bind({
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
/** Expressions that hand on the value inside them as it is. */
function bare(node) {
	let at = node;
	for (;;) switch (at.type) {
		case "TSAsExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
		case "TSTypeAssertion":
		case "TSInstantiationExpression":
		case "ChainExpression":
		case "AwaitExpression":
			at = at.type === "AwaitExpression" ? at.argument : at.expression;
			break;
		default: return at;
	}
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
/** The scope `node` opens over its children, where it opens one. */
function scopeWithin(node, outer) {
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
			if (node.body?.type === "BlockStatement") {
				const body = new Scope(scope);
				declare(body, node.body.body);
				for (const each of node.body.body) hoist(body, each);
				return body;
			}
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
/**
* Visits every node that holds a value, outermost first. A type is visited
* itself and not walked into: what it names is erased.
*/
function walk(parser, program, top, visit) {
	const around = [];
	const at = (node, scope) => {
		visit(node, scope, around);
		if (isType(node)) return;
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
/** The line of an offset, from 1. */
function lineAt(text, offset) {
	let line = 1;
	for (let at = text.indexOf("\n"); at !== -1 && at < offset; at = text.indexOf("\n", at + 1)) line += 1;
	return line;
}
const LONGEST = 100;
/**
* An expression as a finding quotes it: from its tree and not its text, so a
* change of quotes, breaks or spacing never changes a line of the exceptions.
*/
function said(node) {
	const whole = spelled$1(node, 0).replaceAll(/\s+/g, " ").trim();
	return whole.length > LONGEST ? `${whole.slice(0, 99)}…` : whole;
}
const DEEPEST$1 = 4;
function spelled$1(node, depth) {
	const inner = (each) => depth >= DEEPEST$1 ? "…" : spelled$1(each, depth + 1);
	switch (node.type) {
		case "Identifier": return node.name;
		case "ThisExpression": return "this";
		case "Literal": return typeof node.value === "string" ? JSON.stringify(node.value) : String(node.value);
		case "MemberExpression": return node.computed ? `${inner(node.object)}[${inner(node.property)}]` : `${inner(node.object)}.${node.property.type === "Identifier" ? node.property.name : "…"}`;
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
			return held === node ? `<${node.type}>` : spelled$1(held, depth);
		}
	}
}
// architecture-imports.ts
/**
* What each file imports and exports, and the file each import lands on: the
* graph every rule but the ones on tables is judged over.
*/
/** What a file exports, by name, with the node of a default that is no name of the file. */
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
		else names.set("default", {
			local: "default",
			node: declaration
		});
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
	["Date", "now"],
	["Math", "random"],
	["performance", "now"],
	["crypto", "randomUUID"]
]);
const GLOBALS = /* @__PURE__ */ new Set([
	"globalThis",
	"window",
	"self"
]);
/** The global a node names, plainly or off the global object. */
function globalName(node, scope) {
	if (node.type === "Identifier") {
		const bound = scope.find(node.name);
		return bound === void 0 || bound.kind === "import" ? node.name : void 0;
	}
	if (node.type !== "MemberExpression" || node.object.type !== "Identifier") return void 0;
	return GLOBALS.has(node.object.name) ? keyOf(node.property, node.computed) : void 0;
}
function readsClock(node, scope) {
	if (node.type === "MemberExpression") {
		const owner = globalName(node.object, scope);
		return owner !== void 0 && CLOCKS.get(owner) === keyOf(node.property, node.computed);
	}
	return (node.type === "NewExpression" || node.type === "CallExpression") && node.arguments.length === 0 && globalName(node.callee, scope) === "Date";
}
/** Reads one file's imports, exports and clock. */
function factsOf(parser, program, text) {
	const top = topScope(program);
	const written = [];
	const clock = [];
	const computed = [];
	const read = /* @__PURE__ */ new Set();
	const typesImport = text.includes("import(");
	const typeImports = (node) => {
		if (node.type === "TSImportType") written.push({
			specifier: node.source.value,
			runtime: false,
			names: [],
			line: lineAt(text, node.start)
		});
		for (const child of parser.childrenOf(node)) typeImports(child);
	};
	const called = (node, source) => {
		const specifier = source === void 0 ? void 0 : keyOf(source, true);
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
	walk(parser, program, top, (node, scope, around) => {
		if (isType(node)) {
			if (typesImport) typeImports(node);
			return;
		}
		switch (node.type) {
			case "Identifier":
			case "JSXIdentifier": {
				const parent = around.at(-1);
				const found = scope.find(node.name);
				if (found?.kind === "import" && isRead(node, parent) && !isErasedExport(parent, around)) read.add(found);
				return;
			}
			case "ImportExpression":
				called(node, node.source);
				return;
			case "CallExpression":
				if (node.callee.type === "Identifier" && node.callee.name === "require") called(node, node.arguments[0]);
				break;
			case "TSExternalModuleReference":
				called(node, node.expression);
				return;
		}
		if (readsClock(node, scope)) clock.push({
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
			written.push({
				specifier: statement.source.value,
				runtime: names.some(({ runtime }) => runtime),
				names,
				line: line()
			});
		}
	}
	const { names, stars } = exportsOf(program, top);
	return {
		written,
		exports: {
			names: new Map([...names].map(([name, each]) => [name, "local" in each ? { local: each.local } : each])),
			stars
		},
		directives: program.body.flatMap((each) => each.type === "ExpressionStatement" && "directive" in each && each.directive !== null ? [each.directive] : []),
		clock,
		computed
	};
}
/** `export type { X }`, `export { type X }`, and a name taken straight from another module. */
function isErasedExport(parent, around) {
	if (parent?.type !== "ExportSpecifier") return false;
	const statement = around.at(-2);
	return parent.exportKind === "type" || statement?.type === "ExportNamedDeclaration" && (statement.exportKind === "type" || statement.source !== null);
}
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
const NODE_MODULES = new Set(builtinModules);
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
		if (NODE_MODULES.has(specifier) || specifier.startsWith("node:")) return { package: specifier.startsWith("node:") ? specifier : `node:${specifier}` };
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
		const key = keyOf(property.key, property.computed);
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
			})
		};
	}
	const inherited = strings(field(config, "extends")).filter((each) => each.startsWith(".")).map((each) => posix.join(folder, each.endsWith(".json") ? each : `${each}.json`)).filter((each) => each !== tsconfig && !through.includes(each)).map((each) => aliasesOf(parser, each, read, [...through, tsconfig])).findLast(({ aliases }) => aliases.length > 0);
	return {
		aliases: inherited?.aliases ?? [],
		baseUrl: baseUrl ?? inherited?.baseUrl
	};
}
/** Two statements that name one module, as one import: there at run time when either is, at the line of the first that is. */
function together$1(known, next) {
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
			packages.set(key, together$1(packages.get(key), {
				from,
				package: target,
				runtime,
				line
			}));
			continue;
		}
		const known = edges.get(key);
		edges.set(key, {
			...together$1(known, {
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
	const declaring = (file, name, seen = /* @__PURE__ */ new Set()) => {
		const exports = facts.get(file)?.exports;
		const key = `${file}\n${name}`;
		if (exports === void 0 || seen.has(key)) return void 0;
		const known = exports.names.get(name);
		if (known !== void 0 && "local" in known) return {
			file,
			name: known.local
		};
		const next = /* @__PURE__ */ new Set([...seen, key]);
		if (known !== void 0) {
			const to = resolve(file, known.from);
			if (!("file" in to)) return void 0;
			return known.name === "*" ? {
				file: to.file,
				name: "*"
			} : declaring(to.file, known.name, next);
		}
		if (name === "default") return void 0;
		for (const star of exports.stars) {
			const to = resolve(file, star);
			const found = "file" in to ? declaring(to.file, name, next) : void 0;
			if (found !== void 0) return found;
		}
	};
	const exported = (file, seen = /* @__PURE__ */ new Set()) => {
		const exports = facts.get(file)?.exports;
		if (exports === void 0 || seen.has(file)) return [];
		const next = /* @__PURE__ */ new Set([...seen, file]);
		const starred = exports.stars.flatMap((star) => {
			const to = resolve(file, star);
			return "file" in to ? exported(to.file, next).filter((name) => name !== "default") : [];
		});
		return [.../* @__PURE__ */ new Set([...exports.names.keys(), ...starred])];
	};
	return {
		declaring: (file, name) => declaring(file, name),
		exported: (file) => exported(file)
	};
}
// architecture-walks.ts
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
		lowest.set(node, Math.min(lowest.get(node) ?? 0, to ?? 0));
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
// architecture-declarations.ts
/**
* What each declaration of a store uses of the store's other names, and which
* of them write a table: themselves, or through a name they use.
*/
function declarationsOf(parser, { file, program, top }, fileOf) {
	const declarations = program.body.flatMap((statement) => {
		const isDefault = statement.type === "ExportDefaultDeclaration";
		const declared = (isDefault || statement.type === "ExportNamedDeclaration") && statement.declaration !== null ? statement.declaration : statement;
		return (declared.type === "VariableDeclaration" ? declared.declarations : [declared]).map((part) => ({
			names: [...isDefault ? ["default"] : [], ...declaredNames(part)],
			start: part.start,
			end: part.end,
			uses: new Array()
		}));
	});
	walk(parser, program, top, (node, scope, around) => {
		if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
		const parent = around.at(-1);
		const binding = scope.find(node.name);
		if (binding?.scope !== top || !isRead(node, parent)) return;
		const uses = declarations.find(({ start, end }) => start <= node.start && node.start < end)?.uses;
		if (binding.from === void 0) {
			uses?.push({ local: node.name });
			return;
		}
		const from = fileOf(file, binding.from.specifier);
		if (from === void 0) return;
		const member = binding.from.name === "*" && parent?.type === "MemberExpression" ? keyOf(parent.property, parent.computed) : void 0;
		uses?.push({
			file: from,
			name: member ?? binding.from.name
		});
	});
	return declarations;
}
/** Where a name another file exports is declared; each of its names where the whole file is taken. */
function declaredAs(graph, file, name) {
	if (name === "*") return graph.exported(file).flatMap((each) => declaredAs(graph, file, each));
	const declared = graph.declaring(file, name);
	if (declared === void 0) return [];
	return declared.name === "*" ? declaredAs(graph, declared.file, "*") : [declared];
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
		const to = used.flatMap((each) => "local" in each ? [id(file, each.local)] : declaredAs(graph, each.file, each.name).map((found) => id(found.file, found.name)));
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
		return chain?.map((key) => labels.get(key) ?? key);
	};
}
// architecture-map.ts
/** The parts of a cut subject: its layers, and the two fronts that are no layer. */
const PARTS = [
	"index",
	"server",
	"screens",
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
function kindOf$1(pattern) {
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
		const kind = kindOf$1(pattern);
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
		const other = b[at] ?? 0;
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
		if (kindOf$1(claim.pattern) === "glob") {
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
	"screens"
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
			if (map.subjects[subject]?.uncut === true) {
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
	if (subject.uncut === true) return errors;
	if (subject.fronts !== void 0) errors.push({ message: `the subject ${name} is cut and names \`fronts\`: its fronts are index, server and screens in its folder, so take \`fronts\` out` });
	const [folder, ...more] = subject.paths;
	if (folder === void 0 || more.length > 0 || kindOf$1(slashed(folder)) !== "folder") errors.push({ message: `the subject ${name} is cut, so its \`paths\` is one folder, ending in \`/\`, that holds its parts; mark it \`uncut: true\` until it is` });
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
	for (const { from, to } of map.unreachable ?? []) {
		if ("files" in from) add("unreachable", from.files);
		for (const each of to) target("unreachable", each);
	}
	for (const { paths } of map.tables?.handlers ?? []) add("tables.handlers", paths);
	const all = new Set(files);
	return written.flatMap(({ where, pattern }) => {
		const path = slashed(pattern);
		return (kindOf$1(path) === "file" ? all.has(path) : files.some(matcher([path]))) ? [] : [{ message: `\`${pattern}\` in ${where} matches no file git tracks: correct it or take it out` }];
	});
}
// architecture-judge.ts
/**
* The rules, judged over what the readers found: which file may import which,
* what a run-time chain may reach, and who may write and read each table.
* Nothing here opens a file.
*/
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
function judge(facts) {
	const imports = judgeImports(facts);
	const tables = judgeTables(facts);
	const findings = /* @__PURE__ */ new Map();
	for (const finding of [
		...imports.findings,
		...judgePure(facts),
		...judgeCircles(facts),
		...judgeReserved(facts),
		...judgeUnreachable(facts),
		...judgeReading(facts),
		...tables.findings,
		...judgeDoors(facts)
	]) {
		const key = `${finding.rule} ${finding.from} -> ${finding.to}`;
		if (!findings.has(key)) findings.set(key, finding);
	}
	return {
		findings: [...findings.values()],
		errors: [
			...imports.errors,
			...deadDirectives(facts),
			...tables.errors
		],
		handedOut: tables.handedOut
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
	screens: [
		"screens",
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
	if (to.part === "doors" && from.part !== "doors") return [door(to)];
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
const door = (to) => ({
	rule: "door",
	why: `a door of ${to.subject} is imported by the wiring and by its other doors alone`,
	fix: "call the step the door calls, through the subject's front where the caller is another subject"
});
/** An import that lands in another subject. */
function across(map, from, to) {
	const refusals = [];
	if (from.in === "subject" && map.subjects[from.subject]?.uses.includes(to.subject) !== true) refusals.push({
		rule: "order",
		why: `the subject ${from.subject} does not name ${to.subject} in its \`uses\``,
		fix: `leave ${to.subject} out of ${from.subject}, or add it to \`uses\` where that is the direction the two were meant to have`
	});
	if (to.part === "doors") return [...refusals, door(to)];
	if (!to.open) refusals.push({
		rule: "front",
		why: `this file is no front of ${to.subject}`,
		fix: `import it from ${to.subject}'s front, and have the front hand it out where it does not yet`
	});
	else if (to.part === "screens" && from.in === "subject" && from.part !== void 0 && from.part !== "screens") refusals.push({
		rule: "front",
		why: `the screens of ${to.subject} are for pages and for other subjects' screens, and this is ${from.part}`,
		fix: "import it in screens, or take what is no component from the subject's index or server"
	});
	return refusals;
}
const REACHES_OUT = /* @__PURE__ */ new Set([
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
/** Each name a file takes of another as a value, with where it is declared. */
function valuesTaken(graph, edge) {
	return edge.names.filter(({ runtime }) => runtime).flatMap(({ name }) => declaredAs(graph, edge.to, name));
}
/** The names a rule takes from another subject's front that are declared where that subject reaches out. */
function namesReachingOut({ places, graph }, edge) {
	const from = places.get(edge.from);
	const to = places.get(edge.to);
	if (from?.in !== "subject" || to?.in !== "subject" || to.subject === from.subject) return [];
	return valuesTaken(graph, edge).flatMap(({ name, file }) => {
		const place = places.get(file);
		if (place?.in !== "subject" || place.part === void 0) return [];
		if (!REACHES_OUT.has(place.part)) return [];
		return [{
			rule: "pure",
			from: edge.from,
			to: edge.to,
			line: edge.line,
			why: `a rule reads nothing, and \`${name}\` is declared in ${file}, in ${place.part} of ${place.subject}`,
			fix: "have a step call it and hand the rule the answer"
		}];
	});
}
const spelled = (target) => slashed("file" in target ? target.file : target.package);
/** Whether a package as it is imported is the one a target names, or a part of it. */
function isPackage(target, imported) {
	if (target === "node:*") return imported.startsWith("node:");
	return imported === target || imported.startsWith(`${target}/`) || imported === `node:${target}`;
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
function startsOf({ modules }, from) {
	const files = [...modules.keys()];
	return "files" in from ? files.filter(matcher(from.files)) : files.filter((file) => modules.get(file)?.directives.includes(from.directive));
}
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
	return (map.unreachable ?? []).flatMap(({ from, to, why }) => {
		const targets = new Set(to.flatMap((target) => "file" in target ? files.filter(matcher([target.file])) : packages.filter((name) => isPackage(target.package, name))));
		const within = reaching(links, targets);
		return startsOf(facts, from).flatMap((start) => chains(links, start, targets, within).map((chain) => {
			const line = graph.edges.find((edge) => edge.from === start && edge.to === chain[1])?.line;
			return {
				rule: "unreachable",
				from: start,
				to: chain.at(-1) ?? start,
				...line === void 0 ? {} : { line },
				why: `${why}; it is reached by ${chain.join(" -> ")}`,
				fix: "break the chain at the import that does not belong in it, or take its type alone"
			};
		}));
	});
}
function deadDirectives(facts) {
	return (facts.map.unreachable ?? []).flatMap(({ from }) => "directive" in from && startsOf(facts, from).length === 0 ? [{ message: `\`unreachable\` starts at the files with the directive "${from.directive}", and no file has it: correct it or take it out` }] : []);
}
const unread = ({ from, line, text }, why, fix) => ({
	rule: "unread",
	from,
	to: text,
	line,
	why,
	fix
});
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
		...graph.edges.filter(({ to }) => places.get(to)?.in === "outside").map(({ from, to, line }) => unread({
			from,
			line,
			text: to
		}, "this file is `outside` in the map, so what it brings in was not judged", "give the file a place in the map, or do without the import"))
	];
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
	own(BASE, map.tables?.base);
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
	if (!(typeof owner === "string" && map.subjects[owner]?.uncut !== true) || place?.in === "subject" && place.part === "store") return [];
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
	const files = grouped(stores, ([file]) => storeOf(file) ?? "", (each) => each);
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
	return {
		findings: stopped.filter(({ from }) => !handlers.some(({ handles }) => handles(from))).map((each) => unread(each, "the check cannot tell which table this is about, or what is done to it", "name the table where it is used; a function that is handed a table belongs in the map's `helpers`, a file that works on any table in its `handlers`")),
		errors: handlers.filter(({ handles }) => !stopped.some(({ from }) => handles(from))).map(({ path }) => ({ message: `\`${path}\` in tables.handlers holds nothing the check could not follow: take it out` }))
	};
}
// architecture-exceptions.ts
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
const KNOWN = new Set(RULES);
const lineOf = ({ rule, from, to }) => `${rule} ${from} -> ${to}`;
function parsed(line) {
	const [, rule, from, to] = /^(\S+) (.+?) -> ([\s\S]+)$/.exec(line) ?? [];
	return rule !== void 0 && from !== void 0 && to !== void 0 && KNOWN.has(rule) ? {
		rule,
		from,
		to
	} : void 0;
}
const pairOf = ({ from, to }) => `${from}\n${to}`;
function renamed(line, renames) {
	return {
		rule: line.rule,
		from: renames.get(line.from) ?? line.from,
		to: renames.get(line.to) ?? line.to
	};
}
function counted(lines) {
	const counts = /* @__PURE__ */ new Map();
	for (const line of lines) counts.set(pairOf(line), (counts.get(pairOf(line)) ?? 0) + 1);
	return counts;
}
const lines = ({ lines: written }) => written.map(parsed).filter((line) => line !== void 0);
/** Whether this change records a map drawn finer, or a first list, and so may add lines. */
function mayAdd(listed, base) {
	const { exceptions } = base;
	return exceptions === void 0 || listed.redrawn.some((each) => !exceptions.redrawn.includes(each));
}
const SHRINK = "run `architecture --shrink`";
function compared(listed, findings, base) {
	const problems = [];
	const found = new Set(findings.map(lineOf));
	const on = new Set(listed.lines);
	const room = base.exceptions === void 0 || mayAdd(listed, base) ? void 0 : counted(lines(base.exceptions).map((line) => renamed(line, base.renames)));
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
		if (room === void 0) continue;
		const left = room.get(pairOf(line)) ?? 0;
		room.set(pairOf(line), left - 1);
		if (left <= 0) problems.push(`\`${written}\` is not in the list this branch started from, and the list only shrinks: correct the code and take the line out; a map drawn finer says so with a sentence in \`redrawn\``);
	}
	return {
		refused: findings.filter((finding) => !on.has(lineOf(finding))),
		problems
	};
}
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sorted = (written) => [...new Set(written)].toSorted(byText);
/** The list with what no longer holds taken out, files under their new names, and each line under the rule that now names it. */
function shrunk(listed, findings, base) {
	const before = base.exceptions === void 0 ? [] : lines(base.exceptions);
	const old = new Set(before.map(pairOf));
	const now = counted(before.map((line) => renamed(line, base.renames)));
	const own = lines(listed);
	const moved = own.every((line) => now.has(pairOf(line)) || !old.has(pairOf(line))) ? own : own.map((line) => old.has(pairOf(line)) ? renamed(line, base.renames) : line);
	const was = new Set(moved.map(({ rule, from, to }) => `${rule} ${from} -> ${to}`));
	const byPair = grouped(findings.filter(({ rule }) => !NEVER.has(rule)), pairOf, lineOf);
	const kept = [];
	for (const [pair, many] of counted(moved)) {
		const room = mayAdd(listed, base) ? many : Math.min(many, now.get(pair) ?? 0);
		const here = byPair.get(pair) ?? [];
		const same = here.filter((line) => was.has(line));
		const reworded = here.filter((line) => !was.has(line));
		kept.push(...[...same, ...reworded].slice(0, room));
	}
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
// architecture-git.ts
/** What the check asks git: which files it tracks, and what the branch started from. */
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
// architecture-sql.ts
const WORD = /[\p{L}\p{N}_$@]+/uy;
const SPACE = /(?:\s+|--(?=\s|$)[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)+/y;
const QUOTES = /* @__PURE__ */ new Set([
	"'",
	"\"",
	"`"
]);
/** One pass over the pieces as one text, in which a hole is one character no SQL holds. */
function tokens(pieces) {
	const holes = [];
	let text = "";
	for (const piece of pieces) if (typeof piece === "string") text += piece.replaceAll("\0", "");
	else {
		holes.push(piece.hole);
		text += "\0";
	}
	const found = [];
	let hole = 0;
	let at = 0;
	const take = () => {
		const value = holes[hole];
		hole += 1;
		return value === void 0 ? { is: "value" } : {
			is: "hole",
			hole: value
		};
	};
	while (at < text.length) {
		SPACE.lastIndex = at;
		const space = SPACE.exec(text);
		if (space !== null) {
			hole += space[0].split("\0").length - 1;
			at += space[0].length;
			continue;
		}
		const char = text.charAt(at);
		if (QUOTES.has(char)) {
			const end = closing(text, at, char);
			const inside = text.slice(at + 1, end);
			at = end + 1;
			if (char === "`" && inside === "\0") found.push(take());
			else {
				const plugged = inside.split("\0").length - 1;
				hole += plugged;
				if (char !== "`") found.push({ is: "value" });
				else if (plugged > 0) found.push({
					is: "glued",
					text: inside.replaceAll("\0", "…")
				});
				else found.push({
					is: "name",
					text: inside.replaceAll("``", "`")
				});
			}
			continue;
		}
		if (char === "\0") {
			at += 1;
			WORD.lastIndex = at;
			const after = WORD.exec(text)?.[0];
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
		WORD.lastIndex = at;
		const word = WORD.exec(text)?.[0];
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
		if (text.charAt(at) === "\0" && !KEYWORDS.has(upper) && !/^\d/.test(word)) {
			at += 1;
			hole += 1;
			found.push({
				is: "glued",
				text: `${word}…`
			});
		} else found.push(/^\d/.test(word) ? { is: "value" } : {
			is: "word",
			text: word,
			upper
		});
	}
	return found;
}
function closing(text, from, quote) {
	for (let at = from + 1; at < text.length; at += 1) if (text.charAt(at) === "\\" && quote !== "`") at += 1;
	else if (text.charAt(at) === quote) {
		if (text.charAt(at + 1) !== quote) return at;
		at += 1;
	}
	return text.length;
}
/** The words that end a list of tables. */
const ENDS = new Set("WHERE GROUP ORDER HAVING LIMIT WINDOW UNION EXCEPT INTERSECT SET SELECT VALUES VALUE DUPLICATE RETURNING PROCEDURE INTO FOR LOCK PARTITION".split(" "));
/** The words that may follow a table where its alias would stand. */
const NO_ALIAS = /* @__PURE__ */ new Set([...ENDS, ..."ON USING JOIN INNER LEFT RIGHT FULL OUTER CROSS NATURAL STRAIGHT_JOIN FORCE USE IGNORE LIKE TO ADD DROP MODIFY CHANGE RENAME ALTER CONVERT COMMENT ENGINE AUTO_INCREMENT TABLESAMPLE".split(" ")]);
const KEYWORDS = /* @__PURE__ */ new Set([...NO_ALIAS, ..."FROM UPDATE DELETE INSERT REPLACE TRUNCATE TABLE CREATE LOAD WITH AS AND OR NOT IN IS BY".split(" ")]);
/** Functions whose arguments hold the word FROM. */
const TAKES_FROM = /* @__PURE__ */ new Set([
	"EXTRACT",
	"TRIM",
	"SUBSTRING",
	"SUBSTR",
	"MID",
	"POSITION"
]);
/** What stands before UPDATE or DELETE where it begins no statement: FOR UPDATE, ON DUPLICATE KEY UPDATE, ON DELETE CASCADE. */
const NO_STATEMENT = /* @__PURE__ */ new Set([
	"FOR",
	"KEY",
	"ON",
	"AFTER",
	"BEFORE",
	"OF",
	"NO"
]);
const MODIFIERS = /* @__PURE__ */ new Set([
	"LOW_PRIORITY",
	"HIGH_PRIORITY",
	"DELAYED",
	"QUICK",
	"IGNORE"
]);
/** Statements that act on something and are none of the forms this reader knows. */
const UNKNOWN = new Set("CALL GRANT REVOKE LOCK HANDLER IMPORT PREPARE EXECUTE OPTIMIZE REPAIR CHECK CHECKSUM ANALYZE DESCRIBE FLUSH PURGE".split(" "));
var Reader = class {
	uses = [];
	unread = [];
	#tokens;
	#declared;
	#frames = [{
		inFunction: void 0,
		listing: false
	}];
	#at = 0;
	constructor(tokenised) {
		this.#tokens = tokenised;
		this.#declared = withNames(tokenised);
	}
	read() {
		while (this.#at < this.#tokens.length) {
			const token = this.#tokens[this.#at];
			if (token?.is === "mark") this.#mark(token.text);
			else if (token?.is === "word" && !this.#isMark(this.#at - 1, ".")) this.#word(token.upper);
			else this.#at += 1;
		}
		while (this.#frames.length > 0) this.#close();
	}
	get #frame() {
		return this.#frames.at(-1) ?? {
			inFunction: void 0,
			listing: false
		};
	}
	#upper(at) {
		const token = this.#tokens[at];
		return token?.is === "word" ? token.upper : void 0;
	}
	#isMark(at, mark) {
		const token = this.#tokens[at];
		return token?.is === "mark" && token.text === mark;
	}
	#mark(mark) {
		this.#at += 1;
		if (mark === "(") this.#frames.push({
			inFunction: this.#upper(this.#at - 2),
			listing: false
		});
		else if (mark === ")") {
			if (this.#frames.length > 1) this.#close();
		} else if (mark === ";") {
			this.#close();
			this.#frames.push({
				inFunction: void 0,
				listing: false
			});
		} else if (mark === ",") {
			const { changing, listing } = this.#frame;
			if (changing?.setting === true) this.#target(changing.targets);
			else if (listing) this.#listed("read");
		}
	}
	#word(word) {
		const frame = this.#frame;
		const before = this.#upper(this.#at - 1);
		const first = this.#at === 0 || this.#isMark(this.#at - 1, ";");
		const start = this.#at;
		this.#at += 1;
		if (ENDS.has(word)) frame.listing = false;
		if (this.#isMark(this.#at, "(") && word !== "FROM" && word !== "JOIN") return;
		switch (word) {
			case "FROM":
				if (before === "DISTINCT" || TAKES_FROM.has(frame.inFunction ?? "")) return;
				this.#list("read");
				return;
			case "JOIN":
				this.#list("read");
				return;
			case "STRAIGHT_JOIN":
				if (before !== "SELECT") this.#list("read");
				return;
			case "UPDATE":
				if (NO_STATEMENT.has(before ?? "")) return;
				this.#skip(MODIFIERS);
				frame.changing = {
					tables: [],
					targets: [],
					setting: false
				};
				this.#list("read");
				return;
			case "SET":
				if (frame.changing === void 0) return;
				frame.changing.setting = true;
				this.#target(frame.changing.targets);
				return;
			case "DELETE":
				if (!NO_STATEMENT.has(before ?? "")) this.#delete();
				return;
			case "INSERT":
			case "REPLACE":
				this.#skip(MODIFIERS);
				if (this.#upper(this.#at) === "INTO") this.#at += 1;
				else if (word === "REPLACE" || !first) return;
				this.#one("write");
				return;
			case "TRUNCATE":
				this.#skip(/* @__PURE__ */ new Set(["TABLE"]));
				this.#one("write");
				return;
			default: if (first) this.#statement(word, start);
		}
	}
	/** The statements only the beginning of a text tells apart from a column of the same name. */
	#statement(word, start) {
		if (word === "LOAD") {
			while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "INTO") this.#at += 1;
			this.#skip(/* @__PURE__ */ new Set(["INTO", "TABLE"]));
			this.#one("write");
		} else if (word === "CREATE" || word === "ALTER" || word === "DROP" || word === "RENAME") this.#definition(word, start);
		else if (UNKNOWN.has(word) && this.#upper(this.#at) !== "IN") this.#giveUp(start);
	}
	#definition(word, start) {
		this.#skip(/* @__PURE__ */ new Set([
			"TEMPORARY",
			"UNIQUE",
			"FULLTEXT",
			"SPATIAL",
			"ONLINE",
			"OFFLINE"
		]));
		const what = this.#upper(this.#at);
		this.#at += 1;
		if (what === "INDEX") {
			while (this.#at < this.#tokens.length && this.#upper(this.#at) !== "ON") this.#at += 1;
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
		if (word !== "DROP" && word !== "RENAME") return;
		const goesOn = () => this.#isMark(this.#at, ",") || word === "RENAME" && this.#upper(this.#at) === "TO";
		while (goesOn()) {
			this.#at += 1;
			this.#one("write");
		}
	}
	/** Quotes the first words of a statement and passes it by. */
	#giveUp(start) {
		const words = [];
		for (let at = start; at < this.#tokens.length && words.length < 4; at += 1) {
			const token = this.#tokens[at];
			if (token?.is !== "word") break;
			words.push(token.text);
		}
		this.unread.push(words.join(" "));
		while (this.#at < this.#tokens.length && !this.#isMark(this.#at, ";")) this.#at += 1;
	}
	/** `DELETE FROM t`, and `DELETE a, b FROM t AS a JOIN …`, which names what it deletes from first. */
	#delete() {
		this.#skip(MODIFIERS);
		if (this.#upper(this.#at) === "FROM") {
			this.#at += 1;
			const before = this.uses.length;
			this.#list("write");
			if (this.#upper(this.#at) !== "USING") return;
			this.#frame.changing = {
				tables: [],
				targets: this.uses.splice(before).map(({ table }) => "name" in table ? { qualifier: table.name } : table),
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
		if (token?.is === "hole") {
			this.#at += 1;
			targets.push({ hole: token.hole });
		} else if (token?.is === "word" || token?.is === "name") {
			this.#at += 1;
			const qualified = this.#isMark(this.#at, ".");
			targets.push(qualified || whole ? { qualifier: token.text } : { bare: token.text });
		}
	}
	#list(does) {
		this.#frame.listing = true;
		this.#listed(does);
		if (does === "read") return;
		while (this.#isMark(this.#at, ",")) {
			this.#at += 1;
			this.#listed(does);
		}
	}
	/** One table of a list, or the parentheses that stand for one. */
	#listed(does) {
		while (this.#isMark(this.#at, "(")) {
			const next = this.#tokens[this.#at + 1];
			const holdsTables = next?.is === "name" || next?.is === "word" && next.upper !== "SELECT" && next.upper !== "WITH" && next.upper !== "VALUES";
			this.#mark("(");
			if (!holdsTables) return;
			this.#frame.listing = true;
		}
		this.#one(does);
	}
	#one(does) {
		if (this.#upper(this.#at) === "LATERAL") {
			this.#at += 1;
			return;
		}
		const table = this.#table();
		if (table === void 0) return;
		if ("name" in table && this.#declared.has(table.name.toLowerCase())) return;
		const alias = this.#alias();
		const { changing } = this.#frame;
		if (changing === void 0 || changing.setting) this.uses.push({
			does,
			table
		});
		else changing.tables.push({
			table,
			alias
		});
	}
	/** The name standing here, its last part where it is qualified. */
	#table() {
		const parts = [];
		let glued;
		for (;;) {
			const token = this.#tokens[this.#at];
			if (token?.is === "hole") parts.push({ hole: token.hole });
			else if (token?.is === "glued") {
				glued = token.text;
				parts.push({ name: token.text });
			} else if (token?.is === "name" || token?.is === "word" && token.upper !== "DUAL") parts.push({ name: token.text });
			else return void 0;
			this.#at += 1;
			if (!this.#isMark(this.#at, ".")) break;
			this.#at += 1;
		}
		if (this.#isMark(this.#at, "(") && this.#tokens[this.#at - 1]?.is === "word") {
			if (!this.#isInsert()) return void 0;
		}
		if (glued !== void 0) {
			this.unread.push(glued);
			return;
		}
		return unqualified(parts);
	}
	/** Whether the parentheses after the table that was just read hold an INSERT's or a CREATE's columns. */
	#isInsert() {
		for (let at = this.#at - 2; at >= 0; at -= 1) {
			const word = this.#upper(at);
			if (word === "INTO" || word === "TABLE" || word === "INSERT" || word === "ON" || word === "EXISTS") return true;
			if (word === "FROM" || word === "JOIN" || !this.#isMark(at, ".")) return false;
		}
		return false;
	}
	#alias() {
		if (this.#upper(this.#at) === "AS") this.#at += 1;
		const token = this.#tokens[this.#at];
		if (token?.is === "hole") {
			if (this.#upper(this.#at - 1) === "AS") this.#at += 1;
			return;
		}
		if (token?.is !== "name" && (token?.is !== "word" || NO_ALIAS.has(token.upper))) return void 0;
		this.#at += 1;
		return token.text;
	}
	#close() {
		const { changing } = this.#frames.pop() ?? {};
		if (changing === void 0) return;
		const { tables, targets } = changing;
		const [only] = tables;
		if (tables.length === 1 && only !== void 0) {
			this.uses.push({
				does: "write",
				table: only.table
			});
			return;
		}
		const written = /* @__PURE__ */ new Set();
		for (const target of targets) {
			if ("hole" in target) {
				this.uses.push({
					does: "write",
					table: target,
					column: true
				});
				continue;
			}
			const named = "qualifier" in target ? tables.find(({ table, alias }) => (alias ?? ("name" in table ? table.name : void 0)) === target.qualifier) : void 0;
			if (named !== void 0) written.add(named);
			else this.unread.push("qualifier" in target ? `${target.qualifier} in a change of several tables` : `${target.bare} in a change of several tables, without the table it is a column of`);
		}
		for (const each of tables) this.uses.push({
			does: written.has(each) ? "write" : "read",
			table: each.table
		});
	}
};
/** Schemas of the server's own, whose names are no table of the program. */
const SYSTEM = /* @__PURE__ */ new Set([
	"information_schema",
	"performance_schema",
	"mysql",
	"sys"
]);
/** The table a qualified name ends in, with its schema where that is one of the server's own. */
function unqualified(parts) {
	const [schema] = parts;
	const last = parts.at(-1);
	if (parts.length < 2 || schema === void 0 || last === void 0) return last;
	return "name" in schema && "name" in last && SYSTEM.has(schema.name.toLowerCase()) ? { name: `${schema.name}.${last.name}` } : last;
}
/** The names the text's WITH clauses declare. */
function withNames(tokenised) {
	const names = /* @__PURE__ */ new Set();
	const word = (at) => {
		const token = tokenised[at];
		return token?.is === "word" ? token.upper : void 0;
	};
	const mark = (at, text) => {
		const token = tokenised[at];
		return token?.is === "mark" && token.text === text;
	};
	const past = (from) => {
		let depth = 0;
		for (let at = from; at < tokenised.length; at += 1) if (mark(at, "(")) depth += 1;
		else if (mark(at, ")")) {
			depth -= 1;
			if (depth === 0) return at + 1;
		}
		return tokenised.length;
	};
	for (const start of tokenised.keys()) {
		if (word(start) !== "WITH") continue;
		let at = word(start + 1) === "RECURSIVE" ? start + 2 : start + 1;
		for (;;) {
			const token = tokenised[at];
			if (token?.is !== "word" && token?.is !== "name") break;
			at = mark(at + 1, "(") ? past(at + 1) : at + 1;
			if (word(at) !== "AS" || !mark(at + 1, "(")) break;
			names.add(token.text.toLowerCase());
			at = past(at + 1);
			if (!mark(at, ",")) break;
			at += 1;
		}
	}
	return names;
}
/** Every table the text names, with what the text does to it. */
function readSql(pieces) {
	const reader = new Reader(tokens(pieces));
	reader.read();
	return {
		uses: reader.uses,
		unread: reader.unread
	};
}
// architecture-tables.ts
/** The name a call is written with: its last part, and for an import the name its module gave it. */
function calledName(callee, at) {
	const node = bare(callee);
	if (node.type === "MemberExpression") return keyOf(node.property, node.computed);
	if (node.type !== "Identifier") return void 0;
	const from = at.scope.find(node.name)?.from;
	return from === void 0 || from.name === "*" || from.name === "default" ? node.name : from.name;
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
				keys.push(keyOf(parent.key, parent.computed) ?? "");
				break;
			case "ObjectExpression":
			case "ArrayExpression":
			case "SpreadElement": break;
			default: return;
		}
		({parent, child, depth} = standing(parent, around.slice(0, depth)));
	}
}
/** What the map's entries for one place in one function say it does: a write where any of them says so. */
function strongest(entries) {
	return entries.some(({ does }) => does === "write") ? "write" : entries[0]?.does;
}
const TEMPLATES = /* @__PURE__ */ new Set([
	"sql",
	"$queryRaw",
	"$executeRaw"
]);
/** Methods whose first argument is SQL and nothing else. */
const UNSAFE = /* @__PURE__ */ new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
/** Methods many libraries name so; what is no text is taken for SQL only where a type says it is a string. */
const RUNS = /* @__PURE__ */ new Set([
	"execute",
	"query",
	"$queryRaw",
	"$executeRaw"
]);
const LIBRARY = /^(?:drizzle-orm(?:\/|$)|@prisma\/client(?:\/|$))/;
const STATEMENTS = "select|insert\\s+(?:ignore\\s+)?into|replace\\s+into|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table";
/** A statement from its first words, in one case: prose begins with a capital alone. */
const beginning = (before) => new RegExp(`${before}\\s*(?:${STATEMENTS}|${STATEMENTS.replaceAll(/[a-z]{2,}/g, (word) => word.toUpperCase())})\\s`);
const STATEMENT = beginning("^");
/** A part of a statement, by a keyword in capitals or a name in backticks, which prose has not. */
const FRAGMENT = /\b(?:from|join|into|update|table)\s+`|\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+[\w`]/;
const QUOTED = beginning("[\"'`]");
const RUNNING = /\bsql\b|\$(?:query|execute)Raw|\.(?:query|execute|raw)\b/;
/** Whether a file's text may hold SQL at all, so that a file without any is not opened a second time. */
const mayHoldSql = (text, functions) => RUNNING.test(text) || QUOTED.test(text) || FRAGMENT.test(text) || functions.some((name) => text.includes(name));
/** The SQL of a program, gathered site by site and judged once all of it is known. */
var SqlText = class {
	#values;
	#rules;
	#sites = [];
	#fragments = /* @__PURE__ */ new Map();
	#stopped = [];
	/** Every node already read as part of some SQL. */
	#taken = /* @__PURE__ */ new Set();
	/** The fragments another text holds, whose own reading lacks what stands around them. */
	#held = /* @__PURE__ */ new Set();
	#stray = [];
	constructor(values, rules) {
		this.#values = values;
		this.#rules = rules;
	}
	visit(at, parent) {
		const { node } = at;
		switch (node.type) {
			case "TaggedTemplateExpression":
				if (this.#isTemplate(node.tag, at)) this.#fragment({
					...at,
					node
				});
				return;
			case "CallExpression":
				this.#call(at, node);
				return;
			case "Literal":
				if (typeof node.value === "string" && readsAsSql(node.value)) this.#stray.push(at);
				return;
			case "TemplateLiteral":
				if (parent?.type !== "TaggedTemplateExpression" && node.quasis.some(({ value }) => readsAsSql(value.cooked ?? value.raw))) this.#stray.push(at);
				return;
		}
	}
	#isTemplate(tag, at) {
		const name = calledName(tag, at);
		return name !== void 0 && (TEMPLATES.has(name) || this.#rules.functions.has(name)) || this.#isLibrary({
			...at,
			node: tag
		}, "sql");
	}
	/** Whether an expression is a member the database library names so: `sql`, `sql.raw`, `Prisma.raw`. */
	#isLibrary(at, ...names) {
		const found = this.#values.follow(at);
		if (!("package" in found) || !LIBRARY.test(found.package)) return false;
		return names.includes(found.name.split(".").at(-1) ?? "");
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
		const name = calledName(node.callee, at);
		if (this.#isLibrary({
			...at,
			node: node.callee
		}, "join")) {
			this.#fragment(at);
			return;
		}
		const only = name !== void 0 && (UNSAFE.has(name) || this.#rules.functions.has(name)) || this.#isRaw(node.callee, at);
		if (only || name !== void 0 && RUNS.has(name)) this.#given({
			...at,
			node: text
		}, only);
	}
	/** SQL given to a builder where a table would stand; whether it is SQL at all. */
	table(at) {
		const text = {
			file: at.module.file,
			borrowed: [],
			through: []
		};
		const sides = this.#values.each(at).map((found) => this.#side(found, text));
		const written = sides.filter((side) => side !== void 0);
		if (written.length === 0 || written.length < sides.length) return false;
		this.#site(at.module, at.node, ["FROM ", ...written.flat()], text.borrowed);
		return true;
	}
	/** An argument that is SQL: text, an object that holds it, or a fragment that is read where it is written. */
	#given(at, only) {
		for (const found of this.#values.each(at)) {
			if ("at" in found) {
				const held = found.at.node.type === "ObjectExpression" ? this.#values.field(found.at, "sql") : void 0;
				if (held !== void 0) {
					this.#given(held, true);
					continue;
				}
				if (this.#isFragment(found.at)) continue;
			}
			const pieces = this.#text(found);
			if (pieces !== void 0) {
				const node = "at" in found ? found.at.node : at.node;
				this.#site("at" in found ? found.at.module : at.module, node, pieces, []);
			} else if (only ? !this.#isNumber(found) : isString(found)) this.#stop(at, said(at.node));
		}
	}
	#isNumber(found) {
		if (!("at" in found)) return false;
		const { node } = found.at;
		return node.type === "Literal" && typeof node.value === "number" || node.type === "CallExpression" && node.callee.type === "Identifier" && (node.callee.name === "String" || node.callee.name === "Number");
	}
	#isFragment({ node, ...at }) {
		if (node.type === "TaggedTemplateExpression") return this.#isTemplate(node.tag, {
			...at,
			node
		});
		return node.type === "CallExpression" && this.#isLibrary({
			...at,
			node: node.callee
		}, "raw", "join", "identifier");
	}
	#fragment(at) {
		const known = this.#fragments.get(at.node);
		if (known !== void 0) return known;
		const text = {
			file: at.module.file,
			borrowed: [],
			through: [at.node]
		};
		const pieces = at.node.type === "CallExpression" ? this.#joined(at, at.node, text) : this.#pieces(at, text);
		const site = this.#site(at.module, at.node, pieces ?? [], text.borrowed);
		this.#fragments.set(at.node, site);
		return site;
	}
	#site(module, node, pieces, borrowed) {
		this.#take(node);
		const site = {
			module,
			node,
			reading: readSql(pieces),
			borrowed
		};
		this.#sites.push(site);
		return site;
	}
	#take(node) {
		this.#taken.add(node);
		this.#taken.add(bare(node));
		if (node.type === "BinaryExpression") {
			this.#take(node.left);
			this.#take(node.right);
		}
	}
	/** The text of one fragment, the fragments it holds written out in it. */
	#pieces(at, within) {
		const { node } = at;
		if (node.type !== "TaggedTemplateExpression") return [{ hole: at }];
		return node.quasi.quasis.flatMap((quasi, index) => {
			const hole = node.quasi.expressions[index];
			const text = quasi.value.cooked ?? quasi.value.raw;
			return hole === void 0 ? [text] : [text, ...this.#hole({
				...at,
				node: hole
			}, within)];
		});
	}
	#hole(at, within) {
		const written = this.#values.each(at).map((found) => this.#side(found, within)).filter((side) => side !== void 0);
		if (written.length === 0) return [{ hole: at }];
		return written.flatMap((side, index) => index === 0 ? side : [" ", ...side]);
	}
	/** What one value of a hole writes into the text; none where it is a parameter, a column or a table. */
	#side(found, within) {
		if ("package" in found) return found.name.endsWith("empty") ? [] : void 0;
		if (!("at" in found)) return void 0;
		const { at } = found;
		const { node } = at;
		if (within.through.includes(node)) return void 0;
		if (!this.#isFragment(at)) return this.#made(at, within);
		if (node.type === "TaggedTemplateExpression") {
			this.#held.add(node);
			if (at.module.file !== within.file) within.borrowed.push(this.#fragment(at));
			return this.#pieces(at, {
				...within,
				through: [...within.through, node]
			});
		}
		if (node.type !== "CallExpression") return void 0;
		const [first] = node.arguments;
		if (first === void 0) return void 0;
		const name = calledName(node.callee, at);
		if (name === "raw") return this.#textAt({
			...at,
			node: first
		});
		if (name === "identifier") {
			const text = this.#textAt({
				...at,
				node: first
			});
			return text === void 0 ? void 0 : [
				"`",
				...text,
				"`"
			];
		}
		this.#held.add(node);
		return this.#joined(at, node, within);
	}
	/** `sql.join([…], …)`, written out where the list is. */
	#joined(at, node, within) {
		const [first, second] = node.arguments;
		if (first === void 0) return void 0;
		const list = this.#values.follow({
			...at,
			node: first
		});
		if (!("at" in list) || list.at.node.type !== "ArrayExpression") return void 0;
		const between = second === void 0 ? [", "] : this.#hole({
			...at,
			node: second
		}, within);
		return list.at.node.elements.flatMap((each, index) => [...index === 0 ? [] : between, ...each === null ? [] : this.#hole({
			...list.at,
			node: each
		}, within)]);
	}
	/** The fragment a function of the program answers with. */
	#made(at, within) {
		if (at.node.type !== "CallExpression") return void 0;
		const fn = this.#values.follow({
			...at,
			node: at.node.callee
		});
		if (!("at" in fn) || !isFunction(fn.at.node) || within.through.includes(fn.at.node)) return;
		const inner = {
			...within,
			through: [...within.through, fn.at.node]
		};
		const sides = this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer)).map((found) => this.#side(found, inner));
		return sides.length > 0 && sides.every((side) => side !== void 0) ? sides.flatMap((side) => [" ", ...side]) : void 0;
	}
	#textAt(at, depth = 0) {
		const sides = this.#values.each(at).map((found) => this.#text(found, depth + 1));
		if (!sides.every((side) => side !== void 0)) return void 0;
		return sides.flatMap((side, index) => index === 0 ? side : [" ", ...side]);
	}
	/** The text an expression spells, with a hole for each part it does not; none where it is no text at all. */
	#text(found, depth = 0) {
		if (!("at" in found) || depth > 16) return void 0;
		const { at } = found;
		const { node } = at;
		const inner = (each) => {
			const sides = this.#values.each({
				...at,
				node: each
			}).map((side) => this.#text(side, depth + 1));
			return sides.some((side) => side === void 0) ? [{ hole: {
				...at,
				node: each
			} }] : sides.flatMap((side, index) => [index === 0 ? "" : " ", ...side ?? []]);
		};
		switch (node.type) {
			case "Literal":
				if (typeof node.value !== "string") return void 0;
				this.#taken.add(node);
				return [node.value];
			case "TemplateLiteral":
				this.#taken.add(node);
				return node.quasis.flatMap((quasi, index) => {
					const hole = node.expressions[index];
					const text = quasi.value.cooked ?? quasi.value.raw;
					return hole === void 0 ? [text] : [text, ...inner(hole)];
				});
			case "BinaryExpression": {
				if (node.operator !== "+") return void 0;
				const [left, right] = [inner(node.left), inner(node.right)];
				return [...left, ...right].some((piece) => typeof piece === "string") ? [...left, ...right] : void 0;
			}
			case "CallExpression": return this.#textCall(at, node, inner, depth);
			default: return;
		}
	}
	#textCall(at, node, inner, depth) {
		const callee = bare(node.callee);
		const fn = this.#values.follow({
			...at,
			node: callee
		});
		if ("at" in fn && isFunction(fn.at.node)) {
			const answers = this.#values.returned(fn.at).map((answer) => this.#textAt(answer, depth));
			return answers.length > 0 && answers.every((answer) => answer !== void 0) ? answers.flatMap((answer) => [" ", ...answer]) : void 0;
		}
		if (callee.type !== "MemberExpression") return void 0;
		const method = keyOf(callee.property, callee.computed);
		if (method === "trim") return inner(callee.object);
		const [separator] = node.arguments;
		const list = this.#values.follow({
			...at,
			node: callee.object
		});
		if (method !== "join" || !("at" in list) || list.at.node.type !== "ArrayExpression") return void 0;
		const between = separator === void 0 ? [","] : inner(separator);
		return list.at.node.elements.flatMap((each, index) => [...index === 0 ? [] : between, ...each === null ? [] : this.#textAt({
			...list.at,
			node: each
		}, depth) ?? [{ hole: {
			...list.at,
			node: each
		} }]]);
	}
	#stop({ module, node }, text) {
		this.#stopped.push({
			from: module.file,
			line: lineAt(module.text, node.start),
			text
		});
	}
	/** What all the SQL reads and writes, and where it could not be followed. */
	finish() {
		const uses = [];
		for (const site of this.#sites) {
			const { module, node, reading, borrowed } = site;
			const line = lineAt(module.text, node.start);
			const inAnother = this.#held.has(node) && this.#fragments.get(node) === site;
			const lent = new Set(borrowed.flatMap((each) => each.reading.uses.map(spelledUse)));
			for (const use of reading.uses) {
				if (lent.has(spelledUse(use))) continue;
				const tables = this.#tables(use);
				for (const table of tables ?? []) uses.push({
					from: module.file,
					line,
					at: node.start,
					table,
					does: use.does
				});
				if (tables === void 0 && !inAnother) this.#stopped.push({
					from: module.file,
					line,
					text: "name" in use.table ? use.table.name : said(use.table.hole.node)
				});
			}
			if (inAnother) continue;
			for (const text of reading.unread) this.#stopped.push({
				from: module.file,
				line,
				text
			});
		}
		this.#strays();
		return {
			uses,
			unread: this.#stopped
		};
	}
	/** The tables one use names; none given back where nothing says which they are. */
	#tables({ table, column }) {
		if ("name" in table) {
			const known = this.#rules.named.get(table.name.toLowerCase());
			return known === void 0 ? void 0 : [known];
		}
		const { hole } = table;
		const found = this.#values.follow(hole);
		if (column === true) {
			const node = "at" in found ? found.at.node : hole.node;
			const owner = node.type === "MemberExpression" ? node.object : void 0;
			const tables = owner === void 0 ? [] : this.#rules.tablesOf({
				..."at" in found ? found.at : hole,
				node: owner
			});
			return tables.length === 0 ? void 0 : tables;
		}
		const tables = this.#rules.tablesOf(hole);
		if (tables.length > 0) return tables;
		if (!("at" in found) || found.at.node.type !== "CallExpression") return void 0;
		const { callee, arguments: given } = found.at.node;
		const name = calledName(callee, found.at);
		const [first] = given;
		if (name === "as" || this.#isRaw(callee, found.at)) return [];
		if (name !== "getTableName" || first === void 0) return void 0;
		const named = this.#rules.tablesOf({
			...found.at,
			node: first
		});
		return named.length === 0 ? void 0 : named;
	}
	/** Text that reads as SQL over a table of the program and is given to no function known to run it. */
	#strays() {
		for (const at of this.#stray) {
			if (this.#taken.has(at.node)) continue;
			if (readSql(this.#textAt(at) ?? []).uses.some((use) => (this.#tables(use) ?? []).length > 0)) this.#stop(at, said(at.node));
		}
	}
};
function readsAsSql(text) {
	return FRAGMENT.test(text) || STATEMENT.test(text);
}
function isString(found) {
	return "binding" in found && found.binding.type?.type === "TSStringKeyword";
}
const spelledUse = ({ does, table }) => `${does} ${"name" in table ? table.name : String(table.hole.node.start)}`;
// architecture-drizzle.ts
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
	"returning",
	"for",
	"groupBy",
	"orderBy"
]);
const FINDERS = /* @__PURE__ */ new Set(["findFirst", "findMany"]);
const BUILDS = /mysqlTable|\.(?:insert|update|delete|from|\w+Join\w*)\(|\bquery\b|findFirst|findMany/;
function readDrizzle(program) {
	return new Drizzle(program).read();
}
var Drizzle = class {
	#values;
	#program;
	#uses = [];
	#stopped = [];
	#holds = /* @__PURE__ */ new Map();
	#tables = /* @__PURE__ */ new Set();
	/** The table each name `db.query` offers stands for; more than one where two tables share the name. */
	#queried = /* @__PURE__ */ new Map();
	#relations = /* @__PURE__ */ new Map();
	#finds = [];
	/** Each table by its name in the database, in lower case. */
	#named = /* @__PURE__ */ new Map();
	#texts;
	constructor(program) {
		this.#program = program;
		this.#values = program.values;
		this.#texts = new SqlText(program.values, {
			tablesOf: (at) => this.#tablesOf(at),
			named: this.#named,
			functions: new Set(program.sql)
		});
	}
	read() {
		const { files, text, sql } = this.#program;
		const handing = this.#handing();
		const taking = new Set(this.#program.graph.edges.filter(({ to, runtime }) => runtime && handing.has(to)).map(({ from }) => from));
		for (const file of files) {
			if (!taking.has(file) && !BUILDS.test(text(file)) && !mayHoldSql(text(file), sql)) continue;
			const module = this.#values.module(file);
			if (module === void 0) continue;
			walk(this.#values.parser, module.program, module.top, (node, scope, around) => {
				const at = {
					module,
					scope,
					node
				};
				this.#visit(at, around);
				this.#texts.visit(at, around.at(-1));
			});
		}
		for (const find of this.#finds) this.#find(find.at, find.call);
		for (const table of this.#tables) this.#named.set(table.toLowerCase(), table);
		const written = this.#texts.finish();
		return {
			tables: this.#tables,
			uses: [...this.#uses, ...written.uses],
			unread: [...this.#stopped, ...written.unread],
			handsOut: (file) => this.#handsOut(file)
		};
	}
	/** Every file that exports a table, its own or one it hands on. */
	#handing() {
		const { files, text, graph } = this.#program;
		const importers = grouped(graph.edges.filter(({ runtime }) => runtime), ({ to }) => to, ({ from }) => from);
		const handing = /* @__PURE__ */ new Set();
		const queue = files.filter((file) => text(file).includes("mysqlTable"));
		const seen = new Set(queue);
		for (const file of queue) {
			if (this.#handsOut(file, true).size === 0) continue;
			handing.add(file);
			for (const importer of importers.get(file) ?? []) if (!seen.has(importer)) {
				seen.add(importer);
				queue.push(importer);
			}
		}
		return handing;
	}
	#handsOut(file, named = false) {
		const out = /* @__PURE__ */ new Set();
		for (const name of this.#program.graph.exported(file)) {
			const found = this.#values.exported(file, name);
			if (found === void 0) continue;
			const tables = this.#tablesIn(found);
			if (named && tables.length > 0) {
				const known = this.#queried.get(name) ?? /* @__PURE__ */ new Set();
				for (const table of tables) known.add(table);
				this.#queried.set(name, known);
			}
			for (const table of tables.length > 0 ? tables : this.#among(found)) out.add(table);
		}
		return out;
	}
	#isLibrary(at, name) {
		const found = this.#values.follow(at);
		return "package" in found && /^drizzle-orm(?:\/|$)/.test(found.package) && (name === void 0 || found.name === name);
	}
	/** The table a `mysqlTable(…)` declares. */
	#declared({ node, ...at }) {
		if (node.type !== "CallExpression" || !this.#isLibrary({
			...at,
			node: node.callee
		}, "mysqlTable")) return;
		const [name] = node.arguments;
		return name === void 0 ? void 0 : keyOf(name, true);
	}
	#tablesIn(found) {
		if (!("at" in found) || found.at.node.type !== "CallExpression") return [];
		const declared = this.#declared(found.at);
		if (declared !== void 0) return [declared];
		const { callee, arguments: given } = found.at.node;
		const [first] = given;
		return first !== void 0 && this.#isAlias({
			...found.at,
			node: callee
		}) ? this.#tablesOf({
			...found.at,
			node: first
		}) : [];
	}
	#isAlias(callee) {
		return this.#isLibrary(callee, "alias") || this.#isLibrary(callee, "aliasedTable");
	}
	/** The tables an expression stands for, one for each side of a condition. */
	#tablesOf(at) {
		return [...new Set(this.#values.each(at).flatMap((found) => this.#tablesIn(found)))];
	}
	/** The tables a file taken whole, or a literal, holds. */
	#among(found, depth = 0) {
		if (depth > 4) return [];
		const inside = (each) => {
			const tables = this.#tablesIn(each);
			return tables.length > 0 ? tables : this.#among(each, depth + 1);
		};
		if ("whole" in found) return this.#program.graph.exported(found.whole).flatMap((name) => {
			const each = this.#values.exported(found.whole, name);
			return each === void 0 ? [] : inside(each);
		});
		if (!("at" in found)) return [];
		const { node } = found.at;
		return (node.type === "ObjectExpression" ? node.properties.map((each) => each.type === "SpreadElement" ? each.argument : each.value) : node.type === "ArrayExpression" ? node.elements.filter((each) => each !== null) : []).flatMap((each) => this.#values.each({
			...found.at,
			node: each.type === "SpreadElement" ? each.argument : each
		}).flatMap(inside));
	}
	/** What a name stands for, worked out once for all its uses. */
	#held(binding, at) {
		if (binding.kind !== "import" && binding.kind !== "const") return void 0;
		if (this.#holds.has(binding)) return this.#holds.get(binding);
		const tables = this.#tablesOf(at);
		let holds;
		if (tables.length > 0) holds = { tables };
		else if (this.#path(at).at(-2) === "query") holds = { query: true };
		else {
			const among = this.#values.each(at).flatMap((found) => this.#among(found));
			holds = among.length > 0 ? { among } : void 0;
		}
		this.#holds.set(binding, holds);
		return holds;
	}
	/** The keys that lead to an expression, through the constants it is taken apart into: `db.query.books` is `query`, `books`. */
	#path({ node: written, ...at }, depth = 0) {
		const node = bare(written);
		if (depth > 16) return [];
		if (node.type === "MemberExpression") return [...this.#path({
			...at,
			node: node.object
		}, depth + 1), keyOf(node.property, node.computed) ?? ""];
		if (node.type !== "Identifier") return [];
		const binding = at.scope.find(node.name);
		if (binding?.kind !== "const" || binding.value === void 0 || binding.path === void 0) return [];
		return [...this.#path({
			module: at.module,
			scope: binding.scope,
			node: binding.value
		}, depth + 1), ...binding.path];
	}
	#visit(at, around) {
		const { node } = at;
		switch (node.type) {
			case "Identifier":
				this.#name(at, node.name, around);
				return;
			case "MemberExpression":
				this.#member(at, node, around);
				return;
			case "CallExpression":
				this.#call(at, node, around);
				return;
		}
	}
	#name(at, name, around) {
		if (names(at.node, around)) return;
		const binding = at.scope.find(name);
		const held = binding === void 0 ? void 0 : this.#held(binding, at);
		if (held === void 0) return;
		if ("tables" in held) this.#mention(at, held.tables, around);
		else if ("query" in held) this.#handed(at, around);
		else this.#whole(at, held.among, around);
	}
	#member(at, node, around) {
		const root = rootOf(node);
		const binding = root === void 0 ? void 0 : at.scope.find(root.name);
		const held = binding === void 0 ? void 0 : this.#held(binding, {
			...at,
			node: root ?? node
		});
		if (held !== void 0 && "among" in held) {
			const tables = this.#tablesOf(at);
			if (tables.length > 0) this.#mention(at, tables, around);
			return;
		}
		if (this.#path({
			...at,
			node: node.object
		}).at(-1) !== "query") return;
		const key = keyOf(node.property, node.computed);
		if (key === void 0) {
			if (this.#queried.size > 0 && FINDERS.has(this.#nextKey(node, around) ?? "")) this.#stop(at, said(node));
			return;
		}
		const tables = this.#queried.get(key);
		if (tables === void 0) return;
		const [only] = tables;
		if (tables.size > 1 || only === void 0) this.#stop(at, said(node));
		else {
			this.#use(at, only, "read");
			this.#handed(at, around);
		}
	}
	/** The key taken of what is written here, where one is. */
	#nextKey(node, around) {
		const { parent, child } = standing(node, around);
		return parent?.type === "MemberExpression" && parent.object === child ? keyOf(parent.property, parent.computed) : void 0;
	}
	/** A relational query that is not run where it stands. */
	#handed(at, around) {
		const { parent, child } = standing(at.node, around);
		if (!(parent?.type === "MemberExpression" && parent.object === child || parent?.type === "VariableDeclarator" && parent.init === child)) this.#stop(at, said(at.node));
	}
	#use({ module, node }, table, does) {
		const line = lineAt(module.text, node.start);
		this.#uses.push({
			from: module.file,
			line,
			at: node.start,
			table,
			does
		});
	}
	#stop({ module, node }, text) {
		this.#stopped.push({
			from: module.file,
			line: lineAt(module.text, node.start),
			text
		});
	}
	#helper(given, at, column) {
		if (given === void 0) return void 0;
		const name = calledName(given.call.callee, at);
		return strongest(this.#program.helpers.filter((helper) => {
			if (helper.name !== name) return false;
			const { table } = helper;
			if ("columnOf" in table) return column && given.keys.length === 0 && table.columnOf === given.argument;
			if (column) return false;
			return "key" in table ? given.keys.length === 1 && given.keys[0] === table.key : given.keys.length === 0 && table.argument === given.argument;
		}));
	}
	#isRelations({ node, ...at }) {
		return node.type === "CallExpression" && this.#isLibrary({
			...at,
			node: node.callee
		}, "relations");
	}
	/** One place a table stands: what is done with it there. */
	#mention(at, tables, around) {
		const { parent, child, depth } = standing(at.node, around);
		if (around.some((each) => this.#isRelations({
			...at,
			node: each
		}))) return;
		const declares = around.find((each) => this.#declared({
			...at,
			node: each
		}) !== void 0);
		if (declares !== void 0) {
			const own = this.#declared({
				...at,
				node: declares
			});
			for (const table of tables) if (table !== own) this.#use(at, table, "key");
			return;
		}
		if (parent?.type === "MemberExpression" && parent.object === child) {
			const does = this.#helper(givenTo(parent, around.slice(0, depth)), at, true);
			if (does !== void 0) for (const table of tables) this.#use(at, table, does);
			return;
		}
		if (stays(parent, child, around[depth - 1])) return;
		const given = givenTo(at.node, around);
		if (given === void 0) {
			if (!isKept(at.node, around)) this.#stop(at, said(at.node));
			return;
		}
		const does = this.#method(given) ?? this.#helper(given, at, false);
		if (does !== void 0) for (const table of tables) this.#use(at, table, does);
		else if (!this.#isHarmless(given, at)) this.#stop(at, said(given.call));
	}
	#method({ call, argument, keys }) {
		const callee = bare(call.callee);
		if (callee.type !== "MemberExpression" || argument !== 1 || keys.length > 0) return void 0;
		const name = keyOf(callee.property, callee.computed) ?? "";
		if (WRITES$1.has(name)) return "write";
		return name === "from" || name === "$count" || JOINS.has(name) ? "read" : void 0;
	}
	#isHarmless({ call }, at) {
		const callee = bare(call.callee);
		return callee.type === "MemberExpression" && NAMES.has(keyOf(callee.property, callee.computed) ?? "") || this.#isLibrary({
			...at,
			node: callee
		});
	}
	/** A file or a literal with tables in it, named as a whole. */
	#whole(at, among, around) {
		const { parent, child, depth } = standing(at.node, around);
		if (parent?.type === "MemberExpression" && parent.object === child) {
			if (keyOf(parent.property, parent.computed) === void 0 && among.length > 0) this.#stop(at, said(parent));
			return;
		}
		if (stays(parent, child, around[depth - 1]) || isKept(at.node, around)) return;
		const given = givenTo(at.node, around);
		if (given === void 0) this.#stop(at, said(at.node));
		else if (!this.#isHarmless(given, at)) this.#stop(at, said(given.call));
	}
	#call(at, node, around) {
		if (this.#isLibrary({
			...at,
			node: node.callee
		}, "mysqlTable")) {
			const name = this.#declared(at);
			if (name === void 0) this.#stop(at, said(node));
			else this.#tables.add(name);
			return;
		}
		if (this.#isAlias({
			...at,
			node: node.callee
		})) {
			this.#mention(at, this.#tablesOf(at), around);
			return;
		}
		if (this.#isRelations(at)) {
			this.#relate(at, node);
			return;
		}
		const callee = bare(node.callee);
		if (callee.type !== "MemberExpression") return;
		const name = keyOf(callee.property, callee.computed) ?? "";
		if (FINDERS.has(name)) this.#finds.push({
			at,
			call: node
		});
		else this.#builder(at, node, name, callee.object, around);
	}
	/** A builder's method given something the text does not say is a table. */
	#builder(at, node, name, receiver, around) {
		const [table] = node.arguments;
		if (table === void 0) return;
		const then = WRITES$1.get(name);
		if (!(JOINS.has(name) || name === "from" && startsSelect(receiver) || (then?.includes(this.#nextKey(node, around) ?? "") ?? false)) || this.#tablesOf({
			...at,
			node: table
		}).length > 0) return;
		const given = {
			...at,
			node: table
		};
		if (this.#texts.table(given)) return;
		if (!this.#values.each(given).every((found) => this.#isQueryValue(found))) this.#stop(at, `${name}(${said(table)})`);
	}
	/** A query under a name, `(…).as("recent")`, which is read where it is built. */
	#isQueryValue(found, depth = 0) {
		if (!("at" in found) || found.at.node.type !== "CallExpression" || depth > 4) return false;
		const callee = bare(found.at.node.callee);
		if (callee.type === "MemberExpression" && keyOf(callee.property, callee.computed) === "as") return true;
		const fn = this.#values.follow({
			...found.at,
			node: callee
		});
		if (!("at" in fn) || !isFunction(fn.at.node)) return false;
		const answers = this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer));
		return answers.length > 0 && answers.every((answer) => this.#isQueryValue(answer, depth + 1));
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
			for (const answer of this.#values.returned(fn.at)) {
				const object = bare(answer.node);
				if (object.type !== "ObjectExpression") continue;
				for (const each of object.properties) {
					if (each.type === "SpreadElement" || each.value.type !== "CallExpression") continue;
					const [other] = each.value.arguments;
					const key = keyOf(each.key, each.computed);
					const [target] = other === void 0 ? [] : this.#tablesOf({
						...answer,
						node: other
					});
					if (key !== void 0 && target !== void 0) known.set(key, target);
				}
			}
		}
	}
	/** The tables one relational query reaches through its `with`. */
	#find(at, call) {
		const callee = bare(call.callee);
		if (callee.type !== "MemberExpression") return;
		const path = this.#path({
			...at,
			node: callee.object
		});
		const [table] = (path.at(-2) === "query" ? this.#queried.get(path.at(-1) ?? "") : void 0) ?? [];
		if (table === void 0) {
			this.#stop(at, said(callee));
			return;
		}
		this.#use(at, table, "read");
		const [options] = call.arguments;
		if (options !== void 0) this.#options(at, table, {
			...at,
			node: options
		});
	}
	#options(from, table, options) {
		this.#objects(from, options, (object, at) => {
			for (const each of object.properties) if (each.type === "SpreadElement") this.#options(from, table, {
				...at,
				node: each.argument
			});
			else if (keyOf(each.key, each.computed) === "with") this.#with(from, table, {
				...at,
				node: each.value
			});
		});
	}
	#with(from, table, relations) {
		this.#objects(from, relations, (object, at) => {
			for (const each of object.properties) {
				if (each.type === "SpreadElement") {
					this.#with(from, table, {
						...at,
						node: each.argument
					});
					continue;
				}
				const key = keyOf(each.key, each.computed);
				const target = key === void 0 ? void 0 : this.#relations.get(table)?.get(key);
				if (target === void 0) this.#stop(from, `with ${key ?? said(each.key)} of ${table}`);
				else {
					this.#use(from, target, "read");
					this.#options(from, target, {
						...at,
						node: each.value
					});
				}
			}
		});
	}
	/** Each object an expression may be; what is neither one nor nothing at all is stopped at. */
	#objects(from, at, each) {
		for (const found of this.#values.each(at)) if ("at" in found && found.at.node.type === "ObjectExpression") each(found.at.node, found.at);
		else if (!isNothing(found) && !namesNoWith(found)) this.#stop(from, said(at.node));
	}
};
/** `true`, `false`, `null`, `undefined`: the values that stand where a query's part is taken or left. */
function isNothing(found) {
	return "at" in found && found.at.node.type === "Literal" || "global" in found && found.global === "undefined";
}
/** Whether the type of a name says that a query's options hold no relation. */
function namesNoWith(found) {
	if (!("binding" in found) || found.binding.type?.type !== "TSTypeLiteral") return false;
	return found.binding.type.members.every((each) => each.type === "TSPropertySignature" && !["with", void 0].includes(keyOf(each.key, each.computed)));
}
/** Whether an identifier only names something, or gives a name, and stands for no value here. */
function names(node, around) {
	const parent = around.at(-1);
	switch (parent?.type) {
		case void 0:
		case "ArrayPattern":
		case "RestElement": return true;
		case "VariableDeclarator": return parent.id === node;
		case "AssignmentPattern": return parent.left === node;
		case "Property": return around.at(-2)?.type === "ObjectPattern" || !isRead(node, parent);
		default: return !isRead(node, parent);
	}
}
function rootOf(node) {
	let at = bare(node);
	while (at.type === "MemberExpression") at = bare(at.object);
	return at.type === "Identifier" ? at : void 0;
}
/** The places a value may stand in and go nowhere: named by a constant, exported, compared, tested, or in SQL, which is read as text. */
function stays(parent, child, around) {
	switch (parent?.type) {
		case "VariableDeclarator": return around?.type === "VariableDeclaration" && around.kind === "const" && parent.init === child;
		case "TemplateLiteral": return around?.type === "TaggedTemplateExpression";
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
/** Whether a value is written into a literal a constant holds, where each use of the constant is met in its turn. */
function isKept(node, around) {
	let { parent, child, depth } = standing(node, around);
	let inside = false;
	while (parent?.type === "ObjectExpression" || parent?.type === "ArrayExpression" || parent?.type === "SpreadElement" || parent?.type === "Property" && parent.value === child) {
		inside = true;
		({parent, child, depth} = standing(parent, around.slice(0, depth)));
	}
	return inside && (parent?.type === "ExportDefaultDeclaration" || stays(parent, child, around[depth - 1]));
}
/** Whether a chain of calls begins with `select`: `Array.from` and its like begin with none. */
function startsSelect(receiver) {
	let at = bare(receiver);
	for (;;) if (at.type === "CallExpression") {
		const callee = bare(at.callee);
		if (callee.type !== "MemberExpression") return false;
		if ((keyOf(callee.property, callee.computed) ?? "").startsWith("select")) return true;
		at = bare(callee.object);
	} else if (at.type === "MemberExpression") at = bare(at.object);
	else return false;
}
// architecture-schema.ts
const BLOCK = /^[ \t]*(?:model|view)[ \t]+(\w+)[ \t]*\{[ \t]*$([\s\S]*?)^[ \t]*\}/gm;
const FIELD = /^[ \t]*(\w+)[ \t]+(\w+)(?:\[\]|\?)?(?:[ \t]+(\S.*))?$/gm;
const COMMENT = /^([^"\n]*(?:"(?:[^"\\\n]|\\.)*"[^"\n]*)*?)\/\/.*$/gm;
/** The models of a schema, by name. */
function readSchema(text) {
	const blocks = [...text.replaceAll("\r\n", "\n").replaceAll(COMMENT, "$1").matchAll(BLOCK)].map(([, name = "", body = ""]) => ({
		name,
		body
	}));
	const known = new Set(blocks.map(({ name }) => name));
	return new Map(blocks.map(({ name, body }) => {
		const relations = /* @__PURE__ */ new Map();
		for (const [, field = "", model = "", attributes = ""] of body.matchAll(FIELD)) {
			if (!known.has(model)) continue;
			relations.set(field, {
				model,
				holdsKey: /@relation\([^)]*\bfields\s*:/.test(attributes)
			});
		}
		return [name, {
			name,
			table: /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(body)?.[1] ?? name,
			relations
		}];
	}));
}
// architecture-types.ts
/** Types that hold what their first argument holds, or part of it. */
const HOLDS_FIRST = new Set("Partial Required Readonly NonNullable Pick Omit Exclude Extract Array ReadonlyArray".split(" "));
const PLAIN$1 = /* @__PURE__ */ new Set([
	"Date",
	"Buffer",
	"Uint8Array"
]);
const DEEPEST = 12;
var Types = class {
	#values;
	#graph;
	constructor(values, graph) {
		this.#values = values;
		this.#graph = graph;
	}
	/** The type an expression was annotated with, or a member of one. */
	of({ node: written, ...at }) {
		const node = bare(written);
		if (node.type === "MemberExpression") {
			const owner = this.of({
				...at,
				node: node.object
			});
			const key = keyOf(node.property, node.computed);
			return owner === void 0 || key === void 0 ? void 0 : this.#member(owner, key);
		}
		const binding = node.type === "Identifier" ? at.scope.find(node.name) : void 0;
		if (binding?.type === void 0) return void 0;
		return {
			type: binding.type,
			module: at.module
		};
	}
	/** Every key a value of a type may have; none given back where the type does not say. */
	keys({ type, module }, depth = 0) {
		const inner = (each) => this.keys({
			type: each,
			module
		}, depth + 1);
		if (depth > DEEPEST) return void 0;
		if (/^TS\w+Keyword$/.test(type.type)) return [
			"TSAnyKeyword",
			"TSUnknownKeyword",
			"TSObjectKeyword"
		].includes(type.type) ? void 0 : /* @__PURE__ */ new Set();
		switch (type.type) {
			case "TSLiteralType":
			case "TSTemplateLiteralType": return /* @__PURE__ */ new Set();
			case "TSArrayType": return inner(type.elementType);
			case "TSParenthesizedType":
			case "TSTypeOperator": return inner(type.typeAnnotation);
			case "TSUnionType":
			case "TSIntersectionType": return together(type.types.map(inner));
			case "TSTypeLiteral": return keysOf(type.members);
			case "TSInterfaceDeclaration": return together([keysOf(type.body.body), ...type.extends.map((each) => this.#named(each.expression, void 0, module, depth))]);
			case "TSTypeReference": return this.#named(type.typeName, type.typeArguments?.params[0], module, depth);
			default: return;
		}
	}
	#named(name, first, module, depth) {
		if (name.type !== "Identifier") return void 0;
		const declared = this.declared(module, name.name);
		if (declared !== void 0) return this.keys(declared, depth + 1);
		if (HOLDS_FIRST.has(name.name)) return first === void 0 ? void 0 : this.keys({
			type: first,
			module
		}, depth + 1);
		const isRow = module.top.names.get(name.name)?.from?.specifier === "@prisma/client";
		return PLAIN$1.has(name.name) || isRow ? /* @__PURE__ */ new Set() : void 0;
	}
	#member({ type, module }, key, depth = 0) {
		const inner = (each) => this.#member({
			type: each,
			module
		}, key, depth + 1);
		if (depth > DEEPEST) return void 0;
		switch (type.type) {
			case "TSParenthesizedType":
			case "TSTypeOperator": return inner(type.typeAnnotation);
			case "TSUnionType":
			case "TSIntersectionType": {
				const found = type.types.map(inner).filter((each) => each !== void 0);
				return found.length === 1 ? found[0] : void 0;
			}
			case "TSTypeLiteral": return typed(type.members, key, module);
			case "TSInterfaceDeclaration": return typed(type.body.body, key, module);
			case "TSTypeReference": {
				if (type.typeName.type !== "Identifier") return void 0;
				const declared = this.declared(module, type.typeName.name);
				if (declared !== void 0) return this.#member(declared, key, depth + 1);
				const first = type.typeArguments?.params[0];
				return first !== void 0 && HOLDS_FIRST.has(type.typeName.name) ? inner(first) : void 0;
			}
			default: return;
		}
	}
	/** What a name of a type stands for: an alias's type, or an interface, in this file or the one it is imported from. */
	declared(module, name) {
		const from = module.top.names.get(name)?.from;
		if (from !== void 0) {
			const file = this.#values.fileOf(module.file, from.specifier);
			const at = file === void 0 ? void 0 : this.#graph.declaring(file, from.name);
			const there = at === void 0 ? void 0 : this.#values.module(at.file);
			return there === void 0 || at === void 0 || there === module ? void 0 : this.declared(there, at.name);
		}
		for (const statement of module.program.body) {
			const each = statement.type === "ExportNamedDeclaration" && statement.declaration !== null ? statement.declaration : statement;
			if (each.type === "TSTypeAliasDeclaration" && each.id.name === name) return {
				type: each.typeAnnotation,
				module
			};
			if (each.type === "TSInterfaceDeclaration" && each.id.name === name) return {
				type: each,
				module
			};
		}
	}
};
function together(sets) {
	const known = sets.filter((each) => each !== void 0);
	return known.length === sets.length ? new Set(known.flatMap((each) => [...each])) : void 0;
}
function keysOf(members) {
	const keys = members.map((each) => each.type === "TSPropertySignature" || each.type === "TSMethodSignature" ? keyOf(each.key, each.computed) : void 0);
	const known = keys.filter((each) => each !== void 0);
	return known.length === keys.length ? new Set(known) : void 0;
}
function typed(members, key, module) {
	for (const each of members) {
		if (each.type !== "TSPropertySignature" || keyOf(each.key, each.computed) !== key) continue;
		const type = each.typeAnnotation?.typeAnnotation;
		return type === void 0 ? void 0 : {
			type,
			module
		};
	}
}
// architecture-prisma.ts
const READS = new Set("findUnique findUniqueOrThrow findFirst findFirstOrThrow findMany count aggregate groupBy".split(" "));
const WRITES = new Set("create createMany createManyAndReturn update updateMany updateManyAndReturn upsert delete deleteMany".split(" "));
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
const TOUCHES = new RegExp(`[."'\`](?:${[...READS, ...WRITES].join("|")})\\b|\\b(?:prisma|tx|db|client)\\b|\\w+Client\\b`, "i");
/** What Prisma compares or sets a column with. */
const COMPARES = new Set("equals not in notIn lt lte gt gte contains startsWith endsWith search mode increment decrement multiply divide".split(" "));
const PLAIN = /* @__PURE__ */ new Set([
	"TemplateLiteral",
	"BinaryExpression",
	"UnaryExpression",
	"NewExpression"
]);
const CLIENT_NAME = /^(?:prisma|tx|db|client)$/i;
const CLIENT_TYPE = /(?:Prisma|Transaction|Tx|Db)\w*Client\b|PrismaClient/;
/** The keys a query holds more of the query under. */
const HOLDS = /* @__PURE__ */ new Set([
	...QUERY,
	"data",
	"create",
	"update"
]);
/** The keys a relation's data holds a change of the related rows under. */
const CHANGES = new Set("create createMany connectOrCreate update updateMany upsert delete deleteMany set connect disconnect".split(" "));
function readPrisma(program) {
	return new Prisma(program).read();
}
var Prisma = class {
	#values;
	#types;
	#program;
	#models;
	#delegates;
	#uses = [];
	#stopped = [];
	#changes = /* @__PURE__ */ new Map();
	#calls = [];
	#typed = [];
	/** Each object whose own declaration says what it is, and which is read there and nowhere else. */
	#declared = /* @__PURE__ */ new Set();
	constructor(program) {
		this.#program = program;
		this.#values = program.values;
		this.#types = new Types(program.values, program.graph);
		this.#models = readSchema(program.schema);
		this.#delegates = new Map([...this.#models].map(([name, model]) => [name.charAt(0).toLowerCase() + name.slice(1), model]));
	}
	read() {
		const { files, text, sql } = this.#program;
		const texts = new SqlText(this.#values, {
			tablesOf: () => [],
			named: new Map([...this.#models.values()].map(({ name, table }) => [table.toLowerCase(), name])),
			functions: new Set(sql)
		});
		for (const file of files) {
			if (!TOUCHES.test(text(file)) && !mayHoldSql(text(file), sql)) continue;
			const module = this.#values.module(file);
			if (module === void 0) continue;
			walk(this.#values.parser, module.program, module.top, (node, scope, around) => {
				const at = {
					module,
					scope,
					node
				};
				this.#visit(at, around);
				texts.visit(at, around.at(-1));
			});
		}
		for (const { at, typed } of this.#typed) this.#object(at, typed, at);
		for (const each of this.#calls) this.#operation(each.at, each.call, each.model, each.method);
		const written = texts.finish();
		return {
			tables: new Set(this.#models.keys()),
			uses: [...this.#uses, ...written.uses],
			unread: [...this.#stopped, ...written.unread],
			handsOut: (file) => new Set(this.#program.graph.exported(file).map((name) => this.#pieceOf(file, name)).filter((piece) => piece !== void 0).map(({ model }) => model.name))
		};
	}
	#visit(at, around) {
		const { node } = at;
		switch (node.type) {
			case "CallExpression":
				this.#call(at, node);
				return;
			case "MemberExpression":
				this.#member(at, node, around);
				return;
			case "Identifier":
				this.#name(at, node.name, around);
				return;
			case "VariableDeclarator":
				if (node.init !== null && "typeAnnotation" in node.id) this.#declare({
					...at,
					node: node.init
				}, node.id.typeAnnotation?.typeAnnotation);
				return;
			case "TSSatisfiesExpression":
			case "TSAsExpression":
				this.#declare({
					...at,
					node: node.expression
				}, node.typeAnnotation);
				return;
			case "ArrowFunctionExpression":
			case "FunctionExpression":
			case "FunctionDeclaration":
				if (node.returnType !== null && node.returnType !== void 0) for (const answer of this.#values.returned(at)) this.#declare(answer, node.returnType.typeAnnotation);
				return;
			case "AssignmentExpression":
				this.#assign(at, node.left, node.right);
				return;
		}
	}
	/** The Prisma type a type names, through arrays, unions and the likes of `Partial`. */
	#typeOf(type, module, depth = 0) {
		if (type === null || type === void 0 || depth > 16) return void 0;
		if (type.type === "TSTypeReference" && type.typeName.type === "TSQualifiedName" && type.typeName.left.type === "Identifier" && type.typeName.left.name === "Prisma") return this.#typeNamed(type.typeName.right.name);
		if (type.type === "TSFunctionType" || type.type === "TSTypeLiteral") return void 0;
		if (type.type === "TSTypeReference" && type.typeName.type === "Identifier") {
			const alias = this.#types.declared(module, type.typeName.name);
			const found = alias === void 0 ? void 0 : this.#typeOf(alias.type, alias.module, depth + 1);
			if (found !== void 0) return found;
		}
		for (const child of this.#values.parser.childrenOf(type)) {
			const found = this.#typeOf(child, module, depth + 1);
			if (found !== void 0) return found;
		}
	}
	#typeNamed(name) {
		for (let end = name.length - 1; end > 0; end -= 1) {
			const model = this.#models.get(name.slice(0, end));
			const kind = model === void 0 ? void 0 : kindOf(name.slice(end));
			if (model !== void 0 && kind !== void 0) return {
				model,
				kind
			};
		}
	}
	#declare(at, type) {
		const typed = this.#typeOf(type, at.module);
		if (typed === void 0) return;
		this.#declared.add(bare(at.node));
		this.#typed.push({
			at,
			typed
		});
	}
	/** A piece another file may be handed: a constant or a function whose type names a part of a query. */
	#pieceOf(file, name) {
		const declared = this.#program.graph.declaring(file, name);
		const module = declared === void 0 ? void 0 : this.#values.module(declared.file);
		const binding = declared === void 0 ? void 0 : module?.top.names.get(declared.name);
		if (module === void 0 || binding === void 0) return void 0;
		const value = binding.value ?? binding.node;
		const typed = this.#typeOf(binding.type, module) ?? (value === void 0 ? void 0 : this.#pieceIn({
			module,
			scope: binding.scope,
			node: value
		}));
		return typed === void 0 || typed.kind === "data" || typed.kind === "args" ? void 0 : typed;
	}
	#pieceIn(at) {
		const { node } = at;
		if (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") return this.#typeOf(node.typeAnnotation, at.module) ?? this.#pieceIn({
			...at,
			node: node.expression
		});
		if (!isFunction(node)) return void 0;
		const answers = this.#values.returned(at).map((answer) => this.#pieceIn(answer));
		const [first] = answers;
		return this.#typeOf(node.returnType?.typeAnnotation, at.module) ?? (answers.every((each) => each?.model === first?.model && each?.kind === first?.kind) ? first : void 0);
	}
	/** The models an expression is the delegate of, one for each side of a condition. */
	#modelsOf(at) {
		return this.#values.each(at).flatMap((found) => {
			const key = "at" in found && found.at.node.type === "MemberExpression" ? keyOf(found.at.node.property, found.at.node.computed) : "binding" in found ? found.binding.path?.at(-1) : void 0;
			const model = key === void 0 ? void 0 : this.#delegates.get(key);
			return model === void 0 ? [] : [model];
		});
	}
	/** Whether an expression is Prisma's client by its name or its type, for what a delegate's own name does not say. */
	#isClient(at) {
		const node = bare(at.node);
		if (node.type === "MemberExpression") return CLIENT_NAME.test(keyOf(node.property, node.computed) ?? "");
		if (node.type !== "Identifier") return false;
		const type = at.scope.find(node.name)?.type;
		return CLIENT_NAME.test(node.name) || type !== void 0 && CLIENT_TYPE.test(at.module.text.slice(type.start, type.end));
	}
	#call(at, node) {
		const callee = bare(node.callee);
		if (callee.type !== "MemberExpression") {
			this.#parameters(at, node);
			return;
		}
		const method = keyOf(callee.property, callee.computed);
		if (method === "push") this.#pushed(at, callee.object, node);
		if (method === void 0 || !READS.has(method) && !WRITES.has(method)) {
			this.#parameters(at, node);
			return;
		}
		const receiver = {
			...at,
			node: callee.object
		};
		const models = this.#modelsOf(receiver);
		for (const model of models) this.#calls.push({
			at,
			call: node,
			model,
			method
		});
		if (models.length > 0) return;
		const object = bare(callee.object);
		if (object.type === "MemberExpression" && keyOf(object.property, object.computed) === void 0 && this.#isClient({
			...at,
			node: object.object
		}) || TELLING.test(method)) this.#stop(at, said(callee));
	}
	/** Objects given to a function of the program whose parameter says what they are. */
	#parameters(at, node) {
		if (!node.arguments.some((each) => bare(each).type === "ObjectExpression")) return;
		const found = this.#values.follow({
			...at,
			node: node.callee
		});
		if (!("at" in found) || !isFunction(found.at.node)) return;
		const { params } = found.at.node;
		for (const [index, argument] of node.arguments.entries()) {
			const param = params[index];
			const named = param?.type === "AssignmentPattern" ? param.left : param;
			if (named === void 0 || !("typeAnnotation" in named)) continue;
			const type = named.typeAnnotation;
			if (type?.type === "TSTypeAnnotation") this.#declare({
				...at,
				node: argument
			}, type.typeAnnotation);
		}
	}
	#helper(at, around) {
		const given = givenTo(at.node, around);
		if (given === void 0) return void 0;
		const name = calledName(given.call.callee, at);
		return strongest(this.#program.helpers.filter(({ name: helper, table }) => helper === name && ("key" in table ? given.keys.length === 1 && given.keys[0] === table.key : "argument" in table && given.keys.length === 0 && given.argument === table.argument)));
	}
	/** A delegate, or a member of the client the text does not name, wherever it is not simply used. */
	#member(at, node, around) {
		const key = keyOf(node.property, node.computed);
		const model = key === void 0 ? void 0 : this.#delegates.get(key);
		if (model === void 0 && key !== void 0) return;
		if (!this.#isClient({
			...at,
			node: node.object
		})) return;
		this.#delegate(at, model, around);
	}
	#name(at, name, around) {
		if (names(at.node, around)) return;
		const binding = at.scope.find(name);
		if (binding?.kind !== "const" || binding.value === void 0) return;
		const value = bare(binding.value);
		const delegate = value.type === "MemberExpression" ? value.object : value;
		if (binding.path?.length === 0 && value.type !== "MemberExpression") return;
		if (!this.#isClient({
			module: at.module,
			scope: binding.scope,
			node: delegate
		})) return;
		const [model] = this.#modelsOf(at);
		if (model !== void 0) this.#delegate(at, model, around);
	}
	#delegate(at, model, around) {
		const { parent, child, depth } = standing(at.node, around);
		if (parent?.type === "MemberExpression" && parent.object === child) {
			if (!isPlainCall(parent, around.slice(0, depth))) this.#stop(at, said(parent));
			return;
		}
		if (parent?.type === "VariableDeclarator" && parent.init === child && model !== void 0) return;
		if (parent?.type === "UnaryExpression" || parent?.type === "ExpressionStatement") return;
		const does = this.#helper(at, around);
		if (does !== void 0 && model !== void 0) this.#use(at, model, does);
		else this.#stop(at, said(at.node));
	}
	#assign(at, left, right) {
		const target = bare(left);
		const value = {
			...at,
			node: right
		};
		if (target.type === "Identifier") this.#changed(at, target.name, void 0, value);
		else if (target.type === "MemberExpression") {
			const owner = bare(target.object);
			const key = keyOf(target.property, target.computed);
			if (owner.type === "Identifier" && key !== void 0) this.#changed(at, owner.name, key, value);
		}
	}
	#pushed(at, list, call) {
		const owner = bare(list);
		if (owner.type !== "Identifier") return;
		for (const each of call.arguments) this.#changed(at, owner.name, void 0, {
			...at,
			node: each
		});
	}
	#changed(at, name, key, value) {
		const binding = at.scope.find(name);
		if (binding === void 0 || binding.kind !== "const" && binding.kind !== "variable") return;
		const known = this.#changes.get(binding);
		if (known === void 0) this.#changes.set(binding, [{
			key,
			value
		}]);
		else known.push({
			key,
			value
		});
	}
	#use({ module, node }, model, does, parts) {
		const line = lineAt(module.text, node.start);
		this.#uses.push({
			from: module.file,
			line,
			at: node.start,
			table: model.name,
			does,
			...parts === void 0 ? {} : { parts }
		});
	}
	#stop({ module, node }, text) {
		this.#stopped.push({
			from: module.file,
			line: lineAt(module.text, node.start),
			text
		});
	}
	#operation(at, call, model, method) {
		const [args] = call.arguments;
		const given = args === void 0 ? void 0 : {
			...at,
			node: args
		};
		if (WRITES.has(method)) {
			this.#use(at, model, "write");
			if (given !== void 0) this.#args(at, model, given);
			return;
		}
		this.#use(at, model, "read", given === void 0 ? [] : this.#args(at, model, given));
	}
	/** Reads one operation's arguments, or a nested read's, and answers with the parts of its own query. */
	#args(from, model, args) {
		const parts = [];
		this.#fields(from, args, "args", (key) => HOLDS.has(key), (key, value) => {
			if (key === "data" || key === "create" || key === "update") this.#data(from, model, value);
			const query = QUERY.find((each) => each === key);
			if (query !== void 0) parts.push(...this.#part(from, model, query, value));
		});
		return parts;
	}
	/** One part of a query: a piece the owner's file hands out, or what is written here, which is read. */
	#part(from, model, key, value) {
		return sidesOf(value.node).flatMap((node) => {
			const side = {
				...value,
				node
			};
			const piece = this.#piece(side);
			if (piece?.typed.model === model && piece.typed.kind === key) return [{ piece: piece.file }];
			if (this.#values.each(side).every(isNothing)) return [];
			if (piece === void 0) this.#query(from, model, key, side);
			return [{ byHand: key }];
		});
	}
	#piece({ node: written, ...at }) {
		const node = bare(written);
		const name = node.type === "CallExpression" ? bare(node.callee) : node;
		if (name.type !== "Identifier") return void 0;
		const from = at.scope.find(name.name)?.from;
		const file = from === void 0 ? void 0 : this.#values.fileOf(at.module.file, from.specifier);
		if (from === void 0 || file === void 0) return void 0;
		const typed = this.#pieceOf(file, from.name);
		return typed === void 0 ? void 0 : {
			file,
			typed
		};
	}
	#object(from, { model, kind }, at) {
		if (kind === "args") this.#args(from, model, at);
		else if (kind === "data") this.#data(from, model, at);
		else this.#query(from, model, kind, at);
	}
	/** The related models one select, include, where or orderBy reaches. */
	#query(from, model, kind, at) {
		const matters = (key) => model.relations.has(key) || TOGETHER.has(key) || key === "_count";
		this.#fields(from, at, kind, matters, (key, value) => {
			const relation = model.relations.get(key);
			const target = relation === void 0 ? void 0 : this.#models.get(relation.model);
			if (target !== void 0) {
				if (!this.#values.each(value).some(isTaken)) return;
				this.#use(value.module === from.module ? value : from, target, "read", this.#related(from, target, kind, value));
			} else if (TOGETHER.has(key)) this.#query(from, model, kind, value);
			else if (key === "_count") this.#fields(from, value, kind, (inner) => inner === "select", (inner, counted) => {
				if (inner === "select") this.#query(from, model, "select", counted);
			});
		});
	}
	#related(from, target, kind, value) {
		if (kind === "select" || kind === "include") return this.#args(from, target, value);
		if (kind === "orderBy") return this.#part(from, target, kind, value);
		const parts = [];
		const filters = [];
		if (bare(value.node).type === "ObjectExpression") this.#fields(from, value, kind, (key) => FILTERS.has(key), (key, inner) => {
			if (!FILTERS.has(key)) return;
			filters.push(key);
			parts.push(...this.#part(from, target, kind, inner));
		});
		return filters.length > 0 ? parts : this.#part(from, target, kind, value);
	}
	/** The related models the data of a write changes. */
	#data(from, model, at) {
		this.#fields(from, at, "data", (key) => model.relations.has(key), (key, value) => {
			const relation = model.relations.get(key);
			const target = relation === void 0 ? void 0 : this.#models.get(relation.model);
			if (relation === void 0 || target === void 0) return;
			this.#fields(from, value, "data", (does) => CHANGES.has(does), (does, inner) => {
				if ((does === "connect" || does === "disconnect") && relation.holdsKey) return;
				this.#use(inner.module === from.module ? inner : from, target, "write");
				if (does === "create" || does === "update") this.#data(from, target, inner);
				if (does !== "connect" && does !== "disconnect" && does !== "set") this.#args(from, target, inner);
			});
		});
	}
	/** Every field an expression gives an object, spreads and later changes with it; what it cannot follow is stopped at. */
	#fields(from, at, kind, matters, field, whole = at, depth = 0) {
		const next = (each) => {
			this.#fields(from, each, kind, matters, field, whole, depth + 1);
		};
		const lost = (text = said(whole.node)) => {
			this.#stop(from, `${kind}: ${text}`);
		};
		if (depth > 12) {
			lost();
			return;
		}
		const node = bare(at.node);
		const binding = node.type === "Identifier" ? at.scope.find(node.name) : void 0;
		for (const { key, value } of (binding === void 0 ? void 0 : this.#changes.get(binding)) ?? []) if (key === void 0) next(value);
		else field(key, value);
		const known = this.#types.of(at);
		const keys = known === void 0 ? void 0 : this.#types.keys(known);
		for (const found of this.#values.each(at)) this.#fieldsOf(at, found, field, next, (text) => {
			if (keys === void 0 || [...keys].some(matters)) lost(text);
		});
	}
	#fieldsOf(at, found, field, next, lost) {
		if (holdsNoField(found) || "package" in found) return;
		if ("binding" in found) {
			this.#bindingOf(found, next, lost);
			return;
		}
		if (!("at" in found)) {
			lost();
			return;
		}
		const { node } = found.at;
		if (this.#declared.has(node) && node !== bare(at.node)) return;
		if (node.type === "ObjectExpression") this.#properties(found.at, node.properties, field, next, lost);
		else if (node.type === "ArrayExpression") for (const each of node.elements) {
			if (each === null) continue;
			next({
				...found.at,
				node: each.type === "SpreadElement" ? each.argument : each
			});
		}
		else if (node.type === "CallExpression") {
			const answers = this.#answers(found.at, node);
			if (answers === void 0) lost();
			else for (const each of answers) next(each);
		} else lost();
	}
	/** A name whose value the text does not say: read by its type, or by what a `let` was first given. */
	#bindingOf({ binding, module }, next, lost) {
		if (this.#typeOf(binding.type, module) !== void 0) return;
		const isWhole = binding.kind === "variable" && binding.path?.length === 0;
		if (isWhole && binding.value !== void 0) next({
			module,
			scope: binding.scope,
			node: binding.value
		});
		else if (!isWhole || !this.#changes.has(binding)) lost();
	}
	#properties(at, properties, field, next, lost) {
		for (const each of properties) {
			if (each.type === "SpreadElement") {
				next({
					...at,
					node: each.argument
				});
				continue;
			}
			const key = keyOf(each.key, each.computed);
			const value = {
				...at,
				node: each.value
			};
			if (key !== void 0) field(key, value);
			else if (!this.#isOfColumn(value)) lost(`[${said(each.key)}]: ${said(each.value)}`);
		}
	}
	/** Whether a value can only be a column's, whichever name it is given: a comparison, or a value that is no object. */
	#isOfColumn(value) {
		const type = this.#types.of(value);
		if (type !== void 0 && this.#types.keys(type)?.size === 0) return true;
		return this.#values.each(value).every((found) => {
			if (!("at" in found)) return false;
			const { node } = found.at;
			if (node.type === "ObjectExpression") return node.properties.length > 0 && node.properties.every((each) => each.type !== "SpreadElement" && COMPARES.has(keyOf(each.key, each.computed) ?? ""));
			return holdsNoField(found) && !(node.type === "Literal" && node.value === true);
		});
	}
	/** What a call answers with, as far as the program's own text says; none where it does not. */
	#answers(at, node) {
		const callee = bare(node.callee);
		const method = callee.type === "MemberExpression" ? keyOf(callee.property, callee.computed) : void 0;
		const [first] = node.arguments;
		const made = method === "map" || method === "flatMap" ? first : node.callee;
		if (made === void 0) return void 0;
		const fn = this.#values.follow({
			...at,
			node: made
		});
		if (!("at" in fn) || !isFunction(fn.at.node)) return void 0;
		if (this.#typeOf(fn.at.node.returnType?.typeAnnotation, fn.at.module) !== void 0) return [];
		return this.#values.returned(fn.at);
	}
};
/** Whether a member of a delegate is a method called where it stands, or no operation at all. A method worked out as the program runs is neither. */
function isPlainCall(member, around) {
	const method = keyOf(member.property, member.computed);
	if (method === void 0) return false;
	const { parent, child } = standing(member, around);
	return parent?.type === "CallExpression" && parent.callee === child || !READS.has(method) && !WRITES.has(method);
}
function kindOf(suffix) {
	if (suffix === "Select") return "select";
	if (suffix === "Include") return "include";
	if (suffix.startsWith("OrderBy")) return "orderBy";
	if (suffix.endsWith("Args")) return "args";
	if (/Where\w*Input$|RelationFilter$/.test(suffix)) return "where";
	return /^(?:Unchecked)?(?:Create|Update|Upsert)\w*Input$/.test(suffix) ? "data" : void 0;
}
/** Whether a value is no object: a text, a number, a comparison, a date. */
function holdsNoField(found) {
	return isNothing(found) || "at" in found && PLAIN.has(found.at.node.type);
}
/** Whether a relation's value takes the relation: `false` and `undefined` leave it. */
function isTaken(found) {
	return !isNothing(found) || "at" in found && found.at.node.type === "Literal" && found.at.node.value === true;
}
/** Both sides of a condition as they are written, before any name is followed. */
function sidesOf(written) {
	const node = bare(written);
	if (node.type === "ConditionalExpression") return [...sidesOf(node.consequent), ...sidesOf(node.alternate)];
	return node.type === "LogicalExpression" ? [...sidesOf(node.left), ...sidesOf(node.right)] : [node];
}
// architecture-values.ts
var Values = class {
	parser;
	#open = /* @__PURE__ */ new Map();
	#resolve;
	#read;
	constructor(parser, resolve, read) {
		this.parser = parser;
		this.#resolve = resolve;
		this.#read = read;
	}
	module(file) {
		if (this.#open.has(file)) return this.#open.get(file);
		const text = this.#read(file);
		const program = text === void 0 ? void 0 : this.parser.parse(file, text);
		let opened;
		if (text !== void 0 && program !== void 0) {
			const top = topScope(program);
			opened = {
				file,
				text,
				program,
				top,
				exports: exportsOf(program, top)
			};
		}
		this.#open.set(file, opened);
		return opened;
	}
	/** The file a specifier lands on, where it is one of the repository's. */
	fileOf(from, specifier) {
		const to = this.#resolve(from, specifier);
		return "file" in to ? to.file : void 0;
	}
	/** What `node` comes to. */
	follow(at, through = []) {
		const node = bare(at.node);
		const here = {
			...at,
			node
		};
		if (through.includes(node)) return { at: here };
		const next = [...through, node];
		switch (node.type) {
			case "Identifier": {
				const binding = at.scope.find(node.name);
				return binding === void 0 ? { global: node.name } : this.#bound(binding, at.module, next);
			}
			case "MemberExpression": {
				const key = keyOf(node.property, node.computed);
				return (key === void 0 ? void 0 : this.#member(this.follow({
					...at,
					node: node.object
				}, next), key, next)) ?? { at: here };
			}
			case "ImportExpression": {
				const specifier = keyOf(node.source, true);
				return specifier === void 0 ? { at: here } : this.#imported(at.module.file, specifier, "*", next);
			}
			default: return { at: here };
		}
	}
	#bound(binding, module, through) {
		const { kind, from, value, path, node } = binding;
		if (from !== void 0) return this.#imported(module.file, from.specifier, from.name, through);
		if (kind === "function" && node !== void 0) return { at: {
			module,
			scope: binding.scope,
			node
		} };
		if (kind !== "const" || value === void 0 || path === void 0) return {
			binding,
			module
		};
		let found = this.follow({
			module,
			scope: binding.scope,
			node: value
		}, through);
		for (const key of path) {
			const member = this.#member(found, key, through);
			if (member === void 0) return {
				binding,
				module
			};
			found = member;
		}
		return found;
	}
	#member(owner, key, through) {
		if ("whole" in owner) return this.exported(owner.whole, key, through);
		if ("package" in owner) {
			const plain = owner.name === "*" || owner.name === "default";
			return {
				package: owner.package,
				name: plain ? key : `${owner.name}.${key}`
			};
		}
		if (!("at" in owner)) return void 0;
		const held = this.field(owner.at, key);
		return held === void 0 ? void 0 : this.follow(held, through);
	}
	#imported(from, specifier, name, through) {
		const to = this.#resolve(from, specifier);
		if ("package" in to) return {
			package: to.package,
			name
		};
		if (!("file" in to)) return { global: specifier };
		return name === "*" ? { whole: to.file } : this.exported(to.file, name, through) ?? { global: `${specifier} ${name}` };
	}
	/** What a file exports by a name, followed to where it is declared. */
	exported(file, name, through = []) {
		const module = this.module(file);
		if (module === void 0 || through.length > 64) return void 0;
		const known = module.exports.names.get(name);
		if (known !== void 0 && "from" in known) return this.#imported(file, known.from, known.name, [...through, module.program]);
		if (known !== void 0) {
			if (known.node !== void 0) return this.follow({
				module,
				scope: module.top,
				node: known.node
			}, through);
			const binding = module.top.names.get(known.local);
			return binding === void 0 ? void 0 : this.#bound(binding, module, through);
		}
		for (const star of name === "default" ? [] : module.exports.stars) {
			const to = this.fileOf(file, star);
			const found = to === void 0 || through.includes(module.program) ? void 0 : this.exported(to, name, [...through, module.program]);
			if (found !== void 0) return found;
		}
	}
	/** The value an object literal gives a key: its last property of that name, or the last spread that holds one. */
	field(object, key) {
		const node = bare(object.node);
		if (node.type === "CallExpression") {
			const fn = this.follow({
				...object,
				node: node.callee
			});
			const [answer, ...more] = "at" in fn ? this.returned(fn.at) : [];
			const made = answer === void 0 || more.length > 0 ? void 0 : this.follow(answer);
			return made !== void 0 && "at" in made && made.at.node.type === "ObjectExpression" ? this.field(made.at, key) : void 0;
		}
		if (node.type !== "ObjectExpression") return void 0;
		for (const property of node.properties.toReversed()) if (property.type === "SpreadElement") {
			const spread = this.follow({
				...object,
				node: property.argument
			});
			const held = "at" in spread ? this.field(spread.at, key) : void 0;
			if (held !== void 0) return held;
		} else if (keyOf(property.key, property.computed) === key) return {
			...object,
			node: property.value
		};
	}
	/** Each value an expression may come to: both sides of a condition, the value and its fallback. */
	each(at) {
		const found = this.follow(at);
		if (!("at" in found)) return [found];
		const { node } = found.at;
		if (node.type === "ConditionalExpression") return [node.consequent, node.alternate].flatMap((side) => this.each({
			...found.at,
			node: side
		}));
		if (node.type === "LogicalExpression") return (node.operator === "&&" ? [node.right] : [node.left, node.right]).flatMap((side) => this.each({
			...found.at,
			node: side
		}));
		return [found];
	}
	/** Each value a function answers with. */
	returned(fn) {
		const node = bare(fn.node);
		if (!isFunction(node)) return [];
		const inner = scopeWithin(node, fn.scope);
		if (node.body.type !== "BlockStatement") return [{
			module: fn.module,
			scope: inner,
			node: node.body
		}];
		const answers = [];
		const search = (each, scope) => {
			if (each.type === "ReturnStatement") {
				if (each.argument !== null) answers.push({
					module: fn.module,
					scope,
					node: each.argument
				});
				return;
			}
			if (each.type.includes("Function") || each.type.startsWith("Class")) return;
			const within = scopeWithin(each, scope);
			for (const child of this.parser.childrenOf(each)) search(child, within);
		};
		for (const statement of node.body.body) search(statement, inner);
		return answers;
	}
};
// architecture-inspect.ts
/** One pass over a repository's files: each placed, read and judged. Whoever calls it says what the files are and what they hold. */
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
	const text = (file) => texts.get(file) ?? "";
	const modules = /* @__PURE__ */ new Map();
	const unparsed = [];
	for (const file of judged) {
		const program = parser.parse(file, text(file));
		if (program === void 0) unparsed.push(file);
		else modules.set(file, factsOf(parser, program, text(file)));
	}
	const read = (path) => all.has(path) ? repository.read(path) : void 0;
	const resolve = resolver(parser, slashed(map.tsconfig ?? "tsconfig.json"), all, read);
	const graph = graphOf(modules, resolve);
	const values = new Values(parser, resolve, (file) => texts.get(file));
	const tables = readTables(map, files, repository, {
		values,
		graph,
		files: [...modules.keys()],
		text,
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
			const module = values.module(file);
			if (module === void 0) return [];
			return [[file, declarationsOf(parser, module, values.fileOf.bind(values))]];
		})),
		unparsed
	});
	return {
		...judgement,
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
// architecture-examine.ts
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
export { plural as a, grouped as c, notice as i, Unable as l, examined as n, report as o, isObject as r, asText as s, EXCEPTIONS as t };
