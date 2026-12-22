/**
 * The rules, judged over what the readers found: which file may import which,
 * what a run-time chain may reach, and who may write and read each table.
 * Nothing here opens a file.
 */
import { declaredAs, type Declaration, writersAmong } from "./declarations.ts";
import type { Edge, Graph, ModuleFacts, PackageEdge } from "./imports.ts";
import {
  type Architecture,
  type MapError,
  matcher,
  type Part as SubjectPart,
  type Place,
  slashed,
  type Target,
} from "./map.ts";
import type { Stopped, TableReading, TableUse } from "./tables.ts";
import { chains, circles, grouped, reaching } from "./walks.ts";

export const RULES = [
  "order",
  "front",
  "layer",
  "pure",
  "door",
  "base",
  "wiring",
  "pages",
  "circle",
  "reserved",
  "unreachable",
  "write",
  "read",
  "lent",
  "unread",
] as const;
export type Rule = (typeof RULES)[number];

/** One thing the check refuses. */
export interface Finding {
  readonly rule: Rule;
  readonly from: string;
  /** What `from` imports, reads or writes: a file, a package, a table, or the text a reader stopped at. */
  readonly to: string;
  readonly line?: number;
  readonly why: string;
  /** What to do about it. */
  readonly fix: string;
}

/** A table a subject hands to the others, and how many of them read it. */
export interface HandOut {
  readonly subject: string;
  readonly table: string;
  readonly readers: number;
}

export interface Facts {
  readonly map: Architecture;
  readonly places: ReadonlyMap<string, Place>;
  readonly modules: ReadonlyMap<string, ModuleFacts>;
  readonly graph: Graph;
  readonly tables: TableReading | undefined;
  /** What each file of a cut subject's store declares. */
  readonly stores: ReadonlyMap<string, readonly Declaration[]>;
  /** Each file no syntax tree could be read of. */
  readonly unparsed: readonly string[];
}

export interface Judgement {
  readonly findings: readonly Finding[];
  readonly errors: readonly MapError[];
  readonly handedOut: readonly HandOut[];
}

export function judge(facts: Facts): Judgement {
  const imports = judgeImports(facts);
  const tables = judgeTables(facts);
  const findings = new Map<string, Finding>();
  for (const finding of [
    ...imports.findings,
    ...judgePure(facts),
    ...judgeCircles(facts),
    ...judgeReserved(facts),
    ...judgeUnreachable(facts),
    ...judgeReading(facts),
    ...tables.findings,
    ...judgeDoors(facts),
  ]) {
    const key = `${finding.rule} ${finding.from} -> ${finding.to}`;
    if (!findings.has(key)) findings.set(key, finding);
  }
  return {
    findings: [...findings.values()],
    errors: [...imports.errors, ...deadDirectives(facts), ...tables.errors],
    handedOut: tables.handedOut,
  };
}

// --- one import at a time ---

const LAYERS_BELOW: Readonly<Record<SubjectPart, readonly SubjectPart[]>> = {
  doors: ["doors", "steps", "store", "client", "rules", "tables", "model"],
  steps: ["steps", "store", "client", "rules", "tables", "model"],
  store: ["store", "rules", "tables", "model"],
  client: ["client", "rules", "tables", "model"],
  rules: ["rules", "tables", "model"],
  tables: ["tables", "model"],
  model: ["model"],
  screens: ["screens", "rules", "model"],
  index: ["index", "steps", "store", "client", "rules", "tables", "model"],
  server: ["server", "index", "steps", "store", "client", "rules", "tables", "model"],
};

type Refusal = Pick<Finding, "rule" | "why" | "fix">;

function judgeImports({ map, places, graph }: Facts): {
  findings: Finding[];
  errors: MapError[];
} {
  const findings: Finding[] = [];
  const joints = (map.joints ?? []).map(({ file, may }) => ({
    file: slashed(file),
    may,
    lifts: matcher([may]),
    used: false,
  }));
  for (const edge of graph.edges) {
    const from = places.get(edge.from);
    const to = places.get(edge.to);
    if (from === undefined || to === undefined || to.in === "test" || to.in === "outside") continue;
    for (const refusal of refusalsOf(map, from, to, edge)) {
      const lifting =
        refusal.rule === "base"
          ? joints.filter(({ file, lifts }) => file === edge.from && lifts(edge.to))
          : [];
      for (const joint of lifting) joint.used = true;
      if (lifting.length > 0) continue;
      findings.push({ ...refusal, from: edge.from, to: edge.to, line: edge.line });
    }
  }
  return {
    findings,
    errors: joints
      .filter(({ used }) => !used)
      .map(({ file, may }) => ({
        file,
        message: `the joint of \`${file}\` with \`${may}\` lifts nothing: a joint is a file of the base with an import the base may not have, so take it out of \`joints\``,
      })),
  };
}

