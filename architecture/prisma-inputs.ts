/**
 * What the types of a program say of Prisma's inputs: which objects are typed
 * as one, which functions take one, and what each call of those is given.
 */
import type { Node } from "oxc-parser";

import type { At, Module, ModuleFacts } from "./facts.ts";
import { Fields } from "./fields.ts";
import type { Edge } from "./imports.ts";
import { type Model, namedType, type PrismaType } from "./schema.ts";
import {
  type AnyFunction,
  bare,
  calledName,
  type Call,
  isClass,
  isFunction,
  keyOf,
  said,
  type Scope,
  scopeWithin,
} from "./syntax.ts";
import { names, standing, type Tally, visitEach } from "./tables.ts";
import { annotationAt, type Signature, type Types, type Typing } from "./types.ts";
import { type Found, heldBy, type Named, placeOf, type Spot, type Values } from "./values.ts";
import { markOf, Question } from "./walk.ts";
import { grouped } from "./walks.ts";

/** A function with a parameter typed as one of Prisma's inputs, or as an object that holds one. */
interface Taker {
  readonly at: At;
  readonly name: string | undefined;
  readonly signature: Signature;
}

/** Whether a member, or a part of a pattern, is taken by a key that is worked out as the program runs. */
export const isChosen = (each: Node): boolean =>
  (each.type === "Property" && keyOf(each.key, each.computed) === undefined) ||
  (each.type === "MemberExpression" && keyOf(each.property, each.computed) === undefined);

/** An object typed as one of Prisma's inputs. */
interface Typed {
  readonly at: At;
  readonly typed: PrismaType;
}

/** What is known of a program before its files are read. */
interface Known {
  readonly facts: ReadonlyMap<string, ModuleFacts>;
  readonly models: ReadonlyMap<string, Model>;
  readonly tally: Tally;
}

export class Inputs {
  /** The fields of an object, those of one that is read by its own declaration left out. */
  readonly fields: Fields;
  readonly #values: Values;
  readonly #types: Types;
  readonly #models: ReadonlyMap<string, Model>;
  readonly #tally: Tally;
  readonly #facts: Known["facts"];
  /** The files that name one of Prisma's inputs; none until that is known. */
  readonly #files: ReadonlySet<string> | undefined;
  readonly #typeOf: ReadonlyMap<string, readonly string[]>;
  /** Those that write or import a function which takes one: no other can hand it on. */
  readonly #handing: ReadonlySet<string>;
  readonly #known = new Map<Node, readonly PrismaType[]>();
  readonly #typed: Typed[] = [];
  /** Each object whose own declaration says what it is, and which is read there and nowhere else. */
  readonly #declared = new Set<Node>();
  readonly #takers = new Map<Node, Taker>();
  /** The same functions by each name one may be called by. */
  readonly #called = new Map<string, Set<Taker>>();
  readonly #calls: { readonly at: At; readonly call: Call }[] = [];
  /** Whether a type names one of Prisma's inputs anywhere in it, or the type of a value, which may. */
  readonly #mentions: Question<Pick<Typing, "type" | "module">, "input" | "value">;
  /** The inputs a value of a type is, or holds under its keys. */
  readonly #holdsInput: Question<Typing, PrismaType>;
  /** Whether a value may lead to such a function in any way: by an object, an instance of a class or an answer. */
  readonly #handsOn: Question<Spot>;
  /** The functions a value is that take an input, or those an object holds. */
  readonly #isTaker: Question<{ readonly spot: Spot; readonly isWithin: boolean }, Taker>;

