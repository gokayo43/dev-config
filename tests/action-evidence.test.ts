import { describe, expect, test } from "bun:test";

import { record } from "../.github/actions/_lib/gate.ts";

/**
 * The composites around the gates, rather than a gate. Every other suite here
 * drives a module against a fixture; what this one is about is the wiring that
 * decides whether a failing run leaves anything to read — and that lives in
 * YAML no module can be handed.
 *
 * An action writes its evidence into the runner's temp directory, and the
 * runner is deleted when the job ends: a file that is not uploaded is a
 * diagnostic that exists only while nobody needs it.
 *
 * Which actions are held to that is decided by the actions themselves rather
 * than by a list here: an action that uploads anything has said it has
 * something worth keeping, so it keeps all of it. The actions that only fetch a
 * pinned binary into the same directory publish nothing, so they are not
 * selected and no exception names them — and the day one of them starts
 * publishing, it is held to the same rule with no edit here.
 *
 * What the rule covers is the paths an action names **in its own YAML**. That
 * is not the same as the paths it writes, and it misses in both directions:
 *
 * - a path a *sourced script* introduces is invisible to it: the pinned-tool
 *   loaders in `_lib/` land their binaries in the same directory, and nothing
 *   here reads `.sh` files. That is the boundary rather than an oversight: a
 *   binary is not evidence, and parsing shell to sort one from the other would
 *   be a second language to be wrong in.
 * - a path an action only reads or prints counts as named, so the rule can ask
 *   for the upload of a file no step ever creates. `if-no-files-found: ignore`
 *   is what keeps that harmless.
 */
const ACTIONS = new URL("../.github/actions/", import.meta.url).pathname;

const FILES = [...new Bun.Glob("*/action.yml").scanSync({ cwd: ACTIONS })].toSorted((a, b) =>
  a.localeCompare(b),
);

/** Both spellings of the runner's temp directory in bash, and the expression a `with:` uses. */
const TEMP_PATH = /(?:\$\{?RUNNER_TEMP\}?|\$\{\{ ?runner\.temp ?\}\})\/([\w./-]+)/g;

/**
 * Every string in the document, wherever it sits. Read off the parsed YAML the
 * way `pins.ts` reads a `uses:` rather than grepped out of the serialised
 * document: a value that is quoted, folded or nested somewhere a pattern did
 * not anticipate is the same leaf to a parser and another hole in a regex.
 */
function stringsIn(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(stringsIn);
  if (typeof node !== "object" || node === null) return [];
  return Object.values(record(node)).flatMap(stringsIn);
}

/**
 * The runner-temp paths a node names — which is not the same as the paths it
 * writes, and is the looser of the two on purpose: a step that only reads or
 * prints one still counts, so the requirement can only ever be too strict, and
 * a file an action mentions and does not keep is the thing being looked for.
 */
function tempPathsIn(node: unknown): string[] {
  return stringsIn(node).flatMap((text) =>
    [...text.matchAll(TEMP_PATH)].map(([, path]) => path ?? ""),
  );
}

function sorted(paths: Iterable<string>): string[] {
  return [...new Set(paths)].toSorted((a, b) => a.localeCompare(b));
}

function isUpload(step: unknown): boolean {
  const uses = record(step)["uses"];
  return typeof uses === "string" && uses.includes("upload-artifact");
}

interface Action {
  readonly name: string;
  readonly steps: unknown[];
  /** The steps that upload, and everything else, split once so each case reads one of them. */
  readonly uploads: unknown[];
  readonly rest: unknown[];
}

async function actionIn(file: string): Promise<Action> {
  const document = Bun.YAML.parse(await Bun.file(`${ACTIONS}${file}`).text());
  const declared = record(record(document)["runs"])["steps"];
  const steps: unknown[] = Array.isArray(declared) ? declared : [];
  return {
    name: file.replace("/action.yml", ""),
    steps,
    uploads: steps.filter(isUpload),
    rest: steps.filter((step) => !isUpload(step)),
  };
}

const actions = await Promise.all(FILES.map(actionIn));

/** An action that uploads anything has said it has evidence; that is the whole of the selection. */
const publishing = actions.filter(({ uploads }) => uploads.length > 0);

describe("what a published action keeps", () => {
  test("the suite found the actions to ask", () => {
    expect(FILES.length).toBeGreaterThan(0);
    expect(publishing.length).toBeGreaterThan(0);
    expect(publishing.length).toBeLessThan(actions.length);
  });

  // A gate's annotation names the verdict; what is behind it — what the app
  // declared, what the fuzzer sent, which test skipped — is in these
  // files. Reproducing a failure by re-running it with more printing is the
  // shape of debugging every diagnostic in this repo exists to avoid.
  test.each(publishing)("$name keeps every runner-temp path it names", ({ uploads, rest }) => {
    const named = rest.flatMap(tempPathsIn);
    const kept = uploads.flatMap((step) => tempPathsIn(record(record(step)["with"])["path"]));
    expect(sorted(kept)).toEqual(sorted(named));
  });

  // Stored files count against the account's storage, and a run that passed or
  // was cancelled has nothing to investigate. Inside a composite action
  // `failure()` is about that action's own steps (`github.action_status`, read
  // by actions/runner's FailureFunction.cs), so it holds after any of them
  // failed and says nothing about the rest of the job.
  test.each(publishing)("$name uploads only when one of its own steps failed", ({ uploads }) => {
    for (const step of uploads) expect(record(step)["if"]).toBe("${{ failure() }}");
  });

  // An upload that names no time stays 90 days, and GitHub counts every hour of
  // them against a month's free storage. A month that is used up refuses every
  // upload of the account until the next.
  test.each(publishing)("$name keeps what it uploads for three days", ({ uploads }) => {
    for (const step of uploads) {
      expect(record(record(step)["with"])["retention-days"]).toBe(3);
    }
  });

  // GitHub counts a step that may fail as passed, and `failure()` then never holds.
  test.each(publishing)("$name lets none of its steps fail unnoticed", ({ steps }) => {
    for (const step of steps) expect(record(step)["continue-on-error"]).toBeUndefined();
  });

  // A step behind the upload could fail with nothing left to keep its files.
  test.each(publishing)("$name uploads after every other step", ({ steps, uploads, rest }) => {
    expect(steps).toEqual([...rest, ...uploads]);
  });
});
