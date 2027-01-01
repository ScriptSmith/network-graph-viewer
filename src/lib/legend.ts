/**
 * What the legend says, for the panel over the graph and for the one that an
 * exported picture takes along, and the drawing of the second. The same marks
 * are laid out once and then painted or written as SVG, so that the two kinds
 * of file agree.
 */
import type { Graph, GraphDoc, GraphStyle } from "../types";
import { styleColumn } from "../types";
import { GRAPH_FONT, NEUTRAL, OTHER_GROUP, type GraphTheme, type Palette } from "../theme";
import type { ExportBox } from "./export";
import { formatMetric } from "./format";
import { CENTRALITY_TOKENS } from "./graph";
import { isEstimate, type CentralityKind } from "./metrics";

const RANK_LABELS: Record<string, string> = {
  "metric:degree": "Degree",
  "metric:betweenness": "Betweenness",
  "metric:closeness": "Closeness",
  "metric:eigenvector": "Eigenvector",
};

export interface LegendEntry {
  name: string;
  color: string;
  /** What a click filters to; null for a bucket that stands for several values. */
  value: string | null;
}

export interface LegendContent {
  ranking: { label: string; colors: string[] } | null;
  nodes: { column: string | null; entries: LegendEntry[] };
  edges: { column: string | null; entries: LegendEntry[] };
}

/** The groups that have a color, which a palette has only so many of. */
const keyed = (groups: string[], colors: Map<string, string>): LegendEntry[] =>
  groups.flatMap((name) => {
    const color = colors.get(name);
    return color === undefined ? [] : [{ name, color, value: name }];
  });

const bucket = (name: string): LegendEntry => ({ name, color: NEUTRAL, value: null });

export function legendContent(
  graph: Graph,
  style: GraphStyle,
  palette: Palette,
  colors: Map<string, string>,
  edgeColors: Map<string, string>,
  /** The rankings that ran out of time before they settled. */
  unsettled: readonly CentralityKind[],
): LegendContent {
  const column = styleColumn(style.nodeColor);

  const nodes = keyed(graph.groups, colors);
  if (graph.unranked) nodes.push(bucket("No value"));
  else if (graph.groups.length > 0) {
    if (graph.groups.length > nodes.length) nodes.push(bucket(OTHER_GROUP));
    if (graph.nodes.some((n) => n.group === null)) nodes.push(bucket("No value"));
  }

  const edges = keyed(graph.edgeGroups, edgeColors);
  if (graph.edgeGroups.length > edges.length) edges.push(bucket(OTHER_GROUP));

  let ranking: LegendContent["ranking"] = null;
  if (graph.ranking) {
    const by = CENTRALITY_TOKENS[style.nodeColor];
    const { min, max } = graph.ranking;
    const label = [
      RANK_LABELS[style.nodeColor] ?? column ?? "Value",
      `${formatMetric(min)} to ${formatMetric(max)}`,
      ...(by !== undefined && isEstimate(by, graph.nodes.length) ? ["(estimated)"] : []),
      ...(by !== undefined && unsettled.includes(by) ? ["(did not settle)"] : []),
    ].join(" ");
    ranking = { label, colors: palette.sequential };
  }
  return {
    ranking,
    nodes: { column, entries: nodes },
    edges: { column: styleColumn(style.edgeColor), entries: edges },
  };
}

/** Which of the two tables the values of the node colours are matched against. */
export function legendNodeTable(doc: GraphDoc, column: string | null): "nodes" | "edges" {
  return column !== null && doc.nodes.columns.some((c) => c.name === column) ? "nodes" : "edges";
}

/* ---- In a file ---- */

const FONT_SIZE = 12;
const ROW = 20;
const PAD = 16;
const MARK = 18;
const RAMP_WIDTH = 120;
/** Names are cut here, or one long one would make the page twice as wide. */
const NAME_LIMIT = 36;
/** How wide a picture gets before the legend grows with it. */
const FULL_SIZE = 1100;

type LegendMark =
  | { kind: "text"; x: number; y: number; text: string; bold: boolean }
  | { kind: "dot"; x: number; y: number; color: string }
  | { kind: "line"; x: number; y: number; color: string }
  | { kind: "ramp"; x: number; y: number; colors: string[] };

export interface PlacedLegend {
  marks: LegendMark[];
  x: number;
  y: number;
  /** From the legend's own units to the graph's. */
  scale: number;
  ink: string;
}

const fontOf = (bold: boolean) => `${bold ? 600 : 400} ${FONT_SIZE}px ${GRAPH_FONT}`;

function measure(text: string, bold: boolean): number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * FONT_SIZE * 0.6;
  ctx.font = fontOf(bold);
  return ctx.measureText(text).width;
}

