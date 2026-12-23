/**
 * What a run makes, and how the next one finds what it left. A fixture lies in
 * one folder of the checkout, which one run at a time holds and which is
 * emptied before its first case. What a case can only make elsewhere, a folder
 * outside the checkout, a database or a container, is written down in that
 * folder before it is made, so a run killed at any point leaves the next one
 * the list of what to remove. `tests/fixture-folder.ts` takes the folder for
 * a run, and `tests/fixture-folder.test.ts` grades both from outside.
 */
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { SQL } from "bun";

import { record } from "../.github/actions/_lib/gate.ts";
import { docker } from "../docker.ts";
import { hasCode } from "../errors.ts";
import { lock } from "../file-lock.ts";

const CHECKOUT = dirname(import.meta.dir);

/**
 * The variable that gives a run a folder of its own. Only a run that a case
 * starts in this checkout sets it: that one runs beside the run that started it.
 */
export const FOLDER_VARIABLE = "DEV_CONFIG_SUITE_FIXTURES";

/** Inside the checkout, so that whatever is left there goes when the checkout does. */
export const FIXTURES = process.env[FOLDER_VARIABLE] ?? join(CHECKOUT, ".test-scratch");

/**
 * The file that marks the folder as this suite's, which nothing but a run here
 * writes, and what the names of the suite's other files there begin with. No
 * fixture's name does.
 */
export const MARKER = ".dev-config-suite";
const LOCK = `${MARKER}.lock`;
const RECORDS = join(FIXTURES, `${MARKER}.outside`);

/** How a record's name ends until it is written whole: what it names was never made. */
const UNFINISHED = ".unfinished";

/**
 * Deletes a fixture, also where the tool a case ran has left a folder in it that
 * its owner may not write in, as a build does in its cache.
 */
export async function remove(root: string): Promise<void> {
  const gone = async () => await rm(root, { recursive: true, force: true });
  await gone().catch(async (error: unknown) => {
    if (!hasCode(error, "EACCES")) throw error;
    await Bun.spawn(["chmod", "-R", "u+rwX", root]).exited;
    await gone();
  });
}

/** One statement on the server at `url`, over a connection of its own. */
async function said(url: string, statement: string): Promise<void> {
  await using server = new SQL(url, { max: 1, allowPublicKeyRetrieval: true });
  await server.unsafe(statement);
}

/** How each kind of thing made outside the folder is removed, there or not: by where it is and by its name there. */
const REMOVALS = {
  folder: async (parent: string, name: string) => await remove(join(parent, name)),
  "Postgres database": async (server: string, name: string) =>
    await said(server, `drop database if exists "${name}" with (force)`),
  "MySQL database": async (server: string, name: string) =>
    await said(server, `drop database if exists \`${name}\``),
  /** Every container that carries the label `name`; `program` is the command that reaches Docker. */
  containers: async (program: string, name: string) => {
    const through = program.split(" ");
    const ids = await docker(["ps", "--all", "--quiet", "--filter", `label=${name}`], through);
    if (ids !== "") await docker(["rm", "--force", "--volumes", ...ids.split("\n")], through);
  },
};

type Kind = keyof typeof REMOVALS;

function isKind(value: unknown): value is Kind {
  return typeof value === "string" && Object.hasOwn(REMOVALS, value);
}

/** One thing made outside the folder. */
interface Made {
  readonly kind: Kind;
  readonly at: string;
  readonly name: string;
}

async function read(path: string): Promise<Made> {
  const { kind, at, name } = record(JSON.parse(await readFile(path, "utf8")));
  if (!isKind(kind)) {
    throw new Error(`${path} names a kind this suite cannot remove: ${String(kind)}`);
  }
  return { kind, at: String(at), name: String(name) };
}

/** What this process holds the folder with, and nothing while it does not. */
let held: AsyncDisposable | undefined;

/** How many names each test file has been given. */
const given = new Map<string, number>();

/**
 * The name of the next thing a case makes: after the test file that runs, and
 * counted within it, so a file's names are the same whichever files run beside
 * it.
 */
