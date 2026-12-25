/**
 * The Bun a repo deploys, held to the one its checks run on. `packageManager`
 * is what setup-bun installs and so what every lane ran under, and nothing in
 * Docker reads it: an image names its Bun in its own tag, and a tag left behind
 * ships a runtime no check has seen. docs/gates/repo-contract.md has what is read.
 */
import { dirname, join } from "node:path/posix";

import {
  type ConfigObject,
  isList,
  parseEach,
  type Problem,
  record,
  repoFiles,
  SOURCE,
} from "../_lib/gate.ts";
import { imagesIn, referencesIn, WORKFLOW_FILES } from "../lint-workflows/pins.ts";

/** Git pathspecs, where `*` also crosses "/", so the second of each pair is every folder below the root. */
const DOCKERFILES = [
  ...[
    "Dockerfile",
    "Dockerfile[.-]*",
    "*.Dockerfile",
    "Containerfile",
    "Containerfile[.-]*",
  ].flatMap((name) => [`:(icase)${name}`, `:(icase)*/${name}`]),
  // `dockerfile.test.ts` is a test about one.
  ...SOURCE.map((name) => `:(exclude)${name}`),
];
const COMPOSE_FILES = ["compose", "docker-compose"].flatMap((name) =>
  [".yml", ".yaml", "[.-]*.yml", "[.-]*.yaml"].flatMap((end) => [name + end, `*/${name}${end}`]),
);

const IMAGE = /^(?:.*\/)?oven\/bun(?=$|[:@$])(?::([^@]*))?/;
/** `$NAME`, `${NAME}`, `${NAME:-x}` and `${NAME-x}`, of which only `:-` also replaces an empty value. */
const VARIABLE = /\$(?:(\w+)|\{(\w+)(?:(:?)-([^}]*))?\})/g;

type Values = ReadonlyMap<string, string>;

const NONE: Values = new Map();

interface Source {
  readonly file: string;
  readonly text: string;
}

/** A build a compose file or a workflow's command asks for, and the arguments it passes. */
interface Build extends Source {
  readonly dockerfile: string;
  readonly args: Values;
}

function expand(text: string, values: Values): string {
  return text.replace(
    VARIABLE,
    (whole, bare?: string, braced?: string, colon?: string, fallback?: string) => {
      const value = values.get(bare ?? braced ?? "");
      return value === undefined || (value === "" && colon === ":") ? (fallback ?? whole) : value;
    },
  );
}

/**
 * Every image a Dockerfile builds on, Bun or not, so that two readings of one
 * file line up. Only an `ARG` above the first `FROM` reaches a `FROM`: Docker
 * keeps one inside a stage to that stage. A continued line is joined with a
 * vertical tab for each newline it held, which keeps the count of lines.
 */
