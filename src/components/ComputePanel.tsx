import { useEffect, useMemo, useState } from "react";
import type { GraphDoc } from "../types";
import {
  columnsFor,
  DEFAULT_METRIC_OPTIONS,
  METRICS,
  SAMPLE_LIMIT,
  weightedColumns,
  type MetricOptions,
  type MetricRunResult,
  type WeightMeaning,
} from "../lib/metrics";
import type { MetricRun, RunWatch } from "../lib/metrics/runner";
import { edgeStyleColumns } from "../lib/doc";
import type { EditTarget } from "../lib/edit";
import { formatMetric, listed } from "../lib/format";
import { useRun } from "../useRun";
import { Message } from "./Message";
import { RunStatus } from "./RunStatus";
import { WeightMergeSelect } from "./WeightMergeSelect";

interface ComputePanelProps {
  /** Stands for the rows of the document, whatever is edited in them. */
  tables: symbol;
  doc: GraphDoc;
  nodeCount: number;
  edgeCount: number;
  onCompute: (metrics: string[], options: MetricOptions, watch?: RunWatch) => Promise<MetricRun>;
  onClearComputed: () => void;
  /** Opens the data table on the tab holding the columns just written. */
  onShowColumns: (target: EditTarget) => void;
}

/**
 * What a search from one node costs for each node and edge of the graph, in
 * nanoseconds. Closeness is as measured in Chromium with 20,000 nodes and 100,000
 * edges. On smaller and denser graphs, in node, a run took between 0.4 and 1.5
 * times what these come to.
 */
const SEARCH_COST = {
  steps: { betweenness: 50, closeness: 13 },
  byWeight: { betweenness: 80, closeness: 65 },
};

/** Roughly how long the slow measures take, or null when that is no wait. */
function expectedWait(
  selected: string[],
  nodeCount: number,
  edgeCount: number,
  byWeight: boolean,
): string | null {
  const cost = byWeight ? SEARCH_COST.byWeight : SEARCH_COST.steps;
  const perEntry =
    (selected.includes("betweenness") ? SAMPLE_LIMIT * cost.betweenness : 0) +
    // Harmonic closeness comes with the other, and has no sample.
    (selected.includes("closeness") ? (SAMPLE_LIMIT + nodeCount) * cost.closeness : 0);
  const seconds = (perEntry * (nodeCount + edgeCount)) / 1e9;
  if (seconds < 5) return null;
  if (seconds < 45) return `${Math.round(seconds / 10) * 10} seconds`;
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "a minute" : `${minutes} minutes`;
}

interface LastRun {
  nodeColumns: string[];
  edgeColumns: string[];
  elapsedMs: number;
  offMainThread: boolean;
  summary: MetricRunResult["summary"];
}

