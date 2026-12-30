/**
 * What a file or a paste becomes: the cells as they were written, typed by
 * column, and the role inference on top. That census is strict enough that a
 * wrong role never comes out of it, since the role decides which affordances
 * hang on every cell.
 */
import { describe, expect, test } from "vitest";
import type { CellValue, Row } from "../types";
import { buildDoc } from "./doc";
import { buildBaseGraph } from "./graph";
import { parseText, toCsv } from "./io";
import { inferColumns, parseFile, readText } from "./parse";
import { timeColumns } from "./timeline";

const rows: Row[] = [
  {
    Paint: "#b7410e",
    Site: "https://example.test/a",
    Pic: "https://example.test/a.png",
    Markup: "<svg viewBox='0 0 1 1'></svg>",
    Note: "likes red",
    Count: 3,
  },
  {
    Paint: "steelblue",
    Site: "https://example.test/b",
    Pic: "https://example.test/b.svg?v=2",
    Markup: "<svg viewBox='0 0 2 2'></svg>",
    Note: "red again",
    Count: 4,
  },
];

test("colors, links, image links and inline markup each earn their role", () => {
  const byName = new Map(
    inferColumns(rows, ["Paint", "Site", "Pic", "Markup", "Note", "Count"]).map((c) => [c.name, c]),
  );
  expect(byName.get("Paint")?.role).toBe("color");
  expect(byName.get("Site")?.role).toBe("url");
  expect(byName.get("Pic")?.role).toBe("image");
  expect(byName.get("Markup")?.role).toBe("image");
  expect(byName.get("Note")?.role).toBeUndefined();
  expect(byName.get("Count")?.role).toBeUndefined();
});

test("a column that is only mostly colors earns nothing", () => {
  const mixed: Row[] = [
    { Paint: "#b7410e" },
    { Paint: "#3987e5" },
    { Paint: "#e2762f" },
    { Paint: "reddish" },
  ];
  const [paint] = inferColumns(mixed, ["Paint"]);
  expect(paint.role).toBeUndefined();
});

test("one lonely value is not a census", () => {
  const [pic] = inferColumns([{ Pic: "https://example.test/a.png" }], ["Pic"]);
  expect(pic.role).toBeUndefined();
});

const open = async (text: string, name = "edges.csv") => {
  const { doc } = await parseText(text, name);
  return {
    doc,
    types: Object.fromEntries(doc.edges.columns.map((c) => [c.name, c.type])),
    rows: doc.edges.rows.map((row) => Object.values(row)),
    nodes: doc.nodes.rows.map((row) => row[doc.nodeIdColumn]),
  };
};

describe("delimited text", () => {
  test("ids reach the graph as they were written", async () => {
    const { doc, nodes } = await open(
      [
        "source,target",
        "1234567890123456789,00042",
        "1234567890123456788,42",
        "1-2,2024-01-15",
        "1e5,100000",
      ].join("\n"),
    );
    expect(nodes).toEqual([
      "1234567890123456789",
      "00042",
      "1234567890123456788",
      "42",
      "1-2",
      "2024-01-15",
      "1e5",
      "100000",
    ]);
    const graph = buildBaseGraph(doc);
    expect(graph.nodes).toHaveLength(8);
    expect(graph.links).toHaveLength(4);
  });

  test("one odd id far down the file does not cost the others their identity", async () => {
    const lines = Array.from({ length: 500 }, (_, i) => `${i},${i + 1}`);
    const { nodes } = await open(["source,target", ...lines, "007,7"].join("\n"));
    expect(nodes).toHaveLength(502);
    expect(nodes).toContain("007");
  });

  test("plain whole numbers are still numbers, and the same nodes at both ends", async () => {
    const { types, rows, nodes } = await open("source,target,weight\n0,1,3\n1,b,0.50\n");
    expect(types).toEqual({ source: "number", target: "text", weight: "number" });
    expect(rows).toEqual([
      [0, "1", 3],
      [1, "b", 0.5],
    ]);
    expect(nodes).toEqual(["0", "1", "b"]);
  });

  test("an end that pandas turned into floats still meets the other", async () => {
    const { nodes } = await open("source,target\n1,2.0\n2,3.0\n3,\n");
    expect(nodes).toEqual(["1", "2", "3"]);
  });

  test("version numbers are not mistaken for that", async () => {
    const { nodes } = await open("source,target\n1.0,2.0\n2.0,2.1\n1,1.10\n");
    expect(nodes).toEqual(["1.0", "2.0", "2.1", "1", "1.10"]);
  });

  test("a semicolon file has decimal commas, and a comma file does not", async () => {
    expect((await open("source;target;w\na;b;0,8\nc;d;1,25\n")).rows).toEqual([
      ["a", "b", 0.8],
      ["c", "d", 1.25],
    ]);
    expect((await open('source,target,w\na,b,"0,8"\nc,d,"1,25"\n')).rows).toEqual([
      ["a", "b", "0,8"],
      ["c", "d", "1,25"],
    ]);
  });

  test("dates stay text, and the timeline is offered for them", async () => {
    const { doc, rows } = await open("source,target,met\nann,bob,2024-01-15\nbob,cat,2024-02-01\n");
    expect(rows[0]).toEqual(["ann", "bob", "2024-01-15"]);
    expect(timeColumns(doc)).toEqual([{ table: "edges", column: "met", dates: true }]);
  });

  test("true and false become booleans", async () => {
    const { types, rows } = await open("source,target,ok\na,b,TRUE\nb,c,false\n");
    expect(types.ok).toBe("bool");
    expect(rows.map((r) => r[2])).toEqual([true, false]);
  });

  test("the apostrophe our own export guards a cell with is taken off again", async () => {
    const columns = ["source", "target", "note"];
    const rows = [
      { source: "@alice", target: "-bob", note: "=1+1" },
      { source: "'tis", target: "+a", note: "'quoted'" },
    ];
    const { doc, nodes } = await open(toCsv(columns, rows));
    expect(nodes).toEqual(["@alice", "-bob", "'tis", "+a"]);
    expect(doc.edges.rows).toEqual(rows);
  });

  test("a formula that only quotes its digits is those digits", async () => {
    const { nodes } = await open('source,target\n="00042","=""007"""\n');
    expect(nodes).toEqual(["00042", "007"]);
  });

  test("a spreadsheet error is a blank rather than a node", async () => {
    expect((await open("source,target\na,#N/A\n#REF!,b\n")).nodes).toEqual(["a", "b"]);
  });

  test.each([
    ["numbers", "1\t2\n2\t3"],
    ["padded ids", "001\t002\n002\t003"],
    ["dates", "ann\tbob\t15-Jan-24\nbob\tcat\t16-Jan-24"],
    ["timestamps", "ann\tbob\t2024-01-15T09:30:00Z\nbob\tcat\t2024-01-16T09:30:00Z"],
    ["amounts", "ann\tbob\t$5\nbob\tcat\t$6"],
    ["truth values", "ann\tbob\tTRUE\nbob\tcat\tTRUE"],
  ])("cells pasted without a header keep their first row: %s", async (_, text) => {
    const { doc, rows } = await open(text, "Pasted data");
    expect(rows).toHaveLength(2);
    expect(doc.edges.columns[0].name).toBe("Column A");
  });

  test("names with digits in them are still a header", async () => {
    const { doc } = await open("Person 1\tPerson 2\tMay visits\nann\tbob\t3", "Pasted data");
    expect(doc.edges.columns.map((c) => c.name)).toEqual(["Person 1", "Person 2", "May visits"]);
  });
});

