/**
 * What the annotations of a program say an expression is, as far as they are
 * written out: which keys a value has, for a value whose own text is out of
 * sight. No type is inferred.
 */
import type { Node } from "oxc-parser";

import type { Graph } from "./architecture-imports.ts";
import { bare, keyOf } from "./architecture-syntax.ts";
import type { At, Module, Values } from "./architecture-values.ts";

/** A type, in the file that writes it. */
export interface Typing {
  readonly type: Node;
  readonly module: Module;
}

/** Types that hold what their first argument holds, or part of it. */
const HOLDS_FIRST = new Set(
  "Partial Required Readonly NonNullable Pick Omit Exclude Extract Array ReadonlyArray".split(" "),
);
const PLAIN = new Set(["Date", "Buffer", "Uint8Array"]);
const DEEPEST = 12;

export class Types {
  readonly #values: Values;
  readonly #graph: Graph;

  constructor(values: Values, graph: Graph) {
    this.#values = values;
    this.#graph = graph;
  }

  /** The type an expression was annotated with, or a member of one. */
  of({ node: written, ...at }: At): Typing | undefined {
    const node = bare(written);
    if (node.type === "MemberExpression") {
      const owner = this.of({ ...at, node: node.object });
      const key = keyOf(node.property, node.computed);
      return owner === undefined || key === undefined ? undefined : this.#member(owner, key);
    }
    const binding = node.type === "Identifier" ? at.scope.find(node.name) : undefined;
    if (binding?.type === undefined) return undefined;
    return { type: binding.type, module: at.module };
  }

  /** Every key a value of a type may have; none given back where the type does not say. */
  keys({ type, module }: Typing, depth = 0): ReadonlySet<string> | undefined {
    const inner = (each: Node): ReadonlySet<string> | undefined =>
      this.keys({ type: each, module }, depth + 1);
    if (depth > DEEPEST) return undefined;
    if (/^TS\w+Keyword$/.test(type.type)) {
      return ["TSAnyKeyword", "TSUnknownKeyword", "TSObjectKeyword"].includes(type.type)
        ? undefined
        : new Set();
    }
    switch (type.type) {
      case "TSLiteralType":
      case "TSTemplateLiteralType":
        return new Set();
      case "TSArrayType":
        return inner(type.elementType);
      case "TSParenthesizedType":
      case "TSTypeOperator":
        return inner(type.typeAnnotation);
      case "TSUnionType":
      case "TSIntersectionType":
        return together(type.types.map(inner));
      case "TSTypeLiteral":
        return keysOf(type.members);
      case "TSInterfaceDeclaration":
        return together([
          keysOf(type.body.body),
          ...type.extends.map((each) => this.#named(each.expression, undefined, module, depth)),
        ]);
      case "TSTypeReference":
        return this.#named(type.typeName, type.typeArguments?.params[0], module, depth);
      default:
        return undefined;
    }
  }

  #named(
    name: Node,
    first: Node | undefined,
    module: Module,
    depth: number,
  ): ReadonlySet<string> | undefined {
    if (name.type !== "Identifier") return undefined;
    const declared = this.declared(module, name.name);
    if (declared !== undefined) return this.keys(declared, depth + 1);
    if (HOLDS_FIRST.has(name.name)) {
      return first === undefined ? undefined : this.keys({ type: first, module }, depth + 1);
    }
    // Prisma exports its models' rows and its enums by name, and neither holds a relation.
    const isRow = module.top.names.get(name.name)?.from?.specifier === "@prisma/client";
    return PLAIN.has(name.name) || isRow ? new Set() : undefined;
  }

  #member({ type, module }: Typing, key: string, depth = 0): Typing | undefined {
    const inner = (each: Node): Typing | undefined =>
      this.#member({ type: each, module }, key, depth + 1);
    if (depth > DEEPEST) return undefined;
    switch (type.type) {
      case "TSParenthesizedType":
      case "TSTypeOperator":
        return inner(type.typeAnnotation);
      case "TSUnionType":
      case "TSIntersectionType": {
        const found = type.types.map(inner).filter((each) => each !== undefined);
        return found.length === 1 ? found[0] : undefined;
      }
      case "TSTypeLiteral":
        return typed(type.members, key, module);
      case "TSInterfaceDeclaration":
        return typed(type.body.body, key, module);
      case "TSTypeReference": {
        if (type.typeName.type !== "Identifier") return undefined;
        const declared = this.declared(module, type.typeName.name);
        if (declared !== undefined) return this.#member(declared, key, depth + 1);
        const first = type.typeArguments?.params[0];
        return first !== undefined && HOLDS_FIRST.has(type.typeName.name)
          ? inner(first)
          : undefined;
      }
      default:
        return undefined;
    }
  }

  /** What a name of a type stands for: an alias's type, or an interface, in this file or the one it is imported from. */
  declared(module: Module, name: string): Typing | undefined {
    const from = module.top.names.get(name)?.from;
    if (from !== undefined) {
      const file = this.#values.fileOf(module.file, from.specifier);
      const at = file === undefined ? undefined : this.#graph.declaring(file, from.name);
      const there = at === undefined ? undefined : this.#values.module(at.file);
      return there === undefined || at === undefined || there === module
        ? undefined
        : this.declared(there, at.name);
    }
    for (const statement of module.program.body) {
      const each =
        statement.type === "ExportNamedDeclaration" && statement.declaration !== null
          ? statement.declaration
          : statement;
      if (each.type === "TSTypeAliasDeclaration" && each.id.name === name) {
        return { type: each.typeAnnotation, module };
      }
      if (each.type === "TSInterfaceDeclaration" && each.id.name === name) {
        return { type: each, module };
      }
    }
    return undefined;
  }
}

function together(
  sets: readonly (ReadonlySet<string> | undefined)[],
): ReadonlySet<string> | undefined {
  const known = sets.filter((each) => each !== undefined);
  return known.length === sets.length ? new Set(known.flatMap((each) => [...each])) : undefined;
}

function keysOf(members: readonly Node[]): ReadonlySet<string> | undefined {
  const keys = members.map((each) =>
    each.type === "TSPropertySignature" || each.type === "TSMethodSignature"
      ? keyOf(each.key, each.computed)
      : undefined,
  );
  const known = keys.filter((each) => each !== undefined);
  return known.length === keys.length ? new Set(known) : undefined;
}

function typed(members: readonly Node[], key: string, module: Module): Typing | undefined {
  for (const each of members) {
    if (each.type !== "TSPropertySignature" || keyOf(each.key, each.computed) !== key) continue;
    const type = each.typeAnnotation?.typeAnnotation;
    return type === undefined ? undefined : { type, module };
  }
  return undefined;
}
