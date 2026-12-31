import type { Row } from "../types";
import { cellKey } from "./cells";
import { asNumber } from "./parse";

export interface PivotRow {
  key: string;
  /** Null for a sum or an average over a group that holds no numbers. */
  value: number | null;
}

/**
 * One value per group: `count` for its rows, or `sum:<column>` and
 * `avg:<column>` over the cells that hold a number, by `numbersIn` of that
 * column. Largest first, with the groups that have no value at the end.
 */
export function pivot(rows: Row[], groupBy: string, measure: string, read = asNumber): PivotRow[] {
  const counts = new Map<string, number>();
  const sums = new Map<string, { sum: number; seen: number }>();
  const column = measure === "count" ? null : measure.slice(4);
  for (const row of rows) {
    const key = cellKey(row[groupBy]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const v = column === null ? null : read(row[column]);
    if (v === null) continue;
    const held = sums.get(key);
    if (held) {
      held.sum += v;
      held.seen++;
    } else sums.set(key, { sum: v, seen: 1 });
  }

  const result: PivotRow[] = [];
  for (const [key, count] of counts) {
    const held = sums.get(key);
    if (column === null) result.push({ key, value: count });
    else if (held === undefined) result.push({ key, value: null });
    else result.push({ key, value: measure.startsWith("sum:") ? held.sum : held.sum / held.seen });
  }
  return result.sort(
    (a, b) =>
      Number(a.value === null) - Number(b.value === null) ||
      (b.value ?? 0) - (a.value ?? 0) ||
      a.key.localeCompare(b.key),
  );
}
