import { describe, expect, test } from "bun:test";

import { databaseGatesOf, notDatabaseGates } from "../.github/actions/repo-contract/ci-workflow.ts";
import { repoContract } from "../.github/actions/repo-contract/repo-contract.ts";
import { containing } from "./matchers.ts";
import {
  CLEAN,
  contract,
  DEFAULTS,
  manifestWith,
  PIN,
  withBunfig,
  withSpec,
  workflow,
} from "./repo-contract-fixture.ts";
import { materialise, type Tree, without } from "./tree.ts";

/** The two shared bases as a consuming repo names them. */
const BASES = {
  oxlint: "./node_modules/@gokayo43/dev-config/oxlint.base.json",
  designSystem: "./node_modules/@gokayo43/dev-config/design-system.base.json",
};

// The word the caller's workflow writes, before any rule reads it. The action
// is called directly as well as through check.yml — this repo's own ci.yml does
// — so the vocabulary is graded here rather than only at the workflow's guard.
describe("the database gates a call asks for", () => {
  test.each(["postgres", "external", "none"])("%s is one of them", (value) => {
    expect(databaseGatesOf(value)).toBe(value);
  });

  // `none` is what switches every database rule off, so a value nobody defined
  // must not fall through to it: the wrong implementation is any "is it
  // postgres?" test, which reads every typo as "this repo has no database" and
  // sheds the backup script, the rehearsed restore and the upgrade gate in
  // silence. The refusal names the value back, because a typo is only findable
  // if the diagnostic quotes it.
  test.each(["true", "false", "Postgres", "mariadb", "", " none"])(
    "a value nobody defined (%j) is refused rather than read as none",
    (value) => {
      expect(databaseGatesOf(value)).toBeUndefined();
      expect(notDatabaseGates(value)).toContain(JSON.stringify(value));
    },
  );
});

