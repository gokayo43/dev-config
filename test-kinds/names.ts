/** Which file is a test, and what its name says of it. */

export const KINDS = ["rule", "database", "browser"] as const;
export type Kind = (typeof KINDS)[number];

const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

export const isTest = (path: string): boolean => TEST.test(path);

const NAMES: PerKind<RegExp> = {
  rule: /^[^.]+\.test\.ts$/,
  database: /^[^.]+\.db\.test\.ts$/,
  browser: /^[^.]+\.browser\.test\.tsx?$/,
};

/** The kind a test file's name says it is; none where it has none of the three names. */
export function kindOf(path: string): Kind | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return KINDS.find((kind) => NAMES[kind].test(name));
}

/** One value for each kind. */
export type PerKind<T> = { readonly [kind in Kind]: T };

export const eachKind = <T>(of: (kind: Kind) => T) =>
  ({ rule: of("rule"), database: of("database"), browser: of("browser") }) satisfies PerKind<T>;
