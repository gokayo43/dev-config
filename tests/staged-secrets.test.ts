/**
 * The scan of the index as a commit hook runs it, over the gitleaks this repo
 * pins and git repositories set up to hide a key from it.
 */
import { describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { readConfig, record } from "../.github/actions/_lib/gate.ts";
import { git, materialise, type Tree } from "./tree.ts";

const REPO = dirname(import.meta.dir);
const COMMAND = join(REPO, "staged-secrets.sh");

interface Ran {
  readonly status: number;
  readonly said: string;
}

async function run(argv: string[], cwd: string, env = process.env): Promise<Ran> {
  const ran = Bun.spawn(argv, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [out, err, status] = await Promise.all([
    new Response(ran.stdout).text(),
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  return { status, said: out + err };
}

/** The environment with the gitleaks the secret-scan action pins first on PATH, fetched as that action fetches it. */
const WITH_GITLEAKS = await (async (): Promise<NodeJS.ProcessEnv> => {
  const action = (await readConfig(REPO, ".github/actions/secret-scan/action.yml", "YAML"))
    .contents;
  const steps = record(action?.["runs"])["steps"];
  const pin = record(record(Array.isArray(steps) ? steps[0] : undefined)["env"]);
  const version = String(pin["GITLEAKS_VERSION"]);
  const bin = join(tmpdir(), `pinned-tools-${process.getuid?.() ?? 0}`);
  await mkdir(bin, { recursive: true });
  const url = `https://github.com/gitleaks/gitleaks/releases/download/${version}/gitleaks_${version.slice(1)}_linux_x64.tar.gz`;
  const fetched = await run(
    [
      "bash",
      "-c",
      '. "$1" && pinned_tool "$2" "$3" "$4" gitleaks',
      "bash",
      join(REPO, ".github/actions/_lib/pinned-tool.sh"),
      bin,
      url,
      String(pin["GITLEAKS_SHA256"]),
    ],
    REPO,
  );
  if (fetched.status !== 0) throw new Error(`the pinned gitleaks did not arrive: ${fetched.said}`);
  return { ...process.env, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` };
})();

/** Shaped as a GitHub token, and made here, so that no file of this repo holds one. */
const KEY = `ghp_${new Bun.CryptoHasher("sha256").update("made up").digest("hex").slice(0, 36)}`;
const LEAK: Tree = { "src/app.env": `KEY=${KEY}\n` };

/** What the command says of `tree`, staged in a repository set as `settings`, with `flags` given to the git that starts it. */
async function scanned(
  tree: Tree,
  settings: Readonly<Record<string, string>> = {},
  flags: readonly string[] = [],
): Promise<Ran> {
  await using repo = await materialise(tree);
  await git(repo.root, ["add", "--all"]);
  for (const [name, value] of Object.entries(settings)) {
    await git(repo.root, ["config", name, value]);
  }
  return await run(
    ["git", ...flags, "-c", `alias.committing=!${COMMAND}`, "committing"],
    repo.root,
    WITH_GITLEAKS,
  );
}

describe("a staged key", () => {
  const binary = { ...LEAK, attributes: "* -diff\n" };
  const converted = { ...LEAK, attributes: "* diff=quiet\n" };

  // The likeliest wrong command is the bare `gitleaks git --staged`, which
  // passes each of these but the first; the next is one that sets `color.ui`
  // alone, which `color.diff` wins over.
  test.each<[string, Tree, Record<string, string>]>([
    ["git's own defaults", LEAK, {}],
    ["color.ui", LEAK, { "color.ui": "always" }],
    ["color.diff", LEAK, { "color.diff": "always" }],
    ["core.bigFileThreshold", LEAK, { "core.bigFileThreshold": "1" }],
    ["core.attributesFile", binary, { "core.attributesFile": "attributes" }],
    [
      "a textconv from core.attributesFile",
      converted,
      { "core.attributesFile": "attributes", "diff.quiet.textconv": "true" },
    ],
    ["a .gitattributes", { ...LEAK, ".gitattributes": "* -diff\n" }, {}],
    [
      "a textconv from a .gitattributes",
      { ...LEAK, ".gitattributes": "* diff=quiet\n" },
      { "diff.quiet.textconv": "true" },
    ],
  ])("is refused under %s", async (_, tree, settings) => {
    const { status, said } = await scanned(tree, settings);
    expect(said).toContain("leaks found: 1");
    expect(said).not.toContain(KEY);
    expect(status).toBe(1);
  });

  // The likeliest wrong command sets GIT_CONFIG_COUNT, which a `-c` wins over.
  test("is refused by the hook of a commit that sets a colour itself", async () => {
    const { status, said } = await scanned(LEAK, {}, ["-c", "color.diff=always"]);
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  // `diff.noprefix` makes gitleaks call this file `app.env`, so a command that
  // leaves it alone refuses a commit over a finding the repo has pinned.
  test("passes once .gitleaksignore names it, under diff.noprefix too", async () => {
    const pinned = { ...LEAK, ".gitleaksignore": "src/app.env:github-pat:1\n" };
    const { status, said } = await scanned(pinned, { "diff.noprefix": "true" });
    expect(said).toContain("no leaks found");
    expect(status).toBe(0);
  });
});

test("a commit with no key in it passes, and so does a key that is not staged", async () => {
  const { status, said } = await scanned({
    "src/app.ts": "export const held = 1;\n",
    ".gitignore": ".env\n",
    ".env": `KEY=${KEY}\n`,
  });
  expect(said).toContain("no leaks found");
  expect(status).toBe(0);
});
