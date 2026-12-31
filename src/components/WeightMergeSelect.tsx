import { WEIGHT_MERGES, type WeightMerge } from "../lib/metrics";

/** How rows that are one edge become one weight; unset is the mean. */
export function WeightMergeSelect({
  value,
  undirected,
  drawn,
  onChange,
}: {
  value: WeightMerge | undefined;
  undirected: boolean | undefined;
  /** For a picture rather than a measure, so nothing else adds rows together. */
  drawn?: boolean;
  onChange: (merge: WeightMerge) => void;
}) {
  return (
    <>
      <label className="field">
        <span className="field-label">
          {undirected
            ? "Rows between the same two nodes"
            : "Rows from one node to the same other node"}
        </span>
        <select
          className="control"
          value={value ?? "mean"}
          onChange={(e) => onChange(e.target.value as WeightMerge)}
        >
          {WEIGHT_MERGES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {!undirected && !drawn && (
        <p className="note">
          The community, structural hole and disparity measures ignore direction, so they then add
          the two directions of a pair together.
        </p>
      )}
    </>
  );
}
