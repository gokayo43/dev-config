import { describe, expect, test } from "bun:test";
import { chmod, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

import { lacking, type Machine } from "../.github/actions/mutation-lane/machine.ts";
import { UNFINISHED } from "../.github/actions/mutation-lane/mutation-lane.ts";
import { containing } from "./matchers.ts";
import { BEFORE, NODE_MODULES, PRICING, repo, started, WITH_FEE } from "./mutation-lane-fixture.ts";
import { type Fixture, history, outside, owning, scratch } from "./tree.ts";

/** What the lane adds to each thing it names that the machine lacks. */
const LIKELY =
  ". This is what this machine lacks, and a likely cause of the run's exit, not a certain one";

/** What Stryker 10.1.1 declares, and what the Babel 8 it loads declares. */
const CORE = { name: "@stryker-mutator/core", version: "10.1.1", node: ">=22.0.0" };
const BABEL = "^22.18.0 || >=24.11.0";
const babel = (name: string) => ({ name: `@babel/${name}`, version: "8.0.0", node: BABEL });

/** A machine that lacks nothing, whose user is uid 1000. */
const HEALTHY: Machine = {
  node: { path: "/usr/bin/node", version: "v22.18.0", status: 0 },
  declared: [CORE, babel("core"), babel("parser")],
  directories: [
    { path: "/tmp/run", uid: 1000, mode: 0o40700 },
    { path: "/tmp", uid: 0, mode: 0o41777 },
    { path: "/", uid: 0, mode: 0o40755 },
  ],
  uid: 1000,
};

describe("what the machine has to give a mutation run", () => {
  test.each<[string, Partial<Machine>, string[]]>([
    // A failure of the repo's own is never blamed on a machine with nothing to name.
    ["one that lacks nothing is told nothing", {}, []],
    [
      "one with no node is told to install one",
      { node: null },
      [
        "install Node.js on this machine: Stryker runs under the `node` on PATH, not under Bun, and there is none",
      ],
    ],
    [
      "one whose node cannot say its version is told that node does not run",
      { node: { path: "/opt/node", version: "", status: 3 } },
      [
        "install a Node.js on this machine that runs: Stryker runs under the `node` on PATH, /opt/node, and asked its version it exited 3",
      ],
    ],
    // Stryker's own declaration takes this Node and Babel's does not. Kills
    // reading the first package alone.
    [
      "one whose node a package refuses is told the range, and how many declare it",
      { node: { path: "/usr/bin/node", version: "v22.12.0", status: 0 } },
      [
        `install a Node.js on this machine that every package the mutation run loads accepts: Stryker runs under the \`node\` on PATH, /usr/bin/node, which is v22.12.0, and @babel/core 8.0.0 and 1 other package declare \`${BABEL}\``,
      ],
    ],
    // The runner's own check stops at the first such directory; one fix on the
    // machine is the whole fix only where every one is named.
    [
      "one whose temp dir lies under directories another user could change is told each",
      {
        directories: [
          { path: "/srv/a/run", uid: 1000, mode: 0o40700 },
          { path: "/srv/a", uid: 1000, mode: 0o40775 },
          { path: "/srv", uid: 1001, mode: 0o40755 },
          { path: "/", uid: 0, mode: 0o40755 },
        ],
      },
      [
        "take group and other write off /srv/a (`chmod go-w`), or give it the sticky bit (`chmod +t`): it is mode 0775, the mutation run's temp dir is under it, and Stryker's Bun runner refuses to run a script from below a directory another user could replace an entry of",
        "point TMPDIR at a directory only this user (uid 1000) and root own, all the way up: the mutation run's temp dir is under /srv, which uid 1001 owns and could replace, and Stryker's Bun runner refuses to run a script from below it",
      ],
    ],
  ])("%s", (_, machine, said) => {
    expect(lacking({ ...HEALTHY, ...machine })).toEqual(
      said.map((message) => ({ message: `${message}${LIKELY}` })),
    );
  });

  // On 22.0.0 Stryker exited 1 with no report and a stack trace about
  // require() of an ES module. The stand-in exits as that did. Kills a lane
  // that refuses the machine before the run, since `engines.node` is advisory
  // and only a run says whether Stryker runs, and one that looks anywhere but
  // on the PATH its child inherits.
  test("a run that exited under a node outside a declared range names that node after the exit", async () => {
    await using checkout = await changed();
    await using broken = await scratch();
    const node = join(broken.root, "node");
    await Bun.write(node, '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho v22.0.0\n');
    await chmod(node, 0o755);

    const { said, status } = await started(checkout.root, {
      PATH: `${broken.root}:${process.env["PATH"] ?? ""}`,
    });

    expect(said.slice(-3)).toEqual([
      `::notice::${UNFINISHED}`,
      EXITED,
      containing(`Stryker runs under the \`node\` on PATH, ${node}, which is v22.0.0, and `),
    ]);
    expect(said.at(-1)).toEqual(containing("other packages declare `^22.18.0 || >=24.11.0`"));
    expect(status).toBe(1);
  });

  // dev-config's CI machine set TMPDIR to a directory of mode 0775, and every
  // Stryker run there exited 1 with no report, its Bun runner refusing the temp
  // dir: the directory that fails is above the one TMPDIR names, not that one.
  test("a run that exited with its temp dir under a group-writable directory names that directory", async () => {
    await using checkout = await changed();
    await using open = await outside();
    await chmod(open.root, 0o775);
    const own = join(open.root, "own");
    await mkdir(own, { mode: 0o700 });

    const { said, status } = await started(checkout.root, { TMPDIR: own });

    expect(said.slice(-3)).toEqual([
      `::notice::${UNFINISHED}`,
      EXITED,
      containing(`::error::take group and other write off ${open.root} (\`chmod go-w\`)`),
    ]);
    expect(status).toBe(1);
  });
});

/** How the lane ends a run that exited without a report on any machine. */
const EXITED =
  "::error::fix what the run reported above: it exited 1 without a report, so nothing was graded";

/** A branch that changed one domain file, with the install a run needs. */
async function changed(): Promise<Fixture> {
  await using making = new AsyncDisposableStack();
  const { root } = making.use(
    await history(BEFORE, repo({ ...BEFORE, "src/domain/pricing.ts": PRICING + WITH_FEE })),
  );
  await symlink(NODE_MODULES, join(root, "node_modules"));
  return owning(making, { root });
}
