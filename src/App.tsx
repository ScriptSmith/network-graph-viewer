import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type Dispatch,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import type {
  BaseGraph,
  CellValue,
  Column,
  Dataset,
  GraphDoc,
  GraphLink,
  GraphNode,
  GraphStyle,
  LabelMode,
  Mapping,
  Table,
  Corner,
  GraphSelection,
  Overlay,
  Panel,
} from "./types";
import {
  OVERLAYS,
  PANELS,
  nodeSelection,
  renamedSelection,
  selectedNode,
  styleColumn,
} from "./types";
import { SAMPLES, type SampleNetwork } from "./samples";
import { ACCEPTED_EXTENSIONS, parseFile, guessStyle, readText } from "./lib/parse";
import { connections, counted, listed } from "./lib/format";
import { clippedNotice, probeFile, SOURCE_EXTENSIONS, walkFor } from "./lib/source";
import type { EdgeSelection } from "./lib/source";
import { useSource } from "./useSource";
import { DetachedSourceCard, SourceCard } from "./components/SourceCard";
import {
  chooseGistFile,
  decodePayload,
  downloadText,
  exportAs,
  exportHtml,
  extractGistFileHint,
  extractGistId,
  fetchGist,
  gistLink,
  matchesFileHint,
  parseText,
  parseWorkspace,
  readToken,
  readUrlSource,
  TEXT_EXTENSIONS,
  withoutUrlSource,
  writeDataLink,
  writtenPositions,
  writtenTables,
  writtenView,
  type ExportFormat,
  type ImportedGraph,
  type Position,
  type UrlSource,
  type Workspace,
  type WorkspaceTables,
  type WorkspaceView,
} from "./lib/io";
import {
  applyComputedColumns,
  buildDoc,
  clearComputedColumns,
  edgeDetailColumnsFor,
  findColumn,
  hasColumn,
  nameNow,
  nodeDetailColumnsFor,
  withDirection,
  withMapping,
  withHoverPicks,
} from "./lib/doc";
import {
  EMPTY_OVERLAY,
  fileEnds,
  mergeWithOverlay,
  nodesFromFile,
  overlayFromJson,
  overlayIsEmpty,
  PROJECTED_OVERLAY,
  UNTOLD_OVERLAY,
  type EditsOverlay,
  type MergeReport,
} from "./lib/overlay";
import {
  EMPTY_SETUP,
  followColumns,
  NONE_CHANGED,
  styleOffEnds,
  withoutDirected,
  writtenTo,
  type ChangedFilter,
  type Setup,
} from "./lib/setup";
import { filterWords } from "./lib/methods";
import { columnsGone, givenTheSame, makeRun, makeRunsAgain } from "./lib/replay";
import { withRun, type SavedRun, type ScriptRecipe } from "./lib/runs";
import { deleteColumn, inOrderOf, renameColumn } from "./lib/bulk";
import { applyStyle, buildBaseGraph, hasLegend, styleGroups } from "./lib/graph";
import { imageSource, isRemoteSource } from "./lib/images";
import { applyChain, findValueStep, newStepId, type EgoWhere, type FilterStep } from "./lib/filter";
import {
  coordinateColumns,
  defaultParams,
  projectGeo,
  type LayoutId,
  type ParamValue,
} from "./lib/layouts";
import { addRow, deleteRows, setCell, type EditTarget } from "./lib/edit";
import {
  CENTRALITY_NAMES,
  shortestRoutes,
  toMetricGraph,
  DEFAULT_METRIC_OPTIONS,
  type CentralityKind,
  type MetricOptions,
} from "./lib/metrics";
import { edgeKey } from "./lib/cells";
import {
  projectBipartite,
  projectionNotice,
  SHARED_COUNT,
  type ProjectionSide,
} from "./lib/project";
import { timeColumns, type TimeColumnOption } from "./lib/timeline";
import { timesIn } from "./lib/parse";
import { endpointId } from "./lib/graph";
import { sameStructure } from "./lib/graphIndex";
import { carryAnswers } from "./lib/metrics/answers";
import { runScriptInWorker, type RunWatch } from "./lib/metrics/runner";
import { interpretResult, sameScriptGraph, toScriptGraph } from "./lib/script/payload";
import type { ScriptRunRequest } from "./components/ScriptPanel";
import { activeWithin, listen, useRootNode } from "./RootContext";
import { GRAPH_THEMES, type ThemeMode } from "./theme";
import {
  detectHostTheme,
  isThemePreference,
  watchHostTheme,
  type ThemePreference,
} from "./lib/hostTheme";
import { downloadBlob, downloadSvg } from "./lib/export";
import { isRendererId, webglSupported, type RendererId } from "./render";
import { groupColorMap, resolvePalette } from "./theme";
import { usePanelSize, type PanelSizeOptions } from "./usePanelSize";
import { isMotionPreference, useReducedMotion, type MotionPreference } from "./useReducedMotion";
import { usePreference } from "./usePreference";
import { useCornerDrag } from "./useCornerDrag";
import { fitsBothSides, isNarrow, useShare } from "./narrow";
import { keepFocus } from "./keepFocus";
import { useCoarsePointer } from "./useCoarsePointer";
import { useDocHistory } from "./useDocHistory";
import { GRAPH_CHANGED } from "./useRun";
import { useSlow } from "./useAnswer";
import { useShownStyle } from "./useShownStyle";
import {
  GraphCanvas,
  type GraphCanvasHandle,
  type MarkSet,
  type PathHighlight,
} from "./components/GraphCanvas";
import { Timeline, type TimeWindow } from "./components/Timeline";
import { HoldHint } from "./components/HoldHint";
import { NodeSearch } from "./components/NodeSearch";
import { Message } from "./components/Message";
import { PictureQuestion } from "./components/PictureQuestion";
import { ReplaceQuestion } from "./components/ReplaceQuestion";
import { ScriptQuestion } from "./components/ScriptQuestion";
import { Sidebar } from "./components/Sidebar";
import type { SidebarTab } from "./lib/sidebarTabs";
import { AttributeJoin, type JoinedAttributes } from "./components/AttributeJoin";
import { SampleList } from "./components/SampleList";
import { ImageExport, type ImageChoices, type ImageFormat } from "./components/ImageExport";
import { legendContent } from "./lib/legend";
import { HistoryButton } from "./components/HistoryButton";
import { GistLoad } from "./components/GistLoad";
import { UrlLoad } from "./components/UrlLoad";
import { StatsPanel } from "./components/StatsPanel";
import { TableDrawer } from "./components/TableDrawer";
import { Legend } from "./components/Legend";
import { ViewMenu } from "./components/ViewMenu";
import { kioskAllows, readKiosk, type KioskOptions } from "./lib/kiosk";
import { parseHostCommand, sendReady, sendToHost, type HostCommand } from "./lib/hostBridge";

const SIDEBAR_SIZE: Omit<PanelSizeOptions, "remember"> = {
  storageKey: "ngv:sidebar-width",
  edge: "right",
  fallback: 316,
  min: 250,
  max: () => 680,
};

const DRAWER_SIZE: Omit<PanelSizeOptions, "remember"> = {
  storageKey: "ngv:drawer-height",
  edge: "top",
  fallback: 200,
  min: 120,
  // Whatever the window allows, less enough graph to still aim at.
  max: () => Math.max(120, window.innerHeight - 160),
};

const STATS_SIZE: Omit<PanelSizeOptions, "remember"> = {
  storageKey: "ngv:stats-width",
  edge: "left",
  fallback: 340,
  min: 280,
  // Narrower than the sidebar's ceiling: this one is the second panel taking
  // width off the graph, so it yields first on a small window.
  max: () => Math.max(280, Math.min(680, window.innerWidth - 480)),
};

/** How many rows a table has, in words, if that is more than can be held at once. */
async function rowsOverLimit(file: File): Promise<string | null> {
  const lowered = file.name.toLowerCase();
  if (!SOURCE_EXTENSIONS.some((ext) => lowered.endsWith(ext))) return null;
  const { rows, exact, overLimit } = await probeFile(file);
  return overLimit ? `${exact ? "" : "about "}${rows.toLocaleString()}` : null;
}

/** How wide the tabs beside the sidebar's settings are, with their names and without. */
const TABS_WIDTH = { full: 106, compact: 44 };
const TAB_SIZES = Object.keys(TABS_WIDTH) as (keyof typeof TABS_WIDTH)[];

/** Names a URL source, so a link the app wrote is not read straight back in. */
function sourceKey(source: UrlSource): string {
  return source.kind === "gist" ? `gist:${source.reference}` : `data:${source.payload}`;
}

/**
 * Mark counts past which a lighter renderer is worth suggesting. Roughly where
 * one element per mark starts to drag, and where even a canvas repaint does;
 * suggestions, not ceilings, and only ever offered once per document.
 */
const CANVAS_SUGGESTION = 2_000;
const WEBGL_SUGGESTION = 20_000;

/** Said when the tables were edited while other rows were on their way to them. */
const CHANGED_UNDER_ROWS = "The tables changed while more rows were being read. Load them again.";
const CHANGED_UNDER_UPDATE =
  'The tables changed while the update was being prepared. Run "Update data" again.';

/** Said once the edges are given a direction or lose it, until measures are run. */
const COLUMNS_FROM_BEFORE =
  "The computed columns are from before this change. Run the measures again to update them.";

const overlayOf = ({ edits, doc }: Workspace): EditsOverlay => {
  if (edits === undefined) return UNTOLD_OVERLAY;
  return edits === null ? EMPTY_OVERLAY : overlayFromJson(edits, doc);
};

/** Said once other rows are in, over which only the edits it knows of were laid. */
const editsUnknown = (overlay: EditsOverlay): string[] =>
  overlay.incomplete
    ? [
        "The file this graph was opened from doesn't say what was edited in it, so any edits from before it was saved could not be carried over.",
      ]
    : [];

/** Said once other rows are in, of the computed columns that were typed over. */
function typedOver(was: GraphDoc, now: GraphDoc): string[] {
  const names = (["nodes", "edges"] as const).flatMap((table) =>
    was[table].columns.flatMap(({ name, method }) =>
      method?.edited && hasColumn(now[table], name) ? [`"${name}"`] : [],
    ),
  );
  return names.length === 0
    ? []
    : [`The values you had typed in ${listed(names)} were worked out again.`];
}

/** Said once other rows are in, if a filter is on and there are columns to say it of. */
const ofWholeGraph = (doc: GraphDoc, chain: FilterStep[]): string[] =>
  chain.some((step) => step.enabled) &&
  [...doc.nodes.columns, ...doc.edges.columns].some((c) => c.computed)
    ? ["The computed columns cover the whole graph, and not only what the filters show."]
    : [];

const scriptsAmong = (runs: SavedRun[]): ScriptRecipe[] => runs.filter((run) => "script" in run);

/** In a graph that came with no scripts. */
const NO_SCRIPTS = { codes: new Set<string>(), said: null };

/** Said of a graph that has just been opened, if scripts wrote some of it. */
function scriptsNotice(scripts: ScriptRecipe[]): string | null {
  if (scripts.length === 0) return null;
  const written = new Set(scripts.map((run) => `"${nameNow(run.renamed, run.column)}"`));
  const [came, them, are] =
    scripts.length === 1
      ? ["a script that writes", "It hasn't", "it is"]
      : [`${scripts.length} scripts that write`, "They haven't", "they are"];
  return `This graph came with ${came} ${listed([...written])}. ${them} been run, and you are asked before ${are} run on new rows.`;
}

/** What became of a filter whose column is read another way. */
function filterChange({ table, column, was, now }: ChangedFilter, doc: GraphDoc | null): string {
  const { source, target } = doc?.mapping ?? {};
  const isEnd = table === "edges" && (column === source || column === target);
  const type = (doc && findColumn(doc[table], column)?.type) ?? "text";
  const read = isEnd ? "ids" : { text: "text", number: "numbers", bool: "true or false" }[type];
  const kept =
    was === now
      ? "other rows than before"
      : `${counted(now, "row")} where it kept ${was.toLocaleString()}`;
  return `The filter on "${column}" now keeps ${kept}, because the column is read as ${read}.`;
}

/** Said once the edges have other ends, of each column that is one now and drew something. */
const drawnOff = (style: GraphStyle, was: Mapping, now: Mapping): Map<string, string> => {
  const said = new Map<string, string>();
  for (const [column, what] of styleOffEnds(style, was, now).dropped) {
    said.set(column, `"${column}" is an end of the edges now, and no longer sets ${listed(what)}.`);
  }
  return said;
};

/** The host that an image on the web comes from, as the question about it names it. */
function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}

/** A notice without one of the things it says, or null once that was all. */
const unsaid = (notice: string | null, said: string): string | null =>
  notice?.replace(said, "").trim() || null;

const namesOf = (kinds: CentralityKind[]) => listed(kinds.map((kind) => CENTRALITY_NAMES[kind]));

/** The renderer to suggest over the one in force, or null when that one will do. */
function lighterRenderer(marks: number, renderer: RendererId, webgl: boolean): RendererId | null {
  if (marks > WEBGL_SUGGESTION && renderer !== "webgl" && webgl) return "webgl";
  if (marks > CANVAS_SUGGESTION && renderer === "svg") return "canvas";
  return null;
}

/** Those that take width off the graph. */
const SIDE_PANELS: readonly Panel[] = ["sidebar", "stats"];
const KIOSK_PANELS: ReadonlySet<Panel> = new Set(PANELS);
/** The panels a kiosk at the "panels" step keeps shut: the ones that edit. */
const KIOSK_EDIT_PANELS: readonly Panel[] = ["sidebar", "table"];
const KIOSK_READ_PANELS = PANELS.filter((panel) => !KIOSK_EDIT_PANELS.includes(panel));
const KIOSK_OVERLAYS: ReadonlySet<Overlay> = new Set(OVERLAYS);

/**
 * What is put away before anything has been asked for. Wide, the panels sit
 * around the graph and cover nothing, so all three are out. Narrow each one is
 * the whole window, and a window opening under one of them shows the reader a
 * panel instead of the thing the panel is about: the graph, or, with nothing
 * loaded yet, the onboarding. They are asked for at that width.
 */
function defaultCollapsed(root: Document | ShadowRoot): Set<Panel> {
  return isNarrow(root) ? new Set(PANELS) : new Set<Panel>();
}

/** What a file or a paste turned out to hold: tables, or a graph. */
type ReadGraph = Awaited<ReturnType<typeof parseText>> | { dataset: Dataset };

/** One part of the setup as a state of its own, to set the way React's are. */
/** Whether an element takes typed text, and has the browser's undo for it. */
const isTyping = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  target.closest(
    "textarea, [contenteditable], input:not([type=range], [type=checkbox], [type=radio], [type=color], [type=file])",
  ) !== null;

function useSetupPart<K extends keyof Setup>(
  change: (update: (setup: Setup) => Setup) => void,
  key: K,
): Dispatch<SetStateAction<Setup[K]>> {
  return useCallback(
    (action) =>
      change((setup) => {
        const value = typeof action === "function" ? action(setup[key]) : action;
        return Object.is(value, setup[key]) ? setup : { ...setup, [key]: value };
      }),
    [change, key],
  );
}

/**
 * What a host hands the app when it is mounted inside something else rather
 * than served as a page. Its presence is also what keeps the app off the
 * address bar: an embedded graph has nothing to do with the URL of the page
 * around it, so links are neither read from it nor written back to it.
 */
export interface EmbedProps {
  /** The workspace to open with, in place of the empty state. */
  initial?: Workspace;
  /** Why there is no `initial`, when the host sent one that would not read. */
  initialError?: string;
  /**
   * Where this app is served from. Share links are built against it, so a
   * link copied out of a notebook points at the app rather than at the
   * notebook it happened to be running in.
   */
  appUrl?: string;
  /**
   * Which panels start open. Embedded the default is none of them: a notebook
   * cell is not a window, and the graph is what the cell is for. The stage's
   * own edge tabs put any of them back.
   */
  panels?: Panel[];
  /** Whether nothing else has the graph, so that leaving the page would lose what was done in it. */
  alone?: boolean;
  /** "auto" follows the host's own colour scheme and keeps following it. */
  theme?: ThemePreference;
  /**
   * Which painter draws the marks, chosen by the host. A notebook knows how
   * big the graph it is handing over is; the reader can still change it in
   * the View menu afterwards.
   */
  renderer?: RendererId;
  /** The node of `initial` that is selected to begin with. */
  selected?: string;
  /** Called when the selected node changes, including when it clears. */
  onSelect?: (node: string | null) => void;
  /**
   * Called once the changes to a graph pause, so a host can read them back.
   * Without the half of the workspace that is still as it was last time, since
   * one of them holds every row. Both are there if one step changed both, as
   * renaming a column that the style goes by does. With the layout still at
   * work, also the places as far as they are certain: the last ones, unless it is
   * another layout, and those of the pins.
   */
  onChange?: (changed: {
    tables?: WorkspaceTables;
    view?: WorkspaceView;
    positions?: Record<string, Position>;
  }) => void;
  /**
   * Called with where every node is, once the layout has come to rest or the
   * tables were edited, and not while it moves: a host pays for a message each
   * time.
   */
  onPositions?: (positions: Record<string, Position>) => void;
}

