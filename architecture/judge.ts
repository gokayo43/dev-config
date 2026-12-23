/** The verdict of all the rules over one reading of a repository. */
import { type Facts, type Finding, type Judgement, lineOf } from "./findings.ts";
import { importRules } from "./import-rules.ts";
import { tableRules } from "./table-rules.ts";

export function judge(facts: Facts): Judgement {
  const imports = importRules(facts);
  const tables = tableRules(facts);
  const findings = new Map<string, Finding>();
  for (const finding of [...imports.findings, ...tables.findings]) {
    const line = lineOf(finding);
    if (!findings.has(line)) findings.set(line, finding);
  }
  return {
    findings: [...findings.values()],
    errors: [...imports.errors, ...tables.errors],
    handedOut: tables.handedOut,
  };
}
