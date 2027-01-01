import type { CellValue, Column } from "../types";
import type { Progress } from "./metrics";

export function formatNumber(v: number): string {
  return v.toLocaleString("en-GB", { maximumFractionDigits: 1 });
}

/**
 * A cell as it should read on screen. Computed metrics get rounded, because
 * seventeen digits of PageRank is noise; imported values are shown exactly as
 * they arrived, because those digits are the user's and might mean something.
 */
export function displayCell(column: Column, value: CellValue): string {
  if (value === null || value === undefined) return "";
  if (column.computed && typeof value === "number") {
    return Number.isInteger(value) ? String(value) : formatMetric(value);
  }
  return String(value);
}

/** Three significant digits, and never fewer than the whole number has. */
export function formatMetric(v: number | null): string {
  if (v === null || !isFinite(v)) return "–";
  if (Math.abs(v) >= 100) return Math.round(v).toLocaleString("en-GB");
  return Number(v.toPrecision(3)).toString();
}

/** How many edges a node has, where they have no direction to be told apart by. */
export const connections = (n: number): string => (n === 1 ? "1 connection" : `${n} connections`);

/** How many of a thing there are, with its name in the singular where it is one. */
export const counted = (n: number, one: string): string =>
  `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;

/** How far a long run is: "Closeness: 40%", or "Closeness…" where that isn't known. */
export const progressWords = ({ on, share }: Progress): string =>
  share === undefined ? `${on}…` : `${on}: ${Math.floor(100 * share)}%`;

/** Names as they read in a sentence: "a, b and c". */
export const listed = (names: string[]): string => new Intl.ListFormat("en-GB").format(names);
