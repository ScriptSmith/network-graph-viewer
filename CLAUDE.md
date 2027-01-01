# Network Graph Viewer

A client-only Vite + React 19 + TypeScript app that turns edge lists (CSV,
Excel, Parquet, JSON, GEXF, GraphML, DOT, GML, Pajek) into interactive network
graphs. There is no backend: files are read in memory. The same app is also a
Jupyter widget (packaged from `python/`), a single HTML file it can export
itself as, and a kiosk that another page embeds and drives.

`deploy.yml` puts a push to `main` on GitHub Pages once `checks.yml` passes.
Pull requests and releases run the same checks.

## Commands

```sh
pnpm dev            # dev server at /network-graph-viewer/
pnpm build          # type-check, then the page build into dist/
pnpm build:kiosk    # the same for a kiosk, into dist-kiosk/
pnpm build:widget   # the notebook bundle, into python/
pnpm standalone     # the HTML export's bundle, into public/
pnpm lint           # oxlint, where a warning fails
pnpm test           # builds the widget and standalone bundles, then vitest
pnpm test:engine    # the source contract against real DuckDB, in node
pnpm format         # oxfmt, before every commit; CI runs format:check
```

In `python/`, once `pnpm build:widget` has run:

```sh
uv sync
uv run pytest
uv run pytest --nbmake examples/demo.ipynb
uv run ruff check && uv run ruff format
```

## How data flows

The working document is a `GraphDoc`: an edge table and a node table that always
exists, so nodes have attributes of their own and can outlive the edges that
named them. Everything else is worked out from those two tables. The canvas
never changes them: cell edits, measures and projections are each a pure
`GraphDoc -> GraphDoc` transform, and the picture follows.

```
GraphDoc -> applyChain -> BaseGraph -> applyStyle -> Graph -> <GraphCanvas>
```

`applyChain` runs `buildBaseGraph` and then each filter step in order, on the
subgraph that the last step left. `BaseGraph` is the structure and `Graph` adds
the appearance.

State is in `App.tsx`, except the document, its edits overlay and its setup
(`lib/setup.ts`: style, filters, compute runs, layout settings, pins).
`useDocHistory` holds those three together, so an undo moves them together.

## Where things are

Most files open with a comment on how they work and why. Read it before changing
the file, and put new explanations there rather than here. Paths are under
`src/` unless they say otherwise.

The document and edits to it:

- `types.ts` - the shared types. Style options are tagged strings:
  `metric:degree`, `column:<name>` (map the values) or `cell:<name>` (the cell
  is already the colour or the size), read with `styleColumn` and `isCellStyle`.
- `lib/doc.ts`, `lib/cells.ts` - building a document, reconciling its node
  table, and the rules for cells, ids and compound keys.
- `lib/edit.ts`, `lib/bulk.ts` - the transforms behind the data table, on one
  cell or row and on many. Renaming several nodes to one id merges them.
- `useDocHistory.ts`, `lib/setup.ts`, `lib/overlay.ts` - undo, what an edit
  takes along with it, and the user's edits kept apart from the tables so that
  "Update data" can lay them over a new file.
- `lib/attributes.ts`, `components/AttributeJoin.tsx` - attributes of the nodes
  from a file of their own, laid over the node table as an edit.
- `lib/runs.ts`, `lib/replay.ts`, `lib/methods.ts` - the runs that wrote the
  computed columns (measures, scripts, distances from a node), making them again
  on new rows, and what each column says of how it was made.
- `lib/project.ts`, `lib/sdsm.ts` - projecting a bipartite graph onto one of its
  sides, and the chance that two nodes would share as many counterparts or more by
  luck.

From tables to a picture:

- `lib/filter.ts`, `lib/expand.ts` - the filter chain, and what one more hop
  from a node would add.
- `lib/graph.ts`, `theme.ts` - `buildBaseGraph` and `applyStyle`, then the
  palettes, the ramps and the colours of the marks in light and dark.
