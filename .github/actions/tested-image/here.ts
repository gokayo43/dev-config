// oxlint-disable no-console -- stdout is the protocol: the deploy that runs it prints its one sentence
/**
 * `name` of this action on a server that deploys, run by Bun right after the merge:
 *
 *   here.ts <registry>/<owner>/<image> <owner>/<repository> <full commit> --check <file>
 *     [--builder <file>] [--job <name>] [--compared <path>]
 *
 * The registry's key comes on standard input and GitHub's login as GH_TOKEN. It looks once,
 * says one sentence and ends with one of `ENDS`. Each value, when to ask again and what
 * GitHub's own run does meanwhile: docs/actions/tested-image.md.
 */
import { parseArgs } from "node:util";

import { required } from "../_lib/gate.ts";
import { KeyRefused, nameHere } from "./tested-image.ts";

/** Beside these, 0 is a tag that stands, 1 is what broke, and 2 is what it was given and cannot work with. */
const ENDS = { none: 3, going: 4, red: 5, key: 6 } as const;

function end(status: number, sentence: string): never {
  console.log(sentence);
  process.exit(status);
}

function given() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      check: { type: "string" },
      builder: { type: "string", default: "" },
      job: { type: "string", default: "image" },
      compared: { type: "string", default: "" },
    },
  });
  const [image = "", repository = "", commit = "", ...more] = positionals;
  const [host = "", ...name] = image.split("/");
  if (name.length !== 2) throw new Error("the image is <registry>/<owner>/<name>, without a tag");
  if (!/^[^/]+\/[^/]+$/.test(repository)) throw new Error("the repository is <owner>/<name>");
  if (!/^[0-9a-f]{40}$/.test(commit) || more.length > 0)
    throw new Error("the commit is its whole hash, and nothing follows it");
  const { check, ...rest } = values;
  if (check === undefined) throw new Error("--check names the workflow that tests a landing");
  const login = required("GH_TOKEN", "it reads what GitHub says of the landing");
  return { host, image: name.join("/"), repository, commit, login, asked: { check, ...rest } };
}

async function run({ host, image, repository, commit, login, asked }: ReturnType<typeof given>) {
  const key = (await new Response(Bun.stdin.stream()).text()).trim();
  if (key === "") end(ENDS.key, "no key for the registry came on standard input");
  const job = {
    api: "https://api.github.com",
    registry: `https://${host}`,
    repository,
    image,
    token: login,
    /* The registry knows who signs in by the key. */
    actor: "key",
    key,
  };
  const naming = await nameHere(job, asked, commit);
  if (naming.named) {
    const stands = `the image stands under its tag, ${naming.digest}`;
    end(0, [stands, naming.warning ?? []].flat().join(", and "));
  }
  if ("refused" in naming) end(ENDS.red, naming.refused);
  end(ENDS[naming.as], naming.why);
}

let read: ReturnType<typeof given>;
try {
  read = given();
} catch (error) {
  end(2, String(error));
}
await run(read).catch((error: unknown) => {
  end(error instanceof KeyRefused ? ENDS.key : 1, String(error));
});
