// oxlint-disable anti-slop/no-reflect-get, anti-slop/no-object-parameters -- a matcher is handed whatever a case compares, and walks it without knowing its type
/**
 * Loading this file repairs `toMatchObject` for the `bun test` run that
 * preloads it. Bun's own compares fields alone, so any two dates, maps, sets,
 * regular expressions or `ArrayBuffer`s match, a byte array matches a longer
 * one, and so do any two errors whose own fields match, whatever their message
 * or cause (oven-sh/bun#44405, #15673). It also passes over a place whose object
 * it met before, received at one place and at another, or expected at both.
 * `docs/exports/to-match-object.md` is its page.
 *
 * Two ways that look simpler do not hold. Putting a matcher in each date's
 * place before Bun's own runs writes that matcher into the object under test
 * (oven-sh/bun#3521), and a function assigned over the prototype's method
 * cannot see `.not`.
 */
import { expect } from "bun:test";
import { types } from "node:util";

const MISREAD = [Date, Error, Map, Set] as const;
const isMisread = (value: unknown) => MISREAD.some((kind) => value instanceof kind);

// oxlint-disable-next-line typescript/unbound-method -- taken off its object to outlive the replacement below, and only ever called with `.call`
const bunsOwn = expect({}).toMatchObject;

/** A class or a function holds fields too, and Bun's own matches them by those. */
const holdsFields = (value: unknown): value is object =>
  typeof value === "function" || (typeof value === "object" && value !== null);

