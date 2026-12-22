/**
 * What a reader of tables answers, and what the readers of both libraries
 * share: which call an expression is given to, and the SQL a program writes
 * as text.
 */
import type { Node } from "oxc-parser";

import type { Helper } from "./architecture-map.ts";
import { type Piece, readSql, type SqlReading, type SqlUse } from "./architecture-sql.ts";
import { bare, isFunction, keyOf, lineAt, said } from "./architecture-syntax.ts";
import type { At, Found, Module, Values } from "./architecture-values.ts";

/** One thing a file does with a table. A `key` is a foreign key's reference. */
export interface TableUse {
  readonly from: string;
  readonly line: number;
  /** Where in the file's text it stands. */
  readonly at: number;
  readonly table: string;
  readonly does: "read" | "write" | "key";
  /** Prisma alone: the select, include, where and orderBy of a read of this model. */
  readonly parts?: readonly Part[];
}

/** One part of a Prisma query: a named piece, with the file it is imported from, or one written where it stands. */
export type Part = { readonly piece: string } | { readonly byHand: string };

/** Where a reader stopped. */
export interface Stopped {
  readonly from: string;
  readonly line: number;
  readonly text: string;
}

export interface TableReading {
  readonly tables: ReadonlySet<string>;
  readonly uses: readonly TableUse[];
  readonly unread: readonly Stopped[];
  /** The tables one file hands to whoever imports it. */
  readonly handsOut: (file: string) => ReadonlySet<string>;
}

/** The name a call is written with: its last part, and for an import the name its module gave it. */
export function calledName(callee: Node, at: Pick<At, "scope">): string | undefined {
  const node = bare(callee);
  if (node.type === "MemberExpression") return keyOf(node.property, node.computed);
  if (node.type !== "Identifier") return undefined;
  const from = at.scope.find(node.name)?.from;
  return from === undefined || from.name === "*" || from.name === "default" ? node.name : from.name;
}

type Call = Extract<Node, { type: "CallExpression" | "NewExpression" }>;

/** The call a value is an argument of, whole or inside the literals it is written in. */
export interface Given {
  readonly call: Call;
  /** Which argument, from 1. */
  readonly argument: number;
  /** The keys that lead from the argument to the value; empty where it is the argument itself. */
  readonly keys: readonly string[];
}

/** What stands around a value once everything that hands it on unchanged is passed: `as`, `await`, a condition's side. */
export function standing(
  node: Node,
  around: readonly Node[],
): { readonly parent: Node | undefined; readonly child: Node; readonly depth: number } {
  let child = node;
  for (let depth = around.length - 1; depth >= 0; depth -= 1) {
    const parent = around[depth];
    if (parent === undefined) break;
    const passes =
      bare(parent) !== parent ||
      (parent.type === "ConditionalExpression" && parent.test !== child) ||
      (parent.type === "LogicalExpression" && (parent.operator !== "&&" || parent.right === child));
    if (!passes) return { parent, child, depth };
    child = parent;
  }
  return { parent: undefined, child, depth: -1 };
}

export function givenTo(node: Node, around: readonly Node[]): Given | undefined {
  const keys: string[] = [];
  let { parent, child, depth } = standing(node, around);
  for (;;) {
    switch (parent?.type) {
      case "CallExpression":
      case "NewExpression": {
        const argument = parent.arguments.findIndex((each) => each === child) + 1;
        return argument === 0 ? undefined : { call: parent, argument, keys: keys.toReversed() };
      }
      case "Property":
        if (parent.value !== child) return undefined;
        keys.push(keyOf(parent.key, parent.computed) ?? "");
        break;
      case "ObjectExpression":
      case "ArrayExpression":
      case "SpreadElement":
        break;
      default:
        return undefined;
    }
    ({ parent, child, depth } = standing(parent, around.slice(0, depth)));
  }
}

/** What the map's entries for one place in one function say it does: a write where any of them says so. */
export function strongest(entries: readonly Helper[]): Helper["does"] | undefined {
  return entries.some(({ does }) => does === "write") ? "write" : entries[0]?.does;
}

const TEMPLATES: ReadonlySet<string> = new Set(["sql", "$queryRaw", "$executeRaw"]);
/** Methods whose first argument is SQL and nothing else. */
const UNSAFE: ReadonlySet<string> = new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
/** Methods many libraries name so; what is no text is taken for SQL only where a type says it is a string. */
const RUNS: ReadonlySet<string> = new Set(["execute", "query", "$queryRaw", "$executeRaw"]);

