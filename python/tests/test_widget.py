import datetime
import importlib.metadata
import json
import pathlib
import re

import pandas as pd
import pytest

import network_graph_viewer as ngv

EDGES = [
    {"from": "ana", "to": "ben", "weight": 3},
    {"from": "ben", "to": "cleo", "weight": 1},
]


def test_show_builds_a_widget_carrying_the_workspace():
    widget = ngv.show(EDGES, source="from", target="to", name="Team")

    workspace = json.loads(widget.workspace)
    assert workspace["doc"]["name"] == "Team"
    assert widget.height == "700px"
    assert widget.app_url == ngv.APP_URL


def test_the_bundle_the_widget_loads_is_actually_there():
    # The one file that makes this package work in a notebook, and the one
    # that a git install has no way to rebuild.
    assert ngv.BUNDLE.exists()
    assert ngv.BUNDLE.stat().st_size > 100_000


def test_the_version_is_the_one_the_package_is_released_as():
    # Found the way release.yml finds it, when it checks a tag against it.
    pyproject = pathlib.Path(__file__).parents[1] / "pyproject.toml"
    released = re.search(r'^version = "(.+)"$', pyproject.read_text(), re.MULTILINE)
    assert ngv.__version__ == released.group(1)


def test_the_package_can_be_imported_from_its_source_without_being_installed(monkeypatch):
    def missing(name):
        raise importlib.metadata.PackageNotFoundError(name)

    with monkeypatch.context() as patch:
        patch.setattr(importlib.metadata, "version", missing)
        assert importlib.reload(ngv).__version__ == "0+unknown"
    importlib.reload(ngv)


def test_nothing_is_selected_and_no_document_has_come_back_yet():
    widget = ngv.show(EDGES, source="from", target="to")
    assert widget.selected_node is None
    assert widget.doc is None
    assert widget.edges is None
    assert widget.nodes is None


def test_the_tables_come_back_as_frames_once_the_browser_reports_them():
    widget = ngv.show(EDGES, source="from", target="to")
    # Standing in for the browser, which writes this trait after an edit.
    widget.doc = json.loads(widget.workspace)["doc"]

    edges = widget.edges
    assert isinstance(edges, pd.DataFrame)
    assert list(edges.columns) == ["from", "to", "weight"]
    assert len(edges) == 2
    assert list(widget.nodes["Id"]) == ["ana", "ben", "cleo"]


def as_reported(widget, edit=lambda doc: None):
    """The widget once the browser has sent its document back, edits and all."""
    doc = json.loads(widget.workspace)["doc"]
    edit(doc)
    widget.doc = json.loads(json.dumps(doc))
    return widget


def test_ids_come_back_as_text_wherever_they_are():
    people = pd.DataFrame({"id": [1, 2], "dept": ["x", "y"]})
    links = pd.DataFrame({"source": [1, 2], "target": [2, 3], "w": [5, 6]})
    widget = as_reported(ngv.show(links, nodes=people))
    widget.selected_node = "2"  # As the browser reports it.

    edges, nodes = widget.edges, widget.nodes
    assert list(nodes["id"]) == ["1", "2", "3"]
    assert list(edges[edges["source"] == widget.selected_node]["w"]) == [6]
    merged = edges.merge(nodes, left_on="target", right_on="id")
    assert list(merged["dept"][:1]) == ["y"]
    assert len(merged) == 2

    # Digits and all, past what a JSON number can hold.
    long = as_reported(ngv.show([(2**53 + 1, 2**53 + 2)]))
    assert list(long.edges.iloc[0]) == ["9007199254740993", "9007199254740994"]
    assert list(long.nodes["Id"]) == ["9007199254740993", "9007199254740994"]

    # Nothing declared the nodes here, and they still agree.
    widget = as_reported(ngv.show(links))
    assert len(widget.edges.merge(widget.nodes, left_on="source", right_on="Id")) == 2