describe("repo contract", () => {
  test("a repo that declares everything passes", async () => {
    expect(await contract(CLEAN)).toEqual([]);
  });

  // The wrong implementations know one package manager, or look at the root alone.
  test("another package manager's lockfile is refused, wherever it is", async () => {
    const lockfiles = ["apps/api/yarn.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"];
    const tree = { ...CLEAN, ...Object.fromEntries(lockfiles.map((path) => [path, "\n"])) };
    await using repo = await materialise(tree, [".env.example"]);
    const problems = await repoContract(repo.root, DEFAULTS);
    expect(new Set(problems.map(({ file }) => file))).toEqual(new Set(lockfiles));
    for (const { message } of problems) expect(message).toContain("bun.lock is the only lockfile");
  });

  test.each([
    ["tsconfig.json", "tsconfig.json is missing"],
    [".oxlintrc.json", ".oxlintrc.json is missing"],
    ["knip.ts", "knip.ts is missing"],
    ["bunfig.toml", "bunfig.toml is missing"],
    ["lefthook.yml", "lefthook.yml is missing"],
    ["CONTEXT.md", "domain glossary is missing"],
    ["CLAUDE.md", "CLAUDE.md is missing"],
    [".github/workflows/ci.yml", ".github/workflows/ci.yml is missing"],
  ])("a repo with no %s is refused", async (path, message) => {
    expect(await contract(without(CLEAN, path))).toEqual([containing(message)]);
  });

  // CLEAN carries no docs/adr, so the first case above already says a tree
  // without one passes. This is the other half: the directory is no longer part
  // of the spine, and it is not a violation either while the fleet still holds
  // ADRs the per-repo folds under #26 have yet to take out.
  test("a decision-log directory is neither required nor refused", async () => {
    expect(await contract({ ...CLEAN, "docs/adr/0001-something.md": "# 1. Something\n" })).toEqual(
      [],
    );
  });

  test("a JSON knip config cannot reach the shared base, so it is refused outright", async () => {
    const names = ["knip.json", "knip.jsonc", ".knip.json", ".knip.jsonc"];
    const tree = { ...CLEAN, ...Object.fromEntries(names.map((name) => [name, "{}"])) };
    expect(await contract(tree)).toEqual(
      names.map((name) => containing(`${name} is resolved before knip.ts`)),
    );
  });

  test("bunfig has to hold new releases, pin exactly, and floor coverage", async () => {
    expect(
      await contract({
        ...CLEAN,
        "bunfig.toml": "[install]\nminimumReleaseAge = 0\nexact = false\n",
      }),
    ).toEqual([
      containing("minimumReleaseAge"),
      containing("[install] exact must be true"),
      containing("coverageThreshold"),
    ]);
  });

  // The key bun reads is `exact`; `saveExact` is a name it ignores. Probed as a
  // matched pair on both ends of the range this fleet runs, HOME neutralised so
  // no user bunfig decides it: `bun add lodash` writes `4.18.1` under
  // `exact = true` on 1.3.11 and 1.4.0, and `^4.18.1` under `saveExact = true`
  // on both — which is what declaring neither does. So the wrong implementation
  // is the one this replaces: it passed the second tree, whose next `bun add`
  // writes a range straight past the release-age window above it.
  test.each([
    ["exact = true", "exact = true\n", []],
    ["saveExact = true", "saveExact = true\n", [containing("[install] exact must be true")]],
    [
      "both, with exact false",
      "saveExact = true\nexact = false\n",
      [containing("[install] exact must be true")],
    ],
    ["neither", "", [containing("[install] exact must be true")]],
  ])("a bunfig that pins with %s", async (_what, pinning, expected) => {
    expect(await contract(withBunfig({ pinning }))).toEqual([...expected]);
  });

  // A floor was checked for being declared, and `0` is declared. Bun enforces
  // nothing for a floor at or below zero, an empty table, or a key outside the
  // three it reads — it ignores each in silence (bun 1.4.0) — so the wrong
  // implementation here is the one that reads the field's presence instead of
  // what bun does with its value, and every case below passes it.
  test.each([
    ["0", "0"],
    ["a table of zeroes", "{ lines = 0, functions = 0 }"],
    ["an empty table", "{  }"],
    ["a floor bun does not read", "{ line = 0.9 }"],
  ])("a coverage floor that is %s is refused", async (_what, threshold) => {
    expect(await contract(withBunfig({ test: `coverageThreshold = ${threshold}\n` }))).toEqual([
      containing("coverageThreshold must be a floor a run can fail"),
    ]);
  });

  test.each([
    ["a number above 0", "0.75"],
    ["a table of floors above 0", "{ lines = 0.75, statements = 0.9 }"],
  ])("a coverage floor that is %s passes", async (_what, threshold) => {
    expect(await contract(withBunfig({ test: `coverageThreshold = ${threshold}\n` }))).toEqual([]);
  });

  // Collection belongs to the run CI makes — docs/gates/test-suite.md. Three
  // wrong implementations are graded here, one per row. Asking for the bunfig
  // line refuses row 1. Grading only `true` passes row 2, which is the worse
  // tree of the two: bun takes `coverage = false` over CI's --coverage
  // (probed, 1.4.0 and 1.3.11), so that repo declares a floor, satisfies this
  // gate, and is graded by nothing. Not grading the key at all passes row 3,
  // whose author's every scoped run is red instead.
  test.each([
    ["says nothing about collection", "", []],
    [
      "vetoes the collection CI asks for",
      "coverage = false\n",
      [containing("[test] coverage decides where the floor is applied")],
    ],
    [
      "collects, flooring every run its author makes",
      "coverage = true\n",
      [containing("[test] coverage decides where the floor is applied")],
    ],
  ])("a floored bunfig that %s", async (_what, line, expected) => {
    const floored = `${line}coverageThreshold = { lines = 0.75, functions = 0.75 }\n`;
    expect(await contract(withBunfig({ test: floored }))).toEqual(expected);
  });

  // `Bun.TOML.parse` throws, so a bunfig nobody can read used to leave the step
  // with a parse error naming no file, and took the findings every other check
  // had already produced with it. The wrong implementation is the one that
  // parses this file outside the rescue the other configs are read through.
  test("a bunfig nothing can parse is named, not thrown past", async () => {
    const problems = await contract({ ...CLEAN, "bunfig.toml": "not toml at all\n" });
    expect(problems).toEqual([containing("is not valid TOML")]);
  });

  // The same as the bunfig above, for the two YAML files this gate reads. A
  // parse that throws leaves the step with an error naming no file and takes
  // every finding the other checks had already produced with it.
  test.each([
    ["lefthook.yml", "lefthook.yml"],
    [".github/workflows/ci.yml", ".github/workflows/ci.yml"],
  ])("a %s nothing can parse is named, not thrown past", async (_name, file) => {
    const problems = await contract({ ...CLEAN, [file]: "key: [unclosed\n" });
    expect(problems).toEqual([containing("is not valid YAML")]);
  });

  test("a tracked .env is refused", async () => {
    await using repo = await materialise(CLEAN, [".env.example", ".env"]);
    expect((await repoContract(repo.root, DEFAULTS)).map(({ message }) => message)).toEqual([
      containing(".env is tracked"),
    ]);
  });

  // Not tracked yet, so nothing else here would refuse it: the next `git add`
  // is what commits it.
  test("a .env that git would take is refused", async () => {
    expect(await contract({ ...CLEAN, ".gitignore": "node_modules\n" })).toEqual([
      ".env must be gitignored",
    ]);
  });

  test("an untracked .env.example is refused", async () => {
    await using repo = await materialise(CLEAN, []);
    expect((await repoContract(repo.root, DEFAULTS)).map(({ message }) => message)).toEqual([
      containing(".env.example must be tracked"),
    ]);
  });

  test("a blanket .env.* rule with no negations swallows the files that must ship", async () => {
    expect(await contract({ ...CLEAN, ".gitignore": "node_modules\n.env\n.env.*\n" })).toEqual([
      containing(".env.example is caught"),
      containing(".env.enc is caught"),
    ]);
  });

  // Every value but `none` replays this repo's schema through that script —
  // check.yml's own job, or the wrapper workflow that took it over — so the
  // wrong implementation is the one that asks for the script only where the
  // Postgres job runs, and lets a wrapper's consumer drop the entry point the
  // wrapper replays through.
  test.each([
    ["postgres", [containing("db:migrate")]],
    ["external", [containing("db:migrate")]],
    ["none", []],
  ] as const)(
    "db:migrate is required of a repo whose caller runs database gates (%s)",
    async (database, expected) => {
      const tree = manifestWith((contents) => {
        delete contents.scripts?.["db:migrate"];
      });
      expect(await contract(tree, { database })).toEqual([...expected]);
    },
  );

  test("a CI call pinned to a tag is refused", async () => {
    const floating = (CLEAN[".github/workflows/ci.yml"] ?? "").replace(`@${PIN}`, "@v0.6.0");
    expect(await contract({ ...CLEAN, ".github/workflows/ci.yml": floating })).toEqual([
      containing("40-character commit SHA"),
    ]);
  });

  test("a CI workflow that calls something else entirely is refused", async () => {
    expect(
      await contract({
        ...CLEAN,
        ".github/workflows/ci.yml": workflow(
          `  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo green\n`,
        ),
      }),
    ).toEqual([containing("check.yml")]);
  });
});

