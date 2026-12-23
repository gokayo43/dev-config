/**
 * What the annotations of a program say an expression is, as far as they are
 * written out: which keys a value has, for a value whose own text is out of
 * sight, and what a function is given. No type is inferred.
 */
import type { Expression, Node } from "oxc-parser";

import { type At, boundNames, type Module } from "./facts.ts";
import {
  type Binding,
  type Class,
  isClass,
  isFunction,
  keyOf,
  type Scope,
  scopeWithin,
  unwrapped,
} from "./syntax.ts";
import type { Declared } from "./imports.ts";
import { heldBy, inOrder, type Named, placeOf, type Values } from "./values.ts";
import { type Asked, markOf, type Place, Question } from "./walk.ts";

/** A type, or a function, a class or an object that is its own, where it is written. */
export interface Typing {
  readonly type: Node;
  readonly module: Module;
  readonly scope: Scope;
  /** A name of a type that is declared elsewhere, which is given as well. */
  readonly isAlias?: true;
  /** What a type out of sight takes or is a part of, so that a value of it is not one of this. */
  readonly isHeld?: true;
  /** The type of each of a list. */
  readonly isListed?: true;
  /** For `typeof x` and for what a function answers: the value it is the type of. */
  readonly value?: At;
  /** For `F["key"]` and `Parameters<F>[n]` where the text does not hold it: `F`. */
  readonly of?: Typing;
}

/** The parameters a value may be called with, where a type or a function gives them. */
export interface Signature {
  readonly params: readonly Node[];
  readonly module: Module;
  readonly scope: Scope;
}

type On =
  | Typing
  | At
  | Named
  /** The type of a key of what `owner` is the type of. */
  | { readonly owner: On; readonly key: string };

/** Types that hold what their first argument holds, or part of it. */
const HOLDS_FIRST = new Set(
  "Partial Required Readonly NonNullable Pick Omit Exclude Extract Array ReadonlyArray Awaited Promise".split(
    " ",
  ),
);
const LISTS = new Set(["Array", "ReadonlyArray"]);
const PLAIN = new Set(["Date", "Buffer", "Uint8Array"]);
/** A row as a query answers with it: `Prisma.LoanGetPayload<{ select: … }>` holds the query it is of, and its value does not. */
const ROW = /GetPayload$/;
/** Types that say nothing of a value, whose own text may say more. */
const SAYS_NOTHING = new Set(["TSAnyKeyword", "TSUnknownKeyword", "TSNeverKeyword"]);
/** Types whose parts are no part of the value: what a function takes, what an object holds under a key. */
const OPAQUE = new Set([
  "TSFunctionType",
  "TSConstructorType",
  "TSTypeLiteral",
  "TSMethodSignature",
  "TSTypePredicate",
]);

export class Types {
  readonly #values: Values;
  readonly #shapes = new WeakMap<Module, ReadonlyMap<string, Node>>();
  readonly #question: Question<On, Typing>;

