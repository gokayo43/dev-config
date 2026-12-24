/**
 * Every line a branch wrote, per file — what "this branch" means to every gate
 * that holds a branch to its own lines rather than to the whole tree.
 *
 * Here rather than beside either of them, because a second action reads it.
 * The mutation lane fails on a mutant only where every line it spans is one the
 * branch wrote; the duplicate-code gate fails on a clone only where the branch
 * wrote one of its lines. Two readings of one diff would be two answers to what
 * the branch did, and the day they disagreed one gate would hold a pull request
 * to lines the other said it never touched. The scratch repository that diff
 * is asked from is here too, and the duplicate-code gate asks it which files
 * the committed tree marks as generated.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  baseRevision,
  type Event,
  git,
  NOT_A_DEPENDENCY,
  type Problem,
  type Ran,
  type Verdict,
} from "./gate.ts";

/** Where a hunk header says the lines it added start, and how many there are. */
const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/;

/**
 * The line that opens a file's section, and the one that names it. Read in that
 * order because only the first is safe on its own: every line of diff content
 * carries a `+`, `-` or space in column one, so nothing in a file's body can
 * begin `diff --git ` — while an added line reading `++ b/x` renders exactly as
 * a `+++ b/` header does.
 */
const OPENS = "diff --git ";
const NAMES = "+++ b/";

interface Changed {
  /** Every line this branch wrote, per file the caller keeps. */
  readonly changed: Map<string, Set<number>>;
  /** One per section whose file could not be named. */
  readonly problems: Problem[];
}

/**
 * What git calls a file the branch moved: one whose old name is gone and at
 * least half of whose text stood under it. `-l0` because past
 * `diff.renameLimit`, a thousand files by default, git stops comparing
 * contents and reads an edited file of a moved folder as a new one, with a
 * warning no gate reads.
 */
const MOVED = ["-M50%", "-l0", "--diff-filter=R"] as const;

interface Moved {
  /** Every file the branch moved, by the name it has now. */
  readonly names: readonly string[];
  /** The base's tree with each of those files standing under that name already. */
  readonly base: string;
}

/**
 * The moved files, paired over the whole repository, and a base in which they
 * have moved. Git pairs a file with its old name only among the paths it is
 * asked about: asked for a gate's own files, it reads one that came from
 * anywhere else as written whole by the branch, and asked a second time over
 * other paths it may pair the same files otherwise. So it is asked once, and
 * the diff of the lines looks for no move.
 */
async function moved(scratch: Scratch, rev: string): Promise<Moved> {
  const raw = await scratch.git([
    "diff",
    "--raw",
    "--no-abbrev",
    "-z",
    ...MOVED,
    rev,
    scratch.head,
    "--",
    NOT_A_DEPENDENCY,
  ]);
  // `:<mode> <mode> <object> <object> R<score>`, the old name and the new one,
  // each ended by a NUL and none of them quoted.
  const fields = raw.stdout.split("\0");
  const names = fields.filter((_, at) => at % 3 === 2);
  const entries = names.map((name, at) => {
    const [mode = "", , object = ""] = (fields[at * 3] ?? "").slice(1).split(" ");
    return `${mode} ${object}\t${name}\0`;
  });
  const read = await scratch.git(["read-tree", rev]);
  const written = await scratch.git(["update-index", "-z", "--index-info"], entries.join(""));
  const base = await scratch.git(["write-tree"]);
  if (![raw, read, written, base].every(({ ok }) => ok)) {
    throw new Error(`git could not pair the files moved since ${rev}`);
  }
  return { names, base: base.stdout.trim() };
}

/**
 * Every line this branch wrote, per file under `pathspecs` that `keeps` accepts
 * — one diff, which is the whole of what "changed" means. The same map answers
 * both questions a gate asks of it: its keys are the files the gate grades, and
 * its values are what a finding is measured against, so the two cannot disagree
 * about what the change was.
 *
 * `--unified=0` is what makes the answer lines rather than neighbourhoods: with
 * context the hunk header covers untouched lines either side, and a finding
 * sitting in one of them would be reported as something this branch introduced.
 * `--diff-filter=d` drops what the branch deleted, since a gate is handed paths
 * to read. `--relative` makes the reported paths the project's rather than the
 * repository top's, which is the same statement the repo contract and the
 * upgrade gate make with `<rev>:./path`: a monorepo's project sits below the
 * top, and a path measured from the top would be one the gate cannot resolve
 * from the project.
 *
 * A moved file's lines are not the branch's, wherever in the repository it came
 * from: the diff starts from the base `moved` answers. A file moved and left as
 * it was has no line of the branch's and is no key of the map, except where
 * `keepsMoved` accepts it, whose set is then empty.
 *
 * The diff is the base's tree against `HEAD`'s, asked from a scratch
 * repository, never against the working tree: a file's lines then come out of
 * the commit as written, with no filter, attribute or setting of the reader's
 * between them and the diff. What is graded is the commit, which is what CI
 * checks out.
 */
