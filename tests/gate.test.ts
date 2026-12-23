import { describe, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import {
  allowlistFrom,
  inputs,
  notice,
  publish,
  report,
  required,
  type Verdict,
} from "../.github/actions/_lib/gate.ts";
import { git, history, owning, scratch, type Tree } from "./tree.ts";

function captureLog(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

/**
 * This process's exit code and environment as one case has them: the code at 0
 * when the case starts, and both put back when it ends. Every case that reads
 * the code or changes either holds this, since the whole suite runs inside them.
 */
function ownProcess(): Disposable {
  const environment = { ...process.env };
  process.exitCode = 0;
  return {
    [Symbol.dispose]: () => {
      process.exitCode = 0;
      for (const name of Object.keys(process.env)) {
        if (!(name in environment)) delete process.env[name];
      }
      for (const [name, value] of Object.entries(environment)) process.env[name] = value;
    },
  };
}

describe("annotations", () => {
  // The workflow-command syntax is a contract with GitHub: a diagnostic in any
  // other shape is a log line nobody sees on the file it belongs to.
  test("a problem carrying a file annotates that file", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    report([{ file: "package.json", message: "packageManager must read bun@<version>" }]);
    restore();
    expect(lines).toEqual(["::error file=package.json::packageManager must read bun@<version>"]);
  });

  // GitHub reads the properties after `::error ` as one comma-separated list,
  // so a separator that is not a comma makes `file=x line=5` a single property
  // named `file` whose value ends in a space — an annotation on no file at all.
  test("a problem carrying a line annotates that line of that file", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    report([
      { file: ".oxlintrc.json", line: 5, message: "no-console is turned off with no reason" },
    ]);
    restore();
    expect(lines).toEqual([
      "::error file=.oxlintrc.json,line=5::no-console is turned off with no reason",
    ]);
  });

  test("a problem with no file is still an error", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    report([{ message: "issue #4 carries no state label" }]);
    restore();
    expect(lines).toEqual(["::error::issue #4 carries no state label"]);
  });

  test("every problem is reported, so one run lists every fix", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    report([{ message: "one" }, { message: "two" }, { message: "three" }]);
    restore();
    expect(lines).toHaveLength(3);
    expect(process.exitCode).toBe(1);
  });

  test("nothing to report leaves the step passing", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    report([]);
    restore();
    expect(lines).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  test("a notice says something without failing anything", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    notice("exempt from 'ci-call'");
    restore();
    expect(lines).toEqual(["::notice::exempt from 'ci-call'"]);
    expect(process.exitCode).toBe(0);
  });
});

/**
 * Every entry point that publishes hands its whole verdict to `publish` and does
 * nothing else, so what those runs put on the log and in the run summary is
 * decided entirely here. Captured off `console.log` because that is the
 * protocol: GitHub reads `::error` and `::notice` off stdout, and the order they
 * arrive in is what a reader scrolls through.
 */
