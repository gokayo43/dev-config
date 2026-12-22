/**
 * A process that asks for the copy named `argv[3]` in the folder `argv[2]`, for
 * `kept-copies.test.ts`. It says `made` where it had to make it, once it has
 * filled its file with `argv[4]`, and stops there for good where `argv[5]` is
 * `stop`. Otherwise it says what the copy it was handed holds, and ends.
 */
import { readFile, writeFile } from "node:fs/promises";

import { heldCopy } from "../kept-copies.ts";

const [folder = "", name = "", text = "", stop = ""] = process.argv.slice(2);

await using copy = await heldCopy({ folder, what: "x", name: async () => name }, async (path) => {
  await writeFile(path, text);
  process.stdout.write("made\n");
  // Stdin, because a bare pending promise lets the process end, and so that it ends with the suite.
  if (stop === "stop") await Bun.stdin.text();
});
process.stdout.write(`${await readFile(copy.path, "utf8")}\n`);
