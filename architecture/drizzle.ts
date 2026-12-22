/**
 * Which tables a program built on Drizzle reads and writes: each table
 * followed by object from the `mysqlTable` that declares it, relational
 * queries by the relations declared, and the SQL written as text. Every place
 * a table, or something that holds tables, is mentioned is accounted for: it
 * is a use the reader knows, one that goes nowhere, or it is unread.
 */
import type { Node } from "oxc-parser";

import { Clients } from "./clients.ts";
import { type At, boundNames, type Module, type ModuleFacts } from "./facts.ts";
import { Fields } from "./fields.ts";
import { mayHoldSql, SqlText } from "./sql-text.ts";
import { bare, type Binding, isFunction, keyOf, said, calledName } from "./syntax.ts";
import {
  type Given,
  givenTo,
  helped,
  names,
  type Program,
  standing,
  type TableReading,
  type TableUse,
  Tally,
  visitEach,
  isInNamespace,
  isKeptAs,
} from "./tables.ts";
import { Types } from "./types.ts";
import type { Found } from "./answers.ts";
import { moduleOf, type Values } from "./values.ts";
import { grouped } from "./walks.ts";

/** Each method that writes, with what may follow it to say that it is a builder's. */
const WRITES = new Map([
  ["insert", ["values", "select"]],
  ["update", ["set"]],
  ["delete", ["where"]],
]);
const JOINS = new Set(
  ["left", "right", "inner", "full", "cross"].flatMap((side) => [
    `${side}Join`,
    `${side}JoinLateral`,
  ]),
);
/** Methods that take a table to name its columns, or the row lock's table, and read none of it. */
const NAMES = new Set(["select", "selectDistinct", "returning", "for", "groupBy", "orderBy"]);
const FINDERS = new Set(["findFirst", "findMany"]);
/** Makers of tables whose names this reader does not follow. */
const MAKERS = ["mysqlTableCreator", "mysqlSchema"];

type Call = Extract<Node, { type: "CallExpression" }>;
type Member = Extract<Node, { type: "MemberExpression" }>;

/** What an expression stands for, as far as tables go. */
type Holds =
  | { readonly tables: readonly string[] }
  /** A file taken whole, or a literal, with tables among what it holds. */
  | "collection"
  /** One of the queries `db.query` offers. */
  | "query"
  | undefined;

export function readDrizzle(program: Program): TableReading {
  return new Drizzle(program).read();
}

class Drizzle {
  readonly #values: Values;
  readonly #types: Types;
  readonly #fields: Fields;
  readonly #program: Program;
  readonly #tally = new Tally();
  readonly #held = new Map<Binding, Holds>();
  readonly #tables = new Set<string>();
  /** The table each name `db.query` offers stands for; more than one where two tables share the name. */
  readonly #queried = new Map<string, Set<string>>();
  readonly #relations = new Map<string, Map<string, string>>();
  readonly #finds: { readonly at: At; readonly call: Call }[] = [];

  constructor(program: Program) {
    this.#program = program;
    this.#values = program.values;
    this.#types = new Types(program.values);
    this.#fields = new Fields(program.values, this.#types);
  }