def typed_frame():
    return pd.DataFrame(
        {
            "source": ["a", "b", "c"],
            "target": ["b", "c", "a"],
            "count": [1, 2, 3],
            "score": [1.0, 2.0, 3.0],
            "maybe": pd.array([1, None, 3], dtype="Int64"),
            "seen": [pd.Timestamp("2024-03-01"), None, pd.Timestamp("2024-03-02 10:30:00.123456")],
            "local": pd.to_datetime(["2024-01-01", "2024-07-01", None]).tz_localize(
                "Australia/Sydney"
            ),
            "took": pd.to_timedelta(["1h", "2 days", None]),
            "month": pd.period_range("2024-01", periods=3, freq="M"),
            "size": pd.Categorical(["m", "s", None], categories=["s", "m", "l"], ordered=True),
            "day": pd.Categorical(pd.to_datetime(["2024-03-01", "2024-03-02", "2024-03-01"])),
            "flag": [True, False, True],
            "note": ["x", None, "z"],
            "big": [2**53 + 1, 5, -(2**60)],
        }
    )


def test_a_frame_comes_back_with_the_types_it_had():
    frame = typed_frame()
    pd.testing.assert_frame_equal(as_reported(ngv.show(frame)).edges, frame)


def test_what_pandas_cannot_read_back_stays_text():
    frame = pd.DataFrame(
        {
            "a": ["x", "y"],
            "b": ["y", "z"],
            "day": [datetime.date(2024, 3, 1), datetime.date(2024, 3, 2)],
            "band": pd.interval_range(0, 2),
        }
    )
    edges = as_reported(ngv.show(frame)).edges
    assert list(edges["day"]) == ["2024-03-01", "2024-03-02"]
    assert list(edges["band"]) == ["(0, 1]", "(1, 2]"]


def test_ids_convert_back_to_numbers_from_the_column_or_the_index():
    people = pd.DataFrame({"dept": ["x", "y"]}, index=[10, 20])
    assert list(as_reported(ngv.show([(10, 20)])).nodes["Id"].astype(int)) == [10, 20]
    assert list(as_reported(ngv.show([(10, 20)], nodes=people)).nodes.index.astype(int)) == [10, 20]


def test_a_column_that_no_longer_fits_its_type_comes_back_as_it_is():
    def edit(doc):
        row = doc["edges"]["rows"][0]
        row.update(count=1.5, size="xxl", seen="soon", flag="maybe", month=None, took="2h")

    widget = as_reported(ngv.show(typed_frame()), edit)
    edges = widget.edges
    assert list(edges["count"]) == [1.5, 2, 3]
    assert edges["size"][0] == "xxl"
    assert edges["seen"][0] == "soon"
    assert edges["flag"][0] == "maybe"
    # Still what they were: a gap is a gap, and an edit in kind is one more value.
    assert edges["month"].dtype == "period[M]"
    assert edges["took"][0] == pd.Timedelta("2h")
    assert edges["score"].dtype == "float64"


HOURS = pd.to_timedelta(["1h", "2h", "3h"])
DAYS = pd.to_datetime(["2024-01-01", "2024-07-01", "2024-07-02"])


