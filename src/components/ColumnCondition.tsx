import { useMemo } from "react";
import type { Column, ColumnFilter, Row } from "../types";
import { isRangeCondition } from "../lib/filter";
import { numbersIn } from "../lib/parse";
import { distinctsOf, numericBinsOf, rangeOf } from "../lib/stats";
import { Histogram } from "./Histogram";

interface ColumnConditionProps {
  rows: Row[];
  column: Column;
  value: ColumnFilter;
  /**
   * Rows to draw the range histogram over, when the caller can say what the
   * condition will actually be tested against: a chain step passes the rows
   * entering it. Left out, there is no histogram, just the inputs.
   */
  binRows?: Row[];
  onChange: (filter: ColumnFilter) => void;
}

const MAX_VALUE_ROWS = 40;

/**
 * The condition half of a column filter: checkboxes for categories, a range
 * for numbers. Shared by the filter chain and anything else that needs to
 * express "this column, these values".
 */
export function ColumnCondition({ rows, column, value, binRows, onChange }: ColumnConditionProps) {
  if (isRangeCondition(value, column)) {
    return (
      <RangeCondition
        rows={rows}
        column={column}
        value={value}
        binRows={binRows}
        onChange={onChange}
      />
    );
  }
  return <ValueCondition rows={rows} column={column} value={value} onChange={onChange} />;
}

/**
 * The checkbox list, in whichever of the two values forms the condition is
 * already in. A step that arrived as a whitelist keeps building one up; a step
 * born from "All" subtracts instead, so unchecking one value on a column with
 * a hundred thousand of them writes one value rather than the other 99,999.
 * Both read as the same list of ticks on screen.
 */
function ValueCondition({ rows, column, value, onChange }: ColumnConditionProps) {
  const values = useMemo(() => distinctsOf(rows, column.name), [rows, column]);
  const excluded = value.kind === "values" && "excluded" in value ? new Set(value.excluded) : null;
  const selected =
    value.kind === "values" && "selected" in value ? new Set(value.selected) : new Set<string>();

  const checked = (key: string) => (excluded ? !excluded.has(key) : selected.has(key));

  const toggle = (key: string) => {
    const next = new Set(excluded ?? selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(
      excluded ? { kind: "values", excluded: [...next] } : { kind: "values", selected: [...next] },
    );
  };

  return (
    <>
      <div className="filter-links">
        <button type="button" onClick={() => onChange({ kind: "values", excluded: [] })}>
          All
        </button>
        <button type="button" onClick={() => onChange({ kind: "values", selected: [] })}>
          None
        </button>
      </div>
      <div className="filter-values">
        {values.slice(0, MAX_VALUE_ROWS).map(({ key, count }) => (
          <label key={key} className="check-item">
            <input type="checkbox" checked={checked(key)} onChange={() => toggle(key)} />
            <span className="check-name">{key === "" ? "(blank)" : key}</span>
            <span className="check-count">{count}</span>
          </label>
        ))}
        {values.length > MAX_VALUE_ROWS && (
          <p className="note">+{values.length - MAX_VALUE_ROWS} more values not shown</p>
        )}
      </div>
    </>
  );
}

function RangeCondition({ rows, column, value, binRows, onChange }: ColumnConditionProps) {
  const read = numbersIn(column);
  const range = useMemo(() => rangeOf(rows, column.name, read), [rows, column.name, read]);
  const current = value.kind === "range" ? value : { kind: "range" as const, min: null, max: null };

  const bins = useMemo(
    () => (binRows === undefined ? null : numericBinsOf(binRows, column.name, read)),
    [binRows, column.name, read],
  );

  const update = (part: "min" | "max", raw: string) => {
    const parsed = raw.trim() === "" ? null : Number(raw);
    onChange({ ...current, [part]: parsed !== null && isNaN(parsed) ? null : parsed });
  };

  return (
    <>
      {bins && (
        <Histogram
          bins={bins}
          min={current.min}
          max={current.max}
          label={column.name}
          onChange={(min, max) => onChange({ ...current, min, max })}
        />
      )}
      <div className="filter-range">
        <input
          type="number"
          placeholder={range ? String(range.min) : "min"}
          value={current.min ?? ""}
          onChange={(e) => update("min", e.target.value)}
          aria-label={`Minimum ${column.name}`}
        />
        <span>to</span>
        <input
          type="number"
          placeholder={range ? String(range.max) : "max"}
          value={current.max ?? ""}
          onChange={(e) => update("max", e.target.value)}
          aria-label={`Maximum ${column.name}`}
        />
      </div>
    </>
  );
}
