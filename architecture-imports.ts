/**
 * What each file imports and exports, and the file each import lands on: the
 * graph every rule but the ones on tables is judged over.
 */
import { builtinModules } from "node:module";
import { posix } from "node:path";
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
  Unable,
  walk,
} from "./architecture-syntax.ts";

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
    const owner = globalName(node.object, scope);
    return owner !== undefined && CLOCKS.get(owner) === keyOf(node.property, node.computed);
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

/** What a specifier names. */
export type Resolved =
  | { readonly file: string }
  | { readonly package: string }
  /** A stylesheet, a picture or another file that holds no code. */
  | { readonly asset: string }
  | { readonly missing: string };

export type Resolve = (from: string, specifier: string) => Resolved;

interface Alias {
  readonly before: string;
  readonly after: string | undefined;
  readonly to: readonly string[];
}

const SOURCES = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".d.ts"];
const SOURCE = /\.[cm]?[jt]sx?$/;
const CANDIDATES = ["", ...SOURCES, ...SOURCES.map((each) => `/index${each}`)];
/** What TypeScript reads for a specifier that names the file the compiler would write. */
const WRITTEN_AS: readonly (readonly [RegExp, readonly string[]])[] = [
  [/\.js$/, [".ts", ".tsx", ".d.ts"]],
  [/\.jsx$/, [".tsx"]],
  [/\.mjs$/, [".mts", ".d.mts"]],
  [/\.cjs$/, [".cts", ".d.cts"]],
];
const PACKAGE = /^(?:@[a-z0-9-][a-z0-9._~-]*\/)?[a-z0-9-][a-z0-9._~-]*(?:\/.*)?$/i;
const NODE_MODULES: ReadonlySet<string> = new Set(builtinModules);

export const isSource = (path: string): boolean => SOURCE.test(path);

/** How the repository's specifiers are read, from its `tsconfig`. */
export function resolver(
  parser: Parser,
  tsconfig: string,
  files: ReadonlySet<string>,
  read: (path: string) => string | undefined,
): Resolve {
  const { aliases, baseUrl } = aliasesOf(parser, tsconfig, read, []);
  const found = new Map<string, Resolved | undefined>();
  const fileAt = (path: string): Resolved | undefined => {
    if (found.has(path)) return found.get(path);
    const answer = lookUp(path, files);
    found.set(path, answer);
    return answer;
  };
  return (from, written) => {
    const specifier = written.replace(/[?#].*$/, "") || written;
    if (specifier.startsWith(".")) {
      return fileAt(posix.join(posix.dirname(from), specifier)) ?? { missing: written };
    }
    if (NODE_MODULES.has(specifier) || specifier.startsWith("node:")) {
      return { package: specifier.startsWith("node:") ? specifier : `node:${specifier}` };
    }
    for (const { before, after, to } of aliases) {
      const matches =
        after === undefined
          ? specifier === before
          : specifier.startsWith(before) &&
            specifier.endsWith(after) &&
            specifier.length >= before.length + after.length;
      if (!matches) continue;
      const star = specifier.slice(before.length, specifier.length - (after ?? "").length);
      for (const each of to) {
        const answer = fileAt(posix.normalize(each.replace("*", star)));
        if (answer !== undefined) return answer;
      }
      if (before !== "" || after === undefined) return { missing: written };
    }
    const based = baseUrl === undefined ? undefined : fileAt(posix.join(baseUrl, specifier));
    if (based !== undefined) return based;
    return PACKAGE.test(specifier) ? { package: specifier } : { missing: written };
  };
}

function lookUp(path: string, files: ReadonlySet<string>): Resolved | undefined {
  for (const [written, sources] of WRITTEN_AS) {
    if (!written.test(path) || files.has(path)) continue;
    const source = sources.find((each) => files.has(path.replace(written, each)));
    if (source !== undefined) return { file: path.replace(written, source) };
  }
  for (const candidate of CANDIDATES) {
    const at = path === "." ? candidate.slice(1) : path + candidate;
    if (files.has(at)) return isSource(at) ? { file: at } : { asset: at };
  }
  return undefined;
}

type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** A JSON file with comments and trailing commas, which are both legal in a `tsconfig`, read as the literal it is. */
function readJson(parser: Parser, path: string, text: string): Json {
  const statement = parser.parse("json.ts", `(${text}\n)`)?.body[0];
  const value =
    statement?.type === "ExpressionStatement" ? literal(statement.expression) : undefined;
  if (value === undefined) throw new Unable(`${path} is not JSON this check can read`);
  return value;
}

function literal(node: Node): Json | undefined {
  if (node.type === "Literal") {
    return typeof node.value === "object" || typeof node.value === "bigint" ? null : node.value;
  }
  if (node.type === "UnaryExpression" && node.operator === "-") {
    const value = literal(node.argument);
    return typeof value === "number" ? -value : undefined;
  }
  if (node.type === "ArrayExpression") {
    const values = node.elements.map((each) => (each === null ? undefined : literal(each)));
    return values.every((each) => each !== undefined) ? values : undefined;
  }
  if (node.type !== "ObjectExpression") return undefined;
  const read: Record<string, Json> = {};
  for (const property of node.properties) {
    if (property.type === "SpreadElement") return undefined;
    const key = keyOf(property.key, property.computed);
    const value = literal(property.value);
    if (key === undefined || value === undefined) return undefined;
    read[key] = value;
  }
  return read;
}

export function field(value: Json | undefined, key: string): Json | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) && key in value
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;
}

function strings(value: Json | undefined): string[] {
  return (Array.isArray(value) ? value : [value]).filter((each) => typeof each === "string");
}

