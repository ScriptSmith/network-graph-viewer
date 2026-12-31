import { expect, test } from "vitest";
import type { GraphDoc, Row, Table } from "../types";
import { buildDoc, columnNames, reconcileNodes, withDirection } from "./doc";
import { projectBipartite, SHARED_COUNT } from "./project";
import {
  addColumn,
  deleteColumn,
  duplicateColumn,
  fillColumn,
  renameColumn,
  renameValues,
  replaceInColumn,
  retypeColumn,
  setColumnRole,
} from "./bulk";
import { addRow, deleteRows, renameNode, setCell } from "./edit";
import { compoundKey, splitKey } from "./cells";
import {
  EMPTY_OVERLAY,
  mergeWithOverlay,
  overlayFromJson,
  overlayIsEmpty,
  overlayToJson,
  PROJECTED_OVERLAY,
  recordEdit as record,
  validOverlay,
  type EditsOverlay,
} from "./overlay";

function docOf(
  edges: [string, string, Row?][],
  nodeRows?: Row[],
  nodeColumns?: Table["columns"],
): GraphDoc {
  const rows: Row[] = edges.map(([Source, Target, extra]) => ({
    Source,
    Target,
    Weight: null,
    ...extra,
  }));
  const table: Table = {
    name: "Edges",
    columns: [
      { name: "Source", type: "text" },
      { name: "Target", type: "text" },
      { name: "Weight", type: "number" },
    ],
    rows,
  };
  const nodes: Table | undefined = nodeRows
    ? {
        name: "Nodes",
        columns: nodeColumns ?? [
          { name: "Id", type: "text" },
          { name: "Team", type: "text" },
        ],
        rows: nodeRows,
      }
    : undefined;
  return buildDoc("test", table, {
    nodes,
    mapping: { source: "Source", target: "Target", attrs: ["Weight"] },
  });
}

/** Several nodes merged into one: a rename onto one id, as the column menu does it. */
const mergeNodes = (doc: GraphDoc, ids: string[], into: string): GraphDoc =>
  renameValues(doc, "nodes", doc.nodeIdColumn, new Map(ids.map((id) => [id, into])), null);

const baseDoc = () =>
  docOf(
    [
      ["A", "B", { Weight: 1 }],
      ["B", "C", { Weight: 2 }],
    ],
    [
      { Id: "A", Team: "red" },
      { Id: "B", Team: "red" },
      { Id: "C", Team: "blue" },
    ],
  );

/** A document being worked on, with the overlay the history would hold for it. */
function work(doc: GraphDoc, overlay: EditsOverlay = EMPTY_OVERLAY) {
  return {
    doc,
    overlay,
    then: (edit: (doc: GraphDoc) => GraphDoc) => {
      const next = edit(doc);
      return work(next, record(overlay, doc, next));
    },
    update: (incoming: GraphDoc) => mergeWithOverlay(doc, overlay, incoming),
  };
}

/** What one edit alone leaves in the overlay. */
const diffDocs = (before: GraphDoc, after: GraphDoc) => record(EMPTY_OVERLAY, before, after);

test("a cell edit records exactly one dirty cell", () => {
  const before = baseDoc();
  const after = setCell(before, "nodes", 0, "Team", "green");
  const delta = diffDocs(before, after);
  expect([...delta.dirtyCells]).toEqual([compoundKey("nodes", "A", "Team")]);
  expect(delta.tombstones.size).toBe(0);
  expect(delta.addedRows.size).toBe(0);
  expect(delta.idRenames).toEqual([]);
});

test("an edge cell edit records under the pair-and-occurrence key", () => {
  const before = baseDoc();
  const after = setCell(before, "edges", 1, "Weight", 9);
  const delta = diffDocs(before, after);
  expect([...delta.dirtyCells]).toEqual([compoundKey("edges", "B", "C", 0, "Weight")]);
});

test("adding and deleting rows record as additions and tombstones", () => {
  const before = baseDoc();
  const added = addRow(before, "nodes");
  expect(diffDocs(before, added).addedRows.size).toBe(1);

  const deleted = deleteRows(before, "edges", [0]);
  expect(diffDocs(before, deleted).tombstones.has(compoundKey("edges", "A", "B", 0))).toBe(true);

  // Deleting a node also tombstones it; its edges' disappearance rides along.
  const nodeGone = deleteRows(before, "nodes", [2]);
  const delta = diffDocs(before, nodeGone);
  expect(delta.tombstones.has(compoundKey("nodes", "C"))).toBe(true);
  expect(delta.idRenames).toEqual([]);
});

test("a rename is a rename, not a delete plus a stranger", () => {
  const before = baseDoc();
  const after = renameNode(before, "B", "Bee");
  const delta = diffDocs(before, after);
  expect(delta.idRenames).toEqual([{ from: "B", to: "Bee", ends: ["Source", "Target"] }]);
  expect(delta.tombstones.size).toBe(0);
  expect(delta.addedRows.size).toBe(0);
  // The rewritten endpoints are the rename, not edits to the edges.
  expect(delta.dirtyCells.size).toBe(0);
});

test("merging ids reads the rename off the rewritten endpoints", () => {
  const before = baseDoc();
  const after = mergeNodes(before, ["C"], "B");
  const delta = diffDocs(before, after);
  expect(delta.idRenames).toEqual([{ from: "C", to: "B", ends: ["Source", "Target"] }]);
  expect(delta.tombstones.size).toBe(0);
});

test("column work records as ops, and computed columns stay invisible", () => {
  const before = baseDoc();
  const withCol = addColumn(before, "nodes", "Notes");
  expect(diffDocs(before, withCol).columnOps).toEqual([
    { op: "add", table: "nodes", name: "Notes", type: "text" },
  ]);

  const renamed = renameColumn(before, "edges", "Weight", "Load");
  expect(diffDocs(before, renamed).columnOps).toEqual([
    { op: "rename", table: "edges", from: "Weight", to: "Load" },
  ]);
  // A rename moves the name, not the values, so no cells read as dirty.
  expect(diffDocs(before, renamed).dirtyCells.size).toBe(0);

  const retyped = retypeColumn(before, "edges", "Weight", "text");
  expect(
    diffDocs(before, retyped).columnOps.some(
      (op) => op.op === "retype" && op.name === "Weight" && op.type === "text",
    ),
  ).toBe(true);

  const dropped = deleteColumn(before, "nodes", "Team");
  expect(diffDocs(before, dropped).columnOps).toEqual([
    { op: "delete", table: "nodes", name: "Team" },
  ]);

  // A computed column appearing is the compute step's business, not an edit.
  const computed: GraphDoc = {
    ...before,
    nodes: {
      ...before.nodes,
      columns: [...before.nodes.columns, { name: "PageRank", type: "number", computed: true }],
      rows: before.nodes.rows.map((r, i) => ({ ...r, PageRank: i })),
    },
  };
  const delta = diffDocs(before, computed);
  expect(delta.columnOps).toEqual([]);
  expect(delta.dirtyCells.size).toBe(0);
});

