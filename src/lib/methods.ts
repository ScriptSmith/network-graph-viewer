import type { Column, ColumnFilter, GraphDoc } from "../types";
import type { EgoWhere, FilterStep } from "./filter";
import { hasColumn, presentWeights } from "./doc";
import { counted, listed } from "./format";
import {
  isWeightMeaning,
  isWeightMerge,
  METRICS,
  SAMPLE_LIMIT,
  STABILITY_COLUMN,
  weightedColumns,
  type EdgeWeights,
  type MetricOptions,
  type MetricRunResult,
  type WeightMeaning,
  type WeightMerge,
} from "./metrics";
import { PAGERANK_DAMPING } from "./metrics/centrality";
import { STABILITY_RUNS } from "./metrics/community";
import { timeColumns } from "./timeline";

/**
 * How a computed column was made, for whoever has to say so in a paper.
 *
 * The method is put on the column by the run that writes it, and nothing
 * changes it afterwards except to say that a value was typed over. So it has
 * the names that columns and nodes went by at the time, and goes wherever the
 * column does: through a rename, an undo and a saved workspace. A column from
 * before the app kept one has none, nor has one whose record a file got wrong.
 * That it isn't known is all that is said then, rather than working one out from
 * what the filters and the settings happen to be now.
 *
 * What only the run knows is stored, and the sentences are written from it when
 * they are asked for. A new measure needs nothing here, since its name and what
 * it means come from `METRICS`. A new option needs its line in `settingsOf`, or
 * beside the weight if it says what is made of that.
 *
 * A workspace can come from a stranger and brings its methods along, so they
 * are only ever shown and written as text.
 */
type Maker =
  | {
      by: "metric";
      metric: string;
      /** What the measure calls the column, whatever it is called here. */
      own: string;
      /** Null where edges counted as 1, and absent from a measure that never weighs them. */
      weight?: { column: string; merge: WeightMerge; means?: WeightMeaning } | null;
      /** How many edges were left out for want of a usable weight. */
      leftOut?: number;
      /** How many nodes an estimate was worked out from. */
      sampled?: number;
      /** That the working stopped before it settled on an answer. */
      unsettled?: true;
      settings?: Setting[];
    }
  | { by: "script"; code: string }
  | { by: "distance"; from: string };

/** A setting by the name a reader knows it by. */
type Setting = [name: string, value: number | string];

const DIRECTIONS = ["none", "used", "ignored", "given"] as const;

export type Method = Maker & {
  nodes: number;
  edges: number;
  /**
   * Whether the edges had a direction, and what became of it. A script is only
   * given it, and nobody but its author knows what it does with it.
   */
  direction: (typeof DIRECTIONS)[number];
  /** The filters in force, in order and in words. */
  filters: string[];
  /** That it was made on the whole graph, whatever filters there were. */
  whole?: true;
  /** That values have been typed over since. */
  edited?: true;
};

/** The graph that a run was made on, as far as its columns' methods go. */
export interface Subject {
  nodes: number;
  edges: number;
  undirected?: boolean;
  filters: string[];
  whole?: true;
}

/* ---- Made with the column ---- */

/** The columns an option adds, which no measure lists as its own. */
const ADDED: Record<string, { metric: string; blurb: string }> = {
  [STABILITY_COLUMN]: {
    metric: "louvain",
    blurb: "How often a node stayed with its Louvain community when the run was made again.",
  },
};

/** The settings that had a say in a column. */
function settingsOf(own: string, options: MetricOptions): Setting[] {
  switch (own) {
    case "PageRank":
      return [["damping factor", PAGERANK_DAMPING]];
    case "Modularity class":
    case "Leiden community":
      return [["resolution", options.resolution]];
    case STABILITY_COLUMN:
      return [
        ["resolution", options.resolution],
        ["extra runs", STABILITY_RUNS],
      ];
    default:
      return [];
  }
}

