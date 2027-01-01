/**
 * The rule that decides what a column of text holds. Whether two nodes stay
 * two nodes comes down to this, so the ids are tried much harder than the rest.
 */
import { describe, expect, test } from "vitest";
import type { CellValue } from "../types";
import { cellToId } from "./cells";
import { isIdName, readColumn, type ColumnContext } from "./infer";

const reading = (values: CellValue[], context?: ColumnContext) => {
  const { type, read } = readColumn(values, context);
  return { type, cells: values.map(read) };
};

const ID = { id: true };

describe("ids", () => {
  test("small whole numbers read as numbers", () => {
    expect(reading(["0", "1", "42", "-7"], ID)).toEqual({ type: "number", cells: [0, 1, 42, -7] });
  });

  test.each([
    ["leading zeros", ["00042", "42"]],
    ["integers past 2^53", ["1234567890123456789", "1234567890123456788"]],
    ["the first integers a double cannot tell apart", ["9007199254740992", "9007199254740993"]],
    ["exponents", ["1e5", "100000"]],
    ["signed exponents", ["1e+05", "100000"]],
    ["trailing zeros", ["1.1", "1.10"]],
    ["floats beside whole numbers", ["1", "1.0"]],
    ["plus signs", ["+5", "5"]],
    ["hexadecimal", ["0x10", "16"]],
    ["a bare decimal point", [".5", "0.5"]],
    ["negative zero", ["-0", "0"]],
    ["decimal commas", ["0,8", "0.8"]],
    ["grouping", ["1,234.50", "1234.5"]],
    ["percentages", ["50%", "0.5"]],
    ["truth values", ["TRUE", "true"]],
    ["ranges that look like dates", ["1-2", "2024-01-15"]],
  ])("%s stay as they were written", (_, values) => {
    expect(reading(values, { id: true, delimiter: ";" })).toEqual({ type: "text", cells: values });
  });

  test("one odd id anywhere in the column keeps the whole column as text", () => {
    const values = Array.from({ length: 5000 }, (_, i) => String(i));
    expect(reading(values, ID).type).toBe("number");
    values[4999] = "0042";
    expect(reading(values, ID)).toEqual({ type: "text", cells: values });
  });

  test("a word among the numbers makes a column of names, not of numbers", () => {
    const values = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "hub"];
    expect(reading(values, ID)).toEqual({ type: "text", cells: values });
  });

  test("no id is changed, whatever it is made of", () => {
    // Every string here is drawn from the characters numbers are written with,
    // so most of them are nearly a number. Seeded, so a failure repeats.
    let seed = 7;
    const next = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const alphabet = "00112345789..,,--++eExX% $";
    const word = () =>
      Array.from({ length: 1 + next(next(5) === 0 ? 20 : 4) }, () => alphabet[next(26)]).join("");
    for (let round = 0; round < 3000; round++) {
      const values = Array.from({ length: 1 + next(4) }, word);
      const { read } = readColumn(values, { id: true, delimiter: next(2) === 0 ? ";" : "," });
      for (const value of values) expect(cellToId(read(value))).toBe(cellToId(value));
    }
  });
});

describe("measurements", () => {
  test("are read as amounts, with stray words left beside them", () => {
    expect(reading(["0.80", "1.0", "12", "1.5e-3", "1e+05", " 7 ", "NA", "", null, "-3"])).toEqual({
      type: "number",
      cells: [0.8, 1, 12, 0.0015, 100000, 7, "NA", null, null, -3],
    });
  });

  test("are judged by the whole column rather than its opening", () => {
    const values = Array.from({ length: 1000 }, (_, i) => (i < 200 ? String(i) : "word"));
    expect(reading(values)).toEqual({ type: "text", cells: values });
  });

  test("give way to one in five words, and not to more", () => {
    expect(reading(["1", "2", "3", "4", "NA"]).type).toBe("number");
    expect(reading(["1", "2", "3", "NA", "NA"]).type).toBe("text");
  });

  test.each([
    ["a leading zero", "0042"],
    ["a whole number too long for a double", "1234567890123456789"],
    ["a bare exponent", "1e5"],
    ["a telephone number", "+61400111222"],
    ["hexadecimal", "0x1F"],
  ])("%s says the digits are a code, so the column is text", (_, code) => {
    const values = [...Array.from({ length: 50 }, (_, i) => String(i)), code];
    expect(reading(values)).toEqual({ type: "text", cells: values });
  });

  test("a sign in front of a small number is only a sign", () => {
    expect(reading(["+1", "-1", "+1"])).toEqual({ type: "number", cells: [1, -1, 1] });
  });

  test("infinity is a word, and no number is made of it", () => {
    expect(reading(["1", "2", "3", "4", "Infinity"]).cells[4]).toBe("Infinity");
  });
});

