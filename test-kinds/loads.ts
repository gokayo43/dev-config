/** What a new test file loads as it runs, held against what its kind may never load. */
import { type ModuleFacts, opened } from "../architecture/facts.ts";
import type { Finding as Judged } from "../architecture/findings.ts";
import {
  judgeReading,
  judgeUnreachable,
  linksOf,
  type Loads,
} from "../architecture/import-rules.ts";
import { graphOf, resolver } from "../architecture/imports.ts";
import { type Architecture, matcher } from "../architecture/map.ts";
import type { Parser } from "../architecture/syntax.ts";
import type { Steps } from "../architecture/walk.ts";
import { chains, type Links, reaching } from "../architecture/walks.ts";
import type { Finding } from "./findings.ts";
import { kindOf } from "./names.ts";
import type { Settings } from "./settings.ts";

const TSCONFIG = "tsconfig.json";
const PAGE = "this makes a page without a browser";
const PAGE_FIX =
  "test it in a real browser, in a file named <capability>.browser.test.tsx, or test the function behind the page";

/** What the check reads: every file git tracks, and what each holds. */
interface Sources {
  readonly files: readonly string[];
  readonly read: (path: string) => string;
}

export function judgeLoads(
  parser: Parser,
  sources: Sources,
  tests: readonly string[],
  never: Settings["never"],
): Finding[] {
  if (tests.length === 0) return [];
  const loads = loadsOf(parser, sources, tests, mapOf(tests, never));
  return [
    ...judgeUnreachable(loads).map(reached),
    ...simulated(tests, sources.read),
    ...lost(tests, linksOf(loads), judgeReading(loads)),
  ];
}

/** Every file the tests load as they run, and what each of them loads; an import of types alone is erased. */
function loadsOf(
  parser: Parser,
  { files, read }: Sources,
  tests: readonly string[],
  map: Architecture,
): Loads {
  const all = new Set(files);
  const resolve = resolver(parser, TSCONFIG, all, (path) =>
    all.has(path) ? read(path) : undefined,
  );
  const steps: Steps = { taken: 0 };
  const modules = new Map<string, ModuleFacts>();
  const unparsed: string[] = [];
  // A set hands out what is added while it is walked.
  const found = new Set(tests);
  for (const file of found) {
    const facts = opened(parser, file, read(file), steps)?.facts;
    if (facts === undefined) {
      unparsed.push(file);
      continue;
    }
    const written = facts.written.filter(({ runtime }) => runtime);
    modules.set(file, { ...facts, written });
    for (const { specifier } of written) {
      const to = resolve(file, specifier);
      if ("file" in to) found.add(to.file);
    }
  }
  return { map, places: new Map(), modules, graph: graphOf(modules, resolve), unparsed };
}

function mapOf(tests: readonly string[], never: Settings["never"]): Architecture {
  const page = {
    from: { files: tests },
    // `@happy-dom` covers every package under that name.
    to: ["jsdom", "happy-dom", "@happy-dom"].map((name) => ({ package: name })),
    why: PAGE,
  };
  const kept = Object.entries(never).flatMap(([kind, entries]) =>
    entries.map(({ why, except, ...to }) => {
      const isExcepted = matcher(except);
      const files = tests.filter((test) => kindOf(test) === kind && !isExcepted(test));
      return { from: { files }, to: [to], why };
    }),
  );
  return { subjects: {}, unreachable: [page, ...kept] };
}

function reached({ from, to, line, why, fix }: Judged): Finding {
  const isPage = why.startsWith(PAGE);
  return {
    rule: isPage ? "page" : "reach",
    file: from,
    ...(line === undefined ? {} : { line }),
    to,
    why,
    fix: isPage ? PAGE_FIX : fix,
  };
}

/** Vitest takes the environment of a file from the first text of this form in it, wherever that stands. */
const ENVIRONMENT = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;

const simulated = (tests: readonly string[], read: Sources["read"]): Finding[] =>
  tests.flatMap((file) => {
    const environment = ENVIRONMENT.exec(read(file))?.[1];
    return environment === "jsdom" || environment === "happy-dom"
      ? [
          {
            rule: "page",
            file,
            to: environment,
            why: `${PAGE}, by its environment comment`,
            fix: PAGE_FIX,
          },
        ]
      : [];
  });

/** Each place the trail of a test ends because what stands there cannot be followed. */
function lost(tests: readonly string[], links: Links, unread: readonly Judged[]): Finding[] {
  const ends = new Set(unread.map(({ from }) => from));
  const within = reaching(links, ends);
  return tests.flatMap((file) =>
    [...(ends.has(file) ? [[file]] : []), ...chains(links, file, ends, within)].flatMap((chain) =>
      unread
        .filter(({ from }) => from === chain.at(-1))
        .map(({ from, line, to, why, fix }): Finding => ({
          rule: "reach",
          file,
          ...(from === file && line !== undefined ? { line } : {}),
          to,
          why: `${why}; it stands in line ${line} of ${chain.join(" -> ")}`,
          fix,
        })),
    ),
  );
}
