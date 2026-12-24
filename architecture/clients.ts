/**
 * Whether an expression is a database's client: by the value it comes to, then
 * by its annotation, and by its name only where neither says.
 */
import type { Node } from "oxc-parser";

import { type At, boundNames, type Module } from "./facts.ts";
import type { Library } from "./libraries.ts";
import {
  bare,
  calledName,
  type Binding,
  isClass,
  isFunction,
  keyOf,
  scopeWithin,
  unwrapped,
} from "./syntax.ts";
import { placeWritten, type Types, type Typing } from "./types.ts";
import { type Found, type Named, placeOf, type Values } from "./values.ts";
import { type Asked, markOf, Question } from "./walk.ts";

const NAMES = "prisma|tx|trx|db|database|client|orm";
const CLIENT = new RegExp(`^#?(?:get|use|create|make)?(?:${NAMES})$`, "i");
const TRANSACTIONS: ReadonlySet<string> = new Set(["$transaction", "transaction"]);

/** Whether a name is one a client goes by where nothing else tells. */
export const isClientName = (name: string): boolean => CLIENT.test(name);

/** What is asked for: a client that offers the tables, or anything that runs SQL. */
type Wanted = "client" | "runner";

type On = { readonly wanted: Wanted } & (
  | { readonly at: At }
  /** Whether what a class makes is one. */
  | { readonly madeBy: At }
);

/** That it is one, or that the text does not say, by each name it goes by; of a value that is none nothing is said. */
type Answer = { readonly isClient: true } | { readonly name: string };

/** What is done with a value of which only the names are known. */
type Unsaid = (...names: readonly (string | undefined)[]) => void;
/** How a client is known by its name and by its type, and what runs SQL and holds no table: a pool, or one connection of it. */
interface Known {
  readonly names: Readonly<Record<Wanted, RegExp>>;
  readonly types: Readonly<Record<Wanted, RegExp>>;
}

function knownIn(libraries: readonly Library[]): Known {
  const all = (of: (library: Library) => string): string => libraries.map(of).join("|");
  const client = `(?:Prisma|Transaction|Tx|Db)\\w*Client\\b|\\b(?:${all(({ client: type }) => type)})\\b`;
  return {
    names: {
      client: CLIENT,
      runner: new RegExp(
        `^#?(?:get|use|create|make)?(?:${NAMES}|${all(({ runner }) => runner)})$`,
        "i",
      ),
    },
    types: {
      client: new RegExp(client),
      runner: new RegExp(`${client}|\\b(?:${all(({ runnerType }) => runnerType)})\\b`),
    },
  };
}

type Told = Pick<Asked<On, Answer>, "tell" | "pass"> & { readonly unsaid: Unsaid };

export class Clients {
  readonly #values: Values;
  readonly #types: Types;
  readonly #known: Known;
  /** What the first parameter of every function a `$transaction` calls binds: the client, or what is taken out of it. */
  readonly #handed = new Set<Binding>();
  readonly #question: Question<On, Answer>;

