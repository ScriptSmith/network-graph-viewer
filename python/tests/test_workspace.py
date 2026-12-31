import datetime
import decimal
import io
import json
import pathlib

import networkx as nx
import pandas as pd
import pytest

from network_graph_viewer import build_workspace, to_cell, to_table

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
FIXTURE = FIXTURES / "workspace.json"

EDGES = [
    {"from": "ana", "to": "ben", "weight": 3, "team": "design"},
    {"from": "ben", "to": "cleo", "weight": 1, "team": "design"},
    {"from": "cleo", "to": "ana", "weight": 4, "team": "research"},
]


def test_builds_a_workspace_from_records():
    workspace = build_workspace(EDGES, source="from", target="to", name="Team")

    assert workspace["format"] == "network-graph-viewer"
    assert workspace["version"] == 1
    doc = workspace["doc"]
    assert doc["name"] == "Team"
    assert doc["mapping"] == {"source": "from", "target": "to", "attrs": ["weight", "team"]}
    assert doc["nodesDeclared"] is False
    assert doc["nodeIdColumn"] == "Id"
    assert [c["name"] for c in doc["edges"]["columns"]] == ["from", "to", "weight", "team"]
    assert [c["type"] for c in doc["edges"]["columns"]] == ["text", "text", "number", "text"]


def test_derives_a_node_row_for_every_endpoint_once():
    doc = build_workspace(EDGES, source="from", target="to")["doc"]
    assert [row["Id"] for row in doc["nodes"]["rows"]] == ["ana", "ben", "cleo"]


def test_an_id_with_spaces_around_it_is_the_node_the_app_reads_it_as():
    doc = build_workspace([("ana ", "ben"), ("ana", "  ")])["doc"]
    assert [row["Id"] for row in doc["nodes"]["rows"]] == ["ana", "ben"]

    doc = build_workspace([("ana", "ben")], nodes=[{"Id": "ana "}, {"Id": "ben"}])["doc"]
    assert len(doc["nodes"]["rows"]) == 2


def test_a_declared_node_table_keeps_its_attributes_and_gains_the_strangers():
    nodes = [{"Id": "ana", "dept": "design"}, {"Id": "zoe", "dept": "ops"}]
    doc = build_workspace(EDGES, source="from", target="to", nodes=nodes)["doc"]

    assert doc["nodesDeclared"] is True
    assert doc["nodeIdColumn"] == "Id"
    ids = [row["Id"] for row in doc["nodes"]["rows"]]
    # zoe is in no edge and survives; ben and cleo were named only by edges.
    assert ids == ["ana", "zoe", "ben", "cleo"]
    assert doc["nodes"]["rows"][0]["dept"] == "design"
    assert doc["nodes"]["rows"][2] == {"Id": "ben", "dept": None}


def test_column_types_come_from_a_dataframe_dtype():
    frame = pd.DataFrame(
        {
            "from": ["0071", "0071"],
            "to": ["0042", "0500"],
            "weight": [1.5, 2.5],
            "active": [True, False],
            "seen": pd.to_datetime(["2024-03-01", "2024-03-02"]),
        }
    )
    doc = build_workspace(frame, source="from", target="to")["doc"]
    types = {c["name"]: c["type"] for c in doc["edges"]["columns"]}

    # Zero-padded ids stay text: a node id that loses its leading zeros
    # collides with its neighbour.
    assert types == {
        "from": "text",
        "to": "text",
        "weight": "number",
        "active": "bool",
        "seen": "text",
    }
    assert doc["edges"]["rows"][0]["seen"].startswith("2024-03-01")


def ends(edges, **kwargs):
    mapping = build_workspace(edges, **kwargs)["doc"]["mapping"]
    return mapping["source"], mapping["target"]


@pytest.mark.parametrize(
    "case",
    json.loads((FIXTURES / "endpoint_columns.json").read_text()),
    ids=lambda case: ", ".join(case["columns"]),
)
def test_the_ends_are_found_by_the_names_the_app_looks_for(case):
    """The JavaScript side reads this same file and asks the app's own rule."""
    frame = pd.DataFrame([["x"] * len(case["columns"])], columns=case["columns"])
    assert ends(frame) == (case["source"], case["target"])


def types_of(records, **kwargs):
    columns = build_workspace(records, **kwargs)["doc"]["edges"]["columns"]
    return {column["name"]: column["type"] for column in columns}