- `lib/graphIndex.ts` - the incidence index that the filters, the measures, the
  scripts and the canvas share.
- `lib/metrics/`, `useAnswer.ts`, `useShownStyle.ts` - every measure. `index.ts`
  is the registry, and `answers.ts` keeps rankings and network figures for each
  structure. `useAnswer` returns null while the worker is on one, and
  `useShownStyle` leaves the picture as it was until the answer is in.
- `lib/metrics/chance.ts`, `components/ChanceComparison.tsx` - the figures of a
  graph set against random graphs with the same degrees.
- `lib/layouts/` - ten layouts. `positions` says where the coordinates come
  from: `physics`, `computed`, `external` (a script) or `renderer` (the GPU
  layout).
- `components/GraphCanvas.tsx`, `render/` - the simulation and the keyboard, and
  the SVG, Canvas and WebGL painters under them. `render/appearance.ts` decides
  what a mark looks like, for all three.
- `lib/images.ts`, `lib/export.ts`, `lib/legend.ts` - what an image cell may
  draw, the SVG file, and the legend, for the screen and for an exported picture.
- `lib/stats.ts`, `lib/pivot.ts`, `lib/histogram.ts`, `lib/timeline.ts` - what
  the panels, the range brackets and the time strip show of a column.
- `components/` - the panels and controls, each in a file of its name. The
  sidebar shows one tab at a time and keeps the others in the page, `hidden`.
- `workers/`, `lib/script/`, `lib/metrics/runner.ts`, `useRun.ts` - the worker
  file, started once for the panels' rankings and figures and once each for the
  measures a user runs, comparisons with random graphs and user scripts, so that
  the page can end one of those without the others, how a panel follows and stops
  a run, and the QuickJS sandbox that scripts run in.

Files in and out:

- `lib/parse.ts`, `lib/infer.ts`, `lib/quotes.ts`, `lib/parquet.ts` - tables:
  spreadsheets, delimited text and parquet.
- `lib/io/` - the graph formats, the `.ngv.json` workspace (`ngv.ts`), links
  (`url.ts`), gists and the HTML export. `index.ts` tells the formats apart.
- `lib/source/`, `useSource.ts`, `components/SourceCard.tsx` - a CSV or parquet
  file too large to hold. DuckDB reads it, and the user picks which part becomes
  an ordinary document. `contract.ts` and `textContract.ts` specify what a
  source answers, and run against `native.ts` in `pnpm test` and against DuckDB
  in `pnpm test:engine`.
- `samples/` - the shipped networks, listed in `index.ts`.

The app inside something else:

- `embed.tsx`, `RootContext.ts`, `widget.ts`, `lib/hostTheme.ts` - mounting it
  in a shadow root, and the wiring to Jupyter. `standalone.ts` mounts the same
  embed in an exported HTML file.
- `lib/kiosk.ts`, `lib/hostBridge.ts` - kiosk mode: `?kiosk=` with a step from
  `display` to `app`, and the `postMessage` protocol for the page around it.
  `Page.tsx` answers that page while the app is down after a crash.
- `python/` - the notebook package. `workspace.py` builds the same `.ngv.json` a
  dropped file would hold, and `widget.py` is the traitlets around it.

What a user reads is `README.md` in brief, `docs/guide.md` for everything in the
app and `docs/kiosk.md` for pages that embed it.

Tests sit beside what they test. `App.whole.test.tsx` works the app through its
real panels, and opens `fixtures/v0.3.0.ngv.json`, which version 0.3.0 saved.

## Rules

### Data and types

- `lib/graph.test.ts` has a golden snapshot from before there was a node table.
  If it changes, the meaning of the core has changed.
- `readColumn` in `infer.ts` decides what a column of text holds, and with that
  whether two ids are one node. SheetJS splits delimited text with `raw: true`
  and must never convert a cell. Whether quotes hold cells together is decided
  in `quotes.ts` alone. Small files, pastes and DuckDB's CSVs go by both.
