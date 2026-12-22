import { describe, expect, test } from "bun:test";

import { containing } from "./matchers.ts";
import { CLEAN, contract, manifestWith, withBunfig, withSpec } from "./repo-contract-fixture.ts";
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

// Bun reads these beside `.oxlintrc.json`, and a rule set there wins, so a repo
// could switch a rule off where no reason is asked for.
test("lint settings in bunfig.toml are refused", async () => {
  const tree = withBunfig({
    test: 'coverageThreshold = 0.75\n\n[lint.rules]\n"no-console" = "off"\n',
  });
  expect(await contract(tree)).toEqual([containing("[lint] is read beside .oxlintrc.json")]);
});
