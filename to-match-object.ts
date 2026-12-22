// oxlint-disable anti-slop/no-reflect-get, anti-slop/no-object-parameters -- a matcher is handed whatever a case compares, and walks it without knowing its type
/**
 * Loading this file repairs `toMatchObject` for the `bun test` run that
 * preloads it. Bun's own calls any two dates, maps or sets a match, and any
 * two errors whose own fields match, whatever their message or cause
 * (oven-sh/bun#44405, #15673). `docs/exports/to-match-object.md` is its page.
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

/**
 * The first date, error, map or set of `expected` that `received` holds a
 * different one of, as the failure to report. A shape that differs is left to
 * Bun's own, and so is a matcher such as `expect.any(Date)`, which has no key to
 * walk. `compared` holds, per expected value, what it was held against: a pair
 * met again adds nothing, which ends a cycle and keeps a shared value to one
 * comparison however many routes lead to it.
 */
function difference(
  received: unknown,
  expected: unknown,
  path = "",
  compared = new Map<object, Set<object>>(),
): string | undefined {
  if (!holdsFields(expected) || !holdsFields(received)) return undefined;
  const against = compared.get(expected) ?? new Set();
  if (against.has(received)) return undefined;
  compared.set(expected, against.add(received));
  if (MISREAD.some((kind) => expected instanceof kind)) {
    const failure = failureOf(() => {
      expect(received).toEqual(expected);
    });
    return failure === undefined || path === "" ? failure : `At ${path}: ${failure}`;
  }
  for (const key of Reflect.ownKeys(expected)) {
    if (!Object.prototype.propertyIsEnumerable.call(expected, key)) continue;
    const step = Array.isArray(expected) || typeof key === "symbol" ? `[${String(key)}]` : key;
    const found = difference(
      Reflect.get(received, key),
      Reflect.get(expected, key),
      path === "" || step.startsWith("[") ? `${path}${step}` : `${path}.${step}`,
      compared,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

expect.extend({
  toMatchObject(received: unknown, expected: object) {
    // Read before Bun's own runs, which on 1.4.4 writes a matcher it meets into `received`.
    const different = difference(received, expected);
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