function refusalsOf(map: Architecture, from: Place, to: Place, edge: Edge): Refusal[] {
  if (from.in === "base") {
    if (to.in === "base") return [];
    return [
      {
        rule: "base",
        why: `the base imports ${named(to)}, and the base is what everything else stands on`,
        fix: "hand the base what it needs as an argument, or move the file that needs it out of the base",
      },
    ];
  }
  if (from.in === "wiring") return [];
  if (to.in === "wiring") {
    return [
      {
        rule: "wiring",
        why: "only the wiring imports the wiring, which puts the subjects together and is known to none of them",
        fix: "take what is needed from the file the wiring takes it from, or have the wiring hand it over",
      },
    ];
  }
  if (to.in === "pages") {
    return from.in === "pages"
      ? []
      : [
          {
            rule: "pages",
            why: "a page is imported by pages and the wiring alone",
            fix: "move what both need out of the page, into the subject it belongs to",
          },
        ];
  }
  if (to.in !== "subject") return [];
  if (from.in === "subject" && from.subject === to.subject) return inside(from, to, edge);
  return across(map, from, to);
}

const named = (place: Place): string =>
  place.in === "subject" ? `the subject ${place.subject}` : `the ${place.in}`;

type InSubject = Extract<Place, { in: "subject" }>;

/** An import between two files of one subject. */
function inside(from: InSubject, to: InSubject, edge: Edge): Refusal[] {
  if (from.part === undefined || to.part === undefined) return [];
  if (to.part === "doors" && from.part !== "doors") return [door(to)];
  if (from.part === "rules" && to.part === "tables" && edge.runtime) {
    return [
      {
        rule: "layer",
        why: "rules take only types of tables, so that a rule is called without a database",
        fix: "write the import as `import type`, or hand the rule the value it needs",
      },
    ];
  }
  if (LAYERS_BELOW[from.part].includes(to.part)) return [];
  const below = LAYERS_BELOW[from.part].filter((part) => part !== from.part);
  return [
    {
      rule: "layer",
      why: `${from.part} may use ${below.length === 0 ? "nothing but itself" : below.join(", ")} of its own subject, and this is ${to.part}`,
      fix: "move the code to the layer that may use it, or have the layer above fetch the value and hand it down",
    },
  ];
}

const door = (to: InSubject): Refusal => ({
  rule: "door",
  why: `a door of ${to.subject} is imported by the wiring and by its other doors alone`,
  fix: "call the step the door calls, through the subject's front where the caller is another subject",
});

/** An import that lands in another subject. */
function across(map: Architecture, from: Place, to: InSubject): Refusal[] {
  const refusals: Refusal[] = [];
  if (from.in === "subject" && map.subjects[from.subject]?.uses.includes(to.subject) !== true) {
    refusals.push({
      rule: "order",
      why: `the subject ${from.subject} does not name ${to.subject} in its \`uses\``,
      fix: `leave ${to.subject} out of ${from.subject}, or add it to \`uses\` where that is the direction the two were meant to have`,
    });
  }
  if (to.part === "doors") return [...refusals, door(to)];
  if (!to.open) {
    refusals.push({
      rule: "front",
      why: `this file is no front of ${to.subject}`,
      fix: `import it from ${to.subject}'s front, and have the front hand it out where it does not yet`,
    });
  } else if (
    to.part === "screens" &&
    from.in === "subject" &&
    from.part !== undefined &&
    from.part !== "screens"
  ) {
    refusals.push({
      rule: "front",
      why: `the screens of ${to.subject} are for pages and for other subjects' screens, and this is ${from.part}`,
      fix: "import it in screens, or take what is no component from the subject's index or server",
    });
  }
  return refusals;
}

// --- pure ---

const REACHES_OUT: ReadonlySet<SubjectPart> = new Set(["doors", "steps", "store", "client"]);

