import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
} from "d3-force";
import type {
  BaseGraph,
  Column,
  Graph,
  GraphDoc,
  GraphLink,
  GraphNode,
  GraphStyle,
  LabelMode,
  Row,
  GraphSelection,
  Table,
} from "../types";
import { isCellStyle, styleColumn } from "../types";
import {
  computeTargets,
  forceAtlas2,
  forceAtlas2Params,
  labelNoverlap,
  layoutWeights,
  LAYOUTS,
  noverlap,
  placeNewcomers,
  type LayoutId,
  type LayoutParams,
  type Point,
} from "../lib/layouts";
import { cellToId, edgeKey, isBlank } from "../lib/cells";
import { hasColumn, presentWeights } from "../lib/doc";
import { endpointId as endpoint, mergedWidthText, weightScale } from "../lib/graph";
import { incidenceOf, nodeIndex, sameStructure } from "../lib/graphIndex";
import { isRemoteSource } from "../lib/images";
import { legendNode, paintLegend, placeLegend, type LegendContent } from "../lib/legend";
import { contentBounds } from "../lib/export";
import { connections, counted, displayCell, formatMetric } from "../lib/format";
import { DEFAULT_COLORS, type GraphTheme, type Palette } from "../theme";
import type {
  MarkSet,
  RendererCallbacks,
  RendererHandle,
  RendererId,
  SharedScene,
  ViewState,
} from "../render";
import { paintScene } from "../render";
import { linkKeyOf } from "../render/appearance";
import { SvgScene } from "../render/SvgScene";
import { CanvasScene } from "../render/CanvasScene";
import { WebglScene } from "../render/WebglScene";

export type { MarkSet } from "../render";

/** A route to light up: its nodes, and its links by `edgeKey` in both directions. */
export type PathHighlight = MarkSet;

export interface GraphCanvasHandle {
  fit: () => void;
  reheat: () => void;
  /** Nudge overlapping nodes apart in place, leaving the layout otherwise alone. */
  separate: () => void;
  /** The same nudge, but against the visible labels' estimated boxes. */
  tidyLabels: () => void;
  /** Travel to one node and put it in the middle at a readable scale. */
  center: (id: string) => void;
  /** Bring one node into view if it is out of it, at the scale the view has. */
  reveal: (id: string) => void;
  /** The scene as a standalone SVG, or null under a renderer that cannot say. */
  buildExport: (options?: PictureOptions) => string | null;
  /**
   * Where every node of the document is, or last was for one that is not on
   * stage. These objects are the only ones that ever hold coordinates: the
   * simulation moves its own copies of the nodes the app has.
   */
  positions: () => Map<string, Point>;
  /**
   * The places that are certain while a layout is still at work: those of the
   * pins, and wherever a script puts the nodes, which a saved graph can't say.
   */
  settledPositions: () => Map<string, Point>;
  /** The scene painted afresh at export scale, under any renderer. */
  exportPng: (options?: PictureOptions) => Promise<Blob | null>;
  /** The size in pixels of a PNG at each scale worth having, the largest first. */
  pictureSizes: (legend: LegendContent | null) => {
    scale: number;
    width: number;
    height: number;
  }[];
  /** Hold the layout simulation where it stands, whoever is running it. */
  pauseLayout: () => void;
  /** Set it moving again from where it stopped. */
  resumeLayout: () => void;
}

export interface PictureOptions {
  /** What a legend beside the graph says, or nothing for no legend. */
  legend?: LegendContent | null;
  /** Leave out the background. */
  transparent?: boolean;
  /** Pixels to one unit of the scene. */
  scale?: number;
  /** The most pixels on either side, for a preview. */
  longestSide?: number;
}

interface GraphCanvasProps {
  /**
   * The graph with its appearance resolved: colours, radii, images, weights.
   * A new object every time any style setting changes.
   */
  graph: Graph;
  /**
   * The same graph before styling, which changes only when the network does.
   *
   * The two are separate props because they answer different questions. Whether
   * the scene has to be rebuilt, the simulation replaced and the view refitted
   * is a question about `base`; whether the marks need repainting is a question
   * about `graph`. Keying the rebuild on `graph` meant that picking a different
   * palette threw away the simulation and re-ran the physics, and the graph
   * visibly flew apart to arrive at the same layout in different colours.
   */
  base: BaseGraph;
  /**
   * The tables `base` was built from, and how many documents had been opened
   * when they arrived. Between them they say what a new `base` is: another
   * document, laid out from the start; the same tables through another filter,
   * laid out again; or the same document edited, whose nodes stay where they
   * are.
   */
  doc?: GraphDoc | null;
  load?: number;
  /**
   * Which painter draws the marks. The scene, the simulation and the keyboard
   * live here whichever is chosen; switching repaints the same layout through
   * a different renderer without reheating anything.
   */
  renderer?: RendererId;
  layout: LayoutId;
  layoutParams: LayoutParams;
  /** Targets for the "script" layout, produced by a user layout script. */
  scriptedTargets?: Map<string, { x: number; y: number }> | null;
  preventOverlap: boolean;
  labelMode: LabelMode;
  style: GraphStyle;
  /** Resolved color sets, so the palette the user picked reaches every mark. */
  palette?: Palette;
  colors: Map<string, string>;
  edgeColors: Map<string, string>;
  /** The colours the marks are drawn with. Values, not a stylesheet: an
   *  exported SVG carries its own attributes and no CSS at all. */
  theme: GraphTheme;
  /**
   * What one edge's tooltip lists. A function rather than a list, because a
   * typed edge can choose its own details; the app compiles the answer.
   */
  edgeAttrsFor?: (l: GraphLink) => string[];
  /** The node side of the same question. */
  nodeAttrsFor?: (d: GraphNode) => Column[];
  selection: GraphSelection | null;
  /** The nodes selected together, when there are several. */
  group?: ReadonlySet<string>;
  /** `add` is a click or a key that adds to what is selected. */
  onSelect: (next: GraphSelection | null, add?: boolean) => void;
  /** Nodes that a rectangle was drawn round, with Shift held. Absent, none can be. */
  onSelectArea?: (ids: string[]) => void;
  /**
   * Whether picking a node adds it to the selection or takes it out again, as
   * it does with Shift held. A finger misses, so a tap beside the nodes then
   * leaves the selection alone, and nothing is muted that may be picked next.
   */
  selectSeveral?: boolean;
  /**
   * Expand the neighbourhood around one node, which a double-click on it asks
   * for. Optional, since a host that offers no exploration should not grow one
   * because someone double-clicked.
   */
  onExpandFrom?: (id: string) => void;
  /**
   * A shortest path to light: painted like hover and selection are, through
   * the restyle path, attributes only, never a scene rebuild.
   */
  highlightPath?: PathHighlight | null;
  /**
   * Marks faded out by the timeline's in-flight window: appearance only, so
   * scrubbing and playback never rebuild the scene. Committing the window to
   * the chain is what changes the structure, and that happens on release.
   */
  dimmed?: MarkSet | null;
  /**
   * Whether node images may be fetched from the web. Off until the reader says
   * otherwise: an image cell in a shared graph is a request to somebody else's
   * server, made from the reader's machine, chosen by whoever wrote the link.
   * Data URIs and inline SVG are unaffected, being part of the graph already.
   */
  allowRemoteImages?: boolean;
  /**
   * Nodes held at their positions whatever layout is running. The simulation
   * side of the pin; the set itself lives with the app so it can be saved.
   */
  pinned?: ReadonlySet<string>;
  /** Nodes that the edit behind this document gave other names, old to new. */
  renames?: ReadonlyMap<string, string>;
  /** Called when a shift-drag pins a node; plain drags never do. */
  onPinNode?: (id: string) => void;
  /**
   * The chosen renderer could not start after all: WebGL2 probed fine but the
   * device failed. The app answers by choosing something that works.
   */
  onRendererFailed?: () => void;
  /**
   * The layout simulation started or stopped, whichever engine is running it.
   * The toolbar's pause control shows and hides on this.
   */
  onSimulationRunning?: (running: boolean) => void;
  /**
   * Positions to seed the next scene with, consumed once. Used when a node is
   * dropped on the canvas and when a file arrives carrying a layout.
   */
  seedPositions?: RefObject<Map<string, { x: number; y: number }> | null>;
  /**
   * Whether to skip the movement that is decoration: layouts settle instead of
   * being watched, the view jumps instead of easing. Resolved by the app from
   * the system preference and the View menu's override, so the canvas takes
   * one answer rather than asking the media query itself.
   */
  reducedMotion?: boolean;
  ref?: Ref<GraphCanvasHandle>;
}

