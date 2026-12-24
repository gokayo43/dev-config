/**
 * Whether an expression is a database's client: by the value it comes to, then
 * by its annotation, and by its name only where neither says.
 */
import type { Node } from "oxc-parser";

import { must } from "../narrowing.ts";
import { type At, boundNames, type Module } from "./facts.ts";
import { HANDS_OUT, HANDS_TO, LIBRARIES, type Library, libraryOf } from "./libraries.ts";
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

/** That it is one, or by each name and each type it goes by where the text does not say; of a value that is none nothing is said. */
type Answer =
  | { readonly isClient: true }
  | { readonly name: string }
  | { readonly type: string }
  /** The library that made it, client or not. */
  | { readonly of: Library };

/** What is done with a value of which only the names are known. */
type Unsaid = (...names: readonly (string | undefined)[]) => void;
/** How a client is known by its name and by its type, and what runs SQL and holds no table: a pool, or one connection of it. */
interface Known {
  readonly names: RegExp;
  readonly types: RegExp;
}

const CLIENT_TYPE = new RegExp(
  `(?:Prisma|Transaction|Tx|Db)\\w*Client\\b|\\b(?:${LIBRARIES.map(({ client }) => client).join("|")})\\b`,
);
const KNOWN_CLIENT: Known = { names: CLIENT, types: CLIENT_TYPE };
/** What runs SQL is looked for by the names of the libraries that may be meant alone: `sql` is a client of Postgres's and a word of anyone's. */
const KNOWN_RUNNER: ReadonlyMap<Library, Known> = new Map(
  LIBRARIES.map((library) => [
    library,
    {
      names: new RegExp(`^#?(?:get|use|create|make)?(?:${NAMES}|${library.runner})$`, "i"),
      types: new RegExp(`${CLIENT_TYPE.source}|\\b(?:${library.runnerType})\\b`),
    },
  ]),
);

type Told = Pick<Asked<On, Answer>, "tell" | "pass"> & { readonly unsaid: Unsaid };

export class Clients {
  readonly #values: Values;
  readonly #types: Types;
  /** What a function binds that a client's method calls with a client, that client or what is taken out of it, and what the method is called on. */
  readonly #handed = new Map<Binding, { readonly isTransaction: boolean; readonly of: At[] }>();
  readonly #question: Question<On, Answer>;

