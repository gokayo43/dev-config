/**
 * Which file may import which, and what a chain of imports may reach at run
 * time. Nothing here opens a file.
 */
import { must, nth } from "../narrowing.ts";
import { valuesTaken } from "./declarations.ts";
import { type Facts, type Finding, unread } from "./findings.ts";
import { type Edge, type Graph, type PackageEdge, packageName } from "./imports.ts";
import {
  type Architecture,
  type Files,
  type MapError,
  matcher,
  type Part,
  type Place,
  slashed,
  type Target,
} from "./map.ts";
import { chains, circles, grouped, type Links, reaching } from "./walks.ts";

export function importRules(facts: Facts): { findings: Finding[]; errors: MapError[] } {
  const { findings, errors } = judgeImports(facts);
  return {
    findings: [
      ...findings,
      ...judgePure(facts),
      ...judgeCircles(facts),
      ...judgeReserved(facts),
      ...judgeUnreachable(facts),
      ...judgeReading(facts),
    ],
    errors: [...errors, ...deadStarts(facts), ...deadEnds(facts)],
  };
}

const LAYERS_BELOW: Readonly<Record<Part, readonly Part[]>> = {
  doors: ["doors", "steps", "store", "client", "rules", "tables", "model"],
  steps: ["steps", "store", "client", "rules", "tables", "model"],
  store: ["store", "rules", "tables", "model"],
  client: ["client", "rules", "tables", "model"],
  rules: ["rules", "tables", "model"],
  tables: ["tables", "model"],
  model: ["model"],
  queries: ["queries", "doors", "rules", "model"],
  screens: ["screens", "queries", "rules", "model"],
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
  if (to.part === "doors" && !LAYERS_BELOW[from.part].includes("doors")) {
    return [door(from, to)];
  }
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

/** The parts a browser loads. */
const IN_BROWSER: ReadonlySet<Part> = new Set(["screens", "queries"]);

function door(from: Place, to: InSubject): Refusal {
  const asks =
    from.in === "pages" ||
    (from.in === "subject" && from.part !== undefined && IN_BROWSER.has(from.part));
  return {
    rule: "door",
    why: `a door of ${to.subject} is imported by the wiring, its other doors and its queries alone`,
    fix: asks
      ? `ask through the queries of ${to.subject}, and have them call this door where they do not yet`
      : "call the step the door calls, through the subject's front where the caller is another subject",
  };
}

/** The fronts a browser loads, each with the parts of another subject that may import it. */
const BROWSER_FRONTS: ReadonlyMap<Part, ReadonlySet<Part>> = new Map([
  ["screens", new Set<Part>(["screens"])],
  ["queries", new Set<Part>(["queries", "screens"])],
]);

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
  if (to.part === "doors") return [...refusals, door(from, to)];
  if (!to.open) {
    refusals.push({
      rule: "front",
      why: `this file is no front of ${to.subject}`,
      fix: `import it from ${to.subject}'s front, and have the front hand it out where it does not yet`,
    });
  } else if (from.in === "subject" && from.part !== undefined && to.part !== undefined) {
    const { part } = to;
    const readers = BROWSER_FRONTS.get(part);
    if (readers !== undefined && !readers.has(from.part)) {
      refusals.push({
        rule: "front",
        why: `the ${part} of ${to.subject} are for pages and for other subjects' ${[...readers].join(" and ")}, and this is ${from.part}`,
        fix: `import it there, or take what is ${part === "screens" ? "no component" : "no question to the server"} from the subject's index or server`,
      });
    }
  }
  return refusals;
}

// --- pure ---

