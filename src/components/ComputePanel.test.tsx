/**
 * @vitest-environment jsdom
 *
 * What the compute panel says around a run: which measures go by the weight,
 * how many edges had none, and which results are estimates or never settled.
 */
import { afterEach, expect, test } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildDoc } from "../lib/doc";
import { buildBaseGraph } from "../lib/graph";
import {
  runMetrics,
  SAMPLE_LIMIT,
  toMetricGraph,
  type MetricOptions,
  type MetricRunResult,
} from "../lib/metrics";
import type { RunWatch } from "../lib/metrics/runner";
import type { GraphDoc, Row } from "../types";
import { ComputePanel } from "./ComputePanel";

let el: HTMLElement;
let root: Root;
let asked: MetricOptions[];
let found: MetricRunResult["summary"];
/** Stands for the rows that `show` puts in the panel. */
let tables = Symbol();
/** Set to keep a run from ending by itself. */
let held: RunWatch | "next" | null = null;

function docOf(rows: Row[], weightColumn: string): GraphDoc {
  const table = {
    name: "Edges",
    columns: [
      { name: "From", type: "text" as const },
      { name: "To", type: "text" as const },
      { name: weightColumn, type: "number" as const },
    ],
    rows,
  };
  return buildDoc("test", table, { mapping: { source: "From", target: "To", attrs: [] } });
}

function show(doc: GraphDoc): void {
  const base = buildBaseGraph(doc);
  act(() => {
    root.render(
      <ComputePanel
        tables={tables}
        doc={doc}
        nodeCount={base.nodes.length}
        edgeCount={base.links.length}
        onCompute={(metrics, options, watch) => {
          asked.push(options);
          if (held !== null) {
            held = watch ?? null;
            return new Promise((_, reject) =>
              watch?.signal?.addEventListener("abort", () => reject(watch.signal?.reason)),
            );
          }
          const result = runMetrics(toMetricGraph(base, options), metrics, options);
          const summary = { ...result.summary, ...found };
          return Promise.resolve({
            result: { ...result, summary },
            elapsedMs: 1,
            offMainThread: true,
          });
        }}
        onClearComputed={() => {}}
        onShowColumns={() => {}}
      />,
    );
  });
}

function mount(doc: GraphDoc): void {
  asked = [];
  found = {};
  el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  show(doc);
}

/** The control whose label starts with the given text. */
const field = (label: string) =>
  [...el.querySelectorAll("label")]
    .find((l) => l.textContent?.startsWith(label))
    ?.querySelector("select") ?? null;

