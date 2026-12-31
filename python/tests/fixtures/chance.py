# /// script
# requires-python = ">=3.12"
# dependencies = ["networkx==3.7", "igraph==1.0.0", "bicm==3.5.0", "numpy==2.5.5", "scipy==1.18.1"]
# ///
"""Writes chance.json: what chance alone gives on small graphs, worked out elsewhere.

    uv run tests/fixtures/chance.py

Run from python/, like metrics.py beside it, which it takes the figures from.

`src/lib/metrics/chance.test.ts` compares graphs with random ones of the same
degrees. The answer for the very small ones here is exact, since every graph
that has those degrees is written out. For the others igraph makes the random
graphs. `src/lib/sdsm.test.ts` has the chance that two nodes share as many
counterparts, for which the `bicm` package gives the probability of each link.
"""

import contextlib
import io
import itertools
import json
import pathlib
import random
from collections.abc import Iterator

import igraph as ig
import networkx as nx
import numpy as np
from bicm import BipartiteGraph
from metrics import both_ways, clique, figure, render, scattered, undirected

OUT = pathlib.Path(__file__).with_name("chance.json")
RANDOM_GRAPHS = 4000


def figures(given: nx.Graph) -> dict[str, float]:
    """As in metrics.py. Without a pair of neighbours to be joined, no pair is."""
    directed = given.is_directed()
    graph = undirected(given) if directed else given
    local = nx.clustering(graph)
    clustered = [local[v] for v in graph if graph.degree(v) > 1] or [0]
    distances = [
        d
        for _, reached in nx.all_pairs_shortest_path_length(graph)
        for d in reached.values()
        if d > 0
    ]
    return {
        "clustering": sum(clustered) / len(clustered),
        "assortativity": figure(nx.degree_assortativity_coefficient, both_ways(given)),
        "avgPathLength": sum(distances) / len(distances),
        **({"reciprocity": nx.overall_reciprocity(given)} if directed else {}),
    }


def graphs_like(given: nx.Graph) -> Iterator[nx.Graph]:
    """Every graph on the same nodes that has the same degrees, this one included."""
    n = len(given)
    out = [given.out_degree(v) if given.is_directed() else given.degree(v) for v in range(n)]
    into = [given.in_degree(v) for v in range(n)] if given.is_directed() else out

    def rest(v: int, left: list[int]) -> Iterator[list[tuple[int, int]]]:
        if v == n:
            if not any(left):
                yield []
            return
        # Without a direction, the nodes before this one have chosen already.
        others = [w for w in range(n) if w != v and left[w] > 0]
        others = others if given.is_directed() else [w for w in others if w > v]
        for ends in itertools.combinations(others, out[v] if given.is_directed() else left[v]):
            after = [d - (w in ends) for w, d in enumerate(left)]
            if not given.is_directed():
                after[v] = 0
            for more in rest(v + 1, after):
                yield [(v, w) for w in ends] + more

    for edges in rest(0, into):
        graph = type(given)()
        graph.add_nodes_from(range(n))
        graph.add_edges_from(edges, weight=1)
        yield graph


def written_out(given: nx.Graph, like: Iterator[nx.Graph] | None = None) -> dict:
    """The share of all those graphs with a figure as high as this one's, and as low."""
    real = figures(given)
    others = [figures(graph) for graph in like or graphs_like(given)]
    return {
        "graphs": len(others),
        "asHigh": {k: float(np.mean([o[k] >= v - 1e-9 for o in others])) for k, v in real.items()},
        "asLow": {k: float(np.mean([o[k] <= v + 1e-9 for o in others])) for k, v in real.items()},
    }


def modularity(given: ig.Graph) -> dict[str, float]:
    merged = given.copy()
    merged.es["weight"] = 1
    merged.to_undirected(combine_edges="sum")
    louvain = merged.community_multilevel(weights="weight")
    leiden = merged.community_leiden("modularity", weights="weight", n_iterations=-1)
    return {name: found.modularity for name, found in (("louvain", louvain), ("leiden", leiden))}


def rewired(given: nx.Graph) -> dict:
    """The middle 95% of what random graphs give, with igraph swapping the ends."""
    ig.set_random_number_generator(random.Random(1))
    graph = ig.Graph(len(given), list(given.edges), directed=given.is_directed())
    seen = []
    for _ in range(RANDOM_GRAPHS):
        graph.rewire(20 * graph.ecount())
        other = type(given)()
        other.add_nodes_from(given)
        other.add_edges_from(graph.get_edgelist(), weight=1)
        seen.append(figures(other) | modularity(graph))
    ends = {k: np.quantile([s[k] for s in seen], [0.025, 0.975]) for k in seen[0]}
    return {"range": {k: [float(low), float(high)] for k, (low, high) in ends.items()}}


def graph_of(kind: type[nx.Graph], n: int, edges: list) -> nx.Graph:
    graph = kind()
    graph.add_nodes_from(range(n))
    graph.add_edges_from([(a, b) for a, b, *_ in edges], weight=1)
    return graph


def compared(name: str, graph: nx.Graph, answer: dict) -> dict:
    source, target = zip(*graph.edges, strict=True)
    return {
        "name": name,
        "undirected": not graph.is_directed(),
        "nodes": len(graph),
        "source": source,
        "target": target,
        **answer,
    }


