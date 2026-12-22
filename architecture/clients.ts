/**
 * Whether an expression is a database's client: by the value it comes to, then
 * by its annotation, and by its name only where neither says.
 */
import type { Node } from "oxc-parser";

import { type At, boundNames, type Module } from "./facts.ts";
import { bare, calledName, type Binding, isFunction, keyOf, scopeWithin } from "./syntax.ts";
import type { Types, Typing } from "./types.ts";
import type { Found } from "./answers.ts";
import type { Values } from "./values.ts";

const NAMES = "prisma|tx|trx|db|database|client|orm";
const CLIENT = new RegExp(`^(?:get|use|create|make)?(?:${NAMES})$`, "i");
/** What runs SQL and holds no table: a pool, or one connection of it. */
const RUNNER = new RegExp(`^(?:get|use|create|make)?(?:${NAMES}|pool|conn|connection)$`, "i");
const CLIENT_TYPE = /(?:Prisma|Transaction|Tx|Db)\w*Client\b|\bMySql\w*(?:Database|Transaction)\b/;
const RUNNER_TYPE = /\b(?:Pool|Connection)\b|\bPoolConnection\b/;

/** Whether a name is one a client goes by where nothing else tells. */
export const isClientName = (name: string): boolean => CLIENT.test(name);

/** What is asked for: a client that offers the tables, or anything that runs SQL. */
type Wanted = "client" | "runner";

export class Clients {
  readonly #values: Values;
  readonly #types: Types;
  /** What the first parameter of every function a `$transaction` calls binds: the client, or what is taken out of it. */
  readonly #handed = new Set<Binding>();

  constructor(values: Values, types: Types, modules: readonly Module[]) {
    this.#values = values;
    this.#types = types;
    for (const module of modules) {
      for (const each of module.transactions) {
        const found = values.follow({ module, ...each });
        if (!("at" in found) || !isFunction(found.at.node)) continue;
        const [first] = found.at.node.params;
        const names = first === undefined ? [] : boundNames(first);
        for (const name of names) {
          const binding = scopeWithin(found.at.node, found.at.scope).find(name);
          if (binding !== undefined) this.#handed.add(binding);
        }
      }
    }
  }

  is(at: At, wanted: Wanted = "client", depth = 0): boolean {
    return (
      depth < DEEPEST && this.#values.each(at).some((found) => this.#says(found, at, wanted, depth))
    );
  }

  /** Whether a name was taken out of a client: `const { loan } = prisma`, `async ({ loan }) => …`. */
  holds(binding: Binding, module: Module): boolean {
    const { path, scope, value, within } = binding;
    const owner = path?.at(-2);
    if (owner !== undefined && CLIENT.test(owner)) return true;
    if (path?.length !== 1) return false;
    if (value !== undefined && this.is({ module, scope, node: value })) return true;
    if (this.#handed.has(binding)) return true;
    return within !== undefined && this.#typed({ type: within, module }, "client") === true;
  }

  #says(found: Found, asked: At, wanted: Wanted, depth: number): boolean {
    const isNamed = (name: string | undefined): boolean =>
      (wanted === "client" ? CLIENT : RUNNER).test(name ?? "");
    if ("whole" in found) return false;
    if ("package" in found || "global" in found) return isNamed(nameOf(asked.node));
    if ("binding" in found) {
      const { binding, module } = found;
      if (this.#handed.has(binding) && binding.path?.length !== 1) return true;
      if (binding.isRest === true && binding.value !== undefined) {
        return this.is({ module, scope: binding.scope, node: binding.value }, wanted, depth + 1);
      }
      const typing = this.#types.ofName(binding, module);
      return this.#typed(typing, wanted) ?? isNamed(binding.path?.at(-1) ?? binding.name);
    }
    const { node } = found.at;
    if (node.type === "NewExpression") {
      return this.#isClass({ ...found.at, node: node.callee }, depth);
    }
    if (node.type === "MemberExpression") {
      return this.#typed(this.#types.of(found.at), wanted) ?? isNamed(nameOf(node));
    }
    return (
      node.type === "CallExpression" &&
      this.#answers({ ...found.at, node: node.callee }, wanted, depth)
    );
  }

  /** Whether a call of `callee` answers with a client. */
  #answers(callee: At, wanted: Wanted, depth: number): boolean {
    const node = bare(callee.node);
    if (node.type === "MemberExpression" && keyOf(node.property, node.computed) === "$extends") {
      return this.is({ ...callee, node: node.object }, wanted, depth + 1);
    }
    const found = this.#values.follow(callee);
    if ("package" in found && found.name === "drizzle") return true;
    const answers = "at" in found ? this.#values.returned(found.at) : [];
    if (answers.length > 0) return answers.some((answer) => this.is(answer, wanted, depth + 1));
    return (wanted === "client" ? CLIENT : RUNNER).test(calledName(node, callee.scope) ?? "");
  }

  #isClass(at: At, depth: number): boolean {
    if (depth > DEEPEST) return false;
    return this.#values.each(at).some((found) => {
      if ("package" in found) return found.name.endsWith("PrismaClient");
      // A client that is generated is in no file git tracks, so its name is all there is.
      if ("global" in found) return found.global.endsWith("PrismaClient");
      if (!("at" in found) || !("superClass" in found.at.node)) return false;
      const { superClass } = found.at.node;
      return superClass !== null && this.#isClass({ ...found.at, node: superClass }, depth + 1);
    });
  }

  /** What an annotation says; nothing where it names a type out of sight. */
  #typed(typing: Typing | undefined, wanted: Wanted, depth = 0): boolean | undefined {
    if (typing === undefined || depth > DEEPEST) return undefined;
    const { type, module } = typing;
    const text = module.text.slice(type.start, headOf(type));
    if (CLIENT_TYPE.test(text) || (wanted === "runner" && RUNNER_TYPE.test(text))) return true;
    if (type.type === "TSTypeReference" && type.typeName.type === "Identifier") {
      const declared = this.#types.declared(module, type.typeName.name);
      return this.#typed(declared, wanted, depth + 1);
    }
    if (type.type === "TSUnionType") {
      const sides = type.types.map((each) =>
        this.#typed({ type: each, module }, wanted, depth + 1),
      );
      if (sides.includes(true)) return true;
      return sides.every((each) => each === false) ? false : undefined;
    }
    return KNOWN.test(type.type) ? false : undefined;
  }
}

const DEEPEST = 8;

/** Types that say what a value holds, so that a value of one is no client by its name. */
const KNOWN =
  /^(?:TS(?:String|Number|Boolean|Null|Undefined|Void|BigInt|Symbol|Never)Keyword|TSLiteralType|TSArrayType|TSTypeLiteral|TSInterfaceDeclaration|Class\w+)$/;

/** Where what a type says of itself ends: a class or an interface before its members. */
const headOf = (type: Node): number =>
  type.type === "TSInterfaceDeclaration" ||
  type.type === "ClassDeclaration" ||
  type.type === "ClassExpression"
    ? type.body.start
    : type.end;

function nameOf(written: Node): string | undefined {
  const node = bare(written);
  if (node.type === "Identifier") return node.name;
  return node.type === "MemberExpression" ? keyOf(node.property, node.computed) : undefined;
}
