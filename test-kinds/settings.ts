/** `test-kinds.json`: what a repository says of its own tests, and how it is read. */
import { type ConfigObject, isObject } from "../.github/actions/_lib/gate.ts";
import { isPackage } from "../architecture/import-rules.ts";
import { type PathPattern, slashed, type Target } from "../architecture/map.ts";
import { Unable } from "../architecture/syntax.ts";
import { eachKind, KINDS, type PerKind } from "./names.ts";

export const SETTINGS = "test-kinds.json";

/** What the tests of one kind may not load. */
type Never = Target & {
  readonly why: string;
  /** The test files it does not hold for. */
  readonly except: readonly PathPattern[];
  /** What lies under the package and may be loaded all the same. */
  readonly but: readonly string[];
};

interface Slower {
  readonly file: string;
  readonly seconds: number;
  readonly why: string;
}

export interface Settings {
  /** Where the walks through the running program lie, which are tests of no kind. */
  readonly walks: readonly PathPattern[];
  /** Where new tests stand, whatever `old` says of it; none for anywhere `old` does not name. */
  readonly places: readonly PathPattern[];
  /** Where the tests are still made the old way. */
  readonly old: readonly PathPattern[];
  /** What is written for each kind; none where the settings do not name the kind. */
  readonly never: PerKind<readonly Never[] | undefined>;
  readonly slower: readonly Slower[];
}

/** What each kind is held to: a check, where the settings do not name it, to what a rule is, so that no test gets out of
    a rule's reach by its name alone. */
export const heldTo = (never: Settings["never"]): PerKind<readonly Never[]> =>
  eachKind((kind) => never[kind] ?? (kind === "check" ? never.rule : undefined) ?? []);

/** The settings a text holds. A key it does not know is refused, since a misspelt one would switch its rule off. */
export function settingsIn(text: string, where: string): Settings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Unable(`${where} is not JSON: ${String(error)}`, { cause: error });
  }
  const whole = fields(value, where, ["walks", "places", "old", "never", "slower"]);
  const never = fields(whole["never"] ?? {}, `\`never\` in ${where}`, KINDS);
  const slower = whole["slower"] ?? {};
  if (!isObject(slower)) throw new Unable(`\`slower\` in ${where} is no object`);
  return {
    walks: patterns(whole["walks"], `\`walks\` in ${where}`),
    places: patterns(whole["places"], `\`places\` in ${where}`),
    old: patterns(whole["old"], `\`old\` in ${where}`),
    never: eachKind((kind) => neverOf(never[kind], `\`never.${kind}\` in ${where}`)),
    slower: Object.entries(slower).map(([file, limit]) =>
      slowerOf(file, limit, `\`slower\` for ${file} in ${where}`),
    ),
  };
}

function fields(value: unknown, where: string, known: readonly string[]): ConfigObject {
  if (!isObject(value)) throw new Unable(`${where} is no object`);
  const strange = Object.keys(value).find((key) => !known.includes(key));
  if (strange !== undefined) {
    throw new Unable(`${where} holds \`${strange}\`, and all it may hold is ${known.join(", ")}`);
  }
  return value;
}

function patterns(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((each) => typeof each === "string" && each !== "")) {
    throw new Unable(`${where} is no list of paths`);
  }
  return value.map(slashed);
}

function neverOf(value: unknown, where: string): Never[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Unable(`${where} is no list`);
  return value.map((each: unknown, at) => {
    const entry = `entry ${at + 1} of ${where}`;
    const given = fields(each, entry, ["file", "package", "but", "why", "except"]);
    const { file, package: name, why } = given;
    if (!isText(why)) throw new Unable(`${entry} has no \`why\``);
    const except = patterns(given["except"], `\`except\` of ${entry}`);
    const but = patterns(given["but"], `\`but\` of ${entry}`);
    if (isText(file) && name === undefined) {
      if (but.length > 0) throw new Unable(`${entry} holds \`but\`, which goes with a \`package\``);
      return { file: slashed(file), why, except, but };
    }
    if (isText(name) && file === undefined) {
      const strange = but.find((path) => path === name || !isPackage(name, path));
      if (strange !== undefined) {
        throw new Unable(
          `\`but\` of ${entry} names \`${strange}\`, which is not under \`${name}\``,
        );
      }
      return { package: name, why, except, but };
    }
    throw new Unable(`${entry} names no \`file\` or \`package\`, or it names both`);
  });
}

function slowerOf(file: string, value: unknown, where: string): Slower {
  const { seconds, why } = fields(value, where, ["seconds", "why"]);
  if (typeof seconds !== "number" || seconds <= 0 || !isText(why)) {
    throw new Unable(`${where} does not hold \`{ "seconds": 8, "why": "…" }\``);
  }
  return { file: slashed(file), seconds, why };
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
