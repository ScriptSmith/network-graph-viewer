import { columnsWritten, needsDirection, type ComputedRecipe, type MetricTarget } from "./metrics";

/**
 * What wrote the computed columns, as instructions rather than as the values
 * that came of them, so that "Update data" can work them out again on whatever
 * arrives next. The workspace carries them, a script's code with the rest.
 *
 * A workspace can be a stranger's, so nothing runs because one was opened. A
 * run is made when the reader asks for it, and made again (`replay.ts`) when
 * the reader brings in other rows, after a question if it is a script that the
 * reader hasn't run. A script runs in the sandbox either time.
 */
export type SavedRun = ComputedRecipe | ScriptRecipe | DistanceRecipe;

/**
 * This and the next have no `metrics`, which is how the versions that know only
 * of measures come to pass them over.
 */
export interface ScriptRecipe {
  script: string;
  target: MetricTarget;
  column: string;
  renamed?: ComputedRecipe["renamed"];
}

export interface DistanceRecipe {
  distancesFrom: string;
  column: string;
  renamed?: ComputedRecipe["renamed"];
}

/** The columns a run writes to one of the tables, by the names it gives them. */
export function columnsOf(run: SavedRun, target: MetricTarget): string[] {
  if ("metrics" in run) return columnsWritten(run, target);
  return target === ("script" in run ? run.target : "nodes") ? [run.column] : [];
}

/** Whether the run can write the column only while edges have a direction. */
export const leftOutUndirected = (run: SavedRun, own: string): boolean =>
  "metrics" in run && needsDirection(own);

/** Whether one run writes over all that another did. */
function takesOver(run: SavedRun, held: SavedRun): boolean {
  if (held.renamed !== undefined) return false;
  if ("metrics" in run || "metrics" in held) return JSON.stringify(run) === JSON.stringify(held);
  return (["nodes", "edges"] as const).every(
    (target) => columnsOf(run, target)[0] === columnsOf(held, target)[0],
  );
}

/** Whether a run may have gone by what another had written. */
const mayRead = (run: SavedRun, held: SavedRun): boolean =>
  "script" in run ||
  ("metrics" in run && run.options.weightColumn !== null && columnsOf(held, "edges").length > 0);

/**
 * The runs with one more. They are made again in this order, so one that has
 * been written over since still counts if another may have read it before that.
 */
export function withRun(runs: SavedRun[], run: SavedRun): SavedRun[] {
  const all = [...runs, run];
  return all.filter((held, i) => {
    const over = all.findIndex((later, j) => j > i && takesOver(later, held));
    return over === -1 || all.slice(i + 1, over).some((between) => mayRead(between, held));
  });
}
