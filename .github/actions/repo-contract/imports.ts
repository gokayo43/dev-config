/**
 * The specifiers the file at `path` imports, or `undefined` where it will not
 * parse, since what it imports is then unknown rather than "nothing". Asked of Bun's own
 * parser rather than of the file's bytes: a specifier in a comment or a string
 * is no import, and a type-only import is erased and runs nothing.
 * `scanImports` and never `scan`, which evaluates the Bun macros a file
 * imports, running code from the tree under review inside the gate (probed,
 * bun 1.4.4).
 */
export async function importsOf(path: string): Promise<readonly string[] | undefined> {
  const text = await Bun.file(path).text();
  const loader = /\.[cm]?ts$/.test(path) ? "ts" : "tsx";
  try {
    return new Bun.Transpiler({ loader }).scanImports(text).map((found) => found.path);
  } catch {
    return undefined;
  }
}
