# /// script
# requires-python = ">=3.12"
# dependencies = ["networkx==3.7", "numpy==2.6.0", "scipy==1.18.1"]
# ///
"""Writes metrics.json: small graphs, and what networkx says about each one.

    uv run tests/fixtures/metrics.py

Run from python/. The header above gives the script an environment of its own,
because networkx needs scipy for PageRank and HITS and the package does not
depend on it. The versions are pinned and every graph is seeded, so running it
again gives the same file.

`src/lib/metrics/networkx.test.ts` holds the app's measures to these answers.
Louvain's grouping is left out, since two correct runs can group differently;
both sides score one fixed grouping instead.
"""

import itertools
import json
import math
import pathlib
import random
import textwrap
from collections.abc import Callable
from fractions import Fraction

import networkx as nx
import numpy as np

OUT = pathlib.Path(__file__).with_name("metrics.json")
WIDTH = 100
Edge = tuple[int, int, float]


def star() -> list[Edge]:
    return [(spoke, 0, 1.0) for spoke in range(1, 8)]


def path(n: int) -> list[Edge]:
    return [(i, i + 1, 1.0) for i in range(n - 1)]


def clique(nodes: range) -> list[Edge]:
    return [(a, b, 1.0) for a, b in itertools.combinations(nodes, 2)]


def tree(n: int, seed: int) -> list[Edge]:
    rng = random.Random(seed)
    return [(rng.randrange(i), i, float(rng.randint(1, 9))) for i in range(1, n)]


def two_mode(left: int, right: int, seed: int) -> list[Edge]:
    rng = random.Random(seed)
    pairs = itertools.product(range(left), range(left, left + right))
    return [(a, b, float(rng.randint(1, 9))) for a, b in pairs if rng.random() < 0.3]


def scattered(n: int, chance: float, seed: int) -> list[Edge]:
    """Every ordered pair has the same chance, so some are joined both ways."""
    rng = random.Random(seed)
    pairs = itertools.permutations(range(n), 2)
    return [(a, b, round(rng.uniform(0.1, 5), 2)) for a, b in pairs if rng.random() < chance]


# Two cliques of nearly the same strength joined by a chain: the two leading
# eigenvalues are close, which is what makes an iterative eigenvector slow.
JOINED_CLIQUES = [
    *clique(range(8)),
    *clique(range(8, 16)),
    (0, 16, 1.0),
    (16, 17, 1.0),
    (17, 8, 1.0),
    (3, 18, 1.0),
]
# A zero says the edge carries nothing, which is not the same as saying nothing.
WITH_ZEROS = [
    (a, b, 0.0 if i % 4 == 0 else weight)
    for i, (a, b, weight) in enumerate(scattered(16, 0.2, seed=5))
]
# A clique, a triangle with a tail, a pair, and a node with no edges.
ISLANDS = [
    *clique(range(5)),
    *clique(range(5, 8)),
    (7, 8, 1.0),
    (9, 10, 1.0),
]

DIRECTED: list[tuple[str, int, list[Edge]]] = [
    ("star", 8, star()),
    ("path", 60, path(60)),
    ("weighted tree", 24, tree(24, seed=1)),
    ("two-mode", 20, two_mode(8, 12, seed=2)),
    ("islands", 12, ISLANDS),
    ("joined cliques", 19, JOINED_CLIQUES),
    ("weighted sparse", 30, scattered(30, 0.07, seed=3)),
    ("weighted dense", 18, scattered(18, 0.35, seed=4)),
    ("zero weights", 16, WITH_ZEROS),
]
# The same measures where an edge has no direction. The triangle's edges are all
# written the same way round and the star's all towards the centre, which is how
# a measure that still reads the order of the ends gives itself away.
UNDIRECTED: list[tuple[str, int, list[Edge]]] = [
    ("undirected triangle", 3, clique(range(3))),
    ("undirected star", 8, star()),
    ("undirected weighted tree", 24, tree(24, seed=1)),
    ("undirected islands", 12, ISLANDS),
    ("undirected weighted sparse", 30, scattered(30, 0.07, seed=3)),
    ("undirected weighted dense", 18, scattered(18, 0.35, seed=4)),
]


def undirected(directed: nx.DiGraph) -> nx.Graph:
    """A pair joined in both directions weighs what the two edges weigh together."""
    merged = nx.Graph()
    merged.add_nodes_from(directed)
    for a, b, weight in directed.edges(data="weight"):
        total = merged.get_edge_data(a, b, {"weight": 0})["weight"] + weight
        merged.add_edge(a, b, weight=total)
    return merged


