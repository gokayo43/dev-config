/**
 * The clean tree every repo-contract case is a mutation of, and the three ways
 * of mutating it. Shared because the suite is split by what it grades — how a
 * dependency spec is read is its own file — and a fixture each would be two
 * definitions of "a repo that passes", drifting apart on the first new fact.
 */
import type { Event } from "../.github/actions/_lib/gate.ts";
import type { Contract } from "../.github/actions/repo-contract/repo-contract.ts";
import { repoContract } from "../.github/actions/repo-contract/repo-contract.ts";
import { materialise, type Tree } from "./tree.ts";

/** The commit a fixture's CI call is pinned to; any 40 hex characters would do. */
export const PIN = "f1a8afef270d30bf25f2f30275ecf988123d9fb3";

/**
 * The fields a case mutates, named rather than read off a parse. The fixture
 * writes this file three lines below, so a case that goes through `JSON.parse`
 * to change one key is asserting a shape it wrote itself — and the assertion,
 * not the type, is what would still be there the day a field is renamed.
 */
export interface PackageJson {
  name: string;
  /** Optional because a manifest that has not declared one is a case the gate grades. */
  packageManager?: string;
  /** `unknown`, not `string`: what the gate says about a lifecycle that is not one is a case too. */
  lifecycle?: unknown;
  /** Optional because a repo that runs no scripts is a repo this grades too. */
  scripts?: Record<string, string>;
  devDependencies: Record<string, string>;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const MANIFEST: PackageJson = {
  name: "clean",
  packageManager: "bun@1.4.4",
  lifecycle: "dev",
  scripts: {
    "db:migrate": "bun run src/server/migrate.ts",
    test: "bun test",
    typecheck: "bun check --no-script",
    lint: "bun-tools lint --report-unused-disable-directives-severity=error",
  },
  devDependencies: {
    "@gokayo43/dev-config": "github:gokayo43/dev-config#04d2938c7e1368d79169426d944107c9a0674fbc",
  },
};

const THRESHOLD = "{ lines = 0.75, functions = 0.75 }";

const PRELOAD = 'preload = ["./node_modules/@gokayo43/dev-config/to-match-object.ts"]\n';

/** The three parts of the clean tree's bunfig a case may write differently. */
interface Bunfig {
  readonly window?: string;
  readonly pinning?: string;
  readonly test?: string;
}

function bunfig({
  window = "minimumReleaseAge = 259200\n",
  pinning = "exact = true\n",
  test = `coverageThreshold = ${THRESHOLD}\n${PRELOAD}`,
}: Bunfig = {}): string {
  return `[install]\n${window}${pinning}\n[test]\n${test}`;
}

/** A whole `ci.yml` holding `jobs`, under the head every repo's workflow carries: its trigger and its queue. */
export function workflow(jobs: string): string {
  return `name: CI\non:\n  pull_request:\nconcurrency:\n  group: ci-\${{ github.ref }}-\${{ github.event_name }}\n  cancel-in-progress: true\njobs:\n${jobs}`;
}

/** The job that calls check.yml at the fixture's pin, with one `with:` line per input given. */
export function checkJob(...inputs: string[]): string {
  const asked =
    inputs.length === 0 ? "" : `    with:\n${inputs.map((input) => `      ${input}\n`).join("")}`;
  return `  check:\n    uses: gokayo43/dev-config/.github/workflows/check.yml@${PIN} # v0.6.0\n${asked}`;
}

export const CLEAN: Tree = {
  "package.json": JSON.stringify(MANIFEST),
  "tsconfig.json": JSON.stringify({ extends: "@gokayo43/dev-config/tsconfig.base.json" }),
  ".oxlintrc.json": JSON.stringify({
    extends: ["./node_modules/@gokayo43/dev-config/oxlint.base.json"],
  }),
  "knip.ts":
    'import { base } from "@gokayo43/dev-config/knip.base.ts";\nexport default { ...base };\n',
  "bunfig.toml": bunfig(),
  "lefthook.yml":
    "pre-commit:\n  commands:\n    secrets:\n      run: gitleaks git --staged --redact --no-banner .\n",
  ".gitignore": "node_modules\n.env\n.env.*\n!.env.example\n!.env.enc\n",
  ".env": "BETTER_AUTH_SECRET=not-a-real-value\n",
  ".env.example": "BETTER_AUTH_SECRET=\n",
  "CONTEXT.md": "# Domain\n",
  "CLAUDE.md": "# Repo\n",
  ".github/workflows/ci.yml": workflow(checkJob("database: postgres")),
};

/** No pull request and no previous tip: what a workflow_dispatch or a first push tells the gate. */
const NO_EVENT: Event = { baseRef: "", before: "" };

export const DEFAULTS: Contract = {
  database: "postgres",
  exemptions: [],
  dataJobsExternal: "",
  operationsTimedOtherwise: "",
  event: NO_EVENT,
};

export async function contract(tree: Tree, overrides: Partial<Contract> = {}): Promise<string[]> {
  await using repo = await materialise(tree, [".env.example"]);
  return (await repoContract(repo.root, { ...DEFAULTS, ...overrides })).map(
    ({ message }) => message,
  );
}

/**
 * A manifest with one thing about it changed, written back as the file. Takes
 * the manifest it starts from, because the two suites that grade a package.json
 * declare different repos and only the shape is shared.
 */
export function manifestJson(
  manifest: PackageJson,
  change: (contents: PackageJson) => void,
): string {
  const contents = structuredClone(manifest);
  change(contents);
  return JSON.stringify(contents);
}

export function manifestWith(change: (contents: PackageJson) => void): Tree {
  return { ...CLEAN, "package.json": manifestJson(MANIFEST, change) };
}

export function withSpec(name: string, spec: string): Tree {
  return manifestWith((contents) => {
    contents.devDependencies[name] = spec;
  });
}

/**
 * The manifest a live static site ships, and whatever a case changes about it.
 * Stated once: the lifecycle cases differ from this tree by one field, and
 * rebuilding it around each of them is how two definitions of "a live static
 * repo" start disagreeing about which fault a case is showing.
 */
export function liveManifestJson(change: (contents: PackageJson) => void = () => {}): string {
  return manifestJson(MANIFEST, (contents) => {
    contents.lifecycle = "live";
    contents.dependencies = { "@sentry/astro": "10.24.0" };
    delete contents.scripts?.["db:migrate"];
    change(contents);
  });
}

/**
 * A live repo with no database of its own: a marketing site, and half the
 * fleet. Shared, because it is the smallest thing "live" can be and both live
 * suites start every case from it — the one that grades what a database costs,
 * and the one that grades what pages do.
 */
export const LIVE_STATIC: Tree = {
  ...CLEAN,
  "package.json": liveManifestJson(),
  ".github/workflows/ci.yml": workflow(checkJob()),
};

/**
 * That site with one thing about its manifest changed — the graft both live
 * suites were writing by hand, each with a fallback for a key it had just
 * written itself.
 */
export function liveSite(change: (contents: PackageJson) => void): Tree {
  return { ...LIVE_STATIC, "package.json": liveManifestJson(change) };
}

/**
 * A config with the reason above one of its switch-offs taken out, which is the
 * only way to ask the off-reason walker whether it would find one missing —
 * asserting that a config draws no findings is a test a walker returning nothing
 * at all passes.
 *
 * Shared because the suites that ask it grade different subjects — a rule the
 * base switches off at the top level, and one it switches off inside an
 * `overrides` block — over one definition of what the walker reads as the
 * reason. Two splicers are two answers to that, drifting apart the first time
 * the walker learns a new comment shape.
 *
 * `under` is the `files` glob of the block holding the switch-off, for a rule
 * the base turns off more than once: picking one by its position in the file is
 * a case that silently starts grading a different block the day one is added.
 * @param text The config as shipped.
 * @param rule The rule whose reason to remove.
 * @param under The `files` glob of the block that owns it, when more than one does.
 */
export function withoutReasonFor(text: string, rule: string, under = ""): string {
  const lines = text.split("\n");
  const block = under === "" ? -1 : lines.findIndex((line) => line.includes(under));
  const at = lines.findIndex((line, index) => index > block && line.trim().startsWith(`"${rule}"`));
  if (at === -1) throw new Error(`${rule} is not switched off under ${under || "the top level"}`);
  let first = at;
  while (first > 0 && (lines[first - 1] ?? "").trim().startsWith("//")) first -= 1;
  lines.splice(first, at - first);
  return lines.join("\n");
}

/** The clean tree with some of its bunfig written differently. */
export function withBunfig(parts: Bunfig): Tree {
  return { ...CLEAN, "bunfig.toml": bunfig(parts) };
}