/** What an assertion that fails says. */
function failureOf(assert: () => void): string | undefined {
  try {
    assert();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * `expect.any(Date)` and its like, which say nothing of themselves but their
 * tag. A proxy may throw on being asked for it, and listing the keys of a large
 * buffer takes seconds, so those two questions come in this order.
 */
const isMatcher = (value: unknown) =>
  holdsFields(value) &&
  !types.isProxy(value) &&
  tagOf(value).startsWith("[object Expect") &&
  Reflect.ownKeys(value).length === 0;

const tagOf = (value: unknown) => Object.prototype.toString.call(value);

/** What a byte array holds, or what lies in a buffer. A buffer handed to another thread is empty here, and refuses a view. */
function elementsOf(value: unknown): ArrayLike<number | bigint> | undefined {
  if (types.isAnyArrayBuffer(value)) return value.byteLength === 0 ? [] : new Uint8Array(value);
  if (types.isDataView(value)) {
    const { buffer } = value;
    return buffer.byteLength === 0
      ? []
      : new Uint8Array(buffer, value.byteOffset, value.byteLength);
  }
  return types.isTypedArray(value) ? value : undefined;
}

/**
 * Whether bytes or a regular expression are the ones expected, and undefined
 * where `expected` is neither. Not by `toEqual`, which on 1.4.4 calls any two
 * `DataView`s equal, and tells `new RegExp("/")` apart from `/\//`.
 */
function sameContents(received: unknown, expected: unknown): boolean | undefined {
  if (types.isRegExp(expected)) {
    return types.isRegExp(received) && String(received) === String(expected);
  }
  const wanted = elementsOf(expected);
  if (wanted === undefined) return undefined;
  const held = elementsOf(received);
  if (held?.length !== wanted.length || tagOf(received) !== tagOf(expected)) return false;
  for (let index = 0; index < wanted.length; index += 1) {
    if (!Object.is(held[index], wanted[index])) return false;
  }
  return true;
}

const at = (path: string, failure: string) => (path === "" ? failure : `At ${path}: ${failure}`);

const unlike = (received: unknown, expected: unknown) =>
  `\n\nExpected: ${Bun.inspect(expected)}\nReceived: ${Bun.inspect(received)}\n`;

const ownKeys = (value: object) =>
  Reflect.ownKeys(value).filter((key) => Object.prototype.propertyIsEnumerable.call(value, key));

/**
 * The fields that Bun's own compares, in its order: the enumerable ones, those
 * a value inherits included. What a class of the platform hands down, such as
 * the name of a `File` or the body of a `Response`, is a getter or a method and
 * no field.
 */
function keysOf(value: object): readonly PropertyKey[] {
  const keys = new Set<PropertyKey>(ownKeys(value));
  let from = Reflect.getPrototypeOf(value);
  while (from !== null) {
    for (const key of ownKeys(from)) {
      const inherited: unknown = Reflect.getOwnPropertyDescriptor(from, key)?.value;
      if (inherited !== undefined && typeof inherited !== "function") keys.add(key);
    }
    from = Reflect.getPrototypeOf(from);
  }
  return [...keys];
}

function step(from: object, key: PropertyKey, path: string): string {
  if (Array.isArray(from) || typeof key === "symbol") return `${path}[${String(key)}]`;
  return path === "" ? String(key) : `${path}.${String(key)}`;
}

/** What one comparison remembers. */
class Walk {
  readonly #received = new Set<unknown>();
  readonly #expected = new Set<unknown>();
  readonly #compared = new Map<object, Set<object>>();
  /** Asks a matcher. Unlike an `expect` it adds no assertion to the case's count. */
  readonly matches: (received: unknown, matcher: unknown) => boolean;

  constructor(matches: (received: unknown, matcher: unknown) => boolean) {
    this.matches = matches;
  }

  /** Whether Bun's own passes over the place it now reaches. It remembers the place's objects either way, but never the two it was called with. */
  passesOver(received: unknown, expected: unknown): boolean {
    const met = this.#received.has(received) || this.#expected.has(expected);
    if (holdsFields(received)) this.#received.add(received);
    if (holdsFields(expected)) this.#expected.add(expected);
    return met;
  }

  /** Whether the two were compared before, field by field. It ends a cycle, and keeps a shared value to one comparison however many routes lead to it. */
  repeats(received: object, expected: object): boolean {
    const against = this.#compared.get(expected) ?? new Set();
    const known = against.has(received);
    this.#compared.set(expected, against.add(received));
    return known;
  }
}

interface Place {
  readonly received: unknown;
  readonly expected: unknown;
  readonly path: string;
  /** Whether Bun's own does not compare this place. */
  readonly passedOver: boolean;
  /** Whether `toEqual` compared it already, with the date, error, map or set that holds it. */
  readonly settled: boolean;
}

/** How a place that Bun's own passes over differs, itself and not its fields. */
function differenceAt(received: unknown, expected: unknown): string | undefined {
  if (!holdsFields(expected)) {
    return Object.is(received, expected) ? undefined : unlike(received, expected);
  }
  if (keysOf(expected).length === 0) {
    // A matcher in a field of it is one that Bun's own would write into `received`.
    return failureOf(() => bunsOwn.call(expect({ value: received }), { value: expected }));
  }
  const alike = Array.isArray(expected)
    ? Array.isArray(received) &&
      received.length === expected.length &&
      ownKeys(received).length === ownKeys(expected).length
    : holdsFields(received);
  return alike ? undefined : unlike(received, expected);
}

/** The place itself, by whichever comparison Bun's own leaves to this file. */
function differenceHere({ received, expected, passedOver }: Place, walk: Walk) {
  // A matcher an earlier call wrote into `received` matches, as it does for Bun's own.
  if (isMatcher(received)) return undefined;
  if (isMatcher(expected)) {
    return passedOver && !walk.matches(received, expected) ? unlike(received, expected) : undefined;
  }
  // Bun's own refuses a received value that is no object, also under `.not`.
  if (!passedOver && !holdsFields(received)) return undefined;
  const same = sameContents(received, expected);
  if (same !== undefined) return same ? undefined : unlike(received, expected);
  if (isMisread(expected)) {
    return failureOf(() => {
      expect(received).toEqual(expected);
    });
  }
  return passedOver ? differenceAt(received, expected) : undefined;
}

/**
 * The first difference that Bun's own does not see, as the failure to report: a
 * date, error, map, set, run of bytes or regular expression of `expected` that
 * `received` holds a different one of, or anything at a place that it passes
 * over. The rest is left to Bun's own.
 */
function difference(place: Place, walk: Walk): string | undefined {
  const { received, expected, path, passedOver } = place;
  const here = place.settled ? undefined : differenceHere(place, walk);
  if (here !== undefined) return at(path, here);
  if (!holdsFields(expected) || !holdsFields(received)) return undefined;
  if (isMatcher(expected) || isMatcher(received)) return undefined;
  // Each byte is a key, and listing those of a large array takes seconds.
  if (ArrayBuffer.isView(expected)) return undefined;
  const settled = place.settled || isMisread(expected);
  if ((walk.repeats(received, expected) || settled) && passedOver) return undefined;
  for (const key of keysOf(expected)) {
    const to = step(expected, key, path);
    if (passedOver && !Reflect.has(received, key)) return at(to, "the received value lacks it");
    const inner: Pick<Place, "received" | "expected"> = {
      received: Reflect.get(received, key),
      expected: Reflect.get(expected, key),
    };
    const asked = isMatcher(inner.received) || isMatcher(inner.expected);
    const found = difference(
      {
        ...inner,
        path: to,
        settled,
        passedOver: passedOver || (!asked && walk.passesOver(inner.received, inner.expected)),
      },
      walk,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

expect.extend({
  toMatchObject(received: unknown, expected: object) {
    // Read before Bun's own runs, which on 1.4.4 writes a matcher it meets into `received`.
    const different = difference(
      { received, expected, path: "", passedOver: false, settled: false },
      new Walk((value, matcher) => this.equals(value, matcher)),
    );
    const failure = this.isNot
      ? different === undefined
        ? failureOf(() => bunsOwn.call(expect(received).not, expected))
        : undefined
      : (failureOf(() => bunsOwn.call(expect(received), expected)) ?? different);
    return failure === undefined
      ? { pass: !this.isNot }
      : { pass: this.isNot, message: () => failure };
  },
});
