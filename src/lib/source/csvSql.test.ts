/**
 * The statements that read delimited text. What they answer is held to by
 * textContract.ts against the engine; this is that nothing of a file's own gets
 * into them unquoted.
 */
import { expect, test } from "vitest";
import {
  asWritten,
  countKinds,
  createTextView,
  readCounts,
  tallyOf,
  writtenColumns,
  type TextTable,
} from "./csvSql";
import { settleColumn } from "../infer";

const names = ["source", 'a "b"', "w"];
const table: TextTable = {
  fileName: "it's.csv",
  layout: { names, delimiter: "'", spaced: false, skip: 3 },
  columns: names.map((name, i) => ({ name, id: i < 2, untidy: false, dropFloat: false })),
  quoted: true,
  hasBlankRows: false,
};

test("what a file brings with it is quoted, and its names only name columns", () => {
  const count = countKinds(table).sql;
  expect(count).toContain("read_csv('it''s.csv', auto_detect = false, header = false, skip = 3,");
  expect(count).toContain("delim = ''''");
  expect(count).not.toContain("source");

  const tallies = names.map(() => tallyOf(readCounts("{2=4}"), "'"));
  const readings = tallies.map((tally, i) => settleColumn(tally, { id: i < 2, delimiter: "'" }));
  const view = createTextView('Ed"ges', table, readings, tallies);
  expect(view.sql.startsWith('CREATE OR REPLACE VIEW "Ed""ges" AS SELECT c0 AS "source"')).toBe(
    true,
  );
  expect(view.sql).toContain('c1 AS "a ""b"""');
});

test("rows come out with their numbers as written, under names of their own", () => {
  const taken = ["source", "written 1"];
  const columns = taken.map((name) => ({ name, id: false, untidy: false, dropFloat: false }));
  const [words, numbers] = ["{15=4}", "{2=4}"].map((counts) => tallyOf(readCounts(counts), ","));
  const readings = [words, numbers].map((tally) => settleColumn(tally, { delimiter: "," }));
  const written = writtenColumns(columns, readings);
  expect(written.map((column) => column.written)).toEqual(["source", "written 1_1"]);
  expect(asWritten({ sql: "SELECT * FROM v LIMIT ?", params: [5] }, written)).toEqual({
    sql: 'SELECT "source" AS "source", "written 1_1" AS "written 1" FROM (SELECT * FROM v LIMIT ?)',
    params: [5],
  });
});

test("rows with nothing in them are looked for only where there are some", () => {
  expect(countKinds(table).sql).not.toContain("WHERE NOT");
  expect(countKinds({ ...table, hasBlankRows: true }).sql).toContain("WHERE NOT");
});

test("a histogram reads back as the counts it was made of", () => {
  const counts = readCounts("{0=2, 1=3000000, 15=1}");
  expect([counts[0], counts[1], counts[2], counts[15]]).toEqual([2, 3_000_000, 0, 1]);
  expect(readCounts(null).every((count) => count === 0)).toBe(true);
  // Three million ids and one word: text, whatever the first ones look like.
  expect(settleColumn(tallyOf(counts, ","), { id: true, delimiter: "," }).type).toBe("text");
  expect(settleColumn(tallyOf(counts, ","), { delimiter: "," }).type).toBe("number");
});
