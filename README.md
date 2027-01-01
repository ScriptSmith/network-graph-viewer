<img src="docs/icon.svg" width="128" height="128" alt="A ten-node network cycling through the force, circle, grid, radial and grouped layouts, recolouring and resizing as it moves">

# Network Graph Viewer

> [!NOTE]
> This project is AI-generated: the code, sample data, and this README were written by [Claude Code](https://claude.com/claude-code).

Turn a spreadsheet edge list into an interactive network graph, in your browser or a Jupyter notebook.

**Live app:** https://adamsm.com/network-graph-viewer/

![The sample supervision network as a force-directed graph, nodes coloured by department, with tabs for data, filters, style, layout, measures and export on the left, a statistics panel of network metrics and top nodes on the right, and the edge table below](docs/screenshot.png)

## Features

### Getting data in

- Upload Excel (`.xlsx`, `.xls`, `.ods`), CSV or Parquet files; they are read in the browser and never leave it. A spreadsheet's dates arrive as the days it shows, ready for the timeline
- Parquet is read column-typed straight from its own schema, so a zero-padded id column stays text instead of being guessed into a number, and only the byte ranges the file actually needs are read
- Ids in a CSV stay exactly as they were written: zero-padded, twenty digits long or shaped like a date, two different ids are always two nodes. That holds for whichever columns you pick as the ends of the edges, then or later. Other columns are typed from every value in them, and semicolon files with decimal commas read as numbers
- A CSV or Parquet file of more than 200,000 rows is too large to draw whole. It opens on a card instead, where you pick the nodes to start from and how many hops to go, and only the rows around them load. A CSV is typed by the same rules at any size
- Paste cells straight from Excel or Google Sheets
- Import JSON and line-delimited JSON (`.json`, `.jsonl`, `.ndjson`): an array of records reads as an edge table, and node-link, the shape d3 and NetworkX write, arrives as nodes and edges at once with the attributes already on the nodes. JSON states its own types, so a zero-padded id stays text here too, and an integer too long for a number keeps all its digits
- Import Cytoscape networks (`.cyjs`, or Cytoscape.js elements as JSON) with their columns and layout
- Import GEXF and GraphML, including node and edge attributes and Gephi's saved positions. Where every node has a label of its own the nodes go by those, and the ids from the file stay as a column. A GEXF with dates keeps each start and end, and every value an attribute has had
- Import Graphviz DOT (`.dot`, `.gv`): defaults, subgraphs and edge chains are flattened onto the tables, clusters arrive as a node column, and a file Graphviz has already laid out keeps its positions
- Import GML (`.gml`) and Pajek (`.net`), the formats most published example networks come in: the names in the file become the nodes, its own numbering stays in a column, and coordinates are kept
- Open plain edge lists as SNAP and KONECT publish them, separated by tabs or spaces and with comment lines at the top
- A graph whose file says it is undirected opens as undirected, and so does a GEXF that says nothing, which is what the format takes that to mean. A file with both kinds of edge opens as directed, with a column saying which edges are which
- A node that a graph file only mentions in an edge is added to the graph. A file with several graphs opens on the first, and a notice says how many there were
- Open a `#data=…` link and the graph it carries is already there; nothing is fetched
- Any file you can upload can also be opened from a link, if its server lets other sites read it. It opens the way an uploaded one does. A CSV is downloaded whole. A Parquet file of more than 200,000 rows is read in parts as they are needed, if its server can send parts, and no part is fetched twice while the file stays open. Loading rows brings all their columns along, so that can still take most of the file
- Load from a public GitHub gist by URL or id, or share a `?gist=…` link that opens straight into the graph
- A workbook with several sheets can use one as the edges and another as node attributes
- Node attributes can also come from a file of their own, with "Add node attributes" in the Data tab. It finds the column that names the nodes, says how many of them match, and can add the rest as nodes without edges. Adding a newer version of the same file replaces the values

### Shaping the graph

- Pick which columns are the edge source and target and which show up as edge details
- Say whether the edges have a direction. Without one there are no arrowheads, `a,b` and `b,a` are the same edge, every measure takes an edge both ways, and exported files say the graph is undirected
- Nodes are first-class: they keep their own attributes and can exist without any edges
- Project a graph with two kinds of node, such as people and events, onto one of them: two people are then linked by how many events they share. Each link also gets the chance that two people who go to as many events would share so many or more by luck, by the stochastic degree sequence model, so that weak links can be filtered out. Where an undirected graph is in several parts, the panel says when it had to guess which kind a node is
- A data table over both the node and edge tables: search, sort, group with count/sum/average/min/max, hide columns, add and delete rows, and edit any cell. The graph follows each edit
- "Update data" puts a newer file under the graph you have. The filters, the styling, the layout and your edits to the tables stay, and the computed columns are worked out again on the new rows

### Styling

- Colour nodes by a column or a network metric, size them by degree or any number column, and colour and weight the edges the same way. Several rows from one node to the same other node share a line, whose width is their average unless you add them up or take the largest
- Or let the data do the styling: a column of colours (`#b7410e`, `#b41`, `rgb(183, 65, 14)` or a colour name) paints the nodes and edges exactly as written, and a column of numbers sets radii and stroke widths in pixels, no palette or scale in the way. The shipped **Metro lines** sample is the case for it, a network whose colours are its identity rather than a category to map
- Four categorical palettes, including the published colourblind-safe Okabe-Ito and Tol bright sets, and four ramps for numeric rankings
- Light and dark, switchable in the View menu, and the graph's own colours change with it rather than only the chrome around them
- Or build your own: edit any slot, add and remove colours, and the palette travels with the workspace, the export and the shared link
- Node images from a column of `https` links, data URIs, bare base64, or SVG markup: the picture fills the node and its colour becomes the ring, so an image costs nothing the colours were saying. The shipped **Web toolchain** sample is 42 projects wearing their logos, and the only sample that fetches anything. A graph that arrives from a link or a file asks first, since requesting an image tells that server you opened the graph, and which images are requested can give away what is in it. It asks again after "Update data", after loading more of a large file, after adding node attributes from a file and after a script has run. It doesn't ask again when you edit the table: once you have said yes, a value you type can choose another picture, and that one is requested as well

### Reading it without a mouse

Tab into the graph and you land on the most connected node; left and right walk
every node in turn, up and down walk the neighbours, Enter selects, and Shift and
Enter adds to the selection. Focus is announced, and anything that moves for
effect stops when your system asks for less motion.

The data table is one stop for Tab, and the arrow keys move inside it. Enter
edits a cell, or sorts from a heading, and typing replaces what is there. Delete
clears the cell, Space selects its node or edge in the graph, and Alt and Down on
a heading opens the column's menu. On the button before a row, Delete removes the
row.

### Selecting several nodes

Hold Shift and click nodes, or drag a rectangle around them, to select several.
The details panel then says how many edges are between them, and can show only
those nodes, hide them, or pin them in place. Shift-dragging a node pins it.

### Filters that chain

Filters apply in order, each one seeing the subgraph the last produced, so
`two steps out from Alex` followed by `degree ≥ 2` measures degree _inside that
neighbourhood_. Reordering the same two steps asks a different question. Undo
takes back a filter or a style as well as an edit to the tables.

- Column values on either the nodes or the edges
- Degree range, k-core, largest components, ego networks, reciprocated edges only
- A range over a column that reads as dates or years, or any whose role you set to "Dates". The timeline, which the View menu turns on, sets the same filter: drag its window, or press play to watch it move along
- Disparity backbone: keep only the edges carrying more weight than their endpoints' other edges can explain, by a number column on the edges

### Measures

Computed on demand and written back as ordinary columns, so every result can
immediately drive colour and size, be filtered on, sorted in the table, and
travel into an export.

- Degree, in-degree, out-degree, PageRank, HITS hub and authority, betweenness, closeness, harmonic closeness, eigenvector
- Louvain modularity classes and Leiden communities, with a resolution control; deterministic, so a rerun gives the same communities. A Leiden community is always connected
- k-core, triangle counts, connected components
- Structural holes: Burt's constraint and effective size
- Edge measures: shared neighbours, Simmelian strength, disparity-filter significance
- An undirected graph is not offered what only means something with a direction: in-degree, out-degree, HITS and Simmelian strength
- An edge weight from any number column, for PageRank, HITS, the communities, structural holes and disparity-filter significance. Several rows from one node to the same other node add up, or you can average them or take the largest. The communities, structural holes and disparity-filter significance ignore direction, so they then add the two directions of a pair together. An edge with a missing or negative weight is left out of those measures, and the panel says how many were
- Shortest paths that count steps, or go by the weight: a larger one can be closer (the length is 1 / weight) or further apart (the length is the weight). Betweenness, closeness and harmonic closeness then use it too
- Whole-graph metrics, each explained in a tooltip: density, diameter, average path length, clustering, reciprocity, assortativity by degree
- A comparison with chance: clustering, reciprocity, assortativity by degree, average path length and the modularity that Louvain and Leiden find, set against up to 200 random graphs in which every node keeps its number of connections (the ends of pairs of edges are swapped). If the nodes are of two kinds that only connect to each other, the random graphs keep to that, or the panel says why they can't. It shows the range that the middle 95% of them fall in and whether the real figure is above, inside or below it. Random graphs have communities to find too, so a high modularity says little on its own
- Long runs say how far they are and can be stopped, and the figures in the panels don't wait for them
- Whether like connects to like, by any column of the nodes: Newman's assortativity for groups or for numbers

A computed column keeps a record of how it was made: the measure, the weight,
the settings, the filters in force, and how many nodes and edges there were. It
is in the column's menu under "Method", and "Copy method notes" in the Export
tab copies it for every computed column, as text for a paper. "Update data"
works the columns out again on all of the new rows, whatever the filters show.

### Layouts

Ten layouts that morph into one another rather than jumping:

- **ForceAtlas2** with repulsion, gravity, LinLog and edge-weight controls, Barnes-Hut accelerated
- **Force**, **hierarchy**, **radial**, **circle**, **grid**
- **Force (GPU)**, cosmos.gl's simulation on the graphics card, for graphs the CPU layouts crawl on; it appears when the WebGL renderer is drawing
- **Geographic**, nodes at their real coordinates from two columns
- **Circle pack**, one disc per group
- **From script**, positions from your own code
- Plus an anti-overlap force, a one-shot Noverlap pass, and a Pause button whenever a simulation is running

### Renderers

Three ways to draw the same scene, switchable in the View menu, with the
layout, camera, selection and keyboard all carrying across the switch:

- **SVG**, the default: the sharpest marks, and the only renderer that can
  export the scene as SVG
- **Canvas**: one drawing surface instead of one element per mark, for graphs
  in the tens of thousands of edges
- **WebGL**: [cosmos.gl](https://github.com/cosmosgl/graph) drawing from typed
  arrays, for graphs in the hundreds of thousands, with its own GPU force
  layout to match

A graph that arrives past a size threshold is asked which renderer to use
before anything is drawn, because at that size the first paint is itself the
problem. PNG export works under every renderer by repainting the scene
offscreen; the choice is remembered on this device rather than travelling
with the graph.

### Writing your own

Metrics and layouts you write yourself, run in
[QuickJS](https://bellard.org/quickjs/) compiled to WebAssembly inside a Web
Worker. A script gets a 3 second deadline, a 64 MB ceiling, seeded randomness,
and an empty global scope with no network access. It can't run text as code
either: there is no `eval` and no `Function`, so all that runs is what the
script says. What it writes can still be a web address with data from the graph
in it, so a script from someone else could try to get your data out that way.
The app asks before it loads pictures from the web, says which columns of
addresses a script wrote, and asks again once a script has run. It opens a page
at such an address only when you press it.

The code of a script that writes a column is saved with the graph, so it is in
workspaces, links, gists and HTML pages. A GEXF or GraphML file says only that
a script worked the column out. "Update data", or loading more of a large file,
runs it again. Opening a graph that has scripts in it does not run them. One
that you haven't run in that graph yourself is shown to you before it is run on
new rows, and you can go on without it, which costs the graph the column it
writes.

### Getting data out

- SVG and PNG of the whole graph as it is drawn, whatever part of it is on screen, with the legend beside it and the background left out if you like. Node images from the web are left out of a PNG
- GEXF including positions and colours, so Gephi opens it looking like it did here, and how the computed columns were made in its description
- GraphML with typed attribute keys, each computed one described by how it was made, and a note of the column the nodes are shown by
- Graphviz DOT carrying the colours and sizes on screen, and, for a graph that has been laid out, every node pinned where it sits so `neato` draws the same picture. A column named after something Graphviz draws by, such as `label` or `width`, is written as `column_label` and gets its own name back when the file is opened here
- A `.ngv.json` workspace holding everything: both tables, the filter chain, styling, layout, node positions and the runs behind the computed columns
- CSV of the edge table. Like DOT, it has the values of the computed columns and not how they were made
- An HTML page with the graph and the whole viewer in one file, to mail to someone or put on a site of your own. It opens without this site and without a connection
- A link with the whole workspace deflated into its fragment, so sharing the graph is sharing a URL and the data still never reaches a server
- Save any of it to a GitHub gist with a personal access token, which puts the gist's id in the address bar for a link that stays short whatever the graph weighs

A workspace, a link, a gist and an HTML page also hold your edits, with the names
that nodes and columns had before them, so a graph you have made anonymous should
go to others as one of the other files.

## Kiosk mode

`?kiosk=<step>` (or `#kiosk=<step>`) turns the app into someone's display, in four steps from least to most. None of them can import data: the graph comes from the link (`#data=…`, `?gist=…`) or from the page around it, and the step is read once at load.

| Step      | What is there                                                                                                                   |
| --------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `display` | The graph alone, not touchable. The host drives it                                                                              |
| `touch`   | Plus pan, zoom, drag and tap to select, with a small card for the selected node. `1`, `true`, `on` and an empty value mean this |
| `panels`  | Plus the read-only panels: find, fit, layout and view buttons, the legend, the timeline and the details panel                   |
| `app`     | The whole app (data table, filters, style, metrics, export, keyboard shortcuts) minus every way of bringing data in             |

An unrecognised word means `display`. A double tap on a node narrows the graph to its neighbours only from `panels` up, where the details panel can undo it; `expand=1` or `expand=0` overrides that. Several nodes can be selected from `panels` up, and shown alone or hidden only at `app`, which has the undo. Other options: `theme=light|dark`, `renderer=svg|canvas|webgl` to draw every graph with that one instead of whichever suits its size, `card=0` to leave the node card to the host.

A host page drives a kiosk with `postMessage` to the window the app runs in, as objects tagged `{ ngv: 1, type, … }`. Only messages from the parent window are accepted.

| To the app                                                        | Effect                              |
| ----------------------------------------------------------------- | ----------------------------------- |
| `load` with `workspace`                                           | Open a `.ngv.json` text or object   |
| `link` with `payload`                                             | Open the payload of a `#data=` link |
| `sample` with `id`                                                | Open a shipped network              |
| `select` with `id` (or null), `center`                            | Select a node and centre it         |
| `fit`, `reheat`, `layout` with `id`, `theme` with `theme`, `ping` | View controls                       |

The app sends `ready` (with the sample ids), `loaded` (node and edge counts, for each graph that opens and whenever a filter or an edit changes them), `select` (id, label, degree and neighbours; id is null when cleared), `activity` (a pointer is down or moving, at most four a second, since the host cannot see events inside this window) and `error` (with a `message`). An `error` is sent once for each `load`, `link`, `sample`, `select`, `layout` or `theme` that cannot be carried out, and when the graph in the kiosk's own address will not open. One is also sent when drawing the graph fails, which can be after its `loaded`: nothing is on screen then, and the next `load`, `link` or `sample` opens as usual. A `link` takes a moment to unpack, and one overtaken by a graph sent after it is dropped, with no `loaded` for it. A message that is not one of the commands above is ignored. The protocol is in `src/lib/hostBridge.ts`.

## In a Jupyter notebook

The same app runs in a notebook cell, as a widget. Click a node and the kernel
sees the selection; edit the table and the edits come back as a DataFrame.

```sh
pip install network-graph-viewer
```

or:

```sh
uv add network-graph-viewer
```

```python
import network_graph_viewer as ngv

w = ngv.show(edges_df, source="from", target="to", color="team")
w                   # the graph, interactive, in the output

w.selected_node     # 'ana'
w.edges             # the edge table, edits and computed columns included
```

A DataFrame, a list of dicts, a list of `(source, target)` pairs or a networkx
graph all work. The cell shows the graph alone, with a labelled tab on each edge
for the panels, and follows the notebook's own light or dark theme. A notebook
that knows its graph is big can start the viewer on the renderer that suits it:
`ngv.show(df, source="from", target="to", renderer="webgl")`. See
[`python/`](python/) and [the example notebook](python/examples/demo.ipynb).

## Development

```sh
pnpm install
pnpm dev            # start the dev server
pnpm build          # type-check and build to dist/
pnpm build:widget   # rebuild the notebook bundle (generated, not committed)
pnpm build:kiosk    # a build for embedding as a kiosk, to dist-kiosk/
pnpm lint           # oxlint
pnpm test           # vitest
pnpm test:engine    # the DuckDB engine against the source contract
pnpm format         # oxfmt
```

The notebook package lives in `python/` and is managed with `uv`:

```sh
cd python
uv sync
uv run pytest
uv run pytest --nbmake examples/demo.ipynb
```

## Stack

- [Vite](https://vite.dev/) + [React 19](https://react.dev/) + TypeScript
- [d3-force](https://d3js.org/d3-force), d3-zoom, d3-drag and d3-quadtree for simulation and interaction
- [cosmos.gl](https://github.com/cosmosgl/graph) for the WebGL renderer and its GPU force layout
- [SheetJS](https://sheetjs.com/) for Excel and CSV parsing
- [hyparquet](https://github.com/hyparam/hyparquet) for Parquet, with [hyparquet-compressors](https://github.com/hyparam/hyparquet-compressors) for snappy, gzip, zstd and the rest
- [DuckDB-Wasm](https://duckdb.org/docs/stable/clients/wasm/overview) for files too large to open whole. Its Parquet extension ships with the site, in `src/lib/source/extension/`, and is good only for the DuckDB version it was built for
- [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) for the interface, both under the SIL Open Font License, in `src/fonts/`. Their license texts and DuckDB's are in `public/licenses/`, so they go out with the site
- [anywidget](https://anywidget.dev/) for the Jupyter widget
- [TanStack Table](https://tanstack.com/table) and [TanStack Virtual](https://tanstack.com/virtual) for the data grid
- [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) for the script sandbox
- GEXF and GraphML are read and written with the platform's own `DOMParser`; DOT, GML and Pajek have hand-written parsers, since they are neither XML nor a table
- Deployed with GitHub Pages
