import { useMemo, type ReactNode } from "react";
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
  /** True when the controls are parked in the same corner; this one steps aside. */
  stacked: boolean;
  onCornerChange: (corner: Corner) => void;
  onToggleValueFilter: (table: "nodes" | "edges", column: string, value: string) => void;
  onHide: () => void;
}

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
  stacked,
  onCornerChange,
  onToggleValueFilter,
  onHide,
}: LegendProps) {
  const drag = useCornerDrag(corner, onCornerChange);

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
