import { describe, expect, test } from "vitest";
import type { Dataset, GraphDoc, Row, Table } from "../types";
import {
  attributeColumns,
  guessKeyColumn,
  matchAttributes,
  nodeIds,
  readAttributes,
  withAttributes,
} from "./attributes";
import { deleteColumn, retypeColumn } from "./bulk";
import { buildDoc, columnNames, findColumn } from "./doc";
import { setCell } from "./edit";
import { EMPTY_OVERLAY, mergeWithOverlay, recordEdit } from "./overlay";
import { parseFile } from "./parse";
import { writtenText } from "./written";

const read = (text: string, name = "file.csv"): Promise<Dataset> =>
  parseFile(new File([text], name));
const graphOf = async (text: string) => buildDoc("edges.csv", (await read(text)).tables[0]);
const tableOf = async (text: string) => (await read(text)).tables[0];

const EDGES = "From,To,Weight\nana,ben,1\nben,cat,2\ncat,dan,3\n";

/** The file laid over the graph the way the dialog first offers to. */
async function joined(doc: GraphDoc, text: string, addOthers = false) {
  const given = await tableOf(text);
  const key = guessKeyColumn(doc, given);
  const table = readAttributes(given, key);
  const match = matchAttributes(doc, table, key);
  return withAttributes(doc, table, match, attributeColumns(doc, table, key), addOthers);
}
const valuesOf = (doc: GraphDoc, column: string) =>
  Object.fromEntries(doc.nodes.rows.map((row) => [row[doc.nodeIdColumn], row[column]]));

test("each node gets the values of the row that names it", async () => {
  const doc = await joined(await graphOf(EDGES), "Person,Age,Team\ncat,31,Blue\nana,40,Red\n");
  expect(columnNames(doc.nodes)).toEqual(["Id", "Age", "Team"]);
  expect(valuesOf(doc, "Age")).toEqual({ ana: 40, ben: null, cat: 31, dan: null });
  expect(valuesOf(doc, "Team")).toEqual({ ana: "Red", ben: null, cat: "Blue", dan: null });
  expect(findColumn(doc.nodes, "Age")?.type).toBe("number");
  expect(doc.nodesDeclared).toBe(true);
});

test("the document it is given stays as it was", async () => {
  const doc = await graphOf(EDGES);
  const before = structuredClone(doc.nodes);
  await joined(doc, "Person,Age\nana,40\neve,1\n", true);
  expect(doc.nodes).toEqual(before);
});

describe("the column that names the nodes", () => {
  test("is the one with the most of them in it, wherever it is", async () => {
    const doc = await graphOf(EDGES);
    const table = await tableOf("id,Boss,Login\n1,ana,ana\n2,ana,ben\n3,ben,cat\n");
    expect(guessKeyColumn(doc, table)).toBe("Login");
  });

  test("is guessed by its name when none holds a node", async () => {
    const table = await tableOf("Age,Name\n3,x\n4,y\n");
    expect(guessKeyColumn(await graphOf(EDGES), table)).toBe("Name");
  });

  test.each([
    [
      "codes with a zero in front",
      "From,To\n007,012\n012,100\n",
      "Code,Kind\n007,a\n12,b\n",
      ["007"],
    ],
    ["whole numbers", "From,To\n1,2\n2,3\n", "Code,Kind\n1,a\n3,b\n", ["1", "3"]],
    [
      "numbers that end in a zero",
      "From,To\n1.10,1.2\n1.2,1.1\n",
      "Code,Kind\n1.10,a\n1.1,b\n",
      ["1.10", "1.1"],
    ],
    ["whole numbers with a point", "From,To\n1,2\n2,3\n", "Code,Kind\n1.0,a\n2.0,b\n", ["1", "2"]],
  ])("finds nodes by %s", async (_, edges, file, found) => {
    const doc = await graphOf(edges);
    const table = readAttributes(await tableOf(file), "Code");
    expect([...matchAttributes(doc, table, "Code").rows.keys()]).toEqual(found);
  });
});

test("rows of no node, rows without an id and second rows of a node are told apart", async () => {
  const table = await tableOf("Person,Age\nana,1\neve,2\n,3\nana,4\neve,5\n");
  const match = matchAttributes(await graphOf(EDGES), table, "Person");
  expect([...match.rows.keys()]).toEqual(["ana"]);
  expect(match.rows.get("ana")?.Age).toBe(1);
  expect([...match.others.keys()]).toEqual(["eve"]);
  expect(match.repeated).toBe(2);
});

test("rows of no node become nodes only when asked for", async () => {
  const file = "Person,Age\nana,1\neve,2\n";
  const doc = await graphOf(EDGES);
  expect([...nodeIds(await joined(doc, file))]).toEqual(["ana", "ben", "cat", "dan"]);
  const more = await joined(doc, file, true);
  expect([...nodeIds(more)]).toEqual(["ana", "ben", "cat", "dan", "eve"]);
  expect(valuesOf(more, "Age").eve).toBe(2);
  expect(more.edges).toBe(doc.edges);
});

