/**
 * What an expression comes to, as far as the text says: names are followed
 * through what they are given, taken apart, imported and handed out to the
 * expressions they stand for, in whichever file those are.
 */
import type { Node } from "oxc-parser";

import type { At, Module } from "./facts.ts";
import type { Declared, Graph } from "./imports.ts";
import {
  bare,
  type Binding,
  type Call,
  type Class,
  isFunction,
  keyOf,
  type Parser,
  type Scope,
  scopeWithin,
} from "./syntax.ts";

/** A name, in the file that binds it. */
export interface Named {
  readonly binding: Binding;
  readonly module: Module;
}

/** What following an expression ends at. */
export type Found =
  /** An expression that is no name, a literal, a call or a function, with the names that led to it. */
  | { readonly at: At; readonly names: readonly Named[] }
  /** The whole of a file of the repository. */
  | { readonly whole: string }
  /** A name of a package, `*` for the whole of it, `sql.raw` for a member of a name. */
  | { readonly package: string; readonly name: string }
  /** A name whose value the text does not say: a parameter, what a loop hands out. */
  | Named
  /** A name nothing in the file binds. */
  | { readonly global: string };

/** What is done to a name's value after its declaration, wherever that is written. */
export interface Changed {
  readonly does: "lay" | "add";
  readonly at: At;
}

const isClass = (node: Node): node is Class =>
  node.type === "ClassDeclaration" || node.type === "ClassExpression";

export class Values {
  readonly parser: Parser;
  readonly graph: Graph;
  readonly #open: (file: string) => Module | undefined;
  readonly #known = new WeakMap<Node, readonly Found[]>();
  readonly #held = new WeakMap<Binding, readonly Found[]>();
  /** What is being followed right now, so that a value built from itself ends. */
  readonly #busy: { readonly node: Node | Binding; readonly key: string }[] = [];
  /** How often a value led back to itself: an answer such a turn was cut from is not the whole one, and is not kept. */
  #turns = 0;

  constructor(parser: Parser, graph: Graph, open: (file: string) => Module | undefined) {
    this.parser = parser;
    this.graph = graph;
    this.#open = open;
  }

  module(file: string): Module | undefined {
    return this.#open(file);
  }

  /** The one thing `at` comes to; the expression itself where that is several or none. */
  follow(at: At): Found {
    const [found, ...more] = this.each(at);
    return found !== undefined && more.length === 0 ? found : hereOf(at);
  }

  /** Everything an expression may come to: both sides of a condition, each value a name is given. */
  each(at: At): readonly Found[] {
    const found = this.#each(at);
    return found.length === 0 ? [hereOf(at)] : found;
  }

