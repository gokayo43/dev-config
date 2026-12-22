/**
 * Which models a program built on Prisma reads and writes: every operation on
 * a delegate, the related models its arguments reach, and the SQL written as
 * text.
 */
import type { Node, TSType } from "oxc-parser";

import { isNothing, names, type Program } from "./architecture-drizzle.ts";
import type { Helper } from "./architecture-map.ts";
import { type Model, readSchema } from "./architecture-schema.ts";
import {
  bare,
  type Binding,
  isFunction,
  keyOf,
  lineAt,
  said,
  walk,
} from "./architecture-syntax.ts";
import {
  calledName,
  givenTo,
  mayHoldSql,
  type Part,
  SqlText,
  standing,
  type Stopped,
  strongest,
  type TableReading,
  type TableUse,
} from "./architecture-tables.ts";
import { Types } from "./architecture-types.ts";
import type { At, Found, Module, Values } from "./architecture-values.ts";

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
/** Methods no other library names so: on a receiver nothing explains, they still say a table is read or written. */
const TELLING =
  /^(?:find(?:Unique|First)(?:OrThrow)?|findMany|(?:create|update)Many(?:AndReturn)?|deleteMany|upsert)$/;
const QUERY = ["select", "include", "where", "orderBy"] as const;
type QueryKey = (typeof QUERY)[number];
const FILTERS = new Set(["is", "isNot", "some", "none", "every"]);
const TOGETHER = new Set(["AND", "OR", "NOT"]);
const TOUCHES = new RegExp(
  `[."'\`](?:${[...READS, ...WRITES].join("|")})\\b|\\b(?:prisma|tx|db|client)\\b|\\w+Client\\b`,
  "i",
);
/** What Prisma compares or sets a column with. */
const COMPARES = new Set(
  "equals not in notIn lt lte gt gte contains startsWith endsWith search mode increment decrement multiply divide".split(
    " ",
  ),
);
const PLAIN = new Set(["TemplateLiteral", "BinaryExpression", "UnaryExpression", "NewExpression"]);
const CLIENT_NAME = /^(?:prisma|tx|db|client)$/i;
const CLIENT_TYPE = /(?:Prisma|Transaction|Tx|Db)\w*Client\b|PrismaClient/;

/** The keys a query holds more of the query under. */
const HOLDS: ReadonlySet<string> = new Set([...QUERY, "data", "create", "update"]);
/** The keys a relation's data holds a change of the related rows under. */
const CHANGES: ReadonlySet<string> = new Set(
  "create createMany connectOrCreate update updateMany upsert delete deleteMany set connect disconnect".split(
    " ",
  ),
);

/** What an object is for, by its place in a query or its declared type. */
type Kind = QueryKey | "data" | "args";

interface Typed {
  readonly model: Model;
  readonly kind: Kind;
}

type MemberNode = Extract<Node, { type: "MemberExpression" }>;
type ObjectNode = Extract<Node, { type: "ObjectExpression" }>;
type Call = Extract<Node, { type: "CallExpression" }>;

/** A change made to a name after it was given its value: `where.title = …`, `data = …`, `filters.push(…)`. */
interface Change {
  readonly key: string | undefined;
  readonly value: At;
}

