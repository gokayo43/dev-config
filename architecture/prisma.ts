/**
 * Which models a program built on Prisma reads and writes: every operation on
 * a delegate, the related models its arguments reach, and the SQL written as
 * text.
 */
import type { Node } from "oxc-parser";

import { Clients, isClientName } from "./clients.ts";
import { type At, CHOSEN, type Module, type ModuleFacts } from "./facts.ts";
import { type Field, holdsNoField } from "./fields.ts";
import { Inputs, isChosen } from "./prisma-inputs.ts";
import type { Library } from "./libraries.ts";
import { type Model, type PrismaType, readSchema } from "./schema.ts";
import { mayHoldSql, SqlText } from "./sql-text.ts";
import { bare, type Binding, type Call, keyOf, said } from "./syntax.ts";
import {
  givenTo,
  helped,
  isKeptAs,
  isNothing,
  isTaken,
  names,
  type Part,
  type Program,
  standing,
  type TableReading,
  Tally,
  visitEach,
} from "./tables.ts";
import { Types } from "./types.ts";
import { type Found, placeOf, type Values } from "./values.ts";
import { markOf, Question } from "./walk.ts";
import { grouped } from "./walks.ts";

const READS = new Set(
  "findUnique findUniqueOrThrow findFirst findFirstOrThrow findMany count aggregate groupBy".split(
    " ",
  ),
);
const WRITES = new Set(
  "create createMany createManyAndReturn update updateMany updateManyAndReturn upsert delete deleteMany".split(
    " ",
  ),
);
/** The methods that change many rows at once. */
const MANY = new Set("createMany createManyAndReturn updateMany updateManyAndReturn".split(" "));
/** Methods no other library names so: on a receiver nothing explains, they still say a table is read or written. */
const TELLING =
  /^(?:find(?:Unique|First)(?:OrThrow)?|findMany|(?:create|update)Many(?:AndReturn)?|deleteMany|upsert)$/;
const QUERY = ["select", "include", "where", "orderBy"] as const;
type QueryKey = (typeof QUERY)[number];
const FILTERS = new Set(["is", "isNot", "some", "none", "every"]);
const TOGETHER = new Set(["AND", "OR", "NOT"]);
/** What Prisma compares or sets a column with. */
const COMPARES = new Set(
  "equals not in notIn lt lte gt gte contains startsWith endsWith search mode increment decrement multiply divide".split(
    " ",
  ),
);

/** The keys a query holds more of the query under. */
const HOLDS: ReadonlySet<string> = new Set([...QUERY, "data", "create", "update"]);
/** The keys a relation's data holds a change of the related rows under. */
const CHANGES: ReadonlySet<string> = new Set(
  "create createMany connectOrCreate update updateMany upsert delete deleteMany set connect disconnect".split(
    " ",
  ),
);
/** The changes that hold which rows they are about and nothing more. */
const PICKS: ReadonlySet<string> = new Set(["delete", "deleteMany", "set"]);

type MemberNode = Extract<Node, { type: "MemberExpression" }>;

/** Words of a file that makes a client. */
const MAKES_CLIENT = ["PrismaClient", "$extends"];

/** An operation, or a relation taken of the row one answers with. */
interface Operation {
  readonly at: At;
  readonly args: At | undefined;
  readonly model: Model;
  readonly does: "read" | "write";
  /** Whether it changes many rows at once, whose data can name no relation. */
  readonly isMany?: boolean;
}

interface Asked {
  readonly method: string;
  readonly on: At;
}

/** One object of a query, by what it is for: read once, however often the query leads back to it. */
interface Reading {
  readonly as: Exclude<PrismaType["kind"], "columns"> | "count" | "rows";
  readonly model: Model;
  readonly at: At;
  readonly holdsKey?: boolean;
}
type Pass = (on: Reading) => void;

export interface PrismaProgram extends Program {
  readonly schema: string;
}

export function readPrisma(program: PrismaProgram): TableReading {
  return new Prisma(program).read();
}

