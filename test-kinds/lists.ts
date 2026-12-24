/** The two lists that keep a test out of the check, the places still old and the walks, which only shrink. */
import { matcher, type PathPattern } from "../architecture/map.ts";
import type { Finding } from "./findings.ts";
import { SETTINGS, type Settings } from "./settings.ts";

/** The commit the branch started from. */
export interface Base {
  readonly settings: Settings;
  /** Every test file it holds, a walk included. */
  readonly tests: ReadonlySet<string>;
  /** Each file git sees as renamed since: the path it had, by the one it has. */
  readonly renamedFrom: ReadonlyMap<string, string>;
}

/** Whatever is wrong with the lists, over every test file, a walk included. Without a `base` they are first lists, and free. */
export function judgeLists(
  { old, walks }: Settings,
  tests: readonly string[],
  base: Base | undefined,
): Finding[] {
  const isWalk = matcher(walks);
  const kinds = tests.filter((test) => !isWalk(test));
  const dead = [...deadIn("walks", walks, tests), ...deadIn("old", old, kinds)];
  if (base === undefined) return dead;

  const wasWalk = matcher(base.settings.walks);
  const wasOld = matcher(base.settings.old);
  /** The paths a test file had at the base: its own, and the one it was renamed from. */
  const had = (test: string): string[] =>
    [test, base.renamedFrom.get(test)].flatMap((path) =>
      path !== undefined && base.tests.has(path) ? [path] : [],
    );
  // A walk may be new, since walks are still written, and old tests are not.
  const newWalks = tests.filter((test) => !wasWalk(test) && !had(test).some(wasWalk));
  const newOld = kinds.filter((test) => !had(test).some(wasOld));
  const isKept = matcher(old.filter((pattern) => base.settings.old.includes(pattern)));
  return [
    ...dead,
    ...grownBy("walks", walks, base.settings.walks, newWalks),
    ...grownBy("old", old, base.settings.old, newOld),
    ...newOld.filter(isKept).map((file): Finding => ({
      rule: "old",
      file,
      why: "this test file is new, and it lies where the tests are still made the old way",
      fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`,
    })),
  ];
}

type List = "old" | "walks";

const deadIn = (
  list: List,
  patterns: readonly PathPattern[],
  tests: readonly string[],
): Finding[] =>
  patterns
    .filter((pattern) => !tests.some(matcher([pattern])))
    .map((pattern) => ({
      rule: list,
      file: SETTINGS,
      why: `\`${pattern}\` in \`${list}\` matches no test file git tracks`,
      fix: "take it out",
    }));

/** Each pattern the base's list did not have that names one of `news`, the tests that list did not name. */
const grownBy = (
  list: List,
  patterns: readonly PathPattern[],
  before: readonly PathPattern[],
  news: readonly string[],
): Finding[] =>
  patterns.flatMap((pattern) => {
    const brought = before.includes(pattern) ? [] : news.filter(matcher([pattern]));
    if (brought.length === 0) return [];
    return [
      {
        rule: list,
        file: SETTINGS,
        why: `\`${pattern}\` is new in \`${list}\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
        fix: "take it out, and make those tests the new way",
      },
    ];
  });
