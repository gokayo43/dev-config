/**
 * The pure half of the `dev-server` bin: what a worktree's boot is called,
 * which port it gets, what a recipe and a record have to be, what the child is
 * handed, and whether there is room for another boot. Nothing here reads the
 * machine, so every rule is testable without a repository, a process, a
 * container or a free port.
 *
 * Identity is the **worktree**, never a name derived from it. Two branches that
 * differ only in punctuation or case reduce to one slug, and two detached
 * worktrees share one short commit — so anything keyed on a readable name is one
 * record and one port for two servers, which is one worktree serving another's
 * code under a URL it prints itself.
 */
import { type Holder, isHolder } from "./file-lock.ts";
import type { Recipe, RecipeContext } from "./dev-server-recipe.ts";

/** The only interface a boot is asked to bind, and the one its database publishes on. */
export const LOOPBACK = "127.0.0.1";

/** How often every waiting loop looks again, and how long one probe may take. */
export const POLL_MS = 100;
export const PROBE_TIMEOUT_MS = 2_000;

/** How many lines of a log a failed boot shows: the app's, or its database's. */
export const FAILURE_LINES = 40;

/**
 * Where derived dev ports live: above the ports servers are conventionally
 * reached on, and below 32768, the lowest port Linux hands an outgoing
 * connection by default (`net.ipv4.ip_local_port_range`). A port inside that
 * range can be taken by any outgoing connection between the probe at the start
 * of `up` and `serve` binding it, which was measured on this tool's own suite.
 * The ceiling is exclusive.
 */
export const PORT_FLOOR = 20_000;
export const PORT_CEILING = 32_768;

/** Ports one worktree may claim, all inside one block, so two branches cannot drift into each other. */
export const PORTS_PER_WORKTREE = 10;

/** The labels every container of this tool carries: whose registry started it, and for which worktree. */
export const REGISTRY_LABEL = "dev-server.registry";
export const WORKTREE_LABEL = "dev-server.worktree";

/**
 * Where a boot's Postgres keeps its data: a tmpfs at a path of this tool's own,
 * handed to the image as `PGDATA`. The images disagree on their own default:
 * 16 keeps it at `/var/lib/postgresql/data`, 18 at
 * `/var/lib/postgresql/18/docker`, and 18's entrypoint refuses a mount at 16's
 * path. Naming the path here is what lets one run start every major.
 */
export const DATABASE_DATA = "/dev-server/pgdata";

/**
 * The files Bun loads as dotenv from the directory it starts in, measured on
 * Bun 1.4.4 with `NODE_ENV` unset, `production`, `test` and `staging`: `.env`
 * always, `.env.local` except under `test`, and `.env.<mode>` with
 * `.env.<mode>.local` for `development` (also any `NODE_ENV` it does not know),
 * `production` and `test`. `.env.staging`, `.env.example` and `.envrc` were not
 * loaded. A recipe's `env` can set `NODE_ENV` to anything, so every one counts.
 */
export const DOTENV_FILES: ReadonlySet<string> = new Set([
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local",
]);

/** The version of the record this release writes and reads. Another one is another release's. */
export const RECORD_FORMAT = 1;

export interface Identity {
  /** The absolute, resolved path of the checkout. */
  readonly worktree: string;
  /** The branch as git spells it, or the short commit when there is no branch. */
  readonly branch: string;
  /** Whether that commit is all the name there is. */
  readonly detached: boolean;
}

/** A recipe as the tool runs it: checked, with every field present. */
export interface CheckedRecipe {
  readonly serve: string;
  readonly prepare: readonly string[];
  readonly database: { readonly image: string } | null;
  /** The recipe's variables, already refused where they collide or would not read back unchanged. */
  readonly env: (context: RecipeContext) => Readonly<Record<string, string>>;
}

