"""Network Graph Viewer, in a notebook.

import network_graph_viewer as ngv

w = ngv.show(edges, source="from", target="to", color="dept")
w                      # the graph, interactive, in the cell output
w.selected_node        # whatever is selected on the canvas
w.edges                # the edge table, edits included
"""

from importlib.metadata import PackageNotFoundError as _PackageNotFoundError
from importlib.metadata import version as _version

from .widget import APP_URL, BUNDLE, GraphWidget, show
from .workspace import build_workspace, infer_column_role, to_cell, to_table

__all__ = [
    "APP_URL",
    "BUNDLE",
    "GraphWidget",
    "build_workspace",
    "infer_column_role",
    "show",
    "to_cell",
    "to_table",
]

try:
    __version__ = _version("network-graph-viewer")
except _PackageNotFoundError:
    # Imported from its source, with nothing installed to ask.
    __version__ = "0+unknown"
