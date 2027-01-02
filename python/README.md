# network-graph-viewer

Interactive network graphs in a Jupyter notebook, from the
[Network Graph Viewer](https://adamsm.com/network-graph-viewer/).

The whole app runs in the cell output: the sidebar, the filters, the measures,
the data table. Nothing is sent anywhere. The graph goes out to the browser as
the app's own workspace format, and the selection, the positions, any edits and
the way the graph is shown come back.

## Install

```sh
pip install network-graph-viewer
```

or:

```sh
uv add network-graph-viewer
```

Nothing else is needed: the widget ships its own JavaScript, and pandas and
networkx are only used if you hand it one of theirs.

## Use

```python
import network_graph_viewer as ngv
import pandas as pd

edges = pd.DataFrame(
    [
        {"from": "ana", "to": "ben", "weight": 3, "team": "design"},
        {"from": "ben", "to": "cleo", "weight": 1, "team": "design"},
    ]
)

w = ngv.show(edges, source="from", target="to", color="team")
w
```

`source` and `target` can be left out where the columns say it themselves. The
widget looks for the names the app looks for, such as `source` and `target`,
`from` and `to`, or `parent` and `child`, and takes the first two columns where
it finds no such pair. Row numbers that `read_csv` called `Unnamed: 0` are passed
over.

A named index is a column too, and so is each level of a `MultiIndex`, so a
grouped frame can go straight in:

```python
ngv.show(calls.groupby(["caller", "callee"]).agg(total=("minutes", "sum")))
```

The levels are taken as the ends there because the rest of the frame is numbers.
Where two of its other columns hold text, those are taken instead, as in a frame
stacked with `pd.concat`. Name `source` and `target` if that is not what you
meant.

`edges` can also be a list of dicts, a list of `(source, target)` pairs, or a
networkx graph, in which case the node attributes come with it:

```python
import networkx as nx

ngv.show(nx.karate_club_graph(), color="club")
```

The edges of one can go in by themselves as well: `G.edges(data=True)` is a list
of `(source, target, attributes)` tuples, and those are read as they stand.

An attribute with the same name as a column the graph needs (`source`, `target`,
`key` or `Id`) becomes `source 2` and so on, since the ends of an edge have to
stay its ends. The keys of a multigraph are the `key` column if you chose them.

An undirected graph arrives as one: no arrowheads, and measures that take each
edge both ways. Anything else is directed, since a table has no way to say, and
`directed=False` or `directed=True` settles it for any kind of data. The sidebar
has the same switch. To keep the direction and only leave off the arrowheads,
pass `arrows=False`.

Node attributes that live in their own table go in as `nodes`, and any node an
edge names but the table does not gets a row anyway:

```python
ngv.show(edges, source="from", target="to", nodes=people, node_id="Id")
```

Without `node_id`, a `nodes` frame indexed by its ids is read that way, whether
or not the index has a name. If one of its columns matches more of the edges
than the index does, or as many under a name like `id`, the id is a column: the
first one with a name like `id` or `name`, or else the first one holding text.
Row numbers are the ids only if the edges use them and match no column whose
values are all different.

### Placing the nodes

`positions` takes a layout you already have, by node, as networkx returns one:

```python
G = nx.karate_club_graph()
ngv.show(G, positions=nx.spring_layout(G))
```

A pair is read with y upwards, so the graph is the same way up as in a networkx
or matplotlib plot. A layout too small for its nodes is enlarged as a whole,
which leaves its shape alone. To place nodes in the app's own coordinates, where
y counts downwards, give each one as `{"x": 120, "y": -40}`. That is also how a
saved workspace holds them.

### What the cell shows

The cell shows the graph and nothing else. Every panel has a labelled tab on the
edge of the stage that opens it, and `panels=` opens any of them to start with:

```python
ngv.show(edges, source="from", target="to", panels=["sidebar", "table"])
```

The tabs say Settings, Table and Details, which `panels=` calls `"sidebar"`,
`"table"` and `"stats"`. In a cell up to 900 pixels wide, opening Settings closes
Details, and the other way round. Up to 640 pixels, an open panel covers the graph
until you close it with the × in its corner.

Jupyter's keyboard shortcuts are off while you work in the widget, except Ctrl+S,
which saves the notebook. Ctrl+Z takes back the last thing you did in the widget
and leaves the cells alone.

Data that you paste into the widget, or a file that you drop on it, opens in place
of the graph, so you are asked first. If you say yes, `w` is the new graph from
then on, and what you changed in the old one is lost.

The widget follows the notebook's own light or dark theme and keeps following
it, so switching the JupyterLab theme switches the graph too. Pin it with
`theme="light"` or `theme="dark"`, or change it live in the View menu on the
graph.

### Reading the graph back

The widget is live. Click a node, edit a cell, run a measure, and the kernel
sees it:

```python
w.selected_node  # 'ana', or None, also while several are selected
w.edges  # the edge table as a DataFrame, edits included
w.nodes  # likewise, with any computed columns
w.positions  # where each node sits, as positions= takes them
w.save("graph.ngv.json")  # the graph as it now stands, for the app to open
```

`w.save()` writes what the cell shows, with the style, the filters, the layout
and its pins, the measures and the edits. `w.to_json()` is the same as text. The
browser reports a change once you have stopped for a quarter of a second.

`w.edges` and `w.nodes` are `None` until the browser has reported something,
which it does shortly after the widget first draws. `w.positions` is reported
each time the layout comes to rest or the tables are edited, so a graph saved
while it is still moving has the last places the nodes settled in. If they never
have, or you have just picked another layout, it has the places of the pinned
nodes alone, and the others are laid out when it is opened. Setting `w.workspace`
to another graph makes all of them `None` again, and what was changed in the view
goes with them.

Showing `w` in a second cell, reloading the page, or setting `w.height`,
`w.panels`, `w.theme` or `w.renderer` opens the graph as you left it, with the
same node selected. The steps to undo, the zoom, which labels show and what you
set in the View menu start over, and a measure that is still running is lost. To
go on from a saved graph, open it with
`ngv.GraphWidget(open("graph.ngv.json").read())`.

Two views of one `w` don't follow each other. `w` is the graph as the view that
you changed last shows it, all of it, and that is also what a view opens. That
doesn't hold for a notebook open in two browser tabs. Neither tab gets what was
done in the other, and `w` can have parts of both, so reload the page before you
go on in the other tab.

Ids are always text, in `w.edges`, `w.nodes` and `w.selected_node` alike, even
where the data that went in had numbers. That way they can be compared and
merged:

```python
w.edges[w.edges["from"] == w.selected_node]
w.edges.merge(w.nodes, left_on="to", right_on="Id")
```

To join them to a frame of your own that has numeric ids, convert one side
first: `w.nodes["Id"].astype(int)`, or `w.nodes.index.astype(int)` if the nodes
went in indexed by their ids.

If a DataFrame went in, its other columns come back with the dtypes they had,
such as `int64`, `datetime64` or `category`, and a named index comes back as the
index. Intervals come back as text, and so do `datetime.date` objects, which
pandas has no dtype for. The index of a `nodes` frame that had no name comes back
called `Id` if it held the ids. Other row numbers do not come back, since rows can
be added and removed in the browser.

A column that no longer fits its dtype after an edit is left as it is. That
includes a date or a length of time that could be read two ways, so write dates
as `2024-03-01`, with the time and the offset where the column has a time zone,
and lengths with their unit, as in `5h`.

## How it works

The graph is handed to the browser as the app's own `.ngv.json` workspace, so a
notebook goes in through the same door as a dropped file or a shared link, and
meets the same reader on the other side. The kernel and the browser talk over
the notebook's own connection.

Exporting an HTML page needs the internet. The page has the viewer in it, which
the widget fetches from `app_url`, the address of the published app.

`build_workspace` is that translation on its own, if you want the dictionary
without a widget:

```python
workspace = ngv.build_workspace(edges, source="from", target="to")
```

Every cell has to survive the trip as JSON, so NumPy scalars, timestamps and
decimals are each converted to the nearest thing a cell can hold, and an
integer too large for a JSON number keeps its digits as text rather than
rounding into a collision.

## Development

The widget loads one JavaScript file,
`src/network_graph_viewer/static/widget.js`. It is built from the TypeScript
app at the repository root and is **not** in the repository: a fresh clone has
to build it before the package will run, and so does anything that rebuilds
the app.

```sh
pnpm install            # once, at the repository root
pnpm build:widget       # writes static/widget.js
```

Then, in this directory:

```sh
uv sync
uv run pytest
uv run pytest --nbmake examples/demo.ipynb
uv run ruff check && uv run ruff format
```

The release workflow runs every check on the tag first, then builds the bundle
from the source at the tag, so what gets published is never taken on trust from
anybody's working tree.
