import { useCallback, useState } from "react";
import type { Dataset, GraphDoc, Table } from "./types";
import { EMPTY_OVERLAY, recordEdit, type EditsOverlay } from "./lib/overlay";
import {
  carrySetup,
  choiceMade,
  EMPTY_SETUP,
  filtersChanged,
  followCells,
  followColumns,
  followNodes,
  NO_RENAMES,
  NONE_CHANGED,
  renamesMade,
  withChoicesOf,
  type ChangedFilter,
  type ColumnRename,
  type Setup,
} from "./lib/setup";

/**
 * Undo history over the working document. Every change to the document goes
 * through `edit`, so an undo can never step over work that was recorded
 * nowhere; loading a different file calls `reset` instead, because walking
 * backwards out of one document into another is not a step anyone means.
 *
 * Whole documents are kept rather than diffs. The transforms in lib/edit.ts
 * copy only the rows they touch, so a snapshot usually shares almost
 * everything with the one before it, but column renames, retypes and computed
 * columns rebuild every row object, and fifty snapshots of a large table that
 * each own their rows is how an undo history becomes the biggest thing on the
 * heap. So each entry carries a weight, the row objects and the list of edited
 * cells it holds that its successor does not share, and the oldest entries are
 * let go once the total passes a budget. A minimum number of steps is always
 * kept whatever they weigh: undo never vanishes, it only stops reaching back so
 * far.
 *
 * The edits overlay rides alongside: each step compares its before and after
 * documents and folds the difference in, so "update data" can replay the
 * user's work onto a fresh file. It is snapshotted with each entry, which is
 * what makes undo rewind the overlay too. A step that replaces the data out
 * from under the edits is not one of them, and hands over the overlay that
 * goes with the new rows instead.
 *
 * So does the setup: the style, the filters, the saved compute runs and
 * whatever else names a column. A filter or a style that the user chooses is a
 * step of its own, and weighs nothing, since the tables are the same on both
 * sides of it. The rest (pins, layout settings) changes with no step at all, so
 * an undo doesn't put back the setup of the time. It takes back what the step
 * changed and leaves everything else.
 *
 * And the yes to pictures from the web, since steps are what ends it. It was
 * given for what the graph held then. Other rows, or what a script made of
 * these, can ask for other pictures, and which ones they ask for says what they
 * hold. So a step that brings any in ends it, and so does going back or on over
 * such a step. No list is kept of the addresses there were, since whoever wrote
 * the file can have shown every one of them before the yes.
 */

/** How many steps back can be taken, at most. Most are a filter or a style. */
const DEPTH = 200;

/** How soon a control has to move again, in ms, for it to be the same step. */
const SAME_MOVE = 1000;

/** Steps always kept, whatever they weigh. */
export const MIN_DEPTH = 5;

/**
 * Row objects, and edited cells with them, that the history may hold beyond
 * what the present document shares.
 * At the current 200k working-set ceiling this is about fifteen whole-table
 * rebuilds; raising the working set is the conversation that would retune it.
 */
export const ROW_BUDGET = 3_000_000;

interface Entry {
  doc: GraphDoc;
  overlay: EditsOverlay;
  /** What was done to leave this document, so a button can name it. */
  label: string;
  /** The setup as it was left, and what the step out of here made of it. */
  setup: { left: Setup; reached: Setup };
  /** The column that gets another name on the way back here, if one does. */
  renames?: ColumnRename;
  /** Whether other rows took the place of these, rather than these edited. */
  replaced: boolean;
  /** Whether the step here or out of here brought in what no yes was given for. */
  foreign: boolean;
  tables: symbol;
  /** Row objects and edited cells kept for this entry alone, not its successor. */
  weight: number;
  /** The control that made the step and when it last moved, if one did. */
  moved?: { control: string; at: number };
}

/** Rows in `before` that `after` no longer holds, by identity. */
function rowsNotShared(before: Table, after: Table): number {
  if (before.rows === after.rows) return 0;
  const kept = new Set(after.rows);
  let n = 0;
  for (const row of before.rows) if (!kept.has(row)) n++;
  return n;
}

/**
 * What keeping `before` costs beyond keeping `after`: 1 for a cell edit, the
 * whole table for a column op or a computed column, which rebuild every row.
 */
export function entryWeight(before: GraphDoc, after: GraphDoc): number {
  return rowsNotShared(before.edges, after.edges) + rowsNotShared(before.nodes, after.nodes);
}

/** The same for the file behind the tables, whose other rows only it may hold. */
export function fileWeight(before: Dataset | null, after: Dataset | null, doc: GraphDoc): number {
  if (before === null || before === after) return 0;
  const held = new Set([...doc.edges.rows, ...doc.nodes.rows]);
  let n = 0;
  for (const { rows } of before.tables) for (const row of rows) if (!held.has(row)) n++;
  return n;
}

