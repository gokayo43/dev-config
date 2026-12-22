/** One pass over a repository's files: each placed, read and judged. Whoever calls it says what the files are and what they hold. */
import { declarationsOf } from "./architecture-declarations.ts";
import { readDrizzle } from "./architecture-drizzle.ts";
import { factsOf, graphOf, isSource, type ModuleFacts, resolver } from "./architecture-imports.ts";
import { judge, type Judgement } from "./architecture-judge.ts";
import { type Architecture, mapErrors, placed, slashed } from "./architecture-map.ts";
import { readPrisma } from "./architecture-prisma.ts";
import { type Parser, Unable } from "./architecture-syntax.ts";
import type { TableReading } from "./architecture-tables.ts";
import { Values } from "./architecture-values.ts";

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
  program: Parameters<typeof readDrizzle>[0],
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