test("changing a column's type edits no cell in it", () => {
  const before = docOf(
    [
      ["A", "B", { Weight: 1 }],
      ["B", "C", { Weight: 2 }],
    ],
    [
      { Id: "A", Team: "1" },
      { Id: "B", Team: "none" },
    ],
  );
  expect(diffDocs(before, retypeColumn(before, "edges", "Weight", "text")).dirtyCells.size).toBe(0);
  // "none" is not a number and comes out empty, which is the type's doing too.
  expect(diffDocs(before, retypeColumn(before, "nodes", "Team", "number")).dirtyCells.size).toBe(0);
});

test("a retyped column follows the new file, in its new type", () => {
  const texts = (weights: string[]) => {
    const doc = docOf(weights.map((w, i) => [`A${i}`, "B", { Weight: w }]));
    return {
      ...doc,
      edges: {
        ...doc.edges,
        columns: doc.edges.columns.map((c) =>
          c.name === "Weight" ? { ...c, type: "text" as const } : c,
        ),
      },
    };
  };
  const loaded = texts(["1", "2", "3"]);
  const retyped = retypeColumn(loaded, "edges", "Weight", "number");
  const edited = setCell(retyped, "edges", 1, "Weight", 9);
  const overlay = record(record(EMPTY_OVERLAY, loaded, retyped), retyped, edited);

  const { doc, report } = mergeWithOverlay(edited, overlay, texts(["100", "200", "300"]));
  expect(doc.edges.rows.map((r) => r.Weight)).toEqual([100, 9, 300]);
  expect(report.editsKept).toBe(1);
});

test("a row added and then deleted never existed as far as the file knows", () => {
  const before = baseDoc();
  const added = addRow(before, "nodes");
  let overlay = record(EMPTY_OVERLAY, before, added);
  const deleted = deleteRows(added, "nodes", [3]);
  overlay = record(overlay, added, deleted);
  expect(overlay.addedRows.size).toBe(0);
  expect(overlay.tombstones.size).toBe(0);
});

test("an edit made before a rename is still on its row after it", () => {
  const { doc } = work(baseDoc())
    .then((d) => setCell(d, "nodes", 1, "Team", "gold"))
    .then((d) => renameNode(d, "B", "Bee"))
    .update(baseDoc());
  expect(doc.nodes.rows.map((r) => `${r.Id}:${r.Team}`)).toEqual(["A:red", "Bee:gold", "C:blue"]);
});

test("an edit goes with its column when that is renamed", () => {
  const { doc, report } = work(baseDoc())
    .then((d) => setCell(d, "edges", 1, "Weight", 9))
    .then((d) => renameColumn(d, "edges", "Weight", "Load"))
    .update(baseDoc());
  expect(doc.edges.rows.map((r) => r.Load)).toEqual([1, 9]);
  expect(report.editsKept).toBe(1);
});

test("a deleted column's edits don't fall on a new one of the same name", () => {
  const { doc, report } = work(baseDoc())
    .then((d) => setCell(d, "edges", 1, "Weight", 9))
    .then((d) => deleteColumn(d, "edges", "Weight"))
    .then((d) => addColumn(d, "edges", "Weight"))
    .update(baseDoc());
  expect(doc.edges.rows.map((r) => r.Weight)).toEqual([null, null]);
  expect(report.editsKept).toBe(0);
});

/* ---- Edges that a merge gives the same ends ---- */

const parallel = (first = 1, second = 2) =>
  docOf([
    ["A", "B", { Weight: first }],
    ["A", "C", { Weight: second }],
  ]);
const weights = (doc: GraphDoc) => doc.edges.rows.map((r) => r.Weight);

test("a deleted edge stays the deleted one after its ends are merged with another's", () => {
  // The last edge is what makes C more than a leftover once its other one goes.
  const file = (first: number, second: number) =>
    docOf([
      ["A", "B", { Weight: first }],
      ["A", "C", { Weight: second }],
      ["C", "D", { Weight: 3 }],
    ]);
  for (const [index, kept] of [
    [0, 20],
    [1, 10],
  ]) {
    const { doc } = work(file(1, 2))
      .then((d) => deleteRows(d, "edges", [index]))
      .then((d) => mergeNodes(d, ["C"], "B"))
      .update(file(10, 20));
    expect(weights(doc)).toEqual([kept, 3]);
  }
});

test("an edited edge stays the edited one after its ends are merged with another's", () => {
  for (const [index, kept] of [
    [0, [99, 20]],
    [1, [10, 99]],
  ] as const) {
    const { doc } = work(parallel())
      .then((d) => setCell(d, "edges", index, "Weight", 99))
      .then((d) => mergeNodes(d, ["C"], "B"))
      .update(parallel(10, 20));
    expect(weights(doc)).toEqual(kept);
  }
});

test("deleting one of two parallel edges leaves the other following the file", () => {
  const twice = (first: number, second: number) =>
    docOf([
      ["A", "B", { Weight: first }],
      ["A", "B", { Weight: second }],
    ]);
  const { doc, report } = work(twice(1, 2))
    .then((d) => deleteRows(d, "edges", [0]))
    .update(twice(10, 20));
  expect(weights(doc)).toEqual([20]);
  expect(report.editsKept).toBe(0);
});

test("an edge given another end is still the file's edge", () => {
  const { doc, report } = work(parallel())
    .then((d) => setCell(d, "edges", 0, "Target", "C"))
    .update(parallel(10, 20));
  expect(doc.edges.rows.map((r) => `${r.Target}:${r.Weight}`)).toEqual(["C:10", "C:20"]);
  expect(report).toMatchObject({ editsKept: 1, deletionsHeld: 0, keptExtras: 0 });
});

test("an added edge is not taken for one the file has gained", () => {
  const one = docOf([["A", "B", { Weight: 1 }]]);
  const added = work(one)
    .then((d) => addRow(d, "edges"))
    .then((d) => setCell(d, "edges", 1, "Source", "A"))
    .then((d) => setCell(d, "edges", 1, "Target", "B"));
  const { doc } = added.update(
    docOf([
      ["A", "B", { Weight: 10 }],
      ["A", "B", { Weight: 20 }],
    ]),
  );
  expect(weights(doc)).toEqual([10, 20, null]);
});

/* ---- Rows with nothing in a key column ---- */

test("edits to a row with a blank end are kept", () => {
  const half = () => {
    const doc = docOf([["A", "B", { Weight: 1 }]]);
    const rows = [...doc.edges.rows, { Source: "A", Target: null, Weight: 2 }];
    return buildDoc("test", { ...doc.edges, rows }, { mapping: doc.mapping });
  };
  const edited = work(half()).then((d) => setCell(d, "edges", 1, "Weight", 9));
  expect(weights(edited.update(half()).doc)).toEqual([1, 9]);

  const filled = work(half()).then((d) => setCell(d, "edges", 1, "Target", "C"));
  expect(filled.update(half()).doc.edges.rows.map((r) => r.Target)).toEqual(["B", "C"]);

  const deleted = work(half()).then((d) => deleteRows(d, "edges", [1]));
  expect(weights(deleted.update(half()).doc)).toEqual([1]);

  // A row just added has two of them, and is no less added.
  const added = work(half()).then((d) => addRow(d, "edges"));
  expect(added.update(half()).doc.edges.rows).toHaveLength(3);
});

