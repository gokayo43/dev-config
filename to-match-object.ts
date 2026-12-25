// oxlint-disable anti-slop/no-reflect-get, anti-slop/no-object-parameters -- a matcher is handed whatever a case compares, and walks it without knowing its type
/**
 * Loading this file repairs `toMatchObject` for the `bun test` run that
 * preloads it. Bun's own calls any two dates, maps or sets a match, and any
 * two errors whose own fields match, whatever their message or cause
 * (oven-sh/bun#44405, #15673). It also passes over a place whose object, the
 * received or the expected one, stood at a place before it.
 * `docs/exports/to-match-object.md` is its page.
 *
 * Two ways that look simpler do not hold. Putting a matcher in each date's
 * place before Bun's own runs writes that matcher into the object under test
 * (oven-sh/bun#3521), and a function assigned over the prototype's method
 * cannot see `.not`.
 */
import { expect } from "bun:test";

/**
 * Compared whole: Bun's own misreads the first four, and a `URL` has no field
 * of its own for the walk below to tell it by.
 */
const WHOLE = [Date, Error, Map, Set, URL] as const;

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
  Object.prototype.toString.call(value).startsWith("[object Expect");

const at = (path: string, failure: string) => (path === "" ? failure : `At ${path}: ${failure}`);

const unlike = (path: string, received: unknown, expected: unknown) =>
  at(path, `\n\nExpected: ${Bun.inspect(expected)}\nReceived: ${Bun.inspect(received)}\n`);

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

/**
 * The first place where `received` does not match `expected`, as the failure to
 * report. `compared` holds, per expected value, what it was held against: a pair
 * met again adds nothing, which ends a cycle and keeps a shared value to one
 * comparison with each value however many routes lead to it. `matches` asks a
 * matcher, and unlike an `expect` it adds no assertion to the case's count.
 */
function difference(
  received: unknown,
  expected: unknown,
  matches: (received: unknown, matcher: unknown) => boolean,
  path = "",
  compared = new Map<object, Set<object>>(),
): string | undefined {
  if (!holdsFields(expected)) {
    return Object.is(received, expected) ? undefined : unlike(path, received, expected);
  }
  if (isMatcher(expected)) {
    return matches(received, expected) ? undefined : unlike(path, received, expected);
  }
  if (WHOLE.some((kind) => expected instanceof kind)) {
    const failure = failureOf(() => {
      expect(received).toEqual(expected);
    });
    return failure === undefined ? undefined : at(path, failure);
  }
  if (!holdsFields(received)) return unlike(path, received, expected);
  if (
    Array.isArray(expected) &&
    !(Array.isArray(received) && received.length === expected.length)
  ) {
    return unlike(path, received, expected);
  }
  const against = compared.get(expected) ?? new Set();
  if (against.has(received)) return undefined;
  compared.set(expected, against.add(received));
  for (const field of fieldsOf(expected, path)) {
    const wanted: unknown = Reflect.get(expected, field.key);
    if (!Reflect.has(received, field.key)) return at(field.path, "the received value lacks it");
    const found = difference(
      Reflect.get(received, field.key),
      wanted,
      matches,
      field.path,
      compared,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

expect.extend({
  toMatchObject(received: unknown, expected: object) {
    // Read before Bun's own runs, which on 1.4.4 writes a matcher it meets into `received`.
    const different =
      holdsFields(received) && holdsFields(expected)
        ? difference(received, expected, (value, matcher) => this.equals(value, matcher))
        : undefined;
    const bunsFailure = failureOf(() => {
      bunsOwn.call(this.isNot ? expect(received).not : expect(received), expected);
    });
    const failure = this.isNot
      ? different === undefined
        ? bunsFailure
        : undefined
      : (bunsFailure ?? different);
    return failure === undefined
      ? { pass: !this.isNot }
      : { pass: this.isNot, message: () => failure };
  },
});
