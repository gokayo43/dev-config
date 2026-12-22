import { n as examined } from "./architecture-examine-BWyxD-O0.js";
// architecture.ts
/**
* The architecture gate: one folder for each subject of a program, imports
* that run one way, and each table written by its owner alone.
*
* `docs/gates/architecture.md` is the reference.
*/
/** Names a map as one, so that the editor and the type check read it. */
function defineArchitecture(map) {
	return map;
}
/** The verdict on a repository as data. Throws where it could not be judged at all. */
async function checkArchitecture(options) {
	return (await examined(options)).verdict;
}
export { checkArchitecture, defineArchitecture };
