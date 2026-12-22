/** What one file says of its imports, its exports and the clock, from one walk over its syntax. */
import type { Node, Program } from "oxc-parser";

import {
  type Binding,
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
  readonly names: readonly TakenName[];
  readonly line: number;
}

/** Where an exported name comes from: declared in the file, or taken from another. */
type Exported =
  | { readonly local: string; readonly node?: Node }
  | { readonly from: string; readonly name: string };

export interface Exports {
  readonly names: ReadonlyMap<string, Exported>;
  /** The modules `export *` hands on. */
  readonly stars: readonly string[];
}

/** Something a file does that a reader could not follow, or a use of the clock. */
export interface Spot {
  readonly text: string;
  readonly line: number;
}

/** What one file says of its imports, its exports, and the clock. */
export interface ModuleFacts {
  readonly written: readonly Written[];
  readonly exports: Exports;
  readonly directives: readonly string[];
  /** Each use of the clock or of chance. */
  readonly clock: readonly Spot[];
  /** Each `import()` or `require` whose module is computed. */
  readonly computed: readonly Spot[];
}

/** What a file exports, by name, with the node of a default that is no name of the file. */
export function exportsOf(program: Program, scope: Scope): Exports {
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
      else names.set("default", { local: "default", node: declaration });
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

function boundNames(pattern: Node): string[] {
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

const CLOCKS: ReadonlyMap<string, string> = new Map([
  ["Date", "now"],
  ["Math", "random"],
  ["performance", "now"],
  ["crypto", "randomUUID"],
]);

const GLOBALS: ReadonlySet<string> = new Set(["globalThis", "window", "self"]);

/** The global a node names, plainly or off the global object. */
function globalName(node: Node, scope: Scope): string | undefined {
  if (node.type === "Identifier") {
    const bound = scope.find(node.name);
    return bound === undefined || bound.kind === "import" ? node.name : undefined;
  }
  if (node.type !== "MemberExpression" || node.object.type !== "Identifier") return undefined;
  return GLOBALS.has(node.object.name) ? keyOf(node.property, node.computed) : undefined;
}

function readsClock(node: Node, scope: Scope): boolean {
  if (node.type === "MemberExpression") {
    const clock = CLOCKS.get(globalName(node.object, scope) ?? "");
    return clock !== undefined && clock === keyOf(node.property, node.computed);
  }
  return (
    (node.type === "NewExpression" || node.type === "CallExpression") &&
    node.arguments.length === 0 &&
    globalName(node.callee, scope) === "Date"
  );
}

/** Reads one file's imports, exports and clock. */
export function factsOf(parser: Parser, program: Program, text: string): ModuleFacts {
  const top = topScope(program);
  const written: Written[] = [];
  const clock: Spot[] = [];
  const computed: Spot[] = [];
  const read = new Set<Binding>();
  const typesImport = text.includes("import(");

  const typeImports = (node: Node): void => {
    if (node.type === "TSImportType") {
      written.push({
        specifier: node.source.value,
        runtime: false,
        names: [],
        line: lineAt(text, node.start),
      });
    }
    for (const child of parser.childrenOf(node)) typeImports(child);
  };
  const called = (node: Node, source: Node | undefined): void => {
    const specifier = source === undefined ? undefined : keyOf(source, true);
    const line = lineAt(text, node.start);
    if (specifier === undefined) computed.push({ text: said(node), line });
    else written.push({ specifier, runtime: true, names: [{ name: "*", runtime: true }], line });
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
        if (found?.kind === "import" && isRead(node, parent) && !isErasedExport(parent, around)) {
          read.add(found);
        }
        return;
      }
      case "ImportExpression":
        called(node, node.source);
        return;
      case "CallExpression":
        if (node.callee.type === "Identifier" && node.callee.name === "require") {
          called(node, node.arguments[0]);
        }
        break;
      case "TSExternalModuleReference":
        called(node, node.expression);
        return;
      default:
    }
    if (readsClock(node, scope)) {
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
        names,
        line: line(),
      });
    } else if (statement.type === "ExportAllDeclaration") {
      const runtime = statement.exportKind !== "type";
      const names = [{ name: "*", runtime }];
      written.push({ specifier: statement.source.value, runtime, names, line: line() });
    } else if (statement.type === "ExportNamedDeclaration" && statement.source !== null) {
      const names = statement.specifiers.map(({ local, exportKind }) => ({
        name: exportName(local),
        runtime: statement.exportKind !== "type" && exportKind !== "type",
      }));
      written.push({
        specifier: statement.source.value,
        runtime: names.some(({ runtime }) => runtime),
        names,
        line: line(),
      });
    }
  }
  const { names, stars } = exportsOf(program, top);
  return {
    written,
    // Without the nodes: one held here would hold its whole file's tree.
    exports: {
      names: new Map(
        [...names].map(([name, each]) => [name, "local" in each ? { local: each.local } : each]),
      ),
      stars,
    },
    directives: program.body.flatMap((each) =>
      each.type === "ExpressionStatement" && "directive" in each && each.directive !== null
        ? [each.directive]
        : [],
    ),
    clock,
    computed,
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
