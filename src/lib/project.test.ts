import { expect, test } from "vitest";
import type { GraphDoc, Row, Table } from "../types";
import { buildDoc, withDirection } from "./doc";
import { buildBaseGraph } from "./graph";
import {
  bipartiteSides,
  kindsNearly,
  projectBipartite,
  projectionNotice,
  SHARED_CHANCE,
  sidesShown,
} from "./project";

/** Dishes naming their ingredients, with attributes on the dish nodes. */
function kitchenDoc(): GraphDoc {
  const rows: Row[] = [
    { Dish: "soup", Ingredient: "onion" },
    { Dish: "soup", Ingredient: "stock" },
    { Dish: "stew", Ingredient: "onion" },
    { Dish: "stew", Ingredient: "stock" },
    { Dish: "stew", Ingredient: "beef" },
    { Dish: "salad", Ingredient: "onion" },
  ];
  const edges: Table = {
    name: "Edges",
    columns: [
      { name: "Dish", type: "text" },
      { name: "Ingredient", type: "text" },
    ],
    rows,
  };
  const nodes: Table = {
    name: "Nodes",
    columns: [
      { name: "Id", type: "text" },
      { name: "Course", type: "text" },
    ],
    rows: [
      { Id: "soup", Course: "starter" },
      { Id: "stew", Course: "main" },
      { Id: "salad", Course: "side" },
      { Id: "onion", Course: "" },
      { Id: "stock", Course: "" },
      { Id: "beef", Course: "" },
    ],
  };
  return buildDoc("kitchen", edges, {
    nodes,
    mapping: { source: "Dish", target: "Ingredient", attrs: [] },
  });
}

const linkSet = (doc: GraphDoc) =>
  Object.fromEntries(
    doc.edges.rows.map((r) => [`${String(r.Source)}~${String(r.Target)}`, r["Shared count"]]),
  );

test("projection onto sources links dishes by shared ingredients, weighted exactly", () => {
  const { doc, report } = projectBipartite(kitchenDoc(), "source");

  // soup-stew share onion and stock; salad shares only onion with each.
  expect(linkSet(doc)).toEqual({
    "soup~stew": 2,
    "soup~salad": 1,
    "stew~salad": 1,
  });
  expect(report.edges).toBe(3);
  expect(report.nodes).toBe(3);
  expect(report.counterparts).toEqual({ used: 3, total: 3, tied: false });

  // Kept-side attributes survive; the other side's rows are gone.
  expect(doc.nodes.rows.map((r) => r.Id).sort()).toEqual(["salad", "soup", "stew"]);
  expect(doc.nodes.rows.find((r) => r.Id === "stew")?.Course).toBe("main");
  expect(doc.mapping).toEqual({
    source: "Source",
    target: "Target",
    attrs: ["Shared count", SHARED_CHANCE],
  });
  expect(doc.nodesDeclared).toBe(true);
});

test("projection onto targets links ingredients by shared dishes", () => {
  const { doc } = projectBipartite(kitchenDoc(), "target");
  expect(linkSet(doc)).toEqual({
    "onion~stock": 2,
    "onion~beef": 1,
    "stock~beef": 1,
  });
});

test("the transform is pure: the original document is untouched", () => {
  const original = kitchenDoc();
  const before = JSON.stringify(original);
  projectBipartite(original, "source");
  expect(JSON.stringify(original)).toBe(before);
});

test("duplicate edge rows do not inflate the shared count", () => {
  const base = kitchenDoc();
  const doubled: GraphDoc = {
    ...base,
    edges: { ...base.edges, rows: [...base.edges.rows, ...base.edges.rows] },
  };
  expect(linkSet(projectBipartite(doubled, "source").doc)["soup~stew"]).toBe(2);
});

/** People at events, from a list such as "ana-ball ben-ball". */
function guests(list: string): GraphDoc {
  const rows = list.split(" ").map((row) => {
    const [Person, Event] = row.split("-");
    return { Person, Event };
  });
  const columns = ["Person", "Event"].map((name) => ({ name, type: "text" as const }));
  const mapping = { source: "Person", target: "Event", attrs: [] };
  return buildDoc("guests", { name: "Edges", columns, rows }, { mapping });
}

/** The links, each written the same way round, and what each of them says. */
const said = (doc: GraphDoc) =>
  doc.edges.rows
    .map((r) => [[r.Source, r.Target].sort().join("~"), r["Shared count"], r[SHARED_CHANCE]])
    .sort();