test("a node row given the id it was missing keeps it", () => {
  const nameless = () =>
    docOf(
      [["A", "B"]],
      [
        { Id: "A", Team: "red" },
        { Id: null, Team: "blue" },
        { Id: "B", Team: "red" },
      ],
    );
  const { doc } = work(nameless())
    .then((d) => setCell(d, "nodes", 1, "Id", "D"))
    .update(nameless());
  expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["A", "D", "B"]);
});

test("deleting one of two rows with the same id deletes that one again", () => {
  const twice = () =>
    docOf(
      [["A", "B"]],
      [
        { Id: "A", Team: "first" },
        { Id: "A", Team: "second" },
        { Id: "B", Team: "red" },
      ],
    );
  const one = work(twice()).then((d) => deleteRows(d, "nodes", [0]));
  const { doc } = one.update(twice());
  expect(doc.nodes.rows.map((r) => r.Team)).toEqual(["second", "red"]);
  expect(doc.edges.rows).toHaveLength(1);

  const both = one.then((d) => deleteRows(d, "nodes", [0])).update(twice()).doc;
  expect(both.nodes.rows.map((r) => r.Id)).toEqual(["B"]);
  expect(both.edges.rows).toHaveLength(0);
});

/* ---- Merged and deleted nodes ---- */

test("a merged node that had no edges is merged into again by new ones", () => {
  const nodes = [
    { Id: "A", Team: "red" },
    { Id: "B", Team: "red" },
    { Id: "C", Team: "blue" },
  ];
  const { doc } = work(docOf([["A", "B"]], nodes))
    .then((d) => mergeNodes(d, ["C"], "B"))
    .update(
      docOf(
        [
          ["A", "B"],
          ["A", "C"],
        ],
        nodes,
      ),
    );
  expect(doc.edges.rows.map((r) => r.Target)).toEqual(["B", "B"]);
  expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["A", "B"]);
});

test("a node renamed to the name of a deleted one is not deleted with it", () => {
  const { doc } = work(baseDoc())
    .then((d) => deleteRows(d, "nodes", [2]))
    .then((d) => renameNode(d, "A", "C"))
    .update(baseDoc());
  expect(doc.nodes.rows.map((r) => `${r.Id}:${r.Team}`)).toEqual(["C:red", "B:red"]);
  expect(doc.edges.rows.map((r) => `${r.Source}->${r.Target}`)).toEqual(["C->B"]);
});

test("a node deleted after others were merged into it takes them along", () => {
  const { doc } = work(baseDoc())
    .then((d) => mergeNodes(d, ["C"], "A"))
    .then((d) => deleteRows(d, "nodes", [0]))
    .update(baseDoc());
  expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["B"]);
  expect(doc.edges.rows).toHaveLength(0);
});

test("names passed along in one edit are passed along again", () => {
  // 1 becomes 11 and 11 becomes 1111, all at once.
  const numbered = () => docOf([["1", "11"]]);
  const { doc } = work(numbered())
    .then((d) => replaceInColumn(d, "nodes", "Id", null, (id) => id + id))
    .update(numbered());
  expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["11", "1111"]);
  expect(doc.edges.rows[0]).toMatchObject({ Source: "11", Target: "1111" });
});

/* ---- Columns ---- */

test("what a column is treated as is kept, and so is taking it back", () => {
  const treated = work(baseDoc()).then((d) => setColumnRole(d, "nodes", "Team", "color"));
  const role = (doc: GraphDoc) => doc.nodes.columns.find((c) => c.name === "Team")?.role;
  expect(role(treated.update(baseDoc()).doc)).toBe("color");

  const inferred = setColumnRole(baseDoc(), "nodes", "Team", "url");
  const plain = work(inferred).then((d) => setColumnRole(d, "nodes", "Team", undefined));
  expect(role(plain.update(inferred).doc)).toBeUndefined();
});

test("edges are still known by the file's own ends after the mapping changes", () => {
  const file = () => {
    const doc = docOf([
      ["A", "B", { Weight: 1, Via: "X" }],
      ["A", "B", { Weight: 2, Via: "Y" }],
    ]);
    return { ...doc, edges: { ...doc.edges, columns: [...doc.edges.columns, via] } };
  };
  const via = { name: "Via", type: "text" as const };
  const remap = (doc: GraphDoc) =>
    reconcileNodes({ ...doc, mapping: { ...doc.mapping, target: "Via" } });
  const { doc } = work(file())
    .then((d) => setCell(d, "edges", 1, "Weight", 9))
    .then(remap)
    .then((d) => setCell(d, "edges", 0, "Via", "Z"))
    .update(remap(file()));
  expect(doc.edges.rows.map((r) => `${r.Via}:${r.Weight}`)).toEqual(["Z:1", "Y:9"]);
});

test("a node is renamed again in the columns that were the ends then, and in no other", () => {
  const friends = (source = "Person", target = "Friend") => {
    const names = ["Person", "Friend", "Kind", "Place"];
    const lines = ["ana,ben,work,ben", "ben,cat,work,y", "cat,dan,home,x", "dan,ben,home,cat"];
    const rows = lines.map((line) =>
      Object.fromEntries(line.split(",").map((value, i) => [names[i], value])),
    );
    const columns = names.map((name) => ({ name, type: "text" as const }));
    return buildDoc(
      "friends",
      { name: "Edges", columns, rows },
      {
        mapping: { source, target, attrs: [] },
      },
    );
  };
  const by = (source: string, target: string) => (doc: GraphDoc) =>
    reconcileNodes({ ...doc, mapping: { ...doc.mapping, source, target } });
  const rename = (from: string, to: string) => (doc: GraphDoc) => renameNode(doc, from, to);
  const same = ({ doc, overlay }: ReturnType<typeof work>, incoming: GraphDoc) => {
    for (const held of [overlay, reopen(overlay, doc)]) {
      const once = mergeWithOverlay(doc, held, incoming);
      expect(once.doc.edges.rows).toEqual(doc.edges.rows);
      const twice = mergeWithOverlay(once.doc, once.overlay, incoming);
      expect(twice.doc.edges.rows).toEqual(doc.edges.rows);
    }
  };

  // Other ends chosen after it.
  const moved = work(friends()).then(rename("ben", "Benny")).then(by("Kind", "Place"));
  expect(moved.doc.edges.rows[0]).toMatchObject({ Friend: "Benny", Place: "ben" });
  same(moved, friends("Kind", "Place"));
  // One that is an end both times goes by both names in turn, and is found
  // when the column is called something else, or is gone.
  const again = moved
    .then(rename("ben", "Bengt"))
    .then(by("Friend", "Kind"))
    .then(rename("Benny", "Bea"))
    .then((doc) => renameColumn(doc, "edges", "Friend", "Pal"))
    .then((doc) => deleteColumn(doc, "edges", "Person"));
  expect(again.doc.edges.rows[0]).toEqual({ Pal: "Bea", Kind: "work", Place: "Bengt" });
  same(again, friends("Friend", "Kind"));

  // An end of the user's own in place of one, which then stays as it is.
  const own = work(friends())
    .then((doc) => duplicateColumn(doc, "edges", "Kind"))
    .then(by("Kind copy", "Friend"))
    .then(rename("ben", "Benny"));
  expect(own.doc.edges.rows[1]).toMatchObject({ Person: "ben", Friend: "cat" });
  same(own, friends());
  const back = own.then(by("Person", "Friend")).then(rename("work", "Work"));
  same(back, friends());
});