@pytest.mark.parametrize(
    "case",
    json.loads((FIXTURES / "column_types.json").read_text()),
    ids=lambda case: f"{case['column']} {case['values']}",
)
def test_a_column_is_typed_the_way_the_app_types_it(case):
    """The JavaScript side reads this same file and asks the app's own rule."""
    records = [{"source": "a", "target": "b", case["column"]: value} for value in case["values"]]
    assert types_of(records)[case["column"]] == case["type"]


def test_a_column_is_typed_by_the_whole_of_it():
    numbers = [{"u": "a", "v": "b", "n": str(i)} for i in range(1000)]
    assert types_of(numbers)["n"] == "number"
    assert types_of([*numbers, {"u": "a", "v": "b", "n": "007"}])["n"] == "text"


def test_the_ends_of_an_edge_and_the_ids_of_the_nodes_are_typed_as_ids():
    # 1.10 and 1.1 are two nodes, and one number.
    pairs = [("1.10", "1"), ("1.1", "2")]
    assert types_of(pairs) == {"source": "text", "target": "number"}
    records = [{"n": u, "a": u, "b": v} for u, v in pairs]
    assert types_of(records, source="a", target="b") == {"n": "number", "a": "text", "b": "number"}

    nodes = [{"who": "1.10", "n": "1.10"}, {"who": "1.1", "n": "1.1"}]
    doc = build_workspace([("1.1", "1.10")], nodes=nodes, node_id="who")["doc"]
    assert [column["type"] for column in doc["nodes"]["columns"]] == ["text", "number"]

    # An end that only the edges name joins the numbers in a node table.
    frame = pd.DataFrame({"Id": [1, 2]})
    doc = build_workspace([(1, 2), (2, "x")], nodes=frame)["doc"]
    assert doc["nodes"]["columns"] == [{"name": "Id", "type": "text"}]


def test_row_numbers_read_back_from_a_csv_are_not_an_end():
    frame = pd.DataFrame({"person": ["ann"], "friend": ["bob"]})
    back = pd.read_csv(io.StringIO(frame.to_csv()))
    assert list(back.columns) == ["Unnamed: 0", "person", "friend"]
    assert ends(back) == ("person", "friend")
    assert ends(back, source="person") == ("person", "friend")
    assert ends(back, target="person") == ("friend", "person")


def test_an_end_that_was_named_always_stands():
    frame = pd.DataFrame({"id": [1], "source": ["a"], "target": ["b"], "via": ["c"]})
    assert ends(frame, source="id") == ("id", "target")
    assert ends(frame, target="via") == ("source", "via")
    assert ends(frame, source="target") == ("target", "id")
    assert ends(frame, target="source") == ("id", "source")
    assert ends(frame, source="via", target="id") == ("via", "id")


def test_a_grouped_frame_keeps_the_columns_it_was_grouped_by():
    frame = pd.DataFrame({"s": ["a", "a"], "t": ["b", "b"], "w": [1, 2]})
    doc = build_workspace(frame.groupby(["s", "t"]).agg(total=("w", "sum"), n=("w", "size")))["doc"]

    assert doc["mapping"] == {"source": "s", "target": "t", "attrs": ["total", "n"]}
    assert doc["edges"]["rows"] == [{"s": "a", "t": "b", "total": 3, "n": 2}]
    assert [c["type"] for c in doc["edges"]["columns"]] == ["text", "text", "number", "number"]


def test_an_index_naming_one_end_joins_a_frame_holding_the_other():
    frame = pd.DataFrame({"t": ["b"]}, index=pd.Index(["a"], name="s"))
    assert ends(frame) == ("s", "t")


def test_a_named_index_beside_two_columns_is_an_attribute_of_the_edge():
    frame = pd.DataFrame(
        {"u": ["a", "b"], "v": ["b", "c"]},
        index=pd.Index(pd.to_datetime(["2024-03-01", "2024-03-02"]), name="date"),
    )
    doc = build_workspace(frame)["doc"]
    assert doc["mapping"] == {"source": "u", "target": "v", "attrs": ["date"]}
    assert doc["edges"]["rows"][0]["date"] == "2024-03-01T00:00:00"


def test_an_index_level_with_no_name_is_numbered():
    index = pd.MultiIndex.from_tuples([("a", "b"), ("b", "c")])
    doc = build_workspace(pd.DataFrame({"w": [1, 2]}, index=index))["doc"]
    assert doc["mapping"] == {"source": "level_0", "target": "level_1", "attrs": ["w"]}
    # An index and nothing else is still an edge list.
    assert ends(pd.DataFrame(index=index)) == ("level_0", "level_1")


def calls():
    return pd.DataFrame(
        {"caller": ["ana", "ben"], "callee": ["ben", "cleo"], "minutes": [1, 2], "cost": [3, 4]}
    )