  constructor(values: Values, types: Types, { facts, models, tally }: Known) {
    this.#values = values;
    this.#types = types;
    this.#models = models;
    this.#tally = tally;
    this.#facts = facts;
    this.fields = new Fields(values, types, (found, asked) => this.#isReadElsewhere(found, asked));
    const { steps } = values;
    this.#mentions = new Question<Pick<Typing, "type" | "module">, "input" | "value">(steps, {
      place: ({ type }) => type,
      work: ({ type, module }, { tell, pass, hear }) => {
        if (isClass(type) || isFunction(type)) return;
        if (type.type === "TSTypeQuery") {
          tell("value");
          return;
        }
        if (type.type === "TSTypeReference" || type.type === "TSInterfaceHeritage") {
          const name = type.type === "TSTypeReference" ? type.typeName : type.expression;
          if (this.#named(name, module) !== undefined) tell("input");
          const alias = this.#types.declared(module, name);
          // What a name stands for is asked once, for all that use it.
          if (alias !== undefined) hear(alias, tell);
        }
        for (const each of this.#values.parser.childrenOf(type)) {
          if (!SAYS_ITSELF.has(each.type)) pass({ type: each, module });
        }
      },
    });
    this.#holdsInput = new Question<Typing, PrismaType>(steps, {
      place: ({ type }) => type,
      work: (on, { tell, pass }) => {
        if (!this.#mayBeInput(on)) return;
        const inputs = this.#inputsOf(on);
        for (const each of inputs) if (mayHide(each)) tell(each);
        if (inputs.length > 0) return;
        for (const typing of this.#types.of(on)) {
          for (const type of typing.isAlias === true ? [] : propertiesOf(typing.type)) {
            pass({ type, module: typing.module, scope: typing.scope });
          }
        }
      },
    });
    this.#isTaker = new Question<{ readonly spot: Spot; readonly isWithin: boolean }, Taker>(
      steps,
      {
        place: ({ spot, isWithin }) => (isWithin ? `in ${markOf(placeOf(spot))}` : placeOf(spot)),
        work: ({ spot, isWithin }, { tell, pass }) => {
          for (const found of this.#values.each(spot)) {
            if ("whole" in found && isWithin) {
              for (const each of this.#values.exports(found.whole)) {
                pass({ spot: each.spot, isWithin });
              }
            }
            if (!("at" in found)) continue;
            const { node } = found.at;
            const taker = this.#takers.get(node);
            if (taker !== undefined) tell(taker);
            else if (node.type === "MemberExpression") {
              // One of an object's functions, whose key is worked out as the program runs, may be any of them.
              if (isChosen(node))
                pass({ spot: { ...found.at, node: node.object }, isWithin: true });
            } else if (isWithin) {
              for (const { at } of heldBy(found.at)) pass({ spot: at, isWithin });
            }
          }
        },
      },
    );
    this.#handsOn = new Question<Spot>(steps, {
      place: placeOf,
      work: (spot, { tell, pass }) => {
        for (const { at } of this.#values.changes(spot)) pass(at);
        for (const found of this.#values.each(spot)) {
          if ("whole" in found) for (const each of values.exports(found.whole)) pass(each.spot);
          if (!("at" in found)) continue;
          if (this.#takers.has(found.at.node)) tell(true);
          for (const each of this.#handedWith(found.at)) pass(each);
        }
      },
    });
    this.#typeOf = this.#takingTypes(facts.keys());
    this.#files = this.#typedFiles(facts);
    for (const file of this.#files) this.#noteTakers(values.module(file));
    this.#handing = this.#handed();
  }

  /** Whether a file is to be read for what it does with one of Prisma's inputs. */
  mayUse(file: string): boolean {
    if (this.#files?.has(file) === true || this.#handing.has(file)) return true;
    const words = this.#facts.get(file)?.words ?? new Set();
    return [...this.#called.keys()].some((name) => words.has(name));
  }

  /** Notes what one place in a file says of an object, and where it hands on a function that takes one. */
  visit(at: At, around: readonly Node[]): void {
    const { node } = at;
    switch (node.type) {
      case "Identifier":
      case "MemberExpression":
        this.#usesTaker(at, around);
        return;
      case "JSXIdentifier":
        if (around.at(-1)?.type === "JSXOpeningElement") this.#usesTaker(at, around);
        return;
      case "VariableDeclarator":
        if (node.init !== null && "typeAnnotation" in node.id) {
          this.#declareAs({ ...at, node: node.init }, node.id.typeAnnotation?.typeAnnotation);
        }
        return;
      case "PropertyDefinition":
        if (node.value !== null) {
          this.#declareAs({ ...at, node: node.value }, node.typeAnnotation?.typeAnnotation);
        }
        return;
      case "TSSatisfiesExpression":
      case "TSAsExpression":
        this.#declareAs({ ...at, node: node.expression }, node.typeAnnotation);
        return;
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "FunctionDeclaration":
        this.#answered(at, node);
        this.#usesTaker(at, around);
        return;
      default:
    }
  }

  /** Notes a call that is no operation of Prisma's own. */
  call(at: At, call: Call): void {
    this.#calls.push({ at, call });
  }

  /** Every object that is one of Prisma's inputs, by its own type or by what it is given to; asked once each file was visited. */
  objects(): readonly Typed[] {
    const byFile = grouped(
      this.#calls,
      ({ at }) => at.module.file,
      (each) => each,
    );
    for (const [file, calls] of byFile) {
      if (this.mayUse(file)) for (const { at, call } of calls) this.#parameters(at, call);
    }
    return this.#typed;
  }

  /** The files that import a file by each file that is imported. */
  #importers(): Map<string, Edge[]> {
    return grouped(
      this.#values.graph.edges,
      ({ to }) => to,
      (edge) => edge,
    );
  }

  /** The files that name Prisma's types, themselves or by a type another file makes of them or of a value of its own. */
  #typedFiles(facts: Known["facts"]): ReadonlySet<string> {
    const importers = this.#importers();
    const { graph } = this.#values;
    const typed = new Set<string>();
    for (const [file, { written }] of facts) {
      const isTyped = written.some(({ names: taken }) =>
        taken.some(({ name }) => name === "Prisma"),
      );
      if (isTyped) typed.add(file);
    }
    for (const file of typed) {
      for (const from of this.#typeOf.get(file) ?? []) typed.add(from);
      const takes = importers.get(file) ?? [];
      const exported = takes.length === 0 ? [] : graph.exported(file);
      const handed = new Set(
        exported.filter((name) => {
          const type = this.#types.exported(graph.declaring(file, name));
          return type !== undefined && this.#leadsToInput(type);
        }),
      );
      for (const { from, names: taken } of handed.size === 0 ? [] : takes) {
        if (taken.some(({ name }) => name === "*" || handed.has(name))) typed.add(from);
      }
    }
    return typed;
  }

  /** The files that write `typeof` before a name they import, by the file that declares it. */
  #takingTypes(files: Iterable<string>): Map<string, string[]> {
    const taking = new Map<string, string[]>();
    for (const file of files) {
      const module = this.#values.module(file);
      for (const [, name = ""] of module?.text.matchAll(TYPE_OF) ?? []) {
        const from = module?.top.names.get(name)?.from;
        const at = from && this.#values.graph.taken(file, from.specifier, from.name);
        if (at !== undefined && "file" in at) {
          taking.set(at.file, [...(taking.get(at.file) ?? []), file]);
        }
      }
    }
    return taking;
  }

  #leadsToInput(on: Typing): boolean {
    const named = this.#mentions.ask(on);
    if (named.length === 0 || named.includes("input")) return named.length > 0;
    return this.#inputsOf(on).length > 0 || this.#holdsInput.ask(on).length > 0;
  }

  #noteTakers(module: Module | undefined): void {
    if (module === undefined) return;
    visitEach(this.#values, [module], (at, around) => {
      const { node } = at;
      if (!isFunction(node)) return;
      const signature = { params: node.params, module, scope: at.scope };
      if (!node.params.some((_, index) => this.#takes(signature, index).length > 0)) return;
      const taker = { at, name: nameOfFunction(node, around.at(-1)), signature };
      this.#takers.set(node, taker);
      if (taker.name !== undefined) this.#call(taker.name, taker);
    });
  }

  #call(name: string, taker: Taker): void {
    this.#called.set(name, (this.#called.get(name) ?? new Set()).add(taker));
  }

  /** The inputs one parameter is or holds. */
  #takes({ params, module, scope }: Signature, index: number): readonly PrismaType[] {
    const type = annotationAt(params, index);
    const typing = type === undefined ? undefined : { type, module, scope };
    return typing === undefined || !this.#mayBeInput(typing) ? [] : this.#holdsInput.ask(typing);
  }

  /** The files that write such a function, and those that import it or what holds it by whatever name it is handed out. */
  #handed(): Set<string> {
    const importers = this.#importers();
    const handed = new Set([...this.#takers.values()].map(({ at }) => at.module.file));
    for (const file of handed) {
      const hands = this.#values
        .exports(file)
        .some(({ spot }) => this.#handsOn.ask(spot).length > 0);
      for (const { from } of hands ? (importers.get(file) ?? []) : []) {
        handed.add(from);
      }
    }
    return handed;
  }

  /** What whoever is handed a value may reach by it. */
  #handedWith(at: At): readonly At[] {
    const { node } = at;
    if (isFunction(node)) return this.#values.returned(at);
    if (isClass(node)) {
      const inner = { ...at, scope: scopeWithin(node, at.scope) };
      const members = node.body.body.flatMap((each) =>
        "value" in each && each.value !== null ? [{ ...inner, node: each.value }] : [],
      );
      return node.superClass === null ? members : [...members, { ...at, node: node.superClass }];
    }
    if (node.type === "MemberExpression") return [{ ...at, node: node.object }];
    if (node.type === "CallExpression" || node.type === "NewExpression") {
      return [{ ...at, node: node.callee }];
    }
    return heldBy(at).map((each) => each.at);
  }

  /** The functions with such a parameter that a value is. */
  #takersAt(spot: Spot): readonly Taker[] {
    const mayBe = !("module" in spot) || this.#handing.has(spot.module.file);
    return mayBe ? this.#isTaker.ask({ spot, isWithin: false }) : [];
  }

  // --- what a type says an object is ---

  #mayBeInput(on: Pick<Typing, "type" | "module">): boolean {
    if (SAYS_ITSELF.has(on.type.type) || this.#files?.has(on.module.file) === false) return false;
    return this.#mentions.ask(on).length > 0;
  }

  /** The inputs of Prisma's a value is typed as, itself or in a list, or by a wrapper out of sight. */
  #inputsOf(on: Typing | At | Named): readonly PrismaType[] {
    const known = "type" in on ? this.#known.get(on.type) : undefined;
    if (known !== undefined) return known;
    if ("type" in on && !this.#mayBeInput(on)) return [];
    const inputs = new Map<string, PrismaType>();
    for (const each of this.#types.of(on)) {
      const typed = this.#exactly(each);
      if (typed === undefined) continue;
      inputs.set(`${typed.model.name} ${typed.kind} ${typed.holdsKey}`, typed);
    }
    const found = [...inputs.values()];
    if ("type" in on) this.#known.set(on.type, found);
    return found;
  }

  /** The Prisma type a type is and nothing beside it. */
  #exactly({ type, module, of }: Typing): PrismaType | undefined {
    if (type.type === "TSTypeReference") return this.#named(type.typeName, module);
    // `Prisma.BookUpdateInput["loans"]`, what is done to the rows of one relation.
    if (type.type !== "TSIndexedAccessType" || of === undefined) return undefined;
    const owner = this.#exactly(of);
    const key = type.indexType.type === "TSLiteralType" ? keyOf(type.indexType.literal, true) : "";
    const relation = owner?.model.relations.get(key ?? "");
    const model = this.#models.get(relation?.model ?? "");
    const kind = owner === undefined ? undefined : BY_RELATION[owner.kind];
    if (relation === undefined || model === undefined || kind === undefined) return undefined;
    return { model, kind, isPiece: false, holdsKey: relation.holdsKey };
  }

  #named(name: Node, module: Module): PrismaType | undefined {
    if (name.type !== "TSQualifiedName" || name.left.type !== "Identifier") return undefined;
    const { left, right } = name;
    const isPrisma =
      left.name === "Prisma" || module.top.names.get(left.name)?.from?.name === "Prisma";
    return isPrisma ? namedType(this.#models, right.name) : undefined;
  }

  #declareAs(at: At, type: Node | null | undefined): void {
    if (type === null || type === undefined) return;
    this.#declare(at, this.#inputsOf({ type, module: at.module, scope: at.scope }));
  }

  /** Reads each value a function answers with by the type it says it does. */
  #answered(at: At, { returnType }: AnyFunction): void {
    const type = returnType?.typeAnnotation;
    const inputs =
      type === undefined ? [] : this.#inputsOf({ type, module: at.module, scope: at.scope });
    if (inputs.length === 0) return;
    for (const answer of this.#values.returned(at)) this.#declare(answer, inputs);
  }

  /** Reads an object by the type it is given, wherever that is written. */
  #declare(at: At, inputs: readonly PrismaType[]): void {
    if (inputs.length > 0) this.#declared.add(bare(at.node));
    for (const typed of inputs) this.#typed.push({ at, typed });
  }

  /** A piece another file may be handed: a constant or a function whose type is a part of a query. */
  pieceOf(file: string, name: string): PrismaType | undefined {
    const declared = this.#values.graph.declaring(file, name);
    const isFile = declared !== undefined && "file" in declared;
    const module = isFile ? this.#values.module(declared.file) : undefined;
    const binding = isFile ? module?.top.names.get(declared.name) : undefined;
    if (module === undefined || binding === undefined) return undefined;
    const value = binding.value ?? binding.node;
    const typed =
      this.#pieceType(binding.type, { module, scope: binding.scope }) ??
      (value === undefined || binding.type !== undefined
        ? undefined
        : this.#pieceIn({ module, scope: binding.scope, node: value }));
    return typed?.isPiece === true ? typed : undefined;
  }

  /** The part of a query a type is; a list of orders is one as well. */
  #pieceType(
    type: Node | null | undefined,
    { module, scope }: Pick<At, "module" | "scope">,
  ): PrismaType | undefined {
    if (type === null || type === undefined) return undefined;
    const typings = this.#types.of({ type, module, scope }).filter((each) => each.isAlias !== true);
    const [only] = typings;
    const typed = only === undefined || typings.length > 1 ? undefined : this.#exactly(only);
    return only?.isListed === true && typed?.kind !== "orderBy" ? undefined : typed;
  }

  #pieceIn(at: At): PrismaType | undefined {
    const { node } = at;
    if (node.type === "TSSatisfiesExpression" || node.type === "TSAsExpression") {
      return (
        this.#pieceType(node.typeAnnotation, at) ?? this.#pieceIn({ ...at, node: node.expression })
      );
    }
    if (!isFunction(node)) return undefined;
    if (node.returnType !== null && node.returnType !== undefined) {
      return this.#pieceType(node.returnType.typeAnnotation, at);
    }
    const answers = this.#values.returned(at).map((answer) => this.#pieceIn(answer));
    const [first] = answers;
    return answers.every((each) => each?.model === first?.model && each?.kind === first?.kind)
      ? first
      : undefined;
  }

  // --- the functions that take one of Prisma's inputs ---

  /** Objects given to a function whose parameter says what they are. */
  #parameters(at: At, call: Call): void {
    if (call.arguments.every((each) => HOLDS_NONE.has(bare(each).type))) return;
    const given = call.arguments.flatMap((node): readonly Node[] => {
      const list =
        node.type === "SpreadElement"
          ? this.#values.follow({ ...at, node: node.argument })
          : undefined;
      // What a list in sight holds is given one by one.
      return list !== undefined && "at" in list && list.at.node.type === "ArrayExpression"
        ? list.at.node.elements.filter((each) => each !== null)
        : [node];
    });
    for (const signature of this.#signaturesOf({ ...at, node: call.callee })) {
      const { params, module, scope } = signature;
      for (const [index, node] of given.entries()) {
        if (node.type === "SpreadElement") {
          const taken = params.flatMap((_, each) =>
            each < index ? [] : this.#takes(signature, each),
          );
          const [first] = taken;
          if (first !== undefined) this.#tally.stop(at, said(node), { of: first.model.name });
          break;
        }
        const type = annotationAt(params, index);
        if (type !== undefined) this.#give({ ...at, node }, { type, module, scope });
      }
    }
  }

  /** How the function a call is of may be called: by what the text leads to, by a type, or by its name where neither says. */
  #signaturesOf(callee: At): readonly Signature[] {
    const found = this.#values.each(callee);
    if (found.every((each) => "package" in each || "global" in each)) return [];
    const functions = found.flatMap((each): Signature[] => {
      if (!("at" in each)) return [];
      const { node, module, scope } = each.at;
      if (isFunction(node)) return [{ params: node.params, module, scope }];
      if (!isClass(node)) return [];
      const made = node.body.body.find(
        (member) => member.type === "MethodDefinition" && member.kind === "constructor",
      );
      return made?.type === "MethodDefinition"
        ? [{ params: made.value.params, module, scope }]
        : [];
    });
    const known = new Set(functions.map(({ params }) => params));
    for (const { signature } of this.#takersAt(callee)) {
      if (!known.has(signature.params)) functions.push(signature);
    }
    if (functions.length > 0) return functions;
    const typed = this.#types.signatures(callee);
    if (typed.length > 0) return typed;
    // `SubmitHandler<Prisma.BookUpdateInput>`: what it takes is out of sight, and an input is in it.
    if (this.#inputsOf(callee).some(mayHide)) this.#tally.stop(callee, said(callee.node), "calls");
    if (this.#types.of(callee).length > 0) return [];
    const written = bare(callee.node);
    const takers = this.#called.get(calledName(written, callee.scope) ?? "") ?? new Set();
    const isPackages =
      takers.size > 0 &&
      written.type === "MemberExpression" &&
      this.#isPackages({ ...callee, node: written.object });
    return isPackages ? [] : [...takers].map(({ signature }) => signature);
  }

  /** Whether a value comes from a package or the language: by the text, or by a type that is no type of the program. */
  #isPackages(at: At): boolean {
    const origins = new Question<At, boolean>(this.#values.steps, {
      place: placeOf,
      work: (on, { tell, pass }) => {
        for (const found of this.#values.each(on)) {
          if ("package" in found || "global" in found) {
            tell(true);
            continue;
          }
          const typings = this.#types.of(on);
          const { node } = "at" in found ? found.at : on;
          if (typings.length > 0) {
            tell(typings.every(({ type }) => /^TS(?:TypeReference|\w+Keyword)$/.test(type.type)));
          } else if (!("at" in found)) tell(false);
          else if (node.type === "CallExpression" || node.type === "NewExpression") {
            pass({ ...found.at, node: node.callee });
          } else if (node.type === "MemberExpression") pass({ ...found.at, node: node.object });
          else tell(node.type !== "ObjectExpression");
        }
      },
    }).ask(at);
    return origins.length > 0 && !origins.includes(false);
  }

  /** Reads a value by the type of what it is given to: as Prisma's, or each member that is one. */
  #give(value: At, typing: Typing): void {
    if (!this.#mayBeInput(typing)) return;
    if (this.#inputsOf(typing).length + this.#holdsInput.ask(typing).length === 0) return;
    interface Gift {
      readonly value: At;
      readonly typing: Typing;
    }
    new Question<Gift, never>(this.#values.steps, {
      place: (on) => `${markOf(on.typing.type)} ${markOf(placeOf(on.value))}`,
      work: (on, { pass }) => {
        const inputs = this.#inputsOf(on.typing);
        this.#declare(on.value, inputs);
        const [held] = inputs.length > 0 ? [] : this.#holdsInput.ask(on.typing);
        if (held === undefined) return;
        const types = this.#types.of(on.typing);
        const holds = (key: string): readonly Typing[] =>
          this.#types.member(types, key).filter((each) => this.#holdsInput.ask(each).length > 0);
        const { fields, lost } = this.fields.of(on.value);
        for (const field of fields) {
          for (const each of holds(field.key)) pass({ value: field.value, typing: each });
        }
        // A value typed so itself was read where it was given that type.
        if (this.#types.of(on.value).some((each) => this.#holdsInput.ask(each).length > 0)) return;
        for (const { text, keys } of lost) {
          if (keys !== undefined && ![...keys].some((key) => holds(key).length > 0)) continue;
          this.#tally.stop(on.value, text, { of: held.model.name });
        }
      },
    }).ask({ value, typing });
  }

  /** A function that takes one of Prisma's inputs, where it stands for itself: each of its calls is to be one the check sees. */
  #usesTaker(at: At, around: readonly Node[]): void {
    if (!this.#handing.has(at.module.file)) return;
    if (at.node.type === "Identifier" && names(at.node, around)) return;
    const { isFollowed, keys } = goesOn(at, around);
    if ((isFollowed && keys.length === 0) || !this.#mayTake(at)) return;
    const takers = this.#takersAt(at);
    for (const key of keys) for (const each of takers) this.#call(key, each);
    if (isFollowed) return;
    const isHeld = takers.length === 0 && goesOn(at, around, true).isFollowed;
    const held = isHeld ? [] : this.#isTaker.ask({ spot: at, isWithin: true });
    for (const { at: declared, name = "function", signature } of takers.length > 0
      ? takers
      : held) {
      const { text } = signature.module;
      const params = signature.params
        .map((param) => text.slice(param.start, param.end).replaceAll(/\s+/g, " "))
        .join(", ");
      this.#tally.stop(declared, `${name}(${params})`, "calls");
    }
  }

  /** Whether a value may be a function that takes an input or hold one, by its own text alone. */
  #mayTake(at: At): boolean {
    return this.#values.each(at).some((found) => {
      if (!("at" in found)) return "whole" in found;
      const { node } = found.at;
      return (
        this.#takers.has(node) ||
        node.type === "ObjectExpression" ||
        node.type === "ArrayExpression" ||
        isChosen(node)
      );
    });
  }

  /** Whether an object is read by its own declaration: it is given one of Prisma's types where it is written. */
  #isReadElsewhere(found: Found, asked: At): boolean {
    if ("binding" in found) return this.#inputsOf(found).length > 0;
    if (!("at" in found)) return false;
    const { node, module, scope } = found.at;
    if (isFunction(node)) {
      const type = node.returnType?.typeAnnotation;
      return type !== undefined && this.#inputsOf({ type, module, scope }).length > 0;
    }
    if (node.type === "MemberExpression" && this.#inputsOf(found.at).length > 0) return true;
    return this.#declared.has(node) && node !== bare(asked.node);
  }
}