@pytest.mark.parametrize(
    ("times", "edit", "read_as"),
    [
        (HOURS, "2 days", pd.Timedelta("2 days")),
        (HOURS, "02:30:00", pd.Timedelta("2.5h")),
        (HOURS, "5", None),
        (HOURS, "soon", None),
        (HOURS, "NaT", None),
        (HOURS.astype("timedelta64[s]"), "00:00:00.5", None),
        (DAYS, "2024-02-01", pd.Timestamp("2024-02-01")),
        (DAYS, "2024-02-01 10:30", pd.Timestamp("2024-02-01 10:30")),
        (DAYS, "1/2/2024", None),
        (DAYS, "2024", None),
        (DAYS, "2024-02-01T00:00:00+02:00", None),
        (DAYS.astype("datetime64[s]"), "2024-02-01T00:00:00.75", None),
        (
            DAYS.tz_localize("Australia/Sydney"),
            "2024-02-01T00:00:00Z",
            pd.Timestamp("2024-02-01T11:00:00", tz="Australia/Sydney"),
        ),
        (DAYS.tz_localize("Australia/Sydney"), "1/2/2024", None),
        (DAYS.tz_localize("Australia/Sydney"), "2024-02-01", None),
    ],
)
def test_a_time_edited_in_the_browser_is_read_exactly_or_left_as_text(times, edit, read_as):
    frame = pd.DataFrame({"a": ["x", "y", "z"], "b": ["y", "z", "x"], "when": times})
    widget = ngv.show(frame)
    sent = [row["when"] for row in json.loads(widget.workspace)["doc"]["edges"]["rows"]]
    when = as_reported(widget, lambda doc: doc["edges"]["rows"][0].update(when=edit)).edges["when"]

    if read_as is None:
        assert list(when) == [edit, *sent[1:]]
    else:
        assert when.dtype == times.dtype
        assert list(when) == [read_as, *times[1:]]


def test_a_column_retyped_in_the_browser_keeps_its_new_type():
    def edit(doc):
        next(c for c in doc["edges"]["columns"] if c["name"] == "count")["type"] = "text"
        for row in doc["edges"]["rows"]:
            row["count"] = str(row["count"])

    assert list(as_reported(ngv.show(typed_frame()), edit).edges["count"]) == ["1", "2", "3"]


def test_an_index_that_went_out_comes_back_as_one():
    calls = pd.DataFrame({"s": ["a", "a", "b"], "t": ["b", "b", "c"], "w": [1, 2, 3]})
    grouped = calls.groupby(["s", "t"]).agg(total=("w", "sum"), n=("w", "size"))
    people = pd.DataFrame({"dept": ["x", "y", "x"]}, index=pd.Index(["a", "b", "c"], name="who"))

    widget = as_reported(ngv.show(grouped, nodes=people))
    pd.testing.assert_frame_equal(widget.edges, grouped)
    pd.testing.assert_frame_equal(widget.nodes, people)
    widget.selected_node = "b"
    assert widget.nodes.loc[widget.selected_node, "dept"] == "y"
    assert len(widget.edges.merge(widget.nodes, left_on="s", right_on="who")) == 2

    # An index with no name takes the one its column had in the table.
    unnamed = people.rename_axis(index=None)
    widget = as_reported(ngv.show(grouped, nodes=unnamed))
    pd.testing.assert_frame_equal(widget.nodes, unnamed.rename_axis(index="Id"))

    both = people.set_index("dept", drop=False)
    links = pd.DataFrame({"u": ["a"], "v": ["b"]}, index=pd.DatetimeIndex(["2024-03-01"], name="d"))
    widget = as_reported(ngv.show(links, nodes=both.assign(who=["a", "b", "c"])))
    pd.testing.assert_frame_equal(widget.edges, links)
    assert list(widget.nodes.columns) == ["dept", "who"]
    assert list(widget.nodes.index) == ["x", "y", "x"]


def test_an_index_whose_column_was_removed_stays_away():
    def edit(doc):
        table = doc["edges"]
        table["columns"] = [c for c in table["columns"] if c["name"] != "d"]
        for row in table["rows"]:
            del row["d"]

    links = pd.DataFrame({"u": ["a"], "v": ["b"]}, index=pd.Index([7], name="d"))
    edges = as_reported(ngv.show(links), edit).edges
    assert list(edges.columns) == ["u", "v"]
    assert list(edges.index) == [0]


def test_a_workspace_built_first_still_knows_the_frame_it_came_from():
    frame = typed_frame()
    widget = as_reported(ngv.GraphWidget(ngv.build_workspace(frame)))
    pd.testing.assert_frame_equal(widget.edges, frame)


