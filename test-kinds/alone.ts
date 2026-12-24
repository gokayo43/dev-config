/** Runs one test file by itself, to tell a slow file from one that waited for what ran beside it. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Unable } from "../architecture/syntax.ts";
import { timesIn } from "./reports.ts";

/** The seconds `file` took by itself, or why nothing can be said of it. */
export function alone(root: string, command: readonly string[], file: string): number | string {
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
    if (error !== undefined) return error.message;
    if (status !== 0) return `it ended with ${status ?? signal}`;
    return timesIn(report, root).get(file) ?? "its report does not hold the file";
  } catch (error) {
    if (error instanceof Unable) return error.message;
    throw error;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