/** What the type of one relation of an input is for, by what the input is for. */
const BY_RELATION: Partial<Record<PrismaType["kind"], PrismaType["kind"]>> = {
  data: "change",
  where: "filter",
  select: "args",
  include: "args",
  orderBy: "orderBy",
};

/** Whether an object of a type may name another model. */
const mayHide = ({ model, kind }: PrismaType): boolean =>
  kind === "change" || (kind !== "columns" && model.relations.size > 0);

/** The types an object of a type holds under its keys. */
function propertiesOf(type: Node): readonly Node[] {
  const members =
    type.type === "TSTypeLiteral"
      ? type.members
      : type.type === "TSInterfaceDeclaration"
        ? type.body.body
        : [];
  return members.flatMap((each) => {
    const held = each.type === "TSPropertySignature" ? each.typeAnnotation : null;
    return held === null ? [] : [held.typeAnnotation];
  });
}

/** Types, and the names in them, that no input can be in; most are such, so they are not asked about. */
const SAYS_ITSELF: ReadonlySet<string> = new Set<Node["type"]>([
  "Identifier",
  "TSQualifiedName",
  "Literal",
  "TSStringKeyword",
  "TSNumberKeyword",
  "TSBooleanKeyword",
  "TSNullKeyword",
  "TSUndefinedKeyword",
  "TSUnknownKeyword",
  "TSAnyKeyword",
  "TSVoidKeyword",
]);