const cut = (name: string): string => {
  const letters = [...name];
  return letters.length > NAME_LIMIT ? `${letters.slice(0, NAME_LIMIT - 1).join("")}…` : name;
};

/** The page that a picture of `box` and its legend take, side by side. */
export function placeLegend(
  content: LegendContent,
  box: ExportBox,
  theme: GraphTheme,
): { page: ExportBox; legend: PlacedLegend } {
  const marks: LegendMark[] = [];
  let y = PAD;
  let width = 0;
  const say = (text: string, x: number, bold = false) => {
    marks.push({ kind: "text", x, y: y + FONT_SIZE, text, bold });
    width = Math.max(width, x + measure(text, bold));
  };
  const gap = () => {
    if (marks.length > 0) y += ROW / 2;
  };
  if (content.ranking) {
    say(content.ranking.label, 0, true);
    y += ROW;
    marks.push({ kind: "ramp", x: 0, y: y + 2, colors: content.ranking.colors });
    width = Math.max(width, RAMP_WIDTH);
    y += ROW;
  }
  for (const [kind, { column, entries }] of [
    ["dot", content.nodes],
    ["line", content.edges],
  ] as const) {
    if (entries.length === 0) continue;
    gap();
    if (column !== null) {
      say(cut(column), 0, true);
      y += ROW;
    }
    for (const { name, color } of entries) {
      marks.push({ kind, x: 0, y: y + FONT_SIZE - 4, color });
      say(cut(name), MARK);
      y += ROW;
    }
  }
  const scale = Math.max(1, Math.max(box.width, box.height) / FULL_SIZE);
  return {
    page: {
      ...box,
      width: box.width + (width + PAD) * scale,
      height: Math.max(box.height, (y + PAD) * scale),
    },
    legend: { marks, x: box.x + box.width, y: box.y, scale, ink: theme.label },
  };
}

export function paintLegend(ctx: CanvasRenderingContext2D, legend: PlacedLegend): void {
  ctx.save();
  ctx.translate(legend.x, legend.y);
  ctx.scale(legend.scale, legend.scale);
  ctx.globalAlpha = 1;
  ctx.textAlign = "left";
  for (const mark of legend.marks) {
    if (mark.kind === "text") {
      ctx.font = fontOf(mark.bold);
      ctx.fillStyle = legend.ink;
      ctx.fillText(mark.text, mark.x, mark.y);
    } else if (mark.kind === "dot") {
      ctx.fillStyle = mark.color;
      ctx.beginPath();
      ctx.arc(mark.x + 5, mark.y, 5, 0, Math.PI * 2);
      ctx.fill();
    } else if (mark.kind === "line") {
      ctx.fillStyle = mark.color;
      ctx.fillRect(mark.x, mark.y - 1.5, 12, 3);
    } else {
      const ramp = ctx.createLinearGradient(mark.x, 0, mark.x + RAMP_WIDTH, 0);
      mark.colors.forEach((color, i) => ramp.addColorStop(i / (mark.colors.length - 1), color));
      ctx.fillStyle = ramp;
      ctx.fillRect(mark.x, mark.y, RAMP_WIDTH, 10);
    }
  }
  ctx.restore();
}

const RAMP_ID = "legend-ramp";

export function legendNode(legend: PlacedLegend): SVGGElement {
  const make = (name: string, attrs: Record<string, string | number>) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  };
  const group = make("g", {
    "aria-label": "Legend",
    transform: `translate(${legend.x} ${legend.y}) scale(${legend.scale})`,
  }) as SVGGElement;
  for (const mark of legend.marks) {
    if (mark.kind === "text") {
      const text = make("text", {
        x: mark.x,
        y: mark.y,
        "font-size": FONT_SIZE,
        "font-weight": mark.bold ? 600 : 400,
        fill: legend.ink,
      });
      text.textContent = mark.text;
      group.append(text);
    } else if (mark.kind === "dot") {
      group.append(make("circle", { cx: mark.x + 5, cy: mark.y, r: 5, fill: mark.color }));
    } else if (mark.kind === "line") {
      group.append(
        make("rect", { x: mark.x, y: mark.y - 1.5, width: 12, height: 3, fill: mark.color }),
      );
    } else {
      const ramp = make("linearGradient", { id: RAMP_ID });
      mark.colors.forEach((color, i) =>
        ramp.append(make("stop", { offset: i / (mark.colors.length - 1), "stop-color": color })),
      );
      group.append(
        ramp,
        make("rect", {
          x: mark.x,
          y: mark.y,
          width: RAMP_WIDTH,
          height: 10,
          fill: `url(#${RAMP_ID})`,
        }),
      );
    }
  }
  return group;
}