export function metricMethod(
  own: string,
  options: MetricOptions,
  { estimated, unsettled, edgesLeftOut }: MetricRunResult["summary"],
  { undirected, ...subject }: Subject,
): Method {
  const metric = METRICS.find((m) => m.columns.includes(own) || m.id === ADDED[own]?.metric);
  const { weightColumn: column, weightMerge: merge = "mean" } = options;
  const weightMeans = column === null ? undefined : options.weightMeans;
  const isPath = metric?.byPath?.includes(own);
  const goingByWeight = metric ? weightedColumns(metric, { weightMeans }) : [];
  const weighted =
    goingByWeight.includes(own) || (Object.hasOwn(ADDED, own) && goingByWeight.length > 0);
  const weight = column === null ? null : { column, merge, ...(isPath && { means: weightMeans }) };
  const used = metric?.directed?.includes(own) || metric?.oriented?.includes(own);
  const settings = settingsOf(own, options);
  return {
    by: "metric",
    metric: metric?.id ?? own,
    own,
    ...(weighted ? { weight } : {}),
    ...(weighted && edgesLeftOut ? { leftOut: edgesLeftOut } : {}),
    ...(estimated?.includes(own) ? { sampled: SAMPLE_LIMIT } : {}),
    ...(unsettled?.includes(own) ? { unsettled: true as const } : {}),
    ...(settings.length > 0 ? { settings } : {}),
    ...subject,
    direction: undirected ? "none" : used ? "used" : "ignored",
  };
}

export const scriptMethod = (code: string, { undirected, ...subject }: Subject): Method => ({
  by: "script",
  code,
  ...subject,
  direction: undirected ? "none" : "given",
});

export const distanceMethod = (from: string, { undirected, ...subject }: Subject): Method => ({
  by: "distance",
  from,
  ...subject,
  direction: undirected ? "none" : "ignored",
});

/** The columns once a value in one of them has been typed over. */
export function columnsEdited(columns: Column[], name: string): Column[] {
  const method = columns.find((c) => c.name === name)?.method;
  if (method === undefined || method.edited) return columns;
  return columns.map((c) => (c.name === name ? { ...c, method: { ...method, edited: true } } : c));
}

/* ---- The filters in words ---- */

/** Values named in full. A filter can hold thousands of them. */
const MOST_NAMED = 5;

const quoted = (value: string) => (value === "" ? "blank" : `"${value}"`);

function named(values: string[]): string {
  const rest = values.length - MOST_NAMED;
  if (rest <= 1) return listed(values.map(quoted));
  return listed([...values.slice(0, MOST_NAMED).map(quoted), `${rest.toLocaleString()} others`]);
}

/** "at least 2", "at most 5", "between 2 and 5" or "exactly 2", or null with no bounds. */
function within(
  min: number | null,
  max: number | null,
  write: (value: number) => string = String,
): string | null {
  if (min !== null && min === max) return `exactly ${write(min)}`;
  if (min !== null && max !== null) return `between ${write(min)} and ${write(max)}`;
  if (min !== null) return `at least ${write(min)}`;
  return max === null ? null : `at most ${write(max)}`;
}

function valueWords(kept: string[] | null, left: string[]): string {
  if (kept !== null) {
    if (kept.length === 0) return "is none of its values";
    return kept.length === 1 ? `is ${quoted(kept[0])}` : `is one of ${named(kept)}`;
  }
  if (left.length === 0) return "is anything";
  return left.length === 1 ? `is not ${quoted(left[0])}` : `is none of ${named(left)}`;
}

function conditionWords(op: ColumnFilter): string {
  if (op.kind === "range") return `is ${within(op.min, op.max) ?? "a number"}`;
  return "selected" in op ? valueWords(op.selected, []) : valueWords(null, op.excluded);
}

const whereWords = (where: EgoWhere): string =>
  `${quoted(where.column)} ${"values" in where ? valueWords(where.values, []) : valueWords(null, where.excluded)}`;

