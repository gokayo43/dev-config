/* A deploy runs the image under its commit's tag and asks nobody whether that
   image was tested. So what is put under a tag without a build is the very
   image a green landing tested, or a shop or a warehouse runs a program nobody
   tried. */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { record } from "../.github/actions/_lib/gate.ts";
import {
  type Asked,
  clearTested,
  keptNotice,
  type Merged,
  nameTested,
  sendTested,
  testedImage,
} from "../.github/actions/tested-image/tested-image.ts";
import { owning, scratch } from "./tree.ts";

const sha = (letter: string) => letter.repeat(40);
const digestOf = (body: string) => `sha256:${createHash("sha256").update(body).digest("hex")}`;
const TREE = sha("a");
const TESTED = sha("b");
const MERGE = sha("c");
const HEAD = sha("1");
/** The merge before it. */
const BEFORE = sha("0");
const FILES = sha("f");
const DIGEST = `sha256:${"d".repeat(64)}`;

describe("what counts as tested", () => {
  const green: Merged = {
    tree: TREE,
    against: FILES,
    check: "success",
    build: "success",
    going: null,
    notices: [`${TREE} ${DIGEST} ${FILES}`],
    red: null,
  };
  const walked = "klus.walk.ts:99 (phone): geen knop";

  test("is the image the green check of this very tree names", () => {
    expect(testedImage(green)).toEqual({ digest: DIGEST });
    expect(testedImage({ ...green, against: "", notices: [`${TREE} ${DIGEST}`] })).toEqual({
      digest: DIGEST,
    });
  });

  test.each<[string, Partial<Merged>]>([
    ["a red check", { check: "failure" }],
    ["a check that was cancelled", { check: "cancelled" }],
    ["a check still going", { check: "in_progress" }],
    ["no check at all", { check: null }],
    ["a build that failed", { build: "failure" }],
    ["a build that was cancelled", { build: "cancelled" }],
    ["a build still going", { build: "in_progress" }],
    ["no build at all", { build: null }],
    ["a build that kept no image", { notices: [] }],
    [
      "a build that names two",
      { notices: [...green.notices, `${TREE} ${digestOf("other")} ${FILES}`] },
    ],
    ["a tree that the default branch moved on from", { tree: sha("e") }],
    ["an image compared with what is no longer the last one", { against: sha("e") }],
    [
      "an image compared with nothing where something was asked",
      { notices: [`${TREE} ${DIGEST}`] },
    ],
    ["an image compared with something where nothing was asked", { against: "" }],
    ["a notice cut short", { notices: [`${TREE} ${DIGEST.slice(0, -1)} ${FILES}`] }],
  ])("is nothing for %s", (_what, but) => {
    expect(testedImage({ ...green, ...but })).toHaveProperty("no");
  });

  /* A second build walks again, and green that time it goes live with nobody told of the first. */
  test.each<[string, Partial<Merged>]>([
    ["its build ended red by it", { build: "failure", notices: [] }],
    ["the check of the landing is not green either", { check: "failure", build: "failure" }],
    ["another run of the build was green", { build: "one of 2 that ran" }],
  ])("is refused after a red walk through this very tree: %s", (_what, but) => {
    const red = { tree: TREE, words: walked };
    expect(testedImage({ ...green, ...but, red })).toEqual({ refused: walked });
  });

  test("is built again after a red walk through another tree", () => {
    const red = { tree: sha("e"), words: walked };
    expect(testedImage({ ...green, build: "failure", notices: [], red })).toHaveProperty("no");
  });
});

/** The settings of an image as Docker writes them, the commit in each place it stands in. */
const settingsOf = (commit: string) =>
  JSON.stringify({
    architecture: "amd64",
    config: { Env: ["PORT=3000", `GIT_SHA=${commit}`], Healthcheck: { Test: ["CMD", "bun"] } },
    history: [{ created_by: "COPY . ." }, { created_by: `ENV GIT_SHA=${commit}` }],
    rootfs: { diff_ids: ["sha256:one", "sha256:two"] },
  });
/** One image's manifest, as skopeo packs it and as Docker's containerd store does. */
const PACKED = "application/vnd.docker.distribution.manifest.v2+json";
const STORED = "application/vnd.oci.image.manifest.v1+json";
const manifestOf = (commit: string, mediaType = PACKED) =>
  JSON.stringify({
    schemaVersion: 2,
    mediaType,
    config: { size: settingsOf(commit).length, digest: digestOf(settingsOf(commit)) },
    layers: ["base", "empty", "program", "empty"].map((one) => ({ digest: digestOf(one) })),
  });
