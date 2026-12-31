"""The notebook widget.

anywidget carries one ES module and a handful of traitlets between the kernel
and the browser. The module is the whole app, built by ``pnpm build:widget``
into ``static/widget.js``. That file is generated and git-ignored: a released
wheel carries it, so installing from PyPI needs no JavaScript toolchain, but a
checkout does not, and installing straight from the repository means building
it first.

What crosses the wire is deliberately lopsided. The graph goes out as workspace
text, which is the app's own format. What comes back is the selection, the
edited tables, where the nodes came to rest and how the graph is shown, and
nothing that comes back is ever sent out again, or the two ends would talk past
each other forever. It comes back in parts because the tables can be megabytes,
the positions a tenth of that, and the rest, which changes most, under a
kilobyte.
"""

from __future__ import annotations

import json
import pathlib
import re
from collections.abc import Sequence
from typing import Any

import anywidget
import traitlets

from .workspace import FrameTable, _cell_to_id, build_workspace, to_cell

#: The built app: one file, generated rather than committed, and packaged into
#: the wheel by ``artifacts`` in pyproject.toml. See the module docstring.
BUNDLE = pathlib.Path(__file__).parent / "static" / "widget.js"

#: Where the app is published. Share links built inside a notebook point here,
#: since the notebook's own address would take nobody anywhere.
APP_URL = "https://adamsm.com/network-graph-viewer/"

#: The side panels, by the names the app knows them by.
PANELS = ["sidebar", "table", "stats"]

#: "auto" reads the notebook's own colour scheme, whatever frontend it is.
THEMES = ["auto", "light", "dark"]

#: The painters the app can draw the graph with. SVG is the sharpest and the
#: only one that can export itself as SVG; canvas and webgl trade that for
#: speed on larger graphs, and webgl falls back to canvas where WebGL2 is
#: missing. The View menu can change it afterwards either way.
RENDERERS = ["svg", "canvas", "webgl"]


#: What the browser sends and has no use for. ipywidgets answers every update
#: with a copy of it otherwise, for other pages open on the same notebook.
REPORT = {"sync": True, "echo_update": False}


