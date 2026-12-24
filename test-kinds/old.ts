/** The list of places whose tests are still made the old way, which only shrinks. */
import { matcher, type PathPattern } from "../architecture/map.ts";
import type { Finding } from "./findings.ts";
import { SETTINGS } from "./settings.ts";

/** The list the branch started from. */
export interface BaseList {
  readonly old: readonly PathPattern[];
  /** Every test file of that commit. */
  readonly tests: ReadonlySet<string>;
  /** Each file git sees as renamed since: the path it had, by the one it has. */
  readonly renamedFrom: ReadonlyMap<string, string>;
}

/** Whatever is wrong with the list. Without a `base` that has one, the list is a first one, and free. */
export function judgeOld(
  old: readonly PathPattern[],
  tests: readonly string[],
  base: BaseList | undefined,
): Finding[] {
  const dead = old.filter((pattern) => !tests.some(matcher([pattern])));
  const refused = dead.map((pattern): Finding => ({
    rule: "old",
    file: SETTINGS,
    why: `\`${pattern}\` in \`old\` matches no test file git tracks`,
    fix: "take it out",
  }));
  if (base === undefined) return refused;

  const wasListed = matcher(base.old);
  const isGrown = (test: string): boolean =>
    ![test, base.renamedFrom.get(test)].some(
      (path) => path !== undefined && base.tests.has(path) && wasListed(path),
    );
  const isKept = matcher(old.filter((pattern) => base.old.includes(pattern)));
  const grown = tests.filter(isGrown);
  return [
    ...refused,
    ...old.flatMap((pattern): Finding[] => {
      const brought = base.old.includes(pattern) ? [] : grown.filter(matcher([pattern]));
      if (brought.length === 0) return [];
      return [
        {
          rule: "old",
          file: SETTINGS,
          why: `\`${pattern}\` is new in \`old\`, the list only shrinks, and the list this branch started from did not name ${brought.join(", ")}`,
          fix: "take it out, and make those tests the new way",
        },
      ];
    }),
    ...grown.filter(isKept).map((file): Finding => ({
      rule: "old",
      file,
      why: "this test file is new, and it lies where the tests are still made the old way",
      fix: `put it in a place \`old\` in ${SETTINGS} does not name, made the new way`,
    })),
  ];
}