  read(): TableReading {
    const modules = this.#opened(this.#handing());
    const clients = new Clients(this.#values, this.#types, modules);
    const texts = new SqlText(this.#values, this.#tally, {
      tablesOf: (at) => this.#tablesOf(at),
      clients,
      functions: this.#program.sql,
    });
    visitEach(this.#values, modules, (at, around) => {
      this.#visit(at, around, clients, texts);
      texts.visit(at, around.at(-1));
    });
    for (const { at, call } of this.#finds) this.#find(at, call);
    texts.finish(new Map([...this.#tables].map((table) => [table.toLowerCase(), table])));
    return {
      tables: this.#tables,
      uses: this.#tally.uses,
      unread: this.#tally.unread,
      handsOut: (file) =>
        new Set(this.#exportsOf(file).flatMap(({ found }) => this.#tablesWithin(found))),
    };
  }

  /** The files that take a table of another, or use a word this reader knows. */
  #opened(handing: ReadonlySet<string>): Module[] {
    const taking = new Set(
      this.#values.graph.edges
        .filter(({ to, runtime }) => runtime && handing.has(to))
        .map(({ from }) => from),
    );
    const opens = (facts: ModuleFacts): boolean =>
      WORDS.some((word) => facts.words.has(word)) || mayHoldSql(facts, this.#program.sql);
    return [...this.#program.facts]
      .filter(([file, facts]) => taking.has(file) || opens(facts))
      .map(([file]) => this.#values.module(file))
      .filter((module) => module !== undefined);
  }

  /** Whether a value may be a client's `query`, or one of the queries in it. */
  #isQuery(found: Found): boolean {
    if (!("at" in found) && !("binding" in found)) return false;
    const path = "at" in found ? this.#path(found.at) : (found.binding.path ?? []);
    return path.slice(-2).includes("query");
  }

  /** Every file that exports a table, its own or one it hands on, or a client's `query`; each table is then a name of `db.query`. */
  #handing(): Set<string> {
    const importers = grouped(
      this.#values.graph.edges.filter(({ runtime }) => runtime),
      ({ to }) => to,
      ({ from }) => from,
    );
    const handing = new Set<string>();
    const seen = new Set(
      [...this.#program.facts]
        .filter(([, { words }]) => words.has("mysqlTable") || words.has("query"))
        .map(([file]) => file),
    );
    for (const file of seen) {
      for (const { name, found } of this.#exportsOf(file)) {
        const tables = this.#tablesIn(found);
        if (tables.length > 0) {
          this.#queried.set(name, new Set([...(this.#queried.get(name) ?? []), ...tables]));
        }
        if (this.#tablesWithin(found).length > 0 || this.#isQuery(found)) handing.add(file);
      }
      if (handing.has(file)) for (const each of importers.get(file) ?? []) seen.add(each);
    }
    return handing;
  }

  #exportsOf(file: string): { readonly name: string; readonly found: Found }[] {
    return this.#values.graph
      .exported(file)
      .flatMap((name) => this.#values.exported(file, name).map((found) => ({ name, found })));
  }

  #isLibrary(at: At, name?: string): boolean {
    const found = this.#values.follow(at);
    return (
      "package" in found &&
      /^drizzle-orm(?:\/|$)/.test(found.package) &&
      (name === undefined || found.name === name)
    );
  }

  /** The table a `mysqlTable(…)` declares. */
  #declared({ node, ...at }: At): string | undefined {
    const isTable =
      node.type === "CallExpression" && this.#isLibrary({ ...at, node: node.callee }, "mysqlTable");
    const [name] = isTable ? node.arguments : [];
    return name === undefined ? undefined : keyOf(name, true);
  }

  #tablesIn(found: Found): string[] {
    if (!("at" in found) || found.at.node.type !== "CallExpression") return [];
    const declared = this.#declared(found.at);
    if (declared !== undefined) return [declared];
    const { callee, arguments: given } = found.at.node;
    const [first] = given;
    return first !== undefined && this.#isAlias({ ...found.at, node: callee })
      ? this.#tablesOf({ ...found.at, node: first })
      : [];
  }

  #isAlias(callee: At): boolean {
    return this.#isLibrary(callee, "alias") || this.#isLibrary(callee, "aliasedTable");
  }

  /** The tables an expression stands for, one for each side of a condition. */
  #tablesOf(at: At): string[] {
    return [...new Set(this.#values.each(at).flatMap((found) => this.#tablesIn(found)))];
  }

  /** The table something is, or the tables a file taken whole, or a literal, holds. */
  #tablesWithin(found: Found, seen: ReadonlySet<unknown> = new Set()): string[] {
    const tables = this.#tablesIn(found);
    if (tables.length > 0) return tables;
    const key = "whole" in found ? found.whole : "at" in found ? found.at.node : undefined;
    if (key === undefined || seen.has(key)) return [];
    const within = (each: Found): string[] => this.#tablesWithin(each, new Set([...seen, key]));
    if ("whole" in found) return this.#exportsOf(found.whole).flatMap((each) => within(each.found));
    const own = "at" in found ? literalParts(found.at.node) : [];
    const later = this.#values.changes(found).map(({ at }) => at);
    const at = "at" in found ? found.at : undefined;
    return [...own.flatMap((node) => (at === undefined ? [] : [{ ...at, node }])), ...later]
      .flatMap((each) => this.#values.each(each))
      .flatMap(within);
  }

  #holds(at: At): Holds {
    const node = bare(at.node);
    const binding = node.type === "Identifier" ? at.scope.find(node.name) : undefined;
    if (binding === undefined) return this.#heldBy(at);
    if (this.#held.has(binding)) return this.#held.get(binding);
    const holds = this.#heldBy(at);
    this.#held.set(binding, holds);
    return holds;
  }

  #heldBy(at: At): Holds {
    const tables = this.#tablesOf(at);
    if (tables.length > 0) return { tables };
    if (this.#path(at).at(-2) === "query") return "query";
    const isCollection = this.#values
      .each(at)
      .some((found) => this.#tablesWithin(found).length > 0);
    return isCollection ? "collection" : undefined;
  }

  /** The keys that lead to an expression, through the constants it is taken apart into: `db.query.books` is `query`, `books`. */
  #path({ node: written, ...at }: At, depth = 0): string[] {
    const node = bare(written);
    if (depth > 16) return [];
    if (node.type === "MemberExpression") {
      return [
        ...this.#path({ ...at, node: node.object }, depth + 1),
        keyOf(node.property, node.computed) ?? "",
      ];
    }
    if (node.type !== "Identifier") return [];
    const found = this.#values.follow({ ...at, node });
    if ("at" in found) return found.at.node === node ? [] : this.#path(found.at, depth + 1);
    if (!("binding" in found)) return [];
    // What a name was taken out of may be no more than its keys.
    const { binding, module } = found;
    const isOne = binding.kind === "const" || binding.kind === "variable";
    if (!isOne || binding.value === undefined || binding.path === undefined) return [];
    return [
      ...this.#path({ module, scope: binding.scope, node: binding.value }, depth + 1),
      ...binding.path,
    ];
  }

  #visit(at: At, around: readonly Node[], clients: Clients, texts: SqlText): void {
    const { node } = at;
    switch (node.type) {
      case "Identifier":
      case "ThisExpression":
        if (names(node, around)) return;
        this.#mention(at, this.#holds(at) ?? this.#queriesOf(at, clients), around);
        return;
      case "ImportExpression":
        this.#mention(at, this.#holds(at), around);
        return;
      case "MemberExpression":
        this.#member(at, node, around, clients);
        return;
      case "CallExpression":
        this.#call(at, node, around, clients, texts);
        return;
      default:
    }
  }

  /** Whether a name stands for a client's `query`. */
  #queriesOf(at: At, clients: Clients): Holds {
    const isQueries = this.#values.each(at).some((found) => {
      if ("binding" in found) {
        const { binding, module } = found;
        return binding.path?.at(-1) === "query" && clients.holds(binding, module);
      }
      if (!("at" in found) || found.at.node.type !== "MemberExpression") return false;
      const { object, property, computed } = found.at.node;
      return keyOf(property, computed) === "query" && clients.is({ ...found.at, node: object });
    });
    return isQueries ? "query" : undefined;
  }

  #member(at: At, node: Member, around: readonly Node[], clients: Clients): void {
    const object = { ...at, node: node.object };
    if (this.#holdsAny(object)) {
      if (this.#holds(object) !== "collection") return;
      const holds = this.#holds(at);
      const key = keyOf(node.property, node.computed);
      const isLost = this.#values.each(at).some((each) => "at" in each && each.at.node === node);
      if (holds !== undefined) this.#mention(at, holds, around);
      // A method of a list, a key worked out as the program runs or one the text does not show may hand out any of them.
      else if (isLost && key !== "length") this.#tally.stop(at);
      return;
    }
    this.#ofQuery(at, node, around, clients);
  }

  /** A member of a client's `query`, of one of the queries in it, or `query` itself. */
  #ofQuery(at: At, node: Member, around: readonly Node[], clients: Clients): void {
    const object = { ...at, node: node.object };
    const key = keyOf(node.property, node.computed);
    const path = this.#path(object);
    if (path.at(-1) === "query") {
      this.#queries(at, node, key, around, clients);
      return;
    }
    const isFinder =
      path.at(-2) === "query" && FINDERS.has(key ?? "") && this.#queried.has(path.at(-1) ?? "");
    if (!isFinder && (key !== "query" || !clients.is(object))) return;
    const { parent, child, depth } = standing(node, around);
    const isCalled = parent?.type === "CallExpression" && parent.callee === child;
    const isOwner = parent?.type === "MemberExpression" && parent.object === child;
    if (
      isCalled ||
      (!isFinder && (isOwner || this.#rests(at, "query", parent, child, around.slice(0, depth))))
    )
      return;
    this.#tally.stop(at);
  }

  /** Whether what a member stands on may hold a table at all, told from the names the whole of it begins with. */
  #holdsAny(at: At): boolean {
    const root = bare(at.node);
    const holdsAny = (node: Node): boolean => this.#holdsAny({ ...at, node });
    if (root.type === "MemberExpression") return holdsAny(root.object);
    if (root.type === "ConditionalExpression") {
      return holdsAny(root.consequent) || holdsAny(root.alternate);
    }
    if (root.type === "LogicalExpression") return holdsAny(root.left) || holdsAny(root.right);
    const isStart =
      root.type === "Identifier" ||
      root.type === "ThisExpression" ||
      moduleOf(root, at.scope) !== undefined;
    const holds = isStart ? this.#holds({ ...at, node: root }) : undefined;
    return holds !== undefined && holds !== "query";
  }

  /** One of the queries of `db.query`. */
  #queries(
    at: At,
    node: Member,
    key: string | undefined,
    around: readonly Node[],
    clients: Clients,
  ): void {
    if (key === undefined) {
      const isFound = chained(node, around).some((each) => FINDERS.has(each));
      const owner = bare(node.object);
      const isAsked =
        owner.type === "MemberExpression" && clients.is({ ...at, node: owner.object });
      if (this.#queried.size > 0 && (isFound || isAsked)) this.#tally.stop(at);
      return;
    }
    const tables = this.#queried.get(key);
    if (tables === undefined) return;
    const [only] = tables;
    if (tables.size > 1 || only === undefined) this.#tally.stop(at);
    else {
      this.#tally.use(at, only, "read");
      this.#mention(at, "query", around);
    }
  }

  /** One place where a table, a collection or a query stands: what is done with it there. */
  #mention(at: At, holds: Holds, around: readonly Node[]): void {
    if (holds === undefined) return;
    const { parent, child, depth } = standing(at.node, around);
    const isOwner = parent?.type === "MemberExpression" && parent.object === child;
    if (holds === "query") {
      const rests = this.#rests(at, holds, parent, child, around.slice(0, depth));
      if (!isOwner && !rests) this.#tally.stop(at);
      return;
    }
    const tables = holds === "collection" ? [] : holds.tables;
    if (isOwner) {
      if (tables.length > 0) this.#column(at, tables, parent, around.slice(0, depth));
      return;
    }
    const isText =
      parent?.type === "TemplateLiteral" &&
      around[depth - 1]?.type === "TaggedTemplateExpression" &&
      tables.length > 0;
    if (isText || this.#rests(at, holds, parent, child, around.slice(0, depth))) return;
    const given = givenTo(at.node, around);
    if (given === undefined) {
      if (!this.#isKept(at, around)) this.#tally.stop(at);
      return;
    }
    this.#given(at, tables, given, around);
  }

  /** A table, or with none named a collection, that a call takes. */
  #given(at: At, tables: readonly string[], given: Given, around: readonly Node[]): void {
    const callee = { ...at, node: given.call.callee };
    const isWhole = tables.length === 0;
    const does = isWhole
      ? undefined
      : (methodOf(given) ?? helped(this.#program.helpers, given, at));
    if (does !== undefined) {
      for (const table of tables) this.#tally.use(at, table, does);
      return;
    }
    const isHarmless = isWhole
      ? this.#isLibrary(callee, "drizzle")
      : this.#isHarmless(given, callee, around);
    if (!isHarmless) this.#tally.stop(at, said(given.call));
  }

  /** A column of a table: a foreign key where another table's declaration names it. */
  #column(at: At, tables: readonly string[], column: Node, around: readonly Node[]): void {
    const own = around
      .map((each) => this.#declared({ ...at, node: each }))
      .find((each) => each !== undefined);
    if (own !== undefined) {
      for (const table of tables) if (table !== own) this.#tally.use(at, table, "key");
      return;
    }
    const does = helped(this.#program.helpers, givenTo(column, around), at, "column");
    if (does !== undefined) for (const table of tables) this.#tally.use(at, table, does);
  }

  #isHarmless({ call }: Given, callee: At, around: readonly Node[]): boolean {
    const node = bare(call.callee);
    if (node.type === "MemberExpression") {
      if (NAMES.has(keyOf(node.property, node.computed) ?? "")) return true;
    }
    if (this.#isLibrary(callee)) return true;
    // `one(authors)` and `many(loans)`, which `relations` hands to the function it is given.
    return (
      ["one", "many"].includes(calledName(node, callee.scope) ?? "") &&
      around.some((each) => this.#isRelations({ ...callee, node: each }))
    );
  }

  /** Whether a value goes nowhere from here but to a name, each use of which is met in its turn. */
  #rests(
    at: At,
    holds: Holds,
    parent: Node | undefined,
    child: Node,
    around: readonly Node[],
  ): boolean {
    switch (parent?.type) {
      case "VariableDeclarator":
        return parent.init === child && !isInNamespace(around) && this.#isNamed(at, holds, parent);
      case "AssignmentExpression":
        return isKeptAs(at.scope, parent, child, around);
      case "ConditionalExpression":
      case "IfStatement":
        return parent.test === child;
      case "LogicalExpression":
        return parent.operator === "&&" && parent.left === child;
      case "ExportSpecifier":
      case "ExportDefaultDeclaration":
      case "ExpressionStatement":
      case "BinaryExpression":
      case "UnaryExpression":
        return true;
      default:
        return false;
    }
  }

  /** Whether a declaration gives what it holds to names this reader follows, taken out by their literal keys. */
  #isNamed(at: At, holds: Holds, parent: Node | undefined): boolean {
    if (parent?.type !== "VariableDeclarator") return false;
    // What is taken out of a table is a column.
    if (parent.id.type === "Identifier" || typeof holds === "object") return true;
    return boundNames(parent.id).every((name) => {
      const binding = at.scope.find(name);
      if (binding?.path === undefined) return false;
      if (holds === "query") {
        const { scope, value, path } = binding;
        // One of the queries, and no method of one.
        return (
          value !== undefined &&
          [...this.#path({ module: at.module, scope, node: value }), ...path].at(-2) === "query"
        );
      }
      return this.#values
        .named({ binding, module: at.module })
        .every((each) => !("binding" in each) || each.binding !== binding);
    });
  }

  /** Whether a value is written into a literal that rests. */
  #isKept(at: At, around: readonly Node[]): boolean {
    let { parent, child, depth } = standing(at.node, around);
    let isInside = false;
    while (
      parent?.type === "ObjectExpression" ||
      parent?.type === "ArrayExpression" ||
      parent?.type === "SpreadElement" ||
      (parent?.type === "Property" && parent.value === child)
    ) {
      isInside = true;
      ({ parent, child, depth } = standing(parent, around.slice(0, depth)));
    }
    return isInside && this.#rests(at, "collection", parent, child, around.slice(0, depth));
  }

  #isRelations({ node, ...at }: At): boolean {
    return (
      node.type === "CallExpression" && this.#isLibrary({ ...at, node: node.callee }, "relations")
    );
  }

  #call(at: At, node: Call, around: readonly Node[], clients: Clients, texts: SqlText): void {
    const callee = { ...at, node: node.callee };
    if (this.#isLibrary(callee)) {
      if (MAKERS.some((name) => this.#isLibrary(callee, name))) this.#tally.stop(at);
      if (this.#isRelations(at)) this.#relate(at, node);
      if (this.#isLibrary(callee, "mysqlTable")) {
        const name = this.#declared(at);
        if (name === undefined) this.#tally.stop(at);
        else this.#tables.add(name);
      }
      const tables = this.#tablesIn({ at, names: [] });
      if (tables.length > 0) this.#mention(at, { tables }, around);
      return;
    }
    if (moduleOf(node, at.scope) !== undefined) {
      this.#mention(at, this.#holds(at), around);
      return;
    }
    const written = bare(node.callee);
    if (written.type !== "MemberExpression") return;
    const name = keyOf(written.property, written.computed) ?? "";
    const receiver = { ...at, node: written.object };
    if (FINDERS.has(name)) this.#finds.push({ at, call: node });
    else if (this.#isBuilder(name, node, receiver, around)) {
      const [table] = node.arguments;
      if (table !== undefined) this.#built(at, name, { ...at, node: table }, texts);
    }
  }

  #isBuilder(name: string, node: Call, receiver: At, around: readonly Node[]): boolean {
    if (JOINS.has(name)) return true;
    if (name === "from") return this.#startsSelect(receiver);
    const then = WRITES.get(name);
    if (then === undefined) return false;
    const after = chained(node, around);
    return then.some((each) => after.includes(each));
  }

  /** A builder's method given something the text does not say is a table. */
  #built(at: At, name: string, table: At, texts: SqlText): void {
    if (this.#tablesOf(table).length > 0 || texts.table(table)) return;
    const isKnown = this.#values.each(table).every((found) => this.#isQueryValue(found));
    if (!isKnown) this.#tally.stop(at, `${name}(${said(table.node)})`);
  }

  /** A query under a name, `(…).as("recent")`, which is read where it is built. */
  #isQueryValue(found: Found, depth = 0): boolean {
    if (!("at" in found) || found.at.node.type !== "CallExpression" || depth > 4) return false;
    const callee = bare(found.at.node.callee);
    if (callee.type === "MemberExpression" && keyOf(callee.property, callee.computed) === "as") {
      return true;
    }
    const fn = this.#values.follow({ ...found.at, node: callee });
    if (!("at" in fn) || !isFunction(fn.at.node)) return false;
    const answers = this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer));
    return answers.length > 0 && answers.every((answer) => this.#isQueryValue(answer, depth + 1));
  }

  /** Whether a chain of calls begins with `select`: `Array.from` and its like begin with none. */
  #startsSelect(receiver: At): boolean {
    const found = this.#values.follow(receiver);
    let node = "at" in found ? found.at.node : receiver.node;
    while (node.type === "CallExpression" || node.type === "MemberExpression") {
      if (node.type === "MemberExpression") {
        if ((keyOf(node.property, node.computed) ?? "").startsWith("select")) return true;
        node = bare(node.object);
      } else node = bare(node.callee);
    }
    return false;
  }

  /** `relations(books, ({ one }) => ({ author: one(authors, …) }))`. */
  #relate(at: At, node: Call): void {
    const [subject, declares] = node.arguments;
    if (subject === undefined || declares === undefined) return;
    const fn = this.#values.follow({ ...at, node: declares });
    if (!("at" in fn)) return;
    for (const table of this.#tablesOf({ ...at, node: subject })) {
      const known = this.#relations.get(table) ?? new Map<string, string>();
      this.#relations.set(table, known);
      for (const { key, value } of this.#values
        .returned(fn.at)
        .flatMap((answer) => this.#fields.of(answer).fields)) {
        const made = bare(value.node);
        const [other] = made.type === "CallExpression" ? made.arguments : [];
        const [target] = other === undefined ? [] : this.#tablesOf({ ...value, node: other });
        if (target !== undefined) known.set(key, target);
      }
    }
  }

  /** The tables one relational query reaches through its `with`. */
  #find(at: At, call: Call): void {
    const callee = bare(call.callee);
    if (callee.type !== "MemberExpression") return;
    const path = this.#path({ ...at, node: callee.object });
    const tables = path.at(-2) === "query" ? this.#queried.get(path.at(-1) ?? "") : undefined;
    const [table] = tables ?? [];
    if (table === undefined) {
      this.#tally.stop(at, said(callee));
      return;
    }
    this.#tally.use(at, table, "read");
    const [options] = call.arguments;
    if (options !== undefined) this.#options(at, table, { ...at, node: options });
  }

  #options(from: At, table: string, options: At): void {
    const { fields, lost } = this.#fields.of(options);
    for (const { text, keys } of lost) {
      if (keys === undefined || keys.has("with")) this.#tally.stop(from, text);
    }
    for (const { key, value } of fields) {
      if (key !== "with") continue;
      const relations = this.#fields.of(value);
      for (const { text } of relations.lost) this.#tally.stop(from, `with ${text} of ${table}`);
      for (const each of relations.fields) {
        const target = this.#relations.get(table)?.get(each.key);
        if (target === undefined) this.#tally.stop(from, `with ${each.key} of ${table}`);
        else {
          this.#tally.use(from, target, "read");
          this.#options(from, target, each.value);
        }
      }
    }
  }
}