const DEPLOYED = "garage/app";
const KEPT = "garage/app-tested";

const empty = () => ({ blobs: new Map<string, string>(), tags: new Map<string, string>() });

/** GitHub's registry as far as an image's packages use it. */
function registry() {
  const [deployed, kept] = [empty(), empty()];
  const packages = new Map([
    [DEPLOYED, deployed],
    [KEPT, kept],
  ]);
  const upload = (blobs: Map<string, string>, url: URL, method: string, body: string) => {
    const digest = url.searchParams.get("digest");
    if (method === "PUT" && digest !== null) {
      if (digest !== digestOf(body)) return new Response(null, { status: 400 });
      blobs.set(digest, body);
      return new Response(null, { status: 201 });
    }
    const layer = url.searchParams.get("mount") ?? "";
    const there = packages.get(url.searchParams.get("from") ?? "")?.blobs.get(layer);
    if (there !== undefined) blobs.set(layer, there);
    const location = `${url.pathname}one?state=x`;
    return new Response(null, { status: there === undefined ? 202 : 201, headers: { location } });
  };
  const answer = (url: URL, method: string, body: string, headers: Headers) => {
    const [, name = "", kind, asked = ""] =
      /^\/v2\/(.+?)\/(blobs\/uploads|blobs|manifests)\/(.*)$/.exec(url.pathname) ?? [];
    const { blobs, tags } = packages.get(name) ?? empty();
    if (kind === "blobs/uploads") return upload(blobs, url, method, body);
    const kindOf = (held: string) => /"mediaType":"([^"]+)"/.exec(held)?.[1];
    if (method === "PUT") {
      // The registry refuses a manifest that is sent as another kind than it says it is.
      if (headers.get("content-type") !== kindOf(body)) return new Response(null, { status: 400 });
      tags.set(asked, body);
      return new Response(null, { status: 201 });
    }
    const held =
      kind === "blobs"
        ? blobs.get(asked)
        : (tags.get(asked) ?? [...tags.values()].find((one) => digestOf(one) === asked));
    /* GitHub's registry hides a manifest of a kind the question does not name. */
    const type = kind === "manifests" ? kindOf(held ?? "") : undefined;
    const accepts = (headers.get("accept") ?? "").split(", ");
    const seen = held !== undefined && (type === undefined || accepts.includes(type));
    return new Response(seen ? held : null, { status: seen ? 200 : 404 });
  };
  return { deployed, kept, answer };
}

interface Seen {
  id: number;
  status: string;
  conclusion: string | null;
  display_title?: string;
}
const ended = (conclusion: string) => ({ status: "completed", conclusion });
const going = { status: "in_progress", conclusion: null };

const ACTION = new URL("../.github/actions/tested-image/", import.meta.url).pathname;
/** What GitHub hands the program for an input the caller leaves out. */
const DEFAULTS = Object.entries(
  record(record(Bun.YAML.parse(await readFile(join(ACTION, "action.yml"), "utf8")))["inputs"]),
).map(([name, input]): [string, unknown] => [name, record(input)["default"] ?? ""]);

const TOLD = {
  mergedAgoMs: 5000,
  /** What GitHub says of the merge beside the default branch. */
  onBranch: "identical",
  /** What the landing said its image was compared with. */
  against: FILES,
  /** How long it takes the registry to take a layer over, on the clock of the program a server runs. */
  takesMs: 0,
};
/** GitHub after a landing whose check ended as `check`, with the image that landing kept. The
    image comes from a job of the check itself, or from a `builder` that read as each of `built`
    in turn. */
