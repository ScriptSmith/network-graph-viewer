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
    if (sides === null) return doc.mapping[side];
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
          Links nodes on one side that share a neighbour, weighted by how many they share. Replaces
          both tables.
        </p>
        <p className="note">
          &quot;{SHARED_CHANCE}&quot; is the probability that two nodes of these degrees share at
          least that many neighbours by chance (stochastic degree sequence model).
        </p>
        {doc.undirected && sides === null ? (
          <p className="note">This graph isn&apos;t bipartite.</p>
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