const MERGED: Record<WeightMerge, string> = {
  sum: "the weights of repeated rows were added up",
  mean: "the weights of repeated rows were averaged",
  max: "the largest weight of repeated rows was taken",
};

const weightWords = ({ weightColumn, weightMerge = "mean" }: EdgeWeights): string =>
  weightColumn === null
    ? "with every edge counting as 1"
    : `weighted by ${quoted(weightColumn)} (${MERGED[weightMerge]})`;

/** A moment as a date, with the time where it isn't the start of the day. */
function dateWords(value: number): string {
  const date = new Date(value);
  if (isNaN(date.getTime())) return String(value);
  const [day, time] = date.toISOString().split("T");
  return time.startsWith("00:00:00.000") ? day : `${day} ${time.slice(0, 5)}`;
}

const EGO_WAYS = {
  any: "",
  out: ", going the way the edges point",
  in: ", going against the edges",
};

/** What one filter step keeps, or null for one that keeps everything. */
function stepWords(step: FilterStep, doc: GraphDoc): string | null {
  switch (step.kind) {
    case "column": {
      const { op } = step;
      if (op.kind === "values" && "excluded" in op && op.excluded.length === 0) {
        return step.invert ? step.table : null;
      }
      return `${step.table} where ${quoted(step.column)} ${conditionWords(op)}`;
    }
    case "degree": {
      const bounds = within(step.min, step.max);
      if (bounds === null) return step.invert ? "nodes" : null;
      const one = (step.max ?? step.min) === 1;
      const what = { all: "connection", in: "incoming edge", out: "outgoing edge" }[step.mode];
      return `nodes with ${bounds} ${what}${one ? "" : "s"}`;
    }
    case "kcore":
      return `nodes in the ${step.k}-core`;
    case "component":
      return step.count === 1
        ? "nodes in the largest connected component"
        : `nodes in the ${step.count} largest connected components`;
    case "ego": {
      const from = named(step.centers);
      if (step.depth === 0) return `nodes that are ${from}`;
      const way = doc.undirected ? "" : EGO_WAYS[step.direction];
      const by = step.where === undefined ? "" : `, along edges where ${whereWords(step.where)}`;
      const walked = step.walkedOnly && !step.invert ? ", with only the edges walked" : "";
      return `nodes within ${counted(step.depth, "step")} of ${from}${way}${by}${walked}`;
    }
    case "mutual":
      return doc.undirected ? null : "edges that have one running back";
    case "backbone":
      return `edges in the disparity backbone at an alpha of ${step.alpha}, ${weightWords(presentWeights(doc, step))}`;
    case "timewindow": {
      const dates = timeColumns(doc, step).find(
        (c) => c.table === step.table && c.column === step.column,
      )?.dates;
      const bounds = within(step.min, step.max, dates ? dateWords : String);
      return `${step.table} where ${quoted(step.column)} is ${bounds ?? "a time"}`;
    }
  }
}

/** What the filters kept, in the order they ran, for the graph they left. */
export function filterWords(
  doc: GraphDoc,
  chain: FilterStep[],
  { showIsolated, nodes }: { showIsolated: boolean; nodes: number },
): string[] {
  const words = chain.flatMap((step) => {
    const kept = step.enabled ? stepWords(step, doc) : null;
    return kept === null ? [] : [step.invert ? `everything except ${kept}` : kept];
  });
  // Not a step of the chain, but it takes nodes away like one.
  return showIsolated || nodes >= doc.nodes.rows.length ? words : [...words, "nodes with an edge"];
}

/* ---- The method in words ---- */

