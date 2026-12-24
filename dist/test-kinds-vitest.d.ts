import { Reporter, TestModule, Vitest } from "vitest/node";
export default class TestKindsReporter implements Reporter {
  #private;
  constructor(options?: {
    readonly outputFile?: string;
  });
  onInit(vitest: Vitest): void;
  onTestRunEnd(modules: readonly TestModule[]): void;
}