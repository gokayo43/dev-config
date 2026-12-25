import { describe, expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";

import { MINIMUM_RELEASE_AGE } from "../.github/actions/repo-contract/repo-contract.ts";
import { isList, record } from "../.github/actions/_lib/gate.ts";
import { ciStep } from "./ci-workflow.ts";
import { history, materialise, type Tree } from "./tree.ts";

const PRESET = record(await Bun.file(new URL("../default.json", import.meta.url)).json());

const BUNFIG = record(
  Bun.TOML.parse(await Bun.file(new URL("../bunfig.toml", import.meta.url)).text()),
);

/** The preset's window in seconds, from the `<n> days` Renovate reads. */
function presetWindow(): number {
  const written = String(PRESET["minimumReleaseAge"]);
  const days = /^(\d+) days?$/.exec(written)?.[1];
  if (days === undefined) throw new Error(`default.json's minimumReleaseAge is ${written}`);
  return Number(days) * 86_400;
}

// A Renovate PR holding a version younger than a consumer's own bunfig window
// fails that consumer's `bun install`. The repo contract's floor is the least a
// consumer may declare, so a preset below it fails every consumer that
// declares the floor, this repo first, since it extends the preset too. Whether
// it fails a consumer declaring more is the slowest-bunfig rule in README's
// Version policy, and that consumer's bunfig is outside this suite. The wrong
// implementation is a preset moved below the bunfigs it serves.
test("the preset waits no less than any bunfig it serves", () => {
  expect(presetWindow()).toBeGreaterThanOrEqual(MINIMUM_RELEASE_AGE);
  expect(presetWindow()).toBeGreaterThanOrEqual(
    Number(record(BUNFIG["install"])["minimumReleaseAge"]),
  );
});

const MANIFEST = record(await Bun.file(new URL("../package.json", import.meta.url)).json());

/** An update as a rule's matchers see it. */
interface Update {
  readonly name?: string;
  readonly type?: string;
}

/** Whether Renovate's `pattern`, a glob or a `/regex/`, matches `value`. */
function matches(pattern: string, value: string): boolean {
  return pattern.startsWith("/")
    ? new RegExp(pattern.slice(1, -1), "u").test(value)
    : new Bun.Glob(pattern).match(value);
}

/** What `rules` decide for `update`, the last matching rule winning, as in Renovate. */
function decided(rules: unknown, { name, type }: Update): ReturnType<typeof record> {
  const facts: Record<string, string | undefined> = {
    matchPackageNames: name,
    matchUpdateTypes: type,
  };
  const holding = (isList(rules) ? rules : []).map(record).filter((rule) =>
    Object.entries(rule)
      .filter(([key]) => key.startsWith("match"))
      .every(([key, patterns]) => {
        const fact = facts[key];
        return (
          fact !== undefined &&
          isList(patterns) &&
          patterns.some((pattern) => matches(String(pattern), fact))
        );
      }),
  );
  return Object.fromEntries(holding.flatMap((rule) => Object.entries(rule)));
}

const OWN = record(await Bun.file(new URL("../renovate.json", import.meta.url)).json());

/** The prefix of a branch that waits for a person: `renovate/by-hand/<topic>`. */
const BY_HAND = "by-hand/";

/** Every object in `config`, itself included, however deep. */
function objects(config: unknown): ReturnType<typeof record>[] {
  if (isList(config)) return config.flatMap(objects);
  if (typeof config !== "object" || config === null) return [];
  return [record(config), ...Object.values(config).flatMap(objects)];
}

// A repo's CI skips the branches with the prefix, and Renovate reads a skipped
// check as green, so a branch that merged itself under the prefix would land
// untested. Renovate merges the two settings alike, the last place to set one
// winning, so a pair that is set together everywhere is decided together for
// every update. The likeliest wrong implementations are a rule that turns
// self-merge on for a package an earlier rule marked, and a rule whose
// automerge is switched while its prefix stays.
test.each([
  ["default.json", PRESET],
  ["renovate.json", OWN],
])("%s never sets automerge without the branch prefix that goes with it", (_file, config) => {
  const prefixFor = new Map<unknown, unknown>([
    [true, ""],
    [false, BY_HAND],
  ]);
  const deciding = objects(config).filter(
    (place) => "automerge" in place || "additionalBranchPrefix" in place,
  );
  expect(deciding.length).toBeGreaterThan(0);
  expect(
    deciding.filter(
      (place) => place["additionalBranchPrefix"] !== prefixFor.get(place["automerge"]),
    ),
  ).toEqual([]);
});

// The likeliest wrong implementation leaves a kind out of every rule. It then
// waits for a person because that is Renovate's default, unmarked, and each
// push to it runs a test that its landing runs again.
test.each<[Update, boolean]>([
  [{ name: "zod", type: "patch" }, true],
  [{ name: "zod", type: "minor" }, true],
  [{ name: "zod", type: "pin" }, true],
  [{ name: "actions/checkout", type: "digest" }, true],
  [{ name: "better-auth", type: "minor" }, true],
  [{ name: "oxlint", type: "minor" }, true],
  [{ name: "zod", type: "major" }, false],
  [{ name: "zod", type: "replacement" }, false],
  [{ name: "zod", type: "rollback" }, false],
  [{ name: "actions/checkout", type: "pinDigest" }, false],
  [{ type: "lockFileMaintenance" }, false],
  [{ name: "gokayo43/dev-config", type: "minor" }, false],
  [{ name: "gokayo43/dev-config-db", type: "digest" }, false],
  [{ name: "expo-camera", type: "patch" }, false],
  [{ name: "@expo/vector-icons", type: "patch" }, false],
  [{ name: "react-native", type: "minor" }, false],
  [{ name: "oxfmt", type: "minor" }, false],
])("%o merges itself: %p", (update, automerge) => {
  expect(decided(PRESET["packageRules"], update)).toMatchObject({
    automerge,
    additionalBranchPrefix: automerge ? "" : BY_HAND,
  });
});

// The format check fails on any formatter release that writes a file another
// way, until someone runs the formatter on the PR's branch and commits what it
// wrote, which Renovate never does. So every package that holds the program
// `bun-tools` runs is held here in one group that does not merge itself. A repo
// that pins one of them by hand has it at the version this package is on, and
// the likeliest wrong implementation states this repo's rule in the preset,
// where it moves that repo's copy ahead of the pin.
test.each(Object.keys(record(MANIFEST["optionalDependencies"])))(
  "%s moves in this repo alone, in a PR that never merges itself",
  (name) => {
    expect(decided(PRESET["packageRules"], { name })["enabled"]).toBe(false);
    expect(decided(OWN["packageRules"], { name })).toMatchObject({
      enabled: true,
      groupName: "bun-tools",
      automerge: false,
    });
  },
);

// The preset reaches a repo the day it lands, and this package only on the day
// that repo moves its pin. Until then the repo formats with oxfmt itself. The
// likeliest wrong implementation drops the rule with the tool, and a release
// that formats another way then stops the week's group.
test("oxfmt still moves in a PR of its own for a repo that has not moved to bun-tools", () => {
  expect(decided(PRESET["packageRules"], { name: "oxfmt" })).toMatchObject({
    groupName: "oxfmt",
    automerge: false,
  });
});

// The top-level strategy pins every range to one exact version, which is right
// for what a repo installs and wrong for what a library promises its host: a
// peer range rewritten to one version refuses every host on another one the
// range allowed (gokayo43/dev-config#122). The rule that exempts them has to
// come after every rule that could set a strategy, since Renovate's last
// matching rule wins. The wrong implementation is the pin left to reach them.
test("a peer range and an engines range are never pinned to one version", () => {
  const rules = (isList(PRESET["packageRules"]) ? PRESET["packageRules"] : []).map(record);
  const strategies = rules.filter((rule) => rule["rangeStrategy"] !== undefined);
  const last = strategies.at(-1);
  expect(PRESET["rangeStrategy"]).toBe("pin");
  expect(last?.["matchDepTypes"]).toEqual(["engines", "peerDependencies"]);
  expect(last?.["rangeStrategy"]).toBe("auto");
});

/**
 * ci.yml validates the preset with the newest Renovate, an 18 second download,
 * so the step leaves it out where nothing it reads moved.
 */
describe("when CI validates the preset", () => {
  const PRESET_FILE: Tree = { "default.json": "{}", ".github/workflows/ci.yml": "a", other: "a" };
  const VALIDATE = ciStep("suite", "Validate the Renovate preset");
  const NPX = "#!/bin/sh\necho validated\nexit 3\n";

  /** The step's run over the last of `trees`, against `base` or else the commit before it. */
  async function validation(trees: readonly Tree[], base?: string) {
    await using repo = await history(...trees);
    await using bin = await materialise({ npx: NPX });
    await chmod(join(bin.root, "npx"), 0o755);
    const proc = Bun.spawn(["bash", "-c", VALIDATE], {
      cwd: repo.root,
      env: {
        ...process.env,
        PATH: `${bin.root}:${process.env["PATH"] ?? ""}`,
        BASE: base ?? repo.revs.at(-2) ?? "",
      },
      stdout: "pipe",
      stderr: "ignore",
    });
    const said = await new Response(proc.stdout).text();
    return { status: await proc.exited, validated: said.includes("validated") };
  }

  // Exit 3 is the stand-in's own, so it also shows that a refusal fails the step.
  const VALIDATED = { status: 3, validated: true };

  test("not where neither the preset nor the command moved", async () => {
    expect(await validation([PRESET_FILE, { ...PRESET_FILE, other: "b" }])).toEqual({
      status: 0,
      validated: false,
    });
  });

  test.each(["default.json", ".github/workflows/ci.yml"])("where %s moved", async (file) => {
    expect(await validation([PRESET_FILE, { ...PRESET_FILE, [file]: "b" }])).toEqual(VALIDATED);
  });

  // The nightly has no base, a new branch's is zeros, and a rewritten one's is
  // a commit the clone may lack.
  test.each(["", "0".repeat(40), "1234567890".repeat(4)])(
    "where the base is '%s', which says nothing of what moved",
    async (base) => {
      expect(await validation([PRESET_FILE, PRESET_FILE], base)).toEqual(VALIDATED);
    },
  );
});
