/**
 * Builds the TanStack Start fixture app in `request-timing-start-app` with
 * Vite and the Start plugin, as `vite build` builds the template, and answers
 * where its server entry landed.
 *
 * The output goes into a scratch fixture, which lies in this checkout, so the
 * bundle's imports of `react` and the rest resolve from it. Start's build
 * reads its route manifest from the router generator, which writes a route
 * tree of its own; the app's routes are code, so the generator is pointed
 * at a folder of the same fixture holding only a root route, and what it writes
 * there is read by nothing.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { createBuilder } from "vite";

import { owning, scratch } from "./tree.ts";

const FIXTURE = join(import.meta.dir, "request-timing-start-app");

/** The built app, removed on disposal. `server` is the server entry's module. */
export async function builtStartFixture() {
  await using making = new AsyncDisposableStack();
  const { root: generated } = making.use(await scratch());
  const out = join(generated, "out");
  await mkdir(join(generated, "routes"));
  await writeFile(
    join(generated, "routes", "__root.ts"),
    'import { createRootRoute } from "@tanstack/react-router";\nexport const Route = createRootRoute();\n',
  );
  const builder = await createBuilder({
    root: FIXTURE,
    configFile: false,
    logLevel: "error",
    // `bun` is a runtime built-in with no package behind it, which the
    // bundler would otherwise fail on; the template's config says the same.
    build: { outDir: out, emptyOutDir: true, rolldownOptions: { external: ["bun"] } },
    plugins: [
      tanstackStart({
        router: {
          routesDirectory: join(generated, "routes"),
          generatedRouteTree: join(generated, "routeTree.gen.ts"),
        },
      }),
    ],
  });
  await builder.buildApp();
  return owning(making, { server: join(out, "server", "server.js") });
}
