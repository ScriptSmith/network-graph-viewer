/**
 * @vitest-environment jsdom
 *
 * What the comparison with random graphs says, and when it goes away. The runner
 * answers here as each test tells it to.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buildDoc, withDirection } from "../lib/doc";
import { buildBaseGraph } from "../lib/graph";
import { compareWithChance, type ChanceOptions, type ChanceResult } from "../lib/metrics/chance";
import type { RunWatch } from "../lib/metrics/runner";
import { ChanceComparison } from "./ChanceComparison";

type Props = ComponentProps<typeof ChanceComparison>;

const asked: { options: ChanceOptions; watch: RunWatch; answer: (result: ChanceResult) => void }[] =
  [];
vi.mock("../lib/metrics/runner", () => ({
  computeChance: (_graph: unknown, options: ChanceOptions, watch: RunWatch) =>
    new Promise((answer, reject) => {
      asked.push({ options, watch, answer });
      watch.signal?.addEventListener("abort", () => reject(watch.signal?.reason));
    }),
}));

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  asked.length = 0;
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

/** The document and what is on screen of it, which here is everything. */
function graphOf(rows: string, undirected = false, kinds?: string, kind = "Kind") {
  const columns = ["From", "To", "Note"].map((name) => ({ name, type: "text" as const }));
  const cells = rows.split(" ").map((row) => ({ From: row[0], To: row[1], Note: row.slice(2) }));
  const built = buildDoc("test", { name: "Edges", columns, rows: cells });
  const doc = withDirection(built, undirected);
  if (kinds !== undefined) {
    doc.nodes = {
      ...doc.nodes,
      columns: [...doc.nodes.columns, { name: kind, type: "text" }],
      rows: doc.nodes.rows.map((row) => ({
        ...row,
        [kind]: kinds.includes(String(row[doc.nodeIdColumn])) ? "guest" : "event",
      })),
    };
  }
  return { doc, base: buildBaseGraph(doc) };
}

// Two triangles and a way between them.
const RINGS = "ab bc ca cd de ef fd";
const ANSWER: ChanceResult = {
  graphs: 200,
  figures: [
    { id: "clustering", real: 0.7777, low: 0, high: 0.4, asHigh: 0, asLow: 200 },
    { id: "assortativity", real: -0.166, low: -0.2, high: 0.1, asHigh: 120, asLow: 90 },
    { id: "avgPathLength", real: 1.8, low: 1.9, high: 2.4, asHigh: 198, asLow: 2 },
    { id: "louvain", real: 0.357, low: 0.357, high: 0.357, asHigh: 200, asLow: 200 },
  ],
};

const show = (props: Partial<Props> = {}) =>
  act(() =>
    root.render(
      <ChanceComparison
        {...graphOf(RINGS)}
        resolutions={{ louvain: 1, leiden: 1 }}
        hasWeights={false}
        projected={false}
        {...props}
      />,
    ),
  );
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name);
const press = (name: string) => act(async () => button(name)?.click());
const answer = (result: ChanceResult) => act(async () => asked.at(-1)?.answer(result));
/** What it says, without the explanation that is always there. */
const said = () => {
  const copy = host.cloneNode(true) as HTMLElement;
  copy.querySelector("details")?.remove();
  return copy.textContent;
};

test("each figure is shown with its range and where it stands", async () => {
  show();
  await press("Compare with random graphs");
  expect(button("Compare with random graphs")).toBeUndefined();
  act(() => asked[0].watch.onProgress?.({ on: "Random graphs", share: 0.254 }));
  expect(said()).toContain("Random graphs: 25%");
  await answer(ANSWER);
  expect(said()).toContain("Clustering0.778Random graphs: 0 to 0.4. Higher than in all 200.");
  expect(said()).toContain(
    "Degree assortativity-0.166Random graphs: -0.2 to 0.1. Inside the range.",
  );
  expect(said()).toContain("Below the range: 2 of 200 are as low.");
  expect(said()).toContain(
    "Modularity, Louvain0.357Random graphs: 0.357 to 0.357. The same in all",
  );
  expect(said()).toMatch(/any one figure .* about 1 time in 20\. With 4 of them, .* more often/);
  expect(said()).not.toMatch(/weights|projection|estimate|left out/);
});

test("the answer stays while only cells change, and goes with the graph it was about", async () => {
  show();
  await press("Compare with random graphs");
  await answer(ANSWER);
  show(graphOf("abx bc ca cd de ef fd"));
  expect(said()).toContain("Clustering0.778");
  show(graphOf("ab bc ca cd de ef"));
  expect(said()).not.toContain("Clustering");
  expect(button("Compare with random graphs")).toBeDefined();

  await press("Compare with random graphs");
  await answer(ANSWER);
  show({ ...graphOf("ab bc ca cd de ef"), resolutions: { louvain: 2, leiden: 1 } });
  expect(said()).not.toContain("Clustering");
});

