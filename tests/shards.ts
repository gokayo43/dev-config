/**
 * Whether the halves CI cuts this repo's suite into ran all of it between them.
 *
 * `bun test --shard` exits 0 for a half that was dealt no file, and a half sees
 * only its own share, so what no half ran shows only where all their reports lie
 * side by side. The coverage floor is graded here for the same reason: bun holds
 * each process to it alone, and a source both halves load is covered by both.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { type Problem, record, trackedFiles } from "../.github/actions/_lib/gate.ts";

/** What one half's `bun test` wrote, where bun writes no report for a half that ran no test. */
export interface Shard {
  readonly name: string;
  readonly junit: string;
  readonly lcov: string;
}

/** The least share of a file's lines and functions the suite covers, from 0 to 1. */
export interface Floor {
  readonly lines: number;
  readonly functions: number;
}

/** The names bun finds a test file by: https://bun.com/docs/test/discovery. */
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

export async function testFiles(root: string): Promise<string[]> {
  return (await trackedFiles(root, [])).filter((path) => TEST_FILE.test(path));
}

async function written(path: string): Promise<string> {
  const file = Bun.file(path);
  return (await file.exists()) ? await file.text() : "";
}

/** Every half whose folder lies in `folder`. */
export async function shardsIn(folder: string): Promise<Shard[]> {
  return await Promise.all(
    (await readdir(folder)).toSorted().map(async (name) => ({
      name,
      junit: await written(join(folder, name, "junit.xml")),
      lcov: await written(join(folder, name, "lcov.info")),
    })),
  );
}

export function floorIn(bunfig: string): Floor {
  const declared = record(record(record(Bun.TOML.parse(bunfig))["test"])["coverageThreshold"]);
  const { lines, functions } = declared;
  if (typeof lines !== "number" || typeof functions !== "number") {
    throw new Error("bunfig.toml's [test] coverageThreshold must name lines and functions");
  }
  return { lines, functions };
}

/** The test files no half ran, the halves that ran none, and the tests a half skipped. */
export function unrun(files: readonly string[], shards: readonly Shard[]): Problem[] {
  const ran = shards.map(({ name, junit }) => ({
    name,
    files: new Set([...junit.matchAll(/<testsuite [^>]*file="([^"]*)"/g)].map(([, file]) => file)),
    skipped: /<testsuites [^>]*skipped="[1-9]/.test(junit),
  }));
  return [
    ...ran
      .filter((shard) => shard.files.size === 0)
      .map(({ name }) => ({ message: `${name} ran no test, so half of the suite proved nothing` })),
    ...ran
      .filter((shard) => shard.skipped)
      .map(({ name }) => ({
        message: `${name} skipped a test: a suite whose infrastructure is absent must fail, never skip`,
      })),
    ...files
      .filter((file) => !ran.some((shard) => shard.files.has(file)))
      .map((file) => ({ file, message: `${file} ran in no half of the suite` })),
  ];
}

interface Covered {
  /** Whether any half ran the line, by its number. */
  readonly lines: Map<string, boolean>;
  functions: number;
}

/**
 * The files below the floor. A line counts when either half ran it. A file's
 * functions count as the half that ran the most of them has it, because bun's
 * lcov says how many functions ran and never which: that is the least the two
 * can have run together, so this can refuse a file the whole suite would pass
 * and never pass one it would refuse.
 */
export function belowFloor(shards: readonly Shard[], floor: Floor): Problem[] {
  const files = new Map<string, Covered>();
  for (const entry of shards.flatMap(({ lcov }) => lcov.split("end_of_record"))) {
    const file = /^SF:(.*)$/m.exec(entry)?.[1];
    if (file === undefined) continue;
    const covered = files.get(file) ?? { lines: new Map<string, boolean>(), functions: 0 };
    files.set(file, covered);
    covered.functions = Math.max(
      covered.functions,
      share(count(entry, "FNH"), count(entry, "FNF")),
    );
    for (const [, line = "", hits] of entry.matchAll(/^DA:(\d+),(\d+)/gm)) {
      covered.lines.set(line, covered.lines.get(line) === true || hits !== "0");
    }
  }
  const unmeasured = shards.filter(({ lcov }) => lcov === "");
  const low = [...files].flatMap(([file, { lines, functions }]) => {
    const missed = [...lines].filter(([, hit]) => !hit).map(([line]) => line);
    const reached = share(lines.size - missed.length, lines.size);
    return [
      ...(reached >= floor.lines
        ? []
        : [
            {
              file,
              message: `${percent(reached)} of its lines are covered, below the floor of ${percent(floor.lines)}; uncovered: ${missed.join(", ")}`,
            },
          ]),
      ...(functions >= floor.functions
        ? []
        : [
            {
              file,
              message: `${percent(functions)} of its functions ran in the half that ran the most of them, below the floor of ${percent(floor.functions)}`,
            },
          ]),
    ];
  });
  return [
    ...unmeasured.map(({ name }) => ({
      message: `${name} left no coverage report, so nothing holds what it ran to the floor`,
    })),
    ...low,
  ];
}

function count(entry: string, field: string): number {
  return Number(new RegExp(`^${field}:(\\d+)$`, "m").exec(entry)?.[1]);
}

/** A module of constants has no function, and none of it is uncovered. */
function share(hit: number, all: number): number {
  return all === 0 ? 1 : hit / all;
}

function percent(of: number): string {
  return `${(of * 100).toFixed(2)}%`;
}
