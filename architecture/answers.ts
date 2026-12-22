/**
 * What each question about a value comes to, each worked out once. One may lead
 * back to itself, as in `node = node.next`: it then answers with what it has
 * found so far, and all that hang together are asked anew until none finds more.
 */
import type { Node } from "oxc-parser";

import type { At, Module } from "./facts.ts";
import type { Binding } from "./syntax.ts";

/** A name, in the file that binds it. */
export interface Named {
  readonly binding: Binding;
  readonly module: Module;
}

/** What following an expression ends at. */
export type Found =
  /** An expression that is no name, a literal, a call or a function, with the names that led to it. */
  | { readonly at: At; readonly names: readonly Named[] }
  /** The whole of a file of the repository. */
  | { readonly whole: string }
  /** A name of a package, `*` for the whole of it, `sql.raw` for a member of a name. */
  | { readonly package: string; readonly name: string }
  /** A name whose value the text does not say: a parameter, what a loop hands out. */
  | Named
  /** A name nothing in the file binds. */
  | { readonly global: string };

interface Question {
  found: readonly Found[];
  isSettled: boolean;
  /** How many others were open when it was asked, while it is open itself. */
  depth: number | undefined;
  /** The round it was last answered in, and the depth of the outermost open question that answer hangs on. */
  round: number;
  back: number;
}

export class Answers {
  readonly #whole = new WeakMap<Node | Binding, Question>();
  readonly #keys = new WeakMap<Node | Binding, Map<string, Question>>();
  /** Those answered while one they hang on is still open. */
  readonly #waiting: Question[] = [];
  #depth = 0;
  #round = 0;
  #back = Infinity;
  #hasGrown = false;

  /** What `work` finds for `on`, or for a key of it. */
  ask(on: Node | Binding, key: string | undefined, work: () => readonly Found[]): readonly Found[] {
    const question = this.#question(on, key);
    if (question.isSettled) return question.found;
    if (question.depth !== undefined || question.round === this.#round) {
      this.#back = Math.min(this.#back, question.depth ?? question.back);
      return question.found;
    }
    const outside = { back: this.#back, hasGrown: this.#hasGrown, waiting: this.#waiting.length };
    const depth = this.#depth;
    question.depth = depth;
    this.#depth += 1;
    let back = this.#answer(question, work);
    while (back === depth && this.#hasGrown) {
      this.#round += 1;
      this.#waiting.length = outside.waiting;
      back = this.#answer(question, work);
    }
    this.#depth = depth;
    question.depth = undefined;
    if (back < depth) {
      this.#waiting.push(question);
      for (const each of this.#waiting.slice(outside.waiting)) {
        each.back = Math.min(each.back, back);
      }
      question.round = this.#round;
      this.#back = Math.min(outside.back, back);
      this.#hasGrown ||= outside.hasGrown;
      return question.found;
    }
    question.isSettled = true;
    for (const each of this.#waiting.splice(outside.waiting)) each.isSettled = true;
    this.#back = outside.back;
    this.#hasGrown = outside.hasGrown;
    return question.found;
  }

  /** Works a question out once more, and says which open one that led back to. */
  #answer(question: Question, work: () => readonly Found[]): number {
    this.#back = Infinity;
    this.#hasGrown = false;
    const found = joined([...question.found, ...work()]);
    this.#hasGrown ||= weight(found) > weight(question.found);
    question.found = found;
    return this.#back;
  }

  #question(on: Node | Binding, key: string | undefined): Question {
    if (key === undefined) return questionOf(this.#whole, on);
    const keys = this.#keys.get(on) ?? new Map<string, Question>();
    this.#keys.set(on, keys);
    return questionOf(keys, key);
  }
}

function questionOf<Key>(
  asked: { get(key: Key): Question | undefined; set(key: Key, question: Question): void },
  key: Key,
): Question {
  const known = asked.get(key);
  if (known !== undefined) return known;
  const question = { found: [], isSettled: false, depth: undefined, round: -1, back: Infinity };
  asked.set(key, question);
  return question;
}

const weight = (found: readonly Found[]): number =>
  found.reduce((sum, each) => sum + 1 + ("at" in each ? each.names.length : 0), 0);

/** Each value once, with every name that led to it. */
function joined(found: readonly Found[]): readonly Found[] {
  if (found.length < 2) return found;
  const once = new Map<Node | Binding | string, Found>();
  for (const each of found) {
    const id = identity(each);
    const known = once.get(id);
    if (known === undefined) once.set(id, each);
    else if ("at" in known && "at" in each) {
      const names = new Map([...known.names, ...each.names].map((name) => [name.binding, name]));
      once.set(id, { at: known.at, names: [...names.values()] });
    }
  }
  return [...once.values()];
}

function identity(found: Found): Node | Binding | string {
  if ("at" in found) return found.at.node;
  if ("binding" in found) return found.binding;
  return "package" in found ? `${found.package} ${found.name}` : Object.values(found).join();
}