- Change which columns are the ends with `withMapping`, which reads them again
  as ids from the file's text. What a number loses of that text stays on its row
  under a symbol (`written.ts`). A spread copies it, and a row built key by key
  needs `keepWritten`.
- Read the numbers in a column with `numbersIn(column)`, not `asNumber` alone.
  While a column is an end of the edges, or text by the user's choice, its cells
  say $20 or 1,234.50 as the file does, and a filter, a width or a sum by it has to
  come to the same as before. An amount typed into a column of numbers is one too.
- Read dates with `asTime`, or `timesIn(column)` for a whole column, not
  `Date.parse`, which takes almost any word followed by a number for a date.
- `undirected` is `true` or absent, and absent means directed. Set it through
  `withDirection`. What a file says of it goes on the document, never on the
  style. A file with both kinds of edge is directed and gets a `Direction`
  column.
- Objects keyed by data (ids, edge keys, column names) come from `emptyValues()`
  and are read with `Object.hasOwn`. On an ordinary object the key `__proto__`
  stores nothing and `toString` is in every row.
- Never spread a data-sized array into a call, as in `Math.max(...values)` or
  `push(...values)`: past about 125,000 arguments it throws. Use
  `lib/numbers.ts` or a loop.
- Computed columns are rounded on screen by `displayCell`. Imported values are
  shown as they arrived. A missing number is drawn neutral and at the plain
  size, never as zero.
- `graphIndex.ts` lists a node's neighbours in the order of the rows, and Louvain
  and Leiden run in index order. Scripts and repeatable results depend on both.

### Edits and undo

- A filter or a style that the user chooses goes through `choose`, which makes it
  a step to undo and merges the moves of one slider. `changeSetup` is for what is
  no step: pins, layout settings, and a setup that comes with a graph.
- Renaming a column means passing `renamed` to `edit`, or `followColumns` takes
  the old name for a deleted column and drops the style, filters and runs that
  use it.
- State in `App.tsx` that holds a node's id (the selection, the traced path, a
  script's places) follows `renames` where that is read, just below it. Pins,
  filter centres and the node a distance is from are in the setup, and
  `followNodes` moves those.
- A computed column's `method` is made with the column and never worked out
  later. An option that changes a measure needs its line in `settingsOf`
  (`lib/methods.ts`), or columns made with it won't say so.
- A step that replaces the data passes its own `overlay` to `edit`, because
  recording it as an edit would add the new rows to the user's work. After a
  projection nothing is recorded, and "Update data" and loading more from a
  source are refused until it is undone.
- Never change a row or a rows array in place. Caches are keyed on the array,
  and undo holds the old one.
- Anything that opens a graph after a wait takes a number from `makeRequest` and
  checks `comesThrough()`. Work on the open graph checks `arrivalsRef` after
  every wait, or `stillHolds()`, which also sees an edit to what the work was
  given. Otherwise a slow file replaces a later one, or an answer lands on a graph
  that it isn't about.

### Speed

- `applyChain` and `applyStyle` run while React renders, on every keystroke in a
  filter's number box and every step of its slider. Nothing slower than one pass
  over the rows belongs there. Compile a condition once with `compileCondition`,
  and send anything heavier to the worker: centrality `scores` reach
  `applyStyle` worked out already.
- Hot loops branch once per column and stay monomorphic, with no accessor called
  per cell.
- `WORKING_SET_LIMIT` is 200,000 edge rows, and `ROW_BUDGET` in
  `useDocHistory.ts` goes with it. Raising it is Adam's decision, made against a
  real file.

### Algorithms and dependencies

- Graph algorithms are written by hand. Packages are for file formats, the
  table, the script engine and drawing. The exception is the "Force (GPU)"
  layout, which is cosmos.gl's, differs from run to run, and has nothing
  depending on it. `networkx.test.ts` holds the measures to NetworkX's answers,
  which `python/tests/fixtures/metrics.py` writes, and `chance.py` beside it
  writes those for what comes by chance.
