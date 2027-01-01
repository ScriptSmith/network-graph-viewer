/**
 * @vitest-environment jsdom
 *
 * The inspector over rows with cells missing. A node that only the edges name
 * gets a row holding its id and nothing else, and selecting it has to work.
 */
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { setColumnRole } from "../lib/bulk";
import { applyComputedColumns, buildDoc, withDirection } from "../lib/doc";
import { applyStyle, buildBaseGraph } from "../lib/graph";
import { scriptMethod } from "../lib/methods";
import { DEFAULT_STYLE, type GraphStyle, type Table } from "../types";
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

test("an address that a script wrote is no link, and opens only when pressed", () => {
  const address = "https://pages.example/?about=a";
  const column = { name: "page", type: "number" as const, values: { a: address } };
  const subject = { nodes: 2, edges: 1, undirected: false, filters: [] };
  const written = applyComputedColumns(
    doc,
    { nodeColumns: [column], edgeColumns: [], summary: {} },
    undefined,
    () => scriptMethod("return {};", subject),
  );
  const paged = setColumnRole(written, "nodes", "page", "url");
  const el = inspect("a", {
    doc: paged,
    graph: applyStyle(buildBaseGraph(paged), paged, DEFAULT_STYLE),
  });
  expect(el.querySelector("a")).toBeNull();
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  onTestFinished(() => open.mockRestore());
  const page = [...el.querySelectorAll("button")].find((b) => b.textContent === address);
  expect(page?.title).toContain("A script wrote this address.");
  // On a touch screen nobody sees a title before they press, so there it is on the page.
  expect(page?.nextElementSibling?.className).toContain("touch-only");
  expect(page?.nextElementSibling?.textContent).toBe(page?.title);
  act(() => page?.click());
  expect(open.mock.calls).toEqual([[address, "_blank", "noopener,noreferrer"]]);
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

test("the details say what the rows of an edge make of its width", () => {
  const rows = [1, 2, 6].map((since) => ({ source: "a", target: "b", since }));
  const doc = buildDoc("often", { ...edges, rows });
  const details = (style: GraphStyle) => {
    const given = { doc, graph: applyStyle(buildBaseGraph(doc), doc, style), style };
    const edge = render(
      <EdgeDetails
        {...shared}
        {...given}
        edge={{ source: "a", target: "b" }}
        edgeColors={new Map()}
        onSelectNode={nothing}
        onClear={nothing}
      />,
    );
    const node = inspect("a", given);
    return [edge.querySelector(".insp-meta"), node.querySelector(".edge-card .note")].map(
      (el) => el?.textContent,
    );
  };
  const width: GraphStyle = { ...DEFAULT_STYLE, edgeWidth: "column:since" };
  expect(details(DEFAULT_STYLE)).toEqual(["3 rows", "+2 more rows"]);
  expect(details(width)).toEqual(["3 rows, since averages 3", "+2 more rows, since averages 3"]);
  expect(details({ ...width, edgeWidthMerge: "sum" })).toEqual([
    "3 rows, since adds up to 9",
    "+2 more rows, since adds up to 9",
  ]);
});