/**
 * The newest steps that fit: everything up to `DEPTH` while the summed weight
 * stays under budget, and never fewer than `MIN_DEPTH` however heavy they are.
 */
export function trimPast<T extends { weight: number }>(past: T[]): T[] {
  const most = Math.min(past.length, DEPTH);
  let kept = 0;
  let total = 0;
  while (kept < most) {
    total += past[past.length - 1 - kept].weight;
    if (kept >= MIN_DEPTH && total > ROW_BUDGET) break;
    kept++;
  }
  return kept === past.length ? past : past.slice(past.length - kept);
}

interface State {
  past: Entry[];
  present: GraphDoc | null;
  overlay: EditsOverlay;
  setup: Setup;
  /** Stands for the tables, whatever is edited in them, until others replace them. */
  tables: symbol;
  /** The nodes that the last step gave other names, from the old to the new. */
  renames: ReadonlyMap<string, string>;
  /** Whether pictures may be fetched from the web for what the graph holds now. */
  imagesAllowed: boolean;
  /** The filters that the last step left keeping other rows of the same tables. */
  changedFilters: readonly ChangedFilter[];
  future: Entry[];
  /** The graph that was open before this one, if it was asked to be kept. */
  closed: Closed | null;
}

/** A graph as it was left, without the steps that led to it, which can weigh far more. */
type Closed = Pick<State, "overlay" | "setup" | "tables"> & { doc: GraphDoc };

type Loaded = State & { present: GraphDoc };

/** What there is now, as the entry to come back to it by. */
function leave(
  s: Loaded,
  next: { doc: GraphDoc; overlay: EditsOverlay; setup: Setup },
  {
    label,
    replaced,
    foreign,
    renamed,
  }: Pick<Entry, "label" | "replaced" | "foreign"> & { renamed?: ColumnRename },
): Entry {
  const { dirtyCells } = s.overlay;
  return {
    doc: s.present,
    overlay: s.overlay,
    label,
    setup: { left: s.setup, reached: next.setup },
    renames: renamed && { ...renamed, from: renamed.to, to: renamed.from },
    replaced,
    foreign,
    tables: s.tables,
    weight:
      entryWeight(s.present, next.doc) +
      fileWeight(s.setup.dataset, next.setup.dataset, s.present) +
      (dirtyCells === next.overlay.dirtyCells ? 0 : dirtyCells.size),
  };
}

/** The setup to have after going back to an entry, or on to one undone. */
function setupAt(s: Loaded, { doc, setup, renames, replaced }: Entry, way: "on" | "back"): Setup {
  const [before, after] = way === "on" ? [s.present, doc] : [doc, s.present];
  // What the step left is put in the same names, or a rename would look like a
  // node let go and another taken up. The same goes for the values of a filter.
  const follow = (held: Setup) =>
    replaced ? held : followCells(followNodes(held, before, after, way), s.present, doc);
  const carried = carrySetup(follow(s.setup), follow(setup.reached), setup.left);
  const { computedRuns } = setup.left;
  // The runs go back to what they were, since nothing but a step changes them. A
  // column that this one's step wrote first would look like one the user deleted.
  return { ...followColumns(carried, s.present, doc, renames), computedRuns };
}

/** The nodes that go by another name there. */
function renamesTo(s: Loaded, { doc, replaced }: Entry, way: "on" | "back") {
  if (replaced) return NO_RENAMES;
  return way === "on" ? renamesMade(s.present, doc, way) : renamesMade(doc, s.present, way);
}

const changesTo = (s: Loaded, doc: GraphDoc, setup: Setup, reached?: Setup) =>
  filtersChanged(s.setup.chain, setup.chain, s.present, doc, reached?.chain);

const isLoaded = (s: State): s is Loaded => s.present !== null;

const closedFrom = (s: State): Closed | null =>
  isLoaded(s) ? { doc: s.present, overlay: s.overlay, setup: s.setup, tables: s.tables } : null;

const freshStart = (doc: GraphDoc | null, overlay: EditsOverlay, setup: Setup) => ({
  past: [],
  present: doc,
  overlay,
  setup,
  tables: Symbol(),
  renames: NO_RENAMES,
  imagesAllowed: false,
  changedFilters: NONE_CHANGED,
  future: [],
});

