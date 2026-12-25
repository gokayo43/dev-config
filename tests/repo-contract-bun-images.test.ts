import { describe, expect, test } from "bun:test";

import { repoContract } from "../.github/actions/repo-contract/repo-contract.ts";
import { containing } from "./matchers.ts";
import { CLEAN, DEFAULTS, manifestWith } from "./repo-contract-fixture.ts";
import { materialise, type Tree } from "./tree.ts";

/** What the contract says of the clean tree, whose `packageManager` is bun@1.4.4, with `files` added. */
async function said(files: Tree, packageManager = "bun@1.4.4"): Promise<string[]> {
  const base = manifestWith((contents) => {
    contents.packageManager = packageManager;
  });
  await using repo = await materialise({ ...CLEAN, ...base, ...files }, [".env.example"]);
  return (await repoContract(repo.root, DEFAULTS)).map(
    ({ file, line, message }) => `${file}:${line} ${message}`,
  );
}

const DIGEST = `@sha256:${"a".repeat(64)}`;
const step = (run: string): string => `jobs:\n  a:\n    steps:\n      - run: ${run}\n`;
const web = (body: string): string => `services:\n  web:\n    ${body}\n`;
/** A Dockerfile whose Bun is an argument, with whatever default is given. */
const ARG = (declared: string): string => `ARG ${declared}\nFROM oven/bun:\${BUN_VERSION}\n`;

/**
 * The Bun a repo deploys is the one its checks ran on. Each row is a repo and
 * where it is refused, so any reader of these files can be judged by the table.
 * A row's name says what it is, and the likeliest wrong reader it kills: one
 * that compares prefixes, reads the root's `FROM` alone, or searches the
 * text.
 */
describe("a repo is refused for", () => {
  test.each<[string, Tree, string, string]>([
    ["another patch", { Dockerfile: "# b\nFROM oven/bun:1.4.3 AS a\n" }, "Dockerfile:2", "1.4.3"],
    ["a longer version", { Dockerfile: "FROM oven/bun:1.4.40\n" }, "Dockerfile:1", "1.4.40"],
    ["a partial version", { Dockerfile: "FROM oven/bun:1.4\n" }, "Dockerfile:1", "1.4"],
    ["latest", { Dockerfile: "FROM oven/bun:latest\n" }, "Dockerfile:1", "latest"],
    ["CRLF", { Dockerfile: "FROM node\r\nFROM oven/bun:1.4.3\r\n" }, "Dockerfile:2", "1.4.3"],
    [
      "a continued FROM, on its own line",
      { Dockerfile: "RUN a \\\n  # why\n  b\nFROM --platform=x \\\n  oven/bun:1.4.3\n" },
      "Dockerfile:4",
      "1.4.3",
    ],
    [
      "COPY --from",
      { Dockerfile: "FROM x\nCOPY --from=oven/bun:1.4.3 /a /b\n" },
      "Dockerfile:2",
      "1.4.3",
    ],
    [
      "a mount",
      { Dockerfile: "FROM x\nRUN --mount=type=bind,from=oven/bun:1.4.3,target=/b true\n" },
      "Dockerfile:2",
      "1.4.3",
    ],
    [
      "a FROM below what only looks like a heredoc",
      { Dockerfile: 'FROM x\nRUN cat <<<"a" && echo $((1 <<B))\nFROM oven/bun:1.4.3\n' },
      "Dockerfile:3",
      "1.4.3",
    ],
    [
      "a FROM below a heredoc with a continued line",
      { Dockerfile: "FROM x\nRUN <<EOF\na \\\nb\nEOF\nFROM oven/bun:1.4.3\n" },
      "Dockerfile:6",
      "1.4.3",
    ],
    [
      "a lower-case dockerfile",
      { "a/web.dockerfile": "from oven/bun:1.4.3" },
      "a/web.dockerfile:1",
      "1.4.3",
    ],
    ["a Containerfile", { Containerfile: "FROM oven/bun:1.4.3" }, "Containerfile:1", "1.4.3"],
    [
      "a suffixed Dockerfile",
      { "Dockerfile.web": "FROM oven/bun:1.4.3" },
      "Dockerfile.web:1",
      "1.4.3",
    ],
    [
      "a file only compose names",
      {
        "deploy/compose.yml": web("build: { context: .., dockerfile: build/web.docker }"),
        "build/web.docker": "FROM oven/bun:1.4.3\n",
      },
      "build/web.docker:1",
      "1.4.3",
    ],
    [
      "a default, once, whoever builds on it",
      { Dockerfile: ARG("BUN_VERSION=1.4.3"), "compose.yml": web("build: .") },
      "Dockerfile:2",
      "1.4.3",
    ],
    [
      "an ARG that a stage redeclares",
      { Dockerfile: "ARG V=1.4.3\nFROM x\nARG V=1.4.4\nFROM oven/bun:$V\n" },
      "Dockerfile:4",
      "1.4.3",
    ],
    [
      "a declared value that wins over the fallback",
      { Dockerfile: "ARG V=1.4.3\nFROM oven/bun:${V:-1.4.4}\n" },
      "Dockerfile:2",
      "1.4.3",
    ],
    [
      "a compose image",
      { "docker-compose.yml": web("image: 'oven/bun:1.4.3'") },
      "docker-compose.yml:3",
      "1.4.3",
    ],
    [
      "a compose override below the root",
      { "a/compose.prod.yaml": web("image: docker.io/oven/bun:1.4.3") },
      "a/compose.prod.yaml:3",
      "1.4.3",
    ],
    [
      "a compose fallback",
      { "compose.yml": web("image: oven/bun:${V:-1.4.3}") },
      "compose.yml:3",
      "1.4.3",
    ],
    [
      "a job's container",
      {
        ".github/workflows/n.yml": `jobs:\n  a:\n    container: oven/bun:1.4.3${DIGEST} # 1.4.4\n`,
      },
      ".github/workflows/n.yml:3",
      "1.4.3",
    ],
    [
      "a docker:// step",
      {
        ".github/workflows/n.yml":
          "jobs:\n  a:\n    steps:\n      - uses: docker://oven/bun:1.4.3\n",
      },
      ".github/workflows/n.yml:4",
      "1.4.3",
    ],
    [
      "a command",
      { ".github/workflows/n.yaml": step("|\n          docker run oven/bun:1.4.3 bun -v") },
      ".github/workflows/n.yaml:5",
      "1.4.3",
    ],
    [
      "an action's own image",
      { ".github/actions/x/action.yml": "runs:\n  image: docker://oven/bun:1.4.3\n" },
      ".github/actions/x/action.yml:2",
      "1.4.3",
    ],
  ])("%s", async (_what, files, where, found) => {
    expect(await said(files)).toEqual([containing(`${where} names oven/bun:${found}`)]);
  });

  test.each(["oven/bun", `oven/bun${DIGEST}`])("%s, which names no version", async (image) => {
    expect(await said({ Dockerfile: `FROM ${image}\n` })).toEqual([
      containing("Dockerfile:1 names oven/bun with no version"),
    ]);
  });

  test("each line that names one, in both kinds of file", async () => {
    expect(
      await said({
        Dockerfile: "FROM oven/bun:1.4.3 AS a\nFROM oven/bun:1.4.2\n",
        "compose.yml":
          "services:\n  a:\n    image: oven/bun:1.4.3\n  b:\n    image: oven/bun:1.4.3\n",
      }),
    ).toEqual([
      containing("Dockerfile:1 names oven/bun:1.4.3"),
      containing("Dockerfile:2 names oven/bun:1.4.2"),
      containing("compose.yml:3 names oven/bun:1.4.3"),
      containing("compose.yml:5 names oven/bun:1.4.3"),
    ]);
  });
});

