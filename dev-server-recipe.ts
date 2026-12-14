/**
 * The types a repo writes its `dev-server.recipe.ts` against, and nothing else:
 * `import type { Recipe } from "@gokayo43/dev-config/dev-server"` is erased when
 * the recipe runs, so the recipe needs nothing of this package at run time, and
 * this module has no value a recipe could import by mistake.
 */

/** What a recipe's `env` is handed. */
export interface RecipeContext {
  /** A directory of this boot's own, mode 0700, emptied at every `up`. */
  readonly stateDir: string;
  /** 32 random bytes as hex, made for this boot: the same value for the same name within one boot. */
  readonly secret: (name: string) => string;
}

/** How a repo's app is started, as `dev-server.recipe.ts` at its root exports it by default. */
export interface Recipe {
  /** A command line that starts the app. It must bind `$PORT` on `$HOST`. */
  readonly serve: string;
  /** Command lines run in order before `serve`, each to completion; a failing one fails the boot. */
  readonly prepare?: readonly string[];
  /** A Postgres of this boot's own, from an image pinned by digest. */
  readonly database?: { readonly image: string };
  /**
   * The extra variables the app needs, as a plain object of strings. A name the
   * tool sets or passes through is refused, and so is a value the values file
   * could not hand back unchanged.
   */
  readonly env?: (context: RecipeContext) => Readonly<Record<string, string>>;
}
