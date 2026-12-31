import { expect, test } from "vitest";
import type { SchemaElement } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { parseParquet, toCell } from "./parquet";
import { parseFile } from "./parse";

type ColumnSource = Parameters<typeof parquetWriteBuffer>[0]["columnData"][number];

/** A parquet file in memory, handed over as the `File` an import would get. */
function parquetFile(name: string, columnData: ColumnSource[]): File {
  const buffer = parquetWriteBuffer({ columnData });
  return new File([buffer], name, { type: "application/octet-stream" });
}

const EDGES: ColumnSource[] = [
  { name: "source", data: ["ana", "ben", "cleo"], type: "STRING" },
  { name: "target", data: ["ben", "cleo", "ana"], type: "STRING" },
  { name: "weight", data: [3, 1, 4], type: "INT32" },
];

test("reads an edge list into a dataset", async () => {
  const dataset = await parseParquet(parquetFile("links.parquet", EDGES));

  expect(dataset.fileName).toBe("links.parquet");
  expect(dataset.tables).toHaveLength(1);
  expect(dataset.truncated).toBeUndefined();

  const table = dataset.tables[0];
  expect(table.name).toBe("links");
  expect(table.columns).toEqual([
    { name: "source", type: "text" },
    { name: "target", type: "text" },
    { name: "weight", type: "number" },
  ]);
  expect(table.rows).toEqual([
    { source: "ana", target: "ben", weight: 3 },
    { source: "ben", target: "cleo", weight: 1 },
    { source: "cleo", target: "ana", weight: 4 },
  ]);
});

test("column types come from the schema, not from a sample of the values", async () => {
  // Zero-padded ids read as numbers to anything that guesses from the text,
  // and a node id that loses its leading zeros collides with its neighbour.
  const dataset = await parseParquet(
    parquetFile("padded.parquet", [
      { name: "source", data: ["0071", "0071", "0042"], type: "STRING" },
      { name: "target", data: ["0042", "0500", "0500"], type: "STRING" },
    ]),
  );

  expect(dataset.tables[0].columns.map((c) => c.type)).toEqual(["text", "text"]);
  expect(dataset.tables[0].rows[0].source).toBe("0071");
});

test("a column that is null all the way down keeps its place and its type", async () => {
  const dataset = await parseParquet(
    parquetFile("sparse.parquet", [
      { name: "source", data: ["ana", "ben"], type: "STRING" },
      { name: "target", data: ["ben", "ana"], type: "STRING" },
      { name: "score", data: [null, null], type: "DOUBLE", nullable: true },
    ]),
  );

  expect(dataset.tables[0].columns[2]).toEqual({ name: "score", type: "number" });
  expect(dataset.tables[0].rows).toEqual([
    { source: "ana", target: "ben", score: null },
    { source: "ben", target: "ana", score: null },
  ]);
});

test("booleans and timestamps land as their own kinds of cell", async () => {
  const dataset = await parseParquet(
    parquetFile("typed.parquet", [
      { name: "source", data: ["ana", "ben"], type: "STRING" },
      { name: "target", data: ["ben", "ana"], type: "STRING" },
      { name: "active", data: [true, false], type: "BOOLEAN" },
      {
        name: "seen",
        data: [new Date("2024-03-01T00:00:00Z"), new Date("2024-03-02T12:30:00Z")],
        type: "TIMESTAMP",
      },
    ]),
  );

  const columns = dataset.tables[0].columns;
  expect(columns[2]).toEqual({ name: "active", type: "bool" });
  // A timestamp is physically an INT64, but it is not a quantity worth
  // scaling a node by, so it reads as text.
  expect(columns[3]).toEqual({ name: "seen", type: "text" });

  const rows = dataset.tables[0].rows;
  expect(rows[0].active).toBe(true);
  expect(rows[1].active).toBe(false);
  expect(rows[0].seen).toBe("2024-03-01T00:00:00.000Z");
});

test("a file with one column is refused, since an edge list needs two", async () => {
  await expect(
    parseParquet(parquetFile("thin.parquet", [{ name: "only", data: ["a"], type: "STRING" }])),
  ).rejects.toThrow(/at least two/);
});

test("parseFile routes a .parquet file to the parquet reader", async () => {
  const dataset = await parseFile(parquetFile("links.parquet", EDGES));
  expect(dataset.tables[0].rows).toHaveLength(3);
});

test("parseFile sniffs a parquet file that arrives without an extension", async () => {
  const dataset = await parseFile(parquetFile("part-00000", EDGES));
  expect(dataset.tables[0].columns.map((c) => c.name)).toEqual(["source", "target", "weight"]);
});

test("toCell keeps the digits of an integer too large to be a number", () => {
  expect(toCell(9007199254740993n)).toBe("9007199254740993");
  expect(toCell(-9007199254740993n)).toBe("-9007199254740993");
  expect(toCell(42n)).toBe(42);
});

test("toCell writes the shapes a row cannot hold as text", () => {
  expect(toCell(["a", "b"])).toBe('["a","b"]');
  expect(toCell({ kind: "team", size: 3n })).toBe('{"kind":"team","size":"3"}');
  expect(toCell(new Date("2024-01-01T00:00:00Z"))).toBe("2024-01-01T00:00:00.000Z");
});