describe("the message", () => {
  // A cure that drops the variant moves an Alpine image to Debian.
  test.each([
    ["1.4.3", "oven/bun:1.4.4"],
    ["alpine", "oven/bun:1.4.4-alpine"],
    ["1-debian-slim", "oven/bun:1.4.4-debian-slim"],
    ["canary", "oven/bun:1.4.4"],
  ])("for %s says to write %s", async (tag, cure) => {
    expect(await said({ Dockerfile: `FROM oven/bun:${tag}\n` })).toEqual([
      `Dockerfile:1 names oven/bun:${tag}, and packageManager names bun@1.4.4, which the checks ran on — write ${cure}`,
    ]);
  });
});

/** An argument passed to a build wins over the Dockerfile's default, or stands in for a missing one. */
describe("a build argument", () => {
  test.each<[string, string, string, string]>([
    ["in a map", "compose.yml", web("build:\n      args:\n        BUN_VERSION: 1.4.3"), "5"],
    ["in a flow map", "compose.yml", web("build: { args: {BUN_VERSION: 1.4.3} }"), "3"],
    ["in a flow list", "compose.yml", web("build: { args: [BUN_VERSION=1.4.3] }"), "3"],
    [
      "in an anchor",
      "compose.yml",
      `x-a: &a\n  BUN_VERSION: "1.4.3"\n${web("build: { args: *a }")}`,
      "2",
    ],
    ["by its fallback", "compose.yml", web("build: { args: { BUN_VERSION: '${V:-1.4.3}' } }"), "3"],
  ])("%s is refused where it passes another Bun", async (_how, file, text, line) => {
    for (const declared of ["BUN_VERSION=1.4.4", "BUN_VERSION"]) {
      expect(await said({ Dockerfile: ARG(declared), [file]: text })).toEqual([
        containing(`${file}:${line} passes BUN_VERSION, so Dockerfile:2 names oven/bun:1.4.3`),
      ]);
    }
  });
});

