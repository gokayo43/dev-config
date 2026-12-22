// oxlint-disable anti-slop/no-reflect-get, anti-slop/no-object-parameters -- a matcher is handed whatever a case compares, and walks it without knowing its type
/**
 * Loading this file repairs `toMatchObject` for the `bun test` run that
 * preloads it. Bun's own calls any two dates, maps or sets a match, and any
 * two errors whose own fields match, whatever their message, cause or class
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

interface Pair {
  readonly received: object;
  readonly expected: object;
}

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
 * walk. `above` holds the pairs being compared around this one, where a cycle
 * ends.
 */
function difference(
  received: unknown,
  expected: unknown,
  path = "",
  above: readonly Pair[] = [],
): string | undefined {
  if (typeof expected !== "object" || expected === null) return undefined;
  if (typeof received !== "object" || received === null) return undefined;
  if (above.some((pair) => pair.received === received && pair.expected === expected)) {
    return undefined;
  }
  if (MISREAD.some((kind) => expected instanceof kind)) {
    const failure = failureOf(() => {
      expect(received).toEqual(expected);
    });
    return failure === undefined || path === "" ? failure : `At ${path}: ${failure}`;
  }
  const within = [...above, { received, expected }];
  for (const key of Reflect.ownKeys(expected)) {
    if (!Object.prototype.propertyIsEnumerable.call(expected, key)) continue;
    const step = Array.isArray(expected) || typeof key === "symbol" ? `[${String(key)}]` : key;
    const found = difference(
      Reflect.get(received, key),
      Reflect.get(expected, key),
      path === "" || step.startsWith("[") ? `${path}${step}` : `${path}.${step}`,
      within,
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
