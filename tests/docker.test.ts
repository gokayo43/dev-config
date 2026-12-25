/** The `docker` command line against a stand-in for it, since what a real one answers is its callers' to test. */
import { expect, test } from "bun:test";
import { join } from "node:path";

import { rejectionOf } from "../narrowing.ts";
import { docker } from "../docker.ts";
import { standIn } from "./docker-stand-in.ts";

// Kills a failure answered as if it were output, and one that keeps what Docker said to itself.
test.each([
  ["what it said", "echo half; echo no such thing >&2; exit 3", "exited 3: no such thing"],
  ["its output where it said nothing", "echo half; exit 3", "exited 3: half"],
  ["that it said nothing", "exit 3", "exited 3: (no output)"],
])("a docker command that fails rejects with %s", async (_, script, said) => {
  await using fake = await standIn(script);
  const { message } = await rejectionOf(docker(["ps"], [join(fake.folder, "docker")]), Error);
  expect(message).toBe(`\`docker ps\` ${said}`);
});

// Kills an image that is never pulled, and one pulled on every start.
test("an image is pulled once, only where this machine does not have it", async () => {
  await using fake = await standIn(`
    echo "$1 $2" >> asked
    case "$1" in
      image) if [ -e pulled ]; then echo '{"Cmd":null}'; else exit 1; fi ;;
      pull) touch pulled ;;
    esac
  `);
  const asking = `
    import { inspectedImage } from ${JSON.stringify(join(import.meta.dir, "..", "docker.ts"))};
    for (let i = 0; i < 2; i += 1) console.log(await inspectedImage("some:image", "{{json .Config}}"));
  `;
  const child = Bun.spawn([process.execPath, "-e", asking], {
    env: { ...process.env, PATH: fake.PATH },
    stderr: "pipe",
  });
  expect(await new Response(child.stdout).text()).toBe('{"Cmd":null}\n{"Cmd":null}\n');
  expect(await Bun.file(join(fake.folder, "asked")).text()).toBe(
    "image inspect\npull --quiet\nimage inspect\nimage inspect\n",
  );
});

// Kills a pull that gives up at the first refusal, one that never gives up, and one that asks again for an image that is not there.
test.each([
  ["refused twice", "toomanyrequests: Rate exceeded", 2, "held", 3],
  ["refused each time", "toomanyrequests: Rate exceeded", 9, "exited 1: toomanyrequests", 4],
  ["of an image that is not there", "manifest unknown", 1, "exited 1: manifest unknown", 1],
])("a pull %s", async (_, says, refusals, end, pulls) => {
  await using fake = await standIn(`
    case "$1" in
      image) if [ -e pulled ]; then echo held; else exit 1; fi ;;
      pull)
        echo pull >> asked
        if [ "$(wc -l < asked)" -le ${refusals} ]; then echo "${says}" >&2; exit 1; fi
        touch pulled ;;
    esac
  `);
  const asking = `
    import { inspectedImage } from ${JSON.stringify(join(import.meta.dir, "..", "docker.ts"))};
    console.log(await inspectedImage("some:image", "x", [0, 0, 0]).catch((error) => error.message));
  `;
  const child = Bun.spawn([process.execPath, "-e", asking], {
    env: { ...process.env, PATH: fake.PATH },
    stderr: "pipe",
  });
  expect(await new Response(child.stdout).text()).toContain(end);
  expect(await Bun.file(join(fake.folder, "asked")).text()).toBe("pull\n".repeat(pulls));
});
