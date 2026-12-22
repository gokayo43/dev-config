/** The two walks over the files that load each other, held to a walk that tries everything. */
import { describe, expect, test } from "bun:test";
import { constantFrom, property, tuple, uniqueArray } from "fast-check";

import { chains, circles, type Links, reaching } from "../architecture-walks.ts";
import type { Architecture } from "../architecture-map.ts";
import { check } from "../property.ts";
import { judged, linesOf } from "./architecture-library.ts";

const NODES = ["a", "b", "c", "d", "e", "f", "g"] as const;
type Arrow = readonly [string, string];

const arrow = tuple(constantFrom(...NODES), constantFrom(...NODES));
const arrows = uniqueArray(arrow, { maxLength: 14, selector: ([from, to]) => from + to });

const byName = (one: string, other: string): number => one.localeCompare(other);

function linksOf(drawn: readonly Arrow[]): Links {
  return new Map(
    NODES.map((node) => [node, drawn.filter(([from]) => from === node).map(([, to]) => to)]),
  );
}

/** How many steps the shortest way from `start` to each node takes, one step or more: every node reached in `n` steps, for each `n`. */
function steps(drawn: readonly Arrow[], start: string): Map<string, number> {
  const found = new Map<string, number>();
  let at = new Set([start]);
  for (let step = 1; step <= NODES.length; step += 1) {
    at = new Set(drawn.filter(([from]) => at.has(from)).map(([, to]) => to));
    for (const node of at) if (!found.has(node)) found.set(node, step);
  }
  return found;
}

test("two files stand in one circle exactly when each reaches the other", () => {
  const mutual = (drawn: readonly Arrow[]): string[] => {
    const reached = new Map(NODES.map((node) => [node, steps(drawn, node)]));
    return NODES.flatMap((one) =>
      NODES.filter(
        (other) => reached.get(one)?.has(other) === true && reached.get(other)?.has(one) === true,
      ).map((other) => one + other),
    );
  };
  check(
    property(arrows, (drawn) => {
      const circle = circles(linksOf(drawn));
      const together = NODES.flatMap((one) =>
        NODES.filter((other) => circle.has(one) && circle.get(one) === circle.get(other)).map(
          (other) => one + other,
        ),
      );
      expect(together).toEqual(mutual(drawn));
    }),
    {
      numRuns: 500,
      reach: {
        enters: (drawn) => {
          const pairs = mutual(drawn);
          return [
            pairs.length === 0 ? "no circle" : "a circle",
            ...(pairs.includes("aa") && !pairs.includes("ab") ? ["a file that loads itself"] : []),
            ...(pairs.includes("ab") && pairs.includes("cd") && !pairs.includes("bc")
              ? ["two circles, one leading to the other"]
              : []),
          ];
        },
        cases: {
          "no circle": [
            [
              ["a", "b"],
              ["b", "c"],
              ["a", "c"],
            ],
          ],
          "a circle": [
            [
              ["a", "b"],
              ["b", "c"],
              ["c", "a"],
            ],
          ],
          "a file that loads itself": [[["a", "a"]]],
          "two circles, one leading to the other": [
            [
              ["a", "b"],
              ["b", "a"],
              ["b", "c"],
              ["c", "d"],
              ["d", "c"],
            ],
          ],
        },
      },
    },
  );
});

test("a target is found exactly when a walk finds it, by a chain that is there and no shorter one", () => {
  check(
    property(
      arrows,
      constantFrom(...NODES),
      uniqueArray(constantFrom(...NODES)),
      (drawn, start, targets) => {
        const links = linksOf(drawn);
        const wanted = new Set<string>(targets);
        const found = chains(links, start, wanted, reaching(links, wanted));
        const away = steps(drawn, start);
        expect(found.map((chain) => chain.at(-1) ?? "").toSorted(byName)).toEqual(
          targets.filter((target) => target !== start && away.has(target)).toSorted(byName),
        );
        for (const chain of found) {
          expect(chain[0]).toBe(start);
          for (const [at, node] of chain.slice(1).entries()) {
            expect(links.get(chain[at] ?? "")).toContain(node);
          }
          expect(chain.length - 1).toBe(away.get(chain.at(-1) ?? "") ?? 0);
        }
      },
    ),
    {
      numRuns: 500,
      reach: {
        enters: (drawn, start, targets) => {
          const far = targets.map((target) => steps(drawn, start).get(target) ?? 0);
          return far.map((each) =>
            each === 0 ? "out of reach" : each === 1 ? "next to it" : "further on",
          );
        },
        cases: {
          "out of reach": [[["a", "b"]], "a", ["c"]],
          "next to it": [
            [
              ["a", "b"],
              ["a", "c"],
              ["c", "b"],
            ],
            "a",
            ["b"],
          ],
          "further on": [
            [
              ["a", "b"],
              ["b", "c"],
              ["c", "d"],
              ["b", "d"],
            ],
            "a",
            ["d"],
          ],
        },
      },
    },
  );
});

describe("the walks, over files", () => {
  const map: Architecture = {
    subjects: { desk: { title: "Desk", paths: ["src/"], uses: [], uncut: true } },
    unreachable: [
      {
        from: { files: ["src/start.ts"] },
        to: [{ package: "node:*" }],
        why: "a browser has none of it",
      },
    ],
  };

  test("the chain is printed whole, the shortest one", () => {
    const { findings } = judged(map, {
      "src/start.ts": 'import "./long"; import "./short";',
      "src/long.ts": 'import "./longer";',
      "src/longer.ts": 'import "./short";',
      "src/short.ts": 'import "node:fs";',
    });
    expect(findings.map(({ why }) => why)).toEqual([
      "a browser has none of it; it is reached by src/start.ts -> src/short.ts -> node:fs",
    ]);
  });

  test("each import inside a circle is a line, and none that leads to it or out of it", () => {
    expect(
      linesOf(
        judged(map, {
          "src/start.ts": 'import "./a";',
          "src/a.ts": 'import "./b"; import "./out";',
          "src/b.ts": 'import "./c"; import "./a";',
          "src/c.ts": 'import "./a";',
          "src/out.ts": "",
        }),
      ),
    ).toEqual([
      "circle src/a.ts -> src/b.ts",
      "circle src/b.ts -> src/a.ts",
      "circle src/b.ts -> src/c.ts",
      "circle src/c.ts -> src/a.ts",
    ]);
  });
});