async function changeSet(
  root: string,
  rev: string,
  { pathspecs, keeps, keepsMoved }: Scope,
): Promise<Changed> {
  await using scratch = await scratchRepository(root);
  const within = [...pathspecs, NOT_A_DEPENDENCY].map((each) => fromTop(scratch.prefix, each));
  // Asked first, because pairing the moves of a large change takes git seconds
  // and most branches change nothing a gate reads.
  const touched = await scratch.git([
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=d",
    rev,
    scratch.head,
    "--",
    ...within,
  ]);
  if (!touched.ok) throw new Error(`git diff against ${rev} failed in ${root}`);
  if (touched.stdout === "") return { changed: new Map(), problems: [] };

  const { names, base } = await moved(scratch, rev);
  const diff = await scratch.git([
    // The scratch repository's git reads no config of the reader's, so no
    // setting a developer made for themselves can reshape the text read back
    // below. What remains is where git's own defaults are not what this parse
    // needs. `core.quotepath` off, so a path outside ASCII arrives as itself
    // rather than inside quotes with escapes in it — the name is matched
    // against what a tool reports back. The indent heuristic off, since it
    // slides a change onto different lines of the same file. And no attributes
    // file of the reader's, which git reads from its default path with no
    // setting naming it.
    //
    // And the file's own text, whatever the repo or the environment says about
    // it: `--text` past a `-diff` attribute and past a NUL byte, either of
    // which makes git print "Binary files differ" and no hunk; `--no-ext-diff`
    // past `GIT_EXTERNAL_DIFF`, which prints what it likes; `--no-textconv`
    // past a converter. Each of them otherwise turns a file the branch wrote
    // into one with no line written, which reads as a branch that changed
    // nothing. Moves are in the base already, and copies are looked for nowhere:
    // a file the branch copied would arrive with no lines written, which is the
    // one change the duplicate-code gate exists to see.
    "-c",
    "core.quotepath=false",
    "-c",
    "diff.indentHeuristic=false",
    "-c",
    "core.attributesFile=/dev/null",
    "diff",
    "--no-color",
    "--text",
    "--no-ext-diff",
    "--no-textconv",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    `--relative=${scratch.prefix}`,
    "--unified=0",
    "--no-renames",
    "--diff-filter=d",
    base,
    scratch.head,
    "--",
    ...within,
  ]);
  if (!diff.ok) throw new Error(`git diff against ${rev} failed in ${root}`);

  const changed = new Map<string, Set<number>>();
  const problems: Problem[] = [];
  let unnamed: string | undefined;
  let lines: Set<number> | undefined;

  for (const line of diff.stdout.split("\n")) {
    if (line.startsWith(OPENS)) {
      unnamed = line;
      lines = undefined;
      continue;
    }
    if (unnamed !== undefined && line.startsWith(NAMES)) {
      // git delimits the name with a tab when it holds a space.
      const named = line.slice(NAMES.length);
      const tab = named.indexOf("\t");
      const file = tab === -1 ? named : named.slice(0, tab);
      unnamed = undefined;
      if (keeps(file)) {
        lines = new Set();
        changed.set(file, lines);
      }
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk === null) continue;
    if (unnamed !== undefined) {
      // Content changed under a name this parser could not read: git C-quotes a
      // path holding a quote, a backslash or a control character, and its
      // header then reads `+++ "b/…"`. Refused rather than skipped, because a
      // file the gate cannot see is a file the gate cannot grade while
      // reporting that it did.
      problems.push({ message: unnamedProblem(unnamed) });
      unnamed = undefined;
      continue;
    }
    if (lines === undefined) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    for (let at = start; at < start + count; at += 1) lines.add(at);
  }
  for (const name of names.filter((each) => each.startsWith(scratch.prefix))) {
    const file = name.slice(scratch.prefix.length);
    if (!changed.has(file) && keepsMoved(file)) changed.set(file, new Set());
  }
  return { changed, problems };
}

function unnamedProblem(header: string): string {
  return `rename the file this branch changed so git can name it plainly — \`${header}\` is quoted because the path holds a quote, a backslash or a control character, and a gate cannot tell whether a file it cannot name is one it grades`;
}