test("the counterparts with the fewest links are counted first, in whatever order they come", () => {
  // The ball makes 6 pairs, the other four 1 each, and the limit is 6.
  const list =
    "ana-ball ben-ball cat-ball dan-ball ana-tea ben-tea ana-walk cat-walk ben-quiz dan-quiz cat-swim dan-swim";
  const { doc, report } = projectBipartite(guests(list), "source", 6);
  expect(report.counterparts).toEqual({ used: 4, total: 5, tied: false });
  expect(linkSet(doc)).toEqual({ "ana~ben": 1, "ana~cat": 1, "ben~dan": 1, "cat~dan": 1 });

  // With room for three of the four, the ids say which.
  const three = projectBipartite(guests(list), "source", 3);
  expect(three.report.counterparts).toEqual({ used: 3, total: 5, tied: true });
  const backwards = guests(list.split(" ").reverse().join(" "));
  expect(said(projectBipartite(backwards, "source", 3).doc)).toEqual(said(three.doc));
});

test("a counterpart over the pair budget is skipped and the rest still fold in", () => {
  const doc = kitchenDoc();
  // Onion's three dishes make 3 pairs, stock's two make 1, and beef's one makes
  // none, so a budget of 2 leaves out onion alone, although it comes first.
  const { doc: projected, report } = projectBipartite(doc, "source", 2);
  expect(report.counterparts).toEqual({ used: 2, total: 3, tied: false });
  // Every written weight is exact for the counterparts that were folded in.
  expect(linkSet(projected)).toEqual({ "soup~stew": 1 });
});

test("a busy counterpart at the top of the data does not empty the projection", () => {
  const rows: Row[] = [
    ...Array.from({ length: 800 }, (_, i) => ({ Dish: `d${i}`, Ingredient: "salt" })),
    { Dish: "d0", Ingredient: "saffron" },
    { Dish: "d1", Ingredient: "saffron" },
  ];
  const { edges, mapping } = kitchenDoc();
  const doc = buildDoc("salty", { ...edges, rows }, { mapping });
  const { doc: projected, report } = projectBipartite(doc, "source");
  expect(linkSet(projected)).toEqual({ "d0~d1": 1 });
  expect(report).toMatchObject({ nodes: 800, edges: 1, counterparts: { used: 1, total: 2 } });
});

/* ---- Without a direction ---- */

/** An undirected graph from pairs of names, with a column on some of the nodes. */
function undirected(pairs: [string, string][], kinds?: Record<string, string>): GraphDoc {
  const text = (name: string) => ({ name, type: "text" as const });
  const edges: Table = {
    name: "Edges",
    columns: [text("a"), text("b")],
    rows: pairs.map(([a, b]) => ({ a, b })),
  };
  const nodes = kinds && {
    name: "Nodes",
    columns: [text("Id"), text("Kind")],
    rows: Object.entries(kinds).map(([Id, Kind]) => ({ Id, Kind })),
  };
  return withDirection(buildDoc("test", edges, { nodes }), true);
}

const sideOf = (doc: GraphDoc, side: "source" | "target") =>
  [...(bipartiteSides(doc)?.of ?? [])].flatMap(([id, on]) => (on === side ? [id] : []));

test("an undirected graph is projected the same whichever way round its rows are", () => {
  const kitchen = kitchenDoc();
  const rows = kitchen.edges.rows.map((row, i) =>
    i % 3 > 0 ? row : { Dish: row.Ingredient, Ingredient: row.Dish },
  );
  const turned = { ...kitchen, edges: { ...kitchen.edges, rows }, undirected: true as const };
  for (const keep of ["source", "target"] as const) {
    const was = projectBipartite(kitchen, keep);
    const now = projectBipartite(turned, keep);
    expect(now.report).toEqual(was.report);
    expect(now.doc.nodes.rows).toEqual(was.doc.nodes.rows);
    const said = (doc: GraphDoc) =>
      doc.edges.rows.map((r) => [[r.Source, r.Target].sort(), r["Shared count"]]).sort();
    expect(said(now.doc)).toEqual(said(was.doc));
  }
});

test("a column that tells the two kinds apart puts every part of the graph the same way", () => {
  const pairs: [string, string][] = [
    ["ana", "chess"],
    ["ben", "chess"],
    ["golf", "cat"],
  ];
  const kinds = { ana: "person", ben: "person", cat: "person", chess: "club", golf: "club" };
  const all = { ...kinds, idle: "nobody" };
  expect(sideOf(undirected(pairs, all), "source")).toEqual(["ana", "ben", "cat"]);
  expect(sideOf(undirected(pairs, all), "target")).toEqual(["chess", "golf"]);

  // One that says so of only some, or is about something else, settles nothing,
  // and each part goes by the way most of its rows are written.
  for (const chess of ["", "person", "team"]) {
    const doc = undirected([...pairs, ["golf", "dan"], ["eve", "golf"]], { ...kinds, chess });
    expect(sideOf(doc, "source")).toEqual(["ana", "ben", "golf"]);
  }
  expect(sideOf(undirected(pairs), "source")).toEqual(["ana", "ben", "golf"]);
});