/** What `up` wrote down, and what every other command reads to find the boot again. */
export interface Boot {
  readonly format: typeof RECORD_FORMAT;
  readonly worktree: string;
  readonly branch: string;
  readonly port: number;
  readonly startedAt: string;
  /** Whether the recipe this boot was started from names a database, written before the container exists. */
  readonly database: boolean;
  /** The child once it has been spawned. A boot whose `up` is still before that step has none. */
  readonly child: Holder | null;
  /**
   * The `up` that has been let in under the cap and has no child yet, and only
   * then. It holds the boot's place: until the container or the child exists,
   * nothing else of the boot can be counted.
   */
  readonly starting?: Holder;
}

/** What one machine allows one user, from `/etc/dev-server.json`. */
export interface Machine {
  readonly maxBoots: number;
  readonly leaseMinutes: number;
}

export const MACHINE_DEFAULTS: Machine = { maxBoots: 1, leaseMinutes: 60 };

/** The names the tool hands the child itself, whatever the recipe says. */
export const SET_BY_TOOL = ["PORT", "DEV_PORT", "HOST", "SITE_URL", "DATABASE_URL"] as const;

/**
 * The caller's variables the child is handed, each only where the caller has it.
 * `TMPDIR` because the CI runners set it so that fixed shared temp directories
 * are not owned by another user; `RUNNER_TRACKING_ID` because GitHub's runner
 * finds a job's leftover processes by it.
 */
export const PASSED_THROUGH = ["PATH", "HOME", "TMPDIR", "RUNNER_TRACKING_ID"] as const;

/**
 * A name reduced to what a filename can carry: lowercase, `_` for anything
 * else, no leading digit, no repeated or trailing separators. It is a prefix a
 * person reads and nothing else decides — `recordStem` puts the worktree's own
 * tag after it, because this reduction is lossy.
 */
export function worktreeSlug(text: string): string {
  const slug = text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  return slug === "" || /^[0-9]/.test(slug) ? `w_${slug}` : slug;
}

/** A short fixed-width tag for a string, so a readable prefix can carry an exact one. */
export function tag(text: string): string {
  return hash(text).toString(36).padStart(7, "0");
}

/**
 * The name a worktree's record, log, lock, state directory and values file are
 * kept under in the registry: the directory's name for a reader, the path's tag
 * for the machine. Nothing but the path goes in, so switching branches in a
 * worktree leaves its boot findable, and every command still checks the
 * `worktree` field of what it reads, because a 32-bit tag is short enough to owe
 * that check.
 */
export function recordStem(worktree: string): string {
  const name = worktree.slice(worktree.lastIndexOf("/") + 1);
  return `${worktreeSlug(name)}-${tag(worktree)}`;
}

/** The one name a worktree's container may have, from the same tag as its record. */
export function containerName(worktree: string): string {
  return `dev-server-${tag(worktree)}`;
}

/**
 * Where this worktree's ports live. Deterministic, so a worktree comes back to
 * the same block across restarts, and spread out, so two worktrees rarely start
 * in the same place — the probe decides which port inside the block is used.
 *
 * Hashed from the branch **as git spells it**, not from its slug: `feat/x` and
 * `feat-x` are two worktrees and must be two blocks. A detached worktree hashes
 * its path instead, because two of them at one commit have the same name and
 * only their paths differ. The package name is in the hash and not merely beside
 * it: every repo on a machine has a `main`, and hashing the branch alone puts
 * two of them in one block.
 */
export function basePort(packageName: string, who: Identity): number {
  const blocks = Math.floor((PORT_CEILING - PORT_FLOOR) / PORTS_PER_WORKTREE);
  const key = `${packageName}/${who.detached ? who.worktree : who.branch}`;
  return PORT_FLOOR + (hash(key) % blocks) * PORTS_PER_WORKTREE;
}

/** Whether a port belongs to the block a worktree's name picks. */
export function inBlock(base: number, port: number): boolean {
  return port >= base && port < base + PORTS_PER_WORKTREE;
}

/**
 * The first free port in this worktree's block. Deriving a port is a guess about
 * a machine's state, so the guess is checked — and the search always starts at
 * the block rather than one past whatever was last used, which would walk into
 * the block another worktree is deterministically about to claim.
 */
