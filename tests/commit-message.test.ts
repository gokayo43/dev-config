import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import manifest from "../package.json";
import { type Fault, judge } from "../commit-message.ts";
import { scratch } from "./tree.ts";

const SCISSORS = "# ------------------------ >8 ------------------------";

/** The names of the rules broken, and the first line proposed. */
function read(text: string) {
  const names = (faults: readonly Fault[]): string[] => faults.map(({ rule }) => rule);
  const { errors, warnings, corrected } = judge(text);
  return { errors: names(errors), warnings: names(warnings), corrected };
}

// The contract is commitlint's: config-conventional without subject-case and
// the two line lengths, whose rule names these are.
describe("the rules of a commit message", () => {
  const long = `feat: ${"x".repeat(94)}`;

  // Each row kills the judge that leaves its rule out, or moves its edge.
  test.each<[string, string[], string | undefined]>([
    ["add a filter", ["type-empty", "subject-empty"], undefined],
    ["feat add a filter", ["type-empty", "subject-empty"], undefined],
    [": add a filter", ["type-empty"], undefined],
    ["feature: add a filter", ["type-enum"], undefined],
    ["feat:", ["type-empty", "subject-empty"], undefined],
    ["feat: ", ["header-trim", "subject-empty"], undefined],
    ["feat: .", ["subject-full-stop"], undefined],
    [`${long}x`, ["header-max-length"], undefined],
    ["FIX(api): add a filter", ["type-case", "type-enum"], "fix(api): add a filter"],
    ["feat: add a filter.", ["subject-full-stop"], "feat: add a filter"],
    ["feat: add a filter..", ["subject-full-stop"], "feat: add a filter"],
    ["feat: add a filter ", ["header-trim"], "feat: add a filter"],
    [" feat: add a filter", ["header-trim", "type-empty", "subject-empty"], "feat: add a filter"],
    ["feat:add a filter", ["type-empty", "subject-empty"], "feat: add a filter"],
    ["feat(api)! : add a filter", ["type-empty", "subject-empty"], "feat(api)!: add a filter"],
    ["Fix: wait...  ", ["header-trim", "type-case", "type-enum"], "fix: wait..."],
  ])("%j breaks %j and is corrected to %j", (header, errors, corrected) => {
    expect(read(`${header}\n`)).toEqual({ errors, warnings: [], corrected });
  });

  // Each row kills the judge that is stricter than commitlint was.
  test.each([
    long,
    "feat(api): add a filter",
    "feat(api)!: add a filter",
    "revert: the filter",
    "feat: P0 Foundation",
    "feat: wait...",
    `feat: add a filter\n\n${"x".repeat(200)}`,
    "feat: add a filter\r\n\r\nIt reads the season.\r\n\r\nRefs: #12\r\n",
  ])("%j passes", (text) => {
    expect(read(text)).toEqual({ errors: [], warnings: [], corrected: undefined });
  });

  // Each row kills the judge that grades a line no author wrote.
  test.each([
    "Merge pull request #12 from house/branch",
    "Merge branch 'main'",
    "Merge branches 'a' and 'b' into c",
    "Merge remote-tracking branch 'origin/main'",
    "Merge tag 'v1.2.3'",
    "Merged in branch",
    "Merged PR 12: Add a filter",
    "Automatic merge from main",
    "Auto-merged main into branch",
    'Revert "feat: add a filter"',
    'Reapply "feat: add a filter"',
    "amend! feat: add a filter.",
    "fixup! feat: add a filter",
    "squash! feat: add a filter",
    "v1.2.3-beta.1",
  ])("%j passes as a tool's own line", (header) => {
    expect(read(`${header}\n`).errors).toEqual([]);
  });

  // Each row kills a shape too wide: these were refused too.
  test.each([
    "Merge origin/main: the filter",
    "Merge commit 'abc1234'",
    "fixup the filter",
    "1.2",
    "wip\n\nMerge branch 'main'",
  ])("%j is refused, though it looks like one", (text) => {
    expect(read(text).errors).toEqual(["type-empty", "subject-empty"]);
  });

  // Each row kills the judge that reads git's own text as the author's.
  test.each([
    ["a comment above the message", "# Say why.\n\nfeat: add a filter\n"],
    ["comments under it", "feat: add a filter\n\n# On branch main\n# Conflicts:\n#\ta.ts\n"],
    ["the diff of a verbose commit", `feat: add a filter\n${SCISSORS}\ndiff --git a b\nindex: 1\n`],
    ["a verbose commit left empty", `\n${SCISSORS}\ndiff --git a b\n`],
    ["nothing but comments and spaces", "  \n# On branch main\n"],
  ])("%s is not read", (_what, text) => {
    expect(read(text)).toEqual({ errors: [], warnings: [], corrected: undefined });
  });

  // Each row kills the judge that leaves the rule out, or refuses over it.
  test.each([
    ["feat: add a filter\nIt reads the season.", ["body-leading-blank"]],
    ["feat: add a filter\nRefs: #12", ["footer-leading-blank"]],
    ["feat: add a filter\n\nIt reads the season.\nCloses #12", ["footer-leading-blank"]],
    ["feat: add a filter\n\nBody.\nBREAKING CHANGE: no season", ["footer-leading-blank"]],
  ])("%j warns of %j and refuses nothing", (text, warnings) => {
    expect(read(text)).toEqual({ errors: [], warnings, corrected: undefined });
  });
});

describe("the command a hook calls", () => {
  const command = join(import.meta.dir, "..", manifest.bin["commit-message"]);

  async function ran(...args: readonly string[]) {
    const run = Bun.spawn(["bun", "--no-install", command, ...args], { stderr: "pipe" });
    const [said, status] = await Promise.all([new Response(run.stderr).text(), run.exited]);
    return { said, status };
  }

  async function hooked(message: string) {
    await using folder = await scratch();
    const file = join(folder.root, "COMMIT_EDITMSG");
    await Bun.write(file, message);
    return await ran(file);
  }

  // Kills a command whose status lets the refused commit through, and one that
  // refuses without the rule or the cure.
  test("a refused message ends with 1, its rule and the corrected line", async () => {
    expect(await hooked("feat: add a filter.\n")).toEqual({
      said: "commit-message: error subject-full-stop: the first line ends with a full stop\ncommit-message: write instead: feat: add a filter\n",
      status: 1,
    });
  });

  // Kills a command that stops a commit over a warning.
  test("a warning is said and ends with 0", async () => {
    const { said, status } = await hooked("feat: add a filter\nIt reads the season.\n");
    expect(said).toStartWith("commit-message: warning body-leading-blank: ");
    expect(status).toBe(0);
  });

  // Kills a command that passes a message it never read.
  test.each([
    ["no file named", []],
    ["two files named", [import.meta.path, import.meta.path]],
    ["a file that is not there", ["/nowhere/COMMIT_EDITMSG"]],
  ])("%s ends with 2", async (_what, args) => {
    const { said, status } = await ran(...args);
    expect(said).toStartWith("commit-message: ");
    expect(status).toBe(2);
  });
});
