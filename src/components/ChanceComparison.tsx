import { useEffect, useMemo, useState } from "react";
import type { BaseGraph } from "../types";
import { formatNumber } from "../lib/format";
import { sameStructure } from "../lib/graphIndex";
import { SAMPLE_LIMIT, toMetricGraph } from "../lib/metrics";
import {
  CHANCE_GRAPHS,
  CHANCE_SECONDS,
  oneIn,
  standing,
  type ChanceFigure,
  type ChanceFigureId,
  type ChanceOptions,
  type ChanceResult,
} from "../lib/metrics/chance";
import { computeChance } from "../lib/metrics/runner";
import { useRun } from "../useRun";
import { RunStatus } from "./RunStatus";

const NAMES: Record<ChanceFigureId, string> = {
  clustering: "Clustering",
  reciprocity: "Reciprocity",
  assortativity: "Degree assortativity",
  avgPathLength: "Avg path length",
  louvain: "Modularity, Louvain",
  leiden: "Modularity, Leiden",
};

/** Three digits, so that a figure doesn't look the same as the end of its range. */
const digits = (value: number): string =>
  Math.abs(value) < 1e-9 ? "0" : Number(value.toPrecision(3)).toString();

function verdict(figure: ChanceFigure, graphs: number): string {
  const { asHigh, asLow } = figure;
  if (asHigh === graphs && asLow === graphs) return `The same in all ${graphs}.`;
  switch (standing(figure)) {
    case "above":
      return asHigh === 0
        ? `Higher than in all ${graphs}.`
        : `Above the range: ${asHigh} of ${graphs} are as high.`;
    case "below":
      return asLow === 0
        ? `Lower than in all ${graphs}.`
        : `Below the range: ${asLow} of ${graphs} are as low.`;
    case "inside":
      return "Inside the range.";
  }
}

interface ChanceComparisonProps {
  base: BaseGraph;
  /** What the communities in the graph were looked for at. */
  resolutions: ChanceOptions;
  /** Whether the edges have numbers that could be taken for weights. */
  hasWeights: boolean;
  /** Whether the graph is one side of a two-mode graph. */
  projected: boolean;
}

/**
 * The network figures set against random graphs with the same degrees, when
 * asked. The answer is about the graph on screen, and goes when that does.
 */