const TYPE_OF = /\btypeof\s+([\w$]+)/g;

/** What can be no input and hold none, whatever it is given to. */
const HOLDS_NONE: ReadonlySet<string> = new Set<Node["type"]>([
  "Literal",
  "TemplateLiteral",
  "BinaryExpression",
  "UnaryExpression",
  "ArrowFunctionExpression",
  "FunctionExpression",
  "JSXElement",
  "JSXFragment",
]);

/** What a function has of its own that calls it. */
const CALLS: ReadonlySet<string> = new Set(["apply", "bind", "call"]);

/** Whether a function, or with `isHeld` an object of functions, goes from here to a call, or to a name or a member it is called by; and the keys it is put under. */
function goesOn(
  at: At,
  around: readonly Node[],
  isHeld = false,
): { readonly isFollowed: boolean; readonly keys: readonly string[] } {
  const keys: string[] = [];
  let { parent, child, depth } = standing(at.node, around);
  let isMember = isHeld;
  while (
    parent?.type === "ObjectExpression" ||
    (parent?.type === "Property" && parent.value === child)
  ) {
    isMember = true;
    const key = parent.type === "Property" ? keyOf(parent.key, parent.computed) : undefined;
    if (key !== undefined) keys.push(key);
    ({ parent, child, depth } = standing(parent, around.slice(0, depth)));
  }
  const isFollowed = (): boolean => {
    switch (parent?.type) {
      case "CallExpression":
      case "NewExpression":
        return parent.callee === child;
      case "VariableDeclarator":
        return parent.init === child && (isMember || parent.id.type === "Identifier");
      case "AssignmentExpression":
        return (
          parent.left === child ||
          (parent.operator === "=" &&
            isNamed(parent.left, at.scope) &&
            // What it is given to may be handed on in the same breath: `run(kept = save)`.
            goesOn({ ...at, node: parent }, around.slice(0, depth), isMember).isFollowed)
        );
      case "AssignmentPattern":
        return parent.right === child && parent.left.type === "Identifier";
      case "ConditionalExpression":
      case "IfStatement":
        return parent.test === child;
      case "MemberExpression":
        return isMember || !CALLS.has(keyOf(parent.property, parent.computed) ?? "call");
      case "ReturnStatement":
      case "ArrowFunctionExpression":
        // An object of functions that is answered with.
        return isMember;
      case "LogicalExpression":
      case "UnaryExpression":
      case "BinaryExpression":
      case "ExpressionStatement":
      case "ExportSpecifier":
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
      case "MethodDefinition":
      case "PropertyDefinition":
      case undefined:
        return true;
      default:
        // A function that is declared stands among the statements of a block, and is called by its name.
        return at.node.type === "FunctionDeclaration";
    }
  };
  return { isFollowed: isFollowed(), keys };
}

/** Whether what is assigned to is a name of the file, or a member of one by its literal keys. */
function isNamed(written: Node, scope: Scope): boolean {
  let node = bare(written);
  while (node.type === "MemberExpression") {
    if (keyOf(node.property, node.computed) === undefined) return false;
    node = bare(node.object);
  }
  return (
    node.type === "ThisExpression" ||
    (node.type === "Identifier" && scope.find(node.name) !== undefined)
  );
}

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