function imagesBuiltOn(text: string, passed: Values): { line: number; image: string }[] {
  const plain = text
    .replaceAll("\r\n", "\n")
    .replace(/^[ \t]*#.*$/gm, "")
    .replace(/\\[ \t]*\n(?:[ \t]*\n)*/g, (cut) => "\v".repeat(cut.split("\n").length - 1))
    .replace(
      /^([ \t]*(?:RUN|COPY|ADD)\s[^\n]*?<<-?(["']?)([a-z_]\w*)\2[^\n]*)((?:\n[^\n]*)*?\n\t*\3)$/gim,
      (_whole, opening: string, _quote, _name, body: string) =>
        opening + body.replace(/[^\n]/g, ""),
    );
  const values = new Map<string, string>();
  const images: { line: number; image: string }[] = [];
  let line = 1;
  let inStage = false;
  for (const instruction of plain.split("\n")) {
    const declared = /^\s*ARG\s+(.*)/i.exec(instruction)?.[1];
    if (declared !== undefined && !inStage) {
      for (const [, name = "", written] of declared.matchAll(/(\w+)(?:=("[^"]*"|'[^']*'|\S*))?/g)) {
        const given = passed.get(name);
        if (given !== undefined) values.set(name, expand(given, NONE));
        else if (written !== undefined) values.set(name, expand(unquoted(written), values));
      }
    }
    const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)/i.exec(instruction)?.[1];
    inStage ||= from !== undefined;
    const copied = /^\s*(?:ONBUILD\s+)?(?:RUN|COPY|ADD)\s/i.test(instruction)
      ? [...instruction.matchAll(/\s--(?:from=|mount=\S*?\bfrom=)([^\s,]+)/g)].map(([, at]) => at)
      : [];
    for (const written of [from, ...copied]) {
      if (written !== undefined) images.push({ line, image: expand(unquoted(written), values) });
    }
    line += instruction.split("\v").length;
  }
  return images;
}

function unquoted(text: string): string {
  return text.replaceAll(/["']/g, "");
}

/** What is wrong with the image, as the end of a sentence that names it; nothing for one that is right or not Bun's. */
function faultIn(image: string, wanted: string): string | undefined {
  const read = IMAGE.exec(image);
  const tag = read?.[1] ?? "";
  if (read === null || tag === wanted || tag.startsWith(`${wanted}-`)) return undefined;
  const variant = /(?:alpine|slim|debian|distroless).*$/.exec(tag)?.[0];
  const cure = `packageManager names bun@${wanted}, which the checks ran on — write oven/bun:${wanted}${variant === undefined ? "" : `-${variant}`}`;
  if (tag === "") return `oven/bun with no version, and ${cure}`;
  return tag.includes("$")
    ? `oven/bun:${tag}, a version this repo does not write down, and ${cure}, or give the variable that default where the image is named`
    : `oven/bun:${tag}, and ${cure}`;
}

/** Where a value stands, whole and outside a comment: a parsed document has no lines, and a folded value no one line. */
function placesOf(text: string, value: string, name = ""): { line?: number }[] {
  const whole = new RegExp(`(?<![\\w./-])${RegExp.escape(value)}(?![\\w.:@-])`);
  const places = text.split("\n").flatMap((written, index) => {
    const line = written.replace(/(?:^|\s)#.*$/, "");
    return line.includes(name) && whole.test(line) ? [{ line: index + 1 }] : [];
  });
  return places.length === 0 ? [{}] : places;
}

/** YAML reads a bare `1.4` as a number. */
function scalar(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? `${value}` : undefined;
}

/** `args` as a map or as a list of `NAME=value`. A name alone passes what the building machine holds. */
function argumentsIn(args: unknown): Values {
  const pairs = isList(args)
    ? args.map((entry) => (scalar(entry) ?? "").split(/=(.*)/s))
    : Object.entries(record(args));
  return new Map(
    pairs.flatMap(([name = "", written]) => {
      const value = scalar(written);
      return value === undefined ? [] : [[name, value] as const];
    }),
  );
}

function servicesOf(document: unknown): ConfigObject[] {
  return Object.values(record(record(document)["services"])).map(record);
}

function composeBuild({ build }: ConfigObject, { file, text }: Source): Build[] {
  if (build === undefined) return [];
  const { context, dockerfile, args } =
    typeof build === "string" ? { context: build } : record(build);
  const path = join(dirname(file), scalar(context) ?? ".", scalar(dockerfile) ?? "Dockerfile");
  return [{ file, text, dockerfile: path, args: argumentsIn(args) }];
}

function commandsIn(document: unknown): string[] {
  const { jobs, runs } = record(document);
  return [...Object.values(record(jobs)), runs]
    .flatMap((job) => Object.values(record(record(job)["steps"])))
    .map((step) => record(step)["run"])
    .filter((run) => typeof run === "string")
    .map((run) => run.replaceAll("\\\n", " ").replace(/(?:^|\s)#.*$/gm, ""))
    .flatMap((run) => run.split(/[\n;|&]+/));
}

/** A `docker build` of the file or the folder it names, which is whichever word leads to a Dockerfile. */
function commandBuild(command: string, { file, text }: Source, known: Set<string>): Build[] {
  const words = (/\bdocker\s.*?\bbuild\s(.*)/.exec(command)?.[1] ?? "")
    .split(/[\s=]+/)
    .map(unquoted);
  const dockerfile = [...words, ...words.map((word) => `${word}/Dockerfile`)]
    .map((path) => join(path))
    .find((path) => known.has(path));
  const passed = unquoted(command).match(/(?<=^|\s|--build-arg=)\w+=\S*/g);
  return dockerfile === undefined ? [] : [{ file, text, dockerfile, args: argumentsIn(passed) }];
}

/** `wanted` is the version `packageManager` pins, or nothing where it pins none, which the contract reports itself. */
export async function checkBunImages(root: string, wanted: string | undefined): Promise<Problem[]> {
  if (wanted === undefined) return [];
  const read = async (names: readonly string[]) =>
    await parseEach(root, await repoFiles(root, names), "YAML");
  const [compose, workflows] = await Promise.all([read(COMPOSE_FILES), read(WORKFLOW_FILES)]);

  const composed = compose.read.flatMap((source) =>
    servicesOf(source.value).flatMap((service) => composeBuild(service, source)),
  );
  const named = composed
    .filter(({ dockerfile }) => !dockerfile.startsWith("../"))
    .map(({ dockerfile }) => `:(literal)${dockerfile}`);
  const files = await repoFiles(root, [...DOCKERFILES, ...named]);
  const known = new Set(files);
  const builds = [
    ...composed,
    ...workflows.read.flatMap((source) =>
      commandsIn(source.value).flatMap((command) => commandBuild(command, source, known)),
    ),
  ];

  // A workflow that will not parse is lint-workflows' to report.
  const problems: Problem[] = [...compose.problems];
  for (const file of files) {
    const text = await Bun.file(`${root}/${file}`).text();
    const passed = builds
      .filter(({ dockerfile }) => dockerfile === file)
      .map((build) => ({ build, images: imagesBuiltOn(text, build.args) }));
    for (const [at, { line, image }] of imagesBuiltOn(text, NONE).entries()) {
      const moved = passed.filter(({ images }) => images[at]?.image !== image);
      // A version with no default is graded where it is passed, if every build passes one.
      const given = image.includes("$") && passed.length > 0 && moved.length === passed.length;
      const fault = given ? undefined : faultIn(image, wanted);
      if (fault !== undefined) problems.push({ file, line, message: `names ${fault}` });
      for (const { build, images } of moved) {
        const built = images[at]?.image ?? "";
        const wrong = faultIn(built, wanted);
        if (wrong === undefined) continue;
        const [name, value] = [...build.args].find(([, arg]) =>
          built.includes(expand(arg, NONE)),
        ) ?? ["", ""];
        const message = `passes ${name}, so ${file}:${line} names ${wrong}`;
        problems.push({ file: build.file, ...placesOf(build.text, value, name)[0], message });
      }
    }
  }

  const documents = [
    ...compose.read.map(({ file, text, value }) => ({
      file,
      text,
      images: servicesOf(value).map(({ image }) => scalar(image) ?? ""),
    })),
    ...workflows.read.map(({ file, text, value }) => ({
      file,
      text,
      images: [
        ...imagesIn(value),
        ...referencesIn(value),
        ...commandsIn(value).flatMap((command) => command.split(/[\s"'`=,()]+/)),
      ],
    })),
  ];
  for (const { file, text, images } of documents) {
    for (const image of new Set(images)) {
      const fault = faultIn(expand(image, NONE), wanted);
      if (fault === undefined) continue;
      for (const place of placesOf(text, image)) {
        problems.push({ file, ...place, message: `names ${fault}` });
      }
    }
  }
  return problems;
}
