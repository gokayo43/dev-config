/** The fields of an object, through its spreads, the calls that answer it and what is done to it after it is made. */
import { type At } from "./facts.ts";
import { bare, isFunction, keyOf, said, scopeWithin } from "./syntax.ts";
import { isNothing } from "./tables.ts";
import type { Types } from "./types.ts";
import type { Found } from "./answers.ts";
import type { Values } from "./values.ts";

export interface Field {
  readonly key: string;
  readonly value: At;
}

/** Something that may give the object fields nobody can name from the text. */
export interface Lost {
  readonly text: string;
  /** Every key it may give, where a type says so. */
  readonly keys: ReadonlySet<string> | undefined;
  /** The value, where the key alone is worked out as the program runs. */
  readonly value?: At;
}

export interface Fielded {
  readonly fields: Field[];
  readonly lost: Lost[];
}

/** What is no object: a text, a number, a comparison, a date. */
const PLAIN = new Set(["TemplateLiteral", "BinaryExpression", "UnaryExpression", "NewExpression"]);
/** Methods of a list that hand on what the list holds. */
const KEEPS = new Set(["filter", "slice", "concat", "reverse", "toReversed", "toSorted"]);

export const holdsNoField = (found: Found): boolean =>
  isNothing(found) ||
  ("package" in found && found.package.startsWith("@prisma/client")) ||
  ("at" in found && PLAIN.has(found.at.node.type));

export class Fields {
  readonly #values: Values;
  readonly #types: Types;
  readonly #isReadElsewhere: (found: Found, asked: At) => boolean;

  /** `isReadElsewhere` is whether a value's own declaration is read by itself, so that it is not read here again. */
  constructor(
    values: Values,
    types: Types,
    isReadElsewhere: (found: Found, asked: At) => boolean = () => false,
  ) {
    this.#values = values;
    this.#types = types;
    this.#isReadElsewhere = isReadElsewhere;
  }

  /** The fields of the object `at` comes to, and of each object in the list it comes to. */
  of(at: At): Fielded {
    const read: Fielded = { fields: [], lost: [] };
    this.#into(read, at, said(at.node), new Set());
    return read;
  }

  #into(read: Fielded, at: At, whole: string, seen: Set<unknown>): void {
    const node = bare(at.node);
    if (seen.has(node)) return;
    seen.add(node);
    const typing = this.#types.of(at);
    const keys = typing === undefined ? undefined : this.#types.keys(typing);
    const next = (each: At): void => {
      this.#into(read, each, whole, seen);
    };
    for (const found of this.#values.each(at)) {
      for (const change of this.#values.changes(found)) next(change.at);
      if (holdsNoField(found) || this.#isReadElsewhere(found, at)) continue;
      const parts = "at" in found ? this.#parts(found.at) : undefined;
      if (parts === undefined) read.lost.push({ text: whole, keys });
      else if (!("fields" in parts)) for (const each of parts) next(each);
      else {
        read.fields.push(...parts.fields);
        read.lost.push(...parts.lost.map((each) => ({ ...each, keys })));
        for (const each of parts.spread) next(each);
      }
    }
  }

  /** The fields of a literal, or the values that hold them; nothing where the text says neither. */
  #parts(at: At): readonly At[] | (Fielded & { readonly spread: readonly At[] }) | undefined {
    const { node } = at;
    if (node.type === "ArrayExpression") {
      return node.elements
        .filter((each) => each !== null)
        .map((each) => ({ ...at, node: each.type === "SpreadElement" ? each.argument : each }));
    }
    if (node.type === "CallExpression") return this.#answers(at, node);
    if (node.type !== "ObjectExpression") return undefined;
    const inner = { ...at, scope: scopeWithin(node, at.scope) };
    const parts = { fields: new Array<Field>(), lost: new Array<Lost>(), spread: new Array<At>() };
    for (const each of node.properties) {
      if (each.type === "SpreadElement") {
        parts.spread.push({ ...inner, node: each.argument });
        continue;
      }
      const key = keyOf(each.key, each.computed);
      const value = { ...inner, node: each.value };
      if (key !== undefined) parts.fields.push({ key, value });
      else {
        const text = `[${said(each.key)}]: ${said(each.value)}`;
        parts.lost.push({ text, keys: undefined, value });
      }
    }
    return parts;
  }

  /** What a call answers with, as far as the program's own text says. */
  #answers(at: At, node: Extract<At["node"], { type: "CallExpression" }>): At[] | undefined {
    const callee = bare(node.callee);
    const method =
      callee.type === "MemberExpression" ? keyOf(callee.property, callee.computed) : undefined;
    const [first] = node.arguments;
    if (callee.type === "MemberExpression" && KEEPS.has(method ?? "")) {
      const more = method === "concat" ? node.arguments : [];
      return [callee.object, ...more].map((each) => ({ ...at, node: each }));
    }
    const made = method === "map" || method === "flatMap" ? first : node.callee;
    if (made === undefined) return undefined;
    const fn = this.#values.follow({ ...at, node: made });
    if (!("at" in fn) || !isFunction(fn.at.node)) return undefined;
    return this.#isReadElsewhere(fn, at) ? [] : this.#values.returned(fn.at);
  }
}
