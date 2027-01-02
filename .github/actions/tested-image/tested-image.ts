/**
 * Puts the image a landing tested under the name a deploy asks for.
 *
 * `keep` leaves the image in `<image>-tested`, a package nothing deploys from,
 * and a notice on its own job that says which tree and which image that was.
 * After the merge `name` gives that very image the merge's commit and pushes it
 * as `sha-<commit>`, or says why it cannot, and the caller then builds the
 * commit. Where that job said with an error that a walk through the image was red,
 * `name` refuses the commit instead, since a second build would be a second
 * chance nobody hears of. `clear` empties `<image>-tested` of what is a day old.
 *
 * Only the notice says what was tested, never the registry: every job that may
 * push can write there, and a notice comes from its own job alone.
 *
 * `nameHere` is `name` for a server that deploys and does not wait for GitHub to
 * start a machine. GitHub's own run stays, and finds the tag or does the work.
 *
 * It imports no package and nothing of Bun's: it holds a token that can push the
 * image, and GitHub's own Node runs it.
 */
import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const NOTICE = "Tested image";
/** The title of the error a caller's own job writes when the walks through its image did not pass. */
const RED = "Red walk";
const KEPT_MS = 24 * 60 * 60 * 1000;
/** How long one call may take. */
export const TIMEOUT_MS = 60_000;
/** For how long after the merge `nameHere` may begin to write a tag, and for how long that write may take. Where
    GitHub's run builds the commit after all, it looks for the tag once and then pushes over it. Of the four such
    builds of 30 December 2026 to 2 January 2027 the first looked 171 s after the merge, and with the fastest build
    known it is about 150. */
const HERE_MS = 60_000;
const WRITE_MS = 20_000;

/** The name of the run of a separate workflow that built the image of `head`, which that workflow gives it as its `run-name`. */
const runName = (head: string) => `Image of ${head}`;

/** What GitHub knows of a commit on the default branch and of the runs before its merge. */
export interface Merged {
  readonly tree: string;
  /** What an image of this commit has to have been compared with, empty where nothing is. */
  readonly against: string;
  /** How the check of what was merged ended, null where there was none. */
  readonly check: string | null;
  /** How the run that built the image ended, null where there was none. */
  readonly build: string | null;
  /** Which of the two has a run that has not ended, the check before the build. */
  readonly going: "check" | "build" | null;
  /** What the job that kept the image said of it. */
  readonly notices: readonly string[];
  /** What that job said of a red walk, and the tree it built, null where it said nothing. */
  readonly red: { readonly tree: string; readonly words: string } | null;
}

/** Why no image was tested as a commit. `going` can still change, and `red` is a check that ended and was not green. */
export interface Untested {
  readonly no: string;
  readonly as: "going" | "red" | "none";
}

const none = (no: string): Untested => ({ no, as: "none" });

/** The digest of the image that was tested as this very commit, or why there is
    none: `refused` where a walk through this commit was red, `no` for the rest. */
export function testedImage({
  tree,
  against,
  check,
  build,
  going,
  notices,
  red,
}: Merged): { digest: string } | Untested | { refused: string } {
  if (red?.tree === tree) return { refused: red.words };
  if (check === null) return none("the check of what was merged ended as none at all");
  if (check !== "success")
    return {
      no: `the check of what was merged ended as ${check}`,
      as: going === "check" ? "going" : "red",
    };
  if (build !== "success")
    return {
      no: `the build of its image ended as ${build ?? "none at all"}`,
      as: going === "build" ? "going" : "none",
    };
  const [said = "", ...more] = notices;
  const [, tested, digest, compared = ""] =
    /^([0-9a-f]{40}) (sha256:[0-9a-f]{64})(?: ([0-9a-f]{40}))?$/.exec(said) ?? [];
  if (tested === undefined || digest === undefined || more.length > 0)
    return none(`the check names ${notices.length === 0 ? "no" : "no single"} tested image`);
  if (tested !== tree) return none(`the check tested the tree ${tested}, and this is ${tree}`);
  if (compared !== against)
    return none(
      `the image was compared with ${compared || "nothing"}, and now that is ${against || "nothing"}`,
    );
  return { digest };
}

/* What this reads of GitHub's answers and of the registry's. One of another
   shape fails where it is read, and the caller then builds the commit. */
