/**
 * The Bun a repo deploys, held to the one its checks run on. `packageManager`
 * is what setup-bun installs and so what every lane ran under, and nothing in
 * Docker reads it: an image names its Bun in its own tag, and a tag left behind
 * ships a runtime no check has seen.
 *
 * The files are read as lines of text, not as parsed documents, for two
 * reasons. A finding has to name the line, which `Bun.YAML.parse` drops. And an
 * image can stand in a `FROM`, a `COPY --from`, an `image:`, a `container:`, a
 * `docker://` or a shell command, so a reader of named keys would miss the ones
 * nobody listed.
 */
import { type Problem, repoFiles } from "../_lib/gate.ts";
import { WORKFLOW_FILES } from "../lint-workflows/pins.ts";

/** Git pathspecs, where `*` also crosses "/"; `anywhere` adds the folders below the root. */
const DOCKERFILES = anywhere(
  ["Dockerfile", "Containerfile"].flatMap((name) => [name, `${name}.*`, `${name}-*`, `*.${name}`]),
);
const COMPOSE_FILES = anywhere(
  ["compose", "docker-compose"].flatMap((name) =>
    ["yml", "yaml"].flatMap((ext) => [`${name}.${ext}`, `${name}.*.${ext}`, `${name}-*.${ext}`]),
  ),
);

function anywhere(names: readonly string[]): string[] {
  return names.flatMap((name) => [name, `*/${name}`]);
}

/** A variable left where it stood, and GitHub's `${{ }}`, stay in the tag so that they are refused. */
const IMAGE = /(?<![\w.-])oven\/bun(?![\w/-]|\.\w)(?::((?:\$\{\{.*?\}\}|\$\{[^}]*\}|[\w.$-])+))?/g;

/** `$NAME`, `${NAME}`, and the two forms that carry a default: `${NAME:-x}` and `${NAME-x}`. */
const VARIABLE = /\$(?:(\w+)|\{(\w+)(?::?-([^}]*))?\})/g;

/** `NAME=value`, and in YAML `NAME: value`: a build argument's default, or one passed to a build. */
const ASSIGNMENT =
  /(?<![\w.-]|\$\{?)(\w+)["']?(?:=|:\s+)(?:"([^"]*)"|'([^']*)'|((?:\$\{\{.*?\}\}|\$\{[^}]*\}|[^\s"',}])*))/g;

type Values = ReadonlyMap<string, string>;

const NONE: Values = new Map();

/** One `oven/bun`, with the tag it comes to, or nothing where it has none. */
interface Image {
  readonly line: number;
  readonly tag: string | undefined;
}

function expand(text: string, values: Values): string {
  return text.replace(
    VARIABLE,
    (whole, bare?: string, braced?: string, fallback?: string) =>
      values.get(bare ?? braced ?? "") ?? fallback ?? whole,
  );
}

function imagesOn(text: string, line: number): Image[] {
  return [...text.matchAll(IMAGE)].map(([, tag]) => ({ line, tag }));
}

function assignmentsIn(text: string): { readonly name: string; readonly value: string }[] {
  return [...text.matchAll(ASSIGNMENT)].map(([, name = "", double, single, bare]) => ({
    name,
    value: double ?? single ?? bare ?? "",
  }));
}

/** A Dockerfile's Bun images, and the build arguments a `FROM` in it can read. */
interface Resolved {
  readonly images: readonly Image[];
  readonly values: Values;
}

/**
 * A Dockerfile's Bun images as `docker build` resolves them, with `passed`
 * standing in for the default of each build argument it names. Only an `ARG`
 * before the first `FROM` reaches a `FROM`: one inside a stage is that stage's
 * own, so reading it here would grade an image against a value it never gets.
 */