class Prisma {
  readonly #values: Values;
  readonly #types: Types;
  readonly #program: PrismaProgram;
  readonly #models: ReadonlyMap<string, Model>;
  readonly #library: Library;
  readonly #delegates: ReadonlyMap<string, Model>;
  readonly #tally = new Tally();
  /** Each name a relation of some model has. */
  readonly #relations: ReadonlySet<string>;
  readonly #inputs: Inputs;
  readonly #operations: Operation[] = [];
  readonly #held = new Map<Binding, readonly Model[]>();
  /** The models of the row a call answers with. */
  readonly #rows: Question<At, Model>;

  constructor(program: PrismaProgram) {
    this.#program = program;
    this.#values = program.values;
    this.#types = new Types(program.values);
    const { models, library } = readSchema(program.schema);
    this.#models = models;
    this.#library = library;
    this.#relations = new Set(
      [...this.#models.values()].flatMap(({ relations }) => [...relations.keys()]),
    );
    this.#inputs = new Inputs(program.values, this.#types, {
      facts: program.facts,
      models: this.#models,
      tally: this.#tally,
    });
    this.#delegates = new Map(
      [...this.#models].map(([name, model]) => [
        name.charAt(0).toLowerCase() + name.slice(1),
        model,
      ]),
    );
    this.#rows = new Question<At, Model>(program.values.steps, {
      place: placeOf,
      work: (on, { tell, hear }) => {
        for (const found of this.#values.each(on)) {
          if (!("at" in found)) continue;
          const asked = askedOf(found.at);
          if (asked === undefined) continue;
          if (READS.has(asked.method) || WRITES.has(asked.method)) {
            for (const model of this.#modelsOf(asked.on)) tell(model);
          } else {
            hear(asked.on, (row) => {
              const related = this.#related(row, asked.method);
              if (related !== undefined) tell(related);
            });
          }
        }
      },
    });
  }

  #related(model: Model, key: string): Model | undefined {
    return this.#models.get(model.relations.get(key)?.model ?? "");
  }

  read(): TableReading {
    const modules = this.#opened();
    const clients = new Clients(this.#values, this.#types, modules);
    const texts = new SqlText(this.#values, this.#tally, {
      tablesOf: () => [],
      libraries: [this.#library],
      clients,
      types: this.#types,
      functions: this.#program.sql,
    });
    visitEach(this.#values, modules, (at, around) => {
      this.#visit(at, around, clients);
      this.#inputs.visit(at);
      texts.visit(at, around.at(-1));
    });
    for (const { at, typed } of this.#inputs.objects()) {
      if (typed.kind !== "columns") this.#read(at, { ...typed, as: typed.kind, at });
    }
    for (const each of this.#operations) this.#operation(each);
    const by = [this.#library];
    texts.finish({
      tables: new Map(
        [...this.#models.values()].map(({ name, table }) => [table, { table: name, by }]),
      ),
      librariesOf: () => by,
    });
    return {
      tables: new Set(this.#models.keys()),
      uses: this.#tally.uses,
      unread: this.#tally.unread,
      handsOut: (file) =>
        new Set(
          this.#values.graph
            .exported(file)
            .map((name) => this.#inputs.pieceOf(file, name))
            .filter((piece) => piece !== undefined)
            .map(({ model }) => model.name),
        ),
    };
  }

  /** The files that use a word this reader knows, and those that name one of Prisma's inputs. */
  #opened(): Module[] {
    const words = [...READS, ...WRITES, ...this.#delegates.keys(), "$extends", "$transaction"];
    const { facts, sql } = this.#program;
    const importsOf = grouped(
      this.#values.graph.edges,
      ({ from }) => from,
      (edge) => edge,
    );
    const makesClient = (file: string): boolean =>
      MAKES_CLIENT.some((word) => facts.get(file)?.words.has(word));
    /** Whether a key worked out as the program runs may be one of a client's. */
    const chooses = (file: string, each: ModuleFacts): boolean =>
      each.words.has(CHOSEN) &&
      ([...each.words].some(
        (word) => word.endsWith(CHOSEN) && isClientName(word.slice(0, -CHOSEN.length)),
      ) ||
        makesClient(file) ||
        (importsOf.get(file) ?? []).some(({ to, names: taken }) =>
          taken.some(({ name }) => {
            const declared = this.#values.graph.declaring(to, name);
            return declared !== undefined && "file" in declared && makesClient(declared.file);
          }),
        ));
    const opens = (file: string, each: ModuleFacts): boolean =>
      words.some((word) => each.words.has(word)) ||
      mayHoldSql(each, sql, [this.#library]) ||
      this.#inputs.mayUse(file) ||
      chooses(file, each);
    return [...facts]
      .filter(([file, each]) => opens(file, each))
      .map(([file]) => this.#values.module(file))
      .filter((module) => module !== undefined);
  }

  #visit(at: At, around: readonly Node[], clients: Clients): void {
    const { node } = at;
    switch (node.type) {
      case "CallExpression":
        this.#operate(at, node, clients);
        return;
      case "MemberExpression":
        this.#member(at, node, around, clients);
        return;
      case "Identifier":
        if (names(node, around) || rests(at, around)) return;
        for (const model of this.#heldBy(at, node.name, clients)) this.#delegate(at, model, around);
        return;
      case "VariableDeclarator":
        if (node.id.type === "ObjectPattern" && node.id.properties.some(isChosen)) {
          this.#takenApart(at, node.init, clients);
        }
        return;
      case "AssignmentExpression":
        if (node.left.type === "ObjectPattern") this.#takenApart(at, node.right, clients);
        return;
      default:
    }
  }

  /** A client that is taken apart in a way no name can be followed by. */
  #takenApart(at: At, node: Node | null, clients: Clients): void {
    if (node !== null && clients.is({ ...at, node })) this.#tally.stop(at);
  }

  // --- which model a call is on ---

  /** The delegate key a value is taken by, and what it is taken of. */
  #delegateOf(found: Found, clients?: Clients): Model | undefined {
    if ("at" in found && found.at.node.type === "MemberExpression") {
      const { object, property, computed } = found.at.node;
      const key = keyOf(property, computed);
      const model = key === undefined ? undefined : this.#delegates.get(key);
      const isOne =
        model !== undefined && (clients === undefined || clients.is({ ...found.at, node: object }));
      return isOne ? model : undefined;
    }
    if (!("binding" in found)) return undefined;
    const model = this.#delegates.get(found.binding.path?.at(-1) ?? "");
    const isOne = model !== undefined && (clients === undefined || clients.holds(found));
    return isOne ? model : undefined;
  }

  /** The models an expression is the delegate of, one for each value it may have; with `clients`, only those of a known client. */
  #modelsOf(at: At, clients?: Clients): Model[] {
    return this.#values
      .each(at)
      .map((found) => this.#delegateOf(found, clients))
      .filter((model) => model !== undefined);
  }

  /** The models a name is the delegate of, worked out once for every place that writes it. */
  #heldBy(at: At, name: string, clients: Clients): readonly Model[] {
    const binding = at.scope.find(name);
    if (binding === undefined) return [];
    const known = this.#held.get(binding) ?? this.#modelsOf(at, clients);
    this.#held.set(binding, known);
    return known;
  }

  #operate(at: At, node: Call, clients: Clients): void {
    const { method = "", on } = askedOf(at) ?? {};
    if (method === "$extends") this.#extends(at, node);
    const operations = on === undefined ? [] : this.#operationsOf(at, node, { method, on });
    this.#operations.push(...operations);
    if (operations.length > 0) return;
    if (on !== undefined && (READS.has(method) || WRITES.has(method))) {
      const isOfClient = this.#values.each(on).some((found) => {
        if (!("at" in found) || found.at.node.type !== "MemberExpression") return false;
        const { object, property, computed } = found.at.node;
        return keyOf(property, computed) === undefined && clients.is({ ...found.at, node: object });
      });
      if (isOfClient || TELLING.test(method)) {
        this.#tally.stop(at, said(bare(node.callee)));
      }
    }
  }

  /** What a call does to a model: an operation on its delegate, or `.member()` on the row such a one answers with. */
  #operationsOf(at: At, node: Call, { method, on }: Asked): Operation[] {
    const [first] = node.arguments;
    const args = first === undefined ? undefined : { ...at, node: first };
    if (READS.has(method) || WRITES.has(method)) {
      const does = WRITES.has(method) ? "write" : "read";
      const isMany = MANY.has(method);
      return this.#modelsOf(on).map((model) => ({ at, args, model, does, isMany }));
    }
    if (!this.#relations.has(method)) return [];
    return this.#rows.ask(on).flatMap((row) => {
      const model = this.#related(row, method);
      return model === undefined ? [] : [{ at, args, model, does: "read" } as const];
    });
  }

  /** `$extends` with a `query` or a `model` puts code between a call and the database that no call names. */
  #extends(at: At, node: Call): void {
    const [extension] = node.arguments;
    if (extension === undefined) return;
    const given = { ...at, node: extension };
    const isPackaged = this.#values.each(given).every((found) => {
      if ("package" in found) return true;
      if (!("at" in found) || found.at.node.type !== "CallExpression") return false;
      return "package" in this.#values.follow({ ...found.at, node: found.at.node.callee });
    });
    if (isPackaged) return;
    const { fields, lost } = this.#inputs.fields.of(given);
    const isChanged = fields.some(({ key }) => key === "query" || key === "model");
    if (isChanged || lost.length > 0) this.#tally.stop(at, `$extends(${said(extension)})`);
  }

  /** A delegate, or a member of the client the text does not name, wherever it is not simply used. */
  #member(at: At, node: MemberNode, around: readonly Node[], clients: Clients): void {
    const key = keyOf(node.property, node.computed);
    const model = key === undefined ? undefined : this.#delegates.get(key);
    if (model === undefined ? key !== undefined : rests(at, around)) return;
    if (clients.is({ ...at, node: node.object })) this.#delegate(at, model, around);
  }

  #delegate(at: At, model: Model | undefined, around: readonly Node[]): void {
    const { parent, child, depth } = standing(at.node, around);
    if (parent?.type === "MemberExpression" && parent.object === child) {
      if (!isPlainCall(parent, around.slice(0, depth))) this.#tally.stop(at, said(parent));
      return;
    }
    if (parent?.type === "UnaryExpression" || parent?.type === "ExpressionStatement") return;
    const does = helped(this.#program.helpers, givenTo(at.node, around), at);
    if (does !== undefined && model !== undefined) this.#tally.use(at, model.name, does);
    else this.#tally.stop(at);
  }

  // --- the arguments of an operation ---

  #operation({ at, args, model, does, isMany }: Operation): void {
    if (does === "write") this.#tally.use(at, model.name, "write");
    else {
      const parts = args === undefined ? [] : this.#partsOf(model, args);
      this.#tally.use(at, model.name, "read", parts);
    }
    if (args !== undefined)
      this.#read(at, { as: isMany === true ? "rows" : "args", model, at: args });
  }

  /** The fields of an object that is a part of a query; what may hide one of those that matter is stopped at. */
  #of(
    from: At,
    { at, model }: Pick<Reading, "at" | "model">,
    kind: string,
    matters: (key: string) => boolean,
  ): readonly Field[] {
    const { fields, lost } = this.#inputs.fields.of(at);
    for (const { text, keys, value } of lost) {
      const isHarmless =
        (keys !== undefined && ![...keys].some(matters)) ||
        (value !== undefined && this.#isOfColumn(value));
      if (!isHarmless) this.#tally.stop(from, `${kind}: ${text}`, { of: model.name });
    }
    return fields;
  }

  /** Reads one object and all it leads to, each place once for each thing it is for. */
  #read(from: At, start: Reading): void {
    new Question<Reading, never>(this.#values.steps, {
      place: ({ as, model, holdsKey, at }) =>
        `${as} ${model.name} ${holdsKey === true} ${markOf(placeOf(at))}`,
      work: (on, { pass }) => {
        this.#reading(from, on, pass);
      },
    }).ask(start);
  }

  #reading(from: At, on: Reading, pass: Pass): void {
    const { as, model, at } = on;
    // Nothing of another model can hide in the fields of one without a relation.
    const isAlone = model.relations.size === 0 && as !== "change";
    if (isAlone) return;
    switch (as) {
      case "args":
      case "rows":
        for (const { key, value } of this.#of(from, on, "args", (each) => HOLDS.has(each))) {
          const isData = key === "data" || key === "create" || key === "update";
          if (isData && as === "args") pass({ as: "data", model, at: value });
          const query = QUERY.find((each) => each === key);
          if (query !== undefined) this.#part(model, query, value, pass);
        }
        return;
      case "data":
        for (const { key, value } of this.#of(from, on, "data", (each) =>
          model.relations.has(each),
        )) {
          const target = this.#related(model, key);
          const holdsKey = model.relations.get(key)?.holdsKey === true;
          if (target !== undefined) pass({ as: "change", model: target, at: value, holdsKey });
        }
        return;
      case "change":
        this.#change(from, on, pass);
        return;
      case "count":
        this.#counted(from, on, pass);
        return;
      case "filter":
        this.#relation(from, model, "where", at, pass);
        return;
      default:
        this.#query(from, on, as, pass);
    }
  }

  /** The parts of the query that the arguments of a read hold. */
  #partsOf(model: Model, args: At): Part[] {
    return this.#inputs.fields.of(args).fields.flatMap(({ key, value }) => {
      const query = QUERY.find((each) => each === key);
      return query === undefined ? [] : this.#part(model, query, value);
    });
  }

  /** One part of a query: a piece the owner's file hands out, or what is written here, which is read. */
  #part(model: Model, key: QueryKey, value: At, pass?: Pass): Part[] {
    return sidesOf(value.node).flatMap((node): Part[] => {
      const at = { ...value, node };
      const piece = this.#piece(at);
      if (piece?.typed.model === model && piece.typed.kind === key) return [{ piece: piece.file }];
      if (this.#values.each(at).every(isNothing)) return [];
      if (piece === undefined) pass?.({ as: key, model, at });
      return [{ byHand: key }];
    });
  }

  #piece({
    node: written,
    ...at
  }: At): { readonly file: string; readonly typed: PrismaType } | undefined {
    const node = bare(written);
    const name = node.type === "CallExpression" ? bare(node.callee) : node;
    if (name.type !== "Identifier") return undefined;
    const from = at.scope.find(name.name)?.from;
    if (from === undefined) return undefined;
    const file = this.#values.graph.fileOf(at.module.file, from.specifier);
    const typed = file === undefined ? undefined : this.#inputs.pieceOf(file, from.name);
    return file === undefined || typed === undefined ? undefined : { file, typed };
  }

  /** The related models one select, include, where or orderBy reaches. */
  #query(from: At, on: Reading, kind: QueryKey, pass: Pass): void {
    const { model } = on;
    const isCount = (key: string): boolean =>
      key === "_count" && (kind === "select" || kind === "include");
    const matters = (key: string): boolean =>
      model.relations.has(key) || TOGETHER.has(key) || isCount(key);
    for (const { key, value } of this.#of(from, on, kind, matters)) {
      const target = this.#related(model, key);
      if (target !== undefined) {
        if (!this.#values.each(value).some(isTaken)) continue;
        const parts = this.#relation(from, target, kind, value, pass);
        this.#tally.use(nearest(value, from), target.name, "read", parts);
      } else if (TOGETHER.has(key)) pass({ as: kind, model, at: value });
      else if (isCount(key)) pass({ as: "count", model, at: value });
    }
  }

  /** `_count: true` counts every list the model holds, and `_count: { select }` the ones it names. */
  #counted(from: At, on: Reading, pass: Pass): void {
    const { model, at } = on;
    if (this.#values.each(at).every(holdsNoField)) {
      if (!this.#values.each(at).some(isTaken)) return;
      for (const { model: related, isList } of model.relations.values()) {
        if (isList) this.#tally.use(nearest(at, from), related, "read", []);
      }
      return;
    }
    for (const each of this.#of(from, on, "select", (key) => key === "select")) {
      if (each.key === "select") pass({ as: "select", model, at: each.value });
    }
  }

  /** What a query says of the rows of one relation, with the parts of the query that is. */
  #relation(from: At, model: Model, kind: QueryKey, at: At, pass: Pass): Part[] {
    if (kind === "select" || kind === "include") {
      pass({ as: "args", model, at });
      return this.#partsOf(model, at);
    }
    const filters =
      kind === "where"
        ? this.#inputs.fields.of(at).fields.filter(({ key }) => FILTERS.has(key))
        : [];
    if (filters.length === 0) return this.#part(model, kind, at, pass);
    // What cannot be followed beside a filter is stopped at once, with the fields.
    this.#of(from, { at, model }, kind, (key) => FILTERS.has(key));
    return filters.flatMap((each) => this.#part(model, kind, each.value, pass));
  }

  /** What the data of a write does to the rows of one relation. */
  #change(from: At, on: Reading, pass: Pass): void {
    const { model } = on;
    for (const { key: does, value: at } of this.#of(from, on, "data", (each) =>
      CHANGES.has(each),
    )) {
      if (!CHANGES.has(does)) continue;
      const isLink = does === "connect" || does === "disconnect";
      if (!isLink || on.holdsKey !== true) {
        this.#tally.use(nearest(at, from), model.name, "write");
      }
      if (does === "create" || does === "update") pass({ as: "data", model, at });
      if (isLink || PICKS.has(does)) pass({ as: "where", model, at });
      else pass({ as: MANY.has(does) ? "rows" : "args", model, at });
    }
  }

  /** Whether a value can only be a column's, whichever name it is given: a comparison, or a value that is no object. */
  #isOfColumn(value: At): boolean {
    if (this.#types.keys(value)?.size === 0) return true;
    return this.#values.each(value).every((found) => {
      if (!("at" in found)) return false;
      const { node } = found.at;
      if (node.type === "ObjectExpression") {
        return (
          node.properties.length > 0 &&
          node.properties.every(
            (each) =>
              each.type !== "SpreadElement" && COMPARES.has(keyOf(each.key, each.computed) ?? ""),
          )
        );
      }
      return holdsNoField(found) && !(node.type === "Literal" && node.value === true);
    });
  }
}

