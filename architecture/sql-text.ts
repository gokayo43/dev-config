/** The SQL a program writes as text, gathered place by place and judged once all of it is known. */
import type { Node } from "oxc-parser";

import type { Clients } from "./clients.ts";
import type { Dialect } from "./dialects.ts";
import type { At, ModuleFacts } from "./facts.ts";
import type { Library } from "./libraries.ts";
import { beginsStatement, readsAsSql, readSql, type SqlUse } from "./sql.ts";
import { ALSO, keyOf as keyIn, NAME, OTHERWISE, type Piece } from "./sql-tokens.ts";
import { bare, calledName, type Call, isFunction, keyOf, said } from "./syntax.ts";
import { isNothing, type Tally } from "./tables.ts";
import type { Types, Typing } from "./types.ts";
import { type Found, heldBy, inOrder, type Named, placeOf, type Values } from "./values.ts";
import { markOf, type Place, Question } from "./walk.ts";

const TEMPLATES: ReadonlySet<string> = new Set(["sql", "$queryRaw", "$executeRaw"]);
/** Methods whose first argument is SQL and nothing else. */
const UNSAFE: ReadonlySet<string> = new Set(["$queryRawUnsafe", "$executeRawUnsafe"]);
/** Runs a statement Prisma keeps in a file of its own, which is in no text of the program. */
const TYPED = "$queryRawTyped";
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
  "selectDistinctOn",
  "insert",
  "update",
  "delete",
]);

/** Whether a file may hold SQL at all, so that one without any is not walked again. */
export const mayHoldSql = (
  { holdsSql, words }: ModuleFacts,
  functions: readonly string[],
  libraries: readonly Library[],
): boolean =>
  holdsSql ||
  [...TEMPLATES, ...UNSAFE, ...RUNS, TYPED, "raw", ...functions].some((word) => words.has(word)) ||
  libraries.some(({ runs, files }) => [...runs, ...files].some((word) => words.has(word)));

type Pieces = Piece<At>[];
type Template = Extract<Node, { type: "TaggedTemplateExpression" }>;

/** Of what a text is put together: fragments of SQL, or texts of the language. */
type Of = "fragments" | "texts";

interface Writing {
  /** What is written at this moment, one inside the other, each with how many it is inside of. */
  readonly open: Map<string, number>;
  readonly back?: Back;
  /** How much of it there is, over all its ways, against how much of the program it is written from. */
  readonly size: { readonly from: Set<string>; written: number; isEndless: boolean };
  /** What `#again` holds, for this text alone: a name as it is written while certain others are. */
  readonly again: Map<string, readonly (Pieces | undefined)[]>;
}

/** While a name that led back to itself is written once more: any way that leads back again adds nothing to it. */
interface Back {
  readonly to: string;
  /** How many were open: a way that leads to one of those leads back. */
  readonly depth: number;
  readonly outer: Back | undefined;
  isMet: boolean;
  /** Whether it was met by another name, so that what is found holds for this text alone. */
  isOther: boolean;
}

interface Way {
  readonly opens: string;
  readonly write: (writing: Writing) => Pieces | undefined;
}

/** Every way a part of a text may be written, and what each of them opens. */
interface Ways {
  readonly all: readonly Way[];
  readonly opens: ReadonlySet<string>;
}

/** How many times over a text may write what it is built from: `b = a + a`, `c = b + b` and on doubles without end. */
const LONGEST = 64;

/** What no function of the library takes for a text or a list; most calls are given one of these, and their function is then not looked up. */
const NO_TEXT: ReadonlySet<string> = new Set<Node["type"]>([
  "ArrowFunctionExpression",
  "FunctionExpression",
  "ObjectExpression",
  "JSXElement",
]);

export interface SqlRules {
  /** The tables an expression stands for; none where it is no table. */
  readonly tablesOf: (at: At) => readonly string[];
  /** Every library the program uses. */
  readonly libraries: readonly Library[];
  readonly clients: Clients;
  readonly types: Types;
  /** Further functions whose text is SQL. */
  readonly functions: readonly string[];
}

/** What is known once every file is read. */
export interface Known {
  /** Every table by its name in the database: what the map calls it, and the libraries that declare it. */
  readonly tables: ReadonlyMap<string, { readonly table: string; readonly by: Iterable<Library> }>;
  /** Which libraries the SQL of a file may be written for, where the text itself does not say. */
  readonly librariesOf: (file: string) => readonly Library[];
}

