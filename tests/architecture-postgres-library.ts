/** A library on Postgres for the tests: the desk owns `stamps` and `Books`, and the library keeps `books`, `loans` and `members` to itself. */
import type { Architecture } from "../architecture/map.ts";
import { judged, linesOf } from "./architecture-library.ts";
import type { Tree } from "./tree.ts";

const MAP: Architecture = {
  tables: { reader: "drizzle" },
  subjects: {
    library: {
      title: "Library",
      paths: ["src/library/"],
      uses: [],
      tables: ["books", "loans", "members"],
      uncut: true,
    },
    desk: {
      title: "Desk",
      paths: ["src/desk/"],
      uses: ["library"],
      tables: ["stamps", "Books"],
      uncut: true,
    },
  },
};

export const PROGRAM: Tree = {
  "src/library/tables.ts": `
import { integer, pgTable, text } from "drizzle-orm/pg-core";
export const books = pgTable("books", { id: integer().primaryKey(), title: text() });
export const members = pgTable("members", { id: integer().primaryKey() }).enableRLS();
export const loans = pgTable.withRLS("loans", { id: integer().primaryKey(), book: integer().references(() => books.id) });
`,
  "src/library/relations.ts": `
import { relations } from "drizzle-orm";
import { books, loans } from "./tables";
export const booksRelations = relations(books, ({ many }) => ({ loans: many(loans) }));
`,
  "src/desk/tables.ts": `
import { integer, pgTable, text } from "drizzle-orm/pg-core";
export const stamps = pgTable("stamps", { id: integer().primaryKey(), at: text() });
export const Books = pgTable("Books", { id: integer().primaryKey() });
`,
};

export const IMPORTS = `
import { sql, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { books, loans, members } from "~/library/tables";
import { Books, stamps } from "./tables";
`;

export const FILE = "src/desk/sample.ts";

/** What one more file of the desk is refused for doing with a table, as `write books`; that it imports the library's is refused beside it. */
export function refused(source: string, more: Tree = {}): string[] {
  const judgement = judged(MAP, { ...PROGRAM, ...more, [FILE]: source });
  if (judgement.errors.length > 0) throw new Error(JSON.stringify(judgement.errors));
  return linesOf(judgement)
    .filter((line) => !line.startsWith("import "))
    .map((line) => line.replace(`${FILE} -> `, ""));
}

export const q = (text: string): string => JSON.stringify(text);