  constructor(values: Values) {
    this.#values = values;
    this.#question = new Question<On, Typing>(values.steps, {
      place: placeOfType,
      same: placeOfType,
      order: inOrder(({ type, module }) => [module.file, type.start, String(type.end)]),
      work: (on, asked) => {
        if ("type" in on) this.#type(on, asked);
        else if ("owner" in on) {
          asked.hear(on.owner, (each) => {
            if (isOwn(each)) for (const member of membersOf(each, on.key)) asked.pass(member);
          });
        } else if ("binding" in on) this.#name(on, asked);
        else this.#expression(on, asked);
      },
    });
  }

  /** Every type a value, a name or a type is said to be: each of a union, and what an alias, a `typeof` or a wrapper stands for. */
  of(on: Typing | At | Named): readonly Typing[] {
    return this.#question.ask(on);
  }

  /** The type of one key of a value of these types. */
  member(typings: readonly Typing[], key: string): readonly Typing[] {
    return typings
      .filter(isOwn)
      .flatMap((each) => membersOf(each, key))
      .flatMap((each) => this.#question.ask(each));
  }

  /** Every key a value may have; none given back where the text does not say. */
  keys(on: Typing | At | Named): ReadonlySet<string> | undefined {
    const own = this.of(on).filter(isOwn);
    const known = own.map(keysOf).filter((each) => each !== undefined);
    return own.length > 0 && known.length === own.length
      ? new Set(known.flatMap((each) => [...each]))
      : undefined;
  }

  /** How a value may be called, as its types say. */
  signatures(on: Typing | At | Named): readonly Signature[] {
    return this.of(on).filter(isOwn).flatMap(signaturesOf);
  }

  #expression(at: At, { hear, pass, tell }: Asked<On, Typing>): void {
    const { node: written } = at;
    if (isCast(written)) {
      const type = written.typeAnnotation;
      const isConst =
        type.type === "TSTypeReference" &&
        type.typeName.type === "Identifier" &&
        type.typeName.name === "const";
      if (!isConst && !SAYS_NOTHING.has(type.type)) pass({ ...typingOf(at), type });
    }
    const inner = unwrapped(written);
    if (inner !== undefined) {
      pass({ ...at, node: inner });
      return;
    }
    const annotated = this.#values.names(at).filter(({ binding }) => isAnnotated(binding));
    for (const each of annotated) pass(each);
    if (annotated.length > 0) return;
    for (const found of this.#values.each(at)) {
      if ("binding" in found) pass(found);
      if (!("at" in found)) continue;
      const { node } = found.at;
      if (isFunction(node) || isClass(node) || node.type === "ObjectExpression") {
        tell({ ...typingOf(found.at), type: node });
      } else if (node.type === "MemberExpression") {
        const key = keyOf(node.property, node.computed);
        if (key !== undefined) pass({ owner: { ...found.at, node: node.object }, key });
      } else if (node.type === "CallExpression" || node.type === "NewExpression") {
        hear({ ...found.at, node: node.callee }, (made) => {
          const answer = node.type === "NewExpression" ? undefined : answerOf(made);
          if (answer !== undefined) pass(answer);
          else if (node.type === "NewExpression" && isClass(made.type)) pass(made);
        });
      }
    }
  }

  /** The type a name was annotated with, its own or that of the pattern it was taken out of; else what it is taken of. */
  #name({ binding, module }: Named, { pass }: Asked<On, Typing>): void {
    const { type, within, path = [], node, value, scope } = binding;
    const along = (on: On): void => {
      pass(path.reduce<On>((owner, key) => ({ owner, key }), on));
    };
    if (type !== undefined) pass({ type, module, scope });
    else if (node !== undefined) pass({ type: node, module, scope });
    else if (within !== undefined && binding.path !== undefined) {
      along({ type: within, module, scope });
    } else if (value !== undefined && path.length > 0) along({ module, scope, node: value });
  }

  #type(on: Typing, asked: Asked<On, Typing>): void {
    const { type, module, scope } = on;
    const { tell, pass } = asked;
    const again = (each: Node, more: Partial<Typing> = {}): void => {
      pass({ ...on, type: each, ...more });
    };
    switch (type.type) {
      case "TSParenthesizedType":
        again(type.typeAnnotation);
        return;
      case "TSTypeOperator":
        if (type.operator === "readonly") again(type.typeAnnotation);
        else tell(on);
        return;
      case "TSUnionType":
      case "TSIntersectionType":
        for (const each of type.types) again(each);
        return;
      case "TSArrayType":
        again(type.elementType, { isListed: true });
        return;
      case "TSInterfaceDeclaration":
        tell(on);
        for (const each of type.extends) this.#named(on, each, each.expression, asked);
        return;
      case "ClassDeclaration":
      case "ClassExpression":
        tell(on);
        if (type.superClass === null) return;
        for (const each of this.#values.each({ module, scope, node: type.superClass })) {
          if ("at" in each && isClass(each.at.node)) {
            pass({ ...typingOf(each.at), type: each.at.node });
          }
        }
        return;
      case "TSTypeReference":
        this.#named(on, type, type.typeName, asked);
        return;
      case "TSTypeQuery": {
        const node = expressionOf(type.exprName);
        if (node === undefined) {
          tell(on);
          return;
        }
        const value = { module, scope, node };
        tell({ ...on, value });
        this.#said(on, value, asked);
        return;
      }
      case "TSIndexedAccessType":
        this.#indexed(on, type.objectType, type.indexType, asked);
        return;
      default:
        tell(on);
        if (isFunction(type) || type.type === "ObjectExpression" || OPAQUE.has(type.type)) return;
        for (const each of this.#values.parser.childrenOf(type)) again(each, { isHeld: true });
    }
  }

  /** What another place is said to be, standing where `on` stands. */
  #said({ isHeld, isListed }: Typing, value: On, { hear, tell }: Asked<On, Typing>): void {
    hear(value, (each) => {
      tell({ ...each, ...(isHeld && { isHeld }), ...(isListed && { isListed }) });
    });
  }

  /** What a name of a type stands for: its declaration in this file or another, or one of TypeScript's own. */
  #named(
    on: Typing,
    { typeArguments }: Extract<Node, { type: "TSTypeReference" | "TSInterfaceHeritage" }>,
    written: Node,
    asked: Asked<On, Typing>,
  ): void {
    const { tell, pass, hear } = asked;
    const { module } = on;
    const name = written.type === "Identifier" ? written.name : "";
    const isRow = written.type === "TSQualifiedName" && ROW.test(written.right.name);
    const taken = isRow ? [] : (typeArguments?.params ?? []);
    const [first] = taken;
    const declared = this.declared(module, written);
    if (declared !== undefined) {
      tell({ ...on, isAlias: true });
      pass({ ...on, ...declared });
    } else if (first !== undefined && HOLDS_FIRST.has(name)) {
      pass({ ...on, type: first, ...(LISTS.has(name) && { isListed: true }) });
      return;
    } else if (first !== undefined && name === "ReturnType") {
      hear({ type: first, module, scope: on.scope }, (fn) => {
        const answer = answerOf(fn);
        if (answer !== undefined) pass({ ...on, ...answer });
        else if (isFunction(fn.type)) {
          for (const value of this.#values.returned({ ...typingOf(fn), node: fn.type })) {
            tell({ ...on, value });
            this.#said(on, value, asked);
          }
        } else if (isOwn(fn)) tell({ ...on, of: fn });
      });
      return;
    } else tell(on);
    for (const each of taken) pass({ ...on, type: each, isHeld: true });
  }

  /** `Parameters<F>[0]`, `Loan["book"]`, `Loans[number]`. */
  #indexed(on: Typing, object: Node, index: Node, asked: Asked<On, Typing>): void {
    const { tell, pass, hear } = asked;
    const { module, scope } = on;
    const literal = index.type === "TSLiteralType" ? index.literal : index;
    const at = literal.type === "Literal" ? literal.value : undefined;
    const isParameters =
      object.type === "TSTypeReference" &&
      object.typeName.type === "Identifier" &&
      object.typeName.name === "Parameters";
    const [fn] = isParameters ? (object.typeArguments?.params ?? []) : [];
    if (fn !== undefined && typeof at === "number") {
      hear({ type: fn, module, scope }, (each) => {
        if (!isOwn(each)) return;
        const [signature] = signaturesOf(each);
        const type = signature === undefined ? undefined : annotationAt(signature.params, at);
        if (type !== undefined) pass({ ...on, type, module: each.module, scope: each.scope });
        else tell({ ...on, of: each });
      });
    } else if (typeof at === "string") {
      hear({ type: object, module, scope }, (each) => {
        const members = isOwn(each) ? membersOf(each, at) : [];
        for (const member of members) this.#said(on, member, asked);
        if (members.length === 0) tell({ ...on, of: each });
      });
    } else pass({ ...on, type: object });
  }

  /** The declaration of a type's name: an alias's type, an interface or a class, in this file or the one it is imported from. */
  declared(module: Module, name: Node): Typing | undefined {
    const [owner, member] =
      name.type === "TSQualifiedName" ? [name.left, name.right.name] : [name, undefined];
    if (owner.type !== "Identifier") return undefined;
    const from = module.top.names.get(owner.name)?.from;
    if (from === undefined) {
      const type = member === undefined ? this.#shapesOf(module).get(owner.name) : undefined;
      return type === undefined ? undefined : { type, module, scope: module.top };
    }
    if (member !== undefined && from.name !== "*") return undefined;
    return this.exported(
      this.#values.graph.taken(module.file, from.specifier, member ?? from.name),
    );
  }

  /** The type an exported name stands for, where it is declared. */
  exported(at: Declared | undefined): Typing | undefined {
    const module = at !== undefined && "file" in at ? this.#values.module(at.file) : undefined;
    const type =
      at === undefined || module === undefined ? undefined : this.#shapesOf(module).get(at.name);
    return type === undefined || module === undefined
      ? undefined
      : { type, module, scope: module.top };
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

/** Whether a type is one a value has, and no name of it or part of another. */
const isOwn = ({ isAlias, isHeld }: Typing): boolean => isAlias !== true && isHeld !== true;

const typingOf = ({ module, scope }: Pick<Typing, "module" | "scope">): Omit<Typing, "type"> => ({
  module,
  scope,
});

/** What tells an expression apart where its type counts: a cast says of a value what the value alone does not. */
export const placeWritten = (at: At): Place =>
  unwrapped(at.node) === undefined ? placeOf(at) : at.node;

function placeOfType(on: On): Place {
  if ("owner" in on) return `${markOf(placeOfType(on.owner))}/${on.key}`;
  // A name is asked what it is annotated with, and where it stands also what it comes to.
  if ("binding" in on) return `name ${markOf(on.binding)}`;
  if (!("type" in on)) return placeWritten(on);
  const { type, isAlias, isHeld, isListed, of, value } = on;
  const isPlain = [isAlias, isHeld, isListed, of, value].every((each) => each === undefined);
  if (isPlain) return type;
  const flags = [isAlias, isHeld, isListed].map((each) => (each === true ? 1 : 0)).join("");
  const of_ = of === undefined ? "" : markOf(placeOfType(of));
  return `${markOf(type)}:${flags}:${of_}:${value === undefined ? "" : markOf(placeOf(value))}`;
}

type Cast = Extract<Node, { type: "TSAsExpression" | "TSSatisfiesExpression" | "TSTypeAssertion" }>;

const isCast = (node: Node): node is Cast =>
  node.type === "TSAsExpression" ||
  node.type === "TSSatisfiesExpression" ||
  node.type === "TSTypeAssertion";

const isAnnotated = ({ type, within, path }: Binding): boolean =>
  type !== undefined || (within !== undefined && path !== undefined);

const isExpression = (node: Node): node is Expression =>
  node.type === "Identifier" || node.type === "MemberExpression" || node.type === "ThisExpression";

const EXPRESSIONS = new WeakMap<Node, Node>();

/** The value `typeof` names, as an expression would spell it. */
function expressionOf(name: Node): Node | undefined {
  if (name.type === "Identifier" || name.type === "ThisExpression") return name;
  if (name.type !== "TSQualifiedName") return undefined;
  const known = EXPRESSIONS.get(name);
  if (known !== undefined) return known;
  const { left, right: property, start, end } = name;
  const object = expressionOf(left);
  if (object === undefined || !isExpression(object)) return undefined;
  const type = "MemberExpression";
  const made: Node = { type, object, property, computed: false, optional: false, start, end };
  EXPRESSIONS.set(name, made);
  return made;
}

/** What a type or a class names the members of a value in. */
function shapeOf(type: Node): readonly Node[] {
  if (type.type === "TSTypeLiteral") return type.members;
  return type.type === "TSInterfaceDeclaration" ? type.body.body : [];
}

function keysOf({ type, module }: Typing): ReadonlySet<string> | undefined {
  switch (type.type) {
    case "TSAnyKeyword":
    case "TSUnknownKeyword":
    case "TSObjectKeyword":
      return undefined;
    case "TSLiteralType":
    case "TSTemplateLiteralType":
    case "TSTypeOperator":
      return new Set();
    case "TSTypeLiteral":
    case "TSInterfaceDeclaration": {
      const keys = shapeOf(type).map((each) =>
        each.type === "TSPropertySignature" || each.type === "TSMethodSignature"
          ? keyOf(each.key, each.computed)
          : undefined,
      );
      const known = keys.filter((each) => each !== undefined);
      return known.length === keys.length ? new Set(known) : undefined;
    }
    case "TSTypeReference": {
      if (type.typeName.type !== "Identifier") return undefined;
      const { name } = type.typeName;
      // Prisma exports its models' rows and its enums by name, and neither holds a relation.
      const isRow = module.top.names.get(name)?.from?.specifier === "@prisma/client";
      return PLAIN.has(name) || isRow ? new Set() : undefined;
    }
    default:
      return /^TS\w+Keyword$/.test(type.type) ? new Set() : undefined;
  }
}

function membersOf(typing: Typing, key: string): readonly On[] {
  const { type, module, scope } = typing;
  const at = { module, scope };
  if (isClass(type)) return ofClass(type, at, key);
  if (type.type === "ObjectExpression") {
    return heldBy({ ...at, node: type }).flatMap((each) => (each.key === key ? [each.at] : []));
  }
  return shapeOf(type).flatMap((each): On[] => {
    if (each.type !== "TSMethodSignature" && each.type !== "TSPropertySignature") return [];
    if (keyOf(each.key, each.computed) !== key) return [];
    if (each.type === "TSMethodSignature" && each.kind === "method") return [{ ...at, type: each }];
    const annotation = each.type === "TSPropertySignature" ? each.typeAnnotation : each.returnType;
    return annotation === null ? [] : [{ ...at, type: annotation.typeAnnotation }];
  });
}

/** What a class says a member of its own is: a property, a method, or a parameter its constructor keeps. */
function ofClass(node: Class, at: Omit<At, "node">, key: string): On[] {
  const inner = { ...at, scope: scopeWithin(node, at.scope) };
  return node.body.body.flatMap((each): On[] => {
    if (each.type === "MethodDefinition" && each.kind === "constructor") {
      return each.value.params.flatMap((param): On[] => {
        const type = param.type === "TSParameterProperty" ? annotationOf(param) : undefined;
        const [name] = param.type === "TSParameterProperty" ? boundNames(param.parameter) : [];
        return name === key && type !== undefined ? [{ ...inner, type }] : [];
      });
    }
    if (each.type === "StaticBlock" || each.type === "TSIndexSignature") return [];
    if (keyOf(each.key, each.computed) !== key) return [];
    if ("kind" in each) {
      const type = each.kind === "get" ? each.value.returnType?.typeAnnotation : each.value;
      return type === undefined ? [] : [{ ...inner, type }];
    }
    const type = each.typeAnnotation?.typeAnnotation;
    if (type !== undefined) return [{ ...inner, type }];
    return each.value === null ? [] : [{ ...inner, node: each.value }];
  });
}

/** How a value of one type may be called. */
function signaturesOf({ type, module, scope, isListed }: Typing): readonly Signature[] {
  if (isListed === true) return [];
  return [type, ...shapeOf(type)].flatMap((each) =>
    isFunction(each) ||
    each.type === "TSFunctionType" ||
    each.type === "TSCallSignatureDeclaration" ||
    (each.type === "TSMethodSignature" && each === type)
      ? [{ params: each.params, module, scope }]
      : [],
  );
}

/** What a call of a function is said to answer with. */
function answerOf({ type, module, scope }: Typing): Typing | undefined {
  const isCalled =
    isFunction(type) || type.type === "TSFunctionType" || type.type === "TSMethodSignature";
  const answer = isCalled ? type.returnType?.typeAnnotation : undefined;
  return answer === undefined ? undefined : { type: answer, module, scope };
}

/** The type one parameter of a function is annotated with; of the last of a rest, that of the list. */
export function annotationAt(params: readonly Node[], index: number): Node | undefined {
  const last = params.at(-1);
  const param = params[index] ?? (last?.type === "RestElement" ? last : undefined);
  return param === undefined ? undefined : annotationOf(param);
}

function annotationOf(param: Node): Node | undefined {
  if (param.type === "TSParameterProperty") return annotationOf(param.parameter);
  const named = param.type === "AssignmentPattern" ? param.left : param;
  const type = "typeAnnotation" in named ? named.typeAnnotation : undefined;
  return type?.type === "TSTypeAnnotation" ? type.typeAnnotation : undefined;
}