/** A part of a text that no table came of, with where its statement begins. */
interface Stop {
  readonly by: At;
  readonly text: string;
  readonly from: number;
  /** For a whole statement the dialect has and the reader cannot follow. */
  readonly isUnknown?: true;
  /** For a table that no file declares, in a statement that is read. */
  readonly isName?: true;
}

/** What one dialect finds in a text. */
interface Reading {
  readonly uses: readonly {
    readonly by: At;
    readonly table: string;
    readonly does: SqlUse<At>["does"];
  }[];
  readonly stops: readonly Stop[];
  readonly foreign: ReadonlySet<number>;
}

export class SqlText {
  readonly #values: Values;
  readonly #rules: SqlRules;
  readonly #tally: Tally;
  readonly #functions: ReadonlySet<string>;
  /** Every text known to be SQL, by the node that writes it. */
  readonly #sites = new Map<Node, { readonly at: At; readonly pieces: Pieces }>();
  /** The ways each part of a text may be written, one for each value it may have. */
  readonly #ways = new Map<string, Ways>();
  /** What a name that leads back to itself is written as there, by all of its ways that do not. */
  readonly #again = new Map<string, readonly (Pieces | undefined)[]>();
  /** Every text a database is given whole. */
  readonly #run = new Set<Node>();
  readonly #fragments = new Set<At>();
  readonly #strays: At[] = [];
  /** What may be a text or a call that runs one, judged once it is known which libraries each file uses. */
  readonly #met: At[] = [];
  /** The libraries whose clients each text is given to, where the program says which they are. */
  readonly #askedOf = new Map<Node, Set<Library>>();
  #known: Known = { tables: new Map(), librariesOf: () => [] };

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
      case "NewExpression":
      case "CallExpression":
        this.#met.push(at);
        return;
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
        if (parent?.type !== "TaggedTemplateExpression" && !isPart && this.#mayBeSql(node))
          this.#strays.push(at);
        return;
      default:
    }
  }

  #mayBeSql(node: Node, libraries = this.#rules.libraries): boolean {
    return textsOf(node).some((text) => libraries.some(({ dialect }) => readsAsSql(text, dialect)));
  }

  #begins(text: string): boolean {
    return this.#rules.libraries.some(({ dialect }) => beginsStatement(text, dialect));
  }

  #meet(at: At): void {
    const { node } = at;
    if (node.type !== "TaggedTemplateExpression") {
      if (node.type === "CallExpression" || node.type === "NewExpression") this.#call(at, node);
    } else if (this.#isSql(at, node)) {
      this.#fragments.add(at);
      this.#ask(node, this.#makersOf({ ...at, node: node.tag }));
    } else if (this.#mayBeSql(node.quasi)) this.#strays.push(at);
  }

  /** The libraries whose client an expression is; where the program uses one alone nobody asks. */
  #makersOf(client: At): readonly Library[] {
    return this.#rules.libraries.length > 1 ? this.#rules.clients.madeBy(client) : [];
  }

  #ask(node: Node, libraries: readonly Library[]): void {
    const known = this.#askedOf.get(node) ?? new Set();
    for (const each of libraries) known.add(each);
    this.#askedOf.set(node, known);
  }

  /** Whether a template is SQL: by its tag, a client among them, by the statement it begins, or by a table it holds. */
  #isSql(at: At, { tag, quasi }: Template): boolean {
    const name = calledName(tag, at.scope);
    return (
      (name !== undefined && (TEMPLATES.has(name) || this.#functions.has(name))) ||
      this.#isLibrary({ ...at, node: tag }, "sql") ||
      this.#begins(textsOf(quasi)[0] ?? "") ||
      quasi.expressions.some((each) => this.#rules.tablesOf({ ...at, node: each }).length > 0) ||
      this.#rules.clients.runs({ ...at, node: tag }, this.#known.librariesOf(at.module.file))
    );
  }

  /** Whether an expression is a member the database library names so: `sql`, `sql.raw`, `Prisma.raw`. */
  #isLibrary(at: At, ...names: readonly string[]): boolean {
    return names.includes(this.#ofLibrary(at) ?? "");
  }

  /** What the database library names what an expression comes to. */
  #ofLibrary(at: At): string | undefined {
    const found = this.#values.follow(at);
    return "package" in found && LIBRARY.test(found.package)
      ? found.name.split(".").at(-1)
      : undefined;
  }

  #isRaw(callee: Node, at: At): boolean {
    return this.#isLibrary({ ...at, node: callee }, "raw");
  }

  #call(at: At, node: Call): void {
    const [text] = node.arguments;
    if (text === undefined) return;
    const libraries = this.#known.librariesOf(at.module.file);
    const callee = bare(node.callee);
    const name = calledName(callee, at.scope) ?? "";
    const own = NO_TEXT.has(bare(text).type) ? undefined : this.#ofLibrary({ ...at, node: callee });
    if (own === "join") {
      this.#fragments.add(at);
      return;
    }
    if (name === TYPED) {
      this.#tally.stop(at);
      return;
    }
    const isRaw = own === "raw";
    const isOnlySql = UNSAFE.has(name) || this.#functions.has(name) || isRaw;
    const isFile = libraries.some(({ files }) => files.includes(name));
    const isClients = isFile || libraries.some(({ runs }) => runs.includes(name));
    if (!isOnlySql && !isClients && !RUNS.has(name)) return;
    const client = callee.type === "MemberExpression" ? { ...at, node: callee.object } : undefined;
    const isAsked = client !== undefined && this.#rules.clients.runs(client, libraries);
    if (isClients && !isAsked) return;
    if (isFile) {
      this.#tally.stop(at);
      return;
    }
    const isSql = isOnlySql || isAsked;
    this.#given({ ...at, node: text }, isSql, {
      isWhole: isSql && !isRaw,
      by: client === undefined ? [] : this.#makersOf(client),
    });
  }

  /** SQL given to a builder where a table would stand; whether it is SQL at all. */
  table(at: At): boolean {
    const pieces = this.#compose(at, (writing) => this.#whole(at, "fragments", writing));
    if (pieces === undefined) return false;
    this.#site(at, [{ text: "FROM ", by: at }, ...pieces]);
    return true;
  }

  /** An argument that is SQL: a text, an object that holds it, or a fragment; `isWhole` where a database runs it as it is, `by` whose client is given it. */
  #given(
    at: At,
    isSql: boolean,
    { isWhole, by }: { readonly isWhole: boolean; readonly by: readonly Library[] },
  ): void {
    new Question<At, never>(this.#values.steps, {
      place: placeOf,
      work: (on, { pass }) => {
        const held = on === at ? isSql : true;
        this.#take(on, { isSql: held, isWhole: on === at ? isWhole : true, by, pass });
      },
    }).ask(at);
  }

  #take(
    at: At,
    {
      isSql,
      isWhole,
      by,
      pass,
    }: {
      readonly isSql: boolean;
      readonly isWhole: boolean;
      readonly by: readonly Library[];
      readonly pass: (at: At) => void;
    },
  ): void {
    const pieces = this.#textAt(at);
    this.#ask(at.node, by);
    if (isWhole) this.#run.add(at.node);
    if (pieces !== undefined) {
      this.#site(at, pieces);
      return;
    }
    const sides = this.#compose(at, (writing) => this.#sides(at, "texts", writing));
    for (const [index, found] of this.#values.each(at).entries()) {
      if ("at" in found) {
        const { node } = found.at;
        if (this.#isFragment(found.at)) {
          const isRaw = node.type === "CallExpression" && this.#isRaw(node.callee, found.at);
          // The text of `sql.raw(…)` is read as what that call is given.
          const text = (isRaw ? node.arguments[0] : undefined) ?? node;
          if (isWhole) this.#run.add(text);
          this.#ask(text, by);
          this.#fragments.add(found.at);
          continue;
        }
        // A fragment a function answers with is read where it is written.
        const made = this.#compose(found.at, (writing) =>
          this.#made(found.at, "fragments", writing),
        );
        if (made !== undefined) continue;
        const inner = this.#textsIn(found.at, by);
        for (const each of inner ?? []) pass(each);
        if (inner !== undefined) continue;
      }
      const side = sides[index];
      if (side !== undefined) {
        const text = "at" in found ? found.at : at;
        this.#site(text, side);
        this.#ask(text.node, by);
      } else if (isSql ? this.#isUnsaid(found) : this.#isString(found)) this.#tally.stop(at);
    }
  }

  /** The texts of what a client is given in place of one: `{ text: "…" }`, `new Cursor("…")`. */
  #textsIn({ node, ...at }: At, by: readonly Library[]): readonly At[] | undefined {
    if (node.type === "ObjectExpression") {
      const libraries = by.length > 0 ? by : this.#known.librariesOf(at.module.file);
      const keys = new Set(libraries.map(({ statement }) => statement));
      return heldBy({ ...at, node }).flatMap((each) => (keys.has(each.key ?? "") ? [each.at] : []));
    }
    if (node.type !== "CallExpression" && node.type !== "NewExpression") return undefined;
    const made = this.#values.follow({ ...at, node: node.callee });
    const [text] = node.arguments;
    const isWrap =
      "package" in made &&
      this.#rules.libraries.some(({ wraps }) => wraps?.test(made.package) === true);
    return isWrap && text !== undefined ? [{ ...at, node: text }] : undefined;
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
    if ("binding" in found) return !this.#isTyped(found);
    if (!("at" in found)) return true;
    if (this.#isFragment(found.at) || this.#isTyped(found.at)) return false;
    if (found.at.node.type !== "CallExpression") return true;
    const fn = this.#values.follow({ ...found.at, node: found.at.node.callee });
    if (!("at" in fn) || !isFunction(fn.at.node)) return true;
    const answers = this.#values.returned(fn.at).flatMap((answer) => this.#values.each(answer));
    return !answers.every((answer) => "at" in answer && this.#isFragment(answer.at));
  }

  /** Whether a type says that a value is a fragment of the library's, or nothing at all. */
  #isTyped(on: At | Named): boolean {
    const typings = this.#rules.types.of(on).filter(({ isAlias }) => isAlias !== true);
    const own = typings.filter(({ type }) => !/^TS(?:Undefined|Null)Keyword$/.test(type.type));
    return own.length > 0 && own.every((each) => this.#isFragmentType(each));
  }

  #isFragmentType({ type, module, of }: Typing): boolean {
    if (type.type !== "TSTypeReference") return false;
    // `ReturnType<typeof sql>`
    if (of?.value !== undefined) return this.#isLibrary(of.value, "sql");
    const { typeName } = type;
    const name = typeName.type === "TSQualifiedName" ? typeName.left : typeName;
    const from = name.type === "Identifier" ? module.top.names.get(name.name)?.from : undefined;
    if (from === undefined || !LIBRARY.test(from.specifier)) return false;
    return FRAGMENTS.has(typeName.type === "TSQualifiedName" ? typeName.right.name : from.name);
  }

  #isString(found: Found): boolean {
    if (!("binding" in found)) return false;
    const typings = this.#rules.types.of(found);
    return typings.length > 0 && typings.every(({ type }) => type.type === "TSStringKeyword");
  }

  #site(at: At, pieces: Pieces): void {
    this.#sites.set(at.node, { at, pieces });
  }

  #fragment(at: At): Pieces {
    const { node } = at;
    const isRaw = node.type === "CallExpression" && this.#isRaw(node.callee, at);
    const pieces =
      (isRaw ? undefined : this.#compose(at, (writing) => this.#whole(at, "fragments", writing))) ??
      [];
    this.#site(at, pieces);
    return pieces;
  }

  // --- putting a text together ---

  /** One text with all it is built from written out in it; unread where that has no end. */
  #compose<Composed>(at: At, write: (writing: Writing) => Composed): Composed | [] {
    const size = { from: new Set<string>(), written: 0, isEndless: false };
    const composed = write({ open: new Map(), size, again: new Map() });
    if (!size.isEndless) return composed;
    this.#tally.stop(at);
    return [];
  }

  /** The text an expression comes to; none where one of its values is no text. */
  #textAt(at: At): Pieces | undefined {
    return this.#compose(at, (writing) => this.#whole(at, "texts", writing));
  }

  /**
   * Each way a part of a text may be written. Where one of them is being
   * written already the text leads back to itself, as in `text = text + more`:
   * there it is written by those of its ways that do not, so that each way
   * stands in the text once with what may come before it.
   */
  #written(to: string, { all, opens }: Ways, writing: Writing): readonly (Pieces | undefined)[] {
    const { open, back, size, again } = writing;
    const { steps } = this.#values;
    steps.taken += 1;
    size.written += 1;
    for (const each of opens) size.from.add(each);
    size.isEndless ||= size.written > LONGEST * (size.from.size + 1);
    const isLeftOut = (): boolean => size.isEndless || back?.isMet === true;
    if (isLeftOut()) return [];
    let outermost = open.get(to);
    if (outermost === undefined) {
      // Another name may lead to what is being written as well.
      const [few, many] = open.size < opens.size ? [open, opens] : [opens, open];
      steps.taken += few.size;
      const inside = [...few.keys()].filter((each) => many.has(each));
      if (inside.length === 0) {
        open.set(to, open.size);
        const sides = all.map((way) => written(way, writing));
        open.delete(to);
        return sides;
      }
      outermost = Math.min(...inside.map((each) => open.get(each) ?? 0));
    }
    for (let each = back; each !== undefined && outermost < each.depth; each = each.outer) {
      each.isMet = true;
      each.isOther ||= each.to !== to;
    }
    if (isLeftOut()) return [];
    const names = [to, ...open.keys()].filter((each) => this.#ways.has(each));
    const known = this.#again.get(to) ?? again.get(names.join());
    if (known !== undefined) {
      size.written += known.reduce((sum, each) => sum + (each?.length ?? 0), 0);
      return known;
    }
    const tried = all
      .filter((way) => way.opens === to || !open.has(way.opens))
      .map((way) => {
        const inner = { to, depth: open.size, outer: back, isMet: false, isOther: false };
        return { inner, pieces: written(way, { ...writing, back: inner }) };
      });
    const sides = tried.filter(({ inner }) => !inner.isMet).map(({ pieces }) => pieces);
    if (tried.some(({ inner }) => inner.isOther)) again.set(names.join(), sides);
    else if (!size.isEndless) this.#again.set(to, sides);
    return sides;
  }

  #sides(at: At, of: Of, writing: Writing): readonly (Pieces | undefined)[] {
    const to = placeIn(of, placeOf(at));
    const known = this.#ways.get(to);
    if (known !== undefined) return this.#written(to, known, writing);
    const all = this.#values.each(at).map((found) => ({
      opens: markOf(placeOf(found)),
      write: (inner: Writing) =>
        of === "texts" ? this.#text(found, inner) : this.#side(found, inner),
    }));
    const ways = { all, opens: new Set(all.map(({ opens }) => opens)) };
    this.#ways.set(to, ways);
    return this.#written(to, ways, writing);
  }

  /** What an expression writes, and for a text what is put behind it later; none where one of its values writes nothing the program says. */
  #whole(at: At, of: Of, writing: Writing): Pieces | undefined {
    const to = placeIn(of, placeOf(at));
    const isInside = writing.open.has(to);
    const sides = this.#sides(at, of, writing);
    if (sides.some((side) => side === undefined)) return undefined;
    const pieces = this.#apart(
      sides.filter((side) => side !== undefined),
      at,
    );
    if (of === "fragments" || isInside) return pieces;
    const added = this.#values.changes(at).filter(({ does }) => does === "add");
    return [
      ...pieces,
      ...added.flatMap(
        (each) =>
          written({ opens: to, write: (inner) => this.#part(each.at, inner) }, writing) ?? [],
      ),
    ];
  }

  /** Texts of which one is written, each apart from the next; the new line ends a comment. */
  #apart(sides: readonly Pieces[], by: At): Pieces {
    return sides.flatMap((side, index): Pieces => {
      if (index === 0) return side;
      const first = side.find((piece) => !("text" in piece) || piece.text.trim() !== "");
      const isStatement = first !== undefined && "text" in first && this.#begins(first.text);
      return [{ text: `\n${isStatement ? OTHERWISE : ALSO}`, by }, ...side];
    });
  }

  /** The text of one fragment, the fragments it holds written out in it. */
  #pieces(at: At, { quasi }: Template, writing: Writing): Pieces {
    return textsOf(quasi).flatMap((text, index): Pieces => {
      const hole = quasi.expressions[index];
      const piece = { text, by: at };
      return hole === undefined ? [piece] : [piece, ...this.#hole(at, hole, writing)];
    });
  }

  #hole(by: At, node: Node, writing: Writing): Pieces {
    const hole = { ...by, node };
    const sides = this.#sides(hole, "fragments", writing);
    const known = sides.filter((side) => side !== undefined);
    // A value beside a fragment stands in its place as well.
    return this.#apart(known.length < sides.length ? [[{ hole, by }], ...known] : known, by);
  }

  /** What one value of a hole writes into the text; none where it is a parameter, a column or a table. */
  #side(found: Found, writing: Writing): Pieces | undefined {
    if ("package" in found) return found.name.endsWith("empty") ? [] : undefined;
    if (isAbsent(found)) return [];
    if (!("at" in found)) return undefined;
    const { at } = found;
    const { node } = at;
    if (!this.#isFragment(at)) return this.#made(at, "fragments", writing);
    if (node.type === "TaggedTemplateExpression") return this.#pieces(at, node, writing);
    const [first] = node.type === "CallExpression" ? node.arguments : [];
    if (node.type !== "CallExpression" || first === undefined) return undefined;
    const text = { ...at, node: first };
    if (this.#isRaw(node.callee, at)) return this.#whole(text, "texts", writing);
    if (this.#isLibrary({ ...at, node: node.callee }, "identifier")) {
      const name = this.#whole(text, "texts", writing);
      const quote = { text: NAME, by: at };
      return name === undefined ? undefined : [quote, ...name, quote];
    }
    return this.#joined(at, node, writing);
  }

  /** `sql.join([…], …)`, written out where the list is. */
  #joined(at: At, node: Call, writing: Writing): Pieces | undefined {
    const [first, second] = node.arguments;
    if (first === undefined) return undefined;
    const between: Pieces =
      second === undefined ? [{ text: ", ", by: at }] : this.#hole(at, second, writing);
    const listed = this.#listed({ ...at, node: first }, between, (each) =>
      this.#hole(each, each.node, writing),
    );
    return listed === undefined ? undefined : [{ text: "", by: at }, ...listed];
  }

  /** The parts of a list with something between them, what is pushed to it later among them. */
  #listed(list: At, between: Pieces, part: (each: At) => Pieces): Pieces | undefined {
    const found = this.#values.follow(list);
    if (!("at" in found) || found.at.node.type !== "ArrayExpression") return undefined;
    const added = this.#values.changes(list).filter(({ does }) => does === "add");
    return [...heldBy(found.at), ...added].flatMap(({ at }, index): Pieces => [
      ...(index === 0 ? [] : between),
      ...part(at),
    ]);
  }

  /** What a function of the program that is called here answers with. */
  #made(at: At, of: Of, writing: Writing): Pieces | undefined {
    if (at.node.type !== "CallExpression") return undefined;
    const fn = this.#values.follow({ ...at, node: at.node.callee });
    const answers = "at" in fn ? this.#values.returned(fn.at) : [];
    if (!("at" in fn) || answers.length === 0) return undefined;
    const to = placeIn(of, placeOf(fn));
    const all = answers.map((answer) => ({
      opens: to,
      write: (inner: Writing) => this.#whole(answer, of, inner),
    }));
    const sides = this.#written(to, { all, opens: new Set([to]) }, writing);
    return sides.some((side) => side === undefined)
      ? undefined
      : this.#apart(
          sides.filter((side) => side !== undefined),
          at,
        );
  }

  /** A part of a text: what it spells, or a hole. */
  #part(at: At, writing: Writing): Pieces {
    return this.#whole(at, "texts", writing) ?? [{ hole: at, by: at }];
  }

  /** The text an expression spells, with a hole for each part it does not; none where it is no text at all. */
  #text(found: Found, writing: Writing): Pieces | undefined {
    if (!("at" in found)) return undefined;
    const { at } = found;
    const { node } = at;
    const inner = (each: Node): Pieces => this.#part({ ...at, node: each }, writing);
    switch (node.type) {
      case "Literal":
        return typeof node.value === "string" ? [{ text: node.value, by: at }] : undefined;
      case "TemplateLiteral":
        return textsOf(node).flatMap((text, index): Pieces => {
          const hole = node.expressions[index];
          return hole === undefined ? [{ text, by: at }] : [{ text, by: at }, ...inner(hole)];
        });
      case "BinaryExpression": {
        if (node.operator !== "+") return undefined;
        const sides = [...inner(node.left), ...inner(node.right)];
        return sides.some((piece) => "text" in piece)
          ? [{ text: "", by: at }, ...sides]
          : undefined;
      }
      case "CallExpression":
        return this.#textCall(at, node, writing);
      default:
        return undefined;
    }
  }

  #textCall(at: At, node: Call, writing: Writing): Pieces | undefined {
    const made = this.#made(at, "texts", writing);
    const callee = bare(node.callee);
    if (made !== undefined || callee.type !== "MemberExpression") return made;
    const method = keyOf(callee.property, callee.computed);
    const text = { ...at, node: callee.object };
    if (method === "trim") return this.#part(text, writing);
    if (method !== "join") return undefined;
    const [separator] = node.arguments;
    const between =
      separator === undefined
        ? [{ text: ",", by: at }]
        : this.#part({ ...at, node: separator }, writing);
    return this.#listed(text, between, (each) => this.#part(each, writing));
  }

  /** Reads all the SQL, now that every table is known. */
  finish(known: Known): void {
    this.#known = known;
    for (const at of this.#met) this.#meet(at);
    const taken = new Set(
      [...this.#sites.values()].flatMap(({ pieces }) => [...writersOf(pieces)]),
    );
    // The last one written holds most of those before it, which are then written out no more.
    for (const at of [...this.#fragments].toSorted(inSource).toReversed()) {
      if (taken.has(at.node)) continue;
      for (const node of writersOf(this.#fragment(at))) taken.add(node);
    }
    for (const at of this.#strays.toSorted(inSource).toReversed()) {
      if (taken.has(at.node)) continue;
      const isTemplate = at.node.type === "TaggedTemplateExpression";
      const pieces = isTemplate ? this.#fragment(at) : (this.#textAt(at) ?? []);
      for (const node of writersOf(pieces)) taken.add(node);
      const text = isTemplate ? at.node.quasi : at.node;
      const isKnown = this.#librariesOf(at, pieces)
        .filter((library) => this.#mayBeSql(text, [library]))
        .some((library) => this.#readIn(library, pieces, false).uses.length > 0);
      if (isTemplate && !isKnown) this.#sites.delete(at.node);
      else if (!isTemplate && isKnown) this.#tally.stop(at);
    }
    // A text another one holds is read there, with what stands around it.
    const held = new Set(
      [...this.#sites].flatMap(([node, { pieces }]) =>
        [...writersOf(pieces)].filter((each) => each !== node),
      ),
    );
    const read = new Set<Node>();
    // Of two that hold each other the one written first is read, whichever was met first.
    const sites = [...this.#sites.values()].toSorted((one, other) => inSource(one.at, other.at));
    const cover = (at: At, pieces: Pieces): void => {
      const { node } = at;
      if (read.has(node)) return;
      read.add(node);
      for (const each of writersOf(pieces)) read.add(each);
      this.#read(at, pieces);
    };
    for (const { at, pieces } of sites) if (!held.has(at.node)) cover(at, pieces);
    for (const { at, pieces } of sites) cover(at, pieces);
  }

  /**
   * Which libraries a text is written for, by the nearest fact that says one:
   * whose client it is given to, the tables it names, then what its file says.
   */
  #librariesOf({ node, module }: At, pieces: Pieces): readonly Library[] {
    const { libraries } = this.#rules;
    if (libraries.length === 1) return libraries;
    const asked = this.#askedOf.get(node);
    if (asked !== undefined && asked.size > 0) return [...asked];
    const named = this.#namedIn(pieces);
    return named.size === 1 ? [...named] : this.#known.librariesOf(module.file);
  }

  /** The libraries that declare the tables whose names stand anywhere in a text, or that it holds. */
  #namedIn(pieces: Pieces): ReadonlySet<Library> {
    const tables = [...this.#known.tables];
    const held = new Set(
      pieces.flatMap((piece) => {
        if ("text" in piece) return [];
        const { hole } = piece;
        const owner = hole.node.type === "MemberExpression" ? hole.node.object : undefined;
        return [hole.node, ...(owner === undefined ? [] : [owner])].flatMap((node) =>
          this.#rules.tablesOf({ ...hole, node }),
        );
      }),
    );
    const text = pieces.map((piece) => ("text" in piece ? piece.text : " ")).join("");
    const words = new Set(text.toLowerCase().match(/[\p{L}\p{N}_$]+/gu));
    const isNamed = (name: string): boolean =>
      (name.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? []).every((word) => words.has(word));
    return new Set(
      tables
        .filter(([name, { table }]) => held.has(table) || isNamed(name))
        .flatMap(([, { by }]) => [...by]),
    );
  }

  /** Reads a text in each dialect it may be written in. What one of them stops at another may explain. */
  #read(at: At, pieces: Pieces): void {
    const isWhole = this.#run.has(at.node);
    const readings = this.#librariesOf(at, pieces).map((library) =>
      this.#readIn(library, pieces, isWhole),
    );
    const isExplained = ({ from, isUnknown }: Stop, own: Reading): boolean =>
      isUnknown !== true && readings.some((each) => missedIn(each, from) < missedIn(own, from));
    const told = new Set<string>();
    const isNew = ({ module, node }: At, what: string): boolean => {
      const mark = `${module.file} ${node.start} ${what}`;
      return !told.has(mark) && told.add(mark).has(mark);
    };
    for (const reading of readings) {
      for (const { by, table, does } of reading.uses) {
        if (isNew(by, `${does} ${table}`)) this.#tally.use(by, table, does);
      }
      for (const stop of reading.stops) {
        if (!isExplained(stop, reading) && isNew(stop.by, stop.text)) {
          this.#tally.stop(stop.by, stop.text);
        }
      }
    }
  }

  #readIn({ dialect }: Library, pieces: Pieces, isWhole: boolean): Reading {
    const { uses, unread, loose, foreign } = readSql(pieces, dialect);
    const named = this.#namesIn(dialect);
    const found = uses.map((use) => ({ ...use, tables: this.#tables(use, named) }));
    const isLost = (hole: At): boolean =>
      this.#values.each(hole).some((each) => this.#isUnsaid(each));
    return {
      foreign,
      uses: found.flatMap(({ by, does, tables }) =>
        (tables ?? []).map((table) => ({ by, table, does })),
      ),
      stops: [
        ...found
          .filter(({ tables }) => tables === undefined)
          .map(({ by, from, table }) => ({
            by,
            from,
            text: "name" in table ? table.name : said(table.hole.node),
            isName: true as const,
          })),
        ...unread,
        ...loose
          .filter(({ hole, begins }) => {
            const isStatement = begins === "part" || (begins === "text" && isWhole);
            return this.#rules.tablesOf(hole).length > 0 || (isStatement && isLost(hole));
          })
          .map(({ by, hole, from }) => ({ by, from, text: said(hole.node) })),
      ],
    };
  }

  /** What the map calls each table, by what a dialect knows it by. */
  #namesIn({ lexis }: Dialect): ReadonlyMap<string, string> {
    return new Map(
      [...this.#known.tables].map(([text, { table }]) => [
        keyIn({ is: "name", text }, lexis),
        table,
      ]),
    );
  }

  /** The tables one use names; none given back where nothing says which they are. */
  #tables(
    { table, column }: SqlUse<At>,
    named: ReadonlyMap<string, string>,
  ): readonly string[] | undefined {
    if ("name" in table) {
      const known = named.get(table.key);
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

/** How much of a statement a reading missed: the names of so many tables, or how it is put together, which is more than any. */
function missedIn({ foreign, stops }: Reading, statement: number): number {
  const own = stops.filter(({ from }) => from === statement);
  const isRead = !foreign.has(statement) && own.every(({ isName }) => isName === true);
  return isRead ? own.length : Infinity;
}

/** The fragments' types: Drizzle's own and what all of them are to it, and Prisma's. */
const FRAGMENTS: ReadonlySet<string> = new Set(["SQL", "SQLWrapper", "Sql"]);

const inSource = inOrder<At>(({ module, node }) => [module.file, node.start, ""]);

const placeIn = (of: Of, place: Place): string => `${of} ${markOf(place)}`;

/** Writes one way of a part, which is open until it is written. */
function written({ opens, write }: Way, writing: Writing): Pieces | undefined {
  const { open } = writing;
  if (open.has(opens)) return write(writing);
  open.set(opens, open.size);
  const pieces = write(writing);
  open.delete(opens);
  return pieces;
}

const writersOf = (pieces: Pieces): ReadonlySet<Node> => new Set(pieces.map(({ by }) => by.node));

/** `undefined`, `null` and `false`, which stand for a part that is left out. */
function isAbsent(found: Found): boolean {
  if (!("at" in found)) return isNothing(found);
  const { node } = found.at;
  return node.type === "Literal" && (node.value === null || node.value === false);
}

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
