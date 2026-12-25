import { spyOn } from "bun:test";

/** What this process prints through `console.log`, kept instead of printed until disposed. */
export function capturedLog(): { readonly lines: readonly string[] } & Disposable {
  const lines: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  });
  return { lines, [Symbol.dispose]: () => spy.mockRestore() };
}
