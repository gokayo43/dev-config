/**
 * What each declaration of a store uses of the store's other names, and which
 * of them write a table: themselves, or through a name they use.
 */
import { declaredNames } from "./facts.ts";
import type { Edge, Graph } from "./imports.ts";
import { isRead, keyOf, type Parser, walk } from "./syntax.ts";
import type { TableUse } from "./tables.ts";
import type { Module } from "./values.ts";
import { chains, grouped, reaching } from "./walks.ts";

/** A name of the same file, or one another file exports: `*` for the whole of it. */
type Named = { readonly local: string } | { readonly file: string; readonly name: string };

/** One statement or one part of a `const` that gives names at the top of a file, from `start` up to `end` in its text. */
export interface Declaration {
  readonly names: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly uses: readonly Named[];
}

export function declarationsOf(
  parser: Parser,
  { file, program, top }: Module,
  fileOf: (from: string, specifier: string) => string | undefined,
): Declaration[] {
  const declarations = program.body.flatMap((statement) => {
    const isDefault = statement.type === "ExportDefaultDeclaration";
    const declared =
      (isDefault || statement.type === "ExportNamedDeclaration") && statement.declaration !== null
        ? statement.declaration
        : statement;
    const parts = declared.type === "VariableDeclaration" ? declared.declarations : [declared];
    return parts.map((part) => ({
      names: [...(isDefault ? ["default"] : []), ...declaredNames(part)],
      start: part.start,
      end: part.end,
      uses: new Array<Named>(),
    }));
  });
  walk(parser, program, top, (node, scope, around) => {
    if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
    const parent = around.at(-1);
    const binding = scope.find(node.name);
    if (binding?.scope !== top || !isRead(node, parent)) return;
    const uses = declarations.find(
      ({ start, end }) => start <= node.start && node.start < end,
    )?.uses;
    if (binding.from === undefined) {
      uses?.push({ local: node.name });
      return;
    }
    const from = fileOf(file, binding.from.specifier);
    if (from === undefined) return;
    const member =
      binding.from.name === "*" && parent?.type === "MemberExpression"
        ? keyOf(parent.property, parent.computed)
        : undefined;
    uses?.push({ file: from, name: member ?? binding.from.name });
  });
  return declarations;
}

/** Where a name another file exports is declared; each of its names where the whole file is taken. */
export function declaredAs(
  graph: Pick<Graph, "declaring" | "exported">,
  file: string,
  name: string,
): { readonly file: string; readonly name: string }[] {
  if (name === "*") {
    return graph.exported(file).flatMap((each) => declaredAs(graph, file, each));
  }
  const declared = graph.declaring(file, name);
  if (declared === undefined) return [];
  return declared.name === "*" ? declaredAs(graph, declared.file, "*") : [declared];
}

/** A name a file takes of another as a value: `taken` as that one hands it out, `name` as `file` declares it. */
interface Taken {
  readonly taken: string;
  readonly name: string;
  readonly file: string;
}

export function valuesTaken(graph: Graph, edge: Edge): Taken[] {
  return edge.names
    .filter(({ runtime }) => runtime)
    .flatMap(({ name: taken }) =>
      declaredAs(graph, edge.to, taken).map((declared) => ({
        ...declared,
        taken: taken === "*" ? declared.name : taken,
      })),
    );
}

/**
 * Answers, for a name declared in one of these files, with the names that lead
 * from it to the one that holds the write, itself first; none where it leads to none.
 */
export function writersAmong(
  declarations: ReadonlyMap<string, readonly Declaration[]>,
  uses: readonly TableUse[],
  graph: Pick<Graph, "declaring" | "exported">,
): (file: string, name: string) => string[] | undefined {
  const writes = grouped(
    uses.filter(({ does }) => does === "write"),
    ({ from }) => from,
    ({ at }) => at,
  );
  const labels = new Map<string, string>();
  const id = (file: string, name: string): string => {
    const key = `${file}\n${name}`;
    labels.set(key, name);
    return key;
  };
  const links = new Map<string, string[]>();
  const writers = new Set<string>();
  for (const [file, declared] of declarations) {
    for (const { names, start, end, uses: used } of declared) {
      const to = used.flatMap((each) =>
        "local" in each
          ? [id(file, each.local)]
          : declaredAs(graph, each.file, each.name).map((found) => id(found.file, found.name)),
      );
      const isWriter = writes.get(file)?.some((at) => start <= at && at < end) === true;
      for (const name of names) {
        const key = id(file, name);
        links.set(key, [...(links.get(key) ?? []), ...to]);
        if (isWriter) writers.add(key);
      }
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
