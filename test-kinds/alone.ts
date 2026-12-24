/** Runs one test file by itself, to tell a slow file from one that waited for what ran beside it. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Unable } from "../architecture/syntax.ts";
import { longest, timesIn } from "./reports.ts";

/** What a run of one file by itself says of its time. */
export type Alone = { readonly seconds: number } | { readonly unknown: string };

export function alone(root: string, command: readonly string[], file: string): Alone {
  const folder = mkdtempSync(join(tmpdir(), "test-kinds-"));
  try {
    const report = join(folder, "report.xml");
    const [program = "", ...args] = command.map((word) =>
      word.replaceAll("{file}", () => file).replaceAll("{report}", () => report),
    );
    // What the run says goes to the error stream: this command's own output is what it refuses.
    const { status, signal, error } = spawnSync(program, args, {
      cwd: root,
      stdio: ["ignore", 2, 2],
    });
    if (error !== undefined) return { unknown: error.message };
    if (status !== 0) return { unknown: `it ended with ${status ?? signal}` };
    const seconds = longest(timesIn(report, root)).get(file);
    return seconds === undefined ? { unknown: "its report does not hold the file" } : { seconds };
  } catch (error) {
    if (error instanceof Unable) return { unknown: error.message };
    throw error;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