def two_mode(rows: int, columns: int, links: int, skew: float, seed: int) -> np.ndarray:
    """Links at random, with more of them on the first rows and columns by the skew."""
    rng = random.Random(seed)
    matrix = np.zeros((rows, columns), dtype=int)
    while matrix.sum() < links:
        matrix[int(rows * rng.random() ** skew), int(columns * rng.random() ** skew)] = 1
    matrix = matrix[matrix.sum(1) > 0]
    return matrix[:, matrix.sum(0) > 0]


def nested(rows: int, columns: int, changed: int, seed: int) -> np.ndarray:
    """Each row has the links of the next one and more, but for a few changed at random."""
    rng = random.Random(seed)
    matrix = np.array(
        [[int(j < columns * (1 - i / rows)) for j in range(columns)] for i in range(rows)]
    )
    for _ in range(changed):
        i, j = rng.randrange(rows), rng.randrange(columns)
        matrix[i, j] = 1 - matrix[i, j]
    matrix = matrix[matrix.sum(1) > 0]
    return matrix[:, matrix.sum(0) > 0]


def projected(name: str, matrix: np.ndarray, pairs: list[tuple[int, int]] | None = None) -> dict:
    """The chance that two rows share as many columns, one column after another.

    Also how many of all pairs of rows get a chance of 0.05 or less, on average.
    """
    model = BipartiteGraph()
    model.set_biadjacency_matrix(matrix)
    with contextlib.redirect_stdout(io.StringIO()):
        model.solve_tool(method="newton", tol=1e-13, eps=1e-13, max_steps=5000)
    link = model.get_bicm_matrix()
    np.testing.assert_allclose(link.sum(1), matrix.sum(1), atol=1e-6)
    np.testing.assert_allclose(link.sum(0), matrix.sum(0), atol=1e-6)
    one, other, shared, chance = [], [], [], []
    low = 0.0
    for a, b in itertools.combinations(range(len(matrix)), 2):
        exactly = np.array([1.0])
        for p in link[a] * link[b]:
            exactly = np.convolve(exactly, [1 - p, p])
        or_more = np.cumsum(exactly[::-1])[::-1]
        low += float(or_more[or_more <= 0.05].max(initial=0))
        if pairs is None or (a, b) in pairs:
            both = int(matrix[a] @ matrix[b])
            one.append(a)
            other.append(b)
            shared.append(both)
            chance.append(float(or_more[both]))
    rows, columns = np.nonzero(matrix)
    return {
        "name": name,
        "rows": rows.tolist(),
        "columns": columns.tolist(),
        "one": one,
        "other": other,
        "shared": shared,
        "chance": chance,
        "low": low,
    }


LADDER = [(0, 1), (1, 2), (0, 2), (2, 3), (3, 4), (4, 5), (3, 5), (5, 6), (6, 7)]
RETURNED = [(0, 1), (1, 0), (1, 2), (2, 1), (2, 3), (3, 0), (4, 0), (4, 5), (5, 3)]
# Only four graphs have as many out of each node and into it. How many of the swaps
# that can be tried would link a pair twice, or a node to itself, differs among them.
FOUR_WAYS = [(0, 2), (1, 3), (2, 0), (2, 3), (3, 1), (3, 2)]
# Five people and the six events that they went to.
GUESTS = [
    (p, 5 + e) for p, went in enumerate(["012", "013", "24", "245", "3"]) for e in map(int, went)
]
SIDES = [0] * 5 + [1] * 6
# Four groups of six, all joined up inside and by one edge to the next.
GROUPS = [
    *(edge for i in range(4) for edge in clique(range(6 * i, 6 * i + 6))),
    *((6 * i, (6 * i + 9) % 24, 1.0) for i in range(4)),
]

if __name__ == "__main__":
    ladder = graph_of(nx.Graph, 8, LADDER)
    returned = graph_of(nx.DiGraph, 6, RETURNED)
    four_ways = graph_of(nx.DiGraph, 4, FOUR_WAYS)
    karate = graph_of(nx.Graph, 34, list(nx.karate_club_graph().edges))
    groups = graph_of(nx.Graph, 24, GROUPS)
    # With every edge from the one kind to the other, no graph with as many out of
    # each node and into it has an edge inside a kind.
    kinds = graph_of(nx.Graph, 11, GUESTS)
    kept_apart = (graph.to_undirected() for graph in graphs_like(graph_of(nx.DiGraph, 11, GUESTS)))
    sparse = graph_of(nx.DiGraph, 40, scattered(40, 0.06, seed=9))
    answers = {
        "writtenOut": [
            compared("ladder", ladder, written_out(ladder)),
            compared("returned", returned, written_out(returned)),
            compared("four ways", four_ways, written_out(four_ways)),
            compared("two kinds", kinds, {"sides": SIDES, **written_out(kinds, kept_apart)}),
        ],
        "rewired": [
            compared("karate club", karate, rewired(karate)),
            compared("four groups", groups, rewired(groups)),
            compared("directed", sparse, rewired(sparse)),
        ],
        "projected": [
            projected("even", two_mode(12, 16, 60, 1, seed=1)),
            projected("skewed", two_mode(16, 30, 120, 2, seed=2)),
            projected("nearly nested", nested(60, 80, 5, seed=3), [(i, i + 1) for i in range(59)]),
        ],
    }
    OUT.write_text(render(answers) + "\n")
    print(json.dumps({g["name"]: g.get("graphs") for g in answers["writtenOut"]}))
