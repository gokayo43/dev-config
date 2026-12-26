/** Which file is a test, and what its name says of it. */

export const KINDS = ["rule", "database", "browser", "check"] as const;
export type Kind = (typeof KINDS)[number];

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export const isTest = (path: string): boolean => TEST.test(path);

const NAMES: PerKind<RegExp> = {
  rule: /^[^.]+\.test\.ts$/,
  database: /^[^.]+\.db\.test\.ts$/,
  browser: /^[^.]+\.browser\.test\.tsx?$/,
  check: /^[^.]+\.check\.test\.ts$/,
};

/** One value for each kind. */
export type PerKind<T> = { readonly [kind in Kind]: T };

export const eachKind = <T>(of: (kind: Kind) => T) =>
  ({
    rule: of("rule"),
    database: of("database"),
    browser: of("browser"),
    check: of("check"),
  }) satisfies PerKind<T>;

/** The new test files: by the kind their names say they are, those with none of the four names, and all of them. */
export interface Fresh extends PerKind<readonly string[]> {
  readonly misnamed: readonly string[];
  readonly all: readonly string[];
}

const isNamed = (kind: Kind, path: string): boolean =>
  NAMES[kind].test(path.slice(path.lastIndexOf("/") + 1));

export function byKind(tests: readonly string[]): Fresh {
  return {
    ...eachKind((kind) => tests.filter((test) => isNamed(kind, test))),
    misnamed: tests.filter((test) => !KINDS.some((kind) => isNamed(kind, test))),
    all: tests,
  };
}
