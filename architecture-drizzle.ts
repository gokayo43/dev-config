/**
 * Which tables a program built on Drizzle reads and writes: each table
 * followed by object from the `mysqlTable` that declares it, relational
 * queries by the relations declared, and the SQL written as text.
 */
import type { Node } from "oxc-parser";

import type { Graph } from "./architecture-imports.ts";
import type { Helper } from "./architecture-map.ts";
import {
  bare,
  type Binding,
  isFunction,
  isRead,
  keyOf,
  lineAt,
  said,
  walk,
} from "./architecture-syntax.ts";
import {
  calledName,
  givenTo,
  mayHoldSql,
  type Given,
  SqlText,
  standing,
  type Stopped,
  strongest,
  type TableReading,
  type TableUse,
} from "./architecture-tables.ts";
import { grouped } from "./architecture-walks.ts";
import type { At, Found, Values } from "./architecture-values.ts";

/** What either reader is handed: the files it may read, opened as it asks for them. */
export interface Program {
  readonly values: Values;
  readonly graph: Graph;
  /** The files that are judged. */
  readonly files: readonly string[];
  readonly text: (file: string) => string;
  readonly helpers: readonly Helper[];
  /** Further functions whose text is SQL. */
  readonly sql: readonly string[];
}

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
const BUILDS =
  /mysqlTable|\.(?:insert|update|delete|from|\w+Join\w*)\(|\bquery\b|findFirst|findMany/;

/** What a name of a file stands for, as far as tables go. */
type Holds =
  | { readonly tables: readonly string[] }
  /** A file taken whole, or a literal, with tables among what it holds. */
  | { readonly among: readonly string[] }
  | { readonly query: true }
  | undefined;

type Call = Extract<Node, { type: "CallExpression" }>;
type ObjectLiteral = Extract<Node, { type: "ObjectExpression" }>;

export function readDrizzle(program: Program): TableReading {
  return new Drizzle(program).read();
}

class Drizzle {
  readonly #values: Values;
  readonly #program: Program;
  readonly #uses: TableUse[] = [];
  readonly #stopped: Stopped[] = [];
  readonly #holds = new Map<Binding, Holds>();
  readonly #tables = new Set<string>();
  /** The table each name `db.query` offers stands for; more than one where two tables share the name. */
  readonly #queried = new Map<string, Set<string>>();
  readonly #relations = new Map<string, Map<string, string>>();
  readonly #finds: { readonly at: At; readonly call: Call }[] = [];

  /** Each table by its name in the database, in lower case. */
  readonly #named = new Map<string, string>();
  readonly #texts: SqlText;

  constructor(program: Program) {
    this.#program = program;
    this.#values = program.values;
    this.#texts = new SqlText(program.values, {
      tablesOf: (at) => this.#tablesOf(at),
      named: this.#named,
      functions: new Set(program.sql),
    });
  }

  read(): TableReading {
    const { files, text, sql } = this.#program;
    const handing = this.#handing();
    const taking = new Set(
      this.#program.graph.edges
        .filter(({ to, runtime }) => runtime && handing.has(to))
        .map(({ from }) => from),
    );
    for (const file of files) {
      if (!taking.has(file) && !BUILDS.test(text(file)) && !mayHoldSql(text(file), sql)) continue;
      const module = this.#values.module(file);
      if (module === undefined) continue;
      walk(this.#values.parser, module.program, module.top, (node, scope, around) => {
        const at = { module, scope, node };
        this.#visit(at, around);
        this.#texts.visit(at, around.at(-1));
      });
    }
    for (const find of this.#finds) this.#find(find.at, find.call);
    for (const table of this.#tables) this.#named.set(table.toLowerCase(), table);
    const written = this.#texts.finish();
    return {
      tables: this.#tables,
      uses: [...this.#uses, ...written.uses],
      unread: [...this.#stopped, ...written.unread],
      handsOut: (file) => this.#handsOut(file),
    };
  }

  /** Every file that exports a table, its own or one it hands on. */
  #handing(): Set<string> {
    const { files, text, graph } = this.#program;
    const importers = grouped(
      graph.edges.filter(({ runtime }) => runtime),
      ({ to }) => to,
      ({ from }) => from,
    );
    const handing = new Set<string>();
    const queue = files.filter((file) => text(file).includes("mysqlTable"));
    const seen = new Set(queue);
    for (const file of queue) {
      const tables = this.#handsOut(file, true);
      if (tables.size === 0) continue;
      handing.add(file);
      for (const importer of importers.get(file) ?? []) {
        if (!seen.has(importer)) {
          seen.add(importer);
          queue.push(importer);
        }
      }
    }
    return handing;
  }

  #handsOut(file: string, named = false): Set<string> {
    const out = new Set<string>();
    for (const name of this.#program.graph.exported(file)) {
      const found = this.#values.exported(file, name);
      if (found === undefined) continue;
      const tables = this.#tablesIn(found);
      if (named && tables.length > 0) {
        const known = this.#queried.get(name) ?? new Set();
        for (const table of tables) known.add(table);
        this.#queried.set(name, known);
      }
      for (const table of tables.length > 0 ? tables : this.#among(found)) out.add(table);
    }
    return out;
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
    if (
      node.type !== "CallExpression" ||
      !this.#isLibrary({ ...at, node: node.callee }, "mysqlTable")
    ) {
      return undefined;
    }
    const [name] = node.arguments;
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

  /** The tables a file taken whole, or a literal, holds. */
  #among(found: Found, depth = 0): string[] {
    if (depth > 4) return [];
    const inside = (each: Found): string[] => {
      const tables = this.#tablesIn(each);
      return tables.length > 0 ? tables : this.#among(each, depth + 1);
    };
    if ("whole" in found) {
      return this.#program.graph.exported(found.whole).flatMap((name) => {
        const each = this.#values.exported(found.whole, name);
        return each === undefined ? [] : inside(each);
      });
    }
    if (!("at" in found)) return [];
    const { node } = found.at;
    const held =
      node.type === "ObjectExpression"
        ? node.properties.map((each) =>
            each.type === "SpreadElement" ? each.argument : each.value,
          )
        : node.type === "ArrayExpression"
          ? node.elements.filter((each) => each !== null)
          : [];
    return held.flatMap((each) =>
      this.#values
        .each({ ...found.at, node: each.type === "SpreadElement" ? each.argument : each })
        .flatMap(inside),
    );
  }

  /** What a name stands for, worked out once for all its uses. */
  #held(binding: Binding, at: At): Holds {
    if (binding.kind !== "import" && binding.kind !== "const") return undefined;
    if (this.#holds.has(binding)) return this.#holds.get(binding);
    const tables = this.#tablesOf(at);
    let holds: Holds;
    if (tables.length > 0) holds = { tables };
    else if (this.#path(at).at(-2) === "query") holds = { query: true };
    else {
      const among = this.#values.each(at).flatMap((found) => this.#among(found));
      holds = among.length > 0 ? { among } : undefined;
    }
    this.#holds.set(binding, holds);
    return holds;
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
    const binding = at.scope.find(node.name);
    if (binding?.kind !== "const" || binding.value === undefined || binding.path === undefined)
      return [];
    return [
      ...this.#path({ module: at.module, scope: binding.scope, node: binding.value }, depth + 1),
      ...binding.path,
    ];
  }

  #visit(at: At, around: readonly Node[]): void {
    const { node } = at;
    switch (node.type) {
      case "Identifier":
        this.#name(at, node.name, around);
        return;
      case "MemberExpression":
        this.#member(at, node, around);
        return;
      case "CallExpression":
        this.#call(at, node, around);
        return;
      default:
    }
  }

  #name(at: At, name: string, around: readonly Node[]): void {
    if (names(at.node, around)) return;
    const binding = at.scope.find(name);
    const held = binding === undefined ? undefined : this.#held(binding, at);
    if (held === undefined) return;
    if ("tables" in held) this.#mention(at, held.tables, around);
    else if ("query" in held) this.#handed(at, around);
    else this.#whole(at, held.among, around);
  }

  #member(
    at: At,
    node: Extract<Node, { type: "MemberExpression" }>,
    around: readonly Node[],
  ): void {
    const root = rootOf(node);
    const binding = root === undefined ? undefined : at.scope.find(root.name);
    const held =
      binding === undefined ? undefined : this.#held(binding, { ...at, node: root ?? node });
    if (held !== undefined && "among" in held) {
      const tables = this.#tablesOf(at);
      if (tables.length > 0) this.#mention(at, tables, around);
      return;
    }
    if (this.#path({ ...at, node: node.object }).at(-1) !== "query") return;
    const key = keyOf(node.property, node.computed);
    if (key === undefined) {
      if (this.#queried.size > 0 && FINDERS.has(this.#nextKey(node, around) ?? "")) {
        this.#stop(at, said(node));
      }
      return;
    }
    const tables = this.#queried.get(key);
    if (tables === undefined) return;
    const [only] = tables;
    if (tables.size > 1 || only === undefined) this.#stop(at, said(node));
    else {
      this.#use(at, only, "read");
      this.#handed(at, around);
    }
  }

  /** The key taken of what is written here, where one is. */
  #nextKey(node: Node, around: readonly Node[]): string | undefined {
    const { parent, child } = standing(node, around);
    return parent?.type === "MemberExpression" && parent.object === child
      ? keyOf(parent.property, parent.computed)
      : undefined;
  }

  /** A relational query that is not run where it stands. */
  #handed(at: At, around: readonly Node[]): void {
    const { parent, child } = standing(at.node, around);
    const isUsed =
      (parent?.type === "MemberExpression" && parent.object === child) ||
      (parent?.type === "VariableDeclarator" && parent.init === child);
    if (!isUsed) this.#stop(at, said(at.node));
  }

  #use({ module, node }: At, table: string, does: TableUse["does"]): void {
    const line = lineAt(module.text, node.start);
    this.#uses.push({ from: module.file, line, at: node.start, table, does });
  }

  #stop({ module, node }: At, text: string): void {
    this.#stopped.push({ from: module.file, line: lineAt(module.text, node.start), text });
  }

  #helper(given: Given | undefined, at: At, column: boolean): Helper["does"] | undefined {
    if (given === undefined) return undefined;
    const name = calledName(given.call.callee, at);
    const entries = this.#program.helpers.filter((helper) => {
      if (helper.name !== name) return false;
      const { table } = helper;
      if ("columnOf" in table) {
        return column && given.keys.length === 0 && table.columnOf === given.argument;
      }
      if (column) return false;
      return "key" in table
        ? given.keys.length === 1 && given.keys[0] === table.key
        : given.keys.length === 0 && table.argument === given.argument;
    });
    return strongest(entries);
  }

  #isRelations({ node, ...at }: At): boolean {
    return (
      node.type === "CallExpression" && this.#isLibrary({ ...at, node: node.callee }, "relations")
    );
  }

  /** One place a table stands: what is done with it there. */
  #mention(at: At, tables: readonly string[], around: readonly Node[]): void {
    const { parent, child, depth } = standing(at.node, around);
    if (around.some((each) => this.#isRelations({ ...at, node: each }))) return;
    const declares = around.find((each) => this.#declared({ ...at, node: each }) !== undefined);
    if (declares !== undefined) {
      const own = this.#declared({ ...at, node: declares });
      for (const table of tables) if (table !== own) this.#use(at, table, "key");
      return;
    }
    if (parent?.type === "MemberExpression" && parent.object === child) {
      const does = this.#helper(givenTo(parent, around.slice(0, depth)), at, true);
      if (does !== undefined) for (const table of tables) this.#use(at, table, does);
      return;
    }
    if (stays(parent, child, around[depth - 1])) return;
    const given = givenTo(at.node, around);
    if (given === undefined) {
      if (!isKept(at.node, around)) this.#stop(at, said(at.node));
      return;
    }
    const does = this.#method(given) ?? this.#helper(given, at, false);
    if (does !== undefined) for (const table of tables) this.#use(at, table, does);
    else if (!this.#isHarmless(given, at)) this.#stop(at, said(given.call));
  }

  #method({ call, argument, keys }: Given): "read" | "write" | undefined {
    const callee = bare(call.callee);
    if (callee.type !== "MemberExpression" || argument !== 1 || keys.length > 0) return undefined;
    const name = keyOf(callee.property, callee.computed) ?? "";
    if (WRITES.has(name)) return "write";
    return name === "from" || name === "$count" || JOINS.has(name) ? "read" : undefined;
  }

  #isHarmless({ call }: Given, at: At): boolean {
    const callee = bare(call.callee);
    return (
      (callee.type === "MemberExpression" &&
        NAMES.has(keyOf(callee.property, callee.computed) ?? "")) ||
      this.#isLibrary({ ...at, node: callee })
    );
  }

  /** A file or a literal with tables in it, named as a whole. */
  #whole(at: At, among: readonly string[], around: readonly Node[]): void {
    const { parent, child, depth } = standing(at.node, around);
    if (parent?.type === "MemberExpression" && parent.object === child) {
      if (keyOf(parent.property, parent.computed) === undefined && among.length > 0) {
        this.#stop(at, said(parent));
      }
      return;
    }
    if (stays(parent, child, around[depth - 1]) || isKept(at.node, around)) return;
    const given = givenTo(at.node, around);
    if (given === undefined) this.#stop(at, said(at.node));
    else if (!this.#isHarmless(given, at)) this.#stop(at, said(given.call));
  }

  #call(at: At, node: Call, around: readonly Node[]): void {
    if (this.#isLibrary({ ...at, node: node.callee }, "mysqlTable")) {
      const name = this.#declared(at);
      if (name === undefined) this.#stop(at, said(node));
      else this.#tables.add(name);
      return;
    }
    if (this.#isAlias({ ...at, node: node.callee })) {
      this.#mention(at, this.#tablesOf(at), around);
      return;
    }
    if (this.#isRelations(at)) {
      this.#relate(at, node);
      return;
    }
    const callee = bare(node.callee);
    if (callee.type !== "MemberExpression") return;
    const name = keyOf(callee.property, callee.computed) ?? "";
    if (FINDERS.has(name)) this.#finds.push({ at, call: node });
    else this.#builder(at, node, name, callee.object, around);
  }

  /** A builder's method given something the text does not say is a table. */
  #builder(at: At, node: Call, name: string, receiver: Node, around: readonly Node[]): void {
    const [table] = node.arguments;
    if (table === undefined) return;
    const then = WRITES.get(name);
    const builds =
      JOINS.has(name) ||
      (name === "from" && startsSelect(receiver)) ||
      (then?.includes(this.#nextKey(node, around) ?? "") ?? false);
    if (!builds || this.#tablesOf({ ...at, node: table }).length > 0) return;
    const given = { ...at, node: table };
    if (this.#texts.table(given)) return;
    const known = this.#values.each(given).every((found) => this.#isQueryValue(found));
    if (!known) this.#stop(at, `${name}(${said(table)})`);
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

  /** `relations(books, ({ one }) => ({ author: one(authors, …) }))`. */
  #relate(at: At, node: Call): void {
    const [subject, declares] = node.arguments;
    if (subject === undefined || declares === undefined) return;
    const fn = this.#values.follow({ ...at, node: declares });
    if (!("at" in fn)) return;
    for (const table of this.#tablesOf({ ...at, node: subject })) {
      const known = this.#relations.get(table) ?? new Map<string, string>();
      this.#relations.set(table, known);
      for (const answer of this.#values.returned(fn.at)) {
        const object = bare(answer.node);
        if (object.type !== "ObjectExpression") continue;
        for (const each of object.properties) {
          if (each.type === "SpreadElement" || each.value.type !== "CallExpression") continue;
          const [other] = each.value.arguments;
          const key = keyOf(each.key, each.computed);
          const [target] = other === undefined ? [] : this.#tablesOf({ ...answer, node: other });
          if (key !== undefined && target !== undefined) known.set(key, target);
        }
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
      this.#stop(at, said(callee));
      return;
    }
    this.#use(at, table, "read");
    const [options] = call.arguments;
    if (options !== undefined) this.#options(at, table, { ...at, node: options });
  }

  #options(from: At, table: string, options: At): void {
    this.#objects(from, options, (object, at) => {
      for (const each of object.properties) {
        if (each.type === "SpreadElement")
          this.#options(from, table, { ...at, node: each.argument });
        else if (keyOf(each.key, each.computed) === "with") {
          this.#with(from, table, { ...at, node: each.value });
        }
      }
    });
  }

  #with(from: At, table: string, relations: At): void {
    this.#objects(from, relations, (object, at) => {
      for (const each of object.properties) {
        if (each.type === "SpreadElement") {
          this.#with(from, table, { ...at, node: each.argument });
          continue;
        }
        const key = keyOf(each.key, each.computed);
        const target = key === undefined ? undefined : this.#relations.get(table)?.get(key);
        if (target === undefined) this.#stop(from, `with ${key ?? said(each.key)} of ${table}`);
        else {
          this.#use(from, target, "read");
          this.#options(from, target, { ...at, node: each.value });
        }
      }
    });
  }

  /** Each object an expression may be; what is neither one nor nothing at all is stopped at. */
  #objects(from: At, at: At, each: (object: ObjectLiteral, at: At) => void): void {
    for (const found of this.#values.each(at)) {
      if ("at" in found && found.at.node.type === "ObjectExpression") each(found.at.node, found.at);
      else if (!isNothing(found) && !namesNoWith(found)) this.#stop(from, said(at.node));
    }
  }
}