- An edge with no usable weight is NaN in `MetricGraph.weight`. Weighted
  measures work on `weighted(graph)`, which leaves those out.
- Several rows on one edge add up in a new measure and are averaged in edge
  widths and ForceAtlas2, until the user chooses. An absent `weightMerge` or
  `edgeWidthMerge` means the mean everywhere, since that is how older files were
  made.
- `@cosmos.gl/graph` is MIT. Never move to `@cosmograph/cosmos`, which reads the
  same on npm and is CC-BY-NC.
- `@duckdb/duckdb-wasm` is pinned at `1.32.0`, since npm's `latest` is a dev
  build. The parquet extension in `lib/source/extension/` fits that version's
  engine (1.4.3) and no other, so replace both together.
- `xlsx` comes from SheetJS's own CDN. The version on npm is old and vulnerable.
- The `integrity` hash of `xlsx` in `pnpm-lock.yaml` keeps a changed file at
  that address from being installed. pnpm 11.3 drops it when another package is
  added or updated, and `lockfile.test.ts` fails until it is put back. For a new
  version, work it out with `openssl dgst -sha512 -binary <tgz> | base64 -w0`
  and put `sha512-` before it.
- License texts for the fonts and DuckDB are in `public/licenses/`, which
  `sites.test.ts` looks for in both site builds.

### Canvas and export

- Marks are styled with SVG attributes, never CSS classes, or an exported SVG
  loses the style. Text in the graph uses system fonts for the same reason.
- Anything that needs a node's colour asks `markColor`, so that the canvas, the
  inspector and the graph files agree.
- `applyStyle` and the writers in `lib/io/` use `NEUTRAL`, never a colour from
  `GRAPH_THEMES`. A graph file must not differ between light and dark.
- `GraphCanvas` takes `base` and `graph` because restyling must not rebuild the
  scene, which would run the layout again. The scene is rebuilt only when the
  nodes or links change. Anything else that changes a mark is repainted through
  the renderer handle, from an effect that names it in its deps.
- The handle has two calls for that. In `SvgScene`, `graphChanged` writes the
  radius, the fill, the label text and the `aria-label`, and `restyle` writes
  the strokes, the opacity and which labels show. Canvas and WebGL repaint
  everything in `restyle`, so a change that needs `graphChanged` and doesn't
  call it is missing in SVG alone.
- PNG export repaints the scene through `render/paint.ts`, whatever renderer is
  up, and never takes a screenshot. It leaves remote images out, because one
  would taint the canvas and the export would fail.
- Don't call `closePath()` on the arrowheads' shared path. The fill closes it,
  and closing it by hand took seconds at 20,000 edges.
- Wait for cosmos.gl's `ready` promise (`openRef` in `WebglScene`). Its
  `isReady` turns true before its data stores exist.
- A new mark needs an `aria-label`. A new key on the canvas must not be one of
  the app's single-key shortcuts (H, P and `/`). Those give way to a focused
  node by looking for `[data-nodes]`, which the Canvas and WebGL hosts wear only
  while a node has focus. `DataTable` stops what is typed in it from reaching the
  window.

### Panels and stylesheet

- `index.css` has the narrow layout (up to 900px, a number `narrow.ts` repeats)
  above the components' own rules, so on equal specificity the component wins.
  At that width a panel fills the window and its tab is the only way out. The
  order of the rules that hide the tabs decides which one stays, so keep it.
- It ends with a Touch section, which stands last so that on equal specificity it
  wins over the components' own rules.
- In an embed the narrow layout goes by the mount and not by the window.
  `sizedByMount` in `embed.tsx` makes container queries out of the size queries,
  and the widget has 640px where a page has 900 (`widget.ts`). A container query
  knows sizes only, so never put another feature in the same one. In code, ask
  `isNarrow` and `fitsBothSides` in `narrow.ts`, with the root.