function judgePure(facts: Facts): Finding[] {
  const isPure = (file: string): boolean => {
    const place = facts.places.get(file);
    return place?.in === "subject" && (place.part === "rules" || place.part === "model");
  };
  return [
    ...[...facts.modules].flatMap(([from, { clock }]) =>
      (isPure(from) ? clock : []).map(({ text, line }) => ({
        rule: "pure" as const,
        from,
        to: text,
        line,
        why: "a rule answers the same for the same facts, and this reads the clock or chance",
        fix: "take the time or the drawn value as an argument",
      })),
    ),
    ...[...reservedImports(facts.map, facts.graph)]
      .filter(({ from }) => isPure(from))
      .map(({ target, from, to, line }) => ({
        rule: "pure" as const,
        from,
        to,
        line,
        why: `a rule reads nothing, and \`${spelled(target)}\` is reserved: ${target.why}`,
        fix: "have a step fetch the value and hand it to the rule",
      })),
    ...facts.graph.edges
      .filter(({ from, runtime }) => runtime && isPure(from))
      .flatMap((edge) => namesReachingOut(facts, edge)),
  ];
}

/** A name a file takes of another as a value: `taken` as that one hands it out, `name` as `file` declares it. */
interface Taken {
  readonly taken: string;
  readonly name: string;
  readonly file: string;
}

function valuesTaken(graph: Graph, edge: Edge): Taken[] {
  return edge.names
    .filter(({ runtime }) => runtime)
    .flatMap(({ name: taken }) =>
      declaredAs(graph, edge.to, taken).map((declared) => ({
        ...declared,
        taken: taken === "*" ? declared.name : taken,
      })),
    );
}

/** The names a rule takes from another subject's front that are declared where that subject reaches out. */
function namesReachingOut({ places, graph }: Facts, edge: Edge): Finding[] {
  const from = places.get(edge.from);
  const to = places.get(edge.to);
  if (from?.in !== "subject" || to?.in !== "subject" || to.subject === from.subject) return [];
  return valuesTaken(graph, edge).flatMap(({ taken, file }): Finding[] => {
    const place = places.get(file);
    if (place?.in !== "subject" || place.part === undefined) return [];
    if (!REACHES_OUT.has(place.part)) return [];
    return [
      {
        rule: "pure",
        from: edge.from,
        to: edge.to,
        line: edge.line,
        why: `a rule reads nothing, and \`${taken}\` is declared in ${file}, in ${place.part} of ${place.subject}`,
        fix: "have a step call it and hand the rule the answer",
      },
    ];
  });
}

// --- reserved ---

type Reserved = NonNullable<Architecture["reserved"]>[number];

const spelled = (target: Target): string =>
  slashed("file" in target ? target.file : target.package);

/** Whether a package as it is imported is the one a target names, or a part of it. */
function isPackage(target: string, imported: string): boolean {
  if (target === "node:*") return imported.startsWith("node:");
  return imported === target || imported.startsWith(`${target}/`) || imported === `node:${target}`;
}

function* reservedImports(
  map: Architecture,
  graph: Graph,
): Generator<{ target: Reserved; from: string; to: string; line: number }> {
  for (const target of map.reserved ?? []) {
    const edges: readonly (Edge | PackageEdge)[] = "file" in target ? graph.edges : graph.packages;
    const isTarget = matcher("file" in target ? [target.file] : []);
    for (const edge of edges) {
      if (!edge.runtime) continue;
      const to = "to" in edge ? edge.to : edge.package;
      const meets = "file" in target ? isTarget(to) : isPackage(target.package, to);
      if (meets) yield { target, from: edge.from, to, line: edge.line };
    }
  }
}