describe("what publishing a verdict writes", () => {
  /** A run summary of this case's own, since that is where the table goes. */
  async function summaryFile(): Promise<{ readonly path: string } & AsyncDisposable> {
    await using making = new AsyncDisposableStack();
    const { root } = making.use(await scratch());
    return owning(making, { path: join(root, "summary.md") });
  }

  /** A verdict with every optional field left out, which each case adds one to. */
  const nothing: Verdict = { problems: [] };

  // The order is the claim `publish` makes: the evidence is above the
  // annotation that summarises it, which is above the errors — so a reader who
  // scrolls to the error finds what it was about without scrolling further.
  test("the log comes before the note, and the note before the errors", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { lines, restore } = captureLog();
    await publish(
      {
        ...nothing,
        note: "2 changed domain files held no mutants",
        log: "stryker said this\nand then this",
        problems: [{ message: "kill the mutants listed in the run summary" }],
      },
      file.path,
    );
    restore();

    // Joined, because what GitHub reads is the bytes on stdout rather than how
    // many calls wrote them: a blob printed whole and the same blob printed a
    // line at a time are the same log, and the order is what this is about.
    expect(lines.join("\n")).toBe(
      [
        "stryker said this",
        "and then this",
        "::notice::2 changed domain files held no mutants",
        "::error::kill the mutants listed in the run summary",
      ].join("\n"),
    );
  });

  test("a verdict with nothing to say writes nothing and fails nothing", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { lines, restore } = captureLog();
    await publish(nothing, file.path);
    restore();

    expect(lines).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  test("the table goes to the run summary rather than to the log", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { lines, restore } = captureLog();
    await publish({ ...nothing, table: "### Fuzz\n" }, file.path);
    restore();

    expect(lines).toEqual([]);
    expect(await Bun.file(file.path).text()).toBe("### Fuzz\n");
  });

  // Two gates of one job publish into the same file, and a run summary that
  // held only the last of them would be the first one's measurement lost.
  test("a second table joins the first rather than replacing it", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { restore } = captureLog();
    await publish({ ...nothing, table: "### Fuzz\n" }, file.path);
    await publish({ ...nothing, table: "### Mutation lane\n" }, file.path);
    restore();

    expect(await Bun.file(file.path).text()).toBe("### Fuzz\n### Mutation lane\n");
  });

  // The wiring bug the optional argument makes possible: a gate that grows a
  // table under an action whose YAML never passed a path. Refused at the one
  // place that could write it, rather than published nowhere.
  //
  // `""` counts as nowhere, and is the case that actually happens:
  // `INPUT_STEP_SUMMARY="$GITHUB_STEP_SUMMARY"` is the empty string for every
  // caller outside a workflow.
  test.each([
    ["no path at all", undefined],
    ["an empty path", ""],
  ])("a table with nowhere to go (%s) is refused rather than dropped", async (_, into) => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();
    // Awaited rather than left as a floating `.rejects` chain: a run that
    // finishes before the assertion resolves reports an unhandled rejection
    // instead of the case that was asked.
    const failure = await publish(
      { ...nothing, table: "### Fuzz\n", problems: [{ message: "the fuzzer failed" }] },
      into,
    ).catch((error: unknown) => error);
    restore();

    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).toContain("named no step summary to put it in");
    // The half that matters more than the throw: the gate's own findings still
    // reached the log and still failed the step. Thrown first, they were the
    // annotations a run lost to a stack trace about a file path.
    expect(lines).toEqual(["::error::the fuzzer failed"]);
    expect(process.exitCode).toBe(1);
  });

  // An empty field is one the gate did not fill, not one it filled with nothing:
  // a bare `::notice::` stands for no measurement, and a blank line of log for no
  // evidence.
  test("an empty note or log is written as the absence it is", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { lines, restore } = captureLog();
    await publish({ ...nothing, note: "", log: "" }, file.path);
    restore();

    expect(lines).toEqual([]);
  });

  // The run this step is about to fail is exactly the run whose measurement is
  // worth reading: it is what says which way the fuzzer or the campaign went wrong.
  test("the table is published for a run the step fails", async () => {
    using _process = ownProcess();
    await using file = await summaryFile();
    const { restore } = captureLog();
    await publish(
      { ...nothing, table: "### Fuzz\n", problems: [{ message: "half the requests failed" }] },
      file.path,
    );
    restore();

    expect(await Bun.file(file.path).text()).toBe("### Fuzz\n");
    expect(process.exitCode).toBe(1);
  });
});

