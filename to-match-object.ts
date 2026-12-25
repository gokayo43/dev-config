// oxlint-disable anti-slop/no-reflect-get, anti-slop/no-object-parameters -- a matcher is handed whatever a case compares, and walks it without knowing its type
/**
 * Loading this file repairs `toMatchObject` for the `bun test` run that
 * preloads it. Bun's own calls any two dates, maps or sets a match, and any
 * two errors whose own fields match, whatever their message or cause
 * (oven-sh/bun#44405, #15673). It also passes over a place whose object, the
 * received or the expected one, it met at a place before.
 * `docs/exports/to-match-object.md` is its page.
 *
 * Two ways that look simpler do not hold. Putting a matcher in each date's
 * place before Bun's own runs writes that matcher into the object under test
 * (oven-sh/bun#3521), and a function assigned over the prototype's method
 * cannot see `.not`.
 */
import { expect } from "bun:test";

const MISREAD = [Date, Error, Map, Set] as const;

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

/** `expect.any(Date)` and its like, which say nothing of themselves but their tag. */
const isMatcher = (value: object) =>
  Reflect.ownKeys(value).length === 0 &&
  Object.prototype.toString.call(value).startsWith("[object Expect");

const at = (path: string, failure: string) => (path === "" ? failure : `At ${path}: ${failure}`);

const unlike = (received: unknown, expected: unknown) =>
  `\n\nExpected: ${Bun.inspect(expected)}\nReceived: ${Bun.inspect(received)}\n`;

/** The enumerable fields of `value`, each with the path that leads to it. */
function fieldsOf(value: object, path: string) {
  return Reflect.ownKeys(value)
    .filter((key) => Object.prototype.propertyIsEnumerable.call(value, key))
    .map((key) => {
      const step = Array.isArray(value) || typeof key === "symbol" ? `[${String(key)}]` : key;
      return {
        key,
        path: path === "" || step.startsWith("[") ? `${path}${step}` : `${path}.${step}`,
      };
    });
}

/** One comparison's walk. */
interface Walk {
  /** What Bun's own has met, as far as the walk has come. It takes the expected fields in the same order. */
  readonly met: Set<unknown>;
  /** Per expected value, what it was held against: a pair met again adds nothing, which ends a cycle and keeps a shared value to one comparison however many routes lead to it. */
  readonly compared: Map<object, Set<object>>;
  /** Asks a matcher. Unlike an `expect` it adds no assertion to the case's count. */
  readonly matches: (received: unknown, matcher: unknown) => boolean;
}

/**
 * How a place that Bun's own passes over differs, itself and not its fields.
 * Bun's own answers for the places it compares, and is not asked here with a
 * matcher or an object that may hold one: it would write that matcher into
 * `received`. A matcher an earlier call wrote there matches, as it does for
 * Bun's own.
 */
function differenceAt(received: unknown, expected: unknown, { matches }: Walk): string | undefined {
  if (holdsFields(received) && isMatcher(received)) return undefined;
  if (!holdsFields(expected)) {
    return Object.is(received, expected) ? undefined : unlike(received, expected);
  }
  if (isMatcher(expected)) {
    return matches(received, expected) ? undefined : unlike(received, expected);
  }
  const wanted = fieldsOf(expected, "").length;
  if (wanted === 0) {
    return failureOf(() => bunsOwn.call(expect({ value: received }), { value: expected }));
  }
  const alike = Array.isArray(expected)
    ? Array.isArray(received) &&
      received.length === expected.length &&
      fieldsOf(received, "").length === wanted
    : holdsFields(received);
  return alike ? undefined : unlike(received, expected);
}

/**
 * The first difference that Bun's own does not see, as the failure to report: a
 * date, error, map or set of `expected` that `received` holds a different one
 * of, or anything at a place that it passes over. The rest is left to Bun's own.
 */
function difference(
  received: unknown,
  expected: unknown,
  walk: Walk,
  path = "",
  passedOver = false,
): string | undefined {
  const unseen = passedOver || walk.met.has(expected) || walk.met.has(received);
  const isMisread = MISREAD.some((kind) => expected instanceof kind);
  if (isMisread && (unseen || holdsFields(received))) {
    const failure = failureOf(() => {
      expect(received).toEqual(expected);
    });
    return failure === undefined ? undefined : at(path, failure);
  }
  const here = unseen ? differenceAt(received, expected, walk) : undefined;
  if (here !== undefined) return at(path, here);
  if (!holdsFields(expected) || !holdsFields(received)) return undefined;
  if (!unseen) walk.met.add(expected).add(received);
  const against = walk.compared.get(expected) ?? new Set();
  if (against.has(received)) return undefined;
  walk.compared.set(expected, against.add(received));
  for (const { key, path: to } of fieldsOf(expected, path)) {
    if (unseen && !Reflect.has(received, key)) return at(to, "the received value lacks it");
    const found = difference(
      Reflect.get(received, key),
      Reflect.get(expected, key),
      walk,
      to,
      unseen,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

expect.extend({
  toMatchObject(received: unknown, expected: object) {
    // Read before Bun's own runs, which on 1.4.4 writes a matcher it meets into `received`.
    const different = difference(received, expected, {
      met: new Set(),
      compared: new Map(),
      matches: (value, matcher) => this.equals(value, matcher),
    });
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
