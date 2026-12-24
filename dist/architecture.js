import { n as examined } from "./examine-B8pM5sQF.js";
import { join } from "node:path";
// architecture.ts
/**
* The architecture gate: one folder for each subject of a program, imports
* that run one way, and each table written by its owner alone.
*
* `docs/gates/architecture.md` is the reference.
*/
/** Names a map as one, so that the editor and the type check read it. Throws where the map is run as a program. */
function defineArchitecture(map) {
	if (process.argv[1] === join(process.cwd(), "architecture.ts")) throw new Error("this ran the map and not the gate: add `\"architecture\": \"architecture\"` to `scripts` in package.json");
	return map;
}
/** The verdict on a repository as data. Throws where it could not be judged at all. */
async function checkArchitecture(options) {
	return (await examined(options)).verdict;
}
export { checkArchitecture, defineArchitecture };