- A menu or a hint that opens over the rest is placed against the window and goes
  into `usePortalTarget()`. In an embed that is a layer of its own above the host's
  page, since a notebook's cell cuts off what is past its edge. The last one made is
  on top, so ask for it in a component that is there only while the menu is open.
- The app may be in a shadow root. Take the document from `RootContext`, and
  state anything inherited on `body, :host`, or the notebook's own value comes
  through.
- `touch-action: none` on the graph and 16px fields under `(pointer: coarse)`
  keep a phone from scrolling or zooming the page. A desktop shows no
  difference.
- Movement for effect stops when the user asks for less. `App.tsx` makes one
  answer out of `useReducedMotion` and the View menu, for the stylesheet
  (`data-motion`) and the canvas alike.

### Trust and privacy

- A graph travels in a link's fragment, which is never sent to a server. Don't
  read `?data=` as well.
- Whatever reaches `parseWorkspace` may come from a link that a stranger wrote.
  Check shapes there and drop steps, layouts and style tokens it doesn't know.
- A workspace can hold scripts, and never runs one because it was opened. An
  update, or loading more rows, runs those that the user has run in this graph
  or has just said yes to, after seeing the code of the run (`askAboutScripts`).
  The column's `method` can say something else. It is a stranger's text too, so
  it is only shown as text.
- A `method` has the names of nodes, columns and values from when it was made.
  GEXF and GraphML files go to people who may not be meant to see those, so they
  are written with `methodsInFile` or `methodSentences(column, doc)`.
- No credential goes into a workspace or a link. `validSource` and `checkUrl`
  refuse URLs that hold one, and only `plainUrl`, the part before `?`, is saved.
- `http(s)` node images wait for the user's yes, since fetching one tells its
  host that the graph was opened. A column's `role` never fetches anything.
- An address can hold what is in the graph if a script wrote it, and any style
  can let the values in the rows decide which addresses are asked for. So the
  yes to images ends with every step that brings in rows, another file's values
  (`brought`) or a script's work (`imagesAllowed` in `useDocHistory.ts`), and an
  address in a computed column is never made a link.
- A message that can have a name from a file in it, or what a script threw, is
  drawn by `Message`, which shows what can't be seen in a name.
- A click waits while the page is busy, and can come through when other rows, or
  another question, are where it was made. A question that something depends on
  takes its answer through `useSeen`, and a yes says which document it is for.
- Opening the page loads nothing from another host. Fonts, the query engine and
  its extension are served with it. `origins.test.ts` checks `index.html` and
  the stylesheets.
- CSV export puts an apostrophe before a leading `=`, `+`, `-`, `@`, tab or CR.
  Quoting doesn't stop a spreadsheet from running the cell.

### Large files

- The source is in front of the document, never under it. SQL fetches rows. The
  filter chain and the measures never use it, and `applyChain` and `applyStyle`
  stay synchronous and in memory.
- In `sql.ts` and `csvSql.ts`, identifiers go through `ident` and values are
  bound. `literal` is for DDL and `LOAD`, which DuckDB won't prepare, for fixed
  text, and for a file's separator, which `countKinds` writes into a SELECT. A
  list of more than 100 values goes through the temp table `ngv/lists`:
  DuckDB-wasm puts parameters on a 1 MB stack and overwrites its own memory past
  that.
- `cellSql.ts` and `csvSql.ts` read cells and ids in SQL the way the app does in
  TypeScript. A change to how either is read has to be made there too, and
  `pnpm test:engine` is what catches a mismatch.
- Every statement that returns rows has a LIMIT. The wasm heap can't spill to
  disk, so what doesn't fit fails. A selection over the budget is reported as
  `truncated`.
- DuckDB reads a dropped file by byte range. A linked CSV is downloaded first, and
  so is parquet whose server can't be relied on for parts. Otherwise `parts.ts`
  answers DuckDB's requests inside its worker: each block is fetched once, and
  refused if it is of another version than the one opened. Links to graph files, to
  workbooks and to files under the limit skip DuckDB.