  constructor(
    values: Values,
    types: Types,
    {
      modules,
      libraries,
    }: { readonly modules: readonly Module[]; readonly libraries: readonly Library[] },
  ) {
    this.#values = values;
    this.#types = types;
    this.#known = knownIn(libraries);
    this.#question = new Question<On, Answer>(values.steps, {
      place: (on) =>
        "at" in on
          ? `${on.wanted} ${markOf(placeWritten(on.at))}`
          : `${on.wanted} of ${markOf(placeOf(on.madeBy))}`,
      same: (answer) => ("name" in answer ? answer.name : `is ${answer.isClient}`),
      work: (on, { tell, pass }) => {
        if ("madeBy" in on) {
          this.#class(on.madeBy, on.wanted, { tell, pass });
          return;
        }
        const { at, wanted } = on;
        const unsaid: Unsaid = (...more) => {
          const ways = values.names(at).map(({ binding }) => binding.path?.at(-1) ?? binding.name);
          for (const name of [calledName(at.node, at.scope), ...ways, ...more]) {
            if (name !== undefined) tell({ name });
          }
        };
        if (unwrapped(at.node) !== undefined)
          this.#said(this.#types.of(at), wanted, { tell, pass });
        for (const found of values.each(at)) this.#value(found, wanted, { tell, pass, unsaid });
      },
    });
    for (const module of modules) {
      for (const each of module.transactions) {
        for (const found of values.each({ module, ...each })) this.#hands(found);
      }
    }
  }

  #hands(found: Found): void {
    if (!("at" in found) || !isFunction(found.at.node)) return;
    const { node, scope } = found.at;
    const [first] = node.params;
    for (const name of first === undefined ? [] : boundNames(first)) {
      const binding = scopeWithin(node, scope).find(name);
      if (binding !== undefined) this.#handed.add(binding);
    }
  }

  is(at: At, wanted: Wanted = "client"): boolean {
    const names = this.#known.names[wanted];
    return this.#question
      .ask({ at, wanted })
      .some((each) => ("name" in each ? names.test(each.name) : each.isClient));
  }

  /** Whether a name was taken out of a client: `const { loan } = prisma`, `async ({ loan }) => …`. */
  holds(named: Named): boolean {
    const { binding, module } = named;
    const { path, scope, value, within } = binding;
    const owner = path?.at(-2);
    if (owner !== undefined && CLIENT.test(owner)) return true;
    if (path?.length !== 1) return false;
    if (value !== undefined && this.is({ module, scope, node: value })) return true;
    if (this.#handed.has(binding)) return true;
    if (within === undefined) return false;
    return this.#types
      .of({ type: within, module, scope })
      .some((each) => this.#isTyped(each, "client"));
  }

  #value(found: Found, wanted: Wanted, told: Told): void {
    const { tell, pass, unsaid } = told;
    if ("whole" in found) return;
    if ("package" in found) unsaid(found.name.split(".").at(-1));
    else if ("global" in found) unsaid();
    else if ("binding" in found) {
      const { binding, module } = found;
      const { value, scope, isRest, path } = binding;
      if (this.#handed.has(binding) && path?.length !== 1) tell({ isClient: true });
      else if (isRest === true && value !== undefined) {
        pass({ at: { module, scope, node: value }, wanted });
      } else this.#typed(found, wanted, told);
    } else {
      const { at } = found;
      const { node } = at;
      if (isClass(node)) pass({ madeBy: at, wanted });
      else if (node.type === "NewExpression")
        pass({ madeBy: { ...at, node: node.callee }, wanted });
      else if (node.type === "CallExpression") this.#call(at, node, wanted, told);
      else if (node.type === "YieldExpression") {
        unsaid(node.argument === null ? undefined : calledName(node.argument, at.scope));
      } else if (node.type === "MemberExpression") {
        const isPool = keyOf(node.property, node.computed) === "$client" && wanted === "runner";
        // `db.$client` is the pool a client of Drizzle's was made of.
        if (isPool) pass({ at: { ...at, node: node.object }, wanted: "client" });
        else this.#typed(at, wanted, told);
      }
    }
  }

  /** What a call answers with: a client where the text says so, and what nothing says where it does not. */
  #call(at: At, call: Extract<Node, { type: "CallExpression" }>, wanted: Wanted, told: Told): void {
    const { tell, pass } = told;
    const callee = bare(call.callee);
    if (callee.type === "MemberExpression") {
      const method = keyOf(callee.property, callee.computed);
      const isPool = method === "promise" && wanted === "runner";
      if (method === "$extends" || isPool) {
        pass({ at: { ...at, node: callee.object }, wanted: isPool ? wanted : "client" });
        return;
      }
    }
    for (const made of this.#values.each({ ...at, node: callee })) {
      const answers = "at" in made ? this.#values.returned(made.at) : [];
      for (const answer of answers) pass({ at: answer, wanted });
      if (answers.length > 0) continue;
      if ("package" in made && made.name === "drizzle") tell({ isClient: true });
      else {
        const [first] = call.arguments;
        const asked = first === undefined ? undefined : keyOf(first, true);
        this.#typed(at, wanted, told, calledName(callee, at.scope), asked);
      }
    }
  }

  #class(at: At, wanted: Wanted, { tell, pass }: Pick<Told, "tell" | "pass">): void {
    for (const found of this.#values.each(at)) {
      if ("at" in found) {
        const { node } = found.at;
        const above = isClass(node) ? node.superClass : null;
        if (above !== null) pass({ madeBy: { ...found.at, node: above }, wanted });
        continue;
      }
      if ("whole" in found || "binding" in found) continue;
      const name = "package" in found ? found.name : found.global;
      // A client that is generated is in no file git tracks, so its name is all there is.
      if (name.endsWith("PrismaClient")) tell({ isClient: true });
      else if ("package" in found && wanted === "runner") tell({ name });
    }
  }

  /** What an annotation says; the names tell where it says nothing, or names a type out of sight. */
  #typed(
    on: At | Named,
    wanted: Wanted,
    told: Told,
    ...names: readonly (string | undefined)[]
  ): void {
    const typings = this.#types.of(on);
    this.#said(typings, wanted, told);
    const isSaid = typings.every(
      ({ type, value, isAlias, isHeld }) =>
        value !== undefined || isAlias === true || isHeld === true || KNOWN.test(type.type),
    );
    if (typings.length === 0 || !isSaid) told.unsaid(...names);
  }

  /** What types say of a value: that it is a client, or the same as another value. */
  #said(
    typings: readonly Typing[],
    wanted: Wanted,
    { tell, pass }: Pick<Told, "tell" | "pass">,
  ): void {
    if (typings.some((each) => this.#isTyped(each, wanted))) {
      tell({ isClient: true });
      return;
    }
    for (const { value } of typings) if (value !== undefined) pass({ at: value, wanted });
    // `Parameters<Parameters<typeof db.transaction>[0]>[0]`, what a transaction hands to its work.
    const handed = typings.map((each) => each.of?.of?.value).filter((each) => each !== undefined);
    for (const { node, ...at } of handed) {
      const isWork =
        node.type === "MemberExpression" &&
        TRANSACTIONS.has(keyOf(node.property, node.computed) ?? "");
      if (isWork) pass({ at: { ...at, node: node.object }, wanted: "client" });
    }
  }

  /** Whether a type is a client's by the name it is written with. */
  #isTyped({ type, module }: Typing, wanted: Wanted): boolean {
    const hasMembers = type.type === "TSInterfaceDeclaration" || isClass(type);
    // Of a class or an interface what stands before its members, the names of what it extends among it.
    const end = hasMembers ? type.body.start : type.end;
    const text = hasMembers || !KNOWN.test(type.type) ? module.text.slice(type.start, end) : "";
    return this.#known.types[wanted].test(text);
  }
}

/** Types that say what a value holds, so that a value of one is no client by its name. */
const KNOWN =
  /^(?:TS(?:String|Number|Boolean|Null|Undefined|Void|BigInt|Symbol|Never)Keyword|TSLiteralType|TSTypeLiteral|TSInterfaceDeclaration|TSFunctionType|TSMethodSignature|Class\w+|Function\w+|ArrowFunctionExpression|ObjectExpression)$/;