async function landed({
  check = ended("success"),
  others = [],
  builtFrom = TREE,
  built,
  kind = PACKED,
  throughNode = false,
  red = {},
  attempts = 1,
  headTree = TREE,
  told,
}: {
  check?: Omit<Seen, "id">;
  others?: Seen[];
  builtFrom?: string;
  built?: Seen[][];
  kind?: string;
  throughNode?: boolean;
  /** The red walk one job said, by default the last attempt of `image` in the run 7 that built it. */
  red?: { words?: string; job?: string; run?: number; attempt?: number };
  /** How often somebody started the jobs of each run. */
  attempts?: number;
  headTree?: string;
  told?: Partial<typeof TOLD>;
} = {}) {
  const { mergedAgoMs, onBranch, against, takesMs } = { ...TOLD, ...told };
  await using making = new AsyncDisposableStack();
  const { deployed, kept, answer } = registry();
  const wrote: string[] = [];
  const refused = new Set<string>();
  const refusedOnce = new Set<string>();
  /** The paths the registry has no right for. */
  const denied = new Set<string>();
  /** The paths whose writes never get an answer. */
  const silent = new Set<string>();
  const said: { title: string | null; message: string }[] = [
    { title: null, message: "something else" },
  ];
  const repo = "/repos/garage/app-code";
  const by = { committer: { date: new Date(Date.now() - mergedAgoMs).toISOString() } };
  /** Which login each side was given. */
  const logins = new Set<string>();
  const readings = [...(built ?? [])];
  const answers = new Map<string, unknown>([
    ["/token", { token: "opened" }],
    [
      `${repo}/commits/${MERGE}`,
      { commit: { tree: { sha: TREE }, ...by }, parents: [{ sha: BEFORE }, { sha: HEAD }] },
    ],
    [`${repo}/commits/${HEAD}`, { commit: { tree: { sha: headTree }, ...by }, parents: [] }],
    [`${repo}/commits/${TESTED}`, { commit: { tree: { sha: builtFrom }, ...by }, parents: [] }],
    [`${repo}/compare/HEAD...${MERGE}?per_page=1`, { status: onBranch }],
    [
      `${repo}/contents/prisma?ref=${BEFORE}`,
      [
        { name: "schema.prisma", sha: sha("9") },
        { name: "migrations", sha: FILES },
      ],
    ],
    [
      `${repo}/actions/workflows/ci.yml/runs?event=pull_request&per_page=50&head_sha=${HEAD}`,
      { workflow_runs: [{ id: 9, ...ended("skipped") }, { id: 8, ...check }, ...others] },
    ],
    ...[5, 7, 8].flatMap((run): [string, unknown][] => {
      /* Newest first, as GitHub lists them, and without `filter=all` the newest alone. */
      const jobs = Array.from({ length: attempts }, (_, before) => attempts - before).flatMap(
        (attempt) =>
          ["answers", "image"].map((name, at) => ({
            id: run * 100 + attempt * 10 + at,
            name,
            run_attempt: attempt,
          })),
      );
      const saidBy = (name: string, attempt: number) => {
        const isRed =
          red.words !== undefined &&
          (red.run ?? 7) === run &&
          (red.job ?? "image") === name &&
          (red.attempt ?? attempts) === attempt;
        if (name === "image" && attempt === attempts && !isRed) return said;
        return [
          ...(name === "answers" ? [{ title: "Tested image", message: `${TREE} ${DIGEST}` }] : []),
          ...(isRed ? [{ title: "Red walk", message: red.words }] : []),
        ];
      };
      return [
        [`${repo}/actions/runs/${run}/jobs?per_page=100`, { jobs: jobs.slice(0, 2) }],
        [`${repo}/actions/runs/${run}/jobs?filter=all&per_page=100`, { jobs }],
        ...jobs.map(({ id, name, run_attempt: attempt }): [string, unknown] => [
          `${repo}/check-runs/${id}/annotations`,
          saidBy(name, attempt),
        ]),
      ];
    }),
    [
      "/orgs/garage/packages/container/app-tested/versions?per_page=100",
      [
        { id: 4, created_at: "2026-12-27T11:00:00Z" },
        { id: 2, created_at: "2026-12-26T12:01:00Z" },
        { id: 1, created_at: "2026-12-26T11:59:00Z" },
        { id: 3, created_at: "2026-12-20T12:00:00Z" },
      ],
    ],
  ]);
  const server = making.adopt(
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url);
        const body = await request.text();
        if (!["GET", "HEAD"].includes(request.method))
          wrote.push(`${request.method} ${url.pathname}${url.search}`);
        logins.add(
          `${/^\/(token$|v2\/)/.test(url.pathname) ? "registry" : "github"} ${request.headers.get("authorization") ?? ""}`,
        );
        if (request.method === "PUT" && silent.has(url.pathname))
          await Promise.withResolvers<never>().promise;
        if (denied.has(url.pathname)) return new Response(null, { status: 403 });
        if (refused.has(url.pathname) || refusedOnce.delete(url.pathname))
          return new Response(null, { status: 503 });
        if (url.pathname.startsWith("/v2/"))
          return answer(url, request.method, body, request.headers);
        if (request.method === "DELETE") return new Response(null, { status: 204 });
        if (
          url.pathname + url.search ===
          `${repo}/actions/workflows/image.yml/runs?event=workflow_run&per_page=100`
        )
          return Response.json({
            workflow_runs: readings.length > 1 ? readings.shift() : readings[0],
          });
        const found = answers.get(url.pathname + url.search) ?? answers.get(url.pathname);
        return found === undefined ? new Response("", { status: 404 }) : Response.json(found);
      },
    }),
    async (one) => {
      await one.stop(true);
    },
  );
  const { root: folder } = making.use(await scratch());
  const job = {
    api: server.url.origin,
    registry: server.url.origin,
    repository: "garage/app-code",
    image: DEPLOYED,
    actor: "somebody",
    token: "made-up",
    key: "made-up",
  };
  const asked: Asked = {
    check: "ci.yml",
    builder: built === undefined ? "" : "image.yml",
    job: "image",
    against: FILES,
    waitMs: 0,
    everyMs: 1,
    until: Number.POSITIVE_INFINITY,
    writeMs: 60_000,
  };

  if (kind === PACKED) {
    /* An earlier landing left the layer that seldom changes, so the folder's own is never read. */
    kept.blobs.set(digestOf("base"), "base");
    await Promise.all(
      [settingsOf(TESTED), "empty", "program"].map(async (part) => {
        await writeFile(join(folder, digestOf(part).replace("sha256:", "")), part);
      }),
    );
    await writeFile(join(folder, "manifest.json"), manifestOf(TESTED));
  } else {
    /* The job sent it with docker's own push. */
    for (const part of ["base", "empty", "program", settingsOf(TESTED)])
      kept.blobs.set(digestOf(part), part);
    kept.tags.set(TREE, manifestOf(TESTED, kind));
  }

  /** The action as GitHub starts it, on Node: what it printed, and what it answered the job. */
  const act = async (inputs: Record<string, string>) => {
    const output = join(folder, "output");
    await writeFile(output, "");
    const given = { image: `127.0.0.1/${DEPLOYED}`, token: "made-up", ...inputs };
    const program = Bun.spawn(
      ["node", "--import", join(folder, "registry.mjs"), join(ACTION, "tested-image.main.ts")],
      {
        env: {
          PATH: process.env["PATH"],
          GITHUB_API_URL: job.api,
          GITHUB_REPOSITORY: job.repository,
          GITHUB_ACTOR: job.actor,
          GITHUB_SHA: MERGE,
          GITHUB_OUTPUT: output,
          ...Object.fromEntries(
            [...DEFAULTS, ...Object.entries(given)].map(([name, value]) => [
              `INPUT_${name.toUpperCase()}`,
              String(value),
            ]),
          ),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, status] = await Promise.all([program.stdout.text(), program.exited]);
    return { out, status, output: await readFile(output, "utf8") };
  };
  /** The program a server runs, on Bun: how it ended, and every word it said. */
  const here = async ({
    key = "the-key",
    args = [],
    commit = MERGE,
    login = { GH_TOKEN: "the-login" },
  }: {
    key?: string;
    args?: string[];
    commit?: string;
    login?: Record<string, string>;
  } = {}) => {
    const program = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        "--preload",
        join(folder, "registry.mjs"),
        join(ACTION, "here.ts"),
        `127.0.0.1/${DEPLOYED}`,
        job.repository,
        commit,
        "--check",
        "ci.yml",
        ...args,
      ],
      {
        env: { PATH: process.env["PATH"], ...login },
        stdin: new TextEncoder().encode(key),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, status] = await Promise.all([
      program.stdout.text(),
      program.stderr.text(),
      program.exited,
    ]);
    return { status, out, err };
  };
  /* The addresses are always https, and the stand-in here speaks http. */
  await writeFile(
    join(folder, "registry.mjs"),
    `const real = globalThis.fetch;
     const now = Date.now;
     globalThis.fetch = async (url, init) => {
       const answer = await real(String(url).replace(/^https:\\/\\/(127\\.0\\.0\\.1|api\\.github\\.com)(?=\\/)/, ${JSON.stringify(job.registry)}), init);
       if (String(url).includes("?mount=")) Date.now = () => now() + ${takesMs};
       return answer;
     };`,
  );

  const sent = digestOf(manifestOf(TESTED, kind));
  const what: Record<string, string> = kind === PACKED ? { folder } : { digest: sent };
  /* Starting Node for every case would take the suite most of its time. */
  const notice = throughNode
    ? (await act({ step: "keep", tree: TREE, against, ...what })).out
    : keptNotice(TREE, kind === PACKED ? await sendTested(job, folder, TREE) : sent, against);
  logins.clear();
  const [, title = null, message = ""] = /^::notice title=([^:]+)::(.+)$/m.exec(notice) ?? [];
  said.push({ title, message });
  const keeping = wrote.splice(0);

  return owning(making, {
    job,
    asked,
    deployed,
    kept,
    wrote,
    keeping,
    refused,
    refusedOnce,
    act,
    here,
    logins,
    denied,
    silent,
  });
}

