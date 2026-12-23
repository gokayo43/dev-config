/**
 * What a reader of tables answers, and what the readers of both libraries
 * share: the program they read, and where in it an expression stands.
 */
import type { Node } from "oxc-parser";

import type { At, Module, ModuleFacts } from "./facts.ts";
import type { Helper } from "./map.ts";
import {
  bare,
  calledName,
  type Call,
  isRead,
  keyOf,
  lineAt,
  said,
  type Scope,
  walk,
} from "./syntax.ts";
import type { Found, Values } from "./values.ts";

/** What either reader is handed: the files that are judged, opened as it asks for them. */
export interface Program {
  readonly values: Values;
  readonly facts: ReadonlyMap<string, ModuleFacts>;
  readonly helpers: readonly Helper[];
  /** Further functions whose text is SQL. */
  readonly sql: readonly string[];
}

/** One thing a file does with a table. A `key` is a foreign key's reference. */
export interface TableUse {
  readonly from: string;
  readonly line: number;
  /** Where in the file's text it stands. */
  readonly at: number;
  readonly table: string;
  readonly does: "read" | "write" | "key";
  /** Prisma alone: the select, include, where and orderBy of a read of this model. */
  readonly parts?: readonly Part[];
}

/** One part of a Prisma query: a named piece, with the file it is imported from, or one written where it stands. */
export type Part = { readonly piece: string } | { readonly byHand: string };

/** Where a reader stopped, and what it could not tell there. */
export interface Stopped {
  readonly from: string;
  readonly line: number;
  readonly text: string;
  readonly lacks: Lack;
}

/** Which table is meant, which fields a query of the table `of` holds, or where a function is called that takes some. */
type Lack = "table" | "calls" | { readonly of: string };

export interface TableReading {
  readonly tables: ReadonlySet<string>;
  readonly uses: readonly TableUse[];
  readonly unread: readonly Stopped[];
  /** The tables one file hands to whoever imports it. */
  readonly handsOut: (file: string) => ReadonlySet<string>;
}

/** What a reader found so far, each at the place in the text that says it. */
export class Tally {
  readonly uses: TableUse[] = [];
  readonly unread: Stopped[] = [];

  use(
    { module, node }: Pick<At, "module" | "node">,
    table: string,
    does: TableUse["does"],
    parts?: readonly Part[],
  ): void {
    const line = lineAt(module.text, node.start);
    const use = { from: module.file, line, at: node.start, table, does };
    this.uses.push(parts === undefined ? use : { ...use, parts });
  }

  stop(
    { module, node }: Pick<At, "module" | "node">,
    text = said(node),
    lacks: Lack = "table",
  ): void {
    this.unread.push({ from: module.file, line: lineAt(module.text, node.start), text, lacks });
  }
}

/** Nodes of which no reader asks a thing: what stands in them is visited by itself. A quarter of a file's are such. */
const HOLDS_ONLY: ReadonlySet<string> = new Set<Node["type"]>([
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
  "VariableDeclaration",
]);

/** Walks each of these files with the names every place in it sees. */
export function visitEach(
  values: Values,
  modules: readonly Module[],
  visit: (at: At, around: readonly Node[]) => void,
): void {
  for (const module of modules) {
    walk(values.parser, module.program, module.top, (node, scope, around) => {
      if (!HOLDS_ONLY.has(node.type)) visit({ module, scope, node }, around);
    });
  }
}

/** The call a value is an argument of, whole or inside the literals it is written in. */
export interface Given {
  readonly call: Call;
  /** Which argument, from 1. */
  readonly argument: number;
  /** The keys that lead from the argument to the value; empty where it is the argument itself. */
  readonly keys: readonly string[];
}

/** What stands around a value once everything that hands it on unchanged is passed: `as`, `await`, a condition's side. */
export function standing(
  node: Node,
  around: readonly Node[],
): { readonly parent: Node | undefined; readonly child: Node; readonly depth: number } {
  let child = node;
  for (let depth = around.length - 1; depth >= 0; depth -= 1) {
    const parent = around[depth];
    if (parent === undefined) break;
    const passes =
      bare(parent) !== parent ||
      (parent.type === "ConditionalExpression" && parent.test !== child) ||
      (parent.type === "LogicalExpression" && (parent.operator !== "&&" || parent.right === child));
    if (!passes) return { parent, child, depth };
    child = parent;
  }
  return { parent: undefined, child, depth: -1 };
}