class GraphWidget(anywidget.AnyWidget):
    """An interactive network graph, rendered in the notebook output.

    Read :attr:`selected_node` for whatever is selected on the canvas, and
    :attr:`edges` or :attr:`nodes` for the tables as they now stand, edits
    included.
    """

    _esm = BUNDLE

    workspace = traitlets.Unicode("").tag(sync=True)
    height = traitlets.Unicode("700px").tag(sync=True)
    app_url = traitlets.Unicode(APP_URL).tag(sync=True)

    #: Which side panels start open. None of them by default: a notebook cell
    #: is not a window, and the graph is what the cell is for. Every panel has
    #: a labelled tab on the stage's edge that opens it.
    panels = traitlets.List(traitlets.Enum(PANELS), default_value=[]).tag(sync=True)
    #: "auto" follows the notebook's own light or dark theme and keeps
    #: following it; "light" and "dark" pin it. The View menu sets it too.
    theme = traitlets.Enum(THEMES, default_value="auto").tag(sync=True)
    #: Which renderer draws the graph: "svg", "canvas" or "webgl". A notebook
    #: knows how big the graph it is handing over is, so it can start the
    #: viewer on the renderer that suits it.
    renderer = traitlets.Enum(RENDERERS, default_value="svg").tag(sync=True)

    #: The id of the selected node, or None when nothing is selected.
    selected_node = traitlets.Unicode(None, allow_none=True).tag(sync=True)
    #: The working document as it stands in the browser, edits included.
    #: None until the browser has reported one, which it does shortly after
    #: the widget first draws.
    doc = traitlets.Dict(default_value=None, allow_none=True).tag(**REPORT)
    #: Where each node sits in the browser, by id, as ``{"x": ..., "y": ...}``.
    #: Reported each time the layout comes to rest or the tables are edited, so
    #: it is None until then. From when another layout is chosen until the nodes
    #: have got there, it has only the pinned ones.
    positions = traitlets.Dict(default_value=None, allow_none=True).tag(**REPORT)

    #: The rest of the workspace as it stands in the browser. The tables come with
    #: how they were made: the measures run on them, the edits and the source.
    #: The view is the style, the filters, the layout with its settings and pins,
    #: and whatever else says how they are shown.
    _work = traitlets.Dict(default_value=None, allow_none=True).tag(**REPORT)
    _view = traitlets.Dict(default_value=None, allow_none=True).tag(**REPORT)

    #: Which workspace this is, counted, and which one the browser's reports are
    #: about. A report can be on its way when another workspace is set.
    _opened = traitlets.Int(0).tag(sync=True)
    _reported = traitlets.Int(0).tag(sync=True)
    #: When somebody last did something in the view that reported last, so that
    #: another view can tell whether it is the one that was changed since.
    _touched = traitlets.Float(0).tag(sync=True)

    def __init__(self, workspace: dict[str, Any] | str, **kwargs: Any) -> None:
        if not BUNDLE.exists():  # pragma: no cover - only in a half-built tree
            raise RuntimeError(
                f"The widget bundle is missing from {BUNDLE}. Build it with "
                "`pnpm build:widget` at the repository root."
            )
        #: The tables as they went out, for the dtypes and the index they had.
        self._sent: dict[str, Any] = {}
        if isinstance(workspace, dict):
            self._sent = workspace.get("doc", {})
            workspace = json.dumps(workspace)
        super().__init__(workspace=workspace, **kwargs)

    @traitlets.validate("workspace")
    def _replace(self, proposal: Any) -> str:
        """Let go of what was reported about the workspace this one replaces.

        Before it is set rather than after: the browser opens it on arrival and
        has to have been told by then that it is another one.
        """
        if proposal["value"] != self.workspace:
            self._opened += 1
            self._sent = {}
            self.doc = self.positions = self.selected_node = None
            self._work = self._view = None
        return proposal["value"]

    def set_state(self, sync_data: dict[str, Any]) -> None:
        """Take what the browser sends, but no report about an earlier workspace."""
        # Only what has changed is sent, so a report may not say which it is about.
        if sync_data.get("_reported", self._reported) != self._opened:
            reports = {"doc", "positions", "selected_node", "_work", "_view"}
            sync_data = {key: sync_data[key] for key in sync_data if key not in reports}
        super().set_state(sync_data)

    # -- Reading the graph back --------------------------------------------

    @property
    def edges(self) -> Any:
        """The edge table as it now stands, as a DataFrame if pandas is installed.

        The two ends are always text, as :attr:`selected_node` is and as the ids
        in :attr:`nodes` are, whatever they were in the data that went out. That
        is what an id is to the app, and it is what makes the three comparable.

        If a DataFrame went out, its other columns come back with the dtypes
        they had and a named index comes back as the index. A column that no
        longer fits its dtype, because of an edit in the browser, is left as it
        arrived. So are intervals and ``datetime.date`` objects, as text.
        """
        if not self.doc:
            return None
        mapping = self.doc["mapping"]
        ends = (mapping["source"], mapping["target"])
        return _as_frame(self.doc["edges"], ends, self._sent.get("edges"))

    @property
    def nodes(self) -> Any:
        """The node table as it now stands, as a DataFrame if pandas is installed.

        Ids, dtypes and the index are treated as they are in :attr:`edges`.
        """
        if not self.doc:
            return None
        return _as_frame(self.doc["nodes"], (self.doc["nodeIdColumn"],), self._sent.get("nodes"))

    def to_json(self, *, indent: int | None = 2) -> str:
        """The workspace as ``.ngv.json`` text, as it now stands in the browser.

        That is with the edits, the measures, the style, the filters and the
        layout chosen there, and the nodes where they last came to rest in that
        layout. With the graph open in several views, it is all as the view that
        was changed last shows it.
        """
        workspace = json.loads(self.workspace) if self.workspace else {}
        if self._work is not None and self._view is not None:
            # Between them they have all of it but the places, so whatever they
            # leave out is no longer so.
            places = workspace.get("positions", {})
            workspace = {**self._view, **self._work, "positions": places}
        if self.doc:
            workspace["doc"] = self.doc
        if self.positions is not None:
            workspace["positions"] = self.positions
        return json.dumps(workspace, indent=indent)

    def save(self, path: str | pathlib.Path) -> pathlib.Path:
        """Write the workspace to a file the app can open."""
        path = pathlib.Path(path)
        path.write_text(self.to_json(), encoding="utf-8")
        return path


def _as_frame(table: dict[str, Any], ids: Sequence[str], sent: Any) -> Any:
    """A table as a DataFrame, or as its plain rows where pandas is absent."""
    rows = [
        {**row, **{name: _cell_to_id(row.get(name)) for name in ids}}
        for row in table.get("rows", [])
    ]
    try:
        import pandas
    except ImportError:
        return rows
    types = {column["name"]: column.get("type") for column in table.get("columns", [])}
    frame = pandas.DataFrame(rows, columns=list(types))
    if not isinstance(sent, FrameTable):
        return frame

    for column in sent["columns"]:
        name = column["name"]
        # A column given another type in the browser is meant to be different.
        if name not in ids and types.get(name) == column["type"]:
            cells = [row.get(name) for row in rows]
            frame[name] = _with_dtype(frame[name], cells, sent.dtypes[name])
    if sent.index and all(name in types for name in sent.index):
        frame = frame.set_index(sent.index, drop=False)
        frame = frame.drop(columns=[name for name in sent.index if name not in sent.own])
    return frame


