/** The SQL a program writes as text, gathered place by place and judged once all of it is known. */
import type { Node } from "oxc-parser";

import type { Clients } from "./clients.ts";
import type { At, Module, ModuleFacts } from "./facts.ts";
import { beginsStatement, OTHERWISE, type Piece, readsAsSql, readSql, type SqlUse } from "./sql.ts";
import { bare, calledName, type Call, isFunction, keyOf, said } from "./syntax.ts";
import { isNothing, type Tally } from "./tables.ts";
import type { Found } from "./answers.ts";
import type { Values } from "./values.ts";

const TEMPLATES: ReadonlySet<string> = new Set(["sql", "$queryRaw", "$executeRaw"]);
/** Methods whose first argument is SQL and nothing else. */
const UNSAFE: ReadonlySet<string> = new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
/** Methods many libraries name so: what the text does not say is SQL there only where a database is asked, or a type says it is a text. */
const RUNS: ReadonlySet<string> = new Set([
  "execute",
  "query",
  "unsafe",
  "$queryRaw",
  "$executeRaw",
]);
const LIBRARY = /^(?:drizzle-orm(?:\/|$)|@prisma\/client(?:\/|$))/;
/** What a builder's own query begins with, which is read where it is built. */
const BUILDS: ReadonlySet<string> = new Set([
  "select",
  "selectDistinct",
  "insert",
  "update",
  "delete",
]);

/** Whether a file may hold SQL at all, so that one without any is not walked again. */
export const mayHoldSql = (
  { holdsSql, words }: ModuleFacts,
  functions: readonly string[],
): boolean =>
  holdsSql ||
  [...TEMPLATES, ...UNSAFE, ...RUNS, "raw", ...functions].some((word) => words.has(word));

type Pieces = Piece<At>[];
type Template = Extract<Node, { type: "TaggedTemplateExpression" }>;

/** One text that is put together from what it holds. */
interface Site {
  readonly pieces: Pieces;
  /** The fragments written out in it, which are read as part of it. */
  readonly holds: Set<Node>;
}

/** What is on the way while one text is put together: the fragments it holds, and those it is inside of. */
interface Within {
  readonly holds: Set<Node>;
  readonly through: readonly Node[];
}

export interface SqlRules {
  /** The tables an expression stands for; none where it is no table. */
  readonly tablesOf: (at: At) => readonly string[];
  readonly clients: Clients;
  /** Further functions whose text is SQL. */
  readonly functions: readonly string[];
}

export class SqlText {
  readonly #values: Values;
  readonly #rules: SqlRules;
  readonly #tally: Tally;
  readonly #functions: ReadonlySet<string>;
  /** Every text known to be SQL, by the node that writes it. */
  readonly #sites = new Map<Node, Site>();
  /** Every node already read as part of some SQL. */
  readonly #taken = new Set<Node>();
  /** Every text a database is given whole. */
  readonly #whole = new Set<Node>();
  readonly #strays: At[] = [];

  constructor(values: Values, tally: Tally, rules: SqlRules) {
    this.#values = values;
    this.#tally = tally;
    this.#rules = rules;
    this.#functions = new Set(rules.functions);
  }