export function givenTo(node: Node, around: readonly Node[]): Given | undefined {
  const keys: string[] = [];
  let { parent, child, depth } = standing(node, around);
  for (;;) {
    switch (parent?.type) {
      case "CallExpression":
      case "NewExpression": {
        const argument = parent.arguments.findIndex((each) => each === child) + 1;
        return argument === 0 ? undefined : { call: parent, argument, keys: keys.toReversed() };
      }
      case "Property":
        if (parent.value !== child) return undefined;
        keys.push(keyOf(parent.key, parent.computed) ?? "");
        break;
      case "ObjectExpression":
      case "ArrayExpression":
      case "SpreadElement":
        break;
      default:
        return undefined;
    }
    ({ parent, child, depth } = standing(parent, around.slice(0, depth)));
  }
}

/** What the map says a function does with what it is given in one place; a write where any of its entries says so. */
export function helped(
  helpers: readonly Helper[],
  given: Given | undefined,
  at: At,
  what: "table" | "column" = "table",
): Helper["does"] | undefined {
  if (given === undefined) return undefined;
  const name = calledName(given.call.callee, at.scope);
  const entries = helpers.filter((helper) => {
    if (helper.name !== name) return false;
    const { table } = helper;
    if ("key" in table) {
      return what === "table" && given.keys.length === 1 && given.keys[0] === table.key;
    }
    const argument = "columnOf" in table ? table.columnOf : table.argument;
    const takes = "columnOf" in table ? "column" : "table";
    return takes === what && given.keys.length === 0 && argument === given.argument;
  });
  return entries.some(({ does }) => does === "write") ? "write" : entries[0]?.does;
}

/** `true`, `false`, `null`, `undefined`: the values that stand where a query's part is taken or left. */
export function isNothing(found: Found): boolean {
  return (
    ("at" in found && found.at.node.type === "Literal") ||
    ("global" in found && found.global === "undefined")
  );
}

/** Whether a relation's value takes the relation: `false` and `undefined` leave it. */
export const isTaken = (found: Found): boolean =>
  !isNothing(found) ||
  ("at" in found && found.at.node.type === "Literal" && found.at.node.value === true);

/** Whether an identifier only names something, or gives a name, and stands for no value here. */
export function names(node: Node, around: readonly Node[]): boolean {
  const parent = around.at(-1);
  switch (parent?.type) {
    case undefined:
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "VariableDeclarator":
      return parent.id === node;
    case "AssignmentPattern":
      return parent.left === node;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return parent.body !== node;
    case "ClassDeclaration":
    case "ClassExpression":
      return parent.id === node;
    case "Property":
      return around.at(-2)?.type === "ObjectPattern" || !isRead(node, parent);
    default:
      return !isRead(node, parent);
  }
}

/** Whether a declaration is one a TypeScript namespace hands out, under a name this reader does not follow. */
export const isInNamespace = (around: readonly Node[]): boolean =>
  around.at(-2)?.type === "ExportNamedDeclaration" && around.at(-3)?.type === "TSModuleBlock";

/** Whether a value goes to a plain name and nowhere else, so that each use of the name is met in its turn. */
export function isKeptAs(
  scope: Scope,
  parent: Node | undefined,
  child: Node,
  around: readonly Node[],
): boolean {
  if (parent?.type === "VariableDeclarator") {
    return parent.init === child && parent.id.type === "Identifier" && !isInNamespace(around);
  }
  return (
    parent?.type === "AssignmentExpression" &&
    parent.right === child &&
    parent.operator === "=" &&
    parent.left.type === "Identifier" &&
    scope.find(parent.left.name) !== undefined &&
    around.at(-1)?.type === "ExpressionStatement"
  );
}