def test_an_index_over_a_frame_that_holds_both_ends_does_not_replace_them():
    apart = calls().assign(team=["p", "q"], year=[2024, 2024], month=[1, 2])
    stacked = pd.concat({"jan": calls(), "feb": calls()})
    # A group key over the row numbers, which is what `apply` leaves behind.
    picked = pd.concat({"p": calls()[:1], "q": calls()[1:]}, names=["team", None])
    for edges in (stacked, picked, apart.set_index(["year", "month"])):
        assert ends(edges) == ("caller", "callee")

    # The same with people who are numbers, where the names cannot help.
    for edges in (stacked, picked):
        numbered = edges.assign(caller=range(len(edges)), callee=range(1, len(edges) + 1))
        assert ends(numbered) == ("caller", "callee")
    dated = pd.DataFrame(
        {"caller": [1, 2], "callee": [2, 3], "year": [2024, 2024], "month": [1, 1]}
    )
    assert ends(dated.set_index(["year", "month"])) == ("caller", "callee")

    doc = build_workspace(stacked)["doc"]
    assert doc["mapping"]["attrs"] == ["minutes", "cost", "level_0", "level_1"]


def test_the_levels_of_a_grouped_frame_are_its_ends():
    grouped = calls().groupby(["caller", "callee"])
    assert ends(grouped.sum()) == ("caller", "callee")
    assert ends(calls().groupby(["minutes", "cost"]).size().to_frame("n").assign(m=1)) == (
        "minutes",
        "cost",
    )
    # Two dates are not two people, though the table holds both as text.
    when = calls().assign(when=pd.to_datetime(["2024-03-01", "2024-03-02"]))
    spans = when.groupby(["caller", "callee"]).agg(first=("when", "min"), last=("when", "max"))
    assert ends(spans) == ("caller", "callee")


def test_row_numbers_stay_out_of_the_edge_table():
    frame = pd.DataFrame({"a": ["x", "y", "z"], "b": ["y", "z", "x"], "w": [1, 2, 3]})
    for edges in (frame, frame[frame["w"] > 1], frame.sort_values("w", ascending=False)):
        table = to_table(edges, "Edges")
        assert [c["name"] for c in table["columns"]] == ["a", "b", "w"]


def test_an_index_named_after_a_column_does_not_collide_with_it():
    frame = pd.DataFrame({"a": ["x", "y"], "b": ["y", "z"]})

    # The same values twice over, which is what `drop=False` leaves behind.
    table = to_table(frame.set_index("a", drop=False), "Edges")
    assert [c["name"] for c in table["columns"]] == ["a", "b"]

    table = to_table(frame.rename_axis(index="a"), "Edges")
    assert [c["name"] for c in table["columns"]] == ["a", "b", "a 2"]
    assert table["rows"][1] == {"a": "y", "b": "z", "a 2": 1}


def node_ids(nodes, edges=(("ana", "ben"), ("ben", "cleo"))):
    doc = build_workspace(list(edges), nodes=nodes)["doc"]
    return doc["nodeIdColumn"], [row[doc["nodeIdColumn"]] for row in doc["nodes"]["rows"]]


def test_a_node_frame_indexed_by_its_ids_is_keyed_by_them():
    people = pd.DataFrame({"name": ["ana", "ben", "cleo"], "dept": ["x", "y", "x"]})

    assert node_ids(people.set_index("name")) == ("name", ["ana", "ben", "cleo"])
    # Named after nothing the app would recognise, and there by hand.
    indexed = people.set_index("name").rename_axis(index="who")
    assert node_ids(indexed) == ("who", ["ana", "ben", "cleo"])
    assert node_ids(indexed.rename_axis(index=None)) == ("Id", ["ana", "ben", "cleo"])
    # Beside a column of display names, which reads like an id and is not one.
    titled = indexed.rename_axis(index=None).assign(name=["Ana", "Ben", "Cleo"])
    assert node_ids(titled) == ("Id", ["ana", "ben", "cleo"])
    # Nothing but the names.
    assert node_ids(pd.DataFrame(index=["ana", "ben", "cleo"])) == ("Id", ["ana", "ben", "cleo"])


def test_an_index_of_ids_does_not_displace_a_column_of_them():
    people = pd.DataFrame({"Id": ["ana", "ben", "cleo"], "email": ["a@x", "b@x", "c@x"]})
    assert node_ids(people.set_index("email")) == ("Id", ["ana", "ben", "cleo"])
    assert node_ids(people.set_index("Id", drop=False)) == ("Id", ["ana", "ben", "cleo"])
    # Whatever the two are called.
    people = people.rename(columns={"Id": "person", "email": "key"})
    assert node_ids(people.set_index("key")) == ("person", ["ana", "ben", "cleo"])


