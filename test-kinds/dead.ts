/** What in the settings names nothing, and so would switch its rule off in silence. */
import { DEPENDENCY_FIELDS, isObject } from "../.github/actions/_lib/gate.ts";
import { isSource, packageName } from "../architecture/imports.ts";
import { matcher, type PathPattern, type Target } from "../architecture/map.ts";
import { Unable } from "../architecture/syntax.ts";
import { messageOf } from "../errors.ts";
import type { Finding } from "./findings.ts";
import { type Fresh, KINDS } from "./names.ts";
import { SETTINGS, type Settings } from "./settings.ts";

export interface Sources {
  /** Every file git tracks. */
  readonly files: readonly string[];
  /** The text of a file, tracked or installed; none where there is none. */
  readonly read: (path: string) => string | undefined;
}

interface Tests {
  /** Every test file, a walk with them. */
  readonly all: readonly string[];
  readonly fresh: Fresh;
}

export function deadIn(
  { walks, places, old, never, slower }: Settings,
  { files, read }: Sources,
  { all, fresh }: Tests,
): Finding[] {
  const sources = files.filter(isSource);
  const isNamedBefore = matcher([...walks, ...places]);
  const others = all.filter((test) => !isNamedBefore(test));
  let installed: ReadonlySet<string> | undefined;
  const isMissing = (target: Target): boolean =>
    "file" in target
      ? !sources.some(matcher([target.file]))
      : !(
          OF_THE_RUNTIME.test(packageName(target.package)) ||
          (installed ??= packagesOf(files, read)).has(ownerOf(target.package))
        );
  return [
    ...unmatched(walks, all).map((each) => `\`${each}\` in \`walks\` matches no test file`),
    ...unmatched(old, others).map(
      (each) => `\`${each}\` in \`old\` matches no test file outside \`walks\` and \`places\``,
    ),
    ...KINDS.flatMap((kind) =>
      (never[kind] ?? []).flatMap((entry) => [
        ...(isMissing(entry)
          ? [
              "file" in entry
                ? `no source file git tracks matches \`${entry.file}\` in \`never.${kind}\``
                : `no package.json names \`${entry.package}\` in \`never.${kind}\``,
            ]
          : []),
        ...unmatched(entry.except, fresh[kind]).map(
          (each) =>
            `\`${each}\` in an \`except\` of \`never.${kind}\` matches no new test of that kind`,
        ),
      ]),
    ),
    ...slower.flatMap(({ file }) =>
      fresh.all.includes(file) ? [] : [`\`${file}\` in \`slower\` is no new test file`],
    ),
  ].map((why) => ({ rule: "settings", file: SETTINGS, why, fix: "correct it or take it out" }));
}

const unmatched = (patterns: readonly PathPattern[], among: readonly string[]): PathPattern[] =>
  patterns.filter((pattern) => !among.some(matcher([pattern])));

const OF_THE_RUNTIME = /^(?:node|bun)(?::|$)/;

/** The package a name or a path under it belongs to. */
const ownerOf = (name: string): string => name.split("/", name.startsWith("@") ? 2 : 1).join("/");

/** Every package a package.json of the repository names, and every scope one of them is in. */
function packagesOf(files: readonly string[], read: Sources["read"]): Set<string> {
  return new Set(
    files
      .filter((file) => /(?:^|\/)package\.json$/.test(file))
      .flatMap((file) => {
        let manifest: unknown;
        try {
          manifest = JSON.parse(read(file) ?? "");
        } catch (error) {
          throw new Unable(
            `${file} is not JSON, and \`never\` in ${SETTINGS} names a package it may hold: ${messageOf(error)}`,
            { cause: error },
          );
        }
        return DEPENDENCY_FIELDS.flatMap((field) => {
          const named = isObject(manifest) ? manifest[field] : undefined;
          return isObject(named)
            ? Object.keys(named).flatMap((name) =>
                name.startsWith("@") ? [name, name.slice(0, name.indexOf("/"))] : [name],
              )
            : [];
        });
      }),
  );
}
