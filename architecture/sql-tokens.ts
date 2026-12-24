/** The words, names, values and marks a piece of SQL is written with, each with the place in the program that writes it. */
import { must } from "../narrowing.ts";
import type { Lexis } from "./dialects.ts";

/** Text, or the value a template puts between two texts, with where it is written. */
export type Piece<T> = { readonly by: T } & ({ readonly text: string } | { readonly hole: T });

/** Stands between two texts of which the program writes one, where the second begins a statement. */
export const OTHERWISE = "\u0001";
/** Stands between two of the same where the second begins none, and may be another table in the place of the first. */
export const ALSO = "\u0002";
/** Stands on both sides of a name in quotes, whichever the dialect writes. */
export const NAME = "\u0003";

type Spelt<T> =
  | { readonly is: "word"; readonly text: string; readonly upper: string }
  | { readonly is: "name"; readonly text: string }
  | { readonly is: "hole"; readonly hole: T }
  /** A name glued to a hole: `loans_${year}`. */
  | { readonly is: "glued"; readonly text: string }
  | { readonly is: "value" }
  | { readonly is: "mark"; readonly text: string };
export type Token<T> = Spelt<T> & {
  readonly by: T;
  /** Where in the whole text it stands, which is the same in every dialect. */
  readonly start: number;
};

function foundAt(pattern: RegExp, text: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

/** Where the first word of a text stands, whatever its dialect, past what may stand before a statement. */
export function firstWordOf(text: string): number {
  let at = 0;
  for (;;) {
    const start = at;
    at += foundAt(/(?:[\s(]|--[^\n]*\n|\/\*!\d*)+/y, text, at)?.length ?? 0;
    const end = text.startsWith("/*", at) ? text.indexOf("*/", at + 2) : -1;
    if (end !== -1) at = end + 2;
    if (at === start) return at;
  }
}

/** `lastEnd` is where the last comment of the text ends, before which every one that is opened has an end. */
function afterSpace(
  text: string,
  from: number,
  { space, nestsComments }: Lexis,
  lastEnd: number,
): number {
  let at = from;
  for (;;) {
    const start = at;
    at += foundAt(space, text, at)?.length ?? 0;
    if (text.startsWith("/*", at)) {
      if (nestsComments) at = afterNested(text, at);
      else if (at + 2 <= lastEnd) at = text.indexOf("*/", at + 2) + 2;
    }
    if (at === start) return at;
  }
}

/** Where a comment ends that may hold others. */
function afterNested(text: string, from: number): number {
  let depth = 0;
  for (const { 0: mark, index } of text.slice(from).matchAll(/\/\*|\*\//g)) {
    depth += mark === "/*" ? 1 : -1;
    if (depth === 0) return from + index + mark.length;
  }
  return text.length;
}

/** Where a value that stands in quotes, or between delimiters, ends; none where none begins here. */
function afterText(text: string, at: number, lexis: Lexis): number | undefined {
  const opening = foundAt(lexis.text, text, at);
  if (opening !== undefined) {
    const last = at + opening.length - 1;
    return closing(text, last, lexis.escapes.test(opening)) + 1;
  }
  const delimiter = lexis.delimiter && foundAt(lexis.delimiter, text, at);
  if (delimiter === undefined) return undefined;
  const end = text.indexOf(delimiter, at + delimiter.length);
  return end === -1 ? text.length : end + delimiter.length;
}

const holesIn = (text: string): number => text.split("\0").length - 1;

/** One pass over the pieces as one text, in which a hole is one character no SQL holds. */
export function tokens<T>(pieces: readonly Piece<T>[], lexis: Lexis): Token<T>[] {
  const holes: T[] = [];
  const ends: { readonly end: number; readonly by: T }[] = [];
  let text = "";
  for (const piece of pieces) {
    if ("text" in piece) text += piece.text.replaceAll("\0", "");
    else {
      holes.push(piece.hole);
      text += "\0";
    }
    ends.push({ end: text.length, by: piece.by });
  }
  const lastEnd = text.lastIndexOf("*/");
  const tokenised: Token<T>[] = [];
  let hole = 0;
  let at = 0;
  let piece = 0;
  let start = 0;
  const found = {
    push: (token: Spelt<T>): void => {
      while (must(ends[piece]).end <= start) piece += 1;
      tokenised.push({ ...token, by: must(ends[piece]).by, start });
    },
  };
  const take = (): Spelt<T> => {
    hole += 1;
    return { is: "hole", hole: must(holes[hole - 1]) };
  };
  while (at < text.length) {
    const next = afterSpace(text, at, lexis, lastEnd);
    if (next > at) {
      // A hole inside a comment is still one of the pieces.
      hole += holesIn(text.slice(at, next));
      at = next;
      continue;
    }
    start = at;
    const end = afterText(text, at, lexis);
    if (end !== undefined) {
      hole += holesIn(text.slice(at, end));
      at = end;
      found.push({ is: "value" });
      continue;
    }
    const char = text.charAt(at);
    if (char === lexis.quote || char === NAME) {
      const last = closing(text, at, false);
      const inside = text.slice(at + 1, last);
      at = last + 1;
      if (inside === "\0") found.push(take());
      else {
        hole += holesIn(inside);
        for (const each of quoted<T>(inside, char)) found.push(each);
      }
      continue;
    }
    if (char === "\0") {
      at += 1;
      const after = foundAt(lexis.word, text, at);
      const token = take();
      if (after === undefined) found.push(token);
      else {
        found.push({ is: "glued", text: `…${after}` });
        at += after.length;
      }
      continue;
    }
    const word = foundAt(lexis.word, text, at);
    if (word === undefined) {
      found.push({ is: "mark", text: char });
      at += 1;
      continue;
    }
    at += word.length;
    const upper = word.toUpperCase();
    const isValue = lexis.value.test(word);
    if (text.charAt(at) === "\0" && !lexis.keywords.has(upper) && !isValue) {
      at += 1;
      hole += 1;
      found.push({ is: "glued", text: `${word}…` });
    } else found.push(isValue ? { is: "value" } : { is: "word", text: word, upper });
  }
  return tokenised;
}

/** A name in quotes, for each way it may be written. */
function quoted<T>(inside: string, quote: string): Spelt<T>[] {
  return inside
    .split(`\n${ALSO}`)
    .flatMap((name, index): Spelt<T>[] => [
      ...(index > 0 ? [{ is: "mark", text: ALSO } as const] : []),
      name.includes("\0")
        ? { is: "glued", text: name.replaceAll("\0", "…") }
        : { is: "name", text: name.replaceAll(quote + quote, quote) },
    ]);
}

function closing(text: string, from: number, hasEscapes: boolean): number {
  const quote = text.charAt(from);
  for (let at = from + 1; at < text.length; at += 1) {
    if (hasEscapes && text.charAt(at) === "\\") at += 1;
    else if (text.charAt(at) === quote) {
      if (text.charAt(at + 1) !== quote) return at;
      at += 1;
    }
  }
  return text.length;
}

/** What the database knows a name by that is written so. */
export const keyOf = (
  { is, text }: { readonly is: "word" | "name"; readonly text: string },
  { folds }: Lexis,
): string => (folds && is === "name" ? text : text.toLowerCase());