def test_a_column_named_like_an_id_keeps_the_ids_when_the_index_does_no_better():
    people = pd.DataFrame({"Id": ["ana", "ben"], "dept": ["x", "y"]})
    # The same names again, and an edge to somebody neither of them lists.
    twice = people.set_axis(people["Id"].tolist())
    assert node_ids(twice) == ("Id", ["ana", "ben", "cleo"])

    # Nothing for the edges to say, as when a filter leaves none.
    mailed = people.assign(email=["a@x", "b@x"]).set_index("email")
    none_left = pd.DataFrame({"source": ["ana"], "target": ["ben"]})[:0]
    assert build_workspace(none_left, nodes=mailed)["doc"]["nodeIdColumn"] == "Id"
    # Between two names that both read like an id, the index is the key.
    keyed = people.rename(columns={"dept": "label"}).set_index("Id")
    assert build_workspace(none_left, nodes=keyed)["doc"]["nodeIdColumn"] == "Id"


def test_an_index_that_repeats_is_not_a_key_unless_it_names_the_edges():
    staff = pd.DataFrame({"person": ["ana", "ben", "cleo"], "team": ["x", "x", "y"]})
    assert node_ids(staff.set_index("team"), [("p", "q")])[0] == "person"
    assert (
        node_ids(staff.assign(name=["ana", "ana", "ben"]).set_index("name")[["team"]])[0] == "name"
    )


def test_numbers_in_a_node_index_are_ids_only_when_the_edges_say_so():
    people = pd.DataFrame({"person": ["zoe", "ana", "ben", "cleo"], "age": [1, 2, 3, 4]})
    # What a filter leaves behind is where the rows used to be.
    assert node_ids(people[people["age"] > 1]) == ("person", ["ana", "ben", "cleo"])

    towns = pd.DataFrame({"region": ["north", "south"]}, index=[10, 20])
    assert node_ids(towns, [(10, 20)]) == ("Id", [10, 20])
    # Row numbers that happen to be ids too lose to a column that holds them.
    towns = pd.DataFrame({"region": ["n", "s"], "code": [1, 2]}, index=[2, 3])
    assert node_ids(towns, [(1, 2)])[0] == "region"


def test_the_levels_over_a_node_frame_come_after_its_columns():
    people = pd.DataFrame({"person": ["ana", "ben", "cleo"], "age": [1, 2, 3]})
    for frame in (people, people[["person"]]):
        nodes = pd.concat({"staff": frame[:2], "guests": frame[2:]})
        assert node_ids(nodes) == ("person", ["ana", "ben", "cleo"])


def test_row_numbers_are_ids_when_the_edges_name_rows():
    graph = nx.karate_club_graph()
    members = pd.DataFrame.from_dict(dict(graph.nodes(data=True)), orient="index")
    assert node_ids(members, graph.edges) == ("Id", list(range(34)))

    # A count that happens to match some of them is no key.
    seen = members.assign(visits=[row % 5 for row in range(34)])
    assert node_ids(seen, graph.edges)[0] == "Id"

    # Another key the edges name comes first, since the two could be one apart.
    towns = pd.DataFrame({"region": ["n", "s", "s"], "code": [1, 2, 3]})
    assert node_ids(towns, [(1, 2)])[0] == "region"
    assert node_ids(towns.rename(columns={"code": "id"}), [(1, 2)]) == ("id", [1, 2, 3])


def test_a_node_id_that_was_named_always_stands():
    people = pd.DataFrame({"mail": ["a@x", "b@x"]}, index=pd.Index(["ana", "ben"], name="name"))
    doc = build_workspace([("a@x", "b@x")], nodes=people, node_id="mail")["doc"]
    assert doc["nodeIdColumn"] == "mail"


def test_builds_from_pairs():
    doc = build_workspace([("a", "b"), ("b", "c")])["doc"]
    assert doc["mapping"]["source"] == "source"
    assert doc["mapping"]["target"] == "target"
    assert len(doc["edges"]["rows"]) == 2


def test_builds_from_networkx_with_attributes():
    graph = nx.DiGraph()
    graph.add_node("ana", dept="design")
    graph.add_node("ben", dept="research")
    graph.add_edge("ana", "ben", weight=2)

    doc = build_workspace(graph)["doc"]

    assert doc["nodesDeclared"] is True
    assert doc["edges"]["rows"] == [{"source": "ana", "target": "ben", "weight": 2}]
    assert {row["Id"]: row["dept"] for row in doc["nodes"]["rows"]} == {
        "ana": "design",
        "ben": "research",
    }


