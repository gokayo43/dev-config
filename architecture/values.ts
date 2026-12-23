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
  type Class,
  isClass,
  isFunction,
  keyOf,
  type Parser,
  type Scope,
  scopeWithin,
} from "./syntax.ts";
import { type Asked, markOf, type Place, Question, type Steps } from "./walk.ts";

/** A name, in the file that binds it. */
export interface Named {
  readonly binding: Binding;
  readonly module: Module;
}

/** What following an expression ends at. */
export type Found =
  /** An expression that is no name: a literal, a call, a function, a member of something out of sight. */
  | { readonly at: At }
  /** The whole of a file of the repository. */
  | { readonly whole: string }
  /** A name of a package, `*` for the whole of it. Of a member of a name the last key is known: `….raw` for `sql.raw`. */
  | { readonly package: string; readonly name: string }
  /** A name whose value the text does not say: a parameter, what a loop hands out. */
  | Named
  /** A name nothing in the file binds. */
  | { readonly global: string };

/** Where a question about values may be asked: an expression, a name, or what either came to. */
export type Spot = At | Found;

/** What is done to a name's value after its declaration, wherever that is written. */
interface Changed {
  readonly does: "lay" | "add";
  readonly at: At;
}

type Answer =
  | Found
  /** A member of something whose text is in sight and does not hold it. */
  | { readonly missing: At | Named }
  /** A name on the way. */
  | { readonly by: Named }
  /** What is done to a name after its declaration. */
  | { readonly changed: Changed };

type On =
  | Spot
  /** What `keys` lead to from a place, one after another, and what asks for it. */
  | { readonly of: Spot; readonly keys: readonly [string, ...string[]]; readonly by: At | Named }
  /** What is done to a name alone. */
  | { readonly changesOf: Named };

type Keyed = Extract<On, { of: Spot }>;

export class Values {
  readonly parser: Parser;
  readonly graph: Graph;
  readonly steps: Steps;
  readonly #open: (file: string) => Module | undefined;
  readonly #returned = new Map<Node, readonly At[]>();
  readonly #each = new Map<Place, readonly Found[]>();
  readonly #question: Question<On, Answer>;