- The page asks a linked file's server for something with `ask` in `remote.ts` and
  hands on its `signal`. `ask` ends a request once nothing has come for 30 seconds,
  and Cancel ends it through the signal.
- DuckDB keeps a part it failed to read as if it had read it. After any error on a
  file read in parts, `duckdb.ts` throws the engine away and starts another.

### Builds and bundles

- `#duckdb` is the engine in the page build only. The other three alias it to
  `duckdb.absent.ts`: the widget and standalone builds are library builds, which
  would inline all of it, and a kiosk opens no files. `bundles.test.ts` checks
  the widget and standalone files, at about 3.6 MB each, and `sites.test.ts` the
  page and kiosk builds.
- `#worker` is a chunk in the page and kiosk builds and inlined in the other
  two.
- `python/src/network_graph_viewer/static/widget.js` and `public/standalone.js`
  are generated and git-ignored. Without `artifacts` in `pyproject.toml` the
  wheel would be built with no widget in it.
- Vite's `base` is `/network-graph-viewer/`, so renaming the repository breaks
  Pages.
- `release.yml` publishes a `v*` tag to PyPI if it matches the version in
  `python/pyproject.toml`. A version there can't be replaced.

### Kiosk and notebook

- Nothing can be brought into a kiosk from inside it, at any step: no paste,
  drop or file picker. A new way in has to check `kiosk`. A kiosk picks the
  renderer by the graph's size, without asking, unless its address names one.
- A kiosk writes nothing to the browser's storage and reads nothing from it, a
  gist token included. Anything new that is remembered has to check `kiosk` too.
- The protocol is written down in `hostBridge.ts` and in `docs/kiosk.md`. Change
  both.
- Jupyter catches its shortcuts before the widget hears of a key, and would delete
  the cell for two Ds typed in a field. `data-lm-suppress-shortcuts`, which
  `widget.ts` puts on its element, turns them off, and Ctrl+S is passed on by hand.
  The app's own keys are only heard while the focus is in it, so a click that takes
  away its button has to leave the focus there (`keepFocus` in `App.tsx`).
- What the browser reports to the notebook is never sent out again, or the two
  ends answer each other forever. `_opened` and `_reported` number the
  workspaces, so a late report on an earlier one is dropped. A new one has to be
  in both lists in `widget.py`, for being let go and for being dropped, and in
  `REPORTS` in `widget.ts`, for starting again from nothing.
- The tables are most of a workspace, so the notebook is sent the tables or the
  rest, whichever changed, and both in one message if a step changed both. When
  another view is changed than the last time, it sends all that it shows. A new
  setting in `writtenView` or `writtenTables` (`lib/io/ngv.ts`) gets there and
  into a saved file by itself.
- Whatever goes to a host has to be JSON already. A bigint or a Date breaks both
  the traitlets and the workspace writer.
- Python and TypeScript each implement some rules, and the fixtures in
  `python/tests/fixtures/` hold the two together: `workspace.json` and
  `undirected.json` (the workspace schema), `column_types.json`
  (`infer_column_type` and `infer.ts`) and `endpoint_columns.json`
  (`_guess_ends` and `guessMapping`). Change both ends and add a case.
- `layouts.test.ts` compares the layouts in `workspace.py` with the app's.
  Nothing holds together the other lists that both ends have: roles and weight
  merges in `workspace.py`, and panels, themes and renderers in `widget.py`.
  `BRIDGE_LAYOUTS` in `hostBridge.ts` is one more list of the layouts. Change
  them by hand.

### Writing files

- XML writers create every element with `createElementNS` and leave `xmlns` on
  the root to `createDocument`. Otherwise the file won't parse again.
- Don't type raw control characters, such as the unit separator, into a tool
  call. They become literal bytes in the file.