function judgeReserved({ map, places, graph }: Facts): Finding[] {
  const allowed = new Map((map.reserved ?? []).map((target) => [target, matcher(target.by)]));
  const findings: Finding[] = [];
  for (const { target, from, to, line } of reservedImports(map, graph)) {
    if (allowed.get(target)?.(from) === true || isJudgedNeitherWay(places.get(to))) continue;
    findings.push({
      rule: "reserved",
      from,
      to,
      line,
      why: `only ${target.by.map((each) => `\`${each}\``).join(", ")} may import this as a value: ${target.why}`,
      fix: "take what is needed from one of those files, or import the type alone",
    });
  }
  return findings;
}

const isJudgedNeitherWay = (place: Place | undefined): boolean =>
  place?.in === "test" || place?.in === "outside";

// --- the two walks ---

function linksOf({ graph, places }: Facts): Map<string, string[]> {
  return grouped(
    graph.edges.filter(({ to, runtime }) => runtime && !isJudgedNeitherWay(places.get(to))),
    ({ from }) => from,
    ({ to }) => to,
  );
}

function judgeCircles(facts: Facts): Finding[] {
  const circle = circles(linksOf(facts));
  return facts.graph.edges
    .filter(
      ({ from, to, runtime }) => runtime && circle.has(from) && circle.get(from) === circle.get(to),
    )
    .map(({ from, to, line }) => ({
      rule: "circle" as const,
      from,
      to,
      line,
      why: "each of these two files loads the other, straight or through others",
      fix: "move what both need into a file neither imports back, or hand it over as an argument",
    }));
}

function startsOf(
  { modules }: Facts,
  from: NonNullable<Architecture["unreachable"]>[number]["from"],
): string[] {
  const files = [...modules.keys()];
  return "files" in from
    ? files.filter(matcher(from.files))
    : files.filter((file) => modules.get(file)?.directives.includes(from.directive));
}

function judgeUnreachable(facts: Facts): Finding[] {
  const { map, graph } = facts;
  if ((map.unreachable ?? []).length === 0) return [];
  const links = linksOf(facts);
  for (const { from, package: name, runtime } of graph.packages) {
    if (!runtime) continue;
    const known = links.get(from);
    if (known === undefined) links.set(from, [name]);
    else known.push(name);
  }
  const packages = [...new Set(graph.packages.map(({ package: name }) => name))];
  const files = [...facts.modules.keys()];
  return (map.unreachable ?? []).flatMap(({ from, to, why }) => {
    const targets = new Set(
      to.flatMap((target) =>
        "file" in target
          ? files.filter(matcher([target.file]))
          : packages.filter((name) => isPackage(target.package, name)),
      ),
    );
    const within = reaching(links, targets);
    return startsOf(facts, from).flatMap((start) =>
      chains(links, start, targets, within).map((chain): Finding => {
        const line = graph.edges.find((edge) => edge.from === start && edge.to === chain[1])?.line;
        return {
          rule: "unreachable",
          from: start,
          to: chain.at(-1) ?? start,
          ...(line === undefined ? {} : { line }),
          why: `${why}; it is reached by ${chain.join(" -> ")}`,
          fix: "break the chain at the import that does not belong in it, or take its type alone",
        };
      }),
    );
  });
}

function deadDirectives(facts: Facts): MapError[] {
  return (facts.map.unreachable ?? []).flatMap(({ from }) =>
    "directive" in from && startsOf(facts, from).length === 0
      ? [
          {
            message: `\`unreachable\` starts at the files with the directive "${from.directive}", and no file has it: correct it or take it out`,
          },
        ]
      : [],
  );
}

// --- what could not be read ---

const unread = ({ from, line, text }: Stopped, why: string, fix: string): Finding => ({
  rule: "unread",
  from,
  to: text,
  line,
  why,
  fix,
});

function judgeReading({ places, modules, graph, unparsed }: Facts): Finding[] {
  return [
    ...unparsed.map((from) =>
      unread(
        { from, line: 1, text: "the whole file" },
        "this file does not parse, so nothing in it was judged",
        "correct its syntax",
      ),
    ),
    ...graph.missing.map((each) =>
      unread(
        each,
        "this import lands on no file git tracks, so what it brings in was not judged",
        "correct the path, or add the file to git",
      ),
    ),
    ...[...modules].flatMap(([from, { computed }]) =>
      computed.map((each) =>
        unread(
          { from, ...each },
          "the module this loads is worked out as the program runs, so it was not judged",
          "write the module's path as plain text, one import for each",
        ),
      ),
    ),
    ...graph.edges
      .filter(({ to }) => places.get(to)?.in === "outside")
      .map(({ from, to, line }) =>
        unread(
          { from, line, text: to },
          "this file is `outside` in the map, so what it brings in was not judged",
          "give the file a place in the map, or do without the import",
        ),
      ),
  ];
}

// --- tables ---

const BASE = Symbol("base");
type Owner = string | typeof BASE;