describe("the image a landing tested", () => {
  test.each([
    ["sent by this program", PACKED],
    ["sent by docker", STORED],
  ])(
    "%s goes under the tag of the merge with nothing but its commit changed, and then under latest",
    async (_how, kind) => {
      await using world = await landed({ kind, throughNode: true });

      const { status, output } = await world.act({ step: "name", check: "ci.yml", against: FILES });

      expect({ status, output }).toEqual({ status: 0, output: "named=true\n" });
      expect([...world.deployed.tags]).toEqual([
        ["sha-ccccccc", manifestOf(MERGE, kind)],
        ["latest", manifestOf(MERGE, kind)],
      ]);
      const parts = ["base", "empty", "program", settingsOf(MERGE)].map(
        (part): [string, string] => [digestOf(part), part],
      );
      expect(world.deployed.blobs).toEqual(new Map(parts));
    },
  );

  /* What a registry answers to the same question twice at one moment is said
     nowhere, and any answer but one has the image built again, untested. */
  test("has each layer asked for once, also one it holds twice", async () => {
    await using world = await landed();

    await nameTested(world.job, world.asked, MERGE);

    const layer = (body: string) =>
      `POST /v2/${DEPLOYED}/blobs/uploads/?mount=${encodeURIComponent(digestOf(body))}&from=${encodeURIComponent(KEPT)}`;
    expect(world.wrote.filter((one) => one.includes("mount=")).toSorted()).toEqual(
      ["base", "empty", "program"].map(layer).toSorted(),
    );
  });

  test("can be asked for by no deploy until the landing has merged", async () => {
    await using world = await landed();

    expect([...world.kept.tags]).toEqual([[TREE, manifestOf(TESTED)]]);
    expect(world.keeping.filter((one) => !one.includes(`/v2/${KEPT}/`))).toEqual([]);
  });

  const mine = { id: 7, display_title: `Image of ${HEAD}` };
  const theirs = { id: 6, display_title: `Image of ${sha("2")}`, ...ended("success") };

  test("comes from the run of a workflow of its own that names the merged commit, once that has ended", async () => {
    await using world = await landed({
      built: [
        [theirs, { ...mine, status: "queued", conclusion: null }],
        [theirs, { ...mine, ...going }],
        [theirs, { ...mine, ...ended("success") }],
      ],
    });

    expect(await nameTested(world.job, { ...world.asked, waitMs: 60_000 }, MERGE)).toEqual({
      named: true,
      digest: digestOf(manifestOf(MERGE)),
    });
    expect([...world.deployed.tags.keys()]).toEqual(["sha-ccccccc", "latest"]);
  });

  const another = { id: 7, ...ended("success") };
  test.each<[string, Parameters<typeof landed>[0], string]>([
    ["the landing's check is red", { check: ended("failure") }, "failure"],
    ["the landing's check was cancelled", { check: ended("cancelled") }, "cancelled"],
    ["the landing's check is still going", { check: going }, "in_progress"],
    [
      "the check is one of two, the other of another pull request",
      { others: [another] },
      "one of 2",
    ],
    [
      "the check is red, although its image was built",
      { check: ended("failure"), built: [[{ ...mine, ...ended("success") }]] },
      "failure",
    ],
    ["its build is red", { built: [[theirs, { ...mine, ...ended("failure") }]] }, "failure"],
    ["its build was cancelled", { built: [[{ ...mine, ...ended("cancelled") }]] }, "cancelled"],
    ["its build has not ended in time", { built: [[{ ...mine, ...going }]] }, "in_progress"],
    ["only other commits were built", { built: [[theirs]] }, "none at all"],
    [
      "two runs built it",
      {
        built: [
          [
            { ...mine, ...ended("success") },
            { ...mine, id: 5, ...ended("success") },
          ],
        ],
      },
      "one of 2",
    ],
  ])("goes nowhere when %s", async (_what, but, said) => {
    await using world = await landed(but);

    const naming = await nameTested(world.job, world.asked, MERGE);

    expect("why" in naming && naming.why).toContain(said);
    expect(world.wrote).toEqual([]);
  });

  const RED_WALK = "Red walk, 2:\nklus.walk.ts:99 (phone) 100%\nnamed=true\nEOF";
  const redBuild = [[theirs, { ...mine, ...ended("failure") }]];

  test("is refused with the words of the red walk, which nothing in them can end", async () => {
    await using world = await landed({ built: redBuild, red: { words: RED_WALK } });

    const { status, output } = await world.act({
      step: "name",
      check: "ci.yml",
      builder: "image.yml",
      against: FILES,
    });

    const [, mark = "none"] = /^why<<(.+)$/m.exec(output) ?? [];
    expect({ status, output }).toEqual({
      status: 0,
      output: `refused=true\nwhy<<${mark}\n${RED_WALK}\n${mark}\n`,
    });
    expect(RED_WALK).not.toContain(mark);
    expect(world.wrote).toEqual([]);
  });

  const green = { ...mine, ...ended("success") };
  test.each<[string, Parameters<typeof landed>[0]]>([
    [
      "somebody started its job again and it was green",
      { built: [[green]], attempts: 2, red: { words: RED_WALK, attempt: 1 } },
    ],
    [
      "its head was built twice and the other one was green",
      {
        built: [[green, { ...green, id: 5, ...ended("failure") }]],
        red: { words: RED_WALK, run: 5 },
      },
    ],
    [
      "the landing's check was not green either",
      { built: redBuild, check: ended("failure"), red: { words: RED_WALK } },
    ],
  ])("is refused after a red walk, also when %s", async (_what, but) => {
    await using world = await landed(but);

    expect(await nameTested(world.job, world.asked, MERGE)).toEqual({
      named: false,
      refused: RED_WALK,
    });
    expect(world.wrote).toEqual([]);
  });

  test("is refused after a red walk while the registry does not answer", async () => {
    await using world = await landed({ built: redBuild, red: { words: RED_WALK } });
    world.refused.add("/token");

    expect(await nameTested(world.job, world.asked, MERGE)).toHaveProperty("refused", RED_WALK);
  });

  test("leaves the tag that stands also where the registry did not answer at first", async () => {
    await using world = await landed({ built: [[green]] });
    world.deployed.tags.set("sha-ccccccc", manifestOf(TESTED));
    world.refusedOnce.add("/token");

    expect(await nameTested(world.job, world.asked, MERGE)).toEqual({
      named: true,
      digest: digestOf(manifestOf(TESTED)),
    });
    expect([...world.deployed.tags]).toEqual([["sha-ccccccc", manifestOf(TESTED)]]);
  });

  test("is named after its job failed by something else and was started again", async () => {
    await using world = await landed({ built: [[green]], attempts: 2 });

    expect(await nameTested(world.job, world.asked, MERGE)).toEqual({
      named: true,
      digest: digestOf(manifestOf(MERGE)),
    });
  });

  test.each<[string, Parameters<typeof landed>[0]]>([
    ["of a job that keeps no image", { red: { words: RED_WALK, job: "answers" } }],
    ["through another tree than the merge's", { red: { words: RED_WALK }, headTree: sha("e") }],
  ])("is built again after a red walk %s", async (_what, but) => {
    await using world = await landed({ built: redBuild, ...but });

    expect(await nameTested(world.job, world.asked, MERGE)).toHaveProperty("why");
    expect(world.wrote).toEqual([]);
  });

  test("keeps the tag it has, whatever a walk said", async () => {
    await using world = await landed({ built: redBuild, red: { words: RED_WALK } });
    world.deployed.tags.set("sha-ccccccc", manifestOf(MERGE));

    expect(await nameTested(world.job, world.asked, MERGE)).toEqual({
      named: true,
      digest: digestOf(manifestOf(MERGE)),
    });
  });

  /* The caller reads one word, and builds the commit on anything else. */
  test("is built again where the last image is no longer the one it was compared with", async () => {
    await using world = await landed();

    const { status, output, out } = await world.act({
      step: "name",
      check: "ci.yml",
      against: sha("e"),
    });

    expect({ status, output }).toEqual({ status: 0, output: "" });
    expect(out).toStartWith("::warning title=Built again after the merge::");
    expect(world.wrote).toEqual([]);
  });

  test("gets no tag when it was built from another tree than the landing's", async () => {
    await using world = await landed({ builtFrom: sha("e") });

    const { status, output } = await world.act({ step: "name", check: "ci.yml", against: FILES });

    expect({ status, output }).toEqual({ status: 1, output: "" });
    expect(world.wrote).toEqual([]);
  });

  /* Or it would be built again over the one that stands, untested. */
  test("is named once it stands under its tag, whatever becomes of latest", async () => {
    await using world = await landed();
    world.refused.add(`/v2/${DEPLOYED}/manifests/latest`);

    expect(await nameTested(world.job, world.asked, MERGE)).toMatchObject({ named: true });
    expect([...world.deployed.tags]).toEqual([["sha-ccccccc", manifestOf(MERGE)]]);
  });

  test("gets no tag once its settings were changed in the registry after the test", async () => {
    await using world = await landed();
    const settings = settingsOf(TESTED);
    world.kept.blobs.set(digestOf(settings), settings.replace("3000", "3001"));

    expect(await nameTested(world.job, world.asked, MERGE).catch(String)).toStartWith("Error");
    expect([...world.deployed.tags]).toEqual([]);
  });

  test("gets no tag once one of its layers is gone", async () => {
    await using world = await landed();
    world.kept.blobs.delete(digestOf("program"));

    expect(await nameTested(world.job, world.asked, MERGE).catch(String)).toStartWith("Error");
    expect([...world.deployed.tags]).toEqual([]);
  });

  test.each([
    "vnd.docker.distribution.manifest.v2",
    "vnd.docker.distribution.manifest.list.v2",
    "vnd.oci.image.manifest.v1",
    "vnd.oci.image.index.v1",
  ])(
    "leaves an image that stands under the tag as it is, since it may already have run: %s",
    async (kind) => {
      await using world = await landed();
      const stands = JSON.stringify({ mediaType: `application/${kind}+json` });
      world.deployed.tags.set("sha-ccccccc", stands);

      expect(await nameTested(world.job, world.asked, MERGE)).toEqual({
        named: true,
        digest: digestOf(stands),
      });
      expect([...world.deployed.tags]).toEqual([["sha-ccccccc", stands]]);
      expect(world.wrote).toEqual([]);
    },
  );

  test("is cleared away after a day, and no image a deploy can ask for with it", async () => {
    await using world = await landed();

    expect(await clearTested(world.job, Date.parse("2026-12-27T12:00:00Z"))).toBe(2);
    expect(world.wrote.toSorted()).toEqual([
      "DELETE /orgs/garage/packages/container/app-tested/versions/1",
      "DELETE /orgs/garage/packages/container/app-tested/versions/3",
    ]);
  });
});

