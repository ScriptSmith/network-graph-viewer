/**
 * @vitest-environment jsdom
 */
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { WORKING_SET_LIMIT } from "../lib/source/limits";
import type { Table } from "../types";
import { DataTable } from "./DataTable";

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // The rows are virtualized, so a pane with no size draws none of them.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const nothing = () => {};

/** The table on a page, with nothing asked of it beyond `props`. */
function draw(table: Table, props: Partial<ComponentProps<typeof DataTable>>): HTMLElement {
  const el = document.createElement("div");
  document.body.append(el);
  act(() => {
    createRoot(el).render(
      <DataTable
        table={table}
        target="nodes"
        visible={new Set(table.rows)}
        onlyVisible={false}
        addedIndex={null}
        search=""
        groupBy=""
        aggregation="count"
        columnVisibility={{}}
        onColumnVisibilityChange={nothing}
        columnFilter={() => undefined}
        onColumnFilterChange={nothing}
        filteredColumns={new Set()}
        onShownCountChange={nothing}
        selection={null}
        selectedRows={new Set()}
        rowTarget={() => null}
        nodeColumns={["Id"]}
        onSelect={nothing}
        onEditCell={nothing}
        onDeleteRow={nothing}
        structuralColumns={new Set(["Id"])}
        nodeIdColumn="Id"
        onBulkEdit={nothing}
        onRenameColumn={nothing}
        onDeleteColumn={nothing}
        {...props}
      />,
    );
  });
  return el;
}

test("a cell missing from its row is grouped with the blank ones", () => {
  const table: Table = {
    name: "Nodes",
    columns: [
      { name: "Id", type: "text" },
      { name: "dept", type: "text" },
    ],
    // The last is the row a node gets when only the edges name it.
    rows: [{ Id: "a", dept: "design" }, { Id: "b", dept: null }, { Id: "zed" }],
  };
  const el = draw(table, { groupBy: "dept" });
  const groups = [...el.querySelectorAll("tbody strong")].map((group) => group.textContent);
  expect(groups).toEqual(["design (1)", "(blank) (2)"]);
});

test("an amount typed among numbers is in the sums as well", () => {
  const text = { key: "paid", id: false, delimiter: "," };
  const table: Table = {
    name: "Nodes",
    columns: [
      { name: "Id", type: "text" },
      { name: "dept", type: "text" },
      { name: "paid", type: "number", text },
    ],
    rows: [
      { Id: "a", dept: "design", paid: 1.5 },
      { Id: "b", dept: "design", paid: "$20" },
      { Id: "c", dept: "design", paid: "soon" },
    ],
  };
  const el = draw(table, { groupBy: "dept", aggregation: "sum" });
  expect(el.querySelector(".dt-agg")?.textContent).toBe("21.5");
});

test("a table of the most rows the app opens can be searched", () => {
  const table: Table = {
    name: "Nodes",
    columns: [{ name: "Id", type: "text" }],
    rows: Array.from({ length: WORKING_SET_LIMIT }, (_, i) => ({ Id: `row ${i}` })),
  };
  const el = draw(table, { search: "row 1999" });
  expect(el.querySelector("tbody")?.textContent).toContain("row 1999");
}, 30_000);