  visit(at: At, parent: Node | undefined): void {
    const { node } = at;
    // A text built with `+` is read at its outermost `+`, where all of it is.
    const isPart = parent?.type === "BinaryExpression" && parent.operator === "+";
    switch (node.type) {
      case "TaggedTemplateExpression":
        if (this.#isSql(at, node)) this.#fragment(at);
        else if (textsOf(node.quasi).some(readsAsSql)) this.#strays.push(at);
        return;
      case "NewExpression":
      case "CallExpression":
        this.#call(at, node);
        return;
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
        if (parent?.type === "TaggedTemplateExpression" || isPart) return;
        if (textsOf(node).some(readsAsSql)) this.#strays.push(at);
        return;
      default:
    }
  }

  /** Whether a template is SQL: by its tag, by the statement it begins, or by a table it holds. */
  #isSql(at: At, { tag, quasi }: Template): boolean {
    const name = calledName(tag, at.scope);
    return (
      (name !== undefined && (TEMPLATES.has(name) || this.#functions.has(name))) ||
      this.#isLibrary({ ...at, node: tag }, "sql") ||
      beginsStatement(textsOf(quasi)[0] ?? "") ||
      quasi.expressions.some((each) => this.#rules.tablesOf({ ...at, node: each }).length > 0)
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
    const callee = bare(node.callee);
    const name = calledName(callee, at.scope) ?? "";
    if (this.#isLibrary({ ...at, node: callee }, "join")) {
      this.#fragment(at);
      return;
    }
    const isOnlySql = UNSAFE.has(name) || this.#functions.has(name) || this.#isRaw(callee, at);
    if (!isOnlySql && !RUNS.has(name)) return;
    const isAsked =
      callee.type === "MemberExpression" &&
      this.#rules.clients.is({ ...at, node: callee.object }, "runner");
    const isSql = isOnlySql || isAsked;
    this.#given({ ...at, node: text }, isSql, isSql && !this.#isRaw(callee, at));
  }

  /** SQL given to a builder where a table would stand; whether it is SQL at all. */
  table(at: At): boolean {
    const within: Within = { holds: new Set(), through: [] };
    const sides = this.#values.each(at).map((found) => this.#side(found, within));
    const written = sides.filter((side) => side !== undefined);
    if (written.length === 0 || written.length < sides.length) return false;
    const pieces = [{ text: "FROM ", by: at }, ...written.flat()];
    this.#sites.set(at.node, { pieces, holds: within.holds });
    return true;
  }

  /** An argument that is SQL: a text, an object that holds it, or a fragment; `isWhole` where a database runs it as it is. */
  #given(at: At, isSql: boolean, isWhole = isSql): void {
    const pieces = this.#textAt(at);
    if (isWhole) this.#whole.add(at.node);
    if (pieces !== undefined) {
      this.#sites.set(at.node, { pieces, holds: new Set() });
      return;
    }
    for (const found of this.#values.each(at)) {
      if ("at" in found) {
        if (this.#isFragment(found.at)) {
          const { node } = found.at;
          const isRaw = node.type === "CallExpression" && this.#isRaw(node.callee, found.at);
          // The text of `sql.raw(…)` is read as what that call is given.
          if (isWhole) this.#whole.add((isRaw ? node.arguments[0] : undefined) ?? node);
          this.#fragment(found.at);
          continue;
        }
        // A fragment a function answers with is read where it is written.
        if (this.#made(found.at, { holds: new Set(), through: [] }) !== undefined) continue;
        const { node } = found.at;
        if (node.type === "ObjectExpression") {
          const held = node.properties.find(
            (each) => each.type === "Property" && keyOf(each.key, each.computed) === "sql",
          );
          if (held?.type === "Property") this.#given({ ...found.at, node: held.value }, true);
          continue;
        }
      }
      const written = this.#text(found);
      if (written !== undefined) {
        const node = "at" in found ? found.at.node : at.node;
        this.#sites.set(node, { pieces: written, holds: new Set() });
      } else if (isSql ? this.#isUnsaid(found) : isString(found)) {
        this.#tally.stop(at);
      }
    }
  }

  #isFragment({ node, ...at }: At): boolean {
    return (
      node.type === "TaggedTemplateExpression" ||
      (node.type === "CallExpression" &&
        this.#isLibrary({ ...at, node: node.callee }, "raw", "join", "identifier"))
    );
  }

  /** Whether a value may be SQL that nothing here says. A fragment is read where it is written. */
  #isUnsaid(found: Found): boolean {
    if (isNoText(found)) return false;
    if ("binding" in found) return !isFragmentType(found.binding.type, found.module);
    if (!("at" in found)) return true;
    if (this.#isFragment(found.at)) return false;
    if (found.at.node.type !== "CallExpression") return true;
    const fn = this.#values.follow({ ...found.at, node: found.at.node.callee });
    if (!("at" in fn) || !isFunction(fn.at.node)) return true;
    if (isFragmentType(fn.at.node.returnType?.typeAnnotation, fn.at.module)) return false;
    const answers = this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer));
    return !answers.every((answer) => "at" in answer && this.#isFragment(answer.at));
  }

  #fragment(at: At): void {
    const { node } = at;
    if (this.#sites.has(node)) return;
    const within: Within = { holds: new Set(), through: [node] };
    const pieces =
      node.type === "TaggedTemplateExpression"
        ? this.#pieces(at, node, within)
        : node.type === "CallExpression" && !this.#isRaw(node.callee, at)
          ? this.#joined(at, node, within)
          : undefined;
    this.#sites.set(node, { pieces: pieces ?? [], holds: within.holds });
  }

  /** The text of one fragment, the fragments it holds written out in it. */
  #pieces(at: At, { quasi }: Template, within: Within): Pieces {
    this.#taken.add(at.node);
    return textsOf(quasi).flatMap((text, index): Pieces => {
      const hole = quasi.expressions[index];
      const piece = { text, by: at };
      return hole === undefined ? [piece] : [piece, ...this.#hole(at, hole, within)];
    });
  }

  #hole(by: At, node: Node, within: Within): Pieces {
    const hole = { ...by, node };
    const sides = this.#values.each(hole).map((found) => this.#side(found, within));
    const written = sides.filter((side) => side !== undefined);
    return written.length === 0 ? [{ hole, by }] : apart(written, by);
  }

  /** What one value of a hole writes into the text; none where it is a parameter, a column or a table. */
  #side(found: Found, within: Within): Pieces | undefined {
    if ("package" in found) return found.name.endsWith("empty") ? [] : undefined;
    if (!("at" in found)) return undefined;
    const { at } = found;
    const { node } = at;
    if (within.through.includes(node)) return undefined;
    if (!this.#isFragment(at)) return this.#made(at, within);
    if (node.type === "TaggedTemplateExpression") {
      within.holds.add(node);
      return this.#pieces(at, node, { ...within, through: [...within.through, node] });
    }
    if (node.type !== "CallExpression") return undefined;
    const [first] = node.arguments;
    if (first === undefined) return undefined;
    if (this.#isRaw(node.callee, at)) return this.#textAt({ ...at, node: first });
    if (this.#isLibrary({ ...at, node: node.callee }, "identifier")) {
      const text = this.#textAt({ ...at, node: first });
      const quote = { text: "`", by: at };
      return text === undefined ? undefined : [quote, ...text, quote];
    }
    within.holds.add(node);
    return this.#joined(at, node, within);
  }

  /** `sql.join([…], …)`, written out where the list is. */
  #joined(at: At, node: Call, within: Within): Pieces | undefined {
    const [first, second] = node.arguments;
    if (first === undefined) return undefined;
    const between: Pieces =
      second === undefined ? [{ text: ", ", by: at }] : this.#hole(at, second, within);
    return this.#listed({ ...at, node: first }, between, (each) =>
      this.#hole({ ...each }, each.node, within),
    );
  }

  /** The parts of a list with something between them, what is pushed to it later among them. */
  #listed(list: At, between: Pieces, part: (each: At) => Pieces): Pieces | undefined {
    const found = this.#values.follow(list);
    if (!("at" in found) || found.at.node.type !== "ArrayExpression") return undefined;
    const written = found.at.node.elements
      .filter((each) => each !== null)
      .map((node) => ({ ...found.at, node }));
    const added = this.#values.changes(found).filter(({ does }) => does === "add");
    return [...written, ...added.map(({ at }) => at)].flatMap((each, index): Pieces => [
      ...(index === 0 ? [] : between),
      ...part(each),
    ]);
  }

