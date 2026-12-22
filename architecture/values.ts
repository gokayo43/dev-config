/**
 * What an expression comes to, as far as the text says: names are followed
 * through constants, destructuring, object literals and imports to the
 * expression they stand for, in whichever file that is.
 */
import type { Node, Program } from "oxc-parser";

import { type Exports, exportsOf } from "./facts.ts";
import type { Resolve } from "./imports.ts";
import {
  bare,
  type Binding,
  isFunction,
  keyOf,
  type Parser,
  type Scope,
  scopeWithin,
  topScope,
} from "./syntax.ts";

/** One file held open while tables are read. */
export interface Module {
  readonly file: string;
  readonly text: string;
  readonly program: Program;
  readonly top: Scope;
  readonly exports: Exports;
}

/** An expression in its file, with the names it sees. */
export interface At {
  readonly module: Module;
  readonly scope: Scope;
  readonly node: Node;
}

/** What following an expression ends at. */
export type Found =
  /** An expression that is no name: a literal, a call, a function. */
  | { readonly at: At }
  /** The whole of a file of the repository. */
  | { readonly whole: string }
  /** A name of a package, `*` for the whole of it, `sql.raw` for a member of a name. */
  | { readonly package: string; readonly name: string }
  /** A name whose value the text does not say: a parameter, a `let`. */
  | { readonly binding: Binding; readonly module: Module }
  /** A name nothing in the file binds. */
  | { readonly global: string };

export class Values {
  readonly parser: Parser;
  readonly #open = new Map<string, Module | undefined>();
  readonly #resolve: Resolve;
  readonly #read: (file: string) => string | undefined;

  constructor(parser: Parser, resolve: Resolve, read: (file: string) => string | undefined) {
    this.parser = parser;
    this.#resolve = resolve;
    this.#read = read;
  }

  module(file: string): Module | undefined {
    if (this.#open.has(file)) return this.#open.get(file);
    const text = this.#read(file);
    const program = text === undefined ? undefined : this.parser.parse(file, text);
    let opened: Module | undefined;
    if (text !== undefined && program !== undefined) {
      const top = topScope(program);
      opened = { file, text, program, top, exports: exportsOf(program, top) };
    }
    this.#open.set(file, opened);
    return opened;
  }

  /** The file a specifier lands on, where it is one of the repository's. */
  fileOf(from: string, specifier: string): string | undefined {
    const to = this.#resolve(from, specifier);
    return "file" in to ? to.file : undefined;
  }

  /** What `node` comes to. */
  follow(at: At, through: readonly Node[] = []): Found {
    const node = bare(at.node);
    const here: At = { ...at, node };
    if (through.includes(node)) return { at: here };
    const next = [...through, node];
    switch (node.type) {
      case "Identifier": {
        const binding = at.scope.find(node.name);
        return binding === undefined
          ? { global: node.name }
          : this.#bound(binding, at.module, next);
      }
      case "MemberExpression": {
        const key = keyOf(node.property, node.computed);
        return (
          (key === undefined
            ? undefined
            : this.#member(this.follow({ ...at, node: node.object }, next), key, next)) ?? {
            at: here,
          }
        );
      }
      case "ImportExpression": {
        const specifier = keyOf(node.source, true);
        return specifier === undefined
          ? { at: here }
          : this.#imported(at.module.file, specifier, "*", next);
      }
      default:
        return { at: here };
    }
  }

  #bound(binding: Binding, module: Module, through: readonly Node[]): Found {
    const { kind, from, value, path, node } = binding;
    if (from !== undefined) return this.#imported(module.file, from.specifier, from.name, through);
    if (kind === "function" && node !== undefined) {
      return { at: { module, scope: binding.scope, node } };
    }
    if (kind !== "const" || value === undefined || path === undefined) return { binding, module };
    let found = this.follow({ module, scope: binding.scope, node: value }, through);
    for (const key of path) {
      const member = this.#member(found, key, through);
      if (member === undefined) return { binding, module };
      found = member;
    }
    return found;
  }