/** `true`, `false`, `null`, `undefined`: the values that stand where a query's part is taken or left. */
export function isNothing(found: Found): boolean {
  return (
    ("at" in found && found.at.node.type === "Literal") ||
    ("global" in found && found.global === "undefined")
  );
}

/** Whether the type of a name says that a query's options hold no relation. */
function namesNoWith(found: Found): boolean {
  if (!("binding" in found) || found.binding.type?.type !== "TSTypeLiteral") return false;
  return found.binding.type.members.every(
    (each) =>
      each.type === "TSPropertySignature" &&
      !["with", undefined].includes(keyOf(each.key, each.computed)),
  );
}

/** Whether an identifier only names something, or gives a name, and stands for no value here. */
export function names(node: Node, around: readonly Node[]): boolean {
  const parent = around.at(-1);
  switch (parent?.type) {
    case undefined:
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "VariableDeclarator":
      return parent.id === node;
    case "AssignmentPattern":
      return parent.left === node;
    case "Property":
      return around.at(-2)?.type === "ObjectPattern" || !isRead(node, parent);
    default:
      return !isRead(node, parent);
  }
}

function rootOf(node: Node): Extract<Node, { type: "Identifier" }> | undefined {
  let at = bare(node);
  while (at.type === "MemberExpression") at = bare(at.object);
  return at.type === "Identifier" ? at : undefined;
}