export async function freePort(
  base: number,
  free: (port: number) => Promise<boolean>,
): Promise<number> {
  for (let port = base; port < base + PORTS_PER_WORKTREE; port++) {
    if (await free(port)) return port;
  }
  throw new Error(
    `no free port left in ${base}-${base + PORTS_PER_WORKTREE - 1}, this worktree's block — stop whatever is holding them, or run \`dev-server sweep\``,
  );
}

const RECIPE_FIELDS = new Set(["serve", "prepare", "database", "env"]);

/**
 * A recipe, or the reason a module's default export is not one. It is checked
 * before anything starts, because a field misspelt is a field ignored: `prepar`
 * would boot an app on an empty database without a word.
 */
export function recipeFrom(value: unknown, from: string): CheckedRecipe {
  const refuse = (why: string): never => {
    throw new Error(`${from} does not export a recipe: ${why}`);
  };
  if (typeof value !== "object" || value === null) {
    return refuse("its default export is not an object");
  }
  const unknown = Object.keys(value).filter((key) => !RECIPE_FIELDS.has(key));
  if (unknown.length > 0) {
    return refuse(
      `it has ${unknown.map((key) => `\`${key}\``).join(", ")}, which a recipe does not take`,
    );
  }
  if (!("serve" in value) || !isCommand(value.serve))
    return refuse("`serve` is not a command line");
  const prepare = "prepare" in value ? value.prepare : [];
  if (!Array.isArray(prepare) || !prepare.every(isCommand)) {
    return refuse("`prepare` is not a list of command lines");
  }
  const database = "database" in value ? value.database : undefined;
  if (database !== undefined && !isDatabase(database)) {
    return refuse(
      "`database` is not `{ image }` with an image pinned by digest (`name@sha256:<64 hex>`)",
    );
  }
  const env = "env" in value ? value.env : undefined;
  if (env !== undefined && !isEnv(env)) return refuse("`env` is not a function");
  return {
    serve: value.serve,
    prepare,
    database: database === undefined ? null : { image: database.image },
    env: env === undefined ? () => ({}) : (context) => variablesFrom(env(context), from),
  };
}

/** The recipe of a repo with no `dev-server.recipe.ts`. */
export const DEFAULT_RECIPE: CheckedRecipe = recipeFrom(
  { serve: "bun run dev" },
  "the default recipe",
);

function isCommand(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isDatabase(value: unknown): value is { readonly image: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).join() === "image" &&
    "image" in value &&
    typeof value.image === "string" &&
    /@sha256:[0-9a-f]{64}$/.test(value.image)
  );
}

/** Whether a value can be called as `env`; what it returns is checked by `variablesFrom` when it is. */
function isEnv(value: unknown): value is NonNullable<Recipe["env"]> {
  return typeof value === "function";
}

/**
 * What a recipe's `env` returned, refused where it is not a plain object of
 * strings, where it names a variable the tool sets or passes through, and where
 * the values file could not hand a value back unchanged (`readsBack`). No
 * recipe can set `DATABASE_URL`, so it always names the container this `up`
 * started and never points the app somewhere else.
 */
function variablesFrom(value: unknown, from: string): Readonly<Record<string, string>> {
  const refuse = (why: string): never => {
    throw new Error(`${from}: \`env\` ${why}`);
  };
  if (value instanceof Promise) {
    return refuse(
      "returned a promise: it runs before anything starts, and returns the variables themselves",
    );
  }
  if (!isPlainObject(value)) return refuse("did not return a plain object of strings");
  const reserved = new Set<string>([...SET_BY_TOOL, ...PASSED_THROUGH]);
  return Object.fromEntries(
    Object.entries(value).map(([name, text]: [string, unknown]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
        return refuse(`returned \`${name}\`, which is not a variable name`);
      if (reserved.has(name))
        return refuse(`returned \`${name}\`, which the tool sets or passes through itself`);
      if (typeof text !== "string")
        return refuse(`returned \`${name}\` as a ${typeof text}, not a string`);
      if (!readsBack(text)) {
        return refuse(
          `returned \`${name}\` with a value a dotenv reader would read back differently from the values file: it holds a line break, a NUL, \`#\` or \`$\`, starts with a quote, or starts or ends with a space`,
        );
      }
      return [name, text];
    }),
  );
}

