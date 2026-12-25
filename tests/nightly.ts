/**
 * Whether this is the nightly, the run nobody waits on, where a suite makes the
 * long search it spares a landing. `ci.yml` says it to its test step, and a
 * run that is not told is not the nightly. A word it cannot read throws, since
 * a typo there would be a long search that silently never happened.
 */
export function nightly(told = Bun.env["NIGHTLY"] ?? "false"): boolean {
  if (told !== "true" && told !== "false") {
    throw new Error(`NIGHTLY is ${JSON.stringify(told)}, and it takes true or false`);
  }
  return told === "true";
}
