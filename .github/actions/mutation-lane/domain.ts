/**
 * Which files are the repo's pure domain, the ones the lane may mutate. What
 * decides it is `pureDomain`, handed what the repo declares and holds;
 * `domainOf` reads those facts off a checkout and decides nothing.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isSource } from "../../../architecture/imports.ts";
import { MAP, mapOf } from "../../../architecture/load.ts";
import { type Architecture, placed } from "../../../architecture/map.ts";
import { Unable } from "../../../architecture/syntax.ts";
import { must } from "../../../narrowing.ts";
import {
  type ConfigObject,
  git,
  isList,
  isObject,
  type Problem,
  readConfig,
} from "../_lib/gate.ts";
import { type Answer, strings } from "./values.ts";

/**
 * What a repo without a map declares its pure domain to be — the same element
 * the layer rule already reads, so that "pure domain" has one definition per
 * repo rather than a lint config and a gate input that can disagree. README's
 * "Architecture boundaries" is the shape.
 */
const OXLINTRC = ".oxlintrc.json";
const DOMAIN = "domain";

/**
 * The checkout the action runs from, which holds the lint base as shipped at
 * the ref the consumer pinned its action to. That is the base its
 * `.oxlintrc.json` extends only while its action pin and its package pin name
 * one release.
 */
const ACTION_CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));
const LINT_BASE = "oxlint.base.json";

/**
 * A rule the base turns on in its test override and nowhere else, which is how
 * that override is found: by what it decides, not by a glob it happens to hold.
 */
const TEST_OVERRIDE_RULE = "anti-slop/no-unfailable-assertions";

/**
 * The names of the files the lint base treats as test code — the suites and
 * the harnesses and fixtures beside them — read off its test override, so the
 * lane and the linter mean one set by "test code" and the set has one home.
 * Each glob is matched against a basename, the way the override's `**\/`
 * prefix reaches a file at any depth.
 */