def _with_dtype(column: Any, cells: Sequence[Any], dtype: Any) -> Any:
    """A column with the dtype it went out with, if that still says the same thing."""
    import pandas

    if pandas.api.types.is_object_dtype(dtype) or column.dtype == dtype:
        return column
    if isinstance(dtype, pandas.CategoricalDtype):
        categories = {to_cell(category): category for category in dtype.categories}
        if not all(cell is None or cell in categories for cell in cells):
            return column
        values = [None if cell is None else categories[cell] for cell in cells]
        return pandas.Series(pandas.Categorical(values, dtype=dtype), index=column.index)
    try:
        if dtype.kind in "mM":
            stated = _as_times(cells, dtype)
            restored = stated.astype(dtype)
            same = bool(((restored == stated) | stated.isna()).all())
        else:
            restored = column.astype(dtype)
            same = [to_cell(value) for value in restored] == list(cells)
    except Exception:  # Whatever a dtype raises when handed something it cannot hold.
        return column
    return restored if same else column


#: A date in full, as it goes out, with or without its offset from UTC.
_MOMENT = re.compile(r"\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d.*?)?(?P<offset>Z|[+-]\d\d[\d:]*)?", re.ASCII)
#: A length of time that says what it is counted in, by a unit or by its colons.
_LENGTH = re.compile(r".*[A-Za-z:].*")


def _as_times(cells: Sequence[Any], dtype: Any) -> Any:
    """Cells as the moments, or the lengths of time, that they state.

    pandas reads much more than this and has to guess at some of it: which of
    1/2/2024 is the month, whether a bare 5 is seconds, where a date with no
    offset is. It can also apply the guess to the whole column, so a cell that
    leaves anything open is refused here instead.
    """
    import pandas

    lengths = dtype.kind == "m"
    zoned = getattr(getattr(dtype, "pyarrow_dtype", dtype), "tz", None) is not None
    for cell in cells:
        if cell is None:
            continue
        stated = (_LENGTH if lengths else _MOMENT).fullmatch(cell)
        if stated is None or not (lengths or bool(stated["offset"]) == zoned):
            raise ValueError(f"{cell!r} does not say exactly what it is.")
    if lengths:
        values = [pandas.NaT if cell is None else pandas.Timedelta(cell) for cell in cells]
        times = pandas.Series(values, dtype="timedelta64[ns]")
    else:
        times = pandas.to_datetime(pandas.Series(cells, dtype=object), format="ISO8601", utc=zoned)
    if times.isna().sum() != sum(cell is None for cell in cells):
        raise ValueError("A cell was read as nothing.")
    return times


def show(
    edges: Any,
    *,
    height: str = "700px",
    panels: Sequence[str] = (),
    theme: str = "auto",
    renderer: str = "svg",
    app_url: str = APP_URL,
    **kwargs: Any,
) -> GraphWidget:
    """Draw a graph in the notebook.

    ``edges`` may be a DataFrame, a sequence of mappings, a sequence of
    ``(source, target)`` pairs, or a networkx graph. Everything else is passed
    to :func:`~network_graph_viewer.workspace.build_workspace`::

        ngv.show(df, source="from", target="to", color="dept")

    The cell shows the graph and nothing else. ``panels`` opens any of
    ``"sidebar"``, ``"table"`` and ``"stats"`` to start with, and each has a
    labelled tab on the edge of the stage whether it is open or not.
    ``theme`` is ``"auto"``, ``"light"`` or ``"dark"``. ``renderer`` picks the
    painter: ``"svg"`` (sharpest, exports SVG), ``"canvas"`` (faster on
    thousands of rows) or ``"webgl"`` (fastest on very large graphs). With the
    last of these ``layout="gpu"`` runs on the graphics card, and comes to rest
    after 1,200 frames, which is 20 seconds at 60 a second. The other two draw it
    as ``"force"``.
    """
    return GraphWidget(
        build_workspace(edges, **kwargs),
        height=height,
        panels=list(panels),
        theme=theme,
        renderer=renderer,
        app_url=app_url,
    )