def both_ways(given: nx.Graph) -> nx.MultiGraph:
    """Every edge taken either way round, so a pair joined in both directions has two."""
    graph = nx.MultiGraph()
    graph.add_nodes_from(given)
    graph.add_edges_from(given.edges)
    return graph


def figure(measure: Callable[..., float], *args: object) -> float | None:
    """None where networkx divides zero by zero, having nothing to compare."""
    with np.errstate(invalid="ignore"):
        value = measure(*args)
    return None if math.isnan(value) else float(value)


def alike(given: nx.Graph, column: str) -> float | None:
    """Assortativity by a node's value, among the nodes that have one."""
    graph = both_ways(given)
    values = given.nodes(data=column)
    nx.set_node_attributes(graph, dict(values), column)
    known = graph.subgraph([v for v, value in values if value is not None])
    if known.number_of_edges() == 0:
        return None
    return figure(
        nx.attribute_assortativity_coefficient
        if column == "group"
        else nx.numeric_assortativity_coefficient,
        known,
        column,
    )


def leading(graph: nx.Graph) -> tuple[float, np.ndarray]:
    values, vectors = np.linalg.eigh(nx.to_numpy_array(graph, weight=None))
    return float(values[-1]), np.abs(vectors[:, -1])


def eigenvector(graph: nx.Graph) -> list[float]:
    """Scaled so the largest score is 1, and 0 off the component that leads.

    networkx refuses a graph in several parts, so its strongest part is asked
    about alone. Its solver starts from a random vector and ends on slightly
    different digits each time, so it checks the answer and numpy gives it.
    """
    parts = [graph.subgraph(part) for part in nx.connected_components(graph)]
    part = max(parts, key=lambda p: leading(p)[0])
    vector = leading(part)[1]
    reference = nx.eigenvector_centrality_numpy(part)
    np.testing.assert_allclose(vector, [abs(reference[v]) for v in part], atol=1e-7)
    scores = dict(zip(part, vector / vector.max(), strict=True))
    return [float(scores.get(v, 0)) for v in graph]


def hits(graph: nx.DiGraph) -> tuple[list[float], list[float]] | None:
    """Each scaled so the largest is 1, or None where several answers tie."""
    singular = np.linalg.svd(nx.to_numpy_array(graph), compute_uv=False)
    if singular[1] > singular[0] * (1 - 1e-6):
        return None
    hubs, authorities = nx.hits(graph, max_iter=10_000, tol=1e-13)
    return tuple([score[v] / max(score.values()) for v in graph] for score in (hubs, authorities))


def by_node(scores: dict[int, float], graph: nx.Graph) -> list[float]:
    return [scores[v] for v in graph]


def by_length(given: nx.Graph, means: str) -> dict[str, list[float]]:
    """The path measures with an edge as long as its weight says.

    A pair joined in both directions is as close as the two are strong together,
    and as far apart as the shorter one is long. Lengths are fractions, because
    networkx takes two routes for equally long only if they are exactly that.
    """
    graph = nx.Graph()
    graph.add_nodes_from(given)
    for a, b, weight in undirected(given).edges(data="weight"):
        if means == "closer" and weight > 0:
            graph.add_edge(a, b, length=1 / Fraction(str(round(weight, 6))))
        elif means == "further":
            ways = [given[u][v]["weight"] for u, v in ((a, b), (b, a)) if given.has_edge(u, v)]
            graph.add_edge(a, b, length=Fraction(str(min(ways))))
    # networkx can't count routes with edges of no length in them, and a very
    # short one tells the same routes apart.
    for _, _, edge in graph.edges(data=True):
        edge["positive"] = edge["length"] or Fraction(1, 10**9)
    harmonic = nx.harmonic_centrality(graph, distance="length")
    scores = {
        "betweenness": nx.betweenness_centrality(graph, weight="positive"),
        "closeness": nx.closeness_centrality(graph, distance="length"),
        "harmonic": {v: score / (len(graph) - 1) for v, score in harmonic.items()},
    }
    return {name: [float(score[v]) for v in graph] for name, score in scores.items()}


def holes(measure: Callable[..., dict], graph: nx.Graph) -> list[float | None]:
    """A measure of structural holes, or None for a node with nobody to be between.

    Asked node by node, because effective_size over a whole weighted graph takes
    the wrong maximum in networkx 3.7 (networkx#8906). That way round it takes a
    neighbour of weight 0 for a contact, so those edges are left out first.
    """
    ties = graph.edge_subgraph([(a, b) for a, b, w in graph.edges(data="weight") if w > 0])
    scores = measure(ties, nodes=list(ties), weight="weight")
    return [scores.get(v) for v in graph]