  constructor(values: Values, types: Types, modules: readonly Module[]) {
    this.#values = values;
    this.#types = types;
    this.#question = new Question<On, Answer>(values.steps, {
      place: (on) =>
        "at" in on
          ? `${on.wanted} ${markOf(placeWritten(on.at))}`
          : `${on.wanted} of ${markOf(placeOf(on.madeBy))}`,
      same: (answer) => {
        if ("name" in answer) return `named ${answer.name}`;
        if ("type" in answer) return `typed ${answer.type}`;
        return "of" in answer ? `of ${LIBRARIES.indexOf(answer.of)}` : "is";
      },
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
      for (const { method, of, scope, node } of module.handed) {
        const on = { method, of: { module, scope, node: of } };
        for (const found of values.each({ module, scope, node })) this.#hands(found, on);
      }
    }
  }

  #hands(found: Found, { method, of }: { readonly method: string; readonly of: At }): void {
    if (!("at" in found) || !isFunction(found.at.node)) return;
    const { node, scope } = found.at;
    const client = node.params[HANDS_TO.get(method) ?? 0];
    for (const name of client === undefined ? [] : boundNames(client)) {
      const binding = scopeWithin(node, scope).find(name);
      if (binding === undefined) continue;
      const known = this.#handed.get(binding);
      const isTransaction = TRANSACTIONS.has(method) || known?.isTransaction === true;
      this.#handed.set(binding, { isTransaction, of: [...(known?.of ?? []), of] });
    }
  }

  /** Whether it offers the tables. */
  is(at: At): boolean {
    return this.#isKnown(at, "client", [KNOWN_CLIENT]);
  }

  /** Whether it runs SQL, as one of these libraries' clients do. */
  runs(at: At, libraries: readonly Library[]): boolean {
    return this.#isKnown(
      at,
      "runner",
      libraries.map((each) => must(KNOWN_RUNNER.get(each))),
    );
  }

  /** The libraries whose client it is, as far as the text says what made it. */
  madeBy(at: At): readonly Library[] {
    return this.#question
      .ask({ at, wanted: "runner" })
      .flatMap((each) => ("of" in each ? [each.of] : []));
  }

  #isKnown(at: At, wanted: Wanted, known: readonly Known[]): boolean {
    return this.#question.ask({ at, wanted }).some((each) => {
      if ("name" in each) return known.some(({ names }) => names.test(each.name));
      if ("type" in each) return known.some(({ types }) => types.test(each.type));
      return "isClient" in each;
    });
  }

  /** Whether a name was taken out of a client: `const { loan } = prisma`, `async ({ loan }) => …`. */
  holds(named: Named): boolean {
    const { binding, module } = named;
    const { path, scope, value, within } = binding;
    const owner = path?.at(-2);
    if (owner !== undefined && CLIENT.test(owner)) return true;
    if (path?.length !== 1) return false;
    if (value !== undefined && this.is({ module, scope, node: value })) return true;
    if (this.#handed.get(binding)?.isTransaction === true) return true;
    if (within === undefined) return false;
    return this.#types
      .of({ type: within, module, scope })
      .some((each) => CLIENT_TYPE.test(writtenType(each)));
  }

  #value(found: Found, wanted: Wanted, told: Told): void {
    const { tell, pass, unsaid } = told;
    if ("whole" in found) return;
    if ("package" in found) {
      unsaid(found.name.split(".").at(-1));
      tellMaker(found, wanted, tell);
    } else if ("global" in found) unsaid();
    else if ("binding" in found) {
      const { binding, module } = found;
      const { value, scope, isRest, path } = binding;
      const handed = path?.length === 1 ? undefined : this.#handed.get(binding);
      if (handed !== undefined) {
        if (handed.isTransaction) tell({ isClient: true });
        for (const at of handed.of) pass({ at, wanted });
      } else if (isRest === true && value !== undefined) {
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
      if (HANDS_OUT.has(method ?? "") && wanted === "runner") {
        pass({ at: { ...at, node: callee.object }, wanted });
      }
    }
    for (const made of this.#values.each({ ...at, node: callee })) {
      const answers = "at" in made ? this.#values.returned(made.at) : [];
      for (const answer of answers) pass({ at: answer, wanted });
      if (answers.length > 0) continue;
      if ("package" in made && made.name === "drizzle") {
        tell({ isClient: true });
        tellMaker(made, wanted, tell);
      } else if ("package" in made && tellMaker(made, wanted, tell)) {
        // What a driver makes is told by who made it.
      } else {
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
      else if ("package" in found && wanted === "runner") {
        tell({ name });
        tellMaker(found, wanted, tell);
      }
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
    for (const each of typings) {
      const type = writtenType(each);
      if (type !== "") tell({ type });
      const library = libraryOf(importedFrom(each) ?? "");
      if (library !== undefined) tell({ of: library });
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
}

/** What a type is written with; nothing for one that says what the value holds instead. */
function writtenType({ type, module }: Typing): string {
  const hasMembers = type.type === "TSInterfaceDeclaration" || isClass(type);
  // Of a class or an interface what stands before its members, the names of what it extends among it.
  const end = hasMembers ? type.body.start : type.end;
  return hasMembers || !KNOWN.test(type.type) ? module.text.slice(type.start, end) : "";
}

/** The module a type is imported from by its name. */
function importedFrom({ type, module }: Typing): string | undefined {
  if (type.type !== "TSTypeReference") return undefined;
  let name: Node = type.typeName;
  while (name.type === "TSQualifiedName") name = name.left;
  return name.type === "Identifier" ? module.top.names.get(name.name)?.from?.specifier : undefined;
}

/** Tells the library a package's name is of, and that it runs SQL where it is a driver's own; whether it told that. */
function tellMaker(
  { package: from, name }: { readonly package: string; readonly name: string },
  wanted: Wanted,
  tell: Told["tell"],
): boolean {
  const library = libraryOf(from);
  if (library !== undefined) tell({ of: library });
  // Bun's client reaches either database.
  const isDriver =
    (library !== undefined && !from.startsWith("drizzle-orm")) ||
    (from === "bun" && name === "SQL");
  if (!isDriver || wanted !== "runner") return false;
  tell({ isClient: true });
  return true;
}

/** Types that say what a value holds, so that a value of one is no client by its name. */
const KNOWN =
  /^(?:TS(?:String|Number|Boolean|Null|Undefined|Void|BigInt|Symbol|Never)Keyword|TSLiteralType|TSTypeLiteral|TSInterfaceDeclaration|TSFunctionType|TSMethodSignature|Class\w+|Function\w+|ArrowFunctionExpression|ObjectExpression)$/;