/** Which files a gate holds a branch to, and the gate's own words for them. */
export interface Scope {
  /** What the gate wants the base ref for, which a checkout without it is told. */
  readonly why: string;
  readonly pathspecs: readonly string[];
  /** Of what the pathspecs reach, the files the gate grades. */
  readonly keeps: (path: string) => boolean;
  /** Of those, the files that count as changed when the branch moved them and wrote no line of them. */
  readonly keepsMoved: (path: string) => boolean;
  /** One of those files in the gate's words, as in "no domain file changed". */
  readonly noun: string;
  /** What a run with nothing to grade did not do, as in "nothing to mutate". */
  readonly nothing: string;
}

/**
 * What a gate holding a branch to its own lines starts from: the lines this
 * branch wrote, or the verdict it answers with instead.
 */
export type BranchChange =
  | { readonly kind: "changed"; readonly changed: Map<string, Set<number>> }
  | { readonly kind: "settled"; readonly verdict: Verdict };

/**
 * The lines this branch wrote against its base ref, or the verdict a gate
 * answers with instead: a checkout that cannot name a base is refused, a run
 * with no earlier commit or no changed file passes saying so, and a changed
 * file git could not name plainly is refused. Every gate that holds a branch to
 * its own lines opens the same way, so the opening is here once.
 */
export async function branchChange(
  root: string,
  event: Event,
  scope: Scope,
): Promise<BranchChange> {
  const base = await baseRevision(root, event, scope.why);
  if ("refused" in base) {
    return settled({
      note: "the base ref could not be read",
      problems: [{ message: base.refused }],
    });
  }
  if (base.rev === undefined) {
    return settled({
      note: `there is no earlier commit to compare against — ${scope.nothing}`,
      problems: [],
    });
  }
  const { changed, problems } = await changeSet(root, base.rev, scope);
  if (problems.length > 0) return settled({ note: "a changed file could not be named", problems });
  if (changed.size === 0) {
    return settled({
      note: `no ${scope.noun} changed against ${base.rev.slice(0, 12)} — ${scope.nothing}`,
      problems: [],
    });
  }
  return { kind: "changed", changed };
}

function settled(verdict: Verdict): BranchChange {
  return { kind: "settled", verdict };
}

/**
 * An empty bare git directory borrowing the repository's objects, where a gate
 * asks about committed trees with none of the reader's own state in play: no
 * `.git/info/attributes`, no clean filter, and no config, the repository's,
 * the reader's global one or the system's. A gate whose answer depends on the
 * reader's git has no answer. Removed when
 * the `await using` holding it ends.
 */
/** The environment that keeps every global and system config file away from git. */
const NO_READER_CONFIG = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

interface Scratch extends AsyncDisposable {
  /** git, asked from the scratch directory. */
  readonly git: (args: readonly string[], stdin?: string) => Promise<Ran>;
  /** The checkout's commit, since the scratch directory has no `HEAD` of its own. */
  readonly head: string;
  /** Where `root` sits below the repository's top, as a path git reads: empty, or ending in `/`. */
  readonly prefix: string;
}

export async function scratchRepository(root: string): Promise<Scratch> {
  const [head, common, prefix] = await Promise.all([
    git(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    git(root, ["rev-parse", "--show-prefix"]),
  ]);
  if (!head.ok || !common.ok || !prefix.ok) {
    throw new Error(`git cannot name the repository or its commit at ${root}`);
  }
  const dir = await mkdtemp(join(tmpdir(), "committed-"));
  if (!(await git(dir, ["init", "--quiet", "--bare"])).ok) {
    await rm(dir, { recursive: true, force: true });
    throw new Error(`git could not make a scratch repository in ${dir}`);
  }
  await Bun.write(join(dir, "objects", "info", "alternates"), `${common.stdout.trim()}/objects\n`);
  return {
    git: async (args, stdin) => await git(dir, args, { stdin, env: NO_READER_CONFIG }),
    head: head.stdout.trim(),
    prefix: prefix.stdout.trim(),
    [Symbol.asyncDispose]: async () => await rm(dir, { recursive: true, force: true }),
  };
}

/**
 * A pathspec written from the project, as the repository's top reads it: the
 * scratch directory has no working directory below the top to be read from.
 * The prefix is escaped, since a directory named like `[id]` is a pattern to
 * git otherwise, except under `literal`, where git reads a backslash as itself.
 */
function fromTop(prefix: string, pathspec: string): string {
  const magic = /^:\([^)]*\)/.exec(pathspec)?.[0] ?? "";
  const above = magic === ":(literal)" ? prefix : prefix.replaceAll(/[*?[\\]/g, "\\$&");
  return `${magic}${above}${pathspec.slice(magic.length)}`;
}
