/** Which database's libraries a program uses, and which of them the SQL of one file is written for. */
import type { ModuleFacts } from "./facts.ts";
import type { Graph } from "./imports.ts";
import { LIBRARIES, type Library, ON_MYSQL } from "./libraries.ts";
import { grouped, reaching } from "./walks.ts";

export interface Spoken {
  /** Those it names anywhere; MySQL's where it names none. */
  readonly all: readonly Library[];
  /** Which of them the SQL of a file may be written for, once its tables are known. */
  readonly within: (tables: Declared) => (file: string) => readonly Library[];
}

/** By which library's call each table is declared, and which tables each file handles. */
interface Declared {
  readonly by: ReadonlyMap<string, ReadonlySet<Library>>;
  readonly in: ReadonlyMap<string, ReadonlySet<string>>;
}

export function spokenIn(
  facts: ReadonlyMap<string, ModuleFacts>,
  { edges }: Pick<Graph, "edges">,
): Spoken {
  const isNamed = ({ packages, tables, makers }: Library): boolean =>
    [...facts.values()].some(
      ({ written, words }) =>
        written.some(({ specifier }) => packages.test(specifier)) ||
        [...tables, ...makers].some((name) => words.has(name)),
    );
  const named = LIBRARIES.filter(isNamed);
  const all = named.length > 0 ? named : [ON_MYSQL];
  if (all.length === 1) return { all, within: () => () => all };

  const links = grouped(
    edges.filter(({ runtime }) => runtime),
    ({ from }) => from,
    ({ to }) => to,
  );
  /** The files that load each library as they run, by themselves or by another. */
  const loading = LIBRARIES.map((library) => ({
    library,
    files: reaching(
      links,
      [...facts]
        .filter(([, { written }]) =>
          written.some(({ specifier, runtime }) => runtime && library.packages.test(specifier)),
        )
        .map(([file]) => file),
    ),
  }));
  const loaded = (holds: (files: ReadonlySet<string>) => boolean): Set<Library> =>
    new Set(loading.filter(({ files }) => holds(files)).map(({ library }) => library));
  return {
    all,
    within: (tables) => {
      const declaring = (names: Iterable<string>): Set<Library> =>
        new Set([...names].flatMap((name) => [...(tables.by.get(name) ?? [])]));
      const ofProgram = [declaring(tables.by.keys()), loaded(({ size }) => size > 0)];
      const known = new Map<string, readonly Library[]>();
      return (file) => {
        const before = known.get(file);
        if (before !== undefined) return before;
        // The nearest fact that says one of them: the tables the file handles, what it loads, the program's tables, what any file loads.
        const told = [
          declaring(tables.in.get(file) ?? []),
          loaded((files) => files.has(file)),
          ...ofProgram,
        ].find(({ size }) => size === 1);
        const libraries = told === undefined ? all : [...told];
        known.set(file, libraries);
        return libraries;
      };
    },
  };
}
