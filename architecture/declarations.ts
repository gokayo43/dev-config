/**
 * What each declaration of a store uses of the store's other names, and which
 * of them write a table: themselves, or through a name they use.
 */
import type { Node } from "oxc-parser";

import { must } from "../narrowing.ts";
import { declaredNames, type Module } from "./facts.ts";
import type { Declared, Edge, Graph } from "./imports.ts";
import { isRead, keyOf, type Parser, walk } from "./syntax.ts";
import type { TableUse } from "./tables.ts";
import { chains, grouped, reaching } from "./walks.ts";

/** A name of the same file, or one it takes of a module: `*` for the whole of it. */
type Used = { readonly local: string } | { readonly specifier: string; readonly name: string };

/** One stretch of a file's text that gives names at its top, or gives one of them more: from `start` up to `end`. */
export interface Declaration {
  readonly names: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly uses: readonly Used[];
}

const spanOf = (names: readonly string[], { start, end }: Node) => ({
  names,
  start,
  end,
  uses: new Array<Used>(),
});

export function declarationsOf(parser: Parser, { program, top }: Module): Declaration[] {
  const declarations = program.body.flatMap((statement) => {
    const isDefault = statement.type === "ExportDefaultDeclaration";
    const declared =
      (isDefault || statement.type === "ExportNamedDeclaration") && statement.declaration !== null
        ? statement.declaration
        : statement;
    const parts = declared.type === "VariableDeclaration" ? declared.declarations : [declared];
    return parts.map((part) =>
      spanOf([...(isDefault ? ["default"] : []), ...declaredNames(part)], part),
    );
  });
  // `drops.all = () => …` gives `drops` a method as its declaration would.
  for (const { name, changes } of top.names.values()) {
    for (const each of changes) {
      if (each.does !== "give") declarations.push(spanOf([name], each.node));
    }
  }
  walk(parser, program, top, (node, scope, around) => {
    if (node.type !== "Identifier" && node.type !== "JSXIdentifier") return;
    const parent = around.at(-1);
    const binding = scope.find(node.name);
    if (binding?.scope !== top || !isRead(node, parent)) return;
    const member =
      binding.from?.name === "*" && parent?.type === "MemberExpression"
        ? keyOf(parent.property, parent.computed)
        : undefined;
    const used: Used =
      binding.from === undefined
        ? { local: node.name }
        : { specifier: binding.from.specifier, name: member ?? binding.from.name };
    for (const { start, end, uses } of declarations) {
      if (start <= node.start && node.start < end) uses.push(used);
    }
  });
  return declarations;
}

type InFile = Extract<Declared, { file: string }>;

/** A name of a file of the repository; each of its names where the whole file is taken. */
function declaredAs(graph: Naming, declared: Declared | undefined): InFile[] {
  if (declared === undefined || "package" in declared) return [];
  const { file, name } = declared;
  return name === "*"
    ? graph.exported(file).flatMap((each) => declaredAs(graph, graph.declaring(file, each)))
    : [declared];
}

type Naming = Pick<Graph, "declaring" | "taken" | "exported">;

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
      declaredAs(
        graph,
        taken === "*" ? { file: edge.to, name: taken } : graph.declaring(edge.to, taken),
      ).map((declared) => ({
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
  graph: Naming,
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
          : declaredAs(graph, graph.taken(file, each.specifier, each.name)).map((found) =>
              id(found.file, found.name),
            ),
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
    return chain?.map((key) => must(labels.get(key)));
  };
}
