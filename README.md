<img src="docs/icon.svg" width="128" height="128" alt="A ten-node network cycling through the force, circle, grid, radial and grouped layouts, recolouring and resizing as it moves">

# Network Graph Viewer

> [!NOTE]
> This project is AI-generated: the code, sample data, and this README were written by [Claude Code](https://claude.com/claude-code).

Network Graph Viewer turns a table of connections, such as a spreadsheet or a CSV file, into an interactive network graph. It runs in the browser or in a Jupyter notebook.

![The sample supervision network as a force-directed graph, nodes coloured by department, with tabs for data, filters, style, layout, measures and export on the left, a statistics panel of network metrics and top nodes on the right, and the edge table below](docs/screenshot.png)

## Use it in the browser

Go to **https://adamsm.com/network-graph-viewer/** and choose a file, drop one on the page, paste cells from a spreadsheet, or press "Open this example". Each row is one connection, and the Data tab says which two columns are its ends. The other tabs are Filters, Style, Layout, Measures and Export.

Files are read in your browser and aren't uploaded. To keep your work, save it from the Export tab as a workspace, a file that you can open here again later.

## Use it in a Jupyter notebook

```sh
pip install network-graph-viewer
```

or:

```sh
uv add network-graph-viewer
```

```python
import network_graph_viewer as ngv

edges = [
    {"from": "ana", "to": "ben", "team": "design"},
    {"from": "ben", "to": "cleo", "team": "design"},
    {"from": "cleo", "to": "dev", "team": "research"},
]
w = ngv.show(edges, source="from", target="to", color="team")
w
```

The graph is drawn under the cell. What you do there can be read in later cells: `w.selected_node` is the node you clicked, and `w.edges` is the edge table with your edits. A DataFrame or a networkx graph can go in as well. The [package's own page](python/README.md) has the details, and there is an [example notebook](python/examples/demo.ipynb).

## What it can do

- Open CSV, Excel, Parquet, JSON, Cytoscape, GEXF, GraphML, DOT, GML and Pajek files, also by their link
- Load part of a CSV or Parquet file that is too large to draw whole, around the nodes you choose
- Edit the nodes and edges in a table, and bring in a newer file with "Update data", which keeps your edits, filters and styling
- Chain filters by column, degree, neighbourhood and more, or by a time window that plays along a timeline
- Work out measures such as PageRank, betweenness and Louvain or Leiden communities, as columns to colour, size, filter and sort by
- Compare clustering, modularity and other figures with those of random graphs
- Arrange the nodes with ten layouts, among them ForceAtlas2, a hierarchy, and a map from latitude and longitude
- Run measures and layouts that you write in JavaScript
- Export PNG, SVG, GEXF, GraphML, DOT and CSV files, or one HTML page with the graph and the viewer in it

The [guide](docs/guide.md) covers all of these, and the keys for using the app without a mouse. [Kiosk mode](docs/kiosk.md) shows a graph inside another web page, which can control it.

## Sharing and privacy

"Copy link" in the Export tab makes a link with the whole graph in it, in the part after `#` that browsers don't send to a server. Anyone who has the link can read the graph. "Save to a gist" does upload the graph, to GitHub.

Links, gists, workspaces and HTML pages also hold the names that nodes and columns had before you edited them, and the rows that filters hide. Don't send one of these if you have made the graph anonymous. The other files can give names away too, so read [what each of them holds](docs/guide.md#what-a-file-or-link-gives-away) first.

## Development

The app is written in TypeScript with React and Vite, and needs Node.js and [pnpm](https://pnpm.io/).

```sh
pnpm install
pnpm dev      # start the dev server
pnpm build    # check the types and build to dist/
pnpm lint
pnpm test
pnpm format   # before each commit
```

[CLAUDE.md](CLAUDE.md) has the other commands and how the code is organised, and [python/README.md](python/README.md#development) has how to build and test the notebook package.

## License

[MIT](LICENSE)
