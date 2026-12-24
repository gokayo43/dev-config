/** What one file says of its imports, its exports and the clock, and where a reader of its tables begins: all of it from one walk over its syntax. */
import type { Expression, Node, Program } from "oxc-parser";

import { DIALECTS } from "./dialects.ts";
import { HANDS_TO } from "./libraries.ts";
import { readsAsSql } from "./sql.ts";
import {
  bare,
  type Binding,
  type Call,
  calledName,
  exportName,
  isRead,
  isType,
  keyOf,
  lineAt,
  type Parser,
  said,
  type Scope,
  takenName,
  topScope,
  walk,
} from "./syntax.ts";
import { Question, type Steps } from "./walk.ts";

/** One name an import takes: `*` for the whole module. */
export interface TakenName {
  readonly name: string;
  /** Whether the program holds it at run time; where not, the compiler erases it. */
  readonly runtime: boolean;
}

/** One statement or call that names a module. */
interface Written {
  readonly specifier: string;
  readonly runtime: boolean;
  /** Whether it is written for types alone, as `import type` is, and so is erased whatever the compiler is told. */
  readonly typed: boolean;
  readonly names: readonly TakenName[];
  readonly line: number;
}

/** Where an exported name comes from: declared in the file, or taken from another. */
type Exported = { readonly local: string } | { readonly from: string; readonly name: string };

interface Exports {
  readonly names: ReadonlyMap<string, Exported>;
  /** The modules `export *` hands on. */
  readonly stars: readonly string[];
}

/** Something a file does that a reader could not follow, or a use of the clock. */
export interface Spot {
  readonly text: string;
  readonly line: number;
}

/** What stands in a file's words for a key worked out as the program runs: alone, and after the name of what it is a key of. */
export const CHOSEN = "[]";

/** What one file says of its imports, its exports, and the clock. */
export interface ModuleFacts {
  readonly written: readonly Written[];
  readonly exports: Exports;
  readonly directives: readonly string[];
  /** Each use of the clock or of chance. */
  readonly clock: readonly Spot[];
  /** Each `import()` or `require` whose module is computed. */
  readonly computed: readonly Spot[];
  /** Every key a member is taken or a value taken apart by, and every name a function is called or an import taken by. */
  readonly words: ReadonlySet<string>;
  /** Whether a text of the file reads as SQL, or is handed to a tag, which may be a client. */
  readonly holdsSql: boolean;
}

/** One file held open while tables are read. */
export interface Module {
  readonly file: string;
  readonly text: string;
  readonly program: Program;
  readonly top: Scope;
  /** Each thing given to a method that may call it with a client. */
  readonly handed: readonly Handed[];
  /** Each call that is given something. */
  readonly calls: readonly { readonly scope: Scope; readonly call: Call }[];
}

interface Handed extends Omit<At, "module"> {
  readonly method: string;
  /** What the method is called on. */
  readonly of: Node;
}

/** An expression in its file, with the names it sees. */
export interface At {
  readonly module: Module;
  readonly scope: Scope;
  readonly node: Node;
}

/** What a file exports, by name. */
function exportsOf(program: Program, scope: Scope): Exports {
  const names = new Map<string, Exported>();
  const stars: string[] = [];
  const own = (name: string, local: string): void => {
    const from = scope.names.get(local)?.from;
    names.set(name, from === undefined ? { local } : { from: from.specifier, name: from.name });
  };
  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      const { source, exported } = statement;
      if (exported === null) stars.push(source.value);
      else names.set(exportName(exported), { from: source.value, name: "*" });
    } else if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      if (declaration.type === "Identifier") own("default", declaration.name);
      else names.set("default", { local: "default" });
    } else if (statement.type === "ExportNamedDeclaration") {
      const { source, specifiers, declaration } = statement;
      for (const { local, exported } of specifiers) {
        if (source === null) own(exportName(exported), exportName(local));
        else names.set(exportName(exported), { from: source.value, name: exportName(local) });
      }
      for (const name of declaration === null ? [] : declaredNames(declaration)) own(name, name);
    }
  }
  return { names, stars };
}

/** The names a statement, or one part of a `const`, declares. */
export function declaredNames(declaration: Node): string[] {
  if (declaration.type === "VariableDeclarator") return boundNames(declaration.id);
  if (declaration.type === "VariableDeclaration") {
    return declaration.declarations.flatMap(declaredNames);
  }
  return "id" in declaration && declaration.id?.type === "Identifier" ? [declaration.id.name] : [];
}