export function testCodeNames(base: ConfigObject): Answer<readonly string[]> {
  const overrides = isList(base["overrides"]) ? base["overrides"] : [];
  const found = overrides
    .filter(isObject)
    .filter(
      (override) =>
        isObject(override["rules"]) && override["rules"][TEST_OVERRIDE_RULE] !== undefined,
    );
  const [override, ...rest] = found;
  if (override === undefined || rest.length > 0) {
    throw new Error(
      `the action's own ${LINT_BASE} has ${found.length} overrides naming ${TEST_OVERRIDE_RULE}, not one`,
    );
  }
  const names = strings(override["files"]).map((glob) => glob.replace(/^\*\*\//, ""));
  // A glob with a folder in it would be matched against a basename and match
  // nothing, so the lane would mutate that test code and say nothing.
  const folders = names.filter((name) => name.includes("/"));
  if (folders.length > 0) {
    return {
      problems: folders.map((name) => ({
        message: `the lint base's test override names \`${name}\`, which holds a folder where the lane reads a file-name pattern — write it in ${LINT_BASE} as \`**/\` and a file name, such as \`**/*.e2e.ts\`, so the lane can keep that test code out of what it mutates`,
      })),
    };
  }
  return { value: names };
}

/**
 * Files Stryker is pointed at: source in the domain, never a declaration file,
 * never a test and never what the lint base treats as test code.
 */
function mutableBeside(testCode: readonly string[]): (path: string) => boolean {
  return (path) => {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!/\.(?:ts|tsx|mts|cts)$/.test(name)) return false;
    if (name.endsWith(".d.ts") || /\.(?:test|spec)\./.test(name)) return false;
    return !testCode.some((glob) => new Bun.Glob(glob).match(name));
  };
}

/** The pure domain, as the lane asks for it. */
interface Domain {
  readonly pathspecs: readonly string[];
  /** Of the files the pathspecs reach, the ones that are source to mutate. */
  readonly holds: (path: string) => boolean;
}

/** The domain, or what to tell the repo instead, with the note over it where that is not the usual one. */
type DomainAnswer = Answer<Domain> & { readonly note?: string };

/**
 * What a pattern of a `domain` element reaches on disk. The layer rule
 * classifies everything *under* a folder, so a pattern naming a file asks git
 * for `<it>/**`, matches nothing, and leaves the lane grading a domain of no
 * files while reporting a clean pass. Reaching nothing at all is the weaker
 * statement — a project scaffolded ahead of its domain folder, a workspace glob
 * whose second project has none yet — and it is only a problem when it is true
 * of every pattern the repo declared.
 */
export type Reach = "a folder" | "a file" | "nothing";

/** What the pure domain is decided on, as `domainOf` reads it off a checkout. */
export interface DomainFacts {
  /** `.oxlintrc.json`, parsed. */
  readonly lintConfig: ConfigObject;
  /** What each of `patternsIn(lintConfig)` reaches. */
  readonly reach: ReadonlyMap<string, Reach>;
  /**
   * The architecture map where the repo keeps one, and every file of the
   * commit. Of the commit rather than the index or the disk, since the commit is
   * what is graded: a file missing from either of those is then still asked
   * for, and refused where Stryker does not find it.
   */
  readonly mapped?: { readonly map: Architecture; readonly files: readonly string[] };
  /** The names the lint base gives test code (`testCodeNames`). */
  readonly testCode: readonly string[];
}

function domainElements(lintConfig: ConfigObject): ConfigObject[] {
  const settings = lintConfig["settings"];
  const elements = isObject(settings) ? settings["boundaries/elements"] : undefined;
  return (isList(elements) ? elements : [])
    .filter(isObject)
    .filter((element) => element["type"] === DOMAIN);
}

/**
 * The patterns of the `domain` elements. A `pattern` is one folder or several,
 * as eslint-plugin-boundaries reads it (`isBaseDescriptorPattern` takes a
 * string or an array of them): a gate that took only the string form would
 * grade half a monorepo and say nothing about the other half. A folder is often
 * written with the slash that follows it, and left on, the pathspec asks git
 * for `<pattern>//**` and matches nothing.
 */
export function patternsIn(lintConfig: ConfigObject): string[] {
  return domainElements(lintConfig)
    .flatMap((element) => strings(element["pattern"]))
    .map((pattern) => pattern.replace(/\/+$/, ""));
}

/**
 * Where the pure domain is: what the architecture map places in the `rules` and
 * `model` of its cut subjects, and what the `domain` elements of
 * `.oxlintrc.json` name.
 */
export function pureDomain(facts: DomainFacts): DomainAnswer {
  const mutable = mutableBeside(facts.testCode);
  if (facts.mapped !== undefined) {
    return mappedDomain(facts, facts.mapped.map, facts.mapped.files, mutable);
  }
  const globs = domainGlobs(facts, noFolderProblem);
  if ("problems" in globs) return globs;
  return { value: { pathspecs: globs.value.map(under), holds: mutable } };
}

/**
 * What is under a folder the layer rule names. `:(glob)` gives git the pattern
 * semantics the rule means, where a single wildcard stops at a slash and a
 * double one does not — a bare pathspec crosses slashes on either, so a
 * workspace's element would classify a project nested deeper than any workspace
 * declares.
 */
const under = (glob: string): string => `:(glob)${glob}/**`;

/**
 * The domain of a repo with a map: the files the lane may mutate in the `rules`
 * or `model` of a cut subject, and what the `domain` elements name among the
 * files no cut subject holds, until the last subject is cut.
 */
function mappedDomain(
  facts: DomainFacts,
  map: Architecture,
  committed: readonly string[],
  mutable: (path: string) => boolean,
): DomainAnswer {
  const declared = domainElements(facts.lintConfig);
  const isCut = (subject: string): boolean => !map.subjects[subject]?.uncut;
  if (declared.length === 0 && !Object.keys(map.subjects).some(isCut)) {
    return nothingPure(
      `cut a subject, whose \`rules\` and \`model\` the lane mutates, or name the pure folder of an uncut one in a \`${DOMAIN}\` element of ${OXLINTRC}, or turn the lane off: this map has no cut subject, so the lane would mutate nothing and pass`,
    );
  }
  const elements =
    declared.length === 0 ? { value: [] } : domainGlobs(facts, noFolderBesideMapProblem);
  if ("problems" in elements) {
    return { note: `the \`${DOMAIN}\` element does not name a pure folder`, ...elements };
  }

  const { places, errors } = placed(map, committed.filter(isSource));
  if (errors.length > 0) {
    return {
      note: "the architecture map does not place every file",
      problems: errors.map(({ file = MAP, message }) => ({ file, message })),
    };
  }

  const cut = [...places].flatMap(([file, place]) =>
    place.in === "subject" && isCut(place.subject) ? [{ file, ...place }] : [],
  );
  const twice = elements.value.flatMap((glob) => {
    const reached = new Bun.Glob(`${glob}/**`);
    // One file of each subject says which it is.
    const bySubject = new Map(
      cut.filter(({ file }) => reached.match(file)).map(({ subject, file }) => [subject, file]),
    );
    return [...bySubject].map(([subject, file]) => ({
      file: OXLINTRC,
      message: `keep the \`${DOMAIN}\` element out of the cut subject ${subject}: \`${glob}\` reaches ${file}, and ${MAP} already says what is pure there, so the two could disagree`,
    }));
  });
  if (twice.length > 0) return { note: "the pure domain is declared twice", problems: twice };

  const files = cut
    .filter(({ file, part }) => (part === "rules" || part === "model") && mutable(file))
    .map(({ file }) => file);
  if (files.length === 0 && elements.value.length === 0) {
    return nothingPure(
      `put the pure code of a cut subject in its \`rules\` or \`model\`, each a folder or one file such as \`rules.ts\`, or name the pure folder of an uncut one in a \`${DOMAIN}\` element of ${OXLINTRC}, or turn the lane off: no cut subject of this map has a TypeScript source file in either part, so the lane would mutate nothing and pass`,
    );
  }

  // Git answers in bytes. A name that is no UTF-8 was read with this mark in
  // it, and asked for by that name git finds no such file and says nothing.
  const misread = files.filter((file) => file.includes("\uFFFD"));
  if (misread.length > 0) {
    return {
      note: "a pure file has a name git cannot be asked for",
      problems: misread.map((file) => ({
        file,
        message: `rename ${file} so its name is plain UTF-8: git finds no file by the name the lane read, and an unmutated file reads as one with nothing wrong`,
      })),
    };
  }
  return {
    value: {
      pathspecs: [...files.map((file) => `:(literal)${file}`), ...elements.value.map(under)],
      holds: (path) => mutable(path) && places.get(path)?.in !== "test",
    },
  };
}

function nothingPure(message: string): DomainAnswer {
  return {
    note: "the architecture map says of nothing that it is pure",
    problems: [{ file: MAP, message }],
  };
}

/**
 * The folders the `domain` elements name. The diagnostics are for a config that
 * reads fine: one that names no domain, and one whose pattern names something
 * that is not a folder.
 */
function domainGlobs(
  { lintConfig, reach }: DomainFacts,
  noFolder: (globs: readonly string[]) => Problem,
): Answer<string[]> {
  const globs = patternsIn(lintConfig);
  if (globs.length === 0) {
    return {
      problems: [
        {
          file: OXLINTRC,
          message: `declare the pure domain as a boundaries element in ${OXLINTRC} — \`{ "type": "${DOMAIN}", "pattern": "src/domain" }\` — the lane mutates exactly what the layer rule keeps pure`,
        },
      ],
    };
  }

  const reached = globs.map((glob) => must(reach.get(glob)));
  const named = globs.filter((_, index) => reached[index] === "a file").map(fileProblem);
  if (named.length > 0) return { problems: named };
  if (!reached.includes("a folder")) return { problems: [noFolder(globs)] };
  return { value: globs };
}

function fileProblem(glob: string): Problem {
  return {
    file: OXLINTRC,
    message: `point the ${DOMAIN} element at a folder: \`${glob}\` names a file, and the layer rule classifies what is under a folder — the lane would mutate nothing and pass`,
  };
}

function noFolderProblem(globs: readonly string[]): Problem {
  return {
    file: OXLINTRC,
    message: `create the folder the ${DOMAIN} element names, or point it at one that exists: nothing here is under ${globs.map((glob) => `\`${glob}\``).join(" or ")}, so the lane would mutate nothing and pass`,
  };
}

function noFolderBesideMapProblem(globs: readonly string[]): Problem {
  return {
    file: OXLINTRC,
    message: `take the \`${DOMAIN}\` element out, or point it at a folder that exists: nothing here is under ${globs.map((glob) => `\`${glob}\``).join(" or ")}, and ${MAP} says what is pure in the cut subjects`,
  };
}

/**
 * The pure domain of the checkout at `root`. A lint config that is missing or
 * will not parse is `readConfig`'s answer verbatim, since what it declares is
 * then unknown: the repo contract already grades that file, and this gate has
 * nothing to add to it.
 */
export async function domainOf(root: string): Promise<DomainAnswer> {
  const testCode = testCodeNames(await shippedLintBase());
  if ("problems" in testCode) {
    return { note: "the lint base's test code cannot be read", problems: testCode.problems };
  }

  let map: Architecture | undefined;
  try {
    map = await mapOf(root);
  } catch (error) {
    if (!(error instanceof Unable)) throw error;
    return {
      note: "the architecture map cannot be read",
      problems: [{ file: MAP, message: error.message }],
    };
  }

  const { contents: lintConfig, problems } = await readConfig(root, OXLINTRC);
  if (lintConfig === undefined) {
    return { ...(map === undefined ? {} : { note: `${OXLINTRC} cannot be read` }), problems };
  }

  const patterns = patternsIn(lintConfig);
  const reached = await Promise.all(
    patterns.map(async (glob) => [glob, await reaches(root, glob)] as const),
  );
  return pureDomain({
    lintConfig,
    reach: new Map(reached),
    ...(map === undefined ? {} : { mapped: { map, files: await committedFiles(root) } }),
    testCode: testCode.value,
  });
}

async function committedFiles(root: string): Promise<string[]> {
  const tree = await git(root, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]);
  if (!tree.ok) throw new Error(`git could not list the files of the commit at ${root}`);
  return tree.stdout.split("\0");
}

/** The lint base as shipped in the action's own checkout, which the lane reads its test code from. */
async function shippedLintBase(): Promise<ConfigObject> {
  const base = await readConfig(ACTION_CHECKOUT, LINT_BASE);
  if (base.contents === undefined) {
    throw new Error(
      `the action's own ${LINT_BASE} did not read: ${base.problems.map((problem) => problem.message).join("; ")}`,
    );
  }
  return base.contents;
}

async function reaches(root: string, glob: string): Promise<Reach> {
  let hit = false;
  for (const found of new Bun.Glob(glob).scanSync({ cwd: root, onlyFiles: false })) {
    hit = true;
    try {
      if ((await stat(join(root, found))).isDirectory()) return "a folder";
    } catch {
      // Gone between the scan and the stat; it is not a folder to us.
    }
  }
  return hit ? "a file" : "nothing";
}
