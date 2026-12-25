/** ci.yml, this repo's own workflow, as its suites read it. */
import { isList, record } from "../.github/actions/_lib/gate.ts";
import { scriptOf } from "./check-workflow.ts";

const CI = new URL("../.github/workflows/ci.yml", import.meta.url).pathname;

export const CI_JOBS = record(record(Bun.YAML.parse(await Bun.file(CI).text()))["jobs"]);

/** The script of the one step of `job` that carries `name`. */
export function ciStep(job: string, name: string): string {
  const { steps } = record(CI_JOBS[job]);
  const found = (isList(steps) ? steps : []).filter((step) => record(step)["name"] === name);
  if (found.length !== 1) throw new Error(`ci.yml's ${job} has ${found.length} steps "${name}"`);
  return scriptOf(found[0]);
}