test("an end the user deleted stays away once a column of their own has its place", () => {
  const by = (source: string, target: string) => (doc: GraphDoc) =>
    reconcileNodes({ ...doc, mapping: { ...doc.mapping, source, target } });
  const without = (name: string) => (doc: GraphDoc) => deleteColumn(doc, "edges", name);
  const file = () =>
    docOf([
      ["A", "B", { Weight: 1 }],
      ["B", "C"],
    ]);
  const edges = ({ doc }: { doc: GraphDoc }) => [
    doc.edges.columns.map((c) => c.name).sort(),
    doc.edges.rows,
    [doc.mapping.source, doc.mapping.target],
  ];
  const same = (held: ReturnType<typeof work>, incoming: GraphDoc) => {
    const once = mergeWithOverlay(held.doc, reopen(held.overlay, held.doc), incoming);
    expect(edges(once)).toEqual(edges(held));
    expect(edges(mergeWithOverlay(once.doc, once.overlay, incoming))).toEqual(edges(held));
  };

  const one = work(file())
    .then((doc) => duplicateColumn(doc, "edges", "Target"))
    .then(by("Source", "Target copy"))
    .then(without("Target"));
  expect(one.doc.edges.rows[0]).toEqual({ Source: "A", "Target copy": "B", Weight: 1 });
  same(one, file());

  // Both of them, and the name put to another use since.
  const both = one
    .then((doc) => duplicateColumn(doc, "edges", "Source"))
    .then(by("Source copy", "Target copy"))
    .then(without("Source"))
    .then((doc) => addColumn(doc, "edges", "Target", "number"))
    .then((doc) => setCell(doc, "edges", 0, "Target", 7));
  expect(both.doc.edges.rows[0]).toMatchObject({ Target: 7, "Target copy": "B" });
  expect(both.doc.edges.columns.map((c) => c.name)).not.toContain("Source");
  same(both, file());

  // A file without the column that has its place needs it for an end again.
  const moved = work(file()).then(by("Source", "Weight")).then(without("Target"));
  const bare = file();
  const back = moved.update(deleteColumn(bare, "edges", "Weight"));
  expect(back.doc.mapping.target).toBe("Target");
  expect(back.doc.edges.rows.map((row) => row.Target)).toEqual(["B", "C"]);
  expect(back.doc.edges.columns.map((c) => c.name)).toEqual(["Source", "Target"]);

  // An edge the file has turned round is turned back to where it was edited.
  const turned = work(withDirection(file(), true))
    .then((doc) => duplicateColumn(doc, "edges", "Target"))
    .then(by("Source", "Target copy"))
    .then(without("Target"))
    .then((doc) => setCell(doc, "edges", 0, "Source", "Z"));
  const kept = turned.update(withDirection(docOf([["B", "A", { Weight: 1 }]]), true));
  expect(kept.doc.edges.rows[0]).toEqual({ Source: "Z", "Target copy": "B", Weight: 1 });
});

test("a deleted column that a new file needs for an end comes back with the edits", () => {
  const NAMES = ["Person", "Friend", "Weight", "Kind"];
  const LINES = ["ana,ben,1,work", "ben,cat,2,home", "cat,dan,3,work"];
  /** The file with only some of its columns, which has the first two as ends. */
  const file = (...names: string[]) => {
    const columns = names.map((name) => ({ name, type: "text" as const }));
    const rows = LINES.map((line) =>
      Object.fromEntries(names.map((name) => [name, line.split(",")[NAMES.indexOf(name)]])),
    );
    const [source, target, ...attrs] = names;
    return buildDoc(
      "mine",
      { name: "Edges", columns, rows },
      { mapping: { source, target, attrs } },
    );
  };
  const by = (target: string) => (doc: GraphDoc) =>
    reconcileNodes({ ...doc, mapping: { ...doc.mapping, target } });
  const type = (row: number, column: string, value: string) => (doc: GraphDoc) =>
    setCell(doc, "edges", row, column, value);
  const cells = (doc: GraphDoc) =>
    doc.edges.rows.map((row) => doc.edges.columns.map(({ name }) => row[name]).join());
  /** Updated, with what is held read back from a saved file. */
  const updated = (held: ReturnType<typeof work>, incoming: GraphDoc) => {
    const next = mergeWithOverlay(held.doc, reopen(held.overlay, held.doc), incoming);
    for (const { column } of [...next.overlay.dirtyCells].map(cellOf)) {
      expect(columnNames(next.doc.edges)).toContain(column);
    }
    return work(next.doc, next.overlay);
  };
  const cellOf = (key: string) => ({ column: splitKey(key).at(-1) });

  // The end that took its place isn't in the new file.
  const moved = work(file(...NAMES))
    .then(by("Kind"))
    .then((doc) => deleteColumn(doc, "edges", "Friend"))
    .then(type(0, "Kind", "mine"));
  const bare = () => file("Person", "Friend", "Weight");
  const first = updated(moved, bare());
  expect(first.doc.mapping).toMatchObject({ source: "Person", target: "Friend" });
  expect(cells(first.doc)).toEqual(["ana,mine,1", "ben,cat,2", "cat,dan,3"]);
  // From then on it is a column like any other, to edit and to rename.
  const second = first
    .then(type(1, "Friend", "Zoe"))
    .then((doc) => renameColumn(doc, "edges", "Friend", "Pal"));
  const third = updated(second, bare());
  expect(columnNames(third.doc.edges)).toEqual(["Person", "Pal", "Weight"]);
  expect(cells(third.doc)).toEqual(["ana,mine,1", "ben,Zoe,2", "cat,dan,3"]);

  // No end was chosen here: it is the new file that makes one of it.
  const plain = work(file(...NAMES))
    .then((doc) => deleteColumn(doc, "edges", "Kind"))
    .then(type(0, "Friend", "mine"));
  const taken = updated(plain, file("Person", "Kind"));
  expect(taken.doc.mapping).toMatchObject({ source: "Person", target: "Kind" });
  expect(cells(taken.doc)).toContain("ana,mine");
  const typed = updated(taken.then(type(1, "Kind", "typed")), file("Person", "Kind"));
  expect(cells(typed.doc)).toEqual(cells(taken.then(type(1, "Kind", "typed")).doc));

  // Its name is now that of a column of the user's own.
  const named = moved
    .then((doc) => addColumn(doc, "edges", "Friend", "text"))
    .then(type(2, "Friend", "note"));
  const beside = updated(named, bare());
  expect(beside.doc.mapping).toMatchObject({ source: "Person", target: "Friend 2" });
  expect(beside.doc.edges.rows).toEqual([
    { Person: "ana", "Friend 2": "mine", Weight: "1", Friend: null },
    { Person: "ben", "Friend 2": "cat", Weight: "2", Friend: null },
    { Person: "cat", "Friend 2": "dan", Weight: "3", Friend: "note" },
  ]);
  expect(updated(beside, bare()).doc.edges.rows).toEqual(beside.doc.edges.rows);

  // A node goes by its new name in it too.
  const renamed = work(file(...NAMES))
    .then((doc) => renameNode(doc, "ben", "Benny"))
    .then(by("Kind"))
    .then((doc) => deleteColumn(doc, "edges", "Friend"))
    // The name of a column of the nodes is no hindrance.
    .then((doc) => addColumn(doc, "nodes", "Friend", "text"));
  const benny = updated(renamed, bare());
  expect(benny.doc.mapping.target).toBe("Friend");
  expect(cells(benny.doc)).toEqual(["ana,Benny,1", "Benny,cat,2", "cat,dan,3"]);
  expect(cells(updated(benny, bare()).doc)).toEqual(cells(benny.doc));
});