function escapeHtml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * How big a graph will still be settled in one go for a reader who asked for
 * less movement, and how many steps that takes. The tick count is roughly where
 * d3's default decay has the simulation cool anyway.
 */
const SETTLE_LIMIT = 2000;
const SETTLE_TICKS = 200;

/** The widest a PNG export will paint, whatever the scene's extent asks for. */
const PNG_MAX_PIXELS = 8192;
const PNG_MAX_SCALE = 4;

/** The page of an exported picture, with room on the right for a legend. */
function pageFor(nodes: GraphNode[], legend: LegendContent | null | undefined, theme: GraphTheme) {
  const box = contentBounds(nodes, 70);
  return legend ? placeLegend(legend, box, theme) : { page: box, legend: null };
}

/** Layouts that are a simulation left to run, rather than places worked out. */
const SIMULATED: ReadonlySet<LayoutId> = new Set(
  LAYOUTS.filter((l) => l.positions === "physics" || l.positions === "renderer").map((l) => l.id),
);

const EMPTY_PINNED: ReadonlySet<string> = new Set();
const NO_GROUP: ReadonlySet<string> = new Set();
const NO_EDGE_ATTRS = (): string[] => [];
const NO_NODE_ATTRS = (): Column[] => [];

/**
 * Whether an edit put other links in place of the ones there were, as a
 * projection or a change of endpoint columns does. The nodes may be the same
 * ones, but where the old links put them says nothing about the new graph.
 */
function linksReplaced(
  before: GraphLink[],
  after: GraphLink[],
  wasPlaced: (id: string) => boolean,
): boolean {
  if (before.length === 0) return false;
  const was = new Set<string>();
  for (const l of before)
    was.add(linkKeyOf(l)).add(edgeKey(endpoint(l.target), endpoint(l.source)));
  let replaced = 0;
  for (const l of after) {
    if (was.has(linkKeyOf(l))) return false;
    if (wasPlaced(endpoint(l.source)) && wasPlaced(endpoint(l.target))) replaced++;
  }
  return replaced > 1;
}

/**
 * Whether an edit changed where a map puts anything: a coordinate cell, or a
 * node that was not there before. On the geographic layout the cells are the
 * places, so this is the one edit that moves nodes. A column the table did not
 * have was renamed or brought back, and holds what it did.
 */
function coordinatesEdited(
  before: BaseGraph,
  after: BaseGraph,
  had: Table | undefined,
  params: LayoutParams,
): boolean {
  const columns = [params.latColumn, params.lonColumn].filter(
    (c) => typeof c === "string" && had !== undefined && hasColumn(had, c),
  ) as string[];
  const rows = new Map(before.nodes.map((n) => [n.id, n.row]));
  return after.nodes.some((n) => {
    const row = rows.get(n.id);
    return row === undefined || columns.some((c) => row[c] !== n.row[c]);
  });
}

/**
 * The controller behind every renderer: the simulation, the layout forces, the
 * keyboard, the tooltips and the announcements, whichever one paints.
 *
 * One d3-force simulation runs all the layouts. A physics layout is left to its
 * forces, and a computed one pulls each node towards its target, so changing
 * layout is seen as movement. The exception is a layout whose positions are the
 * renderer's: there the WebGL renderer runs the physics, and hands the places
 * back when it has settled.
 *
 * One node at a time is in the tab order, the arrow keys walk the graph from it
 * and Enter selects. A mark that is new needs an `aria-label`, and a new key can't
 * be H, P or /, which are the app's wherever no node has focus.
 */
