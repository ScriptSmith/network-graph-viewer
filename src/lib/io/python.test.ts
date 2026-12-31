/**
 * The other end of the notebook widget.
 *
 * The Python package writes a workspace and this reads it. Neither side can
 * see the other, so both are pinned to committed fixtures: Python asserts it
 * still builds those files, and this asserts the app can still open them. A
 * change to either end that the other has not heard about fails here.
 */
import { expect, test } from "vitest";
import text from "../../../python/tests/fixtures/workspace.json?raw";
import undirectedText from "../../../python/tests/fixtures/undirected.json?raw";
import columnTypes from "../../../python/tests/fixtures/column_types.json";
import endpointColumns from "../../../python/tests/fixtures/endpoint_columns.json";
import { parseWorkspace } from "./ngv";
import { applyStyle, buildBaseGraph } from "../graph";
import { networkMetrics, toMetricGraph } from "../metrics";
import { guessMapping, inferColumns } from "../parse";

test("a workspace written by the Python package opens as a document", () => {
  const { doc } = parseWorkspace(text, "fallback");

  expect(doc.name).toBe("Team");
  expect(doc.nodeIdColumn).toBe("Id");
  expect(doc.nodesDeclared).toBe(false);
  expect(doc.mapping).toEqual({ source: "from", target: "to", attrs: ["weight", "team"] });
  expect(doc.edges.columns.map((c) => c.type)).toEqual(["text", "text", "number", "text"]);
  expect(doc.nodes.rows.map((r) => r.Id)).toEqual(["ana", "ben", "cleo"]);
});

test("a workspace from Python says that nothing has been edited in it yet", () => {
  for (const written of [text, undirectedText]) {
    expect(parseWorkspace(written, "fallback").workspace.edits).toBeNull();
  }
});

test("and draws the graph it describes, styled the way it asked", () => {
  const { doc, workspace } = parseWorkspace(text, "fallback");
  const graph = applyStyle(buildBaseGraph(doc), doc, workspace.style);

  expect(graph.nodes.map((n) => n.id).sort()).toEqual(["ana", "ben", "cleo"]);
  expect(graph.links).toHaveLength(3);

  // `color="team"` on the Python side is a `column:` token here, and the
  // column lives on the edges, so it reaches the nodes by projection.
  expect(workspace.style.nodeColor).toBe("column:team");
  expect(graph.groups).toEqual(["design", "research"]);
  expect(new Map(graph.nodes.map((n) => [n.id, n.group])).get("ben")).toBe("design");
});

test("an undirected networkx graph is one here, and the other fixture is not", () => {
  const { doc } = parseWorkspace(undirectedText, "fallback");
  expect(doc.undirected).toBe(true);
  // A triangle, which has every edge it can only if none of them points anywhere.
  expect(networkMetrics(toMetricGraph(buildBaseGraph(doc))).density).toBe(1);
  expect(parseWorkspace(text, "fallback").doc).not.toHaveProperty("undirected");
});

test("the fixture carries nothing a cell cannot hold", () => {
  const { doc } = parseWorkspace(text, "fallback");
  for (const table of [doc.edges, doc.nodes]) {
    for (const row of table.rows) {
      for (const value of Object.values(row)) {
        expect(["string", "number", "boolean"]).toContain(value === null ? "string" : typeof value);
      }
    }
  }
});

test.each(columnTypes)("$column of $values is $type", ({ column, values, type }) => {
  // The rule in `infer.ts`, which Python applies to records and edge tuples. It
  // reads the same file, so a value the two take differently belongs in there.
  const rows = values.map((value) => ({ [column]: value }));
  expect(inferColumns(rows, [column])[0].type).toBe(type);
});

test.each(endpointColumns)("the same ends are found in $columns", ({ columns, source, target }) => {
  // Python guesses the ends of a DataFrame by the rule `guessMapping` uses, and
  // reads this same file to prove it. A name added to either rule needs a case.
  const table = {
    name: "Edges",
    columns: columns.map((name) => ({ name, type: "text" as const })),
    rows: [],
  };
  expect(guessMapping(table)).toMatchObject({ source, target });
});