function pick(label: string, value: string): void {
  act(() => {
    const select = field(label) as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const tick = (label: string) =>
  act(() => {
    [...el.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.click();
  });

const run = () =>
  act(async () => {
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Run")?.click();
  });

afterEach(() => {
  act(() => root.unmount());
  el.remove();
});

const PAYMENTS: Row[] = [
  { From: "a", To: "b", Amount: 5 },
  { From: "a", To: "b", Amount: 5 },
  { From: "b", To: "c", Amount: null },
  { From: "c", To: "a", Amount: -1 },
];

test("choosing a weight says which measures use it and how repeated rows combine", async () => {
  mount(docOf(PAYMENTS, "Amount"));
  expect(field("Rows from one node")).toBeNull();

  pick("Edge weight", "Amount");
  expect(field("Rows from one node")?.value).toBe("sum");
  expect(el.textContent).toContain(
    "Used by PageRank, Hub, Authority, Modularity class, Leiden community, Constraint, Effective size and Disparity alpha. The other measures ignore it",
  );
  expect(el.textContent).toContain("Rows from one node to the same other node");
  expect(el.textContent).toContain("they then add the two directions of a pair together");

  await run();
  expect(asked[0]).toMatchObject({ weightColumn: "Amount", weightMerge: "sum" });
  expect(el.textContent).toContain("2 edges have a missing or negative weight and were left out");

  pick("Rows from one node", "max");
  await run();
  expect(asked[1].weightMerge).toBe("max");
});

test("paths count steps until the user says what a larger weight means", async () => {
  mount(docOf(PAYMENTS, "Amount"));
  expect(field("Shortest paths")).toBeNull();
  pick("Edge weight", "Amount");
  expect(field("Shortest paths")?.value).toBe("");
  expect(el.textContent).not.toContain("Used by PageRank, Hub, Authority, Betweenness");
  await run();
  expect(asked[0].weightMeans).toBeUndefined();

  const used = "Used by PageRank, Hub, Authority, Betweenness, Closeness, Harmonic closeness,";
  pick("Shortest paths", "closer");
  expect(el.textContent).toContain(used);
  expect(el.textContent).toContain("length is 1 divided by its weight");
  pick("Shortest paths", "further");
  expect(el.textContent).toContain(used);
  expect(el.textContent).toContain("Of several rows between two nodes, paths take the shortest");
  expect(el.textContent).not.toContain("both kinds of closeness");
  tick("Closeness");
  expect(el.textContent).toContain("scores 0 on both kinds of closeness");
  pick("Rows from one node", "mean");
  expect(el.textContent).toContain("Of the two directions of a pair, paths take the shorter.");
  await run();
  expect(asked[1].weightMeans).toBe("further");

  // Without a weight there is nothing for it to mean.
  pick("Edge weight", "");
  await run();
  expect(asked[2]).toMatchObject({ weightColumn: null });
  expect(asked[2].weightMeans).toBeUndefined();
});

test("Leiden goes by the resolution too, and both say how good their groups are", async () => {
  mount(docOf(PAYMENTS, "Amount"));
  await run();
  expect(el.textContent).toContain("Modularity0Communities1");

  tick("Leiden community");
  await run();
  expect(el.textContent).toContain("Modularity (Louvain)0Communities (Louvain)1");
  expect(el.textContent).toContain("Modularity (Leiden)0Communities (Leiden)1");

  // An option taken back leaves the run as it was before.
  tick("Community stability");
  tick("Community stability");
  await run();
  expect(JSON.stringify(asked[2])).toBe(JSON.stringify(asked[1]));

  tick("Modularity class");
  expect(el.textContent).toContain("Resolution 1.0");
  expect(el.textContent).not.toContain("Community stability");
});

test("a measure that goes by direction is not offered or run where there is none", async () => {
  const doc = docOf(PAYMENTS, "Amount");
  const names = () => [...el.querySelectorAll(".check-list .check-name")].map((n) => n.textContent);
  mount(doc);
  const hits = "HITS hub and authority";
  act(() => {
    [...el.querySelectorAll("label")].find((l) => l.textContent === hits)?.click();
  });
  expect(names()).toContain(hits);

  show({ ...doc, undirected: true });
  expect(names()).not.toContain(hits);
  pick("Edge weight", "Amount");
  expect(el.textContent).toContain("Used by PageRank, Modularity class, Leiden community,");
  expect(el.textContent).toContain("Rows between the same two nodes");
  expect(el.textContent).not.toContain("two directions of a pair");
  await run();
  const written = el.querySelector(".compute-written")?.getAttribute("title");
  expect(written).toBe("Degree, PageRank and Modularity class");
  expect(written).not.toMatch(/Hub|In-degree/);
});

test("a weight chosen on one document is not asked of the next", async () => {
  mount(docOf(PAYMENTS, "Amount"));
  pick("Edge weight", "Amount");
  show(docOf([{ From: "a", To: "b", Hours: 1 }], "Hours"));
  await run();
  expect(asked[0].weightColumn).toBeNull();
  expect(el.textContent).not.toContain("left out");
});

test("a run past the sampling limit says which columns are estimates", async () => {
  const chain = (n: number) =>
    Array.from({ length: n - 1 }, (_, i) => ({ From: `n${i}`, To: `n${i + 1}`, Hours: 1 }));

  mount(docOf(chain(SAMPLE_LIMIT), "Hours"));
  tick("Closeness");
  expect(el.textContent).not.toContain("estimated");
  await run();
  expect(el.textContent).not.toContain("estimate");

  show(docOf(chain(SAMPLE_LIMIT + 1), "Hours"));
  expect(el.textContent).toContain(
    "Betweenness and closeness will be estimated from 600 sampled nodes.",
  );
  await run();
  expect(el.textContent).toContain("Closeness is an estimate from a sample of 600 nodes.");
});

test("a slow run says how long the wait is, whether that is seconds or minutes", () => {
  const doc = docOf([{ From: "a", To: "b", Hours: 1 }], "Hours");
  mount(doc);
  const waitAt = (nodeCount: number, edgeCount: number) => {
    act(() =>
      root.render(
        <ComputePanel
          tables={tables}
          doc={doc}
          nodeCount={nodeCount}
          edgeCount={edgeCount}
          onCompute={() => Promise.reject(new Error("not run here"))}
          onClearComputed={() => {}}
          onShowColumns={() => {}}
        />,
      ),
    );
    return el.textContent?.match(/Expect to wait about (.*?),/)?.[1];
  };
  expect(waitAt(20_000, 100_000)).toBeUndefined();
  tick("Betweenness");
  expect(waitAt(20_000, 100_000)).toBeUndefined();
  expect(waitAt(100_000, 200_000)).toBe("10 seconds");
  expect(el.textContent).not.toContain("worked out from every node");

  tick("Closeness");
  tick("Betweenness");
  expect(waitAt(3000, 9000)).toBeUndefined();
  expect(waitAt(20_000, 100_000)).toBe("30 seconds");
  expect(el.textContent).toContain("Harmonic closeness is worked out from every node.");
  pick("Edge weight", "Hours");
  expect(waitAt(20_000, 100_000)).toBe("30 seconds");
  pick("Shortest paths", "further");
  expect(waitAt(12_000, 60_000)).toBe("a minute");
  expect(waitAt(20_000, 100_000)).toBe("3 minutes");
});

test("a run says which columns did not settle", async () => {
  mount(docOf(PAYMENTS, "Amount"));
  await run();
  expect(el.textContent).not.toContain("did not settle");

  found = { unsettled: ["Hub", "Authority"] };
  await run();
  expect(el.textContent).toContain(
    "Hub and Authority did not settle in the time allowed, so their rankings may be off.",
  );
  found = { unsettled: ["Eigenvector"] };
  await run();
  expect(el.textContent).toContain(
    "Eigenvector did not settle in the time allowed, so its ranking",
  );
});

test("a run says how far it is, and leaves things as they were when it is stopped", async () => {
  mount(docOf([{ From: "a", To: "b", W: 1 }], "W"));
  const press = (name: string) =>
    act(async () =>
      [...el.querySelectorAll("button")].find((b) => b.textContent === name)?.click(),
    );
  held = "next";
  await press("Run");
  const watch = held as unknown as RunWatch;
  act(() => watch.onProgress?.({ on: "Closeness (2 of 3)", share: 0.42 }));
  expect(el.textContent).toContain("Closeness (2 of 3): 42%");
  act(() => watch.onProgress?.({ on: "Triangles (3 of 3)" }));
  expect(el.textContent).toContain("Triangles (3 of 3)…");

  await press("Stop");
  expect(watch.signal?.aborted).toBe(true);
  expect(el.textContent).toContain("Stopped. The graph is as it was.");
  expect(el.querySelector(".warn")).toBeNull();
  held = null;
  await press("Run");
  expect(el.textContent).toContain("Added 5 columns to Nodes");
  expect(el.textContent).not.toContain("Stopped");
});

test("a run ends when other rows take the place of the ones it is about", async () => {
  const edges = docOf([{ From: "a", To: "b", W: 1 }], "W");
  mount(edges);
  const run = () =>
    [...el.querySelectorAll("button")].find((b) => /^(Run|Computing)/.test(b.textContent))!;
  held = "next";
  await act(async () => run().click());
  const watch = held as unknown as RunWatch;
  // An edit leaves it alone.
  await act(async () => show({ ...edges }));
  expect([watch.signal?.aborted, run().disabled]).toEqual([false, true]);

  tables = Symbol();
  await act(async () => show(docOf([{ From: "c", To: "d", W: 1 }], "W")));
  expect([watch.signal?.aborted, run().disabled]).toEqual([true, false]);
  expect(el.querySelector(".warn")?.textContent).toContain("The graph changed while this was");
  held = null;
});

test("what the panel says of a run goes when other rows come", async () => {
  mount(docOf([{ From: "a", To: "b", W: 1 }], "W"));
  const press = (name: string) =>
    act(async () =>
      [...el.querySelectorAll("button")].find((b) => b.textContent === name)?.click(),
    );
  const replace = () => {
    tables = Symbol();
    return act(async () => show(docOf([{ From: "c", To: "d", W: 1 }], "W")));
  };
  await press("Run");
  expect(el.textContent).toContain("Added 5 columns to Nodes");
  await replace();
  expect(el.textContent).not.toContain("Added");

  held = "next";
  await press("Run");
  await press("Stop");
  held = null;
  expect(el.textContent).toContain("Stopped. The graph is as it was.");
  await replace();
  expect(el.textContent).not.toContain("Stopped");
});