  /** Answers with what `work` does, and with nothing where this very question is still being answered. */
  #once<T>(node: Node | Binding, key: string, work: () => readonly T[]): readonly T[] {
    if (this.#busy.some((each) => each.node === node && each.key === key)) {
      this.#turns += 1;
      return [];
    }
    this.#busy.push({ node, key });
    try {
      return work();
    } finally {
      this.#busy.pop();
    }
  }

  #each(at: At): readonly Found[] {
    const node = bare(at.node);
    const known = this.#known.get(node);
    if (known !== undefined) return known;
    const turns = this.#turns;
    const found = this.#once(node, "", () => this.#comesTo({ ...at, node }, node));
    if (this.#turns === turns) this.#known.set(node, found);
    return found;
  }

  #comesTo(at: At, node: Node): readonly Found[] {
    const inner = (each: Node): readonly Found[] => this.#each({ ...at, node: each });
    switch (node.type) {
      case "ConditionalExpression":
        return [...inner(node.consequent), ...inner(node.alternate)];
      case "LogicalExpression":
        // The left of `&&` is the answer only where it is nothing.
        return [...(node.operator === "&&" ? [] : inner(node.left)), ...inner(node.right)];
      case "AssignmentExpression":
        return node.operator === "=" ? inner(node.right) : [hereOf(at)];
      case "Identifier":
      case "ThisExpression": {
        const name = node.type === "Identifier" ? node.name : "this";
        const binding = at.scope.find(name);
        return binding === undefined
          ? [{ global: name }]
          : this.named({ binding, module: at.module });
      }
      case "MemberExpression": {
        const key = keyOf(node.property, node.computed);
        if (key === undefined) return [hereOf(at)];
        return inner(node.object).flatMap((owner) => {
          const members = this.members(owner, key);
          return members.length === 0 ? [hereOf(at)] : members;
        });
      }
      case "ImportExpression":
      case "CallExpression": {
        const specifier = moduleOf(node, at.scope);
        return specifier === undefined ? [hereOf(at)] : this.#taken(at.module.file, specifier, "*");
      }
      default:
        return [hereOf(at)];
    }
  }

  /** Every value a name may have; the name itself where the text does not say. */
  named(named: Named): readonly Found[] {
    const known = this.#held.get(named.binding);
    if (known !== undefined) return known;
    const turns = this.#turns;
    const found = this.#valuesOf(named);
    if (this.#turns === turns) this.#held.set(named.binding, found);
    return found;
  }

  #valuesOf(named: Named): readonly Found[] {
    const { binding, module } = named;
    const { kind, from, value, path, isRest, node, scope } = binding;
    if (from !== undefined) return this.#taken(module.file, from.specifier, from.name);
    if (node !== undefined) return [{ at: { module, scope, node }, names: [named] }];
    const isUnknown = kind === "parameter" || kind === "other" || path === undefined || isRest;
    const found: Found[] = isUnknown === true ? [named] : [];
    if (value !== undefined && path !== undefined) {
      let reached = this.#each({ module, scope, node: value });
      for (const key of path) {
        reached = reached.flatMap((owner) => {
          const members = this.members(owner, key);
          return members.length === 0 ? [named] : members;
        });
      }
      found.push(...reached);
    }
    for (const change of binding.changes) {
      if (change.does === "set") found.push(...this.#each({ module, ...change }));
    }
    if (found.length === 0) return [named];
    return found.map((each) => ("at" in each ? { ...each, names: [named, ...each.names] } : each));
  }

  #taken(from: string, specifier: string, name: string): readonly Found[] {
    const declared = this.graph.taken(from, specifier, name);
    const found = declared === undefined ? [] : this.#declared(declared);
    return found.length === 0 ? [{ global: `${specifier} ${name}` }] : found;
  }

  #declared(declared: Declared): readonly Found[] {
    if ("package" in declared) return [declared];
    const { file, name } = declared;
    if (name === "*") return [{ whole: file }];
    const module = this.module(file);
    if (module === undefined) return [];
    const binding = module.top.names.get(name);
    if (binding !== undefined) return this.named({ binding, module });
    const written = module.program.body.find((each) => each.type === "ExportDefaultDeclaration");
    return name === "default" && written !== undefined
      ? this.#each({ module, scope: module.top, node: written.declaration })
      : [];
  }

  /** What a file exports by a name; nothing where it exports none so. */
  exported(file: string, name: string): readonly Found[] {
    const declared = this.graph.declaring(file, name);
    return declared === undefined ? [] : this.#declared(declared);
  }

  /** Every value a key of `owner` may have; none where the text does not say. */
  members(owner: Found, key: string): readonly Found[] {
    if ("whole" in owner) return this.exported(owner.whole, key);
    if ("package" in owner) {
      const isWhole = owner.name === "*" || owner.name === "default";
      return [{ package: owner.package, name: isWhole ? key : `${owner.name}.${key}` }];
    }
    if ("global" in owner) return [];
    const laid = this.changes(owner)
      .filter(({ does }) => does === "lay")
      .flatMap(({ at }) => this.#field(at, key));
    return "at" in owner ? [...this.#field(owner.at, key), ...laid] : laid;
  }

  #field(at: At, key: string): readonly Found[] {
    const node = bare(at.node);
    return this.#once(node, key, () => {
      if (node.type === "ObjectExpression") {
        const inner = { ...at, scope: scopeWithin(node, at.scope) };
        const found: Found[] = [];
        for (const property of node.properties.toReversed()) {
          if (property.type === "SpreadElement") {
            const spread = this.#each({ ...inner, node: property.argument });
            // Which names a package has is not known here, so its spread says nothing of a key.
            found.push(
              ...spread.flatMap((each) => ("package" in each ? [] : this.members(each, key))),
            );
          } else if (keyOf(property.key, property.computed) === key) {
            return [...found, ...this.#each({ ...inner, node: property.value })];
          }
        }
        return found;
      }
      if (isClass(node)) return this.#ofClass({ ...at, node }, node, key);
      if (node.type !== "NewExpression" && node.type !== "CallExpression") return [];
      return this.#each({ ...at, node: node.callee }).flatMap((made) => {
        if (!("at" in made)) return [];
        if (node.type === "NewExpression") {
          return isClass(made.at.node) ? this.#field(made.at, key) : [];
        }
        return this.returned(made.at)
          .flatMap((answer) => this.#each(answer))
          .flatMap((answer) => this.members(answer, key));
      });
    });
  }

  #ofClass(at: At, node: Class, key: string): Found[] {
    const scope = scopeWithin(node, at.scope);
    const inner = { module: at.module, scope };
    const found: Found[] = [];
    for (const each of node.body.body) {
      if (each.type === "StaticBlock" || each.type === "TSIndexSignature") continue;
      const isMethod = each.type === "MethodDefinition";
      if (isMethod && each.kind === "constructor") {
        for (const param of each.value.params) {
          if (param.type !== "TSParameterProperty") continue;
          const [name] = boundName(param.parameter);
          const binding = name === key ? scopeWithin(each.value, scope).find(name) : undefined;
          if (binding !== undefined) found.push(...this.named({ binding, module: at.module }));
        }
      } else if (keyOf(each.key, each.computed) === key && each.value !== null) {
        found.push(...this.#each({ ...inner, node: each.value }));
      }
    }
    for (const change of scope.self?.changes ?? []) {
      if (change.does === "lay") found.push(...this.#field({ ...inner, ...change }, key));
    }
    if (node.superClass === null) return found;
    const above = this.#each({ ...at, node: node.superClass });
    return [...found, ...above.flatMap((each) => ("at" in each ? this.#field(each.at, key) : []))];
  }

  /** What the program does to a value after it is made, by each name that leads to it: here, or in a function it is given to. */
  changes(found: Found): readonly Changed[] {
    const names = "at" in found ? found.names : "binding" in found ? [found] : [];
    return names.flatMap(({ binding, module }) =>
      this.#once(binding, "changes", () =>
        binding.changes.flatMap((change): readonly Changed[] => {
          if (change.does === "set") return [];
          if (change.does !== "give") {
            return [{ does: change.does, at: { module, scope: change.scope, node: change.node } }];
          }
          const param = this.#parameter({ module, ...change }, change.argument);
          return param === undefined ? [] : this.changes(param);
        }),
      ),
    );
  }

  /** The parameter a call's argument becomes, where the program's own text declares the function. */
  #parameter(
    { module, scope, call }: { module: Module; scope: Scope; call: Call },
    argument: number,
  ): Named | undefined {
    const [found] = this.#each({ module, scope, node: call.callee });
    if (found === undefined || !("at" in found) || !isFunction(found.at.node)) return undefined;
    const param = found.at.node.params[argument];
    const [name] = param === undefined ? [] : boundName(param);
    const binding =
      name === undefined ? undefined : scopeWithin(found.at.node, found.at.scope).find(name);
    return binding === undefined ? undefined : { binding, module: found.at.module };
  }

  /** Each value a function answers with. */
  returned(fn: At): At[] {
    const node = bare(fn.node);
    if (!isFunction(node)) return [];
    const inner = scopeWithin(node, fn.scope);
    if (node.body === null) return [];
    if (node.body.type !== "BlockStatement") {
      return [{ module: fn.module, scope: inner, node: node.body }];
    }
    const answers: At[] = [];
    const search = (each: Node, scope: Scope): void => {
      if (each.type === "ReturnStatement") {
        if (each.argument !== null) answers.push({ module: fn.module, scope, node: each.argument });
        return;
      }
      if (isFunction(each) || isClass(each)) return;
      const within = scopeWithin(each, scope);
      for (const child of this.parser.childrenOf(each)) search(child, within);
    };
    for (const statement of node.body.body) search(statement, inner);
    return answers;
  }
}

const hereOf = (at: At): Found => ({ at: { ...at, node: bare(at.node) }, names: [] });

/** The module `import("…")` or `require("…")` loads. */
export function moduleOf(node: Node, scope: Scope): string | undefined {
  if (node.type === "ImportExpression") return keyOf(node.source, true);
  if (node.type !== "CallExpression" || node.callee.type !== "Identifier") return undefined;
  const [source] = node.arguments;
  const isLoad = node.callee.name === "require" && scope.find("require") === undefined;
  return isLoad && source !== undefined ? keyOf(source, true) : undefined;
}

/** The one name a parameter or a declaration binds; none where it takes a value apart. */
function boundName(node: Node): string[] {
  if (node.type === "Identifier") return [node.name];
  return node.type === "AssignmentPattern" ? boundName(node.left) : [];
}