test("an update can be edited and updated again", () => {
  const first = work(parallel())
    .then((d) => setCell(d, "edges", 0, "Weight", 99))
    .then((d) => addRow(d, "nodes"))
    .then((d) => mergeNodes(d, ["C"], "B"))
    .update(parallel(10, 20));
  const again = work(first.doc, first.overlay)
    .then((d) => deleteRows(d, "edges", [1]))
    .update(parallel(100, 200));
  expect(weights(again.doc)).toEqual([99]);
  expect(again.doc.nodes.rows.map((r) => r.Id)).toEqual(["A", "B", "New node"]);
});

/* ---- The merge policy, rule by rule ---- */

test("edited cells win, unedited cells track the new file", () => {
  const current = baseDoc();
  const edited = setCell(current, "nodes", 0, "Team", "green");
  const overlay = record(EMPTY_OVERLAY, current, edited);

  // The new file changed both A's and B's teams.
  const incoming = docOf(
    [
      ["A", "B", { Weight: 5 }],
      ["B", "C", { Weight: 2 }],
    ],
    [
      { Id: "A", Team: "purple" },
      { Id: "B", Team: "purple" },
      { Id: "C", Team: "blue" },
    ],
  );
  const { doc, report } = mergeWithOverlay(edited, overlay, incoming);
  const teamOf = (id: string) => doc.nodes.rows.find((r) => r.Id === id)?.Team;
  expect(teamOf("A")).toBe("green");
  expect(teamOf("B")).toBe("purple");
  // Unedited edge weights track the file too.
  expect(doc.edges.rows[0].Weight).toBe(5);
  expect(report.editsKept).toBe(1);
  expect(report.updated).toBeGreaterThan(0);
});

test("a node the file has lost keeps all it has, whatever is done with it", () => {
  const people = (...rows: [string, string | null, string | null][]) =>
    docOf(
      [["ana", "ben"]],
      rows.map(([Id, Team, City]) => ({ Id, Team, City })),
      ["Id", "Team", "City"].map((name) => ({ name, type: "text" })),
    );
  const ana: [string, null, null] = ["ana", null, null];
  const ben: [string, null, string] = ["ben", null, "Bonn"];
  const without = people(ana, ben);
  const again = people(ana, ben, ["fay", "blue", "Oslo"]);
  const rows = (doc: GraphDoc) => doc.nodes.rows.map((row) => Object.values(row));
  const edited = work(people(ana, ben, ["fay", "red", "Oslo"])).then((doc) =>
    setCell(doc, "nodes", 2, "City", "Lima"),
  );
  const { doc, overlay } = edited.update(without);
  expect(rows(doc)).toEqual([ana, ben, ["fay", "red", "Lima"]]);

  for (const held of [overlay, reopen(overlay, doc)]) {
    const kept = work(doc, held);
    // Her team is in no file any more, and ben has it from her.
    for (const into of ["ben", "fay"]) {
      const merged = kept.then((d) => mergeNodes(d, ["ben", "fay"], into));
      expect(rows(merged.doc)).toEqual([ana, [into, "red", "Bonn"]]);
      const once = merged.update(without);
      expect(rows(once.doc)).toEqual(rows(merged.doc));
      expect(rows(mergeWithOverlay(once.doc, once.overlay, without).doc)).toEqual(rows(merged.doc));
    }
    // The file can have her again, and what wasn't edited goes by it.
    expect(rows(kept.update(again).doc)).toEqual([ana, ben, ["fay", "blue", "Lima"]]);
    const renamed = kept.then((d) => renameNode(d, "fay", "Fay"));
    expect(rows(renamed.update(without).doc)).toEqual([ana, ben, ["Fay", "red", "Lima"]]);
    expect(rows(renamed.update(again).doc)).toEqual([ana, ben, ["Fay", "blue", "Lima"]]);
    // Unless she was deleted.
    const deleted = kept.then((d) => deleteRows(d, "nodes", [2]));
    expect(rows(deleted.update(again).doc)).toEqual([ana, ben]);
    const gone = renamed.then((d) => deleteRows(d, "nodes", [2]));
    expect(rows(gone.update(again).doc)).toEqual([ana, ben]);
  }
});

test("deletions hold, and a deleted node keeps its incoming edges out", () => {
  const current = baseDoc();
  const deleted = deleteRows(current, "nodes", [2]);
  const overlay = record(EMPTY_OVERLAY, current, deleted);

  const incoming = baseDoc();
  const { doc, report } = mergeWithOverlay(deleted, overlay, incoming);
  expect(doc.nodes.rows.some((r) => r.Id === "C")).toBe(false);
  expect(doc.edges.rows.some((r) => r.Target === "C")).toBe(false);
  expect(report.deletionsHeld).toBeGreaterThan(0);
});

test("added rows and edited-but-vanished rows outlive the file", () => {
  const current = baseDoc();
  let working = addRow(current, "nodes");
  let overlay = record(EMPTY_OVERLAY, current, working);
  const edited = setCell(working, "nodes", 2, "Team", "gold");
  overlay = record(overlay, working, edited);
  working = edited;

  // The new file has forgotten C entirely and never met the added row.
  const incoming = docOf(
    [["A", "B", { Weight: 1 }]],
    [
      { Id: "A", Team: "red" },
      { Id: "B", Team: "red" },
    ],
  );
  const { doc, report } = mergeWithOverlay(working, overlay, incoming);
  expect(doc.nodes.rows.some((r) => r.Id === "New node")).toBe(true);
  // C was edited, so it survives the file dropping it; its team survives too.
  expect(doc.nodes.rows.find((r) => r.Id === "C")?.Team).toBe("gold");
  expect(report.keptExtras).toBe(2);
});

test("a rename replays onto incoming rows instead of resurrecting the old id", () => {
  const current = baseDoc();
  const renamed = renameNode(current, "B", "Bee");
  const overlay = record(EMPTY_OVERLAY, current, renamed);

  const incoming = baseDoc(); // still says B everywhere
  const { doc } = mergeWithOverlay(renamed, overlay, incoming);
  expect(doc.nodes.rows.some((r) => r.Id === "B")).toBe(false);
  expect(doc.nodes.rows.some((r) => r.Id === "Bee")).toBe(true);
  expect(doc.edges.rows.filter((r) => r.Source === "Bee" || r.Target === "Bee")).toHaveLength(2);
});