const LIBRARY = /^(?:drizzle-orm(?:\/|$)|@prisma\/client(?:\/|$))/;
const STATEMENTS =
  "select|insert\\s+(?:ignore\\s+)?into|replace\\s+into|update|delete|truncate|with|load\\s+data|(?:create|alter|drop|rename)\\s+(?:temporary\\s+)?table";
/** A statement from its first words, in one case: prose begins with a capital alone. */
const beginning = (before: string): RegExp =>
  new RegExp(
    `${before}\\s*(?:${STATEMENTS}|${STATEMENTS.replaceAll(/[a-z]{2,}/g, (word) => word.toUpperCase())})\\s`,
  );
const STATEMENT = beginning("^");
/** A part of a statement, by a keyword in capitals or a name in backticks, which prose has not. */
const FRAGMENT = /\b(?:from|join|into|update|table)\s+`|\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+[\w`]/;

const QUOTED = beginning("[\"'`]");
const RUNNING = /\bsql\b|\$(?:query|execute)Raw|\.(?:query|execute|raw)\b/;

/** Whether a file's text may hold SQL at all, so that a file without any is not opened a second time. */
export const mayHoldSql = (text: string, functions: readonly string[]): boolean =>
  RUNNING.test(text) ||
  QUOTED.test(text) ||
  FRAGMENT.test(text) ||
  functions.some((name) => text.includes(name));

type Pieces = Piece<At>[];

interface Site {
  readonly module: Module;
  readonly node: Node;
  readonly reading: SqlReading<At>;
  /** The texts of other files this one is built with, each read where it is written. */
  readonly borrowed: readonly Site[];
}

/** One text while it is put together from its fragments. */
interface Text {
  readonly file: string;
  readonly borrowed: Site[];
  readonly through: readonly Node[];
}

export interface SqlRules {
  /** The tables an expression stands for; none where it is no table. */
  readonly tablesOf: (at: At) => readonly string[];
  /** The table a name in the database is, the name in lower case. */
  readonly named: ReadonlyMap<string, string>;
  /** Further functions whose text is SQL. */
  readonly functions: ReadonlySet<string>;
}

/** The SQL of a program, gathered site by site and judged once all of it is known. */
export class SqlText {
  readonly #values: Values;
  readonly #rules: SqlRules;
  readonly #sites: Site[] = [];
  readonly #fragments = new Map<Node, Site>();
  readonly #stopped: Stopped[] = [];
  /** Every node already read as part of some SQL. */
  readonly #taken = new Set<Node>();
  /** The fragments another text holds, whose own reading lacks what stands around them. */
  readonly #held = new Set<Node>();
  readonly #stray: At[] = [];

  constructor(values: Values, rules: SqlRules) {
    this.#values = values;
    this.#rules = rules;
  }

  visit(at: At, parent: Node | undefined): void {
    const { node } = at;
    switch (node.type) {
      case "TaggedTemplateExpression":
        if (this.#isTemplate(node.tag, at)) this.#fragment({ ...at, node });
        return;
      case "CallExpression":
        this.#call(at, node);
        return;
      case "Literal":
        if (typeof node.value === "string" && readsAsSql(node.value)) this.#stray.push(at);
        return;
      case "TemplateLiteral":
        if (
          parent?.type !== "TaggedTemplateExpression" &&
          node.quasis.some(({ value }) => readsAsSql(value.cooked ?? value.raw))
        ) {
          this.#stray.push(at);
        }
        return;
      default:
    }
  }

  #isTemplate(tag: Node, at: At): boolean {
    const name = calledName(tag, at);
    return (
      (name !== undefined && (TEMPLATES.has(name) || this.#rules.functions.has(name))) ||
      this.#isLibrary({ ...at, node: tag }, "sql")
    );
  }

  /** Whether an expression is a member the database library names so: `sql`, `sql.raw`, `Prisma.raw`. */
  #isLibrary(at: At, ...names: readonly string[]): boolean {
    const found = this.#values.follow(at);
    if (!("package" in found) || !LIBRARY.test(found.package)) return false;
    return names.includes(found.name.split(".").at(-1) ?? "");
  }

  #isRaw(callee: Node, at: At): boolean {
    return this.#isLibrary({ ...at, node: callee }, "raw");
  }

