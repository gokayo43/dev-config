import { describe, expect, test } from "bun:test";

import { repoContract } from "../.github/actions/repo-contract/repo-contract.ts";
import { containing } from "./matchers.ts";
import { CLEAN, DEFAULTS, manifestWith } from "./repo-contract-fixture.ts";
import { materialise, type Tree } from "./tree.ts";

/** What the contract says of the clean tree, whose `packageManager` is bun@1.4.4, with `files` added. */
async function said(files: Tree, base: Tree = CLEAN): Promise<string[]> {
  await using repo = await materialise({ ...base, ...files }, [".env.example"]);
  return (await repoContract(repo.root, DEFAULTS)).map(
    ({ file, line, message }) => `${file}:${line} ${message}`,
  );
}

/**
 * The Bun a repo deploys is the one its checks ran on. Its own file because it
 * mirrors `bun-images.ts`: the subject is the image names in the files that
 * build and run containers, which no other fact of the contract reads.
 */
describe("a Bun image", () => {
  // The likeliest wrong comparison is a bare prefix, which passes 1.4.40, or
  // one that reads a partial version as a range, which passes 1.4.
  test.each([
    ["1.4.3", "oven/bun:1.4.4"],
    ["1.4.40", "oven/bun:1.4.4"],
    ["1.4-alpine", "oven/bun:1.4.4-alpine"],
    ["latest", "oven/bun:1.4.4"],
  ])("tagged %s is refused by file, line, found and wanted", async (tag, wanted) => {
    expect(await said({ Dockerfile: `# build\nFROM oven/bun:${tag} AS web\n` })).toEqual([
      `Dockerfile:2 names oven/bun:${tag}, and packageManager names bun@1.4.4, which is what the checks ran on — write ${wanted}`,
    ]);
  });

  // The likeliest wrong reader takes an image only where a version follows it,
  // and so passes the ones that name none.
  test.each(["oven/bun", `oven/bun@sha256:${"a".repeat(64)}`])(
    "%s, which names no version, is refused",
    async (image) => {
      expect(await said({ Dockerfile: `FROM ${image}\n` })).toEqual([
        containing("Dockerfile:1 names oven/bun with no version"),
      ]);
    },
  );

  test.each([
    "oven/bun:1.4.4",
    "oven/bun:1.4.4-alpine",
    `oven/bun:1.4.4-slim@sha256:${"a".repeat(64)}`,
    "docker.io/oven/bun:1.4.4",
    "oven/bunny:3",
    "node:22-alpine",
  ])("%s passes", async (image) => {
    expect(await said({ Dockerfile: `FROM ${image}\n` })).toEqual([]);
  });

  // Each place a Bun image can stand. The likeliest wrong implementation reads
  // `FROM` in the root's Dockerfiles alone, which every row but the first kills.
  test.each([
    ["Dockerfile.web", "FROM node:22\nFROM --platform=linux/amd64 oven/bun:1.4.3\n", 2],
    ["web.Dockerfile", "from oven/bun:1.4.3\n", 1],
    ["apps/api/Dockerfile", "FROM oven/bun:1.4.3\n", 1],
    ["Dockerfile", "FROM scratch\nCOPY --from=oven/bun:1.4.3 /usr/local/bin/bun /bun\n", 2],
    ["docker-compose.yml", "services:\n  web:\n    image: 'oven/bun:1.4.3'\n", 3],
    ["deploy/compose.prod.yaml", "services:\n  web:\n    image: docker.io/oven/bun:1.4.3\n", 3],
    [
      ".github/workflows/nightly.yml",
      "jobs:\n  a:\n    container: oven/bun:1.4.3@sha256:0 # 1.4.4\n",
      3,
    ],
    [
      ".github/workflows/smoke.yaml",
      "jobs:\n  a:\n    steps:\n      - run: |\n          docker run oven/bun:1.4.3 bun -v\n",
      5,
    ],
    [".github/actions/x/action.yml", "runs:\n  image: docker://oven/bun:1.4.3\n", 2],
  ])("in %s is read", async (file, text, line) => {
    expect(await said({ [file]: text })).toEqual([
      containing(`${file}:${line} names oven/bun:1.4.3`),
    ]);
  });

  // Every stage is graded: a build stage left behind compiles with the Bun it
  // names, and a reader that stops at the first finding hides the second.
  test("is refused at each stage that names it", async () => {
    expect(
      await said({ Dockerfile: "FROM oven/bun:1.4.3 AS a\nRUN true\nFROM oven/bun:1.4.2\n" }),
    ).toEqual([
      containing("Dockerfile:1 names oven/bun:1.4.3"),
      containing("Dockerfile:3 names oven/bun:1.4.2"),
    ]);
  });

  // The likeliest wrong reader greps the text, and refuses a sentence about Bun.
  test("in a comment is not one", async () => {
    expect(
      await said({
        Dockerfile: "# oven/bun:1.4.3 lacks curl\n  # oven/bun\nFROM oven/bun:1.4.4\n",
        "docker-compose.yml":
          "services:\n  web:\n    # The image is oven/bun (Debian).\n    image: x # was oven/bun:1.4.3\n",
      }),
    ).toEqual([]);
  });

  // The contract reports a packageManager that names no one Bun, and a second
  // finding against a version nobody wrote would be about the wrong file.
  test("is compared with nothing where packageManager pins no one Bun", async () => {
    const floating = manifestWith((contents) => {
      contents.packageManager = "bun@1.4";
    });
    expect(await said({ Dockerfile: "FROM oven/bun:1.4.3\n" }, floating)).toEqual([
      containing("packageManager must read bun@<version>"),
    ]);
  });
});

