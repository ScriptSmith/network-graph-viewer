import { useCallback, useMemo, useRef, useState } from "react";
import type { VisibilityState } from "@tanstack/react-table";
import type {
  CellValue,
  Column,
  ColumnFilter,
  ColumnType,
  GraphDoc,
  GraphSelection,
  Row,
} from "../types";
import { edgeJoins } from "../types";
import { deleteRows, type EditTarget } from "../lib/edit";
import { addColumn, reorderColumns, structuralColumns } from "../lib/bulk";
import { cellToId } from "../lib/cells";
import { hasColumn } from "../lib/doc";
import { findColumnStep, narrows, newStepId, type FilterStep } from "../lib/filter";
import { downloadText, toCsv } from "../lib/io";
import type { PanelHandleProps } from "../usePanelSize";
import { useHeaderPopover } from "../useHeaderPopover";
import { formatNumber } from "../lib/format";
import { DataTable, type Aggregation, type DataTableHandle, type RowTarget } from "./DataTable";
import { HeaderPanel } from "./HeaderPanel";
import { HistoryButton } from "./HistoryButton";

interface TableDrawerProps {
  doc: GraphDoc;
  /** Which table is showing. Controlled, so other panels can point at one. */
  target: EditTarget;
  onTargetChange: (target: EditTarget) => void;
  /** Edge rows the filter chain kept. */
  visibleRows: ReadonlySet<Row>;
  /** Node ids the filter chain kept. */
  visibleNodeIds: ReadonlySet<string>;
  selection: GraphSelection | null;
  /** Several nodes selected together, or none. */
  group: ReadonlySet<string>;
  onSelect: (next: GraphSelection | null) => void;
  /** The filter chain, which the column headers read and write directly. */
  chain: FilterStep[];
  onChainChange: (next: FilterStep[]) => void;
  onEditCell: (target: EditTarget, rowIndex: number, column: string, value: CellValue) => void;
  onAddRow: (target: EditTarget) => void;
  onDeleteRow: (target: EditTarget, rowIndex: number) => void;
  /** A whole-document transform, which is what every bulk edit already is. */
  onBulkEdit: (label: string, update: (doc: GraphDoc) => GraphDoc) => void;
  /**
   * Column renames and deletes reach past the document into the style and the
   * filter chain, so the shell makes them and this panel only asks.
   */
  onRenameColumn: (target: EditTarget, from: string, to: string) => void;
  onDeleteColumn: (target: EditTarget, column: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  /** What undo and redo would do, or null when they would do nothing. */
  undoLabel: string | null;
  redoLabel: string | null;
  /** Whether the graph's own toolbar, which has the same pair, is put away. */
  toolbarHidden: boolean;
  /** The pane's height is the shell's business, the way the sidebar's is. */
  gripProps: PanelHandleProps;
}

const MENU_WIDTH = 230;
// These hang over the graph, so they stop well short of what the window allows.
const MENU_HEIGHT = 260;

/** What a new column starts as; the column menu can retype it afterwards. */
const COLUMN_TYPES: { id: ColumnType; name: string }[] = [
  { id: "text", name: "Text" },
  { id: "number", name: "Number" },
  { id: "bool", name: "True/false" },
];

const AGGREGATIONS: { id: Aggregation; name: string }[] = [
  { id: "count", name: "Count" },
  { id: "sum", name: "Sum" },
  { id: "avg", name: "Mean" },
  { id: "min", name: "Minimum" },
  { id: "max", name: "Maximum" },
];

/**
 * The column renamed between two states of a table, if that is all that
 * happened to its columns: one other object, in the same place.
 */
function renameBetween(before: Column[], after: Column[]): { from: string; to: string } | null {
  if (before === after || before.length !== after.length) return null;
  const at = before.findIndex((c, i) => c !== after[i]);
  if (at === -1 || before.some((c, i) => i !== at && c !== after[i])) return null;
  const [from, to] = [before[at].name, after[at].name];
  return from === to ? null : { from, to };
}

export function TableDrawer({
  doc,
  target,
  onTargetChange,
  visibleRows,
  visibleNodeIds,
  selection,
  group,
  onSelect,
  chain,
  onChainChange,
  onEditCell,
  onAddRow,
  onDeleteRow,
  onBulkEdit,
  onRenameColumn,
  onDeleteColumn,
  onUndo,
  onRedo,
  undoLabel,
  redoLabel,
  toolbarHidden,
  gripProps,
}: TableDrawerProps) {
  const [search, setSearch] = useState("");
  const [onlyVisible, setOnlyVisible] = useState(true);
  const [groupBy, setGroupBy] = useState("");
  const [aggregation, setAggregation] = useState<Aggregation>("count");
  const [visibility, setVisibility] = useState<Record<EditTarget, VisibilityState>>({
    nodes: {},
    edges: {},
  });
  // A rename changes what this panel's own controls point at, whether it was
  // made here or an undo took one back.
  const [columns, setColumns] = useState({ nodes: doc.nodes.columns, edges: doc.edges.columns });
  if (columns.nodes !== doc.nodes.columns || columns.edges !== doc.edges.columns) {
    setColumns({ nodes: doc.nodes.columns, edges: doc.edges.columns });
    for (const id of ["nodes", "edges"] as const) {
      const renamed = renameBetween(columns[id], doc[id].columns);
      if (renamed === null) continue;
      const { from, to } = renamed;
      if (id === target && groupBy === from) setGroupBy(to);
      if (from in visibility[id]) {
        const next = { ...visibility[id], [to]: visibility[id][from] };
        delete next[from];
        setVisibility({ ...visibility, [id]: next });
      }
    }
  }
  // The bar's three menus. They are laid out against the viewport rather than
  // against their buttons, because the bar wraps: at a narrow width the last
  // button can end up at the left edge, where a menu hung off its right would
  // open past the side of the window. Opening one dismisses the others, since
  // the press that opened it landed outside them.
  const columnsMenu = useHeaderPopover(MENU_WIDTH);
  const deleteMenu = useHeaderPopover(MENU_WIDTH);
  const addMenu = useHeaderPopover(MENU_WIDTH);
  const [newColumn, setNewColumn] = useState("");
  const [newColumnType, setNewColumnType] = useState<ColumnType>("text");
  // Where the last added row landed, so the table can keep it in sight.
  const [addedIndex, setAddedIndex] = useState<number | null>(null);
  const [shownCount, setShownCount] = useState(0);
  const tableRef = useRef<DataTableHandle>(null);

  const table = target === "nodes" ? doc.nodes : doc.edges;

  // The node table has no Row identity in the chain result, so visibility is
  // resolved through the id column instead.
  const visible = useMemo(() => {
    if (target === "edges") return visibleRows;
    const set = new Set<Row>();
    for (const row of doc.nodes.rows) {
      const id = cellToId(row[doc.nodeIdColumn]);
      if (id !== null && visibleNodeIds.has(id)) set.add(row);
    }
    return set;
  }, [target, visibleRows, visibleNodeIds, doc]);

  /**
   * Every row the selection answers for. A link merges all the rows sharing its
   * endpoints, so an edge selection lights more than one; a node selection on
   * the edge table lights everything the node takes part in, and several nodes
   * light what is between them, which is what the details panel counts.
   */
  const selectedRows = useMemo(() => {
    const set = new Set<Row>();
    if (group.size > 0) {
      const inGroup = (row: Row, column: string) => {
        const id = cellToId(row[column]);
        return id !== null && group.has(id);
      };
      const { source, target: end } = doc.mapping;
      for (const row of doc[target].rows) {
        const isIn =
          target === "nodes"
            ? inGroup(row, doc.nodeIdColumn)
            : inGroup(row, source) && inGroup(row, end);
        if (isIn) set.add(row);
      }
      return set;
    }
    if (selection === null) return set;
    if (target === "nodes") {
      if (selection.kind !== "node") return set;
      for (const row of doc.nodes.rows) {
        if (cellToId(row[doc.nodeIdColumn]) === selection.id) set.add(row);
      }
      return set;
    }
    for (const row of doc.edges.rows) {
      const source = cellToId(row[doc.mapping.source]);
      const targetId = cellToId(row[doc.mapping.target]);
      if (selection.kind === "edge") {
        if (edgeJoins(selection, source, targetId, doc.undirected)) set.add(row);
      } else if (source === selection.id || targetId === selection.id) {
        set.add(row);
      }
    }
    return set;
  }, [selection, group, target, doc]);

  /** What a row stands for on the graph: a node here, an edge on the other tab. */
  const rowTarget = useCallback(
    (row: Row): RowTarget | null => {
      if (target === "nodes") {
        const id = cellToId(row[doc.nodeIdColumn]);
        return id === null ? null : { selection: { kind: "node", id }, label: id };
      }
      const source = cellToId(row[doc.mapping.source]);
      const targetId = cellToId(row[doc.mapping.target]);
      if (source === null || targetId === null) return null;
      // The selected edge is this row's too when it runs the other way in a
      // graph without directions, and is then let go of from here as well.
      const joined =
        selection?.kind === "edge" && edgeJoins(selection, source, targetId, doc.undirected);
      return {
        selection: joined ? selection : { kind: "edge", source, target: targetId },
        label: `${source} ${doc.undirected ? "–" : "→"} ${targetId}`,
      };
    },
    [target, doc, selection],
  );

  // On the edge table both endpoint cells name a node, so each carries its own
  // way of pointing at it; on the node table the gutter already says it once.
  const nodeColumns = useMemo(
    () => (target === "edges" ? [doc.mapping.source, doc.mapping.target] : []),
    [target, doc.mapping],
  );

  const columnFilter = useCallback(
    (column: string) => {
      const step = findColumnStep(chain, target, column);
      return step?.kind === "column" ? step.op : undefined;
    },
    [chain, target],
  );

  /**
   * A header condition is a chain step. Setting one adds or updates the step
   * the sidebar would have made, so both ends of the app are editing the same
   * filter rather than two that happen to agree.
   */
  const setColumnFilter = useCallback(
    (column: string, filter: ColumnFilter | null) => {
      const existing = findColumnStep(chain, target, column);
      if (filter === null) {
        if (existing) onChainChange(chain.filter((s) => s.id !== existing.id));
        return;
      }
      if (existing) {
        // Setting a condition on a step someone had switched off would look
        // like nothing happening, so it comes back on.
        onChainChange(
          chain.map((s) => (s.id === existing.id ? { ...s, op: filter, enabled: true } : s)),
        );
        return;
      }
      onChainChange([
        ...chain,
        { id: newStepId(), enabled: true, kind: "column", table: target, column, op: filter },
      ]);
    },
    [chain, target, onChainChange],
  );

  const filteredColumns = useMemo(() => {
    const names = new Set<string>();
    for (const step of chain) {
      if (step.kind !== "column" || step.table !== target || !step.enabled) continue;
      if (narrows(table.rows, step.column, step.op)) names.add(step.column);
    }
    return names;
  }, [chain, target, table.rows]);

  const clearColumnFilters = () => {
    onChainChange(chain.filter((s) => !(s.kind === "column" && s.table === target)));
  };

  const structural = useMemo(() => structuralColumns(doc, target), [doc, target]);

  /** Whether the name being typed is one this table could actually take. */
  const columnNameFree = useMemo(() => {
    const name = newColumn.trim();
    return name !== "" && !hasColumn(table, name);
  }, [newColumn, table]);

  /** How the table splits between what the filter chain kept and what it took. */
  const inViewCount = useMemo(
    () => table.rows.reduce((n, row) => n + (visible.has(row) ? 1 : 0), 0),
    [table.rows, visible],
  );

  /**
   * Delete a whole side of that split. A row is only ever deleted by something
   * that says how many it is about to take, and undo covers all of it as one
   * step, even where that empties the table, so there is no question to ask.
   */
  const deleteScope = (inView: boolean) => {
    const indexes: number[] = [];
    table.rows.forEach((row, i) => {
      if (visible.has(row) === inView) indexes.push(i);
    });
    if (indexes.length === 0) return;
    deleteMenu.close();
    setAddedIndex(null);
    // They were counted here, and other rows can be there by now.
    onBulkEdit(`deleting ${indexes.length} row${indexes.length === 1 ? "" : "s"}`, (current) =>
      current === doc ? deleteRows(current, target, indexes) : current,
    );
  };

  /** A column has moved; write the new order back over the document. */
  const applyOrder = (order: string[]) => {
    onBulkEdit("reordering the columns", (current) => reorderColumns(current, target, order));
  };

  const moveColumn = (name: string, delta: number) => {
    const order = table.columns.map((c) => c.name);
    const from = order.indexOf(name);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= order.length) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    applyOrder(order);
  };