/** The names a pattern binds. */
export function boundNames(pattern: Node): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((each) =>
        boundNames(each.type === "RestElement" ? each.argument : each.value),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap((each) => (each === null ? [] : boundNames(each)));
    case "AssignmentPattern":
      return boundNames(pattern.left);
    case "RestElement":
      return boundNames(pattern.argument);
    default:
      return [];
  }
}

const CLOCKS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["Date", new Set(["now"])],
  ["Math", new Set(["random"])],
  ["performance", new Set(["now"])],
  ["crypto", new Set(["randomUUID", "randomInt", "randomBytes", "getRandomValues"])],
]);

const TICKS: ReadonlySet<string | undefined> = new Set(
  [...CLOCKS.values()].flatMap((names) => [...names]),
);

const GLOBALS: ReadonlySet<string> = new Set(["globalThis", "window", "self"]);

/** What a name of one of Node's modules is called where it is a global. */
function nodesOwn(specifier: string, name: string): string | undefined {
  const isWhole = name === "*" || name === "default";
  switch (specifier.replace(/^node:/, "")) {
    case "crypto":
      return isWhole || name === "webcrypto" ? "crypto" : `crypto.${name}`;
    case "perf_hooks":
      return isWhole ? "globalThis" : name;
    default:
      return undefined;
  }
}

/** The global an expression comes to, `Date` or `Date.now`, whichever name the file has for it. */
type Globals = Question<Omit<At, "module">, string>;

const memberOf = (owner: string, key: string): string => {
  if (GLOBALS.has(owner)) return key;
  return owner === "crypto.webcrypto" ? `crypto.${key}` : `${owner}.${key}`;
};

const globalsOf = (steps: Steps): Globals =>
  new Question<Omit<At, "module">, string>(steps, {
    place: ({ node, scope }) =>
      (node.type === "Identifier" ? scope.find(node.name) : undefined) ?? node,
    work: ({ node: written, scope }, { tell, hear }) => {
      const node = bare(written);
      if (node.type === "MemberExpression") {
        const key = keyOf(node.property, node.computed);
        if (key === undefined) return;
        hear({ node: node.object, scope }, (owner) => {
          tell(memberOf(owner, key));
        });
        return;
      }
      if (node.type !== "Identifier") return;
      const bound = scope.find(node.name);
      if (bound === undefined) {
        tell(node.name);
        return;
      }
      const { kind, value, path, from } = bound;
      const own = from === undefined ? undefined : nodesOwn(from.specifier, from.name);
      if (own !== undefined) tell(own);
      if (kind !== "const" || value === undefined || path === undefined) return;
      hear({ node: value, scope: bound.scope }, (owner) => {
        tell(path.reduce(memberOf, owner));
      });
    },
  });

const isClock = (name: string): boolean => {
  const [owner = "", member = "", ...more] = name.split(".");
  return more.length === 0 && CLOCKS.get(owner)?.has(member) === true;
};

const isTick = (on: Omit<At, "module">, globals: Globals): boolean => globals.ask(on).some(isClock);

function readsClock(node: Node, scope: Scope, parent: Node | undefined, globals: Globals): boolean {
  if (node.type === "MemberExpression") {
    return TICKS.has(keyOf(node.property, node.computed)) && isTick({ node, scope }, globals);
  }
  if (node.type === "Identifier") {
    // A member of a clock is met where it is written, so only a name that was taken out of one is asked.
    const { from, path } = scope.find(node.name) ?? {};
    const isTaken = TICKS.has(from?.name) || TICKS.has(path?.at(-1));
    return isTaken && isRead(node, parent) && isTick({ node, scope }, globals);
  }
  return (
    (node.type === "NewExpression" || node.type === "CallExpression") &&
    node.arguments.length === 0 &&
    // Of a member its own key tells, so that not every call is followed.
    (node.callee.type !== "MemberExpression" ||
      keyOf(node.callee.property, node.callee.computed) === "Date") &&
    globals.ask({ node: node.callee, scope }).includes("Date")
  );
}

/** The name a member stands on, and the keys that lead from it, each with whether it is worked out as the program runs. */
function targetOf(written: Node): {
  readonly root: Node;
  readonly keys: readonly Pick<MemberNode, "property" | "computed">[];
} {
  const keys: MemberNode[] = [];
  let root = bare(written);
  while (root.type === "MemberExpression") {
    keys.unshift(root);
    root = bare(root.object);
  }
  return { root, keys };
}