  #member(owner: Found, key: string, through: readonly Node[]): Found | undefined {
    if ("whole" in owner) return this.exported(owner.whole, key, through);
    if ("package" in owner) {
      const plain = owner.name === "*" || owner.name === "default";
      return { package: owner.package, name: plain ? key : `${owner.name}.${key}` };
    }
    if (!("at" in owner)) return undefined;
    const held = this.field(owner.at, key);
    return held === undefined ? undefined : this.follow(held, through);
  }

  #imported(from: string, specifier: string, name: string, through: readonly Node[]): Found {
    const to = this.#resolve(from, specifier);
    if ("package" in to) return { package: to.package, name };
    if (!("file" in to)) return { global: specifier };
    return name === "*"
      ? { whole: to.file }
      : (this.exported(to.file, name, through) ?? { global: `${specifier} ${name}` });
  }

  /** What a file exports by a name, followed to where it is declared. */
  exported(file: string, name: string, through: readonly Node[] = []): Found | undefined {
    const module = this.module(file);
    if (module === undefined || through.length > 64) return undefined;
    const known = module.exports.names.get(name);
    if (known !== undefined && "from" in known) {
      return this.#imported(file, known.from, known.name, [...through, module.program]);
    }
    if (known !== undefined) {
      if (known.node !== undefined) {
        return this.follow({ module, scope: module.top, node: known.node }, through);
      }
      const binding = module.top.names.get(known.local);
      return binding === undefined ? undefined : this.#bound(binding, module, through);
    }
    for (const star of name === "default" ? [] : module.exports.stars) {
      const to = this.fileOf(file, star);
      const found =
        to === undefined || through.includes(module.program)
          ? undefined
          : this.exported(to, name, [...through, module.program]);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** The value an object literal gives a key: its last property of that name, or the last spread that holds one. */
  field(object: At, key: string): At | undefined {
    const node = bare(object.node);
    if (node.type === "CallExpression") {
      const fn = this.follow({ ...object, node: node.callee });
      const [answer, ...more] = "at" in fn ? this.returned(fn.at) : [];
      const made = answer === undefined || more.length > 0 ? undefined : this.follow(answer);
      return made !== undefined && "at" in made && made.at.node.type === "ObjectExpression"
        ? this.field(made.at, key)
        : undefined;
    }
    if (node.type !== "ObjectExpression") return undefined;
    for (const property of node.properties.toReversed()) {
      if (property.type === "SpreadElement") {
        const spread = this.follow({ ...object, node: property.argument });
        const held = "at" in spread ? this.field(spread.at, key) : undefined;
        if (held !== undefined) return held;
      } else if (keyOf(property.key, property.computed) === key) {
        return { ...object, node: property.value };
      }
    }
    return undefined;
  }

  /** Each value an expression may come to: both sides of a condition, the value and its fallback. */
  each(at: At): Found[] {
    const found = this.follow(at);
    if (!("at" in found)) return [found];
    const { node } = found.at;
    if (node.type === "ConditionalExpression") {
      return [node.consequent, node.alternate].flatMap((side) =>
        this.each({ ...found.at, node: side }),
      );
    }
    if (node.type === "LogicalExpression") {
      // The left of `&&` is the answer only where it is nothing.
      return (node.operator === "&&" ? [node.right] : [node.left, node.right]).flatMap((side) =>
        this.each({ ...found.at, node: side }),
      );
    }
    return [found];
  }

  /** Each value a function answers with. */
  returned(fn: At): At[] {
    const node = bare(fn.node);
    if (!isFunction(node)) return [];
    const inner = scopeWithin(node, fn.scope);
    if (node.body.type !== "BlockStatement") {
      return [{ module: fn.module, scope: inner, node: node.body }];
    }
    const answers: At[] = [];
    const search = (each: Node, scope: Scope): void => {
      if (each.type === "ReturnStatement") {
        if (each.argument !== null) answers.push({ module: fn.module, scope, node: each.argument });
        return;
      }
      if (each.type.includes("Function") || each.type.startsWith("Class")) return;
      const within = scopeWithin(each, scope);
      for (const child of this.parser.childrenOf(each)) search(child, within);
    };
    for (const statement of node.body.body) search(statement, inner);
    return answers;
  }
}
