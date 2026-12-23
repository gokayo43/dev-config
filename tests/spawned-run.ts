/**
 * Runs of this suite's own preloads over a test file a case writes, in a folder
 * of that run's own, for the suites that grade the folder from outside. From
 * inside, the run that would have to report a forgotten fixture is the one that
 * reports it.
 */
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";

import { plainly } from "../.github/actions/_lib/gate.ts";
import { FOLDER_VARIABLE, MARKER } from "./leftovers.ts";
import { heard } from "./proc-reading.ts";
import { SPAWNED_CASE_MS } from "./tree.ts";

export const HERE = dirname(import.meta.dir);

/** The text that imports `names` from one of the suite's own modules. */
export function imported(names: string, module: string): string {
  return `import { ${names} } from ${JSON.stringify(join(HERE, "tests", module))};`;
}

/** A test file of one case, whose body is `body`. */
export function holding(body: string, ...imports: readonly string[]): string {
  return `
import { expect, test } from "bun:test";
${[imported("materialise", "tree.ts"), ...imports].join("\n")}

test("a case", async () => {
  ${body}
});
`;
}

/** How a run is started: with these variables besides, and in another directory than the checkout's root. */
interface Started {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
}

/** A run of the test files given, whose fixtures lie in `folder`. */
function starts(folder: string, files: readonly string[], { env = {}, cwd = HERE }: Started = {}) {
  return Bun.spawn([process.execPath, "test", "--timeout", `${SPAWNED_CASE_MS}`, ...files], {
    cwd,
    env: { ...plainly(process.env), [FOLDER_VARIABLE]: folder, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** The same run to its end: its exit status and what it said. */
export async function runs(
  folder: string,
  files: readonly string[],
  started?: Started,
): Promise<{ code: number; said: string }> {
  const proc = starts(folder, files, started);
  const [out, bad] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code: await proc.exited, said: `${out}\n${bad}` };
}

/** A test file whose case does `body`, prints the one line that `says` evaluates to and waits to be killed. */
export function waiting(body: string, says: string, ...imports: readonly string[]): string {
  return holding(
    `${body}\n  console.log(${says});\n  await Bun.sleep(${SPAWNED_CASE_MS});`,
    ...imports,
  );
}

/** Runs one such file, kills it outright once its case has said its line, and answers with that line. */
export async function killed(folder: string, file: string): Promise<string> {
  const proc = starts(folder, [file]);
  try {
    const [, said = ""] = await heard(proc.stdout, 2);
    return said;
  } finally {
    proc.kill("SIGKILL");
    await proc.exited;
  }
}

/** The fixtures that lie in a run's folder, without the suite's own files there. */
export async function fixturesIn(folder: string): Promise<string[]> {
  return (await readdir(folder)).filter((name) => !name.startsWith(MARKER)).toSorted();
}
