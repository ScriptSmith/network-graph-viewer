# Network Graph Viewer

A client-only Vite, React 19 and TypeScript app that turns edge lists and graph
files into interactive network graphs. There is no backend: files are read in the
browser. The same app is a Jupyter widget (packaged from `python/`), a single HTML
file it can export itself as, and a kiosk that another page embeds and drives.

Most files open with a comment on how they work and why. Read it before changing
the file. An explanation that concerns one file goes there and not here. For users,
`docs/guide.md` describes everything in the app and `docs/kiosk.md` the kiosk.

## Commands

```sh
pnpm dev                                 # served at /network-graph-viewer/
pnpm vitest run src/lib/filter.test.ts   # one test file
pnpm test           # builds the two bundles that some tests read, then runs them all
pnpm test:engine    # large files against real DuckDB, apart from pnpm test
pnpm lint
pnpm format         # before every commit
pnpm tsc -b         # the types alone
pnpm build          # checks the types as well
pnpm build:kiosk
pnpm build:widget   # the notebook bundle, which python/ needs before its tests
```

In `python/`:

```sh
uv sync
uv run pytest
uv run pytest --nbmake examples/demo.ipynb
uv run ruff check && uv run ruff format
```

CI runs the checks on a pull request. A push to `main` puts the app on GitHub Pages
once they pass, and a `v*` tag publishes the package to PyPI, where a version can't
be replaced.

## How data flows

```
GraphDoc -> applyChain -> BaseGraph -> applyStyle -> Graph -> <GraphCanvas>
```

- A `GraphDoc` is an edge table and a node table, and the rest is worked out from
  them. The canvas never changes them. Edits, measures and projections are pure
  `GraphDoc -> GraphDoc` functions.
- `useDocHistory` holds the document, the user's edits to it and its setup (style,
  filters, compute runs), so that an undo moves them together. Other state is in
  `App.tsx`.
- `applyChain` and `applyStyle` run while React renders, on every step of a slider.
  Anything slower than one pass over the rows belongs in the worker.
- DuckDB reads files too large to hold (`lib/source/`). It only picks the rows that
  become an ordinary document, and filters and measures never query it.

## Easy to get wrong

- Never change a row or an array of rows in place. Caches are keyed on the array,
  and undo holds the old one.
- Copy a row with a spread. What a number lost of the file's text (the 0 of 1.10) is
  kept on the row under a symbol, and a row built key by key needs `keepWritten` to
  have it.
- Read a column's numbers with `numbersIn(column)` and its dates with
  `timesIn(column)`. `asNumber` alone misses the $20 in a column of ids, and
  `Date.parse` takes "node 1" for a date.
- Make an object keyed by ids or column names with `emptyValues()` and read it with
  `Object.hasOwn`, since a node can be called `__proto__`.
- Never spread an array with an item for each row, node or edge into a call, as in
  `Math.max(...values)` or `push(...values)`. Past about 125,000 items it throws. Use
  `lib/numbers.ts` or a loop.
- Whatever holds a node's id or a column's name has to follow a rename. A new field of
  the setup needs its line in `followNodes` or `retarget` (`lib/setup.ts`), and state
  in `App.tsx` that holds node ids goes by `renames`. An edit that renames a column
  passes `renamed`, or the column counts as deleted.
- After an `await`, another graph may be open, or this one edited. In `App.tsx`,
  whatever opens a graph goes through `makeRequest`. Before work on the open one
  writes, it checks that its document is still the open one, with `stillHolds` or by
  comparing `docRef.current` with the one it began with. `arrivalsRef` alone misses an
  edit or an update.
- A workspace saved by an earlier version has to open as it did then. A new field is
  optional, and its absence means what was done before there was one.
- In a notebook and in an exported page the app is in a shadow root, which can be
  narrower than the window. Ask `useRootNode()` for the document and `isNarrow(root)`
  for the width, and put what opens over the rest into `usePortalTarget()`. Both are
  one file as well, so an asset fetched by its address works on the site and not there.
- Anything modal goes through `Dialog`, which is only there while the app is in view. A
  modal that can't be seen stops all of Jupyter.
- How cells and ids are read is written in TypeScript, in SQL (`cellSql.ts` and
  `csvSql.ts` in `lib/source/`) and in Python (`workspace.py`). Change each that has
  the rule. Python leaves out the ones on commas on purpose. `pnpm test:engine`
  compares the SQL, and Python is held to `python/tests/fixtures/`, where a new rule
  needs a case.
- No test compares these lists with the app's: the roles and weight merges in
  `workspace.py`, the panels, themes and renderers in `widget.py`, and
  `BRIDGE_LAYOUTS` in `hostBridge.ts`.

## Trust and privacy

The README promises that files stay in the browser, and a graph can come from a link
that a stranger wrote.

- The page asks no other host for anything until the user does something that needs
  it. Fonts, the query engine and its extension are served with the app. Images at web
  addresses wait for a yes, which ends when a step brings in other rows, another
  file's values or a script's work.
- Check the shape of whatever comes out of a workspace, a link or a host's message,
  as `lib/io/ngv.ts` does. Never run a script because a graph that has one was opened.
- No token, and no address with a key in it, goes into a workspace or a link.
- GEXF and GraphML files go to people who may not be meant to see the names from
  before an edit. A computed column's `method` has those, so a graph file gets it
  through `methodsInFile` or `methodSentences(column, doc)`.
- Show a message that can have a name from a file in it with `Message`. Take the
  answer to a question through `useSeen`, because a click made while the page was busy
  can arrive when another question is in its place.
- A kiosk is somebody's display. Nothing can be brought into it from inside, and it
  neither writes to the browser's storage nor reads it, so a new way to open a graph
  and anything new that is remembered has to check `kiosk`.

## Settled

- Graph algorithms are written by hand, and `networkx.test.ts` holds them to
  NetworkX's answers. Packages are for file formats, the table, the script engine and
  drawing. The exception is the "Force (GPU)" layout, which nothing may depend on,
  since it differs from run to run.
- Raising `WORKING_SET_LIMIT`, and `ROW_BUDGET` with it, is Adam's decision, made
  against a real file.
- Don't update the golden snapshot in `lib/graph.test.ts` to get a change through. If
  it differs, the meaning of the core has changed.
- `@cosmos.gl/graph` is MIT. Never move to `@cosmograph/cosmos`, which reads the same
  on npm and is CC-BY-NC.
- `@duckdb/duckdb-wasm` is pinned to an exact version, since npm's `latest` is a
  development build. The extension in `lib/source/extension/` fits that version's
  engine and no other, so replace both together.
- `xlsx` comes from SheetJS's own CDN, since the version on npm is old and vulnerable.
  Adding or updating any package drops its hash from `pnpm-lock.yaml`, and
  `lockfile.test.ts` says how to put it back.
- `vite.notices.ts` puts the licenses of the packages into every build. Those of the
  fonts and DuckDB are in `public/licenses/`, and a new font or engine needs its text
  added there, since `sites.test.ts` knows only these.
