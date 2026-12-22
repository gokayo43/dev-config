import { describe, expect, test } from "bun:test";

import { containing } from "./matchers.ts";
import { CLEAN, contract, manifestWith, withSpec } from "./repo-contract-fixture.ts";
import type { Tree } from "./tree.ts";

/**
 * What a repo lints with. How a script is followed to the program it runs is
 * graded in `repo-contract-typecheck.test.ts`, which shares the reading.
 */
describe("the lint script", () => {
  const MUST_RUN = "the lint script must run `bun-tools lint`";

  const linting = (lint: string): Tree =>
    manifestWith((contents) => {
      contents.scripts = { ...contents.scripts, lint };
    });

  // The likeliest wrong reading takes the command's name for the whole of it,
  // and so passes a lint lane that formats.
  test.each([
    ["oxlint --report-unused-disable-directives-severity=error"],
    ["bun lint --no-script"],
    ["bun-tools fmt --check"],
  ])("is refused where it runs %s", async (lint) => {
    expect(await contract(linting(lint))).toEqual([containing(MUST_RUN)]);
  });

  test("is refused where it is missing", async () => {
    const tree = manifestWith((contents) => {
      delete contents.scripts?.["lint"];
    });
    expect(await contract(tree)).toEqual([containing(MUST_RUN)]);
  });

  // The repo that ships the command has it in no `node_modules/.bin`.
  test("passes where it names the command's file", async () => {
    expect(await contract(linting("./dist/bun-tools.js lint"))).toEqual([]);
  });
});

describe("a package bun-tools replaced", () => {
  test.each([
    ["oxlint", "`bun-tools lint`"],
    ["oxlint-tsgolint", "`bun-tools lint`"],
    ["oxfmt", "`bun-tools fmt`"],
  ])("%s is refused, and the message names what does its work", async (name, by) => {
    expect(await contract(withSpec(name, "1.0.0"))).toEqual([
      containing(`devDependencies.${name} is replaced by ${by}`),
    ]);
  });

  // The likeliest wrong implementation reads the root manifest alone.
  test("is refused in a workspace's manifest too", async () => {
    const tree: Tree = {
      ...CLEAN,
      "apps/web/package.json": JSON.stringify({ dependencies: { oxfmt: "1.0.0" } }),
    };
    expect(await contract(tree)).toEqual([containing("dependencies.oxfmt is replaced by")]);
  });
});

// `bunx` fetches the newest release of a program no manifest lists, so a hook
// left on one grades a commit with another formatter than the lane.
describe("a hook that calls a replaced program", () => {
  const hooked = (run: string): Tree => ({
    ...CLEAN,
    "lefthook.yml": `${CLEAN["lefthook.yml"]}\n    extra:\n      run: ${run}\n`,
  });

  test.each([
    ["bunx oxfmt --check {staged_files}", "write `bunx --no-install bun-tools fmt` in its place"],
    [
      "bunx --no-install oxlint --quiet {staged_files}",
      "write `bunx --no-install bun-tools lint` in its place",
    ],
    ["./node_modules/.bin/oxfmt --check", "write `bunx --no-install bun-tools fmt` in its place"],
  ])("%s is refused, and the message names the line to write", async (run, cure) => {
    expect(await contract(hooked(run))).toEqual([containing(cure)]);
  });

  // The likeliest wrong implementation looks for the name anywhere in the line.
  test.each([
    ["bunx --no-install bun-tools fmt --check {staged_files}"],
    ["bunx --no-install bun-tools lint -c .oxlintrc.json oxfmt oxlint/a.ts"],
  ])("%s passes", async (run) => {
    expect(await contract(hooked(run))).toEqual([]);
  });
});

// Bun reads these beside `.oxlintrc.json`, and a rule set there wins, so a repo
// could switch a rule off where no reason is asked for. A repo that lints per
// workspace reads each package's own, which the likeliest wrong implementation
// never opens.
test.each([["bunfig.toml"], ["apps/web/bunfig.toml"]])(
  "lint settings in %s are refused",
  async (file) => {
    const tree = {
      ...CLEAN,
      [file]: `${CLEAN[file] ?? ""}\n[lint.rules]\n"no-console" = "off"\n`,
    };
    expect(await contract(tree)).toEqual([containing("[lint] is read beside .oxlintrc.json")]);
  },
);