test("bytes are text when they read as text, and base64 when they do not", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(toCell(bytes("Zoë"))).toBe("Zoë");
  expect(toCell(bytes("one\ntwo"))).toBe("one\ntwo");
  // The first bytes of a PNG, and a small number stored as bytes.
  expect(toCell(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("iVBORw==");
  expect(toCell(new Uint8Array([1, 0, 0, 0]))).toBe("AQAAAA==");
  expect(toCell([bytes("a"), new Uint8Array([255])])).toBe('["a","/w=="]');
});

/** One column described by hand, for the types the writer has no name for. */
async function readColumn(element: Omit<SchemaElement, "name">, data: unknown[]) {
  const columnData = [
    { name: "source", data: data.map(() => "a") },
    { name: "value", data },
  ];
  const buffer = parquetWriteBuffer({
    columnData: columnData as ColumnSource[],
    schema: [
      { name: "root", num_children: 2 },
      { name: "source", type: "BYTE_ARRAY", converted_type: "UTF8", repetition_type: "REQUIRED" },
      { repetition_type: "OPTIONAL", ...element, name: "value" },
    ],
  });
  const { tables } = await parseParquet(new File([buffer], "one.parquet"));
  return { type: tables[0].columns[1].type, cells: tables[0].rows.map((row) => row.value) };
}

test("a decimal keeps the digits it is stored with", async () => {
  const amount = { type: "INT32", converted_type: "DECIMAL", precision: 9, scale: 2 } as const;
  expect(await readColumn(amount, [7.1, -0.57, null])).toEqual({
    type: "number",
    cells: [7.1, -0.57, null],
  });
  // How a warehouse writes its ids. The last two differ in the last digit.
  const ids = { type: "DECIMAL" as const, precision: 38, scale: 0 };
  const long = (last: number) =>
    new Uint8Array([0, 0xab, 0x54, 0xa9, 0x8c, 0xeb, 0x1f, 0x0a, last]);
  expect(
    await readColumn({ type: "FIXED_LEN_BYTE_ARRAY", type_length: 9, logical_type: ids }, [
      new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 42]),
      long(0xd2),
      long(0xd3),
    ]),
  ).toEqual({ type: "number", cells: [42, "12345678901234567890", "12345678901234567891"] });
});

test("a time of day reads as a clock, in whatever unit it is counted", async () => {
  const time = (unit: "MILLIS" | "MICROS" | "NANOS") => ({
    type: "TIME" as const,
    isAdjustedToUTC: false,
    unit,
  });
  expect(
    await readColumn({ type: "INT32", logical_type: time("MILLIS") }, [3_723_000, 86_399_999, 0]),
  ).toEqual({ type: "text", cells: ["01:02:03", "23:59:59.999", "00:00:00"] });
  const long = async (element: Omit<SchemaElement, "name" | "type">, counts: bigint[]) =>
    (await readColumn({ type: "INT64", ...element }, counts)).cells;
  expect(await long({ logical_type: time("MICROS") }, [3_723_456_789n])).toEqual([
    "01:02:03.456789",
  ]);
  expect(await long({ logical_type: time("NANOS") }, [3_723_500_000_001n])).toEqual(["01:02:03.5"]);
  expect(await long({ converted_type: "TIME_MICROS" }, [3_723_000_000n])).toEqual(["01:02:03"]);
});

test("an interval reads as what it is made of", async () => {
  const interval = (...parts: number[]) => new Uint8Array(new Uint32Array(parts).buffer);
  const element = {
    type: "FIXED_LEN_BYTE_ARRAY" as const,
    type_length: 12,
    converted_type: "INTERVAL" as const,
  };
  expect(
    await readColumn(element, [interval(14, 2, 3500), interval(1, 1, 0), interval(0, 0, 0), null]),
  ).toEqual({
    type: "text",
    cells: ["1 year 2 months 2 days 00:00:03.5", "1 month 1 day", "00:00:00", null],
  });
});

test("a column of JSON keeps the text the file holds", async () => {
  // Parsed, the second would lose its quotes and the third its last digit.
  const element = { type: "BYTE_ARRAY", converted_type: "JSON" } as const;
  expect(await readColumn(element, [{ a: [1, 2] }, "x", null])).toEqual({
    type: "text",
    cells: ['{"a":[1,2]}', '"x"', null],
  });
  const bytes = new TextEncoder().encode('{"id": 9007199254740993}');
  expect(
    (await readColumn({ type: "BYTE_ARRAY", logical_type: { type: "JSON" } }, [bytes])).cells,
  ).toEqual(['{"id": 9007199254740993}']);
});

test("half-width floats are numbers", async () => {
  const dataset = await parseParquet(
    parquetFile("half.parquet", [
      { name: "source", data: ["a", "b"], type: "STRING" },
      { name: "w", data: [1.5, -2], type: "FLOAT16" },
    ]),
  );
  expect(dataset.tables[0].columns[1].type).toBe("number");
  expect(dataset.tables[0].rows.map((row) => row.w)).toEqual([1.5, -2]);
});

test("toCell drops values that are not really values", () => {
  expect(toCell(null)).toBe(null);
  expect(toCell(undefined)).toBe(null);
  expect(toCell(NaN)).toBe(null);
  expect(toCell(Infinity)).toBe(null);
  expect(toCell(new Date("nonsense"))).toBe(null);
});