function ownersOf(
  map: Architecture,
  tables: ReadonlySet<string>,
): {
  owners: Map<string, Owner>;
  errors: MapError[];
} {
  const owners = new Map<string, Owner>();
  const errors: MapError[] = [];
  const spell = (owner: Owner): string => (owner === BASE ? "the base" : `the subject ${owner}`);
  const own = (owner: Owner, names: readonly string[] = []): void => {
    for (const name of names) {
      const known = owners.get(name);
      if (known !== undefined) {
        errors.push({
          message: `the table ${name} is owned by ${spell(known)} and by ${spell(owner)}: leave it with one`,
        });
      } else if (tables.has(name)) owners.set(name, owner);
      else {
        errors.push({
          message: `${spell(owner)} owns the table ${name}, which the program does not declare: correct the name or take it out`,
        });
      }
    }
  };
  own(BASE, map.tables?.base);
  for (const [name, { tables: owned }] of Object.entries(map.subjects)) own(name, owned);
  for (const table of tables) {
    if (!owners.has(table)) {
      errors.push({
        message: `the table ${table} has no owner: name it in the \`tables\` of the subject that writes it`,
      });
    }
  }
  return { owners, errors };
}

function judgeTables({ map, places, tables }: Facts): Judgement {
  if (tables === undefined) {
    const owning = Object.entries(map.subjects).filter(
      ([, each]) => (each.tables ?? []).length > 0,
    );
    return {
      findings: [],
      handedOut: [],
      errors: owning.map(([name]) => ({
        message: `the subject ${name} owns tables and the map names no reader for them: add \`tables: { reader: "drizzle" }\` or \`"prisma"\``,
      })),
    };
  }
  const { owners, errors } = ownersOf(map, tables.tables);
  const fronts = frontsOf(map, places);
  const lent = new Map<string, { readonly front: string; readonly table: string }[]>();
  for (const [subject, files] of fronts) {
    lent.set(
      subject,
      files.flatMap((front) =>
        [...tables.handsOut(front)]
          .filter((table) => owners.get(table) === subject)
          .map((table) => ({ front, table })),
      ),
    );
  }
  const findings = tables.uses.flatMap((use): Finding[] => {
    const owner = owners.get(use.table);
    if (owner === undefined || use.does === "key") return [];
    const place = places.get(use.from);
    return use.does === "write"
      ? judgeWrite(map, owner, place, use)
      : judgeRead(owner, place, use, {
          handsOut: (lent.get(String(owner)) ?? []).some(({ table }) => table === use.table),
          isFront: (file) => typeof owner === "string" && (fronts.get(owner) ?? []).includes(file),
          isByPiece: map.tables?.reader === "prisma",
        });
  });

  const users = new Map<string, Set<string>>();
  for (const { from, table, does } of tables.uses) {
    const place = places.get(from);
    const user = place?.in === "subject" ? place.subject : (place?.in ?? "");
    if (does === "write" || user === owners.get(table)) continue;
    const known = users.get(table) ?? new Set();
    users.set(table, known.add(user));
  }
  const handedOut = [...lent].flatMap(([subject, each]) =>
    [...new Set(each.map(({ table }) => table))].map((table) => ({
      subject,
      table,
      readers: users.get(table)?.size ?? 0,
    })),
  );
  for (const each of [...lent.values()].flat()) {
    if (users.has(each.table)) continue;
    findings.push({
      rule: "lent",
      from: each.front,
      to: each.table,
      why: "this front hands the table out, and no other subject reads it or points a foreign key at it",
      fix: "take it out of the front",
    });
  }
  const stopped = judgeHandlers(map, tables.unread);
  return {
    findings: [...findings, ...stopped.findings],
    handedOut,
    errors: [...errors, ...stopped.errors],
  };
}

/** The files each subject hands things out by. An uncut subject that names none hands out no table, though every file of it is open to an import. */
function frontsOf(map: Architecture, places: ReadonlyMap<string, Place>): Map<string, string[]> {
  return grouped(
    [...places].flatMap(([file, place]) => {
      if (place.in !== "subject" || !place.open) return [];
      const isNamed = place.part !== undefined || map.subjects[place.subject]?.fronts !== undefined;
      return isNamed ? [{ file, subject: place.subject }] : [];
    }),
    ({ subject }) => subject,
    ({ file }) => file,
  );
}

const isOwner = (owner: Owner, place: Place | undefined): boolean =>
  owner === BASE ? place?.in === "base" : place?.in === "subject" && place.subject === owner;