export interface EditOptions {
  /** The overlay to hold from here, for a step that is not itself an edit. */
  overlay?: EditsOverlay;
  /**
   * What the step does to the setup, besides moving whatever names a column
   * that it renames or takes away.
   */
  setup?: (setup: Setup) => Setup;
  /** The column the step renames, which its result alone doesn't say. */
  renamed?: ColumnRename;
  /** Whether the step writes what a script made, which ends the yes to web pictures. */
  scripted?: boolean;
  /** Whether it writes what is in another file, which ends it too. */
  brought?: boolean;
}

export interface CloseOptions {
  /** Whether to keep the graph that is open now, for `reopen`. */
  keep?: boolean;
}

export interface DocHistory {
  doc: GraphDoc | null;
  /** The user's table work so far, for saving and for update-data merges. */
  overlay: EditsOverlay;
  /** Everything around the tables that an edit to them can change. */
  setup: Setup;
  /** Change the setup alone, which is not a step to take back. */
  changeSetup: (update: (setup: Setup) => Setup) => void;
  /** Change the filters or the style as the user asked, which is one. */
  choose: (update: (setup: Setup) => Setup) => void;
  /**
   * The same for as long as the rows on stage are the ones that came in, edited
   * or not. What was worked out from others doesn't belong to these.
   */
  tables: symbol;
  /** The nodes that the last step gave other names, from the old to the new. */
  renames: ReadonlyMap<string, string>;
  /** Whether the user said yes to pictures from the web for what is here now. */
  imagesAllowed: boolean;
  /**
   * Say yes to them for this document. Nothing comes of it if another one has
   * taken its place, which can happen before the window shows as much.
   */
  allowImages: (about: GraphDoc) => void;
  /** The filters that the last step left keeping other rows of the same tables. */
  changedFilters: readonly ChangedFilter[];
  /** Whether undo still reaches back to before the projection in force. */
  canUndoProjection: boolean;
  /** Apply a change, recording the document it replaced. */
  edit: (label: string, update: (doc: GraphDoc) => GraphDoc, options?: EditOptions) => void;
  /**
   * Adopt a document as a fresh start; the history goes with the old one. The
   * setup stays for the caller to change, since parts of it may be wanted.
   */
  reset: (doc: GraphDoc | null, overlay?: EditsOverlay, options?: CloseOptions) => void;
  /** Go back to the graph that the last `reset` kept, as a fresh start of its own. */
  reopen: (options?: CloseOptions) => void;
  /** Let go of the graph that `reopen` would go back to. */
  forgetClosed: () => void;
  undo: () => void;
  redo: () => void;
  /** What undo would take back, or null when there is nothing to take back. */
  undoLabel: string | null;
  redoLabel: string | null;
}