  #call(at: At, node: Call): void {
    const [text] = node.arguments;
    if (text === undefined) return;
    const name = calledName(node.callee, at);
    if (this.#isLibrary({ ...at, node: node.callee }, "join")) {
      this.#fragment(at);
      return;
    }
    const only =
      (name !== undefined && (UNSAFE.has(name) || this.#rules.functions.has(name))) ||
      this.#isRaw(node.callee, at);
    if (only || (name !== undefined && RUNS.has(name))) this.#given({ ...at, node: text }, only);
  }

  /** SQL given to a builder where a table would stand; whether it is SQL at all. */
  table(at: At): boolean {
    const text: Text = { file: at.module.file, borrowed: [], through: [] };
    const sides = this.#values.each(at).map((found) => this.#side(found, text));
    const written = sides.filter((side) => side !== undefined);
    if (written.length === 0 || written.length < sides.length) return false;
    this.#site(at.module, at.node, ["FROM ", ...written.flat()], text.borrowed);
    return true;
  }

  /** An argument that is SQL: text, an object that holds it, or a fragment that is read where it is written. */
  #given(at: At, only: boolean): void {
    for (const found of this.#values.each(at)) {
      if ("at" in found) {
        const held =
          found.at.node.type === "ObjectExpression"
            ? this.#values.field(found.at, "sql")
            : undefined;
        if (held !== undefined) {
          this.#given(held, true);
          continue;
        }
        if (this.#isFragment(found.at)) continue;
      }
      const pieces = this.#text(found);
      if (pieces !== undefined) {
        const node = "at" in found ? found.at.node : at.node;
        this.#site("at" in found ? found.at.module : at.module, node, pieces, []);
      } else if (only ? !this.#isNumber(found) : isString(found)) this.#stop(at, said(at.node));
    }
  }

  #isNumber(found: Found): boolean {
    if (!("at" in found)) return false;
    const { node } = found.at;
    return (
      (node.type === "Literal" && typeof node.value === "number") ||
      (node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        (node.callee.name === "String" || node.callee.name === "Number"))
    );
  }

  #isFragment({ node, ...at }: At): boolean {
    if (node.type === "TaggedTemplateExpression")
      return this.#isTemplate(node.tag, { ...at, node });
    return (
      node.type === "CallExpression" &&
      this.#isLibrary({ ...at, node: node.callee }, "raw", "join", "identifier")
    );
  }

