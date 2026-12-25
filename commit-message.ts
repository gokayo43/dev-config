/** One rule a message breaks, by the name commitlint gives it. */
export interface Fault {
  readonly rule: string;
  readonly message: string;
}

export interface Judgement {
  /** What refuses the commit. */
  readonly errors: readonly Fault[];
  /** What is said and refuses nothing. */
  readonly warnings: readonly Fault[];
  /** The first line as it should read, where one rewrite of it breaks no rule and changes no word. */
  readonly corrected?: string;
}

const TYPES = [
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
];

const LONGEST = 100;

const HEADER = /^(\w*)(?:\(.*\))?!?: (.*)$/;

/** The first lines git, GitHub and `npm version` write themselves, which no rule reads. */
const WRITTEN_BY_A_TOOL = [
  /^Merge (?:pull request|branch |tag |remote-tracking branch|.* into )/,
  /^Merged (?:.*in(?:to)? |PR .*: )/,
  /^(?:Automatic merge|Auto-merged .* into )/,
  /^(?:[Rr]evert|[Rr]eapply) /,
  /^(?:amend|fixup|squash)!/,
  /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/,
];

/** What git puts above the diff that `git commit --verbose` shows in the editor and leaves out of the commit. */
const SCISSORS = "# ------------------------ >8 ------------------------";

const FOOTER = /^(?:BREAKING CHANGE|[\w-]+)(?::\s+|\s+#).|^(?:\*\s+)?BREAKING[ -]CHANGE:/i;

/** Judges the text of git's message file by the rules of Conventional Commits. */
export function judge(text: string): Judgement {
  const [header, ...rest] = linesOf(text);
  if (header === undefined || WRITTEN_BY_A_TOOL.some((shape) => shape.test(header))) {
    return { errors: [], warnings: [] };
  }
  const errors = errorsOf(header);
  const corrected = errors.length === 0 ? undefined : correctedOf(header);
  return {
    errors,
    warnings: warningsOf(rest),
    ...(corrected === undefined ? {} : { corrected }),
  };
}

/** The lines git will commit, from the first that says something. */
function linesOf(text: string): string[] {
  const all = text.split(/\r?\n/);
  const cut = all.indexOf(SCISSORS);
  const lines = (cut === -1 ? all : all.slice(0, cut)).filter((line) => !line.startsWith("#"));
  const first = lines.findIndex((line) => line.trim() !== "");
  return first === -1 ? [] : lines.slice(first);
}

function errorsOf(header: string): Fault[] {
  const [, type = "", subject = ""] = HEADER.exec(header) ?? [];
  const errors: Fault[] = [];
  if (header !== header.trim()) {
    errors.push({ rule: "header-trim", message: "the first line starts or ends with a space" });
  }
  if (header.length > LONGEST) {
    errors.push({
      rule: "header-max-length",
      message: `the first line is ${header.length} characters long, and ${LONGEST} is the most`,
    });
  }
  if (type === "") {
    errors.push({
      rule: "type-empty",
      message: `the first line does not read as \`type: subject\` or \`type(scope): subject\`; the types are ${TYPES.join(", ")}`,
    });
  } else if (!TYPES.includes(type)) {
    if (type !== type.toLowerCase()) {
      errors.push({ rule: "type-case", message: `the type \`${type}\` is not in lower case` });
    }
    errors.push({
      rule: "type-enum",
      message: `\`${type}\` is not one of the types ${TYPES.join(", ")}`,
    });
  }
  if (subject === "") {
    errors.push({
      rule: "subject-empty",
      message: "the first line has no subject after a type, a colon and a space",
    });
  }
  if (endsInFullStop(header)) {
    errors.push({ rule: "subject-full-stop", message: "the first line ends with a full stop" });
  }
  return errors;
}

function endsInFullStop(header: string): boolean {
  return header.endsWith(".") && !header.endsWith("...");
}

function correctedOf(header: string): string | undefined {
  const trimmed = header.trim();
  const corrected = (endsInFullStop(trimmed) ? trimmed.replace(/\s*\.+$/, "") : trimmed)
    .replace(/^\w+/, (type) => type.toLowerCase())
    .replace(/^(\w+(?:\([^()]*\))?!?)\s*:\s*/, "$1: ");
  return errorsOf(corrected).length === 0 ? corrected : undefined;
}

function warningsOf(rest: readonly string[]): Fault[] {
  const footer = rest.findIndex((line) => FOOTER.test(line));
  const body = footer === -1 ? rest : rest.slice(0, footer);
  const warnings: Fault[] = [];
  if (body.some((line) => line !== "") && body[0] !== "") {
    warnings.push({
      rule: "body-leading-blank",
      message: "no blank line parts the first line from the body",
    });
  }
  if (footer !== -1 && rest[footer - 1] !== "") {
    warnings.push({
      rule: "footer-leading-blank",
      message: `no blank line comes before \`${rest[footer]}\`, which reads as a footer`,
    });
  }
  return warnings;
}
