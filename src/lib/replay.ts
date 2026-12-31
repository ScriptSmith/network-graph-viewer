import type { BaseGraph, GraphDoc } from "../types";
import { edgeKeys } from "./cells";
import { applyComputedColumns, nameNow, presentWeights } from "./doc";
import { buildBaseGraph, endpointId } from "./graph";
import { distanceMethod, metricMethod, scriptMethod, type Method } from "./methods";
import { listed } from "./format";
import { hopsColumn, METRICS, toMetricGraph, type MetricRunResult } from "./metrics";
import { computeMetrics, runScriptInWorker, type MetricRun } from "./metrics/runner";
import type { SavedRun } from "./runs";
import { interpretResult, normalizeEdgeKeys, toScriptGraph } from "./script/payload";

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
): Promise<MadeRun> {
  const subject = {
    nodes: graph.nodes.length,
    edges: graph.links.length,
    undirected: graph.undirected,
    ...(filters === null ? { filters: [], whole: true as const } : { filters }),
  };
  if ("metrics" in run) {
    const options = { ...run.options, ...presentWeights(doc, run.options) };
    const made = await computeMetrics(toMetricGraph(graph, options), run.metrics, options);
    return { ...made, method: (own) => metricMethod(own, options, made.result.summary, subject) };
  }
  const { column: name } = run;
  if ("script" in run) {
    const { script, target } = run;
    const { result, elapsedMs } = await runScriptInWorker(script, toScriptGraph(graph, doc));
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

/**
 * Make the runs again on other rows, over the whole graph: the filters may name
 * the very columns being worked out. A script or a distance that no longer
 * works costs its own column and no more, and `lost` says which and why. So does
 * one the reader would not have run. Each run is said as it begins, and none
 * begins once the signal has been given.
 */
export async function makeRunsAgain(
  doc: GraphDoc,
  runs: SavedRun[],
  {
    refused,
    signal,
    say,
  }: {
    refused?: ReadonlySet<SavedRun>;
    signal?: AbortSignal;
    say?: (what: string) => void;
  } = {},
): Promise<{ doc: GraphDoc; lost: string[] }> {
  let next = doc;
  const lost: string[] = [];
  for (const [i, run] of runs.entries()) {
    signal?.throwIfAborted();
    const place = runs.length > 1 ? ` (${i + 1} of ${runs.length})` : "";
    say?.(`Working out ${wordsFor(run)}${place}…`);
    const graph = buildBaseGraph(next, { showIsolated: true });
    try {
      if (refused?.has(run)) throw new Error("Its script came with the graph and wasn't run.");
      const { result, method } = await makeRun(run, graph, next, null);
      if ("script" in run && !gaveValues(result, graph)) {
        throw new Error("The script gave no values for this graph.");
      }
      next = applyComputedColumns(next, result, run.renamed, method);
    } catch (e) {
      if ("metrics" in run) throw e;
      const name = nameNow(run.renamed, run.column);
      const why = e instanceof Error ? e.message : "The script failed.";
      const stop = /[.!?]$/.test(why) ? "" : ".";
      lost.push(`"${name}" could not be worked out on the new rows and is gone. ${why}${stop}`);
    }
  }
  return { doc: next, lost };
}