describe("the CI workflow cancels a run a newer push replaced", () => {
  const CANCEL =
    "`cancel-in-progress: true` — a run a newer push has replaced holds a runner until it finishes";
  const GROUP =
    "has to name both `github.ref` and `github.event_name`, each inside `${{ }}`, as `ci-${{ github.ref }}-${{ github.event_name }}` does — the ref keeps a push from cancelling another branch's run, and the event keeps a push from cancelling a nightly and a nightly from cancelling a push";

  /** CLEAN's workflow with its concurrency block replaced by `block`, or by nothing. */
  function withConcurrency(block: string): Tree {
    const ci = (CLEAN[".github/workflows/ci.yml"] ?? "").replace(
      /^concurrency:\n(?: {2}.*\n)+/m,
      block,
    );
    return { ...CLEAN, ".github/workflows/ci.yml": ci };
  }

  test("a workflow with no concurrency block is refused on both counts", async () => {
    expect(await contract(withConcurrency(""))).toEqual([containing(CANCEL), containing(GROUP)]);
  });

  test("a run that is queued behind rather than cancelled is refused", async () => {
    const queued =
      "concurrency:\n  group: ci-${{ github.ref }}-${{ github.event_name }}\n  cancel-in-progress: false\n";
    expect(await contract(withConcurrency(queued))).toEqual([containing(CANCEL)]);
  });

  // The event is the half a group is likeliest to be written without, since
  // the ref alone is what most workflows carry. `github.ref_name` kills a
  // substring match, which reads it as the ref it is not.
  test.each([
    ["omits the event", "ci-${{ github.ref }}"],
    ["omits the ref", "ci-${{ github.event_name }}"],
    ["names ref_name rather than the ref", "ci-${{ github.ref_name }}-${{ github.event_name }}"],
    // Outside an expression the names are text, and every run shares the one
    // fixed group they spell. A match on the names alone reads it as both.
    ["spells both names outside an expression", "github.ref-github.event_name"],
  ])("a group that %s is refused", async (_what, group) => {
    const block = `concurrency:\n  group: ${group}\n  cancel-in-progress: true\n`;
    expect(await contract(withConcurrency(block))).toEqual([containing(GROUP)]);
  });

  // The exemption waives the shape of the call, not this rule, so a workflow
  // the concurrency rule cannot read is reported under it, once. The wrong
  // implementation leaves a missing or unreadable file to the call, whose
  // problems the exemption drops, and an exempt repo is told nothing.
  test.each([
    ["is missing", without(CLEAN, ".github/workflows/ci.yml")],
    ["will not parse", { ...CLEAN, ".github/workflows/ci.yml": "key: [unclosed\n" }],
  ])("under ci-call, a workflow that %s is reported for the block", async (_what, tree) => {
    expect(await contract(tree, { exemptions: ["ci-call"] })).toEqual([
      containing("`concurrency` block cannot be read"),
    ]);
  });

  // `ci-call` waives the shape of the call into check.yml, and a repo whose CI
  // is its own jobs still holds a runner with each run a newer push replaced. The wrong implementation
  // puts the rule among the call's problems, which the exemption drops.
  test("ci-call does not waive it", async () => {
    expect(await contract(withConcurrency(""), { exemptions: ["ci-call"] })).toEqual([
      containing(CANCEL),
      containing(GROUP),
    ]);
  });
});