test("a merge of two ids keeps merging what the file sends", () => {
  const current = baseDoc();
  const merged = mergeNodes(current, ["C"], "B");
  const overlay = record(EMPTY_OVERLAY, current, merged);

  const incoming = docOf(
    [
      ["A", "B", { Weight: 1 }],
      ["B", "C", { Weight: 2 }],
      ["C", "A", { Weight: 3 }],
    ],
    [
      { Id: "A", Team: "red" },
      { Id: "B", Team: "red" },
      { Id: "C", Team: "blue" },
    ],
  );
  const { doc } = mergeWithOverlay(merged, overlay, incoming);
  expect(doc.nodes.rows.some((r) => r.Id === "C")).toBe(false);
  // C's fresh edge arrives, renamed onto B.
  expect(doc.edges.rows.some((r) => r.Source === "B" && r.Target === "A")).toBe(true);
});

const cities = (...rows: [string, number | null][]) =>
  docOf(
    rows.map(([id]) => [id, "Boston"]),
    rows.map(([Id, Pop]) => ({ Id, Pop })),
    [
      { name: "Id", type: "text" },
      { name: "Pop", type: "number" },
    ],
  );
const named = (doc: GraphDoc, id: string) => doc.nodes.rows.filter((row) => row.Id === id);

test("a node others were merged into follows the file, however many goes it took", () => {
  const file = work(cities(["New York", 8], ["NYC", 9], ["N.Y.", 7]));
  const later = () => cities(["New York", 80], ["NYC", 90], ["N.Y.", 70]);
  const ways = {
    "one by one": file
      .then((doc) => mergeNodes(doc, ["NYC"], "New York"))
      .then((doc) => mergeNodes(doc, ["N.Y."], "New York")),
    "all at once": file.then((doc) => mergeNodes(doc, ["NYC", "N.Y."], "New York")),
    "after a rename": file
      .then((doc) => renameNode(doc, "New York", "NY"))
      .then((doc) => renameNode(doc, "NY", "New York"))
      .then((doc) => mergeNodes(doc, ["NYC", "N.Y."], "New York")),
  };
  for (const [way, merged] of Object.entries(ways)) {
    for (const overlay of [merged.overlay, reopen(merged.overlay, merged.doc)]) {
      const updated = work(merged.doc, overlay).update(later());
      expect(named(updated.doc, "New York"), way).toEqual([{ Id: "New York", Pop: 80 }]);
      expect(updated.report.editsKept, way).toBe(0);
    }
  }
});

test("a merge in two goes fills a blank from the same node each time", () => {
  const file = () => cities(["a", null], ["b", 2], ["c", 3]);
  const merged = work(file())
    .then((doc) => mergeNodes(doc, ["c"], "a"))
    .then((doc) => mergeNodes(doc, ["b"], "a"));
  expect(named(merged.doc, "a")).toEqual([{ Id: "a", Pop: 3 }]);
  expect(named(merged.update(file()).doc, "a")).toEqual([{ Id: "a", Pop: 3 }]);
  const later = merged.update(cities(["a", null], ["b", 20], ["c", 30]));
  expect(named(later.doc, "a")).toEqual([{ Id: "a", Pop: 30 }]);
});

test("one of two rows with the same id follows the file under the id it was given", () => {
  const file = (by: number) => cities(["a", by], ["c", 2 * by], ["c", 3 * by]);
  const edited = work(file(1)).then((doc) => setCell(doc, "nodes", 2, "Id", "Boston"));
  expect(named(edited.doc, "Boston")).toEqual([{ Id: "Boston", Pop: 3 }]);
  const { doc } = edited.update(file(10));
  expect(named(doc, "c")).toEqual([{ Id: "c", Pop: 20 }]);
  expect(named(doc, "Boston")).toEqual([{ Id: "Boston", Pop: 30 }]);
});

/** A file of two edges and three nodes, its columns named as given. */
const fileNaming = (source: string, target: string, id: string) =>
  buildDoc(
    "test",
    {
      name: "Edges",
      columns: [source, target, "Kind"].map((name) => ({ name, type: "text" as const })),
      rows: [
        { [source]: "a", [target]: "b", Kind: "x" },
        { [source]: "b", [target]: "c", Kind: "y" },
      ],
    },
    {
      mapping: { source, target, attrs: [] },
      nodes: {
        name: "Nodes",
        columns: [id, "Team"].map((name) => ({ name, type: "text" as const })),
        rows: ["a", "b", null].map((value) => ({ [id]: value, Team: "red" })),
      },
    },
  );

test("rows added here keep their id and ends when the file names those columns otherwise", () => {
  const edited = work(fileNaming("Source", "Target", "Id"))
    .then((doc) => addRow(doc, "edges"))
    .then((doc) => setCell(doc, "edges", 2, "Source", "a"))
    .then((doc) => setCell(doc, "edges", 2, "Target", "z"))
    .then((doc) => addRow(doc, "nodes"))
    .then((doc) => setCell(doc, "nodes", doc.nodes.rows.length - 1, "Id", "mine"));
  const { doc } = edited.update(fileNaming("From", "To", "Name"));
  expect(doc.edges.rows.at(-1)).toEqual({ From: "a", To: "z", Kind: null });
  expect(doc.nodes.rows.map((row) => row.Name)).toEqual(
    expect.arrayContaining(["a", "b", "c", "z", "mine"]),
  );
  expect(doc.nodes.rows.filter((row) => row.Name === null)).toHaveLength(1);
});

test("an end or an id typed here outlives the file naming its column otherwise, twice", () => {
  const edited = work(fileNaming("Source", "Target", "Id"))
    .then((doc) => setCell(doc, "edges", 1, "Target", "a"))
    .then((doc) => setCell(doc, "nodes", 2, "Id", "mine"));
  const once = edited.update(fileNaming("From", "To", "Name"));
  const twice = mergeWithOverlay(once.doc, once.overlay, fileNaming("Source", "Target", "Id"));
  for (const [{ doc }, target] of [
    [once, "To"],
    [twice, "Target"],
  ] as const) {
    expect(doc.edges.rows[1][target]).toBe("a");
    expect(doc.nodes.rows[2]).toEqual({ [doc.nodeIdColumn]: "mine", Team: "red" });
  }
});

test("user columns replay onto the new file, values and all", () => {
  const current = baseDoc();
  let working = addColumn(current, "nodes", "Notes");
  let overlay = record(EMPTY_OVERLAY, current, working);
  const filled = fillColumn(working, "nodes", "Notes", "checked", false, null);
  overlay = record(overlay, working, filled);
  working = filled;

  const incoming = baseDoc();
  const { doc } = mergeWithOverlay(working, overlay, incoming);
  expect(doc.nodes.columns.some((c) => c.name === "Notes")).toBe(true);
  expect(doc.nodes.rows.every((r) => r.Notes === "checked")).toBe(true);
});

test("edge edits ride occurrence keys, best effort when the counts drift", () => {
  const current = docOf([
    ["A", "B", { Weight: 1 }],
    ["A", "B", { Weight: 2 }],
  ]);
  const edited = setCell(current, "edges", 1, "Weight", 99);
  const overlay = record(EMPTY_OVERLAY, current, edited);

  // Same file again: the second A-B row keeps the edit.
  const same = mergeWithOverlay(edited, overlay, current).doc;
  expect(same.edges.rows.map((r) => r.Weight)).toEqual([1, 99]);

  // A file with only one A-B row: the edited second occurrence is absent,
  // but the edit marked it, so it is kept as an extra row. Documented trade.
  const thinner = docOf([["A", "B", { Weight: 7 }]]);
  const { doc } = mergeWithOverlay(edited, overlay, thinner);
  expect(doc.edges.rows).toHaveLength(2);
  expect(doc.edges.rows[0].Weight).toBe(7);
  expect(doc.edges.rows[1].Weight).toBe(99);
});