test("sides that are only a guess are said to be one", () => {
  const pairs: [string, string][] = [
    ["ana", "chess"],
    ["ben", "chess"],
    ["golf", "cat"],
  ];
  expect(bipartiteSides(undirected(pairs))?.guessed).toBe(2);
  // In one part the sides are certain, and so they are with a column to go by.
  expect(bipartiteSides(undirected([...pairs, ["ben", "golf"]]))?.guessed).toBe(0);
  const kinds = { ana: "person", ben: "person", cat: "person", chess: "club", golf: "club" };
  expect(bipartiteSides(undirected(pairs, kinds))?.guessed).toBe(0);
});

test("a graph with an odd ring in it has no two sides", () => {
  const path: [string, string][] = [
    ["a", "b"],
    ["b", "c"],
    ["c", "d"],
  ];
  expect(sideOf(undirected(path), "source")).toEqual(["a", "c"]);
  // A row from a node to itself is no edge here, and a pair can come twice.
  expect(sideOf(undirected([...path, ["b", "b"], ["b", "a"]]), "source")).toEqual(["a", "c"]);
  expect(bipartiteSides(undirected([...path, ["c", "a"]]))).toBeNull();
  expect(bipartiteSides(undirected([["a", "a"]]))).toBeNull();
  expect(() => projectBipartite(undirected([...path, ["c", "a"]]), "source")).toThrow("two sides");
});

test("a column with two values tells of two kinds where nearly every edge goes between them", () => {
  // Ten guests, each at the same two events.
  const pairs = [..."abcdefghij"].flatMap((p): [string, string][] => [
    [p, "tea"],
    ["ball", p],
  ]);
  const people = Object.fromEntries([..."abcdefghij"].map((p) => [p, "person"]));
  const kinds = { ...people, tea: "event", ball: "event" };
  const near = (more: [string, string][], of: Record<string, string> = kinds) => {
    const doc = undirected([...pairs, ...more], of);
    return kindsNearly(doc, buildBaseGraph(doc));
  };
  expect(near([["a", "b"]])).toEqual({ column: "Kind", off: 1, edges: 21 });
  expect(
    near([
      ["a", "b"],
      ["tea", "ball"],
    ]),
  ).toEqual({ column: "Kind", off: 2, edges: 22 });
  expect(
    near([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
    ]),
  ).toBeNull();
  // A node that it says nothing of fits with no other.
  expect(near([], { ...kinds, a: "" })).toEqual({ column: "Kind", off: 2, edges: 20 });
  // A third value, unless it is of a node without an edge.
  expect(near([["a", "b"]], { ...kinds, a: "dog" })).toBeNull();
  expect(near([["a", "b"]], { ...kinds, idle: "dog" })?.off).toBe(1);
  expect(near([["a", "b"]], {})).toBeNull();
});

/* ---- The chance of sharing as many ---- */

const chanceOf = (doc: GraphDoc, pair: string) =>
  said(doc).find(([name]) => name === pair)?.[2] as number;

test("a link gets the chance that luck would make it as strong", () => {
  // Everyone goes to 2 events of 4 and every event has 2 guests, so each of them
  // is at each event with a chance of 1/2, and two of them with one of 1/4.
  const { doc } = projectBipartite(
    guests("ana-1 ana-2 ben-1 ben-2 cat-3 cat-4 dan-3 dan-4"),
    "source",
  );
  const bothTwice = 1 - 0.75 ** 4 - 4 * 0.25 * 0.75 ** 3;
  expect(chanceOf(doc, "ana~ben")).toBeCloseTo(bothTwice, 3);
  expect(doc.edges.columns.at(-1)).toEqual({ name: "Chance of as many", type: "number" });
});

const friends = (list: string) => withDirection(guests(list), true);

