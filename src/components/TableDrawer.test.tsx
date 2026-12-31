/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renameColumn } from "../lib/bulk";
import { buildDoc } from "../lib/doc";
import { useDocHistory, type DocHistory } from "../useDocHistory";
import type { DataTable } from "./DataTable";
import { TableDrawer } from "./TableDrawer";

type TableProps = ComponentProps<typeof DataTable>;
const shown = vi.hoisted(() => ({ table: null as unknown }));

vi.mock("./DataTable", () => ({
  DataTable: (props: unknown) => {
    shown.table = props;
    return null;
  },
}));

const table = () => shown.table as TableProps;
const go = (what: () => void) => act(async () => what());

let history!: DocHistory;
function Harness() {
  history = useDocHistory();
  const { doc, edit, undo, redo } = history;
  if (doc === null) return null;
  return (
    <TableDrawer
      doc={doc}
      target="edges"
      onTargetChange={() => {}}
      visibleRows={new Set(doc.edges.rows)}
      visibleNodeIds={new Set()}
      selection={null}
      onSelect={() => {}}
      chain={[]}
      onChainChange={() => {}}
      onEditCell={() => {}}
      onAddRow={() => {}}
      onDeleteRow={() => {}}
      onBulkEdit={edit}
      onRenameColumn={(target, from, to) =>
        edit("renaming", (current) => renameColumn(current, target, from, to), {
          renamed: { table: target, from, to },
        })
      }
      onDeleteColumn={() => {}}
      onUndo={undo}
      onRedo={redo}
      undoLabel={null}
      redoLabel={null}
      gripProps={{} as ComponentProps<typeof TableDrawer>["gripProps"]}
    />
  );
}

let root: Root;
let host: HTMLElement;

beforeAll(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  await go(() => {
    root = createRoot(host);
    root.render(<Harness />);
  });
  const text = (name: string) => ({ name, type: "text" as const });
  await go(() =>
    history.reset(
      buildDoc("test", {
        name: "Edges",
        columns: ["Source", "Target", "Kind", "Note"].map(text),
        rows: [{ Source: "a", Target: "b", Kind: "x", Note: "y" }],
      }),
    ),
  );
});

afterEach(async () => {
  await go(() => root.unmount());
  host.remove();
});

const groupBy = (column: string) =>
  go(() => {
    const select = host.querySelector<HTMLSelectElement>("[aria-label='Group rows by a column']");
    if (select === null) throw new Error("No grouping to choose.");
    select.value = column;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

test("grouping and hidden columns go by a column's name through a rename and its undo", async () => {
  await groupBy("Kind");
  await go(() => table().onColumnVisibilityChange({ Note: false }));
  const state = () => [table().groupBy, table().columnVisibility];

  await go(() => table().onRenameColumn("Kind", "Sort"));
  await go(() => table().onRenameColumn("Note", "Remark"));
  expect(state()).toEqual(["Sort", { Remark: false }]);
  await go(() => history.undo());
  await go(() => history.undo());
  expect(state()).toEqual(["Kind", { Note: false }]);
  await go(() => history.redo());
  expect(state()).toEqual(["Sort", { Note: false }]);
});

test("rows are deleted from the table that they were counted in, and no other", async () => {
  const kinds = () => history.doc!.edges.rows.map((row) => row.Kind);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const item = (label: string) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent?.startsWith(label))!;
  const open = () => go(() => item("Delete rows").click());
  await open();
  // Other rows are there already when it is pressed, and aren't on the screen.
  await go(() => {
    const rows = ["new", "newer"].map((Kind) => ({ Source: "c", Target: "d", Kind, Note: "" }));
    history.edit("updating", (doc) => ({ ...doc, edges: { ...doc.edges, rows } }));
    item("Rows in view").click();
  });
  expect(confirm).toHaveBeenLastCalledWith("Delete all 1 rows from this table?");
  expect(kinds()).toEqual(["new", "newer"]);
  await open();
  await go(() => item("Rows in view").click());
  expect(kinds()).toEqual([]);
  confirm.mockRestore();
});
