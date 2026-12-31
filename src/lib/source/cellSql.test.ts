import { expect, test } from "vitest";
import { cellSql, columnType, keyOf, parseType } from "./cellSql";

/**
 * What these expressions make of a value is only known once the engine runs
 * them, which the contract does. What is held here is that a type is taken
 * apart correctly, and that each one is read as the right kind of cell.
 */

const cell = (type: string) => cellSql('"c"', parseType(type));

test("a type's name is read down to its parts", () => {
  const plain = (name: string) => ({ name, parts: [] });
  expect(parseType("BIGINT")).toEqual(plain("BIGINT"));
  expect(parseType("TIMESTAMP WITH TIME ZONE")).toEqual(plain("TIMESTAMP WITH TIME ZONE"));
  expect(parseType("DECIMAL(9,2)")).toEqual({ ...plain("DECIMAL"), precision: 9, scale: 2 });
  expect(parseType("ENUM('a)', 'it''s')")).toEqual(plain("ENUM"));
  expect(parseType("INTEGER[][3]")).toEqual({
    name: "LIST",
    parts: [{ name: "", type: { name: "LIST", parts: [{ name: "", type: plain("INTEGER") }] } }],
  });
  expect(parseType("MAP(VARCHAR, DATE)").parts.map((p) => p.type.name)).toEqual([
    "VARCHAR",
    "DATE",
  ]);
  const struct = parseType('STRUCT(x BIGINT, "a "" (b)" STRUCT(d DATE, n DECIMAL(4,1)), z DATE[])');
  expect(struct.parts.map((p) => p.name)).toEqual(["x", 'a " (b)', "z"]);
  expect(struct.parts[1].type.parts.map((p) => [p.name, p.type.name])).toEqual([
    ["d", "DATE"],
    ["n", "DECIMAL"],
  ]);
  expect(struct.parts[2].type.name).toBe("LIST");
});

test("whole numbers of every width are numbers, and a list of them is not", () => {
  for (const type of ["UTINYINT", "USMALLINT", "INTEGER", "UBIGINT", "HUGEINT", "DOUBLE"]) {
    expect(columnType(type)).toBe("number");
  }
  expect(columnType("BOOLEAN")).toBe("bool");
  for (const type of ["VARCHAR", "INTERVAL", "INTEGER[]", "DATE"]) {
    expect(columnType(type)).toBe("text");
  }
});

test("a value the engine has a type for becomes text or a number in the view", () => {
  for (const type of ["VARCHAR", "BIGINT", "BOOLEAN"]) expect(cell(type)).toBe('"c"');
  expect(cell("DATE")).toContain("strftime");
  expect(cell("TIMESTAMP_NS")).toContain("strftime");
  expect(cell("DECIMAL(9,2)")).toBe('CAST("c" AS DOUBLE)');
  // Every digit of a long id survives, where a double would round it.
  expect(cell("DECIMAL(38,0)")).toBe('CAST("c" AS HUGEINT)');
  // Anything else is at least readable, rather than an object nothing can show.
  expect(cell("UUID")).toBe('CAST("c" AS VARCHAR)');
  expect(cell('STRUCT("a""b" BIGINT)')).toContain('"c"."a""b"');
});

test("nothing asks for a function the engine would have to download", () => {
  const every = ["DATE[]", "MAP(VARCHAR, DOUBLE)", "STRUCT(t TIMESTAMP WITH TIME ZONE)", "BLOB"];
  for (const sql of [...every.map(cell), keyOf('"c"')]) {
    expect(sql).not.toMatch(/json|::|AT TIME ZONE/i);
  }
});
