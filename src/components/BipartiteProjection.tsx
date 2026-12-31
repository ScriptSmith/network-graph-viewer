import { useMemo, useState } from "react";
import type { GraphDoc } from "../types";
import { nodeLabels } from "../lib/doc";
import { bipartiteSides, SHARED_CHANCE, type ProjectionSide } from "../lib/project";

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
    for (const [id, on] of sides.of) {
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
        <p className="note">
          Nodes with many links share some counterparts by luck alone. So each link also gets a{" "}
          <em>{SHARED_CHANCE}</em>: how likely two nodes with as many links as these are to share at
          least that many, if who links to whom were random (the stochastic degree sequence model).
          Filter by it to leave the weak links out.
        </p>
        {doc.undirected && sides === null ? (
          <p className="note">The nodes of this graph do not fall into two such kinds.</p>
        ) : (
          <>
            {sides !== null && sides.guessed > 0 && (
              <p className="warn">
                This graph is in {sides.guessed} separate parts, and no column of the nodes tells
                the two kinds apart. Which side of each part goes with which is a guess from the way
                its rows are written, so some parts can be the wrong way round. To settle it, add a
                column to the Nodes table with one value for each kind.
              </p>
            )}
            <div className="btn-row">
              <button type="button" className="btn" onClick={() => onProject("source")}>
                Keep {nameOf("source")}
              </button>
              <button type="button" className="btn" onClick={() => onProject("target")}>
                Keep {nameOf("target")}
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  );
}