/**
 * At this size a pass over every edit for each row runs for the best part of a
 * minute, so the test's own time limit is what notices one coming back.
 */
/** Rows of an undirected graph, each with its ends in the order of the alphabet. */
const pairsOf = (doc: GraphDoc) =>
  doc.edges.rows.map((r) => `${[r.Source, r.Target].sort().join("-")} ${r.Weight}`);

const undirected = (...edges: [string, string, number][]) =>
  withDirection(docOf(edges.map(([s, t, Weight]) => [s, t, { Weight }])), true);

test("an undirected edge is the same one with its ends the other way round", () => {
  const worked = work(undirected(["A", "B", 1], ["B", "C", 2], ["C", "D", 3]))
    .then((d) => setCell(d, "edges", 0, "Weight", 99))
    .then((d) => deleteRows(d, "edges", [1]));
  const turned = undirected(["B", "A", 10], ["C", "B", 20], ["D", "C", 30]);
  const updated = worked.update(turned);
  expect(pairsOf(updated.doc)).toEqual(["A-B 99", "C-D 30"]);
  expect(updated.report).toMatchObject({ added: 0, editsKept: 1, deletionsHeld: 1, keptExtras: 0 });

  // Again with either file, after a save.
  const back = work(updated.doc, reopen(updated.overlay, updated.doc));
  expect(pairsOf(back.update(turned).doc)).toEqual(["A-B 99", "C-D 30"]);
  const first = undirected(["A", "B", 1], ["B", "C", 2], ["C", "D", 3]);
  expect(pairsOf(back.update(first).doc)).toEqual(["A-B 99", "C-D 3"]);

  // With a direction, they are other edges.
  const directed = work(withDirection(worked.doc, false), worked.overlay);
  expect(directed.update(withDirection(turned, false)).doc.edges.rows).toHaveLength(4);
});

test("several edges between two nodes are told apart by their order when they are turned", () => {
  const file = undirected(["A", "B", 1], ["A", "B", 2], ["B", "A", 3], ["A", "B", 4]);
  const worked = work(file)
    .then((d) => setCell(d, "edges", 2, "Weight", 99))
    .then((d) => deleteRows(d, "edges", [1]));
  const again = (...ends: ["A" | "B", "A" | "B"][]) =>
    pairsOf(
      worked.update(
        undirected(...ends.map(([s, t], i): [string, string, number] => [s, t, 10 * (i + 1)])),
      ).doc,
    );
  // As it was, all one way, all the other way, and with one more.
  expect(again(["A", "B"], ["A", "B"], ["B", "A"], ["A", "B"])).toEqual([
    "A-B 10",
    "A-B 99",
    "A-B 40",
  ]);
  expect(again(["A", "B"], ["A", "B"], ["A", "B"], ["A", "B"])).toEqual([
    "A-B 10",
    "A-B 99",
    "A-B 40",
  ]);
  expect(again(["B", "A"], ["B", "A"], ["B", "A"], ["B", "A"])).toEqual([
    "A-B 10",
    "A-B 99",
    "A-B 40",
  ]);
  expect(again(["B", "A"], ["B", "A"], ["B", "A"], ["B", "A"], ["A", "B"])).toEqual([
    "A-B 10",
    "A-B 99",
    "A-B 40",
    "A-B 50",
  ]);
});

test("a file that has a pair both ways round keeps the two apart", () => {
  const worked = work(undirected(["A", "B", 1], ["B", "A", 2])).then((d) =>
    setCell(d, "edges", 1, "Weight", 99),
  );
  expect(pairsOf(worked.update(undirected(["B", "A", 20], ["A", "B", 10])).doc)).toEqual([
    "A-B 99",
    "A-B 10",
  ]);
  // One of them gone, and another there besides.
  expect(pairsOf(worked.update(undirected(["B", "A", 20])).doc)).toEqual(["A-B 99"]);
  expect(
    pairsOf(worked.update(undirected(["A", "B", 10], ["B", "A", 20], ["B", "A", 30])).doc),
  ).toEqual(["A-B 10", "A-B 99", "A-B 30"]);
});

test("a turned edge is known through a rename, and gets an edited end where it was", () => {
  const worked = work(undirected(["A", "B", 1], ["A", "C", 2], ["C", "D", 3]))
    .then((d) => setCell(d, "edges", 1, "Weight", 99))
    .then((d) => mergeNodes(d, ["C"], "B"))
    .then((d) => setCell(d, "edges", 2, "Target", "E"));
  const turned = undirected(["B", "A", 10], ["C", "A", 20], ["D", "C", 30]);
  const { doc, overlay } = worked.update(turned);
  expect(pairsOf(doc)).toEqual(["A-B 10", "A-B 99", "B-E 30"]);

  // Edited once it has been turned, it is the end as it stood by then.
  const later = work(doc, overlay).then((d) => setCell(d, "edges", 0, "Target", "E"));
  expect(pairsOf(later.update(turned).doc)).toEqual(["B-E 10", "A-B 99", "B-E 30"]);
});

test("work done before the graph was called undirected counts as well", () => {
  const worked = work(withDirection(undirected(["A", "B", 1], ["B", "C", 2], ["C", "D", 3]), false))
    .then((d) => setCell(d, "edges", 0, "Weight", 99))
    .then((d) => deleteRows(d, "edges", [1]))
    .then((d) => withDirection(d, true))
    .then((d) => setCell(d, "edges", 1, "Weight", 98));
  const turned = undirected(["B", "A", 10], ["C", "B", 20], ["D", "C", 30]);
  expect(pairsOf(worked.update(turned).doc)).toEqual(["A-B 99", "C-D 98"]);
});

test("many edits, renames and deletions replay on a large table", () => {
  const size = 30_000;
  const file = (bump: number) =>
    docOf(
      Array.from({ length: size }, (_, i): [string, string, Row] => [
        `a${i}`,
        `b${i % 1000}`,
        { Weight: i + bump },
      ]),
    );
  const loaded = file(0);
  const steps = [
    (doc: GraphDoc) => fillColumn(doc, "edges", "Weight", -1, false, null),
    (doc: GraphDoc) => retypeColumn(doc, "edges", "Weight", "text"),
    (doc: GraphDoc) => replaceInColumn(doc, "nodes", "Id", null, (id) => `n-${id}`),
    (doc: GraphDoc) =>
      deleteRows(
        doc,
        "edges",
        doc.edges.rows.flatMap((_, i) => (i % 2 === 0 ? [i] : [])),
      ),
  ];
  let doc = loaded;
  let overlay = EMPTY_OVERLAY;
  for (const step of steps) {
    const next = step(doc);
    overlay = record(overlay, doc, next);
    doc = next;
  }

  const merged = mergeWithOverlay(doc, overlay, file(1));
  expect(merged.report.deletionsHeld).toBe(size / 2);
  expect(merged.report.editsKept).toBe(size / 2);
  expect(merged.doc.edges.rows[0]).toMatchObject({ Source: "n-a1", Target: "n-b1", Weight: "-1" });
});

