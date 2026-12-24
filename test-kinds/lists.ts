/** Which tests are new, and the two lists that keep a test from being one, the old places and the walks, which only shrink. */
import { matcher, type PathPattern } from "../architecture/map.ts";
import type { Finding } from "./findings.ts";
import { SETTINGS, type Settings } from "./settings.ts";

type Lists = Pick<Settings, "walks" | "places" | "old">;
type Shrinks = "old" | "walks";

/** What a test file is by the lists: a walk first, then new by where it stands, then old. Whatever none of them names is new. */
export function standing({ walks, places, old }: Lists): (test: string) => Shrinks | "new" {
  const isWalk = matcher(walks);
  const isPlace = matcher(places);
  const isOld = matcher(old);
  return (test) => {
    if (isWalk(test)) return "walks";
    return isPlace(test) || !isOld(test) ? "new" : "old";
  };
}

/** The new tests that stand outside the places for them, where a repository names those. */
export function misplaced({ places }: Lists, fresh: readonly string[]): Finding[] {
  if (places.length === 0) return [];
  const isPlace = matcher(places);
  return fresh
    .filter((test) => !isPlace(test))
    .map((file) => ({
      rule: "place",
      file,
      why: `a new test stands in one of the \`places\` of ${SETTINGS}, and this is none of them`,
      fix: `move it to ${places.map((place) => `\`${place}\``).join(" or ")}`,
    }));
}

/** The commit the branch started from. */
export interface Base {
  readonly settings: Settings;
  /** Every test file it holds, a walk included. */
  readonly tests: ReadonlySet<string>;
  /** Each file git sees as renamed since: the path it had, by the one it has. */
  readonly renamedFrom: ReadonlyMap<string, string>;
}

/** Whatever a list took in since the base, over every test file. */
export function grown(settings: Settings, tests: readonly string[], base: Base): Finding[] {
  const is = standing(settings);
  const was = standing(base.settings);
  /** What a test file was at the base, under its own path or the one it was renamed from. */
  const had = (test: string): (Shrinks | "new")[] =>
    [test, base.renamedFrom.get(test)].flatMap((path) =>
      path !== undefined && base.tests.has(path) ? [was(path)] : [],
    );
  return (["walks", "old"] as const).flatMap((list) => {
    const kept = matcher(settings[list].filter((each) => base.settings[list].includes(each)));
    const news = tests.filter(
      (test) =>
        is(test) === list &&
        !had(test).includes(list) &&
        // A walk may be new, since walks are still written, and old tests are not.
        !(list === "walks" && had(test).length === 0 && was(test) === "walks"),
    );
    return [
      ...settings[list].flatMap((pattern) =>
        base.settings[list].includes(pattern)
          ? []
          : wider(list, pattern, news.filter(matcher([pattern]))),
      ),
      ...news.filter(kept).map((file): Finding => ({ rule: list, file, ...ENTERED[list] })),
    ];
  });
}

const wider = (list: Shrinks, pattern: PathPattern, brought: readonly string[]): Finding[] =>
  brought.length === 0
    ? []
    : [
        {
          rule: list,
          file: SETTINGS,
          why: `\`${pattern}\` is new in \`${list}\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
          fix: INSTEAD[list],
        },
      ];

const INSTEAD: Readonly<Record<Shrinks, string>> = {
  old: "take it out, and make those tests the new way",
  walks:
    "take it out: a new walk goes where `walks` names walks already, and any other test is made the new way",
};

/** A file in a place the list has named all along. */
const ENTERED: Readonly<Record<Shrinks, Pick<Finding, "why" | "fix">>> = {
  old: {
    why: "this test file is new, and it lies where the tests are still made the old way",
    fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`,
  },
  walks: {
    why: "this file was a test and no walk where the branch started, and it lies where the walks are",
    fix: "put it back among the tests, made the new way",
  },
};