const REACHES_OUT: ReadonlySet<Part> = new Set(["queries", "doors", "steps", "store", "client"]);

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
export function isPackage(target: string, imported: string): boolean {
  if (target === "node:*") return imported.startsWith("node:");
  const name = packageName(target);
  return imported === name || imported.startsWith(`${name}/`);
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

/** What each file loads, which is all the rules on chains are judged over. */
export type Loads = Pick<Facts, "places" | "modules" | "graph" | "unparsed">;

/** Each file with those it loads as the program runs. */
export function linksOf({ graph, places }: Loads): Map<string, string[]> {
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

function filesOf({ modules }: Facts, which: Files): string[] {
  const files = [...modules.keys()];
  return "files" in which
    ? files.filter(matcher(which.files))
    : files.filter((file) => modules.get(file)?.directives.includes(which.directive));
}

/** The links with none that arrives at one of `ends`. */
function endingAt(links: Links, ends: ReadonlySet<string>): Links {
  if (ends.size === 0) return links;
  return new Map([...links].map(([from, tos]) => [from, tos.filter((to) => !ends.has(to))]));
}

const endsOf = (facts: Facts, endsAt: Files | undefined): ReadonlySet<string> =>
  new Set(endsAt === undefined ? [] : filesOf(facts, endsAt));

/** The shortest run-time chain from one file to one thing it must not reach. */
export interface Reach {
  readonly start: string;
  readonly to: string;
  /** Where in `start` the chain begins. */
  readonly line: number;
  readonly chain: string;
}

/** Answers the chains from some files to some targets that pass none of `ends`, over links that are made once. */
export function reachOver(
  loads: Loads,
): (starts: readonly string[], to: readonly Target[], ends?: ReadonlySet<string>) => Reach[] {
  const { graph, modules } = loads;
  const links = linksOf(loads);
  for (const { from, package: name, runtime } of graph.packages) {
    if (!runtime) continue;
    const known = links.get(from);
    if (known === undefined) links.set(from, [name]);
    else known.push(name);
  }
  const packages = [...new Set(graph.packages.map(({ package: name }) => name))];
  const files = [...modules.keys()];
  return (starts, to, ends = new Set()) => {
    const targets = new Set(
      to.flatMap((target) =>
        "file" in target
          ? files.filter(matcher([target.file]))
          : packages.filter((name) => isPackage(target.package, name)),
      ),
    );
    const open = endingAt(links, ends);
    const within = reaching(open, targets);
    return starts.flatMap((start) =>
      chains(open, start, targets, within).map((chain) => {
        const next = nth(chain, 1);
        const first = [...graph.edges, ...graph.packages].find(
          (edge) => edge.from === start && next === ("to" in edge ? edge.to : edge.package),
        );
        return {
          start,
          to: nth(chain, chain.length - 1),
          line: must(first).line,
          chain: chain.join(" -> "),
        };
      }),
    );
  };
}

export const BREAK_THE_CHAIN =
  "break the chain at the import that does not belong in it, or take its type alone";

function judgeUnreachable(facts: Facts): Finding[] {
  const { unreachable = [] } = facts.map;
  if (unreachable.length === 0) return [];
  const reach = reachOver(facts);
  return unreachable.flatMap(({ from, to, endsAt, why }) =>
    reach(filesOf(facts, from), to, endsOf(facts, endsAt)).map(
      ({ start, chain, ...end }): Finding => ({
        rule: "unreachable",
        from: start,
        ...end,
        why: `${why}; it is reached by ${chain}`,
        fix: `${BREAK_THE_CHAIN}; where a compiler puts a call to the server in an import's place, name the file it imports in \`endsAt\``,
      }),
    ),
  );
}

function deadStarts(facts: Facts): MapError[] {
  return (facts.map.unreachable ?? []).flatMap(({ from }) =>
    "directive" in from && filesOf(facts, from).length === 0
      ? [
          {
            message: `\`unreachable\` starts at the files with the directive "${from.directive}", and no file has it: correct it or take it out`,
          },
        ]
      : [],
  );
}

/** Each end of a chain that no chain meets. A pattern that matches no file, and a start that is no file, are errors of their own. */
function deadEnds(facts: Facts): MapError[] {
  return (facts.map.unreachable ?? []).flatMap(({ from, endsAt }): MapError[] => {
    const starts = filesOf(facts, from);
    if (endsAt === undefined || starts.length === 0) return [];
    const links = linksOf(facts);
    const ends = endsOf(facts, endsAt);
    const open = endingAt(links, ends);
    const walked = new Set(starts);
    for (const file of walked) for (const to of open.get(file) ?? []) walked.add(to);
    const met = new Set([...walked].flatMap((file) => links.get(file) ?? []));
    const unmet = (files: Iterable<string>): boolean => [...files].every((file) => !met.has(file));
    if ("directive" in endsAt) {
      return unmet(ends) ? [deadEnd(`the files with the directive "${endsAt.directive}"`)] : [];
    }
    return endsAt.files.flatMap((pattern) => {
      const files = [...ends].filter(matcher([pattern]));
      return files.length > 0 && unmet(files) ? [deadEnd(`\`${pattern}\``)] : [];
    });
  });
}

const deadEnd = (where: string): MapError => ({
  message: `\`unreachable\` ends a chain at ${where}, and no chain from its \`from\` meets one: correct it or take it out`,
});

export function judgeReading({ places, modules, graph, unparsed }: Loads): Finding[] {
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
      .filter(({ to }) => isJudgedNeitherWay(places.get(to)))
      .map(({ from, to, line }) =>
        unread(
          { from, line, text: to },
          `this file is ${places.get(to)?.in === "test" ? "one of the `tests`" : "`outside`"} in the map, so what it brings in was not judged`,
          "give the file a place in the map, or do without the import",
        ),
      ),
  ];
}