interface Commit {
  commit: { tree: { sha: string }; committer: { date: string } };
  parents: { sha: string }[];
}
interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  display_title: string;
}
interface Runs {
  workflow_runs: Run[];
}
interface Jobs {
  /* `run_attempt` counts from 1, one higher each time somebody starts the job again. */
  jobs: { id: number; name: string; run_attempt: number }[];
}
type Said = { title: string | null; message: string }[];
/* Newest first. */
type Versions = { id: number; created_at: string }[];
interface Manifest {
  mediaType: string;
  config: { digest: string };
  layers: { digest: string }[];
}

const digestOf = (body: string) => `sha256:${createHash("sha256").update(body).digest("hex")}`;

/** What the registry answered for `digest`, once it is that. */
async function checked(answer: Response, digest: string): Promise<string> {
  const body = await answer.text();
  if (digestOf(body) !== digest) throw new Error(`the registry holds another ${digest}`);
  return body;
}

/** An answer's JSON as the shape its reader names. */
async function json<T>(answer: Response): Promise<T> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a schema needs a package, and none may run beside this job's token
  return (await answer.json()) as T;
}

/** An answer with one of the statuses `wanted`, or a throw. */
async function ask(
  url: string,
  wanted: readonly number[],
  init: RequestInit = {},
  withinMs = TIMEOUT_MS,
) {
  const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(withinMs) });
  if (!wanted.includes(answer.status)) {
    const { host, pathname } = new URL(url);
    throw new Error(`${init.method ?? "GET"} ${host}${pathname} answered ${answer.status}`);
  }
  return answer;
}

export interface Job {
  /** GitHub's API and the registry, as origins. */
  readonly api: string;
  readonly registry: string;
  /** The repository on GitHub, and the image's name inside the registry. */
  readonly repository: string;
  readonly image: string;
  /** What signs in to GitHub, and who signs in to the registry with what. */
  readonly token: string;
  readonly actor: string;
  readonly key: string;
}

/** The registry does not take the key it was given. */
export class KeyRefused extends Error {}

const github = async ({ api, token }: Job, path: string, wanted = [200], method = "GET") =>
  await ask(`${api}${path}`, wanted, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
  });

const read = async (job: Job, path: string) =>
  await github(job, `/repos/${job.repository}/${path}`);

async function commitOf(job: Job, commit: string) {
  const { commit: made, parents } = await json<Commit>(await read(job, `commits/${commit}`));
  const [parent, head] = parents.map(({ sha }) => sha);
  return { tree: made.tree.sha, parent, head, madeAt: Date.parse(made.committer.date) };
}

/** Which workflows say what was tested, and how long to wait for them. */
export interface Asked {
  readonly check: string;
  readonly builder: string;
  readonly job: string;
  readonly against: string;
  /** For how long an image that is still being built is waited for, and how often it is asked after. */
  readonly waitMs: number;
  readonly everyMs: number;
  /** The moment from which on no tag is written, and for how long a write begun before it may take. */
  readonly until: number;
  readonly writeMs: number;
}

const isGoing = (runs: readonly Run[]) => runs.some(({ status }) => status !== "completed");

/** How the one run of `runs` ended or stands, null where there is none. */
function endOf(runs: readonly Run[]): string | null {
  const [run, ...others] = runs;
  if (run === undefined) return null;
  return others.length > 0 ? `one of ${runs.length} that ran` : (run.conclusion ?? run.status);
}

/** The runs of the check on `head`. A draft's run skips every job and says
    nothing. Two that did not skip can be of two pull requests, and nothing here
    says which of them was merged. */
async function checksOf(job: Job, { check }: Asked, head: string) {
  const query = `event=pull_request&per_page=50&head_sha=${head}`;
  const { workflow_runs: runs } = await json<Runs>(
    await read(job, `actions/workflows/${check}/runs?${query}`),
  );
  return runs.filter(({ conclusion }) => conclusion !== "skipped");
}

/** The runs of the workflow of its own that built the image of `head`, once they
    have ended or as they stand after `waitMs`. GitHub hangs such a run on the
    default branch's commit of that moment, so only the name it gave itself says
    what it built. */
