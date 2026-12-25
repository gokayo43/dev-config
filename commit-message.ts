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
  /** The first line with its spaces, the case of its type and its full stop put right, where that breaks no rule. */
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

/**
 * Judges the text of git's message file by the rules of Conventional Commits.
 * `edited` says the message went through an editor: only then does git leave
 * the lines that start with `#` out of the commit.
 */
export function judge(text: string, edited: boolean): Judgement {
  const lines = text.split(/\r?\n/);
  const [header, ...rest] = fromFirstWord(edited ? withoutComments(lines) : lines);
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

function withoutComments(lines: readonly string[]): string[] {
  const cut = lines.indexOf(SCISSORS);
  return (cut === -1 ? lines : lines.slice(0, cut)).filter((line) => !line.startsWith("#"));
}

function fromFirstWord(lines: readonly string[]): readonly string[] {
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
  const corrected = header
    .trim()
    .replace(/(?<=\p{L}{2}|\d|[)\]`'"])\.$/u, "")
    .replace(/^\w+/, (type) => type.toLowerCase())
    .replace(/^(\w+(?:\([^()]*\))?!?) +: /, "$1: ")
    // `build:web` and `test::unit` may be names, so a bare type is no sign of a space left out.
    .replace(/^(\w+(?:\([^()]*\)!?|!)):(?=[^\s:])/, "$1: ");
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