@pytest.mark.parametrize("kind", [nx.Graph, nx.DiGraph, nx.MultiGraph, nx.MultiDiGraph])
def test_the_ends_of_a_networkx_edge_are_never_its_attributes(kind):
    graph = kind()
    graph.add_node("TP53", Id="ENSG00000141510")
    graph.add_edge("TP53", "MDM2", source="pubmed", target="liver")
    graph.add_edge("MDM2", "MDM4", **{"source": "biogrid", "source 2": "taken"})

    workspace = build_workspace(graph)
    doc = workspace["doc"]

    assert doc["mapping"]["source"] == "source"
    assert doc["mapping"]["target"] == "target"
    assert doc["edges"]["rows"] == [
        {
            "source": "TP53",
            "target": "MDM2",
            "source 3": "pubmed",
            "target 2": "liver",
            "source 2": None,
        },
        {
            "source": "MDM2",
            "target": "MDM4",
            "source 3": "biogrid",
            "target 2": None,
            "source 2": "taken",
        },
    ]
    assert doc["nodeIdColumn"] == "Id"
    assert doc["nodes"]["rows"] == [
        {"Id": "TP53", "Id 2": "ENSG00000141510"},
        {"Id": "MDM2", "Id 2": None},
        {"Id": "MDM4", "Id 2": None},
    ]


@pytest.mark.parametrize("kind", [nx.MultiGraph, nx.MultiDiGraph])
def test_the_keys_of_a_multigraph_are_a_column_when_somebody_chose_them(kind):
    graph = kind()
    graph.add_edge("a", "b", key="road", km=3)
    graph.add_edge("a", "b", key="rail", km=2)
    rows = build_workspace(graph)["doc"]["edges"]["rows"]
    assert [row["key"] for row in rows] == ["road", "rail"]
    assert [row["km"] for row in rows] == [3, 2]

    # An attribute of the same name gives way, as it does to the ends.
    graph.edges["a", "b", "road"]["key"] = "A1"
    rows = build_workspace(graph)["doc"]["edges"]["rows"]
    assert [(row["key"], row["key 2"]) for row in rows] == [("road", "A1"), ("rail", None)]

    # 0, 1, 2 is only networkx counting.
    graph = kind([("a", "b"), ("a", "b"), ("b", "c")])
    columns = build_workspace(graph)["doc"]["edges"]["columns"]
    assert [c["name"] for c in columns] == ["source", "target"]


def test_a_graph_is_undirected_when_networkx_says_so_or_it_is_asked_for():
    def undirected(edges, **kwargs):
        doc = build_workspace(edges, **kwargs)["doc"]
        # Left out rather than written as false, the way the app writes it.
        assert doc.get("undirected", True) is True
        return "undirected" in doc

    pair = [("a", "b")]
    assert undirected(nx.Graph(pair))
    assert undirected(nx.MultiGraph(pair))
    assert not undirected(nx.DiGraph(pair))
    assert not undirected(nx.MultiDiGraph(pair))
    # Nothing else can say how it was meant.
    assert not undirected(pair)
    assert undirected(pair, directed=False)
    assert undirected(nx.DiGraph(pair), directed=False)
    assert not undirected(nx.Graph(pair), directed=True)


def test_arrowheads_can_be_left_off_a_graph_that_still_has_a_direction():
    plain = build_workspace(nx.DiGraph([("a", "b")]), arrows=False)
    assert plain["style"]["arrows"] is False
    assert "undirected" not in plain["doc"]
    # What an undirected graph is drawn like is up to the app, which draws none.
    assert build_workspace(nx.Graph([("a", "b")]))["style"]["arrows"] is True


def test_a_graph_with_nodes_and_no_edges_draws_its_nodes():
    graph = nx.Graph()
    graph.add_node("ana", dept="design")
    graph.add_node("ben")

    workspace = build_workspace(graph)
    doc = workspace["doc"]
    assert doc["edges"]["rows"] == []
    assert doc["mapping"] == {"source": "source", "target": "target", "attrs": []}
    assert [row["Id"] for row in doc["nodes"]["rows"]] == ["ana", "ben"]
    assert workspace["showIsolated"] is True

    people = pd.DataFrame({"name": ["ana"], "dept": ["design"]})
    for edges in ([], iter(()), pd.DataFrame()):
        doc = build_workspace(edges, source="from", target="to", nodes=people)["doc"]
        assert doc["mapping"] == {"source": "from", "target": "to", "attrs": []}
        assert doc["nodes"]["rows"] == [{"name": "ana", "dept": "design"}]

    for nothing in (nx.Graph(), []):
        with pytest.raises(ValueError, match="no rows to draw"):
            build_workspace(nothing)