/** An object literal's kind of object: no promise, no Map, no class instance, no array. */
function isPlainObject(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Whether a value written as `NAME=value` is read back as itself. Measured
 * against Bun 1.4.4's reader (`bun --env-file`): it trims a value's leading and
 * trailing spaces, ends a value at `#`, strips a leading `"`, `'` or `` ` ``
 * with its partner and reads an unclosed one across lines, and expands `$NAME`
 * and `${NAME}`. `$GITHUB_ENV` reads the line verbatim, so a value that is safe
 * here is safe there.
 */
export function readsBack(value: string): boolean {
  return !/[\n\r\0#$]/.test(value) && !/^\s|\s$/.test(value) && !/^["'`]/.test(value);
}

/**
 * Exactly what the child is handed, and the part of it the values file holds:
 * everything but the caller's own, which `env` would otherwise hand back as if
 * it were the boot's — a `PATH` written into a CI job's environment from there
 * would replace the job's.
 */
export function bootEnvironment(input: {
  readonly caller: Readonly<Record<string, string | undefined>>;
  readonly origin: string;
  readonly port: number;
  readonly databaseUrl: string | null;
  readonly variables: Readonly<Record<string, string>>;
}): {
  readonly child: Readonly<Record<string, string>>;
  readonly file: Readonly<Record<string, string>>;
} {
  const file = {
    PORT: String(input.port),
    DEV_PORT: String(input.port),
    HOST: LOOPBACK,
    SITE_URL: input.origin,
    ...(input.databaseUrl === null ? {} : { DATABASE_URL: input.databaseUrl }),
    ...input.variables,
  };
  const passed = PASSED_THROUGH.flatMap((name) => {
    const value = input.caller[name];
    return value === undefined ? [] : [[name, value] as const];
  });
  return { child: { ...Object.fromEntries(passed), ...file }, file };
}

/** The values file's text: one `NAME=value` per line, which a dotenv reader and `$GITHUB_ENV` both take. */
export function valuesText(variables: Readonly<Record<string, string>>): string {
  return Object.entries(variables)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");
}

/** Whether a `bunfig.toml`'s text switches Bun's `.env` loading off. */
export function switchesEnvOff(bunfig: string): boolean {
  const parsed: unknown = Bun.TOML.parse(bunfig);
  return typeof parsed === "object" && parsed !== null && "env" in parsed && parsed.env === false;
}

