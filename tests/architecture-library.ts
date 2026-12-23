/**
 * A lending library to judge: books, members and loans, in both of the ways a
 * program may name its tables. Each case writes one file against it and reads
 * back what the check found in that file.
 */
import { inspect } from "../architecture/inspect.ts";
import { type Judgement, lineOf } from "../architecture/findings.ts";
import { type Architecture, slashed, type Tables } from "../architecture/map.ts";
import { loadParser } from "../architecture/syntax.ts";
import type { Tree } from "./tree.ts";

const parser = await loadParser();

export const TSCONFIG = `{ "compilerOptions": { "paths": { "~/*": ["./src/*"] } } }`;

type Inspected = ReturnType<typeof inspect>;

export function judged(map: Architecture, tree: Tree): Inspected {
  const files: Tree = { "tsconfig.json": TSCONFIG, ...tree };
  const texts = new Map(Object.entries(files).map(([path, text]) => [slashed(path), text]));
  return inspect(parser, map, {
    files: Object.keys(files),
    read: (path) => {
      const text = texts.get(path);
      if (text === undefined) throw new Error(`the check read ${path}, which is not in the tree`);
      return text;
    },
  });
}

/** Every finding as the line that would list it, sorted. */
export const linesOf = ({ findings }: Judgement): string[] => findings.map(lineOf).toSorted();

const DRIZZLE_TABLES = `
import { mysqlTable, int, varchar } from "drizzle-orm/mysql-core";
export const books = mysqlTable("books", { id: int().primaryKey(), title: varchar({ length: 9 }) });
export const members = mysqlTable("members", { id: int().primaryKey(), name: varchar({ length: 9 }) });
export const loans = mysqlTable("loans", {
  id: int().primaryKey(),
  bookId: int().references(() => books.id),
  memberId: int().references(() => members.id),
});
`;
const DRIZZLE_RELATIONS = `
import { relations } from "drizzle-orm";
import { books, loans, members } from "./tables";
export const booksRelations = relations(books, ({ many }) => ({ loans: many(loans) }));
export const loansRelations = relations(loans, ({ one }) => ({
  book: one(books, { fields: [loans.bookId], references: [books.id] }),
  member: one(members, { fields: [loans.memberId], references: [members.id] }),
}));
`;
export const SCHEMA = `
model Book {
  id    Int    @id
  title String // the name on its back { not its author }
  loans Loan[]
}
model Member {
  id    Int    @id
  name  String
  loans Loan[]
  card  Card?
}
model Loan {
  id       Int    @id
  bookId   Int
  memberId Int
  book     Book   @relation(fields: [bookId], references: [id])
  member   Member @relation(fields: [memberId], references: [id])

  @@map("loan_rows")
}
model Card {
  id       Int    @id
  memberId Int    @unique
  member   Member @relation(fields: [memberId], references: [id])
}
model Note {
  id   Int    @id
  text String
}
`;

interface More {
  readonly tree?: Tree;
  readonly tables?: Tables;
}

/** What one file of another subject does with the library's tables, as `read books`, `write loans` or `unread run(books)`. */
export const seen = (reader: "drizzle" | "prisma", source: string, more?: More): string[] =>
  inspected(reader, source, more)
    .findings.filter(({ from }) => from === "src/desk/sample.ts")
    .map(({ rule, to }) => `${rule} ${to}`)
    .toSorted();

/** All that the check answers of that file beside the library. */
export function inspected(
  reader: "drizzle" | "prisma",
  source: string,
  more: More = {},
): Inspected {
  const tables =
    reader === "drizzle"
      ? ["books", "members", "loans"]
      : ["Book", "Member", "Loan", "Card", "Note"];
  const tree: Tree =
    reader === "drizzle"
      ? { "src/library/tables.ts": DRIZZLE_TABLES, "src/library/relations.ts": DRIZZLE_RELATIONS }
      : { "prisma/schema.prisma": SCHEMA, "src/library/names.ts": "export {};" };
  const judgement = judged(
    {
      subjects: {
        library: { title: "Library", paths: ["src/library/"], uses: [], tables, uncut: true },
        desk: { title: "Desk", paths: ["src/desk/"], uses: ["library"], uncut: true },
      },
      tables: more.tables ?? { reader },
    },
    { ...tree, ...more.tree, "src/desk/sample.ts": source },
  );
  if (judgement.errors.length > 0) throw new Error(JSON.stringify(judgement.errors));
  return judgement;
}