  const dropColumn = (dragged: string, onto: string) => {
    if (dragged === onto) return;
    const order = table.columns.map((c) => c.name);
    const from = order.indexOf(dragged);
    const to = order.indexOf(onto);
    if (from < 0 || to < 0) return;
    order.splice(to, 0, order.splice(from, 1)[0]);
    applyOrder(order);
  };

  /**
   * A delete too changes what the panel's own controls are pointing at, as well
   * as what the shell's do. The shell repairs the style and the filter chain;
   * the grouping and the hidden columns are this panel's to repair.
   */
  const deleteColumn = (name: string) => {
    onDeleteColumn(target, name);
    setGroupBy((current) => (current === name ? "" : current));
    setVisibility((v) => {
      if (!(name in v[target])) return v;
      const next = { ...v[target] };
      delete next[name];
      return { ...v, [target]: next };
    });
  };

  /** Download what the table is showing, not what the document holds. */
  const downloadCsv = () => {
    const data = tableRef.current?.visibleData();
    if (!data) return;
    const base = doc.name.replace(/\.[^.]+$/, "") || "graph";
    downloadText({
      name: `${base}-${target}.csv`,
      mime: "text/csv",
      content: toCsv(data.columns, data.rows),
    });
  };

  return (
    <section className="drawer" aria-label="Data table">
      <div className="drawer-grip" aria-label="Data table height" {...gripProps} />

      <header className="drawer-bar">
        <div className="drawer-tabs" role="tablist">
          {(["edges", "nodes"] as EditTarget[]).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={target === id}
              className={target === id ? "drawer-tab active" : "drawer-tab"}
              onClick={() => {
                onTargetChange(id);
                setGroupBy("");
                setAddedIndex(null);
                // Every menu names this table's columns and rows, so none of
                // them survives a move to the other one.
                columnsMenu.close();
                deleteMenu.close();
                addMenu.close();
              }}
            >
              {id === "edges" ? "Edges" : "Nodes"}
              <span className="drawer-tab-count">
                {formatNumber(id === "edges" ? doc.edges.rows.length : doc.nodes.rows.length)}
              </span>
            </button>
          ))}
        </div>

        {/* The browser's own clear cross is suppressed in the stylesheet, so
            the field looks the same everywhere and clears the same way. */}
        <div className="drawer-find">
          <input
            className="drawer-search"
            type="search"
            placeholder="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search the table"
          />
          {search !== "" && (
            <button
              type="button"
              className="drawer-search-clear"
              onClick={() => setSearch("")}
              title="Clear the search"
              aria-label="Clear the search"
            >
              ×
            </button>
          )}
        </div>

        <label className="drawer-check" title="Hides rows removed by filters">
          <input
            type="checkbox"
            checked={onlyVisible}
            onChange={(e) => setOnlyVisible(e.target.checked)}
          />
          Filtered rows only
        </label>

        <select
          className="drawer-select"
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value)}
          aria-label="Group rows by a column"
        >
          <option value="">Group by…</option>
          {table.columns.map((c) => (
            <option key={c.name}>{c.name}</option>
          ))}
        </select>

        {groupBy && (
          <select
            className="drawer-select"
            value={aggregation}
            onChange={(e) => setAggregation(e.target.value as Aggregation)}
            aria-label="Aggregate grouped values"
          >
            {AGGREGATIONS.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}

        {filteredColumns.size > 0 && (
          <button
            type="button"
            className="drawer-btn"
            title="Removes the filters on this table's columns"
            onClick={clearColumnFilters}
          >
            Clear filters
            <span className="drawer-tab-count">{filteredColumns.size}</span>
          </button>
        )}

        <button
          ref={columnsMenu.buttonRef}
          type="button"
          className="drawer-btn"
          onClick={columnsMenu.toggle}
          aria-expanded={columnsMenu.open}
        >
          Columns
        </button>
        <HeaderPanel
          popover={columnsMenu}
          width={MENU_WIDTH}
          maxHeight={MENU_HEIGHT}
          className="drawer-menu"
        >
          <ColumnList
            names={table.columns.map((c) => c.name)}
            hidden={visibility[target]}
            onToggle={(name, shown) =>
              setVisibility((v) => ({ ...v, [target]: { ...v[target], [name]: shown } }))
            }
            onMove={moveColumn}
            onDrop={dropColumn}
          />
        </HeaderPanel>

        <button
          ref={deleteMenu.buttonRef}
          type="button"
          className="drawer-btn"
          onClick={deleteMenu.toggle}
          aria-expanded={deleteMenu.open}
        >
          Delete rows
        </button>
        <HeaderPanel
          popover={deleteMenu}
          width={MENU_WIDTH}
          maxHeight={MENU_HEIGHT}
          className="drawer-menu"
        >
          <button
            type="button"
            className="drawer-menu-item"
            disabled={inViewCount === 0}
            onClick={() => deleteScope(true)}
          >
            Delete rows in view
            <span className="drawer-tab-count">{inViewCount}</span>
          </button>
          <button
            type="button"
            className="drawer-menu-item"
            disabled={inViewCount === table.rows.length}
            onClick={() => deleteScope(false)}
          >
            Delete filtered-out rows
            <span className="drawer-tab-count">{table.rows.length - inViewCount}</span>
          </button>
        </HeaderPanel>

        {shownCount !== table.rows.length && (
          <span className="drawer-count">
            {formatNumber(shownCount)} of {formatNumber(table.rows.length)} rows
          </span>
        )}

        <button
          type="button"
          className="drawer-btn"
          onClick={downloadCsv}
          title="Exports the rows and columns shown"
        >
          Export CSV
        </button>

        {/* The toolbar's pair again, for when this pane is over it or it is put
            away. The stylesheet leaves it out otherwise. */}
        <div className={toolbarHidden ? "drawer-undo needed" : "drawer-undo"}>
          <HistoryButton way="Undo" label={undoLabel} onClick={onUndo} />
          <HistoryButton way="Redo" label={redoLabel} onClick={onRedo} />
        </div>

        {/* One control for both directions the table can grow in. A row is a
            click; a column is a name and a type, so it is a form. */}
        <button
          ref={addMenu.buttonRef}
          type="button"
          className="drawer-btn"
          onClick={addMenu.toggle}
          aria-expanded={addMenu.open}
        >
          Add
          <span className="drawer-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        <HeaderPanel
          popover={addMenu}
          width={MENU_WIDTH}
          maxHeight={MENU_HEIGHT}
          className="drawer-menu"
        >
          <button
            type="button"
            className="drawer-menu-item"
            onClick={() => {
              addMenu.close();
              // A row is always appended, so it lands at the current end.
              setAddedIndex(table.rows.length);
              onAddRow(target);
            }}
          >
            {target === "nodes" ? "Add node" : "Add edge"}
          </button>

          <form
            className="drawer-menu-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!columnNameFree) return;
              const name = newColumn.trim();
              const type = newColumnType;
              setNewColumn("");
              addMenu.close();
              onBulkEdit(`adding the "${name}" column`, (current) =>
                addColumn(current, target, name, type),
              );
            }}
          >
            <input
              value={newColumn}
              onChange={(e) => setNewColumn(e.target.value)}
              placeholder="New column"
              aria-label="Name for a new column"
              aria-invalid={newColumn.trim() !== "" && !columnNameFree}
            />
            <div className="drawer-menu-row">
              <select
                value={newColumnType}
                onChange={(e) => setNewColumnType(e.target.value as ColumnType)}
                aria-label="Type for the new column"
              >
                {COLUMN_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button type="submit" disabled={!columnNameFree}>
                Add column
              </button>
            </div>
            {/* Adding onto a name already in the table would quietly do
                nothing, so it says so before the button is reached for. */}
            {newColumn.trim() !== "" && !columnNameFree && (
              <p className="drawer-menu-note">That name is taken</p>
            )}
          </form>
        </HeaderPanel>
      </header>

      <DataTable
        ref={tableRef}
        table={table}
        target={target}
        visible={visible}
        onlyVisible={onlyVisible}
        addedIndex={addedIndex}
        search={search}
        groupBy={groupBy}
        aggregation={aggregation}
        columnVisibility={visibility[target]}
        onColumnVisibilityChange={(next) => setVisibility((v) => ({ ...v, [target]: next }))}
        columnFilter={columnFilter}
        onColumnFilterChange={setColumnFilter}
        filteredColumns={filteredColumns}
        onShownCountChange={setShownCount}
        selection={selection}
        selectedRows={selectedRows}
        rowTarget={rowTarget}
        nodeColumns={nodeColumns}
        onSelect={onSelect}
        onEditCell={(rowIndex, column, value) => onEditCell(target, rowIndex, column, value)}
        onDeleteRow={(rowIndex) => {
          // A delete shifts every index after it, so the pin can no longer be
          // trusted to point at the row it was set for.
          setAddedIndex(null);
          onDeleteRow(target, rowIndex);
        }}
        structuralColumns={structural}
        nodeIdColumn={target === "nodes" ? doc.nodeIdColumn : null}
        onBulkEdit={onBulkEdit}
        onRenameColumn={(from, to) => onRenameColumn(target, from, to)}
        onDeleteColumn={deleteColumn}
      />
    </section>
  );
}