def expected(given: nx.Graph) -> dict:
    """The measures of a graph, by its direction where it has one."""
    directed = given.is_directed()
    graph = undirected(given) if directed else given
    n = len(graph)
    distances = [
        d
        for _, reached in nx.all_pairs_shortest_path_length(graph)
        for d in reached.values()
        if d > 0
    ]
    local = nx.clustering(graph)
    clustered = [local[v] for v in graph if graph.degree(v) > 1]
    part_of = {v: part for part in nx.connected_components(graph) for v in part}
    ranked = hits(given) if directed else None
    groups = nx.community.greedy_modularity_communities(graph, weight="weight")
    grouping = {v: i for i, group in enumerate(groups) for v in group}

    return {
        "density": nx.density(given),
        "diameter": max(distances),
        "avgPathLength": sum(distances) / len(distances),
        "clustering": sum(clustered) / len(clustered),
        "reciprocity": nx.overall_reciprocity(given) if directed else None,
        "assortativity": figure(nx.degree_assortativity_coefficient, both_ways(given)),
        "alikeByGroup": alike(given, "group"),
        "alikeBySize": alike(given, "size"),
        "degree": by_node(dict(given.degree), graph),
        "inDegree": by_node(dict(given.in_degree), graph) if directed else None,
        "outDegree": by_node(dict(given.out_degree), graph) if directed else None,
        "pagerank": by_node(nx.pagerank(given, tol=1e-15, max_iter=10_000), graph),
        "hub": ranked and ranked[0],
        "authority": ranked and ranked[1],
        "betweenness": by_node(nx.betweenness_centrality(graph), graph),
        "closeness": by_node(nx.closeness_centrality(graph), graph),
        "harmonic": [score / (n - 1) for score in by_node(nx.harmonic_centrality(graph), graph)],
        "closer": by_length(given, "closer"),
        "further": by_length(given, "further"),
        "eigenvector": eigenvector(graph),
        "coreness": by_node(nx.core_number(graph), graph),
        "triangles": by_node(nx.triangles(graph), graph),
        "constraint": holes(nx.constraint, graph),
        "effectiveSize": holes(nx.effective_size, graph),
        "componentSize": [len(part_of[v]) for v in graph],
        "embeddedness": [len(nx.common_neighbors(graph, a, b)) for a, b in given.edges],
        "grouping": by_node(grouping, graph),
        "modularity": nx.community.modularity(graph, groups),
    }


def build(kind: type[nx.Graph], name: str, n: int, edges: list[Edge]) -> dict:
    graph = kind()
    graph.add_nodes_from(range(n))
    graph.add_weighted_edges_from(edges)
    # One node in seven has nothing in the columns that nodes are compared by.
    rng = random.Random(name)
    for v in graph:
        known = v % 7 != 5
        graph.nodes[v]["group"] = rng.choice("xyz") if known else None
        graph.nodes[v]["size"] = round(rng.uniform(1, 100), 1) if known else None
    # networkx lists edges by source node, and the answers per edge follow that.
    source, target, weight = zip(*graph.edges(data="weight"), strict=True)
    return {
        "name": name,
        "undirected": not graph.is_directed(),
        "nodes": n,
        "source": source,
        "target": target,
        "weight": weight,
        "group": [graph.nodes[v]["group"] for v in graph],
        "size": [graph.nodes[v]["size"] for v in graph],
        "expected": expected(graph),
    }


def render(value: object, indent: int = 0) -> str:
    """JSON the way `pnpm format` lays it out, so the file passes its check."""
    pad = " " * (indent + 2)
    if isinstance(value, dict):
        lines = [f'{pad}"{key}": {render(item, indent + 2)}' for key, item in value.items()]
        return "{\n" + ",\n".join(lines) + "\n" + " " * indent + "}"
    if isinstance(value, list | tuple):
        items = [render(item, indent + 2) for item in value]
        if isinstance(value[0], dict):
            return "[\n" + ",\n".join(pad + item for item in items) + "\n" + " " * indent + "]"
        row = ", ".join(items)
        wrapped = textwrap.wrap(row, WIDTH, initial_indent=pad, subsequent_indent=pad)
        return "[\n" + "\n".join(wrapped) + "\n" + " " * indent + "]"
    if isinstance(value, float):
        rounded = round(value, 9)
        return json.dumps(int(rounded) if rounded.is_integer() else rounded)
    return json.dumps(value)


if __name__ == "__main__":
    graphs = [build(nx.DiGraph, *graph) for graph in DIRECTED]
    graphs += [build(nx.Graph, *graph) for graph in UNDIRECTED]
    OUT.write_text(render(graphs) + "\n")
