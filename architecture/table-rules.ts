/** Who may write and read each table, over what the readers found. Nothing here opens a file. */
import { must } from "../narrowing.ts";
import { valuesTaken, writersAmong } from "./declarations.ts";
import { type Facts, type Finding, type Judgement, unread } from "./findings.ts";
import { type Architecture, type MapError, matcher, type Place } from "./map.ts";
import type { Stopped, TableUse } from "./tables.ts";
import { grouped } from "./walks.ts";

export function tableRules(facts: Facts): Judgement {
  const { findings, ...judged } = judgeTables(facts);
  return { ...judged, findings: [...findings, ...judgeDoors(facts)] };
}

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
  for (const { tables: owned } of map.tables?.base ?? []) own(BASE, owned);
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
    ([file]) => must(storeOf(file)),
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
  // A handler works on any table. What a query of a table it names holds is told all the same.
  const isHandled = ({ from, lacks }: Stopped, by = handlers): boolean =>
    lacks === "table" && by.some(({ handles }) => handles(from));
  return {
    findings: stopped.filter((each) => !isHandled(each)).map(unreadOf),
    errors: handlers
      .filter((handler) => !stopped.some((each) => isHandled(each, [handler])))
      .map(({ path }) => ({
        message: `\`${path}\` in tables.handlers holds nothing the check could not follow: take it out`,
      })),
  };
}

function unreadOf(stopped: Stopped): Finding {
  const { lacks } = stopped;
  if (lacks === "table") {
    return unread(
      stopped,
      "the check cannot tell which table this is about, or what is done to it",
      "name the table where it is used; a function that is handed a table belongs in the map's `helpers`, a file that works on any table in its `handlers`",
    );
  }
  if (lacks === "calls") {
    return unread(
      stopped,
      "this function takes one of Prisma's inputs and is handed on, so the check does not see what it is called with",
      "call it by its name where the object is written, or give it the fields one by one and write the object inside it",
    );
  }
  return unread(
    stopped,
    `the check cannot tell which fields this gives a query of ${lacks.of}, and one of them may read or write another table`,
    "write the fields out by name, or give the object where the check can read it",
  );
}