export function GraphCanvas({
  graph,
  base,
  doc = null,
  load = 0,
  renderer = "svg",
  layout,
  layoutParams,
  scriptedTargets,
  preventOverlap,
  labelMode,
  style,
  palette = DEFAULT_COLORS,
  colors,
  edgeColors,
  theme,
  edgeAttrsFor = NO_EDGE_ATTRS,
  nodeAttrsFor = NO_NODE_ATTRS,
  selection,
  group = NO_GROUP,
  onSelect,
  onSelectArea,
  selectSeveral = false,
  onExpandFrom,
  highlightPath = null,
  dimmed = null,
  seedPositions,
  allowRemoteImages = false,
  pinned = EMPTY_PINNED,
  renames,
  onPinNode,
  onRendererFailed,
  onSimulationRunning,
  reducedMotion: reducedMotionProp = false,
  ref,
}: GraphCanvasProps) {
  const selectedId = selection?.kind === "node" ? selection.id : null;
  const selectedEdge = selection?.kind === "edge" ? selection : null;
  const containerRef = useRef<HTMLDivElement>(null);
  const fitsWhenSeenRef = useRef(false);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  /** Whether the drag in progress has gone anywhere yet. */
  const movedRef = useRef(false);
  const rendererRef = useRef<RendererHandle>(null);

  const simRef = useRef<Simulation<GraphNode, GraphLink> | null>(null);
  const adjacencyRef = useRef<Map<string, Set<string>>>(new Map());
  /** The camera as the live renderer last reported it, so a swap keeps the view. */
  const cameraRef = useRef<{ x: number; y: number; k: number } | null>(null);
  /**
   * The camera as it stood when the departing renderer left the stage. The
   * mounting renderer centres itself through its own zoom behavior, and that
   * reports through `onCameraChange` before the swap effect runs, so by then
   * `cameraRef` holds the newcomer's centering rather than the view being
   * swapped away from. Effect cleanups run before the new renderer mounts,
   * which is why the swap effect's cleanup is where the real view survives.
   */
  const swapCameraRef = useRef<{ x: number; y: number; k: number } | null>(null);
  /**
   * The base whose scene was built from seed positions. Seeds are consumed on
   * first use, but StrictMode re-runs the build effect with the same base and
   * the positions surviving on the nodes; remembering the base keeps the
   * second run as cold as the first, or it would reheat and destroy the
   * arrangement the seeds carried.
   */
  const seededBaseRef = useRef<BaseGraph | null>(null);
  /**
   * Where the document's nodes last were, for the ones a filter takes off the
   * stage: they come back to it, and they are saved with the rest.
   */
  const placesRef = useRef({ load, at: new Map<string, Point>() });
  /**
   * Set for the commit that rebuilds the scene, cleared by the last effect of
   * that same commit. Loading a document changes the pinned set, the layout
   * parameters and the spacing along with the network, and each has an effect
   * that reheats the simulation; the rebuild applied all of them itself, so
   * those effects firing in its commit would only redo, and for a document
   * that arrived with positions destroy, what was just built.
   */
  const justBuiltRef = useRef(false);
  /** The style the marks were last painted with. */
  const styledRef = useRef(style);
  /** What the scene on stage was built from. */
  const builtRef = useRef<{ base: BaseGraph; doc: GraphDoc | null; load: number } | null>(null);
  /**
   * Set for the commit that edited the tables under the scene, with the heat
   * the edit calls for: none, short of a node on the map being sent elsewhere.
   */
  const editRef = useRef<{ kick: number | null } | null>(null);
  const earlyFitRef = useRef(0);
  const baseLabelsRef = useRef<Set<string>>(new Set());
  const hoverNodeRef = useRef<string | null>(null);
  const hoverLinkRef = useRef<GraphLink | null>(null);
  /** Whether the live renderer is the one running the physics right now. */
  const rendererOwnedSimRef = useRef(false);
  /** Paint the marks at the positions the simulation currently holds. */
  const drawRef = useRef<() => void>(() => {});

  const edgeWidth = useMemo(
    () => weightScale(graph.links, isCellStyle(style.edgeWidth), style.edgeWidthCurve ?? "sqrt"),
    [graph, style.edgeWidth, style.edgeWidthCurve],
  );

  /**
   * One arrow marker per stroke color in play: the palette's slots, plus
   * whatever colors the edges brought with them from their own column.
   */
  const arrowColors = useMemo(() => {
    const list = [...palette.categorical];
    for (const l of graph.links) {
      if (l.color !== null && !list.includes(l.color)) list.push(l.color);
    }
    return list;
  }, [graph, palette]);

  // Sources that turned out not to load: a dead link would otherwise leave the
  // browser's broken-image glyph sitting inside the node.
  const [brokenImages, setBrokenImages] = useState<ReadonlySet<string>>(() => new Set());
  const probedImages = useRef<Set<string>>(new Set());
  // The decoded pixels per source, for the painters that draw rather than
  // reference: a canvas cannot name a URL the way an SVG pattern can.
  const imageElsRef = useRef<Map<string, HTMLImageElement>>(new Map());

  /**
   * Whether a source is one this canvas will actually draw: not broken, and
   * not waiting on permission to leave the machine.
   */
  const drawable = (source: string | null): source is string =>
    source !== null && !brokenImages.has(source) && (allowRemoteImages || !isRemoteSource(source));

  /**
   * A pattern per distinct image, not per node: a pattern in bounding-box units
   * sizes itself to whichever circle carries it, so one definition serves every
   * node sharing a picture whatever radius each ended up with.
   */
  const imagePatterns = useMemo(() => {
    const ids = new Map<string, string>();
    for (const node of graph.nodes) {
      if (drawable(node.image) && !ids.has(node.image)) {
        ids.set(node.image, `node-image-${ids.size}`);
      }
    }
    return ids;
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, brokenImages, allowRemoteImages]);

  // Each source is tried once, in an image of its own. Anything that fails
  // drops its pattern and the node falls back to its color. A source waiting
  // on permission is not probed either: the probe is the request.
  useEffect(() => {
    for (const node of graph.nodes) {
      const source = node.image;
      if (!drawable(source) || probedImages.current.has(source)) continue;
      probedImages.current.add(source);
      const probe = new Image();
      // Nothing about which graph is open is any of the far end's business.
      probe.referrerPolicy = "no-referrer";
      probe.onerror = () => {
        setBrokenImages((current) => new Set(current).add(source));
      };
      probe.onload = () => {
        // The raster renderers draw the pixels themselves, so the arrival of
        // a picture is a repaint.
        imageElsRef.current.set(source, probe);
        rendererRef.current?.restyle();
      };
      probe.src = source;
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, allowRemoteImages]);

  // Live values for callbacks created inside effects.
  const liveRef = useRef({
    doc,
    renderer,
    layout,
    layoutParams,
    scriptedTargets,
    preventOverlap,
    labelMode,
    selectedId,
    selectedEdge,
    group,
    onSelect,
    onSelectArea,
    selectSeveral,
    onExpandFrom,
    palette,
    colors,
    edgeColors,
    edgeAttrsFor,
    nodeAttrsFor,
    style,
    brokenImages,
    allowRemoteImages,
    pinned,
    onPinNode,
    theme,
    highlightPath,
    dimmed,
    edgeWidth,
    imagePatterns,
    onSimulationRunning,
  });
  liveRef.current = {
    doc,
    renderer,
    layout,
    layoutParams,
    scriptedTargets,
    preventOverlap,
    labelMode,
    selectedId,
    selectedEdge,
    group,
    onSelect,
    onSelectArea,
    selectSeveral,
    onExpandFrom,
    palette,
    colors,
    edgeColors,
    edgeAttrsFor,
    nodeAttrsFor,
    style,
    brokenImages,
    allowRemoteImages,
    pinned,
    onPinNode,
    theme,
    highlightPath,
    dimmed,
    edgeWidth,
    imagePatterns,
    onSimulationRunning,
  };

  /* ---- Reaching the graph from the keyboard ---- */

  /**
   * A graph is not a list, and tabbing through one node at a time would be a
   * poor way to read even a small one. So there are two movements, and no mode
   * to be in: left and right walk every node in turn, most connected first,
   * which is a tour of the graph; up and down walk the neighbours of wherever
   * you are, which is the structure itself. Enter selects, Escape lets go.
   *
   * Under the SVG renderer focus is a real DOM focus on a real circle, so the
   * browser's own focus ring and a screen reader's own reporting both work.
   * The raster renderers keep the same model on their one focusable surface
   * and draw the ring themselves.
   */
  const orderRef = useRef<string[]>([]);
  const neighborListRef = useRef<Map<string, string[]>>(new Map());
  const focusedIdRef = useRef<string | null>(null);
  /** Whether it has the keyboard now, or only had it last. */
  const hasKeyboardRef = useRef(false);
  /** The node whose tooltip focus or a tap put up, and not the pointer being on it. */
  const cardRef = useRef<string | null>(null);
  const liveRegionRef = useRef<HTMLDivElement>(null);
  // As a ref, the way the other live values are: handlers installed once read
  // it when they run, and a re-render in between is neither needed nor wanted.
  const reducedMotion = useRef(reducedMotionProp);
  reducedMotion.current = reducedMotionProp;

  /** Say something once, for whoever is listening rather than looking. */
  const announce = (message: string): void => {
    const region = liveRegionRef.current;
    if (region) region.textContent = message;
  };

  const describeNode = (d: GraphNode): string => {
    const neighbors = neighborListRef.current.get(d.id)?.length ?? 0;
    const parts = [d.label];
    if (d.label !== d.id) parts.push(d.id);
    if (d.group !== null) parts.push(d.group);
    if (graph.ranking && d.value !== null) parts.push(formatMetric(d.value));
    if (liveRef.current.pinned.has(d.id)) parts.push("pinned");
    // The neighbours are all there is to count where no edge points either way.
    if (!graph.undirected) parts.push(`${d.inDegree} in, ${d.outDegree} out`);
    parts.push(neighbors === 1 ? "1 neighbour" : `${neighbors} neighbours`);
    return parts.join(", ");
  };

  // The stable shared object below reads through these refs, so the freshest
  // closures win without the object itself ever changing identity.
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const drawableRef = useRef(drawable);
  drawableRef.current = drawable;
  const describeNodeRef = useRef(describeNode);
  describeNodeRef.current = describeNode;

  /**
   * One voice for "the layout is moving", whichever engine moves it: the d3
   * simulation's restarts and end event, or the WebGL renderer's own
   * lifecycle.
   */
  const runningRef = useRef(false);
  const notifyRunning = (running: boolean) => {
    runningRef.current = running;
    liveRef.current.onSimulationRunning?.(running);
  };

  // Picking several, a node's card would lie over the next ones to pick, and each
  // gets its label. WebGL has no labels, so there the card is the only name.
  const isInTheWay = () => liveRef.current.selectSeveral && liveRef.current.renderer !== "webgl";

  /**
   * Everything the renderers share: the scene, the way to read the current
   * appearance, and the callbacks that carry interaction back up. One object
   * for the component's whole life, mutated rather than replaced, because a
   * renderer holds it in handlers installed once.
   */
  const [shared] = useState<SharedScene>(() => {
    const view = (): ViewState => {
      const live = liveRef.current;
      const focus = live.selectSeveral ? null : (hoverNodeRef.current ?? live.selectedId);
      return {
        theme: live.theme,
        palette: live.palette,
        colors: live.colors,
        edgeColors: live.edgeColors,
        ranking: graphRef.current.ranking,
        arrows: live.style.arrows && !graphRef.current.undirected,
        undirected: graphRef.current.undirected === true,
        layout: live.layout,
        selectedId: live.selectedId,
        group: live.group,
        selectedEdge:
          live.selectedEdge === null
            ? null
            : { source: live.selectedEdge.source, target: live.selectedEdge.target },
        focusId: focus,
        neighbors: focus ? (adjacencyRef.current.get(focus) ?? null) : null,
        hoverLink: hoverLinkRef.current,
        keyboardFocusId: hasKeyboardRef.current ? focusedIdRef.current : null,
        path: live.highlightPath,
        dimmed: live.dimmed,
        pinned: live.pinned,
        baseLabels: baseLabelsRef.current,
        strokeWidth: (l) => l.width ?? live.edgeWidth(l),
        drawable: (source): source is string => drawableRef.current(source),
        imagePatterns: live.imagePatterns,
        images: imageElsRef.current,
      };
    };
    const callbacks: RendererCallbacks = {
      onSelect: (next, add) => {
        liveRef.current.onSelect(next, add || liveRef.current.selectSeveral);
        // A finger's hover is over before its tap is.
        if (next?.kind === "node" && liveRef.current.selectSeveral) showCardRef.current(next.id);
      },
      onHoverNode: (d, event) => {
        const changed = hoverNodeRef.current !== (d?.id ?? null);
        hoverNodeRef.current = d?.id ?? null;
        if (changed) rendererRef.current?.restyle();
        if (d && event && !isInTheWay()) showTooltipRef.current(event, nodeTooltipRef.current(d));
        else if (changed) hideTooltipRef.current();
      },
      onHoverLink: (l, event) => {
        const changed = hoverLinkRef.current !== l;
        hoverLinkRef.current = l;
        if (changed) rendererRef.current?.restyle();
        if (l && event) showTooltipRef.current(event, linkTooltipRef.current(l));
        if (!l && changed) hideTooltipRef.current();
      },
      onNodeKeyDown: (event, d) => onNodeKeyDownRef.current(event, d),
      onNodeFocus: (d, pressed) => focusNodeRef.current(d.id, { move: false, pressed }),
      onNodeBlur: () => {
        hasKeyboardRef.current = false;
        hoverNodeRef.current = null;
        hideTooltipRef.current();
        rendererRef.current?.restyle();
      },
      onDragStart: (d) => {
        movedRef.current = false;
        disarmSettleFit();
        hideTooltipRef.current();
        // Under a renderer-owned simulation the renderer moves the node; our
        // stopped simulation must not be reheated to fight it.
        if (rendererRef.current?.runsSimulation?.(liveRef.current.layout)) return;
        simRef.current?.alphaTarget(0.25).restart();
        notifyRunning(true);
        d.fx = d.x;
        d.fy = d.y;
      },
      onDragMove: (d, x, y) => {
        movedRef.current = true;
        if (rendererRef.current?.runsSimulation?.(liveRef.current.layout)) {
          d.x = x;
          d.y = y;
          return;
        }
        d.fx = x;
        d.fy = y;
      },
      onDragEnd: (d, x, y, shifted) => {
        // A click ends a drag too, and one with Shift held selects.
        const pin = shifted && movedRef.current;
        if (rendererRef.current?.runsSimulation?.(liveRef.current.layout)) {
          d.x = x;
          d.y = y;
          if (pin && !liveRef.current.pinned.has(d.id)) liveRef.current.onPinNode?.(d.id);
          return;
        }
        simRef.current?.alphaTarget(0);
        if (liveRef.current.pinned.has(d.id) || pin) {
          // Pinned, or being pinned: the dropped spot is the point.
          d.fx = x;
          d.fy = y;
          d.tx = x;
          d.ty = y;
          if (!liveRef.current.pinned.has(d.id)) liveRef.current.onPinNode?.(d.id);
        } else if (liveRef.current.layout === "force" || liveRef.current.layout === "forceatlas2") {
          d.fx = null;
          d.fy = null;
        } else {
          // In static layouts a dragged node keeps its dropped spot.
          d.tx = x;
          d.ty = y;
          d.fx = null;
          d.fy = null;
        }
      },
      onUserCamera: () => {
        disarmSettleFit();
        if (liveRef.current.selectSeveral) hideTooltipRef.current();
      },
      onSimulationState: (running) => notifyRunning(running),
      onCameraChange: (t) => {
        cameraRef.current = { x: t.x, y: t.y, k: t.k };
      },
      onBackgroundClick: () => {
        if (liveRef.current.selectSeveral) hideTooltipRef.current();
        else liveRef.current.onSelect(null);
      },
      onBackgroundDblClick: () => fitRef.current(600),
      // Double-clicking a node is the shortest way to say "and what is around
      // this one": the same act the inspector's button performs, without
      // having to find the button first.
      onNodeDblClick: (node) => liveRef.current.onExpandFrom?.(node.id),
    };
    return {
      scene: { nodes: [], links: [] },
      view,
      callbacks,
      reducedMotion: () => reducedMotion.current,
      describeNode: (d) => describeNodeRef.current(d),
      entryNode: () => focusedIdRef.current ?? orderRef.current[0] ?? null,
    };
  });

  const restyle = () => rendererRef.current?.restyle();

  const computeBaseLabels = () => {
    const { labelMode: mode } = liveRef.current;
    const nodes = shared.scene.nodes;
    const set = new Set<string>();
    if (mode !== "none") {
      if (mode === "all" || nodes.length <= 80) {
        nodes.forEach((n) => set.add(n.id));
      } else {
        [...nodes]
          .sort((a, b) => b.degree - a.degree)
          .slice(0, 25)
          .forEach((n) => set.add(n.id));
      }
    }
    baseLabelsRef.current = set;
  };

  /**
   * `fitOnSettle` refits the view once the simulation runs down, which is the
   * only moment the layout's true extent is known. It is one-shot and belongs
   * to the layout run that asked for it: a drag ending or a pin releasing also
   * runs the simulation out, and neither is a reason to move the camera.
   *
   * A `kick` of zero is a layout that has already been run: the forces are
   * hooked up and nothing moves. Not even one step is taken, since the collide
   * force pushes by distance alone and would move nodes at any temperature.
   * `null` hooks them up to the scene as it now is and leaves the motion alone,
   * be it running, paused or over.
   */
  const applyLayoutForces = (kick: number | null, fitOnSettle = false) => {
    const sim = simRef.current;
    if (!sim) return;
    const { nodes, links } = shared.scene;
    const {
      layout: current,
      layoutParams: params,
      scriptedTargets: scripted,
      preventOverlap: separate,
      style: st,
    } = liveRef.current;
    const { spacing } = st;

    // A renderer-owned layout hands the physics over wholesale: cosmos runs
    // its simulation on the GPU and our simulation stands down until the
    // layout, or the renderer, changes back.
    const owner = rendererRef.current;
    if (owner?.runsSimulation?.(current)) {
      if (kick === null) return;
      sim.stop();
      rendererOwnedSimRef.current = true;
      if (kick > 0) {
        owner.startSimulation?.(kick, fitOnSettle);
        return;
      }
      owner.stopSimulation?.();
      if (fitOnSettle) fitRef.current(0);
      notifyRunning(false);
      return;
    }
    owner?.stopSimulation?.();
    rendererOwnedSimRef.current = false;

    // Start from a clean slate so a layout never inherits the last one's forces.
    for (const name of ["charge", "link", "x", "y", "collide", "fa2"]) sim.force(name, null);

    // A pinned node keeps its spot through every layout change: fixing it is
    // exactly what fx/fy are for, and everything else lets go.
    const held = liveRef.current.pinned;
    const release = (n: GraphNode) => {
      if (held.has(n.id)) {
        n.fx = n.x ?? null;
        n.fy = n.y ?? null;
      } else {
        n.fx = null;
        n.fy = null;
      }
    };

    // Once a worked-out layout is over, its nodes belong where they are: where
    // they were dragged to, or where an edit found them, rather than where the
    // layout would put them if it were asked again.
    const over = kick === 0 || (kick === null && sim.alpha() < sim.alphaMin());
    const stay = over && !SIMULATED.has(current);
    const targets = stay
      ? null
      : current === "script"
        ? (scripted ?? null)
        : computeTargets(current, params, graphRef.current);
    if (stay || targets) {
      for (const n of nodes) {
        const t = targets?.get(n.id);
        if (t) {
          n.tx = t.x * spacing;
          n.ty = t.y * spacing;
        } else if (stay) {
          n.tx = n.x;
          n.ty = n.y;
        }
        release(n);
      }
      sim
        .force("x", forceX<GraphNode>((d) => d.tx ?? 0).strength(0.3))
        .force("y", forceY<GraphNode>((d) => d.ty ?? 0).strength(0.3));
    } else {
      for (const n of nodes) release(n);
      if (current === "forceatlas2") {
        // ForceAtlas2 supplies its own repulsion, attraction and gravity, so
        // it replaces the charge and link forces rather than joining them.
        const { doc } = liveRef.current;
        const asked = layoutWeights(params);
        const weights = doc === null ? asked : presentWeights(doc, asked);
        sim.force("fa2", forceAtlas2(links, forceAtlas2Params(params), weights));
      } else {
        sim
          .force(
            "link",
            forceLink<GraphNode, GraphLink>(links)
              .distance(
                (l) =>
                  (48 + (l.source as GraphNode).radius + (l.target as GraphNode).radius) * spacing,
              )
              .strength(0.35),
          )
          .force(
            "charge",
            forceManyBody<GraphNode>()
              .strength(-260 * spacing * Math.sqrt(spacing))
              .distanceMax(700 * spacing),
          )
          .force("x", forceX<GraphNode>(0).strength(0.03))
          .force("y", forceY<GraphNode>(0).strength(0.03))
          .force(
            "collide",
            forceCollide<GraphNode>((d) => d.radius + 4),
          );
      }
    }

    if (separate && !sim.force("collide")) {
      sim.force("collide", forceCollide<GraphNode>((d) => d.radius + 4).strength(0.9));
    }

    if (kick === null) return;
    if (kick === 0) {
      sim.alpha(0).stop();
      if (fitOnSettle) fitRef.current(0);
      notifyRunning(false);
      return;
    }

    /*
     * Asked for less movement, the layout is run out here instead of over the
     * next few seconds of frames, so it arrives already arranged. The result is
     * the same layout either way: what is skipped is watching it happen, which
     * is the part that is decoration rather than answer.
     *
     * Only up to a size, though. Past a few thousand nodes the settle takes
     * longer than the animation would have, and a page that stops responding is
     * not an improvement on a page that moves.
     */
    if (reducedMotion.current && nodes.length <= SETTLE_LIMIT) {
      sim.alpha(kick).stop();
      sim.tick(SETTLE_TICKS);
      sim.alpha(0);
      drawRef.current();
      if (fitOnSettle) fitRef.current(0);
      notifyRunning(false);
      return;
    }
    sim.alpha(kick).restart();
    notifyRunning(true);
    if (fitOnSettle) {
      sim.on("end.fit", () => {
        sim.on("end.fit", null);
        fitRef.current(500);
      });
    }
  };

  /** Note where everything on stage is, before some of it leaves. */
  const rememberPlaces = () => {
    const places = placesRef.current.at;
    for (const { id, x, y } of shared.scene.nodes) {
      if (Number.isFinite(x) && Number.isFinite(y)) {
        places.set(id, { x: x as number, y: y as number });
      }
    }
  };

  /**
   * A row that was given another id is the same node under a new name, on stage
   * or not. One merged into another is not: that one has a place already.
   */
  const carryPlaces = (before: GraphDoc | null) => {
    if (!renames || renames.size === 0 || before === null) return;
    const places = placesRef.current.at;
    const had = new Set(before.nodes.rows.map((row) => cellToId(row[before.nodeIdColumn])));
    const moved = [...renames].filter(([, id]) => !had.has(id) || renames.has(id));
    const at = moved.map(([was]) => places.get(was));
    for (const [was] of moved) places.delete(was);
    moved.forEach(([, id], i) => at[i] && places.set(id, at[i]));
  };

  /** The user has taken the camera; a fit still waiting on the layout lets go. */
  const disarmSettleFit = () => {
    simRef.current?.on("end.fit", null);
  };

  /** Bring a node into view, but only when it is not already in it. */
  const revealNode = (d: GraphNode, pad = 70): void => {
    const container = containerRef.current;
    const r = rendererRef.current;
    if (!container || !r) return;
    const at = r.screenPoint(d.x ?? 0, d.y ?? 0);
    if (!at) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (at.x >= pad && at.x <= w - pad && at.y >= pad && at.y <= h - pad) return;
    r.centerOn(d.x ?? 0, d.y ?? 0, 0, reducedMotion.current ? 0 : 220);
  };

  /** A node's tooltip, beside the node itself. */
  const showCard = (id: string): void => {
    const datum = shared.scene.nodes.find((n) => n.id === id);
    const anchor = datum && !isInTheWay() ? rendererRef.current?.nodeAnchor(id) : null;
    if (!datum || !anchor) return;
    if (anchor instanceof Element) showTooltipOn(anchor, nodeTooltip(datum));
    else showTooltipAt(anchor.x, anchor.y + 4, nodeTooltip(datum));
    cardRef.current = id;
  };
  const showCardRef = useRef(showCard);
  showCardRef.current = showCard;

  /**
   * Move focus to a node: the renderer's focus, the tooltip, the announcement
   * and the view all follow from here, so nothing can drift out of step with
   * what is actually focused.
   */
  const focusNode = (
    id: string | null,
    options: { move?: boolean; pressed?: boolean } = {},
  ): void => {
    const r = rendererRef.current;
    if (!r) return;
    focusedIdRef.current = id;
    hasKeyboardRef.current = id !== null;
    r.focusNode(id, options);
    if (id === null) {
      hoverNodeRef.current = null;
      hideTooltip();
      restyle();
      return;
    }
    const datum = shared.scene.nodes.find((n) => n.id === id);
    if (!datum) return;
    hoverNodeRef.current = id;
    restyle();
    if (!options.pressed) revealNode(datum);
    showCard(datum.id);
    announce(describeNode(datum));
  };
  const focusNodeRef = useRef(focusNode);
  focusNodeRef.current = focusNode;

  /** Step along one of the two orderings, wrapping at either end. */
  const step = (list: string[], from: string | null, delta: number): string | null => {
    if (list.length === 0) return null;
    const at = from === null ? -1 : list.indexOf(from);
    if (at === -1) return list[delta > 0 ? 0 : list.length - 1];
    return list[(at + delta + list.length) % list.length];
  };

  const onNodeKeyDown = (event: KeyboardEvent, d: GraphNode): void => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const order = orderRef.current;
    const neighbors = neighborListRef.current.get(d.id) ?? [];
    let next: string | null | undefined;

    switch (event.key) {
      case "ArrowRight":
        next = step(order, d.id, 1);
        break;
      case "ArrowLeft":
        next = step(order, d.id, -1);
        break;
      case "ArrowDown":
        next = step(neighbors, null, 1);
        break;
      case "ArrowUp":
        next = step(neighbors, null, -1);
        break;
      case "Home":
        next = order[0];
        break;
      case "End":
        next = order[order.length - 1];
        break;
      case "Enter":
      case " ": {
        event.preventDefault();
        event.stopPropagation();
        const add = event.shiftKey || liveRef.current.selectSeveral;
        liveRef.current.onSelect({ kind: "node", id: d.id }, add);
        announce(
          add && liveRef.current.group.has(d.id)
            ? `${d.id} taken out of the selection`
            : `${d.id} selected`,
        );
        return;
      }
      case "Escape":
        event.stopPropagation();
        hideTooltip();
        announce("");
        liveRef.current.onSelect(null);
        return;
      default:
        return;
    }

    // Arrows and Home/End are ours: the page would otherwise scroll under the
    // graph, and the app's own single-key shortcuts are not meant for someone
    // who is in the middle of reading a network.
    event.preventDefault();
    event.stopPropagation();
    if (next !== undefined && next !== null) focusNode(next);
    else if (neighbors.length === 0) announce(`${d.id} has no neighbours`);
  };
  const onNodeKeyDownRef = useRef(onNodeKeyDown);
  onNodeKeyDownRef.current = onNodeKeyDown;

  /**
   * Ease the view onto the whole graph. The easing is the point: a view that
   * jumps loses the reader's place, where one that travels keeps it. Asked for
   * less movement, it jumps anyway, because keeping someone's place is not
   * worth making them unwell.
   *
   * Out of sight, as in the tab of a notebook that is not the open one, there is no
   * size to fit it to, and it waits until there is.
   */
  const fit = (duration = 600) => {
    const r = rendererRef.current;
    const nodes = shared.scene.nodes;
    if (!r || nodes.length === 0) return;
    fitsWhenSeenRef.current = !containerRef.current?.clientWidth;
    if (fitsWhenSeenRef.current) return;
    if (reducedMotion.current) duration = 0;
    r.fit(contentBounds(nodes, 60), duration);
  };

  // Installed once, alongside handlers that outlive their render, and so
  // reached the same way the repaint is: through a ref.
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (fitsWhenSeenRef.current) fitRef.current(0);
    });
    observer.observe(containerRef.current!);
    return () => observer.disconnect();
  }, []);

  /** Place the tooltip near a point in the container's own coordinates. */
  const showTooltipAt = (px: number, py: number, html: string) => {
    const tip = tooltipRef.current;
    const container = containerRef.current;
    if (!tip || !container) return;
    tip.innerHTML = html;
    tip.style.display = "block";
    const rect = container.getBoundingClientRect();
    let x = px + 16;
    let y = py + 12;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    // On a phone there can be too little room on either side.
    if (x + tw > rect.width - 8) x = Math.max(8, px - tw - 12);
    if (y + th > rect.height - 8) y = Math.max(8, py - th - 10);
    tip.style.transform = `translate(${x}px, ${y}px)`;
  };

  const showTooltip = (event: MouseEvent, html: string) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    showTooltipAt(event.clientX - rect.left, event.clientY - rect.top, html);
    cardRef.current = null;
  };
  const showTooltipRef = useRef(showTooltip);
  showTooltipRef.current = showTooltip;

  /**
   * The same tooltip, anchored to a mark rather than to a pointer. Keyboard
   * focus has no coordinates of its own, and a tooltip that only ever appears
   * under a mouse is one half of the readers cannot get to (WCAG 1.4.13).
   */
  const showTooltipOn = (element: Element | null | undefined, html: string) => {
    const container = containerRef.current;
    if (!container || !element) return;
    const rect = container.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    showTooltipAt(at.left - rect.left + at.width / 2, at.bottom - rect.top, html);
  };

  const hideTooltip = () => {
    const tip = tooltipRef.current;
    if (tip) tip.style.display = "none";
    cardRef.current = null;
  };
  const hideTooltipRef = useRef(hideTooltip);
  hideTooltipRef.current = hideTooltip;

  const nodeTooltip = (d: GraphNode): string => {
    const idLine = d.label !== d.id ? `<div class="tip-sub">${escapeHtml(d.id)}</div>` : "";
    const group = d.group ? `<div class="tip-sub">${escapeHtml(d.group)}</div>` : "";
    const value =
      graph.ranking && d.value !== null
        ? `<div class="tip-sub">${escapeHtml(formatMetric(d.value))}</div>`
        : "";
    // The mark is too small to read a picture in, so the tooltip carries one
    // at a size that can be. The source was vetted on the way in, and a remote
    // one waits on the same permission the mark itself waits on.
    const { brokenImages: broken, allowRemoteImages: allowed } = liveRef.current;
    const remoteAndUnasked = d.image !== null && !allowed && isRemoteSource(d.image);
    const source = d.image !== null && !broken.has(d.image) && !remoteAndUnasked ? d.image : null;
    const image =
      source === null
        ? ""
        : `<img class="tip-image" referrerpolicy="no-referrer" src="${escapeHtml(source)}" />`;
    // The chosen node columns, the way the edge tooltip carries its own.
    const lines = liveRef.current
      .nodeAttrsFor(d)
      .filter((c) => !isBlank(d.row[c.name]))
      .map(
        (c) =>
          `<div class="tip-row"><span>${escapeHtml(c.name)}</span>${escapeHtml(
            displayCell(c, d.row[c.name]),
          )}</div>`,
      )
      .join("");
    const degree = graph.undirected
      ? connections(d.degree)
      : `${d.inDegree} in, ${d.outDegree} out`;
    return (
      `<div class="tip-title">${escapeHtml(d.label)}</div>${idLine}${group}${value}${image}` +
      `${lines}<div class="tip-meta">${degree}</div>`
    );
  };
  const nodeTooltipRef = useRef(nodeTooltip);
  nodeTooltipRef.current = nodeTooltip;

  const linkTooltip = (l: GraphLink): string => {
    const attrs = liveRef.current.edgeAttrsFor(l);
    const name = (e: string | GraphNode) => (typeof e === "string" ? e : e.label);
    const between = graph.undirected ? "–" : "→";
    const head = `<div class="tip-title">${escapeHtml(name(l.source))} ${between} ${escapeHtml(name(l.target))}</div>`;
    const row = l.rows[0] as Row | undefined;
    const lines = row
      ? attrs
          .filter((c) => !isBlank(row[c]))
          .map(
            (c) => `<div class="tip-row"><span>${escapeHtml(c)}</span>${escapeHtml(row[c])}</div>`,
          )
          .join("")
      : "";
    const more =
      l.rows.length > 1
        ? `<div class="tip-meta">+${counted(l.rows.length - 1, "more row")}</div>`
        : "";
    const widthColumn = styleColumn(style.edgeWidth);
    const picked = widthColumn !== null && attrs.includes(widthColumn);
    const drawnBy = picked ? mergedWidthText(l, style) : null;
    const width = drawnBy === null ? "" : `<div class="tip-meta">${escapeHtml(drawnBy)}</div>`;
    return head + lines + more + width;
  };
  const linkTooltipRef = useRef(linkTooltip);
  linkTooltipRef.current = linkTooltip;

  /**
   * Build the scene. Only the network itself brings us back here: new nodes,
   * new links, or the same ones filtered differently. Everything about how they
   * look is the effect below, which does not throw the simulation away, and
   * neither does an edit that leaves the same nodes joined by the same links.
   */
  useLayoutEffect(() => {
    const built = builtRef.current;
    builtRef.current = { base, doc, load };
    const edited =
      built !== null && built.base !== base && built.load === load && built.doc !== doc;
    const mapEdited =
      edited &&
      liveRef.current.layout === "geo" &&
      coordinatesEdited(built.base, base, built.doc?.nodes, liveRef.current.layoutParams);
    if (edited && sameStructure(built.base, base)) {
      shared.scene.nodes.forEach((n, i) => (n.row = base.nodes[i].row));
      shared.scene.links.forEach((l, i) => (l.rows = base.links[i].rows));
      carryPlaces(built.doc);
      editRef.current = { kick: mapEdited ? 0.9 : null };
      return;
    }

    // A simulation on the graphics card only tells the nodes where they are when
    // it stops, and these are the last ones it could tell.
    const ownerWasRunning = rendererOwnedSimRef.current && runningRef.current;
    rendererRef.current?.stopSimulation?.();
    const previous = new Map(shared.scene.nodes.map((n) => [n.id, n]));
    if (placesRef.current.load !== load) placesRef.current = { load, at: new Map() };
    else rememberPlaces();
    const places = placesRef.current.at;
    // An imported layout, or a saved one.
    const seeds = seedPositions?.current ?? null;
    if (seedPositions) seedPositions.current = null;
    if (seeds) for (const [id, at] of seeds) places.set(id, at);
    if (edited) carryPlaces(built.doc);
    // An arrangement most of the graph already has is kept: a layout already
    // run somewhere else, in a GEXF with positions or a shared workspace, or
    // the one on stage before an edit. Any heat at all would let the links pull
    // it toward what would be their equilibrium, so the forces are hooked up
    // and given none. The Layout button is there for whoever wants it re-run.
    // A file with the places of the pins alone was saved with the layout still
    // at work, and says nothing of the others however many are pinned.
    const missing = new Set<string>();
    let pins = 0;
    for (const { id } of base.nodes) {
      if (!places.has(id)) missing.add(id);
      else if (seeds !== null && liveRef.current.pinned.has(id)) pins++;
    }
    const kept =
      seededBaseRef.current === base ||
      (missing.size * 2 <= base.nodes.length - pins &&
        missing.size < base.nodes.length &&
        (seeds !== null ||
          (edited && !linksReplaced(shared.scene.links, graph.links, (id) => places.has(id)))));
    seededBaseRef.current = kept ? base : null;

    const nodes: GraphNode[] = graph.nodes.map((n, i) => {
      const old = previous.get(n.id);
      // Golden-angle spiral seeding: deterministic and roughly circular.
      const angle = i * 2.39996;
      const r = 24 * Math.sqrt(i + 1);
      // A seeded position wins outright; otherwise keep where the node already
      // was, and fall back to a golden-angle spiral for anything brand new.
      const at = places.get(n.id) ?? old;
      const spiral = { x: r * Math.cos(angle), y: r * Math.sin(angle) };
      return {
        ...n,
        x: at?.x ?? spiral.x,
        y: at?.y ?? spiral.y,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
      };
    });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const links: GraphLink[] = graph.links.map((l) => ({
      ...l,
      source: byId.get(endpoint(l.source)) as GraphNode,
      target: byId.get(endpoint(l.target)) as GraphNode,
    }));
    if (kept) placeNewcomers(nodes, links, missing);
    shared.scene.nodes = nodes;
    shared.scene.links = links;
    hoverLinkRef.current = null;

    // Neighbours come off the document's shared incidence rather than a third
    // walk over the links. Keyed on `base`, which is the identity that tracks
    // structure and the identity this effect rebuilds on; `applyStyle` copies
    // nodes in order, so its integers line up with the scene's nodes. A node
    // counts as its own neighbour here, which is what keeps a hovered node lit
    // along with the ring around it.
    const { ids } = nodeIndex(base);
    const { offsets, neighbor } = incidenceOf(base);
    const adjacency = new Map<string, Set<string>>();
    for (let v = 0; v < ids.length; v++) {
      const set = new Set<string>([ids[v]]);
      for (let p = offsets[v]; p < offsets[v + 1]; p++) set.add(ids[neighbor[p]]);
      adjacency.set(ids[v], set);
    }
    adjacencyRef.current = adjacency;
    // Nothing is hovered any more, so the pointer has nothing to leave that would
    // take its tooltip away.
    if (cardRef.current === null || !byId.has(cardRef.current)) hideTooltip();
    hoverNodeRef.current = hasKeyboardRef.current ? cardRef.current : null;

    // The two keyboard orderings. Most connected first in both, because that is
    // the order someone reading a network wants to meet it in, and because it
    // makes the tour deterministic rather than dependent on row order.
    const byDegree = (a: string, b: string) =>
      (byId.get(b)?.degree ?? 0) - (byId.get(a)?.degree ?? 0) || a.localeCompare(b);
    orderRef.current = nodes.map((n) => n.id).sort(byDegree);
    const neighborList = new Map<string, string[]>();
    for (const [id, set] of adjacency) {
      neighborList.set(id, [...set].filter((other) => other !== id).sort(byDegree));
    }
    neighborListRef.current = neighborList;
    // Whoever was focused may not be here any more.
    if (focusedIdRef.current !== null && !byId.has(focusedIdRef.current)) {
      focusedIdRef.current = null;
      hasKeyboardRef.current = false;
      rendererRef.current?.focusNode(null);
    }

    computeBaseLabels();
    rendererRef.current?.build();

    const draw = () => rendererRef.current?.draw();
    drawRef.current = draw;
    justBuiltRef.current = true;

    // After an edit the simulation takes the new nodes over in whatever state
    // it was in, and the camera is not touched.
    if (edited && kept && simRef.current) {
      simRef.current.nodes(nodes);
      if (ownerWasRunning) applyLayoutForces(0.3, true);
      else applyLayoutForces(mapEdited ? 0.9 : null);
      restyle();
      return;
    }

    const sim = forceSimulation<GraphNode, GraphLink>(nodes)
      .velocityDecay(0.45)
      .on("tick", draw)
      .on("end.activity", () => notifyRunning(false));
    simRef.current?.stop();
    simRef.current = sim;

    applyLayoutForces(kept ? 0 : 1, true);
    restyle();

    // Early feedback while the layout is still spreading; the settle fit
    // armed above re-frames whatever it ends as. One that is not spreading has
    // been fitted already, and the camera is the reader's from there.
    window.clearTimeout(earlyFitRef.current);
    if (!kept) earlyFitRef.current = window.setTimeout(() => fit(650), 700);
    // Keyed on the structure alone. `graph` is read here for the appearance the
    // first paint needs, but a change to it on its own is the next effect's.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  // On the way out only, since an edit goes on with the same simulation.
  useLayoutEffect(
    () => () => {
      window.clearTimeout(earlyFitRef.current);
      simRef.current?.stop();
      builtRef.current = null;
    },
    [],
  );

  /**
   * Appearance, written onto the nodes the simulation is already running.
   *
   * `applyStyle` hands back new objects, but the simulation owns the ones on
   * screen, along with their positions and velocities. So the new values are
   * copied across rather than swapped in, and the marks repaint from the same
   * objects the renderer is already bound to.
   *
   * Radius is the one that is not only drawn. The collide radius and the link
   * distance are both read off it, and d3 caches those when a force is
   * initialized, so a resize has to rebuild the forces and nudge the simulation
   * to settle into the room the new sizes need. A recolour does not, and that
   * is the whole difference between this and a rebuild. An edited cell doesn't
   * either: the reader is at work in the table and has asked for no layout. Nor
   * do sizes that only come in after the graph does, when the graph arrived
   * already laid out: the style is then the one it was built with.
   */
  useLayoutEffect(() => {
    let resized = false;
    const incoming = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const live of shared.scene.nodes) {
      const next = incoming.get(live.id);
      if (!next) continue;
      if (live.radius !== next.radius) resized = true;
      live.label = next.label;
      live.group = next.group;
      live.value = next.value;
      live.color = next.color;
      live.image = next.image;
      live.radius = next.radius;
    }

    const incomingLinks = new Map(graph.links.map((l) => [linkKeyOf(l), l]));
    for (const live of shared.scene.links) {
      const next = incomingLinks.get(linkKeyOf(live));
      if (!next) continue;
      live.weight = next.weight;
      live.colorValue = next.colorValue;
      live.color = next.color;
      live.width = next.width;
    }

    computeBaseLabels();
    rendererRef.current?.graphChanged?.();
    restyle();
    drawRef.current();
    const restyled = styledRef.current !== style;
    styledRef.current = style;
    if (editRef.current) applyLayoutForces(editRef.current.kick);
    else if (resized) applyLayoutForces(restyled || seededBaseRef.current === null ? 0.3 : null);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [graph]);

  // Layout and spacing switches morph the existing scene. A rebuild in the
  // same commit already applied them, which covers the mount as well. So has an
  // edit, whose settings changed because it renamed or removed a column.
  useEffect(() => {
    if (justBuiltRef.current || editRef.current) return;
    applyLayoutForces(0.9, true);
    // Physics layouts are still spreading at 700ms, so fit once early for
    // feedback; the settle fit re-frames the layout once it actually ends.
    const early = window.setTimeout(() => fit(650), 700);
    return () => {
      window.clearTimeout(early);
    };
    // Scripted targets are part of the layout: re-running a script while the
    // "script" layout is already chosen changes them and nothing else.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, layoutParams, preventOverlap, style.spacing, scriptedTargets]);

  useEffect(() => {
    computeBaseLabels();
    restyle();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [labelMode, selection, group, selectSeveral, style.arrows, theme, highlightPath, dimmed]);

  // A card from before the switch was pressed would be in the way, or stay for good.
  useEffect(() => hideTooltipRef.current(), [selectSeveral]);

  // Pinning holds the node where it stands; unpinning hands it back to the
  // layout, which is the same act as switching layouts, so the same code runs
  // it, with just enough heat for the released node to drift home. A document
  // load replaces the set wholesale, and the rebuild has already honoured it.
  useEffect(() => {
    if (justBuiltRef.current || editRef.current) return;
    applyLayoutForces(0.08);
    // The name a node is read out by says that it is pinned.
    rendererRef.current?.graphChanged?.();
    restyle();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [pinned]);

  // A changed pattern set repaints; the SVG renderer swaps its own defs from
  // the prop in the same commit.
  useEffect(() => {
    restyle();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [imagePatterns]);

  /**
   * A renderer swap repaints the same scene through the new painter: same
   * nodes, same simulation, same camera. Nothing reheats, which is what makes
   * the swap cheap enough to offer as a setting.
   */
  useLayoutEffect(() => {
    const r = rendererRef.current;
    if (!justBuiltRef.current && r) {
      r.build();
      // A camera-less renderer (WebGL owns its own) refits instead of restoring.
      if (swapCameraRef.current && r.transform() !== null) r.setTransform(swapCameraRef.current);
      else fitRef.current(0);
      // The element that had the focus went with the old renderer.
      hasKeyboardRef.current = false;
      r.restyle();
      r.draw();
      // Only when the physics changes hands: a renderer-owned layout was
      // falling back to plain force under the old renderer, or the old renderer
      // was the one simulating. A plain SVG-to-canvas swap reheats nothing.
      const shouldOwn = r.runsSimulation?.(liveRef.current.layout) === true;
      if (shouldOwn || rendererOwnedSimRef.current) applyLayoutForces(0.3, shouldOwn);
    }
    return () => {
      // Leaving WebGL there is no view to carry: cosmos kept its camera to
      // itself, so `cameraRef` still describes some renderer before it.
      swapCameraRef.current = renderer === "webgl" ? null : cameraRef.current;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [renderer]);

  // Declared after every effect that consults it, so it runs last in each
  // commit and the rebuild's stand-down lasts exactly that one commit.
  useEffect(() => {
    justBuiltRef.current = false;
    editRef.current = null;
  });

  useImperativeHandle(ref, () => ({
    fit: () => fit(600),
    reheat: () => {
      applyLayoutForces(0.9, true);
    },
    separate: () => {
      noverlap(shared.scene.nodes);
      simRef.current?.alpha(0.05).restart();
      window.setTimeout(() => fit(500), 60);
    },
    tidyLabels: () => {
      // Only the labels actually on screen push anything around: the base
      // set, plus whatever hover or selection has forced visible is
      // transient and not worth re-arranging the graph for.
      const visible = new Map<string, string>();
      for (const node of shared.scene.nodes) {
        if (baseLabelsRef.current.has(node.id)) visible.set(node.id, node.label);
      }
      labelNoverlap(shared.scene.nodes, visible, liveRef.current.pinned);
      simRef.current?.alpha(0.05).restart();
      window.setTimeout(() => fit(500), 60);
    },
    center: (id: string) => {
      const r = rendererRef.current;
      const node = shared.scene.nodes.find((n) => n.id === id);
      if (!r || !node) return;
      // Zoomed out the label would arrive unreadable, so the travel also
      // brings the scale up to one; zoomed in it stays where the reader put it.
      r.centerOn(node.x ?? 0, node.y ?? 0, 1, reducedMotion.current ? 0 : 450);
    },
    reveal: (id: string) => {
      const node = shared.scene.nodes.find((n) => n.id === id);
      if (node) revealNode(node, 0);
    },
    buildExport: (options = {}) => {
      const r = rendererRef.current;
      const nodes = shared.scene.nodes;
      if (!r?.exportSvg || nodes.length === 0) return null;
      const { theme } = liveRef.current;
      const { page, legend } = pageFor(nodes, options.legend, theme);
      return r.exportSvg(
        page,
        options.transparent ? null : theme.surface,
        legend && legendNode(legend),
      );
    },
    pictureSizes: (legend) => {
      const { nodes } = shared.scene;
      if (nodes.length === 0) return [];
      const { page } = pageFor(nodes, legend, liveRef.current.theme);
      const most = Math.min(PNG_MAX_SCALE, PNG_MAX_PIXELS / Math.max(page.width, page.height));
      return [most, most / 2, most / 4].map((scale) => ({
        scale,
        width: Math.round(page.width * scale),
        height: Math.round(page.height * scale),
      }));
    },
    positions: () => {
      rendererRef.current?.syncPositions?.();
      rememberPlaces();
      return new Map(placesRef.current.at);
    },
    settledPositions: () => {
      rendererRef.current?.syncPositions?.();
      rememberPlaces();
      const places = placesRef.current.at;
      const settled = new Map<string, Point>();
      if (liveRef.current.layout === "script" && liveRef.current.scriptedTargets) {
        for (const { id, x = 0, y = 0, tx = x, ty = y } of shared.scene.nodes) {
          settled.set(id, { x: tx, y: ty });
        }
      }
      for (const id of liveRef.current.pinned) {
        const at = places.get(id);
        if (at) settled.set(id, at);
      }
      return settled;
    },
    pauseLayout: () => {
      const r = rendererRef.current;
      if (rendererOwnedSimRef.current && r?.pauseSimulation) {
        r.pauseSimulation();
        return;
      }
      simRef.current?.stop();
      notifyRunning(false);
    },
    resumeLayout: () => {
      const r = rendererRef.current;
      if (rendererOwnedSimRef.current && r?.resumeSimulation) {
        r.resumeSimulation();
        return;
      }
      // Picks up at whatever alpha the pause froze; an already-cold run just
      // ends again, which reads as nothing happening because nothing should.
      simRef.current?.restart();
      notifyRunning(true);
    },
    exportPng: async ({ legend: content, transparent, scale: asked = 2, longestSide } = {}) => {
      const { nodes, links } = shared.scene;
      if (nodes.length === 0) return null;
      // A GPU simulation may hold fresher positions than the nodes do.
      rendererRef.current?.syncPositions?.();
      const { page: box, legend } = pageFor(nodes, content, liveRef.current.theme);
      // The scene is repainted at export scale rather than screenshotted, so
      // the file is crisp whatever the window looked like; the scale gives
      // way when the layout's extent would ask for an absurd surface.
      const longest = Math.max(box.width, box.height);
      const scale = Math.min(asked, (longestSide ?? PNG_MAX_PIXELS) / longest);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(box.width * scale));
      canvas.height = Math.max(1, Math.round(box.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D is unavailable in this browser.");
      if (!transparent) {
        ctx.fillStyle = liveRef.current.theme.surface;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
      const view: ViewState = {
        ...shared.view(),
        // Transient pointer and keyboard state has no place in a file.
        hoverLink: null,
        keyboardFocusId: null,
      };
      paintScene(ctx, nodes, links, view, { exportSafe: true });
      if (legend) paintLegend(ctx, legend);
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("PNG encoding failed."))),
          "image/png",
        );
      });
    },
  }));

  /**
   * Shift and a drag over the background select what the rectangle has in it.
   * Taken on the way down, before the renderer's own drag to pan hears of it.
   * The places are asked of the renderer, so it is one piece of code for three.
   */
  useEffect(() => {
    const container = containerRef.current;
    const marquee = marqueeRef.current;
    if (!container || !marquee) return;
    const at = (event: MouseEvent) => {
      const { left, top } = container.getBoundingClientRect();
      return { x: event.clientX - left, y: event.clientY - top };
    };
    const placesOnScreen = () => {
      const r = rendererRef.current;
      r?.syncPositions?.();
      return shared.scene.nodes.flatMap((node) => {
        const [x, y] = [node.x ?? 0, node.y ?? 0];
        const centre = r?.screenPoint(x, y);
        const edge = r?.screenPoint(x + node.radius, y);
        return centre && edge ? [{ id: node.id, ...centre, radius: edge.x - centre.x }] : [];
      });
    };
    const onDown = (event: MouseEvent) => {
      if (!event.shiftKey || event.button !== 0) return;
      if (!liveRef.current.onSelectArea) return;
      const from = at(event);
      const places = placesOnScreen();
      if (places.some(({ x, y, radius }) => Math.hypot(x - from.x, y - from.y) <= radius + 2)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const box = { left: from.x, top: from.y, right: from.x, bottom: from.y };
      const onMove = (moved: MouseEvent) => {
        const to = at(moved);
        box.left = Math.min(from.x, to.x);
        box.top = Math.min(from.y, to.y);
        box.right = Math.max(from.x, to.x);
        box.bottom = Math.max(from.y, to.y);
        marquee.hidden = false;
        marquee.style.transform = `translate(${box.left}px, ${box.top}px)`;
        marquee.style.width = `${box.right - box.left}px`;
        marquee.style.height = `${box.bottom - box.top}px`;
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("mouseup", onUp, true);
        marquee.hidden = true;
        // The click that follows is over the background, and would let go of it all.
        const swallow = (click: MouseEvent) => click.stopPropagation();
        container.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => container.removeEventListener("click", swallow, true));
        const inside = places.filter(
          ({ x, y }) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
        );
        if (inside.length > 0) liveRef.current.onSelectArea?.(inside.map(({ id }) => id));
      };
      window.addEventListener("mousemove", onMove, true);
      window.addEventListener("mouseup", onUp, true);
    };
    container.addEventListener("mousedown", onDown, true);
    return () => container.removeEventListener("mousedown", onDown, true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ids for the bits the svg points at. Two canvases are never mounted at once,
  // so a fixed id is safe, and a shadow root scopes them anyway.
  const helpId = "graph-keys-help";
  return (
    <div className="graph-canvas" ref={containerRef}>
      {renderer === "svg" && (
        <SvgScene
          ref={rendererRef}
          shared={shared}
          theme={theme}
          arrowColors={arrowColors}
          imagePatterns={imagePatterns}
        />
      )}
      {renderer === "canvas" && <CanvasScene ref={rendererRef} shared={shared} />}
      {renderer === "webgl" && (
        <WebglScene ref={rendererRef} shared={shared} onFailed={() => onRendererFailed?.()} />
      )}
      <div className="graph-tooltip" ref={tooltipRef} />
      <div className="marquee" ref={marqueeRef} hidden />
      <p id={helpId} className="visually-hidden">
        Left and right arrows move through every node, most connected first. Up and down move
        between the neighbours of the current node. Enter selects it, Shift and Enter adds it to the
        selection, Escape clears the selection.
      </p>
      {/* Written to directly rather than rendered from state: focus moves on
              every arrow press, and re-rendering the whole canvas to say so
              would be a great deal of work to announce one name. React is given
              no children here, so nothing it owns is being overwritten. */}
      <div ref={liveRegionRef} className="visually-hidden" role="status" aria-live="polite" />
    </div>
  );
}