describe("commas", () => {
  const semicolons = { delimiter: ";" };
  const commas = { delimiter: "," };

  test("a decimal comma is read once the column proves it is one", () => {
    expect(reading(["0,8", "12,25", "3", "1,234", "NA"], semicolons)).toEqual({
      type: "number",
      cells: [0.8, 12.25, 3, 1.234, "NA"],
    });
  });

  test("and dots then group, once a number with both says so", () => {
    const amounts = ["1.234,56", "99,50", "1.234", "1.234.567", "-12.345,6", "7", "12,5%"];
    expect(reading(amounts, semicolons)).toEqual({
      type: "number",
      cells: [1234.56, 99.5, 1234, 1234567, -12345.6, 7, 0.125],
    });
  });

  test.each([
    ["nothing says that 1.234 is not a little over one", ["0,8", "1.234", "99,5"]],
    ["0.5 says the dot is the decimal mark", ["1.234,56", "0.5", "99,5"]],
    ["the comma separates the cells", ["1.234,56", "99,50"], ","],
  ])("%s, so that column stays text", (_, values, delimiter = ";") => {
    expect(reading(values, { delimiter })).toEqual({ type: "text", cells: values });
  });

  test("without a decimal comma a dot is the decimal mark, and an address a word", () => {
    expect(reading(["1.234", "5.678"], semicolons).cells).toEqual([1.234, 5.678]);
    const addresses = ["192.168.100.200", "192.168.100.201"];
    expect(reading(addresses, semicolons)).toEqual({ type: "text", cells: addresses });
  });

  test("but not where the comma separates the cells too", () => {
    expect(reading(["0,8", "0,75"], commas)).toEqual({ type: "text", cells: ["0,8", "0,75"] });
  });

  test("amounts in two currencies don't add up, so their column stays text", () => {
    const values = ["£5", "€6", "£7", "8"];
    expect(reading(values, commas)).toEqual({ type: "text", cells: values });
    expect(reading(["£1,000", "€2,000"], commas).type).toBe("text");
    expect(reading(["£5", "50%", "£7"], commas).type).toBe("number");
  });

  test("grouping is read once the column proves it is that", () => {
    expect(reading(["1,234.50", "1,000", "12"], commas).cells).toEqual([1234.5, 1000, 12]);
    expect(reading(["1,234,567", "1,000"], semicolons).cells).toEqual([1234567, 1000]);
    expect(reading(["12.5", "1,000"], semicolons).cells).toEqual([12.5, 1000]);
  });

  test("a comma in a quoted cell of a comma-separated file can only be grouping", () => {
    expect(reading(["1,234", "56,789", "912"], commas).cells).toEqual([1234, 56789, 912]);
    // Unless the column says otherwise, and then nobody can tell.
    expect(reading(["1,234", "0,5"], commas).type).toBe("text");
  });

  test.each([
    ["1,234 could be either", ["1,234", "567", "12,500"]],
    ["0,8 and 0.8 contradict each other", ["0,8", "0.8"]],
    ["1,234.50 and 0,8 do too", ["1,234.50", "0,8"]],
    ["a list is not a number", ["1,2,3", "4,5"]],
  ])("%s, so the column stays text", (_, values) => {
    for (const delimiter of [";", "\t", undefined]) {
      expect(reading(values, { delimiter })).toEqual({ type: "text", cells: values });
    }
  });

  test.each([
    ["contradicts the column", "3,4", ","],
    ["contradicts the column", "3,4", "\t"],
    ["could be either", "1,234", "\t"],
    ["is a list", "1,2,3", ";"],
  ])("one comma that %s is a stray among plain numbers", (_, stray, delimiter) => {
    const plain = Array.from({ length: 199 }, (_, i) => (stray === "1,234" ? i : i / 2));
    expect(reading([...plain.map(String), stray], { delimiter })).toEqual({
      type: "number",
      cells: [...plain, stray],
    });
  });

  test("and is a stray beside amounts whose commas can be read", () => {
    const amounts = ["1,234.50", "12.25", "1,000", "7"];
    expect(reading([...amounts, "1,2,3"], semicolons)).toEqual({
      type: "number",
      cells: [1234.5, 12.25, 1000, 7, "1,2,3"],
    });
  });

  test("dollars and percentages come off, and only in delimited text", () => {
    expect(reading(["$1,234.50", "-$5", "$12"], commas).cells).toEqual([1234.5, -5, 12]);
    expect(reading(["£1,888.95", "-£5", "£ 12"], commas).cells).toEqual([1888.95, -5, 12]);
    expect(reading(["1.888,95 €", "5 €", "7,5€"], { delimiter: ";" }).cells).toEqual([
      1888.95, 5, 7.5,
    ]);
    expect(reading(["35%", "7 %", "12.5%"], commas).cells).toEqual([0.35, 0.07, 0.125]);
    expect(reading(["35%", "12.5%"])).toEqual({ type: "text", cells: ["35%", "12.5%"] });
  });
});

test("truth values make a column of them when nothing else is in it", () => {
  expect(reading(["TRUE", "false", "", null])).toEqual({
    type: "bool",
    cells: [true, false, null, null],
  });
  // A filter or a style is saved against the word, so the word has to stay.
  expect(reading(["Yes", "no", "True"])).toEqual({ type: "bool", cells: ["Yes", "no", "True"] });
  expect(reading(["true", "maybe"]).type).toBe("text");
});

test("values that already have a type keep it", () => {
  expect(reading([1, 2.5, "3"])).toEqual({ type: "number", cells: [1, 2.5, 3] });
  expect(reading([true, false])).toEqual({ type: "bool", cells: [true, false] });
  expect(reading([7, "007"], ID)).toEqual({ type: "text", cells: [7, "007"] });
  expect(reading([null, "", "  "]).type).toBe("text");
});

test("id columns are known by their names", () => {
  for (const name of ["id", "ID", "Node", "user_id", "userId", "Order ID", "postcode label"]) {
    expect(isIdName(name)).toBe(true);
  }
  for (const name of ["paid", "Humid", "Weight", "Decode rate", "keyboard", "barcodes seen"]) {
    expect(isIdName(name)).toBe(false);
  }
});