interface ColumnListProps {
  names: string[];
  hidden: VisibilityState;
  onToggle: (name: string, shown: boolean) => void;
  onMove: (name: string, delta: number) => void;
  onDrop: (dragged: string, onto: string) => void;
}

/**
 * The column list: what is showing, and in what order. Order is the document's,
 * not the view's, so it travels into a CSV or a GEXF written from here. The grip
 * is a button as well as a drag handle, so the order can be changed from the
 * keyboard by something other than a mouse gesture.
 */
function ColumnList({ names, hidden, onToggle, onMove, onDrop }: ColumnListProps) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  return (
    <div className="col-list">
      {names.map((name) => (
        <div
          key={name}
          className={`col-row${over === name && dragging !== name ? " over" : ""}`}
          onDragOver={(e) => {
            if (dragging === null) return;
            e.preventDefault();
            setOver(name);
          }}
          onDragLeave={() => setOver((current) => (current === name ? null : current))}
          onDrop={(e) => {
            e.preventDefault();
            setOver(null);
            if (dragging !== null) onDrop(dragging, name);
            setDragging(null);
          }}
        >
          <button
            type="button"
            className="col-grip"
            draggable
            aria-label={`Move ${name}`}
            title="Drag, or use the arrow keys"
            onDragStart={() => setDragging(name)}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
              e.preventDefault();
              onMove(name, e.key === "ArrowUp" ? -1 : 1);
            }}
          >
            <span aria-hidden="true">⠿</span>
          </button>
          <label className="check-item">
            <input
              type="checkbox"
              checked={hidden[name] !== false}
              onChange={(e) => onToggle(name, e.target.checked)}
            />
            <span className="check-name">{name}</span>
          </label>
        </div>
      ))}
    </div>
  );
}