function judgeWrite(
  map: Architecture,
  owner: Owner,
  place: Place | undefined,
  { from, table, line }: TableUse,
): Finding[] {
  const by = owner === BASE ? "the base" : owner;
  if (!isOwner(owner, place)) {
    return [
      {
        rule: "write",
        from,
        to: table,
        line,
        why: `the table ${table} is ${by}'s, and a table is written by its owner alone`,
        fix: `call a step of ${by} that makes this change, and add the step where there is none`,
      },
    ];
  }
  const cut = typeof owner === "string" && map.subjects[owner]?.uncut !== true;
  if (!cut || (place?.in === "subject" && place.part === "store")) return [];
  return [
    {
      rule: "write",
      from,
      to: table,
      line,
      why: `the table ${table} is written in the store of ${by} alone, and this file is not in it`,
      fix: "move the statement into the subject's store and call it from here",
    },
  ];
}

/** The names a door takes that its own subject's store writes a table by. */
function judgeDoors({ places, graph, tables, stores }: Facts): Finding[] {
  const storeOf = (file: string): string | undefined => {
    const place = places.get(file);
    return place?.in === "subject" && place.part === "store" ? place.subject : undefined;
  };
  const files = grouped(
    stores,
    ([file]) => storeOf(file) ?? "",
    (each) => each,
  );
  const writers = new Map(
    [...files].map(([subject, declared]) => [
      subject,
      writersAmong(new Map(declared), tables?.uses ?? [], graph),
    ]),
  );
  return graph.edges.flatMap((edge) => {
    const by = places.get(edge.from);
    if (by?.in !== "subject" || by.part !== "doors") return [];
    return valuesTaken(graph, edge).flatMap(({ name, file }): Finding[] => {
      if (storeOf(file) !== by.subject) return [];
      const chain = writers.get(by.subject)?.(file, name);
      if (chain === undefined) return [];
      return [
        {
          rule: "write",
          from: edge.from,
          to: file,
          line: edge.line,
          why: `a door reads its store and never writes through it, and \`${name}\` writes a table${chain.length > 1 ? `, by ${chain.join(" -> ")}` : ""}`,
          fix: `call a step of ${by.subject} that makes this change, so that every way in takes the same one, and add the step where there is none`,
        },
      ];
    });
  });
}

interface Lending {
  readonly handsOut: boolean;
  readonly isFront: (file: string) => boolean;
  readonly isByPiece: boolean;
}

function judgeRead(
  owner: Owner,
  place: Place | undefined,
  use: TableUse,
  { handsOut, isFront, isByPiece }: Lending,
): Finding[] {
  if (owner === BASE || isOwner(owner, place)) return [];
  const { from, table, line } = use;
  const refuse = (why: string, fix: string): Finding[] => [
    { rule: "read", from, to: table, line, why, fix },
  ];
  const by = owner;
  if (!isByPiece) {
    return handsOut
      ? []
      : refuse(
          `the table ${table} is ${by}'s, and its front does not hand the table out`,
          `call a read of ${by}, or have its front export the table where a join needs it`,
        );
  }
  const parts = use.parts ?? [];
  const byHand = parts.flatMap((part) => ("byHand" in part ? [part.byHand] : []));
  const foreign = parts.some((part) => "piece" in part && !isFront(part.piece));
  if (parts.length > 0 && byHand.length === 0 && !foreign) return [];
  const why =
    parts.length === 0
      ? "this read takes no named piece of it"
      : byHand.length > 0
        ? `${[...new Set(byHand)].map((each) => `\`${each}\``).join(" and ")} is written here`
        : "the piece it takes is not imported from that front";
  return refuse(
    `the table ${table} is ${by}'s, and is read with the pieces its front hands out; ${why}`,
    `call a read of ${by}, or have its front export the select, include, where or orderBy this needs, typed as Prisma's`,
  );
}

function judgeHandlers(
  map: Architecture,
  stopped: readonly Stopped[],
): { findings: Finding[]; errors: MapError[] } {
  const handlers = (map.tables?.handlers ?? []).flatMap(({ paths }) =>
    paths.map((path) => ({ path, handles: matcher([path]) })),
  );
  return {
    findings: stopped
      .filter(({ from }) => !handlers.some(({ handles }) => handles(from)))
      .map((each) =>
        unread(
          each,
          "the check cannot tell which table this is about, or what is done to it",
          "name the table where it is used; a function that is handed a table belongs in the map's `helpers`, a file that works on any table in its `handlers`",
        ),
      ),
    errors: handlers
      .filter(({ handles }) => !stopped.some(({ from }) => handles(from)))
      .map(({ path }) => ({
        message: `\`${path}\` in tables.handlers holds nothing the check could not follow: take it out`,
      })),
  };
}
