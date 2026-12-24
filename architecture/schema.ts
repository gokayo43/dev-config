/** Prisma's schema as the check needs it: each model, its table and its relations, and what the types Prisma makes of a model are for. */
import { must } from "../narrowing.ts";
import { LIBRARIES, type Library, ON_MYSQL } from "./libraries.ts";
import { Unable } from "./syntax.ts";

/** A field of a model that leads to another. */
interface Relation {
  readonly model: string;
  readonly isList: boolean;
  /** Whether this side's row holds the key, so that `connect` changes this row alone. */
  readonly holdsKey: boolean;
}

export interface Model {
  readonly name: string;
  /** Its name in the database, from `@@map` where it gives one. */
  readonly table: string;
  readonly relations: ReadonlyMap<string, Relation>;
}

const BLOCK = /^[ \t]*(\w+)[ \t]+(\w+)[ \t]*\{[ \t]*$([\s\S]*?)^[ \t]*\}/gm;
/** A field with its type; `Unsupported("…")` names a type Prisma has none for. */
const FIELD = /^(\w+)\s+(\w+)(?:\("(?:[^"\\]|\\.)*"\))?(\[\]|\?)?(?:\s*(@.*))?$/;
/** A text in quotes, which may hold what looks like a comment, or a comment. */
const QUOTED_OR_COMMENT = /("(?:[^"\\\n]|\\.)*")|\/\/.*$|\/\*[\s\S]*?\*\//gm;

const plainOf = (text: string): string =>
  text.replaceAll("\r\n", "\n").replaceAll(QUOTED_OR_COMMENT, "$1");

interface Schema {
  /** The models, by name. */
  readonly models: ReadonlyMap<string, Model>;
  /** What reaches the database the datasource names as its provider; MySQL's where it is one no library names. */
  readonly library: Library;
}

export function readSchema(text: string): Schema {
  const plain = plainOf(text);
  const all = [...plain.matchAll(BLOCK)].map(([, kind = "", name = "", body = ""]) => ({
    kind,
    name,
    body,
  }));
  const blocks = all.filter(({ kind }) => kind === "model" || kind === "view");
  const provided = all
    .filter(({ kind }) => kind === "datasource")
    .map(({ body }) => /^\s*provider\s*=\s*"([^"]*)"/m.exec(body)?.[1] ?? "");
  const library =
    LIBRARIES.find(({ providers }) => provided.some((each) => providers.includes(each))) ??
    ON_MYSQL;
  const [lost] = plain.replaceAll(BLOCK, "").trim().split("\n");
  if (lost !== undefined && lost !== "") {
    throw new Unable(`Prisma's schema has a line this check does not understand: \`${lost}\``);
  }
  const known = new Set(blocks.map(({ name }) => name));
  const models = new Map(
    blocks.map(({ name, body }) => {
      const relations = new Map<string, Relation>();
      for (const line of joined(body)) {
        if (line === "" || line.startsWith("@@")) continue;
        const [, field, model, many, attributes = ""] = FIELD.exec(line) ?? [];
        if (field === undefined || model === undefined) {
          throw new Unable(
            `the model ${name} in Prisma's schema has a line this check does not understand: \`${line}\``,
          );
        }
        if (!known.has(model)) continue;
        const holdsKey = /@relation\([^)]*\bfields\s*:/.test(attributes);
        relations.set(field, { model, isList: many === "[]", holdsKey });
      }
      const table = /@@map\(\s*(?:name\s*:\s*)?"([^"]+)"/.exec(body)?.[1] ?? name;
      return [name, { name, table, relations }];
    }),
  );
  return { models, library };
}

/** The lines of a model, one that is written over several as one. */
function joined(body: string): string[] {
  const lines: string[] = [];
  let open = 0;
  for (const written of body.split("\n")) {
    const line = written.trim();
    if (open > 0) lines.push(`${must(lines.pop())} ${line}`);
    else lines.push(line);
    const bare = line.replaceAll(/"(?:[^"\\]|\\.)*"/g, "");
    open += bare.split(/[([]/).length - bare.split(/[)\]]/).length;
  }
  return lines;
}