def test_the_dict_on_the_end_of_an_edge_tuple_is_its_attributes():
    graph = nx.Graph()
    graph.add_edge("a", "b", weight=2, source="pubmed")
    graph.add_edge("b", "c", kind="x")

    for edges in (graph.edges(data=True), list(graph.edges(data=True))):
        doc = build_workspace(edges)["doc"]
        assert doc["edges"]["rows"] == [
            {"source": "a", "target": "b", "weight": 2, "source 2": "pubmed", "kind": None},
            {"source": "b", "target": "c", "weight": None, "source 2": None, "kind": "x"},
        ]

    # A number is still the weight, whatever its neighbours carry.
    rows = build_workspace([("a", "b", 3), ("b", "c", {"weight": 4}), ("c", "a")])["doc"]
    assert [row["weight"] for row in rows["edges"]["rows"]] == [3, 4, None]

    with pytest.raises(ValueError, match="needs a source and a target"):
        build_workspace([("a", {"weight": 4})])


def test_an_edge_tuple_can_carry_a_key_ahead_of_its_attributes():
    graph = nx.MultiGraph()
    graph.add_edge("a", "b", key="road", km=3)
    graph.add_edge("a", "b", key="rail", km=2)
    doc = build_workspace(graph.edges(keys=True, data=True))["doc"]
    assert doc["edges"]["rows"] == [
        {"source": "a", "target": "b", "key": "road", "km": 3},
        {"source": "a", "target": "b", "key": "rail", "km": 2},
    ]

    graph = nx.MultiGraph([("a", "b"), ("a", "b")])
    doc = build_workspace(graph.edges(keys=True, data=True))["doc"]
    assert doc["edges"]["rows"] == [{"source": "a", "target": "b"}] * 2


def test_an_end_can_be_called_what_another_column_would_have_been():
    def rows(edges, **kwargs):
        return build_workspace(edges, **kwargs)["doc"]["edges"]["rows"]

    expected = [{"key": "a", "to": "b", "key 2": "road", "km": 1}]
    assert rows([("a", "b", "road", {"km": 1})], source="key", target="to") == expected
    graph = nx.MultiGraph()
    graph.add_edge("a", "b", key="road", km=1)
    assert rows(graph, source="key", target="to") == expected
    assert rows([("a", "b", 3)], source="weight") == [{"weight": "a", "target": "b", "weight 2": 3}]

    # One end named after the other's default leaves two ends all the same.
    for edges in ([("a", "b")], nx.Graph([("a", "b")])):
        doc = build_workspace(edges, source="target")["doc"]
        assert doc["edges"]["rows"] == [{"target": "a", "target 2": "b"}]
        assert (doc["mapping"]["source"], doc["mapping"]["target"]) == ("target", "target 2")
        assert rows(edges, target="source") == [{"source 2": "a", "source": "b"}]


def test_positions_can_be_pairs_and_point_up_the_way_plots_do():
    import numpy as np

    pairs = {0: np.array([-500.0, 0.0]), np.int64(1): (500, 300), 2.0: [0, -300]}
    positions = build_workspace([(0, 1), (1, 2)], positions=pairs)["positions"]
    # The app counts y downwards, so the node at the top of the plot has the
    # smallest one. The keys are ids, written the way the app writes them.
    assert positions == {
        "0": {"x": -500, "y": 0},
        "1": {"x": 500, "y": -300},
        "2": {"x": 0, "y": 300},
    }
    assert json.loads(json.dumps(positions)) == positions


def test_positions_the_app_wrote_go_back_as_they_were():
    saved = {"ana": {"x": 1, "y": 2.5}, "ben": {"x": -1, "y": 0}}
    workspace = build_workspace(EDGES, source="from", target="to", positions=saved)
    assert workspace["positions"] == saved