export default function App({
  embed,
  kiosk: given,
}: {
  embed?: EmbedProps;
  /** The page's own reading of its address, which outlives the app (see `Page.tsx`). */
  kiosk?: KioskOptions | null;
} = {}) {
  // A kiosk is read from the address once and stays what it was: nothing in
  // the page can turn it off, so the panels it keeps shut never come back.
  const [kiosk] = useState(() => (embed ? null : (given ?? readKiosk())));
  /**
   * Every source engine's lifetime, owned in one place. `pending` is a file
   * too large to open whole, waiting for the reader's selection; `live` is
   * the engine behind the working set on stage; `detached` is a reopened
   * workspace's saved recipe with no engine yet. Only ever populated on the
   * page: the widget and the standalone export are handed their data rather
   * than opening files, and neither carries the engine this needs.
   */
  const src = useSource();
  const {
    release: releaseSource,
    stop: stopSource,
    stopOpening,
    stopOvertaken,
    cancel: cancelSource,
    liveRef: liveSourceRef,
    open: openSourceFile,
    openUrl: openSourceUrl,
    load: loadSource,
    reload: reloadSource,
    restore: restoreSource,
    reattach: reattachSource,
    reattachUrl: reattachSourceUrl,
    setPendingSelection,
    setLiveSelection,
  } = src;
  // The gist the graph on screen came from, so a save offers to update it.
  const [gistId, setGistId] = useState<string | null>(null);
  // Every change to the document goes through the history, so an undo can
  // never quietly discard one that was recorded nowhere. The edits overlay
  // rides with it: the user's table work, kept apart from the tables, for
  // saving and for laying back over updated data. So does the setup, which is
  // whatever an edit to the tables can change around them.
  const {
    doc,
    overlay,
    setup,
    changeSetup,
    choose,
    tables,
    renames,
    imagesAllowed: allowRemoteImages,
    allowImages,
    changedFilters,
    canUndoProjection,
    edit: editDoc,
    reset: resetDoc,
    reopen: reopenDoc,
    forgetClosed,
    undo,
    redo,
    undoLabel,
    redoLabel,
  } = useDocHistory();
  // The latest document, for async flows that must notice the tables moving
  // under them between their awaits and their commit.
  const docRef = useRef(doc);
  const tablesRef = useRef(tables);
  useEffect(() => {
    docRef.current = doc;
    tablesRef.current = tables;
  });
  const {
    style,
    chain,
    computedRuns,
    paramsByLayout,
    showIsolated,
    pinned: pinnedIds,
    dataset,
    edgeTableIndex,
    nodeTableIndex,
    source,
  } = setup;
  const setStyle = useSetupPart(choose, "style");
  const setChain = useSetupPart(choose, "chain");
  const setParamsByLayout = useSetupPart(changeSetup, "paramsByLayout");
  const setShowIsolated = useSetupPart(choose, "showIsolated");
  const setPinned = useSetupPart(changeSetup, "pinned");
  const pinned = useMemo<ReadonlySet<string>>(() => new Set(pinnedIds), [pinnedIds]);
  const [layout, setLayout] = useState<LayoutId>(kiosk?.layout ?? "force");
  const [preventOverlap, setPreventOverlap] = useState(false);
  // Positions from a layout script, used as targets by the "script" layout.
  const [scriptedTargets, setScriptedTargets] = useState<Map<string, Position> | null>(null);
  const [labelMode, setLabelMode] = useState<LabelMode>("auto");
  // One selection covers both marks: a node, or an edge between two of them.
  const [selection, setSelection] = useState<GraphSelection | null>(null);
  const selectedId = selectedNode(selection);
  // Several nodes at once, which are no selection of the other kind: what is
  // asked about one node or edge has no answer for these.
  const [group, setGroup] = useState<readonly string[]>([]);
  // A finger has no Shift to hold, so there a button does what it does. Kept as
  // the graph it was pressed for, so that the next one opens without it.
  const isTouch = useCoarsePointer();
  const [severalIn, setSeveralIn] = useState<number | null>(null);
  // Path tracing: armed with an origin, resolved by the next node picked.
  // The result is kept as a fact beside the paint, so the info panel can say
  // what the route is and the reader can walk it.
  const [pathFrom, setPathFrom] = useState<string | null>(null);
  const [followArrows, setFollowArrows] = useState(false);
  const [pathResult, setPathResult] = useState<{
    from: string;
    to: string;
    /** The equally short routes, capped; empty when there is no path. */
    routes: string[][];
    /** How many exist in all, which can exceed what was enumerated. */
    count: number;
    /** Which route is lit. */
    routeIndex: number;
    /** Hops of the lit route that run along the arrows. */
  } | null>(null);
  // A step can give nodes other names, and whatever goes by a node's id goes
  // along. Done while rendering, so that nothing is drawn under an old one.
  const [followed, setFollowed] = useState({ renames, doc });
  // What was selected in a document before a step out of it moved that. The way
  // back from a merge can't say which of its nodes it was.
  const [selectedIn] = useState(
    () => new WeakMap<GraphDoc, { was: GraphSelection; became: GraphSelection }>(),
  );
  if (followed.doc !== doc || followed.renames !== renames) {
    setFollowed({ renames, doc });
    const now = (id: string) => renames.get(id) ?? id;
    const left = doc === null ? undefined : selectedIn.get(doc);
    const next = left?.became === selection ? left.was : renamedSelection(selection, now);
    if (selection !== null && next !== null && next !== selection) {
      if (followed.doc !== null) selectedIn.set(followed.doc, { was: selection, became: next });
      setSelection(next);
    }
    setPathFrom((held) => held && now(held));
    if (renames.size > 0) setGroup((held) => [...new Set(held.map(now))]);
    setPathResult(
      (held) =>
        held && {
          ...held,
          from: now(held.from),
          to: now(held.to),
          routes: held.routes.map((route) => route.map(now)),
        },
    );
    setScriptedTargets((held) => {
      if (held === null || renames.size === 0) return held;
      // The old names stay, for when the step is undone.
      const next = new Map(held);
      for (const [from, to] of renames) {
        const at = held.get(from);
        if (at && (!held.has(to) || renames.has(to))) next.set(to, at);
      }
      return next;
    });
  }
  // Spoken updates for the tools that answer without moving focus.
  const [liveMessage, setLiveMessage] = useState("");
  // The Style step's "apply to" scopes. Held here rather than in the section
  // so the schema view's pencil can point the editor at a kind from outside.
  const [nodeStyleScope, setNodeStyleScope] = useState<string | null>(null);
  const [edgeStyleScope, setEdgeStyleScope] = useState<string | null>(null);
  const [tableTab, setTableTab] = useState<EditTarget>("edges");
  // Seeded, not set in an effect: a host whose workspace would not read has
  // nothing to draw, so the reason is the first thing the cell should say.
  const [error, setError] = useState<string | null>(embed?.initialError ?? null);
  // Something worth saying that is not a failure: so far, that a file held
  // more rows than were read.
  const [notice, setNotice] = useState<string | null>(null);
  /** What the notice last said of columns that became ends, for as long as it is so. */
  const drawnOffRef = useRef<ReadonlyMap<string, string>>(new Map());
  const sayDrawnOff = useCallback((...ends: Parameters<typeof drawnOff>): string[] => {
    const said = drawnOff(...ends);
    if (said.size > 0) drawnOffRef.current = said;
    return [...said.values()];
  }, []);
  useEffect(() => {
    if (doc === null || drawnOffRef.current.size === 0) return;
    const { source, target } = doc.mapping;
    const again = styleOffEnds(style, null, doc.mapping).dropped;
    const so = new Map<string, string>();
    for (const [column, said] of drawnOffRef.current) {
      const isSo = (column === source || column === target) && !again.has(column);
      if (isSo) so.set(column, said);
      else setNotice((current) => unsaid(current, said));
    }
    drawnOffRef.current = so;
  }, [doc, style]);
  /** The changes to the filters that were dismissed, once they had been read. */
  const [readChanges, setReadChanges] = useState(NONE_CHANGED);
  const newChanges = changedFilters === readChanges ? NONE_CHANGED : changedFilters;
  const [dragOver, setDragOver] = useState(false);
  // Overlays the user has dismissed, so the graph can be presented or
  // screenshotted clean. Nothing underneath changes: showing them again brings
  // each one back as it was.
  const [hiddenOverlaysState, setHiddenOverlays] = useState<ReadonlySet<Overlay>>(() => new Set());
  const hiddenOverlays: ReadonlySet<Overlay> = !kioskAllows(kiosk, "panels")
    ? KIOSK_OVERLAYS
    : hiddenOverlaysState;
  // Both stage overlays can be dragged between corners, so either can be moved
  // off whatever part of the graph it happens to be sitting on.
  const [toolbarCorner, setToolbarCorner] = useState<Corner>("top-left");
  const [legendCorner, setLegendCorner] = useState<Corner>("bottom-left");
  const [timelineCorner, setTimelineCorner] = useState<Corner>("bottom-right");
  // With no column to run along, the timeline takes room and says nothing, so it
  // waits to be asked for. A kiosk shows what there is to use.
  const [timelineWanted, setTimelineWanted] = useState(kiosk !== null);
  // Panels are only ever hidden with CSS, never unmounted, so a collapse does
  // not throw away a half-written script, an unsaved gist token, or the search
  // and grouping set up over the table.
  const root = useRootNode();
  const [collapsedState, setCollapsed] = useState<ReadonlySet<Panel>>(() => {
    if (!embed) return defaultCollapsed(root);
    const open = new Set(embed.panels ?? []);
    return new Set(PANELS.filter((p) => !open.has(p)));
  });
  const collapsed = useMemo<ReadonlySet<Panel>>(() => {
    if (kioskAllows(kiosk, "app")) return collapsedState;
    if (!kioskAllows(kiosk, "panels")) return KIOSK_PANELS;
    return new Set([...collapsedState, ...KIOSK_EDIT_PANELS]);
  }, [kiosk, collapsedState]);
  // A kiosk keeps nothing a visitor did, for the next one or for the page.
  const remember = kiosk === null;
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>("data");
  const [tabSize, setTabSize] = usePreference({
    key: "ngv:sidebar-tabs",
    fallback: "full",
    isValid: (value): value is keyof typeof TABS_WIDTH =>
      (TAB_SIZES as readonly unknown[]).includes(value),
    remember: !embed && remember,
  });
  const sidebar = usePanelSize({ ...SIDEBAR_SIZE, remember, beside: TABS_WIDTH[tabSize] });
  const drawer = usePanelSize({ ...DRAWER_SIZE, remember });
  const stats = usePanelSize({ ...STATS_SIZE, remember });
  const resizing = sidebar.resizing || drawer.resizing || stats.resizing;
  const toolbarDrag = useCornerDrag(toolbarCorner, setToolbarCorner);
  // Without the width for it, it takes more than one row, and what goes under it has to know.
  const { ref: toolbarRef } = toolbarDrag;
  const placeToolbar = useCallback(
    (toolbar: HTMLDivElement) => {
      toolbarRef.current = toolbar;
      const stage = toolbar.parentElement!;
      const observer = new ResizeObserver(() => {
        stage.style.setProperty("--toolbar-height", `${toolbar.offsetHeight}px`);
      });
      observer.observe(toolbar);
      return () => {
        observer.disconnect();
        stage.style.removeProperty("--toolbar-height");
        toolbarRef.current = null;
      };
    },
    [toolbarRef],
  );

  const isEmbedded = embed !== undefined;
  const appRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<GraphCanvasHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Positions handed to the canvas on its next rebuild: the layout an imported
  // file arrived with.
  const seedPositionsRef = useRef<Map<string, Position> | null>(null);
  /**
   * The work in the graph, as it is and as it was last opened or saved. Trying a
   * layout is not work: it is one click to have again.
   */
  const workRef = useRef<{ now: unknown[]; saved: unknown[] | null; arrival: number }>({
    now: [],
    saved: [],
    arrival: -1,
  });
  const hasWork = useCallback(() => {
    const { now, saved } = workRef.current;
    return docRef.current !== null && (saved === null || now.some((part, i) => part !== saved[i]));
  }, []);
  // A host that opens another graph in a kiosk or a notebook means to. What is
  // pasted or dropped in a notebook is asked about first (`putOnOrAsk`).
  const canReopen = kiosk === null && embed === undefined;
  /** The graph that made way for this one with work in it, which can be had back. */
  const [closed, setClosed] = useState<{
    name: string;
    layout: LayoutId;
    preventOverlap: boolean;
    positions?: Map<string, Position>;
  } | null>(null);
  const reopenedRef = useRef(false);
  const arrangedRef = useRef({ layout, preventOverlap });
  /** Goes up whenever a document arrives or is cleared, and not for an edit. */
  const [arrivals, setArrivals] = useState(0);
  /** The same, for work that began under one document and ends under another. */
  const arrivalsRef = useRef(0);
  // Off while the toolbar is put away, as the button that says it is on is in there.
  const offersSeveral = isTouch && kioskAllows(kiosk, "panels") && !hiddenOverlays.has("toolbar");
  const selectSeveral = offersSeveral && severalIn === arrivals;
  /** And whether the next node joins the others, rather than being where a path goes to. */
  const joinsSelection = selectSeveral && pathFrom === null;
  /** Whether the shortcuts are worth naming: the step has them, and there are keys to press. */
  const hasKeys = kioskAllows(kiosk, "app") && !isTouch;

  // The timeline's window state lives up here because the chain the canvas
  // sees depends on it. A dim can only veil marks that exist, so while a
  // brush or playback is in flight the bound step's committed bounds are
  // lifted: the whole axis is on stage, and the in-flight window reaches the
  // canvas as dimming only. Committing writes the step and puts the bounds
  // back, which is when the structure actually changes.
  const lastTimewindow = useMemo(() => {
    for (let i = chain.length - 1; i >= 0; i--) {
      const step = chain[i];
      if (step.kind === "timewindow" && step.enabled) return step;
    }
    return null;
  }, [chain]);
  const [timeDraft, setTimeDraftState] = useState<TimeWindow | null>(null);
  const timeDraftRef = useRef<TimeWindow | null>(null);
  // Only whether a preview is in flight, not the window itself: each tick of
  // one moves the window, and the lifted chain must not rebuild per tick.
  const previewingTime = timeDraft !== null;
  const effectiveChain = useMemo(() => {
    if (!previewingTime || lastTimewindow === null) return chain;
    // No committed bounds means nothing to lift, and the chain must pass
    // through untouched: a cloned step is a new identity, and identity is
    // what rebuilds the scene.
    if (lastTimewindow.min === null && lastTimewindow.max === null) return chain;
    return chain.map((s) => (s.id === lastTimewindow.id ? { ...s, min: null, max: null } : s));
  }, [chain, previewingTime, lastTimewindow]);

  const chained = useMemo(
    () => (doc ? applyChain(doc, effectiveChain, { showIsolated }) : null),
    [doc, effectiveChain, showIsolated],
  );
  const base = chained?.graph ?? null;
  const filteredRows = base?.rows ?? [];
  // Rankings and figures come from the nodes and links, so an edit that left
  // those alone leaves what was worked out from them standing.
  const lastBaseRef = useRef<BaseGraph | null>(null);
  useMemo(() => {
    if (lastBaseRef.current && base) carryAnswers(lastBaseRef.current, base);
    lastBaseRef.current = base;
  }, [base]);
  // `style` is what was asked for and `shown.style` what is on stage, which
  // stays as it was while a centrality is being worked out.
  const shown = useShownStyle(base, arrivals, style);
  const graph = useMemo(
    () => (base && doc ? applyStyle(base, doc, shown.style, shown.scores) : null),
    [base, doc, shown.style, shown.scores],
  );
  // Everything that draws in colour reads these two: the palette in force, and
  // the group-to-slot map it produced for the graph on screen. Type overrides
  // land on the map here, once, so the legend, the bars and the details panel
  // all answer with the same swatch the marks are wearing.
  const palette = useMemo(() => resolvePalette(style), [style]);
  // Which color is whose is settled by the graph before its filters, or a group
  // would change color whenever a filter changed the order of their sizes.
  const isFiltered = effectiveChain.some((step) => step.enabled);
  const { nodeColor: shownNodeColor, edgeColor: shownEdgeColor } = shown.style;
  const wholeGroups = useMemo(
    () =>
      doc && isFiltered
        ? styleGroups(buildBaseGraph(doc, { showIsolated }), doc, {
            nodeColor: shownNodeColor,
            edgeColor: shownEdgeColor,
          })
        : null,
    [doc, isFiltered, showIsolated, shownNodeColor, shownEdgeColor],
  );
  const colors = useMemo(() => {
    if (!graph) return new Map<string, string>();
    const map = groupColorMap(graph.groups, palette.categorical, wholeGroups?.groups);
    const typeStyles = shown.style.typeStyles;
    if (typeStyles && styleColumn(shown.style.nodeColor) === typeStyles.column) {
      for (const [value, override] of Object.entries(typeStyles.styles)) {
        if (override.color !== undefined && map.has(value)) map.set(value, override.color);
      }
    }
    return map;
  }, [graph, palette, wholeGroups, shown.style.typeStyles, shown.style.nodeColor]);
  const edgeColors = useMemo(() => {
    if (!graph) return new Map<string, string>();
    const map = groupColorMap(graph.edgeGroups, palette.categorical, wholeGroups?.edgeGroups);
    const types = style.edgeTypeStyles;
    if (types && styleColumn(style.edgeColor) === types.column) {
      for (const [value, override] of Object.entries(types.styles)) {
        if (override.color !== undefined && map.has(value)) map.set(value, override.color);
      }
    }
    return map;
  }, [graph, palette, wholeGroups, style.edgeTypeStyles, style.edgeColor]);

  // What the address bar last pointed at, so a link this app wrote is not
  // mistaken for one the user just pasted in.
  const urlSourceRef = useRef<string | null>(null);

  /** Point the address bar somewhere without reloading, and remember where. */
  // Served as a page this is the document; embedded it is the shadow root the
  // host handed over, so keys pressed in a notebook cell are not ours.
  const embedded = embed !== undefined;

  /**
   * Colour scheme. A page defaults to the dark it has always been and then
   * remembers whatever was chosen instead; embedded it defaults to following
   * whatever the notebook is doing, since a dark widget sitting in a light
   * notebook looks like a bug rather than a choice, and a host that named a
   * theme has said what it wants.
   */
  const [themePref, setThemePref] = usePreference<ThemePreference>({
    key: "ngv:theme",
    fallback: embed?.theme ?? kiosk?.theme ?? (embed ? "auto" : "dark"),
    isValid: isThemePreference,
    remember: !embedded && !kiosk,
  });
  const [hostTheme, setHostTheme] = useState<ThemeMode>(() => detectHostTheme());
  const themeRoot = root instanceof Document ? root.documentElement : (root.host as HTMLElement);

  // Only worth watching while we are actually following it.
  useEffect(() => {
    if (themePref !== "auto") return;
    const reread = () => setHostTheme(detectHostTheme(themeRoot));
    reread();
    return watchHostTheme(reread);
  }, [themePref, themeRoot]);

  const themeMode: ThemeMode = themePref === "auto" ? hostTheme : themePref;
  const graphTheme = GRAPH_THEMES[themeMode];

  // The tokens hang off the root rather than off the app's own div, because
  // they have to reach the popovers portalled out of it.
  useEffect(() => {
    themeRoot.setAttribute("data-theme", themeMode);
    return () => themeRoot.removeAttribute("data-theme");
  }, [themeRoot, themeMode]);

  /**
   * Motion, resolved the way the colour scheme is: the system preference is
   * the default and the View menu can override it either way. The one answer
   * goes to the canvas as a prop and onto the root as `data-motion`, where the
   * stylesheet's transitions read it, so the two halves cannot disagree. An
   * override is remembered alongside the colours: someone who asked for
   * stillness once should not have to ask again on the next visit.
   */
  const [motionPref, setMotionPref] = usePreference<MotionPreference>({
    key: "ngv:motion",
    fallback: "auto",
    isValid: isMotionPreference,
    remember: !embedded && !kiosk,
  });
  const systemReducedMotion = useReducedMotion();
  const reducedMotion = motionPref === "auto" ? systemReducedMotion : motionPref === "reduced";

  useEffect(() => {
    themeRoot.setAttribute("data-motion", reducedMotion ? "reduced" : "full");
    return () => themeRoot.removeAttribute("data-motion");
  }, [themeRoot, reducedMotion]);

  /**
   * The renderer, remembered the way the colours and the motion are: it is a
   * fact about this machine and this reader, not about the graph, so it does
   * not travel in the workspace. SVG is the default because it is the sharpest
   * and the only one that can export itself; the prompt below suggests moving
   * off it when a graph arrives that is too big for one element per mark. A
   * host that named a renderer seeds the choice.
   */
  const [rendererPref, setRendererPref] = usePreference<RendererId>({
    key: "ngv:renderer",
    fallback: embed?.renderer ?? kiosk?.renderer ?? "svg",
    isValid: isRendererId,
    remember: !embedded && !kiosk,
  });
  const webglAvailable = useMemo(() => webglSupported(), []);
  // A remembered choice can outlive the machine that could honour it.
  const renderer: RendererId =
    rendererPref === "webgl" && !webglAvailable ? "canvas" : rendererPref;

  /**
   * Choosing a renderer also settles who runs the physics. The GPU layout is
   * the WebGL renderer's own simulation, so arriving there puts it in charge
   * of the force layouts, and leaving hands the physics back to ours; the
   * computed layouts mean the same thing under every renderer and stay put.
   */
  const switchRenderer = useCallback(
    (next: RendererId) => {
      setRendererPref(next);
      setLayout((current) => {
        if (next === "webgl" && (current === "force" || current === "forceatlas2")) return "gpu";
        if (next !== "webgl" && current === "gpu") return "force";
        return current;
      });
    },
    [setRendererPref],
  );

  /**
   * Whether each graph is given the renderer that suits its size, which is how
   * a kiosk works until its address, its reader or a WebGL that will not start
   * settles on one.
   */
  const [picksRenderer, setPicksRenderer] = useState(kiosk !== null && !kiosk.renderer);
  const handleRendererChange = useCallback(
    (next: RendererId) => {
      setPicksRenderer(false);
      switchRenderer(next);
    },
    [switchRenderer],
  );

  /** The cheap probe passed but the device did not; land somewhere that works. */
  const handleRendererFailed = useCallback(() => {
    handleRendererChange("canvas");
    setNotice("WebGL could not start in this browser, so the Canvas renderer is in use instead.");
  }, [handleRendererChange]);

  /**
   * Whether the layout simulation is moving, held or done, whichever engine
   * runs it. "Paused" is the reader's own act and outlives the stop
   * notification that carrying it out produces, which is why the notification
   * cannot simply overwrite it.
   */
  const [layoutActivity, setLayoutActivity] = useState<"idle" | "running" | "paused">("idle");
  const onPositions = embed?.onPositions;
  const restTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const layoutMovingRef = useRef(false);
  /** The places that the host was told last, or that it opened the graph with. */
  const toldPlacesRef = useRef(embed?.initial?.positions ?? {});
  /** Tell the host where the nodes are, unless they turn out to be on the move. */
  const reportPositions = useCallback(() => {
    clearTimeout(restTimerRef.current);
    if (!onPositions) return;
    restTimerRef.current = setTimeout(() => {
      const positions = canvasRef.current?.positions();
      if (layoutMovingRef.current || !docRef.current || !positions) return;
      toldPlacesRef.current = writtenPositions(docRef.current, positions);
      onPositions(toldPlacesRef.current);
    }, 250);
  }, [onPositions]);
  // An edit made at rest can rename, add or remove a node with no layout run.
  useEffect(() => reportPositions(), [doc, reportPositions]);
  const handleSimulationRunning = useCallback(
    (running: boolean) => {
      setLayoutActivity((current) =>
        running ? "running" : current === "paused" ? "paused" : "idle",
      );
      layoutMovingRef.current = running;
      if (!running) reportPositions();
    },
    [reportPositions],
  );
  const handleLayoutPause = useCallback(() => {
    if (layoutActivity === "paused") {
      canvasRef.current?.resumeLayout();
      setLayoutActivity("running");
    } else {
      canvasRef.current?.pauseLayout();
      setLayoutActivity("paused");
    }
  }, [layoutActivity]);
  const rewriteUrl = useCallback(
    (href: string) => {
      const source = readUrlSource(href);
      urlSourceRef.current = source === null ? null : sourceKey(source);
      // Embedded, the address bar belongs to the page around us.
      if (!embedded) window.history.replaceState(null, "", href);
    },
    [embedded],
  );

  /**
   * Data has arrived from somewhere other than the link in the address bar, so
   * take the link out rather than leave one that would reload into something
   * else entirely.
   */
  const forgetUrlSource = useCallback(() => {
    setGistId(null);
    if (urlSourceRef.current !== null) rewriteUrl(withoutUrlSource());
  }, [rewriteUrl]);

  /**
   * Narrow, a graph that has just arrived is standing behind whichever sheet
   * was used to fetch it, so all three step aside and let it through. Wide they
   * are around the graph rather than over it, cover nothing, and stay as the
   * reader left them. Only a new graph does this, never a rebuild of the one
   * already open: that is the reader working in the sidebar, and the sidebar
   * closing under them is not an answer to anything they asked.
   */
  const revealGraph = useCallback(() => {
    if (isNarrow(root)) setCollapsed(new Set(PANELS));
  }, [root]);

  /** Exports waiting for a ranking, each with the way to tell it to go or not. */
  const heldExportsRef = useRef<((go: boolean) => void)[]>([]);
  const [exportHeld, setExportHeld] = useState(false);
  const releaseExports = useCallback((go: boolean) => {
    for (const release of heldExportsRef.current.splice(0)) release(go);
    setExportHeld(false);
  }, []);

  /**
   * Other rows for the open graph take a while too: the file is read, and then
   * every measure is worked out again. The window says what it is on, and can be
   * told to stop, which ends the measure that is being worked out. Nothing of the
   * graph changes before the end. Asking for others stops the ones that are on
   * their way.
   */
  const [rowsComing, setRowsComing] = useState<{ what: string; howFar?: string } | null>(null);
  const rowsComingRef = useRef<AbortController | null>(null);
  const stopRows = useCallback(() => {
    rowsComingRef.current?.abort();
    rowsComingRef.current = null;
    setRowsComing(null);
  }, []);
  const bringRows = useCallback(
    (what: string) => {
      stopRows();
      const controller = new AbortController();
      rowsComingRef.current = controller;
      setRowsComing({ what });
      const { signal } = controller;
      return {
        signal,
        say: (doing: string, howFar?: string) => {
          if (!signal.aborted) setRowsComing({ what: `${what} ${doing}`, howFar });
        },
        done: () => {
          if (rowsComingRef.current !== controller) return;
          rowsComingRef.current = null;
          setRowsComing(null);
        },
      };
    },
    [stopRows],
  );

  /**
   * Scripts that the reader of this graph has run here, or said yes to. Any
   * other came with the file, from whoever wrote it, and is asked about before
   * new rows are given to it.
   */
  const scriptsAgreedRef = useRef(new Set<string>());
  /** The scripts that came with this graph, and what was said of them then. */
  const scriptsCameRef = useRef<{ codes: ReadonlySet<string>; said: string | null }>(NO_SCRIPTS);
  const agreeToScripts = useCallback((scripts: string[]) => {
    for (const script of scripts) scriptsAgreedRef.current.add(script);
    const { codes, said } = scriptsCameRef.current;
    // From here on it isn't so that they haven't been run.
    if (said === null || !scripts.some((script) => codes.has(script))) return;
    setNotice((current) => unsaid(current, said));
  }, []);
  const [scriptsAsked, setScriptsAsked] = useState<{
    runs: ScriptRecipe[];
    /** The tables that the new rows are for. */
    over: GraphDoc | null;
    answer: (run: boolean) => void;
  } | null>(null);
  /**
   * The runs that are not to be made, once the reader has said. An edit to the
   * tables leaves nothing to say it about: `changed` is thrown in its place.
   */
  const askAboutScripts = useCallback(
    async (
      runs: SavedRun[],
      signal: AbortSignal,
      changed: string,
    ): Promise<ReadonlySet<SavedRun>> => {
      const agreed = scriptsAgreedRef.current;
      const asked = scriptsAmong(runs).filter(({ script }) => !agreed.has(script));
      if (asked.length === 0 || signal.aborted) return new Set();
      const yes = await new Promise<boolean>((answer) => {
        signal.addEventListener("abort", () => answer(false));
        setScriptsAsked({ runs: asked, over: doc, answer });
      });
      setScriptsAsked(null);
      if (docRef.current !== doc && !signal.aborted) throw new Error(changed);
      if (!yes) return new Set(asked);
      agreeToScripts(asked.map(({ script }) => script));
      return new Set();
    },
    [doc, agreeToScripts],
  );
  useEffect(() => {
    if (scriptsAsked !== null && scriptsAsked.over !== doc) scriptsAsked.answer(false);
  }, [scriptsAsked, doc]);

  /**
   * One document is making way for another, or for nothing. Only the positions
   * that came with the new one go to the canvas, and a script placed the nodes
   * of the old one. The answer says whether the old one has work in it that was
   * saved nowhere, and so is to be kept for `handleReopen`.
   */
  const beginLoad = useCallback(
    (positions?: Map<string, Position>) => {
      const keep = canReopen && hasWork();
      setClosed(
        keep
          ? {
              ...arrangedRef.current,
              name: docRef.current?.name ?? "",
              positions: canvasRef.current?.positions(),
            }
          : null,
      );
      seedPositionsRef.current = positions ?? null;
      setScriptedTargets(null);
      setLayout((current) => (current === "script" ? "force" : current));
      setArrivals(++arrivalsRef.current);
      releaseExports(false);
      stopRows();
      scriptsAgreedRef.current = new Set();
      scriptsCameRef.current = NO_SCRIPTS;
      return { keep };
    },
    [canReopen, hasWork, releaseExports, stopRows],
  );

  /**
   * What takes a while to open can be overtaken by something asked for later,
   * or by the stage being cleared. So requests are numbered as they are made,
   * and one that comes through after a later one has is dropped.
   */
  const requestsRef = useRef({ made: 0, through: 0 });
  const makeRequest = useCallback(() => {
    const requests = requestsRef.current;
    const mine = ++requests.made;
    const overtaken = () => requests.through > mine;
    return {
      /** Its place in the order they were made. */
      turn: mine,
      overtaken,
      /** Asked once there is something to show; false when it is not wanted now. */
      comesThrough: () => {
        if (overtaken()) return false;
        requests.through = mine;
        return true;
      },
    };
  }, []);

  /** Whether the rows that work was started on have made way for others since. */
  const rowsReplaced = useCallback(
    () => arrivalsRef.current !== arrivals || tablesRef.current !== tables,
    [arrivals, tables],
  );

  const adoptDoc = useCallback(
    (
      next: GraphDoc,
      nextStyle: GraphStyle,
      from: Pick<Setup, "dataset" | "edgeTableIndex" | "nodeTableIndex">,
    ) => {
      // A document built from tables in hand is not the working set of any
      // source: whatever engine was open belonged to what it replaces.
      releaseSource();
      resetDoc(next, undefined, beginLoad());
      changeSetup((s) => ({
        ...s,
        ...from,
        style: nextStyle,
        chain: [],
        computedRuns: [],
        showIsolated: next.nodesDeclared,
        pinned: [],
        source: null,
      }));
      setSelection(null);
      setGroup([]);
      setError(null);
      setNotice(null);
    },
    [beginLoad, releaseSource, resetDoc, changeSetup],
  );

  const adoptImported = useCallback(
    (
      imported: ImportedGraph & { workspace?: import("./lib/io").Workspace },
      options: { keepSource?: boolean } = {},
    ) => {
      const { doc: next, positions, style: stated, workspace } = imported;
      // Whatever engine was open belonged to the document being replaced. The
      // one arrival that keeps its engine is the load that just promoted it,
      // which says so; re-materializing does not come through here at all.
      if (options.keepSource === true) stopOvertaken();
      else releaseSource();
      const live = liveSourceRef.current;
      // A workspace that names its source gets it back detached: the recipe
      // on the card, the engine reconnected only when the reader offers the
      // file (or URL) again. Not embedded, where no engine can exist.
      const saved = embedded ? null : (workspace?.source ?? null);
      if (live === null) restoreSource(saved);
      resetDoc(next, workspace && overlayOf(workspace), beginLoad(positions));
      changeSetup((s) => ({
        style: workspace?.style ?? {
          ...guessStyle(next.edges, next.mapping, next.nodes),
          ...stated,
        },
        chain: workspace?.chain ?? [],
        computedRuns: workspace?.computed ?? [],
        paramsByLayout: workspace
          ? { ...s.paramsByLayout, [workspace.layout]: workspace.layoutParams }
          : s.paramsByLayout,
        showIsolated: workspace?.showIsolated ?? next.nodesDeclared,
        pinned: workspace?.pinned ?? [],
        dataset: null,
        edgeTableIndex: 0,
        nodeTableIndex: null,
        source: live === null ? saved : { ref: live.ref, selection: live.selection },
      }));
      if (workspace) {
        setLayout(workspace.layout);
        setPreventOverlap(workspace.preventOverlap);
      }
      setSelection(null);
      setGroup([]);
      setError(null);
      // Where no other rows can be brought in, no script is run either.
      const scripts = scriptsAmong(workspace?.computed ?? []);
      const said = embedded || kiosk !== null ? null : scriptsNotice(scripts);
      scriptsCameRef.current = { codes: new Set(scripts.map(({ script }) => script)), said };
      setNotice(imported.notice ?? said);
      revealGraph();
    },
    [
      beginLoad,
      releaseSource,
      stopOvertaken,
      restoreSource,
      liveSourceRef,
      embedded,
      kiosk,
      resetDoc,
      changeSetup,
      revealGraph,
    ],
  );

  const adoptDataset = useCallback(
    (
      next: Dataset,
      options: Pick<SampleNetwork, "nodeTable" | "style" | "nodeAttrs" | "undirected"> = {},
    ) => {
      const edges = next.tables[0];
      const nodeIndex = options.nodeTable ?? null;
      const nodes = nodeIndex === null ? undefined : next.tables[nodeIndex];
      const nextDoc = withDirection(
        buildDoc(next.fileName, edges, { nodes, nodeAttrs: options.nodeAttrs }),
        options.undirected,
      );
      adoptDoc(
        nextDoc,
        { ...guessStyle(edges, nextDoc.mapping, nextDoc.nodes), ...options.style },
        { dataset: next, edgeTableIndex: 0, nodeTableIndex: nodeIndex },
      );
      setNotice(
        next.truncated
          ? `Read the first ${next.truncated.read.toLocaleString()} of ${next.truncated.total.toLocaleString()} rows.`
          : null,
      );
      revealGraph();
      return nextDoc;
    },
    [adoptDoc, revealGraph],
  );

  /** Put the graph that was last closed back on stage, in place of this one. */
  const handleReopen = useCallback(() => {
    if (closed === null) return;
    forgetUrlSource();
    releaseSource();
    makeRequest().comesThrough();
    reopenedRef.current = true;
    reopenDoc(beginLoad(closed.positions));
    setLayout(closed.layout === "script" ? "force" : closed.layout);
    setPreventOverlap(closed.preventOverlap);
    setSelection(null);
    setGroup([]);
    setError(null);
    setNotice(null);
    revealGraph();
  }, [closed, makeRequest, beginLoad, reopenDoc, forgetUrlSource, releaseSource, revealGraph]);

  /**
   * A source card that lives in the sidebar needs the sidebar on screen: with
   * a graph on stage a dropped file would otherwise start an engine and show
   * nothing at all.
   */
  const revealSidebar = useCallback(() => {
    setSidebarTab("data");
    setCollapsed((current) => {
      if (!current.has("sidebar")) return current;
      const next = new Set(current);
      next.delete("sidebar");
      return next;
    });
  }, []);

  /** Put on stage what a file or a paste was read as. */
  const putOn = useCallback(
    (read: ReadGraph, request: ReturnType<typeof makeRequest>) => {
      if (!request.comesThrough()) return;
      // Only once the file has actually read: a link is worth keeping
      // until something has arrived to replace what it points at.
      forgetUrlSource();
      if (read.dataset) adoptDataset(read.dataset);
      else if ("doc" in read) adoptImported(read);
    },
    [adoptDataset, adoptImported, forgetUrlSource],
  );

  /** What was pasted or dropped, until the user says whether it may replace the graph. */
  const [offer, setOffer] = useState<{
    /** The name of the file, or null for what was pasted. */
    file: string | null;
    read: ReadGraph;
    request: ReturnType<typeof makeRequest>;
  } | null>(null);
  /**
   * The same for a paste or a drop, which can be a slip. So where the graph that
   * is open can't be had back, the user is asked first. Nothing counts as having
   * come through until they say yes, or a no would call off what else is on its way.
   */
  const putOnOrAsk = useCallback(
    (read: ReadGraph, request: ReturnType<typeof makeRequest>, file: string | null) => {
      if (canReopen || docRef.current === null) return putOn(read, request);
      if (request.overtaken()) return;
      setOffer((held) =>
        held !== null && held.request.turn > request.turn ? held : { file, read, request },
      );
    },
    [canReopen, putOn],
  );
  const handleReplace = useCallback(() => {
    if (offer === null) return;
    setOffer(null);
    putOn(offer.read, offer.request);
  }, [offer, putOn]);
  /** Say why something couldn't be read. It came last, so a question about what came before it goes. */
  const reportUnread = useCallback(
    (e: unknown, request: ReturnType<typeof makeRequest>, otherwise: string) => {
      if (request.overtaken()) return;
      setOffer((held) => (held !== null && held.request.turn < request.turn ? null : held));
      setError(e instanceof Error ? e.message : otherwise);
    },
    [],
  );

  /** Read a file whole and put its graph on stage. */
  const openWhole = useCallback(
    async (file: File, request: ReturnType<typeof makeRequest>, dropped = false) => {
      const lowered = file.name.toLowerCase();
      const read: ReadGraph = TEXT_EXTENSIONS.some((ext) => lowered.endsWith(ext))
        ? await parseText(await readText(file), file.name)
        : { dataset: await parseFile(file) };
      if (dropped) putOnOrAsk(read, request, file.name);
      else putOn(read, request);
    },
    [putOn, putOnOrAsk],
  );

  /** Put on stage what a file or link turned out to be: a graph, or a card to pick one from. */
  const receive = useCallback(
    async (
      opened: Awaited<ReturnType<typeof openSourceUrl>>,
      request: ReturnType<typeof makeRequest>,
      dropped = false,
    ) => {
      if (opened instanceof File) return openWhole(opened, request, dropped);
      if (opened === null || !request.comesThrough()) return;
      forgetUrlSource();
      if (docRef.current !== null) revealSidebar();
    },
    [openWhole, forgetUrlSource, revealSidebar],
  );

  /** Open a file that was chosen or, if `dropped`, that was dropped or pasted. */
  const handleFile = useCallback(
    async (file: File, dropped = false) => {
      const request = makeRequest();
      try {
        const lowered = file.name.toLowerCase();
        // The probe comes first, and before the text reader in particular:
        // delimited files are read as text, so anything asked afterwards would
        // never be asked at all for the one format most likely to be huge.
        // The probe costs a footer read on parquet and one block on delimited
        // text; the engine is fetched only on the branch that needs it, so an
        // ordinary file never pays for any of it.
        const isTable = SOURCE_EXTENSIONS.some((ext) => lowered.endsWith(ext));
        const opened = isTable ? await openSourceFile(file, () => !request.overtaken()) : file;
        await receive(opened, request, dropped);
      } catch (e) {
        reportUnread(e, request, "Could not read that file.");
      }
    },
    [makeRequest, openSourceFile, receive, reportUnread],
  );

  /** Put the chosen slice of the source on stage, through the import door. */
  const handleLoadSource = useCallback(async () => {
    const request = makeRequest();
    const result = await loadSource();
    if (result === null || !request.comesThrough()) return;
    // The load just promoted its own engine to live; that is the one arrival
    // that must not release what it brought.
    adoptImported(result, { keepSource: true });
    if (result.truncated) setNotice(clippedNotice(result.truncated));
  }, [makeRequest, adoptImported, loadSource]);

  /**
   * Open a remote file the way a dropped one is: as a source where it is a large
   * table, and otherwise as a document of its own.
   */
  const handleOpenUrl = useCallback(
    async (url: string) => {
      const request = makeRequest();
      setError(null);
      try {
        await receive(await openSourceUrl(url, () => !request.overtaken()), request);
      } catch (e) {
        if (request.overtaken()) return;
        setError(e instanceof Error ? e.message : "Could not open that URL.");
      }
    },
    [makeRequest, openSourceUrl, receive],
  );

  /**
   * New rows can't go under a projection: the tables hold none of the old ones
   * to match them to. Says so, and answers whether there is one.
   */
  const refuseProjected = useCallback(
    (refusal: string) => {
      if (!overlay.projected) return false;
      setError(
        canUndoProjection
          ? `${refusal} while the graph is a projection. Undo the projection first.`
          : `${refusal} while the graph is a projection, and this one can no longer be undone. Open the file again instead.`,
      );
      return true;
    },
    [overlay, canUndoProjection],
  );

  /** Where the rows on stage came from, for what has waited for others. */
  const sourceRef = useRef(source);

  /**
   * Draw more (or less) out of the live source.
   *
   * The working set is replaced rather than added to, because a neighbourhood
   * is defined by its recipe and a bigger one is a different recipe, not a
   * pile of two. It lands through the same door "Update data" uses: one
   * history step, with the edits overlay laid back on top, the edges as
   * directed as they were and the compute recipe re-run, so widening the view
   * costs the reader nothing they had already done to it.
   */
  const rematerialize = useCallback(
    async (wanted: EdgeSelection) => {
      if (!doc || refuseProjected("More rows can't be loaded")) return;
      setError(null);
      const selection = walkFor(wanted, doc.undirected);
      const asked = liveSourceRef.current?.selection;
      // When the rows don't come, the recipe goes back to that of the ones
      // here, unless it was set in the card and can be loaded from there.
      const keepHeld = () => {
        const held = sourceRef.current?.selection;
        if (held && asked !== wanted && liveSourceRef.current?.selection === selection) {
          setLiveSelection(held);
        }
      };
      const { signal, say, done } = bringRows("Loading more rows.");
      signal.addEventListener("abort", () => {
        stopSource();
        keepHeld();
      });
      const result = await reloadSource(selection);
      if (signal.aborted) return keepHeld();
      if (result === null) return done();
      try {
        const merged = overlayIsEmpty(overlay)
          ? { doc: result.doc, overlay: EMPTY_OVERLAY }
          : mergeWithOverlay(doc, overlay, result.doc);
        const refused = await askAboutScripts(computedRuns, signal, CHANGED_UNDER_ROWS);
        const again = await makeRunsAgain(
          doc,
          withDirection(merged.doc, doc.undirected),
          computedRuns,
          {
            refused,
            signal,
            say,
          },
        );
        if (signal.aborted) return;
        done();
        // An edit made in the meantime is not in the merge, nor may it be lost.
        if (docRef.current !== doc) {
          setError(CHANGED_UNDER_ROWS);
          keepHeld();
          return;
        }
        const final = inOrderOf(doc, withHoverPicks(again.doc, doc.mapping));
        editDoc("expanding from the source", () => final, {
          overlay: merged.overlay,
          setup: (s) => ({
            ...s,
            style: styleOffEnds(s.style, doc.mapping, final.mapping).style,
            source: s.source && { ...s.source, selection },
          }),
        });
        const notices = [
          ...(result.truncated ? [clippedNotice(result.truncated)] : []),
          ...editsUnknown(overlay),
          ...typedOver(doc, final),
          ...ofWholeGraph(final, chain),
          ...sayDrawnOff(style, doc.mapping, final.mapping),
          ...columnsGone(doc, final, computedRuns, again.lost),
        ];
        // What was said of the rows before these no longer holds.
        setNotice(notices.length > 0 ? notices.join(" ") : null);
      } catch (e) {
        if (signal.aborted) return;
        done();
        setError(e instanceof Error ? e.message : "The metrics could not be re-run.");
        keepHeld();
      }
    },
    [
      askAboutScripts,
      bringRows,
      chain,
      computedRuns,
      doc,
      editDoc,
      liveSourceRef,
      overlay,
      refuseProjected,
      reloadSource,
      sayDrawnOff,
      setLiveSelection,
      stopSource,
      style,
    ],
  );

  // An undo can bring back rows read with another recipe, or from a source that
  // an update let go of. The card, which is also what "Expand from here" adds
  // to, goes back to what these rows came from.
  useEffect(() => {
    sourceRef.current = source;
    restoreSource(source);
  }, [source, restoreSource]);

  const heldSelection = src.live?.selection ?? null;
  const liveSelection = useMemo(
    () => heldSelection && walkFor(heldSelection, doc?.undirected),
    [heldSelection, doc?.undirected],
  );

  /** On its way in, with something on stage that it has yet to replace. */
  const isOpeningBehind = src.opening && (doc !== null || src.pending !== null);

  /**
   * The source behind the graph, as a card in the sidebar's Data step.
   *
   * Live, it is the recipe in force with "Reload": seeds, depth, direction
   * and the walk constraint, editable in place. Detached (a reopened
   * workspace), it is the recipe with the way to reconnect it. And while a
   * fresh over-limit file waits for a selection with a graph already on
   * stage, the open card lives here too, since the stage is occupied, and
   * comes first, or opening the file would seem to have done nothing.
   */
  const sourcePanel =
    src.pending !== null && doc !== null ? (
      <SourceCard
        key={src.pending.id}
        mode="open"
        name={src.pending.name}
        source={src.pending.source}
        schema={src.pending.schema}
        selection={src.pending.selection}
        onSelectionChange={setPendingSelection}
        onLoad={() => void handleLoadSource()}
        loading={src.pendingBusy}
        onStop={stopSource}
        onCancel={cancelSource}
        error={src.pendingError}
      />
    ) : src.live !== null && liveSelection !== null ? (
      <SourceCard
        key={src.live.id}
        mode="live"
        name={src.live.ref.kind === "file" ? src.live.ref.name : src.live.ref.url}
        source={src.live.source}
        schema={src.live.schema}
        selection={liveSelection}
        undirected={doc?.undirected}
        onSelectionChange={setLiveSelection}
        onLoad={() => {
          const live = liveSourceRef.current;
          if (live !== null) void rematerialize(live.selection);
        }}
        loading={src.liveBusy}
        onStop={stopRows}
        error={src.liveError}
      />
    ) : src.detached !== null ? (
      <DetachedSourceCard
        saved={src.detached}
        busy={src.liveBusy}
        error={src.liveError}
        onReattach={(file) => void reattachSource(file)}
        onReattachUrl={(url) => void reattachSourceUrl(url)}
        onCancel={src.stopReattach}
      />
    ) : null;

  /**
   * "Update data": fresh rows under the same setup. The incoming file
   * becomes the new tables while the chain, the style, the layout, the
   * scripts and the panels all stay put; the edits overlay lays the user's
   * table work back on top, and the compute recipe re-runs against what
   * arrived. Anything that no longer applies is counted and said, and the
   * whole update is one undo step.
   */
  const handleUpdateFile = useCallback(
    async (file: File) => {
      if (!doc || refuseProjected("The data can't be updated")) return;
      const { signal, say, done } = bringRows(`Updating the data from "${file.name}".`);
      try {
        // Parse the way a fresh load would, but keep everything around it.
        let incomingDataset: Dataset | null = null;
        let incoming: GraphDoc;
        let fileNotice: string | undefined;
        const lowered = file.name.toLowerCase();
        const tooMany = await rowsOverLimit(file);
        if (tooMany !== null) {
          throw new Error(
            `${file.name} has ${tooMany} rows, which is too many to put under this graph. Open it instead and choose the part to load.`,
          );
        }
        if (TEXT_EXTENSIONS.some((ext) => lowered.endsWith(ext))) {
          const imported = await parseText(await readText(file), file.name);
          incomingDataset = imported.dataset ?? null;
          incoming = imported.doc;
          fileNotice = imported.notice;
        } else {
          incomingDataset = await parseFile(file);
          incoming = doc;
        }
        let nextEdgeIndex = 0;
        let nextNodeIndex: number | null = null;
        let lostNodeSheet: string | null = null;
        let guessedEdgeSheet: string | null = null;
        // The recipe keeps the mapping wherever the new file still answers to
        // it; otherwise the columns are guessed the way a fresh load guesses
        // them. A column renamed here still has its first name there.
        // One of the user's own is not in the file, which then goes by the ends
        // it had. The merge puts the user's back.
        const ends = fileEnds(overlay.columnOps, doc.mapping) ?? overlay.ends;
        const mappingFor = (edges: Table): Mapping | undefined =>
          ends !== null && hasColumn(edges, ends.source) && hasColumn(edges, ends.target)
            ? { ...doc.mapping, ...ends }
            : undefined;
        let keptMapping = false;
        if (incomingDataset !== null) {
          const tables = incomingDataset.tables;
          // Both sheets are found again by name, not by position: sheet order
          // is the first thing a re-export shuffles, and a wrong sheet
          // standing in for either table would merge nonsense silently. An
          // edge sheet that lost its name falls back to the first other sheet
          // with the two ends in it, or else to the first one that is not the
          // node sheet, so a rename alone cannot strand the update.
          // A graph that wasn't opened from a table file in this window, but
          // from a workspace of one, has only its node table to say that
          // there was a sheet of them.
          const hadNodeSheet =
            dataset === null ? nodesFromFile(overlay.columnOps, doc) : nodeTableIndex !== null;
          const namedNode = hadNodeSheet ? tables.findIndex((t) => t.name === doc.nodes.name) : -1;
          const namedEdge = tables.findIndex((t) => t.name === doc.edges.name);
          const others = tables.flatMap((t, i) => (i === namedNode ? [] : [{ t, i }]));
          const withEnds = others.find(({ t }) => mappingFor(t) !== undefined);
          nextEdgeIndex = namedEdge !== -1 ? namedEdge : ((withEnds ?? others[0])?.i ?? 0);
          const edges = tables[nextEdgeIndex];
          if (namedEdge === -1 && tables.length > 1) guessedEdgeSheet = edges.name;
          let nodes;
          if (hadNodeSheet) {
            if (namedNode !== -1 && namedNode !== nextEdgeIndex) {
              nodes = tables[namedNode];
              nextNodeIndex = namedNode;
            } else {
              lostNodeSheet = doc.nodes.name;
            }
          }
          const mapping = mappingFor(edges);
          keptMapping = mapping !== undefined;
          incoming = buildDoc(file.name, edges, { nodes, mapping });
        } else {
          const mapping = mappingFor(incoming.edges);
          keptMapping = mapping !== undefined;
          if (mapping !== undefined) incoming = withMapping(incoming, mapping);
        }

        // The user's table work rides on top of whatever arrived.
        const merged: { doc: GraphDoc; overlay: EditsOverlay; report: MergeReport | null } =
          overlayIsEmpty(overlay)
            ? { doc: incoming, overlay: EMPTY_OVERLAY, report: null }
            : mergeWithOverlay(doc, overlay, incoming);
        const { report } = merged;

        // Whether edges have a direction is part of the setup, like the style:
        // the reader may have set it, and a CSV has no way to say.
        const refused = await askAboutScripts(computedRuns, signal, CHANGED_UNDER_UPDATE);
        const again = await makeRunsAgain(
          doc,
          withDirection(merged.doc, doc.undirected),
          computedRuns,
          {
            refused,
            signal,
            say,
          },
        );
        let final = again.doc;

        // The hover pickers are refiltered only now, against the merged
        // tables, because the overlay may have just restored user-added
        // columns the early guess against the raw file could not see.
        if (keptMapping) final = withHoverPicks(final, doc.mapping);
        final = inOrderOf(doc, final);

        // Steps and tokens naming columns the new data lacks degrade exactly
        // like a deleted column does, and the shortfall is counted.
        const { style: nextStyle, chain: nextChain } = followColumns(setup, doc, final);
        const droppedSteps = chain.length - nextChain.length;
        const styleKeys = [
          "nodeColor",
          "nodeSize",
          "nodeImage",
          "nodeLabel",
          "edgeWidth",
          "edgeColor",
        ] as const;
        const changedChannels =
          styleKeys.filter((k) => nextStyle[k] !== style[k]).length +
          (style.typeStyles !== undefined && nextStyle.typeStyles === undefined ? 1 : 0) +
          (style.edgeTypeStyles !== undefined && nextStyle.edgeTypeStyles === undefined ? 1 : 0);

        if (signal.aborted) return;
        done();
        // Everything above was computed against the tables as they stood
        // before the parse and the metrics awaited; an edit made in that
        // window must not be steamrolled by a merge that never saw it.
        if (docRef.current !== doc) {
          setError(CHANGED_UNDER_UPDATE);
          return;
        }

        forgetUrlSource();
        // The update swaps the data under the edits, which are exactly what
        // must survive it. The new file is what the tables hold from here, and
        // no source: the one behind the old rows is let go of with `source`,
        // and a file waiting on its card is left there.
        const tables = [final.edges, final.nodes];
        editDoc("updating the data", () => final, {
          overlay: merged.overlay,
          setup: (s) => ({
            ...s,
            dataset: incomingDataset ?? { fileName: file.name, tables },
            edgeTableIndex: nextEdgeIndex,
            nodeTableIndex: incomingDataset === null ? 1 : nextNodeIndex,
            style: styleOffEnds(s.style, doc.mapping, final.mapping).style,
            source: null,
          }),
        });
        setSelection(null);
        setGroup([]);

        const parts = [
          `Updated the data from "${file.name}": ${counted(final.edges.rows.length, "row")}, ${counted(final.nodes.rows.length, "node")}.`,
        ];
        if (report) {
          const kept: string[] = [
            `${counted(report.updated, "row")} updated`,
            `${report.added.toLocaleString()} new`,
          ];
          if (report.editsKept > 0) kept.push(`your ${counted(report.editsKept, "edit")} kept`);
          if (report.deletionsHeld > 0) {
            kept.push(`${counted(report.deletionsHeld, "deletion")} held`);
          }
          if (report.keptExtras > 0) {
            kept.push(
              `${report.keptExtras} edited ${report.keptExtras === 1 ? "row" : "rows"} no longer in the file (kept)`,
            );
          }
          parts.push(`${kept.join(", ")}.`);
        }
        parts.push(
          ...editsUnknown(overlay),
          ...typedOver(doc, final),
          ...ofWholeGraph(final, nextChain),
          ...sayDrawnOff(nextStyle, doc.mapping, final.mapping),
          ...columnsGone(doc, final, computedRuns, again.lost),
        );
        if (droppedSteps > 0 || changedChannels > 0) {
          const what: string[] = [];
          if (droppedSteps > 0) what.push(counted(droppedSteps, "filter"));
          if (changedChannels > 0) what.push(counted(changedChannels, "style setting"));
          parts.push(`Removed ${what.join(" and ")} whose columns are not in this file.`);
        }
        if (incomingDataset === null && incoming.undirected !== doc.undirected) {
          const [file, here] = doc.undirected
            ? ["directed", "undirected"]
            : ["undirected", "directed"];
          parts.push(
            `The file is ${file}, and the graph stays ${here}. To change that, use "Directed" under Columns.`,
          );
        }
        if (fileNotice !== undefined) parts.push(fileNotice);
        if (guessedEdgeSheet !== null) {
          parts.push(
            `No sheet named "${doc.edges.name}" in this file; read "${guessedEdgeSheet}" as the edges.`,
          );
        }
        if (lostNodeSheet !== null) {
          parts.push(
            `No sheet named "${lostNodeSheet}" in this file, so the nodes come from the edges.`,
          );
        }
        setNotice(parts.join(" "));
        setError(null);
      } catch (e) {
        if (signal.aborted) return;
        done();
        setError(e instanceof Error ? e.message : "Could not read that file.");
      }
    },
    [
      askAboutScripts,
      bringRows,
      doc,
      overlay,
      setup,
      computedRuns,
      style,
      chain,
      dataset,
      nodeTableIndex,
      editDoc,
      forgetUrlSource,
      refuseProjected,
      sayDrawnOff,
    ],
  );

  /** A table of node attributes that was read, until the user says how it goes in. */
  const [attributeFile, setAttributeFile] = useState<{ file: Dataset; arrivals: number } | null>(
    null,
  );
  const handleAttributeFile = useCallback(
    async (file: File) => {
      if (kiosk) return;
      const { signal, done } = bringRows(`Reading "${file.name}".`);
      try {
        const tooMany = await rowsOverLimit(file);
        if (tooMany !== null) {
          throw new Error(
            `"${file.name}" has ${tooMany} rows, which is too many to add as node attributes.`,
          );
        }
        const read = await parseFile(file);
        if (signal.aborted) return;
        done();
        if (arrivalsRef.current === arrivals) setAttributeFile({ file: read, arrivals });
      } catch (e) {
        if (signal.aborted) return;
        done();
        setError(e instanceof Error ? e.message : "Could not read that file.");
      }
    },
    [kiosk, bringRows, arrivals],
  );
  const handleAddAttributes = useCallback(
    ({ about, next, columns, nodes, added }: JoinedAttributes) => {
      if (attributeFile === null || docRef.current !== about) return;
      const { fileName } = attributeFile.file;
      editDoc("the node attributes", () => next, {
        brought: true,
        setup: (s) => (added > 0 ? { ...s, showIsolated: true } : s),
      });
      setAttributeFile(null);
      setTableTab("nodes");
      const said = [
        ...(columns > 0 ? [`${counted(columns, "column")} to ${counted(nodes, "node")}`] : []),
        ...(added > 0 ? [counted(added, "new node")] : []),
      ];
      setNotice(`Added ${said.join(" and ")} from "${fileName}".`);
    },
    [attributeFile, editDoc],
  );

  // Cells copied in Excel or Google Sheets arrive as tab-separated text, so
  // pasting anywhere outside a form control loads them like a dropped file.
  useEffect(() => {
    if (kiosk) return;
    const onPaste = (e: ClipboardEvent) => {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input, textarea, select, [contenteditable]")
      ) {
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (text.trim()) {
        e.preventDefault();
        void (async () => {
          const request = makeRequest();
          try {
            putOnOrAsk(await parseText(text, "Pasted data"), request, null);
          } catch (err) {
            reportUnread(err, request, "Could not read the pasted cells.");
          }
        })();
        return;
      }
      const file = Array.from(e.clipboardData?.files ?? []).find((f) =>
        [...ACCEPTED_EXTENSIONS, ...TEXT_EXTENSIONS].some((ext) =>
          f.name.toLowerCase().endsWith(ext),
        ),
      );
      if (file) {
        e.preventDefault();
        void handleFile(file, true);
      }
    };
    return listen(root, "paste", onPaste);
  }, [makeRequest, putOnOrAsk, reportUnread, handleFile, root, kiosk]);

  const setOverlayVisible = useCallback((key: Overlay, visible: boolean) => {
    if (key === "timeline") setTimelineWanted(visible);
    setHiddenOverlays((current) => {
      const next = new Set(current);
      if (visible) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /**
   * One switch for the whole window: the overlays go out and the panels fold
   * away, leaving the graph alone on the screen. Nothing underneath changes,
   * so showing everything again brings it all back as it was. Without room for
   * all the panels they are not brought along: each would be on top of the last,
   * and all of them on top of the graph.
   */
  const hideEverything = useCallback(() => {
    setHiddenOverlays(new Set(OVERLAYS));
    setCollapsed(new Set(PANELS));
  }, []);

  const showEverything = useCallback(() => {
    setHiddenOverlays((current) => (current.size === 0 ? current : new Set()));
    if (fitsBothSides(root)) setCollapsed((current) => (current.size === 0 ? current : new Set()));
  }, [root]);

  /** The same switch for the panels alone, leaving the overlays where they are. */
  const hidePanels = useCallback(() => setCollapsed(new Set(PANELS)), []);

  const showPanels = useCallback(() => {
    setCollapsed((current) => (current.size === 0 ? current : new Set()));
  }, []);

  const setPanelOpen = useCallback(
    (key: Panel, open: boolean) => {
      setCollapsed((current) => {
        // Handing back the same set is what says nothing changed: a new one with
        // the same panels in it would refit the view.
        if (current.has(key) !== open) return current;
        const next = new Set(current);
        if (open) next.delete(key);
        else next.add(key);
        if (open && SIDE_PANELS.includes(key) && !fitsBothSides(root))
          for (const side of SIDE_PANELS) if (side !== key) next.add(side);
        return next;
      });
    },
    [root],
  );

  const togglePanel = useCallback(
    (key: Panel) => setPanelOpen(key, collapsed.has(key)),
    [collapsed, setPanelOpen],
  );

  // A notebook's cell can be told to open both without the room for them, or
  // lose it while they are open. Then Details closes, as the second of them.
  useEffect(() => {
    const app = appRef.current;
    if (!isEmbedded || app === null) return;
    const observer = new ResizeObserver(() => {
      if (fitsBothSides(root)) return;
      setCollapsed((current) =>
        SIDE_PANELS.some((side) => current.has(side)) ? current : new Set([...current, "stats"]),
      );
    });
    observer.observe(app);
    return () => observer.disconnect();
  }, [isEmbedded, root]);

  /** Whether a path is traced along the arrows, which takes a graph that has some. */
  const pathDirected = followArrows && !doc?.undirected;

  /** What a node is called on screen right now, for messages about it. */
  const labelFor = useCallback(
    (id: string) => graph?.nodes.find((n) => n.id === id)?.label ?? id,
    [graph],
  );

  /** The marks of the route that is lit. */
  const pathHighlight = useMemo<PathHighlight | null>(() => {
    const route = pathResult?.routes[pathResult.routeIndex];
    if (route === undefined) return null;
    const links = new Set<string>();
    for (let i = 1; i < route.length; i++) {
      links.add(edgeKey(route[i - 1], route[i]));
      // An undirected walk can ride an edge stored the other way round.
      if (!pathDirected) links.add(edgeKey(route[i], route[i - 1]));
    }
    return { nodes: new Set(route), links };
  }, [pathResult, pathDirected]);

  /** How many equally short routes are worth listing for the pager. */
  const ROUTE_LIMIT = 12;

  /**
   * Trace the routes and light the first. The result carries its facts: how
   * many equally short routes exist, which one is lit, and how much of it
   * runs along the arrows, since the default walk ignores them.
   */
  const tracePath = useCallback(
    (from: string, to: string, directed: boolean) => {
      if (base === null) return;
      const info = shortestRoutes(toMetricGraph(base), from, to, {
        directed,
        limit: ROUTE_LIMIT,
      });
      if (info === null) {
        setPathResult({ from, to, routes: [], count: 0, routeIndex: 0 });
        setLiveMessage(
          `No path between ${labelFor(from)} and ${labelFor(to)}${directed ? " in the direction of the edges" : ""}.`,
        );
        return;
      }
      setPathResult({ from, to, routes: info.routes, count: info.count, routeIndex: 0 });
      const hops = info.routes[0].length - 1;
      setLiveMessage(
        `Path of ${hops} hop${hops === 1 ? "" : "s"} from ${labelFor(from)} to ${labelFor(to)}${
          info.count > 1 ? `, one of ${info.count} shortest paths` : ""
        }.`,
      );
    },
    [base, labelFor],
  );

  /** The card's pager: light another of the equally short routes. */
  const handlePickRoute = useCallback(
    (index: number) => {
      if (pathResult === null || index < 0 || index >= pathResult.routes.length) return;
      setPathResult({ ...pathResult, routeIndex: index });
    },
    [pathResult],
  );

  /** What the information panel was last opened to describe, until it has been. */
  const openedForRef = useRef<GraphSelection | null>(null);
  const openInfoFor = useCallback(
    (selected: GraphSelection) => {
      if (collapsed.has("stats")) openedForRef.current = selected;
      setPanelOpen("stats", true);
    },
    [collapsed, setPanelOpen],
  );

  const selectTogether = useCallback(
    (ids: readonly string[]) => {
      const alone = ids.length === 1 ? nodeSelection(ids[0]) : null;
      setPathResult(null);
      setSelection(alone);
      setGroup(alone === null ? ids : []);
      // Narrow, the panel would be over the nodes that are still to be tapped.
      if (selectSeveral && isNarrow(root)) {
        setLiveMessage(`${counted(ids.length, "node")} selected.`);
      } else if (ids.length > 0) openInfoFor(nodeSelection(ids[ids.length - 1]));
    },
    [openInfoFor, selectSeveral, root],
  );

  /**
   * A selection is answered in the info panel, so picking a node or an edge
   * brings that panel out from wherever it was put away. With path mode
   * armed, picking a node is the second half of that question instead: the
   * route lights up on the filtered graph, and the far end is the answer's
   * other endpoint, not a new selection.
   */
  const handleSelect = useCallback(
    (next: GraphSelection | null, add = false) => {
      if (add && pathFrom === null && kioskAllows(kiosk, "panels")) {
        if (next?.kind !== "node") return;
        const { id } = next;
        const held = group.length === 0 && selectedId !== null ? [selectedId] : group;
        selectTogether(held.includes(id) ? held.filter((was) => was !== id) : [...held, id]);
        return;
      }
      setGroup([]);
      if (pathFrom !== null && next?.kind === "node" && next.id !== pathFrom && base !== null) {
        tracePath(pathFrom, next.id, pathDirected);
        setPathFrom(null);
        setSelection(null);
        setGroup([]);
        openInfoFor(next);
        return;
      }
      // Clicking the background lets go of the route the way it lets go of a
      // selection; picking a node or an edge keeps the card in reach, since
      // walking the route's stops is itself a selection change. Letting go
      // also disarms the tool: Escape on a focused node arrives here as a
      // null selection, not as a keydown, and an armed tool surviving its
      // own cancellation would fire on the next Enter.
      if (next === null) {
        if (pathFrom !== null) {
          setPathFrom(null);
          setLiveMessage("Path tracing cancelled.");
        }
        setPathResult(null);
      }
      setSelection(next);
      if (next !== null) openInfoFor(next);
    },
    [
      openInfoFor,
      pathFrom,
      pathDirected,
      base,
      tracePath,
      kiosk,
      group,
      selectedId,
      selectTogether,
    ],
  );

  const handleSelectArea = useCallback(
    (ids: string[]) =>
      selectTogether([...new Set([...(selectedId === null ? group : [selectedId]), ...ids])]),
    [group, selectedId, selectTogether],
  );

  /** What is selected together and is on screen, which a filter can change. */
  const shownGroup = useMemo<ReadonlySet<string>>(() => {
    const held = new Set(group);
    return new Set(
      group.length === 0 ? [] : base?.nodes.flatMap(({ id }) => (held.has(id) ? [id] : [])),
    );
  }, [group, base]);

  const filterGroup = (hide: boolean) => {
    const centers = [...shownGroup];
    setChain((current) => [
      ...current,
      {
        id: newStepId(),
        enabled: true,
        kind: "ego",
        centers,
        depth: 0,
        direction: "any",
        ...(hide ? { invert: true } : {}),
      },
    ]);
    setGroup([]);
  };

  /** Flipping direction re-answers the question already on screen. */
  const handlePathDirectedChange = useCallback(
    (directed: boolean) => {
      setFollowArrows(directed);
      if (pathResult !== null) tracePath(pathResult.from, pathResult.to, directed);
    },
    [pathResult, tracePath],
  );

  // Filters or edits that change the structure take the route with them: the
  // path was an answer about a graph that is no longer on screen. Another name
  // for a node, or another value in a cell, leaves it as true as it was.
  const tracedOnRef = useRef({ base, renames });
  useEffect(() => {
    const was = tracedOnRef.current;
    tracedOnRef.current = { base, renames };
    const named = was.renames === renames ? undefined : renames;
    if (was.base && base && sameStructure(was.base, base, named)) return;
    setPathFrom(null);
    setPathResult(null);
  }, [base, renames]);

  // A stale timeline preview is the same kind of leftover, but the base
  // cannot be its trigger: starting a preview changes the base on purpose,
  // by lifting the bound step's bounds. What actually invalidates a preview
  // is the document, the chain, or the isolated-node rule moving under it.
  // Commits clear the draft themselves before they touch the chain.
  useEffect(() => {
    timeDraftRef.current = null;
    setTimeDraftState(null);
  }, [doc, chain, showIsolated]);

  // Hiding the strip mid-preview would otherwise strand the dim on screen
  // with nothing left to explain or clear it; the committed step stays.
  useEffect(() => {
    if (hiddenOverlays.has("timeline")) {
      timeDraftRef.current = null;
      setTimeDraftState(null);
    }
  }, [hiddenOverlays]);

  const handlePathFrom = useCallback(
    (id: string) => {
      setPathFrom(id);
      // The node to select is behind the panel.
      if (isNarrow(root)) setPanelOpen("stats", false);
      const ask = `Select the destination node for a path from ${labelFor(id)}.`;
      setLiveMessage(hasKeys ? `${ask} Escape cancels.` : ask);
    },
    [labelFor, setPanelOpen, root, hasKeys],
  );

  const cancelPath = useCallback(() => {
    setPathFrom(null);
    setLiveMessage("Path tracing cancelled.");
  }, []);

  const clearPath = useCallback(() => {
    setPathResult(null);
    setLiveMessage("Path cleared.");
  }, []);

  /** The node-only form, for the panels that never point at an edge. */
  const handleSelectNode = useCallback(
    (id: string | null) => handleSelect(id === null ? null : nodeSelection(id)),
    [handleSelect],
  );

  /** A find-box pick selects the node and travels the view to it. */
  const handleSearchPick = useCallback(
    (id: string) => {
      // Rendered first: the panel it opens takes room from the graph, and the
      // node belongs in the middle of what is left.
      flushSync(() => (joinsSelection ? handleSelectArea([id]) : handleSelect(nodeSelection(id))));
      canvasRef.current?.center(id);
    },
    [handleSelect, handleSelectArea, joinsSelection],
  );

  const handleTogglePin = useCallback(
    (id: string) =>
      setPinned((held) => (held.includes(id) ? held.filter((p) => p !== id) : [...held, id])),
    [setPinned],
  );

  /** Shift-dragging only ever pins; letting go is the panel's affordance. */
  const handlePinNode = useCallback(
    (id: string) => setPinned((held) => (held.includes(id) ? held : [...held, id])),
    [setPinned],
  );

  const panelsHidden = collapsed.size === PANELS.length;

  // Whenever a panel changes how much room the graph has, the view is fitted
  // to what is left, the way it is after a layout runs. A drag waits for the
  // pointer to come up: re-fitting on every frame of one would be a fight. A
  // selection opening the panel that describes it is not a reason to: whoever
  // picked a node wants to go on looking at it, so the view only moves when the
  // panel would otherwise push the node out of it.
  useEffect(() => {
    if (resizing) return;
    const selected = openedForRef.current;
    openedForRef.current = null;
    if (selected?.kind === "node") canvasRef.current?.reveal(selected.id);
    // Lying over the graph, a panel takes no room from it.
    else if (selected === null && !isNarrow(root)) canvasRef.current?.fit();
  }, [collapsed, resizing, sidebar.size, tabSize, drawer.size, stats.size, root]);

  // And so is one on a phone that is turned, or in a window that gets too narrow
  // for the panels to stand beside the graph, or wide enough again.
  const share = useShare(root);
  useEffect(() => canvasRef.current?.fit(), [share]);

  // H clears the window or puts it back and P does the same for the panels
  // alone; Escape only ever puts things back, so the way out is never hidden
  // along with everything else. Ctrl+Z and its partners walk the history, except
  // where text is typed, which the browser has an undo of its own for. A select
  // or a slider has none, and is what most steps are made with.
  //
  // "Inside a field" includes a focused graph node. Single-character shortcuts
  // have to give way to whatever currently has focus (WCAG 2.1.4), and someone
  // arrowing around the network is not asking for the window to be cleared.
  useEffect(() => {
    if (!kioskAllows(kiosk, "app")) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // A dialog hides what the key would change, and has an Escape of its own.
      if (e.target instanceof Element && e.target.closest("dialog") !== null) return;
      const inField =
        e.target instanceof Element &&
        e.target.closest("input, textarea, select, [contenteditable], [data-nodes]") !== null;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !isTyping(e.target)) {
        const key = e.key.toLowerCase();
        if (key === "z" && !e.shiftKey) {
          e.preventDefault();
          // With nothing done here yet, the step to take back is the opening.
          if (closed !== null && !hasWork()) handleReopen();
          else undo();
          return;
        }
        if ((key === "z" && e.shiftKey) || key === "y") {
          e.preventDefault();
          redo();
          return;
        }
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (inField) return;
      if (e.key === "h" || e.key === "H") {
        if (hiddenOverlays.size > 0 || (collapsed.size > 0 && fitsBothSides(root)))
          showEverything();
        else hideEverything();
      } else if (e.key === "p" || e.key === "P") {
        if (!panelsHidden) hidePanels();
        else if (fitsBothSides(root)) showPanels();
      } else if (e.key === "/") {
        // Focus the find box rather than typing a slash into the page.
        if (searchRef.current) {
          e.preventDefault();
          searchRef.current.focus();
        }
      } else if (e.key === "Escape") {
        // An armed path tool is the most immediate thing to let go of, then
        // a route still lit from the last trace.
        if (pathFrom !== null) cancelPath();
        else if (pathResult !== null) clearPath();
        else if (group.length > 0) setGroup([]);
        // A panel folded away on its own was meant to be.
        else if (hiddenOverlays.has("toolbar")) showEverything();
      }
    };
    return listen(root, "keydown", onKeyDown);
  }, [
    kiosk,
    root,
    hiddenOverlays,
    collapsed,
    panelsHidden,
    hideEverything,
    showEverything,
    hidePanels,
    showPanels,
    undo,
    redo,
    closed,
    hasWork,
    handleReopen,
    pathFrom,
    cancelPath,
    pathResult,
    clearPath,
    group,
  ]);

  const handleSample = useCallback(
    (network: SampleNetwork) => {
      makeRequest().comesThrough();
      forgetUrlSource();
      const opened = adoptDataset(network.dataset, {
        nodeTable: network.nodeTable,
        style: network.style,
        nodeAttrs: network.nodeAttrs,
        undirected: network.undirected,
      });
      // A sample that names its layout opens in it; one that does not still
      // steps off the map, which would otherwise park all of its nodes.
      const wanted = network.layout;
      if (wanted !== undefined) {
        setLayout(wanted);
        setParamsByLayout((current) => ({
          ...current,
          [wanted]: { ...defaultParams(wanted), ...network.layoutParams },
        }));
      } else {
        setLayout((current) => (current === "geo" ? "force" : current));
      }
      // A shipped sample is ours. Its images are a known list on a known CDN,
      // not somebody else's choice of who this machine should talk to.
      allowImages(opened);
    },
    [makeRequest, adoptDataset, forgetUrlSource, setParamsByLayout, allowImages],
  );

  /**
   * A graph that would not open, told to the page around a kiosk as well as the
   * reader. The host hears of each one, and the reader not of one that something
   * else has already taken the place of.
   */
  const reportUnopened = useCallback(
    (message: string, overtaken = false) => {
      if (!overtaken) setError(message);
      if (kiosk) sendToHost({ type: "error", message });
    },
    [kiosk],
  );

  /**
   * Load a gist by id or URL. Multi-file gists pick the first file that looks
   * like a graph, unless the URL's #file- fragment named one.
   */
  const handleGist = useCallback(
    async (reference: string) => {
      const id = extractGistId(reference);
      if (id === null) {
        reportUnopened("Not a gist URL or ID.");
        return;
      }
      setError(null);
      const request = makeRequest();
      try {
        const gist = await fetchGist(id, remember ? readToken() : null);
        const hint = extractGistFileHint(reference);
        const file = await chooseGistFile(gist, hint);
        const imported = await parseText(file.text, file.name);
        if (!request.comesThrough()) return;
        if (imported.dataset) adoptDataset(imported.dataset);
        else adoptImported(imported);
        if (gist.tokenRefused) {
          const refused =
            "GitHub refused the saved token, so this gist was opened without it. Saving to a gist will need a new one.";
          setNotice((said) => (said === null ? refused : `${said} ${refused}`));
        }
        // Whatever was pasted, the address bar ends up holding the plain id, and
        // the file if one was named, so the page's own URL is the link worth
        // sharing.
        setGistId(id);
        const named = hint !== null && matchesFileHint(file.name, hint);
        rewriteUrl(gistLink(named ? `${id}#file-${hint}` : id));
      } catch (e) {
        const message = e instanceof Error ? e.message : "Could not load that gist.";
        reportUnopened(message, request.overtaken());
      }
    },
    [remember, makeRequest, adoptDataset, adoptImported, rewriteUrl, reportUnopened],
  );

  /**
   * Open whatever a link names: a graph packed into the fragment, or a gist to
   * go and fetch. Nothing else is followed, so a crafted link cannot point the
   * browser at an arbitrary host.
   */
  const handleUrlSource = useCallback(
    async (source: UrlSource) => {
      urlSourceRef.current = sourceKey(source);
      if (source.kind === "gist") {
        await handleGist(source.reference);
        return;
      }
      const request = makeRequest();
      try {
        const text = await decodePayload(source.payload);
        const imported = await parseText(text, "Shared graph");
        if (!request.comesThrough()) return;
        setGistId(null);
        // Rendered at once, or two links a host sent together would be drawn as
        // one and the host told of one.
        flushSync(() => {
          if (imported.dataset) adoptDataset(imported.dataset);
          else adoptImported(imported);
        });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Could not read the graph in that link.";
        reportUnopened(message, request.overtaken());
      }
    },
    [makeRequest, adoptDataset, adoptImported, handleGist, reportUnopened],
  );

  // A link with a graph in it opens straight into that graph. Embedded, the
  // graph comes from the host instead, and the surrounding page's own URL is
  // none of our business.
  const urlConsumed = useRef(false);
  useEffect(() => {
    if (urlConsumed.current) return;
    urlConsumed.current = true;
    if (embed) {
      const initial = embed.initial;
      if (initial) {
        const positions = new Map(Object.entries(initial.positions ?? {}));
        adoptImported({
          doc: initial.doc,
          positions: positions.size > 0 ? positions : undefined,
          workspace: initial,
        });
        if (embed.selected !== undefined) setSelection({ kind: "node", id: embed.selected });
      }
      return;
    }
    const source = readUrlSource();
    if (source) void handleUrlSource(source);
  }, [handleUrlSource, embed, adoptImported]);

  // Pasting a link into the address bar of a tab that is already open changes
  // only the fragment, which never reloads the page; without this it would do
  // nothing at all.
  useEffect(() => {
    if (embedded) return;
    const onHashChange = () => {
      const source = readUrlSource();
      if (source === null || sourceKey(source) === urlSourceRef.current) return;
      void handleUrlSource(source);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [handleUrlSource, embedded]);

  /**
   * Tell an embedding host what is selected the moment it changes, since that
   * costs nothing. What it is told of the graph waits for a pause (below).
   */
  const onSelect = embed?.onSelect;
  useEffect(() => {
    onSelect?.(selectedId);
  }, [selectedId, onSelect]);

  /**
   * The page around a kiosk drives it through messages (see `hostBridge.ts`).
   * Only the parent window is heard, and only here: a page that is not a kiosk
   * takes its graphs from files and links, as ever.
   */
  const bridgeRef = useRef({
    graph,
    makeRequest,
    adoptImported,
    handleUrlSource,
    handleSample,
    handleSelectNode,
  });
  bridgeRef.current = {
    graph,
    makeRequest,
    adoptImported,
    handleUrlSource,
    handleSample,
    handleSelectNode,
  };
  useEffect(() => {
    if (!kiosk) return;
    const fail = (e: unknown, fallback: string) =>
      sendToHost({ type: "error", message: e instanceof Error ? e.message : fallback });
    const onMessage = (e: MessageEvent) => {
      if (e.source === null || e.source !== window.parent) return;
      let command: HostCommand | null;
      try {
        command = parseHostCommand(e.data);
      } catch (err) {
        fail(err, "That message could not be read.");
        return;
      }
      if (!command) return;
      const bridge = bridgeRef.current;
      switch (command.type) {
        case "load":
          try {
            const { workspace } = parseWorkspace(command.workspace, "Graph");
            const positions = new Map(Object.entries(workspace.positions ?? {}));
            bridge.makeRequest().comesThrough();
            // Rendered at once for the same reason as a link, and so is a sample.
            flushSync(() =>
              bridge.adoptImported({
                doc: workspace.doc,
                positions: positions.size > 0 ? positions : undefined,
                workspace,
              }),
            );
          } catch (err) {
            fail(err, "That workspace could not be read.");
          }
          break;
        case "link":
          // Says for itself when the link will not open.
          void bridge.handleUrlSource({ kind: "data", payload: command.payload });
          break;
        case "sample": {
          const network = SAMPLES.find((n) => n.id === command.id);
          if (network) flushSync(() => bridge.handleSample(network));
          else sendToHost({ type: "error", message: `No sample called ${command.id}.` });
          break;
        }
        case "select": {
          const { id } = command;
          // Rendered at once, along with anything sent before it that is still
          // waiting to be, so the graph looked in is the one the host meant.
          flushSync(() => bridge.handleSelectNode(id));
          if (id === null) break;
          if (!bridgeRef.current.graph?.nodes.some((n) => n.id === id)) {
            sendToHost({ type: "error", message: `No node called ${id} in this graph.` });
          } else if (command.center) canvasRef.current?.center(id);
          break;
        }
        case "fit":
          canvasRef.current?.fit();
          break;
        case "reheat":
          canvasRef.current?.reheat();
          break;
        case "layout":
          setLayout(command.id);
          kiosk.layout = command.id;
          break;
        case "theme":
          setThemePref(command.theme);
          kiosk.theme = command.theme;
          break;
        case "ping":
          sendReady();
          break;
      }
    };
    let lastActivity = 0;
    const onActivity = () => {
      const now = performance.now();
      if (now - lastActivity < 250) return;
      lastActivity = now;
      sendToHost({ type: "activity" });
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("pointerdown", onActivity, true);
    window.addEventListener("pointermove", onActivity, true);
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pointerdown", onActivity, true);
      window.removeEventListener("pointermove", onActivity, true);
    };
  }, [kiosk, setThemePref]);

  // What the host hears back: that a graph arrived, even one the size of the
  // last, or changed size, and what is picked.
  const kioskNodes = graph?.nodes.length ?? null;
  const kioskEdges = graph?.links.length ?? 0;
  useEffect(() => {
    if (kiosk && kioskNodes !== null) {
      sendToHost({ type: "loaded", nodes: kioskNodes, edges: kioskEdges });
    }
  }, [kiosk, arrivals, kioskNodes, kioskEdges]);

  const picked = useMemo(() => {
    if (!kiosk || !graph || selectedId === null) return null;
    const node = graph.nodes.find((n) => n.id === selectedId);
    if (!node) return null;
    const names = new Map(graph.nodes.map((n) => [n.id, n.label]));
    const neighbors = new Set<string>();
    for (const link of graph.links) {
      const a = endpointId(link.source);
      const b = endpointId(link.target);
      if (a === selectedId) neighbors.add(names.get(b) ?? b);
      else if (b === selectedId) neighbors.add(names.get(a) ?? a);
    }
    return { id: node.id, label: node.label, degree: node.degree, neighbors: [...neighbors] };
  }, [kiosk, graph, selectedId]);

  useEffect(() => {
    if (!kiosk) return;
    if (picked) {
      sendToHost({
        type: "select",
        id: picked.id,
        label: picked.label,
        degree: picked.degree,
        neighbors: picked.neighbors.slice(0, 24),
      });
    } else sendToHost({ type: "select", id: null, label: "", degree: 0, neighbors: [] });
  }, [kiosk, picked]);

  const handleClear = useCallback(() => {
    forgetUrlSource();
    // Clearing the stage clears the source behind it too: a workspace with
    // nothing on stage has nothing the recipe describes.
    releaseSource();
    makeRequest().comesThrough();
    resetDoc(null, undefined, beginLoad());
    changeSetup(({ paramsByLayout }) => ({ ...EMPTY_SETUP, paramsByLayout }));
    setSelection(null);
    setGroup([]);
    setCollapsed(defaultCollapsed(root));
    setHiddenOverlays(new Set());
    setError(null);
  }, [makeRequest, beginLoad, resetDoc, changeSetup, forgetUrlSource, releaseSource, root]);

  /** Rebuild the document from a different pair of imported tables. */
  const handleTableChange = useCallback(
    (edgeIndex: number, nodeIndex: number | null) => {
      if (!dataset) return;
      const edges = dataset.tables[edgeIndex];
      const nodes = nodeIndex === null ? undefined : dataset.tables[nodeIndex];
      const built = buildDoc(dataset.fileName, edges, { nodes });
      // The same edges beside another node sheet are as directed as they were.
      const sameEdges = edgeIndex === edgeTableIndex && !overlay.projected;
      const nextDoc = sameEdges ? withDirection(built, doc?.undirected) : built;
      adoptDoc(nextDoc, guessStyle(edges, nextDoc.mapping, nextDoc.nodes), {
        dataset,
        edgeTableIndex: edgeIndex,
        nodeTableIndex: nodeIndex,
      });
    },
    [dataset, edgeTableIndex, overlay.projected, doc?.undirected, adoptDoc],
  );

  const handleDirectedChange = useCallback(
    (directed: boolean) => {
      if (!doc) return;
      const turned = (d: GraphDoc) =>
        directed
          ? withDirection(d, undefined)
          : withDirection(withoutDirected(d, computedRuns), true);
      editDoc(
        directed ? "giving the edges a direction" : "taking the direction off the edges",
        turned,
      );
      const { nodes, edges } = turned(doc);
      const left = [...nodes.columns, ...edges.columns].some((c) => c.computed);
      if (computedRuns.length > 0 && left) setNotice(COLUMNS_FROM_BEFORE);
    },
    [doc, editDoc, computedRuns],
  );

  const handleMappingChange = useCallback(
    (patch: Partial<Mapping>) => {
      if (!doc) return;
      const mapping = { ...doc.mapping, ...patch };
      mapping.attrs = mapping.attrs.filter((c) => c !== mapping.source && c !== mapping.target);
      // Style choices that now point at a structural column stop making sense.
      editDoc("the column mapping", (current) => withMapping(current, mapping), {
        setup: (s) => ({ ...s, style: styleOffEnds(s.style, doc.mapping, mapping).style }),
      });
      const said = sayDrawnOff(style, doc.mapping, mapping);
      if (said.length > 0) setNotice(said.join(" "));
    },
    [doc, style, editDoc, sayDrawnOff],
  );

  const handleStyleChange = useCallback(
    (patch: Partial<GraphStyle>) => {
      setStyle((s) => ({ ...s, ...patch }));
    },
    [setStyle],
  );

  /**
   * One-mode projection: the bipartite tables are replaced wholesale, as one
   * undo step, so the original edge list is one Ctrl+Z away. Anything the cap
   * left out is said out loud rather than passed off as the whole answer.
   */
  const handleProject = useCallback(
    (keep: ProjectionSide) => {
      if (!doc) return;
      const { doc: next, report } = projectBipartite(doc, keep);
      // The old edge columns are gone wholesale, and what names them goes the
      // way it does when a column is deleted, with the whole chain besides.
      // The shared count is what a projection is for, so it drives the edge
      // width from the start.
      editDoc(doc.undirected ? "the projection" : `the projection onto ${keep}s`, () => next, {
        overlay: PROJECTED_OVERLAY,
        setup: (s) => ({
          ...s,
          chain: [],
          style: { ...s.style, edgeWidth: `column:${SHARED_COUNT}` },
        }),
      });
      setSelection(null);
      setGroup([]);
      setNotice(projectionNotice(report));
    },
    [doc, editDoc],
  );

  const layoutParams = useMemo(
    () => ({ ...defaultParams(layout), ...paramsByLayout[layout] }),
    [layout, paramsByLayout],
  );

  const handleLayoutParamChange = useCallback(
    (key: string, value: ParamValue) => {
      setParamsByLayout((current) => ({
        ...current,
        [layout]: { ...defaultParams(layout), ...current[layout], [key]: value },
      }));
    },
    [layout, setParamsByLayout],
  );

  // The map needs two columns. With none chosen, number columns named like
  // coordinates are what was meant, so they are filled in rather than asked
  // for. What it still could not place is said, never silently parked: the
  // strip below the extent holds the nodes, this holds the explanation, which
  // is taken back once it no longer applies.
  useEffect(() => {
    if (layout !== "geo" || !doc || !base) return;
    const latColumn = typeof layoutParams.latColumn === "string" ? layoutParams.latColumn : "";
    const lonColumn = typeof layoutParams.lonColumn === "string" ? layoutParams.lonColumn : "";
    // One kept from the graph before, by a name this one doesn't have, is none.
    if (!hasColumn(doc.nodes, latColumn) && !hasColumn(doc.nodes, lonColumn)) {
      const found = coordinateColumns(doc.nodes);
      if (found) {
        setParamsByLayout((current) => ({
          ...current,
          geo: { ...defaultParams("geo"), ...current.geo, ...found },
        }));
        return;
      }
    }
    const parked =
      latColumn === "" || lonColumn === ""
        ? null
        : projectGeo(base, latColumn, lonColumn).parked.length;
    if (parked === 0) return;
    const message =
      parked === null
        ? "Choose the latitude and longitude columns for the geographic layout."
        : `${parked} ${parked === 1 ? "node has" : "nodes have"} no usable coordinates and sit in the strip below the map.`;
    setNotice(message);
    return () => setNotice((current) => (current === message ? null : current));
  }, [layout, layoutParams, doc, base, setParamsByLayout]);

  /** What the communities in the graph were last looked for at. */
  const resolutions = useMemo(() => {
    const lastOf = (metric: string): number => {
      const run = computedRuns.findLast((r) => "metrics" in r && r.metrics.includes(metric));
      const options = run && "metrics" in run ? run.options : DEFAULT_METRIC_OPTIONS;
      return options.resolution;
    };
    return { louvain: lastOf("louvain"), leiden: lastOf("leiden") };
  }, [computedRuns]);

  /**
   * Whether work begun on the graph on screen holds for the document as it is by
   * now, going by `same` for the two graphs. Another filter is no change to the
   * document, and an edit can move the names in one, so both the filters of now
   * and those of then are tried.
   */
  const stillHolds = useCallback(
    (same: (now: BaseGraph) => boolean): boolean => {
      const now = docRef.current;
      if (rowsReplaced() || now === null) return false;
      if (now === doc) return true;
      const shown = lastBaseRef.current;
      if (shown !== null && same(shown)) return true;
      return same(applyChain(now, effectiveChain, { showIsolated }).graph);
    },
    [doc, effectiveChain, rowsReplaced, showIsolated],
  );

  /**
   * Make a run over the graph as currently filtered, matching what the user
   * can see, and put what it writes in the document as computed columns. The
   * instruction is kept as well as the values, for "Update data" to follow.
   */
  const writeRun = useCallback(
    async (label: string, run: SavedRun, watch?: RunWatch) => {
      if (!base || !doc) throw new Error("Load data before computing columns.");
      if ("script" in run) agreeToScripts([run.script]);
      const filters = filterWords(doc, effectiveChain, {
        showIsolated,
        nodes: base.nodes.length,
      });
      const made = await makeRun(run, base, doc, filters, watch);
      if (!stillHolds((now) => givenTheSame(run, base, doc, now))) throw new Error(GRAPH_CHANGED);
      editDoc(
        label,
        (current) => applyComputedColumns(current, made.result, undefined, made.method),
        {
          setup: (s) => ({ ...s, computedRuns: withRun(s.computedRuns, run) }),
          scripted: "script" in run,
        },
      );
      return made;
    },
    [agreeToScripts, base, doc, effectiveChain, showIsolated, editDoc, stillHolds],
  );

  const handleCompute = useCallback(
    async (metrics: string[], options: MetricOptions, watch?: RunWatch) => {
      const made = await writeRun("computing metrics", { metrics, options }, watch);
      setNotice((current) => (current === COLUMNS_FROM_BEFORE ? null : current));
      return made;
    },
    [writeRun],
  );

  const handleEditCell = useCallback(
    (target: EditTarget, rowIndex: number, column: string, value: CellValue) => {
      editDoc("the cell edit", (current) => setCell(current, target, rowIndex, column, value));
    },
    [editDoc],
  );

  const handleAddRow = useCallback(
    (target: EditTarget) => {
      editDoc("adding a row", (current) => addRow(current, target), {
        setup: (s) => (target === "nodes" ? { ...s, showIsolated: true } : s),
      });
    },
    [editDoc],
  );

  const handleDeleteRow = useCallback(
    (target: EditTarget, rowIndex: number) => {
      editDoc("deleting a row", (current) => deleteRows(current, target, [rowIndex]));
    },
    [editDoc],
  );

  /**
   * Renaming or deleting a column reaches past the document. Style options,
   * filter steps, saved runs and layouts name their column by string, and the
   * history moves them in the same step. It can see that a column is gone, but
   * has to be told that another is the same one under a new name.
   */
  const handleRenameColumn = useCallback(
    (target: EditTarget, from: string, to: string) => {
      editDoc(
        `renaming "${from}" to "${to}"`,
        (current) => renameColumn(current, target, from, to),
        { renamed: { table: target, from, to } },
      );
    },
    [editDoc],
  );

  const handleDeleteColumn = useCallback(
    (target: EditTarget, column: string) => {
      editDoc(`deleting the "${column}" column`, (current) =>
        deleteColumn(current, target, column),
      );
    },
    [editDoc],
  );

  /**
   * Run a user script and route its result: a metric becomes a computed column
   * like any built-in one, a layout becomes the targets the canvas morphs to.
   */
  const handleScript = useCallback(
    async ({ code, mode, column }: ScriptRunRequest) => {
      if (!base || !doc) throw new Error("Load data before running a script.");
      if (mode === "layout") {
        const { result } = await runScriptInWorker(code, toScriptGraph(base, doc));
        if (!stillHolds((now) => sameScriptGraph(base, now, doc))) throw new Error(GRAPH_CHANGED);
        const outcome = interpretResult(mode, result);
        const positions = new Map(Object.entries(outcome.positions ?? {}));
        setScriptedTargets(positions);
        setLayout("script");
        return `Placed ${counted(positions.size, "node")}.`;
      }

      const name = column.trim();
      const target = mode === "edge" ? "edges" : "nodes";
      const { result } = await writeRun(`writing "${name}"`, {
        script: code,
        target,
        column: name,
      });
      const [{ values }] = [...result.nodeColumns, ...result.edgeColumns];
      // Send the user where the column actually landed.
      setTableTab(target);
      return `Wrote "${name}" to ${counted(Object.keys(values).length, "row")}.`;
    },
    [base, doc, writeRun, stillHolds],
  );

  const handleClearComputed = useCallback(() => {
    editDoc("clearing the computed columns", clearComputedColumns, {
      setup: (s) => ({ ...s, computedRuns: [] }),
    });
  }, [editDoc]);

  /** Open the data table on whichever tab holds the columns just written. */
  const handleShowColumns = useCallback(
    (target: EditTarget) => {
      setTableTab(target);
      setPanelOpen("table", true);
    },
    [setPanelOpen],
  );

  /**
   * Hop distances from the selected node, written as an ordinary computed
   * column: the heat-map tool done the columns way, so color ramps, sizes and
   * range filters all compose with the answer without knowing it is special.
   */
  const handleDistancesFrom = useCallback(
    async (id: string) => {
      const name = `Hops from ${labelFor(id)}`;
      try {
        await writeRun(`writing "${name}"`, { distancesFrom: id, column: name });
      } catch (e) {
        setError(e instanceof Error ? e.message : "The distances could not be worked out.");
        return;
      }
      handleShowColumns("nodes");
      setLiveMessage(`Wrote "${name}" to the nodes table.`);
    },
    [labelFor, writeRun, handleShowColumns],
  );

  /**
   * Progressive exploration: growing the view from the selection is adding
   * the selected node to the centers of the last enabled ego step, which is
   * an ordinary chain step, so reordering, disabling, undo and share links
   * all keep working. With no ego step in the chain the first expansion
   * starts one, a single hop wide.
   */
  const lastEgo = useMemo(() => {
    for (let i = chain.length - 1; i >= 0; i--) {
      const step = chain[i];
      if (step.kind === "ego" && step.enabled) return step;
    }
    return null;
  }, [chain]);

  const expandChainFrom = useCallback(
    (id: string) => {
      setChain((current) => {
        for (let i = current.length - 1; i >= 0; i--) {
          const step = current[i];
          if (step.kind === "ego" && step.enabled) {
            if (step.centers.includes(id)) return current;
            return current.map((s) =>
              s.id === step.id && s.kind === "ego" ? { ...s, centers: [...s.centers, id] } : s,
            );
          }
        }
        return [
          ...current,
          {
            id: newStepId(),
            enabled: true,
            kind: "ego",
            centers: [id],
            depth: 1,
            direction: "any",
          },
        ];
      });
    },
    [setChain],
  );

  const handleExpandFrom = useCallback(
    (id: string) => {
      // On a source-backed view the question is not "narrow to this
      // neighbourhood" but "go and get it": the rows around this node were
      // never brought in, so an ego step over what is on stage would find
      // nothing and quietly do nothing. Widening the selection is the answer,
      // and the chain is left alone so the two never fight over the view.
      const live = liveSourceRef.current;
      if (live) {
        if (live.selection.seeds.includes(id)) return;
        void rematerialize({ ...live.selection, seeds: [...live.selection.seeds, id] });
        return;
      }
      expandChainFrom(id);
    },
    [expandChainFrom, rematerialize, liveSourceRef],
  );

  /** The way back out of an exploration: the ego step comes off the chain. */
  const handleClearExpand = useCallback(() => {
    setChain((current) => {
      for (let i = current.length - 1; i >= 0; i--) {
        const step = current[i];
        if (step.kind === "ego" && step.enabled) {
          return current.filter((s) => s.id !== step.id);
        }
      }
      return current;
    });
  }, [setChain]);

  /**
   * Whether the selected node already has its distances written, so the
   * button can offer the way back: deleting the column it wrote.
   */
  const distancesColumn = useMemo(() => {
    if (!doc || selectedId === null) return null;
    for (const run of computedRuns) {
      if (!("distancesFrom" in run) || run.distancesFrom !== selectedId) continue;
      const written = writtenTo(run, run.column, doc.nodes);
      if (written !== null) return written;
    }
    // One from a workspace that didn't keep its run goes by its name alone.
    const name = `Hops from ${labelFor(selectedId)}`;
    const column = doc.nodes.columns.find((c) => c.computed && c.name === name);
    return column?.name ?? null;
  }, [doc, computedRuns, selectedId, labelFor]);

  const handleEgoDepthChange = useCallback(
    (depth: number) => {
      // 0 is a real answer here: the centres alone, with nothing walked to.
      const clamped = Math.max(0, Math.min(6, depth));
      setChain((current) => {
        for (let i = current.length - 1; i >= 0; i--) {
          const step = current[i];
          if (step.kind === "ego" && step.enabled) {
            return current.map((s) => (s.id === step.id ? { ...s, depth: clamped } : s));
          }
        }
        return current;
      });
    },
    [setChain],
  );

  /**
   * The timeline. Its strip is an editor for one ordinary chain step, kind
   * "timewindow", bound the way the exploration binds its ego step: the last
   * enabled one. The window state itself lives above the chain memo, since a
   * preview lifts the bound step's committed bounds.
   */
  const handleTimePreview = useCallback((window: TimeWindow) => {
    timeDraftRef.current = window;
    setTimeDraftState(window);
  }, []);

  const handleTimeCommit = useCallback(() => {
    const draft = timeDraftRef.current;
    timeDraftRef.current = null;
    setTimeDraftState(null);
    if (draft === null) return;
    setChain((current) => {
      for (let i = current.length - 1; i >= 0; i--) {
        const step = current[i];
        if (step.kind === "timewindow" && step.enabled) {
          return current.map((s) =>
            s.id === step.id ? { ...s, min: draft.min, max: draft.max } : s,
          );
        }
      }
      return current;
    });
  }, [setChain]);

  const handleTimeColumn = useCallback(
    (option: TimeColumnOption | null) => {
      timeDraftRef.current = null;
      setTimeDraftState(null);
      setChain((current) => {
        for (let i = current.length - 1; i >= 0; i--) {
          const step = current[i];
          if (step.kind === "timewindow" && step.enabled) {
            if (option === null) return current.filter((s) => s.id !== step.id);
            return current.map((s) =>
              s.id === step.id
                ? { ...s, table: option.table, column: option.column, min: null, max: null }
                : s,
            );
          }
        }
        if (option === null) return current;
        return [
          ...current,
          {
            id: newStepId(),
            enabled: true,
            kind: "timewindow",
            table: option.table,
            column: option.column,
            min: null,
            max: null,
          },
        ];
      });
    },
    [setChain],
  );

  const timeOptions = useMemo(
    () => (doc ? timeColumns(doc, lastTimewindow) : []),
    [doc, lastTimewindow],
  );

  /** The in-flight window as dimming, computed over the visible subgraph. */
  const timelineDim = useMemo<MarkSet | null>(() => {
    if (timeDraft === null || lastTimewindow === null || base === null || doc === null) return null;
    const { column, table } = lastTimewindow;
    const read = timesIn(findColumn(table === "edges" ? doc.edges : doc.nodes, column));
    const { min, max } = timeDraft;
    if (min === null && max === null) return null;
    const inside = (v: CellValue): boolean => {
      const t = read(v);
      if (t === null) return false;
      if (min !== null && t < min) return false;
      if (max !== null && t > max) return false;
      return true;
    };
    const nodes = new Set<string>();
    const links = new Set<string>();
    if (table === "edges") {
      const lit = new Set<string>();
      const touched = new Set<string>();
      for (const link of base.links) {
        const s = endpointId(link.source);
        const t = endpointId(link.target);
        touched.add(s);
        touched.add(t);
        if (link.rows.some((r) => inside(r[column]))) {
          lit.add(s);
          lit.add(t);
        } else {
          links.add(edgeKey(s, t));
        }
      }
      // A node fades when every edge it had fades; one that never had any is
      // the isolated case, which the committed filter would leave alone too.
      for (const node of base.nodes) {
        if (touched.has(node.id) && !lit.has(node.id)) nodes.add(node.id);
      }
    } else {
      for (const node of base.nodes) {
        if (!inside(node.row[column])) nodes.add(node.id);
      }
      for (const link of base.links) {
        const s = endpointId(link.source);
        const t = endpointId(link.target);
        if (nodes.has(s) || nodes.has(t)) links.add(edgeKey(s, t));
      }
    }
    return { nodes, links };
  }, [timeDraft, lastTimewindow, base, doc]);

  /**
   * The expansion preview's line checkboxes write the same `where` the Filter
   * step's own editor writes, on the same ego step, so the two views of the
   * exploration cannot disagree about which edges are walked.
   */
  const handleEgoWhereChange = useCallback(
    (where: EgoWhere | undefined) => {
      setChain((current) => {
        for (let i = current.length - 1; i >= 0; i--) {
          const step = current[i];
          if (step.kind === "ego" && step.enabled) {
            return current.map((s) => {
              if (s.id !== step.id || s.kind !== "ego") return s;
              if (where === undefined) {
                const { where: _dropped, ...rest } = s;
                return rest;
              }
              return { ...s, where };
            });
          }
        }
        return current;
      });
    },
    [setChain],
  );

  /**
   * Clicking a legend entry or a breakdown bar drops a one-value column step
   * onto the chain; clicking the same one again takes it back off.
   */
  const handleToggleValueFilter = useCallback(
    (table: "nodes" | "edges", column: string, value: string) => {
      setChain((current) => {
        const existing = findValueStep(current, table, column, value);
        if (existing) return current.filter((s) => s.id !== existing.id);
        return [
          ...current,
          {
            id: newStepId(),
            enabled: true,
            kind: "column",
            table,
            column,
            op: { kind: "values", selected: [value] },
          },
        ];
      });
    },
    [setChain],
  );

  const exportInput = useCallback(() => {
    if (!doc) return null;
    return {
      doc,
      graph,
      // A graph waiting on the renderer question has not been drawn yet, and a
      // layout that came with it is still waiting to be.
      positions: canvasRef.current?.positions() ?? seedPositionsRef.current ?? undefined,
      style,
      palette,
      colors,
      chain,
      layout,
      layoutParams,
      showIsolated,
      preventOverlap,
      pinned: pinnedIds,
      computed: computedRuns,
      edits: overlay,
      // Where this working set came from, when it came out of a source. The
      // rows travel too, so a shared link opens for anyone; this is what lets
      // whoever has the file go back for more of it.
      // The recipe is the one these rows came by, which the card may have been
      // changed from since, and travels whether or not an engine is attached.
      ...(source === null ? {} : { source }),
    };
  }, [
    doc,
    source,
    graph,
    style,
    palette,
    colors,
    chain,
    layout,
    layoutParams,
    showIsolated,
    preventOverlap,
    pinnedIds,
    computedRuns,
    overlay,
  ]);

  /**
   * What a file that holds the picture waits for: the rankings its sizes and
   * colours go by. The answer is false when another graph has arrived in the
   * meantime, since that isn't the one that was to be saved.
   */
  const ranking = shown.working.length > 0;
  const slowRanking = useSlow(ranking) || exportHeld;
  const slowRows = useSlow(rowsComing !== null);
  const rankingFault =
    shown.failed.length > 0
      ? `${namesOf(shown.failed)} could not be worked out for this graph.`
      : shown.unsettled.length > 0
        ? `${namesOf(shown.unsettled)} did not settle in the time allowed, so its ranking may be off.`
        : null;
  useEffect(() => {
    if (rankingFault !== null) setNotice(rankingFault);
  }, [rankingFault]);
  const rankingRef = useRef({ ranking, exportInput });
  rankingRef.current = { ranking, exportInput };
  const onceRanked = useCallback(() => {
    if (!rankingRef.current.ranking) return Promise.resolve(true);
    setExportHeld(true);
    return new Promise<boolean>((go) => heldExportsRef.current.push(go));
  }, []);
  useEffect(() => {
    if (!ranking) releaseExports(true);
  }, [ranking, releaseExports]);
  /** Whatever render it is called from, the document as it is by then. */
  const exportInputNow = useCallback(() => rankingRef.current.exportInput(), []);

  const onChange = embed?.onChange;
  const reportedRef = useRef<{ made?: unknown; shownAs?: unknown; arranged?: unknown }>({});
  // Only compared, to tell which half of the workspace has changed.
  const made = useMemo(
    () => [doc, computedRuns, overlay, source],
    [doc, computedRuns, overlay, source],
  );
  const shownAs = useMemo(
    () => [style, chain, layout, layoutParams, showIsolated, preventOverlap, pinnedIds],
    [style, chain, layout, layoutParams, showIsolated, preventOverlap, pinnedIds],
  );
  const arranged = useMemo(() => [layoutParams, scriptedTargets], [layoutParams, scriptedTargets]);

  useEffect(() => {
    const work = workRef.current;
    work.now = [made, style, chain, pinnedIds];
    arrangedRef.current = { layout, preventOverlap };
    if (work.arrival === arrivals) return;
    work.arrival = arrivals;
    work.saved = reopenedRef.current ? null : work.now;
    reopenedRef.current = false;
  }, [made, style, chain, pinnedIds, arrivals, layout, preventOverlap]);
  const markSaved = useCallback(() => {
    workRef.current.saved = workRef.current.now;
  }, []);
  const asksToLeave = canReopen || embed?.alone === true;
  useEffect(() => {
    if (!asksToLeave) return;
    const ask = (e: BeforeUnloadEvent) => {
      if (hasWork()) e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [asksToLeave, hasWork]);
  useEffect(() => {
    if (!onChange) return;
    const timer = setTimeout(() => {
      const input = exportInputNow();
      if (!input) return;
      const reported = reportedRef.current;
      reportedRef.current = { made, shownAs, arranged };
      // Until the layout is at rest, the places are the ones from before, and none
      // of those if it is another layout, with the few that are certain already.
      const settled = layoutMovingRef.current && canvasRef.current?.settledPositions();
      const rearranging = settled && reported.arranged && reported.arranged !== arranged;
      if (settled) {
        toldPlacesRef.current = {
          ...(rearranging ? {} : toldPlacesRef.current),
          ...writtenPositions(input.doc, settled),
        };
      }
      onChange({
        ...(reported.made === made ? {} : { tables: writtenTables(input) }),
        ...(reported.shownAs === shownAs ? {} : { view: writtenView(input) }),
        ...(settled && (rearranging || settled.size > 0)
          ? { positions: toldPlacesRef.current }
          : {}),
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [made, shownAs, arranged, onChange, exportInputNow]);

  /** The current session as a link, built on demand because packing costs. */
  const buildLink = useCallback(async () => {
    const input = exportInput();
    if (!input) return null;
    return writeDataLink(input, embed?.appUrl);
  }, [exportInput, embed?.appUrl]);

  /**
   * A gist just written is now where this graph lives; say so in the address
   * bar. Unless it is another graph by now, whose next save would go over it.
   * A kiosk's address keeps the graph that it was set up with, for a reload.
   */
  const handleGistSaved = useCallback(
    (id: string) => {
      if (arrivalsRef.current !== arrivals) return false;
      setGistId(id);
      if (kiosk === null) rewriteUrl(gistLink(id));
      markSaved();
      return true;
    },
    [arrivals, kiosk, rewriteUrl, markSaved],
  );

  const handleExportData = useCallback(
    async (format: ExportFormat) => {
      if ((format === "gexf" || format === "dot") && !(await onceRanked())) return;
      const input = exportInputNow();
      if (!input) return;
      try {
        downloadText(exportAs(format, input));
        if (format === "workspace") markSaved();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Export failed.");
      }
    },
    [exportInputNow, onceRanked, markSaved],
  );

  const appUrl = embed?.appUrl;
  /**
   * The HTML export inlines a bundle built beside the app. Served as a page it
   * sits next to the other assets; embedded there is no "beside us", so it is
   * fetched from wherever the app itself lives.
   */
  const handleExportHtml = useCallback(async () => {
    const input = exportInput();
    if (!input) return;
    try {
      const bundleUrl = appUrl
        ? new URL("standalone.js", appUrl.endsWith("/") ? appUrl : `${appUrl}/`).toString()
        : `${import.meta.env.BASE_URL}standalone.js`;
      downloadText(await exportHtml(input, { bundleUrl, appUrl }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not build the HTML file.");
    }
  }, [exportInput, appUrl]);

  const [exportingImage, setExportingImage] = useState(false);
  const pictureLegend = () =>
    graph !== null && hasLegend(graph)
      ? legendContent(graph, shown.style, palette, colors, edgeColors, shown.unsettled)
      : null;
  const pictureLegendRef = useRef(pictureLegend);
  pictureLegendRef.current = pictureLegend;
  const previewImage = useCallback(
    async ({ legend, ...options }: ImageChoices & { longestSide: number }) =>
      (await canvasRef.current?.exportPng({
        ...options,
        legend: legend ? pictureLegendRef.current() : null,
      })) ?? null,
    [],
  );
  /**
   * Picture exports. SVG is a serialization of the live SVG scene, so it is
   * only offered while that renderer is up. A PNG is the scene repainted
   * offscreen at export scale, whichever renderer is up, which is crisper than
   * any screenshot and owes nothing to the window's size.
   */
  const handleExport = useCallback(
    async (format: ImageFormat, { legend, ...choices }: ImageChoices) => {
      if (!doc || !(await onceRanked())) return;
      const base = `${doc.name.replace(/\.[^.]+$/, "")}-graph`;
      try {
        const options = { ...choices, legend: legend ? pictureLegendRef.current() : null };
        if (format === "svg") {
          const svgText = canvasRef.current?.buildExport(options);
          if (svgText) downloadSvg(svgText, base);
          return;
        }
        const blob = await canvasRef.current?.exportPng(options);
        if (blob) downloadBlob(blob, `${base}.png`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Export failed.");
      }
    },
    [doc, onceRanked],
  );

  const takeFocus = useCallback(() => {
    // Scrolled to, an app that is partly in view would move from under the press.
    if (appRef.current && !appRef.current.contains(activeWithin(root)))
      appRef.current.focus({ preventScroll: true });
  }, [root]);

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (kiosk) return;
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      // Whatever has the focus by the time the question is asked gets it back.
      takeFocus();
      void handleFile(file, true);
    },
    [handleFile, takeFocus, kiosk],
  );

  // What one mark's tooltip lists. Functions rather than lists, because a
  // typed mark can choose its own details; the canvas just asks.
  const nodeAttrsFor = useCallback(
    (d: GraphNode): Column[] => (doc ? nodeDetailColumnsFor(doc, style, d.row) : []),
    [doc, style],
  );
  const edgeAttrsFor = useCallback(
    (l: GraphLink): string[] => (doc ? edgeDetailColumnsFor(doc, style, l.rows) : []),
    [doc, style],
  );

  const visibleRows = useMemo(() => new Set(base?.rows ?? []), [base]);
  const visibleNodeIds = useMemo(() => new Set((base?.nodes ?? []).map((n) => n.id)), [base]);

  const colorColumn = styleColumn(shown.style.nodeColor);
  const showLegend = graph !== null && hasLegend(graph);
  const showTimeline =
    timeOptions.length > 0 &&
    (timelineWanted || lastTimewindow !== null) &&
    !hiddenOverlays.has("timeline");

  /**
   * How many distinct web addresses the current graph would like this machine
   * to fetch pictures from. Counted rather than merely detected, because "42
   * images" and "one image" are different questions to be asked.
   *
   * A graph can arrive from a link, a gist or a file somebody else wrote, and
   * asking for its pictures tells whoever chose the addresses that it was
   * opened, and from where. It can tell more than that, since the values in the
   * graph decide which are asked for, and a script can write them out in the
   * address itself. The question always says so: a graph that was saved and
   * opened again doesn't show whose rows it holds. Every column a script wrote
   * addresses in is named, which is any computed one that has some, since
   * nothing else that computes a column writes text.
   */
  const { heldBackImages, imageHosts, scriptedImages } = useMemo(() => {
    const sources = new Set<string>();
    for (const node of (allowRemoteImages ? null : graph)?.nodes ?? []) {
      if (node.image !== null && isRemoteSource(node.image)) sources.add(node.image);
    }
    const scripted = (sources.size === 0 || !doc ? [] : [doc.nodes, doc.edges]).flatMap((table) =>
      table.columns.filter(
        ({ name, computed }) =>
          computed &&
          table.rows.some((row) => isRemoteSource(imageSource(row[name] ?? null) ?? "")),
      ),
    );
    return {
      heldBackImages: sources.size,
      imageHosts: [...new Set([...sources].map(hostOf))],
      scriptedImages: listed([...new Set(scripted.map(({ name }) => `"${name}"`))]),
    };
  }, [graph, doc, allowRemoteImages]);
  // A no is for the images as they are asked for now. Choosing others asks again.
  const imagesAsked = `${arrivals} ${style.nodeImage}`;
  const [imagesRefused, setImagesRefused] = useState<string | null>(null);
  const askingForImages = heldBackImages > 0 && imagesRefused !== imagesAsked;

  /**
   * A graph too big for the renderer in force is suggested a lighter one,
   * once per document: the reader may have reasons (the SVG export, the
   * crisper marks), so it is an offer, never a switch made for them. The
   * dismissal is keyed to the arrival rather than stored, because the next
   * big file is a new decision, and an edit to this one is not.
   */
  const [rendererPromptFor, setRendererPromptFor] = useState<number | null>(null);
  const marks = base === null ? 0 : base.nodes.length + base.links.length;
  const rendererPrompt =
    kiosk === null && doc !== null && rendererPromptFor !== arrivals
      ? lighterRenderer(marks, renderer, webglAvailable)
      : null;
  // Nobody can answer the question in a kiosk, so there it is not asked. Done
  // while rendering, or the graph would be drawn once by a renderer that the
  // size of it locks up.
  if (picksRenderer && base !== null) {
    const from = rendererPromptFor === arrivals ? renderer : "svg";
    const suited = lighterRenderer(marks, from, webglAvailable) ?? from;
    if (rendererPromptFor !== arrivals) setRendererPromptFor(arrivals);
    if (suited !== renderer) switchRenderer(suited);
  }

  /**
   * Past the WebGL threshold the first paint is itself the problem: an SVG
   * scene of hundreds of thousands of marks locks the page before any toast
   * could be read, let alone clicked. So at that size the question is asked
   * in place of the graph, and the scene is not built until it is answered.
   * One already on stage is left there, since where its nodes are goes with it.
   */
  const [drawn, setDrawn] = useState<number | null>(null);
  const rendererGate = rendererPrompt !== null && marks > WEBGL_SUGGESTION && drawn !== arrivals;
  if (base !== null && doc !== null && !rendererGate && drawn !== arrivals) setDrawn(arrivals);

  const chooseRenderer = useCallback(
    (next: RendererId | null) => {
      setRendererPromptFor(arrivals);
      if (next !== null) handleRendererChange(next);
    },
    [arrivals, handleRendererChange],
  );

  // The sidebar owns the one file input; the empty state's dropzone borrows it.
  // Scoped to our own tree, or embedded it would find the host page's inputs.
  const pickAnyFile = () => {
    appRef.current?.querySelector<HTMLInputElement>("input[type=file]")?.click();
  };

  // With no file loaded there is nothing to set or to count, so the side panels
  // stay out of the layout whatever the user last chose.
  const sidebarCollapsed = collapsed.has("sidebar") || doc === null;
  const tableCollapsed = collapsed.has("table");
  const statsCollapsed = collapsed.has("stats") || graph === null || doc === null;

  return (
    <div
      ref={appRef}
      // Focusable so the keyboard shortcuts have somewhere to arrive.
      // Embedded, a click on the graph is the only thing that tells the host
      // the keys are ours now.
      tabIndex={-1}
      onPointerDown={takeFocus}
      onClick={isEmbedded ? (e) => keepFocus(root, e.nativeEvent) : undefined}
      // `app-empty` is the onboarding showing rather than a graph. It is the
      // whole window, and the tabs that would open panels with nothing in them
      // yet go away with it.
      className={`app${kiosk ? ` app-kiosk app-kiosk-${kiosk.level}` : ""}${doc === null ? " app-empty" : ""}${
        sidebarCollapsed ? " app-sidebar-collapsed" : ""
      }${tableCollapsed ? " app-table-collapsed" : ""}${
        statsCollapsed ? " app-stats-collapsed" : ""
      }`}
      style={
        {
          "--sidebar-width": `${sidebar.size}px`,
          "--sidebar-tabs": `${TABS_WIDTH[tabSize]}px`,
          "--drawer-height": `${drawer.size}px`,
          "--stats-width": `${stats.size}px`,
        } as CSSProperties
      }
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        // Into another part of the app isn't away from it.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      <Sidebar
        tab={sidebarTab}
        onTabChange={setSidebarTab}
        compact={tabSize === "compact"}
        onCompactChange={(compact) => setTabSize(compact ? "compact" : "full")}
        tables={tables}
        dataset={dataset}
        edgeTableIndex={edgeTableIndex}
        nodeTableIndex={nodeTableIndex}
        doc={doc}
        style={style}
        chain={chain}
        chainResults={chained?.steps ?? []}
        graph={graph}
        colors={colors}
        edgeColors={edgeColors}
        selectedId={selectedId}
        showIsolated={showIsolated}
        visible={!sidebarCollapsed}
        layout={layout}
        layoutParams={layoutParams}
        preventOverlap={preventOverlap}
        labelMode={labelMode}
        nodeStyleScope={nodeStyleScope}
        edgeStyleScope={edgeStyleScope}
        onNodeStyleScopeChange={setNodeStyleScope}
        onEdgeStyleScopeChange={setEdgeStyleScope}
        onFile={(f) => void handleFile(f)}
        sourcePanel={sourcePanel}
        onUpdateFile={(f) => void handleUpdateFile(f)}
        canUpdate={src.pending === null}
        onAttributeFile={(f) => void handleAttributeFile(f)}
        onSample={handleSample}
        onClear={handleClear}
        onTableChange={handleTableChange}
        onMappingChange={handleMappingChange}
        onDirectedChange={handleDirectedChange}
        onProject={handleProject}
        onStyleChange={handleStyleChange}
        onChainChange={setChain}
        onShowIsolatedChange={setShowIsolated}
        onCompute={handleCompute}
        onClearComputed={handleClearComputed}
        onShowColumns={handleShowColumns}
        onScript={handleScript}
        onLayoutChange={setLayout}
        onLayoutParamChange={handleLayoutParamChange}
        onPreventOverlapChange={setPreventOverlap}
        layoutActivity={layoutActivity}
        onLayoutPause={handleLayoutPause}
        onSeparate={() => canvasRef.current?.separate()}
        onTidyLabels={() => canvasRef.current?.tidyLabels()}
        onLabelModeChange={setLabelMode}
        onExportImage={() => setExportingImage(true)}
        renderer={renderer}
        onExportData={(format) => void handleExportData(format)}
        onExportHtml={() => void handleExportHtml()}
        onGist={(reference) => void handleGist(reference)}
        onOpenUrl={(url) => void handleOpenUrl(url)}
        onGistSaved={handleGistSaved}
        gistId={gistId}
        buildLink={buildLink}
        appUrl={embed?.appUrl}
        embedded={embedded || kiosk !== null}
        remember={remember}
        exportInput={exportInputNow}
        onceRanked={onceRanked}
      />

      {attributeFile !== null && doc && attributeFile.arrivals === arrivals && (
        <AttributeJoin
          doc={doc}
          file={attributeFile.file}
          onAdd={handleAddAttributes}
          onClose={() => setAttributeFile(null)}
        />
      )}

      {offer !== null && doc && (
        <ReplaceQuestion
          key={offer.request.turn}
          doc={doc}
          file={offer.file}
          onReplace={handleReplace}
          onKeep={() => setOffer((held) => (held === offer ? null : held))}
        />
      )}

      {exportingImage && graph && (
        <ImageExport
          svg={renderer === "svg"}
          hasLegend={pictureLegend() !== null}
          sizesFor={(legend) =>
            canvasRef.current?.pictureSizes(legend ? pictureLegendRef.current() : null) ?? []
          }
          preview={previewImage}
          onSave={(format, choices) => {
            setExportingImage(false);
            void handleExport(format, choices);
          }}
          onClose={() => setExportingImage(false)}
        />
      )}

      <div className="resizer" aria-label="Sidebar width" {...sidebar.handleProps} />

      {/* One control in one place: it rides the sidebar's edge, so collapsing
          and expanding happen wherever that edge currently is. */}
      {doc && (
        <button
          type="button"
          className="panel-toggle sidebar-toggle"
          onClick={() => togglePanel("sidebar")}
          aria-expanded={!sidebarCollapsed}
          title={sidebarCollapsed ? "Show settings" : "Hide settings"}
          aria-label={sidebarCollapsed ? "Show settings" : "Hide settings"}
        >
          <span className="panel-toggle-arrow" aria-hidden="true">
            {sidebarCollapsed ? "›" : "‹"}
          </span>
          {sidebarCollapsed && <span className="panel-toggle-label">Settings</span>}
        </button>
      )}

      {/* The same control on the data pane's edge, turned a quarter turn. */}
      {doc && (
        <button
          type="button"
          className="panel-toggle drawer-toggle"
          onClick={() => togglePanel("table")}
          aria-expanded={!tableCollapsed}
          title={tableCollapsed ? "Show the table" : "Hide the table"}
          aria-label={tableCollapsed ? "Show the table" : "Hide the table"}
        >
          <span className="panel-toggle-arrow" aria-hidden="true">
            {tableCollapsed ? "‹" : "›"}
          </span>
          {tableCollapsed && <span className="panel-toggle-label">Table</span>}
        </button>
      )}

      {/* And once more, mirrored, on the statistics panel's edge. */}
      {graph && doc && (
        <button
          type="button"
          className="panel-toggle stats-toggle"
          onClick={() => togglePanel("stats")}
          aria-expanded={!statsCollapsed}
          title={statsCollapsed ? "Show details" : "Hide details"}
          aria-label={statsCollapsed ? "Show details" : "Hide details"}
        >
          <span className="panel-toggle-arrow" aria-hidden="true">
            {statsCollapsed ? "‹" : "›"}
          </span>
          {statsCollapsed && <span className="panel-toggle-label">Details</span>}
        </button>
      )}

      <div className="workspace">
        <main className="stage">
          {graph && base && doc && rendererGate ? (
            <div className="empty">
              <div className="empty-card">
                <h2 className="empty-title">{marks.toLocaleString()} nodes and edges</h2>
                <p className="empty-tag">
                  {renderer === "svg" ? "SVG" : "Canvas"} will be slow at this size. Choose a
                  renderer. You can change it later in the View menu.
                </p>
                <div className="btn-row">
                  {rendererPrompt === "webgl" && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => chooseRenderer("webgl")}
                    >
                      Use WebGL (recommended)
                    </button>
                  )}
                  {renderer !== "canvas" && (
                    <button
                      type="button"
                      className={rendererPrompt === "canvas" ? "btn btn-primary" : "btn"}
                      onClick={() => chooseRenderer("canvas")}
                    >
                      Use Canvas{rendererPrompt === "canvas" ? " (recommended)" : ""}
                    </button>
                  )}
                  <button type="button" className="btn" onClick={() => chooseRenderer(null)}>
                    Keep {renderer === "svg" ? "SVG" : "Canvas"}
                  </button>
                </div>
              </div>
            </div>
          ) : graph && base && doc ? (
            <>
              <GraphCanvas
                ref={canvasRef}
                graph={graph}
                base={base}
                doc={doc}
                load={arrivals}
                renderer={renderer}
                layout={layout}
                layoutParams={layoutParams}
                scriptedTargets={scriptedTargets}
                preventOverlap={preventOverlap}
                labelMode={labelMode}
                style={shown.style}
                palette={palette}
                colors={colors}
                theme={graphTheme}
                edgeColors={edgeColors}
                edgeAttrsFor={edgeAttrsFor}
                nodeAttrsFor={nodeAttrsFor}
                selection={selection}
                group={shownGroup}
                onSelect={handleSelect}
                onSelectArea={kioskAllows(kiosk, "panels") ? handleSelectArea : undefined}
                selectSeveral={joinsSelection}
                onExpandFrom={
                  selectSeveral || (kiosk && !kiosk.expand) ? undefined : handleExpandFrom
                }
                highlightPath={pathHighlight}
                dimmed={timelineDim}
                seedPositions={seedPositionsRef}
                allowRemoteImages={allowRemoteImages}
                pinned={pinned}
                renames={renames}
                onPinNode={handlePinNode}
                onRendererFailed={handleRendererFailed}
                onSimulationRunning={handleSimulationRunning}
                reducedMotion={reducedMotion}
              />
              {hiddenOverlays.has("toolbar") && kioskAllows(kiosk, "panels") && (
                <button
                  type="button"
                  className={`tool-btn chrome-restore at-${toolbarCorner}`}
                  onClick={showEverything}
                  title={hasKeys ? "Show interface (H)" : undefined}
                >
                  Show interface
                </button>
              )}
              {!hiddenOverlays.has("toolbar") && (
                <div
                  ref={placeToolbar}
                  className={`toolbar at-${toolbarCorner}${
                    toolbarDrag.dragging ? " dragging" : ""
                  }`}
                  title="Drag to move"
                  {...toolbarDrag.handleProps}
                >
                  <NodeSearch
                    doc={doc}
                    graph={graph}
                    style={style}
                    corner={toolbarCorner}
                    hasKeys={hasKeys}
                    onPick={handleSearchPick}
                    inputRef={searchRef}
                  />
                  <span className="tool-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => canvasRef.current?.fit()}
                    title="Fit graph to view"
                  >
                    Fit
                  </button>
                  <button
                    type="button"
                    className="tool-btn"
                    onClick={() => canvasRef.current?.reheat()}
                    title="Runs the layout again from where the nodes are"
                  >
                    Re-run layout
                  </button>
                  {offersSeveral && (
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => setSeveralIn(selectSeveral ? null : arrivals)}
                      aria-pressed={selectSeveral}
                    >
                      Select several
                    </button>
                  )}
                  <span className="tool-sep" aria-hidden="true" />
                  {kioskAllows(kiosk, "app") && (
                    <>
                      <HistoryButton way="Undo" label={undoLabel} onClick={undo} />
                      <HistoryButton way="Redo" label={redoLabel} onClick={redo} />
                      <span className="tool-sep" aria-hidden="true" />
                    </>
                  )}
                  <ViewMenu
                    panels={kioskAllows(kiosk, "app") ? PANELS : KIOSK_READ_PANELS}
                    hasKeys={hasKeys}
                    dragging={toolbarDrag.dragging}
                    hidden={hiddenOverlays}
                    collapsed={collapsed}
                    legendAvailable={showLegend}
                    timelineAvailable={timeOptions.length > 0}
                    timelineShown={showTimeline}
                    theme={themePref}
                    onThemeChange={setThemePref}
                    motion={motionPref}
                    onMotionChange={setMotionPref}
                    renderer={renderer}
                    onRendererChange={handleRendererChange}
                    webglAvailable={webglAvailable}
                    onSetOverlayVisible={setOverlayVisible}
                    onSetPanelOpen={setPanelOpen}
                    onHideAll={hideEverything}
                    onShowAll={showEverything}
                    onHidePanels={hidePanels}
                    onShowPanels={showPanels}
                  />
                  <button
                    type="button"
                    className="overlay-x"
                    onClick={() => setOverlayVisible("toolbar", false)}
                    title="Hide the toolbar"
                    aria-label="Hide the toolbar"
                  >
                    ×
                  </button>
                </div>
              )}
              {showLegend && !hiddenOverlays.has("legend") && (
                <Legend
                  doc={doc}
                  graph={graph}
                  style={shown.style}
                  unsettled={shown.unsettled}
                  palette={palette}
                  colors={colors}
                  edgeColors={edgeColors}
                  chain={chain}
                  corner={legendCorner}
                  toolbarCorner={hiddenOverlays.has("toolbar") ? null : toolbarCorner}
                  onCornerChange={setLegendCorner}
                  onToggleValueFilter={handleToggleValueFilter}
                  onHide={() => setOverlayVisible("legend", false)}
                />
              )}
              {showTimeline && (
                <Timeline
                  doc={doc}
                  options={timeOptions}
                  step={lastTimewindow}
                  draft={timeDraft}
                  corner={timelineCorner}
                  onCornerChange={setTimelineCorner}
                  onPickColumn={handleTimeColumn}
                  onPreview={handleTimePreview}
                  onCommit={handleTimeCommit}
                  onHide={() => setOverlayVisible("timeline", false)}
                />
              )}
              {picked && kiosk?.card && statsCollapsed && (
                <aside className="kiosk-card" aria-live="polite">
                  <h2 className="kiosk-card-title">{picked.label}</h2>
                  <p className="kiosk-card-sub">{connections(picked.degree)}</p>
                  {picked.neighbors.length > 0 && (
                    <p className="kiosk-card-list">
                      {picked.neighbors.slice(0, 8).join(", ")}
                      {picked.neighbors.length > 8
                        ? `, and ${picked.neighbors.length - 8} more`
                        : ""}
                    </p>
                  )}
                </aside>
              )}
              {graph.nodes.length === 0 && (
                <div className="no-match">
                  <p>No rows match the current filters.</p>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="empty" inert={kiosk ? true : undefined}>
                {src.pending !== null ? (
                  <div className="empty-card">
                    <SourceCard
                      key={src.pending.id}
                      mode="open"
                      name={src.pending.name}
                      source={src.pending.source}
                      schema={src.pending.schema}
                      selection={src.pending.selection}
                      onSelectionChange={setPendingSelection}
                      onLoad={() => void handleLoadSource()}
                      loading={src.pendingBusy}
                      onStop={stopSource}
                      onCancel={cancelSource}
                      error={src.pendingError}
                    />
                  </div>
                ) : src.opening ? (
                  <div className="empty-card">
                    <h2 className="empty-title">Opening the file</h2>
                    <p className="empty-tag">
                      The file is read in this browser. A large one can take a while, and one from a
                      link may be downloaded first.
                    </p>
                    <button type="button" className="btn" onClick={stopOpening}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="empty-card empty-start">
                    {!embedded && <h1 className="empty-brand">Network Graph Viewer</h1>}
                    <h2 className="empty-title">Open a table or graph file</h2>
                    <p className="empty-tag">
                      Each row is one connection. You choose which two columns are its ends. The
                      others become attributes.
                    </p>
                    {/* The illustration is four columns of names that must not
                      wrap, so on a narrow screen it scrolls rather than
                      losing the shape it is there to show. */}
                    <div className="example-scroll">
                      <table className="example-table">
                        <thead>
                          <tr className="example-arrow" aria-hidden="true">
                            <td>
                              <span className="arrow-tail" />
                            </td>
                            <td>
                              <span className="arrow-head" />
                            </td>
                            <td colSpan={2} />
                          </tr>
                          <tr>
                            <th>Supervisor</th>
                            <th>Supervisee</th>
                            <th>Department</th>
                            <th>Meetings</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td>Alex Rivera</td>
                            <td>Priya Sharma</td>
                            <td>Engineering</td>
                            <td>4</td>
                          </tr>
                          <tr>
                            <td>Priya Sharma</td>
                            <td>Grace Okafor</td>
                            <td>Engineering</td>
                            <td>4</td>
                          </tr>
                          <tr>
                            <td>Alex Rivera</td>
                            <td>Kenji Mori</td>
                            <td>Operations</td>
                            <td>2</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div className="dropzone">
                      <div className="start-actions">
                        <button type="button" className="btn btn-primary" onClick={pickAnyFile}>
                          Choose a file
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => handleSample(SAMPLES[0])}
                        >
                          Open this example
                        </button>
                      </div>
                      <p className="hint">
                        Or drop one here: CSV, Excel, Parquet, JSON, Cytoscape, GEXF, GraphML, DOT,
                        GML or Pajek.
                      </p>
                    </div>
                    <p className="example-caption">
                      <span className="paste-hint">
                        You can also paste cells from a spreadsheet.{" "}
                      </span>
                      Files are read in this browser, not uploaded.
                    </p>
                    <section>
                      <h3 className="empty-head">Samples</h3>
                      <SampleList onPick={handleSample} />
                    </section>
                    <div className="empty-links">
                      <section>
                        <h3 className="empty-head">GitHub gist</h3>
                        <GistLoad onLoad={(reference) => void handleGist(reference)} />
                      </section>
                      <section>
                        <h3 className="empty-head">File URL</h3>
                        <UrlLoad onOpen={(url) => void handleOpenUrl(url)} />
                      </section>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
          {(error ||
            notice ||
            newChanges.length > 0 ||
            slowRanking ||
            slowRows ||
            scriptsAsked ||
            askingForImages ||
            isOpeningBehind ||
            closed !== null ||
            (pathFrom !== null && statsCollapsed) ||
            (rendererPrompt !== null && !rendererGate)) && (
            <div className="toast-stack">
              {/* Between the drop and the card there is a file to fetch and an
                  engine to start, and with a graph or a card on stage this is
                  the only sign that anything is happening. */}
              {isOpeningBehind && (
                <div className="toast" role="status">
                  <span>Opening the file…</span>
                  <button type="button" className="toast-action" onClick={stopOpening}>
                    Cancel
                  </button>
                </div>
              )}
              {rendererPrompt !== null && !rendererGate && (
                <div className="toast" role="status">
                  <span>
                    {renderer === "svg" ? "SVG" : "Canvas"} is slow with {marks.toLocaleString()}{" "}
                    nodes and edges.
                  </span>
                  <button
                    type="button"
                    className="toast-action"
                    onClick={() => chooseRenderer(rendererPrompt)}
                  >
                    Switch to {rendererPrompt === "webgl" ? "WebGL" : "Canvas"}
                  </button>
                  <button
                    type="button"
                    onClick={() => chooseRenderer(null)}
                    aria-label="Keep the current renderer"
                  >
                    ×
                  </button>
                </div>
              )}
              {/* The panel says it, where that is open. */}
              {pathFrom !== null && statsCollapsed && (
                <div className="toast">
                  <span>Select the destination node.</span>
                  <button type="button" className="toast-action" onClick={cancelPath}>
                    Cancel path
                  </button>
                </div>
              )}
              {slowRows && (
                <div className="toast" role="status">
                  <span>
                    <Message text={rowsComing?.what ?? ""} />
                    {/* Not to be read out each time that it changes. */}
                    {rowsComing?.howFar && <span aria-hidden> {rowsComing.howFar}</span>}
                  </span>
                  <button type="button" className="toast-action" onClick={stopRows}>
                    Stop
                  </button>
                </div>
              )}
              {scriptsAsked && (
                <ScriptQuestion runs={scriptsAsked.runs} onAnswer={scriptsAsked.answer} />
              )}
              {slowRanking && (
                <div className="toast" role="status">
                  <span>
                    Working out {namesOf(shown.working).toLowerCase()}…
                    {exportHeld && " The file is saved once that is done."}
                  </span>
                </div>
              )}
              {doc !== null && askingForImages && (
                <PictureQuestion
                  doc={doc}
                  pictures={heldBackImages}
                  hosts={imageHosts}
                  scripted={scriptedImages}
                  onYes={allowImages}
                  onNo={() => setImagesRefused(imagesAsked)}
                />
              )}
              {error && (
                <div className="toast error" role="alert">
                  <span>
                    <Message text={error} />
                  </span>
                  <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
                    ×
                  </button>
                </div>
              )}
              {newChanges.map((changed, i) => (
                <div key={i} className="toast" role="status">
                  <span>
                    <Message text={filterChange(changed, doc)} />
                  </span>
                  <button
                    type="button"
                    onClick={() => setReadChanges(changedFilters)}
                    aria-label="Dismiss the note on the filter"
                  >
                    ×
                  </button>
                </div>
              ))}
              {notice && (
                <div className="toast" role="status">
                  <span>
                    <Message text={notice} />
                  </span>
                  <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice">
                    ×
                  </button>
                </div>
              )}
              {closed !== null && (
                <div className="toast" role="status">
                  <span>
                    <Message text={`Closed "${closed.name}" with unsaved changes.`} />
                  </span>
                  <button type="button" className="toast-action" onClick={handleReopen}>
                    Reopen
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setClosed(null);
                      forgetClosed();
                    }}
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>
          )}
          {dragOver && <div className="drop-veil">Drop to load</div>}
          {/* Announcements from the path and distance tools, which answer
              without moving focus anywhere a screen reader would follow. */}
          <div className="visually-hidden" role="status" aria-live="polite">
            <Message text={liveMessage} />
          </div>
        </main>

        {doc && (
          <TableDrawer
            doc={doc}
            target={tableTab}
            onTargetChange={setTableTab}
            visibleRows={visibleRows}
            visibleNodeIds={visibleNodeIds}
            selection={selection}
            group={shownGroup}
            onSelect={handleSelect}
            chain={chain}
            onChainChange={setChain}
            onEditCell={handleEditCell}
            onAddRow={handleAddRow}
            onDeleteRow={handleDeleteRow}
            onBulkEdit={editDoc}
            onRenameColumn={handleRenameColumn}
            onDeleteColumn={handleDeleteColumn}
            onUndo={undo}
            onRedo={redo}
            undoLabel={undoLabel}
            redoLabel={redoLabel}
            toolbarHidden={hiddenOverlays.has("toolbar")}
            gripProps={drawer.handleProps}
          />
        )}
      </div>

      {/* The third panel takes its own column, so the graph gets the width back
          when it is put away rather than being covered by it. It takes both
          graphs: the styled one to read colours off, and the structural one it
          counts, which is the same network whatever the styling says. */}
      {graph && base && doc && (
        <>
          <div
            className="resizer resizer-stats"
            aria-label="Info panel width"
            {...stats.handleProps}
          />
          <StatsPanel
            doc={doc}
            rows={filteredRows}
            totalRows={doc.edges.rows.length}
            graph={graph}
            style={style}
            base={base}
            visible={!statsCollapsed}
            resolutions={resolutions}
            colorColumn={graph.ranking ? null : colorColumn}
            palette={palette}
            colors={colors}
            edgeColors={edgeColors}
            chain={chain}
            selection={selection}
            group={shownGroup}
            onKeepGroup={kioskAllows(kiosk, "app") ? () => filterGroup(false) : undefined}
            onHideGroup={kioskAllows(kiosk, "app") ? () => filterGroup(true) : undefined}
            onPinGroup={(pin) =>
              setPinned((held) => {
                const others = held.filter((id) => !shownGroup.has(id));
                return pin ? [...others, ...shownGroup] : others;
              })
            }
            pinned={pinned}
            onTogglePin={handleTogglePin}
            allowRemoteImages={allowRemoteImages}
            egoDepth={lastEgo?.depth ?? null}
            onExpandFrom={handleExpandFrom}
            onEgoDepthChange={handleEgoDepthChange}
            onClearExpand={handleClearExpand}
            egoWhere={lastEgo?.where}
            onEgoWhereChange={handleEgoWhereChange}
            pathArmed={pathFrom !== null}
            onPathFrom={handlePathFrom}
            onCancelPath={cancelPath}
            onDistancesFrom={handleDistancesFrom}
            distancesColumn={distancesColumn}
            onRemoveDistances={(column) => handleDeleteColumn("nodes", column)}
            pathResult={pathResult}
            pathDirected={pathDirected}
            onPathDirectedChange={handlePathDirectedChange}
            onPickRoute={handlePickRoute}
            onClearPath={clearPath}
            onToggleValueFilter={handleToggleValueFilter}
            onSelectNode={handleSelectNode}
            onClose={() => setPanelOpen("stats", false)}
          />
        </>
      )}
      <HoldHint />
    </div>
  );
}
