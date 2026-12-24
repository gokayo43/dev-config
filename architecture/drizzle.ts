/**
 * Which tables a program built on Drizzle reads and writes: each table
 * followed by object from the call that declares it, relational
 * queries by the relations declared, and the SQL written as text. Every place
 * a table, or something that holds tables, is mentioned is accounted for: it
 * is a use the reader knows, one that goes nowhere, or it is unread.
 */
import type { Node } from "oxc-parser";

import { Clients } from "./clients.ts";
import { type At, boundNames, type Module, type ModuleFacts } from "./facts.ts";
import { Fields } from "./fields.ts";
import { LIBRARIES, type Library } from "./libraries.ts";
import { type Spoken, spokenIn } from "./spoken.ts";
import { mayHoldSql, SqlText } from "./sql-text.ts";
import { bare, keyOf, said, calledName } from "./syntax.ts";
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
import { type Found, heldBy, moduleOf, placeOf, type Spot, type Values } from "./values.ts";
import { markOf, Question } from "./walk.ts";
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
const NAMES = new Set([
  "select",
  "selectDistinct",
  "selectDistinctOn",
  "returning",
  "for",
  "groupBy",
  "orderBy",
]);
const FINDERS = new Set(["findFirst", "findMany"]);
/** What declares a table, in either dialect, and the makers of tables whose names this reader does not follow. */
const TABLES = LIBRARIES.flatMap(({ tables }) => tables);
const MAKERS = LIBRARIES.flatMap(({ makers }) => makers);

type Call = Extract<Node, { type: "CallExpression" }>;
type Member = Extract<Node, { type: "MemberExpression" }>;

/** What an expression stands for, as far as tables go. */
type Holds =
  | { readonly tables: readonly string[] }
  /** A file taken whole, or a literal, with tables among what it holds. */
  | "collection"
  /** A client's `query`, or one of the queries it offers. */
  | "query"
  | undefined;

/** The options of one relational query, or of what it reads by a relation. */
interface Options {
  readonly table: string;
  readonly at: At;
}

export function readDrizzle(program: Program): TableReading {
  return new Drizzle(program).read();
}

class Drizzle {
  readonly #values: Values;
  readonly #types: Types;
  readonly #fields: Fields;
  readonly #program: Program;
  readonly #tally = new Tally();
  readonly #spoken: Spoken;
  /** Every table, by the libraries whose call declares one of its name. */
  readonly #tables = new Map<string, Set<Library>>();
  /** The tables each file handles. */
  readonly #handled = new Map<string, Set<string>>();
  /** The table each name `db.query` offers stands for; more than one where two tables share the name. */
  readonly #queried = new Map<string, Set<string>>();
  readonly #relations = new Map<string, Map<string, string>>();
  readonly #finds: { readonly at: At; readonly call: Call }[] = [];

  /** Which tables something stands for, one for each value it may have. */
  readonly #isTable: Question<Spot, string>;
  /** Those it stands for or holds. */
  readonly #holdsTable: Question<Spot, string>;
  /** Whether it is a query built under a name, `(…).as("recent")`, for each value it may have. */
  readonly #isBuilt: Question<At, "yes" | "no">;

