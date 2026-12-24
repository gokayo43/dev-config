/** The line a refusal is printed as, which the architecture check and `test-kinds` share. */
import { expect, test } from "bun:test";
import { problemOf } from "../architecture/findings.ts";

const refused = {
  rule: "reach",
  file: "tests/price.test.ts",
  why: "it opens the database",
  fix: "break the chain",
};

test("a refusal names its rule, its file and what that reaches, and starts each sentence with a capital", () => {
  expect(problemOf({ ...refused, line: 2, to: "mysql2" })).toEqual({
    file: "tests/price.test.ts",
    line: 2,
    message: "reach: tests/price.test.ts -> mysql2. It opens the database. Break the chain.",
  });
});

test("a refusal of a whole file has no line and points at nothing", () => {
  expect(problemOf(refused)).toStrictEqual({
    file: "tests/price.test.ts",
    message: "reach: tests/price.test.ts. It opens the database. Break the chain.",
  });
});
