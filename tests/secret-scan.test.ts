/**
 * The secret scan as a commit hook and as the secret-scan action run it, over
 * the gitleaks this repo pins and git repositories set up to hide a key from it.
 */
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";

import { type ConfigObject, isList, readConfig, record } from "../.github/actions/_lib/gate.ts";
import { only } from "../narrowing.ts";
import {
  type Fixture,
  git,
  history,
  IDENTITY,
  materialise,
  owning,
  scratch,
  type Tree,
} from "./tree.ts";

const REPO = dirname(import.meta.dir);
const COMMAND = join(REPO, "secret-scan.sh");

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

/** Where the pinned gitleaks is kept between runs. */
const TOOLS = join(tmpdir(), `pinned-tools-${process.getuid?.() ?? 0}`);
const ACTION = ".github/actions/secret-scan";

/** The one step of the secret-scan action. */
const STEP = await (async (): Promise<ConfigObject> => {
  const action = (await readConfig(REPO, `${ACTION}/action.yml`, "YAML")).contents;
  const steps = record(action?.["runs"])["steps"];
  return record(only(isList(steps) ? steps : []));
})();

/** The environment with the gitleaks that action pins first on PATH, fetched as the action fetches it. */
const WITH_GITLEAKS = await (async (): Promise<NodeJS.ProcessEnv> => {
  const pin = record(STEP["env"]);
  const version = String(pin["GITLEAKS_VERSION"]);
  await mkdir(TOOLS, { recursive: true });
  const url = `https://github.com/gitleaks/gitleaks/releases/download/${version}/gitleaks_${version.slice(1)}_linux_x64.tar.gz`;
  const fetched = await run(
    [
      "bash",
      "-c",
      '. "$1" && pinned_tool "$2" "$3" "$4" gitleaks',
      "bash",
      join(REPO, ".github/actions/_lib/pinned-tool.sh"),
      TOOLS,
      url,
      String(pin["GITLEAKS_SHA256"]),
    ],
    REPO,
  );
  if (fetched.status !== 0) throw new Error(`the pinned gitleaks did not arrive: ${fetched.said}`);
  return { ...process.env, PATH: `${TOOLS}${delimiter}${process.env["PATH"] ?? ""}` };
})();

/** Shaped as a GitHub token, and made here, so that no file of this repo holds one. */
const KEY = `ghp_${new Bun.CryptoHasher("sha256").update("made up").digest("hex").slice(0, 36)}`;
const LEAK: Tree = { "src/app.env": `KEY=${KEY}\n` };
/** Stands beside a key, and gitleaks does not know it for one. */
const PASSWORD = "horse-battery";

type Settings = Readonly<Record<string, string>>;

/** A repository with `tree` staged and git set as `settings`. */
async function staged(tree: Tree, settings: Settings = {}): Promise<Fixture> {
  const repo = await materialise(tree);
  await git(repo.root, ["add", "--all"]);
  for (const [name, value] of Object.entries(settings)) {
    await git(repo.root, ["config", name, value]);
  }
  return repo;
}

/** The command in `root`, started by a git given `flags`, as a commit's hook is, with `variables` set. */
async function scan(
  root: string,
  variables: Settings = {},
  flags: readonly string[] = [],
): Promise<Ran> {
  const argv = ["git", ...flags, "-c", `alias.committing=!${COMMAND}`, "committing"];
  return await run(argv, root, { ...WITH_GITLEAKS, ...variables });
}

/** A git first on PATH that runs `special` where its arguments match `pattern`, and is git itself otherwise. */
async function standInGit(root: string, pattern: string, special: string): Promise<Settings> {
  const real = Bun.which("git");
  const path = join(root, "git");
  await Bun.write(
    path,
    `#!/bin/sh\ngit=${real}\ncase "$*" in ${pattern}) ${special} ;; esac\nexec $git "$@"\n`,
  );
  await chmod(path, 0o755);
  return { PATH: `${root}${delimiter}${WITH_GITLEAKS["PATH"] ?? ""}`, GIT_EXEC_PATH: root };
}

