import type { BaseGraph, GraphDoc } from "../types";
import { deleteColumn, retypeColumn, setColumnRole } from "./bulk";
import { compoundKey, edgeKeys } from "./cells";
import { applyComputedColumns, hasColumn, nameNow, presentWeights } from "./doc";
import { tableOf } from "./edit";
import { listed, progressWords } from "./format";
import { buildBaseGraph, endpointId } from "./graph";
import { distanceMethod, metricMethod, scriptMethod, type Method } from "./methods";
import {
  hopsColumn,
  METRICS,
  sameMetricGraph,
  toMetricGraph,
  type MetricRunResult,
  type Progress,
} from "./metrics";
import { computeMetrics, runScriptInWorker, type MetricRun, type RunWatch } from "./metrics/runner";
import { columnsOf, type SavedRun } from "./runs";
import {
  interpretResult,
  normalizeEdgeKeys,
  sameScriptGraph,
  toScriptGraph,
} from "./script/payload";
import { writtenTo } from "./setup";

/** Making the runs that `runs.ts` describes, the first time and again. */

/** What came of a run, with what each of its columns has to say for itself. */
export interface MadeRun extends MetricRun {
  method: (own: string) => Method;
}

/**
 * Make a run on a graph that the filters named here have left, or on the whole
 * one, whatever filters there are, when they are null.
 */
export async function makeRun(
  run: SavedRun,
  graph: BaseGraph,
  doc: GraphDoc,
  filters: string[] | null,
  watch?: RunWatch,
): Promise<MadeRun> {
  const subject = {
    nodes: graph.nodes.length,
    edges: graph.links.length,
    undirected: graph.undirected,
    ...(filters === null ? { filters: [], whole: true as const } : { filters }),
  };
  if ("metrics" in run) {
    const weights = presentWeights(doc, run.options);
    // Not how the column is read, which is a function, and no worker can be sent one.
    const options = { ...run.options, weightColumn: weights.weightColumn };
    const made = await computeMetrics(toMetricGraph(graph, weights), run.metrics, options, watch);
    return { ...made, method: (own) => metricMethod(own, options, made.result.summary, subject) };
  }
  const { column: name } = run;
  if ("script" in run) {
    const { script, target } = run;
    const { result, elapsedMs } = await runScriptInWorker(script, toScriptGraph(graph, doc), {
      signal: watch?.signal,
    });
    const given = interpretResult(target === "edges" ? "edge" : "node", result).values ?? {};
    const values = target === "edges" ? normalizeEdgeKeys(given) : given;
    const written = [{ name, type: "number" as const, values }];
    return {
      result: columns(target === "nodes" ? written : [], target === "edges" ? written : []),
      elapsedMs,
      offMainThread: true,
      method: () => scriptMethod(script, subject),
    };
  }
  const from = run.distancesFrom;
  const hops = hopsColumn(toMetricGraph(graph), from, name);
  if (hops === null) throw new Error(`There is no "${from}" in the graph.`);
  return {
    result: columns([hops], []),
    elapsedMs: 0,
    offMainThread: false,
    method: () => distanceMethod(from, subject),
  };
}

/** Whether a run made on this graph would be given the same on the one there is now. */
export function givenTheSame(
  run: SavedRun,
  graph: BaseGraph,
  doc: GraphDoc,
  now: BaseGraph,
): boolean {
  if ("script" in run) return sameScriptGraph(graph, now, doc);
  const weights = "metrics" in run ? presentWeights(doc, run.options) : null;
  return sameMetricGraph(toMetricGraph(graph, weights), toMetricGraph(now, weights));
}

const columns = (
  nodeColumns: MetricRunResult["nodeColumns"],
  edgeColumns: MetricRunResult["edgeColumns"],
): MetricRunResult => ({ nodeColumns, edgeColumns, summary: {} });

/** Whether a script that ran had a value for anything in the graph. */
function gaveValues({ nodeColumns, edgeColumns }: MetricRunResult, graph: BaseGraph): boolean {
  const [values] = [...nodeColumns, ...edgeColumns].map((c) => c.values);
  const has = (key: string) => Object.hasOwn(values, key) && values[key] !== null;
  return nodeColumns.length > 0
    ? graph.nodes.some((node) => has(node.id))
    : graph.links.some((link) =>
        edgeKeys(endpointId(link.source), endpointId(link.target), graph.undirected).some(has),
      );
}

/** How many measures are said by name while they are being worked out. */
const MOST_NAMED = 3;

/** What a run works out, in words. */
function wordsFor(run: SavedRun): string {
  if (!("metrics" in run)) return `"${nameNow(run.renamed, run.column) ?? run.column}"`;
  const names = METRICS.filter((m) => run.metrics.includes(m.id)).map((m) => m.name);
  const rest = names.length - MOST_NAMED;
  return listed(rest > 1 ? [...names.slice(0, MOST_NAMED), `${rest} more`] : names);
}