describe("a column that the nodes have already", () => {
  test("gets the new values, and nodes that are not in the file keep theirs", async () => {
    const first = await joined(await graphOf(EDGES), "Person,Age\nana,40\nben,50\n");
    const again = await joined(first, "Person,Age\nana,41\ncat,30\n");
    expect(columnNames(again.nodes)).toEqual(["Id", "Age"]);
    expect(valuesOf(again, "Age")).toEqual({ ana: 41, ben: 50, cat: 30, dan: null });
  });

  test("is left alone if it is the ids, a measure or of another type", async () => {
    const doc = await joined(await graphOf(EDGES), "Person,Age\nana,40\n");
    const nodes = {
      ...doc.nodes,
      columns: [...doc.nodes.columns, { name: "Degree", type: "number" as const, computed: true }],
    };
    const table = await tableOf("Person,Id,Age,Degree\nana,x,old,7\n");
    expect(attributeColumns({ ...doc, nodes }, table, "Person")).toEqual([
      { from: "Id", to: "Id 2", isUpdate: false },
      { from: "Age", to: "Age 2", isUpdate: false },
      { from: "Degree", to: "Degree 2", isUpdate: false },
    ]);
  });
});

test("a column named after something every object has is a column like any other", async () => {
  const doc = await graphOf(EDGES);
  const rows = JSON.parse('[{"Who":"ana","__proto__":"a","toString":"b"},{"Who":"eve"}]') as Row[];
  const names = ["Who", "__proto__", "toString"];
  const table: Table = {
    name: "people",
    columns: names.map((name) => ({ name, type: "text" })),
    rows,
  };
  const match = matchAttributes(doc, table, "Who");
  const next = withAttributes(doc, table, match, attributeColumns(doc, table, "Who"), true);
  const cells = (name: string) =>
    next.nodes.rows.map((row) => Object.getOwnPropertyDescriptor(row, name)?.value);
  expect(cells("__proto__")).toEqual(["a", null, null, null, null]);
  expect(cells("toString")).toEqual(["b", null, null, null, null]);
});

test("an amount is a number that keeps what the file had of it", async () => {
  const first = await joined(await graphOf(EDGES), "Person,Fee\nana,$1.50\nben,$2.00\n");
  expect(valuesOf(first, "Fee")).toEqual({ ana: 1.5, ben: 2, cat: null, dan: null });
  // Made text by the user, so the next file's goes beside it, with texts of its own.
  const typed = retypeColumn(first, "nodes", "Fee", "text");
  const both = await joined(typed, "Person,Fee\nana,$9.50\ncat,$3.00\n");
  expect(columnNames(both.nodes)).toEqual(["Id", "Fee", "Fee 2"]);
  const textOf = (name: string) =>
    both.nodes.rows.map((row) => writtenText(row, findColumn(both.nodes, name)!));
  expect(textOf("Fee")).toEqual(["$1.50", "$2.00", null, null]);
  expect(textOf("Fee 2")).toEqual(["$9.50", null, "$3.00", null]);
  const newer = await joined(first, "Person,Fee\nben,$7.00\n");
  const fees = newer.nodes.rows.map((row) => writtenText(row, findColumn(newer.nodes, "Fee")!));
  expect(fees).toEqual(["$1.50", "$7.00", null, null]);
});

test("the details that were picked for the nodes get the new columns as well", async () => {
  const doc = await joined(await graphOf(EDGES), "Person,Age\nana,40\n");
  const picked = { ...doc, mapping: { ...doc.mapping, nodeAttrs: [] } };
  expect((await joined(picked, "Person,Team\nana,Red\n")).mapping.nodeAttrs).toEqual(["Team"]);
  expect((await joined(doc, "Person,Team\nana,Red\n")).mapping.nodeAttrs).toBeUndefined();
});

test("updating the data under the graph keeps what was added", async () => {
  const doc = await graphOf(EDGES);
  const added = await joined(doc, "Person,Age,Team\nana,40,Red\ndan,20,Blue\neve,9,Blue\n", true);
  const typed = setCell(added, "nodes", 1, "Team", "Green");
  const less = deleteColumn(typed, "nodes", "Age");
  let overlay = recordEdit(EMPTY_OVERLAY, doc, added);
  overlay = recordEdit(overlay, added, typed);
  overlay = recordEdit(overlay, typed, less);
  const newer = await graphOf("From,To,Weight\nfay,ana,1\nben,dan,2\n");
  const { doc: merged } = mergeWithOverlay(less, overlay, newer);
  expect(columnNames(merged.nodes)).toEqual(["Id", "Team"]);
  expect(valuesOf(merged, "Team")).toMatchObject({
    ana: "Red",
    ben: "Green",
    dan: "Blue",
    eve: "Blue",
    fay: null,
  });
});