async function buildsOf(job: Job, { builder, everyMs }: Asked, head: string, waitMs: number) {
  const until = Date.now() + waitMs;
  for (;;) {
    const { workflow_runs: runs } = await json<Runs>(
      await read(job, `actions/workflows/${builder}/runs?event=workflow_run&per_page=100`),
    );
    const its = runs.filter(({ display_title: title }) => title === runName(head));
    if (its.every(({ status }) => status === "completed") || Date.now() >= until) return its;
    await new Promise((resolve) => {
      setTimeout(resolve, everyMs);
    });
  }
}

const titled = (said: Said, wanted: string) =>
  said.flatMap(({ title, message }) => (title === wanted ? [message] : []));

/** What the job that keeps the image said in `run`: which image it kept, as its
    last attempt says, and the red walks of every attempt, since a green one after
    a red one is the second chance nobody hears of. */
async function saidIn(job: Job, { job: keeps }: Asked, { id: run }: Run) {
  const { jobs } = await json<Jobs>(
    await read(job, `actions/runs/${run}/jobs?filter=all&per_page=100`),
  );
  const attempts = jobs
    .filter(({ name }) => name === keeps)
    .toSorted((one, other) => one.run_attempt - other.run_attempt);
  const said = await Promise.all(
    attempts.map(async ({ id }) =>
      json<Said>(await read(job, `check-runs/${id}/annotations?per_page=100`)),
    ),
  );
  return { notices: titled(said.at(-1) ?? [], NOTICE), red: titled(said.flat(), RED) };
}

async function merged(job: Job, asked: Asked, commit: string): Promise<Merged> {
  const { tree, head } = await commitOf(job, commit);
  const { against } = asked;
  if (head === undefined)
    return { tree, against, check: null, build: null, going: null, notices: [], red: null };
  const checks = await checksOf(job, asked, head);
  const check = endOf(checks);
  const builds =
    asked.builder === ""
      ? checks
      : await buildsOf(job, asked, head, check === "success" ? asked.waitMs : 0);
  const said = await Promise.all(builds.map(async (run) => await saidIn(job, asked, run)));
  const words = said.flatMap(({ red }) => red).join("\n");
  const buildGoing = isGoing(builds) ? "build" : null;
  return {
    tree,
    against,
    check,
    build: endOf(builds),
    going: isGoing(checks) ? "check" : buildGoing,
    notices: said.flatMap(({ notices }) => notices),
    red: words === "" ? null : { tree: (await commitOf(job, head)).tree, words },
  };
}

/* The registry answers 404 for a tag that holds a kind the question does not
   name, so a tag is asked for by all four. The first two are one image's own,
   as skopeo packs it and as Docker's containerd store does. */
const MANIFESTS = [
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.index.v1+json",
];
const ACCEPT = { accept: MANIFESTS.join(", ") };
const parsed = async (manifest: string) => await json<Manifest>(new Response(manifest));

/** The two packages of an image in the registry: the one a deploy asks, and
    the one a landing leaves what it tested in. */
async function openRegistry({ registry, image, actor, key }: Job) {
  const asked = [image, `${image}-tested`].map((name) => `scope=repository:${name}:pull,push`);
  const signedIn = await ask(
    `${registry}/token?service=ghcr.io&${asked.join("&")}`,
    [200, 401, 403],
    { headers: { authorization: `Basic ${btoa(`${actor}:${key}`)}` } },
  );
  if (signedIn.status !== 200) throw new KeyRefused(`the registry answered ${signedIn.status}`);
  const { token: opened } = await json<{ token: string }>(signedIn);
  const inside = (name: string) => {
    /* A key that may not write can sign in all the same, and is refused here. */
    const call = async (
      path: string,
      wanted: readonly number[],
      init: RequestInit = {},
      withinMs = TIMEOUT_MS,
    ) => {
      const headers = new Headers(init.headers);
      headers.set("authorization", `Bearer ${opened}`);
      const url = new URL(path, `${registry}/v2/${name}/`).href;
      const answer = await ask(url, [...wanted, 401, 403], { ...init, headers }, withinMs);
      if (!wanted.includes(answer.status))
        throw new KeyRefused(`the registry answered ${answer.status} for ${name}`);
      return answer;
    };
    return {
      name,
      async at(tag: string) {
        const answer = await call(`manifests/${tag}`, [200, 404], { headers: ACCEPT });
        return answer.status === 200 ? digestOf(await answer.text()) : null;
      },
      async manifest(digest: string) {
        return await checked(await call(`manifests/${digest}`, [200], { headers: ACCEPT }), digest);
      },
      async settings(digest: string) {
        return await checked(await call(`blobs/${digest}`, [200]), digest);
      },
      async holds(digest: string) {
        return (await call(`blobs/${digest}`, [200, 404], { method: "HEAD" })).status === 200;
      },
      /** Takes a layer over from another package, inside the registry. Any
          answer but 201 means that it wants the bytes sent. */
      async take(digest: string, from: string) {
        const query = new URLSearchParams({ mount: digest, from });
        await call(`blobs/uploads/?${query.toString()}`, [201], { method: "POST" });
      },
      /** The registry refuses a body that is not `digest`. */
      async add(digest: string, body: string | Blob) {
        const begun = await call("blobs/uploads/", [202], { method: "POST" });
        const where = new URL(begun.headers.get("location") ?? "", registry);
        where.searchParams.set("digest", digest);
        const type = { "content-type": "application/octet-stream" };
        await call(where.href, [201], { method: "PUT", headers: type, body });
      },
      async tag(tag: string, manifest: string, withinMs: number) {
        const headers = { "content-type": (await parsed(manifest)).mediaType };
        await call(`manifests/${tag}`, [201], { method: "PUT", headers, body: manifest }, withinMs);
      },
    };
  };
  return { deployed: inside(image), tested: inside(`${image}-tested`) };
}
type Registry = Awaited<ReturnType<typeof openRegistry>>;

