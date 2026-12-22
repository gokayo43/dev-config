/**
 * What the annotations of a program say an expression is, as far as they are
 * written out: which keys a value has, for a value whose own text is out of
 * sight. No type is inferred.
 */
import type { Node } from "oxc-parser";

import type { At, Module } from "./facts.ts";
import { bare, type Binding, type Class, keyOf } from "./syntax.ts";
import type { Values } from "./values.ts";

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
  readonly #shapes = new WeakMap<Module, ReadonlyMap<string, Node>>();

  constructor(values: Values) {
    this.#values = values;
  }

  /** The type an expression was annotated with, or a member of one. */
  of({ node: written, ...at }: At): Typing | undefined {
    const node = bare(written);
    if (node.type === "MemberExpression") {
      const owner = this.of({ ...at, node: node.object });
      const key = keyOf(node.property, node.computed);
      return owner === undefined || key === undefined ? undefined : this.member(owner, key);
    }
    const name = node.type === "ThisExpression" ? "this" : undefined;
    const binding = at.scope.find(node.type === "Identifier" ? node.name : (name ?? ""));
    return binding === undefined ? undefined : this.ofName(binding, at.module);
  }

  /** The type a name was annotated with, its own or that of the pattern it was taken out of. */
  ofName({ type, within, path, kind, node }: Binding, module: Module): Typing | undefined {
    if (type !== undefined) return { type, module };
    if (kind === "class" && node !== undefined) return { type: node, module };
    if (within === undefined || path === undefined) return undefined;
    let typing: Typing | undefined = { type: within, module };
    for (const key of path) typing = typing && this.member(typing, key);
    return typing;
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

  /** The type of a key of a value of this type; a method is its own. */
  member({ type, module }: Typing, key: string, depth = 0): Typing | undefined {
    const inner = (each: Node): Typing | undefined =>
      this.member({ type: each, module }, key, depth + 1);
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
      case "ClassDeclaration":
      case "ClassExpression":
        return ofClass(type, key, module);
      case "TSTypeReference": {
        if (type.typeName.type !== "Identifier") return undefined;
        const declared = this.declared(module, type.typeName.name);
        if (declared !== undefined) return this.member(declared, key, depth + 1);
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
      const at = this.#values.graph.taken(module.file, from.specifier, from.name);
      const there = at !== undefined && "file" in at ? this.#values.module(at.file) : undefined;
      return there === undefined || at === undefined || there === module
        ? undefined
        : this.declared(there, at.name);
    }
    const shape = this.#shapesOf(module).get(name);
    return shape === undefined ? undefined : { type: shape, module };
  }

  /** The type each name of a file stands for. */
  #shapesOf(module: Module): ReadonlyMap<string, Node> {
    const known = this.#shapes.get(module);
    if (known !== undefined) return known;
    const shapes = new Map<string, Node>();
    for (const statement of module.program.body) {
      const each =
        statement.type === "ExportNamedDeclaration" && statement.declaration !== null
          ? statement.declaration
          : statement;
      if (each.type === "TSTypeAliasDeclaration") shapes.set(each.id.name, each.typeAnnotation);
      else if (each.type === "TSInterfaceDeclaration") shapes.set(each.id.name, each);
      else if (each.type === "ClassDeclaration" && each.id !== null) shapes.set(each.id.name, each);
    }
    this.#shapes.set(module, shapes);
    return shapes;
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
    if (each.type === "TSMethodSignature" && keyOf(each.key, each.computed) === key) {
      return { type: each, module };
    }
    if (each.type !== "TSPropertySignature" || keyOf(each.key, each.computed) !== key) continue;
    const type = each.typeAnnotation?.typeAnnotation;
    return type === undefined ? undefined : { type, module };
  }
  return undefined;
}

/** What a class says a member of its own is: a property's annotation, a method, or a parameter its constructor keeps. */
function ofClass(node: Class, key: string, module: Module): Typing | undefined {
  for (const each of node.body.body) {
    if (each.type === "MethodDefinition" && each.kind === "constructor") {
      for (const param of each.value.params) {
        const held = param.type === "TSParameterProperty" ? param.parameter : undefined;
        const named = held?.type === "AssignmentPattern" ? held.left : held;
        if (named?.type !== "Identifier" || named.name !== key) continue;
        const type = named.typeAnnotation?.typeAnnotation;
        return type === undefined ? undefined : { type, module };
      }
    } else if (each.type === "MethodDefinition" && keyOf(each.key, each.computed) === key) {
      return { type: each.value, module };
    } else if (each.type === "PropertyDefinition" && keyOf(each.key, each.computed) === key) {
      const type = each.typeAnnotation?.typeAnnotation;
      return type === undefined ? undefined : { type, module };
    }
  }
  return undefined;
}