describe("a Bun image whose version is a variable", () => {
  test.each([
    ["ARG BUN_VERSION=1.4.4", "oven/bun:${BUN_VERSION}"],
    ['ARG OTHER BUN_VERSION="1.4.4"', "oven/bun:$BUN_VERSION-alpine"],
    ["ARG BUN_VERSION=1.4.4\nARG TAG=${BUN_VERSION}-alpine", "oven/bun:${TAG}"],
    ["ARG BUN_IMAGE=oven/bun\nARG BUN_VERSION=1.4.4", "${BUN_IMAGE}:${BUN_VERSION}"],
    ["ARG SUFFIX=", "oven/bun:1.4.4${SUFFIX}"],
  ])("passes where %j makes %s the pinned Bun", async (args, image) => {
    expect(await said({ Dockerfile: `${args}\nFROM ${image}\n` })).toEqual([]);
  });

  test.each([
    ["ARG BUN_VERSION=1.4.3", "oven/bun:${BUN_VERSION}"],
    ["ARG BASE=oven/bun:1.4.3", "$BASE"],
    // What this file declares wins over the fallback written in the reference.
    ["ARG BUN_VERSION=1.4.3", "oven/bun:${BUN_VERSION:-1.4.4}"],
  ])("is refused by the default it resolves to: %s, %s", async (args, image) => {
    expect(await said({ Dockerfile: `${args}\nFROM ${image}\n` })).toEqual([
      containing("Dockerfile:2 names oven/bun:1.4.3"),
    ]);
  });

  // Skipping what it cannot resolve is the likeliest wrong answer here, and it
  // passes the repo whose version is decided on the machine that builds.
  test.each([
    ["Dockerfile", "ARG BUN_VERSION\nFROM ", 2, "${BUN_VERSION}"],
    ["docker-compose.yml", "services:\n  web:\n    image: ", 3, "${BUN_VERSION}"],
    [".github/workflows/nightly.yml", "jobs:\n  a:\n    container: ", 3, "${{ matrix.bun }}"],
  ])("is refused in %s where no default is written", async (file, above, line, tag) => {
    expect(await said({ [file]: `${above}oven/bun:${tag}\n` })).toEqual([
      containing(
        `${file}:${line} names oven/bun:${tag}, a version this repo does not write down, and packageManager names bun@1.4.4`,
      ),
    ]);
  });

  // `docker build` gives a FROM only the ARGs above the first one. A reader that
  // takes the last ARG of the file passes this image, which builds on 1.4.3.
  test("is not resolved from an ARG inside a stage", async () => {
    const Dockerfile =
      "ARG BUN_VERSION=1.4.3\nFROM node:22 AS a\nARG BUN_VERSION=1.4.4\nFROM oven/bun:${BUN_VERSION}\n";
    expect(await said({ Dockerfile })).toEqual([containing("Dockerfile:4 names oven/bun:1.4.3")]);
  });

  test.each([
    ["image: oven/bun:${BUN_VERSION:-1.4.4}", []],
    ["image: oven/bun:${BUN_VERSION-1.4.3}", [containing("compose.yml:3 names oven/bun:1.4.3")]],
  ])("takes the default a compose file writes in place: %s", async (image, expected) => {
    expect(await said({ "compose.yml": `services:\n  web:\n    ${image}\n` })).toEqual(expected);
  });
});

/**
 * A build argument passed to the build wins over the Dockerfile's default, so
 * a reader of the default alone passes a repo that deploys another Bun.
 */
describe("a build argument that carries the Bun version", () => {
  const Dockerfile =
    "ARG BUN_VERSION=1.4.4\nARG VERSION=1\nARG SUFFIX=\nFROM oven/bun:${BUN_VERSION}${SUFFIX}\nLABEL v=$VERSION\n";
  const compose = (args: string): string => `services:\n  web:\n    build:\n      args:${args}\n`;

  test.each([
    ["compose.yml", compose("\n        BUN_VERSION: 1.4.3"), 5],
    ["compose.yml", compose('\n        "BUN_VERSION": "1.4.3"'), 5],
    ["compose.yml", compose("\n        - BUN_VERSION=1.4.3"), 5],
    ["compose.yml", compose(" { VERSION: 2, BUN_VERSION: 1.4.3}"), 4],
    ["compose.yml", compose("\n        BUN_VERSION: ${BUN_VERSION:-1.4.3}"), 5],
    [
      ".github/workflows/image.yml",
      "jobs:\n  a:\n    steps:\n      - run: docker build --build-arg BUN_VERSION=1.4.3 .\n",
      4,
    ],
  ])("is refused where %s passes another: %j", async (file, text, line) => {
    expect(await said({ Dockerfile, [file]: text })).toEqual([
      containing(`${file}:${line} sets BUN_VERSION, so Dockerfile:4 names oven/bun:1.4.3`),
    ]);
  });

  test("is refused where the value passed is not written in the repo", async () => {
    const passed = compose("\n        BUN_VERSION: ${BUN_VERSION}");
    expect(await said({ Dockerfile, "compose.yml": passed })).toEqual([
      containing(
        "compose.yml:5 sets BUN_VERSION, so Dockerfile:4 names oven/bun:${BUN_VERSION}, a version this repo does not write down",
      ),
    ]);
  });

  // A reader that holds every argument of such a Dockerfile to the version
  // refuses the last two, neither of which moves the Bun.
  test.each(["BUN_VERSION: 1.4.4", "VERSION: 7", "SUFFIX: -alpine"])(
    "passes where a compose file passes %s",
    async (arg) => {
      expect(await said({ Dockerfile, "compose.yml": compose(`\n        ${arg}`) })).toEqual([]);
    },
  );
});