def test_saving_folds_the_edits_back_into_the_workspace(tmp_path):
    widget = ngv.show(EDGES, source="from", target="to")
    edited = json.loads(widget.workspace)["doc"]
    edited["name"] = "Edited"
    widget.doc = edited

    path = widget.save(tmp_path / "graph.ngv.json")
    written = json.loads(path.read_text())

    assert written["doc"]["name"] == "Edited"
    assert written["format"] == "network-graph-viewer"


def test_the_workspace_survives_a_json_round_trip():
    widget = ngv.show(pd.DataFrame(EDGES), source="from", target="to")
    # Nothing NumPy-shaped may be left in it, or the trait would fail to sync.
    assert json.loads(json.dumps(json.loads(widget.workspace))) == json.loads(widget.workspace)


def test_a_cell_opens_with_the_graph_and_nothing_else():
    widget = ngv.show(EDGES, source="from", target="to")
    # Not a window: the panels are behind labelled tabs on the stage's edges.
    assert widget.panels == []
    assert widget.theme == "auto"
    assert widget.renderer == "svg"


def test_panels_and_theme_can_be_asked_for():
    widget = ngv.show(EDGES, source="from", target="to", panels=["table", "stats"], theme="dark")
    assert widget.panels == ["table", "stats"]
    assert widget.theme == "dark"


def test_a_renderer_can_be_named_for_a_graph_the_notebook_knows_is_big():
    widget = ngv.show(EDGES, source="from", target="to", renderer="webgl")
    assert widget.renderer == "webgl"


def test_a_panel_or_theme_that_does_not_exist_is_refused_here_rather_than_ignored_there():
    import traitlets

    with pytest.raises(traitlets.TraitError):
        ngv.show(EDGES, source="from", target="to", panels=["nonsense"])
    with pytest.raises(traitlets.TraitError):
        ngv.show(EDGES, source="from", target="to", theme="dusk")
    with pytest.raises(traitlets.TraitError):
        ngv.show(EDGES, source="from", target="to", renderer="vulkan")


def test_a_saved_workspace_has_the_nodes_where_the_browser_left_them(tmp_path):
    widget = ngv.show(EDGES, source="from", target="to", positions={"ana": {"x": 1, "y": 2}})
    assert widget.positions is None
    assert json.loads(widget.to_json())["positions"] == {"ana": {"x": 1, "y": 2}}

    widget.positions = {"ana": {"x": 5, "y": -6}, "ben": {"x": 0.5, "y": 7}}
    saved = json.loads(widget.save(tmp_path / "graph.ngv.json").read_text())
    assert saved["positions"] == widget.positions
    # As show() takes them, so a layout can go back out as it came.
    again = ngv.show(EDGES, source="from", target="to", positions=widget.positions)
    assert json.loads(again.workspace)["positions"] == widget.positions
    # On their way to another layout they are not where they went out either.
    widget.positions = {}
    assert json.loads(widget.to_json())["positions"] == {}


def a_report(widget, **state):
    """What a view of the widget sends, for the graph that was open when it did."""
    widget.set_state({"_reported": widget._opened, **state})


def test_what_is_saved_is_the_graph_as_the_view_shows_it():
    workspace = ngv.build_workspace(EDGES, source="from", target="to", color="weight")
    workspace |= {"pinned": ["ana"], "computed": [{"metrics": ["pagerank"]}], "edits": {"old": 1}}
    workspace["positions"] = {"ana": {"x": 1, "y": 2}}
    widget = ngv.GraphWidget(workspace)
    assert json.loads(widget.to_json()) == workspace

    view = {
        "format": "network-graph-viewer",
        "version": 1,
        "style": {**workspace["style"], "nodeColor": "metric:degree"},
        "chain": [{"id": "s1", "enabled": True, "kind": "mutual"}],
        "layout": "circle",
        "layoutParams": {"gap": 2},
    }
    work = {"computed": [{"metrics": ["betweenness"]}], "edits": None}
    a_report(widget, doc=workspace["doc"], _work=work, _view=view)
    # The pin was let go, which only its absence says, and the edit undone.
    kept = {"doc": workspace["doc"], "positions": workspace["positions"]}
    assert json.loads(widget.to_json()) == {**view, **kept, **work}

    a_report(widget, _view={**view, "layout": "grid"}, positions={"ana": {"x": 5, "y": 5}})
    saved = json.loads(widget.to_json())
    assert (saved["layout"], saved["positions"]) == ("grid", {"ana": {"x": 5, "y": 5}})
    assert saved["computed"] == work["computed"]


