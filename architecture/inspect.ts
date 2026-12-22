/** One pass over a repository's files: each placed, read and judged. Whoever calls it says what the files are and what they hold. */
import { declarationsOf } from "./declarations.ts";
import { readDrizzle } from "./drizzle.ts";
import { factsOf, type ModuleFacts } from "./facts.ts";
import type { Judgement } from "./findings.ts";
import { graphOf, isSource, resolver } from "./imports.ts";
import { judge } from "./judge.ts";
import { type Architecture, mapErrors, placed, slashed } from "./map.ts";
import { readPrisma } from "./prisma.ts";
import { type Parser, Unable } from "./syntax.ts";
import type { Program, TableReading } from "./tables.ts";
import { Values } from "./values.ts";

export interface Repository {
  /** Every file git tracks, as a path from the repository's root. */
  readonly files: readonly string[];
  readonly read: (path: string) => string;
}

export function inspect(parser: Parser, map: Architecture, repository: Repository): Judgement {
  const files = repository.files.map(slashed);
  const all = new Set(files);
  const sources = files.filter(isSource);
  const { places, errors } = placed(map, sources);

  const judged = sources.filter((file) => {
    const place = places.get(file);
    return place !== undefined && place.in !== "test" && place.in !== "outside";
  });
  const texts = new Map(judged.map((file) => [file, repository.read(file)]));
  const text = (file: string): string => texts.get(file) ?? "";
  const modules = new Map<string, ModuleFacts>();
  const unparsed: string[] = [];
  for (const file of judged) {
    const program = parser.parse(file, text(file));
    if (program === undefined) unparsed.push(file);
    else modules.set(file, factsOf(parser, program, text(file)));
  }

  const read = (path: string): string | undefined =>
    all.has(path) ? repository.read(path) : undefined;
  const resolve = resolver(parser, slashed(map.tsconfig ?? "tsconfig.json"), all, read);
  const graph = graphOf(modules, resolve);
  const values = new Values(parser, resolve, (file) => texts.get(file));
  const tables = readTables(map, files, repository, {
    values,
    graph,
    files: [...modules.keys()],
    text,
    helpers: map.tables?.helpers ?? [],
    sql: map.tables?.sql ?? [],
  });
  const stores = new Map(
    judged.flatMap((file) => {
      const place = places.get(file);
      if (tables === undefined || place?.in !== "subject" || place.part !== "store") return [];
      const module = values.module(file);
      if (module === undefined) return [];
      const fileOf = values.fileOf.bind(values);
      return [[file, declarationsOf(parser, module, fileOf)] as const];
    }),
  );
  const judgement = judge({ map, places, modules, graph, tables, stores, unparsed });
  return {
    ...judgement,
    errors: [...mapErrors(map, files), ...errors, ...judgement.errors],
  };
}

function readTables(
  { tables }: Architecture,
  files: readonly string[],
  repository: Repository,
  program: Program,
): TableReading | undefined {
  if (tables === undefined) return undefined;
  if (tables.reader === "drizzle") return readDrizzle(program);
  const at = slashed(tables.schema ?? "prisma/schema.prisma");
  const held = files.filter(
    (file) =>
      file === at || (file.startsWith(`${at.replace(/\/$/, "")}/`) && file.endsWith(".prisma")),
  );
  if (held.length === 0) {
    throw new Unable(
      `the map reads Prisma's models from ${at}, and git tracks no such file: name the schema in \`tables.schema\``,
    );
  }
  return readPrisma({ ...program, schema: held.map((file) => repository.read(file)).join("\n") });
}
