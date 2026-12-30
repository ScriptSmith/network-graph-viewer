import { WEIGHT_MERGES, type WeightMerge } from "../lib/metrics";

/** How rows joining the same two nodes become one weight; unset is the mean. */
export function WeightMergeSelect({
  value,
  onChange,
}: {
  value: WeightMerge | undefined;
  onChange: (merge: WeightMerge) => void;
}) {
  return (
    <label className="field">
      <span className="field-label">Rows joining the same two nodes</span>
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
  );
}
