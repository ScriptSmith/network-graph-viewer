# Guide

This is a reference for the app at https://adamsm.com/network-graph-viewer/. The notebook package has the same app in it, but is released separately and can be a version behind.

- [The window](#the-window)
- [Opening a graph](#opening-a-graph): [file formats](#file-formats), [ids and numbers in text files](#ids-and-numbers-in-text-files), [large files](#large-files), [node attributes](#node-attributes), [updating the data](#updating-the-data)
- [Setting up the graph](#setting-up-the-graph): [direction](#direction), [projection](#projecting-a-graph-with-two-kinds-of-node)
- [Selecting and exploring](#selecting-and-exploring)
- [Editing in the table](#editing-in-the-table)
- [Filters](#filters) and the [timeline](#timeline)
- [Style](#style)
- [Measures](#measures): [weights](#weights), [comparing with random graphs](#comparing-with-random-graphs), [how a column was made](#how-a-column-was-made)
- [Layouts](#layouts)
- [Renderers](#renderers)
- [Scripts](#scripts)
- [Exporting and sharing](#exporting-and-sharing): [what a file or link gives away](#what-a-file-or-link-gives-away), [sending an anonymous graph](#sending-an-anonymous-graph)
- [Keyboard and mouse](#keyboard-and-mouse)

## The window

The settings on the left have six tabs: Data, Filters, Style, Layout, Measures and Export. The table of edges and nodes is below the graph. The details panel on the right describes what is selected, and the network as a whole.

The toolbar on the graph has a box to find a node, "Fit", "Re-run layout", undo and redo, and the View menu. That menu shows and hides the panels, the legend and the timeline, and sets the theme, the amount of motion and the [renderer](#renderers).

Point at a control to read more about it, or hold a finger on it if you have a touch screen.

Undo takes back edits to the table, filters and style changes. If you open another graph while this one has unsaved work, "Reopen" brings it back. The browser asks before you close or reload a page that has unsaved work in it, and does the same for an exported HTML page.

## Opening a graph

Choose a file, drop one on the page, or paste cells copied from a spreadsheet. Dropping or pasting replaces the graph that is open. In a notebook and in an exported HTML page, which have no "Reopen", you are asked first.

"File URL" opens a file by its link, if the server lets other sites read it. "GitHub gist" opens a gist by its address or id: the file that the address names, or else the first one with a graph in it. Once a graph is open, both are under "Open another" in the Data tab.

### File formats

| Format              | Files                               | What is read                                                                                                                                           |
| ------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Excel, OpenDocument | `.xlsx`, `.xlsm`, `.xls`, `.ods`    | One sheet as the edges and, if you choose one, another as the nodes. Dates are the days that the spreadsheet shows                                     |
| Text                | `.csv`, `.tsv`, `.txt`              | Cells separated by commas, semicolons, tabs, `\|` or spaces. Comment lines at the top are skipped, so edge lists from SNAP and KONECT open as they are |
| Parquet             | `.parquet`, `.pq`                   | Columns with the types that the file gives them                                                                                                        |
| JSON                | `.json`, `.jsonl`, `.ndjson`        | A list of records, or one record on each line, as the edges. A file with nodes and links, as d3 and NetworkX write it, with the attributes of both     |
| Cytoscape           | `.cyjs`, or Cytoscape.js as `.json` | Nodes, edges, their columns and the layout                                                                                                             |
| GEXF                | `.gexf`                             | Attributes and positions. In a file with dates, the start and end of each node and edge, and every value that an attribute has had                     |
| GraphML             | `.graphml`                          | Attributes                                                                                                                                             |
| Graphviz DOT        | `.dot`, `.gv`                       | Attributes, including those set by defaults and subgraphs, and the clusters as a "Cluster" column. Positions, if Graphviz has laid the file out        |
| GML                 | `.gml`                              | Attributes and positions                                                                                                                               |
| Pajek               | `.net`                              | Attributes and positions                                                                                                                               |
| Workspace           | `.ngv.json`                         | Everything that was [saved from this app](#exporting-and-sharing)                                                                                      |

In GEXF, GraphML, GML and Pajek files, the nodes go by their labels if each has a label of its own. The ids from the file are then in an "Original id" column. The nodes keep their ids if a label is missing, if two nodes share one, or if an edge names a node that the file doesn't describe.

If a file has several graphs in it, the first is opened and a notice says how many there were. A node that the file only mentions in an edge is added to the graph.

### Ids and numbers in text files

The two columns that are the ends of the edges hold ids. Ids are kept as they are written, so `007` and `7` are two nodes, and an id of twenty digits keeps all of them.

Other columns are read as numbers when at least four in five of their values are numbers, which may have a currency or percent sign. Decimal commas are understood in files that don't separate their cells with commas. A column stays text if:

- any value in it is a code, such as `0800`, `+61400111222`, `1e5`, or a whole number too long to be kept exactly
- it has amounts in two currencies
- nothing in it shows whether the comma in `1,234` is a decimal mark

JSON and Parquet files say what type a value has, and that is kept. If a column is read wrongly, use "Change type…" in its [menu](#editing-in-the-table).

### Large files

A text or Parquet file with more than 200,000 rows opens on a card, where you choose which of them to load, up to 200,000 at once:

- the nodes to start from, by searching or by pasting a list
- how many hops to go from them, up to 6, and in which direction
- which edges to follow, by the values of a column

Without a start node, the first 200,000 rows are loaded. "Count rows" says how much a choice comes to before you load it. Afterwards the card is in the Data tab, and double-clicking a node loads what is around it.

A large Parquet file that is opened by a link is read in parts, if its server allows that. Loading rows brings all their columns, so it can still take most of the file. Other linked files are downloaded whole.

"Update data" and "Add node attributes…" don't take a text or Parquet file with more than 200,000 rows. Files of other kinds, such as Excel and JSON, open whole whatever their size.

A workspace saved from part of a large file holds only the rows that were loaded. To load more after opening it, choose the same file again when the Data tab asks for it.

### Node attributes

Attributes of the nodes can come from a sheet of the same workbook ("Nodes sheet" in the Data tab) or from a file of their own ("Add node attributes…"). For a file, the app finds the column that names the nodes, says how many of them match, and lets you leave columns out. It can also add the rows that match nothing as new nodes. If you add a newer version of the file later, its values replace the old ones.

### Updating the data

"Update data" in the Data tab puts a newer file under the graph. Your filters, style, layout and edits to the tables stay, and computed columns are worked out again. It is one step to undo. "Replace file" starts afresh.

A projected graph can't be updated until the projection is undone.

## Setting up the graph

"Source" and "Target" in the Data tab say which columns are the ends of each edge. The app goes by names such as `source` and `target`, `from` and `to`, or `payer` and `payee`, and otherwise takes the first two columns. Rows with an empty end, and edges from a node to itself, are left out of the graph and counted.

"Show isolated nodes" shows the nodes that have no edges.

### Direction

Untick "Directed" if the two ends of an edge mean the same. Then there are no arrowheads, `a,b` and `b,a` are one edge, and exported files say that the graph is undirected.

Tables open as directed. Graph files open as what they say they are, and a GEXF file that says nothing is undirected. A file with both kinds of edge opens as directed, with a "Direction" column that tells them apart.

### Projecting a graph with two kinds of node

If the edges connect two kinds of node, such as people and events, "Bipartite projection" in the Data tab keeps one kind. Two people are then connected if they went to the same event. Each new edge has two columns:

- "Shared count" is how many events they share.
- "Chance of as many" is the probability that two people who go to as many events as these would share at least that many by chance, by the stochastic degree sequence model. Filter by it to remove weak connections.

In an undirected graph that is in several parts, the app may have to guess which nodes are of which kind, and says so. A node column with one value for each kind settles it.

## Selecting and exploring

Click a node or an edge to see its details. For a node, the details panel also has these buttons:

- "Show neighbours only" filters the graph to the node and its neighbours. Double-clicking the node does the same. Then you can change the number of hops, or add the neighbours of other nodes.
- "Find path…" shows the shortest path to the next node you select, in steps. It may go against the direction of the edges unless you tick "Follow edge direction". If there are several, you can go through them, up to 12.
- "Add distances" adds a column with the number of steps from this node to every other, whatever the direction of the edges.
- "Pin" keeps the node in place when the layout moves the others.

To select several nodes, hold Shift and click them, or hold Shift and drag a rectangle around them. The details panel says how many edges are between them, and can show only those nodes, hide them, or pin them.

On a touch screen, turn on "Select several" in the toolbar and tap nodes to add them or take them out. Then open Details to show only those, hide them or pin them.

With nothing selected, the panel describes the nodes and edges in view: density, diameter, mean path length, clustering, reciprocity and others, each explained in a tooltip. "Assortativity" says whether nodes connect to others like themselves, by any column. "Top nodes" ranks them.

## Editing in the table

The Edges and Nodes tables can be searched, sorted and grouped, with a count, sum, mean, minimum or maximum for each group. "Columns" hides and reorders the columns. "Add" adds a row or a column.

Double-click a cell to edit it. The graph follows each edit. If you give a node the id of another one, the two are merged, and the merged node has the edges of both.

Each heading has a filter button and a menu. The menu can:

- rename, duplicate or delete the column
- change its type, between text, number and true/false
- give it a role, which says what its values are for: colours, sizes, images, links or dates
- find and replace, or fill its cells
- rename several values at once, or merge them into one
- show how a computed column was made ("Method…")

## Filters

Filters apply from top to bottom, and each sees only what the last one left. "Neighbourhood of a node" followed by "Degree" therefore counts connections inside that neighbourhood, and the other way round gives another graph. The arrows on a filter move it.

| Filter                  | What it keeps                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Column value            | Edges or nodes by the values of a column, or by a range of numbers                                                                           |
| Degree                  | Nodes by how many edges they have, or how many in or out                                                                                     |
| k-core                  | Nodes with at least k edges to others that are kept                                                                                          |
| Largest components      | The largest groups of connected nodes                                                                                                        |
| Neighbourhood of a node | Everything within some hops of one or more nodes. It can follow only some edges, by their direction or a column                              |
| Reciprocated edges      | Edges that also run the other way. Not offered for an undirected graph                                                                       |
| Disparity backbone      | Edges that carry more weight than the other edges of the nodes they join would lead you to expect, by a number column. A lower α keeps fewer |
| Date or number range    | Rows between two dates or numbers, as on the [timeline](#timeline)                                                                           |

"Invert" keeps what a filter would remove. "Save" keeps the filter in this browser for use with other graphs. Headings in the table and entries in the legend add filters too.

Filters only change what is shown and measured. The rows they remove are still in the table, and in [most exported files](#what-a-file-or-link-gives-away).

### Timeline

The View menu turns on the timeline, which sets a date or number range by dragging a window over a histogram. Press play to move the window along.

It offers the columns whose values are dates or years. For another column, set its role to "Dates" in the column's menu.

## Style

Nodes can be coloured by a column or a measure, and sized by degree, a measure or a number column. Edges are coloured and given a width in the same way, by column. If several rows connect the same two nodes, they are drawn as one edge, and its width is their average unless you choose to add them up or take the largest.

If the data already has the colours or sizes, choose its column under "Exact colours" or "Exact radius (px)". Colours can be written as `#b7410e`, `#b41`, `rgb(183, 65, 14)` or a name. The "Metro lines" sample is made this way.

"Label" takes the column whose values are written at the nodes, and "Tooltip" the columns that are shown when you point at a node or an edge.

"Type" takes a column that says what kind of thing a node or an edge is, so that you can give each kind its own look.

"Palettes" has sets of colours for categories and for numbers. Colourblind readers can tell apart the colours of Okabe-Ito and Tol bright. "Custom" lets you change each colour, and your palette is saved with the graph.

"Image" draws pictures in the nodes, from a column of links, data URIs, base64 or SVG. The colour of a node is then the ring around its picture. The app [asks before it loads images from the web](#images-from-the-web).

## Measures

Tick the measures you want in the Measures tab and press "Run". They are worked out for the nodes and edges in view, and added to the tables as columns that you can colour, size, filter and sort by. A long run shows how far it is, and can be stopped.

| Measure                | Columns                                           | Uses weight     | Uses direction        |
| ---------------------- | ------------------------------------------------- | --------------- | --------------------- |
| Degree                 | Degree, In-degree, Out-degree                     | No              | In-degree, Out-degree |
| PageRank               | PageRank                                          | Yes             | Yes                   |
| HITS hub and authority | Hub, Authority                                    | Yes             | Yes                   |
| Betweenness            | Betweenness                                       | For paths       | No                    |
| Closeness              | Closeness, Harmonic closeness                     | For paths       | No                    |
| Eigenvector            | Eigenvector                                       | No              | No                    |
| Modularity class       | Modularity class, by the Louvain method           | Yes             | No                    |
| Leiden community       | Leiden community                                  | Yes             | No                    |
| k-core                 | Coreness                                          | No              | No                    |
| Triangles              | Triangles                                         | No              | No                    |
| Structural holes       | Constraint, Effective size                        | Yes             | No                    |
| Components             | Component, Component size                         | No              | No                    |
| Edge structure         | Embeddedness, Simmelian strength, Disparity alpha | Disparity alpha | Simmelian strength    |

In-degree, out-degree, HITS and Simmelian strength aren't offered for an undirected graph, where they would say nothing.

"Resolution" sets how many communities the Louvain and Leiden methods find: more, and smaller, as it goes up. The same graph always gets the same communities. Each Leiden community is connected, which isn't certain with Louvain.

In a graph of more than 600 nodes, betweenness and closeness are estimated from 600 of them, and so are the diameter and the mean path length in the details panel. Harmonic closeness is always exact.

### Weights

"Edge weight" takes a number column. If several rows connect the same two nodes, they are added up unless you choose the average or the largest. Measures that don't use direction then add the two directions of a pair together. Edges with a missing or negative weight are left out of the weighted measures, and the panel says how many there were.

"Shortest paths" says what the weight means for betweenness and closeness. They count steps unless you choose one of these:

- "A larger weight is closer", for a strength such as a number of meetings. The length of an edge is 1 divided by its weight.
- "A larger weight is further apart", for a distance or a cost. The length of an edge is its weight, and the shorter of the two directions counts. Rows that would be added up count as the shortest of them instead.

### Comparing with random graphs

"Random graph comparison" in the details panel shows whether the clustering, reciprocity, degree assortativity, mean path length and modularity of the graph are more than chance. It makes up to 200 random graphs in which every node keeps its number of connections, in at most 60 seconds. For each figure you see the range that the middle 95% of them fall in, and whether yours is above, inside or below it.

Random graphs have communities to find too, so a high modularity says little until it is compared. Weights aren't used. If the nodes are of two kinds that only connect to each other, the random graphs keep to that where they can, and the panel says when they don't.

### How a column was made

A computed column keeps a record of the measure, the weight, the settings, the filters in force, and the number of nodes and edges. It is under "Method…" in the column's menu. "Copy method notes" in the Export tab copies the record of every computed column as text, for a paper. That text has the name of the file you opened, the names that nodes and columns had when each column was made, and the whole code of your scripts, so read it through before you publish it if you have renamed anything. GEXF and GraphML files have the record too, but say only how many filters there were, since a filter can name a node that you have renamed or removed. CSV and DOT files don't have it.

"Update data" works the columns out again on all of the new rows, whatever the filters show.

## Layouts

| Layout      | Arrangement                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Force       | Connected nodes attract, all others repel                                                                                            |
| ForceAtlas2 | The layout Gephi uses, with settings for repulsion, gravity, LinLog mode and edge weight                                             |
| Force (GPU) | A simulation on the graphics card for very large graphs. Only with the WebGL [renderer](#renderers), and different each time it runs |
| Hierarchy   | Layers from the top down                                                                                                             |
| Radial      | Rings by distance from the centre                                                                                                    |
| Circle      | One ring, ordered by group                                                                                                           |
| Grid        | Rows, ordered by degree                                                                                                              |
| Geographic  | A map, from a latitude and a longitude column of the nodes. There is no basemap, and nodes without coordinates are placed below      |
| Circle pack | One disc for each group, by the colour or a column                                                                                   |
| From script | The positions that your last [layout script](#scripts) returned                                                                      |

"Prevent overlap" keeps nodes apart while the layout runs. "Remove overlaps" and "Separate labels" do it once, for the nodes or for their labels. "Pause" is there while a layout is moving.

## Renderers

The View menu has three ways to draw the graph. You can change between them at any time, and the app suggests a faster one when a graph needs it. Your choice is remembered on this device and isn't saved with the graph. In a notebook you can start with one: `ngv.show(df, renderer="webgl")`.

- SVG is the one it starts with. It is the sharpest, and the only one that can export an SVG file. It suits graphs of up to a few thousand nodes and edges.
- Canvas is faster, for tens of thousands.
- WebGL is the fastest, for hundreds of thousands, and has a layout of its own, Force (GPU).

## Scripts

"Script" in the Measures tab runs JavaScript that you write. There is an example to start from for each of the three kinds:

| Kind        | What it returns                                      |
| ----------- | ---------------------------------------------------- |
| Node metric | `{ nodeId: value }`, which becomes a column of nodes |
| Edge metric | `{ "source->target": value }`, a column of edges     |
| Layout      | `{ nodeId: { x, y } }`                               |

The script is the body of a function that gets a `graph`:

- `graph.nodes` is a list of objects with `id`, `degree` and the node's columns.
- `graph.edges` is a list of objects with `source`, `target` and the edge's columns.
- `graph.neighbors` has a list of ids for each node id.
- `graph.directed` is true or false.

A script can run for 3 seconds and use 64 MB of memory. It has no access to the network or the page, and can't run text as code. Random numbers are the same each time it runs.

A script that writes a column is saved with the graph for as long as the column is there, and runs again when you update the data or load more of a large file. A layout script isn't saved, only the positions. Opening a graph never runs the scripts in it. If one came with a graph from someone else, the app shows you its code before it runs on new rows. You can go on without it, and then the graph loses the column it writes.

A script can't send your data anywhere, but it can write web addresses that have your data in them. So once a script has run, the app asks again before it loads images, and it opens an address that a script wrote only when you press it.

## Exporting and sharing

| In the Export tab | What you get                                                                                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PNG, SVG…         | A picture of the whole graph as it is drawn, including what is outside the window. You can leave out the legend and the background. Images from the web are left out of a PNG                                                             |
| GEXF              | For Gephi, with positions, colours and sizes                                                                                                                                                                                              |
| GraphML           | For NetworkX, igraph and others, with the attributes but no positions or colours                                                                                                                                                          |
| DOT               | For Graphviz, with colours, sizes and positions, so that `neato` draws the same picture. A column named after something Graphviz uses, such as `label`, is written as `column_label`, and gets its name back when the file is opened here |
| CSV               | The table of edges. "Export CSV" above the table saves the rows and columns that it shows, of either table                                                                                                                                |
| Workspace         | A `.ngv.json` file to open here again, with the tables, filters, style, layout, positions and computed columns                                                                                                                            |
| HTML page         | One file with the graph and the whole viewer, which opens in any browser without a connection. You can mail it or put it on a site of your own                                                                                            |
| Copy link         | A link with the whole workspace in it. Some mail and chat programs cut long links, and the app warns you when one is over 8,000 characters                                                                                                |
| Save to a gist    | The workspace and a GEXF file in a GitHub gist, which has a short link. It needs a GitHub token with the `gist` scope                                                                                                                     |

In a CSV, a cell that a spreadsheet would run as a formula has an apostrophe put before it.

### What a file or link gives away

Opening a file, and everything you do with it, stays in your browser. These are the ways in which data can leave it:

- A link holds the whole graph in the part after `#`, which browsers don't send to the server. Anyone who has the link can read the graph.
- A gist is uploaded to GitHub. If you don't tick "Public" it isn't listed, but anyone who has its address can still open it. The token is sent only to GitHub, and is forgotten when you close the tab unless you choose to have it remembered.
- A file that you export goes where you send it. It is named after the file you opened.

Workspaces, links, gists and HTML pages hold the most:

- both tables whole, with the rows that filters hide
- your edits, with the names that nodes and columns had before them. Of a deleted row, the names of its nodes stay, and not its other values
- how each computed column was made, with the names of nodes and values in the filters, and the code if a script wrote it. Deleting the column takes this out
- the name of the file you opened, which is also the title of an HTML page and in the description of a gist
- for part of a large file, the nodes you started from, and the address of a file opened by its link, without the part after `?`

GEXF, GraphML and DOT files have every row and column of both tables, also the rows that filters hide, and the name of the file you opened. The CSV from the Export tab has every row and column of the edges.

An SVG file has text about every node it draws, even if labels are turned off: its label, its id, the value it is coloured by, and how many edges and neighbours it has. It also has the addresses of images from the web. A PNG has only what you see.

The text from "Copy method notes" has the old names too, as described under [How a column was made](#how-a-column-was-made).

### Sending an anonymous graph

Don't send a workspace, link, gist, HTML page or the text from "Copy method notes" for a graph that you have made anonymous, since those still have the old names. A PNG gives away nothing that can't be seen in it. Before you send another kind of file:

- Look through the columns of both tables, and delete those that give a name away. "Original id" has the ids from the file, and a column made by "Add distances" is named after its node, as in "Hops from Alice". It keeps that name when you rename the node.
- Delete the rows that filters hide, if they shouldn't go along. "Delete rows" above the table has "Delete filtered-out rows", which works on the table that is open. Use it under Edges and then under Nodes, because the nodes of a deleted or hidden edge stay in the node table, and graph files list them until they are deleted there too. Untick "Show isolated nodes" in the Data tab first, or nodes without edges don't count as filtered out.
- If the name of the file you opened says too much, rename the file and open it again before you start.

### Images from the web

Loading an image tells the site it is on that somebody opened the graph, and which images are asked for can give away what is in it. So the app asks before it loads any. It doesn't ask in the samples. "Web toolchain" is the only one that comes with images from the web, but if you put the address of an image into any of the samples, it is loaded without a question.

It asks again after you update the data, load more of a large file, add node attributes from a file or run a script. It doesn't ask again when you edit the table, so an address that you type into an image column is loaded at once if you said yes before.

## Keyboard and mouse

"Motion" in the View menu turns off animation, and follows your system's setting unless you change it.

### On the graph

| Key or mouse                       | Effect                                                        |
| ---------------------------------- | ------------------------------------------------------------- |
| Tab                                | Goes into the graph, to the most connected node at first      |
| Left, Right                        | The previous or next node, in order of how connected they are |
| Down, Up                           | Goes to the most or the least connected neighbour of the node |
| Home, End                          | The most or least connected node                              |
| Enter or Space                     | Selects the node                                              |
| Shift+Enter                        | Adds the node to the selection, or takes it out               |
| Escape                             | Clears the selection                                          |
| Shift and click                    | Adds the node to the selection, or takes it out               |
| Shift and drag over the background | Selects the nodes in a rectangle                              |
| Shift and drag a node              | Moves the node and pins it there                              |
| Double-click a node                | Shows only the node and its neighbours                        |
| Drag, and scroll or pinch          | Moves and zooms the graph. Dragging a node moves the node     |
| Double-click the background        | Fits the graph to the window                                  |

### In the table

The table is one stop for Tab.

| Key                   | Effect                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| Arrow keys            | Move between cells, headings and the buttons before the rows                                     |
| Home, End             | The first or last column. With Ctrl, also the first or last row                                  |
| Page Up, Page Down    | Up or down by a page                                                                             |
| Enter or F2           | Edits the cell. Enter then saves it and goes down, Tab saves it and goes right, Escape leaves it |
| Any character         | Replaces what is in the cell                                                                     |
| Delete                | Empties the cell. On the button before a row, deletes the row                                    |
| Space                 | Selects the row's node or edge in the graph. With Shift, the node that the cell names            |
| Enter on a heading    | Sorts by the column                                                                              |
| Alt+Down on a heading | Opens the column's menu. With Shift, its filter                                                  |

### Anywhere

On a Mac, use Cmd for Ctrl.

| Key                    | Effect                                                              |
| ---------------------- | ------------------------------------------------------------------- |
| Ctrl+Z                 | Undoes the last step                                                |
| Ctrl+Shift+Z or Ctrl+Y | Redoes it                                                           |
| `/`                    | Goes to the box to find a node                                      |
| H                      | Hides everything but the graph, or shows it again                   |
| P                      | Hides the panels, or shows them again                               |
| Escape                 | Lets go of a path or of several selected nodes, or shows what H hid |

`/`, H and P do nothing while you are in a field, in the table or on a node of the graph.