/** The machine's limits, or the reason `/etc/dev-server.json` does not state them. */
export function machineFrom(text: string, from: string): Machine {
  const refuse = (why: string): never => {
    throw new Error(
      `${from} ${why}: it holds \`{ "maxBoots": <whole number>, "leaseMinutes": <whole number> }\``,
    );
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return refuse(`is not JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Object.keys(parsed).toSorted().join() !== "leaseMinutes,maxBoots"
  ) {
    return refuse("does not name exactly `maxBoots` and `leaseMinutes`");
  }
  if (
    !("maxBoots" in parsed) ||
    !whole(parsed.maxBoots) ||
    !("leaseMinutes" in parsed) ||
    !whole(parsed.leaseMinutes)
  ) {
    return refuse("gives a limit that is not a whole number of at least 1");
  }
  return { maxBoots: parsed.maxBoots, leaseMinutes: parsed.leaseMinutes };
}

function whole(field: unknown): field is number {
  return typeof field === "number" && Number.isInteger(field) && field >= 1;
}

/**
 * A boot as the cap sees it: when a command last ran in its worktree, and
 * whether this release may stop it. Another release's record counts and is
 * never stopped, since this release cannot read what it holds.
 */
export interface Holding {
  readonly lastUse: number;
  readonly stoppable: boolean;
}

/**
 * Whether another boot fits beside `others`, and if not, which of them may be
 * stopped to make room: those this release may stop whose lease has run out,
 * the longest idle first. A boot whose lease is current is never among them,
 * however full the cap. `others` holds only boots that hold something: a record
 * that keeps nothing but a port does not count.
 */
export function admission<Held extends Holding>(
  others: readonly Held[],
  now: number,
  machine: Machine,
): { readonly kind: "room" } | { readonly kind: "full"; readonly expired: readonly Held[] } {
  if (others.length < machine.maxBoots) return { kind: "room" };
  const expired = others
    .filter((held) => held.stoppable && leaseExpired(held.lastUse, now, machine))
    .toSorted((a, b) => a.lastUse - b.lastUse);
  return { kind: "full", expired };
}

export function leaseExpired(lastUse: number, now: number, machine: Machine): boolean {
  return now - lastUse > machine.leaseMinutes * 60_000;
}

/**
 * The `docker run` arguments of a boot's database: both labels and the one
 * name, a port Docker picks on loopback only, its data on a capped tmpfs at
 * `DATABASE_DATA`, and a memory cap with no swap beyond it. The password
 * arrives in `envFile`, so it is on no command line another user can read in
 * `/proc`.
 */
export function containerRun(input: {
  readonly registry: string;
  readonly worktree: string;
  readonly image: string;
  readonly envFile: string;
}): string[] {
  return [
    "run",
    "--detach",
    "--name",
    containerName(input.worktree),
    "--label",
    `${REGISTRY_LABEL}=${input.registry}`,
    "--label",
    `${WORKTREE_LABEL}=${input.worktree}`,
    "--memory",
    "1g",
    "--memory-swap",
    "1g",
    "--tmpfs",
    `${DATABASE_DATA}:rw,size=512m`,
    "--env",
    `PGDATA=${DATABASE_DATA}`,
    "--publish",
    `${LOOPBACK}::5432`,
    "--env-file",
    input.envFile,
    input.image,
  ];
}

/** What a file in the registry is: this release's record, another release's, or neither. */
export type Read =
  | { readonly kind: "boot"; readonly boot: Boot }
  | { readonly kind: "other release"; readonly format: string }
  | { readonly kind: "junk"; readonly why: string };

/**
 * What a record's parsed JSON is. The registry is shared by repos pinned to
 * different releases, so a JSON object whose `format` is not this release's is
 * another release's record and is left alone; one without a `format`, or with
 * this release's and the wrong shape, is junk.
 */
export function recordFrom(value: unknown): Read {
  if (typeof value !== "object" || value === null || !("format" in value)) {
    return { kind: "junk", why: "not a JSON object with a `format`" };
  }
  if (value.format !== RECORD_FORMAT) {
    return { kind: "other release", format: JSON.stringify(value.format) };
  }
  return isBoot(value)
    ? { kind: "boot", boot: value }
    : { kind: "junk", why: "not the shape a dev-server record has" };
}

/**
 * Every field checked, and the numbers checked for more than their type: this
 * file outlives the command that wrote it, and a record is the input to a
 * `kill`. A pid of `0` signals the caller's own process group and `1` signals
 * everything the user may signal, so "is a number" is not a bound, and nor is a
 * port outside the range anything this tool ever derived.
 */
function isBoot(value: unknown): value is Boot {
  return (
    typeof value === "object" &&
    value !== null &&
    "worktree" in value &&
    typeof value.worktree === "string" &&
    "branch" in value &&
    typeof value.branch === "string" &&
    "startedAt" in value &&
    typeof value.startedAt === "string" &&
    "port" in value &&
    isPort(value.port) &&
    "database" in value &&
    typeof value.database === "boolean" &&
    "child" in value &&
    (value.child === null || isHolder(value.child)) &&
    (!("starting" in value) || isHolder(value.starting))
  );
}

/** A port this tool could have derived. Anything else did not come from here. */
function isPort(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= PORT_FLOOR &&
    value < PORT_CEILING
  );
}

/** FNV-1a: short, stable across runs, and not a security claim — it names things. */
function hash(text: string): number {
  let value = 2_166_136_261;
  for (const char of text) {
    value = Math.imul(value ^ char.charCodeAt(0), 16_777_619) >>> 0;
  }
  return value;
}
