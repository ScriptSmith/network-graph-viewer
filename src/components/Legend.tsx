import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Corner, Graph, GraphDoc, GraphStyle } from "../types";
import { findValueStep, type FilterStep } from "../lib/filter";
import { legendContent, legendNodeTable, type LegendEntry } from "../lib/legend";
import type { CentralityKind } from "../lib/metrics";
import { useCornerDrag } from "../useCornerDrag";
import type { Palette } from "../theme";

interface LegendProps {
  doc: GraphDoc;
  graph: Graph;
  style: GraphStyle;
  /** The rankings that ran out of time before they settled. */
  unsettled: CentralityKind[];
  palette: Palette;
  colors: Map<string, string>;
  edgeColors: Map<string, string>;
  chain: FilterStep[];
  corner: Corner;
  /** Where the controls are parked, if they are there. In their way, this one steps aside. */
  toolbarCorner: Corner | null;
  onCornerChange: (corner: Corner) => void;
  onToggleValueFilter: (table: "nodes" | "edges", column: string, value: string) => void;
  onHide: () => void;
}

/** What is left free beside the toolbar on its side, and beside the legend on the other. */
const MARGINS = 14 + 36;

/**
 * The color key, and a way into the filter chain: clicking an entry pins the
 * graph to that one value, clicking it again lets the rest back in. It rides
 * faint over the graph until it is hovered, so it stays out of the picture
 * while still saying what the colors mean, and it can be dragged into whichever
 * corner the graph is not using.
 */
export function Legend({
  doc,
  graph,
  style,
  unsettled,
  palette,
  colors,
  edgeColors,
  chain,
  corner,
  toolbarCorner,
  onCornerChange,
  onToggleValueFilter,
  onHide,
}: LegendProps) {
  const drag = useCornerDrag(corner, onCornerChange);
  const { ref } = drag;

  // On the same edge of a narrow stage the two don't fit beside each other.
  const [isCrowded, setCrowded] = useState(false);
  useEffect(() => {
    const legend = ref.current!;
    const stage = legend.parentElement!;
    const toolbar = stage.querySelector<HTMLElement>(".toolbar");
    if (toolbar === null) return;
    const observer = new ResizeObserver(() =>
      setCrowded(toolbar.offsetWidth + legend.offsetWidth + MARGINS > stage.clientWidth),
    );
    for (const element of [legend, stage, toolbar]) observer.observe(element);
    return () => observer.disconnect();
  }, [ref, toolbarCorner]);
  const isSameEdge = toolbarCorner?.split("-")[0] === corner.split("-")[0];
  const stacked = toolbarCorner === corner || (isSameEdge && isCrowded);

  const { ranking, nodes, edges } = useMemo(
    () => legendContent(graph, style, palette, colors, edgeColors, unsettled),
    [graph, style, palette, colors, edgeColors, unsettled],
  );

  const item = (
    key: string,
    entry: LegendEntry,
    mark: ReactNode,
    table: "nodes" | "edges",
    column: string | null,
  ) => {
    if (entry.value === null || column === null) {
      return (
        <span key={key} className="legend-item">
          {mark}
          {entry.name}
        </span>
      );
    }
    const value = entry.value;
    const active = findValueStep(chain, table, column, value) !== undefined;
    return (
      <button
        key={key}
        type="button"
        className={active ? "legend-item legend-pick active" : "legend-item legend-pick"}
        onClick={() => onToggleValueFilter(table, column, value)}
        aria-pressed={active}
        title={active ? `Show everything again` : `Show only ${entry.name}`}
      >
        {mark}
        {entry.name}
      </button>
    );
  };

  return (
    <div
      ref={drag.ref}
      className={`legend at-${corner}${stacked ? " stacked" : ""}${
        drag.dragging ? " dragging" : ""
      }`}
      aria-label="Legend"
      title="Drag to move"
      {...drag.handleProps}
    >
      {ranking && (
        <span className="legend-item">
          <span
            className="legend-gradient"
            style={{ background: `linear-gradient(90deg, ${ranking.colors.join(",")})` }}
          />
          <span>{ranking.label}</span>
        </span>
      )}
      {nodes.column !== null && nodes.entries.length > 0 && (
        <span className="legend-head">{nodes.column}</span>
      )}
      {nodes.entries.map((e) =>
        item(
          `n${e.name}`,
          e,
          <span className="legend-dot" style={{ background: e.color }} />,
          legendNodeTable(doc, nodes.column),
          nodes.column,
        ),
      )}
      {edges.column !== null && edges.entries.length > 0 && (
        <span className="legend-head">{edges.column}</span>
      )}
      {/* Edge entries are marked with a line rather than a dot, which says which
          is which without a caption the node entries do not have. */}
      {edges.entries.map((e) =>
        item(
          `e${e.name}`,
          e,
          <span className="legend-line" style={{ background: e.color }} />,
          "edges",
          edges.column,
        ),
      )}
      <button
        type="button"
        className="overlay-x"
        onClick={onHide}
        title="Hide the legend"
        aria-label="Hide the legend"
      >
        ×
      </button>
    </div>
  );
}