export function ChanceComparison({
  base,
  resolutions: { louvain, leiden },
  hasWeights,
  projected,
}: ChanceComparisonProps) {
  const { running, progress, start, stop } = useRun();
  const [asked, setAsked] = useState<{
    base: BaseGraph;
    options: ChanceOptions;
    result: ChanceResult | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const holds = useMemo(
    () =>
      asked !== null &&
      asked.options.louvain === louvain &&
      asked.options.leiden === leiden &&
      sameStructure(asked.base, base),
    [asked, base, louvain, leiden],
  );
  useEffect(() => {
    if (asked === null || holds) return;
    stop();
    setAsked(null);
    setError(null);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, holds]);

  const compare = async () => {
    const options = { louvain, leiden };
    setError(null);
    setAsked({ base, options, result: null });
    try {
      const result = await start((watch) => computeChance(toMetricGraph(base), options, watch));
      if (result !== null) setAsked({ base, options, result });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The random graphs could not be made.");
    }
  };

  const result = holds ? (asked?.result ?? null) : null;
  const directed = !base.undirected;

  return (
    <section className="insp-section" aria-label="Comparison with random graphs">
      <h4>Compared with chance</h4>
      {running ? (
        <RunStatus what="Making random graphs" progress={progress} onStop={stop} />
      ) : (
        result === null && (
          <div className="chance-part">
            <p className="note">
              Random graphs in which every node keeps its number of connections
              {directed && ", in and out,"} show which figures those numbers account for.
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="btn"
                disabled={base.links.length === 0}
                onClick={() => void compare()}
              >
                Compare with random graphs
              </button>
            </div>
          </div>
        )
      )}
      {error !== null && <p className="warn">{error}</p>}
      {result !== null && (
        <Outcome
          result={result}
          resolutions={{ louvain, leiden }}
          sampled={base.nodes.length > SAMPLE_LIMIT}
          hasWeights={hasWeights}
          projected={projected}
        />
      )}
      <details className="metric-help">
        <summary>How does this work?</summary>
        <dl>
          <div>
            <dt>The random graphs</dt>
            <dd>
              Pairs of connections swap their ends, over and over, until nothing is left of who was
              connected to whom.{" "}
              {directed
                ? "How many come in and go out of each node stays the same"
                : "How many each node has stays the same"}
              , and no connection is made twice. Up to {CHANCE_GRAPHS} graphs are made, in at most{" "}
              {CHANCE_SECONDS} seconds. The same graph gets the same ones every time.
            </dd>
          </div>
          <div>
            <dt>The range</dt>
            <dd>
              What the middle 95% of the random graphs have. A figure outside it is more, or less,
              than the number of connections of each node accounts for. It doesn&apos;t say why.
            </dd>
          </div>
          <div>
            <dt>Modularity</dt>
            <dd>
              The share of connections that stay inside communities, less the share that would by
              chance. A graph with no real communities still scores well above 0, because the
              methods look for the grouping that scores best. So they look again in every random
              graph.
            </dd>
          </div>
          <div>
            <dt>What is left out</dt>
            <dd>
              Density and the degrees, which are the same in every one of these graphs, and edge
              weights: every connection counts once.
              {!directed &&
                " If the nodes are of two kinds that only connect to each other, the random graphs don't keep to that."}
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}

function Outcome({
  result: { graphs, short, figures, withoutPaths },
  resolutions,
  sampled,
  hasWeights,
  projected,
}: {
  result: ChanceResult;
  resolutions: ChanceOptions;
  sampled: boolean;
  hasWeights: boolean;
  projected: boolean;
}) {
  if (short === "rigid") {
    return (
      <p className="note">
        There is nothing to compare with. Hardly any connections of this graph can swap their ends
        without connecting two nodes twice or a node to itself. That is so where one node is
        connected to nearly all the others, or nearly all of them to each other.
      </p>
    );
  }
  if (figures.length === 0) {
    return (
      <p className="note">
        {graphs === 0
          ? `Not one random graph was ready in ${CHANCE_SECONDS} seconds.`
          : `There was only time for ${graphs} random ${graphs === 1 ? "graph" : "graphs"}, which is too few to say anything by.`}{" "}
        Filter the graph to a smaller part to compare that.
      </p>
    );
  }
  const nameOf = (id: ChanceFigureId): string => {
    const resolution = id === "louvain" || id === "leiden" ? resolutions[id] : 1;
    return resolution === 1 ? NAMES[id] : `${NAMES[id]} at resolution ${formatNumber(resolution)}`;
  };
  return (
    <div className="chance-part chance-outcome">
      <div className="metric-rows">
        {figures.map((figure) => (
          <div key={figure.id} className="chance-row">
            <div className="metric-row">
              <span className="metric-name">{nameOf(figure.id)}</span>
              <span className="metric-value">{digits(figure.real)}</span>
            </div>
            <p className="note">
              Random graphs: {digits(figure.low)} to {digits(figure.high)}.{" "}
              <strong className={standing(figure) === "inside" ? undefined : "chance-apart"}>
                {verdict(figure, graphs)}
              </strong>
            </p>
          </div>
        ))}
      </div>
      <p className="note">
        {short === "time" && `There was time for ${graphs} random graphs of ${CHANCE_GRAPHS}. `}
        By luck alone, each figure is outside its range about 1 time in {oneIn(graphs)}, so one that
        is just outside may mean nothing.
      </p>
      {hasWeights && (
        <p className="note">Edge weights are left out: every connection counts once.</p>
      )}
      {withoutPaths && (
        <p className="note">
          Average path length is left out, as it would take most of the time on a graph this large.
        </p>
      )}
      {sampled && !withoutPaths && (
        <p className="note">
          Average path length is an estimate from {SAMPLE_LIMIT} nodes, here and in the random
          graphs.
        </p>
      )}
      {projected && (
        <p className="warn">
          In a projection, all the nodes that share a counterpart are connected to each other. That
          alone can put its clustering and its modularity above these random graphs.
        </p>
      )}
    </div>
  );
}