function makerWords(method: Method, inFile?: GraphDoc): string[] {
  if (method.by === "script") return ["Worked out by a script."];
  if (method.by === "distance") {
    const from = inFile ? "one node" : quoted(method.from);
    return [`The fewest steps from ${from} to each node. Nodes that can't be reached are blank.`];
  }
  const { own, weight, leftOut, sampled, unsettled, settings } = method;
  const metric = METRICS.find((m) => m.id === method.metric);
  const blurb = Object.hasOwn(ADDED, own) ? ADDED[own].blurb : metric?.blurb;
  const words = [
    metric === undefined || metric.name === own
      ? `The measure "${own}".`
      : `"${own}", from the measure "${metric.name}".`,
    ...(blurb === undefined ? [] : [blurb]),
  ];
  if (weight === undefined) {
    words.push(
      metric?.byPath?.includes(own)
        ? "The length of a path was the number of its edges, whatever their weights."
        : "It takes no account of edge weights.",
    );
  } else if (weight === null) words.push("Every edge counted as 1.");
  else {
    const gone = inFile && !hasColumn(inFile.edges, weight.column);
    const by = gone
      ? "a column that had another name then or is no longer there"
      : `"${weight.column}"`;
    // Adding up says how strong several ties are together, not how long.
    const merged =
      weight.means === "further" && weight.merge === "sum"
        ? "the smallest weight of repeated rows was taken"
        : MERGED[weight.merge];
    words.push(`Edges were weighted by ${by}, and ${merged}.`);
    if (weight.means !== undefined) words.push(LENGTHS[weight.means]);
  }
  if (leftOut !== undefined) {
    words.push(
      `${counted(leftOut, "edge")} without a usable weight ${leftOut === 1 ? "was" : "were"} left out.`,
    );
  }
  if (settings !== undefined) {
    const [one] = settings;
    words.push(
      settings.length === 1
        ? `The ${one[0]} was ${one[1]}.`
        : `The settings were ${listed(settings.map(([name, value]) => `${name} ${value}`))}.`,
    );
  }
  if (sampled !== undefined) {
    words.push(`The values are an estimate, worked out from ${counted(sampled, "node")}.`);
  }
  if (unsettled) {
    words.push("The working was stopped before it settled, so the values may be off.");
  }
  return words;
}

const LENGTHS: Record<WeightMeaning, string> = {
  closer:
    "The length of an edge was 1 divided by its weight, and one with a weight of 0 was left out.",
  further: "The length of an edge was its weight.",
};

const DIRECTION_WORDS: Record<Method["direction"], string> = {
  none: "The edges had no direction.",
  used: "The edges had a direction, which the measure goes by.",
  ignored: "The edges had a direction, but were taken as running both ways.",
  given: "The edges had a direction.",
};

function directionWords(method: Method): string {
  const { direction } = method;
  if (direction !== "ignored" || method.by !== "metric" || !method.weight) {
    return DIRECTION_WORDS[direction];
  }
  const pair =
    method.weight.means === "further"
      ? "the shorter of two that ran opposite ways was taken"
      : "the weights of two that ran opposite ways were added up";
  return `The edges had a direction, but were taken as running both ways, and ${pair}.`;
}

function filtersInForce(filters: string[], inFile: boolean): string {
  if (filters.length === 0) return "No filters were in force.";
  if (!inFile) return `The filters in force kept ${filters.join("; then ")}.`;
  return `${counted(filters.length, "filter")} ${filters.length === 1 ? "was" : "were"} in force.`;
}

/**
 * How a computed column was made, in sentences. A script's code is apart from
 * them.
 *
 * Given a document, it is the account for a file made of it. Such a file is for
 * other people, and whoever renamed the nodes or took out a column before they
 * wrote it may have done so because of them. The method still has the names from
 * before, so the account leaves out all that the file doesn't show already.
 */
export function methodSentences(column: Column, inFile?: GraphDoc): string[] {
  const { method } = column;
  if (method === undefined) {
    return ["How this column was made isn't known."];
  }
  const { nodes, edges, filters, whole, edited } = method;
  return [
    ...makerWords(method, inFile),
    `The graph had ${counted(nodes, "node")} and ${counted(edges, "edge")}.`,
    directionWords(method),
    whole
      ? "The whole graph was used, whatever the filters showed."
      : filtersInForce(filters, inFile !== undefined),
    ...(edited ? ["Some of the values have been changed by hand since."] : []),
  ];
}

