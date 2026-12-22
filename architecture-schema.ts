/** Prisma's schema as the check needs it: each model, its table, and its relations. */

/** A field of a model that leads to another. */
export interface Relation {
  readonly model: string;
  /** Whether this side's row holds the key, so that `connect` changes this row alone. */
  readonly holdsKey: boolean;
}

export interface Model {
  readonly name: string;
  /** Its name in the database, from `@@map` where it gives one. */
  readonly table: string;
  readonly relations: ReadonlyMap<string, Relation>;
}

const BLOCK = /^[ \t]*(?:model|view)[ \t]+(\w+)[ \t]*\{[ \t]*$([\s\S]*?)^[ \t]*\}/gm;
const FIELD = /^[ \t]*(\w+)[ \t]+(\w+)(?:\[\]|\?)?(?:[ \t]+(\S.*))?$/gm;
const COMMENT = /^([^"\n]*(?:"(?:[^"\\\n]|\\.)*"[^"\n]*)*?)\/\/.*$/gm;

/** The models of a schema, by name. */
export function readSchema(text: string): Map<string, Model> {
  const blocks = [...text.replaceAll("\r\n", "\n").replaceAll(COMMENT, "$1").matchAll(BLOCK)].map(
    ([, name = "", body = ""]) => ({ name, body }),
  );
  const known = new Set(blocks.map(({ name }) => name));
  return new Map(
    blocks.map(({ name, body }) => {
      const relations = new Map<string, Relation>();
      for (const [, field = "", model = "", attributes = ""] of body.matchAll(FIELD)) {
        if (!known.has(model)) continue;
        relations.set(field, { model, holdsKey: /@relation\([^)]*\bfields\s*:/.test(attributes) });
      }
      const table = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(body)?.[1] ?? name;
      return [name, { name, table, relations }];
    }),
  );
}
