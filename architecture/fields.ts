/** The fields of an object, through its spreads, the calls that answer it and what is done to it after it is made. */
import type { At } from "./facts.ts";
import { bare, type Call, isFunction, keyOf, said } from "./syntax.ts";
import { isNothing } from "./tables.ts";
import type { Types } from "./types.ts";
import { type Found, heldBy, inOrder, placeOf, type Values } from "./values.ts";
import { type Asked, markOf, Question } from "./walk.ts";

export interface Field {
  readonly key: string;
  readonly value: At;
}

/** Something that may give the object fields nobody can name from the text. */
interface Lost {
  readonly text: string;
  /** Every key it may give, where a type says so. */
  readonly keys: ReadonlySet<string> | undefined;
  /** The value, where the key alone is worked out as the program runs. */
  readonly value?: At;
}

export interface Fielded {
  readonly fields: readonly Field[];
  readonly lost: readonly Lost[];
}

/** One field, or a place whose own the text does not say. */
type Answer = { readonly at: At } & (
  | { readonly key: string }
  | { readonly keys: ReadonlySet<string> | undefined; readonly text?: string }
);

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
    // What is read elsewhere grows as the program is read, so nothing is kept from one object for the next.
    const answers = new Question<At, Answer>(this.#values.steps, {
      place: placeOf,
      same: (answer) => `${"key" in answer} ${markOf(answer.at.node)}`,
      order: inOrder((answer) => [answer.at.module.file, answer.at.node.start, ""]),
      work: (each, asked) => {
        this.#into(each, asked);
      },
    }).ask(at);
    return {
      fields: answers.flatMap((each) => ("key" in each ? [{ key: each.key, value: each.at }] : [])),
      lost: answers.flatMap((each) => {
        if ("key" in each) return [];
        const { keys, text } = each;
        return [
          text === undefined ? { text: said(at.node), keys } : { text, keys, value: each.at },
        ];
      }),
    };
  }

  #into(at: At, { tell, pass }: Asked<At, Answer>): void {
    for (const { at: changed } of this.#values.changes(at)) pass(changed);
    for (const found of this.#values.each(at)) {
      if (holdsNoField(found) || this.#isReadElsewhere(found, at)) continue;
      const { node } = "at" in found ? found.at : at;
      const isLiteral = node.type === "ObjectExpression" || node.type === "ArrayExpression";
      if ("at" in found && isLiteral) {
        for (const { at: part, isSpread, key, written } of heldBy(found.at)) {
          if (isSpread || written === undefined) pass(part);
          else if (key !== undefined) tell({ at: part, key });
          else {
            const text = `[${said(written)}]: ${said(part.node)}`;
            tell({ at: part, keys: this.#types.keys(at), text });
          }
        }
        continue;
      }
      const answers =
        "at" in found && node.type === "CallExpression"
          ? this.#answers(found.at, node, at)
          : undefined;
      for (const each of answers ?? []) pass(each);
      if (answers === undefined) tell({ at, keys: this.#types.keys(at) });
    }
  }

  /** What a call answers with, as far as the program's own text says. */
  #answers(at: At, node: Call, asked: At): readonly At[] | undefined {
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
    return this.#isReadElsewhere(fn, asked) ? [] : this.#values.returned(fn.at);
  }
}