export function ComputePanel({
  tables,
  doc,
  nodeCount,
  edgeCount,
  onCompute,
  onClearComputed,
  onShowColumns,
}: ComputePanelProps) {
  const [ticked, setTicked] = useState<string[]>(["degree", "pagerank", "louvain"]);
  const [chosen, setOptions] = useState<MetricOptions>(DEFAULT_METRIC_OPTIONS);
  const { running, progress, start, stop } = useRun(tables);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  // None of it is about the rows that came in their place.
  useEffect(() => {
    setStopped(false);
    setError(null);
    setLastRun(null);
  }, [tables]);

  const weightColumns = useMemo(
    () => edgeStyleColumns(doc).filter((c) => c.type === "number"),
    [doc],
  );

  // The choice outlives the document it was made on, and its column may not.
  const options = weightColumns.some((c) => c.name === chosen.weightColumn)
    ? chosen
    : { ...chosen, weightColumn: null, weightMeans: undefined };

  const computedColumns = useMemo(
    () => [...doc.nodes.columns, ...doc.edges.columns].filter((c) => c.computed),
    [doc],
  );

  // A measure with nothing to say without directions is not one to offer, or to
  // run because it was ticked while there were some.
  const offered = METRICS.filter((m) => columnsFor(m, doc.undirected).length > 0);
  const selected = ticked.filter((id) => offered.some((m) => m.id === id));

  /** Named beside the weight, since nothing else shows which measures use it. */
  const weighted = listed(
    offered.flatMap((m) => {
      const byWeight = weightedColumns(m, options);
      return columnsFor(m, doc.undirected).filter((c) => byWeight.includes(c));
    }),
  );

  const toggle = (id: string) => {
    setTicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };

  const heavySelected = selected.some((id) => METRICS.find((m) => m.id === id)?.cost === "heavy");

  const wait = expectedWait(selected, nodeCount, edgeCount, options.weightMeans !== undefined);

  const run = async () => {
    setStopped(false);
    setError(null);
    try {
      const made = await start((watch) => onCompute(selected, options, watch));
      if (made === null) {
        setStopped(true);
        return;
      }
      const { result, elapsedMs, offMainThread } = made;
      setLastRun({
        nodeColumns: result.nodeColumns.map((c) => c.name),
        edgeColumns: result.edgeColumns.map((c) => c.name),
        elapsedMs,
        offMainThread,
        summary: result.summary,
      });
      // Land the user on whichever table now holds the most new columns.
      if (result.nodeColumns.length + result.edgeColumns.length > 0) {
        onShowColumns(result.nodeColumns.length >= result.edgeColumns.length ? "nodes" : "edges");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not compute those metrics.");
    }
  };

  return (
    <div className="compute-panel">
      <p className="note">
        Computed over the {nodeCount} nodes and {edgeCount} edges currently in view. Results become
        columns on the Nodes and Edges tables, ready to colour, size, filter, sort and export by.
      </p>

      <fieldset className="check-list">
        <legend className="field-label">Measures</legend>
        {offered.map((metric) => (
          <label key={metric.id} className="check-item metric-item" title={metric.blurb}>
            <input
              type="checkbox"
              checked={selected.includes(metric.id)}
              onChange={() => toggle(metric.id)}
            />
            <span className="check-name">{metric.name}</span>
            {metric.cost === "heavy" && <span className="check-count">slow</span>}
          </label>
        ))}
      </fieldset>

      {weightColumns.length > 0 && (
        <label className="field">
          <span className="field-label">Edge weight</span>
          <select
            className="control"
            value={options.weightColumn ?? ""}
            onChange={(e) => setOptions((o) => ({ ...o, weightColumn: e.target.value || null }))}
          >
            <option value="">None (every edge counts once)</option>
            {weightColumns.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {options.weightColumn !== null && (
        <>
          <WeightMergeSelect
            value={options.weightMerge}
            undirected={doc.undirected}
            onChange={(weightMerge) => setOptions((o) => ({ ...o, weightMerge }))}
          />
          <label className="field">
            <span className="field-label">Shortest paths</span>
            <select
              className="control"
              value={options.weightMeans ?? ""}
              onChange={(e) =>
                setOptions((o) => ({
                  ...o,
                  weightMeans: (e.target.value || undefined) as WeightMeaning | undefined,
                }))
              }
            >
              <option value="">Count steps</option>
              <option value="closer">A larger weight is closer</option>
              <option value="further">A larger weight is further apart</option>
            </select>
          </label>
          {options.weightMeans === "closer" && (
            <p className="note">
              An edge&apos;s length is 1 divided by its weight, and a weight of 0 is no connection.
              {!doc.undirected && " The two directions of a pair are added up first."}
            </p>
          )}
          {options.weightMeans === "further" && (
            <p className="note">
              An edge&apos;s length is its weight, and a weight of 0 is no distance at all.{" "}
              {options.weightMerge === "sum"
                ? "Of several rows between two nodes, paths take the shortest and never the sum. "
                : !doc.undirected && "Of the two directions of a pair, paths take the shorter. "}
              Other measures still take a larger weight for a stronger connection.
            </p>
          )}
          {options.weightMeans === "further" && selected.includes("closeness") && (
            <p className="note">
              Nodes at a distance of 0 add nothing to each other&apos;s harmonic closeness. A node
              that reaches only such nodes scores 0 on both kinds of closeness.
            </p>
          )}
          <p className="note">
            Used by {weighted}. The other measures ignore it and count every edge once.
          </p>
        </>
      )}

      {(selected.includes("louvain") || selected.includes("leiden")) && (
        <label className="field">
          <span className="field-label">Community resolution {options.resolution.toFixed(1)}</span>
          <input
            type="range"
            className="range"
            min={0.2}
            max={3}
            step={0.1}
            value={options.resolution}
            onChange={(e) => setOptions((o) => ({ ...o, resolution: Number(e.target.value) }))}
          />
        </label>
      )}
      {selected.includes("louvain") && (
        <label
          className="check-item"
          title="Any single run is one local optimum. This runs several more under shuffled orders and writes how often each node stayed put, 0 to 1."
        >
          <input
            type="checkbox"
            checked={options.louvainStability === true}
            onChange={(e) =>
              setOptions((o) => ({ ...o, louvainStability: e.target.checked || undefined }))
            }
          />
          <span className="check-name">Estimate modularity stability (slower)</span>
        </label>
      )}

      {heavySelected && nodeCount > SAMPLE_LIMIT && (
        <p className="warn">
          On {nodeCount} nodes, betweenness and closeness are estimated from a sample of{" "}
          {SAMPLE_LIMIT}.
          {selected.includes("closeness") && " Harmonic closeness is worked out from every node."}
          {wait !== null && ` Expect to wait about ${wait}, depending on your computer.`}
        </p>
      )}

      <div className="btn-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={running || selected.length === 0}
          onClick={() => void run()}
        >
          {running ? "Computing…" : "Run"}
        </button>
        {computedColumns.length > 0 && (
          <button
            type="button"
            className="btn btn-quiet"
            disabled={running}
            onClick={onClearComputed}
          >
            Clear results
          </button>
        )}
      </div>

      {running && <RunStatus what="Computing" progress={progress} onStop={stop} />}
      {stopped && !running && <p className="note">Stopped. The graph is as it was.</p>}
      {error && (
        <p className="warn">
          <Message text={error} />
        </p>
      )}

      {lastRun && !error && !stopped && (
        <div className="compute-result">
          <p className="note">
            Done in {Math.round(lastRun.elapsedMs)}ms
            {lastRun.offMainThread ? "" : " on the main thread"}.
          </p>
          {lastRun.summary.communities?.map(({ method, count, modularity }, _, all) => (
            <div key={method} className="metric-rows">
              <div className="metric-row">
                <span className="metric-name">Modularity{all.length > 1 && ` (${method})`}</span>
                <span className="metric-value">{formatMetric(modularity)}</span>
              </div>
              <div className="metric-row">
                <span className="metric-name">Communities{all.length > 1 && ` (${method})`}</span>
                <span className="metric-value">{count}</span>
              </div>
            </div>
          ))}
          {lastRun.summary.edgesLeftOut !== undefined && (
            <p className="warn">
              {lastRun.summary.edgesLeftOut === 1
                ? "1 edge has a missing or negative weight and was"
                : `${lastRun.summary.edgesLeftOut} edges have a missing or negative weight and were`}{" "}
              left out of the measures that use it.
            </p>
          )}
          {lastRun.summary.estimated !== undefined && (
            <p className="note">
              {listed(lastRun.summary.estimated)}{" "}
              {lastRun.summary.estimated.length === 1 ? "is an estimate" : "are estimates"} from a
              sample of {SAMPLE_LIMIT} nodes.
            </p>
          )}
          {lastRun.summary.unsettled !== undefined && (
            <p className="warn">
              {listed(lastRun.summary.unsettled)} did not settle in the time allowed, so{" "}
              {lastRun.summary.unsettled.length === 1 ? "its ranking" : "their rankings"} may be
              off.
            </p>
          )}
          {/* Saying "18 columns" is useless without saying where they went. */}
          {(
            [
              ["nodes", lastRun.nodeColumns],
              ["edges", lastRun.edgeColumns],
            ] as [EditTarget, string[]][]
          )
            .filter(([, columns]) => columns.length > 0)
            .map(([target, columns]) => (
              <button
                key={target}
                type="button"
                className="compute-written"
                onClick={() => onShowColumns(target)}
                title={`Open the ${target === "nodes" ? "Nodes" : "Edges"} table`}
              >
                <span className="compute-written-head">
                  {columns.length} new {target === "nodes" ? "node" : "edge"}{" "}
                  {columns.length === 1 ? "column" : "columns"} →
                </span>
                <span className="compute-columns">{columns.join(" · ")}</span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
