import { expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import { materialise } from "./tree.ts";

const REPO = dirname(import.meta.dir);

// knip reads `.oxlintrc.json` only in a repo that lists `oxlint`, which the
// contract refuses. The likeliest wrong implementation leaves knip to that
// default, and it then reports the plugin and its dependency as unused.
test("a repo's own lint plugin is in use, with what it imports", async () => {
  await using repo = await materialise({
    "package.json": JSON.stringify({
      name: "a-repo",
      type: "module",
      devDependencies: { "@gokayo43/dev-config": "1.0.0", "@oxlint/plugins": "1.0.0" },
    }),
    "knip.ts":
      'import { base } from "@gokayo43/dev-config/knip.base.ts";\nexport default { ...base, entry: ["src/main.ts"], project: ["**/*.{js,ts}"] };\n',
    ".oxlintrc.json": '{ "jsPlugins": [{ "name": "house", "specifier": "./lint/plugin.js" }] }',
    "lint/plugin.js":
      'import { rule } from "./rule.js";\nexport default { meta: { name: "house" }, rules: { rule } };\n',
    "lint/rule.js":
      '/** @import { Rule } from "@oxlint/plugins" */\n/** @type {Rule} */\nexport const rule = { create: () => ({}) };\n',
    "src/main.ts": "export {};\n",
    ".gitignore": "node_modules\n",
  });
  await mkdir(join(repo.root, "node_modules/@gokayo43"), { recursive: true });
  await mkdir(join(repo.root, "node_modules/@oxlint"));
  await symlink(REPO, join(repo.root, "node_modules/@gokayo43/dev-config"));
  await symlink(
    join(REPO, "node_modules/@oxlint/plugins"),
    join(repo.root, "node_modules/@oxlint/plugins"),
  );
  const knip = Bun.spawn([process.execPath, join(REPO, "node_modules/knip/bin/knip-bun.js")], {
    cwd: repo.root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const said = await Promise.all([
    new Response(knip.stdout).text(),
    new Response(knip.stderr).text(),
  ]);
  expect(said.join("")).toBe("");
  expect(await knip.exited).toBe(0);
});
