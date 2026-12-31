import { useMemo, useState } from "react";
import type { GraphDoc } from "../types";
import { nodeLabels } from "../lib/doc";
import { bipartiteSides, type ProjectionSide } from "../lib/project";

/**
 * For two-mode edge lists (dishes-ingredients, people-events): fold one side
 * away and link the survivors by what they shared. Tucked behind a disclosure
 * because on a one-mode graph it is a way to make a mess.
 */
export function BipartiteProjection({
  doc,
  labelColumn,
  onProject,
}: {
  doc: GraphDoc;
  labelColumn: string | null;
  onProject: (keep: ProjectionSide) => void;
}) {
  // Finding the sides goes over the whole graph, so not before anyone looks.
  const [open, setOpen] = useState(false);
  const sides = useMemo(() => (open && doc.undirected ? bipartiteSides(doc) : null), [open, doc]);

  /** What to call a side: by its column, or without one by a node or two on it. */
  const nameOf = (side: ProjectionSide): string => {
    if (sides === null) return `${side}s`;
    const labels = nodeLabels(doc, labelColumn);
    const names: string[] = [];
    for (const [id, on] of sides) {
      if (on === side) names.push(labels.get(id) ?? id);
      if (names.length > 2) return `${names.slice(0, 2).join(", ")}…`;
    }
    return names.join(", ");
  };

  return (
    <details className="load-other" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Bipartite projection</summary>
      <div className="load-other-body">
        <p className="note">
          {doc.undirected
            ? "For a graph with two kinds of node, each connected only to the other."
            : "For an edge list whose two columns are different kinds of thing."}{" "}
          Keeps one side, links two of its nodes wherever they share a counterpart, and weights the
          link by the shared count. Replaces both tables; undo brings the original back.
        </p>
        {doc.undirected && sides === null ? (
          <p className="note">The nodes of this graph do not fall into two such kinds.</p>
        ) : (
          <div className="btn-row">
            <button type="button" className="btn" onClick={() => onProject("source")}>
              Keep {nameOf("source")}
            </button>
            <button type="button" className="btn" onClick={() => onProject("target")}>
              Keep {nameOf("target")}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}