describe("a manifest that will not parse", () => {
  // Absent and unreadable are different states, and only one of them is fixed
  // by writing a package.json.
  test("an unreadable root says so, rather than claiming the file is missing", async () => {
    const problems = await contract({ ...CLEAN, "package.json": "{ oops" });
    expect(problems).toEqual([containing("is not valid JSON")]);
    expect(problems[0]).not.toContain("has no package.json");
  });

  // JSON.parse answers null, a number or an array as readily as an object, and
  // every check here goes straight to a field of one.
  test.each(["null", "42", "[]", '"a string"'])(
    "a root manifest that is JSON but not an object (%s) is refused, not crashed on",
    async (text) => {
      expect(await contract({ ...CLEAN, "package.json": text })).toEqual([
        containing("is not an object — the top level of this JSON file is"),
      ]);
    },
  );

  // A config read by name, which this gate takes in the dialect that invites a
  // comment beside an entry — so the diagnostic names that dialect, not JSON.
  test("a config that is JSON but not an object says so, rather than failing to extend", async () => {
    expect(await contract({ ...CLEAN, "tsconfig.json": "null" })).toEqual([
      containing("the top level of this JSON with comments file is null"),
    ]);
  });

  // The file is there, so "missing" is the wrong diagnostic and the crash it
  // used to be was no diagnostic at all.
  test("a config that will not parse is named", async () => {
    const problems = await contract({ ...CLEAN, ".oxlintrc.json": "{ oops" });
    expect(problems).toEqual([containing("is not valid JSON")]);
  });

  // Both configs read here are JSON with comments by their own specification —
  // oxlint's schema sets `allowComments`, TypeScript has always allowed them —
  // and the README tells a repo to write the reason for an override beside it.
  // A gate that refused the reason it asked for is the shape this pins.
  test("a reason written beside a config entry is not a parse failure", async () => {
    const commented = `{
  // The base, and the one rule this repo has a reason to differ on.
  "extends": ["./node_modules/@gokayo43/dev-config/oxlint.base.json"],
  "rules": {
    /* Reads a URL out of a fixture, so a bare "//" is data here. */
    "no-console": "off",
  },
}`;
    expect(await contract({ ...CLEAN, ".oxlintrc.json": commented })).toEqual([]);
    expect(
      await contract({
        ...CLEAN,
        "tsconfig.json":
          '{\n  // inherited\n  "extends": "@gokayo43/dev-config/tsconfig.base.json"\n}',
      }),
    ).toEqual([]);
  });

  // The `$schema` line of every config here holds `https://` — a stripper that
  // reads `//` inside a string as a comment eats the rest of that line and the
  // file stops parsing, which is a worse failure than the one being fixed.
  test("a comment marker inside a string is data", async () => {
    const withUrl = `{
  "$schema": "https://raw.githubusercontent.com/oxc-project/oxc/main/npm/oxlint/configuration_schema.json",
  "extends": ["./node_modules/@gokayo43/dev-config/oxlint.base.json"]
}`;
    expect(await contract({ ...CLEAN, ".oxlintrc.json": withUrl })).toEqual([]);
  });

  test("an absent root still says it is absent", async () => {
    expect(await contract(without(CLEAN, "package.json"))).toEqual([
      containing("the repo has no package.json"),
    ]);
  });

  // One bad workspace manifest used to reject the batch and take every finding
  // the good ones had already produced with it.
  test("an unreadable workspace manifest is named, and the rest are still read", async () => {
    await using repo = await materialise(
      {
        ...CLEAN,
        "apps/api/package.json": "{ oops",
        "apps/web/package.json": JSON.stringify({ dependencies: { knip: "^6.38.0" } }),
      },
      [".env.example"],
    );
    const problems = (await repoContract(repo.root, DEFAULTS)).map(
      ({ file, message }) => `${file ?? ""}: ${message}`,
    );
    expect(problems).toEqual([
      containing("apps/api/package.json: is not valid JSON"),
      containing("apps/web/package.json: dependencies.knip is declared as '^6.38.0'"),
    ]);
  });
});

describe("contract exemptions", () => {
  test("docs-spine waives the glossary and CLAUDE.md", async () => {
    const stripped = without(without(CLEAN, "CONTEXT.md"), "CLAUDE.md");
    expect(await contract(stripped, { exemptions: ["docs-spine"] })).toEqual([]);
  });

  test("config-lineage waives where the configs inherit from, not whether they exist", async () => {
    const own: Tree = {
      ...CLEAN,
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
      ".oxlintrc.json": JSON.stringify({ extends: ["./oxlint.base.json"] }),
      "knip.ts": 'import { base } from "./knip.base.ts";\nexport default { ...base };\n',
    };
    expect(await contract(own)).toEqual([
      containing("tsconfig.json must extend"),
      containing(".oxlintrc.json must extend"),
      containing("knip.ts must import base from"),
    ]);
    expect(await contract(own, { exemptions: ["config-lineage"] })).toEqual([]);
    expect(
      await contract(without(own, "tsconfig.json"), { exemptions: ["config-lineage"] }),
    ).toEqual([containing("tsconfig.json is missing")]);
  });

  test("ci-call waives the pinned call, and secrets the environment", async () => {
    const stripped = {
      ...without(CLEAN, ".env.example"),
      ".github/workflows/ci.yml": workflow("  test:\n    runs-on: ubuntu-latest\n"),
    };
    await using repo = await materialise(stripped);
    expect(
      (await repoContract(repo.root, { ...DEFAULTS, exemptions: ["ci-call", "secrets"] })).map(
        ({ message }) => message,
      ),
    ).toEqual([]);
    expect((await repoContract(repo.root, DEFAULTS)).map(({ message }) => message)).toEqual([
      containing(".env.example must be tracked"),
      containing("no job calls gokayo43/dev-config/.github/workflows/check.yml"),
    ]);
  });

  test("an exemption nobody defined fails rather than waiving anything", async () => {
    expect(await contract(CLEAN, { exemptions: ["docs_spine"] })).toEqual([
      containing("'docs_spine' is not a contract fact"),
    ]);
  });
});