/** The columns a run writes, each as one key. A later run can write one too. */
const keysOf = (run: SavedRun): string[] =>
  (["nodes", "edges"] as const).flatMap((table) =>
    columnsOf(run, table).map((own) => compoundKey(table, nameNow(run.renamed, own) ?? own)),
  );

/** The columns a run wrote, with the type and the use they were given since. */
function asDeclared(doc: GraphDoc, was: GraphDoc, run: SavedRun): GraphDoc {
  let next = doc;
  for (const target of ["nodes", "edges"] as const) {
    for (const own of columnsOf(run, target)) {
      const held = writtenTo(run, own, tableOf(was, target));
      const name = writtenTo(run, own, tableOf(next, target));
      const column = tableOf(was, target).columns.find((c) => c.name === held);
      if (name === null || column === undefined) continue;
      next = retypeColumn(next, target, name, column.type);
      next = setColumnRole(next, target, name, column.role);
    }
  }
  return next;
}

/**
 * Make the runs again on other rows, over the whole graph: the filters may name
 * the very columns being worked out. The columns keep what was declared of them
 * in the document from before, `was`. A script or a distance that no longer
 * works costs its own column and no more, and `lost` says why for each. So does
 * one the reader would not have run. Each run is said as it begins and as it goes
 * on. The signal ends the one that is under way, and no other begins.
 */
export async function makeRunsAgain(
  was: GraphDoc,
  doc: GraphDoc,
  runs: SavedRun[],
  {
    refused,
    signal,
    say,
  }: {
    refused?: ReadonlySet<SavedRun>;
    signal?: AbortSignal;
    say?: (what: string, howFar?: string) => void;
  } = {},
): Promise<{ doc: GraphDoc; lost: ReadonlyMap<string, string> }> {
  let next = doc;
  const lost = new Map<string, string>();
  for (const [i, run] of runs.entries()) {
    signal?.throwIfAborted();
    const place = runs.length > 1 ? ` (${i + 1} of ${runs.length})` : "";
    const what = `Working out ${wordsFor(run)}${place}…`;
    say?.(what);
    const onProgress = (progress: Progress) => say?.(what, progressWords(progress));
    const graph = buildBaseGraph(next, { showIsolated: true });
    try {
      if (refused?.has(run)) throw new Error("Its script came with the graph and wasn't run.");
      const { result, method } = await makeRun(run, graph, next, null, { signal, onProgress });
      if ("script" in run && !gaveValues(result, graph)) {
        throw new Error("The script gave no values for this graph.");
      }
      next = asDeclared(applyComputedColumns(next, result, run.renamed, method), was, run);
      for (const key of keysOf(run)) lost.delete(key);
    } catch (e) {
      if ("metrics" in run) throw e;
      const name = nameNow(run.renamed, run.column);
      const why = e instanceof Error ? e.message : "The script failed.";
      const stop = /[.!?]$/.test(why) ? "" : ".";
      const gone = `"${name}" could not be worked out on the new rows and is gone. ${why}${stop}`;
      for (const key of keysOf(run)) lost.set(key, gone);
      // One that an earlier run wrote is not what this one made of it.
      const target = "script" in run ? run.target : "nodes";
      const older = writtenTo(run, run.column, tableOf(next, target));
      if (older !== null) next = deleteColumn(next, target, older);
    }
  }
  return { doc: next, lost };
}

/**
 * What to say of the computed columns that were there before other rows came in
 * and aren't any more. `lost` has the words for those that could not be made
 * again. A file from before there was a record of every run has columns that
 * nothing makes again either.
 */
export function columnsGone(
  was: GraphDoc,
  now: GraphDoc,
  runs: SavedRun[],
  lost: ReadonlyMap<string, string>,
): string[] {
  const gone = (["nodes", "edges"] as const).flatMap((table) =>
    was[table].columns.flatMap(({ name, computed }) =>
      computed && !hasColumn(now[table], name) ? [{ name, key: compoundKey(table, name) }] : [],
    ),
  );
  const made = new Set(runs.flatMap(keysOf));
  const said = [...lost.values()];
  for (const recorded of [true, false]) {
    const unsaid = gone.filter(({ key }) => !lost.has(key) && made.has(key) === recorded);
    if (unsaid.length === 0) continue;
    const names = listed([...new Set(unsaid.map(({ name }) => `"${name}"`))]);
    const [are, were] = unsaid.length === 1 ? ["is", "it was"] : ["are", "they were"];
    said.push(`${names} could not be worked out on the new rows and ${are} gone.`);
    if (!recorded) said.push(`The graph has no record of how ${were} made.`);
  }
  if (gone.length > 0) said.push(`Undo brings ${gone.length === 1 ? "it" : "them"} back.`);
  return said;
}
