import type { Graph } from "../types";
import { endpointId } from "../lib/graph";
import { counted } from "../lib/format";

interface GroupDetailsProps {
  graph: Graph;
  /** The selected nodes that are on screen. */
  group: ReadonlySet<string>;
  pinned: ReadonlySet<string>;
  onSelectNode: (id: string | null) => void;
  /** Absent, like `onHide`, where there is no filter list to take it back in. */
  onKeepOnly?: () => void;
  onHide?: () => void;
  onPin: (pin: boolean) => void;
}

/** Names listed before the rest are counted. */
const LISTED = 12;

export function GroupDetails({
  graph,
  group,
  pinned,
  onSelectNode,
  onKeepOnly,
  onHide,
  onPin,
}: GroupDetailsProps) {
  const nodes = graph.nodes.filter(({ id }) => group.has(id));
  const between = graph.links.filter(
    (link) => group.has(endpointId(link.source)) && group.has(endpointId(link.target)),
  ).length;
  const isPinned = nodes.every(({ id }) => pinned.has(id));
  return (
    <section className="node-details" aria-label="Selected nodes">
      <header className="insp-head">
        <h3>{counted(nodes.length, "node")} selected</h3>
        <button
          type="button"
          className="insp-close"
          onClick={() => onSelectNode(null)}
          title="Clear the selection"
          aria-label="Clear the selection"
        >
          ×
        </button>
      </header>
      <p className="insp-meta">{counted(between, "edge")} between them</p>
      <ul className="group-list">
        {nodes.slice(0, LISTED).map(({ id, label }) => (
          <li key={id}>
            <button type="button" className="btn-link" onClick={() => onSelectNode(id)}>
              {label}
            </button>
          </li>
        ))}
        {nodes.length > LISTED && (
          <li className="note">and {(nodes.length - LISTED).toLocaleString()} more</li>
        )}
      </ul>
      <div className="btn-row">
        {onKeepOnly && (
          <button type="button" className="btn" onClick={onKeepOnly} title="Adds a filter">
            Show only these
          </button>
        )}
        {onHide && (
          <button type="button" className="btn" onClick={onHide} title="Adds a filter">
            Hide
          </button>
        )}
        <button
          type="button"
          className="btn"
          onClick={() => onPin(!isPinned)}
          title={isPinned ? "Let the layout place them again" : "Keep them in place"}
        >
          {isPinned ? "Unpin" : "Pin"}
        </button>
      </div>
    </section>
  );
}