export function nextName(): string {
  if (held === undefined) {
    throw new Error(
      `this run does not hold ${FIXTURES}, where its fixtures would lie: start \`bun test\` in ${CHECKOUT}, whose bunfig.toml loads tests/fixture-folder.ts`,
    );
  }
  const file = basename(Bun.main, ".test.ts");
  const nth = given.get(file) ?? 0;
  given.set(file, nth + 1);
  return `${file}-${nth}`;
}

/**
 * Writes down one thing a case is about to make outside the folder. Disposal
 * removes the thing, whether or not it was made, and then the record.
 */
export async function recorded(kind: Kind, at: string, name: string): Promise<AsyncDisposable> {
  const path = join(RECORDS, nextName());
  // Owner only: `at` can hold a server's password.
  await writeFile(`${path}${UNFINISHED}`, JSON.stringify({ kind, at, name }), { mode: 0o600 });
  await rename(`${path}${UNFINISHED}`, path);
  return {
    [Symbol.asyncDispose]: async () => {
      await REMOVALS[kind](at, name);
      await rm(path);
    },
  };
}

/** The fixtures that lie in the folder. */
async function fixtures(): Promise<string[]> {
  return (await readdir(FIXTURES)).filter((name) => !name.startsWith(MARKER));
}

/** Removes what the record at `path` names, and then the record. */
async function cleared(path: string): Promise<void> {
  if (!path.endsWith(UNFINISHED)) {
    const { kind, at, name } = await read(path);
    try {
      await REMOVALS[kind](at, name);
    } catch (error) {
      // Nothing listens there any more. The databases of a throwaway server went with it.
      const stopped = ["ERR_POSTGRES_CONNECTION_REFUSED", "ERR_MYSQL_CONNECTION_REFUSED"];
      if (!stopped.some((code) => hasCode(error, code))) {
        throw new Error(
          `an earlier run left the ${kind} ${name}, and it could not be removed: remove it by hand, and then ${path}`,
          { cause: error },
        );
      }
      process.stderr.write(
        `an earlier run left the ${kind} ${name} on ${new URL(at).host}, where no server answers now, so it is taken to be gone\n`,
      );
    }
  }
  await rm(path);
}

/**
 * Takes the folder for this run, or refuses while another run holds it, and
 * removes everything an earlier run left. What lies here once the folder is
 * held belongs to no run that is still going.
 */
export async function takeFolder(): Promise<void> {
  await mkdir(FIXTURES, { recursive: true });
  await using making = new AsyncDisposableStack();
  making.use(await lock(join(FIXTURES, LOCK), 0));
  const strangers = await fixtures();
  if (strangers.length > 0 && !(await Bun.file(join(FIXTURES, MARKER)).exists())) {
    throw new Error(
      `${FIXTURES} holds files this suite did not make, ${strangers.toSorted().join(", ")}, and a run deletes everything in its folder: none was deleted. Empty the folder yourself, or name another in ${FOLDER_VARIABLE}.`,
    );
  }
  await writeFile(
    join(FIXTURES, MARKER),
    "The test suite of @gokayo43/dev-config deletes everything in this folder when it starts.\n",
  );
  await mkdir(RECORDS, { recursive: true });
  for (const name of await readdir(RECORDS)) await cleared(join(RECORDS, name));
  for (const name of strangers) await remove(join(FIXTURES, name));
  held = making.move();
}

/** Lets go of the folder, and throws where this run left anything behind, naming each. */
export async function giveBack(): Promise<void> {
  const outside = (await readdir(RECORDS)).map(async (name) => {
    const made = await read(join(RECORDS, name));
    return `${name} (the ${made.kind} ${made.name})`;
  });
  const left = [...(await fixtures()), ...(await Promise.all(outside))].toSorted();
  await held?.[Symbol.asyncDispose]();
  held = undefined;
  if (left.length === 0) return;
  throw new Error(
    `this run left ${left.join(", ")}, each named in ${FIXTURES} after the test file that made it: hold a fixture with \`await using\`, as in \`await using repo = await materialise(tree)\`, and it is deleted when the case ends, unless the case timed out`,
  );
}