  #fragment(at: At): Site {
    const known = this.#fragments.get(at.node);
    if (known !== undefined) return known;
    const text: Text = { file: at.module.file, borrowed: [], through: [at.node] };
    const pieces =
      at.node.type === "CallExpression" ? this.#joined(at, at.node, text) : this.#pieces(at, text);
    const site = this.#site(at.module, at.node, pieces ?? [], text.borrowed);
    this.#fragments.set(at.node, site);
    return site;
  }

  #site(module: Module, node: Node, pieces: Pieces, borrowed: readonly Site[]): Site {
    this.#take(node);
    const site = { module, node, reading: readSql(pieces), borrowed };
    this.#sites.push(site);
    return site;
  }

  #take(node: Node): void {
    this.#taken.add(node);
    this.#taken.add(bare(node));
    if (node.type === "BinaryExpression") {
      this.#take(node.left);
      this.#take(node.right);
    }
  }

  /** The text of one fragment, the fragments it holds written out in it. */
  #pieces(at: At, within: Text): Pieces {
    const { node } = at;
    if (node.type !== "TaggedTemplateExpression") return [{ hole: at }];
    return node.quasi.quasis.flatMap((quasi, index): Pieces => {
      const hole = node.quasi.expressions[index];
      const text = quasi.value.cooked ?? quasi.value.raw;
      return hole === undefined ? [text] : [text, ...this.#hole({ ...at, node: hole }, within)];
    });
  }

  #hole(at: At, within: Text): Pieces {
    const sides = this.#values.each(at).map((found) => this.#side(found, within));
    const written = sides.filter((side) => side !== undefined);
    if (written.length === 0) return [{ hole: at }];
    return written.flatMap((side, index): Pieces => (index === 0 ? side : [" ", ...side]));
  }

  /** What one value of a hole writes into the text; none where it is a parameter, a column or a table. */
  #side(found: Found, within: Text): Pieces | undefined {
    if ("package" in found) return found.name.endsWith("empty") ? [] : undefined;
    if (!("at" in found)) return undefined;
    const { at } = found;
    const { node } = at;
    if (within.through.includes(node)) return undefined;
    if (!this.#isFragment(at)) return this.#made(at, within);
    if (node.type === "TaggedTemplateExpression") {
      this.#held.add(node);
      if (at.module.file !== within.file) within.borrowed.push(this.#fragment(at));
      return this.#pieces(at, { ...within, through: [...within.through, node] });
    }
    if (node.type !== "CallExpression") return undefined;
    const [first] = node.arguments;
    if (first === undefined) return undefined;
    const name = calledName(node.callee, at);
    if (name === "raw") return this.#textAt({ ...at, node: first });
    if (name === "identifier") {
      const text = this.#textAt({ ...at, node: first });
      return text === undefined ? undefined : ["`", ...text, "`"];
    }
    this.#held.add(node);
    return this.#joined(at, node, within);
  }

  /** `sql.join([…], …)`, written out where the list is. */
  #joined(at: At, node: Call, within: Text): Pieces | undefined {
    const [first, second] = node.arguments;
    if (first === undefined) return undefined;
    const list = this.#values.follow({ ...at, node: first });
    if (!("at" in list) || list.at.node.type !== "ArrayExpression") return undefined;
    const between: Pieces =
      second === undefined ? [", "] : this.#hole({ ...at, node: second }, within);
    return list.at.node.elements.flatMap((each, index): Pieces => [
      ...(index === 0 ? [] : between),
      ...(each === null ? [] : this.#hole({ ...list.at, node: each }, within)),
    ]);
  }

  /** The fragment a function of the program answers with. */
  #made(at: At, within: Text): Pieces | undefined {
    if (at.node.type !== "CallExpression") return undefined;
    const fn = this.#values.follow({ ...at, node: at.node.callee });
    if (!("at" in fn) || !isFunction(fn.at.node) || within.through.includes(fn.at.node)) {
      return undefined;
    }
    const inner = { ...within, through: [...within.through, fn.at.node] };
    const sides = this.#values
      .returned(fn.at)
      .flatMap((answer) => this.#values.each(answer))
      .map((found) => this.#side(found, inner));
    return sides.length > 0 && sides.every((side) => side !== undefined)
      ? sides.flatMap((side): Pieces => [" ", ...side])
      : undefined;
  }

  #textAt(at: At, depth = 0): Pieces | undefined {
    const sides = this.#values.each(at).map((found) => this.#text(found, depth + 1));
    if (!sides.every((side) => side !== undefined)) return undefined;
    return sides.flatMap((side, index): Pieces => (index === 0 ? side : [" ", ...side]));
  }

  /** The text an expression spells, with a hole for each part it does not; none where it is no text at all. */
  #text(found: Found, depth = 0): Pieces | undefined {
    if (!("at" in found) || depth > 16) return undefined;
    const { at } = found;
    const { node } = at;
    const inner = (each: Node): Pieces => {
      const sides = this.#values
        .each({ ...at, node: each })
        .map((side) => this.#text(side, depth + 1));
      return sides.some((side) => side === undefined)
        ? [{ hole: { ...at, node: each } }]
        : sides.flatMap((side, index): Pieces => [index === 0 ? "" : " ", ...(side ?? [])]);
    };
    switch (node.type) {
      case "Literal":
        if (typeof node.value !== "string") return undefined;
        this.#taken.add(node);
        return [node.value];
      case "TemplateLiteral":
        this.#taken.add(node);
        return node.quasis.flatMap((quasi, index): Pieces => {
          const hole = node.expressions[index];
          const text = quasi.value.cooked ?? quasi.value.raw;
          return hole === undefined ? [text] : [text, ...inner(hole)];
        });
      case "BinaryExpression": {
        if (node.operator !== "+") return undefined;
        const [left, right] = [inner(node.left), inner(node.right)];
        return [...left, ...right].some((piece) => typeof piece === "string")
          ? [...left, ...right]
          : undefined;
      }
      case "CallExpression":
        return this.#textCall(at, node, inner, depth);
      default:
        return undefined;
    }
  }

  #textCall(at: At, node: Call, inner: (each: Node) => Pieces, depth: number): Pieces | undefined {
    const callee = bare(node.callee);
    const fn = this.#values.follow({ ...at, node: callee });
    if ("at" in fn && isFunction(fn.at.node)) {
      const answers = this.#values.returned(fn.at).map((answer) => this.#textAt(answer, depth));
      return answers.length > 0 && answers.every((answer) => answer !== undefined)
        ? answers.flatMap((answer): Pieces => [" ", ...answer])
        : undefined;
    }
    if (callee.type !== "MemberExpression") return undefined;
    const method = keyOf(callee.property, callee.computed);
    if (method === "trim") return inner(callee.object);
    const [separator] = node.arguments;
    const list = this.#values.follow({ ...at, node: callee.object });
    if (method !== "join" || !("at" in list) || list.at.node.type !== "ArrayExpression")
      return undefined;
    const between = separator === undefined ? [","] : inner(separator);
    return list.at.node.elements.flatMap((each, index): Pieces => [
      ...(index === 0 ? [] : between),
      ...(each === null
        ? []
        : (this.#textAt({ ...list.at, node: each }, depth) ?? [
            { hole: { ...list.at, node: each } },
          ])),
    ]);
  }

  #stop({ module, node }: At, text: string): void {
    this.#stopped.push({ from: module.file, line: lineAt(module.text, node.start), text });
  }

  /** What all the SQL reads and writes, and where it could not be followed. */
  finish(): { readonly uses: readonly TableUse[]; readonly unread: readonly Stopped[] } {
    const uses: TableUse[] = [];
    for (const site of this.#sites) {
      const { module, node, reading, borrowed } = site;
      const line = lineAt(module.text, node.start);
      const inAnother = this.#held.has(node) && this.#fragments.get(node) === site;
      const lent = new Set(borrowed.flatMap((each) => each.reading.uses.map(spelledUse)));
      for (const use of reading.uses) {
        if (lent.has(spelledUse(use))) continue;
        const tables = this.#tables(use);
        for (const table of tables ?? [])
          uses.push({ from: module.file, line, at: node.start, table, does: use.does });
        if (tables === undefined && !inAnother) {
          this.#stopped.push({
            from: module.file,
            line,
            text: "name" in use.table ? use.table.name : said(use.table.hole.node),
          });
        }
      }
      if (inAnother) continue;
      for (const text of reading.unread) this.#stopped.push({ from: module.file, line, text });
    }
    this.#strays();
    return { uses, unread: this.#stopped };
  }

  /** The tables one use names; none given back where nothing says which they are. */
  #tables({ table, column }: SqlUse<At>): readonly string[] | undefined {
    if ("name" in table) {
      const known = this.#rules.named.get(table.name.toLowerCase());
      return known === undefined ? undefined : [known];
    }
    const { hole } = table;
    const found = this.#values.follow(hole);
    if (column === true) {
      const node = "at" in found ? found.at.node : hole.node;
      const owner = node.type === "MemberExpression" ? node.object : undefined;
      const tables =
        owner === undefined
          ? []
          : this.#rules.tablesOf({ ...("at" in found ? found.at : hole), node: owner });
      return tables.length === 0 ? undefined : tables;
    }
    const tables = this.#rules.tablesOf(hole);
    if (tables.length > 0) return tables;
    if (!("at" in found) || found.at.node.type !== "CallExpression") return undefined;
    const { callee, arguments: given } = found.at.node;
    const name = calledName(callee, found.at);
    const [first] = given;
    // A query of the builder's own under a name is read where it is built; raw text that says nothing is stopped at there.
    if (name === "as" || this.#isRaw(callee, found.at)) return [];
    if (name !== "getTableName" || first === undefined) return undefined;
    const named = this.#rules.tablesOf({ ...found.at, node: first });
    return named.length === 0 ? undefined : named;
  }

  /** Text that reads as SQL over a table of the program and is given to no function known to run it. */
  #strays(): void {
    for (const at of this.#stray) {
      if (this.#taken.has(at.node)) continue;
      const pieces = this.#textAt(at) ?? [];
      const names = readSql(pieces).uses.some((use) => (this.#tables(use) ?? []).length > 0);
      if (names) this.#stop(at, said(at.node));
    }
  }
}

function readsAsSql(text: string): boolean {
  return FRAGMENT.test(text) || STATEMENT.test(text);
}

function isString(found: Found): boolean {
  return "binding" in found && found.binding.type?.type === "TSStringKeyword";
}

const spelledUse = ({ does, table }: SqlUse<At>): string =>
  `${does} ${"name" in table ? table.name : String(table.hole.node.start)}`;