def test_a_layout_drawn_to_a_unit_square_is_given_room():
    graph = nx.path_graph(9)
    laid_out = nx.circular_layout(graph)
    positions = build_workspace(graph, positions=laid_out)["positions"]

    across = [p["x"] for p in positions.values()]
    assert max(across) - min(across) > 200
    # Enlarged, and nothing else: every node keeps its direction from the middle.
    grown = positions["0"]["x"] / laid_out[0][0]
    for node, (x, y) in laid_out.items():
        assert positions[str(node)]["x"] == pytest.approx(x * grown)
        assert positions[str(node)]["y"] == pytest.approx(-y * grown)

    # One point has no size to go by.
    assert build_workspace(graph, positions={0: (0.5, 0.5)})["positions"] == {
        "0": {"x": 0.5, "y": -0.5}
    }


@pytest.mark.parametrize("point", [(1, 2, 3), (1,), 5, "ab", (float("nan"), 0), {"x": 1}])
def test_a_position_that_is_not_a_point_is_refused_by_name(point):
    with pytest.raises(ValueError, match="position of 'ana'"):
        build_workspace(EDGES, source="from", target="to", positions={"ana": point})


def test_pinned_nodes_are_named_the_way_the_app_names_them():
    assert build_workspace([(1, 2)], pinned=[1.0, 2])["pinned"] == ["1", "2"]


def test_style_names_a_column_or_takes_a_token_whole():
    workspace = build_workspace(EDGES, source="from", target="to", color="team")
    assert workspace["style"]["nodeColor"] == "column:team"

    workspace = build_workspace(EDGES, source="from", target="to", color="cell:team")
    assert workspace["style"]["nodeColor"] == "cell:team"

    workspace = build_workspace(EDGES, source="from", target="to")
    assert workspace["style"]["nodeColor"] == "none"
    assert workspace["style"]["nodeSize"] == "metric:degree"


def test_node_attrs_choose_the_hover_details_and_are_checked_by_name():
    nodes = [{"Id": "ana", "dept": "design", "seat": "4F"}]
    workspace = build_workspace(EDGES, source="from", target="to", nodes=nodes, node_attrs=["dept"])
    assert workspace["doc"]["mapping"]["nodeAttrs"] == ["dept"]

    workspace = build_workspace(EDGES, source="from", target="to", nodes=nodes)
    assert "nodeAttrs" not in workspace["doc"]["mapping"]

    with pytest.raises(ValueError, match="No node column named 'nope'"):
        build_workspace(EDGES, source="from", target="to", nodes=nodes, node_attrs=["nope"])


def test_a_column_of_colors_earns_the_color_role_and_prose_does_not():
    rows = [
        {"a": "x", "b": "y", "paint": "#b7410e", "note": "likes red"},
        {"a": "y", "b": "z", "paint": "#3987e5", "note": "red again"},
    ]
    table = build_workspace(rows, source="a", target="b")["doc"]["edges"]
    by_name = {c["name"]: c for c in table["columns"]}
    assert by_name["paint"]["role"] == "color"
    assert "role" not in by_name["note"]


def test_urls_and_image_urls_are_told_apart():
    rows = [
        {"a": "x", "b": "y", "site": "https://example.test/a", "pic": "https://example.test/a.png"},
        {"a": "y", "b": "z", "site": "https://example.test/b", "pic": "https://example.test/b.png"},
    ]
    table = build_workspace(rows, source="a", target="b")["doc"]["edges"]
    by_name = {c["name"]: c for c in table["columns"]}
    assert by_name["site"]["role"] == "url"
    assert by_name["pic"]["role"] == "image"


def test_declared_roles_override_and_are_checked():
    nodes = [{"Id": "ana", "swatch": "#fff"}]
    workspace = build_workspace(
        EDGES, source="from", target="to", nodes=nodes, roles={"team": "color"}
    )
    edge_columns = {c["name"]: c for c in workspace["doc"]["edges"]["columns"]}
    assert edge_columns["team"]["role"] == "color"

    with pytest.raises(ValueError, match="Unknown role"):
        build_workspace(EDGES, source="from", target="to", roles={"team": "flavour"})
    with pytest.raises(ValueError, match="No column named 'nope'"):
        build_workspace(EDGES, source="from", target="to", roles={"nope": "color"})


def test_repeated_rows_make_one_width_the_way_that_is_asked_for():
    pair = {"source": "from", "target": "to", "edge_width": "weight"}
    workspace = build_workspace(EDGES, **pair, edge_width_merge="sum")
    assert workspace["style"]["edgeWidth"] == "column:weight"
    assert workspace["style"]["edgeWidthMerge"] == "sum"
    # Absent is how the app says the mean, for this and for every older file.
    assert "edgeWidthMerge" not in build_workspace(EDGES, **pair)["style"]

    with pytest.raises(ValueError, match="Unknown edge_width_merge 'median'"):
        build_workspace(EDGES, **pair, edge_width_merge="median")