/** What an object is for, by its place in a query or its declared type. */
type TypeKind =
  | "select"
  | "include"
  | "where"
  | "orderBy"
  | "data"
  /** The data of a change of many rows at once, which holds no relation. */
  | "columns"
  | "args"
  /** What is done to the rows of a relation: `create`, `connect` and the rest. */
  | "change"
  /** What the rows of a relation are held against: `some`, `is` and the rest. */
  | "filter";

/** What one of the types Prisma makes of a model is for. */
export interface PrismaType {
  readonly model: Model;
  readonly kind: TypeKind;
  /** Whether a value of it is a part of a query that a front may hand out. */
  readonly isPiece: boolean;
  /** For a `change`: whether the row that is written holds the relation's key. */
  readonly holdsKey?: boolean;
}

/** Each kind of type by what follows the model's name, the closest first. */
const KINDS: readonly (readonly [RegExp, TypeKind])[] = [
  [/^Select$/, "select"],
  [/^Include$/, "include"],
  [/^WhereInput$/, "where"],
  [/^OrderBy\w*Input$/, "orderBy"],
  [/^CountOutputTypeSelect$/, "select"],
  [/Args$/, "args"],
  [/RelationFilter$/, "filter"],
  [/^(?:Unchecked)?(?:Create|Update)\w*Nested\w*Input$/, "change"],
  // One change of a relation with the rows it is about: `{ where, data }`, `{ where, create }`.
  [
    /^(?:Unchecked)?(?:Upsert\w*|Create(?:OrConnect|Many\w*Envelope)\w*|Update\w*With(?!out)\w*)$/,
    "args",
  ],
  [/^(?:Unchecked)?(?:CreateMany\w*|UpdateMany(?:Mutation)?)Input$/, "columns"],
  [/^(?:Unchecked)?(?:Create|Update)\w*Input$/, "data"],
  [/^(?:Scalar)?Where\w*Input$/, "where"],
];
const PIECES = /^(?:Select|Include|WhereInput|OrderBy\w*Input)$/;

/** The model and the kind of one of Prisma's types, `LoanWhereInput`; none for a type that says neither. */
export function namedType(
  models: ReadonlyMap<string, Model>,
  name: string,
): PrismaType | undefined {
  for (let end = name.length - 1; end > 0; end -= 1) {
    const model = models.get(name.slice(0, end));
    const rest = name.slice(end);
    if (model === undefined) continue;
    // `Loan$membersArgs`, the arguments of one relation.
    const field = /^\$(\w+)Args$/.exec(rest)?.[1];
    const related = models.get(model.relations.get(field ?? "")?.model ?? "");
    if (related !== undefined) return { model: related, kind: "args", isPiece: false };
    const kind = KINDS.find(([pattern]) => pattern.test(rest))?.[1];
    if (kind === undefined) continue;
    const isPiece = PIECES.test(rest);
    if (kind !== "change") return { model, kind, isPiece };
    return { model, kind, isPiece, holdsKey: otherHoldsKey(models, model, rest) };
  }
  return undefined;
}

/** Whether the row that `…Without<Relation>…` changes a relation of holds its key, told from the relation's own end. */
function otherHoldsKey(models: ReadonlyMap<string, Model>, model: Model, rest: string): boolean {
  const written = /Without(\w+?)(?:Nested)?Input$/.exec(rest)?.[1] ?? "";
  const back = model.relations.get(written.charAt(0).toLowerCase() + written.slice(1));
  const other = models.get(back?.model ?? "");
  return (
    back?.holdsKey === false &&
    [...(other?.relations.values() ?? [])].some(
      (each) => each.model === model.name && each.holdsKey,
    )
  );
}