function askedOf(at: At): Asked | undefined {
  const { node } = at;
  const callee = node.type === "CallExpression" ? bare(node.callee) : undefined;
  if (callee?.type !== "MemberExpression") return undefined;
  const method = keyOf(callee.property, callee.computed);
  return method === undefined ? undefined : { method, on: { ...at, node: callee.object } };
}

/** The place in the text a use is reported at: the value's own where that is in the file the use is of. */
const nearest = (value: At, from: At): At => (value.module === from.module ? value : from);

/** Whether a member of a delegate is a method called where it stands, or no operation at all. A method worked out as the program runs is neither. */
function isPlainCall(member: MemberNode, around: readonly Node[]): boolean {
  const method = keyOf(member.property, member.computed);
  if (method === undefined) return false;
  const { parent, child } = standing(member, around);
  const isCalled = parent?.type === "CallExpression" && parent.callee === child;
  return isCalled || (!READS.has(method) && !WRITES.has(method));
}

/** Whether a delegate that stands here is told by another place or reaches no row, whichever it is. Most names stand so, and are then not followed. */
function rests(at: At, around: readonly Node[]): boolean {
  const { parent, child, depth } = standing(at.node, around);
  const outer = around.slice(0, depth);
  if (parent?.type === "MemberExpression" && parent.object === child) {
    return isPlainCall(parent, outer);
  }
  // A delegate is no function, so what is called is none.
  const isCalled =
    (parent?.type === "CallExpression" || parent?.type === "NewExpression") &&
    parent.callee === child;
  return isCalled || isKeptAs(at.scope, parent, child, outer);
}

/** Both sides of a condition as they are written, before any name is followed. */
function sidesOf(written: Node): Node[] {
  const node = bare(written);
  if (node.type === "ConditionalExpression") {
    return [...sidesOf(node.consequent), ...sidesOf(node.alternate)];
  }
  return node.type === "LogicalExpression"
    ? [...sidesOf(node.left), ...sidesOf(node.right)]
    : [node];
}