interface Aliases {
  readonly aliases: readonly Alias[];
  readonly baseUrl: string | undefined;
}

/** The `paths` of a config, or of the configs it extends where it names none itself. */
function aliasesOf(
  parser: Parser,
  tsconfig: string,
  read: (path: string) => string | undefined,
  through: readonly string[],
): Aliases {
  const text = read(tsconfig);
  if (text === undefined) {
    throw new Unable(
      `the map reads the aliases from ${tsconfig}, which is not in the repository${through.length === 0 ? "" : `, though ${through.at(-1) ?? ""} extends it`}`,
    );
  }
  const config = readJson(parser, tsconfig, text);
  const options = field(config, "compilerOptions");
  const folder = posix.dirname(tsconfig);
  const base = field(options, "baseUrl");
  const baseUrl = typeof base === "string" ? posix.join(folder, base) : undefined;
  const paths = field(options, "paths");
  if (typeof paths === "object" && paths !== null) {
    const from = baseUrl ?? folder;
    return {
      baseUrl,
      aliases: Object.entries(paths).map(([pattern, to]) => {
        const star = pattern.indexOf("*");
        return {
          before: star === -1 ? pattern : pattern.slice(0, star),
          after: star === -1 ? undefined : pattern.slice(star + 1),
          to: strings(to).map((each) => posix.join(from, each)),
        };
      }),
    };
  }
  // A config of a package names no path of this repository, so only the repository's own are followed.
  const inherited = strings(field(config, "extends"))
    .filter((each) => each.startsWith("."))
    .map((each) => posix.join(folder, each.endsWith(".json") ? each : `${each}.json`))
    .filter((each) => each !== tsconfig && !through.includes(each))
    .map((each) => aliasesOf(parser, each, read, [...through, tsconfig]))
    .findLast(({ aliases }) => aliases.length > 0);
  return { aliases: inherited?.aliases ?? [], baseUrl: baseUrl ?? inherited?.baseUrl };
}

/** One file's import of another, every statement that names it taken together. */
export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly runtime: boolean;
  readonly names: readonly TakenName[];
  readonly line: number;
}

/** One file's run-time import of a package. */
export interface PackageEdge {
  readonly from: string;
  readonly package: string;
  readonly runtime: boolean;
  readonly line: number;
}

export interface Graph {
  readonly edges: readonly Edge[];
  readonly packages: readonly PackageEdge[];
  /** Each import that lands on no file of the repository. */
  readonly missing: readonly (Spot & { readonly from: string })[];
  /** Where an exported name is declared, through every file that hands it on. */
  readonly declaring: (file: string, name: string) => { file: string; name: string } | undefined;
  /** Every name a file exports, `export *` followed. */
  readonly exported: (file: string) => string[];
}

/** Two statements that name one module, as one import: there at run time when either is, at the line of the first that is. */
function together<T extends Pick<Edge, "runtime" | "line">>(known: T | undefined, next: T): T {
  if (known === undefined || (next.runtime && !known.runtime)) return next;
  return known;
}

/** Lands every import on its file. */
export function graphOf(facts: ReadonlyMap<string, ModuleFacts>, resolve: Resolve): Graph {
  const edges = new Map<string, Edge>();
  const packages = new Map<string, PackageEdge>();
  const missing: (Spot & { from: string })[] = [];
  for (const [from, { written }] of facts) {
    for (const { specifier, runtime, names, line } of written) {
      const to = resolve(from, specifier);
      if ("asset" in to) continue;
      if ("missing" in to) {
        missing.push({ from, text: to.missing, line });
        continue;
      }
      const target = "file" in to ? to.file : to.package;
      const key = `${from}\n${target}`;
      if ("package" in to) {
        packages.set(key, together(packages.get(key), { from, package: target, runtime, line }));
        continue;
      }
      const known = edges.get(key);
      edges.set(key, {
        ...together<Edge>(known, { from, to: target, runtime, names, line }),
        names: [...(known?.names ?? []), ...names],
      });
    }
  }
  return {
    edges: [...edges.values()],
    packages: [...packages.values()],
    missing,
    ...follower(facts, resolve),
  };
}

function follower(
  facts: ReadonlyMap<string, ModuleFacts>,
  resolve: Resolve,
): Pick<Graph, "declaring" | "exported"> {
  const declaring = (
    file: string,
    name: string,
    seen: ReadonlySet<string> = new Set(),
  ): { file: string; name: string } | undefined => {
    const exports = facts.get(file)?.exports;
    const key = `${file}\n${name}`;
    if (exports === undefined || seen.has(key)) return undefined;
    const known = exports.names.get(name);
    if (known !== undefined && "local" in known) return { file, name: known.local };
    const next = new Set([...seen, key]);
    if (known !== undefined) {
      const to = resolve(file, known.from);
      if (!("file" in to)) return undefined;
      return known.name === "*"
        ? { file: to.file, name: "*" }
        : declaring(to.file, known.name, next);
    }
    if (name === "default") return undefined;
    for (const star of exports.stars) {
      const to = resolve(file, star);
      const found = "file" in to ? declaring(to.file, name, next) : undefined;
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const exported = (file: string, seen: ReadonlySet<string> = new Set()): string[] => {
    const exports = facts.get(file)?.exports;
    if (exports === undefined || seen.has(file)) return [];
    const next = new Set([...seen, file]);
    const starred = exports.stars.flatMap((star) => {
      const to = resolve(file, star);
      return "file" in to ? exported(to.file, next).filter((name) => name !== "default") : [];
    });
    return [...new Set([...exports.names.keys(), ...starred])];
  };
  return {
    declaring: (file, name) => declaring(file, name),
    exported: (file) => exported(file),
  };
}