  constructor(
    parser: Parser,
    graph: Graph,
    steps: Steps,
    open: (file: string) => Module | undefined,
  ) {
    this.parser = parser;
    this.graph = graph;
    this.steps = steps;
    this.#open = open;
    this.#question = new Question<On, Answer>(steps, {
      place: (on) => {
        if ("of" in on)
          return `${markOf(placeOf(on.of))}/${on.keys.join("/")}/${markOf(byOf(on.by))}`;
        return "changesOf" in on ? `!${markOf(on.changesOf.binding)}` : placeOf(on);
      },
      same: (answer) => {
        // A name on the way is told of every name, so it is told apart without a text of its own.
        if ("by" in answer) return answer.by.binding;
        if ("at" in answer) return placeOf(answer.at);
        if ("missing" in answer) return `?${markOf(byOf(answer.missing))}`;
        if ("changed" in answer) return `!${markOf(answer.changed.at.node)}`;
        return "binding" in answer ? `=${markOf(answer.binding)}` : placeOf(answer);
      },
      order: (one, other) => Number("by" in other) - Number("by" in one) || inText(one, other),
      work: (on, asked) => {
        if ("of" in on) this.#key(on, asked);
        else if ("changesOf" in on) this.#changed(on.changesOf, asked);
        else if ("binding" in on) this.#name(on, asked);
        else if ("node" in on) this.#expression(on, asked);
        else asked.tell(on);
      },
    });
  }

  module(file: string): Module | undefined {
    return this.#open(file);
  }

  /** The one thing a place comes to; the expression itself where that is several. */
  follow(at: At): Found {
    const [found, ...more] = this.each(at);
    return found !== undefined && more.length === 0 ? found : hereOf(at);
  }

  /** Everything a place may come to: both sides of a condition, each value a name is given; itself where the text does not say. */
  each(spot: Spot): readonly Found[] {
    if (!leadsOn(spot)) return [written(spot)];
    const once = atOnce(spot);
    if (once !== undefined) return [once.found];
    const place = placeOf(spot);
    const known = this.#each.get(place);
    if (known !== undefined) return known;
    const found = this.#found(spot);
    this.#each.set(place, found);
    return found;
  }

  #found(spot: Spot): readonly Found[] {
    const answers = this.#question.ask(spot);
    const found = answers.filter(isFound);
    if (found.length > 0) return found;
    const missing = answers.filter((each) => "missing" in each);
    if (missing.length > 0) return missing.map(({ missing: by }) => unknown(by));
    if (!("node" in spot)) return [spot];
    const binding = boundBy(spot);
    return [binding === undefined ? hereOf(spot) : { binding, module: spot.module }];
  }

  /** What the program does to a value after it is made, by each name that leads to it: here, or in a function it is given to. */
  changes(spot: Spot): readonly Changed[] {
    const once = new Map<Node, Changed>();
    for (const name of this.names(spot)) {
      if (name.binding.changes.length === 0) continue;
      for (const each of this.#question.ask({ changesOf: name })) {
        if ("changed" in each) once.set(each.changed.at.node, each.changed);
      }
    }
    return [...once.values()];
  }

  /** Every name that leads from a place to what it comes to. */
  names(spot: Spot): readonly Named[] {
    if (!leadsOn(spot)) return [];
    const once = atOnce(spot);
    if (once !== undefined) return [once.named];
    return this.#question
      .ask(spot)
      .filter((each) => "by" in each)
      .map(({ by }) => by);
  }

  /** Each name a file exports, and where what it stands for is found. */
  exports(file: string): { readonly name: string; readonly spot: Spot }[] {
    return this.graph.exported(file).flatMap((name) => {
      const spot = this.#declared(this.graph.declaring(file, name));
      return spot === undefined ? [] : [{ name, spot }];
    });
  }

  #expression(at: At, asked: Asked<On, Answer>): void {
    const { tell, pass } = asked;
    const node = bare(at.node);
    const inner = (each: Node): void => {
      pass({ ...at, node: each });
    };
    switch (node.type) {
      case "ConditionalExpression":
        inner(node.consequent);
        inner(node.alternate);
        return;
      case "LogicalExpression":
        // The left of `&&` is the answer only where it is nothing.
        if (node.operator !== "&&") inner(node.left);
        inner(node.right);
        return;
      case "AssignmentExpression":
        if (node.operator === "=") inner(node.right);
        else tell(hereOf(at));
        return;
      case "Identifier":
      case "ThisExpression": {
        const binding = boundBy(at);
        // A name is the place it is bound at, wherever it is written.
        if (binding !== undefined) this.#name({ binding, module: at.module }, asked);
        else tell({ global: node.type === "Identifier" ? node.name : "this" });
        return;
      }
      case "MemberExpression": {
        const key = keyOf(node.property, node.computed);
        if (key === undefined) tell(hereOf(at));
        else this.#key({ of: { ...at, node: node.object }, keys: [key], by: at }, asked);
        return;
      }
      default: {
        const specifier = moduleOf(node, at.scope);
        if (specifier === undefined) tell(hereOf(at));
        else goOn(this.#taken(at.module.file, specifier, "*"), asked);
      }
    }
  }

  /** Every value a name may have; the name itself where the text does not say. */
  #name(named: Named, asked: Asked<On, Answer>): void {
    asked.tell({ by: named });
    const { places, isUnsaid } = this.#given(named);
    if (isUnsaid) asked.tell(named);
    for (const each of places) {
      if ("of" in each) asked.pass(each);
      else goOn(each, asked);
    }
  }

  /** Where each value a name is given is found, and whether it may have one that the text does not say. */
  #given(named: Named): {
    readonly places: readonly (Spot | Keyed)[];
    readonly isUnsaid: boolean;
  } {
    const { binding, module } = named;
    const { kind, from, value, path, isRest, node, scope, changes } = binding;
    if (from !== undefined) {
      return { places: [this.#taken(module.file, from.specifier, from.name)], isUnsaid: false };
    }
    if (node !== undefined) {
      return { places: [{ at: { module, scope, node } }], isUnsaid: false };
    }
    const places: (Spot | Keyed)[] = [];
    if (value !== undefined && path !== undefined) {
      const of = { module, scope, node: value };
      const [first, ...more] = path;
      places.push(first === undefined ? of : { of, keys: [first, ...more], by: named });
    }
    for (const each of changes) {
      if (each.does === "set") places.push({ module, scope: each.scope, node: each.node });
    }
    const isOpen = kind === "parameter" || kind === "other" || path === undefined;
    return { places, isUnsaid: isOpen || isRest === true || places.length === 0 };
  }

  #changed({ binding, module }: Named, { tell, pass, hear }: Asked<On, Answer>): void {
    for (const change of binding.changes) {
      if (change.does === "set") continue;
      const { scope } = change;
      if (change.does !== "give") {
        tell({ changed: { does: change.does, at: { module, scope, node: change.node } } });
        continue;
      }
      hear({ module, scope, node: change.call.callee }, (made) => {
        const param = "at" in made ? parameterOf(made.at, change.argument) : undefined;
        if (param !== undefined) pass({ changesOf: param });
      });
    }
  }

  #taken(from: string, specifier: string, name: string): Spot {
    return (
      this.#declared(this.graph.taken(from, specifier, name)) ?? { global: `${specifier} ${name}` }
    );
  }

  #declared(declared: Declared | undefined): Spot | undefined {
    if (declared === undefined || "package" in declared) return declared;
    const { file, name } = declared;
    if (name === "*") return { whole: file };
    const module = this.module(file);
    if (module === undefined) return undefined;
    const binding = module.top.names.get(name);
    if (binding !== undefined) return { binding, module };
    const byDefault = module.program.body.find((each) => each.type === "ExportDefaultDeclaration");
    return name === "default" && byDefault !== undefined
      ? { module, scope: module.top, node: byDefault.declaration }
      : undefined;
  }

  /** Every value the first key of a place may have, and from there on by the others. */
  #key(on: Keyed, asked: Asked<On, Answer>): void {
    const { of, by } = on;
    if (!leadsOn(of)) {
      this.#keyOf("node" in of ? hereOf(of) : of, on, asked);
      return;
    }
    asked.hear(of, (owner) => {
      if ("by" in owner) {
        if (owner.by.binding.changes.length === 0) return;
        asked.hear({ changesOf: owner.by }, (each) => {
          if ("changed" in each && each.changed.does === "lay") {
            asked.pass({ ...on, of: each.changed.at });
          }
        });
      } else if (!isFound(owner)) return;
      else if (isShut(owner)) {
        asked.tell(unknown(by));
      } else if ("at" in owner) asked.pass({ ...on, of: owner });
      else this.#keyOf(owner, on, asked);
    });
  }

  #keyOf(owner: Found, { keys, by }: Keyed, asked: Asked<On, Answer>): void {
    const [key, next, ...more] = keys;
    const go = (to: Spot): void => {
      if (next === undefined) goOn(to, asked);
      else asked.pass({ of: to, keys: [next, ...more], by });
    };
    const out = (): void => {
      asked.tell(unknown(by));
    };
    const missing = (): void => {
      asked.tell({ missing: by });
    };
    if ("whole" in owner) {
      const spot = this.#declared(this.graph.declaring(owner.whole, key));
      if (spot === undefined) missing();
      else go(spot);
      return;
    }
    if ("package" in owner) {
      const isWhole = owner.name === "*" || owner.name === "default";
      go({ package: owner.package, name: isWhole ? key : `….${key}` });
      return;
    }
    if (!("at" in owner)) {
      out();
      return;
    }
    const { at } = owner;
    const { node } = at;
    const ask = (of: Spot): void => {
      asked.pass({ of, keys, by });
    };
    if (isClass(node)) this.#ofClass(at, node, key, { go, out, missing, ask }, asked);
    else if (node.type === "ObjectExpression") {
      for (const part of heldBy(at).toReversed()) {
        if (part.isSpread) ask(part.at);
        else if (part.key === key) {
          go(part.at);
          return;
        }
      }
      missing();
    } else if (node.type === "NewExpression") {
      asked.hear({ ...at, node: node.callee }, (made) => {
        if (!isFound(made)) return;
        if ("at" in made && isClass(made.at.node)) ask(made);
        else out();
      });
    } else if (node.type === "CallExpression") {
      asked.hear({ ...at, node: node.callee }, (made) => {
        if (!isFound(made)) return;
        const answers = "at" in made ? this.returned(made.at) : [];
        if (answers.length === 0) out();
        for (const each of answers) ask(each);
      });
    } else out();
  }

  #ofClass(
    at: At,
    node: Class,
    key: string,
    {
      go,
      out,
      missing,
      ask,
    }: Record<"out" | "missing", () => void> & Record<"go" | "ask", (spot: Spot) => void>,
    { hear }: Asked<On, Answer>,
  ): void {
    const scope = scopeWithin(node, at.scope);
    const inner = { module: at.module, scope };
    let isOwn = false;
    for (const each of node.body.body) {
      if (each.type === "StaticBlock" || each.type === "TSIndexSignature") continue;
      if (each.type === "MethodDefinition" && each.kind === "constructor") {
        for (const param of each.value.params) {
          if (param.type !== "TSParameterProperty") continue;
          const name = boundName(param.parameter);
          const binding = name === key ? scopeWithin(each.value, scope).find(name) : undefined;
          if (binding !== undefined) go({ binding, module: at.module });
          isOwn ||= binding !== undefined;
        }
      } else if (keyOf(each.key, each.computed) === key && each.value !== null) {
        go({ ...inner, node: each.value });
        isOwn = true;
      }
    }
    for (const change of scope.self?.changes ?? []) {
      if (change.does === "lay") ask({ ...inner, ...change });
    }
    if (isOwn) return;
    missing();
    if (node.superClass === null) return;
    hear({ ...at, node: node.superClass }, (above) => {
      if ("at" in above) ask(above);
      else if (isFound(above)) out();
    });
  }

  /** Each value a function answers with. */
  returned(fn: At): readonly At[] {
    const node = bare(fn.node);
    if (!isFunction(node) || node.body === null) return [];
    const known = this.#returned.get(node);
    if (known !== undefined) return known;
    const inner = scopeWithin(node, fn.scope);
    const answers: At[] = [];
    this.#returned.set(node, answers);
    if (node.body.type !== "BlockStatement") {
      answers.push({ module: fn.module, scope: inner, node: node.body });
      return answers;
    }
    const search = (each: Node, scope: Scope): void => {
      this.steps.taken += 1;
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

/** Whether nothing in the text says what a value holds under a key. */
function isShut(found: Found): boolean {
  if (!("at" in found)) return "binding" in found;
  const { node } = found.at;
  const mayHold =
    node.type === "ObjectExpression" ||
    node.type === "CallExpression" ||
    node.type === "NewExpression" ||
    isClass(node);
  return !mayHold;
}

const hereOf = (at: At): { readonly at: At } => {
  const node = bare(at.node);
  return { at: node === at.node ? at : { ...at, node } };
};

/** Goes on to a place, or tells at once what it comes to where that is what is written there. */
function goOn(to: Spot, { tell, pass }: Asked<On, Answer>): void {
  if (leadsOn(to)) pass(to);
  else tell(written(to));
}

/** What a place that leads nowhere comes to: what is written there. */
const written = (spot: Spot): Found => ("node" in spot ? hereOf(spot) : spot);

const unknown = (by: At | Named): Found => ("binding" in by ? by : hereOf(by));

function boundBy({ scope, node: whole }: At): Binding | undefined {
  const node = bare(whole);
  if (node.type === "ThisExpression") return scope.find("this");
  return node.type === "Identifier" ? scope.find(node.name) : undefined;
}

/** What a name comes to where one thing alone may come of it, as of most names: what it was given, or the name itself where nothing in the text gives it a value. */
function atOnce(spot: Spot): { readonly named: Named; readonly found: Found } | undefined {
  if (!("module" in spot)) return undefined;
  const { module } = spot;
  const binding = "binding" in spot ? spot.binding : boundBy(spot);
  if (binding === undefined) return undefined;
  const { kind, from, node, value, path, scope, changes } = binding;
  const isLed = from !== undefined || node !== undefined;
  if (isLed || changes.some(({ does }) => does === "set")) return undefined;
  const named = { binding, module };
  if (value === undefined) return { named, found: named };
  const isWhole = path?.length === 0 && kind !== "parameter" && kind !== "other";
  const given = { module, scope, node: value };
  return isWhole && !leadsOn(given) ? { named, found: hereOf(given) } : undefined;
}

/** Whether what a place comes to is anything but what is written there. */
function leadsOn(spot: Spot): boolean {
  if (!("node" in spot)) return "binding" in spot;
  const node = bare(spot.node);
  switch (node.type) {
    case "ConditionalExpression":
    case "LogicalExpression":
    case "Identifier":
    case "ThisExpression":
      return true;
    case "AssignmentExpression":
      return node.operator === "=";
    case "MemberExpression":
      return keyOf(node.property, node.computed) !== undefined;
    default:
      return moduleOf(node, spot.scope) !== undefined;
  }
}

const MEMBERS = new WeakMap<Node, string>();

/**
 * What tells a place from every other: a name by its binding and a member by
 * its key of that, so that each place that writes `at.next` is one and the same.
 */
export function placeOf(spot: Spot): Place {
  // What an expression came to is no longer followed, and so is a place of its own.
  if ("at" in spot) return `=${markOf(placeOf(spot.at))}`;
  if ("binding" in spot) return spot.binding;
  if ("whole" in spot) return `${spot.whole} *`;
  if ("package" in spot) return `${spot.package} ${spot.name}`;
  if ("global" in spot) return `global ${spot.global}`;
  const node = bare(spot.node);
  if (node.type !== "MemberExpression") return boundBy(spot) ?? node;
  const known = MEMBERS.get(node);
  if (known !== undefined) return known;
  const key = keyOf(node.property, node.computed);
  if (key === undefined) return node;
  const place = `${markOf(placeOf({ ...spot, node: node.object }))}.${key}`;
  MEMBERS.set(node, place);
  return place;
}

const byOf = (by: At | Named): Place => placeOf(by);

const isFound = (answer: Answer): answer is Found =>
  !("missing" in answer) && !("changed" in answer) && !("by" in answer);

/** Where in the program something is written: its file, its place there, and what else tells it apart. */
type Position = readonly [file: string, start: number, name: string];

/** Orders things by where they are written, so that what comes first never hangs on what was asked before. */
export const inOrder =
  <Thing>(position: (thing: Thing) => Position) =>
  (one: Thing, other: Thing): number => {
    const [file, start, name] = position(one);
    const [otherFile, otherStart, otherName] = position(other);
    if (file !== otherFile) return file < otherFile ? -1 : 1;
    if (start !== otherStart) return start - otherStart;
    return name < otherName ? -1 : Number(name > otherName);
  };

const inText = inOrder(positionOf);

function positionOf(answer: Answer): Position {
  if ("at" in answer) return [answer.at.module.file, answer.at.node.start, ""];
  if ("changed" in answer) return positionOf(answer.changed);
  if ("by" in answer) return positionOf(answer.by);
  if ("missing" in answer) return positionOf(unknown(answer.missing));
  if (!("binding" in answer)) return [Object.values(answer).join(" "), 0, ""];
  const { binding, module } = answer;
  return [module.file, (binding.value ?? binding.type ?? binding.node)?.start ?? 0, binding.name];
}

/** One thing a literal holds. */
interface Held {
  readonly at: At;
  /** Whether it is all that a value holds, spread out here. */
  readonly isSpread: boolean;
  /** The key it stands under, where that is spelled, and how it is written; none in a list. */
  readonly key?: string | undefined;
  readonly written?: Node;
}

/** What a literal holds, each part by itself; nothing where a value is no literal. */
export function heldBy(at: At): readonly Held[] {
  const { node } = at;
  if (node.type === "ArrayExpression") {
    return node.elements
      .filter((each) => each !== null)
      .map((each) =>
        each.type === "SpreadElement"
          ? { at: { ...at, node: each.argument }, isSpread: true }
          : { at: { ...at, node: each }, isSpread: false },
      );
  }
  if (node.type !== "ObjectExpression") return [];
  const inner = { ...at, scope: scopeWithin(node, at.scope) };
  return node.properties.map((each) =>
    each.type === "SpreadElement"
      ? { at: { ...inner, node: each.argument }, isSpread: true }
      : {
          at: { ...inner, node: each.value },
          isSpread: false,
          key: keyOf(each.key, each.computed),
          written: each.key,
        },
  );
}

/** The module `import("…")` or `require("…")` loads. */
export function moduleOf(node: Node, scope: Scope): string | undefined {
  if (node.type === "ImportExpression") return keyOf(node.source, true);
  if (node.type !== "CallExpression" || node.callee.type !== "Identifier") return undefined;
  const [source] = node.arguments;
  const isLoad = node.callee.name === "require" && scope.find("require") === undefined;
  return isLoad && source !== undefined ? keyOf(source, true) : undefined;
}

/** The parameter an argument of a call becomes, where the function gives it one name. */
function parameterOf(fn: At, argument: number): Named | undefined {
  if (!isFunction(fn.node)) return undefined;
  const param = fn.node.params[argument];
  const name = param === undefined ? undefined : boundName(param);
  const binding = name === undefined ? undefined : scopeWithin(fn.node, fn.scope).find(name);
  return binding === undefined ? undefined : { binding, module: fn.module };
}

/** The one name a parameter or a declaration binds; none where it takes a value apart. */
function boundName(node: Node): string | undefined {
  if (node.type === "Identifier") return node.name;
  return node.type === "AssignmentPattern" ? boundName(node.left) : undefined;
}