describe("a repo passes with", () => {
  const VERSIONED = "ARG VERSION=1.4.4\nFROM oven/bun:$VERSION\n";
  test.each<[string, Tree]>([
    ["the exact version", { Dockerfile: "FROM oven/bun:1.4.4\n" }],
    ["a variant and a digest", { Dockerfile: `FROM docker.io/oven/bun:1.4.4-slim${DIGEST}\n` }],
    ["other images", { Dockerfile: "FROM oven/bunny:3\nFROM node:22\nFROM my/woven/bun-x\n" }],
    ["a chained default", { Dockerfile: 'ARG O V="1.4.4"\nARG T=${V}-alpine\nFROM oven/bun:$T\n' }],
    ["the image's name in an ARG", { Dockerfile: "ARG I=oven/bun\nARG V=1.4.4\nFROM ${I}:${V}\n" }],
    ["an empty suffix", { Dockerfile: "ARG S=\nFROM oven/bun:1.4.4${S}\n" }],
    ["a default at its use", { Dockerfile: "ARG V\nFROM oven/bun:${V:-1.4.4}\n" }],
    ["a default for an empty value", { Dockerfile: "ARG V=\nFROM oven/bun:${V:-1.4.4}\n" }],
    [
      "mentions in a comment, a label and a heredoc",
      {
        Dockerfile:
          '# oven/bun:1.4.3\nFROM oven/bun:1.4.4\nLABEL a="oven/bun:1.4.3"\nRUN <<EOF\nFROM oven/bun:1.4.3\nEOF\n',
      },
    ],
    ["a test about a dockerfile", { "tests/dockerfile.test.ts": "`\nFROM oven/bun:1.4.3\n`;\n" }],
    [
      "mentions in compose that name no image",
      {
        "compose.yml": `# oven/bun:1.4.3\n${web("image: x # was oven/bun\n    labels: [oven/bun]\n    environment: { BUN_VERSION: 1.4.3 }")}`,
      },
    ],
    [
      "a step's name, a description and a shell comment",
      {
        ".github/workflows/n.yml": `name: on oven/bun\n${step("|\n          # docker run oven/bun:1\n          true\n        name: Pull oven/bun:1.4.3")}`,
        ".github/actions/x/action.yml": "description: Runs oven/bun\nruns:\n  using: composite\n",
      },
    ],
    [
      "another Dockerfile's VERSION",
      {
        Dockerfile: VERSIONED,
        "api/Dockerfile": "ARG VERSION=1\nFROM node:$VERSION\n",
        "compose.yml": web("build: { context: ./api, args: { VERSION: 7 } }"),
      },
    ],
    ["a page about a Dockerfile", { "docs/Dockerfile.md": "FROM oven/bun:1.4.3\n" }],
    [
      "a bare ARG that one compose file gives the version and another leaves alone",
      {
        Dockerfile: ARG("BUN_VERSION"),
        "compose.yml": web("build: { args: [BUN_VERSION=1.4.4] }"),
        "compose.dev.yml": web("build: ."),
      },
    ],
    [
      "a version the reader cannot resolve in a Dockerfile",
      {
        Dockerfile:
          "ARG A\nARG B=1.4.4\nFROM oven/bun:${A}\nFROM oven/bun:${A:-${B:-1.4.4}}\nFROM oven/bun:${B:-${A:-1.4.4}}\nFROM oven/bun:1.4.4${B:+-$B}\nFROM oven/bun${A:+:$A}\n",
      },
    ],
    [
      "a version only the machine that runs it knows",
      {
        Dockerfile: ARG("BUN_VERSION=1.4.4"),
        "compose.yml": web("image: oven/bun:${V}\n    build: { args: { BUN_VERSION: '${V}' } }"),
        ".github/workflows/n.yml": "jobs:\n  a:\n    container: oven/bun:${{ matrix.bun }}\n",
      },
    ],
    [
      "commands that spell out no version of an image they run",
      {
        ".github/workflows/n.yml": step(
          [
            "|",
            "docker run oven/bun:$(bun --version) true",
            "docker run oven/bun:$BUN_VERSION true",
            "docker run oven/bun:1.4.3$SUFFIX true",
            "docker inspect web | grep -q 'oven/bun:'",
            "docker inspect web | grep -q oven/bun:1.4.3",
            "docker pull web && curl https://hub.docker.com/r/oven/bun:1.4.3",
            "docker images oven/bun",
          ].join("\n          "),
        ),
      },
    ],
    ["an anchored image", { "compose.yml": `x-i: &i oven/bun:1.4.4\n${web("image: *i")}` }],
  ])("%s", async (_what, files) => {
    expect(await said(files)).toEqual([]);
  });

  test("a packageManager that carries a hash", async () => {
    expect(await said({ Dockerfile: "FROM oven/bun:1.4.4\n" }, "bun@1.4.4+sha512.abc")).toEqual([]);
  });
});

// The contract reports a packageManager that names no one Bun, and a second
// finding against a version nobody wrote would be about the wrong file.
test("an image is compared with nothing where packageManager pins no one Bun", async () => {
  expect(await said({ Dockerfile: "FROM oven/bun:1.4.3\n" }, "bun@1.4")).toEqual([
    containing("packageManager must read bun@<version>"),
  ]);
});
