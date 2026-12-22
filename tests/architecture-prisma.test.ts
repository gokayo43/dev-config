/**
 * What the check sees of a Prisma program's models: one sample for each form
 * an operation, a nested write or a nested read is written in, with what it
 * holds counted by hand.
 */
import { describe, expect, test } from "bun:test";

import { SCHEMA, seen } from "./architecture-library.ts";

const PRISMA = `import { Prisma, PrismaClient } from "@prisma/client"; const prisma = new PrismaClient();\n`;
const WRITES =
  "create createMany createManyAndReturn update updateMany updateManyAndReturn upsert delete deleteMany";
const READS =
  "findUnique findUniqueOrThrow findFirst findFirstOrThrow findMany count aggregate groupBy";

// Each row is one written form; the wrong implementation it kills is a reader
// that does not know the form and says nothing.
describe("a Prisma sample", () => {
  test.each(WRITES.split(" "))("%s writes", (method) => {
    expect(seen("prisma", `${PRISMA} prisma.book.${method}({});`)).toEqual(["write Book"]);
  });
  test.each(READS.split(" "))("%s reads", (method) => {
    expect(seen("prisma", `${PRISMA} prisma.book.${method}({});`)).toEqual(["read Book"]);
  });

  test.each<[string, string, string[]]>([
    [
      "a transaction",
      "prisma.$transaction(async (tx) => { await tx.loan.delete({}); });",
      ["write Loan"],
    ],
    [
      "any receiver",
      "class Desk { run() { return this.store.db.book.create({}); } }",
      ["write Book"],
    ],
    [
      "a transaction under any name",
      "prisma.$transaction(async (work) => { await save(work.loan); await work[name].delete({}); });",
      ["unread work.loan", "unread work[name].delete"],
    ],
    [
      "a transaction taken apart",
      "prisma.$transaction(async ({ loan }) => loan.create({}));",
      ["write Loan"],
    ],
    [
      "a client under a name of its own",
      "const desk = new PrismaClient(); sweep(desk.book); desk[name].delete({});",
      ["unread desk.book", "unread desk[name].delete"],
    ],
    [
      "a client a class is given",
      "class Desk { constructor(private database: any) {} run() { return save(this.database.loan); } }",
      ["unread this.database.loan"],
    ],
    ["a name that may change", "let shelf = prisma.loan; shelf.create({});", ["write Loan"]],
    [
      "each of a list of them",
      "[prisma.loan].map((each) => each.update({}));",
      ["unread prisma.loan"],
    ],
    [
      "the row another answers with",
      "prisma.book.findUnique({ where: { id: 1 } }).loans({ include: { member: true } });",
      ["read Book", "read Loan", "read Member"],
    ],
    [
      "a client with code put between",
      "prisma.$extends({ query: { loan: { create: ({ args, query }) => query(args) } } });",
      ["unread $extends({ query: { loan: { create: () => … } } })"],
    ],
    [
      "a client a package extends",
      'import { traced } from "traces"; prisma.$extends(traced()).book.create({});',
      ["write Book"],
    ],
    ["keys in quotes", 'prisma["book"]["create"]({});', ["write Book"]],
    ["a constant", "const books = prisma.book; books.create({});", ["write Book"]],
    ["taken apart", "const { book } = prisma; book.create({});", ["write Book"]],
    ["another library's names", "cache.delete(key); list.count(); Object.groupBy(list, by);", []],
    ["a name given out of itself", "let page; page = page.next();", []],
    [
      "names and keys given out of each other",
      `let a = b; let b = c.a; let c = a.b; const f = (x) => c = x; f(b); c = a.a;
      Object.assign(c, db.execute(c)); b.a = b ?? c; b = () => b; c = c.$extends(c);`,
      ["unread $extends(c)", "unread c"],
    ],
    ["handed on", "run(prisma.book);", ["unread prisma.book"]],
    ["a constant handed on", "const books = prisma.book; run(books);", ["unread books"]],
    ["chosen by name", "const f = (tx, name) => tx[name].update({});", ["unread tx[name].update"]],
    ["chosen by name and handed on", "const f = (tx, name) => run(tx[name]);", ["unread tx[name]"]],
    ["a method chosen by name", "const f = (m) => prisma.book[m]({});", ["unread prisma.book[m]"]],
    ["a method handed on", "list.map(prisma.book.create);", ["unread prisma.book.create"]],
    ["a delegate the text does not say", "const f = (d) => d.findMany();", ["unread d.findMany"]],
  ])("an operation on %s", (_, source, expected) => {
    expect(seen("prisma", PRISMA + source)).toEqual(expected);
  });

  test.each<[string, string, string[]]>([
    ["create", "data: { loans: { create: { id: 1 } } }", ["write Loan"]],
    ["createMany", "data: { loans: { createMany: { data: [] } } }", ["write Loan"]],
    [
      "update, delete and set",
      "data: { loans: { update: {}, delete: {}, set: [] } }",
      ["write Loan"],
    ],
    [
      "two deep",
      "data: { loans: { create: { member: { create: { name: '' } } } } }",
      ["write Loan", "write Member"],
    ],
    [
      "in a list",
      "data: { loans: { create: [{ member: { create: {} } }] } }",
      ["write Loan", "write Member"],
    ],
    [
      "from map",
      "data: { loans: { create: rows.map((id) => ({ member: { create: { id } } })) } }",
      ["write Loan", "write Member"],
    ],
    [
      "connect on the side without the key",
      "data: { loans: { connect: { id: 1 } } }",
      ["write Loan"],
    ],
    ["a condition", "data: { loans: late ? { create: {} } : undefined }", ["write Loan"]],
    [
      "connectOrCreate",
      "data: { loans: { connectOrCreate: { where: {}, create: { member: { create: {} } } } } }",
      ["write Loan", "write Member"],
    ],
  ])("a nested %s writes the related model", (_, data, expected) => {
    expect(seen("prisma", `${PRISMA} prisma.book.update({ ${data} });`)).toEqual(
      [...expected, "write Book"].toSorted(),
    );
  });

  test("connect and disconnect on the side that holds the key write that side alone", () => {
    const source =
      "prisma.loan.update({ data: { book: { connect: { id: 1 } }, member: { disconnect: true } } });";
    expect(seen("prisma", PRISMA + source)).toEqual(["write Loan"]);
  });

  test("both halves of an upsert are read", () => {
    const source =
      "prisma.member.upsert({ create: { loans: { create: {} } }, update: { card: { delete: true } } });";
    expect(seen("prisma", PRISMA + source)).toEqual(["write Card", "write Loan", "write Member"]);
  });

  test.each<[string, string, string[]]>([
    ["include", "include: { loans: true }", ["read Loan"]],
    ["include, switched off", "include: { loans: false }", []],
    [
      "select, two deep",
      "select: { loans: { select: { member: { select: { name: true } } } } }",
      ["read Loan", "read Member"],
    ],
    ["where", "where: { loans: { some: { member: { name: '' } } } }", ["read Loan", "read Member"]],
    ["where, under OR", "where: { OR: [{ loans: { none: {} } }] }", ["read Loan"]],
    ["orderBy", "orderBy: { loans: { _count: 'desc' } }", ["read Loan"]],
    ["_count", "select: { _count: { select: { loans: true } } }", ["read Loan"]],
    ["_count of everything", "select: { _count: true }", ["read Loan"]],
    ["a spread", "where: { ...{ loans: { some: {} } } }", ["read Loan"]],
    ["a column's name chosen as it runs", "where: { [column]: { contains: 'a' } }", []],
    [
      "a relation's name chosen as it runs",
      "include: { [name]: true }",
      ["unread include: [name]: true"],
    ],
  ])("a nested read in %s", (_, args, expected) => {
    expect(seen("prisma", `${PRISMA} prisma.book.findMany({ ${args} });`)).toEqual(
      ["read Book", ...expected].toSorted(),
    );
  });

  test.each<[string, string, string[]]>([
    [
      "built up a key at a time",
      "const where: Prisma.BookWhereInput = {}; where.loans = { some: {} }; prisma.book.findMany({ where });",
      ["read Book", "read Loan"],
    ],
    [
      "pushed to a list",
      "const any = []; any.push({ loans: { some: {} } }); prisma.book.findMany({ where: { OR: any } });",
      ["read Book", "read Loan"],
    ],
    [
      "given a type where it is written",
      "export const by = { loans: { some: {} } } satisfies Prisma.BookWhereInput;",
      ["read Loan"],
    ],
    [
      "answered by a function with a type",
      "const by = (): Prisma.BookWhereInput => ({ loans: { some: {} } });",
      ["read Loan"],
    ],
    [
      "given to a function whose parameter has the type",
      "const find = (where: Prisma.BookWhereInput) => prisma.book.findMany({ where }); find({ loans: { some: {} } });",
      ["read Book", "read Loan"],
    ],
    [
      "in a constant given to a function whose parameter has the type",
      "const find = (where: Prisma.BookWhereInput) => prisma.book.findMany({ where }); const by = { loans: { some: {} } }; find(by);",
      ["read Book", "read Loan"],
    ],
    [
      "answered by a call and given to a function whose parameter has the type",
      "const save = (data: Prisma.BookUpdateInput) => prisma.book.update({ data }); const data = () => ({ loans: { create: {} } }); save(data());",
      ["write Book", "write Loan"],
    ],
    [
      "out of sight and given to a function whose parameter has the type",
      "const find = (where: Prisma.BookWhereInput) => prisma.book.findMany({ where }); const f = (by) => find(by);",
      ["read Book", "unread where: by"],
    ],
    [
      "given to a method whose parameter has the type",
      "class Desk { save(data: Prisma.BookUpdateInput) { return prisma.book.update({ data }); } } new Desk().save({ loans: { create: {} } });",
      ["write Book", "write Loan"],
    ],
    [
      "of the type of a nested write",
      "const each: Prisma.BookUpdateManyWithWhereWithoutLoansInput = { where: {}, data: { loans: { create: {} } } };",
      ["write Loan"],
    ],
    [
      "made of two that spread each other",
      "const a = { ...b }; const b = { ...a, include: { loans: true } }; prisma.book.findMany(a);",
      ["read Book", "read Loan"],
    ],
    [
      "of a type with another name",
      "type By = Prisma.BookWhereInput; const by: By = { loans: { some: {} } };",
      ["read Loan"],
    ],
    [
      "out of sight",
      "const f = (where) => prisma.book.findMany({ where });",
      ["read Book", "unread where: where"],
    ],
    [
      "out of sight, with a type that holds no relation",
      "const f = (where: { title: string }) => prisma.book.findMany({ where });",
      ["read Book"],
    ],
    [
      "out of sight, with a type that holds one",
      "const f = (where: { loans: object }) => prisma.book.findMany({ where });",
      ["read Book", "unread where: where"],
    ],
    [
      "data out of sight",
      "const f = (data) => prisma.book.create({ data });",
      ["unread data: data", "write Book"],
    ],
    [
      "with a key chosen as it runs",
      "prisma.book.update({ data: { [key]: { create: {} } } });",
      ["unread data: [key]: { create: {} }", "write Book"],
    ],
  ])("an object %s", (_, source, expected) => {
    expect(seen("prisma", PRISMA + source)).toEqual(expected);
  });

  test.each<[string, string, string[]]>([
    [
      "$queryRaw",
      "prisma.$queryRaw`SELECT 1 FROM Book JOIN loan_rows`;",
      ["read Book", "read Loan"],
    ],
    ["$executeRaw", "prisma.$executeRaw`DELETE FROM loan_rows`;", ["write Loan"]],
    ["$executeRawUnsafe", 'prisma.$executeRawUnsafe("DELETE FROM loan_rows");', ["write Loan"]],
    [
      "$queryRawUnsafe of what the text does not say",
      "const f = (q) => prisma.$queryRawUnsafe(q);",
      ["unread q"],
    ],
    [
      "Prisma.sql in another",
      "const late = Prisma.sql`JOIN loan_rows`; prisma.$queryRaw`SELECT 1 FROM Book ${late}`;",
      ["read Book", "read Loan"],
    ],
    ["Prisma.raw", 'prisma.$queryRaw`SELECT 1 FROM ${Prisma.raw("Book")}`;', ["read Book"]],
    [
      "a model by the name it has in no database",
      "prisma.$queryRaw`SELECT 1 FROM Loan`;",
      ["unread Loan"],
    ],
  ])("SQL in %s", (_, source, expected) => {
    expect(seen("prisma", PRISMA + source)).toEqual(expected);
  });

  // The schema's own words around a relation, which changes nothing of what a query reads by it.
  test.each([
    ["with a comment after it", "loans Loan[] // the ones that are out"],
    ["with a comment of many lines", "/* the ones\n  that are out */ loans Loan[]"],
    ["with a space after it", "loans Loan[]  "],
    ["described above it", "/// The loans { of a book }\n  loans Loan[]"],
    ["on several lines", 'loans Loan[] @relation(\n    "loans"\n  )'],
    ["beside a field called model", "model String\n  loans Loan[]"],
  ])("a relation %s", (_, field) => {
    const tree = { "prisma/schema.prisma": SCHEMA.replace("loans Loan[]", field) };
    const source = `${PRISMA} prisma.book.findMany({ include: { loans: true } });`;
    expect(seen("prisma", source, { tree })).toEqual(["read Book", "read Loan"]);
  });

  test.each([
    ["in a model", SCHEMA.replace("loans Loan[]", "loans: Loan[]"), "loans: Loan[]"],
    ["outside one", `${SCHEMA}\nmodel Shelf\n`, "model Shelf"],
  ])("a line of the schema that is none, %s", (_, schema, line) => {
    const tree = { "prisma/schema.prisma": schema };
    expect(() => seen("prisma", PRISMA, { tree })).toThrow(line);
  });

  test("a helper is handed a delegate", () => {
    const helpers = [{ name: "sweep", table: { argument: 1 }, does: "write" }] as const;
    expect(
      seen("prisma", `${PRISMA} sweep(prisma.loan);`, { tables: { reader: "prisma", helpers } }),
    ).toEqual(["write Loan"]);
  });
});