/** The same as one text, with the code behind it. */
function methodText(column: Column): string {
  const sentences = methodSentences(column).join(" ");
  return column.method?.by === "script" ? `${sentences}\n\n${column.method.code}` : sentences;
}

function summary(doc: GraphDoc, heading: string, textOf: (column: Column) => string): string {
  const of = (columns: Column[], table: string) =>
    columns.filter((c) => c.computed).map((c) => `${c.name} (${table} column). ${textOf(c)}`);
  const all = [...of(doc.nodes.columns, "node"), ...of(doc.edges.columns, "edge")];
  return all.length === 0 ? "" : [heading, ...all].join("\n\n");
}

/** How every computed column was made, to be pasted into a paper. Empty with none. */
export const methodsSummary = (doc: GraphDoc): string =>
  summary(
    doc,
    `How the computed columns of "${doc.name}" were made, with the names that columns and nodes had then`,
    methodText,
  );

/** The same for a file to carry, which names only what the file has in it. */
export const methodsInFile = (doc: GraphDoc): string =>
  summary(doc, "How the computed columns were made", (column) =>
    methodSentences(column, doc).join(" "),
  );

/* ---- Read from a file ---- */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const isCount = (v: unknown): v is number => typeof v === "number" && isFinite(v) && v >= 0;

function validMaker(raw: Record<string, unknown>): Maker | null {
  if (raw.by === "script") {
    return typeof raw.code === "string" ? { by: "script", code: raw.code } : null;
  }
  if (raw.by === "distance") {
    return typeof raw.from === "string" ? { by: "distance", from: raw.from } : null;
  }
  const { by, metric, own, weight, leftOut, sampled, unsettled, settings } = raw;
  if (by !== "metric" || typeof metric !== "string" || typeof own !== "string") return null;
  const maker: Maker = { by, metric, own };
  if (weight === null) maker.weight = null;
  else if (weight !== undefined) {
    if (!isRecord(weight) || typeof weight.column !== "string") return null;
    const { column, merge, means } = weight;
    if (!isWeightMerge(merge) || (means !== undefined && !isWeightMeaning(means))) return null;
    maker.weight = { column, merge, ...(means === undefined ? {} : { means }) };
  }
  for (const [key, value] of Object.entries({ leftOut, sampled })) {
    if (value === undefined) continue;
    if (!isCount(value)) return null;
    maker[key as "leftOut" | "sampled"] = value;
  }
  if (unsettled !== undefined) {
    if (unsettled !== true) return null;
    maker.unsettled = true;
  }
  if (settings !== undefined) {
    if (!Array.isArray(settings)) return null;
    const read: Setting[] = [];
    for (const setting of settings) {
      if (!Array.isArray(setting) || typeof setting[0] !== "string") return null;
      const [name, value] = setting;
      if (typeof value !== "number" && typeof value !== "string") return null;
      read.push([name, value]);
    }
    if (read.length > 0) maker.settings = read;
  }
  return maker;
}

/**
 * A method out of a file, or null when any of it is not what it should be. Half
 * of one would be a wrong account of the column, and none is an honest one.
 */
export function validMethod(value: unknown): Method | null {
  if (!isRecord(value)) return null;
  const { nodes, edges, filters, whole, edited } = value;
  const maker = validMaker(value);
  const direction = DIRECTIONS.find((d) => d === value.direction);
  if (maker === null || direction === undefined || !isCount(nodes) || !isCount(edges)) return null;
  if (!Array.isArray(filters) || !filters.every((f) => typeof f === "string")) return null;
  if (whole !== undefined && whole !== true) return null;
  if (edited !== undefined && edited !== true) return null;
  return {
    ...maker,
    nodes,
    edges,
    direction,
    filters,
    ...(whole ? { whole } : {}),
    ...(edited ? { edited } : {}),
  };
}