type Field = (key: string, value: At) => void;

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
  readonly #delegates: ReadonlyMap<string, Model>;
  readonly #uses: TableUse[] = [];
  readonly #stopped: Stopped[] = [];
  readonly #changes = new Map<Binding, Change[]>();
  readonly #calls: {
    readonly at: At;
    readonly call: Call;
    readonly model: Model;
    readonly method: string;
  }[] = [];
  readonly #typed: { readonly at: At; readonly typed: Typed }[] = [];
  /** Each object whose own declaration says what it is, and which is read there and nowhere else. */
  readonly #declared = new Set<Node>();

  constructor(program: PrismaProgram) {
    this.#program = program;
    this.#values = program.values;
    this.#types = new Types(program.values, program.graph);
    this.#models = readSchema(program.schema);
    this.#delegates = new Map(
      [...this.#models].map(([name, model]) => [
        name.charAt(0).toLowerCase() + name.slice(1),
        model,
      ]),
    );
  }

  read(): TableReading {
    const { files, text, sql } = this.#program;
    const texts = new SqlText(this.#values, {
      tablesOf: () => [],
      named: new Map(
        [...this.#models.values()].map(({ name, table }) => [table.toLowerCase(), name]),
      ),
      functions: new Set(sql),
    });
    for (const file of files) {
      if (!TOUCHES.test(text(file)) && !mayHoldSql(text(file), sql)) continue;
      const module = this.#values.module(file);
      if (module === undefined) continue;
      walk(this.#values.parser, module.program, module.top, (node, scope, around) => {
        const at = { module, scope, node };
        this.#visit(at, around);
        texts.visit(at, around.at(-1));
      });
    }
    for (const { at, typed } of this.#typed) this.#object(at, typed, at);
    for (const each of this.#calls) this.#operation(each.at, each.call, each.model, each.method);
    const written = texts.finish();
    return {
      tables: new Set(this.#models.keys()),
      uses: [...this.#uses, ...written.uses],
      unread: [...this.#stopped, ...written.unread],
      handsOut: (file) =>
        new Set(
          this.#program.graph
            .exported(file)
            .map((name) => this.#pieceOf(file, name))
            .filter((piece) => piece !== undefined)
            .map(({ model }) => model.name),
        ),
    };
  }

  #visit(at: At, around: readonly Node[]): void {
    const { node } = at;
    switch (node.type) {
      case "CallExpression":
        this.#call(at, node);
        return;
      case "MemberExpression":
        this.#member(at, node, around);
        return;
      case "Identifier":
        this.#name(at, node.name, around);
        return;
      case "VariableDeclarator":
        if (node.init !== null && "typeAnnotation" in node.id) {
          this.#declare({ ...at, node: node.init }, node.id.typeAnnotation?.typeAnnotation);
        }
        return;
      case "TSSatisfiesExpression":
      case "TSAsExpression":
        this.#declare({ ...at, node: node.expression }, node.typeAnnotation);
        return;
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "FunctionDeclaration":
        if (node.returnType !== null && node.returnType !== undefined) {
          for (const answer of this.#values.returned(at)) {
            this.#declare(answer, node.returnType.typeAnnotation);
          }
        }
        return;
      case "AssignmentExpression":
        this.#assign(at, node.left, node.right);
        return;
      default:
    }
  }

  // --- what a type says an object is ---

  /** The Prisma type a type names, through arrays, unions and the likes of `Partial`. */
  #typeOf(type: Node | null | undefined, module: Module, depth = 0): Typed | undefined {
    if (type === null || type === undefined || depth > 16) return undefined;
    if (
      type.type === "TSTypeReference" &&
      type.typeName.type === "TSQualifiedName" &&
      type.typeName.left.type === "Identifier" &&
      type.typeName.left.name === "Prisma"
    ) {
      return this.#typeNamed(type.typeName.right.name);
    }
    if (type.type === "TSFunctionType" || type.type === "TSTypeLiteral") return undefined;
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

  #typeNamed(name: string): Typed | undefined {
    for (let end = name.length - 1; end > 0; end -= 1) {
      const model = this.#models.get(name.slice(0, end));
      const kind = model === undefined ? undefined : kindOf(name.slice(end));
      if (model !== undefined && kind !== undefined) return { model, kind };
    }
    return undefined;
  }

  #declare(at: At, type: TSType | null | undefined): void {
    const typed = this.#typeOf(type, at.module);
    if (typed === undefined) return;
    this.#declared.add(bare(at.node));
    this.#typed.push({ at, typed });
  }

  /** A piece another file may be handed: a constant or a function whose type names a part of a query. */
  #pieceOf(file: string, name: string): Typed | undefined {
    const declared = this.#program.graph.declaring(file, name);
    const module = declared === undefined ? undefined : this.#values.module(declared.file);
    const binding = declared === undefined ? undefined : module?.top.names.get(declared.name);
    if (module === undefined || binding === undefined) return undefined;
    const value = binding.value ?? binding.node;
    const typed =
      this.#typeOf(binding.type, module) ??
      (value === undefined
        ? undefined
        : this.#pieceIn({ module, scope: binding.scope, node: value }));
    return typed === undefined || typed.kind === "data" || typed.kind === "args"
      ? undefined
      : typed;
  }

  #pieceIn(at: At): Typed | undefined {
    const { node } = at;
    if (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") {
      return (
        this.#typeOf(node.typeAnnotation, at.module) ??
        this.#pieceIn({ ...at, node: node.expression })
      );
    }
    if (!isFunction(node)) return undefined;
    const answers = this.#values.returned(at).map((answer) => this.#pieceIn(answer));
    const [first] = answers;
    return (
      this.#typeOf(node.returnType?.typeAnnotation, at.module) ??
      (answers.every((each) => each?.model === first?.model && each?.kind === first?.kind)
        ? first
        : undefined)
    );
  }

  // --- which model a call is on ---

  /** The models an expression is the delegate of, one for each side of a condition. */
  #modelsOf(at: At): Model[] {
    return this.#values.each(at).flatMap((found) => {
      const key =
        "at" in found && found.at.node.type === "MemberExpression"
          ? keyOf(found.at.node.property, found.at.node.computed)
          : "binding" in found
            ? found.binding.path?.at(-1)
            : undefined;
      const model = key === undefined ? undefined : this.#delegates.get(key);
      return model === undefined ? [] : [model];
    });
  }

  /** Whether an expression is Prisma's client by its name or its type, for what a delegate's own name does not say. */
  #isClient(at: At): boolean {
    const node = bare(at.node);
    if (node.type === "MemberExpression") {
      return CLIENT_NAME.test(keyOf(node.property, node.computed) ?? "");
    }
    if (node.type !== "Identifier") return false;
    const type = at.scope.find(node.name)?.type;
    return (
      CLIENT_NAME.test(node.name) ||
      (type !== undefined && CLIENT_TYPE.test(at.module.text.slice(type.start, type.end)))
    );
  }

  #call(at: At, node: Call): void {
    const callee = bare(node.callee);
    if (callee.type !== "MemberExpression") {
      this.#parameters(at, node);
      return;
    }
    const method = keyOf(callee.property, callee.computed);
    if (method === "push") this.#pushed(at, callee.object, node);
    if (method === undefined || (!READS.has(method) && !WRITES.has(method))) {
      this.#parameters(at, node);
      return;
    }
    const receiver = { ...at, node: callee.object };
    const models = this.#modelsOf(receiver);
    for (const model of models) this.#calls.push({ at, call: node, model, method });
    if (models.length > 0) return;
    const object = bare(callee.object);
    const chosen =
      object.type === "MemberExpression" &&
      keyOf(object.property, object.computed) === undefined &&
      this.#isClient({ ...at, node: object.object });
    if (chosen || TELLING.test(method)) this.#stop(at, said(callee));
  }

  /** Objects given to a function of the program whose parameter says what they are. */
  #parameters(at: At, node: Call): void {
    if (!node.arguments.some((each) => bare(each).type === "ObjectExpression")) return;
    const found = this.#values.follow({ ...at, node: node.callee });
    if (!("at" in found) || !isFunction(found.at.node)) return;
    const { params } = found.at.node;
    for (const [index, argument] of node.arguments.entries()) {
      const param = params[index];
      const named = param?.type === "AssignmentPattern" ? param.left : param;
      if (named === undefined || !("typeAnnotation" in named)) continue;
      const type = named.typeAnnotation;
      if (type?.type === "TSTypeAnnotation") {
        this.#declare({ ...at, node: argument }, type.typeAnnotation);
      }
    }
  }

  #helper(at: At, around: readonly Node[]): Helper["does"] | undefined {
    const given = givenTo(at.node, around);
    if (given === undefined) return undefined;
    const name = calledName(given.call.callee, at);
    return strongest(
      this.#program.helpers.filter(
        ({ name: helper, table }) =>
          helper === name &&
          ("key" in table
            ? given.keys.length === 1 && given.keys[0] === table.key
            : "argument" in table && given.keys.length === 0 && given.argument === table.argument),
      ),
    );
  }

  /** A delegate, or a member of the client the text does not name, wherever it is not simply used. */
  #member(at: At, node: MemberNode, around: readonly Node[]): void {
    const key = keyOf(node.property, node.computed);
    const model = key === undefined ? undefined : this.#delegates.get(key);
    if (model === undefined && key !== undefined) return;
    if (!this.#isClient({ ...at, node: node.object })) return;
    this.#delegate(at, model, around);
  }

  #name(at: At, name: string, around: readonly Node[]): void {
    if (names(at.node, around)) return;
    const binding = at.scope.find(name);
    if (binding?.kind !== "const" || binding.value === undefined) return;
    const value = bare(binding.value);
    const delegate = value.type === "MemberExpression" ? value.object : value;
    if (binding.path?.length === 0 && value.type !== "MemberExpression") return;
    if (!this.#isClient({ module: at.module, scope: binding.scope, node: delegate })) return;
    const [model] = this.#modelsOf(at);
    if (model !== undefined) this.#delegate(at, model, around);
  }

  #delegate(at: At, model: Model | undefined, around: readonly Node[]): void {
    const { parent, child, depth } = standing(at.node, around);
    if (parent?.type === "MemberExpression" && parent.object === child) {
      if (!isPlainCall(parent, around.slice(0, depth))) this.#stop(at, said(parent));
      return;
    }
    if (parent?.type === "VariableDeclarator" && parent.init === child && model !== undefined)
      return;
    if (parent?.type === "UnaryExpression" || parent?.type === "ExpressionStatement") return;
    const does = this.#helper(at, around);
    if (does !== undefined && model !== undefined) this.#use(at, model, does);
    else this.#stop(at, said(at.node));
  }

  // --- names changed after they were given a value ---

  #assign(at: At, left: Node, right: Node): void {
    const target = bare(left);
    const value = { ...at, node: right };
    if (target.type === "Identifier") this.#changed(at, target.name, undefined, value);
    else if (target.type === "MemberExpression") {
      const owner = bare(target.object);
      const key = keyOf(target.property, target.computed);
      if (owner.type === "Identifier" && key !== undefined)
        this.#changed(at, owner.name, key, value);
    }
  }

  #pushed(at: At, list: Node, call: Call): void {
    const owner = bare(list);
    if (owner.type !== "Identifier") return;
    for (const each of call.arguments)
      this.#changed(at, owner.name, undefined, { ...at, node: each });
  }

  #changed(at: At, name: string, key: string | undefined, value: At): void {
    const binding = at.scope.find(name);
    if (binding === undefined || (binding.kind !== "const" && binding.kind !== "variable")) return;
    const known = this.#changes.get(binding);
    if (known === undefined) this.#changes.set(binding, [{ key, value }]);
    else known.push({ key, value });
  }

  // --- the arguments of an operation ---

  #use({ module, node }: At, model: Model, does: TableUse["does"], parts?: readonly Part[]): void {
    const line = lineAt(module.text, node.start);
    this.#uses.push({
      from: module.file,
      line,
      at: node.start,
      table: model.name,
      does,
      ...(parts === undefined ? {} : { parts }),
    });
  }

  #stop({ module, node }: At, text: string): void {
    this.#stopped.push({ from: module.file, line: lineAt(module.text, node.start), text });
  }

  #operation(at: At, call: Call, model: Model, method: string): void {
    const [args] = call.arguments;
    const given = args === undefined ? undefined : { ...at, node: args };
    if (WRITES.has(method)) {
      this.#use(at, model, "write");
      if (given !== undefined) this.#args(at, model, given);
      return;
    }
    this.#use(at, model, "read", given === undefined ? [] : this.#args(at, model, given));
  }

  /** Reads one operation's arguments, or a nested read's, and answers with the parts of its own query. */
  #args(from: At, model: Model, args: At): Part[] {
    const parts: Part[] = [];
    this.#fields(
      from,
      args,
      "args",
      (key) => HOLDS.has(key),
      (key, value) => {
        if (key === "data" || key === "create" || key === "update") this.#data(from, model, value);
        const query = QUERY.find((each) => each === key);
        if (query !== undefined) parts.push(...this.#part(from, model, query, value));
      },
    );
    return parts;
  }

  /** One part of a query: a piece the owner's file hands out, or what is written here, which is read. */
  #part(from: At, model: Model, key: QueryKey, value: At): Part[] {
    const sides = sidesOf(value.node);
    return sides.flatMap((node): Part[] => {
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
  }: At): { readonly file: string; readonly typed: Typed } | undefined {
    const node = bare(written);
    const name = node.type === "CallExpression" ? bare(node.callee) : node;
    if (name.type !== "Identifier") return undefined;
    const from = at.scope.find(name.name)?.from;
    const file =
      from === undefined ? undefined : this.#values.fileOf(at.module.file, from.specifier);
    if (from === undefined || file === undefined) return undefined;
    const typed = this.#pieceOf(file, from.name);
    return typed === undefined ? undefined : { file, typed };
  }

  #object(from: At, { model, kind }: Typed, at: At): void {
    if (kind === "args") this.#args(from, model, at);
    else if (kind === "data") this.#data(from, model, at);
    else this.#query(from, model, kind, at);
  }

  /** The related models one select, include, where or orderBy reaches. */
  #query(from: At, model: Model, kind: QueryKey, at: At): void {
    const matters = (key: string): boolean =>
      model.relations.has(key) || TOGETHER.has(key) || key === "_count";
    this.#fields(from, at, kind, matters, (key, value) => {
      const relation = model.relations.get(key);
      const target = relation === undefined ? undefined : this.#models.get(relation.model);
      if (target !== undefined) {
        if (!this.#values.each(value).some(isTaken)) return;
        this.#use(
          value.module === from.module ? value : from,
          target,
          "read",
          this.#related(from, target, kind, value),
        );
      } else if (TOGETHER.has(key)) this.#query(from, model, kind, value);
      else if (key === "_count") {
        this.#fields(
          from,
          value,
          kind,
          (inner) => inner === "select",
          (inner, counted) => {
            if (inner === "select") this.#query(from, model, "select", counted);
          },
        );
      }
    });
  }

  #related(from: At, target: Model, kind: QueryKey, value: At): Part[] {
    if (kind === "select" || kind === "include") return this.#args(from, target, value);
    if (kind === "orderBy") return this.#part(from, target, kind, value);
    const parts: Part[] = [];
    const filters: string[] = [];
    const node = bare(value.node);
    if (node.type === "ObjectExpression") {
      this.#fields(
        from,
        value,
        kind,
        (key) => FILTERS.has(key),
        (key, inner) => {
          if (!FILTERS.has(key)) return;
          filters.push(key);
          parts.push(...this.#part(from, target, kind, inner));
        },
      );
    }
    return filters.length > 0 ? parts : this.#part(from, target, kind, value);
  }

  /** The related models the data of a write changes. */
  #data(from: At, model: Model, at: At): void {
    this.#fields(
      from,
      at,
      "data",
      (key) => model.relations.has(key),
      (key, value) => {
        const relation = model.relations.get(key);
        const target = relation === undefined ? undefined : this.#models.get(relation.model);
        if (relation === undefined || target === undefined) return;
        this.#fields(
          from,
          value,
          "data",
          (does) => CHANGES.has(does),
          (does, inner) => {
            if ((does === "connect" || does === "disconnect") && relation.holdsKey) return;
            this.#use(inner.module === from.module ? inner : from, target, "write");
            if (does === "create" || does === "update") this.#data(from, target, inner);
            if (does !== "connect" && does !== "disconnect" && does !== "set")
              this.#args(from, target, inner);
          },
        );
      },
    );
  }

  /** Every field an expression gives an object, spreads and later changes with it; what it cannot follow is stopped at. */
  #fields(
    from: At,
    at: At,
    kind: Kind,
    matters: (key: string) => boolean,
    field: Field,
    whole = at,
    depth = 0,
  ): void {
    const next = (each: At): void => {
      this.#fields(from, each, kind, matters, field, whole, depth + 1);
    };
    const lost = (text = said(whole.node)): void => {
      this.#stop(from, `${kind}: ${text}`);
    };
    if (depth > 12) {
      lost();
      return;
    }
    const node = bare(at.node);
    const binding = node.type === "Identifier" ? at.scope.find(node.name) : undefined;
    for (const { key, value } of (binding === undefined ? undefined : this.#changes.get(binding)) ??
      []) {
      if (key === undefined) next(value);
      else field(key, value);
    }
    const known = this.#types.of(at);
    const keys = known === undefined ? undefined : this.#types.keys(known);
    for (const found of this.#values.each(at)) {
      this.#fieldsOf(at, found, field, next, (text) => {
        if (keys === undefined || [...keys].some(matters)) lost(text);
      });
    }
  }

  #fieldsOf(
    at: At,
    found: Found,
    field: Field,
    next: (each: At) => void,
    lost: (text?: string) => void,
  ): void {
    if (holdsNoField(found) || "package" in found) return;
    if ("binding" in found) {
      this.#bindingOf(found, next, lost);
      return;
    }
    if (!("at" in found)) {
      lost();
      return;
    }
    const { node } = found.at;
    if (this.#declared.has(node) && node !== bare(at.node)) return;
    if (node.type === "ObjectExpression") {
      this.#properties(found.at, node.properties, field, next, lost);
    } else if (node.type === "ArrayExpression") {
      for (const each of node.elements) {
        if (each === null) continue;
        next({ ...found.at, node: each.type === "SpreadElement" ? each.argument : each });
      }
    } else if (node.type === "CallExpression") {
      const answers = this.#answers(found.at, node);
      if (answers === undefined) lost();
      else for (const each of answers) next(each);
    } else lost();
  }

  /** A name whose value the text does not say: read by its type, or by what a `let` was first given. */
  #bindingOf(
    { binding, module }: Extract<Found, { binding: Binding }>,
    next: (each: At) => void,
    lost: () => void,
  ): void {
    if (this.#typeOf(binding.type, module) !== undefined) return;
    const isWhole = binding.kind === "variable" && binding.path?.length === 0;
    if (isWhole && binding.value !== undefined) {
      next({ module, scope: binding.scope, node: binding.value });
    } else if (!isWhole || !this.#changes.has(binding)) lost();
  }

  #properties(
    at: At,
    properties: ObjectNode["properties"],
    field: Field,
    next: (each: At) => void,
    lost: (text?: string) => void,
  ): void {
    for (const each of properties) {
      if (each.type === "SpreadElement") {
        next({ ...at, node: each.argument });
        continue;
      }
      const key = keyOf(each.key, each.computed);
      const value = { ...at, node: each.value };
      if (key !== undefined) field(key, value);
      else if (!this.#isOfColumn(value)) lost(`[${said(each.key)}]: ${said(each.value)}`);
    }
  }

  /** Whether a value can only be a column's, whichever name it is given: a comparison, or a value that is no object. */
  #isOfColumn(value: At): boolean {
    const type = this.#types.of(value);
    if (type !== undefined && this.#types.keys(type)?.size === 0) return true;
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

  /** What a call answers with, as far as the program's own text says; none where it does not. */
  #answers(at: At, node: Call): At[] | undefined {
    const callee = bare(node.callee);
    const method =
      callee.type === "MemberExpression" ? keyOf(callee.property, callee.computed) : undefined;
    const [first] = node.arguments;
    const made = method === "map" || method === "flatMap" ? first : node.callee;
    if (made === undefined) return undefined;
    const fn = this.#values.follow({ ...at, node: made });
    if (!("at" in fn) || !isFunction(fn.at.node)) return undefined;
    if (this.#typeOf(fn.at.node.returnType?.typeAnnotation, fn.at.module) !== undefined) return [];
    return this.#values.returned(fn.at);
  }
}

/** Whether a member of a delegate is a method called where it stands, or no operation at all. A method worked out as the program runs is neither. */
function isPlainCall(member: MemberNode, around: readonly Node[]): boolean {
  const method = keyOf(member.property, member.computed);
  if (method === undefined) return false;
  const { parent, child } = standing(member, around);
  const isCalled = parent?.type === "CallExpression" && parent.callee === child;
  return isCalled || (!READS.has(method) && !WRITES.has(method));
}

function kindOf(suffix: string): Kind | undefined {
  if (suffix === "Select") return "select";
  if (suffix === "Include") return "include";
  if (suffix.startsWith("OrderBy")) return "orderBy";
  if (suffix.endsWith("Args")) return "args";
  if (/Where\w*Input$|RelationFilter$/.test(suffix)) return "where";
  return /^(?:Unchecked)?(?:Create|Update|Upsert)\w*Input$/.test(suffix) ? "data" : undefined;
}

/** Whether a value is no object: a text, a number, a comparison, a date. */
function holdsNoField(found: Found): boolean {
  return isNothing(found) || ("at" in found && PLAIN.has(found.at.node.type));
}

/** Whether a relation's value takes the relation: `false` and `undefined` leave it. */
function isTaken(found: Found): boolean {
  return (
    !isNothing(found) ||
    ("at" in found && found.at.node.type === "Literal" && found.at.node.value === true)
  );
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