test("the sides of what is on screen are taken from the whole graph where that has them", () => {
  const sides = (list: string, shown: string) => {
    const part = buildBaseGraph(friends(shown));
    const found = sidesShown(friends(list), part);
    return found && { guessed: found.guessed, ben: found.of.get("ben") };
  };
  const linked = "ana-tea tea-ben cat-tea cat-ball ball-dan";
  expect(sides(linked, linked)).toEqual({ guessed: 0, ben: "source" });
  // Two parts on screen, which the rows that are filtered out hold together.
  expect(sides(linked, "tea-ben ball-dan")).toEqual({ guessed: 0, ben: "source" });
  // Three parts, of which only one is on screen.
  expect(sides("ana-tea ben-tea ball-cat x-y", "ana-tea ben-tea")?.guessed).toBe(0);
  expect(sides("ana-tea ben-tea ball-cat x-y", "ben-tea ball-cat")?.guessed).toBe(2);
  // No sides until those who know each other are filtered out.
  expect(sides("ana-tea ben-tea ana-ben", "ana-tea ben-tea")?.guessed).toBe(0);
  expect(sides("ana-tea ben-tea ana-ben", "ana-tea ben-tea ana-ben")).toBeNull();
});

test("repeated rows and weights have no part in the chance", () => {
  const list = "ana-1 ana-2 ben-1 ben-2 ben-3 cat-3 cat-4 dan-4";
  const once = projectBipartite(guests(list), "source").doc;
  expect(said(projectBipartite(guests(`${list} ${list}`), "source").doc)).toEqual(said(once));
});

test("where no other graph has as many links on each node, sharing is certain", () => {
  const { doc } = projectBipartite(kitchenDoc(), "source");
  expect(doc.edges.rows.map((r) => r[SHARED_CHANCE])).toEqual([1, 1, 1]);
});

test("with counterparts skipped, the chance is of sharing so many of the others", () => {
  // Everyone is at the ball and at one of the two smaller events, where each of
  // them is with a chance of 1/2. The ball is left out of both numbers.
  const list = "ana-ball ben-ball cat-ball dan-ball ana-tea ben-tea cat-walk dan-walk";
  const all = projectBipartite(guests(list), "source").doc;
  expect(said(all)[0].slice(0, 2)).toEqual(["ana~ben", 2]);
  const { doc } = projectBipartite(guests(list), "source", 2);
  expect(said(doc)[0].slice(0, 2)).toEqual(["ana~ben", 1]);
  expect(chanceOf(doc, "ana~ben")).toBeCloseTo(1 - 0.75 ** 2, 2);
  expect(chanceOf(all, "ana~ben")).toBeCloseTo(1 - 0.75 ** 2, 2);
});

test("the notice says what was left out and how many low chances luck gives on average", () => {
  const report = {
    nodes: 100,
    edges: 900,
    counterparts: { used: 40, total: 40, tied: false },
    pairs: 4950,
    chances: { low: 38.2 },
  };
  expect(projectionNotice(report)).toBe(
    'Projected 100 nodes into 900 shared-counterpart links. Each of the 4,950 pairs of nodes is a test. By the model\'s average, luck alone gives about 38 of them a "Chance of as many" of 0.05 or less, and it is usually fewer. A strict cut-off, which leaves out nearly all that is luck, is 0.00001.',
  );
  for (const low of [0, 0.3]) {
    expect(projectionNotice({ ...report, chances: { low } })).toContain(
      'By the model\'s average, luck alone gives fewer than 1 of them a "Chance of as many" of 0.05 or less. A strict',
    );
  }
  const skipped = { ...report, counterparts: { used: 38, total: 40, tied: true } };
  expect(projectionNotice({ ...skipped, chances: "large" })).toMatch(
    /Left out 2 counterparts of 40, those with the most links.*their ids decided.*too large.*no "Chance of as many" column/,
  );
  expect(projectionNotice({ ...report, chances: { low: null } })).toMatch(
    /Luck alone gives some of them a "Chance of as many" of 0\.05 or less\. A strict/,
  );
  expect(projectionNotice({ ...report, chances: "unsettled" })).toMatch(
    /could not be worked out.*no "Chance of as many" column\.$/,
  );
});

test("a graph that is too large for the chances is projected without them", () => {
  // Three people at 60,000 events each: the sums are long, though the pairs are few.
  const rows = Array.from({ length: 180_000 }, (_, i) => ({
    Person: "abc"[i % 3],
    Event: `e${Math.floor(i / 3) + (i % 3 === 2 && i % 2 === 0 ? 60_000 : 0)}`,
  }));
  const base = guests("a-b");
  const { doc, report } = projectBipartite({ ...base, edges: { ...base.edges, rows } }, "source");
  expect(report).toMatchObject({ edges: 3, chances: "large" });
  expect(doc.edges.columns.map((c) => c.name)).toEqual(["Source", "Target", "Shared count"]);
  expect(doc.mapping.attrs).toEqual(["Shared count"]);
});