export function useDocHistory(): DocHistory {
  const [state, setState] = useState<State>({
    past: [],
    present: null,
    overlay: EMPTY_OVERLAY,
    setup: EMPTY_SETUP,
    tables: Symbol(),
    renames: NO_RENAMES,
    imagesAllowed: false,
    changedFilters: NONE_CHANGED,
    future: [],
    closed: null,
  });

  const edit = useCallback(
    (label: string, update: (doc: GraphDoc) => GraphDoc, options: EditOptions = {}) => {
      setState((s) => {
        if (!isLoaded(s)) return s;
        const next = update(s.present);
        const asked = options.setup?.(s.setup) ?? s.setup;
        // Edits that changed nothing leave no step to take back.
        if (next === s.present) return asked === s.setup ? s : { ...s, setup: asked };
        // New rows under the old edits are not the old rows with new names.
        const replaced = options.overlay !== undefined;
        const named = replaced
          ? asked
          : followCells(followNodes(asked, s.present, next, "on"), s.present, next);
        const { renamed } = options;
        // A projection has other rows as well, but they are made of these.
        const foreign =
          options.scripted === true ||
          options.brought === true ||
          options.overlay?.projected === false;
        const setup = followColumns(named, s.present, next, renamed);
        const overlay = options.overlay ?? recordEdit(s.overlay, s.present, next);
        const left = leave(s, { doc: next, overlay, setup }, { label, replaced, foreign, renamed });
        return {
          past: trimPast([...s.past, left]),
          present: next,
          overlay,
          setup,
          tables: replaced ? Symbol() : s.tables,
          renames: replaced ? NO_RENAMES : renamesMade(s.present, next, "on"),
          imagesAllowed: s.imagesAllowed && !foreign,
          changedFilters: replaced ? NONE_CHANGED : changesTo(s, next, setup),
          future: [],
          closed: s.closed,
        };
      });
    },
    [],
  );

  const changeSetup = useCallback((update: (setup: Setup) => Setup) => {
    setState((s) => {
      const setup = update(s.setup);
      if (setup === s.setup) return s;
      const isOther = setup.chain !== s.setup.chain;
      return { ...s, setup, ...(isOther ? { changedFilters: NONE_CHANGED } : {}) };
    });
  }, []);

  const choose = useCallback((update: (setup: Setup) => Setup) => {
    const at = Date.now();
    setState((s) => {
      const setup = update(s.setup);
      const made = setup === s.setup ? null : choiceMade(s.setup, setup);
      if (made === null) return s;
      const changedFilters = setup.chain === s.setup.chain ? s.changedFilters : NONE_CHANGED;
      if (!isLoaded(s)) return { ...s, setup, changedFilters };
      const { label, control } = made;
      const last = s.past[s.past.length - 1];
      const isSameMove =
        s.future.length === 0 && last?.moved?.control === control && at - last.moved.at < SAME_MOVE;
      const before = isSameMove ? withChoicesOf(setup, last.setup.left) : s.setup;
      const past = isSameMove ? s.past.slice(0, -1) : s.past;
      // A control that is back where it started has made no step.
      if (isSameMove && choiceMade(before, setup) === null) {
        return { ...s, setup: before, changedFilters, past };
      }
      const left = leave(
        { ...s, setup: before },
        { doc: s.present, overlay: s.overlay, setup },
        { label: isSameMove ? last.label : label, replaced: false, foreign: false },
      );
      return {
        ...s,
        setup,
        changedFilters,
        past: trimPast([...past, { ...left, moved: { control, at } }]),
        future: [],
      };
    });
  }, []);

  const reset = useCallback(
    (
      doc: GraphDoc | null,
      overlay: EditsOverlay = EMPTY_OVERLAY,
      { keep = false }: CloseOptions = {},
    ) => {
      setState((s) => ({
        ...freshStart(doc, overlay, s.setup),
        closed: keep ? closedFrom(s) : null,
      }));
    },
    [],
  );

  const reopen = useCallback(({ keep = false }: CloseOptions = {}) => {
    setState((s) => {
      if (s.closed === null) return s;
      const { doc, overlay, setup, tables } = s.closed;
      return {
        ...freshStart(doc, overlay, setup),
        tables,
        closed: keep ? closedFrom(s) : null,
      };
    });
  }, []);

  const forgetClosed = useCallback(() => {
    setState((s) => (s.closed === null ? s : { ...s, closed: null }));
  }, []);

  const allowImages = useCallback((about: GraphDoc) => {
    setState((s) => (s.present === about ? { ...s, imagesAllowed: true } : s));
  }, []);

  // Each entry is weighed against where the history then stands, so one moved
  // from the future back to the past keeps the accounting honest.
  const undo = useCallback(() => {
    setState((s) => {
      const previous = s.past[s.past.length - 1];
      if (!previous || !isLoaded(s)) return s;
      const { doc, overlay, label, replaced, foreign, renames: renamed } = previous;
      const setup = setupAt(s, previous, "back");
      return {
        past: s.past.slice(0, -1),
        present: doc,
        overlay,
        setup,
        tables: previous.tables,
        renames: renamesTo(s, previous, "back"),
        imagesAllowed: s.imagesAllowed && !foreign,
        changedFilters: replaced ? NONE_CHANGED : changesTo(s, doc, setup, previous.setup.reached),
        future: [
          leave(s, { doc, overlay, setup }, { label, replaced, foreign, renamed }),
          ...s.future,
        ],
        closed: s.closed,
      };
    });
  }, []);

  const redo = useCallback(() => {
    setState((s) => {
      const [next, ...rest] = s.future;
      if (!next || !isLoaded(s)) return s;
      const { doc, overlay, label, replaced, foreign, renames: renamed } = next;
      const setup = setupAt(s, next, "on");
      return {
        past: trimPast([
          ...s.past,
          leave(s, { doc, overlay, setup }, { label, replaced, foreign, renamed }),
        ]),
        present: doc,
        overlay,
        setup,
        tables: next.tables,
        renames: renamesTo(s, next, "on"),
        imagesAllowed: s.imagesAllowed && !foreign,
        changedFilters: replaced ? NONE_CHANGED : changesTo(s, doc, setup, next.setup.reached),
        future: rest,
        closed: s.closed,
      };
    });
  }, []);

  return {
    doc: state.present,
    overlay: state.overlay,
    setup: state.setup,
    changeSetup,
    choose,
    tables: state.tables,
    renames: state.renames,
    imagesAllowed: state.imagesAllowed,
    allowImages,
    changedFilters: state.changedFilters,
    canUndoProjection: state.overlay.projected && state.past.some((e) => !e.overlay.projected),
    edit,
    reset,
    reopen,
    forgetClosed,
    undo,
    redo,
    undoLabel: state.past[state.past.length - 1]?.label ?? null,
    redoLabel: state.future[0]?.label ?? null,
  };
}
