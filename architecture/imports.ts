/** The file each import lands on: the graph every rule but the ones on tables is judged over. */
import { posix } from "node:path";
import type { Node } from "oxc-parser";

import type { ModuleFacts, Spot, TakenName } from "./facts.ts";
import { keyOf, type Parser, Unable } from "./syntax.ts";

/** What a specifier names. */
type Resolved =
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
/** Node's modules that may be named without `node:`. A list of our own, since Bun's holds more than Node's does. */
const NODE_MODULES: ReadonlySet<string> = new Set(
  "assert assert/strict async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns dns/promises domain events fs fs/promises http http2 https inspector inspector/promises module net os path path/posix path/win32 perf_hooks process punycode querystring readline readline/promises repl stream stream/consumers stream/promises stream/web string_decoder sys timers timers/promises tls trace_events tty url util util/types v8 vm wasi worker_threads zlib".split(
    " ",
  ),
);

/** The one name of a module of Node's that may be named with `node:` or without; any other package's own. */
export const packageName = (written: string): string =>
  NODE_MODULES.has(written) ? `node:${written}` : written;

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
    const known = packageName(specifier);
    if (/^(?:node|bun):/.test(known)) return { package: known };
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

function field(value: Json | undefined, key: string): Json | undefined {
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
      `the aliases are read from ${tsconfig}, which is not in the repository${through.length === 0 ? "" : `, though ${through.at(-1) ?? ""} extends it`}`,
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
      // TypeScript takes a name that is written whole first, and then the longest beginning.
      aliases: Object.entries(paths)
        .map(([pattern, to]) => {
          const star = pattern.indexOf("*");
          return {
            before: star === -1 ? pattern : pattern.slice(0, star),
            after: star === -1 ? undefined : pattern.slice(star + 1),
            to: strings(to).map((each) => posix.join(from, each)),
          };
        })
        .toSorted(
          (a, b) =>
            Number(a.after !== undefined) - Number(b.after !== undefined) ||
            b.before.length - a.before.length,
        ),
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

/**
 * Whether the compiler leaves an import standing when nothing of it is used, or
 * its types alone: `verbatimModuleSyntax`, from the config or the last of those
 * it extends that says so. `read` answers for the installed packages too, since
 * a shared config is where a repository often has it from.
 */
export function keepsImports(
  parser: Parser,
  tsconfig: string,
  read: (path: string) => string | undefined,
): boolean {
  const saidBy = (path: string, through: readonly string[]): boolean | undefined => {
    const text = read(path);
    if (text === undefined || through.includes(path)) return undefined;
    const config = readJson(parser, path, text);
    const said = field(field(config, "compilerOptions"), "verbatimModuleSyntax");
    if (typeof said === "boolean") return said;
    return strings(field(config, "extends"))
      .map((each) => {
        const base = each.startsWith(".")
          ? posix.join(posix.dirname(path), each)
          : posix.join("node_modules", each);
        const at = [base, `${base}.json`, `${base}/tsconfig.json`].find(
          (candidate) => read(candidate) !== undefined,
        );
        if (at === undefined) {
          throw new Unable(
            `${path} extends ${each}, which is not here: install the packages first`,
          );
        }
        return saidBy(at, [...through, path]);
      })
      .findLast((each) => each !== undefined);
  };
  return saidBy(tsconfig, []) ?? false;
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

/** Where an exported name is declared: `*` for the whole of a file or a package. */
export type Declared =
  | { readonly file: string; readonly name: string }
  | { readonly package: string; readonly name: string };

export interface Graph {
  readonly edges: readonly Edge[];
  readonly packages: readonly PackageEdge[];
  /** Each import that lands on no file of the repository. */
  readonly missing: readonly (Spot & { readonly from: string })[];
  /** Where a name a file exports is declared, through every file that hands it on. */
  readonly declaring: (file: string, name: string) => Declared | undefined;
  /** Where a name taken of a module is declared. */
  readonly taken: (from: string, specifier: string, name: string) => Declared | undefined;
  /** The file a module's name lands on, where it is one of the repository's. */
  readonly fileOf: (from: string, specifier: string) => string | undefined;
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
): Pick<Graph, "declaring" | "taken" | "fileOf" | "exported"> {
  const taken = (
    from: string,
    specifier: string,
    name: string,
    seen: Set<string> = new Set(),
  ): Declared | undefined => {
    const to = resolve(from, specifier);
    if ("package" in to) return { package: to.package, name };
    if (!("file" in to)) return undefined;
    return name === "*" ? { file: to.file, name } : declaring(to.file, name, seen);
  };
  const declaring = (file: string, name: string, seen: Set<string>): Declared | undefined => {
    const exports = facts.get(file)?.exports;
    const key = `${file}\n${name}`;
    if (exports === undefined || seen.has(key)) return undefined;
    seen.add(key);
    const known = exports.names.get(name);
    if (known !== undefined && "local" in known) return { file, name: known.local };
    if (known !== undefined) return taken(file, known.from, known.name, seen);
    if (name === "default") return undefined;
    const found = exports.stars
      .map((star) => taken(file, star, name, seen))
      .filter((each) => each !== undefined);
    // A package's names are not known here, so a file that declares the name is the better answer.
    return found.find((each) => "file" in each) ?? found[0];
  };
  const exported = (file: string, seen: Set<string> = new Set()): string[] => {
    const exports = facts.get(file)?.exports;
    if (exports === undefined || seen.has(file)) return [];
    seen.add(file);
    const starred = exports.stars.flatMap((star) => {
      const to = resolve(file, star);
      return "file" in to ? exported(to.file, seen).filter((name) => name !== "default") : [];
    });
    return [...new Set([...exports.names.keys(), ...starred])];
  };
  return {
    declaring: (file, name) => declaring(file, name, new Set()),
    taken: (from, specifier, name) => taken(from, specifier, name),
    fileOf: (from, specifier) => {
      const to = resolve(from, specifier);
      return "file" in to ? to.file : undefined;
    },
    exported: (file) => exported(file),
  };
}