type MemberNode = Extract<Node, { type: "MemberExpression" }>;

/** `value` under the keys that lead to it: `{ where: { title: value } }`. */
function under(
  keys: readonly Pick<MemberNode, "property" | "computed">[],
  value: Expression,
): Expression {
  const { start, end } = value;
  return keys.reduceRight<Expression>(
    (inner, { property, computed }) => ({
      type: "ObjectExpression",
      start,
      end,
      properties: [
        {
          type: "Property",
          kind: "init",
          key: property,
          value: inner,
          method: false,
          shorthand: false,
          computed,
          start,
          end,
        },
      ],
    }),
    value,
  );
}

const ADDS: ReadonlySet<string> = new Set(["push", "unshift"]);

/** Writes down, at each name an assignment or a call may change, what that does to it. */
function noteChanges(node: Node, scope: Scope, globals: Globals): void {
  const note = (to: Node, does: "set" | "add", value: Expression): void => {
    const { root, keys } = targetOf(to);
    const change = {
      does: keys.length > 0 ? "lay" : does,
      scope,
      node: under(keys, value),
    } as const;
    nameAt(root, scope)?.changes.push(change);
  };
  if (node.type === "AssignmentExpression") {
    const { left, operator, right } = node;
    if (left.type !== "ObjectPattern" && left.type !== "ArrayPattern") {
      note(left, operator === "+=" ? "add" : "set", right);
      return;
    }
    // What a pattern hands each of its names is followed no further than the pattern.
    for (const name of boundNames(left)) {
      scope.find(name)?.changes.push({ does: "set", scope, node: left });
    }
    return;
  }
  if (node.type !== "CallExpression" && node.type !== "NewExpression") return;
  const callee = bare(node.callee);
  const method = callee.type === "MemberExpression" ? keyOf(callee.property, callee.computed) : "";
  if (callee.type === "MemberExpression" && ADDS.has(method ?? "")) {
    for (const each of node.arguments) {
      note(callee.object, "add", each.type === "SpreadElement" ? each.argument : each);
    }
  }
  if (method === "assign" && globals.ask({ node: callee, scope }).includes("Object.assign")) {
    noteLaid(node, scope);
  }
  for (const [argument, each] of node.arguments.entries()) {
    const given = bare(each);
    if (given.type !== "Identifier") continue;
    nameAt(given, scope)?.changes.push({ does: "give", scope, call: node, argument });
  }
}

/** `Object.assign(target, …)`: each argument after the first lies over it. */
function noteLaid(call: Call, scope: Scope): void {
  const [target, ...laid] = call.arguments;
  if (target === undefined) return;
  const { root, keys } = targetOf(target);
  for (const each of laid) {
    const value = under(keys, each.type === "SpreadElement" ? each.argument : each);
    nameAt(root, scope)?.changes.push({ does: "lay", scope, node: value });
  }
}

function nameAt(node: Node, scope: Scope): Binding | undefined {
  if (node.type === "ThisExpression") return scope.find("this");
  return node.type === "Identifier" ? scope.find(node.name) : undefined;
}

const mayBeSql = (text: string): boolean => DIALECTS.some((each) => readsAsSql(text, each));