/** Sends the image packed in `folder`, as skopeo's `dir:` writes one, under the
    name of `tree`, and answers its digest. Every layer at once: skopeo sends a
    folder's one after another, 85 s for an image of 35. */
export async function sendTested(job: Job, folder: string, tree: string): Promise<string> {
  const { tested } = await openRegistry(job);
  const manifest = await readFile(join(folder, "manifest.json"), "utf8");
  const { config, layers } = await parsed(manifest);
  const parts = new Set([config, ...layers].map(({ digest }) => digest));
  await Promise.all(
    Array.from(parts, async (digest) => {
      if (!(await tested.holds(digest)))
        await tested.add(digest, await openAsBlob(join(folder, digest.replace("sha256:", ""))));
    }),
  );
  await tested.tag(tree, manifest, TIMEOUT_MS);
  return digestOf(manifest);
}

/** The notice that says that the image `digest` was tested as `tree`, once compared with `against`. */
export const keptNotice = (tree: string, digest: string, against: string) =>
  `::notice title=${NOTICE}::${[tree, digest, against].filter((part) => part !== "").join(" ")}`;

/** The tested image as the image of `commit`, its layers and settings in place, and no tag on it yet. */
async function renamed(job: Job, { deployed, tested }: Registry, digest: string, commit: string) {
  const manifest = await tested.manifest(digest);
  const { config, layers } = await parsed(manifest);
  const settings = await tested.settings(config.digest);
  const built = /"GIT_SHA=([0-9a-f]{40})"/.exec(settings)?.[1];
  if (built === undefined) throw new Error("the tested image names no commit");
  const [of, asked] = await Promise.all(
    [built, commit].map(async (one) => await commitOf(job, one)),
  );
  if (of?.tree !== asked?.tree) throw new Error(`the tested image was built from ${built}`);
  const own = settings.replaceAll(built, commit);
  /* Two steps of a Dockerfile that change nothing leave the same layer twice. */
  const parts = new Set(layers.map((layer) => layer.digest));
  await Promise.all([
    ...Array.from(parts, async (layer) => {
      await deployed.take(layer, tested.name);
    }),
    deployed.add(digestOf(own), own),
  ]);
  /* The settings' length stays, since one commit is as long as another. */
  return manifest.replace(config.digest, digestOf(own));
}

/** What `name` did: the image stands under its tag, as the manifest `digest`, with
    what went wrong beside that, or it does not and the caller builds it, or a walk
    through it was red and nobody builds it again. */
export type Naming =
  | { named: true; digest: string; warning?: string }
  | { named: false; why: string; as: Untested["as"] }
  | { named: false; refused: string };

const tooLate: Naming = {
  named: false,
  why: `the merge is over ${HERE_MS / 1000} s ago, and by now GitHub may be building it`,
  as: "none",
};
const tagOf = (commit: string) => `sha-${commit.slice(0, 7)}`;