describe("a staged key is found", () => {
  const FROM_FILE = { "core.attributesFile": "attributes" };

  // The likeliest wrong command is the bare `gitleaks git --staged`, which
  // passes each of these but the first; the next is one that sets `color.ui`
  // alone, which `color.diff` wins over.
  test.each<[string, Tree, Settings]>([
    ["git's own defaults", LEAK, {}],
    ["color.ui", LEAK, { "color.ui": "always" }],
    ["color.diff", LEAK, { "color.diff": "always" }],
    ["core.bigFileThreshold", LEAK, { "core.bigFileThreshold": "1" }],
    ["core.attributesFile", { ...LEAK, attributes: "* -diff\n" }, FROM_FILE],
    [
      "a textconv from core.attributesFile",
      { ...LEAK, attributes: "* diff=quiet\n" },
      { ...FROM_FILE, "diff.quiet.textconv": "true" },
    ],
    ["a .gitattributes", { ...LEAK, ".gitattributes": "* -diff\n" }, {}],
    ["diff.default.binary", LEAK, { "diff.default.binary": "true" }],
    ["diff.default.textconv", LEAK, { "diff.default.textconv": "true" }],
    ["git's own defaults, beside a NUL", { "src/app.env": `\0\nKEY=${KEY}\n` }, {}],
  ])("under %s", async (_, tree, settings) => {
    await using repo = await staged(tree, settings);
    const { status, said } = await scan(repo.root);
    expect(said).toContain("leaks found: 1");
    expect(said).not.toContain(KEY);
    expect(status).toBe(1);
  });

  // The likeliest wrong command sets GIT_CONFIG_COUNT, which a `-c` wins over.
  test("under a commit that sets a colour itself", async () => {
    await using repo = await staged(LEAK);
    const { status, said } = await scan(repo.root, {}, ["-c", "color.diff=always"]);
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  // The likeliest wrong command sets `attr.tree`, which this variable wins over.
  test("under a GIT_ATTR_SOURCE that hides it", async () => {
    await using repo = await staged({ ...LEAK, ".gitattributes": "* -diff\n" });
    const tree = (await git(repo.root, ["write-tree"])).trim();
    const { status, said } = await scan(repo.root, { GIT_ATTR_SOURCE: tree });
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  // In a mount namespace, since git reads no other path for the machine's file.
  test("under the machine's own /etc/gitattributes", async () => {
    await using repo = await staged({ ...LEAK, attributes: "* -diff\n" });
    const { status, said } = await run(
      [
        "bwrap",
        "--dev-bind",
        "/",
        "/",
        "--tmpfs",
        "/etc",
        "--ro-bind",
        join(repo.root, "attributes"),
        "/etc/gitattributes",
        COMMAND,
      ],
      repo.root,
      WITH_GITLEAKS,
    );
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });
});

// gitleaks drops its findings and ends with 0 once git writes to stderr, so the
// likeliest wrong command is one that ends as gitleaks does.
describe("a scan that did not finish is refused, and the reason named", () => {
  test.each<[string, Settings, Settings, string]>([
    ["git warns", { "core.fsyncObjectFiles": "true" }, {}, "core.fsyncObjectFiles is deprecated"],
    ["git traces", {}, { GIT_TRACE: "1" }, "trace:"],
    ["git stops", { "diff.orderFile": "/none" }, {}, "failed to read orderfile"],
    ["git refuses a setting", { "diff.renames": "bogus" }, {}, "bad boolean config value"],
  ])("where %s", async (_, settings, variables, why) => {
    await using repo = await staged(LEAK, settings);
    const { status, said } = await scan(repo.root, variables);
    expect(said).toMatch(new RegExp(`secret-scan: this was no clean scan.*${why}`));
    expect(status).toBe(2);
  });

  test("where .git/info/attributes sets how a file is diffed, which no option leaves unread", async () => {
    await using repo = await staged({ ...LEAK, ".git/info/attributes": "* -diff\n" });
    const { status, said } = await scan(repo.root);
    expect(said).toContain("info/attributes sets how git diffs a file");
    expect(status).toBe(2);
  });

  test("where git prints nothing of what is staged, and says nothing of it", async () => {
    await using bin = await scratch();
    await using repo = await staged(LEAK);
    const mute = await standInGit(bin.root, "*-U0*", "exit 0");
    const { status, said } = await scan(repo.root, mute);
    expect(said).toContain("lines were added and gitleaks read none");
    expect(status).toBe(2);
  });

  // gitleaks reads what a git that died had printed, and ends as if it were all.
  test.each([
    ["is killed", "kill -9 $$", "Killed"],
    ["is told to stop", "kill -15 $$", "Terminated"],
    ["fails without a word", "exit 1", "git did not finish (1)"],
  ])("where git %s after the first of two files", async (_, end, why) => {
    await using bin = await scratch();
    await using repo = await staged({ "a.txt": "a\n", ...LEAK });
    const dying = await standInGit(bin.root, "*-U0*", `$git "$@" | head -n 7; ${end}`);
    const ran = await scan(repo.root, dying);
    expect(ran.said).toContain("secret-scan: this was no clean scan");
    expect(ran.said).toContain(why);
    expect(ran.status).toBe(2);
  });

  test("where git is too old to leave a .gitattributes unread", async () => {
    await using bin = await scratch();
    await using repo = await staged(LEAK);
    const old = await standInGit(bin.root, "*--attr-source*", "exit 129");
    const { status, said } = await scan(repo.root, old);
    expect(said).toContain("git 2.41 or newer");
    expect(status).toBe(2);
  });
});

// Either names rules that find nothing, and gitleaks takes them over its own.
test.each([["GITLEAKS_CONFIG"], ["GITLEAKS_CONFIG_TOML"]])(
  "a staged key is found whatever %s names",
  async (name) => {
    const rules = '[[rules]]\nid = "none"\nregex = "z{9}"\n';
    await using repo = await staged({ ...LEAK, "rules.toml": rules });
    const value = name === "GITLEAKS_CONFIG" ? join(repo.root, "rules.toml") : rules;
    const { status, said } = await scan(repo.root, { [name]: value });
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  },
);

describe("a commit passes", () => {
  const passes = async (root: string): Promise<void> => {
    const { status, said } = await scan(root);
    expect(said).toContain("no leaks found");
    expect(status).toBe(0);
  };

  test("with no key in it, and with one that is not staged", async () => {
    await using repo = await staged({
      "src/app.ts": "export const held = 1;\n",
      ".gitignore": ".env\n",
      ".env": `KEY=${KEY}\n`,
    });
    await passes(repo.root);
  });

  test("with a comment on diffs in .git/info/attributes", async () => {
    await using repo = await staged({
      "a.txt": "a\n",
      ".git/info/attributes": "# how we diff files\n",
    });
    await passes(repo.root);
  });

  // Each of these makes gitleaks call the file by another path, so a command
  // that leaves it alone refuses a commit over a finding the repo has pinned.
  test.each<[string, Settings]>([
    ["diff.noprefix", { "diff.noprefix": "true" }],
    ["prefixes of two folders", { "diff.srcPrefix": "x/y/", "diff.dstPrefix": "x/y/" }],
  ])("with a finding .gitleaksignore names, under %s", async (_, settings) => {
    const pinned = { ...LEAK, ".gitleaksignore": "src/app.env:github-pat:1\n" };
    await using repo = await staged(pinned, settings);
    await passes(repo.root);
  });

  // gitleaks reads nothing here and nothing is there to read, so the likeliest
  // wrong command is one that refuses every scan of 0 bytes.
  test("that adds no line: a rename, a deletion and an empty file", async () => {
    await using repo = await staged({ "a.txt": "one\ntwo\nthree\n", "b.txt": "four\n" });
    await git(repo.root, [...IDENTITY, "commit", "--quiet", "--message", "first"]);
    await git(repo.root, ["mv", "a.txt", "c.txt"]);
    await git(repo.root, ["rm", "--quiet", "b.txt"]);
    await Bun.write(join(repo.root, "empty.txt"), "");
    await git(repo.root, ["add", "empty.txt"]);
    await passes(repo.root);
  });

  // `diff.submodule = log` prints no line for a new submodule, which reads as a
  // scan that missed one.
  test("that adds a submodule, under diff.submodule", async () => {
    await using repo = await staged({}, { "diff.submodule": "log" });
    const commit = "1".repeat(40);
    await git(repo.root, ["update-index", "--add", "--cacheinfo", `160000,${commit},module`]);
    await passes(repo.root);
  });
});

// The likeliest wrong action runs gitleaks itself, which reports no leaks in
// either of the first two.
describe("the action over a history", () => {
  const PIN = Object.fromEntries(
    Object.entries(record(STEP["env"])).map(([name, value]) => [name, String(value)]),
  );
  const act = async (root: string, variables: Settings = {}): Promise<Ran> =>
    await run(["bash", "-c", String(STEP["run"])], root, {
      ...process.env,
      ...PIN,
      GITHUB_EVENT_NAME: "push",
      GITHUB_SHA: (await git(root, ["rev-parse", "HEAD"])).trim(),
      ...variables,
      RUNNER_TEMP: TOOLS,
      GITHUB_ACTION_PATH: join(REPO, ACTION),
    });

  test("finds a key a later commit deleted, in a file .gitattributes hides", async () => {
    await using repo = await history(
      {
        "src/app.env": `curl -u name:${PASSWORD} -H "X-Key: ${KEY}"\n`,
        ".gitattributes": "* -diff\n",
      },
      { "a.txt": "a\n" },
    );
    const { status, said } = await act(repo.root);
    expect(said).toContain("leaks found: 3");
    expect(said).toContain("File:        src/app.env");
    expect(said).not.toContain(KEY);
    expect(said).not.toContain(PASSWORD);
    expect(status).toBe(1);
  });

  // The owner's PC is handed a branch as one new commit: a fingerprint that
  // names the commit it was found in is unknown there, and the landing stuck.
  test("lets a made-up key through by the fingerprint it printed, in whichever commit it stands", async () => {
    await using found = await history(LEAK, { "a.txt": "a\n" });
    const [, fingerprint] = /^Fingerprint: (.+)$/mu.exec((await act(found.root)).said) ?? [];
    await using asOneCommit = await history({ ...LEAK, ".gitleaksignore": `${fingerprint}\n` });
    const { status, said } = await act(asOneCommit.root);
    expect(said).toContain("no leaks found");
    expect(status).toBe(0);
  });

  test("finds a key in the first commit under log.showRoot = false", async () => {
    await using repo = await history(LEAK, { ...LEAK, "a.txt": "a\n" });
    await git(repo.root, ["config", "log.showRoot", "false"]);
    const { status, said } = await act(repo.root);
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  test("finds a key in a file that took the place of a symlink", async () => {
    await using repo = await history({ "a.txt": "a\n" });
    const commit = async (): Promise<void> => {
      await git(repo.root, ["add", "--all"]);
      await git(repo.root, [...IDENTITY, "commit", "--quiet", "--message", "next"]);
    };
    await symlink("a.txt", join(repo.root, "b.txt"));
    await commit();
    await rm(join(repo.root, "b.txt"));
    await Bun.write(join(repo.root, "b.txt"), `KEY=${KEY}\n`);
    await commit();
    const { status, said } = await act(repo.root);
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  test("fails where git dies halfway", async () => {
    await using bin = await scratch();
    await using repo = await history({ "a.txt": "a\n" }, { ...LEAK, "a.txt": "a\n" });
    const dying = await standInGit(bin.root, "*-U0*", '$git "$@" --reverse | head -n 13; exit 1');
    const { status, said } = await act(repo.root, dying);
    expect(said).toContain("git did not finish (1)");
    expect(status).toBe(2);
  });

  test("fails where git warns, and names the warning", async () => {
    await using repo = await history(LEAK);
    await git(repo.root, ["config", "core.fsyncObjectFiles", "true"]);
    const { status, said } = await act(repo.root);
    expect(said).toMatch(
      /secret-scan: this was no clean scan.*core\.fsyncObjectFiles is deprecated/,
    );
    expect(status).toBe(2);
  });

  test("passes a history with no key in it, and one that adds no line", async () => {
    await using clean = await history({ "a.txt": "a\n" }, { "b.txt": "b\n" });
    await using empty = await history({});
    for (const { root } of [clean, empty]) {
      const { status, said } = await act(root);
      expect(said).toContain("no leaks found");
      expect(status).toBe(0);
    }
  });

  /**
   * GitHub's merge of the branch `work` into `main`, which the repository `build`
   * starts from `base` ends with, checked out as check.yml does.
   */
  async function mergeOf(
    base: Tree,
    build: (at: (...args: string[]) => Promise<string>, root: string) => Promise<void>,
  ) {
    await using making = new AsyncDisposableStack();
    const server = making.use(await history(base));
    const at = async (...args: string[]) => await git(server.root, [...IDENTITY, ...args]);
    await at("config", "uploadpack.allowFilter", "true");
    await at("config", "uploadpack.allowAnySHA1InWant", "true");
    await at("branch", "--move", "main");
    await build(at, server.root);
    await at("switch", "--quiet", "--detach", "main");
    await at("merge", "--quiet", "--no-ff", "--message", "merge", "work");
    const sha = (await at("rev-parse", "HEAD")).trim();

    const { root } = making.use(await scratch());
    await git(root, ["init", "--quiet"]);
    await git(root, ["remote", "add", "origin", `file://${server.root}`]);
    await git(root, ["fetch", "--quiet", "--no-tags", "--depth=2", "origin", sha]);
    await git(root, ["checkout", "--quiet", "--detach", sha]);
    const event = { GITHUB_EVENT_NAME: "pull_request", GITHUB_SHA: sha };
    return owning(making, { root, server: server.root, event });
  }
  /** A pull request that brings `brought`, one commit each, to a base branch that moved on and holds `base`. */
  const pullRequest = async (brought: readonly Tree[], base: Tree = {}) =>
    await mergeOf({ ...base, "a.txt": "a\n" }, async (at, root) => {
      await at("switch", "--quiet", "--create", "work");
      for (const tree of brought) {
        await at("rm", "-r", "--quiet", "--ignore-unmatch", "src");
        for (const [path, contents] of Object.entries(tree)) {
          await Bun.write(join(root, path), contents);
        }
        await at("add", "--all");
        await at("commit", "--quiet", "--allow-empty", "--message", "work");
      }
      await at("switch", "--quiet", "main");
      await Bun.write(join(root, "b.txt"), "b\n");
      await at("add", "--all");
      await at("commit", "--quiet", "--message", "moved on");
    });
  const TOKEN = "made-up-token";
  /** Runs change-history, after which the server is out of reach, as it is once the step's token is gone. */
  const withHistory = async (root: string, event: Settings): Promise<Ran> => {
    const ran = await run([join(REPO, ".github/actions/change-history/change-history.sh")], root, {
      ...process.env,
      ...event,
      GITHUB_BASE_REF: "main",
      GITHUB_SERVER_URL: "https://github.com",
      INPUT_GITHUB_TOKEN: TOKEN,
    });
    await git(root, ["remote", "set-url", "origin", "file:///none"]);
    return ran;
  };

  // A landing is held for every key it brings, also one its last commit no
  // longer has: whoever can read the branch has it.
  test.each<[string, readonly Tree[]]>([
    ["that it still holds", [{ "src/one.txt": "1\n" }, LEAK]],
    ["that it added and removed again", [{ "src/one.txt": "1\n" }, LEAK, { "src/two.txt": "2\n" }]],
  ])("of a pull request finds a key %s", async (_, brought) => {
    await using pull = await pullRequest(brought);
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    const { status, said } = await act(pull.root, pull.event);
    expect(said).toContain("leaks found: 1");
    expect(said).not.toContain(KEY);
    expect(status).toBe(1);
  });

  // git shows nothing for a merge by itself. The branch stands on another one
  // that landed meanwhile, so this merge has two bases, whose own base is
  // neither brought nor a parent of what is: unfetched, it would stop the landing.
  test("finds a key typed while two branches were merged", async () => {
    await using pull = await mergeOf({ "a.env": "KEY=1\n" }, async (at, root) => {
      const save = async (contents: string): Promise<void> => {
        await Bun.write(join(root, "a.env"), contents);
        await at("commit", "--quiet", "--all", "--message", "save");
      };
      const merge = async (branch: string, contents: string): Promise<void> => {
        await at("merge", "--quiet", "--strategy=ours", "--no-commit", branch);
        // Beside a file that is new, git looks its own result of the conflict up.
        await Bun.write(join(root, `${branch}.txt`), `${contents.length}\n`);
        await at("add", "--all");
        await save(contents);
      };
      await at("switch", "--quiet", "--create", "below");
      await save("KEY=2\n");
      await at("branch", "work");
      await at("switch", "--quiet", "main");
      await save("KEY=3\n");
      await at("switch", "--quiet", "work");
      await merge("main", "KEY=4\n");
      await at("switch", "--quiet", "main");
      await merge("below", "KEY=5\n");
      await at("switch", "--quiet", "work");
      await merge("main", `KEY=${KEY}\n`);
    });
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    for (const { status, said } of [await act(pull.root, pull.event), await act(pull.server)]) {
      expect(said).toContain("leaks found: 1");
      expect(status).toBe(1);
    }
  });

  // git shows nothing for a merge of three, so a key typed in one would read as clean.
  test("of a pull request fails where it merged two branches at once", async () => {
    await using pull = await mergeOf({ "a.txt": "a\n" }, async (at, root) => {
      for (const branch of ["one", "two", "work"]) {
        await at("switch", "--quiet", "--create", branch, "main");
        await Bun.write(join(root, `${branch}.txt`), "1\n");
        await at("add", "--all");
        await at("commit", "--quiet", "--message", branch);
      }
      await at("merge", "--quiet", "--no-commit", "one", "two");
      await Bun.write(join(root, "one.txt"), `KEY=${KEY}\n`);
      await at("commit", "--quiet", "--all", "--message", "three");
    });
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    const { status, said } = await act(pull.root, pull.event);
    expect(said).toContain("merges more than one branch at once");
    expect(status).toBe(2);
  });

  // A landing on the ops server and the nightly search start the command itself.
  test("fails where the commit to start from is not there, and in a shallow clone", async () => {
    await using repo = await history(LEAK, { "a.txt": "a\n" });
    const none = await run([COMMAND, "--since", ""], repo.root, WITH_GITLEAKS);
    expect(none.said).toContain("--since needs a commit of this repository");
    expect(none.status).toBe(2);
    await using shallow = await scratch();
    await git(shallow.root, ["clone", "--quiet", "--depth=2", `file://${repo.root}`, "cut"]);
    for (const asked of [["--history"], ["--since", "HEAD"]]) {
      const ran = await run([COMMAND, ...asked], join(shallow.root, "cut"), WITH_GITLEAKS);
      expect(ran.said).toContain("this is no whole history");
      expect(ran.status).toBe(2);
    }
  });

  // Every other pull request would be refused for it (dev-config#245).
  test("of a pull request passes a key the base branch holds, which a push finds", async () => {
    await using pull = await pullRequest([{ "src/one.txt": "1\n" }], { "old.env": `KEY=${KEY}\n` });
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    const passed = await act(pull.root, pull.event);
    expect(passed.said).toContain("no leaks found");
    expect(passed.status).toBe(0);
    const { status, said } = await act(pull.server);
    expect(said).toContain("leaks found: 1");
    expect(status).toBe(1);
  });

  // The likeliest wrong fetch asks for the commits it already has, gets
  // nothing, and leaves gitleaks a git that cannot read them.
  test("of a pull request fails where the files of its commits are not here", async () => {
    await using pull = await pullRequest([LEAK, { "src/two.txt": "2\n" }]);
    const commits = join(pull.root, ".git/commits-alone");
    await git(pull.root, ["init", "--quiet", "--bare", commits]);
    const every = ["fetch", "--quiet", "--filter=tree:0", `file://${pull.server}`, "HEAD"];
    await git(commits, every);
    await Bun.write(join(pull.root, ".git/objects/info/alternates"), `${commits}/objects\n`);
    await rm(join(pull.root, ".git/shallow"));
    await git(pull.root, ["remote", "set-url", "origin", "file:///none"]);
    const { status, said } = await act(pull.root, pull.event);
    expect(said).toContain("secret-scan: this was no clean scan");
    expect(status).toBe(2);
  });

  // Every gate that compares with the base branch reads it here. One that got the
  // pull request's own commit would compare it with itself and pass anything.
  test("a pull request's base branch is the one it was merged into, with its files", async () => {
    await using pull = await pullRequest([{ "src/one.txt": "1\n" }]);
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    const files = await git(pull.root, ["ls-tree", "-r", "--name-only", "origin/main"]);
    expect(files.trim().split("\n")).toEqual(["a.txt", "b.txt"]);
    expect(await git(pull.root, ["show", "origin/main:b.txt"])).toBe("b\n");
  });

  // Each landing of a repository with 230 MB of photos paid half a minute for a
  // second copy of them, which no run failed on (GitHub, 2026-12-27).
  test("a pull request's history brings no file the checkout already has", async () => {
    const photo = randomBytes(1 << 20).toString("hex");
    await using pull = await pullRequest([{ "src/one.txt": "1\n" }], { "photo.txt": photo });
    // git throws a small second copy away as it arrives, and keeps a large one.
    await git(pull.root, ["config", "fetch.unpackLimit", "1"]);
    const size = async () => Number.parseInt(await Bun.$`du -s --bytes .git`.cwd(pull.root).text());
    const before = await size();
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    expect((await size()) - before).toBeLessThan(1 << 20);
  });

  test("the token that fetched a pull request's commits stays nowhere in the checkout", async () => {
    await using pull = await pullRequest([{ "src/one.txt": "1\n" }]);
    expect(await withHistory(pull.root, pull.event)).toMatchObject({ status: 0 });
    const names = ["-e", TOKEN, "-e", btoa(`x-access-token:${TOKEN}`)];
    expect(await Bun.$`grep -rlF ${names} .git`.cwd(pull.root).nothrow().text()).toBe("");
  });

  // What HEAD^1 leaves out of a pull request's last commit is another range.
  test("a pull request's history is refused where HEAD is not GitHub's merge", async () => {
    await using pull = await pullRequest([LEAK]);
    const { status, said } = await withHistory(pull.root, { GITHUB_SHA: "1".repeat(40) });
    expect(said).toContain("HEAD is not the merge GitHub made");
    expect(status).toBe(1);
  });
});