/** Opens one file; none where it does not parse. */
export function opened(
  parser: Parser,
  file: string,
  text: string,
  steps: Steps,
): { readonly module: Module; readonly facts: ModuleFacts } | undefined {
  const program = parser.parse(file, text);
  if (program === undefined) return undefined;
  const top = topScope(program);
  const written: Written[] = [];
  const clock: Spot[] = [];
  const computed: Spot[] = [];
  const globals = globalsOf(steps);
  const read = new Set<Binding>();
  // A type's `import("…")` may have a space or a comment before its bracket.
  const typesImport = /\bimport\s*[(/]/.test(text);
  const words = new Set<string>();
  const choose = (of: string | undefined): void => {
    words.add(CHOSEN).add(`${of ?? ""}${CHOSEN}`);
  };
  const handed: Handed[] = [];
  const calls: { readonly scope: Scope; readonly call: Call }[] = [];
  let holdsSql = false;

  const typeImports = (node: Node): void => {
    if (node.type === "TSImportType") {
      written.push({
        specifier: node.source.value,
        runtime: false,
        typed: true,
        names: [],
        line: lineAt(text, node.start),
      });
    }
    for (const child of parser.childrenOf(node)) typeImports(child);
  };
  const loaded = (node: Node, source: Node | undefined): void => {
    const specifier = source === undefined ? undefined : keyOf(source, true);
    const line = lineAt(text, node.start);
    if (specifier === undefined) computed.push({ text: said(node), line });
    else {
      const names = [{ name: "*", runtime: true }];
      written.push({ specifier, runtime: true, typed: false, names, line });
    }
  };

  const called = (node: Call, scope: Scope): void => {
    if (node.arguments.length > 0) calls.push({ scope, call: node });
    if (node.type === "NewExpression") return;
    const callee = bare(node.callee);
    const [first] = node.arguments;
    if (callee.type === "Identifier") {
      words.add(callee.name);
      if (callee.name === "require") loaded(node, first);
    } else if (callee.type === "MemberExpression") {
      const method = keyOf(callee.property, callee.computed) ?? "";
      if (!HANDS_TO.has(method)) return;
      for (const each of node.arguments) {
        handed.push({ scope, node: each, method, of: callee.object });
      }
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
        const key = keyOf(node.property, node.computed);
        if (key === undefined) choose(calledName(node.object, scope));
        else words.add(key);
        break;
      }
      case "Property":
        if (around.at(-1)?.type === "ObjectPattern") {
          const key = keyOf(node.key, node.computed);
          if (key === undefined) choose(undefined);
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
        if (found?.kind === "import" && isRead(node, parent) && !isErasedExport(parent, around)) {
          read.add(found);
        }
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
      default:
    }
    if (readsClock(node, scope, around.at(-1), globals)) {
      clock.push({ text: said(node), line: lineAt(text, node.start) });
    }
  });

  for (const statement of program.body) {
    const line = (): number => lineAt(text, statement.start);
    if (statement.type === "ImportDeclaration") {
      const whole = statement.importKind === "type";
      const names = statement.specifiers.map((taken): TakenName => {
        const bound = top.names.get(taken.local.name);
        const typed = taken.type === "ImportSpecifier" && taken.importKind === "type";
        return {
          name: takenName(taken),
          runtime: !whole && !typed && bound !== undefined && read.has(bound),
        };
      });
      written.push({
        specifier: statement.source.value,
        // An import that takes no name is run for what loading it does.
        runtime: !whole && (names.length === 0 || names.some(({ runtime }) => runtime)),
        typed: whole,
        names,
        line: line(),
      });
    } else if (statement.type === "ExportAllDeclaration") {
      const runtime = statement.exportKind !== "type";
      const names = [{ name: "*", runtime }];
      const { value: specifier } = statement.source;
      written.push({ specifier, runtime, typed: !runtime, names, line: line() });
    } else if (statement.type === "ExportNamedDeclaration" && statement.source !== null) {
      const names = statement.specifiers.map(({ local, exportKind }) => ({
        name: exportName(local),
        runtime: statement.exportKind !== "type" && exportKind !== "type",
      }));
      const { value: specifier } = statement.source;
      written.push({
        specifier,
        runtime: names.some(({ runtime }) => runtime),
        typed: statement.exportKind === "type",
        names,
        line: line(),
      });
      for (const { name, runtime } of names) {
        if (runtime && isClock(nodesOwn(specifier, name) ?? ""))
          clock.push({ text: name, line: line() });
      }
    }
  }
  for (const { names } of written) for (const { name } of names) words.add(name);
  return {
    module: { file, text, program, top, handed, calls },
    facts: {
      written,
      exports: exportsOf(program, top),
      directives: program.body.flatMap((each) =>
        each.type === "ExpressionStatement" && "directive" in each && each.directive !== null
          ? [each.directive]
          : [],
      ),
      clock,
      computed,
      words,
      holdsSql,
    },
  };
}

/** `export type { X }`, `export { type X }`, and a name taken straight from another module. */
function isErasedExport(parent: Node | undefined, around: readonly Node[]): boolean {
  if (parent?.type !== "ExportSpecifier") return false;
  const statement = around.at(-2);
  return (
    parent.exportKind === "type" ||
    (statement?.type === "ExportNamedDeclaration" &&
      (statement.exportKind === "type" || statement.source !== null))
  );
}
