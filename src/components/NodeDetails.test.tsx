/**
 * @vitest-environment jsdom
 *
 * The inspector over rows with cells missing. A node that only the edges name
 * gets a row holding its id and nothing else, and selecting it has to work.
 */
import { afterEach, expect, test } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { buildDoc, withDirection } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { DEFAULT_STYLE, type Table } from "../types";
import { resolvePalette } from "../theme";
import { EdgeDetails } from "./EdgeDetails";
import { NodeDetails } from "./NodeDetails";

const edges: Table = {
  name: "Edges",
  columns: [
    { name: "source", type: "text" },
    { name: "target", type: "text" },
    { name: "since", type: "number" },
  ],
  rows: [{ source: "a", target: "zed" }],
};
const nodes: Table = {
  name: "Nodes",
  columns: [
    { name: "Id", type: "text" },
    { name: "dept", type: "text" },
    { name: "photo", type: "text", role: "image" },
  ],
  rows: [{ Id: "a", dept: "design", photo: null }],
};
const doc = buildDoc("strangers", edges, { nodes });
const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);
const shared = {
  doc,
  graph,
  style: DEFAULT_STYLE,
  palette: resolvePalette(DEFAULT_STYLE),
  colors: new Map<string, string>(),
};

function render(ui: ReactElement): HTMLElement {
  const el = document.createElement("div");
  document.body.append(el);
  act(() => createRoot(el).render(ui));
  return el;
}

afterEach(() => document.body.replaceChildren());

const nothing = () => {};

/** The inspector on one node of a graph. */
const inspect = (selectedId: string, given: Partial<typeof shared> = {}) =>
  render(
    <NodeDetails
      {...shared}
      {...given}
      selectedId={selectedId}
      pinned={false}
      onTogglePin={nothing}
      allowRemoteImages={false}
      egoDepth={null}
      onExpandFrom={nothing}
      onEgoDepthChange={nothing}
      onClearExpand={nothing}
      egoWhere={undefined}
      onEgoWhereChange={nothing}
      pathArmed={false}
      pathDirected={false}
      onPathDirectedChange={nothing}
      onPathFrom={nothing}
      onCancelPath={nothing}
      onDistancesFrom={nothing}
      distancesColumn={null}
      onRemoveDistances={nothing}
      onSelect={nothing}
    />,
  );

test("a node with no cells of its own lists no attributes", () => {
  const el = inspect("zed");
  expect(el.querySelector("h3")?.textContent).toBe("zed");
  expect(el.querySelectorAll(".edge-attr")).toHaveLength(0);
  expect(el.textContent).not.toContain("undefined");
});

test("the connections of an undirected graph keep the order of the rows, whichever way round", () => {
  const listed = (rows: { source: string; target: string }[]) => {
    const doc = withDirection(buildDoc("friends", { ...edges, rows }), true);
    const graph = applyStyle(buildBaseGraph(doc), doc, DEFAULT_STYLE);
    const others = inspect("b", { doc, graph }).querySelectorAll(".edge-other");
    return [...others].map((other) => other.textContent);
  };
  const rows = ["a", "c", "d"].map((source) => ({ source, target: "b" }));
  expect(listed(rows)).toEqual(["a", "c", "d"]);
  expect(listed(rows.with(1, { source: "b", target: "c" }))).toEqual(["a", "c", "d"]);
});

test("an edge row that is missing a cell does not list it", () => {
  const el = render(
    <EdgeDetails
      {...shared}
      edge={{ source: "a", target: "zed" }}
      edgeColors={new Map()}
      onSelectNode={() => {}}
      onClear={() => {}}
    />,
  );
  expect(el.querySelectorAll(".edge-attr")).toHaveLength(0);
  expect(el.textContent).not.toContain("undefined");
});