/* A deploy on a server puts the image under its tag itself and then runs what stands there. So it
   may name nothing GitHub's own run would not, and may not write where that run builds after all. */
describe("the image a server names itself", () => {
  const MIGRATIONS = ["--compared", "prisma/migrations"];
  const before = (world: Awaited<ReturnType<typeof landed>>) =>
    world.deployed.tags.set("sha-0000000", manifestOf(BEFORE));
  const named = (world: Awaited<ReturnType<typeof landed>>) =>
    world.deployed.tags.get("sha-ccccccc") ?? null;
  const building = {
    id: 7,
    display_title: `Image of ${HEAD}`,
    status: "in_progress",
    conclusion: null,
  };

  test("is byte for byte what GitHub's run names, each side asked with its own login and neither told", async () => {
    await using world = await landed();
    before(world);

    const { status, out, err } = await world.here({ args: MIGRATIONS });

    expect({ status, named: named(world), out }).toEqual({
      status: 0,
      named: manifestOf(MERGE),
      out: `the image stands under its tag, ${digestOf(manifestOf(MERGE))}\n`,
    });
    expect(`${out}${err}`).not.toMatch(/the-key|the-login|opened/);
    expect(Array.from(world.logins).toSorted()).toEqual([
      "github Bearer the-login",
      `registry Basic ${btoa("key:the-key")}`,
      "registry Bearer opened",
    ]);
  });

  type But = Parameters<typeof landed>[0];
  const builder = ["--builder", "image.yml"];
  test.each<[string, number, But, string[]]>([
    ["its image is still being built", 4, { built: [[building]] }, [...MIGRATIONS, ...builder]],
    ["the check still reads as going", 4, { check: { ...building } }, MIGRATIONS],
    ["the check is red", 5, { check: ended("failure") }, MIGRATIONS],
    [
      "the check is red while the image is still being built",
      5,
      { check: ended("failure"), built: [[building]] },
      [...MIGRATIONS, ...builder],
    ],
    [
      "a walk through it was red",
      5,
      {
        built: [[{ ...building, ...ended("failure") }]],
        red: { words: "klus.walk.ts:99: geen knop" },
      },
      [...MIGRATIONS, ...builder],
    ],
    [
      "the build of its image failed",
      3,
      { built: [[{ ...building, ...ended("failure") }]] },
      [...MIGRATIONS, ...builder],
    ],
    ["nobody says what it was compared with", 3, {}, []],
    ["the merge is a minute ago", 3, { told: { mergedAgoMs: 60_000 } }, MIGRATIONS],
    ["it is on another branch", 3, { told: { onBranch: "ahead" } }, MIGRATIONS],
    ["it left the default branch", 3, { told: { onBranch: "diverged" } }, MIGRATIONS],
  ])("is none when %s: status %d", async (_what, expected, but, args) => {
    await using world = await landed(but);
    before(world);

    const { status, out } = await world.here({ args });

    expect({ status, named: named(world) }).toEqual({ status: expected, named: null });
    expect(out.trim()).not.toBe("");
  });

  /* The image before it may still get its tag, with other migrations a database then has run. */
  test("waits for the merge before it, where images are compared with the last one", async () => {
    await using world = await landed();

    expect(await world.here({ args: MIGRATIONS })).toMatchObject({ status: 4 });
    expect(world.wrote).toEqual([]);
  });

  test("waits for no merge where nothing is compared", async () => {
    await using world = await landed({ told: { against: "" } });

    expect(await world.here()).toMatchObject({ status: 0 });
    expect(named(world)).toBe(manifestOf(MERGE));
  });

  test("is the one that stands, also long after the merge", async () => {
    await using world = await landed({ told: { mergedAgoMs: 3_600_000 } });
    world.deployed.tags.set("sha-ccccccc", manifestOf(TESTED));

    expect(await world.here({ args: MIGRATIONS })).toMatchObject({
      status: 0,
      out: `the image stands under its tag, ${digestOf(manifestOf(TESTED))}\n`,
    });
    expect(named(world)).toBe(manifestOf(TESTED));
  });

  /* The look itself takes seconds, in which GitHub's build can begin to push. */
  test("gets no tag once its time is up while it is being made ready", async () => {
    await using world = await landed({ told: { takesMs: 56_000 } });
    before(world);

    expect(await world.here({ args: MIGRATIONS })).toMatchObject({ status: 3 });
    expect(world.deployed.blobs.size).toBeGreaterThan(0);
    expect(named(world)).toBeNull();
  });

  test("is given up where the registry leaves the write of its tag without an answer", async () => {
    await using world = await landed();
    world.silent.add(`/v2/${DEPLOYED}/manifests/sha-ccccccc`);
    const looked = nameTested(world.job, { ...world.asked, writeMs: 50 }, MERGE);

    await expect(looked).rejects.toThrow("timed out");
  });

  test("is none without a key, and with one the registry refuses, which the deploy tells apart", async () => {
    await using world = await landed();
    before(world);
    expect(await world.here({ key: "", args: MIGRATIONS })).toMatchObject({ status: 6 });

    world.denied.add("/token");
    expect(await world.here({ args: MIGRATIONS })).toMatchObject({ status: 6 });

    world.denied.clear();
    world.denied.add(`/v2/${DEPLOYED}/blobs/uploads/`);
    expect(await world.here({ args: MIGRATIONS })).toMatchObject({ status: 6 });
    expect(named(world)).toBeNull();
  });

  test("is not decided by an answer that did not come, and not by half a commit", async () => {
    await using world = await landed();
    before(world);
    world.refused.add(`/repos/garage/app-code/commits/${MERGE}`);

    expect(await world.here({ args: MIGRATIONS })).toMatchObject({ status: 1 });
    expect(await world.here({ commit: MERGE.slice(0, 7) })).toMatchObject({ status: 2 });
    expect(await world.here({ login: {} })).toMatchObject({ status: 2 });
  });
});