function resolve(text: string, passed: Values): Resolved {
  const values = new Map<string, string>();
  const images: Image[] = [];
  let inStage = false;
  for (const [index, line] of text.split("\n").entries()) {
    if (/^\s*#/.test(line)) continue;
    if (/^\s*ARG\s/i.test(line)) {
      if (inStage) continue;
      for (const { name, value } of assignmentsIn(line)) {
        values.set(name, passed.get(name) ?? expand(value, values));
      }
      continue;
    }
    inStage ||= /^\s*FROM\s/i.test(line);
    images.push(...imagesOn(expand(line, values), index + 1));
  }
  return { images, values };
}

/** What is wrong with the image, as the end of a sentence that names it, or nothing. */
function faultIn(tag: string | undefined, wanted: string): string | undefined {
  const against = `packageManager names bun@${wanted}`;
  if (tag === undefined) {
    return `oven/bun with no version, and ${against} — write oven/bun:${wanted}, with a suffix such as -alpine or a digest after the version`;
  }
  if (tag.includes("$")) {
    return `oven/bun:${tag}, a version this repo does not write down, and ${against} — write oven/bun:${wanted}, or give the variable that default, in an ARG before the first FROM or as \${NAME:-${wanted}} in a compose file`;
  }
  if (tag === wanted || tag.startsWith(`${wanted}-`)) return undefined;
  const suffix = /-.*/.exec(tag)?.[0] ?? "";
  return `oven/bun:${tag}, and ${against}, which is what the checks ran on — write oven/bun:${wanted}${suffix}`;
}

interface Text {
  readonly file: string;
  readonly text: string;
}

async function textsOf(root: string, pathspecs: readonly string[]): Promise<Text[]> {
  const files = await repoFiles(root, pathspecs);
  return await Promise.all(
    files.map(async (file) => ({ file, text: await Bun.file(`${root}/${file}`).text() })),
  );
}

interface Dockerfile extends Text {
  readonly defaults: Resolved;
}

/**
 * A compose or workflow line that passes a build argument replaces the default
 * the Dockerfile was read by, so the Dockerfile is read again with that value.
 * A line does not say which Dockerfile it builds, so every one that declares the
 * argument is asked.
 */
function passedArgument(
  line: string,
  dockerfiles: readonly Dockerfile[],
  wanted: string,
): string | undefined {
  for (const { name, value } of assignmentsIn(line)) {
    for (const { file, text, defaults } of dockerfiles) {
      if (!defaults.values.has(name)) continue;
      const passed = new Map([[name, expand(value, NONE)]]);
      const moved = resolve(text, passed).images.find(
        ({ tag }) =>
          !defaults.images.some((image) => image.tag === tag) && faultIn(tag, wanted) !== undefined,
      );
      if (moved !== undefined) {
        return `sets ${name}, so ${file}:${moved.line} names ${faultIn(moved.tag, wanted)}`;
      }
    }
  }
  return undefined;
}

/**
 * `bun` is the exact version `packageManager` pins, or nothing where it pins
 * none, which the contract reports on its own and which leaves nothing here to
 * compare with.
 */
export async function checkBunImages(root: string, bun: string | undefined): Promise<Problem[]> {
  if (bun === undefined) return [];
  const [texts, documents] = await Promise.all([
    textsOf(root, DOCKERFILES),
    textsOf(root, [...COMPOSE_FILES, ...WORKFLOW_FILES]),
  ]);

  const dockerfiles = texts.map((read) => ({ ...read, defaults: resolve(read.text, NONE) }));
  const problems: Problem[] = [];
  const judge = (file: string, { line, tag }: Image): void => {
    const fault = faultIn(tag, bun);
    if (fault !== undefined) problems.push({ file, line, message: `names ${fault}` });
  };

  for (const { file, defaults } of dockerfiles) {
    for (const image of defaults.images) judge(file, image);
  }
  for (const { file, text } of documents) {
    for (const [index, raw] of text.split("\n").entries()) {
      const line = raw.replace(/(?:^|\s)#.*$/, "");
      const images = imagesOn(expand(line, NONE), index + 1);
      for (const image of images) judge(file, image);
      if (images.length > 0) continue;
      const message = passedArgument(line, dockerfiles, bun);
      if (message !== undefined) problems.push({ file, line: index + 1, message });
    }
  }
  return problems;
}