/** The places a value may stand in and go nowhere: named by a constant, exported, compared, tested, or in SQL, which is read as text. */
function stays(parent: Node | undefined, child: Node, around: Node | undefined): boolean {
  switch (parent?.type) {
    case "VariableDeclarator":
      return (
        around?.type === "VariableDeclaration" && around.kind === "const" && parent.init === child
      );
    case "TemplateLiteral":
      return around?.type === "TaggedTemplateExpression";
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

/** Whether a value is written into a literal a constant holds, where each use of the constant is met in its turn. */
function isKept(node: Node, around: readonly Node[]): boolean {
  let { parent, child, depth } = standing(node, around);
  let inside = false;
  while (
    parent?.type === "ObjectExpression" ||
    parent?.type === "ArrayExpression" ||
    parent?.type === "SpreadElement" ||
    (parent?.type === "Property" && parent.value === child)
  ) {
    inside = true;
    ({ parent, child, depth } = standing(parent, around.slice(0, depth)));
  }
  return (
    inside &&
    (parent?.type === "ExportDefaultDeclaration" || stays(parent, child, around[depth - 1]))
  );
}

/** Whether a chain of calls begins with `select`: `Array.from` and its like begin with none. */
function startsSelect(receiver: Node): boolean {
  let at = bare(receiver);
  for (;;) {
    if (at.type === "CallExpression") {
      const callee = bare(at.callee);
      if (callee.type !== "MemberExpression") return false;
      if ((keyOf(callee.property, callee.computed) ?? "").startsWith("select")) return true;
      at = bare(callee.object);
    } else if (at.type === "MemberExpression") at = bare(at.object);
    else return false;
  }
}
