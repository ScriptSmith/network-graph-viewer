import { expect, test } from "vitest";
import type { GraphDoc, Table } from "../types";
import { buildDoc, withMapping } from "./doc";
import { EMPTY_OVERLAY, recordEdit } from "./overlay";

const payments: Table = {
  name: "payments",
  columns: [
    { name: "ref", type: "text" },
    { name: "day", type: "text" },
    { name: "payer", type: "text" },
    { name: "payee", type: "text" },
  ],
  rows: [
    { ref: "P1", day: "mon", payer: "ann", payee: "bob" },
    { ref: "P2", day: "tue", payer: "cat", payee: "ann" },
  ],
};
const ids = (doc: GraphDoc) => doc.nodes.rows.map((row) => row[doc.nodeIdColumn]);
const between = (doc: GraphDoc, source: string, target: string) =>
  withMapping(doc, { ...doc.mapping, source, target });

test("choosing other ends leaves none of the nodes that only the old ones named", () => {
  const guessed = buildDoc("payments", payments, {
    mapping: { source: "ref", target: "day", attrs: [] },
  });
  expect(ids(guessed)).toEqual(["P1", "mon", "P2", "tue"]);
  const picked = between(guessed, "payer", "payee");
  expect(ids(picked)).toEqual(["ann", "bob", "cat"]);
  expect(ids(between(picked, "ref", "day"))).toEqual(ids(guessed));
});

test("a node that something is known of stays, and so does one no edge named", () => {
  const doc = buildDoc("payments", payments, {
    mapping: { source: "ref", target: "day", attrs: [] },
  });
  const columns = [...doc.nodes.columns, { name: "note", type: "text" as const }];
  const rows = doc.nodes.rows.map((row) => ({
    ...row,
    note: row[doc.nodeIdColumn] === "mon" ? "holiday" : null,
  }));
  const nodes = {
    ...doc.nodes,
    columns,
    rows: [...rows, { [doc.nodeIdColumn]: "zoe", note: null }],
  };
  expect(ids(between({ ...doc, nodes }, "payer", "payee"))).toEqual([
    "ann",
    "bob",
    "cat",
    "mon",
    "zoe",
  ]);
});

test("a sheet of nodes keeps its own rows, and a sheet of nothing but ids all of them", () => {
  const sheet = (columns: Table["columns"], rows: Table["rows"]) =>
    buildDoc("payments", payments, {
      nodes: { name: "people", columns, rows },
      mapping: { source: "ref", target: "day", attrs: [] },
    });
  const id = { name: "id", type: "text" as const };
  const people = sheet(
    [id, { name: "city", type: "text" }],
    [
      { id: "bob", city: "Bath" },
      { id: "zoe", city: null },
    ],
  );
  expect(ids(people)).toEqual(["bob", "zoe", "P1", "mon", "P2", "tue"]);
  expect(ids(between(people, "payer", "payee"))).toEqual(["bob", "zoe", "ann", "cat"]);
  const bare = sheet([id], [{ id: "mon" }]);
  expect(ids(between(bare, "payer", "payee"))).toContain("mon");
});

test("the nodes that go with the old ends are not ones the user deleted", () => {
  const doc = buildDoc("payments", payments, {
    mapping: { source: "ref", target: "day", attrs: [] },
  });
  const overlay = recordEdit(EMPTY_OVERLAY, doc, between(doc, "payer", "payee"));
  expect(overlay.tombstones.size).toBe(0);
  expect(overlay.idRenames).toEqual([]);
});
