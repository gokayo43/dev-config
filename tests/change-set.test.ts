import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { type BranchChange, branchChange } from "../.github/actions/_lib/change-set.ts";
import { history, type Tree } from "./tree.ts";

/** What a gate over `src/domain` is told the last commit wrote, of the project at `project`. */
async function written(
  trees: readonly Tree[],
  { project = "", keepsMoved = false, pathspecs = [":(glob)src/domain/**"] } = {},
): Promise<BranchChange> {
  await using checkout = await history(...trees);
  return await branchChange(
    join(checkout.root, project),
    { baseRef: "", before: "" },
    {
      why: "to compare",
      pathspecs,
      keeps: () => true,
      keepsMoved: () => keepsMoved,
      noun: "domain file",
      nothing: "nothing to grade",
    },
  );
}

const lines = (count: number, name = "line"): string =>
  Array.from({ length: count }, (_, at) => `export const ${name}${at} = ${at};\n`).join("");

const changed = (files: Record<string, number[]>): BranchChange => ({
  kind: "changed",
  changed: new Map(Object.entries(files).map(([file, wrote]) => [file, new Set(wrote)])),
});

describe("the lines a branch wrote in a file it moved", () => {
  // Kills a diff asked for the graded folders alone, where git never sees the
  // old name and reads all ten lines as the branch's.
  test("from a folder no gate reads, are the lines it edited", async () => {
    const moved = `${lines(10)}export const added = 1;\n`;

    expect(
      await written([{ "src/lib/rate.ts": lines(10) }, { "src/domain/rate.ts": moved }]),
    ).toEqual(changed({ "src/domain/rate.ts": [11] }));
  });

  test("and left as it was, are none", async () => {
    const verdict = await written([
      { "src/lib/rate.ts": lines(10) },
      { "src/domain/rate.ts": lines(10) },
    ]);

    expect(verdict).toMatchObject({ kind: "settled", verdict: { problems: [] } });
  });

  test("and left as it was, are none in a file whose gate asks for moved files too", async () => {
    const change = await written(
      [{ "src/lib/rate.ts": lines(10) }, { "src/domain/rate.ts": lines(10) }],
      { keepsMoved: true },
    );

    expect(change).toEqual(changed({ "src/domain/rate.ts": [] }));
  });

  // Git first pairs a file with one of the same name, where each name is the
  // only one of its kind among the files it is asked about. The second
  // `index.ts` that left keeps it from doing so over the whole repository.
  // Kills a second pairing, over the gate's files and the old names of the
  // first, which gives the old name to the other file.
  test("are the same whichever other files the branch wrote", async () => {
    const change = await written([
      { "src/lib/index.ts": lines(20), "src/old/index.ts": lines(20, "unrelated") },
      {
        "src/domain/index.ts": `${lines(20)}${lines(5, "own")}`,
        "src/domain/moved.ts": `${lines(20)}${lines(1, "added")}`,
      },
    ]);

    expect(change).toEqual(
      changed({
        "src/domain/index.ts": Array.from({ length: 25 }, (_, at) => at + 1),
        "src/domain/moved.ts": [21],
      }),
    );
  });

  // Kills a diff that reads old names inside the project alone.
  test("from another project of the repository, are the lines it edited", async () => {
    const change = await written(
      [
        { "app/README.md": "", "shared/rate.ts": lines(10) },
        { "app/README.md": "", "app/src/domain/rate.ts": `${lines(10)}export const added = 1;\n` },
      ],
      { project: "app" },
    );

    expect(change).toEqual(changed({ "src/domain/rate.ts": [11] }));
  });

  // Kills a diff handed every old name of the branch: the file that moved out
  // of the gate's reach would lend its old name to the copy, and hide it.
  test("beside a copy of a file that moved elsewhere, are all of the copy's", async () => {
    const change = await written([
      { "src/lib/rate.ts": lines(3) },
      { "src/other/rate.ts": lines(3), "src/domain/copy.ts": `${lines(3)}export const own = 1;\n` },
    ]);

    expect(change).toEqual(changed({ "src/domain/copy.ts": [1, 2, 3, 4] }));
  });

  // Kills git's own limit of a thousand files. The names are all alike because
  // git pairs a file whose name is the only one of its kind before it counts.
  test("with more than a thousand others, are the lines it edited", async () => {
    const many = Array.from({ length: 1001 }, (_, at) => at);
    const tree = (folder: string, extra: string): Tree =>
      Object.fromEntries(
        many.map((at) => [`${folder}/${at}/rules.ts`, `${lines(4, `of${at}x`)}${extra}`]),
      );

    const change = await written([
      tree("src/lib", ""),
      tree("src/domain", "export const added = 1;\n"),
    ]);

    expect(change).toEqual(
      changed(Object.fromEntries(many.map((at) => [`src/domain/${at}/rules.ts`, [5]]))),
    );
  });
});

// Kills one escape for every pathspec: under `literal` git reads the backslash
// as part of the folder's name and finds no file, which reads as no change.
test("a file named literally is found in a project whose folder is named like a pattern", async () => {
  const change = await written(
    [
      { "apps/[x]/README.md": "" },
      { "apps/[x]/README.md": "", "apps/[x]/src/domain/rate.ts": lines(1) },
    ],
    { project: "apps/[x]", pathspecs: [":(literal)src/domain/rate.ts"] },
  );

  expect(change).toEqual(changed({ "src/domain/rate.ts": [1] }));
});