  /** The fragment a function of the program answers with. */
  #made(at: At, within: Within): Pieces | undefined {
    if (at.node.type !== "CallExpression") return undefined;
    const fn = this.#values.follow({ ...at, node: at.node.callee });
    if (!("at" in fn) || !isFunction(fn.at.node) || within.through.includes(fn.at.node)) {
      return undefined;
    }
    const inner = { holds: new Set<Node>(), through: [...within.through, fn.at.node] };
    const sides = this.#values
      .returned(fn.at)
      .flatMap((answer) => this.#values.each(answer))
      .map((found) => this.#side(found, inner));
    if (sides.length === 0 || !sides.every((side) => side !== undefined)) return undefined;
    for (const each of inner.holds) within.holds.add(each);
    return apart(sides, at);
  }

  /** The text an expression comes to, with what is put behind it later; none where one of its values is no text. */
  #textAt(at: At, through: readonly Node[] = []): Pieces | undefined {
    // What a text is built from again, as in `text = text + more`, adds nothing to it.
    const founds = this.#values
      .each(at)
      .filter((found) => !("at" in found && through.includes(found.at.node)));
    const sides = founds.map((found) => this.#text(found, through));
    if (sides.length === 0 || !sides.every((side) => side !== undefined)) return undefined;
    const inside = [...through, at.node];
    const added = new Map(
      founds
        .flatMap((found) => this.#values.changes(found))
        .filter(({ does }) => does === "add")
        .map((change) => [change.at.node, change.at]),
    );
    for (const node of inside) added.delete(node);
    return [
      ...apart(sides, at),
      ...[...added.values()].flatMap((each) => this.#part(each, inside)),
    ];
  }

  /** A part of a text: what it spells, or a hole. */
  #part(at: At, through: readonly Node[]): Pieces {
    return this.#textAt(at, through) ?? [{ hole: at, by: at }];
  }

  /** The text an expression spells, with a hole for each part it does not; none where it is no text at all. */
  #text(found: Found, within: readonly Node[] = []): Pieces | undefined {
    if (!("at" in found) || within.length > DEEPEST) return undefined;
    const { at } = found;
    const { node } = at;
    const through = [...within, node];
    const inner = (each: Node): Pieces => this.#part({ ...at, node: each }, through);
    switch (node.type) {
      case "Literal":
        if (typeof node.value !== "string") return undefined;
        this.#taken.add(node);
        return [{ text: node.value, by: at }];
      case "TemplateLiteral":
        this.#taken.add(node);
        return textsOf(node).flatMap((text, index): Pieces => {
          const hole = node.expressions[index];
          return hole === undefined ? [{ text, by: at }] : [{ text, by: at }, ...inner(hole)];
        });
      case "BinaryExpression": {
        if (node.operator !== "+") return undefined;
        const sides = [...inner(node.left), ...inner(node.right)];
        if (!sides.some((piece) => "text" in piece)) return undefined;
        this.#taken.add(node);
        return sides;
      }
      case "CallExpression":
        return this.#textCall(at, node, through);
      default:
        return undefined;
    }
  }

  #textCall(at: At, node: Call, through: readonly Node[]): Pieces | undefined {
    const callee = bare(node.callee);
    const fn = this.#values.follow({ ...at, node: callee });
    if ("at" in fn && isFunction(fn.at.node)) {
      const answers = this.#values.returned(fn.at).map((answer) => this.#textAt(answer, through));
      return answers.length > 0 && answers.every((answer) => answer !== undefined)
        ? apart(answers, at)
        : undefined;
    }
    if (callee.type !== "MemberExpression") return undefined;
    const method = keyOf(callee.property, callee.computed);
    const text = { ...at, node: callee.object };
    if (method === "trim") return this.#part(text, through);
    if (method !== "join") return undefined;
    const [separator] = node.arguments;
    const between =
      separator === undefined
        ? [{ text: ",", by: at }]
        : this.#part({ ...at, node: separator }, through);
    return this.#listed(text, between, (each) => this.#part(each, through));
  }