test("tens of thousands of nodes merged into one are recorded in good time", () => {
  const size = 60_000;
  const file = docOf(
    Array.from({ length: size }, (_, i): [string, string] => [`n-${i}`, `n-${(i * 7) % size}`]),
  );
  const { doc, overlay } = work(file).then((d) =>
    replaceInColumn(d, "nodes", "Id", null, (id) => id.slice(0, 1)),
  );
  expect(doc.nodes.rows).toHaveLength(1);
  expect(overlay.idRenames).toHaveLength(size);
});

/** The overlay after a save, and after whatever else a workspace has been through. */
const reopen = (overlay: EditsOverlay, doc: GraphDoc) => {
  const json = validOverlay(JSON.parse(JSON.stringify(overlayToJson(overlay, doc))));
  if (json === null) throw new Error("The overlay came back empty.");
  return overlayFromJson(json, doc);
};

test("the overlay survives its trip through JSON, and junk does not", () => {
  const current = baseDoc();
  const edited = setCell(current, "nodes", 0, "Team", "green");
  const overlay = record(EMPTY_OVERLAY, current, edited);

  const back = reopen(overlay, edited);
  expect(back).toEqual(overlay);
  expect(overlayIsEmpty(back)).toBe(false);

  expect(validOverlay(null)).toBeNull();
  expect(validOverlay({ dirtyCells: "everything" })).toBeNull();
  const junky = validOverlay({
    dirtyCells: ["ok", 7, null],
    tombstones: [],
    addedRows: [],
    idRenames: [{ from: "a", to: "b" }, { from: 1 }],
    columnOps: [
      { op: "add", table: "nodes", name: "x", type: "text", after: "later" },
      { op: "explode", table: "nodes" },
      { op: "add", table: "elsewhere", name: "x", type: "text" },
      { op: "role", table: "nodes", name: "x", role: "hat" },
    ],
    folded: -1,
    ends: { source: "Source" },
    rowKeys: {
      nodes: "all",
      edges: [
        [0, "edges"],
        [-1, "edges"],
        ["0", "edges"],
        [99, "edges"],
      ],
    },
  });
  expect(junky).toEqual({
    dirtyCells: ["ok"],
    tombstones: [],
    addedRows: [],
    idRenames: [{ from: "a", to: "b" }],
    columnOps: [{ op: "add", table: "nodes", name: "x", type: "text" }],
    rowKeys: {
      nodes: [],
      edges: [
        [0, "edges"],
        [99, "edges"],
      ],
    },
  });
  if (junky === null) return;
  // An index past the end names no row, and gives the list none.
  expect(overlayFromJson(junky, current).rowKeys?.edges).toHaveLength(2);
});

test("a reopened overlay still knows which row is which", () => {
  const worked = work(parallel())
    .then((d) => setCell(d, "edges", 1, "Weight", 99))
    .then((d) => mergeNodes(d, ["C"], "B"));
  const back = work(worked.doc, reopen(worked.overlay, worked.doc));
  expect(weights(back.update(parallel(10, 20)).doc)).toEqual([10, 99]);
});

test("a projection says so through a save, and nothing is recorded over it", () => {
  const { doc } = projectBipartite(baseDoc(), "source");
  const edited = setCell(doc, "edges", 0, SHARED_COUNT, 9);
  const overlay = record(PROJECTED_OVERLAY, doc, edited);
  expect(overlay).toBe(PROJECTED_OVERLAY);
  expect(overlayIsEmpty(overlay)).toBe(false);
  expect(reopen(overlay, edited).projected).toBe(true);
});

test("a projection saved by version 0.3.0 is known for one", () => {
  const saved = {
    dirtyCells: [],
    tombstones: [compoundKey("edges", "A", "B", 0)],
    addedRows: [],
    idRenames: [],
    columnOps: [
      { op: "add", table: "edges", name: SHARED_COUNT, type: "number" },
      { op: "delete", table: "edges", name: "Weight" },
    ],
  };
  const json = validOverlay(saved);
  if (json === null) throw new Error("The overlay came back empty.");
  const { doc } = projectBipartite(baseDoc(), "source");
  expect(overlayFromJson(json, doc).projected).toBe(true);
  // A column of the same name added to an ordinary table is just that.
  const plain = addColumn(baseDoc(), "edges", SHARED_COUNT, "number");
  expect(overlayFromJson(json, plain).projected).toBe(false);
});

test("nodes merged one after another in version 0.3.0 merge in that order again", () => {
  const people = (a: number | null, b: number | null, c: number | null) =>
    docOf(
      [
        ["a", "d"],
        ["b", "d"],
        ["c", "d"],
      ],
      [
        { Id: "a", Pop: a },
        { Id: "b", Pop: b },
        { Id: "c", Pop: c },
        { Id: "d", Pop: null },
      ],
      [
        { name: "Id", type: "text" },
        { name: "Pop", type: "number" },
      ],
    );
  // What it saved after renaming c to a, which was still blank, and then b.
  const json = validOverlay({
    dirtyCells: [],
    tombstones: [],
    addedRows: [],
    idRenames: [
      { from: "c", to: "a" },
      { from: "b", to: "a" },
    ],
    columnOps: [],
  });
  if (json === null) throw new Error("The overlay came back empty.");
  const current = renameNode(renameNode(people(null, null, null), "c", "a"), "b", "a");
  const { doc } = mergeWithOverlay(current, overlayFromJson(json, current), people(null, 20, 30));
  expect(doc.nodes.rows[0]).toEqual({ Id: "a", Pop: 30 });
});

/**
 * Version 0.3.0 rewrote every key with each rename, and nothing in the file
 * says so. This is what it saved after renaming B to Bee, setting Bee's team
 * and the weight of its edge to C, and deleting the edge from A.
 */
test("a workspace saved before the keys were the file's own still updates", () => {
  const current = docOf(
    [["Bee", "C", { Weight: 9 }]],
    [
      { Id: "A", Team: "red" },
      { Id: "Bee", Team: "gold" },
      { Id: "C", Team: "blue" },
    ],
  );
  const json = validOverlay({
    dirtyCells: [
      compoundKey("nodes", "Bee", "Team"),
      compoundKey("edges", "Bee", "C", 0, "Weight"),
    ],
    tombstones: [compoundKey("edges", "A", "Bee", 0)],
    addedRows: [],
    idRenames: [{ from: "B", to: "Bee" }],
    columnOps: [],
  });
  if (json === null) throw new Error("The overlay came back empty.");
  const opened = work(current, overlayFromJson(json, current));
  const tables = (doc: GraphDoc) => [doc.nodes.rows, doc.edges.rows];
  expect(tables(opened.update(baseDoc()).doc)).toEqual(tables(current));

  // And it can be worked on, saved and updated from there.
  const further = opened.then((d) => renameNode(d, "Bee", "Bea"));
  const back = work(further.doc, reopen(further.overlay, further.doc));
  const { doc } = back.update(baseDoc());
  expect(doc.nodes.rows.map((r) => `${r.Id}:${r.Team}`)).toEqual(["A:red", "Bea:gold", "C:blue"]);
  expect(doc.edges.rows).toEqual([{ Source: "Bea", Target: "C", Weight: 9 }]);
});
