/** What a new test file loads as it runs, held against what its kind may never load. */
import { opened } from "../architecture/facts.ts";
import type { Finding as Judged } from "../architecture/findings.ts";
import { isSource, resolver } from "../architecture/imports.ts";
import { inspect, type Repository } from "../architecture/inspect.ts";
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

export function judgeLoads(
  parser: Parser,
  { files, read }: Repository,
  tests: readonly string[],
  never: Settings["never"],
): Finding[] {
  if (tests.length === 0) return [];
  const loaded = loadedBy(parser, { files, read }, tests);
  const { findings } = inspect(parser, mapOf(tests, never), {
    files,
    // Whatever no new test loads is not judged, and a large program read whole takes 3 GB.
    read: (path) => (loaded.links.has(path) || !isSource(path) ? read(path) : ""),
  });
  const isErased = ({ from, to }: Judged): boolean => loaded.erased.get(from)?.has(to) === true;
  return [
    ...findings.filter(({ rule }) => rule === "unreachable").map(reached),
    ...simulated(tests, read),
    ...lost(
      tests,
      loaded.links,
      findings.filter((each) => each.rule === "unread" && !isErased(each)),
    ),
  ];
}

interface Loaded {
  /** Each file a new test loads, with those it loads itself. */
  readonly links: Links;
  /** The modules each file names in types alone, which the compiler erases. */
  readonly erased: ReadonlyMap<string, ReadonlySet<string>>;
}

function loadedBy(parser: Parser, { files, read }: Repository, tests: readonly string[]): Loaded {
  const all = new Set(files);
  const resolve = resolver(parser, TSCONFIG, all, (path) =>
    all.has(path) ? read(path) : undefined,
  );
  const steps: Steps = { taken: 0 };
  const links = new Map<string, string[]>();
  const erased = new Map<string, ReadonlySet<string>>();
  // A set hands out what is added while it is walked.
  const found = new Set(tests);
  for (const file of found) {
    const written = opened(parser, file, read(file), steps)?.facts.written ?? [];
    const run = new Set(written.filter(({ runtime }) => runtime).map(({ specifier }) => specifier));
    const next = [...run].flatMap((specifier) => {
      const to = resolve(file, specifier);
      return "file" in to ? [to.file] : [];
    });
    for (const each of next) found.add(each);
    links.set(file, next);
    erased.set(
      file,
      new Set(written.map(({ specifier }) => specifier).filter((each) => !run.has(each))),
    );
  }
  return { links, erased };
}

function mapOf(tests: readonly string[], never: Settings["never"]): Architecture {
  const unreachable =
    tests.length === 0
      ? []
      : [
          {
            from: { files: tests },
            // `@happy-dom` covers every package under that name.
            to: ["jsdom", "happy-dom", "@happy-dom"].map((name) => ({ package: name })),
            why: PAGE,
          },
          ...Object.entries(never).flatMap(([kind, entries]) =>
            entries.flatMap(({ why, except, ...to }) => {
              const isExcepted = matcher(except);
              const held = tests.filter((test) => kindOf(test) === kind && !isExcepted(test));
              return held.length === 0 ? [] : [{ from: { files: held }, to: [to], why }];
            }),
          ),
        ];
  return { base: ["**"], subjects: {}, tsconfig: TSCONFIG, unreachable };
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

const simulated = (tests: readonly string[], read: Repository["read"]): Finding[] =>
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
