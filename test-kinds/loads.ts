/** What a new test file loads as it runs, held against what its kind may never load. */
import { type ModuleFacts, opened } from "../architecture/facts.ts";
import type { Finding as Unread } from "../architecture/findings.ts";
import {
  BREAK_THE_CHAIN,
  isPackage,
  judgeReading,
  linksOf,
  type Loads,
  type Reach,
  reachOver,
} from "../architecture/import-rules.ts";
import { graphOf, keepsImports, resolver } from "../architecture/imports.ts";
import { matcher } from "../architecture/map.ts";
import type { Parser } from "../architecture/syntax.ts";
import type { Steps } from "../architecture/walk.ts";
import { chains, type Links, reaching } from "../architecture/walks.ts";
import { must } from "../narrowing.ts";
import type { Sources } from "./dead.ts";
import type { Finding } from "./findings.ts";
import { type Fresh, KINDS } from "./names.ts";
import { heldTo, type Settings } from "./settings.ts";

const TSCONFIG = "tsconfig.json";
/** `@happy-dom` covers every package under that name. */
const PAGES = ["jsdom", "happy-dom", "@happy-dom"].map((name) => ({ package: name }));
const PAGE = "this makes a page without a browser";
const PAGE_FIX =
  "test it in a real browser, in a file named <capability>.browser.test.tsx, or test the function behind the page";

export function judgeLoads(
  parser: Parser,
  sources: Sources,
  fresh: Fresh,
  never: Settings["never"],
): Finding[] {
  if (fresh.all.length === 0) return [];
  const loads = loadsOf(parser, sources, fresh.all);
  const reach = reachOver(loads);
  const held = heldTo(never);
  return [
    ...reach(fresh.all, PAGES).map(reached("page", PAGE, PAGE_FIX)),
    ...KINDS.flatMap((kind) =>
      held[kind].flatMap(({ why, except, but, ...target }) => {
        const isExcepted = matcher(except);
        const tests = fresh[kind].filter((test) => !isExcepted(test));
        return reach(tests, [target])
          .filter(({ to }) => !but.some((path) => isPackage(path, to)))
          .map(reached("reach", why, BREAK_THE_CHAIN));
      }),
    ),
    ...simulated(fresh.all, sources.read),
    ...lost(heldBack(fresh, held), linksOf(loads), judgeReading(loads)),
  ];
}

const reached =
  (rule: "page" | "reach", why: string, fix: string) =>
  ({ start, to, line, chain }: Reach): Finding => ({
    rule,
    file: start,
    line,
    to,
    why: `${why}; it is reached by ${chain}`,
    fix,
  });

const SCRIPT = /\.[cm]?jsx?$/;

/** Every file the tests load as they run, and what each of them loads; an import the compiler erases is none. */
function loadsOf(parser: Parser, { files, read }: Sources, tests: readonly string[]): Loads {
  const all = new Set(files);
  const resolve = resolver(parser, TSCONFIG, all, (path) =>
    all.has(path) ? read(path) : undefined,
  );
  const keeps = keepsImports(parser, TSCONFIG, read);
  const steps: Steps = { taken: 0 };
  const modules = new Map<string, ModuleFacts>();
  const unparsed: string[] = [];
  // A set hands out what is added while it is walked.
  const found = new Set(tests);
  for (const file of found) {
    const facts = opened(parser, file, must(read(file)), steps)?.facts;
    if (facts === undefined) {
      unparsed.push(file);
      continue;
    }
    // Nothing is erased of a script, since no compiler reads it.
    const isKept = keeps || SCRIPT.test(file);
    const written = facts.written
      .filter(({ runtime, typed }) => runtime || (isKept && !typed))
      .map((each) => ({ ...each, runtime: true }));
    modules.set(file, { ...facts, written });
    for (const { specifier } of written) {
      const to = resolve(file, specifier);
      if ("file" in to) found.add(to.file);
    }
  }
  // No file has a place here: that is a map's to say, and this check has none.
  return { places: new Map(), modules, graph: graphOf(modules, resolve), unparsed };
}

/** Vitest takes the environment of a file from the first text of this form in it, wherever that stands. */
const ENVIRONMENT = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;

const simulated = (tests: readonly string[], read: Sources["read"]): Finding[] =>
  tests.flatMap((file) => {
    const environment = ENVIRONMENT.exec(must(read(file)))?.[1];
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

/** The tests that `never` keeps from anything: only out of their reach can what is not followed hide a refusal. */
const heldBack = (fresh: Fresh, held: ReturnType<typeof heldTo>): string[] =>
  KINDS.flatMap((kind) => {
    const exceptions = held[kind].map(({ except }) => matcher(except));
    return fresh[kind].filter((test) => exceptions.some((isExcepted) => !isExcepted(test)));
  });

/** Each place the trail of a test ends because what stands there cannot be followed. */
function lost(tests: readonly string[], links: Links, unread: readonly Unread[]): Finding[] {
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