  constructor(program: Program) {
    this.#program = program;
    const { values } = program;
    this.#spoken = spokenIn(program.facts, values.graph);
    this.#values = values;
    this.#types = new Types(values);
    this.#fields = new Fields(values, this.#types);
    this.#isTable = new Question<Spot, string>(values.steps, {
      place: placeOf,
      work: (on, { tell, pass }) => {
        for (const found of values.each(on)) {
          if (!("at" in found)) continue;
          const table = this.#declared(found.at);
          if (table !== undefined) tell(table);
          const original = this.#aliased(found.at);
          if (original !== undefined) pass(original);
        }
      },
    });
    this.#holdsTable = new Question<Spot, string>(values.steps, {
      place: placeOf,
      work: (on, { tell, pass }) => {
        for (const table of this.#tablesOf(on)) tell(table);
        for (const { at } of values.changes(on)) pass(at);
        for (const found of values.each(on)) {
          if ("whole" in found) for (const { spot } of values.exports(found.whole)) pass(spot);
          else if ("at" in found) for (const { at } of heldBy(found.at)) pass(at);
        }
      },
    });
    this.#isBuilt = new Question<At, "yes" | "no">(values.steps, {
      place: placeOf,
      work: (on, { tell, pass }) => {
        for (const found of values.each(on)) {
          const { node } = "at" in found ? found.at : on;
          const callee = node.type === "CallExpression" ? bare(node.callee) : undefined;
          if (!("at" in found) || callee === undefined) tell("no");
          else if (
            callee.type === "MemberExpression" &&
            keyOf(callee.property, callee.computed) === "as"
          ) {
            tell("yes");
          } else {
            const fn = values.follow({ ...found.at, node: callee });
            const answers = "at" in fn ? values.returned(fn.at) : [];
            for (const each of answers) pass(each);
            if (answers.length === 0) tell("no");
          }
        }
      },
    });
  }

  read(): TableReading {
    const modules = this.#opened(this.#handing());
    const clients = new Clients(this.#values, this.#types, modules);
    const texts = new SqlText(this.#values, this.#tally, {
      tablesOf: (at) => this.#tablesOf(at),
      libraries: this.#spoken.all,
      clients,
      types: this.#types,
      functions: this.#program.sql,
    });
    visitEach(this.#values, modules, (at, around) => {
      this.#visit(at, around, clients, texts);
      texts.visit(at, around.at(-1));
    });
    for (const { at, call } of this.#finds) this.#find(at, call);
    texts.finish({
      tables: new Map([...this.#tables].map(([table, by]) => [table, { table, by }])),
      librariesOf: this.#spoken.within({ by: this.#tables, in: this.#handled }),
    });
    return {
      tables: new Set(this.#tables.keys()),
      uses: this.#tally.uses,
      unread: this.#tally.unread,
      handsOut: (file) =>
        new Set(this.#values.exports(file).flatMap(({ spot }) => this.#tablesWithin(spot))),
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
      WORDS.some((word) => facts.words.has(word)) ||
      mayHoldSql(facts, this.#program.sql, this.#spoken.all);
    return [...this.#program.facts]
      .filter(([file, facts]) => taking.has(file) || opens(facts))
      .map(([file]) => this.#values.module(file))
      .filter((module) => module !== undefined);
  }

  /**
   * What stands at a client's `query`: the whole of it, or the key one of its
   * queries is taken by. The last two keys say so, those written there or those
   * a name was taken apart by. With `clients`, `query` is that of a known client.
   */
  #queriesAt(spot: Spot, clients?: Clients): readonly ("whole" | { readonly one: string })[] {
    return this.#values.each(spot).flatMap((found): ("whole" | { readonly one: string })[] => {
      const { key, of } = takenBy(found) ?? {};
      if (key === undefined || of === undefined) return [];
      if (key === "query" && this.#isClient(found, of, clients)) return ["whole"];
      const isOne =
        typeof of === "string"
          ? of === "query"
          : this.#values.each(of).some((owner) => takenBy(owner)?.key === "query");
      return isOne ? [{ one: key }] : [];
    });
  }

  #isClient(found: Found, of: At | string, clients: Clients | undefined): boolean {
    if (clients === undefined) return true;
    if ("binding" in found) return clients.holds(found);
    return typeof of !== "string" && clients.is(of);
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
        .filter(([, { words }]) => [...TABLES, "query"].some((word) => words.has(word)))
        .map(([file]) => file),
    );
    for (const file of seen) {
      for (const { name, spot } of this.#values.exports(file)) {
        const tables = this.#tablesOf(spot);
        if (tables.length > 0) {
          this.#queried.set(name, new Set([...(this.#queried.get(name) ?? []), ...tables]));
        }
        if (this.#tablesWithin(spot).length > 0 || this.#queriesAt(spot).length > 0) {
          handing.add(file);
        }
      }
      if (handing.has(file)) for (const each of importers.get(file) ?? []) seen.add(each);
    }
    return handing;
  }

  /** What Drizzle names what an expression comes to; none where it is not Drizzle's. */
  #ofLibrary(at: At): string | undefined {
    const found = this.#values.follow(at);
    return "package" in found && /^drizzle-orm(?:\/|$)/.test(found.package)
      ? found.name
      : undefined;
  }

  #isLibrary(at: At, ...called: readonly string[]): boolean {
    return called.includes(this.#ofLibrary(at) ?? "");
  }

  /** The table a `pgTable(…)` or a `mysqlTable(…)` declares. */
  #declared({ node, ...at }: At): string | undefined {
    const isTable =
      node.type === "CallExpression" && this.#isLibrary({ ...at, node: node.callee }, ...TABLES);
    const [name] = isTable ? node.arguments : [];
    return name === undefined ? undefined : keyOf(name, true);
  }

  /** The table an `alias(…)` gives another name, or `.enableRLS()` hands on. */
  #aliased({ node, ...at }: At): At | undefined {
    if (node.type !== "CallExpression") return undefined;
    const callee = bare(node.callee);
    if (
      callee.type === "MemberExpression" &&
      keyOf(callee.property, callee.computed) === "enableRLS"
    ) {
      return { ...at, node: callee.object };
    }
    const [first] = node.arguments;
    const isAlias = this.#isLibrary({ ...at, node: callee }, "alias", "aliasedTable");
    return isAlias && first !== undefined ? { ...at, node: first } : undefined;
  }

  #tablesOf(spot: Spot): readonly string[] {
    return this.#isTable.ask(spot);
  }

  #tablesWithin(spot: Spot): readonly string[] {
    return this.#holdsTable.ask(spot);
  }

  #holds(at: At): Holds {
    const tables = this.#tablesOf(at);
    if (tables.length > 0) return { tables };
    if (this.#queriesAt(at).some((each) => each !== "whole" && this.#queried.has(each.one))) {
      return "query";
    }
    return this.#tablesWithin(at).length > 0 ? "collection" : undefined;
  }

  #visit(at: At, around: readonly Node[], clients: Clients, texts: SqlText): void {
    const { node } = at;
    switch (node.type) {
      case "Identifier":
      case "ThisExpression":
        if (names(node, around)) return;
        this.#handle(at);
        this.#mention(at, this.#holds(at) ?? this.#holdsQueries(at, clients), around);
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

  /** Notes which tables a file handles, where they may tell in which of two dialects its SQL is. */
  #handle(at: At): void {
    if (this.#spoken.all.length === 1) return;
    const { file } = at.module;
    const known = this.#handled.get(file) ?? new Set();
    for (const table of this.#tablesWithin(at)) known.add(table);
    this.#handled.set(file, known);
  }

  #holdsQueries(at: At, clients: Clients): Holds {
    return this.#queriesAt(at, clients).includes("whole") ? "query" : undefined;
  }

  #member(at: At, node: Member, around: readonly Node[], clients: Clients): void {
    const object = { ...at, node: node.object };
    if (this.#holdsAny(object)) {
      if (this.#holds(object) !== "collection") return;
      const holds = this.#holds(at);
      const key = keyOf(node.property, node.computed);
      const isLost = this.#values
        .each(at)
        .some((each) => "at" in each && placeOf(each.at) === placeOf(at));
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
    const queries = this.#queriesAt(object);
    if (queries.includes("whole")) {
      this.#queries(at, node, key, around, clients);
      return;
    }
    const isFinder =
      FINDERS.has(key ?? "") &&
      queries.some((each) => each !== "whole" && this.#queried.has(each.one));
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
      const isAsked = this.#queriesAt({ ...at, node: node.object }, clients).includes("whole");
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
    if (this.#ofLibrary(callee) !== undefined) return true;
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
      const named = { binding, module: at.module };
      // One of the queries, and no method of one.
      if (holds === "query") return this.#queriesAt(named).some((each) => each !== "whole");
      return this.#values
        .each(named)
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
    if (this.#ofLibrary(callee) !== undefined) {
      if (this.#isLibrary(callee, ...MAKERS)) this.#tally.stop(at);
      if (this.#isRelations(at)) this.#relate(at, node);
      if (this.#isLibrary(callee, ...TABLES)) {
        const name = this.#declared(at);
        if (name === undefined) this.#tally.stop(at);
        else {
          const by = LIBRARIES.filter(({ tables }) => this.#isLibrary(callee, ...tables));
          this.#tables.set(name, new Set([...(this.#tables.get(name) ?? []), ...by]));
        }
      }
      const tables = this.#tablesOf(at);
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
    if (name === "from") return this.#startsQuery(receiver);
    const then = WRITES.get(name);
    if (then === undefined) return false;
    const after = chained(node, around);
    return then.some((each) => after.includes(each));
  }

  /** A builder's method given something the text does not say is a table. */
  #built(at: At, name: string, table: At, texts: SqlText): void {
    if (this.#tablesOf(table).length > 0) return;
    if (texts.table(table)) return;
    if (this.#isBuilt.ask(table).includes("no"))
      this.#tally.stop(at, `${name}(${said(table.node)})`);
  }

  /** Whether a chain of calls begins with `select`, or is `update(…).set(…)`: `Array.from` and its like begin with none. */
  #startsQuery(receiver: At): boolean {
    const found = this.#values.follow(receiver);
    let node = "at" in found ? found.at.node : receiver.node;
    let isSet = false;
    while (node.type === "CallExpression" || node.type === "MemberExpression") {
      if (node.type === "MemberExpression") {
        const method = keyOf(node.property, node.computed) ?? "";
        if (method.startsWith("select") || (isSet && method === "update")) return true;
        isSet ||= method === "set";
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
    const [table] = this.#queriesAt({ ...at, node: callee.object }).flatMap((each) =>
      each === "whole" ? [] : [...(this.#queried.get(each.one) ?? [])],
    );
    if (table === undefined) {
      this.#tally.stop(at, said(callee));
      return;
    }
    this.#tally.use(at, table, "read");
    const [options] = call.arguments;
    if (options === undefined) return;
    new Question<Options, never>(this.#values.steps, {
      place: (on) => `${on.table} ${markOf(placeOf(on.at))}`,
      work: (on, { pass }) => {
        this.#options(at, on, pass);
      },
    }).ask({ table, at: { ...at, node: options } });
  }

  #options(from: At, { table, at }: Options, pass: (on: Options) => void): void {
    const lacks = { of: table };
    const { fields, lost } = this.#fields.of(at);
    for (const { text, keys } of lost) {
      if (keys === undefined || keys.has("with")) this.#tally.stop(from, text, lacks);
    }
    for (const { key, value } of fields) {
      if (key !== "with") continue;
      const relations = this.#fields.of(value);
      for (const { text } of relations.lost) {
        this.#tally.stop(from, `with ${text} of ${table}`, lacks);
      }
      for (const each of relations.fields) {
        const target = this.#relations.get(table)?.get(each.key);
        if (target === undefined) {
          this.#tally.stop(from, `with ${each.key} of ${table}`, lacks);
        } else {
          this.#tally.use(from, target, "read");
          pass({ table: target, at: each.value });
        }
      }
    }
  }
}

/** The key a value is taken by, and what it is taken of: an expression, or the key before it. */
function takenBy(
  found: Found,
): { readonly key: string | undefined; readonly of: At | string } | undefined {
  if ("at" in found && found.at.node.type === "MemberExpression") {
    const { object, property, computed } = found.at.node;
    return { key: keyOf(property, computed), of: { ...found.at, node: object } };
  }
  if (!("binding" in found)) return undefined;
  const { path = [], scope, value } = found.binding;
  const isOnly = path.length === 1 && value !== undefined;
  return {
    key: path.at(-1),
    of: isOnly ? { module: found.module, scope, node: value } : (path.at(-2) ?? ""),
  };
}

/** The words a file uses that this reader looks for. */
const WORDS = [
  ...WRITES.keys(),
  ...JOINS,
  ...FINDERS,
  ...MAKERS,
  ...TABLES,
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
