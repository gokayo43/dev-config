import { i as slashed } from "./map-BvjYw1GJ.js";
import { must } from "./narrowing.js";
import { n as reportOf } from "./reports-DkpLJ2GI.js";
import { dirname, relative, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
// test-kinds-vitest.ts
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
var TestKindsReporter = class {
	#asked;
	#vitest;
	constructor(options = {}) {
		this.#asked = options.outputFile;
	}
	onInit(vitest) {
		this.#vitest = vitest;
	}
	onTestRunEnd(modules) {
		const { root, outputFile } = must(this.#vitest).config;
		const path = this.#asked ?? outputFile;
		if (typeof path !== "string") throw new Error("the test-kinds reporter is told no file to write: give it an `outputFile`");
		const whole = resolve(root, path);
		mkdirSync(dirname(whole), { recursive: true });
		writeFileSync(whole, reportOf(modules.map((module) => {
			const { setupDuration, collectDuration, duration } = module.diagnostic();
			return [slashed(relative(root, module.moduleId)), (setupDuration + collectDuration + duration) / 1e3];
		})));
	}
};
export { TestKindsReporter as default };
