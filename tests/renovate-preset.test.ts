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

const NON_MAJOR = new Set(["patch", "minor", "pin", "digest"]);

/** Whether a rule can match a patch, minor, pin or digest update. */
function reachesNonMajor(rule: ReturnType<typeof record>): boolean {
  const types = rule["matchUpdateTypes"];
  return !isList(types) || types.some((type) => NON_MAJOR.has(String(type)));
}

// Renovate gives a grouped branch automerge only when every update in it has it
// (`config.upgrades.every((upgrade) => upgrade.automerge)`), so one update that
// may not merge itself, left in a group whose others may, stops the whole group
// merging itself. The wrong implementation is a rule that switches self-merge
// off for some package, such as the dev-config pins, and leaves it in
// "non-major dependencies".
test("an update that may not merge itself never rides in a group that does", () => {
  const rules = (isList(PRESET["packageRules"]) ? PRESET["packageRules"] : []).map(record);
  const held = rules.filter((rule) => rule["automerge"] === false && reachesNonMajor(rule));
  const merging = new Set(
    rules.filter((rule) => rule["automerge"] !== false).map((rule) => rule["groupName"]),
  );
  expect(held.length).toBeGreaterThan(0);
  expect(
    held
      .filter((rule) => typeof rule["groupName"] !== "string" || merging.has(rule["groupName"]))
      .map((rule) => String(rule["description"])),
  ).toEqual([]);
});

const MANIFEST = record(await Bun.file(new URL("../package.json", import.meta.url)).json());

/** What `rules` decide for the package `name`, the last matching rule winning, as in Renovate. */
function decided(rules: unknown, name: string): ReturnType<typeof record> {
  const holding = (isList(rules) ? rules : [])
    .map(record)
    .filter(
      (rule) =>
        isList(rule["matchPackageNames"]) &&
        rule["matchPackageNames"].some((pattern) => new Bun.Glob(String(pattern)).match(name)),
    );
  return Object.fromEntries(holding.flatMap((rule) => Object.entries(rule)));
}

const OWN = record(await Bun.file(new URL("../renovate.json", import.meta.url)).json());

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
    expect(decided(PRESET["packageRules"], name)["enabled"]).toBe(false);
    expect(decided(OWN["packageRules"], name)).toMatchObject({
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
  expect(decided(PRESET["packageRules"], "oxfmt")).toMatchObject({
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
