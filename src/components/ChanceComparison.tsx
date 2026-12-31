import { useEffect, useMemo, useState } from "react";
import type { BaseGraph, GraphDoc } from "../types";
import { formatNumber } from "../lib/format";
import { sameStructure } from "../lib/graphIndex";
import { SAMPLE_LIMIT, toMetricGraph } from "../lib/metrics";
import {
  CHANCE_GRAPHS,
  CHANCE_SECONDS,
  LEAST_GRAPHS,
  oneIn,
  standing,
  type ChanceFigure,
  type ChanceFigureId,
  type Resolutions,
  type ChanceResult,
} from "../lib/metrics/chance";
import { computeChance } from "../lib/metrics/runner";
import { kindsNearly, sidesShown, type KindsNearly } from "../lib/project";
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

/** What it does to these figures that the random graphs let two kinds of node mix. */
function mixed(figures: ChanceFigure[]): string {
  const has = (id: ChanceFigureId) => figures.some((figure) => figure.id === id);
  const [low, high] = [has("clustering"), has("avgPathLength")];
  if (!low && !high) return "";
  const lower = low ? "clustering below their range" : "";
  const higher = high ? `average path length above ${low ? "it" : "their range"}` : "";
  return ` That can put ${lower}${low && high ? " and " : ""}${higher}.`;
}

/**
 * Whether the random graphs keep to the two groups that this one's edges go
 * between. They can't where it is a guess who is in which, or where a few edges
 * stay inside a group. Null when there are no two such groups, or the direction of
 * the edges already keeps to them.
 */
type Groups = "kept" | "guessed" | KindsNearly | null;

interface ChanceComparisonProps {
  doc: GraphDoc;
  /** The part of it on screen. */
  base: BaseGraph;
  /** What the communities in the graph were looked for at. */
  resolutions: Resolutions;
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
  doc,
  base,
  resolutions: { louvain, leiden },
  hasWeights,
  projected,
}: ChanceComparisonProps) {
  const { running, progress, start, stop } = useRun();
  const [asked, setAsked] = useState<{
    base: BaseGraph;
    resolutions: Resolutions;
    groups: Groups;
    result: ChanceResult | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const holds = useMemo(
    () =>
      asked !== null &&
      asked.resolutions.louvain === louvain &&
      asked.resolutions.leiden === leiden &&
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
    const graph = toMetricGraph(base);
    const found = graph.undirected ? sidesShown(doc, base) : null;
    let groups: Groups = null;
    if (found?.guessed === 0) groups = "kept";
    else if (graph.undirected) groups = kindsNearly(doc, base) ?? (found && "guessed");
    const options = {
      louvain,
      leiden,
      ...(groups === "kept"
        ? { sides: Int8Array.from(graph.ids, (id) => (found?.of.get(id) === "target" ? 1 : 0)) }
        : {}),
    };
    const now = { base, resolutions: { louvain, leiden }, groups };
    setError(null);
    setAsked({ ...now, result: null });
    try {
      const result = await start((watch) => computeChance(graph, options, watch));
      if (result !== null) setAsked({ ...now, result });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The random graphs could not be made.");
    }
  };

  const result = holds ? (asked?.result ?? null) : null;
  const groups = asked?.groups ?? null;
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
          groups={groups}
          resolutions={{ louvain, leiden }}
          sampled={base.nodes.length > SAMPLE_LIMIT}
          hasWeights={hasWeights}
          projected={projected}
        />
      )}
      {groups !== null && groups !== "kept" && (result?.figures.length ?? 0) > 0 && (
        <div className="btn-row">
          <button type="button" className="btn" onClick={() => void compare()}>
            Compare again
          </button>
        </div>
      )}
      <details className="metric-help">
        <summary>How does this work?</summary>
        <dl>
          <div>
            <dt>The random graphs</dt>
            <dd>
              Pairs of connections swap their ends, over and over, until it is down to chance who is
              connected to whom.{" "}
              {directed
                ? "How many come in and go out of each node stays the same"
                : "How many each node has stays the same"}
              , and no connection is made twice. Those that these numbers leave no choice about are
              in every one of the graphs. Up to {CHANCE_GRAPHS} graphs are made, in at most{" "}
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
              {directed
                ? " If the nodes are of two kinds and connections run both ways between those, the random graphs don't keep the two apart."
                : " If the nodes are of two kinds, the random graphs keep the two apart only where every connection goes from one kind to the other. A few that don't can be enough to put clustering below its range and average path length above it."}
            </dd>
          </div>
        </dl>
      </details>
    </section>
  );
}

function Outcome({
  result: { graphs, short, figures, withoutPaths },
  groups,
  resolutions,
  sampled,
  hasWeights,
  projected,
}: {
  result: ChanceResult;
  groups: Groups;
  resolutions: Resolutions;
  sampled: boolean;
  hasWeights: boolean;
  projected: boolean;
}) {
  if (short === "rigid") {
    return (
      <p className="note">
        There is nothing to compare with. Hardly any connections of this graph can swap their ends
        without connecting two nodes twice or a node to itself. That is so where one node is
        connected to nearly all the others, or nearly all of them to each other
        {groups === "kept" && ", or here nearly all of one group to nearly all of the other"}.
      </p>
    );
  }
  if (figures.length === 0) {
    return (
      <p className="note">
        {short === "slow"
          ? `This was stopped early. By the time taken so far, probably not even half of the ${LEAST_GRAPHS} random graphs that are needed would be ready in ${CHANCE_SECONDS} seconds.`
          : graphs === 0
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
        By luck alone, any one figure is outside its range about 1 time in {oneIn(graphs)}. With{" "}
        {figures.length} of them, that happens to one or another more often, so one that is just
        outside may mean nothing.
      </p>
      {groups === "kept" && (
        <p className="note">
          The nodes of this graph are in two groups that only connect to each other, and those of
          the random graphs are in the same two.
          {figures.some(({ id }) => id === "clustering") &&
            " Clustering says nothing here, since no such graph can have a triangle."}
        </p>
      )}
      {groups === "guessed" && (
        <p className="warn">
          If these nodes are of two kinds that only connect to each other, the random graphs
          don&apos;t keep to that, since which kind is which would be a guess here.{mixed(figures)}{" "}
          To settle it, add a column to the Nodes table with one value for each kind, and compare
          again.
        </p>
      )}
      {groups !== null && typeof groups === "object" && (
        <p className="warn">
          By &quot;{groups.column}&quot;, the nodes are of two kinds, and{" "}
          {groups.off.toLocaleString()} of the {groups.edges.toLocaleString()} connections{" "}
          {groups.off === 1 ? "doesn't" : "don't"} go from one to the other. So the random graphs
          don&apos;t keep the two apart.{mixed(figures)} To have them kept apart, correct what
          doesn&apos;t fit or filter it out, and compare again.
        </p>
      )}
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