describe("files whose extension says nothing", () => {
  const text = "source\ttarget\tref\nZoë\tJosé\t007\n";
  const expected = { source: "Zoë", target: "José", ref: "007" };

  test("text is read as UTF-8, and typed like any other", async () => {
    const dataset = await parseFile(new File([text], "links.tab"));
    expect(dataset.tables[0].rows).toEqual([expected]);
  });

  test("so is text wearing a spreadsheet's extension", async () => {
    const dataset = await parseFile(new File([text], "export.xls"));
    expect(dataset.tables[0].rows).toEqual([expected]);
  });

  test("text in Excel's two other encodings is recognised", async () => {
    const codes = Uint16Array.from(text, (c) => c.charCodeAt(0));
    const utf16 = new File([Uint8Array.of(0xff, 0xfe), codes], "a.tab");
    expect((await parseFile(utf16)).tables[0].rows).toEqual([expected]);
    const latin = new File([Uint8Array.from(codes)], "b.tab");
    expect((await parseFile(latin)).tables[0].rows).toEqual([expected]);
    // The same bytes under a name the app opens as text.
    expect(await readText(utf16)).toBe(text);
    expect(await readText(latin)).toBe(text);
  });

  test("an HTML table saved as a spreadsheet keeps its ids", async () => {
    const html =
      "<html><body><table><tr><td>source</td><td>target</td><td>n</td></tr>" +
      "<tr><td>00042</td><td>Zoë</td><td>0.50</td></tr></table></body></html>";
    const dataset = await parseFile(new File([html], "report.xls"));
    expect(dataset.tables[0].rows).toEqual([{ source: "00042", target: "Zoë", n: 0.5 }]);
  });

  test.each(["xlsx", "biff8", "ods"] as const)("a real %s workbook still opens", async (type) => {
    const file = await workbook(
      {
        Links: [
          ["source", "target"],
          ["Zoë", 7],
          ["007", "x"],
        ],
      },
      type,
    );
    const dataset = await parseFile(new File([file], "download"));
    expect(dataset.tables[0].rows).toEqual([
      { source: "Zoë", target: 7 },
      { source: "007", target: "x" },
    ]);
  });
});

test("a sheet of nodes matches the ends of the edges on another", async () => {
  const file = await workbook({
    Links: [
      ["from", "to"],
      ["1", 2],
      ["2", "03"],
    ],
    People: [
      ["Id", "Score"],
      [1, "0.50"],
      ["2", "0.75"],
      ["03", "NA"],
      ["4", "1"],
      ["5", "2"],
    ],
  });
  const { tables } = await parseFile(new File([file], "people.xlsx"));
  const doc = buildDoc("people", tables[0], { nodes: tables[1] });
  expect(doc.nodes.rows).toHaveLength(5);
  expect(doc.nodes.rows.map((r) => r.Score)).toEqual([0.5, 0.75, "NA", 1, 2]);
  expect(buildBaseGraph(doc).links.map((l) => [l.source, l.target])).toEqual([
    ["1", "2"],
    ["2", "03"],
  ]);
});

/** Sheets of cells as the bytes of a workbook. */
async function workbook(
  sheets: Record<string, CellValue[][]>,
  bookType: "xlsx" | "biff8" | "ods" = "xlsx",
): Promise<ArrayBuffer> {
  const { utils, write } = await import("xlsx");
  const book = utils.book_new();
  for (const [name, cells] of Object.entries(sheets)) {
    utils.book_append_sheet(book, utils.aoa_to_sheet(cells), name);
  }
  return write(book, { type: "array", bookType }) as ArrayBuffer;
}