// A gate that throws dies as a stack trace on stderr, which GitHub renders on
// no file and no step. Asked of every entry point at once, because the one
// added next is the one that would go back to a stack trace.
describe("entry points", () => {
  const ACTIONS = new URL("../.github/actions/", import.meta.url).pathname;
  const MAINS = [...new Bun.Glob("*/*.main.ts").scanSync({ cwd: ACTIONS })].toSorted((a, b) =>
    a.localeCompare(b),
  );

  test("the suite found the entry points to ask", () => {
    expect(MAINS.length).toBeGreaterThan(0);
  });

  // An inherited environment would hand these the inputs they read, so the
  // environment is built rather than passed through: with none of them set,
  // every entry point throws on the first input it asks for.
  test.each(MAINS)("%s annotates what it died of", async (main) => {
    const proc = Bun.spawn(["bun", join(ACTIONS, main)], {
      env: { PATH: Bun.env["PATH"] ?? "" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(proc.stdout).text();
    expect(await proc.exited).toBe(1);
    expect(stdout).toContain("::error::");
  });
});

describe("action inputs", () => {
  test("a declared input is read from the variable the action sets", () => {
    using _process = ownProcess();
    process.env["INPUT_WORKING_DIRECTORY"] = "apps/api";
    process.env["INPUT_TIMESTAMP_ALLOWLIST"] = "public.audit log.at";
    expect(inputs("working-directory", "timestamp-allowlist")).toEqual({
      "working-directory": "apps/api",
      "timestamp-allowlist": "public.audit log.at",
    });
  });

  test("an empty input is a value, not an absence", () => {
    using _process = ownProcess();
    process.env["INPUT_EXEMPTIONS"] = "";
    expect(inputs("exemptions")).toEqual({ exemptions: "" });
  });

  // A gate that defaulted a missing input would grade the repo against a
  // contract nobody chose, and the wiring bug would never surface.
  test("an input the action forgot to pass fails loudly", () => {
    using _process = ownProcess();
    delete process.env["INPUT_NEVER_SET"];
    expect(() => inputs("never-set")).toThrow("INPUT_NEVER_SET is not set");
  });

  test("a variable the calling job owns is read from the environment", () => {
    using _process = ownProcess();
    process.env["DATABASE_URL"] = "postgres://localhost/db";
    expect(required("DATABASE_URL", "why")).toBe("postgres://localhost/db");
  });

  // Two gates read this one variable, and the run that is left holding nothing
  // is not always the same one — so the reason travels with the call.
  test("a missing variable fails carrying the reason its caller gave", () => {
    using _process = ownProcess();
    delete process.env["DATABASE_URL"];
    expect(() => required("DATABASE_URL", "the replay needs a database")).toThrow(
      "DATABASE_URL is not set — the replay needs a database",
    );
    process.env["DATABASE_URL"] = "";
    expect(() => required("DATABASE_URL", "the replay needs a database")).toThrow(
      "DATABASE_URL is not set",
    );
  });
});

// Every allowlist input in this repo pays what a lint directive pays: an
// exemption whose reason nobody had to write is one nobody can review later.
describe("allowlist entries", () => {
  test("an entry carries its reason, and the reason is not part of the subject", () => {
    const read = allowlistFrom("OPTIONS /* -- the cors plugin answers these", "route-allowlist");
    expect(read.entries).toEqual(["OPTIONS /*"]);
    expect(read.problems).toEqual([]);
  });

  test("a reasonless entry is refused, and still waives what it names", () => {
    const read = allowlistFrom("public.audit.at", "timestamp-allowlist");
    expect(read.entries).toEqual(["public.audit.at"]);
    expect(read.problems.map(({ message }) => message)).toEqual([
      "timestamp-allowlist waives public.audit.at without saying why — write 'public.audit.at -- <reason>', the same price a lint directive pays",
    ]);
  });

  test("an empty reason is no reason", () => {
    expect(allowlistFrom("GET /x --   ", "route-allowlist").problems).toHaveLength(1);
  });

  // A reason may say anything, including something with the separator in it.
  test("only the first separator divides the entry", () => {
    const read = allowlistFrom("GET /x -- it -- really -- is fine", "route-allowlist");
    expect(read.entries).toEqual(["GET /x"]);
    expect(read.problems).toEqual([]);
  });

  test("entries are one per line, and a blank line is not an entry", () => {
    const read = allowlistFrom("a -- one\n b -- two \n\n", "x");
    expect(read.entries).toEqual(["a", "b"]);
    expect(read.problems).toEqual([]);
  });

  // Why a newline is the only separator is in entriesIn. This is the input
  // that found it.
  test("a comma in the reason is part of the reason", () => {
    const read = allowlistFrom(
      "POST /api/auth/$ -- the shipped ramp only issues GETs, and a sign-up POST would write a user per request",
      "route-allowlist",
    );
    expect(read.entries).toEqual(["POST /api/auth/$"]);
    expect(read.problems).toEqual([]);
  });

  test("nothing allowlisted is nothing to report", () => {
    expect(allowlistFrom("", "route-allowlist")).toEqual({
      entries: [],
      unreasoned: new Set(),
      problems: [],
    });
  });

  test("the subjects of the reasonless entries travel with their problems", () => {
    // A gate with a second rule about an entry reads these rather than the
    // sentences: one refusal per mistake means knowing which entry it was.
    const read = allowlistFrom("GET /a -- why\nGET /b\nGET /c", "route-allowlist");
    expect(read.unreasoned).toEqual(new Set(["GET /b", "GET /c"]));
    expect(read.problems).toHaveLength(read.unreasoned.size);
  });
});

// The shared fixture builder every history-reading suite goes through. Its one
// inviolable property is that the last tree given is the tree at HEAD — a
// builder that quietly commits something else grades every gate above it
// against a repository nobody wrote.
describe("a repository built from a list of trees", () => {
  const A: Tree = { "a.txt": "A\n" };
  const B: Tree = { "b.txt": "B\n" };

  /** Every path a revision holds, which is what a tree is compared by here. */
  async function treeAt(root: string, rev: string): Promise<string[]> {
    return (await git(root, ["ls-tree", "-r", "--name-only", rev])).split("\n").filter(Boolean);
  }

  test("ends at the last tree given", async () => {
    await using repo = await history(A, B);
    expect(await treeAt(repo.root, "HEAD")).toEqual(["b.txt"]);
  });

  // A tree that comes round again is what a revert looks like, and it is the
  // one the builder used to skip: it recognised "the first tree" by identity,
  // so the third argument here wrote nothing and committed B's tree a second
  // time. Every case built on it would have been grading the wrong tree.
  test("including a tree it has already been given", async () => {
    await using repo = await history(A, B, A);

    expect(await treeAt(repo.root, "HEAD")).toEqual(["a.txt"]);
    expect(await treeAt(repo.root, repo.revs[1] ?? "")).toEqual(["b.txt"]);
    expect(repo.revs).toHaveLength(3);
  });

  test("and a commit that changes nothing is still a commit", async () => {
    await using repo = await history(A, A);

    expect(repo.revs).toHaveLength(2);
    expect(repo.revs[0]).not.toBe(repo.revs[1]);
    expect(await treeAt(repo.root, "HEAD")).toEqual(["a.txt"]);
  });
});

describe("a message that is not the gate author's to trust", () => {
  // Every diagnostic these gates write quotes something they read — a row out
  // of a dump, an allowlist entry, a path. GitHub parses one workflow command
  // per line, so an unescaped newline in any of that ends the annotation and
  // offers the rest to the parser: `::add-mask::` in a row value would be a
  // command the runner obeys, and the half of the message after it would never
  // be rendered on the step at all.
  test("a newline in a message does not start a second command", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();

    report([{ message: "row differs: 'para one\n::add-mask::secret\npara two'" }]);
    restore();

    expect(lines).toEqual(["::error::row differs: 'para one%0A::add-mask::secret%0Apara two'"]);
  });

  // The path is read off the repository being graded, so it is no more the gate
  // author's to trust than the message is — and a property list is parsed by
  // different rules: comma-separated `key=value`, so a colon or a comma ends the
  // property and a newline ends the annotation. A tracked file whose name holds
  // one turns `file=` into a command the runner obeys.
  test("a newline in a path does not start a second command", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();

    report([{ file: "a\n::add-mask::secret\nb.ts", message: "safe" }]);
    restore();

    expect(lines).toEqual(["::error file=a%0A%3A%3Aadd-mask%3A%3Asecret%0Ab.ts::safe"]);
  });

  test("a comma in a path does not start a second property", () => {
    using _process = ownProcess();
    const { lines, restore } = captureLog();

    report([{ file: "a,line=9,col=1.ts", message: "safe" }]);
    restore();

    // The `=` is left alone deliberately: a property is split on its FIRST `=`,
    // so a later one is part of the value. The comma is what ends the property.
    expect(lines).toEqual(["::error file=a%2Cline=9%2Ccol=1.ts::safe"]);
  });

  test("a percent is escaped before what the escaping introduces", () => {
    const { lines, restore } = captureLog();

    notice("coverage fell to 80% \r\nof the floor");
    restore();

    expect(lines).toEqual(["::notice::coverage fell to 80%25 %0D%0Aof the floor"]);
  });
});

/**
 * `entry` driven as its own process, because it exits: called in-process the
 * exit would take the runner with it, and the status is the other half of what
 * the action reads — a step that annotated correctly and returned 0 is a gate
 * nobody notices is off.
 */
async function entered(thrown: string): Promise<{ status: number; lines: string[] }> {
  const gate = new URL("../.github/actions/_lib/gate.ts", import.meta.url).pathname;
  const source = `const { entry } = await import(${JSON.stringify(gate)});
await entry(async () => { throw ${thrown}; });`;
  const proc = Bun.spawn(["bun", "-e", source], { stdout: "pipe", stderr: "pipe" });
  const stdout = await new Response(proc.stdout).text();
  return { status: await proc.exited, lines: stdout.split("\n").filter((line) => line !== "") };
}

// What reaches `entry` is the same kind of text every other path in the file
// escapes: `database.ts` throws quoting the query it ran, `dumpOf` names the
// database, `repoFiles` names a root the graded repository chose. GitHub ends a
// workflow command at the newline, so one inside a thrown message offers what
// follows to the parser as a command in its own right — two commands out of one
// throw, the second written by whatever the gate was reading when it died.
describe("a gate that died mid-read", () => {
  test("a newline in a thrown message does not start a second command", async () => {
    const { status, lines } = await entered(
      String.raw`new Error("could not read table \`x\` at 80%\n::notice::INJECTED-BY-THE-VALUE")`,
    );

    expect(lines).toEqual([
      "::error::could not read table `x` at 80%25%0A::notice::INJECTED-BY-THE-VALUE",
    ]);
    expect(status).toBe(1);
  });

  // The other branch of the same line: a throw that is not an Error is
  // stringified rather than read for a message, and an escape applied to one
  // branch leaves the whole class alive through the other.
  test("and neither does one in a thrown value that is not an Error", async () => {
    const { status, lines } = await entered(String.raw`"plain\n::error::INJECTED-BY-THE-VALUE"`);

    expect(lines).toEqual(["::error::plain%0A::error::INJECTED-BY-THE-VALUE"]);
    expect(status).toBe(1);
  });
});
