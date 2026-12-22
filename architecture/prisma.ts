/**
 * Which models a program built on Prisma reads and writes: every operation on
 * a delegate, the related models its arguments reach, and the SQL written as
 * text.
 */
import type { Node } from "oxc-parser";

import { Clients, isClientName } from "./clients.ts";
import { type At, CHOSEN, type Module, type ModuleFacts } from "./facts.ts";
import { type Field, Fields, holdsNoField } from "./fields.ts";
import { type Model, type PrismaType, namedType, readSchema } from "./schema.ts";
import { mayHoldSql, SqlText } from "./sql-text.ts";
import {
  type AnyFunction,
  bare,
  calledName,
  type Binding,
  type Call,
  isFunction,
  keyOf,
  said,
} from "./syntax.ts";
import {
  isKeptAs,
  givenTo,
  helped,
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
import { Types, type Typing } from "./types.ts";
import type { Found } from "./answers.ts";
import type { Values } from "./values.ts";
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

/** Whether a pattern takes a key that is worked out as the program runs. */
const isChosen = (each: Node): boolean =>
  each.type === "Property" && keyOf(each.key, each.computed) === undefined;

/** An operation, or a relation taken of the row one answers with. */
interface Operation {
  readonly at: At;
  readonly args: At | undefined;
  readonly model: Model;
  readonly does: "read" | "write";
  /** Whether it changes many rows at once, whose data can name no relation. */
  readonly isMany?: boolean;
}

/** The parameters of a function, in the file that declares it. */
interface Taker {
  readonly params: readonly Node[];
  readonly module: Module;
}

export interface PrismaProgram extends Program {
  readonly schema: string;
}

export function readPrisma(program: PrismaProgram): TableReading {
  return new Prisma(program).read();
}

class Prisma {
  readonly #values: Values;
  readonly #types: Types;
  readonly #fields: Fields;
  readonly #program: PrismaProgram;
  readonly #models: ReadonlyMap<string, Model>;
  readonly #delegates: ReadonlyMap<string, Model>;
  readonly #tally = new Tally();
  readonly #operations: Operation[] = [];
  readonly #typed: { readonly at: At; readonly typed: PrismaType }[] = [];
  /** Each object whose own declaration says what it is, and which is read there and nowhere else. */
  readonly #declared = new Set<Node>();
  readonly #mentioned = new WeakMap<Node, boolean>();
  /** The delegates each name holds, worked out once for all its uses. */
  readonly #held = new Map<Binding, readonly Model[]>();
  /** Each function with a parameter typed as one of Prisma's inputs, by the name it is called by. */
  readonly #takers = new Map<string, Taker[]>();

  constructor(program: PrismaProgram) {
    this.#program = program;
    this.#values = program.values;
    this.#types = new Types(program.values);
    this.#fields = new Fields(program.values, this.#types, (found, asked) =>
      this.#isReadElsewhere(found, asked),
    );
    this.#models = readSchema(program.schema);
    this.#delegates = new Map(
      [...this.#models].map(([name, model]) => [
        name.charAt(0).toLowerCase() + name.slice(1),
        model,
      ]),
    );
  }

  read(): TableReading {
    const modules = this.#opened();
    const clients = new Clients(this.#values, this.#types, modules);
    const texts = new SqlText(this.#values, this.#tally, {
      tablesOf: () => [],
      clients,
      functions: this.#program.sql,
    });
    visitEach(this.#values, modules, (at, around) => {
      this.#visit(at, around, clients);
      texts.visit(at, around.at(-1));
    });
    for (const { at, typed } of this.#typed) this.#object(at, typed, at);
    for (const each of this.#operations) this.#operation(each);
    texts.finish(
      new Map([...this.#models.values()].map(({ name, table }) => [table.toLowerCase(), name])),
    );
    return {
      tables: new Set(this.#models.keys()),
      uses: this.#tally.uses,
      unread: this.#tally.unread,
      handsOut: (file) =>
        new Set(
          this.#values.graph
            .exported(file)
            .map((name) => this.#pieceOf(file, name))
            .filter((piece) => piece !== undefined)
            .map(({ model }) => model.name),
        ),
    };
  }

  /** The files that use a word this reader knows, and those that call a function which takes one of Prisma's inputs. */
  #opened(): Module[] {
    const words = [...READS, ...WRITES, ...this.#delegates.keys(), "$extends", "$transaction"];
    const { facts, sql } = this.#program;
    const isTyped = this.#typedFiles();
    for (const file of isTyped) this.#noteTakers(this.#values.module(file));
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
      isTyped.has(file) ||
      words.some((word) => each.words.has(word)) ||
      mayHoldSql(each, sql) ||
      [...this.#takers.keys()].some((name) => each.words.has(name)) ||
      chooses(file, each);
    return [...facts]
      .filter(([file, each]) => opens(file, each))
      .map(([file]) => this.#values.module(file))
      .filter((module) => module !== undefined);
  }

  /** The files that name Prisma's types, themselves or by a type another file makes of them. */
  #typedFiles(): Set<string> {
    const typed = new Set<string>();
    for (const [file, { written }] of this.#program.facts) {
      const isTyped = written.some(({ names: taken }) =>
        taken.some(({ name }) => name === "Prisma"),
      );
      if (isTyped) typed.add(file);
    }
    for (const file of typed) {
      const module = this.#values.module(file);
      const handed = new Set(
        module?.program.body.flatMap((statement) => {
          const each =
            statement.type === "ExportNamedDeclaration" ? statement.declaration : undefined;
          const isShape =
            each?.type === "TSTypeAliasDeclaration" || each?.type === "TSInterfaceDeclaration";
          return isShape && this.#mentions(each, module) ? [each.id.name] : [];
        }),
      );
      if (handed.size === 0) continue;
      for (const { from, to, names: taken } of this.#values.graph.edges) {
        if (to === file && taken.some(({ name }) => name === "*" || handed.has(name))) {
          typed.add(from);
        }
      }
    }
    return typed;
  }

  /** Whether a type names one of Prisma's inputs anywhere in it. */
  #mentions(type: Node, module: Module): boolean {
    const known = this.#mentioned.get(type);
    if (known !== undefined) return known;
    const found =
      this.#typeOf(type, module) !== undefined ||
      this.#values.parser.childrenOf(type).some((each) => this.#mentions(each, module));
    this.#mentioned.set(type, found);
    return found;
  }

  #noteTakers(module: Module | undefined): void {
    if (module === undefined) return;
    visitEach(this.#values, [module], (at, around) => {
      const { node } = at;
      if (!isFunction(node)) return;
      const takes = node.params.some((param) => {
        const type = annotationOf(param);
        return type !== undefined && this.#mentions(type, module);
      });
      const name = nameOfFunction(node, around.at(-1));
      if (!takes || name === undefined) return;
      const known = this.#takers.get(name);
      const taker = { params: node.params, module };
      if (known === undefined) this.#takers.set(name, [taker]);
      else known.push(taker);
    });
  }

  #visit(at: At, around: readonly Node[], clients: Clients): void {
    const { node } = at;
    switch (node.type) {
      case "NewExpression":
        this.#parameters(at, node);
        return;
      case "CallExpression":
        this.#call(at, node, clients);
        return;
      case "MemberExpression":
        this.#member(at, node, around, clients);
        return;
      case "Identifier":
        if (names(node, around)) return;
        for (const model of this.#heldBy(at, node.name, clients)) this.#delegate(at, model, around);
        return;
      case "VariableDeclarator":
        if (node.init === null) return;
        if ("typeAnnotation" in node.id) {
          this.#declare({ ...at, node: node.init }, node.id.typeAnnotation?.typeAnnotation);
        }
        if (node.id.type === "ObjectPattern" && node.id.properties.some(isChosen)) {
          this.#takenApart(at, node.init, clients);
        }
        return;
      case "AssignmentExpression":
        if (node.left.type === "ObjectPattern") this.#takenApart(at, node.right, clients);
        return;
      case "PropertyDefinition":
        if (node.value !== null) {
          this.#declare({ ...at, node: node.value }, node.typeAnnotation?.typeAnnotation);
        }
        return;
      case "TSSatisfiesExpression":
      case "TSAsExpression":
        this.#declare({ ...at, node: node.expression }, node.typeAnnotation);
        return;
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "FunctionDeclaration":
        for (const answer of node.returnType == null ? [] : this.#values.returned(at)) {
          this.#declare(answer, node.returnType?.typeAnnotation);
        }
        return;
      default:
    }
  }

  /** A client that is taken apart in a way no name can be followed by. */
  #takenApart(at: At, node: Node, clients: Clients): void {
    if (clients.is({ ...at, node })) this.#tally.stop(at);
  }

  // --- what a type says an object is ---

  /** The Prisma type a type names, through arrays, unions and the likes of `Partial`. */
  #typeOf(type: Node | null | undefined, module: Module, depth = 0): PrismaType | undefined {
    if (type === null || type === undefined || depth > 16) return undefined;
    const exact = this.#exactly(type, module);
    if (exact !== undefined) return exact;
    if (OPAQUE.has(type.type)) return undefined;
    if (type.type === "TSTypeReference" && type.typeName.type === "Identifier") {
      const alias = this.#types.declared(module, type.typeName.name);
      const found =
        alias === undefined ? undefined : this.#typeOf(alias.type, alias.module, depth + 1);
      if (found !== undefined) return found;
    }
    for (const child of this.#values.parser.childrenOf(type)) {
      const found = this.#typeOf(child, module, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /** The Prisma type a type is and nothing beside it. */
  #exactly(type: Node, module: Module): PrismaType | undefined {
    if (type.type !== "TSTypeReference" || type.typeName.type !== "TSQualifiedName") {
      return undefined;
    }
    const { left, right } = type.typeName;
    if (left.type !== "Identifier") return undefined;
    const isPrisma =
      left.name === "Prisma" || module.top.names.get(left.name)?.from?.name === "Prisma";
    return isPrisma ? namedType(this.#models, right.name) : undefined;
  }

  /** Reads an object by the type it is given, wherever that is written; the members of a type of our own by theirs. */
  #declare(at: At, type: Node | null | undefined, module = at.module): void {
    if (type === null || type === undefined) return;
    const typed = this.#typeOf(type, module);
    if (typed !== undefined) {
      this.#declared.add(bare(at.node));
      this.#typed.push({ at, typed });
    }
  }

  /** A piece another file may be handed: a constant or a function whose type is a part of a query. */
  #pieceOf(file: string, name: string): PrismaType | undefined {
    const declared = this.#values.graph.declaring(file, name);
    const isFile = declared !== undefined && "file" in declared;
    const module = isFile ? this.#values.module(declared.file) : undefined;
    const binding = isFile ? module?.top.names.get(declared.name) : undefined;
    if (module === undefined || binding === undefined) return undefined;
    const value = binding.value ?? binding.node;
    const typed =
      this.#pieceType(binding.type, module) ??
      (value === undefined || binding.type !== undefined
        ? undefined
        : this.#pieceIn({ module, scope: binding.scope, node: value }));
    return typed?.isPiece === true ? typed : undefined;
  }

  /** The part of a query a type is; a list of orders is one as well. */
  #pieceType(type: Node | null | undefined, module: Module): PrismaType | undefined {
    if (type === null || type === undefined) return undefined;
    if (type.type === "TSArrayType") {
      const of = this.#pieceType(type.elementType, module);
      return of?.kind === "orderBy" ? of : undefined;
    }
    if (type.type === "TSTypeReference" && type.typeName.type === "Identifier") {
      const alias = this.#types.declared(module, type.typeName.name);
      const isAlias = alias !== undefined && alias.type !== type;
      return isAlias ? this.#pieceType(alias.type, alias.module) : undefined;
    }
    return this.#exactly(type, module);
  }

  #pieceIn(at: At): PrismaType | undefined {
    const { node } = at;
    if (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") {
      return (
        this.#pieceType(node.typeAnnotation, at.module) ??
        this.#pieceIn({ ...at, node: node.expression })
      );
    }
    if (!isFunction(node)) return undefined;
    if (node.returnType !== null && node.returnType !== undefined) {
      return this.#pieceType(node.returnType.typeAnnotation, at.module);
    }
    const answers = this.#values.returned(at).map((answer) => this.#pieceIn(answer));
    const [first] = answers;
    return answers.every((each) => each?.model === first?.model && each?.kind === first?.kind)
      ? first
      : undefined;
  }

  // --- which model a call is on ---

  /** The delegate key a value is taken by, and what it is taken of. */
  #delegateOf(found: Found, clients?: Clients): Model | undefined {
    if ("at" in found && found.at.node.type === "MemberExpression") {
      const { object, property, computed } = found.at.node;
      const key = keyOf(property, computed);
      const model = key === undefined ? undefined : this.#delegates.get(key);
      return clients === undefined || clients.is({ ...found.at, node: object }) ? model : undefined;
    }
    if (!("binding" in found)) return undefined;
    const { binding, module } = found;
    const model = this.#delegates.get(binding.path?.at(-1) ?? "");
    return clients === undefined || clients.holds(binding, module) ? model : undefined;
  }

  /** The models an expression is the delegate of, one for each value it may have; with `clients`, only those of a known client. */
  #modelsOf(at: At, clients?: Clients): Model[] {
    return this.#values
      .each(at)
      .map((found) => this.#delegateOf(found, clients))
      .filter((model) => model !== undefined);
  }

  #heldBy(at: At, name: string, clients: Clients): readonly Model[] {
    const binding = at.scope.find(name);
    if (binding === undefined) return [];
    const known = this.#held.get(binding);
    if (known !== undefined) return known;
    const models = this.#modelsOf(at, clients);
    this.#held.set(binding, models);
    return models;
  }

  #call(at: At, node: Extract<Node, { type: "CallExpression" }>, clients: Clients): void {
    const callee = bare(node.callee);
    if (callee.type !== "MemberExpression") {
      this.#parameters(at, node);
      return;
    }
    const method = keyOf(callee.property, callee.computed);
    if (method === "$extends") this.#extends(at, node);
    const operations = this.#operationsOf(at, node);
    this.#operations.push(...operations);
    if (operations.length > 0) return;
    if (method === undefined || (!READS.has(method) && !WRITES.has(method))) {
      this.#parameters(at, node);
      return;
    }
    const isOfClient = this.#values.each({ ...at, node: callee.object }).some((found) => {
      if (!("at" in found) || found.at.node.type !== "MemberExpression") return false;
      const { object, property, computed } = found.at.node;
      return keyOf(property, computed) === undefined && clients.is({ ...found.at, node: object });
    });
    if (isOfClient || TELLING.test(method)) this.#tally.stop(at, said(callee));
    else this.#parameters(at, node);
  }

  /** What a call does to a model: an operation on its delegate, or `.member()` on the row such a one answers with. */
  #operationsOf(at: At, node: Node, seen: ReadonlySet<Node> = new Set()): Operation[] {
    const callee = node.type === "CallExpression" ? bare(node.callee) : undefined;
    if (node.type !== "CallExpression" || callee?.type !== "MemberExpression") return [];
    const method = keyOf(callee.property, callee.computed);
    if (method === undefined || seen.has(node)) return [];
    const [first] = node.arguments;
    const args = first === undefined ? undefined : { ...at, node: first };
    const on = { ...at, node: callee.object };
    if (READS.has(method) || WRITES.has(method)) {
      const does = WRITES.has(method) ? "write" : "read";
      const isMany = MANY.has(method);
      return this.#modelsOf(on).map((model) => ({ at, args, model, does, isMany }));
    }
    const found = this.#values.follow(on);
    if (!("at" in found) || found.at.node.type !== "CallExpression") return [];
    const row = this.#operationsOf(found.at, found.at.node, new Set([...seen, node]));
    return row.flatMap(({ model }) => {
      const related = this.#models.get(model.relations.get(method)?.model ?? "");
      return related === undefined ? [] : [{ at, args, model: related, does: "read" } as const];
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
    const { fields, lost } = this.#fields.of(given);
    const isChanged = fields.some(({ key }) => key === "query" || key === "model");
    if (isChanged || lost.length > 0) this.#tally.stop(at, `$extends(${said(extension)})`);
  }

  /** Objects given to a function of the program whose parameter says what they are. */
  #parameters(at: At, node: Call): void {
    if (node.arguments.length === 0) return;
    const written = { ...at, node: node.callee };
    const known = this.#functionsOf(written);
    // A method of something out of sight is told by its name, which another library's may share: only what is plainly an object is read by it.
    const functions = known ?? this.#takers.get(calledName(node.callee, at.scope) ?? "") ?? [];
    for (const { params, module } of functions) {
      for (const [index, argument] of node.arguments.entries()) {
        const type = annotationOf(params[index]);
        const value = { ...at, node: argument };
        if (type === undefined) continue;
        if (known === undefined && this.#fields.of(value).fields.length === 0) continue;
        this.#give(value, { type, module });
      }
    }
  }

  /** The functions a call may be of, by what its text leads to or a type declares; nothing where neither says. */
  #functionsOf(callee: At): Taker[] | undefined {
    const found = this.#values.each(callee);
    if (found.every((each) => "package" in each || "global" in each)) return [];
    const functions = found.flatMap((each): Taker[] => {
      if (!("at" in each)) return [];
      const { node, module } = each.at;
      if (isFunction(node)) return [{ params: node.params, module }];
      if (!("superClass" in node)) return [];
      const made = node.body.body.find(
        (member) => member.type === "MethodDefinition" && member.kind === "constructor",
      );
      return made?.type === "MethodDefinition" ? [{ params: made.value.params, module }] : [];
    });
    if (functions.length > 0) return functions;
    const typing = this.#types.of(callee);
    if (typing === undefined) return undefined;
    const { type, module } = typing;
    return "params" in type ? [{ params: type.params, module }] : [];
  }

  /** Reads a value by the type of what it is given to: as Prisma's, or each member that is one. */
  #give(value: At, typing: Typing, depth = 0): void {
    const { type, module } = typing;
    if (this.#typeOf(type, module) !== undefined) {
      this.#declare(value, type, module);
      return;
    }
    if (depth > 4 || !this.#mentions(this.#shapeOf(typing), module)) return;
    const { fields } = this.#fields.of(value);
    for (const field of fields) {
      const member = this.#types.member(typing, field.key);
      if (member !== undefined) this.#give(field.value, member, depth + 1);
    }
  }

  /** The type a name of ours stands for, or the type itself. */
  #shapeOf({ type, module }: Typing): Node {
    if (type.type !== "TSTypeReference" || type.typeName.type !== "Identifier") return type;
    return this.#types.declared(module, type.typeName.name)?.type ?? type;
  }

  /** A delegate, or a member of the client the text does not name, wherever it is not simply used. */
  #member(at: At, node: MemberNode, around: readonly Node[], clients: Clients): void {
    const key = keyOf(node.property, node.computed);
    const model = key === undefined ? undefined : this.#delegates.get(key);
    if (model === undefined && key !== undefined) return;
    if (clients.is({ ...at, node: node.object })) this.#delegate(at, model, around);
  }

  #delegate(at: At, model: Model | undefined, around: readonly Node[]): void {
    const { parent, child, depth } = standing(at.node, around);
    if (parent?.type === "MemberExpression" && parent.object === child) {
      if (!isPlainCall(parent, around.slice(0, depth))) this.#tally.stop(at, said(parent));
      return;
    }
    if (model !== undefined && isKeptAs(at.scope, parent, child, around.slice(0, depth))) return;
    if (parent?.type === "UnaryExpression" || parent?.type === "ExpressionStatement") return;
    const does = helped(this.#program.helpers, givenTo(at.node, around), at);
    if (does !== undefined && model !== undefined) this.#tally.use(at, model.name, does);
    else this.#tally.stop(at);
  }

  // --- the arguments of an operation ---

  #operation({ at, args, model, does, isMany }: Operation): void {
    if (does === "write") {
      this.#tally.use(at, model.name, "write");
      if (args !== undefined) this.#args(at, model, args, isMany);
      return;
    }
    const parts = args === undefined ? [] : this.#args(at, model, args);
    this.#tally.use(at, model.name, "read", parts);
  }

  /** Whether an object is read by its own declaration: it is given one of Prisma's types where it is written. */
  #isReadElsewhere(found: Found, asked: At): boolean {
    if ("binding" in found) {
      const typing = this.#types.ofName(found.binding, found.module);
      return typing !== undefined && this.#typeOf(typing.type, typing.module) !== undefined;
    }
    if (!("at" in found)) return false;
    const { node, module } = found.at;
    if (isFunction(node)) {
      return this.#typeOf(node.returnType?.typeAnnotation, module) !== undefined;
    }
    if (node.type === "MemberExpression") {
      const typing = this.#types.of(found.at);
      if (typing !== undefined && this.#typeOf(typing.type, typing.module) !== undefined)
        return true;
    }
    return this.#declared.has(node) && node !== bare(asked.node);
  }

  /** The fields of an object that is a part of a query; what may hide one of those that matter is stopped at. */
  #of(from: At, at: At, kind: string, matters: (key: string) => boolean): Field[] {
    const { fields, lost } = this.#fields.of(at);
    for (const { text, keys, value } of lost) {
      const isHarmless =
        (keys !== undefined && ![...keys].some(matters)) ||
        (value !== undefined && this.#isOfColumn(value));
      if (!isHarmless) this.#tally.stop(from, `${kind}: ${text}`);
    }
    return fields;
  }

  /** Reads one operation's arguments, or a nested read's, and answers with the parts of its own query. */
  #args(from: At, model: Model, args: At, isMany = false): Part[] {
    return this.#of(from, args, "args", (key) => HOLDS.has(key)).flatMap(({ key, value }) => {
      const isData = key === "data" || key === "create" || key === "update";
      if (isData && !isMany) this.#data(from, model, value);
      const query = QUERY.find((each) => each === key);
      return query === undefined ? [] : this.#part(from, model, query, value);
    });
  }

  /** One part of a query: a piece the owner's file hands out, or what is written here, which is read. */
  #part(from: At, model: Model, key: QueryKey, value: At): Part[] {
    return sidesOf(value.node).flatMap((node): Part[] => {
      const side = { ...value, node };
      const piece = this.#piece(side);
      if (piece?.typed.model === model && piece.typed.kind === key) return [{ piece: piece.file }];
      if (this.#values.each(side).every(isNothing)) return [];
      if (piece === undefined) this.#query(from, model, key, side);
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
    const typed = file === undefined ? undefined : this.#pieceOf(file, from.name);
    return file === undefined || typed === undefined ? undefined : { file, typed };
  }

  #object(from: At, { model, kind, holdsKey }: PrismaType, at: At): void {
    if (kind === "columns") return;
    if (kind === "args") this.#args(from, model, at);
    else if (kind === "data") this.#data(from, model, at);
    else if (kind === "change") this.#change(from, model, holdsKey === true, at);
    else if (kind === "filter") this.#related(from, model, "where", at);
    else this.#query(from, model, kind, at);
  }

  /** The related models one select, include, where or orderBy reaches. */
  #query(from: At, model: Model, kind: QueryKey, at: At): void {
    const isCount = (key: string): boolean =>
      key === "_count" && (kind === "select" || kind === "include");
    const matters = (key: string): boolean =>
      model.relations.has(key) || TOGETHER.has(key) || isCount(key);
    for (const { key, value } of this.#of(from, at, kind, matters)) {
      const target = this.#models.get(model.relations.get(key)?.model ?? "");
      if (target !== undefined) {
        if (!this.#values.each(value).some(isTaken)) continue;
        const parts = this.#related(from, target, kind, value);
        this.#tally.use(nearest(value, from), target.name, "read", parts);
      } else if (TOGETHER.has(key)) this.#query(from, model, kind, value);
      else if (isCount(key)) this.#counted(from, model, value);
    }
  }

  /** `_count: true` counts every list the model holds, and `_count: { select }` the ones it names. */
  #counted(from: At, model: Model, value: At): void {
    if (this.#values.each(value).every(holdsNoField)) {
      if (!this.#values.each(value).some(isTaken)) return;
      for (const { model: related, isList } of model.relations.values()) {
        if (isList) this.#tally.use(nearest(value, from), related, "read", []);
      }
      return;
    }
    for (const each of this.#of(from, value, "select", (key) => key === "select")) {
      if (each.key === "select") this.#query(from, model, "select", each.value);
    }
  }

  #related(from: At, target: Model, kind: QueryKey, value: At): Part[] {
    if (kind === "select" || kind === "include") return this.#args(from, target, value);
    if (kind === "orderBy") return this.#part(from, target, kind, value);
    const filters = this.#fields.of(value).fields.filter(({ key }) => FILTERS.has(key));
    if (filters.length === 0) return this.#part(from, target, kind, value);
    // What cannot be followed beside a filter is stopped at once, with the fields.
    this.#of(from, value, kind, (key) => FILTERS.has(key));
    return filters.flatMap((each) => this.#part(from, target, kind, each.value));
  }

  /** The related models the data of a write changes. */
  #data(from: At, model: Model, at: At): void {
    for (const { key, value } of this.#of(from, at, "data", (each) => model.relations.has(each))) {
      const relation = model.relations.get(key);
      const target = this.#models.get(relation?.model ?? "");
      if (relation === undefined || target === undefined) continue;
      this.#change(from, target, relation.holdsKey, value);
    }
  }

  /** What the data of a write does to the rows of one relation. */
  #change(from: At, target: Model, holdsKey: boolean, value: At): void {
    for (const { key: does, value: given } of this.#of(from, value, "data", (each) =>
      CHANGES.has(each),
    )) {
      if (!CHANGES.has(does)) continue;
      const isLink = does === "connect" || does === "disconnect";
      if (!isLink || !holdsKey) this.#tally.use(nearest(given, from), target.name, "write");
      if (does === "create" || does === "update") this.#data(from, target, given);
      if (isLink || PICKS.has(does)) this.#query(from, target, "where", given);
      else this.#args(from, target, given, MANY.has(does));
    }
  }

  /** Whether a value can only be a column's, whichever name it is given: a comparison, or a value that is no object. */
  #isOfColumn(value: At): boolean {
    const typing = this.#types.of(value);
    if (typing !== undefined && this.#types.keys(typing)?.size === 0) return true;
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

/** Types that hold a value of another type and are none themselves. */
const OPAQUE: ReadonlySet<string> = new Set([
  "TSFunctionType",
  "TSTypeLiteral",
  "TSInterfaceDeclaration",
  "TSMethodSignature",
  "ClassDeclaration",
  "ClassExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);

/** The place in the text a use is reported at: the value's own where that is in the file the use is of. */
const nearest = (value: At, from: At): At => (value.module === from.module ? value : from);

/** The name a function is called by: its own, or that of what it is given to. */
function nameOfFunction(node: AnyFunction, parent: Node | undefined): string | undefined {
  if (node.id !== null) return node.id.name;
  switch (parent?.type) {
    case "VariableDeclarator":
      return parent.id.type === "Identifier" ? parent.id.name : undefined;
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return keyOf(parent.key, parent.computed);
    default:
      return undefined;
  }
}

/** The type a parameter is annotated with. */
function annotationOf(param: Node | undefined): Node | undefined {
  if (param?.type === "TSParameterProperty") return annotationOf(param.parameter);
  const named = param?.type === "AssignmentPattern" ? param.left : param;
  const type = named !== undefined && "typeAnnotation" in named ? named.typeAnnotation : undefined;
  return type?.type === "TSTypeAnnotation" ? type.typeAnnotation : undefined;
}

/** Whether a member of a delegate is a method called where it stands, or no operation at all. A method worked out as the program runs is neither. */
function isPlainCall(member: MemberNode, around: readonly Node[]): boolean {
  const method = keyOf(member.property, member.computed);
  if (method === undefined) return false;
  const { parent, child } = standing(member, around);
  const isCalled = parent?.type === "CallExpression" && parent.callee === child;
  return isCalled || (!READS.has(method) && !WRITES.has(method));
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