/** Puts the image tested as `commit` under its tag. */
export async function nameTested(job: Job, asked: Asked, commit: string): Promise<Naming> {
  const tag = tagOf(commit);
  /* An image that may already have run keeps its tag, whoever starts this again. A
     registry that does not answer hides no red walk: it is asked again below. */
  const stood = await openRegistry(job)
    .then(async ({ deployed }) => await deployed.at(tag))
    .catch(() => null);
  if (stood !== null) return { named: true, digest: stood };
  const tested = testedImage(await merged(job, asked, commit));
  if ("refused" in tested) return { named: false, refused: tested.refused };
  if ("no" in tested) return { named: false, why: tested.no, as: tested.as };
  /* Opened anew, since its token may be older than the wait for the build allows. */
  const registry = await openRegistry(job);
  const stands = await registry.deployed.at(tag);
  if (stands !== null) return { named: true, digest: stands };
  const manifest = await renamed(job, registry, tested.digest, commit);
  if (Date.now() >= asked.until) return tooLate;
  await registry.deployed.tag(tag, manifest, asked.writeMs);
  const digest = digestOf(manifest);
  /* No deploy reads latest, so the image is named without it. */
  try {
    await registry.deployed.tag("latest", manifest, asked.writeMs);
  } catch (error) {
    return { named: true, digest, warning: `latest stays behind: ${String(error)}` };
  }
  return { named: true, digest };
}

/** The git object that `path` was in `commit`. */
async function objectAt(job: Job, commit: string, path: string): Promise<string> {
  const cut = path.lastIndexOf("/");
  const inside = await json<{ name: string; sha: string }[]>(
    await read(job, `contents/${path.slice(0, Math.max(cut, 0))}?ref=${commit}`),
  );
  const found = inside.find(({ name }) => name === path.slice(cut + 1));
  if (found === undefined) throw new Error(`${commit} holds no ${path}`);
  return found.sha;
}

/** What `nameHere` asks. `compared` is the path an image has to have been compared
    with as it was in the last image before it, empty where nothing is. */
export type AskedHere = Pick<Asked, "check" | "builder" | "job"> & { readonly compared: string };

/** `nameTested` beside GitHub's own run of it, asked once and waiting for nothing. */
export async function nameHere(
  job: Job,
  { compared, ...asked }: AskedHere,
  commit: string,
): Promise<Naming> {
  const { deployed } = await openRegistry(job);
  const stands = await deployed.at(tagOf(commit));
  if (stands !== null) return { named: true, digest: stands };
  const { parent, madeAt } = await commitOf(job, commit);
  const until = madeAt + HERE_MS;
  if (Date.now() >= until) return tooLate;
  /* On GitHub a push to that branch is what starts `name`. */
  const { status } = await json<{ status: string }>(
    await read(job, `compare/HEAD...${commit}?per_page=1`),
  );
  if (parent === undefined || (status !== "identical" && status !== "behind"))
    return { named: false, why: `${commit} is no merge on the default branch`, as: "none" };
  /* GitHub names the merges one after another and looks the last image up. Here the one before has
     to have its tag, and is then that last image. */
  if (compared !== "" && (await deployed.at(tagOf(parent))) === null)
    return { named: false, why: `the merge before it, ${parent}, has no image yet`, as: "going" };
  const against = compared === "" ? "" : await objectAt(job, parent, compared);
  const limits = { waitMs: 0, everyMs: 0, until, writeMs: WRITE_MS };
  return await nameTested(job, { ...asked, ...limits, against }, commit);
}

/** Deletes the tested images of over a day ago, landed or not, and says how
    many. The newest stays, since GitHub deletes no package's last image. */
export async function clearTested(job: Job, now: number): Promise<number> {
  const [owner = "", name = ""] = job.image.split("/");
  const versions = `/orgs/${owner}/packages/container/${name}-tested/versions`;
  const answer = await github(job, `${versions}?per_page=100`, [200, 404]);
  if (answer.status === 404) return 0;
  const [, ...older] = await json<Versions>(answer);
  const old = older.filter(({ created_at: made }) => now - Date.parse(made) > KEPT_MS);
  await Promise.all(
    old.map(async ({ id }) => await github(job, `${versions}/${id}`, [204], "DELETE")),
  );
  return old.length;
}