def test_type_styles_pass_through_shape_checked():
    workspace = build_workspace(
        EDGES,
        source="from",
        target="to",
        type_styles={
            "column": "team",
            "styles": {"design": {"color": "#e2762f", "size": 12, "attrs": ["weight"]}},
        },
        edge_type_styles={
            "column": "team",
            "styles": {"design": {"color": "#3f9f6e", "width": 4, "attrs": []}},
        },
    )
    assert workspace["style"]["typeStyles"] == {
        "column": "team",
        "styles": {"design": {"color": "#e2762f", "size": 12, "attrs": ["weight"]}},
    }
    assert workspace["style"]["edgeTypeStyles"] == {
        "column": "team",
        "styles": {"design": {"color": "#3f9f6e", "width": 4, "attrs": []}},
    }

    with pytest.raises(ValueError, match="must be '#rrggbb'"):
        build_workspace(
            EDGES,
            source="from",
            target="to",
            type_styles={"column": "team", "styles": {"design": {"color": "orange"}}},
        )
    with pytest.raises(ValueError, match="must be a list of column names"):
        build_workspace(
            EDGES,
            source="from",
            target="to",
            edge_type_styles={"column": "team", "styles": {"design": {"attrs": "weight"}}},
        )


def test_pinned_nodes_are_written_only_when_there_are_any():
    workspace = build_workspace(EDGES, source="from", target="to", pinned=["ana"])
    assert workspace["pinned"] == ["ana"]

    workspace = build_workspace(EDGES, source="from", target="to")
    assert "pinned" not in workspace


def test_a_label_column_becomes_the_node_label_token():
    nodes = [{"Id": "ana", "Name": "Ana Lopes"}]
    workspace = build_workspace(EDGES, source="from", target="to", nodes=nodes, label="Name")
    assert workspace["style"]["nodeLabel"] == "column:Name"

    workspace = build_workspace(EDGES, source="from", target="to")
    assert workspace["style"]["nodeLabel"] == "none"


def test_a_column_that_is_not_there_is_refused_by_name():
    with pytest.raises(ValueError, match="No source column named 'nope'"):
        build_workspace(EDGES, source="nope", target="to")


def test_an_unknown_layout_is_refused():
    with pytest.raises(ValueError, match="Unknown layout"):
        build_workspace(EDGES, source="from", target="to", layout="spiral")


def test_ragged_records_are_squared_off():
    table = to_table([{"a": 1}, {"a": 2, "b": 3}], "Edges")
    assert [c["name"] for c in table["columns"]] == ["a", "b"]
    assert table["rows"] == [{"a": 1, "b": None}, {"a": 2, "b": 3}]


class TestToCell:
    def test_keeps_the_digits_of_an_integer_too_large_to_be_a_number(self):
        assert to_cell(2**53) == "9007199254740992"
        assert to_cell(2**53 - 1) == 2**53 - 1

    def test_empty_values_all_come_out_as_nothing(self):
        assert to_cell(None) is None
        assert to_cell(float("nan")) is None
        assert to_cell(float("inf")) is None
        assert to_cell(pd.NA) is None
        assert to_cell(pd.NaT) is None

    def test_numpy_scalars_give_up_their_python_value(self):
        import numpy as np

        assert to_cell(np.int64(7)) == 7
        assert to_cell(np.float64(1.5)) == 1.5
        assert to_cell(np.bool_(True)) is True
        assert to_cell(np.float64("nan")) is None

    def test_shapes_a_cell_cannot_hold_become_text(self):
        assert to_cell(datetime.date(2024, 3, 1)) == "2024-03-01"
        assert to_cell(datetime.datetime(2024, 3, 1, 12, 30)) == "2024-03-01T12:30:00"
        assert to_cell(decimal.Decimal("1.25")) == 1.25
        assert to_cell(b"hi") == "aGk="
        assert to_cell(("a", "b")) == "('a', 'b')"

    def test_booleans_stay_booleans_rather_than_becoming_ones_and_zeros(self):
        assert to_cell(True) is True
        assert to_cell(False) is False


def test_the_committed_fixtures_still_match_what_we_build():
    """The JavaScript side reads these same files, so drift here breaks it there."""
    expected = json.loads(FIXTURE.read_text())
    assert build_workspace(EDGES, source="from", target="to", name="Team", color="team") == expected

    graph = nx.Graph([("ana", "ben"), ("cleo", "ben"), ("ana", "cleo")])
    undirected = json.loads((FIXTURES / "undirected.json").read_text())
    assert build_workspace(graph, name="Friends") == undirected
