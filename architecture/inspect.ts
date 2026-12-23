/** One pass over a repository's files: each placed, read and judged. Whoever calls it says what the files are and what they hold. */
import { declarationsOf } from "./declarations.ts";
import { readDrizzle } from "./drizzle.ts";
import { type Module, type ModuleFacts, opened } from "./facts.ts";
import type { Judgement } from "./findings.ts";
import { graphOf, isSource, resolver } from "./imports.ts";
import { judge } from "./judge.ts";
import { type Architecture, mapErrors, placed, slashed } from "./map.ts";
import { readPrisma } from "./prisma.ts";
import { type Parser, Unable } from "./syntax.ts";
import type { Program, TableReading } from "./tables.ts";
import { Values } from "./values.ts";
import type { Steps } from "./walk.ts";

export interface Repository {
  /** Every file git tracks, as a path from the repository's root. */
  readonly files: readonly string[];
  readonly read: (path: string) => string;
}

/** What the check refuses, and the steps its walks over values took to say so. */
export function inspect(
  parser: Parser,
  map: Architecture,
  repository: Repository,
): Judgement & { readonly steps: number } {
  const files = repository.files.map(slashed);
  const all = new Set(files);
  const sources = files.filter(isSource);
  const { places, errors } = placed(map, sources);

  const judged = sources.filter((file) => {
    const place = places.get(file);
    return place !== undefined && place.in !== "test" && place.in !== "outside";
  });
  const texts = new Map(judged.map((file) => [file, repository.read(file)]));
  const modules = new Map<string, ModuleFacts>();
  const unparsed: string[] = [];
  const held = new Map<string, Module>();
  const steps: Steps = { taken: 0 };
  for (const [file, text] of texts) {
    const found = opened(parser, file, text, steps);
    if (found === undefined) {
      unparsed.push(file);
      continue;
    }
    modules.set(file, found.facts);
    held.set(file, found.module);
  }

  const read = (path: string): string | undefined =>
    all.has(path) ? repository.read(path) : undefined;
  const resolve = resolver(parser, slashed(map.tsconfig ?? "tsconfig.json"), all, read);
  const graph = graphOf(modules, resolve);
  const values = new Values(parser, graph, steps, (file) => held.get(file));
  const tables = readTables(map, files, repository, {
    values,
    facts: modules,
    helpers: map.tables?.helpers ?? [],
    sql: map.tables?.sql ?? [],
  });
  const stores = new Map(
    judged.flatMap((file) => {
      const place = places.get(file);
      if (tables === undefined || place?.in !== "subject" || place.part !== "store") return [];
      const module = held.get(file);
      return module === undefined ? [] : [[file, declarationsOf(parser, module)] as const];
    }),
  );
  const judgement = judge({ map, places, modules, graph, tables, stores, unparsed });
  return {
    ...judgement,
    steps: steps.taken,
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