test("a few edges inside a kind are said to be why the random graphs mix the two", async () => {
  // Five guests at three events, and two of the guests know each other.
  const all = "ax bx cx dx ex ay by cy dy ey az";
  show(graphOf(`${all} ab`, true, "abcde"));
  await press("Compare with random graphs");
  expect(asked[0].options.sides).toBeUndefined();
  await answer(ANSWER);
  const warned = () => host.querySelector(".warn")?.textContent;
  expect(warned()).toMatch(
    /^By "Kind", the nodes are of two kinds, and 1 of the 12 connections doesn't go from one to the other\./,
  );
  expect(warned()).toMatch(
    /That can put clustering and modularity below their range and average path/,
  );

  const help = () => host.querySelector("details")?.textContent;
  expect(help()).toContain("only where every connection goes from one kind to the other");

  // Here it is the kind of z that is wrong, and nothing but that kind tells which
  // side of the smaller part is which.
  const parts = "ax bx cx dx ex ay by cy dy ey fz";
  show(graphOf(parts, true, "abcdefz"));
  await press("Compare with random graphs");
  await answer(ANSWER);
  expect(warned()).toContain("1 of the 11 connections doesn't go from one to the other");
  show(graphOf(parts, true, "abcdef"));
  await press("Compare again");
  expect(asked.at(-1)?.options.sides).toBeDefined();
  await answer(ANSWER);
  expect(warned()).toBeUndefined();

  // With a direction, those keep to the two kinds as well.
  show(graphOf(`${all} ab`, false, "abcde"));
  await press("Compare with random graphs");
  await answer(ANSWER);
  expect(warned()).toBeUndefined();
  expect(help()).toContain("connections run both ways between those");
});

test("what can't be seen in the name of the kinds' column is shown", async () => {
  show(graphOf("ax bx cx dx ex ay by cy dy ey az ab", true, "abcde", "Ki\u202end"));
  await press("Compare with random graphs");
  await answer(ANSWER);
  expect(host.querySelector(".warn")?.textContent).toMatch(
    /^By "Ki\\u202end", the nodes are of two kinds/,
  );
});

test("a comparison ends when it is stopped, and when the graph changes under it", async () => {
  show();
  await press("Compare with random graphs");
  await press("Stop");
  expect(asked[0].watch.signal?.aborted).toBe(true);
  expect(button("Compare with random graphs")).toBeDefined();
  expect(host.querySelector(".warn")).toBeNull();

  await press("Compare with random graphs");
  await act(async () => root.render(null));
  expect(asked[1].watch.signal?.aborted).toBe(true);

  show();
  await press("Compare with random graphs");
  await act(async () => show(graphOf("ab bc")));
  expect(asked[2].watch.signal?.aborted).toBe(true);
  expect(button("Stop")).toBeUndefined();
});

test("it says why there is no answer, or less of one", async () => {
  const star = graphOf("ax bx cx dx", true);
  show(star);
  await press("Compare with random graphs");
  const rigid = compareWithChance(
    {
      ids: ["a", "b", "c", "d", "x"],
      source: Int32Array.of(0, 1, 2, 3),
      target: Int32Array.of(4, 4, 4, 4),
      weight: new Float64Array(4).fill(1),
    },
    { louvain: 1, leiden: 1 },
  );
  await answer(rigid);
  expect(said()).toContain("There is nothing to compare with.");

  show();
  await press("Compare with random graphs");
  await answer({ graphs: 7, short: "time", figures: [] });
  expect(said()).toContain("only time for 7 random graphs, which is too few to say anything by");

  show(graphOf("ab bc cd da"));
  await press("Compare with random graphs");
  await answer({ graphs: 2, short: "slow", figures: [] });
  expect(said()).toContain("By the time taken so far, probably not even half of the 20");

  show({ ...graphOf(RINGS), hasWeights: true, projected: true });
  show({ ...graphOf("ab bc ca cd"), hasWeights: true, projected: true });
  await press("Compare with random graphs");
  await answer({ ...ANSWER, graphs: 40, short: "time", withoutPaths: true });
  expect(said()).toContain("There was time for 40 random graphs of 200.");
  expect(said()).toContain("Edge weights are left out");
  expect(said()).toContain("Average path length is left out");
  expect(said()).toContain("In a projection");
});

test("the random graphs keep to two groups where the graph says who is in which", async () => {
  // Guests a, b and c, at the events x, y and z.
  show(graphOf("ax xb bx by yc cz", true));
  await press("Compare with random graphs");
  expect([...(asked[0].options.sides ?? [])]).toEqual([0, 1, 0, 1, 0, 1]);
  await answer(ANSWER);
  expect(said()).toContain("in two groups that only connect to each other");
  expect(said()).toContain(
    "Clustering says nothing here, since no such graph can have a triangle.",
  );
  expect(host.querySelector(".warn")).toBeNull();

  // Two parts, and nothing to say how they go together.
  show(graphOf("ax bx cy", true));
  await press("Compare with random graphs");
  expect(asked[1].options.sides).toBeUndefined();
  await answer(ANSWER);
  expect(said()).toMatch(
    /would be a guess here\. That can put clustering and modularity below their range/,
  );
  expect(said()).toContain("and average path length above it. To settle it");

  show(graphOf("ax bx cy", true, "abc"));
  await press("Compare again");
  expect([...(asked[2].options.sides ?? [])]).toEqual([0, 1, 0, 0, 1]);
  await answer(ANSWER);
  expect(said()).toContain("in two groups that only connect to each other");

  // It says nothing of a figure that isn't there.
  const without = (...left: string[]) => ({
    ...ANSWER,
    figures: ANSWER.figures.filter(({ id }) => !left.includes(id)),
  });
  for (const [left, that] of [
    [["avgPathLength"], "That can put clustering and modularity below their range. To settle it"],
    [["clustering"], "That can put modularity below their range and average path length above it."],
    [["clustering", "avgPathLength"], "That can put modularity below their range. To settle it"],
  ] as const) {
    show(graphOf("ax bx", true));
    show(graphOf("ax bx cy", true));
    await press("Compare with random graphs");
    await answer(without(...left));
    expect(said()).toContain(that);
  }

  // Nothing to say of a graph with a ring of three, or with a direction.
  for (const other of [graphOf("ab bc ca", true), graphOf("ax bx by")]) {
    show(other);
    await press("Compare with random graphs");
    expect(asked.at(-1)?.options.sides).toBeUndefined();
    await answer(ANSWER);
    expect(said()).not.toMatch(/two groups|two kinds/);
  }
});
