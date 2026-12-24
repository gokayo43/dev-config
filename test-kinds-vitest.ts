/**
 * The Vitest reporter `test-kinds --times` reads. Vitest's own JUnit report
 * leaves out what a file sets up and loads, which is most of what a slow file
 * takes; this one writes setup, loading and running together, in the same form.
 *
 * ```ts
 * reporters: ["default", ["@gokayo43/dev-config/test-kinds/vitest", { outputFile: "rules.xml" }]]
 * ```
 *
 * Without the option it writes to Vitest's own `outputFile`, so that a command
 * may say `--reporter=@gokayo43/dev-config/test-kinds/vitest --outputFile=rules.xml`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

import type { Reporter, TestModule, Vitest } from "vitest/node";

import { slashed } from "./architecture/map.ts";
import { must } from "./narrowing.ts";
import { reportOf } from "./test-kinds/reports.ts";

export default class TestKindsReporter implements Reporter {
  readonly #asked: string | undefined;
  #vitest: Vitest | undefined;

  constructor(options: { readonly outputFile?: string } = {}) {
    this.#asked = options.outputFile;
  }

  onInit(vitest: Vitest): void {
    this.#vitest = vitest;
  }

  onTestRunEnd(modules: readonly TestModule[]): void {
    const { root, outputFile } = must(this.#vitest).config;
    const path = this.#asked ?? outputFile;
    if (typeof path !== "string") {
      throw new Error("the test-kinds reporter is told no file to write: give it an `outputFile`");
    }
    const whole = resolve(root, path);
    mkdirSync(dirname(whole), { recursive: true });
    writeFileSync(
      whole,
      reportOf(
        modules.map((module) => {
          const { setupDuration, collectDuration, duration } = module.diagnostic();
          return [
            slashed(relative(root, module.moduleId)),
            (setupDuration + collectDuration + duration) / 1000,
          ];
        }),
      ),
    );
  }
}