// An `off` is the one override that argues nothing for itself: it says a rule
// the repo inherits does not apply here, and leaves the next reader no way to
// tell that from a rule switched off to get a run green. Tightening one or
// reconfiguring it argues in what it now demands, and is not gated.
describe("a base rule the repo turns off", () => {
  /** The clean tree with an oxlint config written out in full, comments and all. */
  function withConfig(body: string): Tree {
    return {
      ...CLEAN,
      ".oxlintrc.json": `{
  "extends": ["./node_modules/@gokayo43/dev-config/oxlint.base.json"],
${body}
}`,
    };
  }

  const NO_REASON = containing("no-console is turned off with no reason");

  const REASON = "// The gates read files nobody typechecks, and a console line is the report.";

  test("with nothing above it, it is refused", async () => {
    expect(await contract(withConfig(`  "rules": {\n    "no-console": "off"\n  }`))).toEqual([
      NO_REASON,
    ]);
  });

  // The wrong implementation reads "there is a line above it" rather than "that
  // line is a comment", and another rule's entry is the line it waves through.
  test("with another entry above it, it is refused", async () => {
    expect(
      await contract(
        withConfig(`  "rules": {\n    "no-debugger": "error",\n    "no-console": "off"\n  }`),
      ),
    ).toEqual([NO_REASON]);
  });

  // "Immediately above" is the whole convention: a reason a blank line away is
  // a reason for whatever used to be between them.
  test("with the reason a blank line away, it is refused", async () => {
    expect(
      await contract(withConfig(`  "rules": {\n    ${REASON}\n\n    "no-console": "off"\n  }`)),
    ).toEqual([NO_REASON]);
  });

  test("with the reason written immediately above it, it passes", async () => {
    expect(
      await contract(withConfig(`  "rules": {\n    ${REASON}\n    "no-console": "off"\n  }`)),
    ).toEqual([]);
  });

  // The reason is prose, and prose is written in either spelling of a comment.
  test("a block comment is a reason like any other", async () => {
    expect(
      await contract(
        withConfig(
          `  "rules": {\n    /* A console line is the gate's report. */\n    "no-console": "off"\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // The wrong implementation gates every override rather than the one that
  // argues nothing, and turns "this repo demands more than the base" into work.
  test("a rule tightened or reconfigured needs no reason", async () => {
    expect(
      await contract(
        withConfig(
          `  "rules": {\n    "no-console": "error",\n    "no-debugger": "warn",\n    "max-lines": ["error", { "max": 400 }]\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // oxlint takes a setting as a bare string or as the head of an array carrying
  // the rule's options; the wrong implementation reads only the first.
  test("the array spelling of off is the same off", async () => {
    const entry = `"no-console": ["off", { "allow": ["error"] }]`;
    expect(await contract(withConfig(`  "rules": {\n    ${entry}\n  }`))).toEqual([NO_REASON]);
    expect(await contract(withConfig(`  "rules": {\n    ${REASON}\n    ${entry}\n  }`))).toEqual(
      [],
    );
  });

  // `AllowWarnDeny` documents `"allow"` as the synonym of `"off"` and `0` as
  // the number that means it, and oxlint honours all three (probed against
  // 1.80). A check that knew only the word `off` would pass a rule switched off
  // in either of the other two spellings, in silence, which is the whole
  // failure this gate exists to stop.
  test.each([
    ['"allow"', `"no-console": "allow"`],
    ["0", `"no-console": 0`],
    ['["allow", …]', `"no-console": ["allow", { "allow": ["error"] }]`],
    ["[0]", `"no-console": [0]`],
  ])("the %s spelling of off is the same off", async (_what, entry) => {
    expect(await contract(withConfig(`  "rules": {\n    ${entry}\n  }`))).toEqual([NO_REASON]);
    expect(await contract(withConfig(`  "rules": {\n    ${REASON}\n    ${entry}\n  }`))).toEqual(
      [],
    );
  });

  // The on-spellings, including the two numbers, so the gate cannot pass by
  // demanding a reason for every entry it meets.
  test("a rule left on in any spelling needs no reason", async () => {
    expect(
      await contract(
        withConfig(
          `  "rules": {\n    "no-console": "deny",\n    "no-debugger": 2,\n    "no-empty": 1\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // A category switched off takes every rule in it with it, which is a bigger
  // silence than any single entry and was the one this gate first missed.
  test("a category switched off carries a reason too", async () => {
    expect(await contract(withConfig(`  "categories": {\n    "correctness": "off"\n  }`))).toEqual([
      containing("correctness is turned off with no reason"),
    ]);
    expect(
      await contract(
        withConfig(
          `  "categories": {\n    // Every rule in it is stated by name below.\n    "correctness": "allow"\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // `GlobalValue` is its own vocabulary and `"off"` is one of its words, so a
  // check that searched the file for the word rather than walking to the block
  // would demand a reason for declaring a global. The same for the options
  // object hanging off a rule that IS on.
  test("an off that is not a rule being switched off is left alone", async () => {
    expect(
      await contract(
        withConfig(
          `  "globals": {\n    "structuredClone": "off"\n  },\n  "rules": {\n    "no-restricted-syntax": ["error", { "selector": "x", "message": "off" }]\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // An override block is where a rule is most often switched off — for one
  // directory, or one file kind — so a check that read only the top level would
  // grade every place but the one an off is usually written.
  test("an off inside an override block is read too", async () => {
    const block = (reason: string): string =>
      `  "overrides": [\n    {\n      "files": ["scripts/**"],\n      "rules": {\n${reason}        "no-console": "off"\n      }\n    }\n  ]`;
    expect(await contract(withConfig(block("")))).toEqual([NO_REASON]);
    expect(
      await contract(withConfig(block(`        // A script's output is its interface.\n`))),
    ).toEqual([]);
  });
  // A `\"` inside a string ends nothing. A walk that read it as the closing
  // quote reads the rest of the file shifted by one string — every path wrong
  // and every switch-off after it missed, silently.
  test("an escaped quote inside a string does not end it", async () => {
    const quoted = String.raw`"no-restricted-syntax": ["error", { "message": "say \"}\" here" }]`;
    expect(
      await contract(withConfig(`  "rules": {\n    ${quoted},\n    "no-console": "off"\n  }`)),
    ).toEqual([NO_REASON]);
  });

  // A gate that names the file and not the line makes the reader search a
  // config that may hold a hundred rules; `report` writes `line=` beside
  // `file=` so the annotation lands on the entry itself.
  test("the finding names the line the entry sits on", async () => {
    await using repo = await materialise(
      withConfig(`  "rules": {\n    "no-debugger": "error",\n    "no-console": "off"\n  }`),
      [".env.example"],
    );
    expect(
      (await repoContract(repo.root, DEFAULTS))
        .filter(({ message }) => message.includes("turned off"))
        .map(({ file, line }) => `${file ?? ""}:${line ?? 0}`),
    ).toEqual([".oxlintrc.json:5"]);
  });
  // A reason is owed per switch-off, not per line: a comment above two entries
  // says nothing about which of them it excuses, and no reader can recover the
  // difference. So a switch-off sharing its line with any other entry is
  // refused outright, which is the state that makes the ambiguity
  // unrepresentable rather than merely discouraged.
  test("a second entry on the line takes the reason's meaning with it", async () => {
    expect(
      await contract(
        withConfig(
          `  "rules": {\n    ${REASON}\n    "no-console": "off", "no-debugger": "off"\n  }`,
        ),
      ),
    ).toEqual([
      containing("no-console shares its line with another entry"),
      containing("no-debugger shares its line with another entry"),
    ]);
  });

  // The boundary of the rule above, stated as its own case: what makes a line
  // ambiguous is a second thing a reason could be about, and the `"rules"` key
  // itself is not one. A lone switch-off written inline is unambiguous, and
  // refusing it would be a formatting mandate rather than this rule.
  test("a lone switch-off written inline is unambiguous and passes", async () => {
    expect(await contract(withConfig(`  ${REASON}\n  "rules": { "no-console": "off" }`))).toEqual(
      [],
    );
  });

  // The predicate this replaces was a filter over the line, so one comment
  // excused however many switch-offs were written under it.
  test("ten switch-offs behind one comment are ten findings", async () => {
    const rules = Array.from({ length: 10 }, (_, at) => `unicorn/r${at}`);
    const entries = rules.map((rule) => `"${rule}": "off"`).join(", ");
    expect(await contract(withConfig(`  "rules": {\n    ${REASON}\n    ${entries}\n  }`))).toEqual(
      rules.map((rule) => containing(`${rule} shares its line with another entry`)),
    );
  });

  // One argument routinely retires several rules at once, and the fleet's own
  // configs are written that way: this block is a consuming repo's, four
  // categories under one paragraph. The implementation this replaces credited the
  // first entry of the group and refused the other three — eight findings across
  // that one file — which asks for the same paragraph copied under each key.
  test("a reason above a group of entries covers the group", async () => {
    const group = `  "categories": {
    // The pedantic & style opinion sets are deliberately NOT adopted: run at
    // "warn" they emit ~31k diagnostics from rules that contradict established
    // house conventions. That is noise, not signal.
    "pedantic": "off",
    "style": "off",
    "restriction": "off",
    "nursery": "off"
  }`;
    expect(await contract(withConfig(group))).toEqual([]);
  });

  // The group's other end. A blank line is what closes it — a reason on the far
  // side of one is a reason for whatever used to be between them, which is the
  // rule the single-entry case already states, and a walk that stepped over
  // entries without stopping at blank lines would spend one comment on a whole
  // block.
  test("a blank line closes the group the reason covers", async () => {
    const split = `  "rules": {\n    ${REASON}\n    "no-debugger": "off",\n\n    "no-console": "off"\n  }`;
    expect(await contract(withConfig(split))).toEqual([NO_REASON]);
  });

  // And what continues the group is a switch-off, never an entry: a rule left
  // ON is a different subject, so the comment above THAT is about it staying
  // on. `oxlint.base.json` is the tree this was found on — a `"warn"` sits
  // between the JSX runtime's reason and `oxc/no-map-spread` — and a walk that
  // stepped over entries handed the first argument to the second, silently.
  test("a rule left on closes the group the reason covers", async () => {
    const between = `  "rules": {\n    ${REASON}\n    "no-debugger": "off",\n    "no-empty": "warn",\n    "no-console": "off"\n  }`;
    expect(await contract(withConfig(between))).toEqual([NO_REASON]);
  });

  // And the block's own opening line is not an entry, so a comment above it is
  // about the block: spending it on the switch-offs inside would be this gate
  // accepting "here are the rules" as an argument for turning one off.
  test("a reason above the block itself covers nothing inside it", async () => {
    expect(
      await contract(withConfig(`  ${REASON}\n  "rules": {\n    "no-console": "off"\n  }`)),
    ).toEqual([NO_REASON]);
  });

  // A comment that says nothing is the empty waiver `allowlistFrom` already
  // refuses; a gate that took the comment's existence for a reason asks for a
  // token, not an argument.
  test.each(["//", "//   ", "/**/", "/*   */", "/* */", "//\n    //"])(
    "an empty comment (%j) is not a reason",
    async (empty) => {
      expect(
        await contract(withConfig(`  "rules": {\n    ${empty}\n    "no-console": "off"\n  }`)),
      ).toEqual([NO_REASON]);
    },
  );

  // A block comment carried over several lines is one reason, and the line
  // directly above the entry is its last — which on its own says nothing.
  test("a reason spread over several comment lines is still a reason", async () => {
    expect(
      await contract(
        withConfig(
          `  "rules": {\n    /*\n     * The gates read files nobody typechecks.\n     */\n    "no-console": "off"\n  }`,
        ),
      ),
    ).toEqual([]);
  });

  // oxlint decodes the config before it reads a setting out of it, so a gate
  // comparing raw bytes disagrees with the linter about the same file.
  test("an escaped spelling of off is the same off", async () => {
    const escaped = String.raw`"no-console": "\u006ff\u0066"`;
    expect(await contract(withConfig(`  "rules": {\n    ${escaped}\n  }`))).toEqual([NO_REASON]);
    expect(await contract(withConfig(`  "rules": {\n    ${REASON}\n    ${escaped}\n  }`))).toEqual(
      [],
    );
  });

  // `typeAware: false` takes every type-aware rule in the base with it — twelve
  // at `error` — and `bun run lint` passes no flag that puts them back.
  test("type-aware linting left on needs no reason", async () => {
    expect(
      await contract(withConfig(`  "options": { "typeAware": true },\n  "rules": {}`)),
    ).toEqual([]);
  });

  test("turning type-aware linting off carries a reason like any switch-off", async () => {
    const off = `  "options": {\n    "typeAware": false\n  },\n  "rules": {}`;
    expect(await contract(withConfig(off))).toEqual([
      containing("typeAware is turned off with no reason"),
    ]);
    expect(
      await contract(
        withConfig(
          `  "options": {\n    // The types of the generated client are not checked in yet.\n    "typeAware": false\n  },\n  "rules": {}`,
        ),
      ),
    ).toEqual([]);
  });
});

// A rule switched off in a file this gate never opens is switched off just the
// same. Both of these replace what the root config says rather than adding to
// it, and neither leaves the root config a reader could get the answer from.
describe("a second place lint config can come from", () => {
  test("a second extends target is refused", async () => {
    expect(
      await contract({
        ...CLEAN,
        ".oxlintrc.json": JSON.stringify({
          extends: ["./node_modules/@gokayo43/dev-config/oxlint.base.json", "./lint-relax.json"],
        }),
        "lint-relax.json": JSON.stringify({ rules: { "no-console": "off" } }),
      }),
    ).toEqual([containing("extends must name the shared bases and nothing else")]);
  });

  // `config-lineage` waives WHERE a config inherits from. How many places it
  // inherits from is a different fact, and the exemption does not reach it.
  test("config-lineage does not waive the second target", async () => {
    const own = {
      ...CLEAN,
      ".oxlintrc.json": JSON.stringify({ extends: ["./oxlint.base.json", "./lint-relax.json"] }),
      "lint-relax.json": JSON.stringify({ rules: {} }),
    };
    expect(await contract(own, { exemptions: ["config-lineage"] })).toEqual([
      containing("extends must name the shared bases and nothing else"),
    ]);
  });

  test("the two shared bases together are one place, not two", async () => {
    expect(
      await contract({
        ...CLEAN,
        ".oxlintrc.json": JSON.stringify({ extends: [BASES.oxlint, BASES.designSystem] }),
      }),
    ).toEqual([]);
  });

  // A base named twice is the second place by another route: the same name at
  // another path is a copy of it this gate never opens.
  test.each([
    ["the same path", BASES.oxlint],
    ["a copy beside it", "./lint/oxlint.base.json"],
  ])("the shared base named a second time, at %s, is refused", async (_, second) => {
    expect(
      await contract({
        ...CLEAN,
        ".oxlintrc.json": JSON.stringify({ extends: [BASES.oxlint, second] }),
      }),
    ).toEqual([containing("extends must name the shared bases and nothing else, each once")]);
  });

  // Under `config-lineage` a base is known by its file name, since where it is
  // read from is what the exemption waives — and that holds for both of them.
  test("config-lineage reads both bases by their file names", async () => {
    const own = {
      ...CLEAN,
      ".oxlintrc.json": JSON.stringify({
        extends: ["./oxlint.base.json", "./design-system.base.json"],
      }),
    };
    expect(await contract(own, { exemptions: ["config-lineage"] })).toEqual([]);
  });

  test.each([
    ["src/.oxlintrc.json", '{ "rules": {} }'],
    ["apps/web/.oxlintrc.jsonc", '{ "rules": {} }'],
    ["packages/ui/oxlint.config.ts", "export default {};\n"],
    // A scaffold's source reads like the one honest exception — this is the
    // file `project-template` copies into a new repo, where it becomes that
    // repo's root config — and is refused anyway, because no run ever grades
    // that tree: the template's CI points this gate at the scaffold its setup
    // produced, where `setup/` is gone.
    ["setup/monorepo/root/.oxlintrc.json", '{ "rules": {} }'],
  ])("a config at %s is refused", async (path, body) => {
    expect(await contract({ ...CLEAN, [path]: body })).toEqual([
      containing("replaces the root's rules for its subtree"),
    ]);
  });
});

// The design system is the stylesheet theme and the shared components, and the
// base is what fails a page that steps outside them. Whether a repo has one is
// read off its manifests, never off a field it could leave out.
describe("a repo that builds its pages with Tailwind", () => {
  const TAILWIND = "4.3.3";

  /** The clean tree with tailwindcss declared in the manifest at `path`, and the given extends. */
  function tailwindAt(
    path: string,
    field: "dependencies" | "devDependencies" | "peerDependencies",
    extend: readonly string[],
  ): Tree {
    const spec = field === "peerDependencies" ? ">=4" : TAILWIND;
    const tree: Tree =
      path === "package.json"
        ? manifestWith((contents) => {
            contents[field] = { ...contents[field], tailwindcss: spec };
          })
        : { ...CLEAN, [path]: JSON.stringify({ name: "web", [field]: { tailwindcss: spec } }) };
    return { ...tree, ".oxlintrc.json": JSON.stringify({ extends: extend }) };
  }

  test("extending the design-system base beside the shared one passes", async () => {
    expect(
      await contract(
        tailwindAt("package.json", "devDependencies", [BASES.oxlint, BASES.designSystem]),
      ),
    ).toEqual([]);
  });

  // The workspace is the subject, not the root: a monorepo's web app declares
  // Tailwind in its own manifest, under whichever field, and a library of
  // shared components states it as a peer.
  test.each([
    ["package.json", "devDependencies"],
    ["package.json", "dependencies"],
    ["apps/web/package.json", "devDependencies"],
    ["packages/ui/package.json", "peerDependencies"],
  ] as const)(
    "tailwindcss in %s %s without the base is refused, naming the manifest and what to add",
    async (path, field) => {
      expect(await contract(tailwindAt(path, field, [BASES.oxlint]))).toEqual([
        `${path} depends on tailwindcss — add ./node_modules/@gokayo43/dev-config/design-system.base.json to extends beside oxlint.base.json, and @shadcn/lint to devDependencies, so a page using a raw colour, an arbitrary value or a restyled shared component fails lint`,
      ]);
    },
  );

  // A file of the same name somewhere else is a copy of the rules, which a
  // repo can loosen without this gate ever opening it.
  test("a design-system base read from anywhere but the package is refused", async () => {
    expect(
      await contract(
        tailwindAt("package.json", "devDependencies", [
          BASES.oxlint,
          "./lint/design-system.base.json",
        ]),
      ),
    ).toEqual([
      containing("extends must name the shared bases and nothing else"),
      containing("package.json depends on tailwindcss"),
    ]);
  });

  test("config-lineage does not waive it", async () => {
    const own = {
      ...tailwindAt("package.json", "devDependencies", ["./oxlint.base.json"]),
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
      "knip.ts": 'import { base } from "./knip.base.ts";\nexport default { ...base };\n',
    };
    expect(await contract(own, { exemptions: ["config-lineage"] })).toEqual([
      containing("package.json depends on tailwindcss"),
    ]);
  });

  // The bug the first cut shipped: three readings of one `extends` list, and
  // the design-system one ignored the exemption, so this repo — which extends
  // its own bases by relative path and declares Tailwind for its suite —
  // failed its own contract.
  test("config-lineage reads the design-system base by its file name too", async () => {
    const own = {
      ...tailwindAt("package.json", "devDependencies", [
        "./oxlint.base.json",
        "./design-system.base.json",
      ]),
      "tsconfig.json": JSON.stringify({ extends: "./tsconfig.base.json" }),
      "knip.ts": 'import { base } from "./knip.base.ts";\nexport default { ...base };\n',
    };
    expect(await contract(own, { exemptions: ["config-lineage"] })).toEqual([]);
  });

  // A path that merely ends in the package's is a copy laid out to look like
  // it: two empty files there passed as both bases.
  test("a copy of both bases under a look-alike path is refused", async () => {
    const vendor = "./vendor/@gokayo43/dev-config";
    expect(
      await contract({
        ...tailwindAt("package.json", "devDependencies", [
          `${vendor}/oxlint.base.json`,
          `${vendor}/design-system.base.json`,
        ]),
        "vendor/@gokayo43/dev-config/oxlint.base.json": "{}",
        "vendor/@gokayo43/dev-config/design-system.base.json": "{}",
      }),
    ).toEqual([
      containing("extends must name the shared bases and nothing else"),
      containing(".oxlintrc.json must extend ./node_modules/@gokayo43/dev-config/oxlint.base.json"),
      containing("package.json depends on tailwindcss"),
    ]);
  });

  // The fleet's apps declare `tailwind-merge` beside Tailwind, and a
  // component library can carry it with no Tailwind build of its own.
  test("a package whose name only starts with tailwind is not Tailwind", async () => {
    expect(await contract(withSpec("tailwind-merge", "3.6.0"))).toEqual([]);
  });
});
