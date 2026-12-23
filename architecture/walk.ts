/**
 * The one walk over values. A question is asked of a place in the program and
 * goes on to the places that one leads to, at each of them once, over all
 * branches together. So it ends, and its work grows with what is written and
 * never with the number of ways through it. An answer is given out once
 * nothing is left to visit, and so is the same whatever was asked before it.
 */
import type { Node } from "oxc-parser";

import { must } from "../narrowing.ts";
import type { Binding } from "./syntax.ts";

/** What tells one place from every other: the node or the name it is, or a text made of those by `markOf`. */
export type Place = Node | Binding | string;

/** Every step of all the walks over one program: a place visited, or an answer handed on. */
export interface Steps {
  taken: number;
}

/** What the work at one place may do. */
export interface Asked<On, Answer> {
  readonly tell: (answer: Answer) => void;
  /** Asks the same of another place: what it answers is answered here. */
  readonly pass: (on: On) => void;
  /** Hears each answer of another place, those it is still to find among them. */
  readonly hear: (on: On, heard: (answer: Answer) => void) => void;
}

/** One place whose answers are being looked for. */
class Open<Answer> {
  readonly place: Place;
  readonly answers: Answer[] = [];
  /** What tells each answer apart, and each place that was visited; made at the second of them, since most have one. */
  told: Set<Place | Answer> | undefined;
  visited: Set<Place> | undefined;
  heard: ((answer: Answer) => void)[] | undefined;
  /** Whether the place itself was visited, the first of all. */
  isStarted = false;

  constructor(place: Place) {
    this.place = place;
  }
}

/** One thing left to do for a place: another to visit, or an answer that is heard. */
type Left<On, Answer> = { readonly open: Open<Answer> } & (
  | { readonly on: On; readonly place: Place }
  | { readonly heard: (answer: Answer) => void; readonly answer: Answer }
);

export interface Asking<On, Answer> {
  /** What tells one place from another. */
  readonly place: (on: On) => Place;
  /** What tells one answer from another; the answer itself where left out. */
  readonly same?: (answer: Answer) => Place | Answer;
  /** The order the answers are given in, where the one they are found in may differ from run to run. */
  readonly order?: (one: Answer, other: Answer) => number;
  readonly work: (on: On, asked: Asked<On, Answer>) => void;
}

export class Question<On, Answer = true> {
  readonly #steps: Steps;
  readonly #asking: Asking<On, Answer>;
  /** Each place that was asked: its answers, or what is found of them so far. */
  readonly #known = new Map<Place, readonly Answer[] | Open<Answer>>();
  readonly #left: Left<On, Answer>[] = [];
  readonly #open: Open<Answer>[] = [];
  readonly #asked: Asked<On, Answer>;
  /** The place the work at hand is for; none while nothing is asked. */
  #now: Open<Answer> | undefined;

  constructor(steps: Steps, asking: Asking<On, Answer>) {
    this.#steps = steps;
    this.#asking = asking;
    this.#asked = {
      tell: (answer) => {
        this.#tell(must(this.#now), answer);
      },
      pass: (on) => {
        this.#left.push({ open: must(this.#now), on, place: asking.place(on) });
      },
      hear: (on, heard) => {
        const open = must(this.#now);
        const hears = (answer: Answer): void => {
          this.#left.push({ open, heard, answer });
        };
        const from = this.#from(on);
        if (!(from instanceof Open)) {
          for (const answer of from) hears(answer);
          return;
        }
        for (const answer of from.answers) hears(answer);
        from.heard ??= [];
        from.heard.push(hears);
      },
    };
  }

  /** Every answer there is. Work of the question itself hears another place, and never asks it: what it was given would not be all. */
  ask(on: On): readonly Answer[] {
    const known = this.#from(on);
    if (!(known instanceof Open)) return known;
    if (this.#now !== undefined) throw new Error("a question was asked again by its own work");
    for (const each of this.#left) {
      this.#now = each.open;
      if ("on" in each) this.#visit(each.open, each.on, each.place);
      else each.heard(each.answer);
    }
    this.#now = undefined;
    this.#left.length = 0;
    const { order } = this.#asking;
    for (const { place, answers } of this.#open) {
      if (order !== undefined && answers.length > 1) answers.sort(order);
      this.#known.set(place, answers.length === 0 ? NONE : answers);
    }
    this.#open.length = 0;
    return known.answers;
  }

  #from(on: On): readonly Answer[] | Open<Answer> {
    const place = this.#asking.place(on);
    const known = this.#known.get(place);
    if (known !== undefined) return known;
    const open = new Open<Answer>(place);
    this.#known.set(place, open);
    this.#open.push(open);
    this.#left.push({ open, on, place });
    return open;
  }

  #tell(open: Open<Answer>, answer: Answer): void {
    this.#steps.taken += 1;
    const { answers } = open;
    if (answers.length > 0) {
      const same = this.#asking.same ?? ((each: Answer): Answer => each);
      if (open.told === undefined) {
        open.told = new Set();
        for (const each of answers) open.told.add(same(each));
      }
      const told = same(answer);
      if (open.told.has(told)) return;
      open.told.add(told);
    }
    answers.push(answer);
    for (const heard of open.heard ?? []) heard(answer);
  }

  #visit(open: Open<Answer>, on: On, place: Place): void {
    if (open.isStarted) {
      open.visited ??= new Set([open.place]);
      if (open.visited.has(place)) return;
      open.visited.add(place);
    }
    open.isStarted = true;
    this.#steps.taken += 1;
    const known = this.#known.get(place);
    if (known === undefined || known instanceof Open) this.#asking.work(on, this.#asked);
    else for (const answer of known) this.#tell(open, answer);
  }
}

/** The answers of every place that has none. */
const NONE: readonly never[] = [];

const NUMBERS = new WeakMap<Exclude<Place, string>, string>();
let numbered = 0;

/** What tells a node or a name apart in a text, so that a place made of several things is one text. */
export function markOf(it: Place): string {
  if (typeof it === "string") return it;
  const known = NUMBERS.get(it);
  if (known !== undefined) return known;
  numbered += 1;
  NUMBERS.set(it, `#${numbered}`);
  return must(NUMBERS.get(it));
}
