/**
 * What Postgres's own parser finds in a text: the tables each statement names
 * and whether it changes them, told from the parser's tree alone. The check's
 * reader is held against it.
 */
import { parse } from "libpg-query";

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- the parser's tree is walked by its keys, whatever node holds them
type Tree = Readonly<Record<string, unknown>>;

const isTree = (value: unknown): value is Tree =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const treesIn = (value: unknown): readonly Tree[] =>
  Array.isArray(value) ? value.filter(isTree) : [];

/** Under which keys of each kind of node a table stands that is changed. */
const CHANGED: Readonly<Record<string, readonly string[]>> = {
  InsertStmt: ["relation"],
  UpdateStmt: ["relation"],
  DeleteStmt: ["relation"],
  MergeStmt: ["relation"],
  TruncateStmt: ["relations"],
  CreateStmt: ["relation"],
  IntoClause: ["rel"],
  IndexStmt: ["relation"],
  AlterTableStmt: ["relation"],
  AlterTableCmd: ["def"],
  PartitionCmd: ["name"],
  RenameStmt: ["relation"],
};

function changedBy(kind: string, node: Tree): readonly string[] {
  if (kind === "CopyStmt") return node["is_from"] === true ? ["relation"] : [];
  // A partition changes the table it is made a part of.
  if (kind === "CreateStmt" && "partbound" in node) return ["relation", "inhRelations"];
  return CHANGED[kind] ?? [];
}

/** The tables a DROP or a RENAME names where no node for a table stands. */
function namedBy(kind: string, node: Tree): readonly unknown[] {
  if (kind === "RenameStmt" && node["renameType"] === "OBJECT_TABLE") return [node["newname"]];
  if (kind !== "DropStmt" || !/^OBJECT_(?:FOREIGN_)?TABLE$/.test(String(node["removeType"]))) {
    return [];
  }
  return treesIn(node["objects"]).map(({ List }) => {
    const last = isTree(List) ? treesIn(List["items"]).at(-1)?.["String"] : undefined;
    return isTree(last) ? last["sval"] : undefined;
  });
}

/** The server's own schemas, whose tables go by their whole name. */
const SERVER: ReadonlySet<unknown> = new Set(["information_schema", "pg_catalog", "pg_toast"]);

/** Each table a text names, as `read books` and `write loans`, sorted; it throws where Postgres refuses the text. */
export async function tablesIn(text: string): Promise<string[]> {
  const found = new Set<string>();

  const table = (node: Tree, hidden: ReadonlySet<unknown>, isChanged: boolean): void => {
    const { schemaname, relname } = node;
    if (!isChanged && schemaname === undefined && hidden.has(relname)) return;
    const name = SERVER.has(schemaname) ? `${String(schemaname)}.${String(relname)}` : relname;
    found.add(`${isChanged ? "write" : "read"} ${String(name)}`);
  };

  const visit = (
    value: unknown,
    hidden: ReadonlySet<unknown>,
    { kind = "", isChanged = false } = {},
  ): void => {
    if (Array.isArray(value)) for (const each of value) visit(each, hidden, { kind, isChanged });
    if (!isTree(value)) return;
    if ("relname" in value) {
      table(value, hidden, isChanged);
      return;
    }
    for (const name of namedBy(kind, value)) found.add(`write ${String(name)}`);
    const names = declared(value["withClause"], hidden);
    const changed = changedBy(kind, value);
    for (const [key, each] of Object.entries(value)) {
      // The tables a lock names are named by its statement, and a foreign key's is neither read nor changed.
      if (["withClause", "LockingClause", "pktable"].includes(key)) continue;
      const isInto = key === "into" || key === "intoClause";
      visit(each, names, {
        kind: isInto ? "IntoClause" : key,
        isChanged: key === "RangeVar" ? isChanged : changed.includes(key),
      });
    }
  };

  /** Visits what a WITH holds; the names that stand for its queries in the statement after it. */
  const declared = (clause: unknown, hidden: ReadonlySet<unknown>): ReadonlySet<unknown> => {
    if (!isTree(clause)) return hidden;
    const names = new Set(hidden);
    const queries = treesIn(clause["ctes"])
      .map(({ CommonTableExpr }) => CommonTableExpr)
      .filter(isTree);
    if (clause["recursive"] === true) for (const { ctename } of queries) names.add(ctename);
    for (const { ctename, ctequery } of queries) {
      visit(ctequery, new Set(names));
      names.add(ctename);
    }
    return names;
  };

  visit((await parse(text)).stmts, new Set());
  return [...found].toSorted();
}
