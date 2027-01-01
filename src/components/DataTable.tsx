import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
  type RefObject,
} from "react";
import {
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getFilteredRowModel,
  getGroupedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type Row as TanRow,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import type {
  CellValue,
  Column,
  ColumnFilter,
  GraphDoc,
  GraphSelection,
  Row,
  Table,
} from "../types";
import { nodeSelection, sameSelection } from "../types";
import { cellToId, parseCell } from "../lib/cells";
import type { EditTarget } from "../lib/edit";
import { maxOf, minOf } from "../lib/numbers";
import { numbersIn } from "../lib/parse";
import { counted, displayCell, formatNumber } from "../lib/format";
import { neutralCondition } from "../lib/filter";
import { ColumnCondition } from "./ColumnCondition";
import { ColumnMenu } from "./ColumnMenu";
import { HeaderPanel } from "./HeaderPanel";
import { useHeaderPopover } from "../useHeaderPopover";
import { activeWithin, useRootNode } from "../RootContext";

/**
 * The data table, which is also an ARIA grid: one stop for Tab, and the arrow
 * keys from cell to cell inside it.
 *
 * Focus stays on the <table> itself, and `aria-activedescendant` says which cell
 * is the active one. Rows and columns are virtualized, so the active cell can be
 * scrolled out of the document, and if it had the focus that would go with it.
 * The buttons in the cells are for the pointer, and a key does what each of them
 * does. Only the field of a cell being edited and the panels of a heading take
 * the focus away, and both give it back to the table.
 */

export type Aggregation = "count" | "sum" | "avg" | "min" | "max";

/** What a row's gutter button points the graph at, and what to call it. */
export interface RowTarget {
  selection: GraphSelection;
  label: string;
}

export interface DataTableHandle {
  /** The columns and rows exactly as the table is showing them. */
  visibleData: () => { columns: string[]; rows: Row[] };
}

export interface DataTableProps {
  table: Table;
  /** Which of the document's two tables this is, for the edits made on it. */
  target: EditTarget;
  /** Rows currently surviving the filter chain; others are dimmed or hidden. */
  visible: ReadonlySet<Row>;
  onlyVisible: boolean;
  /**
   * Index of the row the Add menu just created. A fresh row is blank, so
   * the filter chain and the search would both drop it; it stays listed anyway
   * until the next add, so the user can see what they made.
   */
  addedIndex: number | null;
  search: string;
  groupBy: string;
  aggregation: Aggregation;
  columnVisibility: VisibilityState;
  onColumnVisibilityChange: (next: VisibilityState) => void;
  /**
   * The filter-chain step a column header stands for. Header conditions are
   * chain steps, not a second set of filters, so setting one here is the same
   * act as adding one in the sidebar.
   */
  columnFilter: (column: string) => ColumnFilter | undefined;
  onColumnFilterChange: (column: string, filter: ColumnFilter | null) => void;
  /** Columns whose bound step is on and actually taking rows out. */
  filteredColumns: ReadonlySet<string>;
  /** How many rows survived everything, so the bar above can say so. */
  onShownCountChange: (count: number) => void;
  selection: GraphSelection | null;
  /** Rows the selection covers; one edge can answer for several of them. */
  selectedRows: ReadonlySet<Row>;
  /** What the gutter's select button on a row points at, or null for nothing. */
  rowTarget: (row: Row) => RowTarget | null;
  /** Columns whose cells hold a node id and so carry a select button. */
  nodeColumns: readonly string[];
  onSelect: (next: GraphSelection | null) => void;
  onEditCell: (rowIndex: number, column: string, value: CellValue) => void;
  onDeleteRow: (rowIndex: number) => void;
  /** Columns the graph is built out of: renameable, but not removable. */
  structuralColumns: ReadonlySet<string>;
  /** The column holding node ids, when this is the node table; null otherwise. */
  nodeIdColumn: string | null;
  /** A bulk edit from a column's menu, already a whole transform of the document. */
  onBulkEdit: (label: string, update: (doc: GraphDoc) => GraphDoc) => void;
  /** Renames and deletes travel outside the document, so the shell handles them. */
  onRenameColumn: (column: string, to: string) => void;
  onDeleteColumn: (column: string) => void;
  ref?: Ref<DataTableHandle>;
}

const ROW_HEIGHT = 30;
const FILTER_WIDTH = 232;
const MENU_WIDTH = 250;
/**
 * Past this many columns the table virtualizes them too, and takes fixed
 * column widths to do it. Set well above any hand-made spreadsheet and well
 * below the width a data file reaches, so the tables people actually edit keep
 * sizing their columns to their contents.
 */
const COLUMN_VIRTUAL_FROM = 30;
const COLUMN_WIDTH = 160;
/** Kept in step with `.dt-gutter` in index.css. */
const GUTTER_WIDTH = 44;

/** One line of the table: a row, or the rule that divides hits from the rest. */
type Item = { kind: "row"; row: TanRow<Row> } | { kind: "split"; matched: number; others: number };

interface Listing {
  items: Item[];
  /** How many rows matched the search, or -1 when nothing is being searched. */
  split: number;
}

const asItem = (row: TanRow<Row>): Item => ({ kind: "row", row });

/**
 * A cell by where it is: -1 is the row of headings and 0 the first under it,
 * and the gutter is column 0 with the first of the table's own columns after it.
 */
interface Place {
  row: number;
  col: number;
}

const FIRST: Place = { row: 0, col: 1 };

interface Editing {
  row: Row;
  column: string;
  /** What was typed on the cell to begin with, which goes in place of its value. */
  typed?: string;
}

/**
 * Where a key goes from a cell, or null if it isn't one that moves. Home stops
 * at the first value of the row, short of the gutter, where Delete takes out the
 * whole row. `last` is the far corner, which whoever asks keeps the answer
 * within.
 */
function moveFor(
  e: KeyboardEvent,
  { row, col }: Place,
  last: Place,
  page: () => number,
): Place | null {
  const far = e.ctrlKey || e.metaKey;
  if (e.key === "Home") return { row: far ? 0 : row, col: 1 };
  if (e.key === "End") return { row: far ? last.row : row, col: last.col };
  if (far) return null;
  switch (e.key) {
    case "ArrowUp":
      return { row: row - 1, col };
    case "ArrowDown":
      return { row: row + 1, col };
    case "ArrowLeft":
      return { row, col: col - 1 };
    case "ArrowRight":
      return { row, col: col + 1 };
    case "PageUp":
      return { row: Math.max(Math.min(row, 0), row - page()), col };
    case "PageDown":
      return { row: row + page(), col };
    default:
      return null;
  }
}

/** Scroll by as little as shows all of a cell, clear of the headings. */
function bringIntoView(
  scroller: HTMLElement,
  head: HTMLElement,
  cell: Element,
  { row, col }: Place,
) {
  const box = scroller.getBoundingClientRect();
  const at = cell.getBoundingClientRect();
  if (row >= 0) {
    const top = head.getBoundingClientRect().bottom;
    const bottom = box.top + scroller.clientTop + scroller.clientHeight;
    if (at.top < top) scroller.scrollTop -= top - at.top;
    else if (at.bottom > bottom) scroller.scrollTop += at.bottom - bottom;
  }
  const left = box.left + scroller.clientLeft;
  const right = left + scroller.clientWidth;
  // The gutter is the start of the row, so it comes with the first column.
  if (col <= 1) scroller.scrollLeft = 0;
  else if (at.left < left) scroller.scrollLeft -= left - at.left;
  else if (at.right > right) scroller.scrollLeft += Math.min(at.right - right, at.left - left);
}

/** A funnel, so a filtered column can't be mistaken for a sorted one. */
function FunnelIcon() {
  return (
    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false">
      <path d="M1 2h10l-4 4.2v4.3l-2-1.3V6.2z" fill="currentColor" />
    </svg>
  );
}

/**
 * A pencil: this one changes the column rather than deciding what it shows.
 * The point takes a third of the length, because at ten pixels the taper is
 * the only thing telling a pencil from a diagonal bar.
 */
function PencilIcon() {
  return (
    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true" focusable="false">
      <path d="M1 11L2.4 7.4 8.6 1.2 10.8 3.4 4.6 9.6Z" fill="currentColor" />
    </svg>
  );
}

export function DataTable({
  table,
  target,
  visible,
  onlyVisible,
  addedIndex,
  search,
  groupBy,
  aggregation,
  columnVisibility,
  onColumnVisibilityChange,
  columnFilter,
  onColumnFilterChange,
  filteredColumns,
  onShownCountChange,
  selection,
  selectedRows,
  rowTarget,
  nodeColumns,
  onSelect,
  onEditCell,
  onDeleteRow,
  structuralColumns,
  nodeIdColumn,
  onBulkEdit,
  onRenameColumn,
  onDeleteColumn,
  ref,
}: DataTableProps) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [at, setAt] = useState<Place>(FIRST);
  const [shownTarget, setShownTarget] = useState(target);
  if (shownTarget !== target) {
    setShownTarget(target);
    setAt(FIRST);
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLTableElement>(null);
  const root = useRootNode();
  const gridId = useId();

  // The row's position in the document, which is what an edit needs.
  const indexOf = useMemo(() => new Map(table.rows.map((row, i) => [row, i])), [table]);

  // Tracked by index, not identity: editing a cell replaces the row object,
  // and the row has to stay pinned while it is being filled in.
  const added = addedIndex === null ? null : (table.rows[addedIndex] ?? null);
  // Mirrored so the column definitions, which are built once per column set,
  // can still see which row is currently pinned.
  const addedRef = useRef<Row | null>(null);
  addedRef.current = added;

  const data = useMemo(
    () =>
      onlyVisible ? table.rows.filter((row) => visible.has(row) || row === added) : table.rows,
    [table.rows, visible, onlyVisible, added],
  );

  const columns = useMemo<ColumnDef<Row>[]>(
    () =>
      table.columns.map((column) => ({
        id: column.name,
        accessorFn: (row: Row) => row[column.name] ?? null,
        header: column.name,
        enableGrouping: true,
        sortingFn: column.type === "number" ? "basic" : "alphanumeric",
      })),
    [table.columns],
  );

  const grouping = useMemo(() => (groupBy ? [groupBy] : []), [groupBy]);
  const grouped = grouping.length > 0;
  const nodeCells = useMemo(() => new Set(nodeColumns), [nodeColumns]);

  const needle = search.trim().toLowerCase();
  const matches = useCallback(
    (row: Row) =>
      table.columns.some((c) =>
        String(row[c.name] ?? "")
          .toLowerCase()
          .includes(needle),
      ),
    [table.columns, needle],
  );

  // A header condition is a filter-chain step, so the rows it removes are
  // already gone from `visible` before the table sees them; there is nothing
  // here for the table's own column filtering to do.
  //
  // Searching takes rows nowhere: it lifts what matches to the top and leaves
  // the rest below, because looking for a row is not the same act as deciding
  // which rows belong. Grouping is the exception, since the group order is the
  // whole point of it and the aggregates have to count what the search kept.
  const tableInstance = useReactTable({
    data,
    columns,
    state: {
      sorting,
      globalFilter: grouped ? search : "",
      grouping,
      columnVisibility,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: (updater) =>
      onColumnVisibilityChange(typeof updater === "function" ? updater(columnVisibility) : updater),
    globalFilterFn: (row) => row.original === added || matches(row.original),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getGroupedRowModel: getGroupedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    autoResetExpanded: false,
  });

  const rows = tableInstance.getRowModel().rows;
  const shownCount = tableInstance.getFilteredRowModel().rows.length;

  /**
   * The rows in the order they are drawn. With a search running and no grouping
   * in the way, the hits come first and everything else follows behind a rule
   * saying how much was left there, so nothing goes missing while it is being
   * looked for. The user's sort still governs within each half.
   */
  const listing = useMemo<Listing>(() => {
    if (needle === "" || grouped) return { items: rows.map(asItem), split: -1 };
    const hits: TanRow<Row>[] = [];
    const rest: TanRow<Row>[] = [];
    for (const row of rows) (matches(row.original) ? hits : rest).push(row);
    const items: Item[] = hits.map(asItem);
    if (rest.length > 0) {
      items.push({ kind: "split", matched: hits.length, others: rest.length });
      for (const row of rest) items.push(asItem(row));
    }
    return { items, split: hits.length };
  }, [rows, needle, grouped, matches]);

  const items = listing.items;
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  /**
   * A column looked up by name, once per table rather than once per cell.
   * Every cell drawn needed its `Column`, and a linear scan for it is fine on
   * eight columns and is columns x drawn-cells per frame on a wide file.
   */
  const columnsByName = useMemo(() => {
    const map = new Map<string, Column>();
    for (const c of table.columns) map.set(c.name, c);
    return map;
  }, [table.columns]);
  const columnOf = (id: string) => columnsByName.get(id) as Column;

  /**
   * Columns are virtualized the way rows are, but only once there are enough
   * of them to be worth it: a wide parquet file runs to hundreds, and every
   * one of them costs a cell per drawn row whether or not it is on screen.
   *
   * Below the threshold nothing changes, which matters more than the saving
   * does. Virtualizing means fixed column widths, since the offsets are
   * computed rather than measured, and content-sized columns are the better
   * table whenever the browser can afford to size them.
   */
  const leafColumns = tableInstance.getVisibleLeafColumns();
  const virtualColumns = leafColumns.length > COLUMN_VIRTUAL_FROM;
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: leafColumns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => COLUMN_WIDTH,
    overscan: 3,
  });
  const drawnColumns = columnVirtualizer.getVirtualItems();
  const padLeft = virtualColumns && drawnColumns.length > 0 ? drawnColumns[0].start : 0;
  const padRight =
    virtualColumns && drawnColumns.length > 0
      ? columnVirtualizer.getTotalSize() - drawnColumns[drawnColumns.length - 1].end
      : 0;

  /** The cells of one row that are actually on screen, in screen order, each with its column. */
  const drawnCells = <T,>(cells: T[]): { cell: T; col: number }[] =>
    virtualColumns
      ? drawnColumns
          .filter((v) => v.index < cells.length)
          .map((v) => ({ cell: cells[v.index], col: v.index + 1 }))
      : cells.map((cell, i) => ({ cell, col: i + 1 }));

  useEffect(() => {
    onShownCountChange(shownCount);
  }, [shownCount, onShownCountChange]);

  useImperativeHandle(ref, () => ({
    visibleData: () => ({
      columns: tableInstance.getVisibleLeafColumns().map((c) => c.id),
      // Grouping turns the sorted model into group headers, so a grouped table
      // hands back its leaves in document order rather than an order that no
      // longer exists. Everything else comes out in the order on screen, hits
      // of a running search included.
      rows: grouped
        ? tableInstance.getFilteredRowModel().rows.map((r) => r.original)
        : items.flatMap((i) => (i.kind === "row" ? [i.row.original] : [])),
    }),
  }));

  const holdsFocus = () => gridRef.current?.contains(activeWithin(root)) === true;

  // Follow the canvas: a selection made out there should bring its first row
  // into view in here. An edit makes the set of rows anew as well, and while
  // somebody works in the table that is no reason to leave the cell they are on.
  const followed = useRef(selection);
  useEffect(() => {
    const isNew = selection !== followed.current;
    followed.current = selection;
    if (selectedRows.size === 0 || (!isNew && holdsFocus())) return;
    const index = items.findIndex((i) => i.kind === "row" && selectedRows.has(i.row.original));
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRows, items.length]);

  // A new row lands at the end of the table, which is rarely where the user is
  // looking, so scroll to it and open its first cell. Keyed on the index alone:
  // re-firing on every edit to the row would yank the cursor back.
  useEffect(() => {
    if (!added) return;
    const index = items.findIndex((i) => i.kind === "row" && i.row.original === added);
    if (index < 0) return;
    virtualizer.scrollToIndex(index, { align: "center" });
    setAt({ row: index, col: 1 });
    const first = tableInstance.getVisibleLeafColumns()[0];
    if (first) setEditing({ row: added, column: first.id });
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [addedIndex]);

  const drawn = virtualizer.getVirtualItems();
  const paddingTop = drawn.length > 0 ? drawn[0].start : 0;
  const paddingBottom =
    drawn.length > 0 ? virtualizer.getTotalSize() - drawn[drawn.length - 1].end : 0;

  /**
   * Aggregates are computed here rather than through TanStack's aggregationFn:
   * the grouped row model is memoized on the grouping state, so swapping the
   * aggregation would not invalidate it and the old numbers would stick.
   */
  const aggregateOf = (leaves: Row[], column: Column): number | null => {
    if (aggregation === "count") return leaves.length;
    if (column.type !== "number") return null;
    const read = numbersIn(column);
    const values = leaves
      .map((row) => read(row[column.name]))
      .filter((v): v is number => v !== null);
    if (values.length === 0) return null;
    if (aggregation === "sum") return values.reduce((a, b) => a + b, 0);
    if (aggregation === "avg") return values.reduce((a, b) => a + b, 0) / values.length;
    // A group can hold every row in the table, which is more values than an
    // argument list takes; `Math.min(...values)` would throw rather than slow.
    if (aggregation === "min") return minOf(values);
    return maxOf(values);
  };

  // Kept for as long as the groups are, or every move of the active cell would
  // go over all of the rows again.
  const groups = useMemo(
    () => new WeakMap<TanRow<Row>, { leaves: Row[]; figures: Map<string, number | null> }>(),
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [aggregation, table.columns],
  );
  const groupOf = (row: TanRow<Row>) => {
    let group = groups.get(row);
    if (group === undefined) {
      group = { leaves: row.getLeafRows().map((r) => r.original), figures: new Map() };
      groups.set(row, group);
    }
    return group;
  };
  const aggregate = (row: TanRow<Row>, column: Column): number | null => {
    const { leaves, figures } = groupOf(row);
    let figure = figures.get(column.name);
    if (figure === undefined) {
      figure = aggregateOf(leaves, column);
      figures.set(column.name, figure);
    }
    return figure;
  };

  // The table can be smaller than it was, by a filter or a deleted column.
  const last: Place = { row: Math.max(items.length, 1) - 1, col: leafColumns.length };
  const within = ({ row, col }: Place): Place => ({
    row: Math.max(-1, Math.min(row, last.row)),
    col: Math.max(0, Math.min(col, last.col)),
  });
  const active = within(at);
  const activeId = `${gridId}-${active.row}-${active.col}`;
  const activeItem: Item | undefined = items[active.row];
  const activeRow = activeItem?.kind === "row" ? activeItem.row : null;
  const isRowDrawn =
    active.row < 0 || items.length === 0 || drawn.some((v) => v.index === active.row);
  // A row that only says something is one cell from side to side.
  const isColumnDrawn =
    !virtualColumns ||
    active.col === 0 ||
    (active.row >= 0 && activeRow === null) ||
    drawnColumns.some((v) => v.index === active.col - 1);

  /** What to do with the active cell once it has been drawn, besides showing it. */
  const whenDrawn = useRef<((cell: HTMLElement) => void) | null>(null);
  const go = (to: Place, then: (cell: HTMLElement) => void = () => {}) => {
    whenDrawn.current = then;
    setAt(within(to));
  };

  const isQuiet = useRef(false);
  /** Take the focus back to the table without moving what it shows. */
  const takeFocus = () => {
    isQuiet.current = true;
    gridRef.current?.focus({ preventScroll: true });
    isQuiet.current = false;
  };

  const fieldRef = useRef<HTMLInputElement | null>(null);
  const takeField = useCallback((field: HTMLInputElement | null) => {
    if (field !== null) fieldRef.current = field;
  }, []);

  /**
   * Close the field of the cell being edited, writing what it says or not. Only
   * once for each: a field is committed by losing the focus, and that also
   * happens on the way out of one that is already done with.
   */
  const endEdit = (keep: boolean) => {
    const field = fieldRef.current;
    if (field === null || editing === null) return;
    fieldRef.current = null;
    setEditing(null);
    const index = indexOf.get(editing.row);
    const column = columnsByName.get(editing.column);
    if (!keep || index === undefined || column === undefined) return;
    // Only what was changed is an edit. Text that was left alone can still read
    // back as something else, such as a number in a column of text.
    const before = editing.row[column.name] ?? null;
    if (field.value === String(before ?? "").replace(/[\r\n]/g, "")) return;
    const value = parseCell(column.type, field.value);
    if (value !== before) onEditCell(index, column.name, value);
  };

  /**
   * Where the active row is after an edit, which can send it elsewhere in a
   * table that is sorted or filtered by what was edited. Enter has to come to
   * the row that was below, and a second Delete must not clear another row.
   */
  const shown = useRef({ target, table, items, indexOf });
  const rowAfterEdit = (was: typeof shown.current): number => {
    if (was.target !== target || was.table.rows === table.rows) return active.row;
    const item: Item | undefined = was.items[at.row];
    if (item?.kind !== "row" || item.row.getIsGrouped()) return active.row;
    const old = item.row.original;
    const index = was.indexOf.get(old);
    let now: Row | undefined;
    if (indexOf.has(old)) now = old;
    else if (index !== undefined && was.table.rows.length === table.rows.length) {
      now = table.rows[index];
    }
    const isIt = (i: Item | undefined) =>
      i?.kind === "row" && !i.row.getIsGrouped() && i.row.original === now;
    if (now === undefined || isIt(items[active.row])) return active.row;
    const found = items.findIndex(isIt);
    return found < 0 ? active.row : found;
  };

  // After every render, since any of them can be the one that draws the cell.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const was = shown.current;
    shown.current = { target, table, items, indexOf };
    // Scrolled out of the document with the field open, which commits it the way
    // a press elsewhere does. The focus went with it, and has to be fetched back.
    if (fieldRef.current?.isConnected === false) {
      endEdit(true);
      takeFocus();
    }
    const row = rowAfterEdit(was);
    if (row !== active.row) {
      if (holdsFocus()) go({ row, col: active.col });
      else setAt({ row, col: active.col });
      return;
    }
    const scroller = scrollRef.current;
    const head = gridRef.current?.tHead;
    // A pane with no height draws nothing, however far it is scrolled.
    if (whenDrawn.current === null || !scroller?.clientHeight || !head) return;
    if (!isRowDrawn || !isColumnDrawn) {
      // The scrolling draws it, and that comes back here. The browser tells of a
      // scroll with its next frame, which on a busy page is long enough for more
      // to have been typed, so the table hears of it from here first. That has
      // to wait for this render to be over, and a microtask is before any key.
      const { clientHeight, clientWidth, scrollTop, scrollLeft } = scroller;
      const top = active.row * ROW_HEIGHT;
      const left = GUTTER_WIDTH + (active.col - 1) * COLUMN_WIDTH;
      if (!isRowDrawn) {
        scroller.scrollTop =
          top < scrollTop ? top : top + ROW_HEIGHT + head.offsetHeight - clientHeight;
      }
      if (!isColumnDrawn) {
        scroller.scrollLeft = left < scrollLeft ? left : left + COLUMN_WIDTH - clientWidth;
      }
      queueMicrotask(() => scroller.dispatchEvent(new Event("scroll")));
      return;
    }
    const cell = gridRef.current?.querySelector<HTMLElement>(".dt-active");
    if (!cell) return;
    const then = whenDrawn.current;
    whenDrawn.current = null;
    bringIntoView(scroller, head, cell, active);
    then(cell);
  });

  const select = (next: GraphSelection | null, byKey = false) => {
    // By a key the view stays with the active cell, whichever row comes first.
    if (byKey) followed.current = next;
    onSelect(next);
  };
  const pickRow = (row: Row, byKey?: boolean) => {
    const aim = rowTarget(row);
    if (aim !== null) select(sameSelection(selection, aim.selection) ? null : aim.selection, byKey);
  };
  const isNodePicked = (id: string) => selection?.kind === "node" && selection.id === id;
  const pickNode = (id: string, byKey?: boolean) =>
    select(isNodePicked(id) ? null : nodeSelection(id), byKey);
  const deleteRow = (row: Row) => {
    const index = indexOf.get(row);
    if (index !== undefined) onDeleteRow(index);
  };

  /** How many whole rows there is room for under the headings. */
  const pageRows = () => {
    const room =
      (scrollRef.current?.clientHeight ?? 0) - (gridRef.current?.tHead?.offsetHeight ?? 0);
    return Math.max(1, Math.floor(room / ROW_HEIGHT));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTableElement>) => {
    // Not what is typed into a cell's field or a heading's panel. The panel is
    // inside the table as far as React goes, though not on the page.
    if (e.target !== gridRef.current) return;
    const isAltGraph = e.getModifierState("AltGraph");
    const isChord = (e.ctrlKey || e.metaKey || e.altKey) && !isAltGraph;
    const isText = !isChord && [...e.key].length === 1;
    // H, P and / are the window's, except where somebody is typing. Ctrl+Z goes
    // on to the window, which undoes.
    if (isText) e.stopPropagation();

    const heading = active.row < 0 ? leafColumns[active.col - 1] : undefined;
    if (e.altKey && !isAltGraph) {
      if (e.key !== "ArrowDown" || heading === undefined) return;
      e.preventDefault();
      const panel = e.shiftKey ? ".dt-funnel" : ".dt-more";
      go(active, (cell) => cell.querySelector<HTMLElement>(panel)?.click());
      return;
    }

    const to = moveFor(e, active, last, pageRows);
    if (to !== null) {
      e.preventDefault();
      go(to);
      return;
    }

    const isOpener = e.key === "Enter" || e.key === " ";
    const isEraser = e.key === "Delete" || e.key === "Backspace";
    if (isChord || !(isText || isOpener || isEraser || e.key === "F2")) return;
    e.preventDefault();
    // Held down, a key would go on to the next row, or open and close a group.
    if (e.repeat) return;
    go(active);

    if (heading !== undefined) {
      if (isOpener) heading.getToggleSortingHandler()?.(e);
      return;
    }
    if (activeRow === null) return;
    if (activeRow.getIsGrouped()) {
      if (isOpener) activeRow.toggleExpanded();
      return;
    }
    const row = activeRow.original;
    if (active.col === 0) {
      if (isOpener) pickRow(row, true);
      else if (isEraser) deleteRow(row);
      return;
    }
    const column = leafColumns[active.col - 1].id;
    if (e.key === " ") {
      const node = e.shiftKey && nodeCells.has(column) ? cellToId(row[column]) : null;
      if (node === null) pickRow(row, true);
      else pickNode(node, true);
    } else if (isEraser) {
      const index = indexOf.get(row);
      if (index !== undefined && (row[column] ?? null) !== null) onEditCell(index, column, null);
    } else {
      setEditing({ row, column, typed: isText ? e.key : undefined });
    }
  };

  const onFieldKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter also takes what an input method offers, and that isn't the end yet.
    if (e.nativeEvent.isComposing) return;
    const { row, col } = active;
    if (e.key === "Escape") {
      endEdit(false);
      go(active);
    } else if (e.key === "Enter" && !e.repeat) go({ row: row + 1, col });
    else if (e.key === "Tab") go({ row, col: Math.max(1, e.shiftKey ? col - 1 : col + 1) });
    else return;
    e.preventDefault();
    takeFocus();
  };

  const onFieldBlur = (e: FocusEvent<HTMLInputElement>) => {
    // Still the active element, so it was the window that was left. The field is
    // gone by the time somebody is back, and the table has to have the focus.
    const isWindowLeft = activeWithin(root) === e.target;
    endEdit(true);
    if (isWindowLeft) takeFocus();
  };

  /** The place of the cell that something happened in, if it was in one. */
  const placeOf = (target: EventTarget): Place | null => {
    const cell = target instanceof Element ? target.closest("th, td") : null;
    const line = Number(cell?.parentElement?.getAttribute("aria-rowindex"));
    if (!cell || line === 0 || !gridRef.current?.contains(cell)) return null;
    const col = cell.getAttribute("aria-colindex");
    return { row: line - 2, col: col === null ? active.col : Number(col) - 1 };
  };

  const onFocus = (e: FocusEvent<HTMLTableElement>) => {
    const grid = gridRef.current;
    const target: EventTarget & Element = e.target;
    if (target === grid) {
      // By Tab, and the active cell may have been scrolled away since.
      if (!isQuiet.current && grid.matches(":focus-visible")) {
        whenDrawn.current ??= () => {};
        setAt((place) => ({ ...place }));
      }
      return;
    }
    // A press on a button focuses it, and the keys are the table's to answer.
    if (target instanceof HTMLButtonElement && grid?.contains(target)) takeFocus();
  };

  /** What a cell says of its place, and whether it is the active one. */
  const cellProps = (row: number, col: number, className = "") => {
    const isActive = row === active.row && col === active.col;
    return {
      id: isActive ? activeId : undefined,
      className: (isActive ? `${className} dt-active`.trim() : className) || undefined,
      "aria-colindex": col + 1,
    };
  };
  /** The same for a row that is one cell from side to side. */
  const lineProps = (row: number, className = "") => ({
    ...cellProps(row, row === active.row ? active.col : 0, className),
    "aria-colindex": undefined,
    "aria-readonly": true,
    colSpan: leafColumns.length + 1,
  });

  return (
    <>
      <p id={`${gridId}-keys`} className="visually-hidden">
        Up, Down, Left and Right move between cells, as far as the headings and the buttons of each
        row. Enter edits a cell, typing replaces its value and Delete clears it. Space selects the
        row in the graph.{" "}
        {nodeColumns.length > 0 && "Shift and Space select the node in the cell. "}
        Delete on the buttons of a row deletes the row. Enter on a heading sorts, Alt and Down opens
        its options, and Alt, Shift and Down its filter.
      </p>
      <div className="dt" ref={scrollRef} tabIndex={-1}>
        <table
          ref={gridRef}
          role="grid"
          tabIndex={0}
          aria-label={target === "nodes" ? "Nodes" : "Edges"}
          aria-describedby={`${gridId}-keys`}
          aria-rowcount={last.row + 2}
          aria-colcount={leafColumns.length + 1}
          aria-activedescendant={isRowDrawn && isColumnDrawn ? activeId : undefined}
          className={virtualColumns ? "dt-table dt-fixed" : "dt-table"}
          // Fixed layout sizes from the widths given rather than the contents,
          // so the table has to state its own total: the gutter, plus what the
          // column virtualizer says all the columns come to.
          style={
            virtualColumns ? { width: GUTTER_WIDTH + columnVirtualizer.getTotalSize() } : undefined
          }
          onKeyDown={onKeyDown}
          onFocus={onFocus}
          onMouseDown={(e: MouseEvent<HTMLTableElement>) => {
            const place = placeOf(e.target);
            if (place !== null) setAt(place);
          }}
        >
          <thead>
            {tableInstance.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} aria-rowindex={1}>
                <th {...cellProps(-1, 0, "dt-gutter")} aria-label="Row actions" />
                {padLeft > 0 && <th style={{ width: padLeft }} aria-hidden="true" />}
                {drawnCells(headerGroup.headers).map(({ cell: header, col }) => {
                  const column = columnOf(header.column.id);
                  const isFiltered = filteredColumns.has(column.name);
                  const sorted = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      {...cellProps(-1, col)}
                      // Or every cell under it would be read out with its buttons.
                      aria-label={isFiltered ? `${column.name}, filtered` : column.name}
                      aria-sort={
                        sorted === false ? undefined : sorted === "asc" ? "ascending" : "descending"
                      }
                      style={virtualColumns ? { width: COLUMN_WIDTH } : undefined}
                    >
                      <div className="dt-head">
                        <button
                          type="button"
                          tabIndex={-1}
                          className="dt-sort"
                          onClick={header.column.getToggleSortingHandler()}
                          title={`Sort by ${header.column.id}`}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          <span className="dt-sort-mark" aria-hidden="true">
                            {sorted === false ? "" : { asc: "▲", desc: "▼" }[sorted]}
                          </span>
                        </button>
                        <HeaderFilter
                          table={table}
                          column={column}
                          value={columnFilter(column.name)}
                          active={isFiltered}
                          home={gridRef}
                          onChange={(filter) => onColumnFilterChange(column.name, filter)}
                        />
                        <HeaderMenu
                          table={table}
                          target={target}
                          column={column}
                          structural={structuralColumns.has(column.name)}
                          isNodeId={column.name === nodeIdColumn}
                          visible={visible}
                          home={gridRef}
                          onEdit={onBulkEdit}
                          onRenameColumn={(to) => onRenameColumn(column.name, to)}
                          onDeleteColumn={() => onDeleteColumn(column.name)}
                        />
                      </div>
                    </th>
                  );
                })}
                {padRight > 0 && <th style={{ width: padRight }} aria-hidden="true" />}
              </tr>
            ))}
          </thead>
          <tbody>
            {paddingTop > 0 && (
              <tr style={{ height: paddingTop }} aria-hidden="true">
                <td colSpan={leafColumns.length + 1} />
              </tr>
            )}
            {drawn.map((slot) => {
              const item = items[slot.index];
              if (item.kind === "split") {
                return (
                  <tr key="split" className="dt-split" aria-rowindex={slot.index + 2}>
                    <td {...lineProps(slot.index)}>
                      {item.matched === 0
                        ? `No matches. ${counted(item.others, "other row")}.`
                        : `${formatNumber(item.matched)} matching, ${counted(item.others, "other")}`}
                    </td>
                  </tr>
                );
              }
              const row = item.row;
              const original = row.original;
              const dimmed = !onlyVisible && !visible.has(original);
              const unmatched = listing.split >= 0 && slot.index > listing.split;
              const isSelected = selectedRows.has(original);

              if (row.getIsGrouped()) {
                // On every cell, because Enter opens and closes the group from any.
                // The role is a cell's own in a grid, but Chrome keeps quiet about
                // what is expanded until it is written out.
                const groupCell = {
                  role: "gridcell",
                  "aria-expanded": row.getIsExpanded(),
                  "aria-readonly": true,
                };
                return (
                  <tr key={row.id} className="dt-group" aria-rowindex={slot.index + 2}>
                    <td {...cellProps(slot.index, 0, "dt-gutter")} {...groupCell}>
                      <button
                        type="button"
                        tabIndex={-1}
                        className="dt-expand"
                        onClick={row.getToggleExpandedHandler()}
                        aria-label={row.getIsExpanded() ? "Collapse group" : "Expand group"}
                      >
                        {row.getIsExpanded() ? "▾" : "▸"}
                      </button>
                    </td>
                    {padLeft > 0 && <td style={{ width: padLeft }} aria-hidden="true" />}
                    {drawnCells(row.getVisibleCells()).map(({ cell, col }) => {
                      const column = columnOf(cell.column.id);
                      if (cell.getIsGrouped()) {
                        return (
                          <td key={cell.id} {...cellProps(slot.index, col)} {...groupCell}>
                            <strong>
                              {String(cell.getValue() ?? "(blank)")} ({groupOf(row).leaves.length})
                            </strong>
                          </td>
                        );
                      }
                      // Only numeric columns carry a meaningful aggregate; the
                      // group header already says how many rows there are.
                      const value = aggregate(row, column);
                      return (
                        <td
                          key={cell.id}
                          {...cellProps(slot.index, col, column.type === "number" ? "dt-num" : "")}
                          {...groupCell}
                        >
                          {value === null ? null : (
                            <span className="dt-agg">{formatNumber(value)}</span>
                          )}
                        </td>
                      );
                    })}
                    {padRight > 0 && <td style={{ width: padRight }} aria-hidden="true" />}
                  </tr>
                );
              }

              const aim = rowTarget(original);
              const picked = aim !== null && sameSelection(selection, aim.selection);
              return (
                <tr
                  key={row.id}
                  aria-rowindex={slot.index + 2}
                  aria-selected={aim === null ? undefined : picked}
                  className={[
                    "dt-row",
                    dimmed ? "dimmed" : "",
                    unmatched ? "unmatched" : "",
                    isSelected ? "selected" : "",
                    original === added ? "added" : "",
                  ].join(" ")}
                >
                  <td {...cellProps(slot.index, 0, "dt-gutter")} aria-readonly="true">
                    {/* Selecting is its own button, so a click anywhere else in
                        the row can go to reading or editing it. */}
                    <button
                      type="button"
                      tabIndex={-1}
                      className="dt-pick"
                      aria-pressed={picked}
                      disabled={aim === null}
                      title={pickLabel(aim, picked)}
                      aria-label={pickLabel(aim, picked)}
                      onClick={() => pickRow(original)}
                    >
                      ◎
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      className="dt-delete"
                      title="Delete this row"
                      aria-label="Delete this row"
                      onClick={() => deleteRow(original)}
                    >
                      ×
                    </button>
                  </td>
                  {padLeft > 0 && <td style={{ width: padLeft }} aria-hidden="true" />}
                  {drawnCells(row.getVisibleCells()).map(({ cell, col }) => {
                    const column = columnOf(cell.column.id);
                    const isEditing = editing?.row === original && editing.column === column.name;
                    const node = nodeCells.has(column.name)
                      ? cellToId(original[column.name])
                      : null;
                    return (
                      <td
                        key={cell.id}
                        {...cellProps(slot.index, col, column.type === "number" ? "dt-num" : "")}
                        // The value alone, and not the button beside it.
                        aria-label={node === null || isEditing ? undefined : node}
                        onDoubleClick={() => {
                          setAt({ row: slot.index, col });
                          setEditing({ row: original, column: column.name });
                        }}
                      >
                        {isEditing ? (
                          <input
                            ref={takeField}
                            className="dt-input"
                            autoFocus
                            aria-label={column.name}
                            defaultValue={editing.typed ?? String(original[column.name] ?? "")}
                            onBlur={onFieldBlur}
                            onKeyDown={onFieldKeyDown}
                          />
                        ) : node === null ? (
                          displayCell(column, original[column.name])
                        ) : (
                          // An endpoint cell names a node, so it gets its own way
                          // of pointing at it: the gutter's button stands for the
                          // whole row, which on this table is the edge.
                          <span className="dt-node-cell">
                            <NodePick
                              id={node}
                              selected={isNodePicked(node)}
                              onPick={() => pickNode(node)}
                            />
                            <span className="dt-node-text">
                              {displayCell(column, original[column.name])}
                            </span>
                          </span>
                        )}
                      </td>
                    );
                  })}
                  {padRight > 0 && <td style={{ width: padRight }} aria-hidden="true" />}
                </tr>
              );
            })}
            {paddingBottom > 0 && (
              <tr style={{ height: paddingBottom }} aria-hidden="true">
                <td colSpan={leafColumns.length + 1} />
              </tr>
            )}
            {rows.length === 0 && (
              <tr aria-rowindex={2}>
                <td {...lineProps(0, "dt-empty")}>No rows to show.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * What the row's select button is called. A glyph is not a name, and `title` is
 * the last place the accessible name is looked for, so both say the same thing.
 */
function pickLabel(target: { label: string } | null, picked: boolean): string {
  if (target === null) return "Nothing to select";
  return picked ? "Clear the selection" : `Select ${target.label} in the graph`;
}

function NodePick({ id, selected, onPick }: { id: string; selected: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="dt-pick dt-pick-cell"
      aria-pressed={selected}
      title={selected ? "Clear the selection" : `Select ${id} in the graph`}
      aria-label={selected ? "Clear the selection" : `Select ${id} in the graph`}
      onClick={onPick}
    >
      ◎
    </button>
  );
}

interface HeaderFilterProps {
  table: Table;
  column: Column;
  value: ColumnFilter | undefined;
  active: boolean;
  /** The table, which takes the focus back from the panel. */
  home: RefObject<HTMLElement | null>;
  onChange: (filter: ColumnFilter | null) => void;
}

/** The funnel in a column header, and the condition it opens. */
function HeaderFilter({ table, column, value, active, home, onChange }: HeaderFilterProps) {
  const popover = useHeaderPopover(FILTER_WIDTH, home);

  // With nothing set yet the panel starts from a condition that lets every row
  // through, so the first thing the user does is take something out.
  const condition = useMemo(
    () => value ?? neutralCondition(table, column.name),
    [value, table, column.name],
  );

  const label = active ? `Filtering on ${column.name}` : `Filter by ${column.name}`;
  return (
    <>
      <button
        ref={popover.buttonRef}
        type="button"
        tabIndex={-1}
        className={active ? "dt-funnel on" : "dt-funnel"}
        aria-expanded={popover.open}
        title={label}
        aria-label={label}
        onClick={popover.toggle}
      >
        <FunnelIcon />
      </button>
      <HeaderPanel popover={popover} width={FILTER_WIDTH} className="dt-filter-pop">
        <div className="dt-filter-head">
          <span className="dt-filter-name">{column.name}</span>
          <button type="button" onClick={() => onChange(null)}>
            Clear
          </button>
        </div>
        <ColumnCondition
          rows={table.rows}
          column={column}
          value={condition}
          onChange={(filter) => onChange(filter)}
        />
      </HeaderPanel>
    </>
  );
}

/**
 * The pencil in a column header: everything that can be done to the column as a
 * whole, or to all of its values at once. It sits beside the funnel because
 * both are the same act of pointing at a column, one to see less of the table
 * and one to change it.
 */
function HeaderMenu({
  table,
  target,
  column,
  structural,
  isNodeId,
  visible,
  home,
  onEdit,
  onRenameColumn,
  onDeleteColumn,
}: {
  table: Table;
  target: EditTarget;
  column: Column;
  structural: boolean;
  isNodeId: boolean;
  visible: ReadonlySet<Row>;
  home: RefObject<HTMLElement | null>;
  onEdit: (label: string, update: (doc: GraphDoc) => GraphDoc) => void;
  onRenameColumn: (to: string) => void;
  onDeleteColumn: () => void;
}) {
  const popover = useHeaderPopover(MENU_WIDTH, home);
  const label = `Options for ${column.name}`;
  return (
    <>
      <button
        ref={popover.buttonRef}
        type="button"
        tabIndex={-1}
        className="dt-more"
        aria-expanded={popover.open}
        title={label}
        aria-label={label}
        onClick={popover.toggle}
      >
        <PencilIcon />
      </button>
      <HeaderPanel popover={popover} width={MENU_WIDTH} className="dt-col-pop">
        <ColumnMenu
          table={table}
          target={target}
          column={column}
          structural={structural}
          isNodeId={isNodeId}
          visible={visible}
          onEdit={onEdit}
          onRenameColumn={onRenameColumn}
          onDeleteColumn={onDeleteColumn}
          onClose={popover.close}
        />
      </HeaderPanel>
    </>
  );
}
