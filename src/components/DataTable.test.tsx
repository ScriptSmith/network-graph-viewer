/**
 * @vitest-environment jsdom
 */
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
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
  const nothing = () => {};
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
        groupBy="dept"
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
      />,
    );
  });
  const groups = [...el.querySelectorAll("tbody strong")].map((group) => group.textContent);
  expect(groups).toEqual(["design (1)", "(blank) (2)"]);
});
