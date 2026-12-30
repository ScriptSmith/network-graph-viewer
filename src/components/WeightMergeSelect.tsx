import { WEIGHT_MERGES, type WeightMerge } from "../lib/metrics";

/** How rows from one node to the same other become one weight; unset is the mean. */
export function WeightMergeSelect({
  value,
  onChange,
}: {
  value: WeightMerge | undefined;
  onChange: (merge: WeightMerge) => void;
}) {
  return (
    <>
      <label className="field">
        <span className="field-label">Rows from one node to the same other node</span>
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
      <p className="note">
        The modularity and disparity measures ignore direction, so they then add the two directions
        of a pair together.
      </p>
    </>
  );
}