/** The words a file uses that this reader looks for. */
const WORDS = [
  ...WRITES.keys(),
  ...JOINS,
  ...FINDERS,
  ...MAKERS,
  "mysqlTable",
  "from",
  "query",
  "$count",
];

/** What a call of the builder does with the table it is given. */
function methodOf({ call, argument, keys }: Given): TableUse["does"] | undefined {
  const callee = bare(call.callee);
  if (callee.type !== "MemberExpression" || argument !== 1 || keys.length > 0) return undefined;
  const name = keyOf(callee.property, callee.computed) ?? "";
  if (WRITES.has(name)) return "write";
  return name === "from" || name === "$count" || JOINS.has(name) ? "read" : undefined;
}

/** What a literal holds, each part by itself. */
function literalParts(node: Node): Node[] {
  const held =
    node.type === "ObjectExpression"
      ? node.properties.map((each) => (each.type === "SpreadElement" ? each : each.value))
      : node.type === "ArrayExpression"
        ? node.elements.filter((each) => each !== null)
        : [];
  return held.map((each) => (each.type === "SpreadElement" ? each.argument : each));
}

/** The names taken one after another of what is written here: `values`, `returning` for `insert(…).values(…).returning()`. */
function chained(node: Node, around: readonly Node[]): string[] {
  const taken: string[] = [];
  let at = standing(node, around);
  for (;;) {
    const { parent, child, depth } = at;
    if (parent?.type === "MemberExpression" && parent.object === child) {
      taken.push(keyOf(parent.property, parent.computed) ?? "");
    } else if (parent?.type !== "CallExpression" || parent.callee !== child) return taken;
    at = standing(parent, around.slice(0, depth));
  }
}