  /** Reads all the SQL, now that `named` holds every table by its name in the database, in lower case. */
  finish(named: ReadonlyMap<string, string>): void {
    for (const at of this.#strays) {
      if (this.#taken.has(at.node)) continue;
      const isTemplate = at.node.type === "TaggedTemplateExpression";
      const pieces = isTemplate ? undefined : this.#textAt(at);
      if (isTemplate) this.#fragment(at);
      const written = this.#sites.get(at.node)?.pieces ?? pieces ?? [];
      const isKnown = readSql(written).uses.some(
        (use) => (this.#tables(use, named) ?? []).length > 0,
      );
      if (isTemplate && !isKnown) this.#sites.delete(at.node);
      else if (!isTemplate && isKnown) this.#tally.stop(at);
    }
    // A text another one holds is read there, with what stands around it.
    const held = new Set([...this.#sites.values()].flatMap(({ holds }) => [...holds]));
    const read = new Set<Node>();
    const cover = (node: Node, site: Site): void => {
      if (read.has(node)) return;
      read.add(node);
      for (const each of site.holds) {
        read.add(each);
      }
      this.#read(site.pieces, named, this.#whole.has(node));
    };
    for (const [node, site] of this.#sites) if (!held.has(node)) cover(node, site);
    for (const [node, site] of this.#sites) cover(node, site);
  }

  #read(pieces: Pieces, named: ReadonlyMap<string, string>, isWhole: boolean): void {
    const { uses, unread, loose } = readSql(pieces);
    for (const use of uses) {
      const tables = this.#tables(use, named);
      for (const table of tables ?? []) this.#tally.use(use.by, table, use.does);
      if (tables !== undefined) continue;
      this.#tally.stop(use.by, "name" in use.table ? use.table.name : said(use.table.hole.node));
    }
    for (const { text, by } of unread) this.#tally.stop(by, text);
    for (const { hole, by, begins } of loose) {
      const isStatement = begins === "part" || (begins === "text" && isWhole);
      const isLost = (): boolean => this.#values.each(hole).some((found) => this.#isUnsaid(found));
      if (this.#rules.tablesOf(hole).length > 0 || (isStatement && isLost())) {
        this.#tally.stop(by, said(hole.node));
      }
    }
  }

  /** The tables one use names; none given back where nothing says which they are. */
  #tables(
    { table, column }: SqlUse<At>,
    named: ReadonlyMap<string, string>,
  ): readonly string[] | undefined {
    if ("name" in table) {
      const known = named.get(table.name.toLowerCase());
      return known === undefined ? undefined : [known];
    }
    const { hole } = table;
    const found = this.#values.follow(hole);
    const at = "at" in found ? found.at : hole;
    if (column === true) {
      const owner = at.node.type === "MemberExpression" ? at.node.object : undefined;
      const tables = owner === undefined ? [] : this.#rules.tablesOf({ ...at, node: owner });
      return tables.length === 0 ? undefined : tables;
    }
    const tables = this.#rules.tablesOf(hole);
    if (tables.length > 0) return tables;
    if (at.node.type !== "CallExpression") return undefined;
    const { callee, arguments: given } = at.node;
    const name = calledName(callee, at.scope);
    const [first] = given;
    // A query of the builder's own under a name is read where it is built; raw text that says nothing is stopped at there.
    if (name === "as" || this.#isRaw(callee, at)) return [];
    if (name !== "getTableName" || first === undefined) return undefined;
    const owner = this.#rules.tablesOf({ ...at, node: first });
    return owner.length === 0 ? undefined : owner;
  }
}

const DEEPEST = 16;

/** The texts an expression is written with, a template's holes and a sum's other parts left out. */
function textsOf(node: Node): string[] {
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node.value] : [];
    case "TemplateLiteral":
      return node.quasis.map(({ value }) => value.cooked ?? value.raw);
    case "BinaryExpression":
      return node.operator === "+" ? [...textsOf(node.left), ...textsOf(node.right)] : [];
    default:
      return [];
  }
}

/** Texts of which one is written, each apart from the next; the new line ends a comment. */
const apart = (sides: readonly Pieces[], by: At): Pieces =>
  sides.flatMap((side, index): Pieces => {
    if (index === 0) return side;
    const first = side.find((piece) => !("text" in piece) || piece.text.trim() !== "");
    const isStatement = first !== undefined && "text" in first && beginsStatement(first.text);
    return [{ text: isStatement ? `\n${OTHERWISE}` : "\n", by }, ...side];
  });

/** Whether a value can be no text: a number, a literal of another kind, a query a builder makes. */
function isNoText(found: Found): boolean {
  if (isNothing(found) || "whole" in found) return true;
  if (!("at" in found)) return false;
  const { node } = found.at;
  if (node.type === "ArrayExpression" || isFunction(node)) return true;
  let at: Node = node;
  while (at.type === "CallExpression" || at.type === "MemberExpression") {
    if (at.type === "MemberExpression") {
      if (BUILDS.has(keyOf(at.property, at.computed) ?? "")) return true;
      at = bare(at.object);
    } else at = bare(at.callee);
  }
  return at.type === "Identifier" && (at.name === "String" || at.name === "Number") && at !== node;
}

/** Whether a type is a fragment of the library's. */
function isFragmentType(type: Node | undefined, { text, top }: Module): boolean {
  if (type?.type !== "TSTypeReference") return false;
  if (type.typeName.type !== "Identifier") return text.slice(type.start, type.end) === "Prisma.Sql";
  const from = top.names.get(type.typeName.name)?.from;
  return (
    (from?.name === "SQL" && LIBRARY.test(from.specifier)) ||
    text.slice(type.start, type.end) === "ReturnType<typeof sql>"
  );
}

const isString = (found: Found): boolean =>
  "binding" in found && found.binding.type?.type === "TSStringKeyword";