def test_a_graph_that_nobody_edited_says_so_before_the_view_has_reported_and_after():
    widget = ngv.show(EDGES, source="from", target="to")
    assert json.loads(widget.to_json())["edits"] is None
    # What the app reports of it, which is what it writes to a file.
    work = {"edits": None}
    a_report(widget, doc=json.loads(widget.workspace)["doc"], _work=work, _view={"chain": []})
    assert json.loads(widget.to_json())["edits"] is None


def test_another_workspace_starts_without_the_edits_and_places_of_the_last():
    widget = ngv.show(EDGES, source="from", target="to", positions={"ana": {"x": 1, "y": 2}})
    a_report(
        widget,
        doc=json.loads(widget.workspace)["doc"],
        positions={"ana": {"x": 5, "y": 5}},
        selected_node="ana",
        _work={"computed": [{"metrics": ["pagerank"]}]},
        _view={"layout": "circle"},
    )
    other = ngv.show([("x", "y")], positions={"x": {"x": 3, "y": 4}}).workspace
    widget.workspace = other
    assert (widget.doc, widget.positions, widget.selected_node) == (None, None, None)
    assert json.loads(widget.to_json()) == json.loads(other)


def test_setting_the_same_workspace_again_keeps_the_work_on_it():
    widget = ngv.show(EDGES, source="from", target="to")
    a_report(widget, positions={"ana": {"x": 5, "y": 5}})
    widget.workspace = widget.workspace
    assert widget.positions == {"ana": {"x": 5, "y": 5}}
    a_report(widget, positions={"ana": {"x": 6, "y": 6}})
    assert widget.positions == {"ana": {"x": 6, "y": 6}}


def test_a_report_on_its_way_from_the_graph_before_is_not_taken_for_this_one():
    widget = ngv.show(EDGES, source="from", target="to")
    before = widget._opened
    a_report(widget, positions={"ana": {"x": 5, "y": 5}})
    widget.workspace = ngv.show([("x", "y")]).workspace

    # Only what has changed is sent, so it need not say which graph it is for.
    widget.set_state({"positions": {"ana": {"x": 7, "y": 7}}, "selected_node": "ana"})
    widget.set_state({"_reported": before, "doc": {"name": "old"}})
    widget.set_state({"_work": {"computed": []}, "_view": {"layout": "circle"}})
    assert (widget.doc, widget.positions, widget.selected_node) == (None, None, None)
    assert widget.to_json() == json.dumps(json.loads(widget.workspace), indent=2)

    a_report(widget, positions={"x": {"x": 1, "y": 1}})
    widget.set_state({"selected_node": "x", "theme": "dark"})
    assert widget.positions == {"x": {"x": 1, "y": 1}}
    assert (widget.selected_node, widget.theme) == ("x", "dark")


def test_what_the_browser_reports_is_not_sent_back_to_it():
    widget = ngv.show(EDGES, source="from", target="to")
    sent = []
    widget._send = lambda message, buffers=None: sent.append(message)
    doc = json.loads(widget.workspace)["doc"]
    a_report(widget, doc=doc, positions={"ana": {"x": 5, "y": 5}}, _work={}, _view={"style": {}})
    assert widget.doc == doc
    assert [key for message in sent for key in message["state"]] == ["_reported"]


def test_the_browser_hears_that_the_graph_is_another_before_it_hears_which():
    widget = ngv.show(EDGES, source="from", target="to")
    sent = []
    widget.send_state = lambda key=None: sent.append(key)
    widget.workspace = ngv.show([("x", "y")]).workspace
    assert sent.index("_opened") < sent.index("workspace")
